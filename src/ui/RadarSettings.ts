export type RadarDisplayMode = "off" | "compass" | "map";
export type RadarVisionMode = "lineOfSight" | "rangeOnly" | "seeEverything";
export type RadarDetailPreset = "minimal" | "standard" | "full";

export interface RadarSettings {
  // Developer Feature Availability & Boot Default
  allowCompass: boolean;
  allowMap: boolean;
  defaultMode: RadarDisplayMode;

  // Vision & LOS
  visionMode: RadarVisionMode;
  maxRange: number; // 0 = unlimited
  losColliderSamples: boolean; // true = any part of target collider, false = center-only
  showOnScreenTargetsOnCompass: boolean;
  hideHeldBySelf: boolean;

  // Object Filters
  showCharacters: boolean;
  showFood: boolean;
  showMedpacks: boolean;
  showGuns: boolean;
  showOtherItems: boolean;
  showBullets: boolean;

  // Information Detail
  showEmoji: boolean;
  showColor: boolean;
  showDistanceScale: boolean;
  showDistanceText: boolean;
  showElevationIndicator: boolean;
  showHealthRing: boolean;
  showCharacterNames: boolean;
  showFacingDirection: boolean;

  // Lost-Sight / Memory
  lostSightCharactersFadeSec: number;
  lostSightItemsFadeSec: number;
  mapLostSightExpandSec: number;
  mapLostSightExpandSpeed: number; // world units per second
  mapLostSightAffectsItems: boolean;

  // Compass Appearance
  compassRadiusPx: number;
  compassOpacity: number;
  compassEdgeMarginPx: number;
  compassShowRingOutline: boolean;

  // Minimap Appearance
  mapOpacity: number;
  mapScale: number; // fraction of viewport
  mapShowWalls: boolean;
  mapShowWallHeights: boolean;
}

export const DEFAULT_RADAR_SETTINGS: RadarSettings = {
  // Developer Feature Availability & Boot Default
  allowCompass: true,
  allowMap: true,
  defaultMode: "compass",

  // Vision & LOS
  visionMode: "lineOfSight",
  maxRange: 0,
  losColliderSamples: true,
  showOnScreenTargetsOnCompass: true,
  hideHeldBySelf: true,

  // Object Filters
  showCharacters: true,
  showFood: true,
  showMedpacks: true,
  showGuns: true,
  showOtherItems: true,
  showBullets: false,

  // Information Detail
  showEmoji: true,
  showColor: true,
  showDistanceScale: true,
  showDistanceText: false,
  showElevationIndicator: true,
  showHealthRing: false,
  showCharacterNames: false,
  showFacingDirection: true,

  // Lost-Sight / Memory
  lostSightCharactersFadeSec: 2.5,
  lostSightItemsFadeSec: 1.2,
  mapLostSightExpandSec: 4.0,
  mapLostSightExpandSpeed: 3.5,
  mapLostSightAffectsItems: true,

  // Compass Appearance
  compassRadiusPx: 125,
  compassOpacity: 0.85,
  compassEdgeMarginPx: 24,
  compassShowRingOutline: true,

  // Minimap Appearance
  mapOpacity: 0.55,
  mapScale: 0.78,
  mapShowWalls: true,
  mapShowWallHeights: true,
};

const SETTINGS_STORAGE_KEY = "pcg_radar_settings_v1";
const MODE_STORAGE_KEY = "pcg_radar_mode_v1";
const WORLD_SIG_STORAGE_KEY = "pcg_radar_settings_world_sig_v1";

function isValidMode(v: unknown): v is RadarDisplayMode {
  return v === "off" || v === "compass" || v === "map";
}

function isValidVisionMode(v: unknown): v is RadarVisionMode {
  return v === "lineOfSight" || v === "rangeOnly" || v === "seeEverything";
}

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSettings(raw: Partial<RadarSettings> | null | undefined): RadarSettings {
  const d = DEFAULT_RADAR_SETTINGS;
  if (!raw || typeof raw !== "object") return { ...d };
  const bool = (v: unknown, fb: boolean) => (typeof v === "boolean" ? v : fb);
  const allowCompass = bool(raw.allowCompass, d.allowCompass);
  const allowMap = bool(raw.allowMap, d.allowMap);
  const rawDefaultMode = isValidMode(raw.defaultMode) ? raw.defaultMode : d.defaultMode;
  const defaultMode: RadarDisplayMode =
    (rawDefaultMode === "compass" && !allowCompass) ||
    (rawDefaultMode === "map" && !allowMap)
      ? "off"
      : rawDefaultMode;
  return {
    allowCompass,
    allowMap,
    defaultMode,

    visionMode: isValidVisionMode(raw.visionMode) ? raw.visionMode : d.visionMode,
    maxRange: clampNum(raw.maxRange, d.maxRange, 0, 80),
    losColliderSamples: bool(raw.losColliderSamples, d.losColliderSamples),
    showOnScreenTargetsOnCompass: bool(raw.showOnScreenTargetsOnCompass, d.showOnScreenTargetsOnCompass),
    hideHeldBySelf: bool(raw.hideHeldBySelf, d.hideHeldBySelf),

    showCharacters: bool(raw.showCharacters, d.showCharacters),
    showFood: bool(raw.showFood, d.showFood),
    showMedpacks: bool(raw.showMedpacks, d.showMedpacks),
    showGuns: bool(raw.showGuns, d.showGuns),
    showOtherItems: bool(raw.showOtherItems, d.showOtherItems),
    showBullets: bool(raw.showBullets, d.showBullets),

    showEmoji: bool(raw.showEmoji, d.showEmoji),
    showColor: bool(raw.showColor, d.showColor),
    showDistanceScale: bool(raw.showDistanceScale, d.showDistanceScale),
    showDistanceText: bool(raw.showDistanceText, d.showDistanceText),
    showElevationIndicator: bool(raw.showElevationIndicator, d.showElevationIndicator),
    showHealthRing: bool(raw.showHealthRing, d.showHealthRing),
    showCharacterNames: bool(raw.showCharacterNames, d.showCharacterNames),
    showFacingDirection: bool(raw.showFacingDirection, d.showFacingDirection),

    lostSightCharactersFadeSec: clampNum(raw.lostSightCharactersFadeSec, d.lostSightCharactersFadeSec, 0, 15),
    lostSightItemsFadeSec: clampNum(raw.lostSightItemsFadeSec, d.lostSightItemsFadeSec, 0, 15),
    mapLostSightExpandSec: clampNum(raw.mapLostSightExpandSec, d.mapLostSightExpandSec, 0, 20),
    mapLostSightExpandSpeed: clampNum(raw.mapLostSightExpandSpeed, d.mapLostSightExpandSpeed, 0, 15),
    mapLostSightAffectsItems: bool(raw.mapLostSightAffectsItems, d.mapLostSightAffectsItems),

    compassRadiusPx: clampNum(raw.compassRadiusPx, d.compassRadiusPx, 50, 320),
    compassOpacity: clampNum(raw.compassOpacity, d.compassOpacity, 0.1, 1),
    compassEdgeMarginPx: clampNum(raw.compassEdgeMarginPx, d.compassEdgeMarginPx, 8, 96),
    compassShowRingOutline: bool(raw.compassShowRingOutline, d.compassShowRingOutline),

    mapOpacity: clampNum(raw.mapOpacity, d.mapOpacity, 0.1, 1),
    mapScale: clampNum(raw.mapScale, d.mapScale, 0.25, 0.96),
    mapShowWalls: bool(raw.mapShowWalls, d.mapShowWalls),
    mapShowWallHeights: bool(raw.mapShowWallHeights, d.mapShowWallHeights),
  };
}

class RadarSettingsStore {
  private settings: RadarSettings = { ...DEFAULT_RADAR_SETTINGS };
  private modesByPlayer: Map<string, RadarDisplayMode> = new Map();
  private listeners: Set<() => void> = new Set();
  private savedWorldConfigJson: string | null = null;

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof window === "undefined" || !window.localStorage) {
      this.modesByPlayer.set("primary", this.clampMode(this.settings.defaultMode));
      return;
    }
    try {
      const rawSettings = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (rawSettings) {
        this.settings = sanitizeSettings(JSON.parse(rawSettings));
      }
    } catch {
      this.settings = { ...DEFAULT_RADAR_SETTINGS };
    }

    try {
      const rawMode = window.localStorage.getItem(MODE_STORAGE_KEY);
      const initialMode = isValidMode(rawMode) ? rawMode : this.settings.defaultMode;
      this.modesByPlayer.set("primary", this.clampMode(initialMode));
    } catch {
      this.modesByPlayer.set("primary", this.clampMode(this.settings.defaultMode));
    }
  }

  private saveSettings(): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage quota errors
    }
  }

  private savePrimaryMode(mode: RadarDisplayMode): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      window.localStorage.setItem(MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage quota errors
    }
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // Never break UI notification loop
      }
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public isModeAllowed(mode: RadarDisplayMode): boolean {
    if (mode === "off") return true;
    if (mode === "compass") return this.settings.allowCompass;
    if (mode === "map") return this.settings.allowMap;
    return false;
  }

  public getAllowedModes(): RadarDisplayMode[] {
    const allowed: RadarDisplayMode[] = ["off"];
    if (this.settings.allowCompass) allowed.push("compass");
    if (this.settings.allowMap) allowed.push("map");
    return allowed;
  }

  public isAnyModeAllowed(): boolean {
    return this.settings.allowCompass || this.settings.allowMap;
  }

  private clampMode(mode: RadarDisplayMode): RadarDisplayMode {
    return this.isModeAllowed(mode) ? mode : "off";
  }

  private clampAllPlayerModes(): void {
    for (const [key, mode] of this.modesByPlayer.entries()) {
      const clamped = this.clampMode(mode);
      if (clamped !== mode) {
        this.modesByPlayer.set(key, clamped);
        if (key === "primary") {
          this.savePrimaryMode(clamped);
        }
      }
    }
  }

  public getSettings(): RadarSettings {
    return this.settings;
  }

  public updateSettings(partial: Partial<RadarSettings>): void {
    this.settings = sanitizeSettings({ ...this.settings, ...partial });
    this.clampAllPlayerModes();
    this.saveSettings();
    this.notify();
  }

  public resetSettings(): void {
    this.settings = { ...DEFAULT_RADAR_SETTINGS };
    this.clampAllPlayerModes();
    this.saveSettings();
    this.notify();
  }

  public serializeForWorldConfig(): RadarSettings {
    return { ...this.settings };
  }

  public hasUnsavedChanges(): boolean {
    const baseline = this.savedWorldConfigJson ?? JSON.stringify(DEFAULT_RADAR_SETTINGS);
    return JSON.stringify(this.settings) !== baseline;
  }

  public markSavedToProject(): void {
    const sig = JSON.stringify(this.settings);
    this.savedWorldConfigJson = sig;
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        window.localStorage.setItem(WORLD_SIG_STORAGE_KEY, sig);
      } catch {
        // Ignore storage quota errors
      }
    }
    this.notify();
  }

  public loadFromWorldConfig(
    cfg: Partial<RadarSettings> | null | undefined,
    options?: { replaceAll?: boolean }
  ): void {
    const sanitized = sanitizeSettings(cfg);
    const hasCfg = Boolean(cfg && typeof cfg === "object");
    const worldSig = hasCfg ? JSON.stringify(sanitized) : "";
    this.savedWorldConfigJson = hasCfg ? worldSig : null;

    let storedSig: string | null = null;
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        storedSig = window.localStorage.getItem(WORLD_SIG_STORAGE_KEY);
      } catch {
        storedSig = null;
      }
    }

    const writeWorldSig = (sig: string) => {
      if (typeof window === "undefined" || !window.localStorage) return;
      try {
        if (sig) {
          window.localStorage.setItem(WORLD_SIG_STORAGE_KEY, sig);
        } else {
          window.localStorage.removeItem(WORLD_SIG_STORAGE_KEY);
        }
      } catch {
        // Ignore storage quota errors
      }
    };

    if (options?.replaceAll) {
      this.settings = sanitized;
      this.modesByPlayer.clear();
      const nextPrimary = this.clampMode(sanitized.defaultMode);
      this.modesByPlayer.set("primary", nextPrimary);
      this.saveSettings();
      this.savePrimaryMode(nextPrimary);
      writeWorldSig(worldSig);
      this.notify();
      return;
    }

    if (hasCfg && worldSig !== storedSig) {
      this.settings = sanitized;
      const nextPrimary = this.clampMode(sanitized.defaultMode);
      this.modesByPlayer.set("primary", nextPrimary);
      this.clampAllPlayerModes();
      this.saveSettings();
      this.savePrimaryMode(nextPrimary);
      writeWorldSig(worldSig);
      this.notify();
      return;
    }

    if (hasCfg) {
      let changed = false;
      const next = { ...this.settings };
      if (sanitized.allowCompass === false && next.allowCompass) {
        next.allowCompass = false;
        changed = true;
      }
      if (sanitized.allowMap === false && next.allowMap) {
        next.allowMap = false;
        changed = true;
      }
      if (changed) {
        this.settings = sanitizeSettings(next);
        this.clampAllPlayerModes();
        this.saveSettings();
        this.notify();
      }
    }
  }

  public applyDetailPreset(preset: RadarDetailPreset): void {
    if (preset === "minimal") {
      this.updateSettings({
        showEmoji: false,
        showColor: true,
        showDistanceScale: false,
        showDistanceText: false,
        showElevationIndicator: false,
        showHealthRing: false,
        showCharacterNames: false,
        showFacingDirection: false,
      });
    } else if (preset === "standard") {
      this.updateSettings({
        showEmoji: true,
        showColor: true,
        showDistanceScale: true,
        showDistanceText: false,
        showElevationIndicator: true,
        showHealthRing: false,
        showCharacterNames: false,
        showFacingDirection: true,
      });
    } else {
      this.updateSettings({
        showEmoji: true,
        showColor: true,
        showDistanceScale: true,
        showDistanceText: true,
        showElevationIndicator: true,
        showHealthRing: true,
        showCharacterNames: true,
        showFacingDirection: true,
      });
    }
  }

  public getModeForPlayer(playerKey: string = "primary"): RadarDisplayMode {
    const existing = this.modesByPlayer.get(playerKey);
    const resolved = existing ?? this.modesByPlayer.get("primary") ?? this.settings.defaultMode;
    return this.clampMode(resolved);
  }

  public setModeForPlayer(mode: RadarDisplayMode, playerKey: string = "primary"): void {
    if (!isValidMode(mode) || !this.isModeAllowed(mode)) return;
    if (this.modesByPlayer.get(playerKey) === mode) return;
    this.modesByPlayer.set(playerKey, mode);
    if (playerKey === "primary") {
      this.savePrimaryMode(mode);
    }
    this.notify();
  }

  public cycleModeForPlayer(playerKey: string = "primary"): RadarDisplayMode {
    const allowed = this.getAllowedModes();
    if (allowed.length <= 1) {
      const prev = this.modesByPlayer.get(playerKey);
      if (prev !== "off") {
        this.modesByPlayer.set(playerKey, "off");
        if (playerKey === "primary") {
          this.savePrimaryMode("off");
        }
        this.notify();
      }
      return "off";
    }
    const current = this.getModeForPlayer(playerKey);
    const idx = allowed.indexOf(current);
    const next = allowed[(idx + 1) % allowed.length];
    this.setModeForPlayer(next, playerKey);
    return next;
  }
}

export const radarSettingsStore = new RadarSettingsStore();
