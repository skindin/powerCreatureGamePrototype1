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
  outOfViewCharIdsArray: string[];
  prestreamCharIdsArray: string[];
  outOfViewObjectIdsArray: string[];
  prestreamObjectIdsArray: string[];
  roster: RecipientRosterEntry[];
}

interface CachedRecipientEval {
  lastEvalTick: number;
  ownedSig: string;
  charCount: number;
  knownObjectIds: Set<string>;
  knownCharIds: Set<string>;
  lastSeenTickByChar: Map<string, number>;
  lastSeenTickByObj: Map<string, number>;
  visibleCharIds: Set<string>;
  visibleObjectIds: Set<string>;
  result: RecipientVisibilityResult;
}

const EXIT_HYSTERESIS_TICKS = 15; // ~250ms at 60Hz before hiding an entity leaving sight
const EMPTY_STR_ARRAY: string[] = [];
const EMPTY_SET: Set<string> = new Set();

function resolveCharId(c: Character): string {
  return c.playerId || c.id || "player";
}

function isOwnedByRecipient(recipientId: string, c: Character): boolean {
  const cid = resolveCharId(c);
  return cid === recipientId || cid.startsWith(`${recipientId}:`);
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

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Per-recipient server-authoritative visibility manager with:
 * - Staggered tick-rate caching (default 20Hz)
 * - Sticky exit hysteresis (~250ms + 2u exit margin) to eliminate edge flip-flopping
 * - Pre-built stable arrays & shared cached roster for zero 60Hz allocation overhead
 */
export class ServerVisibilityManager {
  private cacheByClient = new Map<string, CachedRecipientEval>();
  private clientSlotByClient = new Map<string, number>();
  private nextClientSlot = 0;
  private cachedRosterSig = "";
  private cachedRoster: RecipientRosterEntry[] = [];

  public invalidateAll(): void {
    this.cacheByClient.clear();
    this.cachedRosterSig = "";
  }

  public removeClient(clientId: string): void {
    this.cacheByClient.delete(clientId);
    this.clientSlotByClient.delete(clientId);
  }

  private getClientSlot(clientId: string): number {
    let slot = this.clientSlotByClient.get(clientId);
    if (slot === undefined) {
      slot = this.nextClientSlot++;
      this.clientSlotByClient.set(clientId, slot);
    }
    return slot;
  }

  private getSharedRoster(allCharacters: Character[]): RecipientRosterEntry[] {
    let sig = "";
    for (let i = 0; i < allCharacters.length; i++) {
      const c = allCharacters[i];
      const id = resolveCharId(c);
      const isDying = c.isDying || (c as any).isAwaitingCharacterSelect ? 1 : 0;
      sig += `${id}|${c.name || ""}|${c.playerColor || c.color || ""}|${c.playerNumber ?? ""}|${isDying};`;
    }
    if (sig === this.cachedRosterSig) {
      return this.cachedRoster;
    }
    const roster: RecipientRosterEntry[] = [];
    for (let i = 0; i < allCharacters.length; i++) {
      const c = allCharacters[i];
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
    this.cachedRosterSig = sig;
    this.cachedRoster = roster;
    return roster;
  }

  public evaluateForRecipient(
    recipientId: string,
    currentTick: number,
    allCharacters: Character[],
    objects: GameObject[],
    arena: Arena,
    settings: SightSettings
  ): RecipientVisibilityResult {
    const roster = this.getSharedRoster(allCharacters);

    if (!recipientId || !settings.serverWithholdOutOfView || settings.visionMode === "seeEverything") {
      return {
        active: false,
        outOfViewCharIds: EMPTY_SET,
        prestreamCharIds: EMPTY_SET,
        outOfViewObjectIds: EMPTY_SET,
        prestreamObjectIds: EMPTY_SET,
        outOfViewCharIdsArray: EMPTY_STR_ARRAY,
        prestreamCharIdsArray: EMPTY_STR_ARRAY,
        outOfViewObjectIdsArray: EMPTY_STR_ARRAY,
        prestreamObjectIdsArray: EMPTY_STR_ARRAY,
        roster,
      };
    }

    const viewers: SightViewer[] = [];
    const ownedCharIds = new Set<string>();
    const ownedSigParts: string[] = [];

    for (let i = 0; i < allCharacters.length; i++) {
      const c = allCharacters[i];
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
        outOfViewCharIds: EMPTY_SET,
        prestreamCharIds: EMPTY_SET,
        outOfViewObjectIds: EMPTY_SET,
        prestreamObjectIds: EMPTY_SET,
        outOfViewCharIdsArray: EMPTY_STR_ARRAY,
        prestreamCharIdsArray: EMPTY_STR_ARRAY,
        outOfViewObjectIdsArray: EMPTY_STR_ARRAY,
        prestreamObjectIdsArray: EMPTY_STR_ARRAY,
        roster,
      };
    }

    const ownedSig = ownedSigParts.length > 1 ? ownedSigParts.sort().join("|") : ownedSigParts[0];
    const intervalTicks = Math.max(1, Math.round(60 / Math.max(5, Math.min(60, settings.serverUpdateHz))));
    const cached = this.cacheByClient.get(recipientId);
    const slot = this.getClientSlot(recipientId);

    if (
      cached &&
      currentTick >= cached.lastEvalTick &&
      cached.ownedSig === ownedSig &&
      cached.charCount === allCharacters.length
    ) {
      const elapsed = currentTick - cached.lastEvalTick;
      const isStaggeredDue = elapsed >= intervalTicks || (elapsed > 0 && ((currentTick + slot) % intervalTicks === 0 && elapsed >= Math.max(1, intervalTicks - 1)));
      if (!isStaggeredDue) {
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
          if (cached.result.roster !== roster) {
            cached.result = { ...cached.result, roster };
          }
          return cached.result;
        }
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
        stickyVisibleCharIds: cached?.visibleCharIds,
        stickyVisibleObjectIds: cached?.visibleObjectIds,
      }
    );

    const lastSeenTickByChar = cached?.lastSeenTickByChar ?? new Map<string, number>();
    const lastSeenTickByObj = cached?.lastSeenTickByObj ?? new Map<string, number>();

    // Instant entry, sticky exit hysteresis (~250ms) to stop wall-edge & bubble-edge flickering
    const nextVisibleCharIds = new Set<string>(evaluation.visibleCharIds);
    const nextOutOfViewCharIds = new Set<string>();
    for (const cid of evaluation.visibleCharIds) {
      lastSeenTickByChar.set(cid, currentTick);
    }
    for (const cid of evaluation.prestreamCharIds) {
      lastSeenTickByChar.set(cid, currentTick);
    }
    for (const cid of evaluation.outOfViewCharIds) {
      const lastSeen = lastSeenTickByChar.get(cid);
      if (lastSeen !== undefined && currentTick >= lastSeen && currentTick - lastSeen < EXIT_HYSTERESIS_TICKS) {
        nextVisibleCharIds.add(cid);
      } else {
        nextOutOfViewCharIds.add(cid);
      }
    }

    const nextVisibleObjectIds = new Set<string>(evaluation.visibleObjectIds);
    const nextOutOfViewObjectIds = new Set<string>();
    for (const oid of evaluation.visibleObjectIds) {
      lastSeenTickByObj.set(oid, currentTick);
    }
    for (const oid of evaluation.prestreamObjectIds) {
      lastSeenTickByObj.set(oid, currentTick);
    }
    for (const oid of evaluation.outOfViewObjectIds) {
      const lastSeen = lastSeenTickByObj.get(oid);
      if (lastSeen !== undefined && currentTick >= lastSeen && currentTick - lastSeen < EXIT_HYSTERESIS_TICKS) {
        nextVisibleObjectIds.add(oid);
      } else {
        nextOutOfViewObjectIds.add(oid);
      }
    }

    const knownObjectIds = new Set<string>();
    for (let i = 0; i < objects.length; i++) {
      knownObjectIds.add(objects[i].id);
    }
    const knownCharIds = new Set<string>();
    for (let i = 0; i < allCharacters.length; i++) {
      knownCharIds.add(resolveCharId(allCharacters[i]));
    }

    // Prune stale IDs from lastSeen maps so memory stays bounded
    for (const cid of lastSeenTickByChar.keys()) {
      if (!knownCharIds.has(cid)) lastSeenTickByChar.delete(cid);
    }
    for (const oid of lastSeenTickByObj.keys()) {
      if (!knownObjectIds.has(oid)) lastSeenTickByObj.delete(oid);
    }

    const rawOutChars = nextOutOfViewCharIds.size > 0 ? Array.from(nextOutOfViewCharIds) : EMPTY_STR_ARRAY;
    const rawPreChars = evaluation.prestreamCharIds.size > 0 ? Array.from(evaluation.prestreamCharIds) : EMPTY_STR_ARRAY;
    const rawOutObjs = nextOutOfViewObjectIds.size > 0 ? Array.from(nextOutOfViewObjectIds) : EMPTY_STR_ARRAY;
    const rawPreObjs = evaluation.prestreamObjectIds.size > 0 ? Array.from(evaluation.prestreamObjectIds) : EMPTY_STR_ARRAY;

    // Preserve exact array references when membership is unchanged so SnapshotDeltaEncoder skips JSON.stringify
    const prevRes = cached?.result;
    const outOfViewCharIdsArray =
      prevRes && sameStringArray(prevRes.outOfViewCharIdsArray, rawOutChars)
        ? prevRes.outOfViewCharIdsArray
        : rawOutChars;
    const prestreamCharIdsArray =
      prevRes && sameStringArray(prevRes.prestreamCharIdsArray, rawPreChars)
        ? prevRes.prestreamCharIdsArray
        : rawPreChars;
    const outOfViewObjectIdsArray =
      prevRes && sameStringArray(prevRes.outOfViewObjectIdsArray, rawOutObjs)
        ? prevRes.outOfViewObjectIdsArray
        : rawOutObjs;
    const prestreamObjectIdsArray =
      prevRes && sameStringArray(prevRes.prestreamObjectIdsArray, rawPreObjs)
        ? prevRes.prestreamObjectIdsArray
        : rawPreObjs;

    const result: RecipientVisibilityResult = {
      active: evaluation.active,
      outOfViewCharIds: nextOutOfViewCharIds,
      prestreamCharIds: evaluation.prestreamCharIds,
      outOfViewObjectIds: nextOutOfViewObjectIds,
      prestreamObjectIds: evaluation.prestreamObjectIds,
      outOfViewCharIdsArray,
      prestreamCharIdsArray,
      outOfViewObjectIdsArray,
      prestreamObjectIdsArray,
      roster,
    };

    this.cacheByClient.set(recipientId, {
      lastEvalTick: currentTick,
      ownedSig,
      charCount: allCharacters.length,
      knownObjectIds,
      knownCharIds,
      lastSeenTickByChar,
      lastSeenTickByObj,
      visibleCharIds: nextVisibleCharIds,
      visibleObjectIds: nextVisibleObjectIds,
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
    if (!recipientId || !settings.serverWithholdOutOfView || settings.visionMode === "seeEverything") return true;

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
