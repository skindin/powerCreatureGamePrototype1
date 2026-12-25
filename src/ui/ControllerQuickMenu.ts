/**
 * ControllerQuickMenu: Compact dark-glassmorphic quick menu triggered by the controller
 * Menu / Burger / Start button (Standard Gamepad API button index 9) OR keyboard Enter.
 * Supports per-player multi-instance rendering scoped strictly to the opening player's
 * split-screen viewport pane (matching Renderer.renderSplitScreen / ViewportLayout).
 * Actions: Switch Mode (Online/Local), Respawn, Remove Self, Remove Players (sub-view), Resume.
 */

import { CharacterSelectModal } from "./CharacterSelectModal.js";
import { getPlayerViewportRect, type PlayerViewportRect } from "./ViewportLayout.js";

export interface QuickMenuLocalPlayer {
  id: string;
  name: string;
  playerNumber: number;
  color: string;
  deviceLabel: string;
  isSelf: boolean;
}

export interface ControllerQuickMenuOptions {
  /** Unique key for this menu instance (e.g. "keyboard", "gamepad-0"). */
  playerId: string;
  /** Active player ID to scope the overlay rect to via getPlayerViewportRect, or null for full canvas. */
  scopeToViewportPlayerId?: string | null;
  playerNumber?: number;
  inputSource: "keyboard" | "gamepad";
  gamepadSlotIndex?: number | null;
  currentMode: "local" | "boomerang" | "online";
  canRespawn: boolean;
  canRemoveSelf: boolean;
  selfPlayerId?: string | null;
  playerLabel?: string;
  onSwitchMode: (targetMode: "local" | "online") => void;
  onRespawn: () => void;
  onRemoveSelf: () => void;
  getLocalPlayers: () => QuickMenuLocalPlayer[];
  onRemovePlayer: (playerId: string) => void;
  onClose?: () => void;
}

type QuickMenuItemId =
  | "switch_mode"
  | "respawn"
  | "remove_self"
  | "remove_players"
  | "remove_player_target"
  | "back"
  | "resume";

interface QuickMenuItem {
  id: QuickMenuItemId;
  icon: string;
  title: string;
  subtitle: string;
  accent: string;
  disabled?: boolean;
  badgeColor?: string;
  badgeText?: string;
  trailingLabel?: string;
  targetPlayerId?: string;
}

interface ActiveQuickMenu {
  key: string;
  options: ControllerQuickMenuOptions;
  containerEl: HTMLElement;
  cardEl: HTMLElement | null;
  view: "main" | "remove_players";
  items: QuickMenuItem[];
  selectedIndex: number;
  lastRect: PlayerViewportRect | null;
  lastDensity: "full" | "split" | "compact" | null;
  openedAt: number;
  lastNavDir: number;
  nextNavRepeatAt: number;
  awaitingConfirmRelease: boolean;
  prevConfirmPressed: boolean;
  awaitingCancelRelease: boolean;
  prevCancelPressed: boolean;
  awaitingMenuRelease: boolean;
  prevMenuPressed: boolean;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getFullCanvasRect(): PlayerViewportRect {
  const wrapper = (document.getElementById("canvas-wrapper") ||
    document.querySelector(".canvas-wrapper")) as HTMLElement | null;
  const canvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;

  const left = canvas ? canvas.offsetLeft : 0;
  const top = canvas ? canvas.offsetTop : 0;
  const width =
    canvas && canvas.offsetWidth > 0
      ? canvas.offsetWidth
      : wrapper && wrapper.clientWidth > 0
        ? wrapper.clientWidth
        : window.innerWidth;
  const height =
    canvas && canvas.offsetHeight > 0
      ? canvas.offsetHeight
      : wrapper && wrapper.clientHeight > 0
        ? wrapper.clientHeight
        : window.innerHeight;

  return {
    left,
    top,
    width,
    height,
    mode: "single",
    slotIndex: 0,
  };
}

export class ControllerQuickMenu {
  private static instance: ControllerQuickMenu | null = null;

  private activeMenus: Map<string, ActiveQuickMenu> = new Map();
  private closedAtByKey: Map<string, number> = new Map();
  private closedAtByGamepad: Map<number, number> = new Map();
  private keyboardClosedAt: number = 0;
  private lastClosedAt: number = 0;

  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  private resizeListener: (() => void) | null = null;
  private pollRafId: number | null = null;

  public static getInstance(): ControllerQuickMenu {
    if (!ControllerQuickMenu.instance) {
      ControllerQuickMenu.instance = new ControllerQuickMenu();
    }
    return ControllerQuickMenu.instance;
  }

  public isOpen(menuKey?: string): boolean {
    if (menuKey !== undefined) {
      return this.activeMenus.has(menuKey);
    }
    return this.activeMenus.size > 0;
  }

  public isOpenForGamepad(slotIndex: number): boolean {
    for (const menu of this.activeMenus.values()) {
      if (menu.options.inputSource === "gamepad" && menu.options.gamepadSlotIndex === slotIndex) {
        return true;
      }
    }
    return false;
  }

  public isOpenForKeyboard(): boolean {
    for (const menu of this.activeMenus.values()) {
      if (menu.options.inputSource === "keyboard") {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true while any menu is open OR during a short post-close grace window
   * so releasing confirm/cancel/menu as the overlay closes never leaks into gameplay actions.
   */
  public isSuppressingGameplayInput(now: number = performance.now()): boolean {
    return this.activeMenus.size > 0 || (this.lastClosedAt > 0 && now - this.lastClosedAt < 220);
  }

  public isSuppressingGameplayInputForGamepad(slotIndex: number, now: number = performance.now()): boolean {
    if (this.isOpenForGamepad(slotIndex)) return true;
    const closedAt = this.closedAtByGamepad.get(slotIndex) ?? 0;
    return closedAt > 0 && now - closedAt < 220;
  }

  public isSuppressingGameplayInputForKeyboard(now: number = performance.now()): boolean {
    if (this.isOpenForKeyboard()) return true;
    return this.keyboardClosedAt > 0 && now - this.keyboardClosedAt < 220;
  }

  public canOpenNow(menuKey?: string, now: number = performance.now()): boolean {
    if (menuKey !== undefined) {
      if (this.activeMenus.has(menuKey)) return false;
      const closedAt = this.closedAtByKey.get(menuKey) ?? 0;
      return closedAt === 0 || now - closedAt >= 240;
    }
    return !this.isOpen() && (this.lastClosedAt === 0 || now - this.lastClosedAt >= 240);
  }

  public canOpenNowForKeyboard(now: number = performance.now()): boolean {
    return !this.isOpenForKeyboard() && (this.keyboardClosedAt === 0 || now - this.keyboardClosedAt >= 240);
  }

  public canOpenNowForGamepad(slotIndex: number, now: number = performance.now()): boolean {
    if (this.isOpenForGamepad(slotIndex)) return false;
    const closedAt = this.closedAtByGamepad.get(slotIndex) ?? 0;
    return closedAt === 0 || now - closedAt >= 240;
  }

  private readGamepadForMenu(menu: ActiveQuickMenu): Gamepad | null {
    if (menu.options.inputSource !== "gamepad") return null;
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return null;
    }
    const slotIndex = menu.options.gamepadSlotIndex;
    if (typeof slotIndex !== "number") return null;
    const gamepads = navigator.getGamepads();
    const gp = gamepads[slotIndex];
    return gp && gp.connected ? gp : null;
  }

  private isButtonDown(gp: Gamepad | null, idx: number): boolean {
    if (!gp) return false;
    const b = gp.buttons[idx];
    if (!b) return false;
    return typeof b === "object" ? b.pressed || b.value > 0.35 : Number(b) > 0.35;
  }

  private readVerticalNavDir(gp: Gamepad | null, prevDir: number): number {
    if (!gp) return 0;
    let dir = 0;
    let inDeadzone = true;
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
    if (dir !== 0) return dir;
    return inDeadzone ? 0 : prevDir;
  }

  public open(options: ControllerQuickMenuOptions): void {
    const key = options.playerId;
    if (this.activeMenus.has(key)) {
      this.close(key);
      return;
    }

    const now = performance.now();
    const overlay = document.createElement("div");
    overlay.className = "controller-quick-menu-overlay";
    overlay.dataset.menuKey = key;
    overlay.style.cssText = `
      position: absolute;
      box-sizing: border-box;
      overflow: hidden;
      padding: 10px;
      background: rgba(8, 12, 24, 0.72);
      backdrop-filter: blur(5px);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 1050;
      user-select: none;
    `;

    const wrapper = document.getElementById("canvas-wrapper") || document.body;
    wrapper.appendChild(overlay);

    const menu: ActiveQuickMenu = {
      key,
      options,
      containerEl: overlay,
      cardEl: null,
      view: "main",
      items: [],
      selectedIndex: 0,
      lastRect: null,
      lastDensity: null,
      openedAt: now,
      lastNavDir: 0,
      nextNavRepeatAt: 0,
      awaitingConfirmRelease: false,
      prevConfirmPressed: false,
      awaitingCancelRelease: false,
      prevCancelPressed: false,
      awaitingMenuRelease: false,
      prevMenuPressed: false,
    };

    if (options.inputSource === "gamepad") {
      const gp = this.readGamepadForMenu(menu);
      const initConfirm = this.isButtonDown(gp, 0);
      const initCancel = this.isButtonDown(gp, 1);
      const initMenu = this.isButtonDown(gp, 9);
      menu.awaitingConfirmRelease = initConfirm;
      menu.prevConfirmPressed = initConfirm;
      menu.awaitingCancelRelease = initCancel;
      menu.prevCancelPressed = initCancel;
      menu.awaitingMenuRelease = initMenu;
      menu.prevMenuPressed = initMenu;
      menu.lastNavDir = this.readVerticalNavDir(gp, 0);
      menu.nextNavRepeatAt = menu.lastNavDir !== 0 ? now + 340 : 0;
    }

    // Click backdrop to close only this menu instance
    overlay.addEventListener("mousedown", (e) => {
      if (e.target === overlay) {
        e.preventDefault();
        e.stopPropagation();
        this.close(menu.key);
      }
    });

    this.activeMenus.set(key, menu);
    this.syncMenuRect(menu);
    this.renderMenuContent(menu);
    this.ensureLoopsRunning();
  }

  private buildItems(menu: ActiveQuickMenu): QuickMenuItem[] {
    const opts = menu.options;
    if (menu.view === "remove_players") {
      const players = opts.getLocalPlayers();
      const playerItems: QuickMenuItem[] = players.map((p) => ({
        id: "remove_player_target",
        icon: "",
        badgeColor: p.color || "#f43f5e",
        badgeText: `P${p.playerNumber}`,
        title: `${p.name}${p.isSelf ? " (You)" : ""}`,
        subtitle: p.deviceLabel,
        trailingLabel: "✕ Remove",
        accent: p.color || "#f43f5e",
        targetPlayerId: p.id,
      }));
      playerItems.push({
        id: "back",
        icon: "←",
        title: "Back",
        subtitle: "Return to Quick Menu",
        accent: "#94a3b8",
      });
      return playerItems;
    }

    const isOnline = opts.currentMode === "online";
    const targetMode: "local" | "online" = isOnline ? "local" : "online";
    const localPlayerCount = opts.getLocalPlayers().length;

    return [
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
        subtitle: opts.canRespawn
          ? "Respawn your character & choose creature"
          : "Spawn into the arena first to respawn",
        accent: "#a855f7",
        disabled: !opts.canRespawn,
      },
      {
        id: "remove_self",
        icon: "🚪",
        title: "Remove Self",
        subtitle: opts.canRemoveSelf
          ? "Remove your character & disconnect your device"
          : "No active character connected for this device",
        accent: "#f43f5e",
        disabled: !opts.canRemoveSelf,
      },
      {
        id: "remove_players",
        icon: "👥",
        title: "Remove Players",
        subtitle:
          localPlayerCount > 0
            ? `Remove any local player (${localPlayerCount} active)`
            : "No active local players to remove",
        accent: "#fb923c",
        disabled: localPlayerCount === 0,
      },
      {
        id: "resume",
        icon: "▶",
        title: "Resume Game",
        subtitle: "Close menu and return to play",
        accent: "#94a3b8",
      },
    ];
  }

  private renderMenuContent(menu: ActiveQuickMenu): void {
    const opts = menu.options;
    const density = menu.lastDensity || "full";
    const isCompact = density === "compact";
    const isSplit = density === "split";

    menu.items = this.buildItems(menu);
    if (menu.selectedIndex >= menu.items.length) {
      menu.selectedIndex = Math.max(0, menu.items.length - 1);
    }
    if (menu.selectedIndex < 0) {
      menu.selectedIndex = 0;
    }

    const isOnline = opts.currentMode === "online";
    const modeBadgeBg = isOnline ? "rgba(34, 211, 238, 0.16)" : "rgba(245, 158, 11, 0.16)";
    const modeBadgeBorder = isOnline ? "rgba(34, 211, 238, 0.55)" : "rgba(245, 158, 11, 0.55)";
    const modeBadgeColor = isOnline ? "#67e8f9" : "#fcd34d";
    const modeBadgeText = isOnline
      ? "🌐 ONLINE"
      : opts.currentMode === "boomerang"
        ? "🪃 BOOMERANG"
        : "🏠 LOCAL";

    const cardPadding = isCompact ? "10px 11px" : isSplit ? "14px" : "18px";
    const cardGap = isCompact ? "6px" : isSplit ? "8px" : "11px";
    const cardWidth = isCompact ? "min(330px, 100%)" : "min(370px, 100%)";
    const itemPad = isCompact ? "7px 10px" : isSplit ? "9px 12px" : "10px 13px";
    const itemTitleSize = isCompact ? "0.80rem" : isSplit ? "0.88rem" : "0.93rem";
    const itemSubSize = isCompact ? "0.63rem" : "0.70rem";
    const iconSize = isCompact ? "1.1rem" : "1.35rem";
    const iconWidth = isCompact ? "24px" : "30px";
    const headerTitleSize = isCompact ? "0.88rem" : "1.02rem";

    const isRemoveView = menu.view === "remove_players";
    const headerTitle = isRemoveView ? "👥 Remove Players" : "☰ Quick Menu";
    const headerSubtitle = isRemoveView
      ? "Select a local player to remove their character & device"
      : opts.playerLabel
        ? opts.playerLabel
        : "";

    const localPlayerCount = isRemoveView ? menu.items.length - 1 : 0;
    const emptyPlayersHtml =
      isRemoveView && localPlayerCount === 0
        ? `<div style="text-align: center; font-size: ${itemSubSize}; color: #64748b; padding: 10px 6px; border: 1px dashed rgba(148,163,184,0.22); border-radius: 8px;">No active local players remaining.</div>`
        : "";

    const itemsHtml = menu.items
      .map((item, idx) => {
        const leadingHtml = item.badgeText
          ? `<span style="
              display: inline-flex;
              align-items: center;
              justify-content: center;
              min-width: ${isCompact ? "28px" : "34px"};
              height: ${isCompact ? "22px" : "26px"};
              padding: 0 5px;
              border-radius: 6px;
              background: ${escapeHtml(item.badgeColor || "#f43f5e")};
              color: #0b1120;
              font-size: ${isCompact ? "0.68rem" : "0.76rem"};
              font-weight: 900;
              flex-shrink: 0;
              box-shadow: 0 0 8px ${escapeHtml(item.badgeColor || "#f43f5e")}66;
            ">${escapeHtml(item.badgeText)}</span>`
          : `<span style="font-size: ${iconSize}; width: ${iconWidth}; text-align: center; flex-shrink: 0;">${item.icon}</span>`;

        const trailingHtml = item.trailingLabel
          ? `<span style="
              font-size: ${isCompact ? "0.62rem" : "0.69rem"};
              font-weight: 700;
              padding: ${isCompact ? "3px 6px" : "4px 8px"};
              border-radius: 6px;
              background: rgba(244, 63, 94, 0.16);
              border: 1px solid rgba(244, 63, 94, 0.45);
              color: #fda4af;
              flex-shrink: 0;
              white-space: nowrap;
            ">${escapeHtml(item.trailingLabel)}</span>`
          : "";

        return `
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
              gap: ${isCompact ? "8px" : "11px"};
              text-align: left;
              padding: ${itemPad};
              border-radius: 9px;
              border: 2px solid rgba(148, 163, 184, 0.22);
              background: rgba(15, 23, 42, 0.75);
              color: ${item.disabled ? "#64748b" : "#f8fafc"};
              cursor: ${item.disabled ? "not-allowed" : "pointer"};
              opacity: ${item.disabled ? "0.55" : "1"};
              transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;
              font-family: inherit;
              box-sizing: border-box;
            "
          >
            ${leadingHtml}
            <span style="display: flex; flex-direction: column; gap: 1px; flex: 1; min-width: 0;">
              <span style="font-size: ${itemTitleSize}; font-weight: 700; letter-spacing: 0.2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(item.title)}</span>
              <span style="font-size: ${itemSubSize}; color: #94a3b8; line-height: 1.2; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(item.subtitle)}</span>
            </span>
            ${trailingHtml}
          </button>
        `;
      })
      .join("");

    const footerHtml =
      opts.inputSource === "keyboard"
        ? `<span><strong style="color: #cbd5e1;">↑↓ / WS</strong> Navigate</span>
           <span><strong style="color: #cbd5e1;">Enter / Space</strong> Select</span>
           <span><strong style="color: #cbd5e1;">Esc</strong> ${isRemoveView ? "Back" : "Close"}</span>`
        : `<span><strong style="color: #cbd5e1;">↕</strong> Navigate</span>
           <span><strong style="color: #cbd5e1;">(A)</strong> Select</span>
           <span><strong style="color: #cbd5e1;">(B)</strong> ${isRemoveView ? "Back" : "Close"}</span>
           <span><strong style="color: #cbd5e1;">☰</strong> Close</span>`;

    menu.containerEl.innerHTML = `
      <div class="cqm-card" style="
        width: ${cardWidth};
        max-height: 100%;
        overflow-y: auto;
        box-sizing: border-box;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(148, 163, 184, 0.3);
        border-radius: ${isCompact ? "11px" : "14px"};
        padding: ${cardPadding};
        box-shadow: 0 18px 50px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
        display: flex;
        flex-direction: column;
        gap: ${cardGap};
      ">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-bottom: ${isCompact ? "5px" : "7px"}; border-bottom: 1px solid rgba(148, 163, 184, 0.18);">
          <div style="display: flex; flex-direction: column; gap: 1px; min-width: 0;">
            <div style="font-size: ${headerTitleSize}; font-weight: 800; color: #f8fafc; letter-spacing: 0.4px;">
              ${headerTitle}
            </div>
            ${headerSubtitle ? `<div style="font-size: ${isCompact ? "0.62rem" : "0.68rem"}; color: #94a3b8; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(headerSubtitle)}</div>` : ""}
          </div>
          <span style="
            font-size: ${isCompact ? "0.58rem" : "0.66rem"};
            font-weight: 800;
            letter-spacing: 0.5px;
            padding: ${isCompact ? "2px 6px" : "3px 8px"};
            border-radius: 999px;
            background: ${modeBadgeBg};
            border: 1px solid ${modeBadgeBorder};
            color: ${modeBadgeColor};
            flex-shrink: 0;
          ">${modeBadgeText}</span>
        </div>

        <div style="display: flex; flex-direction: column; gap: ${isCompact ? "5px" : "7px"};">
          ${emptyPlayersHtml}
          ${itemsHtml}
        </div>

        <div style="display: flex; flex-wrap: wrap; justify-content: center; gap: ${isCompact ? "6px 10px" : "6px 12px"}; padding-top: ${isCompact ? "4px" : "6px"}; border-top: 1px solid rgba(148, 163, 184, 0.14); font-size: ${isCompact ? "0.61rem" : "0.69rem"}; color: #94a3b8;">
          ${footerHtml}
        </div>
      </div>
    `;

    menu.cardEl = menu.containerEl.querySelector(".cqm-card") as HTMLElement | null;

    const buttons = menu.containerEl.querySelectorAll(".cqm-item");
    buttons.forEach((btn, idx) => {
      btn.addEventListener("mouseenter", () => {
        menu.selectedIndex = idx;
        this.updateItemStyles(menu);
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        menu.selectedIndex = idx;
        this.activateSelected(menu);
      });
    });

    this.updateItemStyles(menu);
  }

  private syncMenuRect(menu: ActiveQuickMenu): void {
    const scopeId = menu.options.scopeToViewportPlayerId;
    const rect =
      scopeId && scopeId.length > 0
        ? getPlayerViewportRect(scopeId, menu.options.playerNumber)
        : getFullCanvasRect();

    const prev = menu.lastRect;
    const rectChanged =
      !prev ||
      prev.left !== rect.left ||
      prev.top !== rect.top ||
      prev.width !== rect.width ||
      prev.height !== rect.height ||
      prev.mode !== rect.mode;

    if (!rectChanged) return;

    menu.lastRect = rect;
    const s = menu.containerEl.style;
    s.left = `${rect.left}px`;
    s.top = `${rect.top}px`;
    s.width = `${rect.width}px`;
    s.height = `${rect.height}px`;

    const density: "full" | "split" | "compact" =
      rect.mode === "quad" || rect.height < 420 || rect.width < 430
        ? "compact"
        : rect.mode === "split2" || rect.width < 640
          ? "split"
          : "full";

    menu.containerEl.dataset.density = density;
    if (menu.lastDensity !== null && menu.lastDensity !== density) {
      menu.lastDensity = density;
      this.renderMenuContent(menu);
    } else {
      menu.lastDensity = density;
    }
  }

  private moveSelection(menu: ActiveQuickMenu, delta: number): void {
    if (menu.items.length === 0) return;
    menu.selectedIndex = (menu.selectedIndex + delta + menu.items.length) % menu.items.length;
    this.updateItemStyles(menu);
  }

  private updateItemStyles(menu: ActiveQuickMenu): void {
    const buttons = menu.containerEl.querySelectorAll(".cqm-item");
    buttons.forEach((btn, idx) => {
      const el = btn as HTMLElement;
      const item = menu.items[idx];
      if (!item) return;
      const isSelected = idx === menu.selectedIndex;
      el.style.borderColor = isSelected ? item.accent : "rgba(148, 163, 184, 0.22)";
      el.style.background = isSelected ? "rgba(30, 41, 59, 0.96)" : "rgba(15, 23, 42, 0.75)";
      el.style.boxShadow = isSelected
        ? `0 0 16px ${item.accent}44, inset 0 0 10px ${item.accent}22`
        : "none";
      el.style.transform = isSelected ? "translateX(2px) scale(1.01)" : "translateX(0) scale(1.0)";
    });
  }

  private activateSelected(menu: ActiveQuickMenu): void {
    const item = menu.items[menu.selectedIndex];
    const opts = menu.options;
    if (!item || item.disabled) return;

    if (item.id === "switch_mode") {
      const targetMode: "local" | "online" = opts.currentMode === "online" ? "local" : "online";
      this.close(menu.key);
      opts.onSwitchMode(targetMode);
    } else if (item.id === "respawn") {
      this.close(menu.key);
      opts.onRespawn();
    } else if (item.id === "remove_self") {
      this.close(menu.key);
      opts.onRemoveSelf();
    } else if (item.id === "remove_players") {
      menu.view = "remove_players";
      menu.selectedIndex = 0;
      this.renderMenuContent(menu);
    } else if (item.id === "remove_player_target") {
      const targetId = item.targetPlayerId;
      if (!targetId) return;
      const removingSelf = Boolean(opts.selfPlayerId && targetId === opts.selfPlayerId);
      if (removingSelf) {
        this.close(menu.key);
        opts.onRemovePlayer(targetId);
      } else {
        opts.onRemovePlayer(targetId);
        // If this menu is still open after removal, refresh list and viewport rect immediately
        if (this.activeMenus.get(menu.key) === menu) {
          this.syncMenuRect(menu);
          this.renderMenuContent(menu);
        }
      }
    } else if (item.id === "back") {
      menu.view = "main";
      menu.selectedIndex = 0;
      this.renderMenuContent(menu);
    } else {
      this.close(menu.key);
    }
  }

  private ensureLoopsRunning(): void {
    if (!this.keyListener) {
      this.keyListener = (e: KeyboardEvent) => {
        let kbMenu: ActiveQuickMenu | null = null;
        for (const m of this.activeMenus.values()) {
          if (m.options.inputSource === "keyboard") {
            kbMenu = m;
            break;
          }
        }
        if (!kbMenu) return;

        if (e.code === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (kbMenu.view === "remove_players") {
            kbMenu.view = "main";
            kbMenu.selectedIndex = 0;
            this.renderMenuContent(kbMenu);
          } else {
            this.close(kbMenu.key);
          }
        } else if (e.code === "Backspace") {
          if (kbMenu.view === "remove_players") {
            e.preventDefault();
            e.stopPropagation();
            kbMenu.view = "main";
            kbMenu.selectedIndex = 0;
            this.renderMenuContent(kbMenu);
          }
        } else if (e.code === "ArrowUp" || e.code === "KeyW") {
          e.preventDefault();
          e.stopPropagation();
          this.moveSelection(kbMenu, -1);
        } else if (e.code === "ArrowDown" || e.code === "KeyS") {
          e.preventDefault();
          e.stopPropagation();
          this.moveSelection(kbMenu, 1);
        } else if (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat || performance.now() - kbMenu.openedAt < 80) return;
          this.activateSelected(kbMenu);
        }
      };
      window.addEventListener("keydown", this.keyListener, { capture: true });
    }

    if (!this.resizeListener) {
      this.resizeListener = () => {
        for (const menu of this.activeMenus.values()) {
          this.syncMenuRect(menu);
        }
      };
      window.addEventListener("resize", this.resizeListener);
    }

    if (this.pollRafId === null) {
      const tick = () => {
        if (this.activeMenus.size === 0) {
          this.pollRafId = null;
          return;
        }
        const now = performance.now();
        const isHiddenOrUnfocused =
          typeof document !== "undefined" && (document.hidden || !document.hasFocus());
        const charSelect = CharacterSelectModal.getInstance();

        for (const menu of Array.from(this.activeMenus.values())) {
          // Verify still open in case a prior iteration closed it
          if (this.activeMenus.get(menu.key) !== menu) continue;

          // Keep overlay aligned to its split-screen pane if players join/leave or canvas resizes
          this.syncMenuRect(menu);

          if (menu.options.inputSource === "gamepad") {
            const slotIdx = menu.options.gamepadSlotIndex;
            if (typeof slotIdx === "number" && charSelect.isOpenForGamepad(slotIdx)) {
              this.close(menu.key);
              continue;
            }
            const gp = this.readGamepadForMenu(menu);
            if (isHiddenOrUnfocused) {
              menu.prevMenuPressed = this.isButtonDown(gp, 9);
              menu.prevCancelPressed = this.isButtonDown(gp, 1);
              menu.prevConfirmPressed = this.isButtonDown(gp, 0);
              menu.lastNavDir = 0;
              menu.nextNavRepeatAt = 0;
              continue;
            }

            // 1. Menu / Burger button (button 9) toggles menu closed on fresh press
            const menuDown = this.isButtonDown(gp, 9);
            if (menu.awaitingMenuRelease) {
              if (!menuDown) menu.awaitingMenuRelease = false;
              menu.prevMenuPressed = menuDown;
            } else {
              const cleanMenuEdge = menuDown && !menu.prevMenuPressed && now - menu.openedAt >= 150;
              menu.prevMenuPressed = menuDown;
              if (cleanMenuEdge) {
                this.close(menu.key);
                continue;
              }
            }

            // 2. B / Circle (button 1) goes back from Remove Players or closes menu on fresh press
            const cancelDown = this.isButtonDown(gp, 1);
            if (menu.awaitingCancelRelease) {
              if (!cancelDown) menu.awaitingCancelRelease = false;
              menu.prevCancelPressed = cancelDown;
            } else {
              const cleanCancelEdge = cancelDown && !menu.prevCancelPressed && now - menu.openedAt >= 120;
              menu.prevCancelPressed = cancelDown;
              if (cleanCancelEdge) {
                if (menu.view === "remove_players") {
                  menu.view = "main";
                  menu.selectedIndex = 0;
                  this.renderMenuContent(menu);
                } else {
                  this.close(menu.key);
                }
                continue;
              }
            }

            // 3. A / Cross (button 0) activates selected option on fresh press
            const confirmDown = this.isButtonDown(gp, 0);
            if (menu.awaitingConfirmRelease) {
              if (!confirmDown) menu.awaitingConfirmRelease = false;
              menu.prevConfirmPressed = confirmDown;
            } else {
              const cleanConfirmEdge = confirmDown && !menu.prevConfirmPressed && now - menu.openedAt >= 120;
              menu.prevConfirmPressed = confirmDown;
              if (cleanConfirmEdge) {
                this.activateSelected(menu);
                continue;
              }
            }

            // 4. Vertical D-Pad / Left Stick navigation with smooth repeat
            const navDir = this.readVerticalNavDir(gp, menu.lastNavDir);
            if (navDir !== 0) {
              if (navDir !== menu.lastNavDir) {
                this.moveSelection(menu, navDir);
                menu.nextNavRepeatAt = now + 340;
              } else if (now >= menu.nextNavRepeatAt) {
                this.moveSelection(menu, navDir);
                menu.nextNavRepeatAt = now + 150;
              }
            } else {
              menu.nextNavRepeatAt = 0;
            }
            menu.lastNavDir = navDir;
          } else {
            // Keyboard menu closes if CharacterSelectModal opens for keyboard
            if (charSelect.isOpen("keyboard")) {
              this.close(menu.key);
              continue;
            }
          }
        }

        if (this.activeMenus.size > 0) {
          this.pollRafId = window.requestAnimationFrame(tick);
        } else {
          this.pollRafId = null;
        }
      };
      this.pollRafId = window.requestAnimationFrame(tick);
    }
  }

  private teardownLoopsIfEmpty(): void {
    if (this.activeMenus.size > 0) return;
    if (this.keyListener) {
      window.removeEventListener("keydown", this.keyListener, { capture: true });
      this.keyListener = null;
    }
    if (this.resizeListener) {
      window.removeEventListener("resize", this.resizeListener);
      this.resizeListener = null;
    }
    if (this.pollRafId !== null) {
      window.cancelAnimationFrame(this.pollRafId);
      this.pollRafId = null;
    }
  }

  public close(menuKey?: string): void {
    if (menuKey === undefined) {
      for (const k of Array.from(this.activeMenus.keys())) {
        this.close(k);
      }
      return;
    }

    const menu = this.activeMenus.get(menuKey);
    if (!menu) return;

    this.activeMenus.delete(menuKey);
    const now = performance.now();
    this.closedAtByKey.set(menuKey, now);
    this.lastClosedAt = now;
    if (menu.options.inputSource === "gamepad" && typeof menu.options.gamepadSlotIndex === "number") {
      this.closedAtByGamepad.set(menu.options.gamepadSlotIndex, now);
    } else if (menu.options.inputSource === "keyboard") {
      this.keyboardClosedAt = now;
    }

    menu.containerEl.remove();
    this.teardownLoopsIfEmpty();
    menu.options.onClose?.();
  }

  public closeByPlayerId(playerId: string): void {
    for (const [k, menu] of Array.from(this.activeMenus.entries())) {
      if (
        k === playerId ||
        menu.options.selfPlayerId === playerId ||
        menu.options.scopeToViewportPlayerId === playerId
      ) {
        this.close(k);
      }
    }
  }
}
