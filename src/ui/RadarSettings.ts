export type RadarDisplayMode = "off" | "compass" | "map";
export type RadarVisionMode = "lineOfSight" | "rangeOnly" | "seeEverything";
export type RadarDetailPreset = "minimal" | "standard" | "full";

export interface RadarSettings {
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
const MODE_ORDER: readonly RadarDisplayMode[] = ["off", "compass", "map"];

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
  return {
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

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof window === "undefined" || !window.localStorage) {
      this.modesByPlayer.set("primary", "compass");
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
      this.modesByPlayer.set("primary", isValidMode(rawMode) ? rawMode : "compass");
    } catch {
      this.modesByPlayer.set("primary", "compass");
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

  public getSettings(): RadarSettings {
    return this.settings;
  }

  public updateSettings(partial: Partial<RadarSettings>): void {
    this.settings = sanitizeSettings({ ...this.settings, ...partial });
    this.saveSettings();
    this.notify();
  }

  public resetSettings(): void {
    this.settings = { ...DEFAULT_RADAR_SETTINGS };
    this.saveSettings();
    this.notify();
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
    if (existing) return existing;
    return this.modesByPlayer.get("primary") ?? "compass";
  }

  public setModeForPlayer(mode: RadarDisplayMode, playerKey: string = "primary"): void {
    if (!isValidMode(mode)) return;
    if (this.modesByPlayer.get(playerKey) === mode) return;
    this.modesByPlayer.set(playerKey, mode);
    if (playerKey === "primary") {
      this.savePrimaryMode(mode);
    }
    this.notify();
  }

  public cycleModeForPlayer(playerKey: string = "primary"): RadarDisplayMode {
    const current = this.getModeForPlayer(playerKey);
    const next = MODE_ORDER[(MODE_ORDER.indexOf(current) + 1) % MODE_ORDER.length];
    this.setModeForPlayer(next, playerKey);
    return next;
  }
}

export const radarSettingsStore = new RadarSettingsStore();
