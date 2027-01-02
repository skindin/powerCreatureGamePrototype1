import type { Character } from "../character/Character.js";
import type { Arena } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import {
  canViewerSeeTarget,
  evaluateWorldVisibility,
  type SightViewer,
} from "../engine/sight/SightEvaluator.js";
import type { SightSettings } from "../engine/sight/SightSettings.js";

export interface RecipientRosterEntry {
  id: string;
  name?: string;
  color?: string;
  playerNumber?: number;
  isDummy?: boolean;
  role?: string;
  isDying?: boolean;
}

export interface RecipientVisibilityResult {
  active: boolean;
  outOfViewCharIds: Set<string>;
  prestreamCharIds: Set<string>;
  outOfViewObjectIds: Set<string>;
  prestreamObjectIds: Set<string>;
  roster: RecipientRosterEntry[];
}

interface CachedRecipientEval {
  lastEvalTick: number;
  ownedSig: string;
  charCount: number;
  knownObjectIds: Set<string>;
  knownCharIds: Set<string>;
  result: RecipientVisibilityResult;
}

function resolveCharId(c: Character): string {
  return c.playerId || c.id || "player";
}

function isOwnedByRecipient(recipientId: string, c: Character): boolean {
  const cid = resolveCharId(c);
  return cid === recipientId || cid.startsWith(`${recipientId}:`);
}

function buildRoster(allCharacters: Character[]): RecipientRosterEntry[] {
  const roster: RecipientRosterEntry[] = [];
  for (const c of allCharacters) {
    const id = resolveCharId(c);
    const isDummy = c.characterModule?.role === "dummy" || c.controllerType === "none" || c.id === "dummy-1";
    roster.push({
      id,
      name: c.name,
      color: c.playerColor || c.color,
      playerNumber: c.playerNumber,
      isDummy: isDummy || undefined,
      role: c.characterModule?.role ?? (c.controllerType === "none" ? "dummy" : "remote_player"),
      isDying: Boolean(c.isDying || (c as any).isAwaitingCharacterSelect) || undefined,
    });
  }
  return roster;
}

function toSightViewer(c: Character): SightViewer {
  const radius = c.hasCollider && c.colliderRadius > 0
    ? c.colliderRadius
    : (c.colliderModule?.radius ?? 0.35);
  return {
    id: resolveCharId(c),
    x: c.position.x,
    y: c.position.y,
    z: c.position.z,
    vx: c.velocity?.x ?? 0,
    vy: c.velocity?.y ?? 0,
    vz: c.hasVerticalVelocity ? c.verticalVelocity : 0,
    radius,
  };
}

/**
 * Per-recipient server-authoritative visibility manager with tick-rate caching
 * (default 20Hz) and instant cache invalidation on spawn/death/new objects.
 */
export class ServerVisibilityManager {
  private cacheByClient = new Map<string, CachedRecipientEval>();

  public invalidateAll(): void {
    this.cacheByClient.clear();
  }

  public removeClient(clientId: string): void {
    this.cacheByClient.delete(clientId);
  }

  public evaluateForRecipient(
    recipientId: string,
    currentTick: number,
    allCharacters: Character[],
    objects: GameObject[],
    arena: Arena,
    settings: SightSettings
  ): RecipientVisibilityResult {
    const roster = buildRoster(allCharacters);

    if (!recipientId || settings.visionMode === "seeEverything") {
      return {
        active: false,
        outOfViewCharIds: new Set(),
        prestreamCharIds: new Set(),
        outOfViewObjectIds: new Set(),
        prestreamObjectIds: new Set(),
        roster,
      };
    }

    const viewers: SightViewer[] = [];
    const ownedCharIds = new Set<string>();
    const ownedSigParts: string[] = [];

    for (const c of allCharacters) {
      if (!isOwnedByRecipient(recipientId, c)) continue;
      if (c.isDying || (c as any).isAwaitingCharacterSelect) continue;
      const cid = resolveCharId(c);
      ownedCharIds.add(cid);
      viewers.push(toSightViewer(c));
      ownedSigParts.push(cid);
    }

    // Dead / spectating / choosing clients receive full view so they aren't stuck in darkness
    if (viewers.length === 0) {
      return {
        active: false,
        outOfViewCharIds: new Set(),
        prestreamCharIds: new Set(),
        outOfViewObjectIds: new Set(),
        prestreamObjectIds: new Set(),
        roster,
      };
    }

    const ownedSig = ownedSigParts.sort().join("|");
    const intervalTicks = Math.max(1, Math.round(60 / Math.max(5, Math.min(60, settings.serverUpdateHz))));
    const cached = this.cacheByClient.get(recipientId);

    if (
      cached &&
      currentTick >= cached.lastEvalTick &&
      currentTick - cached.lastEvalTick < intervalTicks &&
      cached.ownedSig === ownedSig &&
      cached.charCount === allCharacters.length
    ) {
      let hasNewEntity = false;
      for (let i = 0; i < objects.length; i++) {
        if (!cached.knownObjectIds.has(objects[i].id)) {
          hasNewEntity = true;
          break;
        }
      }
      if (!hasNewEntity) {
        for (let i = 0; i < allCharacters.length; i++) {
          if (!cached.knownCharIds.has(resolveCharId(allCharacters[i]))) {
            hasNewEntity = true;
            break;
          }
        }
      }
      if (!hasNewEntity) {
        // Refresh roster metadata (names/death flags) without recomputing LOS
        return {
          ...cached.result,
          roster,
        };
      }
    }

    const evaluation = evaluateWorldVisibility(
      viewers,
      ownedCharIds,
      allCharacters,
      objects,
      arena,
      settings,
      {
        enablePredictiveLookahead: true,
        resolveCharId,
      }
    );

    const knownObjectIds = new Set<string>();
    for (let i = 0; i < objects.length; i++) {
      knownObjectIds.add(objects[i].id);
    }
    const knownCharIds = new Set<string>();
    for (let i = 0; i < allCharacters.length; i++) {
      knownCharIds.add(resolveCharId(allCharacters[i]));
    }

    const result: RecipientVisibilityResult = {
      active: evaluation.active,
      outOfViewCharIds: evaluation.outOfViewCharIds,
      prestreamCharIds: evaluation.prestreamCharIds,
      outOfViewObjectIds: evaluation.outOfViewObjectIds,
      prestreamObjectIds: evaluation.prestreamObjectIds,
      roster,
    };

    this.cacheByClient.set(recipientId, {
      lastEvalTick: currentTick,
      ownedSig,
      charCount: allCharacters.length,
      knownObjectIds,
      knownCharIds,
      result,
    });

    return result;
  }

  public isCharVisibleToRecipient(
    recipientId: string,
    targetCharId: string,
    allCharacters: Character[],
    arena: Arena,
    settings: SightSettings
  ): boolean {
    if (!recipientId || settings.visionMode === "seeEverything") return true;

    const target = allCharacters.find((c) => resolveCharId(c) === targetCharId || c.id === targetCharId);
    if (!target) return false;
    if (isOwnedByRecipient(recipientId, target)) return true;

    const viewers: SightViewer[] = [];
    for (const c of allCharacters) {
      if (!isOwnedByRecipient(recipientId, c)) continue;
      if (c.isDying || (c as any).isAwaitingCharacterSelect) continue;
      viewers.push(toSightViewer(c));
    }
    if (viewers.length === 0) return true;

    const targetRadius = target.hasCollider && target.colliderRadius > 0
      ? target.colliderRadius
      : (target.colliderModule?.radius ?? 0.35);

    const sightTarget = {
      id: targetCharId,
      x: target.position.x,
      y: target.position.y,
      z: target.position.z,
      vx: target.velocity?.x ?? 0,
      vy: target.velocity?.y ?? 0,
      vz: target.hasVerticalVelocity ? target.verticalVelocity : 0,
      radius: targetRadius,
      isAirborne: Boolean(!target.isRestingOnSurface && target.position.z > 0.05),
    };

    for (const v of viewers) {
      if (canViewerSeeTarget(v, sightTarget, arena, settings)) return true;
    }
    return false;
  }
}
