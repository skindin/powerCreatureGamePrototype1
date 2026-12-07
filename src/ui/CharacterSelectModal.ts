/**
 * CharacterSelectModal: Interactive selection window for picking creature archetypes.
 * Players choose between Laser Goat, Speed Ball, Bulker, and Telepath Hummingbird.
 * Supports Keyboard (A/D/Arrows/Enter/Space), Gamepad (Stick/D-Pad/LB/RB/(A)), and Mouse clicks.
 */
export interface CharacterSelectOptions {
  playerNumber: number;
  playerId: string;
  initialPrefabId?: string;
  onSelect: (prefabId: string) => void;
}

const CREATURE_CHOICES = [
  "prefab_player",
  "prefab_speed_ball",
  "prefab_grower_character",
  "prefab_flyer_character",
] as const;

export class CharacterSelectModal {
  private static instance: CharacterSelectModal | null = null;
  private containerEl: HTMLElement | null = null;
  private activeOptions: CharacterSelectOptions | null = null;
  private selectedIndex: number = 0; // 0 = Laser Goat, 1 = Speed Ball, 2 = Bulker, 3 = Telepath Hummingbird
  private keyListener: ((e: KeyboardEvent) => void) | null = null;
  private pollRafId: number | null = null;
  private lastGamepadNavDir: number = 0;
  private nextNavRepeatAt: number = 0;
  private awaitingConfirmRelease: boolean = false;
  private prevConfirmPressed: boolean = false;
  private targetGamepadIndex: number | null = null;
  private openedAt: number = 0;
  private pendingQueue: CharacterSelectOptions[] = [];

  public static getInstance(): CharacterSelectModal {
    if (!CharacterSelectModal.instance) {
      CharacterSelectModal.instance = new CharacterSelectModal();
    }
    return CharacterSelectModal.instance;
  }

  public isOpen(): boolean {
    return this.containerEl !== null && this.activeOptions !== null;
  }

  private readActiveGamepads(): Gamepad[] {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return [];
    }
    const gamepads = navigator.getGamepads();
    if (this.targetGamepadIndex !== null) {
      const target = gamepads[this.targetGamepadIndex];
      return target && target.connected ? [target] : [];
    }
    const connected: Gamepad[] = [];
    for (const gp of gamepads) {
      if (gp && gp.connected) connected.push(gp);
    }
    return connected;
  }

  private isConfirmButtonPressed(gps: Gamepad[]): boolean {
    return gps.some((gp) => Boolean(gp.buttons[0]?.pressed));
  }

  private readNavDirection(gps: Gamepad[], prevDir: number): number {
    let dir = 0;
    let inDeadzoneOrReleased = true;
    for (const gp of gps) {
      const dpadLeft = Boolean(gp.buttons[14]?.pressed);
      const dpadRight = Boolean(gp.buttons[15]?.pressed);
      const lbPressed = Boolean(gp.buttons[4]?.pressed);
      const rbPressed = Boolean(gp.buttons[5]?.pressed);
      const stickX = gp.axes[0] ?? 0;

      if (dpadLeft || lbPressed || stickX < -0.45) {
        dir = -1;
        inDeadzoneOrReleased = false;
      } else if (dpadRight || rbPressed || stickX > 0.45) {
        dir = 1;
        inDeadzoneOrReleased = false;
      } else if (Math.abs(stickX) >= 0.25) {
        inDeadzoneOrReleased = false;
      }
    }
    if (dir !== 0) return dir;
    return inDeadzoneOrReleased ? 0 : prevDir;
  }

  public open(options: CharacterSelectOptions): void {
    if (this.isOpen()) {
      const existingIdx = this.pendingQueue.findIndex((q) => q.playerId === options.playerId);
      if (existingIdx !== -1) {
        this.pendingQueue[existingIdx] = options;
      } else {
        this.pendingQueue.push(options);
      }
      return;
    }
    this.activeOptions = options;
    const initialIdx = options.initialPrefabId
      ? (CREATURE_CHOICES as readonly string[]).indexOf(options.initialPrefabId)
      : -1;
    this.selectedIndex = initialIdx >= 0 ? initialIdx : 0;
    this.openedAt = performance.now();

    const gpMatch = /^gamepad-(\d+)$/.exec(options.playerId || "");
    this.targetGamepadIndex = gpMatch ? parseInt(gpMatch[1], 10) : null;

    const initialGps = this.readActiveGamepads();
    const initiallyHeldConfirm = this.isConfirmButtonPressed(initialGps);
    this.awaitingConfirmRelease = initiallyHeldConfirm;
    this.prevConfirmPressed = initiallyHeldConfirm;
    this.lastGamepadNavDir = this.readNavDirection(initialGps, 0);
    this.nextNavRepeatAt = this.lastGamepadNavDir !== 0 ? this.openedAt + 360 : 0;

    const wrapper = document.getElementById("canvas-wrapper") || document.body;

    const overlay = document.createElement("div");
    overlay.id = "character-select-overlay";
    overlay.style.cssText = `
      position: absolute;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(10, 10, 20, 0.82);
      backdrop-filter: blur(6px);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      z-index: 1000;
      user-select: none;
      animation: fadeIn 0.18s ease-out;
    `;

    overlay.innerHTML = `
      <div style="text-align: center; margin-bottom: 24px;">
        <div style="font-size: 0.85rem; letter-spacing: 2px; text-transform: uppercase; color: #a855f7; font-weight: 700; margin-bottom: 4px;">
          Player ${options.playerNumber} Join
        </div>
        <h2 style="margin: 0; font-size: 1.85rem; font-weight: 800; color: #f8fafc; letter-spacing: 0.5px;">
          Choose Your Creature
        </h2>
        <p style="margin: 6px 0 0; color: #94a3b8; font-size: 0.88rem;">
          Select your combat archetype to enter the arena
        </p>
      </div>

      <div style="display: flex; gap: 14px; max-width: 1180px; width: 96%; justify-content: center;">
        <!-- Card 1: Laser Goat -->
        <div class="creature-card" data-index="0" data-prefab-id="prefab_player" style="
          flex: 1;
          background: rgba(30, 27, 75, 0.6);
          border: 2px solid rgba(245, 158, 11, 0.5);
          border-radius: 12px;
          padding: 20px;
          cursor: pointer;
          transition: all 0.18s ease;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
        ">
          <div style="font-size: 3.5rem; margin-bottom: 8px; filter: drop-shadow(0 2px 8px rgba(245, 158, 11, 0.4));">☢️</div>
          <h3 style="margin: 0 0 6px; font-size: 1.35rem; color: #fbbf24; font-weight: 700;">Laser Goat</h3>
          <div style="font-size: 0.76rem; color: #cbd5e1; margin-bottom: 14px; line-height: 1.35;">
            Agile wall-climbing skirmisher with foot grip and a sustained high-power thermal laser beam.
          </div>
          <div style="display: flex; flex-direction: column; gap: 6px; width: 100%; margin-top: auto; font-size: 0.75rem; text-align: left;">
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #fde68a;">
              <span style="font-weight: 600;">Drive:</span> Ground Locomotion
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #fde68a;">
              <span style="font-weight: 600;">Abilities:</span> Thermal Laser Beam &amp; Wall Climbing
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #fde68a;">
              <span style="font-weight: 600;">Bounciness:</span> Low (0.15)
            </div>
          </div>
          <button class="select-btn" style="
            margin-top: 16px;
            width: 100%;
            padding: 8px 12px;
            background: #d97706;
            color: white;
            border: none;
            border-radius: 6px;
            font-weight: 700;
            font-size: 0.88rem;
            cursor: pointer;
            transition: background 0.15s ease;
          ">Choose Laser Goat</button>
        </div>

        <!-- Card 2: Speed Ball -->
        <div class="creature-card" data-index="1" data-prefab-id="prefab_speed_ball" style="
          flex: 1;
          background: rgba(15, 23, 42, 0.6);
          border: 2px solid rgba(56, 189, 248, 0.3);
          border-radius: 12px;
          padding: 20px;
          cursor: pointer;
          transition: all 0.18s ease;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
        ">
          <div style="font-size: 3.5rem; margin-bottom: 8px; filter: drop-shadow(0 2px 8px rgba(56, 189, 248, 0.4));">🛞</div>
          <h3 style="margin: 0 0 6px; font-size: 1.35rem; color: #38bdf8; font-weight: 700;">Speed Ball</h3>
          <div style="font-size: 0.76rem; color: #cbd5e1; margin-bottom: 14px; line-height: 1.35;">
            Heavy spherical juggernaut driven by roll torque. Slams foes at high speed and rebounds effortlessly.
          </div>
          <div style="display: flex; flex-direction: column; gap: 6px; width: 100%; margin-top: auto; font-size: 0.75rem; text-align: left;">
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #bae6fd;">
              <span style="font-weight: 600;">Drive:</span> 3D Angular Roll Torque
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #bae6fd;">
              <span style="font-weight: 600;">Combat:</span> High-Speed Ramming &amp; Free Roll
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #bae6fd;">
              <span style="font-weight: 600;">Bounciness:</span> Ultra Bouncy (0.85)
            </div>
          </div>
          <button class="select-btn" style="
            margin-top: 16px;
            width: 100%;
            padding: 8px 12px;
            background: #0284c7;
            color: white;
            border: none;
            border-radius: 6px;
            font-weight: 700;
            font-size: 0.88rem;
            cursor: pointer;
            transition: background 0.15s ease;
          ">Choose Speed Ball</button>
        </div>

        <!-- Card 3: Bulker -->
        <div class="creature-card" data-index="2" data-prefab-id="prefab_grower_character" style="
          flex: 1;
          background: rgba(6, 38, 30, 0.6);
          border: 2px solid rgba(16, 185, 129, 0.35);
          border-radius: 12px;
          padding: 20px;
          cursor: pointer;
          transition: all 0.18s ease;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
        ">
          <div style="font-size: 3.5rem; margin-bottom: 8px; filter: drop-shadow(0 2px 8px rgba(16, 185, 129, 0.45));">💪</div>
          <h3 style="margin: 0 0 6px; font-size: 1.35rem; color: #34d399; font-weight: 700;">Bulker</h3>
          <div style="font-size: 0.76rem; color: #cbd5e1; margin-bottom: 14px; line-height: 1.35;">
            Metabolic creature that dynamically grows in size, mass, reach, and power as it eats and stores energy.
          </div>
          <div style="display: flex; flex-direction: column; gap: 6px; width: 100%; margin-top: auto; font-size: 0.75rem; text-align: left;">
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #a7f3d0;">
              <span style="font-weight: 600;">Growth:</span> Scale With Energy (0.5x – 2.75x)
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #a7f3d0;">
              <span style="font-weight: 600;">Combat:</span> Heavy Melee &amp; Projectile Vomit
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #a7f3d0;">
              <span style="font-weight: 600;">Scaling:</span> Mass, Size, Reach & Power
            </div>
          </div>
          <button class="select-btn" style="
            margin-top: 16px;
            width: 100%;
            padding: 8px 12px;
            background: #059669;
            color: white;
            border: none;
            border-radius: 6px;
            font-weight: 700;
            font-size: 0.88rem;
            cursor: pointer;
            transition: background 0.15s ease;
          ">Choose Bulker</button>
        </div>

        <!-- Card 4: Telepath Hummingbird -->
        <div class="creature-card" data-index="3" data-prefab-id="prefab_flyer_character" style="
          flex: 1;
          background: rgba(46, 16, 101, 0.55);
          border: 2px solid rgba(168, 85, 247, 0.35);
          border-radius: 12px;
          padding: 20px;
          cursor: pointer;
          transition: all 0.18s ease;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          box-shadow: 0 4px 20px rgba(0, 0, 0, 0.35);
        ">
          <div style="font-size: 3.5rem; margin-bottom: 8px; filter: drop-shadow(0 2px 8px rgba(168, 85, 247, 0.45));">🪄</div>
          <h3 style="margin: 0 0 6px; font-size: 1.35rem; color: #c084fc; font-weight: 700;">Telepath Hummingbird</h3>
          <div style="font-size: 0.76rem; color: #cbd5e1; margin-bottom: 14px; line-height: 1.35;">
            Telekinetic flyer with remote object levitation, remote gun firing, and 0 W gravity-powered gliding.
          </div>
          <div style="display: flex; flex-direction: column; gap: 6px; width: 100%; margin-top: auto; font-size: 0.75rem; text-align: left;">
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #e9d5ff;">
              <span style="font-weight: 600;">Flight:</span> Agile 3D Flight &amp; 0 W Glide
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #e9d5ff;">
              <span style="font-weight: 600;">Telekinesis:</span> Remote Grab, Fling &amp; Gun Fire
            </div>
            <div style="background: rgba(15, 23, 42, 0.6); padding: 5px 8px; border-radius: 6px; color: #e9d5ff;">
              <span style="font-weight: 600;">Profile:</span> Glass Cannon (85 HP) · Dies at 0 J Energy
            </div>
          </div>
          <button class="select-btn" style="
            margin-top: 16px;
            width: 100%;
            padding: 8px 12px;
            background: #9333ea;
            color: white;
            border: none;
            border-radius: 6px;
            font-weight: 700;
            font-size: 0.88rem;
            cursor: pointer;
            transition: background 0.15s ease;
          ">Choose Telepath Hummingbird</button>
        </div>
      </div>

      <div style="margin-top: 24px; color: #64748b; font-size: 0.78rem; display: flex; gap: 16px; align-items: center;">
        <span>🎮 <b>Navigate:</b> Left Stick, D-Pad, LB/RB, A/D or Arrows</span>
        <span>•</span>
        <span>✅ <b>Confirm:</b> Press (A), Enter or Space</span>
      </div>
    `;

    wrapper.appendChild(overlay);
    this.containerEl = overlay;

    this.updateCardStyles();

    // Mouse click bindings
    const cards = overlay.querySelectorAll(".creature-card");
    cards.forEach((card) => {
      card.addEventListener("click", () => {
        const prefabId = (card as HTMLElement).dataset.prefabId;
        if (prefabId) {
          this.confirmChoice(prefabId);
        }
      });
      card.addEventListener("mouseenter", () => {
        const idx = parseInt((card as HTMLElement).dataset.index ?? "0", 10);
        this.selectedIndex = idx;
        this.updateCardStyles();
      });
    });

    // Keyboard listener
    this.keyListener = (e: KeyboardEvent) => {
      if (e.code === "ArrowLeft" || e.code === "KeyA") {
        this.selectedIndex = (this.selectedIndex - 1 + CREATURE_CHOICES.length) % CREATURE_CHOICES.length;
        this.updateCardStyles();
        e.preventDefault();
      } else if (e.code === "ArrowRight" || e.code === "KeyD") {
        this.selectedIndex = (this.selectedIndex + 1) % CREATURE_CHOICES.length;
        this.updateCardStyles();
        e.preventDefault();
      } else if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        if (e.repeat || performance.now() - this.openedAt < 150) {
          return;
        }
        const choice = CREATURE_CHOICES[this.selectedIndex] ?? "prefab_player";
        this.confirmChoice(choice);
      }
    };
    window.addEventListener("keydown", this.keyListener, { capture: true });

    // Smooth rAF Gamepad polling with rising-edge (A) confirmation and release guard
    const tickGamepad = () => {
      if (!this.isOpen()) return;
      const now = performance.now();
      const gps = this.readActiveGamepads();
      const confirmPressed = this.isConfirmButtonPressed(gps);

      if (this.awaitingConfirmRelease) {
        if (!confirmPressed) {
          this.awaitingConfirmRelease = false;
        }
        this.prevConfirmPressed = confirmPressed;
      } else {
        const cleanRisingEdge = confirmPressed && !this.prevConfirmPressed && (now - this.openedAt >= 150);
        this.prevConfirmPressed = confirmPressed;
        if (cleanRisingEdge) {
          const choice = CREATURE_CHOICES[this.selectedIndex] ?? "prefab_player";
          this.confirmChoice(choice);
          return;
        }
      }

      const activeNavDir = this.readNavDirection(gps, this.lastGamepadNavDir);
      if (activeNavDir !== 0) {
        if (activeNavDir !== this.lastGamepadNavDir) {
          this.selectedIndex = (this.selectedIndex + activeNavDir + CREATURE_CHOICES.length) % CREATURE_CHOICES.length;
          this.updateCardStyles();
          this.nextNavRepeatAt = now + 360;
        } else if (now >= this.nextNavRepeatAt) {
          this.selectedIndex = (this.selectedIndex + activeNavDir + CREATURE_CHOICES.length) % CREATURE_CHOICES.length;
          this.updateCardStyles();
          this.nextNavRepeatAt = now + 150;
        }
      } else {
        this.nextNavRepeatAt = 0;
      }
      this.lastGamepadNavDir = activeNavDir;

      this.pollRafId = window.requestAnimationFrame(tickGamepad);
    };
    this.pollRafId = window.requestAnimationFrame(tickGamepad);
  }

  private updateCardStyles(): void {
    if (!this.containerEl) return;
    const cards = this.containerEl.querySelectorAll(".creature-card");
    cards.forEach((card, idx) => {
      const el = card as HTMLElement;
      const btn = el.querySelector(".select-btn") as HTMLElement | null;
      const isSelected = idx === this.selectedIndex;
      if (idx === 0) {
        // Laser Goat
        el.style.borderColor = isSelected ? "#f59e0b" : "rgba(245, 158, 11, 0.25)";
        el.style.boxShadow = isSelected
          ? "0 0 25px rgba(245, 158, 11, 0.45), inset 0 0 15px rgba(245, 158, 11, 0.15)"
          : "0 4px 20px rgba(0, 0, 0, 0.35)";
        el.style.transform = isSelected ? "translateY(-4px) scale(1.02)" : "translateY(0) scale(1.0)";
      } else if (idx === 1) {
        // Speed Ball
        el.style.borderColor = isSelected ? "#38bdf8" : "rgba(56, 189, 248, 0.25)";
        el.style.boxShadow = isSelected
          ? "0 0 25px rgba(56, 189, 248, 0.45), inset 0 0 15px rgba(56, 189, 248, 0.15)"
          : "0 4px 20px rgba(0, 0, 0, 0.35)";
        el.style.transform = isSelected ? "translateY(-4px) scale(1.02)" : "translateY(0) scale(1.0)";
      } else if (idx === 2) {
        // Bulker
        el.style.borderColor = isSelected ? "#10b981" : "rgba(16, 185, 129, 0.25)";
        el.style.boxShadow = isSelected
          ? "0 0 25px rgba(16, 185, 129, 0.45), inset 0 0 15px rgba(16, 185, 129, 0.15)"
          : "0 4px 20px rgba(0, 0, 0, 0.35)";
        el.style.transform = isSelected ? "translateY(-4px) scale(1.02)" : "translateY(0) scale(1.0)";
      } else {
        // Telepath Hummingbird
        el.style.borderColor = isSelected ? "#a855f7" : "rgba(168, 85, 247, 0.25)";
        el.style.boxShadow = isSelected
          ? "0 0 25px rgba(168, 85, 247, 0.45), inset 0 0 15px rgba(168, 85, 247, 0.15)"
          : "0 4px 20px rgba(0, 0, 0, 0.35)";
        el.style.transform = isSelected ? "translateY(-4px) scale(1.02)" : "translateY(0) scale(1.0)";
      }
      if (btn) {
        btn.style.boxShadow = isSelected ? "0 0 0 2px rgba(255, 255, 255, 0.85), 0 4px 12px rgba(0, 0, 0, 0.4)" : "none";
        btn.style.filter = isSelected ? "brightness(1.15)" : "brightness(0.85)";
      }
    });
  }

  private confirmChoice(prefabId: string): void {
    const cb = this.activeOptions?.onSelect;
    this.close();
    if (cb) {
      cb(prefabId);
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
    this.lastGamepadNavDir = 0;
    this.nextNavRepeatAt = 0;
    this.awaitingConfirmRelease = false;
    this.prevConfirmPressed = false;
    this.targetGamepadIndex = null;
    if (this.containerEl) {
      this.containerEl.remove();
      this.containerEl = null;
    }
    this.activeOptions = null;

    if (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift()!;
      this.open(next);
    }
  }
}

