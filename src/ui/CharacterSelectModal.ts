import { getPlayerViewportRect, type PlayerViewportRect } from "./ViewportLayout.js";

/**
 * CharacterSelectModal: Per-player, viewport-scoped selection window for picking creature archetypes.
 * Players choose between Laser Goat, Speed Ball, Bulker, and Telepath Hummingbird.
 * In split-screen, each player's selector only occupies that player's viewport pane and only
 * listens to that player's assigned input device so live players in other panes stay unobstructed.
 */
export interface CharacterSelectOptions {
  playerNumber: number;
  playerId: string;
  initialPrefabId?: string;
  allowCancel?: boolean;
  onSelect: (prefabId: string) => void;
  onCancel?: () => void;
}

const CREATURE_CHOICES = [
  "prefab_player",
  "prefab_speed_ball",
  "prefab_grower_character",
  "prefab_flyer_character",
] as const;

interface CreatureCardSpec {
  prefabId: (typeof CREATURE_CHOICES)[number];
  name: string;
  emoji: string;
  accent: string;
  accentRgb: string;
  btnBg: string;
  desc: string;
  stats: Array<{ label: string; value: string; bgText: string }>;
}

const CREATURE_CARDS: CreatureCardSpec[] = [
  {
    prefabId: "prefab_player",
    name: "Laser Goat",
    emoji: "☢️",
    accent: "#fbbf24",
    accentRgb: "245, 158, 11",
    btnBg: "#d97706",
    desc: "Agile wall-climbing skirmisher with foot grip and a sustained high-power thermal laser beam.",
    stats: [
      { label: "Drive", value: "Ground Locomotion", bgText: "#fde68a" },
      { label: "Abilities", value: "Thermal Laser Beam & Wall Climbing", bgText: "#fde68a" },
      { label: "Bounciness", value: "Low (0.15)", bgText: "#fde68a" },
    ],
  },
  {
    prefabId: "prefab_speed_ball",
    name: "Speed Ball",
    emoji: "🛞",
    accent: "#38bdf8",
    accentRgb: "56, 189, 248",
    btnBg: "#0284c7",
    desc: "Heavy spherical juggernaut driven by roll torque. Slams foes at high speed and rebounds effortlessly.",
    stats: [
      { label: "Drive", value: "3D Angular Roll Torque", bgText: "#bae6fd" },
      { label: "Combat", value: "High-Speed Ramming & Free Roll", bgText: "#bae6fd" },
      { label: "Bounciness", value: "Ultra Bouncy (0.85)", bgText: "#bae6fd" },
    ],
  },
  {
    prefabId: "prefab_grower_character",
    name: "Bulker",
    emoji: "💪",
    accent: "#34d399",
    accentRgb: "16, 185, 129",
    btnBg: "#059669",
    desc: "Metabolic creature that dynamically grows in size, mass, reach, and power as it eats and stores energy.",
    stats: [
      { label: "Growth", value: "Scale With Energy (0.5x – 2.75x)", bgText: "#a7f3d0" },
      { label: "Combat", value: "Heavy Melee & Projectile Vomit", bgText: "#a7f3d0" },
      { label: "Scaling", value: "Mass, Size, Reach & Power", bgText: "#a7f3d0" },
    ],
  },
  {
    prefabId: "prefab_flyer_character",
    name: "Telepath Hummingbird",
    emoji: "🪄",
    accent: "#c084fc",
    accentRgb: "168, 85, 247",
    btnBg: "#9333ea",
    desc: "Telekinetic flyer with remote object levitation, remote gun firing, and 0 W gravity-powered gliding.",
    stats: [
      { label: "Flight", value: "Agile 3D Flight & 0 W Glide", bgText: "#e9d5ff" },
      { label: "Telekinesis", value: "Remote Grab, Fling & Gun Fire", bgText: "#e9d5ff" },
      { label: "Profile", value: "Glass Cannon (85 HP) · Dies at 0 J Energy", bgText: "#e9d5ff" },
    ],
  },
];

interface ActiveSelectModal {
  key: string;
  options: CharacterSelectOptions;
  containerEl: HTMLElement;
  selectedIndex: number;
  openedAt: number;
  targetGamepadIndex: number | null;
  acceptsKeyboard: boolean;
  awaitingConfirmRelease: boolean;
  prevConfirmPressed: boolean;
  awaitingCancelRelease: boolean;
  prevCancelPressed: boolean;
  lastGamepadNavX: number;
  lastGamepadNavY: number;
  nextNavRepeatAt: number;
  lastRect: PlayerViewportRect | null;
  lastRectSyncAt: number;
  isGridLayout: boolean;
}

export class CharacterSelectModal {
  private static readonly CANCEL_SUPPRESS_MS = 240;
  private static instance: CharacterSelectModal | null = null;
  private activeModals: Map<string, ActiveSelectModal> = new Map();
  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  private pollRafId: number | null = null;
  private cancelClosedAtByGamepad: Map<number, number> = new Map();
  private keyboardCancelClosedAt: number = 0;

  public static getInstance(): CharacterSelectModal {
    if (!CharacterSelectModal.instance) {
      CharacterSelectModal.instance = new CharacterSelectModal();
    }
    return CharacterSelectModal.instance;
  }

  public isOpen(playerId?: string): boolean {
    if (playerId) return this.activeModals.has(playerId);
    return this.activeModals.size > 0;
  }

  public isOpenForGamepad(slotIndex: number): boolean {
    const directKey = `gamepad-${slotIndex}`;
    if (this.activeModals.has(directKey)) return true;
    for (const m of this.activeModals.values()) {
      if (m.targetGamepadIndex === slotIndex) return true;
    }
    return false;
  }

  public isOpenForKeyboard(): boolean {
    for (const m of this.activeModals.values()) {
      if (m.acceptsKeyboard) return true;
    }
    return false;
  }

  public isSuppressingCancelButton(slotIndex: number): boolean {
    if (this.isOpenForGamepad(slotIndex)) return true;
    const closedAt = this.cancelClosedAtByGamepad.get(slotIndex) ?? -Infinity;
    return performance.now() - closedAt < CharacterSelectModal.CANCEL_SUPPRESS_MS;
  }

  public isSuppressingGameplayInputForGamepad(slotIndex: number): boolean {
    return this.isSuppressingCancelButton(slotIndex);
  }

  public isSuppressingGameplayInputForKeyboard(): boolean {
    if (this.isOpenForKeyboard()) return true;
    return performance.now() - this.keyboardCancelClosedAt < CharacterSelectModal.CANCEL_SUPPRESS_MS;
  }

  private readGamepadForSlot(slotIndex: number): Gamepad | null {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return null;
    }
    const gamepads = navigator.getGamepads();
    const target = gamepads[slotIndex];
    return target && target.connected ? target : null;
  }

  private isConfirmButtonPressed(gp: Gamepad | null): boolean {
    return Boolean(gp && gp.buttons[0]?.pressed);
  }

  private isCancelButtonPressed(gp: Gamepad | null): boolean {
    return Boolean(gp && gp.buttons[1]?.pressed);
  }

  private readNavAxes(
    gp: Gamepad | null,
    prevX: number,
    prevY: number
  ): { dx: number; dy: number } {
    if (!gp) return { dx: 0, dy: 0 };

    const dpadLeft = Boolean(gp.buttons[14]?.pressed);
    const dpadRight = Boolean(gp.buttons[15]?.pressed);
    const dpadUp = Boolean(gp.buttons[12]?.pressed);
    const dpadDown = Boolean(gp.buttons[13]?.pressed);
    const lbPressed = Boolean(gp.buttons[4]?.pressed);
    const rbPressed = Boolean(gp.buttons[5]?.pressed);
    const stickX = gp.axes[0] ?? 0;
    const stickY = gp.axes[1] ?? 0;

    let dx = 0;
    let xNeutral = true;
    if (dpadLeft || lbPressed || stickX < -0.45) {
      dx = -1;
      xNeutral = false;
    } else if (dpadRight || rbPressed || stickX > 0.45) {
      dx = 1;
      xNeutral = false;
    } else if (Math.abs(stickX) >= 0.25) {
      xNeutral = false;
    }
    const finalDx = dx !== 0 ? dx : xNeutral ? 0 : prevX;

    let dy = 0;
    let yNeutral = true;
    if (dpadUp || stickY < -0.45) {
      dy = -1;
      yNeutral = false;
    } else if (dpadDown || stickY > 0.45) {
      dy = 1;
      yNeutral = false;
    } else if (Math.abs(stickY) >= 0.25) {
      yNeutral = false;
    }
    const finalDy = dy !== 0 ? dy : yNeutral ? 0 : prevY;

    return { dx: finalDx, dy: finalDy };
  }

  public open(options: CharacterSelectOptions): void {
    const pid = options.playerId || `player-${options.playerNumber}`;
    if (this.activeModals.has(pid)) {
      this.close(pid);
    }

    const initialIdx = options.initialPrefabId
      ? (CREATURE_CHOICES as readonly string[]).indexOf(options.initialPrefabId)
      : -1;
    const selectedIndex = initialIdx >= 0 ? initialIdx : 0;
    const openedAt = performance.now();

    const gpMatch = /^gamepad-(\d+)$/.exec(pid);
    const targetGamepadIndex = gpMatch ? parseInt(gpMatch[1], 10) : null;
    const acceptsKeyboard = targetGamepadIndex === null;

    const initialGp = targetGamepadIndex !== null ? this.readGamepadForSlot(targetGamepadIndex) : null;
    const initiallyHeldConfirm = this.isConfirmButtonPressed(initialGp);
    const initiallyHeldCancel = this.isCancelButtonPressed(initialGp);
    const initNav = this.readNavAxes(initialGp, 0, 0);

    const wrapper =
      (document.getElementById("canvas-wrapper") ||
        document.querySelector(".canvas-wrapper") ||
        document.body) as HTMLElement;

    const overlay = document.createElement("div");
    overlay.className = "char-select-viewport-overlay";
    overlay.dataset.playerId = pid;

    const cardsHtml = CREATURE_CARDS.map((card, idx) => {
      const statsHtml = card.stats
        .map(
          (st) => `
          <div class="cs-stat-pill" style="color: ${st.bgText};">
            <span class="cs-stat-label">${st.label}:</span> ${st.value}
          </div>
        `
        )
        .join("");
      return `
        <div class="creature-card" data-index="${idx}" data-prefab-id="${card.prefabId}" style="--card-accent: ${card.accent}; --card-accent-rgb: ${card.accentRgb};">
          <div class="cs-card-emoji">${card.emoji}</div>
          <h3 class="cs-card-title" style="color: ${card.accent};">${card.name}</h3>
          <div class="cs-card-desc">${card.desc}</div>
          <div class="cs-card-stats">${statsHtml}</div>
          <button type="button" class="select-btn" style="background: ${card.btnBg};">Choose ${card.name}</button>
        </div>
      `;
    }).join("");

    const cancelHint = options.allowCancel
      ? targetGamepadIndex !== null
        ? `<span>•</span><span>↩️ <b>(B)</b> Cancel</span>`
        : `<span>•</span><span>↩️ <b>Esc</b> Cancel</span>`
      : "";
    const navHint =
      pid === "touch"
        ? `<span>📱 <b>Tap a Creature to Enter Arena</b></span>`
        : targetGamepadIndex !== null
          ? `<span>🎮 <b>Stick / D-Pad / LB·RB</b></span><span>•</span><span>✅ <b>(A)</b> to Pick</span>${cancelHint}`
          : `<span>⌨️ <b>WASD / Arrows</b></span><span>•</span><span>✅ <b>Enter / Space / Click</b></span>${cancelHint}`;

    overlay.innerHTML = `
      <div class="cs-inner">
        <div class="cs-header">
          <div class="cs-player-tag">Player ${options.playerNumber}</div>
          <h2 class="cs-heading">Choose Your Creature</h2>
          <p class="cs-sub">Select your combat archetype to enter the arena</p>
        </div>
        <div class="cs-cards-grid">
          ${cardsHtml}
        </div>
        <div class="cs-footer-hint">
          ${navHint}
        </div>
      </div>
    `;

    wrapper.appendChild(overlay);

    const modal: ActiveSelectModal = {
      key: pid,
      options,
      containerEl: overlay,
      selectedIndex,
      openedAt,
      targetGamepadIndex,
      acceptsKeyboard,
      awaitingConfirmRelease: initiallyHeldConfirm,
      prevConfirmPressed: initiallyHeldConfirm,
      awaitingCancelRelease: initiallyHeldCancel,
      prevCancelPressed: initiallyHeldCancel,
      lastGamepadNavX: initNav.dx,
      lastGamepadNavY: initNav.dy,
      nextNavRepeatAt: initNav.dx !== 0 || initNav.dy !== 0 ? openedAt + 360 : 0,
      lastRect: null,
      lastRectSyncAt: openedAt,
      isGridLayout: false,
    };

    this.activeModals.set(pid, modal);
    this.syncModalRect(modal);
    this.updateCardStyles(modal);

    // Mouse / touch click bindings scoped strictly to this modal's cards
    const cards = overlay.querySelectorAll(".creature-card");
    cards.forEach((card) => {
      card.addEventListener("click", (e) => {
        e.stopPropagation();
        if (performance.now() - modal.openedAt < 280) return;
        const prefabId = (card as HTMLElement).dataset.prefabId;
        if (prefabId) {
          this.confirmChoice(pid, prefabId);
        }
      });
      card.addEventListener("mouseenter", () => {
        const idx = parseInt((card as HTMLElement).dataset.index ?? "0", 10);
        modal.selectedIndex = idx;
        this.updateCardStyles(modal);
      });
    });

    this.ensureListenersRunning();
  }

  private moveSelection(modal: ActiveSelectModal, dx: number, dy: number): void {
    const count = CREATURE_CHOICES.length;
    if (modal.isGridLayout && dy !== 0) {
      // 2x2 grid navigation
      const row = Math.floor(modal.selectedIndex / 2);
      const col = modal.selectedIndex % 2;
      const nextRow = (row + dy + 2) % 2;
      modal.selectedIndex = (nextRow * 2 + col) % count;
    } else if (dx !== 0) {
      modal.selectedIndex = (modal.selectedIndex + dx + count) % count;
    } else if (dy !== 0) {
      modal.selectedIndex = (modal.selectedIndex + dy + count) % count;
    }
    this.updateCardStyles(modal);
  }

  private syncModalRect(modal: ActiveSelectModal): void {
    const rect = getPlayerViewportRect(modal.options.playerId, modal.options.playerNumber);
    const prev = modal.lastRect;
    if (
      prev &&
      prev.left === rect.left &&
      prev.top === rect.top &&
      prev.width === rect.width &&
      prev.height === rect.height &&
      prev.mode === rect.mode
    ) {
      return;
    }
    modal.lastRect = rect;
    const s = modal.containerEl.style;
    s.left = `${rect.left}px`;
    s.top = `${rect.top}px`;
    s.width = `${rect.width}px`;
    s.height = `${rect.height}px`;

    const density =
      rect.mode === "quad" || rect.height < 360 || rect.width < 430
        ? "compact"
        : rect.mode === "split2" || rect.width < 760 || rect.height < 480
          ? "split"
          : "full";
    modal.containerEl.dataset.density = density;
    modal.isGridLayout = density !== "full";
  }

  private updateCardStyles(modal: ActiveSelectModal): void {
    const cards = modal.containerEl.querySelectorAll(".creature-card");
    cards.forEach((card, idx) => {
      const el = card as HTMLElement;
      const btn = el.querySelector(".select-btn") as HTMLElement | null;
      const spec = CREATURE_CARDS[idx];
      const isSelected = idx === modal.selectedIndex;
      el.classList.toggle("selected", isSelected);
      if (spec) {
        el.style.borderColor = isSelected ? spec.accent : `rgba(${spec.accentRgb}, 0.28)`;
        el.style.boxShadow = isSelected
          ? `0 0 22px rgba(${spec.accentRgb}, 0.45), inset 0 0 14px rgba(${spec.accentRgb}, 0.16)`
          : "0 4px 16px rgba(0, 0, 0, 0.35)";
      }
      if (btn) {
        btn.style.boxShadow = isSelected
          ? "0 0 0 2px rgba(255, 255, 255, 0.85), 0 4px 12px rgba(0, 0, 0, 0.4)"
          : "none";
        btn.style.filter = isSelected ? "brightness(1.15)" : "brightness(0.85)";
      }
    });
  }

  private ensureListenersRunning(): void {
    if (!this.keyListener) {
      this.keyListener = (e: KeyboardEvent) => {
        // Route keyboard navigation strictly to keyboard-accepting modal(s), never hijacking gamepad modals
        let keyboardModal: ActiveSelectModal | null = null;
        for (const m of this.activeModals.values()) {
          if (m.acceptsKeyboard) {
            keyboardModal = m;
            break;
          }
        }
        if (!keyboardModal) return;

        if (e.code === "ArrowLeft" || e.code === "KeyA") {
          this.moveSelection(keyboardModal, -1, 0);
          e.preventDefault();
          e.stopPropagation();
        } else if (e.code === "ArrowRight" || e.code === "KeyD") {
          this.moveSelection(keyboardModal, 1, 0);
          e.preventDefault();
          e.stopPropagation();
        } else if (e.code === "ArrowUp" || e.code === "KeyW") {
          if (keyboardModal.isGridLayout) {
            this.moveSelection(keyboardModal, 0, -1);
            e.preventDefault();
            e.stopPropagation();
          }
        } else if (e.code === "ArrowDown" || e.code === "KeyS") {
          if (keyboardModal.isGridLayout) {
            this.moveSelection(keyboardModal, 0, 1);
            e.preventDefault();
            e.stopPropagation();
          }
        } else if (e.code === "Enter" || e.code === "Space") {
          e.preventDefault();
          e.stopPropagation();
          if (e.repeat || performance.now() - keyboardModal.openedAt < 150) {
            return;
          }
          const choice = CREATURE_CHOICES[keyboardModal.selectedIndex] ?? "prefab_player";
          this.confirmChoice(keyboardModal.key, choice, e.code);
        } else if (e.code === "Escape" || e.key === "Escape") {
          if (keyboardModal.options.allowCancel) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (e.repeat) return;
            this.cancelChoice(keyboardModal.key, "Escape");
          }
        }
      };
      window.addEventListener("keydown", this.keyListener, { capture: true });
    }

    if (this.pollRafId === null) {
      const tick = () => {
        if (this.activeModals.size === 0) {
          this.pollRafId = null;
          return;
        }
        const now = performance.now();

        for (const [pid, modal] of Array.from(this.activeModals.entries())) {
          if (now - modal.lastRectSyncAt >= 250) {
            modal.lastRectSyncAt = now;
            this.syncModalRect(modal);
          }

          if (modal.targetGamepadIndex === null) continue;
          const gp = this.readGamepadForSlot(modal.targetGamepadIndex);
          const confirmPressed = this.isConfirmButtonPressed(gp);
          const cancelPressed = this.isCancelButtonPressed(gp);

          // Ignore gamepad navigation & selection when the browser window is unfocused or hidden
          if (typeof document !== "undefined" && (document.hidden || !document.hasFocus())) {
            modal.prevConfirmPressed = confirmPressed;
            modal.prevCancelPressed = cancelPressed;
            modal.lastGamepadNavX = 0;
            modal.lastGamepadNavY = 0;
            modal.nextNavRepeatAt = 0;
            continue;
          }

          if (modal.awaitingCancelRelease) {
            if (!cancelPressed) {
              modal.awaitingCancelRelease = false;
            }
            modal.prevCancelPressed = cancelPressed;
          } else {
            const cleanCancelEdge =
              Boolean(modal.options.allowCancel) &&
              cancelPressed &&
              !modal.prevCancelPressed &&
              now - modal.openedAt >= 150;
            modal.prevCancelPressed = cancelPressed;
            if (cleanCancelEdge) {
              this.cancelChoice(pid, null);
              continue;
            }
          }

          if (modal.awaitingConfirmRelease) {
            if (!confirmPressed) {
              modal.awaitingConfirmRelease = false;
            }
            modal.prevConfirmPressed = confirmPressed;
          } else {
            const cleanRisingEdge =
              confirmPressed && !modal.prevConfirmPressed && now - modal.openedAt >= 150;
            modal.prevConfirmPressed = confirmPressed;
            if (cleanRisingEdge) {
              const choice = CREATURE_CHOICES[modal.selectedIndex] ?? "prefab_player";
              this.confirmChoice(pid, choice);
              continue;
            }
          }

          const { dx, dy } = this.readNavAxes(gp, modal.lastGamepadNavX, modal.lastGamepadNavY);
          const hasNav = dx !== 0 || dy !== 0;
          if (hasNav) {
            const dirChanged = dx !== modal.lastGamepadNavX || dy !== modal.lastGamepadNavY;
            if (dirChanged) {
              this.moveSelection(modal, dx, dy);
              modal.nextNavRepeatAt = now + 360;
            } else if (now >= modal.nextNavRepeatAt) {
              this.moveSelection(modal, dx, dy);
              modal.nextNavRepeatAt = now + 150;
            }
          } else {
            modal.nextNavRepeatAt = 0;
          }
          modal.lastGamepadNavX = dx;
          modal.lastGamepadNavY = dy;
        }

        if (this.activeModals.size > 0) {
          this.pollRafId = window.requestAnimationFrame(tick);
        } else {
          this.pollRafId = null;
        }
      };
      this.pollRafId = window.requestAnimationFrame(tick);
    }
  }

  private stopListeners(): void {
    if (this.keyListener) {
      window.removeEventListener("keydown", this.keyListener, { capture: true });
      this.keyListener = null;
    }
    if (this.pollRafId !== null) {
      window.cancelAnimationFrame(this.pollRafId);
      this.pollRafId = null;
    }
  }

  private confirmChoice(playerId: string, prefabId: string, confirmKey: string | null = null): void {
    const modal = this.activeModals.get(playerId);
    if (!modal) return;
    const t0 = performance.now();
    const targetGamepadIndex = modal.targetGamepadIndex;
    const cb = modal.options.onSelect;
    this.close(playerId);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("character-select-confirmed", {
          detail: { playerId, prefabId, targetGamepadIndex, confirmKey },
        })
      );
    }
    let cbMs = 0;
    if (cb) {
      const tCbStart = performance.now();
      cb(prefabId);
      cbMs = performance.now() - tCbStart;
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const paintMs = performance.now() - t0;
        if (cbMs > 50 || paintMs > 80) {
          console.warn(`[CharacterSelect] Slow close: cb=${cbMs.toFixed(1)}ms, nextPaint=${paintMs.toFixed(1)}ms`);
        }
      });
    }
  }

  private cancelChoice(playerId: string, cancelKey: string | null = null): void {
    const modal = this.activeModals.get(playerId);
    if (!modal) return;
    const targetGamepadIndex = modal.targetGamepadIndex;
    const acceptsKeyboard = modal.acceptsKeyboard;
    const cb = modal.options.onCancel;
    if (targetGamepadIndex !== null) {
      this.cancelClosedAtByGamepad.set(targetGamepadIndex, performance.now());
    } else if (acceptsKeyboard) {
      this.keyboardCancelClosedAt = performance.now();
    }
    this.close(playerId);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("character-select-cancelled", {
          detail: { playerId, targetGamepadIndex, cancelKey },
        })
      );
    }
    cb?.();
  }

  public close(playerId?: string): void {
    if (playerId !== undefined) {
      const modal = this.activeModals.get(playerId);
      if (!modal) return;
      modal.containerEl.remove();
      this.activeModals.delete(playerId);
      if (this.activeModals.size === 0) {
        this.stopListeners();
      }
      return;
    }

    for (const modal of this.activeModals.values()) {
      modal.containerEl.remove();
    }
    this.activeModals.clear();
    this.stopListeners();
  }
}
