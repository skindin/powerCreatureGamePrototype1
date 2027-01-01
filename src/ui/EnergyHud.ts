import type { Character } from "../character/Character.js";
import type { GameLoop } from "../engine/GameLoop.js";
import type { DevPanel } from "./DevPanel.js";
import type { HealthModule } from "../character/HealthModule.js";
import type { BlockDeviceChannel } from "../input/schema/ControlBlockInheritance.js";
import {
  buildDynamicControlLegend,
  buildStageScrollPreviews,
  computeLegendSignature,
  getControlSchemaRevision,
  getResolvedStageScrollerForCharacter,
  renderLegendItemsHtml,
} from "../input/schema/ControlLegendBuilder.js";

function escapeStageHudHtml(str: string): string {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface VisualPowerBlock {
  id: string;
  name: string;
  color: string;
  isBurst: boolean;
  allowPartialPower: boolean;
  isPositive: boolean;
  order: number;
  currentWatts: number;
  targetWatts: number;
  stableWatts: number;
  isAnticipated?: boolean;
}

interface VisualHealthBlock {
  id: string;
  name: string;
  color: string;
  isBurst: boolean;
  isPositive: boolean;
  order: number;
  currentUnits: number;
  targetUnits: number;
  stableUnits: number;
}

/**
 * SinglePlayerHud encapsulates one dual-column HTML status display:
 * - Left column: Health bar, smooth damage/heal blocks, baseline divider line, mod tags.
 * - Right column: Stamina bar (emerald/crimson), Energy reservoir (amber), power blocks, baseline divider line, ability tags.
 * - Optional player header badge for split-screen identification.
 */
export class SinglePlayerHud {
  public rootEl: HTMLElement;
  public badgeEl: HTMLElement | null = null;
  public badgeNameEl: HTMLElement | null = null;
  public badgeDotEl: HTMLElement | null = null;

  // DOM Elements - Left Column: Health System
  private healthModTagsEl: HTMLElement | null = null;
  private healthBlocksContainerEl: HTMLElement | null = null;
  private healthFillEl: HTMLElement | null = null;
  private healthBaselineLineEl: HTMLElement | null = null;

  // DOM Elements - Right Column: Energy & Power System
  private powerTagsEl: HTMLElement | null = null;
  private powerBlocksContainerEl: HTMLElement | null = null;
  private energyFillEl: HTMLElement | null = null;
  private lowerStaminaFillEl: HTMLElement | null = null;
  private flashStaminaEl: HTMLElement | null = null;
  private flashEnergyEl: HTMLElement | null = null;
  private energyTrackWrapperEl: HTMLElement | null = null;
  private lowEnergyOverlayEl: HTMLElement | null = null;
  private staminaCapTickEl: HTMLElement | null = null;
  private exhaustionTickEl: HTMLElement | null = null;
  private tkMinEnergyTickEl: HTMLElement | null = null;
  private flightMinEnergyTickEl: HTMLElement | null = null;
  private dashMinEnergyTickEl: HTMLElement | null = null;
  private energyBaselineLineEl: HTMLElement | null = null;
  private gunTrackWrapperEl: HTMLElement | null = null;
  private gunFillEl: HTMLElement | null = null;

  // Smooth visual state tracking for status bars (never snaps instantly, lerps down/up smoothly over frames)
  private visualHpPct: number = -1;
  private visualEnergyPct: number = -1;
  private visualMainStaminaPct: number = -1;

  // Smooth interpolation tracking: blocks smoothly grow from 0 and shrink back to 0
  private visualBlocks: Map<string, VisualPowerBlock> = new Map();
  private visualHealthBlocks: Map<string, VisualHealthBlock> = new Map();
  private static styleCache = new WeakMap<HTMLElement, Record<string, string>>();

  private static setStyle(el: HTMLElement, prop: string, value: string): void {
    let cache = SinglePlayerHud.styleCache.get(el);
    if (!cache) {
      cache = Object.create(null) as Record<string, string>;
      SinglePlayerHud.styleCache.set(el, cache);
    }
    if (cache[prop] === value) return;
    cache[prop] = value;
    (el.style as any)[prop] = value;
  }

  private lastTargetCharacter: Character | null = null;
  private healthBlockEls: Map<string, HTMLElement> = new Map();
  private lastHealthBlockOrderKey: string = "";
  private healthTagEls: Map<string, { root: HTMLElement; iconEl?: HTMLElement; nameEl: HTMLElement; rateEl: HTMLElement }> = new Map();
  private lastHealthTagOrderKey: string = "";
  private powerBlockEls: Map<string, HTMLElement> = new Map();
  private lastPowerBlockOrderKey: string = "";
  private powerTagEls: Map<string, { root: HTMLElement; iconEl?: HTMLElement; nameEl: HTMLElement; rateEl: HTMLElement }> = new Map();
  private lastPowerTagOrderKey: string = "";

  constructor(index: number) {
    this.rootEl = document.createElement("div");
    this.rootEl.className = "energy-hud-container";
    this.rootEl.dataset.viewportIndex = index.toString();
    this.rootEl.innerHTML = this.getTemplateHtml();

    this.bindDom();
  }

  private getTemplateHtml(): string {
    return `
      <!-- Player Header Badge (Shown in split screen modes) -->
      <div class="hud-player-badge hidden">
        <span class="hud-player-dot"></span>
        <span class="hud-player-name">P1</span>
      </div>

      <!-- Main Game HUD (Dual Column: Health on Left, Energy & Power on Right) -->
      <div class="energy-hud-body">
        <div class="hud-columns-container">
          <!-- LEFT COLUMN: HEALTH SYSTEM -->
          <div class="hud-column hud-column-health" title="Health & Modifiers">
            <!-- Active Health Modifier Tags Row (Shows HP/s for continuous, HP for instant) -->
            <div class="hud-power-tags-layer hud-health-tags-layer"></div>

            <!-- Unified Track: Health Bar Fill with Heart Symbol & Embedded Modifiers -->
            <div class="energy-hud-track-wrapper hud-track-row" title="Health (HP)">
              <div class="hud-bar-icon-wrap" title="Health">
                <span class="hud-bar-icon hud-icon-health">❤</span>
              </div>
              <div class="energy-hud-track energy-hud-track-main energy-hud-track-health">
                <!-- Current Health Fill (Ruby / Crimson Gradient) -->
                <div class="hud-bar-layer hud-bar-health" title="Health"></div>
                <!-- Embedded Active Health Modifiers Container -->
                <div class="hud-power-blocks-container hud-health-blocks"></div>
                <!-- Clear White Line for Current Health Threshold -->
                <div class="hud-baseline-line hud-health-baseline" style="left: 100%;" title="Current Health Threshold"></div>
              </div>
            </div>
          </div>

          <!-- RIGHT COLUMN: ENERGY & POWER SYSTEM -->
          <div class="hud-column hud-column-energy" title="Energy & Power">
            <!-- Active Ability Tags Row (Shows energy amount with /s for time-based abilities) -->
            <div class="hud-power-tags-layer hud-energy-tags-layer"></div>

            <!-- Gun Fire Time / Overheat Cooldown Stat Bar (Visible when holding a gun, situated ABOVE the energy track) -->
            <div class="hud-gun-track-wrapper hud-track-row" style="display: none; margin-bottom: 3px;" title="Gun Heat & Cooldown">
              <div class="hud-bar-icon-wrap" style="width: 18px;" title="Gun Heat">
                <span class="hud-bar-icon hud-icon-gun" style="color: #f59e0b; font-size: 10px;">🔫</span>
              </div>
              <div class="energy-hud-track" style="position: relative; height: 6px; background: rgba(15, 23, 42, 0.85); border: 1px solid rgba(245, 158, 11, 0.4); border-radius: 3px; overflow: hidden; flex: 1;">
                <div class="hud-bar-gun-fill" style="position: absolute; left: 0; top: 0; height: 100%; width: 0%; background: linear-gradient(90deg, #f59e0b, #ef4444); transition: width 0.05s linear;"></div>
              </div>
            </div>

            <!-- Unified Track: Energy, Multi-Bus Stamina, and Embedded Modifiers -->
            <div class="energy-hud-track-wrapper hud-energy-track-wrapper hud-track-row" title="Energy & Stamina">
              <div class="hud-low-energy-beacon"></div>
              <div class="hud-bar-icon-wrap" title="Energy">
                <span class="hud-bar-icon hud-icon-energy">⚡</span>
              </div>
              <div class="energy-hud-track energy-hud-track-main energy-hud-track-reservoir">
                <!-- Flash Overlays for Denied Actions (Stamina top 6px, Energy bottom 21px) -->
                <div class="hud-flash-overlay hud-flash-stamina"></div>
                <div class="hud-flash-overlay hud-flash-energy"></div>
                <div class="hud-low-energy-overlay">
                  <span class="hud-low-energy-label">⚠ LOW ENERGY</span>
                </div>

                <!-- Row 1: Main Bus Stamina (Emerald, Joules) -->
                <div class="hud-bar-layer hud-bar-lower-stamina" title="Main Stamina (J)"></div>

                <!-- Exhaustion Recovery Tick Mark (Red notch shown when exhausted) -->
                <div class="hud-cap-tick hud-cap-exhaustion" style="left: 10%; display: none;" title="Exhaustion Recovery Threshold">
                  <div class="hud-cap-line hud-cap-exhaustion-line"></div>
                </div>

                <!-- Stamina Cap Tick Notch (Green) -->
                <div class="hud-cap-tick hud-cap-stamina" style="left: 50%; display: none;">
                  <div class="hud-cap-line hud-cap-stamina-line"></div>
                </div>

                <!-- Row 2: Energy Reservoir Fill (Amber) -->
                <div class="hud-bar-layer hud-bar-energy" title="Energy Reservoir"></div>

                <!-- Row 2 Overlay: Active Energy Modifiers Container (Embedded color-coded segments) -->
                <div class="hud-power-blocks-container hud-energy-blocks"></div>

                <!-- Telekinesis, Flight & Self-Throw Dash Min-Energy Cutoff Notches (Row 2 Energy Reservoir) -->
                <div class="hud-cap-tk-min" style="position: absolute; bottom: 0; height: 21px; width: 2px; transform: translateX(-1px); pointer-events: none; z-index: 9; display: none; background: #c084fc; box-shadow: 0 0 5px rgba(192, 132, 252, 0.75);" title="Telekinesis Movement Cutoff"></div>
                <div class="hud-cap-flight-min" style="position: absolute; bottom: 0; height: 21px; width: 2px; transform: translateX(-1px); pointer-events: none; z-index: 9; display: none; background: #818cf8; box-shadow: 0 0 5px rgba(129, 140, 248, 0.75);" title="Flight Cutoff"></div>
                <div class="hud-cap-dash-min" style="position: absolute; bottom: 0; height: 21px; width: 2px; transform: translateX(-1px); pointer-events: none; z-index: 9; display: none; background: #e879f9; box-shadow: 0 0 5px rgba(232, 121, 249, 0.75);" title="Self-Throw Dash Cutoff"></div>

                <!-- Clear White Line for Current Energy Threshold -->
                <div class="hud-baseline-line hud-energy-baseline" style="left: 100%;" title="Current Energy Threshold"></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private bindDom(): void {
    this.badgeEl = this.rootEl.querySelector(".hud-player-badge");
    this.badgeNameEl = this.rootEl.querySelector(".hud-player-name");
    this.badgeDotEl = this.rootEl.querySelector(".hud-player-dot");

    this.healthModTagsEl = this.rootEl.querySelector(".hud-health-tags-layer");
    this.healthBlocksContainerEl = this.rootEl.querySelector(".hud-health-blocks");
    this.healthFillEl = this.rootEl.querySelector(".hud-bar-health");
    this.healthBaselineLineEl = this.rootEl.querySelector(".hud-health-baseline");

    this.powerTagsEl = this.rootEl.querySelector(".hud-energy-tags-layer");
    this.powerBlocksContainerEl = this.rootEl.querySelector(".hud-energy-blocks");
    this.energyFillEl = this.rootEl.querySelector(".hud-bar-energy");
    this.lowerStaminaFillEl = this.rootEl.querySelector(".hud-bar-lower-stamina");
    this.flashStaminaEl = this.rootEl.querySelector(".hud-flash-stamina");
    this.flashEnergyEl = this.rootEl.querySelector(".hud-flash-energy");
    this.energyTrackWrapperEl = this.rootEl.querySelector(".hud-energy-track-wrapper");
    this.lowEnergyOverlayEl = this.rootEl.querySelector(".hud-low-energy-overlay");
    this.staminaCapTickEl = this.rootEl.querySelector(".hud-cap-stamina");
    this.exhaustionTickEl = this.rootEl.querySelector(".hud-cap-exhaustion");
    this.tkMinEnergyTickEl = this.rootEl.querySelector(".hud-cap-tk-min");
    this.flightMinEnergyTickEl = this.rootEl.querySelector(".hud-cap-flight-min");
    this.dashMinEnergyTickEl = this.rootEl.querySelector(".hud-cap-dash-min");
    this.energyBaselineLineEl = this.rootEl.querySelector(".hud-energy-baseline");

    this.gunTrackWrapperEl = this.rootEl.querySelector(".hud-gun-track-wrapper");
    this.gunFillEl = this.rootEl.querySelector(".hud-bar-gun-fill");
  }

  public reset(): void {
    this.lastTargetCharacter = null;
    this.visualBlocks.clear();
    this.visualHealthBlocks.clear();
    this.visualHpPct = -1;
    this.visualEnergyPct = -1;
    this.visualMainStaminaPct = -1;
    this.energyTrackWrapperEl?.classList.remove("hud-low-energy-warning");
    this.rootEl.classList.remove("hud-low-energy-active");
    if (this.lastHealthBlockOrderKey !== "" && this.healthBlocksContainerEl) {
      this.healthBlocksContainerEl.textContent = "";
    }
    if (this.lastHealthTagOrderKey !== "" && this.healthModTagsEl) {
      this.healthModTagsEl.textContent = "";
    }
    if (this.lastPowerBlockOrderKey !== "" && this.powerBlocksContainerEl) {
      this.powerBlocksContainerEl.textContent = "";
    }
    if (this.lastPowerTagOrderKey !== "" && this.powerTagsEl) {
      this.powerTagsEl.textContent = "";
    }
    this.healthBlockEls.clear();
    this.healthTagEls.clear();
    this.powerBlockEls.clear();
    this.powerTagEls.clear();
    this.lastHealthBlockOrderKey = "";
    this.lastHealthTagOrderKey = "";
    this.lastPowerBlockOrderKey = "";
    this.lastPowerTagOrderKey = "";
  }

  private smoothPct(current: number, target: number, rate: number, dt: number): number {
    if (current < 0) return target;
    const diff = target - current;
    if (Math.abs(diff) < 0.05) return target;
    return current + diff * (1 - Math.exp(-rate * dt));
  }

  public update(
    char: Character,
    dt: number,
    playerLabel?: string,
    playerColor?: string,
    showBadge = false
  ): void {
    // 1. Badge visibility
    if (showBadge && playerLabel) {
      if (this.badgeEl) {
        if (this.badgeEl.classList.contains("hidden")) this.badgeEl.classList.remove("hidden");
        SinglePlayerHud.setStyle(this.badgeEl, "borderColor", playerColor ? `${playerColor}88` : "rgba(255,255,255,0.2)");
        SinglePlayerHud.setStyle(this.badgeEl, "color", playerColor || "#f8fafc");
      }
      if (this.badgeNameEl && this.badgeNameEl.textContent !== playerLabel) this.badgeNameEl.textContent = playerLabel;
      if (this.badgeDotEl && playerColor) SinglePlayerHud.setStyle(this.badgeDotEl, "backgroundColor", playerColor);
    } else if (this.badgeEl) {
      if (!this.badgeEl.classList.contains("hidden")) this.badgeEl.classList.add("hidden");
    }

    // 2. Character change detection
    if (char !== this.lastTargetCharacter) {
      this.lastTargetCharacter = char;
      this.visualBlocks.clear();
      this.visualHealthBlocks.clear();
      this.visualHpPct = -1;
      this.visualEnergyPct = -1;
      this.visualMainStaminaPct = -1;
    }

    const props = char.properties;
    const pool = char.energyPool;
    const healthMod = char.healthModule;

    const curHp = healthMod ? healthMod.getCurrentHp(props) : 100;
    const maxHp = healthMod ? healthMod.getMaxHp(props) : 100;

    const curEnergy = pool ? pool.getCurrentEnergy(props) : 10000;
    const maxEnergy = pool ? pool.getMaxEnergy(props) : 10000;
    const infiniteEnergy = pool?.infiniteEnergy ?? false;

    const curStamina = pool ? pool.getCurrentStamina(props) : 5000;
    const maxStamina = pool ? pool.getMaxStamina(props) : 5000;
    const isExhausted = pool?.isExhausted ?? false;
    const recoveryRatio = pool?.recoveryThresholdRatio ?? 0.20;
    const recoveryPct = recoveryRatio * 100;

    const energyCap = Math.max(100, maxEnergy);

    // Compute actual target percentages
    const targetHpPct = maxHp > 0 ? Math.max(0, Math.min(100, (curHp / maxHp) * 100)) : 0;
    const targetEnergyPct = infiniteEnergy ? 100 : Math.max(0, Math.min(100, (curEnergy / energyCap) * 100));
    const targetMainStaminaPct = maxStamina > 0 ? Math.max(0, Math.min(100, (curStamina / maxStamina) * 100)) : 0;

    // Initialize visual percentages on first load so there is no initial false lerp
    if (this.visualHpPct < 0) this.visualHpPct = targetHpPct;
    if (this.visualEnergyPct < 0) this.visualEnergyPct = targetEnergyPct;
    if (this.visualMainStaminaPct < 0) this.visualMainStaminaPct = targetMainStaminaPct;

    // Smooth status bar decays over a couple frames
    this.visualHpPct = this.smoothPct(this.visualHpPct, targetHpPct, 12.0, dt);
    this.visualEnergyPct = this.smoothPct(this.visualEnergyPct, targetEnergyPct, 12.0, dt);
    this.visualMainStaminaPct = this.smoothPct(this.visualMainStaminaPct, targetMainStaminaPct, 14.0, dt);
    if (isExhausted) {
      this.visualMainStaminaPct = Math.min(this.visualMainStaminaPct, Math.max(0, recoveryPct - 0.1));
    }

    // 3. Render Health Modifiers & Base Fill
    this.renderHealthModBlocks(char, healthMod, maxHp, curHp, dt, this.visualHpPct);

    // 4. Render Power Modifiers & Base Fill
    this.renderPowerBlocks(char, maxEnergy, curEnergy, dt, infiniteEnergy, this.visualEnergyPct);

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const alert = pool?.lastInsufficientAlert;
    const isStaleExhaustionAlert = Boolean(!isExhausted && alert?.reason?.toLowerCase().includes("exhausted"));
    const isAlertActive = Boolean(alert && alert.expiresAt > now && !isStaleExhaustionAlert);
    const flashStamina = isAlertActive && (alert?.limitingResource === "stamina" || alert?.limitingResource === "both");
    const flashEnergy = isAlertActive && (alert?.limitingResource === "energy" || alert?.limitingResource === "both");
    const isLowEnergyWarning = Boolean(pool?.isLowEnergyWarningActive(props));

    if (this.energyTrackWrapperEl) {
      const hasLowWarn = this.energyTrackWrapperEl.classList.contains("hud-low-energy-warning");
      if (isLowEnergyWarning !== hasLowWarn) {
        this.energyTrackWrapperEl.classList.toggle("hud-low-energy-warning", isLowEnergyWarning);
        this.rootEl.classList.toggle("hud-low-energy-active", isLowEnergyWarning);
      }
    }

    if (this.flashStaminaEl) {
      const has = this.flashStaminaEl.classList.contains("hud-flash-active");
      if (flashStamina !== has) this.flashStaminaEl.classList.toggle("hud-flash-active", flashStamina);
    }
    if (this.flashEnergyEl) {
      const has = this.flashEnergyEl.classList.contains("hud-flash-active");
      if (flashEnergy !== has) this.flashEnergyEl.classList.toggle("hud-flash-active", flashEnergy);
    }

    // Current Stamina Fill (Solid Emerald on Row 1) - tracks visualMainStaminaPct smoothly across full row
    if (this.lowerStaminaFillEl) {
      SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "width", `${this.visualMainStaminaPct.toFixed(2)}%`);
      if (flashStamina) {
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "borderRight", "1.5px solid #ffffff");
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "background", "linear-gradient(90deg, #b91c1c, #ef4444, #f87171)");
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "boxShadow", "0 0 12px rgba(239, 68, 68, 0.9)");
      } else if (isExhausted) {
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "borderRight", "1.5px solid #fca5a5");
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "background", "linear-gradient(90deg, #991b1b, #dc2626, #ef4444)");
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "boxShadow", "0 0 6px rgba(239, 68, 68, 0.6)");
      } else {
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "borderRight", "1.5px solid #86efac");
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "background", "linear-gradient(90deg, #15803d, #16a34a, #22c55e)");
        SinglePlayerHud.setStyle(this.lowerStaminaFillEl, "boxShadow", "0 0 6px rgba(34, 197, 94, 0.4)");
      }
    }

    // Stamina Cap Tick Notch: hidden since main stamina now occupies the full row width
    if (this.staminaCapTickEl) {
      SinglePlayerHud.setStyle(this.staminaCapTickEl, "display", "none");
    }

    // Exhaustion Recovery Tick Notch (Red tick indicating when player will recover from exhaustion)
    if (this.exhaustionTickEl) {
      if (isExhausted) {
        SinglePlayerHud.setStyle(this.exhaustionTickEl, "left", `${recoveryPct.toFixed(2)}%`);
        SinglePlayerHud.setStyle(this.exhaustionTickEl, "display", "block");
      } else {
        SinglePlayerHud.setStyle(this.exhaustionTickEl, "display", "none");
      }
    }

    // Telekinesis, Flight & Self-Throw Dash Min-Energy Cutoff Notches on Energy Reservoir bar
    const tkMinEnergy = char.telekinesisModule?.enabled ? char.telekinesisModule.getMinEnergy(char.properties) : 0;
    const flightMinEnergy = char.flightModule?.enabled ? char.flightModule.getMinEnergy(char.properties) : 0;
    const dashMinEnergy = char.flightModule?.dashEnabled ? char.flightModule.getDashMinEnergy(char.properties) : 0;
    const tkMinPct = tkMinEnergy > 0 && !infiniteEnergy ? Math.max(0, Math.min(100, (tkMinEnergy / energyCap) * 100)) : 0;
    const flightMinPct = flightMinEnergy > 0 && !infiniteEnergy ? Math.max(0, Math.min(100, (flightMinEnergy / energyCap) * 100)) : 0;
    const dashMinPct = dashMinEnergy > 0 && !infiniteEnergy ? Math.max(0, Math.min(100, (dashMinEnergy / energyCap) * 100)) : 0;

    if (this.tkMinEnergyTickEl) {
      if (tkMinPct > 0.2 && tkMinPct < 99.8) {
        const belowTkCutoff = curEnergy <= tkMinEnergy;
        SinglePlayerHud.setStyle(this.tkMinEnergyTickEl, "left", `${tkMinPct.toFixed(2)}%`);
        SinglePlayerHud.setStyle(this.tkMinEnergyTickEl, "display", "block");
        SinglePlayerHud.setStyle(this.tkMinEnergyTickEl, "background", belowTkCutoff ? "#e9d5ff" : "#c084fc");
        SinglePlayerHud.setStyle(
          this.tkMinEnergyTickEl,
          "boxShadow",
          belowTkCutoff ? "0 0 7px rgba(233, 213, 255, 0.95)" : "0 0 4px rgba(192, 132, 252, 0.7)"
        );
        const tkTitle = `Telekinesis Cutoff: ${Math.round(tkMinEnergy)} J`;
        if (this.tkMinEnergyTickEl.title !== tkTitle) this.tkMinEnergyTickEl.title = tkTitle;
      } else {
        SinglePlayerHud.setStyle(this.tkMinEnergyTickEl, "display", "none");
      }
    }

    if (this.flightMinEnergyTickEl) {
      const distinctFromTk = tkMinPct <= 0.2 || Math.abs(flightMinPct - tkMinPct) > 1.0;
      if (flightMinPct > 0.2 && flightMinPct < 99.8 && distinctFromTk) {
        const belowFlightCutoff = curEnergy <= flightMinEnergy;
        SinglePlayerHud.setStyle(this.flightMinEnergyTickEl, "left", `${flightMinPct.toFixed(2)}%`);
        SinglePlayerHud.setStyle(this.flightMinEnergyTickEl, "display", "block");
        SinglePlayerHud.setStyle(this.flightMinEnergyTickEl, "background", belowFlightCutoff ? "#e0e7ff" : "#818cf8");
        SinglePlayerHud.setStyle(
          this.flightMinEnergyTickEl,
          "boxShadow",
          belowFlightCutoff ? "0 0 7px rgba(224, 231, 255, 0.95)" : "0 0 4px rgba(129, 140, 248, 0.7)"
        );
        const flTitle = `Flight Cutoff: ${Math.round(flightMinEnergy)} J`;
        if (this.flightMinEnergyTickEl.title !== flTitle) this.flightMinEnergyTickEl.title = flTitle;
      } else {
        SinglePlayerHud.setStyle(this.flightMinEnergyTickEl, "display", "none");
      }
    }

    if (this.dashMinEnergyTickEl) {
      const distinctFromOthers =
        (tkMinPct <= 0.2 || Math.abs(dashMinPct - tkMinPct) > 1.0) &&
        (flightMinPct <= 0.2 || Math.abs(dashMinPct - flightMinPct) > 1.0);
      if (dashMinPct > 0.2 && dashMinPct < 99.8 && distinctFromOthers) {
        const belowDashCutoff = curEnergy <= dashMinEnergy;
        SinglePlayerHud.setStyle(this.dashMinEnergyTickEl, "left", `${dashMinPct.toFixed(2)}%`);
        SinglePlayerHud.setStyle(this.dashMinEnergyTickEl, "display", "block");
        SinglePlayerHud.setStyle(this.dashMinEnergyTickEl, "background", belowDashCutoff ? "#fae8ff" : "#e879f9");
        SinglePlayerHud.setStyle(
          this.dashMinEnergyTickEl,
          "boxShadow",
          belowDashCutoff ? "0 0 7px rgba(250, 232, 255, 0.95)" : "0 0 4px rgba(232, 121, 249, 0.7)"
        );
        const dTitle = `Self-Throw Dash Cutoff: ${Math.round(dashMinEnergy)} J`;
        if (this.dashMinEnergyTickEl.title !== dTitle) this.dashMinEnergyTickEl.title = dTitle;
      } else {
        SinglePlayerHud.setStyle(this.dashMinEnergyTickEl, "display", "none");
      }
    }

    // 5. Update Gun Fire Time & Overheat Cooldown stat bar on the right
    const heldGun = (_charOrGunTarget()?.gunModule);
    function _charOrGunTarget() {
      return char.heldObject || char.telekineticTarget;
    }
    if (this.gunTrackWrapperEl) {
      if (heldGun && heldGun.enabled) {
        SinglePlayerHud.setStyle(this.gunTrackWrapperEl, "display", "flex");
        const heat = Math.min(1.0, Math.max(0.0, heldGun.heat));

        if (this.gunFillEl) {
          SinglePlayerHud.setStyle(this.gunFillEl, "width", `${(heat * 100).toFixed(1)}%`);
          if (heldGun.isOverheated) {
            SinglePlayerHud.setStyle(this.gunFillEl, "background", "linear-gradient(90deg, #b91c1c, #ef4444, #f87171)");
            SinglePlayerHud.setStyle(this.gunFillEl, "boxShadow", "0 0 10px rgba(239, 68, 68, 0.8)");
          } else {
            SinglePlayerHud.setStyle(this.gunFillEl, "background", "linear-gradient(90deg, #f59e0b, #ef4444)");
            SinglePlayerHud.setStyle(this.gunFillEl, "boxShadow", "0 0 6px rgba(245, 158, 11, 0.4)");
          }
        }
      } else {
        SinglePlayerHud.setStyle(this.gunTrackWrapperEl, "display", "none");
      }
    }
  }

  private renderHealthModBlocks(
    _char: Character,
    healthMod: HealthModule | null,
    maxHp: number,
    _curHp: number,
    dt: number,
    visualHpPct: number
  ): void {
    if (!this.healthBlocksContainerEl || !this.healthModTagsEl) return;

    const modifiers = healthMod ? healthMod.getActiveModifiers(_char.properties) : [];
    const activeIds = new Set<string>();

    for (const mod of modifiers) {
      if (mod.rateOrAmount <= 0.001) continue;
      activeIds.add(mod.id);

      let vb = this.visualHealthBlocks.get(mod.id);
      if (!vb) {
        vb = {
          id: mod.id,
          name: mod.name,
          color: mod.color,
          isBurst: mod.type === "instant",
          isPositive: mod.isHeal,
          order: mod.order,
          currentUnits: 0,
          targetUnits: mod.rateOrAmount,
          stableUnits: mod.rateOrAmount,
        };
        this.visualHealthBlocks.set(mod.id, vb);
      } else {
        vb.targetUnits = mod.rateOrAmount;
        vb.stableUnits = mod.rateOrAmount;
        vb.isBurst = mod.type === "instant";
        vb.isPositive = mod.isHeal;
        vb.name = mod.name;
        vb.color = mod.color;
      }
    }

    // Inactive blocks target 0 so their inner edge smoothly shrinks towards the right edge
    for (const [id, vb] of this.visualHealthBlocks.entries()) {
      if (!activeIds.has(id)) {
        vb.targetUnits = 0;
      }
    }

    // Smoothly interpolate currentUnits towards targetUnits
    for (const [id, vb] of this.visualHealthBlocks.entries()) {
      if (vb.currentUnits < vb.targetUnits) {
        const attackRate = vb.isBurst ? 35.0 : 18.0;
        vb.currentUnits += (vb.targetUnits - vb.currentUnits) * (1 - Math.exp(-attackRate * dt));
        if (Math.abs(vb.targetUnits - vb.currentUnits) < 0.2) {
          vb.currentUnits = vb.targetUnits;
        }
      } else if (vb.currentUnits > vb.targetUnits) {
        const decayRate = vb.isBurst ? 8.0 : 14.0;
        vb.currentUnits += (vb.targetUnits - vb.currentUnits) * (1 - Math.exp(-decayRate * dt));
        if (vb.currentUnits < 0.2) {
          vb.currentUnits = 0;
        }
      }

      if (vb.currentUnits <= 0.01 && vb.targetUnits <= 0.001) {
        this.visualHealthBlocks.delete(id);
      }
    }

    // Base health fill and white baseline line track visualHpPct smoothly
    if (this.healthFillEl) {
      SinglePlayerHud.setStyle(this.healthFillEl, "width", `${visualHpPct.toFixed(2)}%`);
    }
    if (this.healthBaselineLineEl) {
      if (visualHpPct <= 0.001) {
        SinglePlayerHud.setStyle(this.healthBaselineLineEl, "display", "none");
      } else {
        SinglePlayerHud.setStyle(this.healthBaselineLineEl, "display", "block");
        SinglePlayerHud.setStyle(this.healthBaselineLineEl, "left", `${visualHpPct.toFixed(2)}%`);
      }
    }

    const sortedBlocks = Array.from(this.visualHealthBlocks.values()).sort((a, b) => a.order - b.order);

    const blockSpecs: Array<{
      key: string;
      className: string;
      left: string;
      width: string;
      background: string;
      borderStyle: string;
      opacity: string;
      title: string;
    }> = [];
    const tagSpecs: Array<{
      key: string;
      className: string;
      icon: string;
      name: string;
      rate: string;
      border: string;
      background: string;
      color: string;
      opacity: string;
      title: string;
    }> = [];

    if (sortedBlocks.length > 0) {
      const positiveBlocks = sortedBlocks.filter((b) => b.isPositive);
      const negativeBlocks = sortedBlocks.filter((b) => !b.isPositive);

      // 1. Subtracting Modifiers (Damage, Aura, Hits):
      // Rendered ON TOP OF and COMPLETELY WITHIN the health block.
      let rightAnchorHp = visualHpPct;
      for (const vb of negativeBlocks) {
        if (vb.currentUnits <= 0.01) continue;
        const widthPct = Math.max(0.4, (vb.currentUnits / Math.max(1, maxHp)) * 100);
        const actualWidth = Math.min(rightAnchorHp, widthPct);
        const leftPct = Math.max(0, rightAnchorHp - actualWidth);
        const units = vb.stableUnits;
        blockSpecs.push({
          key: `neg:${vb.id}`,
          className: "hud-power-block hud-block-neg",
          left: `${leftPct.toFixed(1)}%`,
          width: `${actualWidth.toFixed(1)}%`,
          background: vb.color,
          borderStyle: "1px solid rgba(0, 0, 0, 0.25)",
          opacity: "1",
          title: `${vb.name}: -${Math.round(vb.stableUnits)}${vb.isBurst ? "" : "/s"} (${units.toFixed(1)} HP / sec)`,
        });
        rightAnchorHp = leftPct;
      }

      // 2. Positive Modifiers (Healing):
      // Placed extending OUTWARD to the right of visualHpPct
      let posLeftPct = visualHpPct;
      for (const vb of positiveBlocks) {
        if (vb.currentUnits <= 0.01) continue;
        const units = vb.currentUnits;
        const widthPct = Math.max(0.4, (units / Math.max(1, maxHp)) * 100);
        blockSpecs.push({
          key: `pos:${vb.id}`,
          className: "hud-power-block hud-block-pos",
          left: `${posLeftPct.toFixed(1)}%`,
          width: `${widthPct.toFixed(1)}%`,
          background: vb.color,
          borderStyle: "1px solid rgba(0, 0, 0, 0.25)",
          opacity: "1",
          title: `${vb.name}: +${Math.round(vb.stableUnits)}${vb.isBurst ? "" : "/s"} (${units.toFixed(1)} HP / sec)`,
        });
        posLeftPct += widthPct;
      }

      // Mod tags with + and - signs
      for (const vb of sortedBlocks) {
        if (vb.currentUnits <= 0.01) continue;
        const rateSuffix = vb.isBurst ? "" : "/s";
        const amount = Math.round(vb.stableUnits);
        const sign = vb.isPositive ? "+" : "-";
        const tagOpacity = Math.min(1, Math.max(0.1, vb.currentUnits / (vb.isBurst ? 3 : 1.5))).toFixed(1);
        tagSpecs.push({
          key: vb.id,
          className: "hud-power-tag",
          icon: "",
          name: vb.name,
          rate: `${sign}${amount}${rateSuffix}`,
          border: vb.color,
          background: `${vb.color}33`,
          color: vb.color,
          opacity: tagOpacity,
          title: `${vb.name}: ${sign}${amount}${rateSuffix}`,
        });
      }
    }

    this.lastHealthBlockOrderKey = SinglePlayerHud.syncBarBlockContainer(
      this.healthBlocksContainerEl,
      this.healthBlockEls,
      this.lastHealthBlockOrderKey,
      blockSpecs,
      true
    );
    this.lastHealthTagOrderKey = SinglePlayerHud.syncTagContainer(
      this.healthModTagsEl,
      this.healthTagEls,
      this.lastHealthTagOrderKey,
      tagSpecs
    );
  }

  private static syncBarBlockContainer(
    container: HTMLElement | null,
    pool: Map<string, HTMLElement>,
    prevOrderKey: string,
    specs: Array<{
      key: string;
      className: string;
      left: string;
      width: string;
      background: string;
      borderStyle: string;
      opacity: string;
      title: string;
    }>,
    isHealth: boolean
  ): string {
    if (!container) return prevOrderKey;
    if (specs.length === 0) {
      if (prevOrderKey !== "") {
        container.textContent = "";
        pool.clear();
      }
      return "";
    }
    let nextOrderKey = specs[0].key;
    for (let i = 1; i < specs.length; i++) {
      nextOrderKey += "|" + specs[i].key;
    }
    const structureChanged = nextOrderKey !== prevOrderKey;
    if (structureChanged) {
      const keepKeys = new Set<string>(specs.map((s) => s.key));
      for (const [k, el] of pool.entries()) {
        if (!keepKeys.has(k)) {
          el.remove();
          pool.delete(k);
        }
      }
      for (const spec of specs) {
        let el = pool.get(spec.key);
        if (!el) {
          el = document.createElement("div");
          el.className = spec.className;
          el.style.top = "0";
          el.style.height = "100%";
          if (spec.key.startsWith("pos:")) {
            el.style.borderLeft = spec.borderStyle;
          } else if (isHealth || !spec.key.includes(":ant:")) {
            el.style.borderRight = spec.borderStyle;
          } else {
            el.style.border = spec.borderStyle;
          }
          pool.set(spec.key, el);
        }
        container.appendChild(el);
      }
    }
    for (const spec of specs) {
      const el = pool.get(spec.key)!;
      SinglePlayerHud.setStyle(el, "left", spec.left);
      SinglePlayerHud.setStyle(el, "width", spec.width);
      SinglePlayerHud.setStyle(el, "background", spec.background);
      SinglePlayerHud.setStyle(el, "opacity", spec.opacity);
      if (el.title !== spec.title) el.title = spec.title;
    }
    return nextOrderKey;
  }

  private static syncTagContainer(
    container: HTMLElement | null,
    pool: Map<string, { root: HTMLElement; iconEl?: HTMLElement; nameEl: HTMLElement; rateEl: HTMLElement }>,
    prevOrderKey: string,
    specs: Array<{
      key: string;
      className: string;
      icon: string;
      name: string;
      rate: string;
      border: string;
      background: string;
      color: string;
      opacity: string;
      title: string;
    }>
  ): string {
    if (!container) return prevOrderKey;
    if (specs.length === 0) {
      if (prevOrderKey !== "") {
        container.textContent = "";
        pool.clear();
      }
      return "";
    }
    let nextOrderKey = specs[0].key;
    for (let i = 1; i < specs.length; i++) {
      nextOrderKey += "|" + specs[i].key;
    }
    if (nextOrderKey !== prevOrderKey) {
      const keepKeys = new Set<string>(specs.map((s) => s.key));
      for (const [k, rec] of pool.entries()) {
        if (!keepKeys.has(k)) {
          rec.root.remove();
          pool.delete(k);
        }
      }
      for (const spec of specs) {
        let rec = pool.get(spec.key);
        if (!rec) {
          const root = document.createElement("div");
          root.className = spec.className;
          let iconEl: HTMLElement | undefined;
          if (spec.icon) {
            iconEl = document.createElement("span");
            iconEl.className = "hud-tag-icon";
            iconEl.textContent = spec.icon;
            root.appendChild(iconEl);
          }
          const nameEl = document.createElement("span");
          nameEl.className = "hud-tag-name";
          const rateEl = document.createElement("span");
          rateEl.className = "hud-tag-rate";
          root.appendChild(nameEl);
          root.appendChild(rateEl);
          rec = { root, iconEl, nameEl, rateEl };
          pool.set(spec.key, rec);
        }
        container.appendChild(rec.root);
      }
    }
    for (const spec of specs) {
      const rec = pool.get(spec.key)!;
      if (rec.nameEl.textContent !== spec.name) rec.nameEl.textContent = spec.name;
      if (rec.rateEl.textContent !== spec.rate) rec.rateEl.textContent = spec.rate;
      if (spec.border) {
        if (spec.border.includes("solid") || spec.border.includes("dotted")) {
          SinglePlayerHud.setStyle(rec.root, "border", spec.border);
        } else {
          SinglePlayerHud.setStyle(rec.root, "borderColor", spec.border);
        }
      }
      if (spec.background) SinglePlayerHud.setStyle(rec.root, "background", spec.background);
      if (spec.color) SinglePlayerHud.setStyle(rec.root, "color", spec.color);
      SinglePlayerHud.setStyle(rec.root, "opacity", spec.opacity);
      if (rec.root.title !== spec.title) rec.root.title = spec.title;
    }
    return nextOrderKey;
  }

  private renderPowerBlocks(
    _char: Character,
    maxEnergy: number,
    _curEnergy: number,
    dt: number,
    _infiniteEnergy: boolean,
    visualEnergyPct: number
  ): void {
    if (!this.powerBlocksContainerEl || !this.powerTagsEl) return;

    const energyCap = Math.max(100, maxEnergy);
    const allocations: any[] = [];
    const activeAbilityKeys = new Set<string>();

    if (_char.energyPool && _char.energyPool.enabled) {
      for (const a of _char.energyPool.getActiveAllocations(_char.properties)) {
        const watts = a.isBurst ? (a.demandedWatts || a.grantedWatts) : a.grantedWatts;
        allocations.push({
          key: a.id,
          id: a.id,
          name: a.name,
          color: a.color,
          grantedWatts: watts,
          allowPartialPower: a.allowPartialPower,
          isPositive: false,
          isBurst: a.isBurst ?? false,
          order: a.order,
          isAnticipated: false,
        });
        activeAbilityKeys.add(a.id);
      }
    }

    // Active item consumption (+Watts) — works for hand-held, grappled, and telekinetically floated items
    const activeConsumable = _char.heldObject || _char.grappledTarget || _char.telekineticTarget;
    if (_char.isUsingItem && _char.canConsumeHeldObject() && activeConsumable) {
      const cMod = activeConsumable.consumableModule || activeConsumable.foodModule;
      if (cMod) {
        const energyEffect = cMod.getEffect("energy");
        const hasRemainingEnergy = Boolean(
          energyEffect &&
          energyEffect.enabled &&
          (cMod.unlimited || energyEffect.getRemainingAmount(activeConsumable.properties) > 0.001)
        );
        const speedMult = _char.consumeModule ? _char.consumeModule.getConsumptionSpeedMultiplier(_char.properties) : 1.0;
        const consumeWatts = energyEffect ? energyEffect.getRate(activeConsumable.properties) * speedMult : 0;
        if (hasRemainingEnergy && consumeWatts > 0.001) {
          allocations.push({
            key: "consumable_nutrition",
            id: "consumable_nutrition",
            name: "🍎",
            color: "#22c55e",
            grantedWatts: consumeWatts,
            allowPartialPower: false,
            isPositive: true,
            isBurst: false,
            order: 999,
            isAnticipated: false,
          });
          activeAbilityKeys.add("consumable_nutrition");
        }
      }
    }

    // Anticipated Modifiers (Throw preview, laser aiming)
    const anticipatedMods = _char.getAnticipatedModifiers ? _char.getAnticipatedModifiers() : [];
    for (const ant of anticipatedMods) {
      const canonicalKey = ant.abilityId || ant.id;
      if (activeAbilityKeys.has(canonicalKey)) continue;

      allocations.push({
        key: canonicalKey,
        id: ant.id,
        name: ant.name,
        color: ant.color,
        grantedWatts: ant.amount,
        allowPartialPower: false,
        isPositive: ant.isPositive ?? false,
        isBurst: ant.isBurst,
        order: ant.order ?? 950,
        isAnticipated: true,
      });
    }

    const activeKeys = new Set<string>();
    for (const alloc of allocations) {
      if (alloc.grantedWatts <= 0.001) continue;
      activeKeys.add(alloc.key);

      let vb = this.visualBlocks.get(alloc.key);
      if (!vb) {
        vb = {
          id: alloc.key,
          name: alloc.name,
          color: alloc.color,
          isBurst: alloc.isBurst ?? false,
          allowPartialPower: alloc.allowPartialPower,
          isPositive: alloc.isPositive ?? false,
          order: alloc.order,
          currentWatts: 0,
          targetWatts: alloc.grantedWatts,
          stableWatts: alloc.grantedWatts,
          isAnticipated: alloc.isAnticipated ?? false,
        };
        this.visualBlocks.set(alloc.key, vb);
      } else {
        vb.name = alloc.name;
        vb.color = alloc.color;
        vb.targetWatts = alloc.grantedWatts;
        vb.stableWatts = alloc.grantedWatts;
        vb.isBurst = alloc.isBurst ?? false;
        vb.allowPartialPower = alloc.allowPartialPower;
        vb.isPositive = alloc.isPositive ?? false;
        vb.order = alloc.order;
        vb.isAnticipated = alloc.isAnticipated ?? false;
      }
    }

    // Inactive blocks target 0 so their inner edge smoothly shrinks towards the right edge
    for (const [key, vb] of this.visualBlocks.entries()) {
      if (!activeKeys.has(key)) {
        vb.targetWatts = 0;
      }
    }

    // Smoothly interpolate currentWatts towards targetWatts
    for (const [key, vb] of this.visualBlocks.entries()) {
      if (vb.currentWatts < vb.targetWatts) {
        const attackRate = vb.isBurst && !vb.isAnticipated ? 35.0 : 18.0;
        vb.currentWatts += (vb.targetWatts - vb.currentWatts) * (1 - Math.exp(-attackRate * dt));
        if (Math.abs(vb.targetWatts - vb.currentWatts) < 0.5) {
          vb.currentWatts = vb.targetWatts;
        }
      } else if (vb.currentWatts > vb.targetWatts) {
        const decayRate = vb.isBurst && !vb.isAnticipated ? 8.0 : 14.0;
        vb.currentWatts += (vb.targetWatts - vb.currentWatts) * (1 - Math.exp(-decayRate * dt));
        if (vb.currentWatts < 0.5) {
          vb.currentWatts = 0;
        }
      }

      if (vb.currentWatts <= 0.01 && vb.targetWatts <= 0.001) {
        this.visualBlocks.delete(key);
      }
    }

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    const isExhausted = _char.energyPool?.isExhausted ?? false;
    const alert = _char.energyPool?.lastInsufficientAlert;
    const isStaleExhaustionAlert = Boolean(!isExhausted && alert?.reason?.toLowerCase().includes("exhausted"));
    const isAlertActive = Boolean(alert && alert.expiresAt > now && !isStaleExhaustionAlert);
    const flashEnergy = isAlertActive && (alert?.limitingResource === "energy" || alert?.limitingResource === "both");
    const isLowEnergyWarning = Boolean(_char.energyPool?.isLowEnergyWarningActive(_char.properties));

    // Base energy fill and white baseline line track visualEnergyPct smoothly
    if (this.energyFillEl) {
      SinglePlayerHud.setStyle(this.energyFillEl, "width", `${visualEnergyPct.toFixed(2)}%`);
      if (flashEnergy) {
        SinglePlayerHud.setStyle(this.energyFillEl, "borderRight", "1.5px solid #ffffff");
        SinglePlayerHud.setStyle(this.energyFillEl, "background", "linear-gradient(90deg, #b91c1c, #ef4444, #f87171)");
        SinglePlayerHud.setStyle(this.energyFillEl, "boxShadow", "0 0 12px rgba(239, 68, 68, 0.9)");
      } else if (isLowEnergyWarning) {
        SinglePlayerHud.setStyle(this.energyFillEl, "borderRight", "1.5px solid #fecaca");
        SinglePlayerHud.setStyle(this.energyFillEl, "background", "linear-gradient(90deg, #b91c1c, #ef4444, #f97316)");
        SinglePlayerHud.setStyle(this.energyFillEl, "boxShadow", "0 0 12px rgba(239, 68, 68, 0.85)");
      } else {
        SinglePlayerHud.setStyle(this.energyFillEl, "borderRight", "1.5px solid #fde68a");
        SinglePlayerHud.setStyle(this.energyFillEl, "background", "linear-gradient(90deg, #b45309, #d97706, #fbbf24)");
        SinglePlayerHud.setStyle(this.energyFillEl, "boxShadow", "0 0 6px rgba(245, 158, 11, 0.4)");
      }
    }
    if (this.energyBaselineLineEl) {
      if (visualEnergyPct <= 0.001) {
        SinglePlayerHud.setStyle(this.energyBaselineLineEl, "display", "none");
      } else {
        SinglePlayerHud.setStyle(this.energyBaselineLineEl, "display", "block");
        SinglePlayerHud.setStyle(this.energyBaselineLineEl, "left", `${visualEnergyPct.toFixed(2)}%`);
      }
    }

    const sortedBlocks = Array.from(this.visualBlocks.values()).sort((a, b) => a.order - b.order);

    const blockSpecs: Array<{
      key: string;
      className: string;
      left: string;
      width: string;
      background: string;
      borderStyle: string;
      opacity: string;
      title: string;
    }> = [];
    const tagSpecs: Array<{
      key: string;
      className: string;
      icon: string;
      name: string;
      rate: string;
      border: string;
      background: string;
      color: string;
      opacity: string;
      title: string;
    }> = [];

    if (isAlertActive && alert) {
      const rateSuffix = alert.isBurst ? "" : "/s";
      const amountStr = `-${alert.cost}${rateSuffix}`;
      tagSpecs.push({
        key: "__alert__",
        className: "hud-power-tag hud-tag-denied",
        icon: "⚠️",
        name: alert.abilityName,
        rate: amountStr,
        border: "",
        background: "",
        color: "",
        opacity: "1",
        title: `${alert.abilityName}: ${amountStr} (${alert.reason})`,
      });
    }

    if (sortedBlocks.length > 0) {
      const positiveBlocks = sortedBlocks.filter((b) => b.isPositive);
      const negativeBlocks = sortedBlocks.filter((b) => !b.isPositive);

      // 1. Subtracting Modifiers (Bursts, Power Draws, Anticipated Costs)
      let rightAnchorEnergy = visualEnergyPct;
      for (const vb of negativeBlocks) {
        if (vb.currentWatts <= 0.01) continue;
        const widthPct = Math.max(0.4, (vb.currentWatts / energyCap) * 100);
        const actualWidth = Math.min(rightAnchorEnergy, widthPct);
        const leftPct = Math.max(0, rightAnchorEnergy - actualWidth);
        const joules = vb.stableWatts;
        const antKey = vb.isAnticipated ? "ant" : "act";
        blockSpecs.push({
          key: `neg:${antKey}:${vb.id}`,
          className: `hud-power-block hud-block-neg ${vb.isAnticipated ? "hud-block-anticipated" : ""}`,
          left: `${leftPct.toFixed(1)}%`,
          width: `${actualWidth.toFixed(1)}%`,
          background: vb.color,
          borderStyle: vb.isAnticipated
            ? "1.5px dotted rgba(255, 255, 255, 0.6)"
            : "1px solid rgba(0, 0, 0, 0.25)",
          opacity: vb.isAnticipated ? "0.52" : "1",
          title: `${vb.name}${vb.isAnticipated ? " (Anticipated)" : ""}: -${Math.round(vb.stableWatts)}${vb.isBurst ? "" : "/s"} (${Math.round(joules)} J${vb.isBurst ? "" : " / sec"})`,
        });
        rightAnchorEnergy = leftPct;
      }

      // 2. Positive Modifiers (Nutrition)
      let posLeftPct = visualEnergyPct;
      for (const vb of positiveBlocks) {
        if (vb.currentWatts <= 0.01) continue;
        const joules = vb.currentWatts;
        const widthPct = Math.max(0.4, (joules / energyCap) * 100);
        blockSpecs.push({
          key: `pos:act:${vb.id}`,
          className: "hud-power-block hud-block-pos",
          left: `${posLeftPct.toFixed(1)}%`,
          width: `${widthPct.toFixed(1)}%`,
          background: vb.color,
          borderStyle: "1px solid rgba(0, 0, 0, 0.25)",
          opacity: "1",
          title: `${vb.name}: +${Math.round(vb.stableWatts)}${vb.isBurst ? "" : "/s"} (${Math.round(joules)} J / sec)`,
        });
        posLeftPct += widthPct;
      }

      // Mod tags with + and - signs
      for (const vb of sortedBlocks) {
        if (vb.currentWatts <= 0.01) continue;
        if (isAlertActive && alert && vb.isAnticipated && vb.id === alert.abilityId) continue;

        const rateSuffix = vb.isBurst ? "" : "/s";
        const energyAmount = Math.round(vb.stableWatts);
        const sign = vb.isPositive ? "+" : "-";
        const antKey = vb.isAnticipated ? "ant" : "act";
        const baseTagOpacity = vb.isAnticipated ? 0.65 : 1.0;
        const tagOpacity = Math.min(baseTagOpacity, Math.max(0.1, (vb.currentWatts / 15) * baseTagOpacity)).toFixed(1);

        tagSpecs.push({
          key: `${antKey}:${vb.id}`,
          className: `hud-power-tag ${vb.isAnticipated ? "hud-tag-anticipated" : ""}`,
          icon: "",
          name: vb.name,
          rate: `${sign}${energyAmount}${rateSuffix}`,
          border: vb.isAnticipated ? `1.5px dotted ${vb.color}` : `1.5px solid ${vb.color}`,
          background: vb.isAnticipated ? `${vb.color}18` : `${vb.color}33`,
          color: vb.color,
          opacity: tagOpacity,
          title: `${vb.name}${vb.isAnticipated ? " (Anticipated)" : ""}: ${sign}${energyAmount}${rateSuffix}`,
        });
      }
    }

    this.lastPowerBlockOrderKey = SinglePlayerHud.syncBarBlockContainer(
      this.powerBlocksContainerEl,
      this.powerBlockEls,
      this.lastPowerBlockOrderKey,
      blockSpecs,
      false
    );
    this.lastPowerTagOrderKey = SinglePlayerHud.syncTagContainer(
      this.powerTagsEl,
      this.powerTagEls,
      this.lastPowerTagOrderKey,
      tagSpecs
    );
  }
}

/**
 * EnergyHud orchestrates 1–4 SinglePlayerHud views across active viewports:
 * - Single player: 1 HUD centered at bottom, full width.
 * - 2 Players: 2 HUDs, left and right halves, scaled cleanly.
 * - 3–4 Players: 4 Quadrants (2x2 grid), with Q3 hidden in 3P mode for waiting minimap.
 */
export class EnergyHud {
  private overlay: HTMLElement | null = null;
  private miniPill: HTMLElement | null = null;
  private slots: { slotEl: HTMLElement; hud: SinglePlayerHud; legendEl: HTMLElement; stageWheelEl: HTMLElement }[] = [];
  private lastLegendSignatures: string[] = ["", "", "", ""];
  private lastLegendKey: string[] = ["", "", "", ""];
  private lastLegendEvalMs: number[] = [0, 0, 0, 0];
  private lastLegendHeights: number[] = [0, 0, 0, 0];
  private lastStageWheelSignatures: string[] = ["", "", "", ""];
  private lastStageWheelKey: string[] = ["", "", "", ""];
  private lastStageWheelEvalMs: number[] = [0, 0, 0, 0];
  private lastStageWheelPlacement: ("cursor" | "screen")[] = ["screen", "screen", "screen", "screen"];
  private lastStageWheelDims: Array<{ w: number; h: number }> = [
    { w: 110, h: 56 },
    { w: 110, h: 56 },
    { w: 110, h: 56 },
    { w: 110, h: 56 },
  ];
  private lastMobileLegendSignature: string = "";
  private lastMobileLegendKey: string = "";
  private lastMobileLegendEvalMs: number = 0;
  private cachedCanvas: HTMLCanvasElement | null = null;
  private lastOverlayRect = { left: -1, top: -1, width: -1, height: -1 };
  private lastCanvasBoundsCheckMs: number = 0;
  private canvasBoundsDirty: boolean = true;
  private gameLoop: GameLoop;
  private devPanel: DevPanel;

  public isCollapsed: boolean = false;
  public showLegends: boolean = false;
  private lastUpdateTime: number = 0;

  constructor(gameLoop: GameLoop, devPanel: DevPanel) {
    this.gameLoop = gameLoop;
    this.devPanel = devPanel;

    this.mount();
    this.setupListeners();
  }

  private mount(): void {
    const parent = document.querySelector(".canvas-wrapper");
    if (!parent) return;

    const overlay = document.createElement("div");
    overlay.id = "hud-split-overlay";
    overlay.className = "hud-split-overlay";

    // Collapsed Mini Pill
    const miniPill = document.createElement("div");
    miniPill.id = "energy-hud-mini";
    miniPill.className = "energy-hud-mini hidden";
    miniPill.title = "Click or press 'U' to expand HUD";
    miniPill.innerHTML = `
      <span class="hud-mini-icon" style="color: #ef4444; margin-right: 2px;">❤</span>
      <span class="hud-mini-icon" style="color: #fbbf24;">⚡</span>
      <span style="font-size: 0.72rem; font-weight: 700; margin-left: 2px;">Status</span>
      <button id="btn-energy-hud-expand" class="hud-mini-expand-btn" title="Expand HUD">▲</button>
    `;
    overlay.appendChild(miniPill);

    // Create 4 Viewport Slots
    for (let i = 0; i < 4; i++) {
      const slotEl = document.createElement("div");
      slotEl.className = "hud-viewport-slot";
      slotEl.dataset.slotIndex = i.toString();

      const hud = new SinglePlayerHud(i);
      const legendEl = document.createElement("div");
      legendEl.className = "viewport-control-legend hidden";
      legendEl.dataset.viewportIndex = i.toString();

      const stageWheelEl = document.createElement("div");
      stageWheelEl.className = "viewport-stage-wheel-hud hidden";
      stageWheelEl.dataset.viewportIndex = i.toString();

      slotEl.appendChild(hud.rootEl);
      slotEl.appendChild(legendEl);
      slotEl.appendChild(stageWheelEl);
      overlay.appendChild(slotEl);

      this.slots.push({ slotEl, hud, legendEl, stageWheelEl });
    }

    parent.appendChild(overlay);
    this.overlay = overlay;
    this.miniPill = miniPill;
  }

  private setupListeners(): void {
    this.miniPill?.addEventListener("click", () => this.toggleCollapse());

    // Hotkey 'U' to toggle HUD collapse
    window.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT" || (e.target as HTMLElement)?.tagName === "TEXTAREA") {
        return;
      }
      if ((e.key === "u" || e.key === "U") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        this.toggleCollapse();
      }
    });

    window.addEventListener("resize", () => {
      this.canvasBoundsDirty = true;
    });
  }

  public toggleCollapse(): void {
    this.isCollapsed = !this.isCollapsed;
    if (this.isCollapsed) {
      this.miniPill?.classList.remove("hidden");
      for (const slot of this.slots) {
        slot.hud.rootEl.style.display = "none";
      }
    } else {
      this.miniPill?.classList.add("hidden");
    }
  }

  /**
   * Returns the primary character to inspect in single-player mode.
   * Strictly binds to active player characters (never the arena dummy).
   */
  public getTargetCharacter(): Character | null {
    const pm = this.gameLoop?.playerManager;
    if (!pm || pm.players.size === 0) {
      return null;
    }

    if (this.devPanel?.selectedEntity instanceof Object && (this.devPanel.selectedEntity as any).isCharacter) {
      const selected = this.devPanel.selectedEntity as Character;
      for (const p of pm.players.values()) {
        if (p.character === selected) {
          return selected;
        }
      }
    }

    return (
      pm.primaryCharacter ||
      pm.baseCharacter ||
      pm.players.values().next().value?.character ||
      null
    );
  }

  public getDeviceForCharacter(char: Character | null): BlockDeviceChannel {
    const pm = this.gameLoop?.playerManager;
    const im = this.gameLoop?.inputManager;
    if (pm && char) {
      for (const p of pm.players.values()) {
        if (p.character === char) {
          if (p.isTouch) {
            if (pm.activeTouchSessionDevice === "gamepad") return "gamepad";
            if (pm.activeTouchSessionDevice === "keyboard") return "keyboardMouse";
            return "touch";
          }
          if (!p.isKeyboard) return "gamepad";
          if (pm.players.size === 1 && im?.isUsingGamepad) return "gamepad";
          return "keyboardMouse";
        }
      }
    }
    if (im?.isUsingGamepad || im?.activeInputDevice === "gamepad") {
      return "gamepad";
    }
    return "keyboardMouse";
  }

  private updateViewportLegend(
    slotIdx: number,
    char: Character | null,
    device: BlockDeviceChannel,
    density: "single" | "split2" | "quad",
    nowMs: number,
    forceMeasure: boolean = false
  ): number {
    const slot = this.slots[slotIdx];
    if (!slot) return 0;
    const legendEl = slot.legendEl;
    if (!this.showLegends || !char) {
      if (!legendEl.classList.contains("hidden")) {
        legendEl.classList.add("hidden");
      }
      this.lastLegendSignatures[slotIdx] = "";
      this.lastLegendKey[slotIdx] = "";
      this.lastLegendHeights[slotIdx] = 0;
      return 0;
    }

    const stageKeyStr = `${char.stagedAction || ""}|${Object.entries(char.stagedActions || {}).map(([g, v]) => `${g}=${v}`).join(",")}`;
    const fastKey = `${getControlSchemaRevision()}|${char.id}|${char.prefabId ?? ""}|${device}|${density}|${stageKeyStr}`;
    const cacheFresh = fastKey === this.lastLegendKey[slotIdx] && nowMs - this.lastLegendEvalMs[slotIdx] < 250;
    if (cacheFresh && !forceMeasure) {
      return this.lastLegendHeights[slotIdx];
    }

    this.lastLegendKey[slotIdx] = fastKey;
    this.lastLegendEvalMs[slotIdx] = nowMs;

    const items = buildDynamicControlLegend(char, device);
    const sig = computeLegendSignature(items, char.id, device);
    const densityChanged = legendEl.dataset.density !== density;
    if (densityChanged) {
      legendEl.dataset.density = density;
    }

    if (items.length === 0) {
      if (!legendEl.classList.contains("hidden")) {
        legendEl.classList.add("hidden");
      }
      this.lastLegendSignatures[slotIdx] = sig;
      this.lastLegendHeights[slotIdx] = 0;
      return 0;
    }

    let domChanged = densityChanged || forceMeasure;
    if (sig !== this.lastLegendSignatures[slotIdx]) {
      this.lastLegendSignatures[slotIdx] = sig;
      const modeBadge =
        device === "gamepad"
          ? `<span class="ctrl-legend-device pad" title="Gamepad Controls">🎮</span>`
          : `<span class="ctrl-legend-device kbm" title="Keyboard & Mouse Controls">⌨️</span>`;
      legendEl.innerHTML = `${modeBadge}${renderLegendItemsHtml(items, "strip")}`;
      domChanged = true;
    }
    if (legendEl.classList.contains("hidden")) {
      legendEl.classList.remove("hidden");
      domChanged = true;
    }
    if (domChanged || this.lastLegendHeights[slotIdx] <= 0) {
      this.lastLegendHeights[slotIdx] = legendEl.offsetHeight || 22;
    }
    return this.lastLegendHeights[slotIdx];
  }

  private updateStageWheelHud(
    slotIdx: number,
    char: Character | null,
    device: BlockDeviceChannel,
    density: "single" | "split2" | "quad",
    nowMs: number = performance.now()
  ): void {
    const slot = this.slots[slotIdx];
    if (!slot) return;
    const wheelEl = slot.stageWheelEl;

    if (!char || device !== "keyboardMouse") {
      if (!wheelEl.classList.contains("hidden")) {
        wheelEl.classList.add("hidden");
      }
      this.lastStageWheelSignatures[slotIdx] = "";
      this.lastStageWheelKey[slotIdx] = "";
      return;
    }

    const stageKeyStr = `${char.stagedAction || ""}|${Object.entries(char.stagedActions || {}).map(([g, v]) => `${g}=${v}`).join(",")}`;
    const fastKey = `${getControlSchemaRevision()}|${char.id}|${char.prefabId ?? ""}|${device}|${density}|${char.locomotionMode || "walk"}|${stageKeyStr}`;
    let placement: "cursor" | "screen" = this.lastStageWheelPlacement[slotIdx];

    if (fastKey !== this.lastStageWheelKey[slotIdx] || nowMs - this.lastStageWheelEvalMs[slotIdx] >= 500) {
      this.lastStageWheelKey[slotIdx] = fastKey;
      this.lastStageWheelEvalMs[slotIdx] = nowMs;

      const previews = buildStageScrollPreviews(char, device);
      if (previews.length === 0) {
        if (!wheelEl.classList.contains("hidden")) {
          wheelEl.classList.add("hidden");
        }
        this.lastStageWheelSignatures[slotIdx] = "";
        return;
      }

      const scrollerCfg = getResolvedStageScrollerForCharacter(char, device);
      placement = scrollerCfg.hudPlacement;
      this.lastStageWheelPlacement[slotIdx] = placement;
      const iconOnly = scrollerCfg.hudIconOnly;
      const layout = scrollerCfg.hudLayout;

      let attrChanged = false;
      if (wheelEl.dataset.density !== density) {
        wheelEl.dataset.density = density;
        attrChanged = true;
      }
      if (wheelEl.dataset.placement !== placement) {
        wheelEl.dataset.placement = placement;
        attrChanged = true;
      }
      if (wheelEl.dataset.layout !== layout) {
        wheelEl.dataset.layout = layout;
        attrChanged = true;
      }
      const iconOnlyFlag = iconOnly ? "1" : "0";
      if (wheelEl.dataset.iconOnly !== iconOnlyFlag) {
        wheelEl.dataset.iconOnly = iconOnlyFlag;
        attrChanged = true;
      }

      const sig =
        `${getControlSchemaRevision()}|${density}|${placement}|${layout}|${iconOnlyFlag}|` +
        previews
          .map(
            (p) =>
              `${p.group}:${p.scrollUpIndex}:${p.scrollUpIcon || ""}:${p.scrollUpLabel}:${p.scrollUpKey || ""}|${p.currentIndex}:${p.currentIcon || ""}:${p.currentLabel}:${p.currentKey || ""}|${p.scrollDownIndex}:${p.scrollDownIcon || ""}:${p.scrollDownLabel}:${p.scrollDownKey || ""}|${p.stages.map((s) => `${s.index}:${s.active ? 1 : 0}:${s.icon || ""}:${s.label}:${s.key || ""}`).join(",")}`
          )
          .join(";");

      let htmlChanged = false;
      if (sig !== this.lastStageWheelSignatures[slotIdx]) {
        this.lastStageWheelSignatures[slotIdx] = sig;
        htmlChanged = true;
        const showGroupHeader = previews.length > 1;
        const renderRow = (
          role: "up" | "cur" | "down" | "item",
          arrow: string,
          label: string,
          icon?: string,
          key?: string
        ): string => {
          const iconHtml = icon
            ? `<span class="stage-wheel-icon">${escapeStageHudHtml(icon)}</span>`
            : "";
          const hideTextForIcons = iconOnly && Boolean(icon);
          const labelHtml = hideTextForIcons
            ? ""
            : `<span class="stage-wheel-label">${escapeStageHudHtml(label)}</span>`;
          const keyHtml = !hideTextForIcons && key
            ? `<span class="stage-wheel-key">${escapeStageHudHtml(key)}</span>`
            : "";
          const arrowHtml = arrow
            ? `<span class="stage-wheel-arrow">${arrow}</span>`
            : "";
          return `
            <div class="stage-wheel-row stage-wheel-${role}" title="${escapeStageHudHtml(label)}">
              ${arrowHtml}
              ${iconHtml}
              ${labelHtml}
              ${keyHtml}
            </div>
          `;
        };

        wheelEl.innerHTML = previews
          .map((p) => {
            const groupTitle = showGroupHeader
              ? `<div class="stage-wheel-group-title">${escapeStageHudHtml(p.group)}</div>`
              : "";
            const rowsHtml = layout === "fixed"
              ? p.stages
                .map((s) => renderRow(s.active ? "cur" : "item", "", s.label, s.icon, s.key))
                .join("")
              : [
                renderRow("up", "▲", p.scrollUpLabel, p.scrollUpIcon, p.scrollUpKey),
                renderRow("cur", "", p.currentLabel, p.currentIcon, p.currentKey),
                renderRow("down", "▼", p.scrollDownLabel, p.scrollDownIcon, p.scrollDownKey),
              ].join("");
            return `
              <div class="stage-wheel-stack">
                ${groupTitle}
                ${rowsHtml}
              </div>
            `;
          })
          .join("");
      }

      if (wheelEl.classList.contains("hidden")) {
        wheelEl.classList.remove("hidden");
        attrChanged = true;
      }

      if (placement === "cursor" && (htmlChanged || attrChanged)) {
        this.lastStageWheelDims[slotIdx] = {
          w: wheelEl.offsetWidth || 110,
          h: wheelEl.offsetHeight || 56,
        };
      }
    } else if (wheelEl.classList.contains("hidden")) {
      return;
    }

    if (placement === "screen") {
      if (wheelEl.style.left !== "") wheelEl.style.left = "";
      if (wheelEl.style.top !== "") wheelEl.style.top = "";
      return;
    }

    // Position the vertical stack directly to the right of the player's cursor in viewport CSS pixels
    const im = this.gameLoop?.inputManager;
    if (im) {
      const canvas = this.cachedCanvas;
      const overlayW = this.lastOverlayRect.width > 0 ? this.lastOverlayRect.width : 1000;
      const overlayH = this.lastOverlayRect.height > 0 ? this.lastOverlayRect.height : 700;
      const worldPos = im.actualMousePos;
      let localX = 0;
      let localY = 0;
      let slotW = overlayW;
      let slotH = overlayH;

      if (im.keyboardViewport && canvas) {
        const vp = im.keyboardViewport;
        const cssScaleX = overlayW / Math.max(1, canvas.width);
        const cssScaleY = overlayH / Math.max(1, canvas.height);
        localX = (worldPos.x * vp.scale + vp.offsetX - vp.x) * cssScaleX;
        localY = (worldPos.y * vp.scale + vp.offsetY - vp.y) * cssScaleY;
        slotW = vp.width * cssScaleX;
        slotH = vp.height * cssScaleY;
      } else {
        const arena = this.gameLoop.arena;
        localX = (worldPos.x / Math.max(0.001, arena.width)) * overlayW;
        localY = (worldPos.y / Math.max(0.001, arena.height)) * overlayH;
      }

      const offsetRight = 20;
      const dims = this.lastStageWheelDims[slotIdx];
      const wheelW = dims?.w || 110;
      const wheelH = dims?.h || 56;
      const halfH = wheelH * 0.5;
      const clampedLeft = Math.max(4, Math.min(localX + offsetRight, Math.max(4, slotW - wheelW - 6)));
      const clampedTop = Math.max(halfH + 4, Math.min(localY, Math.max(halfH + 4, slotH - halfH - 4)));

      this.applyStyleIfChanged(wheelEl.style, "left", `${Math.round(clampedLeft)}px`);
      this.applyStyleIfChanged(wheelEl.style, "top", `${Math.round(clampedTop)}px`);
    }
  }

  public syncMobileLegend(char: Character | null, device: BlockDeviceChannel, nowMs: number = performance.now()): void {
    const mobileMenuEl = document.getElementById("mobile-expanded-menu");
    if (mobileMenuEl && mobileMenuEl.classList.contains("hidden")) {
      return;
    }
    const listEl = document.getElementById("mobile-dynamic-controls-list");
    if (!listEl) return;
    if (!char) {
      if (this.lastMobileLegendSignature !== "__empty__") {
        listEl.innerHTML = `<div class="dynamic-controls-empty" style="font-size: 0.72rem; color: #64748b; font-style: italic; padding: 6px 4px;">No active character.</div>`;
        this.lastMobileLegendSignature = "__empty__";
        this.lastMobileLegendKey = "";
      }
      return;
    }

    const stageKeyStr = `${char.stagedAction || ""}|${Object.entries(char.stagedActions || {}).map(([g, v]) => `${g}=${v}`).join(",")}`;
    const fastKey = `${getControlSchemaRevision()}|${char.id}|${char.prefabId ?? ""}|${device}|${char.name ?? ""}|${stageKeyStr}`;
    if (fastKey === this.lastMobileLegendKey && nowMs - this.lastMobileLegendEvalMs < 250) {
      return;
    }

    this.lastMobileLegendKey = fastKey;
    this.lastMobileLegendEvalMs = nowMs;

    const items = buildDynamicControlLegend(char, device);
    const sig = computeLegendSignature(items, char.id, device);
    if (sig === this.lastMobileLegendSignature) return;
    this.lastMobileLegendSignature = sig;

    const headingEl = document.getElementById("mobile-controls-heading");
    if (headingEl) {
      const modeText = device === "gamepad" ? "Gamepad" : "Keyboard & Mouse";
      const charLabel = char.name && char.name.trim() ? char.name.trim() : "Character";
      headingEl.textContent = `${charLabel} (${modeText})`;
    }
    listEl.innerHTML = renderLegendItemsHtml(items, "list");
  }

  private applyStyleIfChanged(
    style: CSSStyleDeclaration,
    prop: "display" | "left" | "top" | "width" | "height" | "transform" | "transformOrigin" | "bottom",
    value: string
  ): void {
    if (style[prop] !== value) {
      style[prop] = value;
    }
  }

  /**
   * Main 60 FPS update loop.
   */
  public update(deltaSeconds?: number): void {
    if (!this.overlay) return;

    const now = typeof performance !== "undefined" ? performance.now() : Date.now();

    // 1. Align overlay with canvas only when dirty or periodically (avoids 60Hz forced reflows)
    if (!this.cachedCanvas || !this.cachedCanvas.isConnected) {
      this.cachedCanvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;
      this.canvasBoundsDirty = true;
    }
    let overlayW = this.lastOverlayRect.width > 0 ? this.lastOverlayRect.width : 1000;
    let overlayResized = false;
    if (this.cachedCanvas && (this.canvasBoundsDirty || this.lastOverlayRect.width <= 0 || now - this.lastCanvasBoundsCheckMs >= 300)) {
      this.canvasBoundsDirty = false;
      this.lastCanvasBoundsCheckMs = now;
      const left = this.cachedCanvas.offsetLeft;
      const top = this.cachedCanvas.offsetTop;
      const width = this.cachedCanvas.offsetWidth;
      const height = this.cachedCanvas.offsetHeight;
      if (width > 0) overlayW = width;
      if (
        left !== this.lastOverlayRect.left ||
        top !== this.lastOverlayRect.top ||
        width !== this.lastOverlayRect.width ||
        height !== this.lastOverlayRect.height
      ) {
        overlayResized = width !== this.lastOverlayRect.width;
        this.lastOverlayRect = { left, top, width, height };
        this.applyStyleIfChanged(this.overlay.style, "left", `${left}px`);
        this.applyStyleIfChanged(this.overlay.style, "top", `${top}px`);
        this.applyStyleIfChanged(this.overlay.style, "width", `${width}px`);
        this.applyStyleIfChanged(this.overlay.style, "height", `${height}px`);
      }
    }

    let dt =
      deltaSeconds !== undefined && deltaSeconds > 0
        ? deltaSeconds
        : this.lastUpdateTime > 0
          ? (now - this.lastUpdateTime) / 1000
          : 0.016;
    if (dt > 0.1) dt = 0.1;
    if (dt < 0.001) dt = 0.016;
    this.lastUpdateTime = now;

    if (this.isCollapsed) {
      if (this.miniPill && this.miniPill.classList.contains("hidden")) {
        this.miniPill.classList.remove("hidden");
      }
    } else {
      if (this.miniPill && !this.miniPill.classList.contains("hidden")) {
        this.miniPill.classList.add("hidden");
      }
    }

    const isSplit = this.gameLoop.isSplitScreen && this.gameLoop.playerManager.players.size >= 2;
    const activePlayerEntries = Array.from(this.gameLoop.playerManager.players.values()).sort(
      (a, b) => a.playerNumber - b.playerNumber
    );

    if (!isSplit || activePlayerEntries.length <= 1) {
      // =======================================================================
      // MODE 1: SINGLE PLAYER (Full Screen)
      // =======================================================================
      const joinedChar = this.getTargetCharacter();
      const legendChar = joinedChar || this.gameLoop.character || null;
      const legendDevice = this.getDeviceForCharacter(legendChar);

      const s0 = this.slots[0];
      this.applyStyleIfChanged(s0.slotEl.style, "display", "block");
      this.applyStyleIfChanged(s0.slotEl.style, "left", "0px");
      this.applyStyleIfChanged(s0.slotEl.style, "top", "0px");
      this.applyStyleIfChanged(s0.slotEl.style, "width", "100%");
      this.applyStyleIfChanged(s0.slotEl.style, "height", "100%");

      const legendH = this.updateViewportLegend(0, legendChar, legendDevice, "single", now, overlayResized);
      this.updateStageWheelHud(0, legendChar, legendDevice, "single", now);
      this.syncMobileLegend(legendChar, legendDevice, now);

      if (this.isCollapsed || !joinedChar) {
        this.applyStyleIfChanged(s0.hud.rootEl.style, "display", "none");
        if (!joinedChar) s0.hud.reset();
      } else {
        this.applyStyleIfChanged(s0.hud.rootEl.style, "display", "block");
        const baseW = 820;
        const isGamepadActive =
          legendDevice === "gamepad" ||
          (Boolean(this.gameLoop.playerManager?.isTouchPrimarySession) &&
            this.gameLoop.playerManager?.activeTouchSessionDevice === "gamepad");
        const isMobileTopHud =
          !isGamepadActive &&
          (document.documentElement.classList.contains("dev-mobile-preview") ||
            document.documentElement.classList.contains("mobile-touch-active") ||
            Boolean(this.gameLoop.playerManager?.isTouchPrimarySession) ||
            window.matchMedia(
              "(pointer: coarse) and (orientation: landscape), (max-height: 600px) and (orientation: landscape), (max-width: 1000px) and (max-height: 600px), (max-height: 520px)"
            ).matches);

        if (isMobileTopHud) {
          const availW = Math.max(240, overlayW - 110);
          const scale = Math.min(0.86, Math.max(0.38, availW / baseW));
          s0.hud.rootEl.classList.toggle("hud-top-anchored", true);
          this.applyStyleIfChanged(s0.hud.rootEl.style, "transformOrigin", "top center");
          this.applyStyleIfChanged(s0.hud.rootEl.style, "bottom", "auto");
          this.applyStyleIfChanged(s0.hud.rootEl.style, "top", "max(8px, env(safe-area-inset-top))");
          this.applyStyleIfChanged(s0.hud.rootEl.style, "transform", `translateX(-50%) scale(${scale.toFixed(3)})`);
        } else {
          const availW = overlayW - 24;
          const scale = Math.min(1.0, Math.max(0.4, availW / baseW));
          s0.hud.rootEl.classList.toggle("hud-top-anchored", false);
          this.applyStyleIfChanged(s0.hud.rootEl.style, "transformOrigin", "bottom center");
          this.applyStyleIfChanged(s0.hud.rootEl.style, "top", "auto");
          this.applyStyleIfChanged(s0.hud.rootEl.style, "transform", `translateX(-50%) scale(${scale.toFixed(3)})`);
          this.applyStyleIfChanged(s0.hud.rootEl.style, "bottom", legendH > 0 ? `${legendH + 10}px` : "16px");
        }
        s0.hud.update(joinedChar, dt, undefined, undefined, false);
      }

      // Hide remaining slots
      for (let i = 1; i < 4; i++) {
        this.applyStyleIfChanged(this.slots[i].slotEl.style, "display", "none");
        if (!this.slots[i].legendEl.classList.contains("hidden")) {
          this.slots[i].legendEl.classList.add("hidden");
        }
        if (!this.slots[i].stageWheelEl.classList.contains("hidden")) {
          this.slots[i].stageWheelEl.classList.add("hidden");
        }
        this.lastLegendSignatures[i] = "";
        this.lastLegendKey[i] = "";
        this.lastStageWheelSignatures[i] = "";
        this.lastStageWheelKey[i] = "";
        this.slots[i].hud.reset();
      }
    } else if (activePlayerEntries.length === 2) {
      // =======================================================================
      // MODE 2: 2 PLAYERS (Left and Right Halves)
      // =======================================================================
      const baseW = 820;
      const halfW = overlayW * 0.5;
      const availW = halfW - 16;
      const scale = Math.min(0.85, Math.max(0.35, availW / baseW));

      for (let i = 0; i < 2; i++) {
        const pe = activePlayerEntries[i];
        const s = this.slots[i];
        const dev: BlockDeviceChannel = pe.isKeyboard ? "keyboardMouse" : "gamepad";
        this.applyStyleIfChanged(s.slotEl.style, "display", "block");
        this.applyStyleIfChanged(s.slotEl.style, "top", "0px");
        this.applyStyleIfChanged(s.slotEl.style, "height", "100%");
        this.applyStyleIfChanged(s.slotEl.style, "width", "50%");
        this.applyStyleIfChanged(s.slotEl.style, "left", i === 0 ? "0px" : "50%");

        const legendH = this.updateViewportLegend(i, pe.character, dev, "split2", now, overlayResized);
        this.updateStageWheelHud(i, pe.character, dev, "split2", now);

        if (this.isCollapsed) {
          this.applyStyleIfChanged(s.hud.rootEl.style, "display", "none");
        } else {
          this.applyStyleIfChanged(s.hud.rootEl.style, "display", "block");
          this.applyStyleIfChanged(s.hud.rootEl.style, "transform", `translateX(-50%) scale(${scale.toFixed(3)})`);
          this.applyStyleIfChanged(s.hud.rootEl.style, "bottom", legendH > 0 ? `${legendH + 8}px` : "12px");
          const displayName = pe.character.hasCustomName && pe.character.name ? pe.character.name : `Player ${pe.playerNumber}`;
          s.hud.update(pe.character, dt, `P${pe.playerNumber}: ${displayName}`, pe.color, true);
        }
      }

      const p0 = activePlayerEntries[0];
      if (p0) {
        this.syncMobileLegend(p0.character, p0.isKeyboard ? "keyboardMouse" : "gamepad", now);
      }

      // Hide slots 2, 3
      for (let i = 2; i < 4; i++) {
        this.applyStyleIfChanged(this.slots[i].slotEl.style, "display", "none");
        if (!this.slots[i].legendEl.classList.contains("hidden")) {
          this.slots[i].legendEl.classList.add("hidden");
        }
        if (!this.slots[i].stageWheelEl.classList.contains("hidden")) {
          this.slots[i].stageWheelEl.classList.add("hidden");
        }
        this.lastLegendSignatures[i] = "";
        this.lastLegendKey[i] = "";
        this.lastStageWheelSignatures[i] = "";
        this.lastStageWheelKey[i] = "";
        this.slots[i].hud.reset();
      }
    } else {
      // =======================================================================
      // MODE 3: 3–4 PLAYERS (4 Quadrants)
      // =======================================================================
      const baseW = 820;
      const quadW = overlayW * 0.5;
      const availW = quadW - 16;
      const scale = Math.min(0.62, Math.max(0.3, availW / baseW));

      const quadCoords = [
        { left: "0px", top: "0px" }, // Q0: Top-Left (P1)
        { left: "50%", top: "0px" }, // Q1: Top-Right (P2)
        { left: "0px", top: "50%" }, // Q2: Bottom-Left (P3)
        { left: "50%", top: "50%" }, // Q3: Bottom-Right (P4)
      ];

      for (let i = 0; i < 4; i++) {
        const s = this.slots[i];
        if (i < activePlayerEntries.length) {
          const pe = activePlayerEntries[i];
          const dev: BlockDeviceChannel = pe.isKeyboard ? "keyboardMouse" : "gamepad";
          this.applyStyleIfChanged(s.slotEl.style, "display", "block");
          this.applyStyleIfChanged(s.slotEl.style, "left", quadCoords[i].left);
          this.applyStyleIfChanged(s.slotEl.style, "top", quadCoords[i].top);
          this.applyStyleIfChanged(s.slotEl.style, "width", "50%");
          this.applyStyleIfChanged(s.slotEl.style, "height", "50%");

          const legendH = this.updateViewportLegend(i, pe.character, dev, "quad", now, overlayResized);
          this.updateStageWheelHud(i, pe.character, dev, "quad", now);

          if (this.isCollapsed) {
            this.applyStyleIfChanged(s.hud.rootEl.style, "display", "none");
          } else {
            this.applyStyleIfChanged(s.hud.rootEl.style, "display", "block");
            this.applyStyleIfChanged(s.hud.rootEl.style, "transform", `translateX(-50%) scale(${scale.toFixed(3)})`);
            this.applyStyleIfChanged(s.hud.rootEl.style, "bottom", legendH > 0 ? `${legendH + 6}px` : "8px");
            const displayName = pe.character.hasCustomName && pe.character.name ? pe.character.name : `Player ${pe.playerNumber}`;
            s.hud.update(pe.character, dt, `P${pe.playerNumber}: ${displayName}`, pe.color, true);
          }
        } else {
          // If only 3 players, Q3 is hidden so overview minimap is clean
          this.applyStyleIfChanged(s.slotEl.style, "display", "none");
          if (!s.legendEl.classList.contains("hidden")) {
            s.legendEl.classList.add("hidden");
          }
          if (!s.stageWheelEl.classList.contains("hidden")) {
            s.stageWheelEl.classList.add("hidden");
          }
          this.lastLegendSignatures[i] = "";
          this.lastLegendKey[i] = "";
          this.lastStageWheelSignatures[i] = "";
          this.lastStageWheelKey[i] = "";
          s.hud.reset();
        }
      }

      const p0 = activePlayerEntries[0];
      if (p0) {
        this.syncMobileLegend(p0.character, p0.isKeyboard ? "keyboardMouse" : "gamepad", now);
      }
    }
  }
}
