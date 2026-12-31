export interface BotVec2 {
  readonly x: number;
  readonly y: number;
}

export interface BotVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type BotAbilityName =
  | "walk"
  | "sprint"
  | "climb"
  | "jump"
  | "pickup"
  | "drop"
  | "throw"
  | "consume"
  | "melee"
  | "laser"
  | "useHeldItem";

export type BotEntityKind = "character" | "consumable" | "weapon" | "object";

export type BotEntityRelation = "ally" | "enemy" | "neutral";

export interface BotHealthSnapshot {
  readonly current: number;
  readonly max: number;
}

export interface BotEnergySnapshot {
  readonly current: number;
  readonly max: number;
  readonly stamina: number;
  readonly maxStamina: number;
  readonly exhausted: boolean;
}

export interface BotHeldItemSnapshot {
  readonly id: string;
  readonly name: string;
  readonly kind: BotEntityKind;
  readonly position?: BotVec3;
  readonly mass?: number;
  readonly edible?: boolean;
}

export interface BotSelfObservation {
  readonly id: string;
  readonly position?: BotVec3;
  readonly velocity?: BotVec3;
  readonly facingAngle?: number;
  readonly radius?: number;
  readonly grounded?: boolean;
  readonly climbing?: boolean;
  readonly sprinting?: boolean;
  readonly health?: BotHealthSnapshot;
  readonly energy?: BotEnergySnapshot;
  readonly heldItem?: BotHeldItemSnapshot | null;
  readonly grappledItem?: BotHeldItemSnapshot | null;
  readonly availableAbilities?: readonly BotAbilityName[];
}

export interface BotPerceivedEntity {
  readonly id: string;
  readonly kind: BotEntityKind;
  readonly relation?: BotEntityRelation;
  readonly position: BotVec3;
  readonly velocity?: BotVec3;
  readonly radius?: number;
  readonly distance: number;
  readonly bearing: number;
  readonly health?: BotHealthSnapshot;
  readonly isHeld?: boolean;
  readonly isInFlight?: boolean;
  readonly edible?: boolean;
}

export interface BotWallObservation {
  readonly col: number;
  readonly row: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly wallHeight: number;
}

export interface BotEnvironmentObservation {
  readonly arenaBounds?: {
    readonly width: number;
    readonly height: number;
  };
  readonly nearbyWalls?: readonly BotWallObservation[];
}

export interface BotGoalCondition {
  readonly mode: string;
  readonly targetEntityId?: string;
  readonly targetPoint?: BotVec2;
  readonly params?: Readonly<Record<string, number | string | boolean>>;
}

export interface BotObservation {
  readonly tick: number;
  readonly dt: number;
  readonly timeMs: number;
  readonly self: BotSelfObservation;
  readonly entities?: readonly BotPerceivedEntity[];
  readonly environment?: BotEnvironmentObservation;
  readonly goal?: BotGoalCondition;
}

/**
 * Recursively freezes plain objects and arrays in place.
 * Safe on primitives, null, and already-frozen values.
 */
export function freezeDeep<T>(value: T): Readonly<T> {
  if (value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      freezeDeep(value[i]);
    }
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    return value;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      freezeDeep((value as Record<string, unknown>)[k]);
    }
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
  }

  return value;
}

function clonePlainData(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null) {
    return null;
  }
  const t = typeof value;
  if (t === "string" || t === "boolean") {
    return value;
  }
  if (t === "number") {
    return Number.isFinite(value) ? value : 0;
  }
  if (t !== "object") {
    return undefined;
  }

  const obj = value as object;
  if (seen.has(obj)) {
    return undefined;
  }

  if (Array.isArray(obj)) {
    seen.add(obj);
    const out: unknown[] = [];
    for (let i = 0; i < obj.length; i++) {
      const cloned = clonePlainData(obj[i], seen);
      out.push(cloned === undefined ? null : cloned);
    }
    seen.delete(obj);
    return out;
  }

  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) {
    return undefined;
  }

  seen.add(obj);
  const out: Record<string, unknown> = Object.create(null);
  const record = obj as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const cloned = clonePlainData(record[key], seen);
    if (cloned !== undefined) {
      out[key] = cloned;
    }
  }
  seen.delete(obj);
  return out;
}

/**
 * Produces a plain-data deep clone (stripping prototypes and non-plain references)
 * and deep-freezes it so bot scripts cannot mutate or retain mutable engine state.
 */
export function sealBotObservation(obs: BotObservation): Readonly<BotObservation> {
  const cloned = clonePlainData(obs, new WeakSet<object>()) as BotObservation;
  return freezeDeep(cloned);
}
