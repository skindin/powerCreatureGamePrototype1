import type { Character } from "../../character/Character.js";
import type { Arena } from "../Arena.js";
import type { GameObject } from "../GameObject.js";
import { LineOfSight3D } from "../radar/LineOfSight3D.js";
import type { SightSettings } from "./SightSettings.js";

export type EntityVisibilityStatus = "visible" | "prestream" | "outOfView";

export interface SightViewer {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
}

export interface SightTarget {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  isAirborne?: boolean;
}

export interface WorldVisibilityEvaluation {
  active: boolean;
  visibleCharIds: Set<string>;
  prestreamCharIds: Set<string>;
  outOfViewCharIds: Set<string>;
  visibleObjectIds: Set<string>;
  prestreamObjectIds: Set<string>;
  outOfViewObjectIds: Set<string>;
}

function getEntityRadius(obj: GameObject): number {
  if (obj.hasCollider && obj.colliderRadius > 0) return obj.colliderRadius;
  return obj.colliderModule?.radius ?? 0.25;
}

function defaultResolveCharId(c: Character): string {
  return c.playerId || c.id || "player";
}

/**
 * Pure single-pair visibility check shared identically between server and client.
 */
export function canViewerSeeTarget(
  viewer: SightViewer,
  target: SightTarget,
  arena: Arena,
  settings: SightSettings,
  options?: { fastLos?: boolean; alwaysVisibleRadiusBonus?: number }
): boolean {
  if (settings.visionMode === "seeEverything") return true;

  const dist = Math.hypot(
    target.x - viewer.x,
    target.y - viewer.y,
    target.z - viewer.z
  );

  const effAlwaysVisible =
    settings.alwaysVisibleRadius > 0
      ? settings.alwaysVisibleRadius + (options?.alwaysVisibleRadiusBonus ?? 0)
      : 0;
  if (effAlwaysVisible > 0 && dist <= effAlwaysVisible + target.radius) {
    return true;
  }

  if (settings.maxRange > 0 && dist > settings.maxRange + target.radius) {
    return false;
  }

  if (settings.visionMode === "rangeOnly") return true;

  if (options?.fastLos) {
    return LineOfSight3D.canSeeObjectFast3D(
      { x: viewer.x, y: viewer.y, z: viewer.z },
      viewer.radius,
      { x: target.x, y: target.y, z: target.z },
      target.radius,
      arena
    );
  }

  return LineOfSight3D.canSeeObject3D(
    { x: viewer.x, y: viewer.y, z: viewer.z },
    viewer.radius,
    { x: target.x, y: target.y, z: target.z },
    target.radius,
    arena,
    settings.losColliderSamples
  );
}

/**
 * Evaluates a target's visibility across one or more viewer characters,
 * optionally projecting fast-moving entities ahead to mark them `"prestream"`.
 */
export function evaluateTargetVisibility(
  viewers: SightViewer[],
  target: SightTarget,
  arena: Arena,
  settings: SightSettings,
  options?: { enablePredictiveLookahead?: boolean; alwaysVisibleRadiusBonus?: number }
): EntityVisibilityStatus {
  if (settings.visionMode === "seeEverything" || viewers.length === 0) {
    return "visible";
  }

  const visOpts = options?.alwaysVisibleRadiusBonus
    ? { alwaysVisibleRadiusBonus: options.alwaysVisibleRadiusBonus }
    : undefined;
  for (let i = 0; i < viewers.length; i++) {
    if (canViewerSeeTarget(viewers[i], target, arena, settings, visOpts)) {
      return "visible";
    }
  }

  if (options?.enablePredictiveLookahead && settings.predictiveLookaheadSec > 0.01) {
    // Only pre-stream targets that are actually moving fast themselves; never run lookahead
    // on stationary/slow objects just because a viewer is walking.
    const targetSpeed = Math.hypot(target.vx, target.vy, target.vz);
    if (targetSpeed <= 2.5) {
      return "outOfView";
    }

    const g = arena.gravity || 30.0;
    const applyGravity = Boolean(target.isAirborne || target.z > 0.05 || Math.abs(target.vz) > 0.05);
    const maxW = Math.max(0, arena.width);
    const maxH = Math.max(0, arena.height);
    const t = settings.predictiveLookaheadSec;

    const predTarget: SightTarget = {
      id: target.id,
      x: Math.max(0, Math.min(maxW, target.x + target.vx * t)),
      y: Math.max(0, Math.min(maxH, target.y + target.vy * t)),
      z: Math.max(0, target.z + target.vz * t - (applyGravity ? 0.5 * g * t * t : 0)),
      vx: target.vx,
      vy: target.vy,
      vz: target.vz,
      radius: target.radius,
      isAirborne: target.isAirborne,
    };

    const fastOpts = { fastLos: true };
    for (let i = 0; i < viewers.length; i++) {
      const v = viewers[i];
      const predViewer: SightViewer = {
        id: v.id,
        x: Math.max(0, Math.min(maxW, v.x + v.vx * t)),
        y: Math.max(0, Math.min(maxH, v.y + v.vy * t)),
        z: Math.max(0, v.z + v.vz * t),
        vx: v.vx,
        vy: v.vy,
        vz: v.vz,
        radius: v.radius,
      };
      if (canViewerSeeTarget(predViewer, predTarget, arena, settings, fastOpts)) {
        return "prestream";
      }
    }
  }

  return "outOfView";
}

/**
 * Evaluates full world visibility for a viewer set (used identically by server and offline client).
 */
export function evaluateWorldVisibility(
  viewers: SightViewer[],
  ownedCharIds: Set<string>,
  characters: Character[],
  objects: GameObject[],
  arena: Arena,
  settings: SightSettings,
  options?: {
    enablePredictiveLookahead?: boolean;
    resolveCharId?: (c: Character) => string;
    remoteOverrides?: Map<string, { x: number; y: number; z: number }>;
    stickyVisibleCharIds?: Set<string>;
    stickyVisibleObjectIds?: Set<string>;
  }
): WorldVisibilityEvaluation {
  const visibleCharIds = new Set<string>();
  const prestreamCharIds = new Set<string>();
  const outOfViewCharIds = new Set<string>();
  const visibleObjectIds = new Set<string>();
  const prestreamObjectIds = new Set<string>();
  const outOfViewObjectIds = new Set<string>();

  if (settings.visionMode === "seeEverything" || viewers.length === 0) {
    return {
      active: false,
      visibleCharIds,
      prestreamCharIds,
      outOfViewCharIds,
      visibleObjectIds,
      prestreamObjectIds,
      outOfViewObjectIds,
    };
  }

  const resolveCharId = options?.resolveCharId ?? defaultResolveCharId;
  const overrides = options?.remoteOverrides;

  // Build force-visible sets for owned characters and any entity actively linked to them
  const forceVisibleChars = new Set<Character>();
  const forceVisibleObjects = new Set<GameObject>();

  const ownedChars: Character[] = [];
  for (const ch of characters) {
    const cid = resolveCharId(ch);
    if (ownedCharIds.has(cid) || ownedCharIds.has(ch.id) || (ch.serverCharId && ownedCharIds.has(ch.serverCharId))) {
      ownedChars.push(ch);
      forceVisibleChars.add(ch);
    }
  }

  const addForceVisible = (ent: GameObject | null | undefined) => {
    if (!ent) return;
    if (ent.isCharacter) {
      forceVisibleChars.add(ent as Character);
    } else {
      forceVisibleObjects.add(ent);
    }
  };

  for (const oc of ownedChars) {
    addForceVisible(oc.heldObject);
    addForceVisible(oc.grappledTarget);
    addForceVisible(oc.telekineticTarget);
    addForceVisible(oc.heldBy);
    addForceVisible((oc as any).grappledBy);
    addForceVisible((oc as any).telekinesedBy);
  }

  // Also check reverse links from characters/objects pointing to an owned character
  const ownedCharSet = new Set(ownedChars);
  for (const ch of characters) {
    if (
      (ch.heldObject && ownedCharSet.has(ch.heldObject as Character)) ||
      (ch.grappledTarget && ownedCharSet.has(ch.grappledTarget as Character)) ||
      (ch.telekineticTarget && ownedCharSet.has(ch.telekineticTarget as Character)) ||
      (ch.heldBy && ownedCharSet.has(ch.heldBy as Character)) ||
      ((ch as any).grappledBy && ownedCharSet.has((ch as any).grappledBy as Character)) ||
      ((ch as any).telekinesedBy && ownedCharSet.has((ch as any).telekinesedBy as Character))
    ) {
      forceVisibleChars.add(ch);
    }
  }
  for (const obj of objects) {
    if (
      (obj.heldBy && ownedCharSet.has(obj.heldBy as Character)) ||
      ((obj as any).grappledBy && ownedCharSet.has((obj as any).grappledBy as Character)) ||
      ((obj as any).telekinesedBy && ownedCharSet.has((obj as any).telekinesedBy as Character))
    ) {
      forceVisibleObjects.add(obj);
    }
  }

  const getCharPos = (ch: Character) => {
    const ov = overrides?.get(ch.playerId) ?? (ch.serverCharId ? overrides?.get(ch.serverCharId) : undefined) ?? overrides?.get(ch.id);
    return ov ? { x: ov.x, y: ov.y, z: ov.z } : ch.position;
  };

  for (const ch of characters) {
    const cid = resolveCharId(ch);
    if (ch.isDying || (ch as any).isAwaitingCharacterSelect) {
      continue;
    }
    if (forceVisibleChars.has(ch)) {
      visibleCharIds.add(cid);
      continue;
    }
    const pos = getCharPos(ch);
    const target: SightTarget = {
      id: cid,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      vx: ch.velocity?.x ?? 0,
      vy: ch.velocity?.y ?? 0,
      vz: ch.hasVerticalVelocity ? ch.verticalVelocity : 0,
      radius: getEntityRadius(ch),
      isAirborne: Boolean(!ch.isRestingOnSurface && pos.z > 0.05),
    };
    const status = evaluateTargetVisibility(viewers, target, arena, settings, {
      enablePredictiveLookahead: options?.enablePredictiveLookahead,
      alwaysVisibleRadiusBonus: options?.stickyVisibleCharIds?.has(cid) ? 2.0 : 0,
    });
    if (status === "visible") {
      visibleCharIds.add(cid);
    } else if (status === "prestream") {
      prestreamCharIds.add(cid);
    } else {
      outOfViewCharIds.add(cid);
    }
  }

  for (const obj of objects) {
    if (!obj || obj.isCharacter) continue;
    if (forceVisibleObjects.has(obj)) {
      visibleObjectIds.add(obj.id);
      continue;
    }
    const target: SightTarget = {
      id: obj.id,
      x: obj.position.x,
      y: obj.position.y,
      z: obj.position.z,
      vx: obj.velocity?.x ?? 0,
      vy: obj.velocity?.y ?? 0,
      vz: obj.hasVerticalVelocity ? obj.verticalVelocity : 0,
      radius: getEntityRadius(obj),
      isAirborne: Boolean(obj.isInFlight || (!obj.isRestingOnSurface && obj.position.z > 0.05)),
    };
    const status = evaluateTargetVisibility(viewers, target, arena, settings, {
      enablePredictiveLookahead: options?.enablePredictiveLookahead,
      alwaysVisibleRadiusBonus: options?.stickyVisibleObjectIds?.has(obj.id) ? 2.0 : 0,
    });
    if (status === "visible") {
      visibleObjectIds.add(obj.id);
    } else if (status === "prestream") {
      prestreamObjectIds.add(obj.id);
    } else {
      outOfViewObjectIds.add(obj.id);
    }
  }

  return {
    active: true,
    visibleCharIds,
    prestreamCharIds,
    outOfViewCharIds,
    visibleObjectIds,
    prestreamObjectIds,
    outOfViewObjectIds,
  };
}
