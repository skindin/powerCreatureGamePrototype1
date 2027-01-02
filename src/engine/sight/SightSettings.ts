export type SightVisionMode = "lineOfSight" | "rangeOnly" | "seeEverything";

export interface SightSettings {
  visionMode: SightVisionMode;
  /** true = server withholds out-of-view entities per recipient; false = server streams all entities and clients conceal out-of-view objects locally */
  serverWithholdOutOfView: boolean;
  /** Maximum sight range in world units (0 = unlimited) */
  maxRange: number;
  /** true = any sampled point on target collider can grant LOS; false = center-only */
  losColliderSamples: boolean;
  /** Radius (world units) always visible regardless of walls (0 = strict LOS everywhere) */
  alwaysVisibleRadius: number;
  /** Seconds ahead the server projects fast-moving occluded objects/characters to pre-stream them */
  predictiveLookaheadSec: number;
  /** Server sight re-evaluation rate in Hz (5..60) */
  serverUpdateHz: number;
}

export const DEFAULT_SIGHT_SETTINGS: SightSettings = {
  visionMode: "lineOfSight",
  serverWithholdOutOfView: false,
  maxRange: 0,
  losColliderSamples: true,
  alwaysVisibleRadius: 18,
  predictiveLookaheadSec: 0.4,
  serverUpdateHz: 20,
};

const SIGHT_STORAGE_KEY = "pcg_sight_settings_v1";
const SIGHT_WORLD_SIG_KEY = "pcg_sight_settings_world_sig_v1";

function isValidVisionMode(v: unknown): v is SightVisionMode {
  return v === "lineOfSight" || v === "rangeOnly" || v === "seeEverything";
}

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeSightSettings(raw: Partial<SightSettings> | null | undefined): SightSettings {
  const d = DEFAULT_SIGHT_SETTINGS;
  if (!raw || typeof raw !== "object") return { ...d };
  return {
    visionMode: isValidVisionMode(raw.visionMode) ? raw.visionMode : d.visionMode,
    serverWithholdOutOfView: typeof raw.serverWithholdOutOfView === "boolean" ? raw.serverWithholdOutOfView : d.serverWithholdOutOfView,
    maxRange: clampNum(raw.maxRange, d.maxRange, 0, 100),
    losColliderSamples: typeof raw.losColliderSamples === "boolean" ? raw.losColliderSamples : d.losColliderSamples,
    alwaysVisibleRadius: clampNum(raw.alwaysVisibleRadius, d.alwaysVisibleRadius, 0, 60),
    predictiveLookaheadSec: clampNum(raw.predictiveLookaheadSec, d.predictiveLookaheadSec, 0, 1.5),
    serverUpdateHz: Math.round(clampNum(raw.serverUpdateHz, d.serverUpdateHz, 5, 60)),
  };
}

class SightSettingsStore {
  private settings: SightSettings = { ...DEFAULT_SIGHT_SETTINGS };
  private listeners: Set<() => void> = new Set();
  private savedWorldConfigJson: string | null = null;

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem(SIGHT_STORAGE_KEY);
      if (raw) {
        this.settings = sanitizeSightSettings(JSON.parse(raw));
      }
    } catch {
      this.settings = { ...DEFAULT_SIGHT_SETTINGS };
    }
  }

  private saveToStorage(): void {
    if (typeof window === "undefined" || !window.localStorage) return;
    try {
      window.localStorage.setItem(SIGHT_STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage errors
    }
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // Keep notifying other listeners
      }
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSettings(): SightSettings {
    return this.settings;
  }

  public updateSettings(partial: Partial<SightSettings>): void {
    this.settings = sanitizeSightSettings({ ...this.settings, ...partial });
    this.saveToStorage();
    this.notify();
  }

  public resetSettings(): void {
    this.settings = { ...DEFAULT_SIGHT_SETTINGS };
    this.saveToStorage();
    this.notify();
  }

  public serializeForWorldConfig(): SightSettings {
    return { ...this.settings };
  }

  public hasUnsavedChanges(): boolean {
    const baseline = this.savedWorldConfigJson ?? JSON.stringify(DEFAULT_SIGHT_SETTINGS);
    return JSON.stringify(this.settings) !== baseline;
  }

  public markSavedToProject(): void {
    const sig = JSON.stringify(this.settings);
    this.savedWorldConfigJson = sig;
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        window.localStorage.setItem(SIGHT_WORLD_SIG_KEY, sig);
      } catch {
        // Ignore storage errors
      }
    }
    this.notify();
  }

  public loadFromWorldConfig(
    cfg: Partial<SightSettings> | null | undefined,
    options?: {
      replaceAll?: boolean;
      legacyRadarFallback?: Partial<{
        visionMode: SightVisionMode;
        maxRange: number;
        losColliderSamples: boolean;
      }> | null;
    }
  ): void {
    const hasCfg = Boolean(cfg && typeof cfg === "object");
    const source: Partial<SightSettings> | null | undefined = hasCfg
      ? cfg
      : options?.legacyRadarFallback && typeof options.legacyRadarFallback === "object"
        ? {
          visionMode: options.legacyRadarFallback.visionMode,
          maxRange: options.legacyRadarFallback.maxRange,
          losColliderSamples: options.legacyRadarFallback.losColliderSamples,
        }
        : null;
    const sanitized = sanitizeSightSettings(source);
    const hasSource = Boolean(source);
    const worldSig = hasSource ? JSON.stringify(sanitized) : "";
    this.savedWorldConfigJson = hasCfg ? worldSig : null;

    let storedSig: string | null = null;
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        storedSig = window.localStorage.getItem(SIGHT_WORLD_SIG_KEY);
      } catch {
        storedSig = null;
      }
    }

    const writeWorldSig = (sig: string) => {
      if (typeof window === "undefined" || !window.localStorage) return;
      try {
        if (sig) {
          window.localStorage.setItem(SIGHT_WORLD_SIG_KEY, sig);
        } else {
          window.localStorage.removeItem(SIGHT_WORLD_SIG_KEY);
        }
      } catch {
        // Ignore storage errors
      }
    };

    if (options?.replaceAll) {
      this.settings = sanitized;
      this.saveToStorage();
      writeWorldSig(hasCfg ? worldSig : "");
      this.notify();
      return;
    }

    if (hasSource && worldSig !== storedSig) {
      this.settings = sanitized;
      this.saveToStorage();
      writeWorldSig(worldSig);
      this.notify();
    }
  }
}

export const sightSettingsStore = new SightSettingsStore();
