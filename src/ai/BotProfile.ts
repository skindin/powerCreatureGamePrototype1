import {
  createDefaultBotInputLimits,
  mergeBotInputLimits,
  type BotInputLimits,
  type BotInputLimitsPatch,
} from "./BotControls.js";
import type { BotGoalCondition } from "./BotObservation.js";

export interface BotAwarenessConfig {
  enabled: boolean;
  /** Maximum 2D sensing distance; Infinity means unlimited. */
  visionRadius: number;
  /** Full field-of-view cone angle in radians centered on facingAngle. */
  fieldOfViewRad: number;
  /** Hide entities blocked by arena walls taller than both observer and target. */
  requireLineOfSight: boolean;
  /** Maximum number of nearest perceived entities included per observation. */
  maxPerceivedEntities: number;
  /** Optional random 2D disk jitter radius added to perceived entity positions. */
  positionNoiseRadius: number;
  seeSelfPosition: boolean;
  seeSelfVelocity: boolean;
  seeSelfVitals: boolean;
  seeSelfHeldItem: boolean;
  seeEntityVelocity: boolean;
  seeEntityHealth: boolean;
  seeCharacters: boolean;
  seeConsumables: boolean;
  seeObjects: boolean;
  seeArenaBounds: boolean;
  seeNearbyWalls: boolean;
  wallSenseRadius: number;
}

export interface BotSkillConfig {
  /** Minimum ms between script executions; 0 runs every physics tick. */
  decisionIntervalMs: number;
  inputLimits: BotInputLimits;
}

export interface BotProfile {
  awareness: BotAwarenessConfig;
  skills: BotSkillConfig;
  goal: BotGoalCondition;
  team: string | null;
}

export interface BotProfilePatch {
  awareness?: Partial<BotAwarenessConfig>;
  skills?: Omit<Partial<BotSkillConfig>, "inputLimits"> & {
    inputLimits?: BotInputLimitsPatch;
  };
  goal?: Partial<BotGoalCondition>;
  team?: string | null;
}

export function createDefaultBotAwarenessConfig(): BotAwarenessConfig {
  return {
    enabled: true,
    visionRadius: 15,
    fieldOfViewRad: Math.PI * 2,
    requireLineOfSight: false,
    maxPerceivedEntities: 24,
    positionNoiseRadius: 0,
    seeSelfPosition: true,
    seeSelfVelocity: true,
    seeSelfVitals: true,
    seeSelfHeldItem: true,
    seeEntityVelocity: true,
    seeEntityHealth: false,
    seeCharacters: true,
    seeConsumables: true,
    seeObjects: true,
    seeArenaBounds: true,
    seeNearbyWalls: true,
    wallSenseRadius: 6,
  };
}

export function createDefaultBotSkillConfig(): BotSkillConfig {
  return {
    decisionIntervalMs: 0,
    inputLimits: createDefaultBotInputLimits(),
  };
}

export function createDefaultBotProfile(): BotProfile {
  return {
    awareness: createDefaultBotAwarenessConfig(),
    skills: createDefaultBotSkillConfig(),
    goal: { mode: "idle" },
    team: null,
  };
}

function clampNonNegative(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function clampRadius(value: number, fallback: number): number {
  if (value === Infinity) return Infinity;
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, value);
}

function clampFov(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(Math.PI * 2, value));
}

function cloneGoal(goal: BotGoalCondition): BotGoalCondition {
  return {
    mode: goal.mode,
    ...(goal.targetEntityId !== undefined ? { targetEntityId: goal.targetEntityId } : {}),
    ...(goal.targetPoint !== undefined
      ? { targetPoint: { x: goal.targetPoint.x, y: goal.targetPoint.y } }
      : {}),
    ...(goal.params !== undefined ? { params: { ...goal.params } } : {}),
  };
}

export function cloneBotProfile(profile: BotProfile): BotProfile {
  return {
    awareness: { ...profile.awareness },
    skills: {
      decisionIntervalMs: profile.skills.decisionIntervalMs,
      inputLimits: mergeBotInputLimits(profile.skills.inputLimits),
    },
    goal: cloneGoal(profile.goal),
    team: profile.team,
  };
}

export function mergeBotProfile(base: BotProfile, patch?: BotProfilePatch): BotProfile {
  if (!patch) return cloneBotProfile(base);

  const aw = patch.awareness;
  const awareness: BotAwarenessConfig = {
    enabled: aw?.enabled !== undefined ? Boolean(aw.enabled) : base.awareness.enabled,
    visionRadius:
      aw?.visionRadius !== undefined
        ? clampRadius(aw.visionRadius, base.awareness.visionRadius)
        : base.awareness.visionRadius,
    fieldOfViewRad:
      aw?.fieldOfViewRad !== undefined
        ? clampFov(aw.fieldOfViewRad, base.awareness.fieldOfViewRad)
        : base.awareness.fieldOfViewRad,
    requireLineOfSight:
      aw?.requireLineOfSight !== undefined
        ? Boolean(aw.requireLineOfSight)
        : base.awareness.requireLineOfSight,
    maxPerceivedEntities:
      aw?.maxPerceivedEntities !== undefined && Number.isFinite(aw.maxPerceivedEntities)
        ? Math.max(0, Math.floor(aw.maxPerceivedEntities))
        : base.awareness.maxPerceivedEntities,
    positionNoiseRadius:
      aw?.positionNoiseRadius !== undefined
        ? clampNonNegative(aw.positionNoiseRadius, base.awareness.positionNoiseRadius)
        : base.awareness.positionNoiseRadius,
    seeSelfPosition:
      aw?.seeSelfPosition !== undefined
        ? Boolean(aw.seeSelfPosition)
        : base.awareness.seeSelfPosition,
    seeSelfVelocity:
      aw?.seeSelfVelocity !== undefined
        ? Boolean(aw.seeSelfVelocity)
        : base.awareness.seeSelfVelocity,
    seeSelfVitals:
      aw?.seeSelfVitals !== undefined ? Boolean(aw.seeSelfVitals) : base.awareness.seeSelfVitals,
    seeSelfHeldItem:
      aw?.seeSelfHeldItem !== undefined
        ? Boolean(aw.seeSelfHeldItem)
        : base.awareness.seeSelfHeldItem,
    seeEntityVelocity:
      aw?.seeEntityVelocity !== undefined
        ? Boolean(aw.seeEntityVelocity)
        : base.awareness.seeEntityVelocity,
    seeEntityHealth:
      aw?.seeEntityHealth !== undefined
        ? Boolean(aw.seeEntityHealth)
        : base.awareness.seeEntityHealth,
    seeCharacters:
      aw?.seeCharacters !== undefined ? Boolean(aw.seeCharacters) : base.awareness.seeCharacters,
    seeConsumables:
      aw?.seeConsumables !== undefined
        ? Boolean(aw.seeConsumables)
        : base.awareness.seeConsumables,
    seeObjects:
      aw?.seeObjects !== undefined ? Boolean(aw.seeObjects) : base.awareness.seeObjects,
    seeArenaBounds:
      aw?.seeArenaBounds !== undefined
        ? Boolean(aw.seeArenaBounds)
        : base.awareness.seeArenaBounds,
    seeNearbyWalls:
      aw?.seeNearbyWalls !== undefined
        ? Boolean(aw.seeNearbyWalls)
        : base.awareness.seeNearbyWalls,
    wallSenseRadius:
      aw?.wallSenseRadius !== undefined
        ? clampRadius(aw.wallSenseRadius, base.awareness.wallSenseRadius)
        : base.awareness.wallSenseRadius,
  };

  const skills: BotSkillConfig = {
    decisionIntervalMs:
      patch.skills?.decisionIntervalMs !== undefined
        ? clampNonNegative(patch.skills.decisionIntervalMs, base.skills.decisionIntervalMs)
        : base.skills.decisionIntervalMs,
    inputLimits: mergeBotInputLimits(base.skills.inputLimits, patch.skills?.inputLimits),
  };

  const goalPatch = patch.goal;
  const goal: BotGoalCondition = goalPatch
    ? {
        mode: goalPatch.mode !== undefined ? String(goalPatch.mode) : base.goal.mode,
        ...(goalPatch.targetEntityId !== undefined
          ? { targetEntityId: goalPatch.targetEntityId }
          : base.goal.targetEntityId !== undefined
            ? { targetEntityId: base.goal.targetEntityId }
            : {}),
        ...(goalPatch.targetPoint !== undefined
          ? { targetPoint: { x: goalPatch.targetPoint.x, y: goalPatch.targetPoint.y } }
          : base.goal.targetPoint !== undefined
            ? { targetPoint: { x: base.goal.targetPoint.x, y: base.goal.targetPoint.y } }
            : {}),
        ...(goalPatch.params !== undefined
          ? { params: { ...goalPatch.params } }
          : base.goal.params !== undefined
            ? { params: { ...base.goal.params } }
            : {}),
      }
    : cloneGoal(base.goal);

  const team = patch.team !== undefined ? patch.team : base.team;

  return { awareness, skills, goal, team };
}
