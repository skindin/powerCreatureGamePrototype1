import type { GhostSnapshot } from "./RelayClient.js";

/**
 * Shared WebSocket per-message deflate configuration.
 * - Uses zlib level 1 (Z_BEST_SPEED) for sub-millisecond compression.
 * - Keeps server sliding window (serverNoContextTakeover: false) so repetitive
 *   JSON keys across ticks compress heavily.
 * - Disables client context takeover to minimize per-connection RAM on the server.
 * - Skips small packets (< 256 bytes) so ping/pong/actions incur zero deflate latency.
 */
export const WS_PER_MESSAGE_DEFLATE_OPTIONS = {
  zlibDeflateOptions: {
    chunkSize: 1024,
    memLevel: 7,
    level: 1,
  },
  zlibInflateOptions: {
    chunkSize: 4 * 1024,
  },
  clientNoContextTakeover: true,
  serverNoContextTakeover: false,
  concurrencyLimit: 10,
  threshold: 1024,
};

function stripUndefined(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Per-client lossless JSON delta encoder for `GhostSnapshot`.
 * Sends an initial full keyframe (and periodic keyframes every `keyframeInterval` sent frames)
 * and otherwise sends only changed/added entity fields plus removed IDs (`ro` / `rc`).
 * Keys that transition to `undefined` are listed in `__u`.
 */
export class SnapshotDeltaEncoder {
  private prevObjects = new Map<string, Record<string, any>>();
  private prevCharacters = new Map<string, Record<string, any>>();
  private prevOutOfViewCharSig = "";
  private prevPrestreamCharSig = "";
  private prevOutOfViewObjectSig = "";
  private prevPrestreamObjectSig = "";
  private prevRosterSig = "";
  private prevOutOfViewCharRef: any = null;
  private prevPrestreamCharRef: any = null;
  private prevOutOfViewObjectRef: any = null;
  private prevPrestreamObjectRef: any = null;
  private prevRosterRef: any = null;
  private deltaSeq = 0;
  private framesSinceKeyframe = 0;
  private readonly keyframeInterval: number;

  constructor(keyframeInterval: number = 180) {
    this.keyframeInterval = keyframeInterval;
  }

  public reset(): void {
    this.prevObjects.clear();
    this.prevCharacters.clear();
    this.prevOutOfViewCharSig = "";
    this.prevPrestreamCharSig = "";
    this.prevOutOfViewObjectSig = "";
    this.prevPrestreamObjectSig = "";
    this.prevRosterSig = "";
    this.prevOutOfViewCharRef = null;
    this.prevPrestreamCharRef = null;
    this.prevOutOfViewObjectRef = null;
    this.prevPrestreamObjectRef = null;
    this.prevRosterRef = null;
    this.deltaSeq = 0;
    this.framesSinceKeyframe = 0;
  }

  public encode(snapshot: GhostSnapshot & Record<string, any>, forceKeyframe: boolean = false): Record<string, any> {
    this.deltaSeq += 1;
    const isFull =
      forceKeyframe ||
      this.deltaSeq === 1 ||
      this.framesSinceKeyframe >= this.keyframeInterval;

    const wire: Record<string, any> = {
      seq: snapshot.seq,
      sentAt: Math.round((snapshot.sentAt ?? 0) * 10) / 10,
      deltaMode: isFull ? "full" : "delta",
      deltaSeq: this.deltaSeq,
    };

    if (Array.isArray(snapshot.ackActionIds) && snapshot.ackActionIds.length > 0) {
      wire.ackActionIds = snapshot.ackActionIds;
    }
    if (snapshot.lastProcessedInputTick !== undefined) {
      wire.lastProcessedInputTick = snapshot.lastProcessedInputTick;
    }
    if (snapshot.contestedGrabEvents !== undefined) {
      wire.contestedGrabEvents = snapshot.contestedGrabEvents;
    }
    if (snapshot.deathRespawnEvents !== undefined) {
      wire.deathRespawnEvents = snapshot.deathRespawnEvents;
    }
    if (snapshot.objectDeletionEvents !== undefined) {
      wire.objectDeletionEvents = snapshot.objectDeletionEvents;
    }
    if (snapshot.bulletShotEvents !== undefined) {
      wire.bulletShotEvents = snapshot.bulletShotEvents;
    }
    if (snapshot.grappleStateEvents !== undefined) {
      wire.grappleStateEvents = snapshot.grappleStateEvents;
    }
    if (snapshot.leaderboard !== undefined) {
      wire.leaderboard = snapshot.leaderboard;
    }
    if (snapshot.clockSync !== undefined) {
      wire.clockSync = snapshot.clockSync;
    }

    const encodeCachedList = (
      field: "outOfViewCharIds" | "prestreamCharIds" | "outOfViewObjectIds" | "prestreamObjectIds" | "roster",
      prevSig: string,
      prevRef: any
    ): { sig: string; ref: any } => {
      const val = snapshot[field];
      const nextList = Array.isArray(val) ? val : null;
      if (!isFull && nextList === prevRef) {
        return { sig: prevSig, ref: prevRef };
      }
      const list = nextList ?? [];
      const sig = list.length === 0 ? "[]" : JSON.stringify(list);
      if (isFull) {
        if (list.length > 0) wire[field] = list;
        return { sig, ref: nextList };
      }
      if (sig !== prevSig) {
        wire[field] = list;
      }
      return { sig, ref: nextList };
    };

    const r1 = encodeCachedList("outOfViewCharIds", this.prevOutOfViewCharSig, this.prevOutOfViewCharRef);
    this.prevOutOfViewCharSig = r1.sig;
    this.prevOutOfViewCharRef = r1.ref;
    const r2 = encodeCachedList("prestreamCharIds", this.prevPrestreamCharSig, this.prevPrestreamCharRef);
    this.prevPrestreamCharSig = r2.sig;
    this.prevPrestreamCharRef = r2.ref;
    const r3 = encodeCachedList("outOfViewObjectIds", this.prevOutOfViewObjectSig, this.prevOutOfViewObjectRef);
    this.prevOutOfViewObjectSig = r3.sig;
    this.prevOutOfViewObjectRef = r3.ref;
    const r4 = encodeCachedList("prestreamObjectIds", this.prevPrestreamObjectSig, this.prevPrestreamObjectRef);
    this.prevPrestreamObjectSig = r4.sig;
    this.prevPrestreamObjectRef = r4.ref;
    const r5 = encodeCachedList("roster", this.prevRosterSig, this.prevRosterRef);
    this.prevRosterSig = r5.sig;
    this.prevRosterRef = r5.ref;

    const objectsList = Array.isArray(snapshot.objects) ? snapshot.objects : [];
    const charactersList = Array.isArray(snapshot.characters) ? snapshot.characters : [];

    const encObjects = this.encodeEntityList(objectsList, this.prevObjects, isFull);
    const encCharacters = this.encodeEntityList(charactersList, this.prevCharacters, isFull);

    if (isFull || encObjects.entities.length > 0) {
      wire.objects = encObjects.entities;
    }
    if (isFull || encCharacters.entities.length > 0) {
      wire.characters = encCharacters.entities;
    }
    if (encObjects.removedIds) {
      wire.ro = encObjects.removedIds;
    }
    if (encCharacters.removedIds) {
      wire.rc = encCharacters.removedIds;
    }

    this.framesSinceKeyframe = isFull ? 0 : this.framesSinceKeyframe + 1;
    return wire;
  }

  private encodeEntityList(
    list: Record<string, any>[],
    prevMap: Map<string, Record<string, any>>,
    isFull: boolean
  ): { entities: Record<string, any>[]; removedIds?: string[] } {
    if (isFull) {
      prevMap.clear();
      const entities: Record<string, any>[] = [];
      for (const ent of list) {
        if (!ent || typeof ent.id !== "string") continue;
        const clean = stripUndefined(ent);
        prevMap.set(ent.id, clean);
        entities.push(clean);
      }
      return { entities };
    }

    const nextIds = new Set<string>();
    const entities: Record<string, any>[] = [];

    for (const ent of list) {
      if (!ent || typeof ent.id !== "string") continue;
      nextIds.add(ent.id);

      const prev = prevMap.get(ent.id);
      if (!prev) {
        const clean = stripUndefined(ent);
        prevMap.set(ent.id, clean);
        entities.push(clean);
        continue;
      }

      const patch: Record<string, any> = { id: ent.id };
      let changed = false;

      for (const [k, v] of Object.entries(ent)) {
        if (v !== undefined && prev[k] !== v) {
          patch[k] = v;
          changed = true;
        }
      }

      const unsetKeys: string[] = [];
      for (const k of Object.keys(prev)) {
        if (ent[k] === undefined) {
          unsetKeys.push(k);
          changed = true;
        }
      }
      if (unsetKeys.length > 0) {
        patch.__u = unsetKeys;
      }

      if (changed) {
        prevMap.set(ent.id, stripUndefined(ent));
        entities.push(patch);
      }
    }

    const removedIds: string[] = [];
    for (const id of prevMap.keys()) {
      if (!nextIds.has(id)) {
        prevMap.delete(id);
        removedIds.push(id);
      }
    }

    return {
      entities,
      removedIds: removedIds.length > 0 ? removedIds : undefined,
    };
  }
}

/**
 * Client-side decoder paired with `SnapshotDeltaEncoder`.
 * Hydrates incoming wire snapshots back into full `GhostSnapshot` objects in place.
 */
export class SnapshotDeltaDecoder {
  private objectsById = new Map<string, Record<string, any>>();
  private charactersById = new Map<string, Record<string, any>>();
  private outOfViewCharIds: string[] = [];
  private prestreamCharIds: string[] = [];
  private outOfViewObjectIds: string[] = [];
  private prestreamObjectIds: string[] = [];
  private roster: Record<string, any>[] = [];
  private lastDeltaSeq = 0;
  private initialized = false;

  public reset(): void {
    this.objectsById.clear();
    this.charactersById.clear();
    this.outOfViewCharIds = [];
    this.prestreamCharIds = [];
    this.outOfViewObjectIds = [];
    this.prestreamObjectIds = [];
    this.roster = [];
    this.lastDeltaSeq = 0;
    this.initialized = false;
  }

  public decodeInPlace(snapshot: any): boolean {
    if (!snapshot || typeof snapshot !== "object") {
      return false;
    }

    // Backwards compatibility with legacy uncompressed servers
    if (!snapshot.deltaMode) {
      return true;
    }

    if (snapshot.deltaMode === "full") {
      this.objectsById.clear();
      this.charactersById.clear();
      this.outOfViewCharIds = Array.isArray(snapshot.outOfViewCharIds) ? [...snapshot.outOfViewCharIds] : [];
      this.prestreamCharIds = Array.isArray(snapshot.prestreamCharIds) ? [...snapshot.prestreamCharIds] : [];
      this.outOfViewObjectIds = Array.isArray(snapshot.outOfViewObjectIds) ? [...snapshot.outOfViewObjectIds] : [];
      this.prestreamObjectIds = Array.isArray(snapshot.prestreamObjectIds) ? [...snapshot.prestreamObjectIds] : [];
      this.roster = Array.isArray(snapshot.roster) ? snapshot.roster.map((r: any) => ({ ...r })) : [];

      if (Array.isArray(snapshot.objects)) {
        for (const ent of snapshot.objects) {
          if (ent && typeof ent.id === "string") {
            this.objectsById.set(ent.id, { ...ent });
          }
        }
      }
      if (Array.isArray(snapshot.characters)) {
        for (const ent of snapshot.characters) {
          if (ent && typeof ent.id === "string") {
            this.charactersById.set(ent.id, { ...ent });
          }
        }
      }

      this.initialized = true;
      this.lastDeltaSeq = Number(snapshot.deltaSeq) || 1;
    } else if (snapshot.deltaMode === "delta") {
      if (!this.initialized || snapshot.deltaSeq !== this.lastDeltaSeq + 1) {
        return false;
      }

      if (Array.isArray(snapshot.ro)) {
        for (const id of snapshot.ro) {
          this.objectsById.delete(id);
        }
      }
      if (Array.isArray(snapshot.rc)) {
        for (const id of snapshot.rc) {
          this.charactersById.delete(id);
        }
      }

      if (Array.isArray(snapshot.objects)) {
        this.applyPatches(snapshot.objects, this.objectsById);
      }
      if (Array.isArray(snapshot.characters)) {
        this.applyPatches(snapshot.characters, this.charactersById);
      }

      if (Array.isArray(snapshot.outOfViewCharIds)) {
        this.outOfViewCharIds = [...snapshot.outOfViewCharIds];
      }
      if (Array.isArray(snapshot.prestreamCharIds)) {
        this.prestreamCharIds = [...snapshot.prestreamCharIds];
      }
      if (Array.isArray(snapshot.outOfViewObjectIds)) {
        this.outOfViewObjectIds = [...snapshot.outOfViewObjectIds];
      }
      if (Array.isArray(snapshot.prestreamObjectIds)) {
        this.prestreamObjectIds = [...snapshot.prestreamObjectIds];
      }
      if (Array.isArray(snapshot.roster)) {
        this.roster = snapshot.roster.map((r: any) => ({ ...r }));
      }

      this.lastDeltaSeq = snapshot.deltaSeq;
    } else {
      return false;
    }

    snapshot.objects = Array.from(this.objectsById.values(), (o) => ({ ...o }));
    snapshot.characters = Array.from(this.charactersById.values(), (c) => ({ ...c }));
    snapshot.character = snapshot.characters[0];
    snapshot.outOfViewCharIds = [...this.outOfViewCharIds];
    snapshot.prestreamCharIds = [...this.prestreamCharIds];
    snapshot.outOfViewObjectIds = [...this.outOfViewObjectIds];
    snapshot.prestreamObjectIds = [...this.prestreamObjectIds];
    if (this.roster.length > 0) {
      snapshot.roster = this.roster.map((r) => ({ ...r }));
    }

    if (!Array.isArray(snapshot.ackActionIds)) {
      snapshot.ackActionIds = [];
    }
    if (typeof snapshot.receivedAt !== "number") {
      snapshot.receivedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    }

    delete snapshot.ro;
    delete snapshot.rc;
    delete snapshot.deltaMode;
    delete snapshot.deltaSeq;

    return true;
  }

  private applyPatches(patches: Record<string, any>[], targetMap: Map<string, Record<string, any>>): void {
    for (const patch of patches) {
      if (!patch || typeof patch.id !== "string") continue;

      const existing = targetMap.get(patch.id);
      const unsetKeys: string[] | undefined = Array.isArray(patch.__u) ? patch.__u : undefined;

      if (existing) {
        if (unsetKeys) {
          for (const key of unsetKeys) {
            delete existing[key];
          }
        }
        for (const [k, v] of Object.entries(patch)) {
          if (k !== "__u") {
            existing[k] = v;
          }
        }
      } else {
        const fresh: Record<string, any> = {};
        for (const [k, v] of Object.entries(patch)) {
          if (k !== "__u") {
            fresh[k] = v;
          }
        }
        targetMap.set(patch.id, fresh);
      }
    }
  }
}
