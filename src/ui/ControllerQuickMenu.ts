/**
 * ControllerQuickMenu: Compact dark-glassmorphic quick menu triggered by the controller
 * Menu / Burger / Start button (Standard Gamepad API button index 9).
 * Allows switching between Online and Local mode, respawning the character, or resuming.
 * Supports Gamepad (D-Pad / Left Stick Up & Down, (A) Select, (B) / Menu Close),
 * Keyboard (Arrows / W / S / Enter / Escape), and Mouse clicks.
 */

import { CharacterSelectModal } from "./CharacterSelectModal.js";

export interface ControllerQuickMenuOptions {
  gamepadSlotIndex?: number | null;
  currentMode: "local" | "boomerang" | "online";
  canRespawn: boolean;
  playerLabel?: string;
  onSwitchMode: (targetMode: "local" | "online") => void;
  onRespawn: () => void;
}

interface QuickMenuItem {
  id: "switch_mode" | "respawn" | "resume";
  icon: string;
  title: string;
  subtitle: string;
  accent: string;
  disabled?: boolean;
}

export class ControllerQuickMenu {
  private static instance: ControllerQuickMenu | null = null;

  private containerEl: HTMLElement | null = null;
  private activeOptions: ControllerQuickMenuOptions | null = null;
  private items: QuickMenuItem[] = [];
  private selectedIndex: number = 0;

  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  private pollRafId: number | null = null;

  private targetGamepadIndex: number | null = null;
  private openedAt: number = 0;
  private closedAt: number = 0;

  private lastNavDir: number = 0;
  private nextNavRepeatAt: number = 0;

  private awaitingConfirmRelease: boolean = false;
  private prevConfirmPressed: boolean = false;
  private awaitingCancelRelease: boolean = false;
  private prevCancelPressed: boolean = false;
  private awaitingMenuRelease: boolean = true;
  private prevMenuPressed: boolean = true;

  public static getInstance(): ControllerQuickMenu {
    if (!ControllerQuickMenu.instance) {
      ControllerQuickMenu.instance = new ControllerQuickMenu();
    }
    return ControllerQuickMenu.instance;
  }

  public isOpen(): boolean {
    return this.containerEl !== null && this.activeOptions !== null;
  }

  /**
   * Returns true while the menu is open OR during a short post-close grace window
   * so releasing A / B / Menu as the overlay closes never leaks into gameplay actions.
   */
  public isSuppressingGameplayInput(now: number = performance.now()): boolean {
    return this.isOpen() || (this.closedAt > 0 && now - this.closedAt < 220);
  }

  public canOpenNow(now: number = performance.now()): boolean {
    return !this.isOpen() && (this.closedAt === 0 || now - this.closedAt >= 240);
  }

  private readActiveGamepads(): Gamepad[] {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return [];
    }
    const gamepads = navigator.getGamepads();
    if (this.targetGamepadIndex !== null) {
      const target = gamepads[this.targetGamepadIndex];
      if (target && target.connected) return [target];
    }
    const connected: Gamepad[] = [];
    for (const gp of gamepads) {
      if (gp && gp.connected) connected.push(gp);
    }
    return connected;
  }

  private isButtonDown(gps: Gamepad[], idx: number): boolean {
    return gps.some((gp) => {
      const b = gp.buttons[idx];
      if (!b) return false;
      return typeof b === "object" ? b.pressed || b.value > 0.35 : Number(b) > 0.35;
    });
  }

  private readVerticalNavDir(gps: Gamepad[], prevDir: number): number {
    let dir = 0;
    let inDeadzone = true;
    for (const gp of gps) {
      const dpadUp = Boolean(gp.buttons[12]?.pressed);
      const dpadDown = Boolean(gp.buttons[13]?.pressed);
      const stickY = gp.axes[1] ?? 0;

      if (dpadUp || stickY < -0.45) {
        dir = -1;
        inDeadzone = false;
      } else if (dpadDown || stickY > 0.45) {
        dir = 1;
        inDeadzone = false;
      } else if (Math.abs(stickY) >= 0.25) {
        inDeadzone = false;
      }
    }
    if (dir !== 0) return dir;
    return inDeadzone ? 0 : prevDir;
  }

  public open(options: ControllerQuickMenuOptions): void {
    if (this.isOpen()) {
      this.close();
      return;
    }

    this.activeOptions = options;
    this.openedAt = performance.now();
    this.targetGamepadIndex =
      typeof options.gamepadSlotIndex === "number" ? options.gamepadSlotIndex : null;

    const isOnline = options.currentMode === "online";
    const targetMode: "local" | "online" = isOnline ? "local" : "online";

    this.items = [
      {
        id: "switch_mode",
        icon: targetMode === "online" ? "🌐" : "🏠",
        title: targetMode === "online" ? "Switch to Online Mode" : "Switch to Local Mode",
        subtitle:
          targetMode === "online"
            ? "Connect to the live multiplayer arena"
            : "Disconnect and return to offline sandbox",
        accent: targetMode === "online" ? "#22d3ee" : "#f59e0b",
      },
      {
        id: "respawn",
        icon: "🔄",
        title: "Respawn",
        subtitle: options.canRespawn
          ? "Respawn your character & choose creature"
          : "Press (A) in the arena first to spawn a character",
        accent: "#a855f7",
        disabled: !options.canRespawn,
      },
      {
        id: "resume",
        icon: "▶",
        title: "Resume Game",
        subtitle: "Close menu and return to play",
        accent: "#94a3b8",
      },
    ];
    this.selectedIndex = 0;

    const initialGps = this.readActiveGamepads();
    const initConfirm = this.isButtonDown(initialGps, 0);
    const initCancel = this.isButtonDown(initialGps, 1);
    const initMenu = this.isButtonDown(initialGps, 9);

    this.awaitingConfirmRelease = initConfirm;
    this.prevConfirmPressed = initConfirm;
    this.awaitingCancelRelease = initCancel;
    this.prevCancelPressed = initCancel;
    this.awaitingMenuRelease = initMenu;
    this.prevMenuPressed = initMenu;
    this.lastNavDir = this.readVerticalNavDir(initialGps, 0);
    this.nextNavRepeatAt = this.lastNavDir !== 0 ? this.openedAt + 340 : 0;

    const wrapper = document.getElementById("canvas-wrapper") || document.body;

    const overlay = document.createElement("div");
    overlay.id = "controller-quick-menu-overlay";
    overlay.style.cssText = `
      position: absolute;
      inset: 0;
      background: rgba(8, 12, 24, 0.72);
      backdrop-filter: blur(5px);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 1050;
      user-select: none;
    `;

    const modeBadgeBg = isOnline ? "rgba(34, 211, 238, 0.16)" : "rgba(245, 158, 11, 0.16)";
    const modeBadgeBorder = isOnline ? "rgba(34, 211, 238, 0.55)" : "rgba(245, 158, 11, 0.55)";
    const modeBadgeColor = isOnline ? "#67e8f9" : "#fcd34d";
    const modeBadgeText = isOnline ? "🌐 ONLINE" : options.currentMode === "boomerang" ? "🪃 BOOMERANG" : "🏠 LOCAL";

    const itemsHtml = this.items
      .map(
        (item, idx) => `
          <button
            type="button"
            class="cqm-item"
            data-index="${idx}"
            data-action="${item.id}"
            ${item.disabled ? 'data-disabled="true"' : ""}
            style="
              width: 100%;
              display: flex;
              align-items: center;
              gap: 12px;
              text-align: left;
              padding: 12px 14px;
              border-radius: 10px;
              border: 2px solid rgba(148, 163, 184, 0.22);
              background: rgba(15, 23, 42, 0.75);
              color: ${item.disabled ? "#64748b" : "#f8fafc"};
              cursor: ${item.disabled ? "not-allowed" : "pointer"};
              opacity: ${item.disabled ? "0.55" : "1"};
              transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;
              font-family: inherit;
            "
          >
            <span style="font-size: 1.45rem; width: 32px; text-align: center; flex-shrink: 0;">${item.icon}</span>
            <span style="display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0;">
              <span style="font-size: 0.96rem; font-weight: 700; letter-spacing: 0.2px;">${item.title}</span>
              <span style="font-size: 0.72rem; color: #94a3b8; line-height: 1.25;">${item.subtitle}</span>
            </span>
          </button>
        `
      )
      .join("");

    overlay.innerHTML = `
      <div class="cqm-card" style="
        width: min(370px, 90%);
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: 14px;
        padding: 18px;
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
        display: flex;
        flex-direction: column;
        gap: 12px;
      ">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid rgba(148, 163, 184, 0.18);">
          <div style="display: flex; flex-direction: column; gap: 2px;">
            <div style="font-size: 1.05rem; font-weight: 800; color: #f8fafc; letter-spacing: 0.5px;">
              ☰ Quick Menu
            </div>
            ${options.playerLabel ? `<div style="font-size: 0.68rem; color: #94a3b8;">${options.playerLabel}</div>` : ""}
          </div>
          <span style="
            font-size: 0.68rem;
            font-weight: 800;
            letter-spacing: 0.6px;
            padding: 4px 9px;
            border-radius: 999px;
            background: ${modeBadgeBg};
            border: 1px solid ${modeBadgeBorder};
            color: ${modeBadgeColor};
          ">${modeBadgeText}</span>
        </div>

        <div style="display: flex; flex-direction: column; gap: 8px;">
          ${itemsHtml}
        </div>

        <div style="display: flex; justify-content: center; gap: 14px; padding-top: 6px; border-top: 1px solid rgba(148, 163, 184, 0.14); font-size: 0.70rem; color: #94a3b8;">
          <span><strong style="color: #cbd5e1;">↕</strong> Navigate</span>
          <span><strong style="color: #cbd5e1;">(A)</strong> Select</span>
          <span><strong style="color: #cbd5e1;">(B) / ☰</strong> Close</span>
        </div>
      </div>
    `;

    wrapper.appendChild(overlay);
    this.containerEl = overlay;

    // Click backdrop to close
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });

    const buttons = overlay.querySelectorAll(".cqm-item");
    buttons.forEach((btn, idx) => {
      btn.addEventListener("mouseenter", () => {
        this.selectedIndex = idx;
        this.updateItemStyles();
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.selectedIndex = idx;
        this.activateSelected();
      });
    });

    this.updateItemStyles();

    this.keyListener = (e: KeyboardEvent) => {
      if (!this.isOpen()) return;
      if (e.code === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      } else if (e.code === "ArrowUp" || e.code === "KeyW") {
        e.preventDefault();
        e.stopPropagation();
        this.moveSelection(-1);
      } else if (e.code === "ArrowDown" || e.code === "KeyS") {
        e.preventDefault();
        e.stopPropagation();
        this.moveSelection(1);
      } else if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        this.activateSelected();
      }
    };
    window.addEventListener("keydown", this.keyListener, { capture: true });

    const tickGamepad = () => {
      if (!this.isOpen()) return;
      if (
        this.activeOptions &&
        (typeof this.activeOptions.gamepadSlotIndex === "number"
          ? CharacterSelectModal.getInstance().isOpenForGamepad(this.activeOptions.gamepadSlotIndex)
          : CharacterSelectModal.getInstance().isOpen())
      ) {
        this.close();
        return;
      }
      const now = performance.now();
      const gps = this.readActiveGamepads();

      // Ignore gamepad menu controls while the browser window is not focused or hidden
      if (typeof document !== "undefined" && (document.hidden || !document.hasFocus())) {
        this.prevMenuPressed = this.isButtonDown(gps, 9);
        this.prevCancelPressed = this.isButtonDown(gps, 1);
        this.prevConfirmPressed = this.isButtonDown(gps, 0);
        this.lastNavDir = 0;
        this.nextNavRepeatAt = 0;
        this.pollRafId = window.requestAnimationFrame(tickGamepad);
        return;
      }

      // 1. Menu / Burger button (button 9) toggles menu closed on fresh press
      const menuDown = this.isButtonDown(gps, 9);
      if (this.awaitingMenuRelease) {
        if (!menuDown) this.awaitingMenuRelease = false;
        this.prevMenuPressed = menuDown;
      } else {
        const cleanMenuEdge = menuDown && !this.prevMenuPressed && now - this.openedAt >= 150;
        this.prevMenuPressed = menuDown;
        if (cleanMenuEdge) {
          this.close();
          return;
        }
      }

      // 2. B / Circle (button 1) closes menu on fresh press
      const cancelDown = this.isButtonDown(gps, 1);
      if (this.awaitingCancelRelease) {
        if (!cancelDown) this.awaitingCancelRelease = false;
        this.prevCancelPressed = cancelDown;
      } else {
        const cleanCancelEdge = cancelDown && !this.prevCancelPressed && now - this.openedAt >= 120;
        this.prevCancelPressed = cancelDown;
        if (cleanCancelEdge) {
          this.close();
          return;
        }
      }

      // 3. A / Cross (button 0) activates selected option on fresh press
      const confirmDown = this.isButtonDown(gps, 0);
      if (this.awaitingConfirmRelease) {
        if (!confirmDown) this.awaitingConfirmRelease = false;
        this.prevConfirmPressed = confirmDown;
      } else {
        const cleanConfirmEdge = confirmDown && !this.prevConfirmPressed && now - this.openedAt >= 120;
        this.prevConfirmPressed = confirmDown;
        if (cleanConfirmEdge) {
          this.activateSelected();
          return;
        }
      }

      // 4. Vertical D-Pad / Left Stick navigation with smooth repeat
      const navDir = this.readVerticalNavDir(gps, this.lastNavDir);
      if (navDir !== 0) {
        if (navDir !== this.lastNavDir) {
          this.moveSelection(navDir);
          this.nextNavRepeatAt = now + 340;
        } else if (now >= this.nextNavRepeatAt) {
          this.moveSelection(navDir);
          this.nextNavRepeatAt = now + 150;
        }
      } else {
        this.nextNavRepeatAt = 0;
      }
      this.lastNavDir = navDir;

      this.pollRafId = window.requestAnimationFrame(tickGamepad);
    };
    this.pollRafId = window.requestAnimationFrame(tickGamepad);
  }

  private moveSelection(delta: number): void {
    if (this.items.length === 0) return;
    this.selectedIndex = (this.selectedIndex + delta + this.items.length) % this.items.length;
    this.updateItemStyles();
  }

  private updateItemStyles(): void {
    if (!this.containerEl) return;
    const buttons = this.containerEl.querySelectorAll(".cqm-item");
    buttons.forEach((btn, idx) => {
      const el = btn as HTMLElement;
      const item = this.items[idx];
      if (!item) return;
      const isSelected = idx === this.selectedIndex;
      el.style.borderColor = isSelected ? item.accent : "rgba(148, 163, 184, 0.22)";
      el.style.background = isSelected ? "rgba(30, 41, 59, 0.96)" : "rgba(15, 23, 42, 0.75)";
      el.style.boxShadow = isSelected
        ? `0 0 18px ${item.accent}44, inset 0 0 10px ${item.accent}22`
        : "none";
      el.style.transform = isSelected ? "translateX(3px) scale(1.01)" : "translateX(0) scale(1.0)";
    });
  }

  private activateSelected(): void {
    const item = this.items[this.selectedIndex];
    const opts = this.activeOptions;
    if (!item || !opts || item.disabled) return;

    if (item.id === "switch_mode") {
      const targetMode: "local" | "online" = opts.currentMode === "online" ? "local" : "online";
      this.close();
      opts.onSwitchMode(targetMode);
    } else if (item.id === "respawn") {
      this.close();
      opts.onRespawn();
    } else {
      this.close();
    }
  }

  public close(): void {
    if (this.keyListener) {
      window.removeEventListener("keydown", this.keyListener, { capture: true });
      this.keyListener = null;
    }
    if (this.pollRafId !== null) {
      window.cancelAnimationFrame(this.pollRafId);
      this.pollRafId = null;
    }
    this.lastNavDir = 0;
    this.nextNavRepeatAt = 0;
    this.awaitingConfirmRelease = false;
    this.prevConfirmPressed = false;
    this.awaitingCancelRelease = false;
    this.prevCancelPressed = false;
    this.awaitingMenuRelease = false;
    this.prevMenuPressed = false;
    this.targetGamepadIndex = null;
    this.closedAt = performance.now();

    if (this.containerEl) {
      this.containerEl.remove();
      this.containerEl = null;
    }
    this.activeOptions = null;
    this.items = [];
  }
}
