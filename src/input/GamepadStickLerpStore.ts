import type { GamepadStickLerpSettings } from "./schema/ControlSchemaTypes.js";

export interface NormalizedStickLerpConfig {
  enabled: boolean;
  speed: number;
}

export interface NormalizedGamepadStickLerpSettings {
  leftStick: NormalizedStickLerpConfig;
  rightStick: NormalizedStickLerpConfig;
}

export const GAMEPAD_STICK_LERP_STORAGE_KEY = "pcg_gamepad_stick_lerp";
export const GAMEPAD_STICK_LERP_WORLD_SIG_KEY = "pcg_gamepad_stick_lerp_world_sig";

const DEFAULT_SPEED = 22;

let globalStickLerp: NormalizedGamepadStickLerpSettings = {
  leftStick: { enabled: false, speed: DEFAULT_SPEED },
  rightStick: { enabled: false, speed: DEFAULT_SPEED },
};

function clampSpeed(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_SPEED;
  return Math.max(1, Math.min(100, n));
}

export function normalizeGamepadStickLerpSettings(
  raw?: GamepadStickLerpSettings | null
): NormalizedGamepadStickLerpSettings {
  return {
    leftStick: {
      enabled: raw?.leftStick?.enabled === true,
      speed: clampSpeed(raw?.leftStick?.speed),
    },
    rightStick: {
      enabled: raw?.rightStick?.enabled === true,
      speed: clampSpeed(raw?.rightStick?.speed),
    },
  };
}

export function getGlobalGamepadStickLerp(): NormalizedGamepadStickLerpSettings {
  return {
    leftStick: { ...globalStickLerp.leftStick },
    rightStick: { ...globalStickLerp.rightStick },
  };
}

export function setGlobalGamepadStickLerp(
  next: GamepadStickLerpSettings,
  options?: { saveToLocalStorage?: boolean; worldSig?: string }
): NormalizedGamepadStickLerpSettings {
  const normalized = normalizeGamepadStickLerpSettings(next);
  globalStickLerp = normalized;

  if (options?.saveToLocalStorage !== false) {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(GAMEPAD_STICK_LERP_STORAGE_KEY, JSON.stringify(normalized));
        if (options?.worldSig !== undefined) {
          localStorage.setItem(GAMEPAD_STICK_LERP_WORLD_SIG_KEY, options.worldSig);
        }
      }
    } catch {
      // Ignore storage errors (e.g. private browsing or Node SSR)
    }
  }

  return getGlobalGamepadStickLerp();
}

function findLegacyStickLerpInWorldConfig(worldConfig: any): GamepadStickLerpSettings | null {
  const playerLegacy = worldConfig?.player?.controlSchema?.gamepad?.stickLerp;
  if (playerLegacy && typeof playerLegacy === "object") {
    return playerLegacy;
  }
  if (Array.isArray(worldConfig?.prefabs)) {
    for (const p of worldConfig.prefabs) {
      const prefabLegacy = p?.controlSchema?.gamepad?.stickLerp;
      if (prefabLegacy && typeof prefabLegacy === "object") {
        return prefabLegacy;
      }
    }
  }
  return null;
}

export function loadGlobalGamepadStickLerpFromWorldConfig(
  worldConfig: any
): NormalizedGamepadStickLerpSettings {
  const worldRaw =
    worldConfig?.gamepadStickLerp && typeof worldConfig.gamepadStickLerp === "object"
      ? worldConfig.gamepadStickLerp
      : findLegacyStickLerpInWorldConfig(worldConfig);

  const hasWorld = Boolean(worldRaw);
  const worldNormalized = hasWorld ? normalizeGamepadStickLerpSettings(worldRaw) : null;
  const worldSig = worldNormalized ? JSON.stringify(worldNormalized) : null;

  let localStored: NormalizedGamepadStickLerpSettings | null = null;
  let storedSig: string | null = null;
  try {
    if (typeof localStorage !== "undefined") {
      const rawLocal = localStorage.getItem(GAMEPAD_STICK_LERP_STORAGE_KEY);
      if (rawLocal) {
        localStored = normalizeGamepadStickLerpSettings(JSON.parse(rawLocal));
      }
      storedSig = localStorage.getItem(GAMEPAD_STICK_LERP_WORLD_SIG_KEY);
    }
  } catch {
    localStored = null;
    storedSig = null;
  }

  if (worldNormalized && worldSig !== null) {
    if (storedSig !== worldSig || !localStored) {
      return setGlobalGamepadStickLerp(worldNormalized, {
        saveToLocalStorage: true,
        worldSig,
      });
    }
    return setGlobalGamepadStickLerp(localStored, { saveToLocalStorage: false });
  }

  if (localStored) {
    return setGlobalGamepadStickLerp(localStored, { saveToLocalStorage: false });
  }

  return getGlobalGamepadStickLerp();
}
