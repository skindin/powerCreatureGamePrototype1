import { Arena } from "../engine/Arena.js";
import { GameObject } from "../engine/GameObject.js";
import { Character } from "../character/Character.js";
import { CollisionResolver } from "../engine/physics/CollisionResolver.js";
import { IslandManager } from "../engine/physics/IslandManager.js";
import { SnapshotManager, WorldSnapshot } from "../engine/physics/Snapshot.js";
import { PlayerInputPacket, ReliableActionCommand } from "../engine/physics/StateHistoryBuffer.js";
import { GhostSnapshot, GhostEntityState, DeathRespawnEvent, ObjectDeletionEvent, BulletShotEvent, GrappleStateEvent, LeaderboardEntry } from "../network/RelayClient.js";
import { BulletManager } from "../engine/bullet/BulletManager.js";
import { isDummyEntity } from "../engine/KillAttribution.js";
import { resolvePlayerDisplayName } from "../engine/PlayerNamePolicy.js";
import { GrabIntentArbiter } from "../character/capabilities/GrabIntentArbiter.js";
import { GrappleCapability } from "../character/capabilities/GrappleCapability.js";
import { TelekinesisCapability } from "../character/capabilities/TelekinesisCapability.js";
import { SceneSpawnerManager } from "../engine/spawner/SceneSpawnerManager.js";
import { PrefabManager } from "../engine/prefab/PrefabManager.js";
import { ServerJitterBufferManager, JitterBufferStats, ClockSyncPacket } from "./ServerJitterBuffer.js";
import {
  AuthoritativeSnapshotManager,
  AuthoritativeWorldSnapshot,
} from "./AuthoritativeSnapshotManager.js";
import { ContestedGrabResult } from "./ContestedGrabArbiter.js";
import { ServerTelemetryBroadcaster } from "./ServerTelemetryBroadcaster.js";
import { ServerVisibilityManager } from "./ServerVisibilityManager.js";
import { DEFAULT_SIGHT_SETTINGS, type SightSettings } from "../engine/sight/SightSettings.js";
import { WorldConfig } from "../config/WorldConfig.js";
import { ServerWorldInitializer } from "./sync/ServerWorldInitializer.js";
import { ServerEventQueueManager } from "./sync/ServerEventQueueManager.js";
import { ServerReliableActionProcessor } from "./sync/ServerReliableActionProcessor.js";
import { ServerCharacterSync } from "./sync/ServerCharacterSync.js";
import { ServerObjectSync } from "./sync/ServerObjectSync.js";

export type { ContestedGrabResult, DeathRespawnEvent };

export interface ServerSimConfig {
  arenaWidth?: number;
  arenaHeight?: number;
  wallHeight?: number;
  collisionMode?: "dynamic" | "discrete" | "continuous" | "naive";
  fixedDt?: number;
  jitterTargetDepth?: number;
  broadcastRateHz?: 30 | 60;
  deltaCompression?: boolean;
}

/**
 * Headless, authoritative server-side simulation engine (Phase 4).
 * Completely decoupled from HTML5 Canvas and DOM APIs.
 * Runs deterministic 60Hz physics steps using Arena, GameObject, Character,
 * CollisionResolver, and IslandManager, and delegates initialization, event queues,
 * reliable actions, and telemetry sync to dedicated `src/server/sync/` modules.
 */
export class ServerGameSimulation {
  public arena: Arena;
  public characters: Map<string, Character> = new Map();
  public objects: GameObject[] = [];
  public islandManager: IslandManager;
  public currentTick: number = 0;
  public fixedDt: number = 1 / 60;
  public collisionMode: "dynamic" | "discrete" | "continuous" | "naive" = "dynamic";
  public sightSettings: SightSettings = { ...DEFAULT_SIGHT_SETTINGS };
  public visibilityManager: ServerVisibilityManager = new ServerVisibilityManager();

  // Background scene spawner manager (authoritative item dispensing on server)
  public sceneSpawnerManager: SceneSpawnerManager;
  public prefabManager: PrefabManager;

  // Per-player input jitter buffer (Phase 5.2)
  public jitterBuffer: ServerJitterBufferManager;

  // Adaptive Clock Sync & Time Dilation (Phase 6)
  public latestClockSync: Map<string, ClockSyncPacket> = new Map();
  public clockSyncCheckInterval: number = 10; // Check every 10 ticks (6.1)

  // Authoritative Snapshot Broadcast & Delta Compression (Phase 7)
  public snapshotManager: AuthoritativeSnapshotManager;
  public clientAckedTicks: Map<string, number> = new Map(); // Client confirmed server ticks (7.3)

  // Contested grab arbitration audit log & active reliable retry map
  public contestedGrabEvents: ContestedGrabResult[] = [];
  public pendingContestedEvents: Map<string, { event: ContestedGrabResult; createdTick: number; acks: Set<string> }> = new Map();

  // Authoritative death & respawn reliable retry map
  public pendingDeathRespawnEvents: Map<string, { event: DeathRespawnEvent; createdTick: number; acks: Set<string> }> = new Map();

  // Authoritative object deletion reliable retry map (e.g. eaten consumables)
  public pendingObjectDeletionEvents: Map<string, { event: ObjectDeletionEvent; createdTick: number; acks: Set<string> }> = new Map();

  // Reliable action deduplication & ACK tracking
  private processedActionIds: Set<string> = new Set();
  private recentAckedActionIds: string[] = [];

  // Track deleted object IDs so client telemetry packets cannot resurrect deleted items (e.g. eaten food)
  public deletedObjectIds: Set<string> = new Set();

  // Authoritative projectile simulation & replicated bullet shot stream
  public bulletManager: BulletManager = new BulletManager();
  public recentBulletShotEvents: Array<{ event: BulletShotEvent; createdTick: number }> = [];

  // Authoritative grapple connect/disconnect priority reliable event queue
  public pendingGrappleEvents: Map<
    string,
    { event: GrappleStateEvent; createdTick: number; acks: Set<string>; lastPushMs: number; targetClientId?: string }
  > = new Map();
  public lastSyncedGrappleByChar: Map<string, string | null> = new Map();
  public nextGrappleEventSeq: number = 0;

  // Authoritative grab result priority broadcast callback
  public onGrabResult?: (result: any) => void;
  public onGrappleStateEvent?: (event: GrappleStateEvent, targetClientId?: string) => void;
  public onDeathRespawn?: (char: Character, event: DeathRespawnEvent) => void;
  public getConnectedClientIds?: () => string[];

  // Authoritative kills leaderboard keyed by canonical serverCharId
  public playerKills: Map<string, number> = new Map();

  // Chronological per-tick client character telemetry synced strictly with ServerJitterBuffer consumption
  public pendingCharacterTelemetry: Map<string, Map<number, GhostEntityState>> = new Map();
  public lastAppliedTelemetryTick: Map<string, number> = new Map();

  constructor(config?: ServerSimConfig) {
    const width = config?.arenaWidth ?? 20;
    const height = config?.arenaHeight ?? 14;
    const wallH = config?.wallHeight ?? 1.0;
    this.arena = new Arena(width, height, wallH);
    this.islandManager = new IslandManager();
    if (config?.collisionMode) this.collisionMode = config.collisionMode;
    if (config?.fixedDt) this.fixedDt = config.fixedDt;
    this.jitterBuffer = new ServerJitterBufferManager({
      targetDepth: config?.jitterTargetDepth ?? 2,
      maxCapacity: 60,
    });
    this.snapshotManager = new AuthoritativeSnapshotManager({
      broadcastRateHz: config?.broadcastRateHz ?? 60,
      deltaCompression: config?.deltaCompression ?? true,
    });
    this.prefabManager = new PrefabManager();
    (this.arena as any).prefabManager = this.prefabManager;
    this.sceneSpawnerManager = new SceneSpawnerManager(this.prefabManager);
  }

  public get allCharacters(): Character[] {
    return Array.from(this.characters.values());
  }

  public initializeFromWorld(
    clientArena: Arena,
    clientCharacters: Character[],
    clientObjects: GameObject[]
  ): void {
    this.pendingCharacterTelemetry.clear();
    this.lastAppliedTelemetryTick.clear();
    ServerWorldInitializer.initializeFromWorld(this, clientArena, clientCharacters, clientObjects);
  }

  public initializeDefaultScenario(): void {
    this.pendingCharacterTelemetry.clear();
    this.lastAppliedTelemetryTick.clear();
    ServerWorldInitializer.initializeDefaultScenario(this);
  }

  /**
   * Buffers incoming client character telemetry keyed by client simulation tick so it is
   * applied in strict chronological order when ServerJitterBuffer consumes that exact tick.
   */
  public queueCharacterTelemetry(serverCharId: string, clientTick: number, clientChar: GhostEntityState): void {
    if (!serverCharId || !clientChar) return;
    if (!Number.isFinite(clientTick) || clientTick <= 0) {
      this.syncCharacterFromPacket(clientChar);
      return;
    }
    const lastApplied = this.lastAppliedTelemetryTick.get(serverCharId) ?? 0;
    if (lastApplied > 0 && clientTick <= lastApplied) {
      if (lastApplied - clientTick > 120) {
        // Client tick counter restarted (reconnect/reload): reset chronology tracker
        this.lastAppliedTelemetryTick.delete(serverCharId);
        this.pendingCharacterTelemetry.delete(serverCharId);
      } else {
        // Out-of-order or duplicate older packet: strictly reject to prevent backward rewinds
        return;
      }
    }
    let map = this.pendingCharacterTelemetry.get(serverCharId);
    if (!map) {
      map = new Map<number, GhostEntityState>();
      this.pendingCharacterTelemetry.set(serverCharId, map);
    }
    map.set(clientTick, clientChar);
    if (map.size > 48) {
      let oldest = Infinity;
      for (const t of map.keys()) {
        if (t < oldest) oldest = t;
      }
      if (oldest !== Infinity) map.delete(oldest);
    }
  }

  /**
   * Consumes and applies the chronological character telemetry matching the tick just popped
   * from ServerJitterBuffer, purging all older buffered entries to guarantee monotonic progression.
   */
  private consumeQueuedCharacterTelemetry(serverCharId: string, consumedTick: number): void {
    const map = this.pendingCharacterTelemetry.get(serverCharId);
    if (!map || map.size === 0) return;

    const lastApplied = this.lastAppliedTelemetryTick.get(serverCharId) ?? 0;
    let bestTick = -1;
    let bestChar: GhostEntityState | null = null;
    for (const [t, c] of map.entries()) {
      if (t <= consumedTick) {
        if (t > bestTick) {
          bestTick = t;
          bestChar = c;
        }
        map.delete(t);
      }
    }
    if (bestChar && bestTick > lastApplied) {
      this.lastAppliedTelemetryTick.set(serverCharId, bestTick);
      this.syncCharacterFromPacket(bestChar);
    }
  }

  public clearCharacterTelemetry(serverCharId: string): void {
    this.pendingCharacterTelemetry.delete(serverCharId);
    this.lastAppliedTelemetryTick.delete(serverCharId);
  }

  public initializeFromConfig(config: WorldConfig): void {
    ServerWorldInitializer.initializeFromConfig(this, config);
  }

  /**
   * Enqueues an incoming input packet from a player into the server jitter buffer.
   * Also tracks client acknowledged server ticks (Phase 7.3) and pending throw guard window.
   */
  public queueInput(packet: PlayerInputPacket): boolean {
    if (packet.lastReceivedServerTick !== undefined) {
      const cur = this.clientAckedTicks.get(packet.playerId) ?? 0;
      if (packet.lastReceivedServerTick > cur) {
        this.clientAckedTicks.set(packet.playerId, packet.lastReceivedServerTick);
      }
    }
    const sChar = packet.playerId ? this.characters.get(packet.playerId) : undefined;
    if (packet.playerId && !sChar) {
      // In authoritative server mode, ignore input for unknown or unregistered characters
      return false;
    }
    if (sChar && packet.isThrow) {
      // Guard against raw telemetry unholding the object before the throw executes
      (sChar as any)._pendingThrowUntilMs = performance.now() + 250;
    }
    return this.jitterBuffer.push(packet);
  }

  public getClientAckedTick(playerId: string): number {
    return this.clientAckedTicks.get(playerId) ?? 0;
  }

  public getJitterStats(playerId: string): JitterBufferStats | null {
    return this.jitterBuffer.getStats(playerId);
  }

  public getAllJitterStats(): JitterBufferStats[] {
    return this.jitterBuffer.getAllStats();
  }

  /**
   * Evaluates jitter buffer depths and computes adaptive clock sync packets for all players (Phase 6).
   */
  public evaluateClockSync(): void {
    for (const [pId] of this.characters) {
      const syncPacket = this.jitterBuffer.evaluateClockSync(pId, this.currentTick);
      this.latestClockSync.set(pId, syncPacket);
    }
    if (!this.characters.has("keyboard")) {
      const syncPacket = this.jitterBuffer.evaluateClockSync("keyboard", this.currentTick);
      this.latestClockSync.set("keyboard", syncPacket);
    }
  }

  public getLatestClockSync(playerId: string): ClockSyncPacket | null {
    return this.latestClockSync.get(playerId) ?? null;
  }

  public syncObjectsFromPacket(clientObjects: GhostEntityState[], senderClientId?: string): void {
    ServerObjectSync.syncObjectsFromPacket(this, clientObjects, senderClientId);
  }

  public syncCharactersFromPacket(clientChars: GhostEntityState[]): void {
    ServerCharacterSync.syncCharactersFromPacket(this, clientChars);
  }

  public syncCharacterFromPacket(clientChar: GhostEntityState): void {
    ServerCharacterSync.syncCharacterFromPacket(this, clientChar);
  }

  public processReliableActions(actions: ReliableActionCommand[]): string[] {
    const acked = ServerReliableActionProcessor.processReliableActions(
      this,
      actions,
      this.processedActionIds,
      this.recentAckedActionIds
    );
    this.syncGrappleTransitions();
    return acked;
  }

  public getRecentAckedActionIds(): string[] {
    return [...this.recentAckedActionIds];
  }

  private arbitrateContestedGrabs(
    grabRequests: { char: Character; target: GameObject; pkt: PlayerInputPacket }[]
  ): void {
    ServerEventQueueManager.arbitrateContestedGrabs(this, grabRequests);
  }

  public acknowledgeContestedEvents(clientCharId: string, eventIds: string[]): void {
    ServerEventQueueManager.acknowledgeContestedEvents(this, clientCharId, eventIds);
  }

  public getActiveContestedEvents(): ContestedGrabResult[] {
    return ServerEventQueueManager.getActiveContestedEvents(this);
  }

  public acknowledgeDeathRespawnEvents(clientCharId: string, eventIds: string[]): void {
    ServerEventQueueManager.acknowledgeDeathRespawnEvents(this, clientCharId, eventIds);
  }

  public getActiveDeathRespawnEvents(): DeathRespawnEvent[] {
    return ServerEventQueueManager.getActiveDeathRespawnEvents(this);
  }

  public triggerObjectDeletion(objectId: string): void {
    ServerEventQueueManager.triggerObjectDeletion(this, objectId);
  }

  public syncGrappleTransitions(): void {
    ServerEventQueueManager.syncGrappleTransitions(this);
  }

  public acknowledgeGrappleEvents(clientIdOrCharId: string, eventIds: string[]): void {
    ServerEventQueueManager.acknowledgeGrappleEvents(this, clientIdOrCharId, eventIds);
  }

  public getActiveGrappleEvents(forClientId?: string): GrappleStateEvent[] {
    return ServerEventQueueManager.getActiveGrappleEvents(this, forClientId);
  }

  public forceEmitGrappleDisconnect(grapplerId: string, targetId: string): void {
    ServerEventQueueManager.forceEmitGrappleDisconnect(this, grapplerId, targetId);
  }

  public emitActiveGrapplesForClient(clientId: string): void {
    ServerEventQueueManager.emitActiveGrapplesForClient(this, clientId);
  }

  public acknowledgeObjectDeletionEvents(clientCharId: string, eventIds: string[]): void {
    ServerEventQueueManager.acknowledgeObjectDeletionEvents(this, clientCharId, eventIds);
  }

  public getActiveObjectDeletionEvents(): ObjectDeletionEvent[] {
    return ServerEventQueueManager.getActiveObjectDeletionEvents(this);
  }

  public recordBulletShot(event: BulletShotEvent): void {
    if (!this.recentBulletShotEvents.some((r) => r.event.bulletId === event.bulletId)) {
      this.recentBulletShotEvents.push({ event, createdTick: this.currentTick });
      if (this.recentBulletShotEvents.length > 64) {
        this.recentBulletShotEvents.shift();
      }
    }
  }

  public getActiveBulletShotEvents(): BulletShotEvent[] {
    const active: BulletShotEvent[] = [];
    const remaining: Array<{ event: BulletShotEvent; createdTick: number }> = [];
    for (const r of this.recentBulletShotEvents) {
      if (this.currentTick - r.createdTick <= 18) {
        remaining.push(r);
        active.push(r.event);
      }
    }
    this.recentBulletShotEvents = remaining;
    return active;
  }

  public registerPlayerForLeaderboard(serverCharId: string): void {
    if (!serverCharId) return;
    if (!this.playerKills.has(serverCharId)) {
      this.playerKills.set(serverCharId, 0);
    }
  }

  public removePlayerFromLeaderboard(serverCharId: string): void {
    if (!serverCharId) return;
    this.playerKills.delete(serverCharId);
  }

  public clearLeaderboard(): void {
    this.playerKills.clear();
  }

  private findServerCharacterEntry(refId: string | null | undefined): [string, Character] | null {
    if (!refId) return null;
    const direct = this.characters.get(refId);
    if (direct) return [refId, direct];
    for (const [key, ch] of this.characters.entries()) {
      if (ch.playerId === refId || (ch as any).serverCharId === refId || ch.id === refId) {
        return [key, ch];
      }
    }
    return null;
  }

  public recordCharacterDeath(victim: Character): void {
    if (!victim || isDummyEntity(victim)) return;

    let victimKey: string | null = null;
    for (const [key, ch] of this.characters.entries()) {
      if (ch === victim) {
        victimKey = key;
        break;
      }
    }
    if (!victimKey) {
      victimKey = (victim as any).serverCharId || victim.playerId || victim.id || null;
    }

    const rawKillerId = victim.healthModule?.lethalAttackerId ?? null;
    const killerEntry = this.findServerCharacterEntry(rawKillerId);
    if (killerEntry) {
      const [killerKey, killerChar] = killerEntry;
      if (!isDummyEntity(killerChar) && killerKey !== victimKey) {
        this.playerKills.set(killerKey, (this.playerKills.get(killerKey) ?? 0) + 1);
      }
    }

    if (victimKey && this.characters.has(victimKey)) {
      this.playerKills.set(victimKey, 0);
    }
    victim.healthModule?.clearAttackerState();
  }

  public getLeaderboard(limit: number = 10, forClientId?: string): LeaderboardEntry[] {
    const entries: Array<Omit<LeaderboardEntry, "rank">> = [];
    for (const [key, ch] of this.characters.entries()) {
      if (isDummyEntity(ch) || key === "player-1") continue;
      if ((ch as any).isAwaitingCharacterSelect || (ch.isDying && (ch as any).isAwaitingRespawn)) {
        continue;
      }
      const pNum = ch.playerNumber || 1;
      const displayName = resolvePlayerDisplayName(ch.name, pNum, this.prefabManager);
      entries.push({
        id: key,
        playerNumber: pNum,
        name: displayName,
        color: ch.playerColor || ch.color || "#38bdf8",
        kills: this.playerKills.get(key) ?? 0,
      });
    }
    entries.sort((a, b) => (
      b.kills - a.kills ||
      a.playerNumber - b.playerNumber ||
      a.id.localeCompare(b.id)
    ));
    const ranked: LeaderboardEntry[] = entries.map((entry, idx) => ({
      rank: idx + 1,
      ...entry,
    }));
    const topCount = Math.max(0, limit);
    const top = ranked.slice(0, topCount);
    const extraSelf = forClientId
      ? ranked
        .slice(topCount)
        .filter((e) => e.id === forClientId || e.id.startsWith(`${forClientId}:`))
      : [];
    return [...top, ...extraSelf];
  }

  public ensureDeathRespawnHook(char: Character): void {
    (char as any).isServerEntity = true;
    if (char.healthModule && !char.healthModule.onDeathRespawn) {
      char.healthModule.onDeathRespawn = (entity, respawnPos) => {
        const dyingChar = entity as Character;
        this.recordCharacterDeath(dyingChar);
        this.syncGrappleTransitions();
        const charId = dyingChar.playerId || (dyingChar as any).serverCharId || dyingChar.id;
        if (!isDummyEntity(dyingChar)) {
          this.clearCharacterTelemetry(charId);
          this.jitterBuffer.clear(charId);
        }
        const eventId = `death-${charId}-${this.currentTick}`;
        const event: DeathRespawnEvent = {
          eventId,
          targetEntityId: charId,
          tick: this.currentTick,
          respawnX: respawnPos.x,
          respawnY: respawnPos.y,
          respawnZ: respawnPos.z,
          maxHp: entity.healthModule ? entity.healthModule.getMaxHp(entity.properties) : 100,
          spawnEpoch: (dyingChar as any).spawnEpoch ?? 0,
        };
        this.pendingDeathRespawnEvents.set(eventId, {
          event,
          createdTick: this.currentTick,
          acks: new Set<string>(),
        });
        this.onDeathRespawn?.(dyingChar, event);
      };
    }
  }

  /**
   * Applies exactly one tick of held-item primary ability use (e.g. eating for consumables) for a character.
   */
  private applyItemUse(char: Character, isUsing: boolean, dt: number): void {
    if (!isUsing || (!char.heldObject && !char.grappledTarget && !char.telekineticTarget)) return;
    const heldObj = char.heldObject || char.grappledTarget || char.telekineticTarget;
    if (!heldObj) return;
    const prevRem = heldObj.consumableModule ? heldObj.consumableModule.getRemainingEnergy(heldObj.properties) : 0;
    if ((char as any)._serverEatSessionObjId !== heldObj.id) {
      (char as any)._serverEatSessionObjId = heldObj.id;
      (char as any)._serverEatSessionConsumedJ = 0;
    }
    let isDepleted = false;
    if (heldObj.hasOwnPrimaryItemAbility?.()) {
      const res = heldObj.usePrimaryItemAbility(dt, char, this.objects, this.arena);
      isDepleted = Boolean(res.isDepleted);
    } else if (char.consumeModule && char.consumeModule.canConsume(heldObj)) {
      const result = char.consumeModule.consume(dt, char, heldObj, this.objects, this.arena);
      isDepleted = Boolean(result.isDepleted);
    }
    const nextRem = heldObj.consumableModule ? heldObj.consumableModule.getRemainingEnergy(heldObj.properties) : 0;
    if (prevRem > nextRem) {
      (char as any)._serverEatSessionConsumedJ = Number((char as any)._serverEatSessionConsumedJ ?? 0) + (prevRem - nextRem);
    }
    if (isDepleted && !heldObj.consumableModule?.unlimited) {
      char.isUsingItem = false;
      (char as any)._serverEatingActive = false;
      (char as any)._serverEatSessionConsumedJ = 0;
      if (char.grappledTarget === heldObj) {
        char.releaseGrapple();
      }
      if (char.telekineticTarget === heldObj) {
        TelekinesisCapability.releaseTarget(char);
      }
      this.triggerObjectDeletion(heldObj.id);
    }
  }

  public settleClientConsumedObject(serverCharId: string, objectId: string): void {
    ServerObjectSync.settleClientConsumedObject(this, serverCharId, objectId);
  }

  /**
   * Advances the authoritative simulation by 1 fixed physics tick.
   * Deterministically applies player inputs, freebody updates, and collision resolution.
   */
  public step(dt: number = this.fixedDt): WorldSnapshot {
    this.currentTick++;

    // 1. Synchronize active entities on arena and ensure authoritative server entity tags
    this.arena.entities = [...this.allCharacters, ...this.objects];
    for (const c of this.allCharacters) {
      (c as any).isServerEntity = true;
      c.snapshotPrevPosition(this.arena.wallHeight);
    }
    for (const o of this.objects) {
      (o as any).isServerEntity = true;
      o.snapshotPrevPosition(this.arena.wallHeight);
    }

    // 2. Consume queued inputs per character
    const grabRequests: { char: Character; target: GameObject; pkt: PlayerInputPacket }[] = [];
    const sweptGrabSeekers: { char: Character; pkt: PlayerInputPacket; aimTarget: { x: number; y: number } | null }[] = [];
    const inputDrivenChars = new Set<Character>();

    const applyPacketCapabilities = (char: Character, p: any, isStarvedPkt: boolean = false) => {
      if (p.locomotionMode !== undefined && p.locomotionMode !== char.locomotionMode) {
        char.locomotionMode = p.locomotionMode;
      }
      if (p.isBraking !== undefined) {
        (char as any).isBraking = Boolean(p.isBraking);
      }
      if (p.rollSteerX !== undefined && p.rollSteerY !== undefined) {
        char.rollSteerDirection = { x: p.rollSteerX, y: p.rollSteerY };
      } else {
        char.rollSteerDirection = null;
      }
      if (char.flightModule && p.flightEnabled !== undefined) {
        char.flightModule.enabled = Boolean(p.flightEnabled);
      }
      if (p.isFlightAscendHeld !== undefined) {
        char.isFlightAscendHeld = Boolean(p.isFlightAscendHeld);
      }
      if (p.isFlightDescendHeld !== undefined) {
        char.isFlightDescendHeld = Boolean(p.isFlightDescendHeld);
      }
      if (p.hasFlightControlBlock !== undefined) {
        char.hasFlightControlBlock = Boolean(p.hasFlightControlBlock);
      }
      if (p.flightAltitudeMode !== undefined) {
        char.flightAltitudeMode = p.flightAltitudeMode;
      }
      if (p.flightCoastHeight !== undefined) {
        char.flightCoastHeight = p.flightCoastHeight;
      }
      if (p.tkElevationMode !== undefined) {
        char.tkElevationMode = p.tkElevationMode;
      }
      if (p.tkFloatHeight !== undefined) {
        char.tkFloatHeight = p.tkFloatHeight;
      }
      if (p.isTelekineticObjectControl !== undefined) {
        char.isTelekineticObjectControl = Boolean(p.isTelekineticObjectControl);
      }
      if (p.isTelekineticElevationControl !== undefined) {
        char.isTelekineticElevationControl = Boolean(p.isTelekineticElevationControl);
      }
      if (char.telekinesisModule) {
        if (p.tkIsGroundedHold !== undefined) {
          char.telekinesisModule.isGroundedHold = Boolean(p.tkIsGroundedHold);
        }
        if (p.tkIsMovementDisabled !== undefined) {
          char.telekinesisModule.isMovementDisabled = Boolean(p.tkIsMovementDisabled);
          if (char.telekinesisModule.isMovementDisabled) {
            char.telekinesisModule.targetHoldZ = null;
            char.isTelekineticElevationControl = false;
          }
        }
        if (p.tkTargetHoldZ !== undefined && !char.telekinesisModule.isMovementDisabled) {
          char.telekinesisModule.targetHoldZ = p.tkTargetHoldZ;
        }
      }
      const hasExplicitFrozenPos = p.tkFrozenX !== undefined && p.tkFrozenY !== undefined;
      if (hasExplicitFrozenPos) {
        char.telekineticFrozenPos = { x: p.tkFrozenX, y: p.tkFrozenY };
      } else if (!char.isTelekineticObjectControl && !char.isTelekineticElevationControl) {
        char.telekineticFrozenPos = null;
      } else if (!char.telekineticFrozenPos && char.telekineticTarget) {
        const tkMod = char.telekinesisModule;
        char.telekineticFrozenPos = {
          x: char.telekineticTarget.position.x - (tkMod?.appliedWaveOffsetX ?? 0),
          y: char.telekineticTarget.position.y - (tkMod?.appliedWaveOffsetY ?? 0),
        };
      }
      if ((char.isTelekineticObjectControl || char.isTelekineticElevationControl || hasExplicitFrozenPos) && char.telekineticFrozenPos) {
        char.telekineticAimPos = { x: char.telekineticFrozenPos.x, y: char.telekineticFrozenPos.y };
      } else if (!isStarvedPkt && p.aimX !== undefined && p.aimY !== undefined) {
        char.telekineticAimPos = { x: p.aimX, y: p.aimY };
      }
    };

    for (const [pId, char] of this.characters) {
      // Consume input from the server jitter buffer (Phase 5.2)
      const { packet: pkt, drainedPackets, isStarved } = this.jitterBuffer.consume(pId, this.currentTick);
      inputDrivenChars.add(char);

      // Fast-forward movement / aim from drained burst packets unless fresh client flight telemetry already supersedes them
      const hasFreshFlightTelemetryThisStep = Boolean(
        char.flightModule?.enabled &&
        (char as any)._freshClientFlightState &&
        ((char as any)._freshClientFlightState.tick === this.currentTick ||
          (char as any)._freshClientFlightState.tick === this.currentTick - 1)
      );
      for (const catchupPkt of drainedPackets) {
        if (char.isDying) continue;
        applyPacketCapabilities(char, catchupPkt);
        char.isMeleeRequested = false;
        if (hasFreshFlightTelemetryThisStep) {
          if (catchupPkt.facingAngle !== undefined) {
            char.facingAngle = catchupPkt.facingAngle;
          }
          continue;
        }
        if (char.vomitModule && char.vomitModule.enabled) {
          const activeCatchupBall = char.heldObject || char.grappledTarget;
          const holdingApproved = Boolean(
            activeCatchupBall &&
            activeCatchupBall.id.startsWith("vomit_glob_") &&
            activeCatchupBall.consumableModule
          );
          if (typeof (catchupPkt as any).vomitDepositRateWatts === "number") {
            char.vomitDepositRateWatts = Math.max(100, Math.min(20000, (catchupPkt as any).vomitDepositRateWatts));
          }
          if ((catchupPkt as any).vomitDepositTargetCapEnergy !== undefined) {
            const cap = (catchupPkt as any).vomitDepositTargetCapEnergy;
            char.vomitDepositTargetCapEnergy = typeof cap === "number" && cap > 0 ? cap : null;
          }
          char.isVomitDepositing = Boolean((catchupPkt as any).isVomitDepositing) && holdingApproved;
        } else {
          char.isVomitDepositing = false;
        }
        char.updateCharacter(
          dt,
          { x: catchupPkt.moveX, y: catchupPkt.moveY },
          catchupPkt.isAiming,
          catchupPkt.aimX !== undefined && catchupPkt.aimY !== undefined ? { x: catchupPkt.aimX, y: catchupPkt.aimY } : null,
          this.arena,
          catchupPkt.isJumpHeld,
          this.arena.entities,
          catchupPkt.isLockHeld
        );

        if (catchupPkt.facingAngle !== undefined) {
          char.facingAngle = catchupPkt.facingAngle;
        }
        if (char.heldObject) {
          const heldPos = char.calculateHeldObjectPosition(this.arena);
          char.heldObject.position.x = heldPos.x;
          char.heldObject.position.y = heldPos.y;
          char.heldObject.position.z = heldPos.z;
        }
        this.applyItemUse(char, Boolean((catchupPkt as any).isUsingItem), dt);
      }

      if (pkt && char.isDying) {
        (char as any)._serverEatingActive = false;
        (char as any)._serverVomitDepositActive = false;
        char.isUsingItem = false;
        char.isVomitDepositing = false;
        char.updateCharacter(dt, { x: 0, y: 0 }, false, null, this.arena, false, this.arena.entities, false);
        continue;
      }

      if (pkt) {
        applyPacketCapabilities(char, pkt, isStarved);
        const nowEatCheckMs = performance.now();
        if (!isStarved) {
          (char as any)._eatStarvedTicks = 0;
          if ((pkt as any).isUsingItem !== undefined) {
            if (nowEatCheckMs - ((char as any)._lastPriorityEatMs ?? 0) > 150) {
              char.isUsingItem = Boolean((pkt as any).isUsingItem);
              (char as any)._serverEatingActive = char.isUsingItem;
            }
          } else if ((!char.heldObject && !char.grappledTarget && !char.telekineticTarget) || !char.canConsumeHeldObject()) {
            char.isUsingItem = false;
            (char as any)._serverEatingActive = false;
          }
        } else {
          // Starved jitter-buffer tick: keep assuming the player is still eating until they stop (mirrors laser)
          if ((char as any)._serverEatingActive && char.canConsumeHeldObject()) {
            const eatStarved = ((char as any)._eatStarvedTicks ?? 0) + 1;
            (char as any)._eatStarvedTicks = eatStarved;
            if (eatStarved <= 120) {
              char.isUsingItem = true;
            } else {
              (char as any)._serverEatingActive = false;
              char.isUsingItem = false;
            }
          } else {
            (char as any)._serverEatingActive = false;
            char.isUsingItem = false;
          }
        }
        if (char.isSprinting !== pkt.isSprinting) {
          char.setSprinting(pkt.isSprinting);
        }

        const aimTarget = pkt.aimX !== undefined && pkt.aimY !== undefined ? { x: pkt.aimX, y: pkt.aimY } : null;

        // Process dedicated Drop (Q / Y) across all grab modes
        if (pkt.isDrop) {
          (char as any)._serverEatingActive = false;
          (char as any)._serverVomitDepositActive = false;
          char.isUsingItem = false;
          char.isVomitDepositing = false;
          const nowDropMs = performance.now();
          const recentlyHandedByReliable =
            nowDropMs - ((char as any)._lastServerDropTime ?? 0) < 300 ||
            nowDropMs - ((char as any)._lastServerPickupTime ?? 0) < 300;
          if (!recentlyHandedByReliable) {
            if (char.heldObject && char.pickupModule) {
              char.pickupModule.drop(char);
            } else if (char.grappledTarget) {
              GrappleCapability.releaseGrapple(char);
            } else if (char.telekineticTarget) {
              TelekinesisCapability.releaseTarget(char);
            }
          }
        }

        // Process dedicated Throw (RT / RB / Left Click) for held objects or telekinetic fling
        if (pkt.isThrow && !char.heldObject && char.telekineticTarget) {
          (char as any)._serverEatingActive = false;
          (char as any)._serverVomitDepositActive = false;
          char.isUsingItem = false;
          char.isVomitDepositing = false;
          const aimX = aimTarget ? aimTarget.x : (char.position.x + Math.cos(char.facingAngle) * 5);
          const aimY = aimTarget ? aimTarget.y : (char.position.y + Math.sin(char.facingAngle) * 5);
          const launchVel = (pkt as any).launchVx !== undefined ? {
            vx: (pkt as any).launchVx,
            vy: (pkt as any).launchVy,
            vz: (pkt as any).launchVz ?? 0,
          } : undefined;
          const flung = TelekinesisCapability.flingTarget(char, { x: aimX, y: aimY }, this.arena, 1.0, launchVel);
          if (flung) {
            (char as any)._lastServerThrowTime = performance.now();
            (char as any)._pendingThrowUntilMs = 0;
          }
        } else if (pkt.isThrow && char.heldObject && char.throwModule) {
          (char as any)._serverEatingActive = false;
          (char as any)._serverVomitDepositActive = false;
          char.isUsingItem = false;
          char.isVomitDepositing = false;
          const aimX = aimTarget ? aimTarget.x : (pkt.aimX !== undefined ? pkt.aimX : (char.position.x + Math.cos(char.facingAngle) * 3));
          const aimY = aimTarget ? aimTarget.y : (pkt.aimY !== undefined ? pkt.aimY : (char.position.y + Math.sin(char.facingAngle) * 3));
          const launchVel = (pkt as any).launchVx !== undefined ? {
            vx: (pkt as any).launchVx,
            vy: (pkt as any).launchVy,
            vz: (pkt as any).launchVz ?? 0
          } : undefined;
          const launchPos = (pkt as any).launchStartX !== undefined ? {
            x: (pkt as any).launchStartX,
            y: (pkt as any).launchStartY,
            z: (pkt as any).launchStartZ ?? 0
          } : undefined;
          const savedMaxPower = char.throwModule.maxPowerProp.literalValue;
          let bumpedMaxPower = false;
          let usedRttStaminaTopUp = false;
          const throwConsumesEnergy = Boolean(char.throwModule.consumesEnergy && char.energyPool && char.energyPool.enabled && !char.energyPool.infiniteEnergy);
          let thrown: GameObject | null = null;
          if (!throwConsumesEnergy || !(char.energyPool!.isExhausted || char.energyPool!.getCurrentStamina(char.properties) <= 0.5)) {
            if (char.energyPool && launchVel) {
              const pool = char.energyPool;
              const heldMass = char.heldObject.hasMass ? Math.max(0.1, char.heldObject.mass) : 1.0;
              const launchSpeed = Math.hypot(launchVel.vx, launchVel.vy, launchVel.vz);
              const poolEfficiency = Math.max(0.01, pool.getMuscleEfficiency(char.properties));
              const actualCost = (0.5 * heldMass * launchSpeed * launchSpeed) / poolEfficiency;
              const curStam = pool.getCurrentStamina(char.properties);
              if (
                !pool.isExhausted &&
                !pool.infiniteEnergy &&
                curStam < actualCost &&
                curStam >= actualCost * 0.85 &&
                actualCost - curStam <= 60
              ) {
                pool.currentStaminaProp.set(
                  Math.min(pool.getMaxStamina(char.properties), actualCost),
                  char.properties
                );
                usedRttStaminaTopUp = true;
              }
              if (char.throwModule.maxPowerProp.get(char.properties) < actualCost) {
                char.throwModule.maxPowerProp.set(actualCost, char.properties);
                bumpedMaxPower = true;
              }
            }
            try {
              thrown = char.throwModule.throwHeldObject(
                char,
                aimX,
                aimY,
                this.arena,
                undefined,
                undefined,
                pkt.isLockHeld,
                launchVel,
                launchPos
              );
            } finally {
              if (bumpedMaxPower && char.throwModule) {
                char.throwModule.maxPowerProp.literalValue = savedMaxPower;
              }
            }
          }
          if (thrown) {
            if (
              throwConsumesEnergy &&
              char.energyPool &&
              (usedRttStaminaTopUp || char.energyPool.getCurrentStamina(char.properties) <= 5.0)
            ) {
              char.energyPool.setCurrentStamina(0, char.properties);
            }
            thrown.applyKnockbackWindow(2500);
            thrown.isInFlight = true;
            thrown.wakeUp();
            (char as any)._lastServerThrowTime = performance.now();
            (char as any)._pendingThrowUntilMs = 0;
          }
        }

        const hasAnyGrabCapability = Boolean(
          char.pickupModule?.enabled || char.grappleModule?.enabled || char.telekinesisModule?.enabled
        );
        const resolveUnifiedTarget = (others: GameObject[], explicitId?: string | null): GameObject | null => {
          if (explicitId) {
            const explicitTarget = others.find(
              (o) =>
                o.id === explicitId ||
                (o instanceof Character && (o.playerId === explicitId || (o as any).serverCharId === explicitId))
            );
            if (
              explicitTarget &&
              (!explicitTarget.isHeld || explicitTarget.heldBy === char) &&
              (!(explicitTarget as any).grappledBy || (explicitTarget as any).grappledBy === char) &&
              (!(explicitTarget as any).telekinesedBy || (explicitTarget as any).telekinesedBy === char)
            ) {
              const basePickupR = char.pickupModule?.enabled && char.pickupModule.isWithinRelativeVelocity(char, explicitTarget)
                ? char.pickupModule.pickupReachProp.get(char.properties)
                : 0;
              const baseGrappleR = char.grappleModule?.enabled && char.grappleModule.isWithinRelativeVelocity(char, explicitTarget)
                ? char.grappleModule.getGrappleReach(char.properties)
                : 0;
              const tkR = char.telekinesisModule?.enabled ? char.telekinesisModule.getTelekinesisReach(char.properties) : 0;
              const maxReach = Math.max(basePickupR, baseGrappleR, tkR) * 1.4;
              const dist3D = GrabIntentArbiter.computeSweptGrabApproach(char, explicitTarget, this.arena.wallHeight).minDist3D;
              if (maxReach > 0 && dist3D <= maxReach) {
                return explicitTarget;
              }
            }
            return null;
          }
          const grabAimX = aimTarget ? aimTarget.x : char.position.x + Math.cos(char.facingAngle);
          const grabAimY = aimTarget ? aimTarget.y : char.position.y + Math.sin(char.facingAngle);
          return GrabIntentArbiter.findTarget(
            char,
            grabAimX,
            grabAimY,
            others,
            this.arena.wallHeight
          );
        };

        // Collect explicit grab requests for authoritative arbitration
        if (
          pkt.isGrabHeld &&
          !char.heldObject &&
          !char.grappledTarget &&
          !char.telekineticTarget &&
          hasAnyGrabCapability
        ) {
          const others = [...this.allCharacters.filter((c) => c !== char), ...this.objects];
          const target = pkt.grabTargetObjectId === null ? null : resolveUnifiedTarget(others, pkt.grabTargetObjectId);
          if (
            target &&
            !char.isDying &&
            (!target.isHeld || target.heldBy === char) &&
            (!(target as any).grappledBy || (target as any).grappledBy === char) &&
            (!(target as any).telekinesedBy || (target as any).telekinesedBy === char)
          ) {
            grabRequests.push({ char, target, pkt });
          } else if (!char.isDying) {
            sweptGrabSeekers.push({ char, pkt, aimTarget });
          }
        }

        // Process Swap Item (drop held object, then arbitrate grab excluding dropped object)
        if ((pkt as any).isSwap && hasAnyGrabCapability) {
          (char as any)._serverEatingActive = false;
          (char as any)._serverVomitDepositActive = false;
          char.isUsingItem = false;
          char.isVomitDepositing = false;
          const nowSwapMs = performance.now();
          const activeHeld = char.heldObject || char.grappledTarget || char.telekineticTarget;
          const alreadyHoldingSwapTarget = Boolean(
            activeHeld &&
            pkt.grabTargetObjectId &&
            (activeHeld.id === pkt.grabTargetObjectId ||
              (activeHeld as any).playerId === pkt.grabTargetObjectId ||
              (activeHeld as any).serverCharId === pkt.grabTargetObjectId)
          );
          const recentlyHandledByReliable =
            nowSwapMs - ((char as any)._lastServerDropTime ?? 0) < 300 ||
            nowSwapMs - ((char as any)._lastServerPickupTime ?? 0) < 300;
          if (!recentlyHandledByReliable && !alreadyHoldingSwapTarget) {
            const dropped = activeHeld;
            if (char.heldObject && char.pickupModule) {
              char.pickupModule.drop(char);
            } else if (char.grappledTarget) {
              GrappleCapability.releaseGrapple(char);
            } else if (char.telekineticTarget) {
              TelekinesisCapability.releaseTarget(char);
            }
            const others = [...this.allCharacters.filter((c) => c !== char), ...this.objects].filter((o) => o !== dropped);
            const target =
              pkt.grabTargetObjectId && pkt.grabTargetObjectId === dropped?.id
                ? null
                : resolveUnifiedTarget(others, pkt.grabTargetObjectId);
            if (
              target &&
              !char.isDying &&
              (!target.isHeld || target.heldBy === char) &&
              (!(target as any).grappledBy || (target as any).grappledBy === char) &&
              (!(target as any).telekinesedBy || (target as any).telekinesedBy === char)
            ) {
              grabRequests.push({ char, target, pkt });
            }
          }
        }

        // Laser inputs
        if (char.laserModule) {
          char.isLaserAiming = Boolean((pkt as any).isLaserAiming);
          char.isLaserFiring = Boolean((pkt as any).isLaserFiring);
          (char as any).laserStarvedTicks = 0;
          if ((pkt as any).laserAimX !== undefined && (pkt as any).laserAimY !== undefined) {
            char.laserAimTarget = { x: (pkt as any).laserAimX, y: (pkt as any).laserAimY };
          }
          char.laserAimDir = (pkt as any).laserAimDirX !== undefined && (pkt as any).laserAimDirY !== undefined
            ? { x: (pkt as any).laserAimDirX, y: (pkt as any).laserAimDirY }
            : null;
          char.laserPowerFraction = typeof (pkt as any).laserPowerFraction === "number"
            ? (pkt as any).laserPowerFraction
            : 1.0;
          char.laserCandidateEntities = [...this.allCharacters.filter((c) => c !== char), ...this.objects];
        }

        // Melee inputs
        if (char.meleeModule) {
          const recentlyPunchedByReliable =
            performance.now() - ((char as any)._lastServerPunchTime ?? 0) < 350;
          char.isMeleeRequested = Boolean((pkt as any).isMeleeRequested) && !recentlyPunchedByReliable;
          char.meleeAimDir = (pkt as any).meleeAimDirX !== undefined && (pkt as any).meleeAimDirY !== undefined
            ? { x: (pkt as any).meleeAimDirX, y: (pkt as any).meleeAimDirY }
            : ((pkt as any).meleeAimX !== undefined
              ? { x: (pkt as any).meleeAimX - char.position.x, y: (pkt as any).meleeAimY - char.position.y }
              : null);
          char.meleeCandidateEntities = [...this.allCharacters.filter((c) => c !== char), ...this.objects];
        }

        // Telepunch inputs
        if (char.telepunchModule) {
          char.telepunchBulletManager = this.bulletManager;
          const recentlyTelepunchedByReliable =
            performance.now() - ((char as any)._lastServerTelepunchTime ?? 0) < 350;
          char.isTelepunchRequested =
            Boolean((pkt as any).isTelepunchRequested) &&
            !recentlyTelepunchedByReliable &&
            !char.telepunchModule.isBlockedByHeldItem(char);
          char.telepunchAimDir = (pkt as any).telepunchAimDirX !== undefined && (pkt as any).telepunchAimDirY !== undefined
            ? { x: (pkt as any).telepunchAimDirX, y: (pkt as any).telepunchAimDirY }
            : null;
        }

        // Ground Slam inputs (deduplicated with reliable slam action)
        if (char.slamModule) {
          const recentlySlammedByReliable =
            performance.now() - ((char as any)._lastServerSlamTime ?? 0) < 300;
          char.isSlamHeld = Boolean((pkt as any).isSlamHeld) && !recentlySlammedByReliable;
          if (!char.meleeModule) {
            char.meleeCandidateEntities = [...this.allCharacters.filter((c) => c !== char), ...this.objects];
          }
          char.onSlamExecuted = () => {
            (char as any)._lastServerSlamTime = performance.now();
          };
        } else {
          char.isSlamHeld = false;
          char.isSlamArmed = false;
        }

        // Continuous Barf Ball deposit: only grow an already-approved authoritative barf ball
        // (initial creation is validated via reliable `vomit_deposit` action so IDs match 1-to-1)
        if (char.vomitModule && char.vomitModule.enabled) {
          const activeVomitBall = char.heldObject || char.grappledTarget;
          const holdingApprovedBarfBall = Boolean(
            activeVomitBall &&
            activeVomitBall.id.startsWith("vomit_glob_") &&
            activeVomitBall.consumableModule
          );
          if (!isStarved) {
            if (typeof (pkt as any).vomitDepositRateWatts === "number") {
              char.vomitDepositRateWatts = Math.max(100, Math.min(20000, (pkt as any).vomitDepositRateWatts));
            }
            if ((pkt as any).vomitDepositTargetCapEnergy !== undefined) {
              const cap = (pkt as any).vomitDepositTargetCapEnergy;
              char.vomitDepositTargetCapEnergy = typeof cap === "number" && cap > 0 ? cap : null;
            }
            (char as any)._vomitDepositStarvedTicks = 0;
            if (nowEatCheckMs - ((char as any)._lastPriorityVomitDepositMs ?? 0) > 150) {
              (char as any)._serverVomitDepositActive = Boolean((pkt as any).isVomitDepositing) && holdingApprovedBarfBall;
            }
            char.isVomitDepositing = Boolean((char as any)._serverVomitDepositActive) && holdingApprovedBarfBall;
          } else {
            if ((char as any)._serverVomitDepositActive && holdingApprovedBarfBall) {
              const depStarved = ((char as any)._vomitDepositStarvedTicks ?? 0) + 1;
              (char as any)._vomitDepositStarvedTicks = depStarved;
              if (depStarved <= 60) {
                char.isVomitDepositing = true;
              } else {
                (char as any)._serverVomitDepositActive = false;
                char.isVomitDepositing = false;
              }
            } else {
              (char as any)._serverVomitDepositActive = false;
              char.isVomitDepositing = false;
            }
          }
        } else {
          (char as any)._serverVomitDepositActive = false;
          char.isVomitDepositing = false;
        }

        let moveX = pkt.moveX;
        let moveY = pkt.moveY;
        let jumpHeld = pkt.isJumpHeld;
        if (!isStarved) {
          (char as any)._lastMoveInput = {
            moveX: pkt.moveX,
            moveY: pkt.moveY,
            isJumpHeld: pkt.isJumpHeld,
            isFlightAscendHeld: char.isFlightAscendHeld,
            isFlightDescendHeld: char.isFlightDescendHeld,
            starvedTicks: 0,
          };
        } else {
          const lastMove = (char as any)._lastMoveInput;
          const isFlyingMove = Boolean(
            char.flightModule?.enabled &&
            (char.flightModule.isActivelyFlying || char.position.z > (char.supportingSurfaceHeight ?? 0) + 0.05)
          );
          const isTetheredMove = Boolean(
            (char as any).grappledBy ||
            (char as any).telekinesedBy ||
            char.grappledTarget instanceof Character ||
            char.telekineticTarget instanceof Character
          );
          const maxStarvedGrace = isFlyingMove ? 6 : (isTetheredMove ? 4 : 0);
          if (maxStarvedGrace > 0 && lastMove && lastMove.starvedTicks < maxStarvedGrace) {
            lastMove.starvedTicks++;
            char.isFlightAscendHeld = lastMove.isFlightAscendHeld;
            char.isFlightDescendHeld = lastMove.isFlightDescendHeld;
            moveX = lastMove.moveX;
            moveY = lastMove.moveY;
            jumpHeld = lastMove.isJumpHeld;
          }
        }

        // Integrate character movement & climbing
        char.updateCharacter(
          dt,
          { x: moveX, y: moveY },
          pkt.isAiming,
          aimTarget,
          this.arena,
          jumpHeld,
          this.arena.entities,
          pkt.isLockHeld,
          (pkt as any).lockedAimPos ?? null
        );

        // Apply matching chronological client telemetry AFTER updateCharacter for this exact consumed tick
        // so server never double-steps ahead or rewinds backwards on network packet clumps.
        if (!isStarved && typeof pkt.tick === "number" && pkt.tick > 0) {
          this.consumeQueuedCharacterTelemetry(pId, pkt.tick);
        }

        // Explicitly enforce facing angle sent by client packet (or locked target if active)
        if ((pkt as any).lockedAimPos) {
          const lPos = (pkt as any).lockedAimPos;
          const dx = lPos.x - char.position.x;
          const dy = lPos.y - char.position.y;
          if (Math.hypot(dx, dy) > 0.05) {
            char.facingAngle = Math.atan2(dy, dx);
          }
        } else if (pkt.facingAngle !== undefined) {
          char.facingAngle = pkt.facingAngle;
        }
        if (char.heldObject) {
          const heldPos = char.calculateHeldObjectPosition(this.arena);
          char.heldObject.position.x = heldPos.x;
          char.heldObject.position.y = heldPos.y;
          char.heldObject.position.z = heldPos.z;
        }
        this.applyItemUse(char, char.isUsingItem, dt);
      } else {
        // Neutral step for character without input packet this tick
        if ((!char.heldObject && !char.grappledTarget && !char.telekineticTarget) || !char.canConsumeHeldObject()) {
          char.isUsingItem = false;
          (char as any)._serverEatingActive = false;
        } else if ((char as any)._serverEatingActive) {
          const eatStarved = ((char as any)._eatStarvedTicks ?? 0) + 1;
          (char as any)._eatStarvedTicks = eatStarved;
          if (eatStarved <= 120) {
            char.isUsingItem = true;
          } else {
            (char as any)._serverEatingActive = false;
            char.isUsingItem = false;
          }
        }
        const activeVomitBall = char.heldObject || char.grappledTarget;
        const holdingApprovedBarfBall = Boolean(
          char.vomitModule?.enabled &&
          activeVomitBall &&
          activeVomitBall.id.startsWith("vomit_glob_") &&
          activeVomitBall.consumableModule
        );
        if ((char as any)._serverVomitDepositActive && holdingApprovedBarfBall) {
          const depStarved = ((char as any)._vomitDepositStarvedTicks ?? 0) + 1;
          (char as any)._vomitDepositStarvedTicks = depStarved;
          if (depStarved <= 60) {
            char.isVomitDepositing = true;
          } else {
            (char as any)._serverVomitDepositActive = false;
            char.isVomitDepositing = false;
          }
        } else {
          (char as any)._serverVomitDepositActive = false;
          char.isVomitDepositing = false;
        }
        if (char.laserModule) {
          const starved = ((char as any).laserStarvedTicks ?? 0) + 1;
          (char as any).laserStarvedTicks = starved;
          if (starved > 8 || !char.isLaserFiring) {
            char.isLaserAiming = false;
            char.isLaserFiring = false;
            char.laserAimTarget = null;
            char.laserAimDir = null;
          }
        }
        if (char.meleeModule) {
          char.isMeleeRequested = false;
          char.meleeAimDir = null;
        }
        const lastMove = (char as any)._lastMoveInput;
        const isFlyingMove = Boolean(
          char.flightModule?.enabled &&
          (char.flightModule.isActivelyFlying || char.position.z > (char.supportingSurfaceHeight ?? 0) + 0.05)
        );
        const isTetheredMove = Boolean(
          (char as any).grappledBy ||
          (char as any).telekinesedBy ||
          char.grappledTarget instanceof Character ||
          char.telekineticTarget instanceof Character
        );
        const maxStarvedGrace = isFlyingMove ? 6 : (isTetheredMove ? 4 : 0);
        if (maxStarvedGrace > 0 && lastMove && lastMove.starvedTicks < maxStarvedGrace) {
          lastMove.starvedTicks++;
          char.isFlightAscendHeld = lastMove.isFlightAscendHeld;
          char.isFlightDescendHeld = lastMove.isFlightDescendHeld;
          char.updateCharacter(
            dt,
            { x: lastMove.moveX, y: lastMove.moveY },
            false,
            null,
            this.arena,
            lastMove.isJumpHeld,
            this.arena.entities,
            false
          );
        } else {
          char.updateCharacter(dt, { x: 0, y: 0 }, false, null, this.arena, false, this.arena.entities, false);
        }
        if (char.isUsingItem && (char as any)._serverEatingActive) {
          this.applyItemUse(char, true, dt);
        }
      }

      // Anchor fresh client flight telemetry after server energy/ability integration so server
      // never double-steps or introduces sawtooth jitter relative to the flying client's motion.
      // Never overwrite position/velocity during an active collision push window (< 400ms).
      const freshFlight = (char as any)._freshClientFlightState;
      (char as any)._freshClientFlightState = null;
      const nowFlightMs = performance.now();
      const hasRecentFlightCollision =
        char.lastCollisionTime > 0 && nowFlightMs - char.lastCollisionTime < 400;
      if (
        freshFlight &&
        (freshFlight.tick === this.currentTick || freshFlight.tick === this.currentTick - 1) &&
        char.flightModule?.enabled &&
        (char.flightModule.isActivelyFlying || freshFlight.z > (freshFlight.surfaceZ ?? 0) + 0.03) &&
        !char.isUnderKnockback &&
        !hasRecentFlightCollision &&
        !char.isHeld &&
        !char.isInFlight &&
        !(char as any).grappledBy &&
        !(char as any).telekinesedBy &&
        !(char.grappledTarget instanceof Character) &&
        !(char.telekineticTarget instanceof Character) &&
        !char.isDying &&
        !(char as any).isAwaitingRespawn
      ) {
        char.position.x = freshFlight.x;
        char.position.y = freshFlight.y;
        char.position.z = freshFlight.z;
        char.velocity.x = freshFlight.vx;
        char.velocity.y = freshFlight.vy;
        if (char.hasVerticalVelocity) {
          char.verticalVelocity = freshFlight.vz;
        }
        if (freshFlight.waveOffsetZ !== undefined) {
          char.flightModule.appliedWaveOffsetZ = freshFlight.waveOffsetZ;
        }
        if (freshFlight.waveVz !== undefined) {
          char.flightModule.appliedWaveVz = freshFlight.waveVz;
        }
        if (freshFlight.surfaceZ !== undefined) {
          char.supportingSurfaceHeight = freshFlight.surfaceZ;
        }
      }
    }

    // Ensure every character has its death respawn hook before any damage sources resolve
    for (const char of this.allCharacters) {
      this.ensureDeathRespawnHook(char);
      if (char.isDying || (char as any).isAwaitingCharacterSelect) continue;
      if (char.heldObject && char.heldObject instanceof Character) {
        if (char.heldObject.isDying || (char.heldObject as any).isAwaitingCharacterSelect) {
          char.heldObject.isHeld = false;
          char.heldObject.heldBy = null;
          char.heldObject = null;
          continue;
        }
        const relPos = char.calculateHeldObjectPosition(this.arena);
        char.heldObject.position.x = relPos.x;
        char.heldObject.position.y = relPos.y;
        char.heldObject.position.z = relPos.z;
        char.heldObject.velocity.x = char.velocity.x;
        char.heldObject.velocity.y = char.velocity.y;
        if (char.heldObject.hasVerticalVelocity) char.heldObject.verticalVelocity = 0;
      }
    }

    // 3. Resolve Contested Grabs authoritatively
    if (grabRequests.length > 0) {
      this.arbitrateContestedGrabs(grabRequests);
    }

    // 4. Update all freebody objects & character-level gun cooldowns (object guns are updated inside bulletManager.update)
    for (const c of this.allCharacters) {
      if (c.isDying || (c as any).isAwaitingCharacterSelect) continue;
      c.gunModule?.update(dt, Boolean(c.isUsingItem));
    }
    for (const obj of this.objects) {
      if (obj.isHeld && obj.heldBy && obj.heldBy instanceof Character) {
        if (obj.heldBy.isDying || (obj.heldBy as any).isAwaitingCharacterSelect) {
          obj.isHeld = false;
          obj.heldBy = null;
        } else {
          const relPos = obj.heldBy.calculateHeldObjectPosition(this.arena);
          obj.position.x = relPos.x;
          obj.position.y = relPos.y;
          obj.position.z = relPos.z;
          obj.velocity.x = obj.heldBy.velocity.x;
          obj.velocity.y = obj.heldBy.velocity.y;
          obj.verticalVelocity = 0;
          continue;
        }
      }
      obj.updatePosition(dt, this.arena);
      if (obj.healthModule && obj.healthModule.enabled && !obj.isCharacter) {
        obj.healthModule.update(dt, obj as any, this.arena);
      }
    }

    const activeCharacters = this.allCharacters.filter(
      (c) => !c.isDying && !(c as any).isAwaitingCharacterSelect
    );

    // 4a. Step authoritative bullets (cooldown, ray-swept damage & knockback)
    this.bulletManager.update(dt, this.arena, activeCharacters, this.objects);

    // 4a-bis. Pre-collision continuous swept grab interception for fast-moving objects
    if (sweptGrabSeekers.length > 0) {
      const sweptGrabRequests: { char: Character; target: GameObject; pkt: PlayerInputPacket }[] = [];
      for (const seeker of sweptGrabSeekers) {
        const c = seeker.char;
        if (c.isDying || (c as any).isAwaitingCharacterSelect) continue;
        if (c.heldObject || c.grappledTarget || c.telekineticTarget) continue;
        const others = [...activeCharacters.filter((other) => other !== c), ...this.objects];
        const grabAimX = seeker.aimTarget ? seeker.aimTarget.x : c.position.x + Math.cos(c.facingAngle);
        const grabAimY = seeker.aimTarget ? seeker.aimTarget.y : c.position.y + Math.sin(c.facingAngle);
        const target = GrabIntentArbiter.findTarget(
          c,
          grabAimX,
          grabAimY,
          others,
          this.arena.wallHeight
        );
        if (
          target &&
          (!target.isHeld || target.heldBy === c) &&
          (!(target as any).grappledBy || (target as any).grappledBy === c) &&
          (!(target as any).telekinesedBy || (target as any).telekinesedBy === c)
        ) {
          sweptGrabRequests.push({ char: c, target, pkt: seeker.pkt });
        }
      }
      if (sweptGrabRequests.length > 0) {
        this.arbitrateContestedGrabs(sweptGrabRequests);
      }
    }

    // 4b. Consumption for non-player characters
    for (const char of activeCharacters) {
      if (!inputDrivenChars.has(char)) {
        this.applyItemUse(char, char.isUsingItem, dt);
      }
    }

    // 4c. Process Damage Aura emitters across all entities
    const allEntities = [...activeCharacters, ...this.objects];
    for (const ent of allEntities) {
      if ((ent as any).isDying || (ent as any).isAwaitingCharacterSelect) continue;
      if (ent.damageAuraModule && ent.damageAuraModule.enabled) {
        ent.damageAuraModule.update(dt, ent, this.arena);
      }
    }

    // 4d. Update background scene spawners (periodic item dispensing on authoritative server)
    this.sceneSpawnerManager.update(dt, this.arena, this.objects);

    // 4e. Ensure death respawns hook setup for characters
    for (const char of this.allCharacters) {
      this.ensureDeathRespawnHook(char);
    }

    // 5. Deterministic collision resolution across all active entities
    const activeForCollisions = this.allCharacters.filter(
      (c) => !c.isDying && !(c as any).isAwaitingCharacterSelect
    );
    CollisionResolver.resolveEntityCollisions(
      [...activeForCollisions, ...this.objects],
      this.arena,
      dt,
      null,
      this.collisionMode
    );

    // 5b. Resolve any lethal damage dealt after updateCharacter (bullets, damage aura, entity/wall impacts) on the exact same tick
    for (const char of this.allCharacters) {
      if (
        !char.isDying &&
        char.healthModule &&
        char.healthModule.enabled &&
        char.healthModule.getCurrentHp(char.properties) <= 0.0001
      ) {
        this.ensureDeathRespawnHook(char);
        char.dieAndRespawn(this.arena);
      }
    }

    // 6. Update physical islands of influence & sleeping bodies
    this.islandManager.updateIslands(this.allCharacters, this.objects, this.currentTick, this.arena);

    // 6b. Sync authoritative grapple connect/disconnect priority transitions
    this.syncGrappleTransitions();

    // 6c. Phase 6.1: Periodic Server Buffer Depth Measurement & Clock Sync Evaluation
    if (this.currentTick % this.clockSyncCheckInterval === 0) {
      this.evaluateClockSync();
    }

    // 7. Capture authoritative world snapshot
    return SnapshotManager.capture(this.currentTick, this.allCharacters, this.objects, false);
  }

  public getAuthoritativeWorldSnapshot(forceKeyframe: boolean = false): AuthoritativeWorldSnapshot {
    return ServerTelemetryBroadcaster.createAuthoritativeWorldSnapshot(this, forceKeyframe);
  }

  public getGhostSnapshot(rttMs: number = 0, forPlayerId?: string): GhostSnapshot {
    const visibilityFilter = forPlayerId
      ? this.visibilityManager.evaluateForRecipient(
        forPlayerId,
        this.currentTick,
        this.allCharacters,
        this.objects,
        this.arena,
        this.sightSettings
      )
      : undefined;
    return ServerTelemetryBroadcaster.createGhostSnapshot(
      this.currentTick,
      this.allCharacters,
      this.characters,
      this.objects,
      this.arena,
      this.latestClockSync,
      this.getRecentAckedActionIds(),
      this.getActiveContestedEvents(),
      rttMs,
      forPlayerId,
      this.getActiveDeathRespawnEvents(),
      this.getActiveObjectDeletionEvents(),
      this.prefabManager,
      this.getActiveBulletShotEvents(),
      this.getActiveGrappleEvents(forPlayerId),
      this.getLeaderboard(10, forPlayerId),
      visibilityFilter
    );
  }
}
