if (typeof process !== "undefined" && process.env) {
  process.env.WS_NO_BUFFER_UTIL = "1";
  process.env.WS_NO_UTF_8_VALIDATE = "1";
}
import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage, Server } from "node:http";
import fs from "node:fs";
import path from "node:path";
import { ServerGameSimulation } from "./ServerGameSimulation.js";
import { Character } from "../character/Character.js";
import { HealthModule } from "../character/HealthModule.js";
import { GameObject } from "../engine/GameObject.js";
import { PLAYER_COLORS } from "../engine/PlayerManager.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "../engine/PlayerNamePolicy.js";
import type { PlayerInputPacket, ReliableActionCommand } from "../engine/physics/StateHistoryBuffer.js";
import { WorldConfig, applyCharacterConfig, serializeCharacter } from "../config/WorldConfig.js";
import { GrabIntentArbiter } from "../character/capabilities/GrabIntentArbiter.js";
import { TelekinesisCapability } from "../character/capabilities/TelekinesisCapability.js";
import { EnergyGrowthCapability } from "../character/capabilities/EnergyGrowthCapability.js";
import { VomitCapability } from "../character/capabilities/VomitCapability.js";
import { ServerTelemetryBroadcaster } from "./ServerTelemetryBroadcaster.js";
import type { CharacterPresenceEvent, DeathRespawnEvent } from "../network/RelayClient.js";
import initialWorldConfig from "../config/worldConfig.json";
import { DEFAULT_MAP_ID, getMapDefinition, isValidMapId } from "../engine/maps/MapRegistry.js";
import { ServerWorldInitializer } from "./sync/ServerWorldInitializer.js";
import { SnapshotDeltaEncoder, WS_PER_MESSAGE_DEFLATE_OPTIONS } from "../network/SnapshotDeltaCodec.js";

export type ConnectionQuality = "good" | "poor" | "critical";

export interface ConnectionHealthConfig {
  warnPingMs: number;
  kickPingMs: number;
  warnSilenceMs: number;
  kickSilenceMs: number;
  warnBackpressureBytes: number;
  kickBackpressureBytes: number;
  kickGraceMs: number;
  snapshotBackpressureLimitBytes: number;
  mobileSnapshotBackpressureLimitBytes: number;
}

export interface ClientCharacterEntry {
  localPlayerId: string;
  serverCharId: string;
  playerNumber: number;
  color: string;
  name: string;
  prefabId?: string;
  isDefaultPlaceholder?: boolean;
  spawnPos?: { x: number; y: number; z: number };
  spawnEpoch?: number;
}

export interface ConnectedRoomClient {
  id: string;
  connectedOrder: number;
  ws: WebSocket;
  characters: Map<string, ClientCharacterEntry>;
  lastPingMs: number;
  smoothedPingMs: number;
  lastSeen: number;
  hasReceivedKeyboardInput?: boolean;
  connectionQuality: ConnectionQuality;
  criticalSinceMs: number | null;
  lastQualityNotifyMs: number;
  pendingServerPingId: number | null;
  pendingServerPingSentAt: number | null;
  snapshotSkipCount: number;
  isMobile?: boolean;
  snapshotTickCounter?: number;
  lastLeaderboardSig?: string;
  lastLeaderboardSentTick?: number;
  pendingServerPings?: Map<number, number>;
  lastProtocolPingSentAt?: number | null;
  deltaEncoder?: SnapshotDeltaEncoder;
}

/**
 * UniversalRoomManager
 *
 * Dedicated, authoritative 60Hz WebSocket server on path '/ws'.
 * Completely separate from the local boomerang relay client.
 * Runs an independent ServerGameSimulation for real online multiplayer.
 */
export class UniversalRoomManager {
  private static instance: UniversalRoomManager | null = null;

  public simulation: ServerGameSimulation;
  public clients: Map<string, ConnectedRoomClient> = new Map();
  public isRunning = false;
  public currentWorldConfig: WorldConfig | null = null;
  public connectionHealthConfig: ConnectionHealthConfig = {
    warnPingMs: 350,
    kickPingMs: 1500,
    warnSilenceMs: 3500,
    kickSilenceMs: 12000,
    warnBackpressureBytes: 128 * 1024,
    kickBackpressureBytes: 1024 * 1024,
    kickGraceMs: 12000,
    snapshotBackpressureLimitBytes: 64 * 1024,
    mobileSnapshotBackpressureLimitBytes: 32 * 1024,
  };
  private needsMapReload: boolean = false;
  private nextClientConnectedOrder: number = 1;
  private currentMapId: string = DEFAULT_MAP_ID;
  private roomMapInitializedForSession: boolean = false;
  private serverPingSeq: number = 0;
  private presenceSeq: number = 0;
  /** Priority character presence (choosing / spawned) events retransmitted until every connected client ACKs. */
  private pendingPresenceEvents: Map<
    string,
    { event: CharacterPresenceEvent; acks: Set<string>; createdMs: number; lastPushMs: number }
  > = new Map();

  private loopInterval: NodeJS.Timeout | null = null;
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private lastTimeHr: bigint = process.hrtime.bigint();
  private accumulator: number = 0;
  private readonly fixedDt: number = 1 / 60;

  constructor() {
    this.simulation = new ServerGameSimulation({
      broadcastRateHz: 60,
      deltaCompression: false,
    });
    this.simulation.onGrabResult = (result) => {
      this.broadcastMessage(result);
    };
    this.simulation.onGrappleStateEvent = (event, targetClientId) => {
      if (targetClientId) {
        const targetClient = this.clients.get(targetClientId);
        if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
          try {
            targetClient.ws.send(JSON.stringify({ type: "grapple_state_event", event }));
          } catch (_) { }
        }
        return;
      }
      this.broadcastMessage({ type: "grapple_state_event", event });
    };
    this.simulation.getConnectedClientIds = () => Array.from(this.clients.keys());
    this.simulation.onDeathRespawn = (char, event) => {
      // Only player characters enter character choice (dummies respawn instantly)
      if (!(char as any).isAwaitingCharacterSelect) return;
      const charId = char.playerId || (char as any).serverCharId || char.id;
      this.broadcastCharacterPresence(charId, "choosing", event);
    };
    this.loadInitialWorldConfig();
  }

  private loadInitialWorldConfig(): void {
    // 1. Establish bundled worldConfig as the guaranteed baseline
    if (initialWorldConfig) {
      this.currentWorldConfig = initialWorldConfig as any as WorldConfig;
    }

    try {
      const candidates = [
        path.resolve(process.cwd(), "src/config/worldConfig.json"),
        path.resolve(process.cwd(), "dist/config/worldConfig.json"),
        path.resolve(process.cwd(), "config/worldConfig.json"),
      ];
      for (const p of candidates) {
        if (fs.existsSync(p)) {
          const raw = fs.readFileSync(p, "utf8");
          const config = JSON.parse(raw);
          console.log(`🌐 [UniversalRoom] Loaded persistent world config (v${config.version}) from ${p}`);
          this.currentWorldConfig = config;
          this.simulation.initializeFromConfig(config);
          if (this.simulation.characters.has("player-1")) {
            const p1 = this.simulation.characters.get("player-1");
            p1?.cleanupBeforeRemoval();
            this.simulation.characters.delete("player-1");
            this.simulation.removePlayerFromLeaderboard("player-1");
            this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
          }
          return;
        }
      }
    } catch (err) {
      console.warn("⚠️ [UniversalRoom] Could not load worldConfig.json from disk, using bundled baseline:", err);
    }

    if (this.currentWorldConfig) {
      console.log(`🌐 [UniversalRoom] Initializing from bundled world config (v${this.currentWorldConfig.version})`);
      this.simulation.initializeFromConfig(this.currentWorldConfig);
    } else {
      this.simulation.initializeDefaultScenario();
    }
    if (this.simulation.characters.has("player-1")) {
      const p1 = this.simulation.characters.get("player-1");
      p1?.cleanupBeforeRemoval();
      this.simulation.characters.delete("player-1");
      this.simulation.removePlayerFromLeaderboard("player-1");
      this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
    }
  }

  /**
   * Hot-reloads the authoritative simulation with newly saved world settings without dropping connections.
   */
  public reloadWorldConfig(config: WorldConfig): void {
    console.log(`🌐 [UniversalRoom] Hot-reloading world configuration (v${config.version})...`);
    this.currentWorldConfig = config;
    this.simulation.initializeFromConfig(config);
    // Remove default placeholder player-1 so hot-reloads never leave an unowned phantom player
    if (this.simulation.characters.has("player-1")) {
      const p1 = this.simulation.characters.get("player-1");
      p1?.cleanupBeforeRemoval();
      this.simulation.characters.delete("player-1");
    }
    for (const c of this.clients.values()) {
      c.deltaEncoder?.reset();
    }
    this.sweepOrphanedCharacters();
  }

  /**
   * Removes any character in `simulation.characters` that is no longer owned by an active client
   * in `this.clients` (ignoring inert combat dummies).
   */
  public sweepOrphanedCharacters(): void {
    const ownedServerCharIds = new Set<string>();
    for (const client of this.clients.values()) {
      for (const entry of client.characters.values()) {
        ownedServerCharIds.add(entry.serverCharId);
      }
    }

    const removedIds: string[] = [];
    for (const [charId, char] of Array.from(this.simulation.characters.entries())) {
      const isDummy =
        char.isDummy ||
        char.characterModule?.role === "dummy" ||
        char.controllerType === "none" ||
        charId === "dummy-1";
      if (isDummy) continue;
      if (!ownedServerCharIds.has(charId)) {
        char.releaseAllGrabs(this.simulation.arena);
        char.cleanupBeforeRemoval();
        this.simulation.characters.delete(charId);
        this.simulation.jitterBuffer.clear(charId);
        this.simulation.latestClockSync.delete(charId);
        this.simulation.clientAckedTicks.delete(charId);
        this.simulation.removePlayerFromLeaderboard(charId);
        removedIds.push(charId);
      }
    }

    if (removedIds.length > 0) {
      this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
      console.warn(`🧹 [UniversalRoom] Swept orphaned server character(s): ${removedIds.join(", ")}`);
      if (this.clients.size > 0) {
        this.simulation.syncGrappleTransitions();
        this.broadcastSnapshot();
      }
    }
  }

  public static getInstance(): UniversalRoomManager {
    if (!UniversalRoomManager.instance) {
      UniversalRoomManager.instance = new UniversalRoomManager();
      UniversalRoomManager.instance.start();
    }
    return UniversalRoomManager.instance;
  }

  /**
   * Attaches the WebSocket server to an existing Node.js HTTP server at path '/ws'.
   */
  public static attach(httpServer: Server): UniversalRoomManager {
    const manager = UniversalRoomManager.getInstance();
    const wss = new WebSocketServer({ noServer: true, perMessageDeflate: WS_PER_MESSAGE_DEFLATE_OPTIONS });

    httpServer.on("upgrade", (req: IncomingMessage, socket, head) => {
      try {
        const rawUrl = (req.url || "/").split("?")[0].replace(/\/+$/, "");
        const isWsPath = rawUrl === "/ws" || rawUrl.endsWith("/ws");
        if (isWsPath) {
          try {
            (socket as any)?.setNoDelay?.(true);
            (socket as any)?.setKeepAlive?.(true, 15000);
          } catch { }
          wss.handleUpgrade(req, socket, head, (ws) => {
            wss.emit("connection", ws, req);
          });
        }
      } catch (err) {
        console.warn("[UniversalRoom] Upgrade error:", err);
      }
    });

    wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      manager.handleConnection(ws, req);
    });

    console.log("🌐 [UniversalRoom] Attached WebSocket server at /ws");
    return manager;
  }

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.lastTimeHr = process.hrtime.bigint();
    this.accumulator = 0;

    this.loopInterval = setInterval(() => {
      this.tick();
    }, 4);

    // Watchdog checking for silent / dropped connections every 1s
    this.heartbeatInterval = setInterval(() => {
      this.checkClientLiveness();
    }, 1000);

    console.log(`🌐 [UniversalRoom] Authoritative 60Hz physics world active. Ticks: #${this.simulation.currentTick}`);
  }

  public stop(): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    if (this.loopInterval) {
      clearInterval(this.loopInterval);
      this.loopInterval = null;
    }
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  /**
   * Evaluates each client's connection health (server-measured RTT, silence, send backpressure),
   * sends quality warnings / kick countdown notices, and evicts severely degraded or silent sockets.
   */
  private checkClientLiveness(): void {
    this.evaluateClientConnections(Date.now());
  }

  public evaluateClientConnections(now: number = Date.now()): void {
    const cfg = this.connectionHealthConfig;

    for (const [clientId, client] of Array.from(this.clients.entries())) {
      // 0. Immediately evict any socket that is already closing or closed
      if (client.ws.readyState === WebSocket.CLOSING || client.ws.readyState === WebSocket.CLOSED) {
        this.handleDisconnection(clientId);
        continue;
      }

      const silenceMs = now - client.lastSeen;
      const inFlightPingMs =
        client.pendingServerPingSentAt !== null ? Math.max(0, now - client.pendingServerPingSentAt) : 0;
      const measuredPingMs = client.smoothedPingMs || client.lastPingMs || 0;
      const effectivePingMs = Math.max(measuredPingMs, inFlightPingMs > Math.max(300, cfg.warnPingMs) ? inFlightPingMs : 0);
      const bufferedBytes = client.ws.bufferedAmount || 0;

      // 1. Absolute silence timeout (tab crashed / phone locked / WiFi dropped)
      if (silenceMs > cfg.kickSilenceMs) {
        this.kickClientForPoorConnection(
          clientId,
          "timeout",
          `Connection lost (no response for ${(silenceMs / 1000).toFixed(1)}s).`,
          Math.round(effectivePingMs)
        );
        continue;
      }

      // 2. Assess quality tier & critical kick grace countdown
      const criticalSilenceThreshold = Math.min(Math.max(cfg.warnSilenceMs + 1000, cfg.kickSilenceMs - 1500), cfg.warnSilenceMs * 2.2);
      const isCritical =
        effectivePingMs >= cfg.kickPingMs ||
        bufferedBytes >= cfg.kickBackpressureBytes ||
        silenceMs >= criticalSilenceThreshold;

      let nextQuality: ConnectionQuality = "good";
      let reason: string | null = null;
      let kickInMs: number | null = null;

      if (isCritical) {
        if (client.criticalSinceMs === null) {
          client.criticalSinceMs = now;
        }
        kickInMs = Math.max(0, cfg.kickGraceMs - (now - client.criticalSinceMs));
        if (kickInMs <= 0) {
          const pingLabel = effectivePingMs > 0 ? `${Math.round(effectivePingMs)} ms ping` : "severe lag";
          this.kickClientForPoorConnection(
            clientId,
            "poor_connection",
            `Removed due to unstable/poor connection (${pingLabel}).`,
            Math.round(effectivePingMs)
          );
          continue;
        }
        nextQuality = "critical";
        const secs = Math.max(1, Math.ceil(kickInMs / 1000));
        if (bufferedBytes >= cfg.kickBackpressureBytes) {
          reason = `Severe network congestion — disconnecting in ${secs}s`;
        } else if (effectivePingMs >= cfg.kickPingMs) {
          reason = `Critical ping (${Math.round(effectivePingMs)} ms) — disconnecting in ${secs}s`;
        } else {
          reason = `Connection stalled — disconnecting in ${secs}s`;
        }
      } else {
        client.criticalSinceMs = null;
        if (
          effectivePingMs >= cfg.warnPingMs ||
          bufferedBytes >= cfg.warnBackpressureBytes ||
          silenceMs >= cfg.warnSilenceMs
        ) {
          nextQuality = "poor";
          if (bufferedBytes >= cfg.warnBackpressureBytes) {
            reason = "Weak connection — network queue backed up";
          } else if (effectivePingMs >= cfg.warnPingMs) {
            reason = `Unstable connection (${Math.round(effectivePingMs)} ms ping)`;
          } else {
            reason = "Unstable connection — packets delayed";
          }
        }
      }

      // 3. Emit quality warning when tier changes or periodically while degraded
      const tierChanged = nextQuality !== client.connectionQuality;
      client.connectionQuality = nextQuality;
      const notifyInterval = nextQuality === "critical" ? 1000 : 2000;
      const shouldNotify =
        tierChanged ||
        (nextQuality !== "good" && now - client.lastQualityNotifyMs >= notifyInterval);

      if (shouldNotify && client.ws.readyState === WebSocket.OPEN) {
        client.lastQualityNotifyMs = now;
        try {
          client.ws.send(
            JSON.stringify({
              type: "connection_quality",
              quality: nextQuality,
              pingMs: Math.round(effectivePingMs),
              reason,
              kickInMs,
            })
          );
        } catch (_) { }
      }

      // 4. Issue authoritative server RTT probe (server clock -> client echo -> server clock)
      if (
        client.ws.readyState === WebSocket.OPEN &&
        (client.pendingServerPingId === null || inFlightPingMs > 2000)
      ) {
        const pingId = ++this.serverPingSeq;
        if (!client.pendingServerPings) {
          client.pendingServerPings = new Map();
        }
        client.pendingServerPings.set(pingId, now);
        while (client.pendingServerPings.size > 5) {
          const oldestId = client.pendingServerPings.keys().next().value;
          if (oldestId !== undefined) client.pendingServerPings.delete(oldestId);
          else break;
        }
        client.pendingServerPingId = pingId;
        client.pendingServerPingSentAt = now;
        try {
          client.ws.send(
            JSON.stringify({
              type: "server_ping",
              pingId,
              serverSentAt: now,
            })
          );
          if (typeof (client.ws as any).ping === "function") {
            client.lastProtocolPingSentAt = now;
            (client.ws as any).ping();
          }
        } catch (_) {
          this.handleDisconnection(clientId);
          continue;
        }
      }
    }

    // 5. Sweep any orphaned characters whose owning client is no longer connected
    this.sweepOrphanedCharacters();
  }

  /**
   * Notifies a client that they are being removed due to a poor/dead connection,
   * immediately cleans up their characters across the room, and closes the socket.
   */
  public kickClientForPoorConnection(
    clientId: string,
    code: "poor_connection" | "timeout",
    reason: string,
    pingMs: number = 0
  ): void {
    const client = this.clients.get(clientId);
    if (!client) return;

    console.warn(`⚠️ [UniversalRoom] Kicking client ${clientId} (${code}): ${reason}`);
    const ws = client.ws;

    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(
          JSON.stringify({
            type: "kicked",
            code,
            reason,
            pingMs,
          })
        );
      } catch (_) { }
    }

    // Evict characters immediately so no other player sees a lingering attacker
    this.handleDisconnection(clientId);

    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(4001, reason.slice(0, 120));
      }
    } catch (_) { }

    setTimeout(() => {
      try {
        if (ws.readyState !== WebSocket.CLOSED) {
          ws.terminate();
        }
      } catch (_) { }
    }, 250);
  }

  private tick(): void {
    if (!this.isRunning) return;

    // Do not run physics simulation if room is empty
    if (this.clients.size === 0) {
      this.lastTimeHr = process.hrtime.bigint();
      this.accumulator = 0;
      return;
    }

    const nowHr = process.hrtime.bigint();
    const elapsedSec = Number(nowHr - this.lastTimeHr) / 1e9;
    this.lastTimeHr = nowHr;

    this.accumulator += Math.min(0.2, elapsedSec);

    while (this.accumulator >= this.fixedDt) {
      this.simulation.step(this.fixedDt);
      this.accumulator -= this.fixedDt;

      // Broadcast authoritative state at 60Hz to all connected clients
      this.broadcastSnapshot();
      this.retransmitPendingGrappleEvents();
      this.retransmitPendingPresenceEvents();
    }
  }

  private broadcastSnapshot(): void {
    if (this.clients.size === 0) return;

    const cfg = this.connectionHealthConfig;
    const lastProcessedInputTick: { [playerId: string]: number } = {};
    for (const [pId] of this.simulation.characters) {
      const stats = this.simulation.jitterBuffer.getStats(pId);
      if (stats && stats.lastConsumedTick !== null) {
        lastProcessedInputTick[pId] = stats.lastConsumedTick;
      }
    }

    const hasGlobalPriorityEvents =
      this.simulation.getRecentAckedActionIds().length > 0 ||
      this.simulation.getActiveContestedEvents().length > 0 ||
      this.simulation.getActiveDeathRespawnEvents().length > 0 ||
      this.simulation.getActiveObjectDeletionEvents().length > 0 ||
      this.simulation.getActiveBulletShotEvents().length > 0;

    const lbEntries = this.simulation.getLeaderboard(10);
    const lbSig = lbEntries
      .map((e) => `${e.rank}:${e.id}:${e.name}:${e.color}:${e.kills}`)
      .join("|");
    const curTick = this.simulation.currentTick;

    for (const [clientId, client] of Array.from(this.clients.entries())) {
      if (client.ws.readyState === WebSocket.CLOSING || client.ws.readyState === WebSocket.CLOSED) {
        this.handleDisconnection(clientId);
        continue;
      }
      if (client.ws.readyState === WebSocket.OPEN) {
        try {
          const bufferedBytes = client.ws.bufferedAmount || 0;
          const hasPriorityEvents =
            hasGlobalPriorityEvents || this.simulation.getActiveGrappleEvents(clientId).length > 0;

          if (client.isMobile) {
            const mobileLimit = cfg.mobileSnapshotBackpressureLimitBytes ?? (32 * 1024);
            client.snapshotTickCounter = (client.snapshotTickCounter ?? 0) + 1;
            if (!hasPriorityEvents) {
              if (bufferedBytes > mobileLimit * 2) {
                continue;
              }
              const stride = bufferedBytes > mobileLimit || (client.smoothedPingMs || 0) >= 250 ? 3 : 2;
              if (client.snapshotTickCounter % stride !== 0) {
                continue;
              }
            }
          } else {
            if (!hasPriorityEvents && bufferedBytes > cfg.snapshotBackpressureLimitBytes * 2) {
              continue;
            }
            if (bufferedBytes > cfg.snapshotBackpressureLimitBytes) {
              client.snapshotSkipCount += 1;
              if (client.snapshotSkipCount % 2 !== 0) {
                continue;
              }
            } else {
              client.snapshotSkipCount = 0;
            }
            if (!hasPriorityEvents && (bufferedBytes > 32 * 1024 || (client.smoothedPingMs || 0) >= 140)) {
              client.snapshotTickCounter = (client.snapshotTickCounter ?? 0) + 1;
              if (client.snapshotTickCounter % 2 !== 0) {
                continue;
              }
            }
          }

          const snapshot = this.simulation.getGhostSnapshot(client.lastPingMs || 0, clientId);
          (snapshot as any).lastProcessedInputTick = lastProcessedInputTick;
          const clockSync = this.simulation.getLatestClockSync(clientId);
          if (clockSync) {
            snapshot.clockSync = clockSync;
          }

          const shouldSendLeaderboard =
            client.lastLeaderboardSig !== lbSig ||
            curTick - (client.lastLeaderboardSentTick ?? -Infinity) >= 60;
          if (shouldSendLeaderboard) {
            client.lastLeaderboardSig = lbSig;
            client.lastLeaderboardSentTick = curTick;
          } else {
            delete snapshot.leaderboard;
          }

          if (!client.deltaEncoder) {
            client.deltaEncoder = new SnapshotDeltaEncoder();
          }
          const wireSnapshot = client.deltaEncoder.encode(snapshot as any);

          const payload = JSON.stringify({
            type: "pc_server_snapshot",
            snapshot: wireSnapshot,
            playerCount: this.simulation.characters.size,
          });
          client.ws.send(payload);
        } catch (err) {
          console.warn(`[UniversalRoom] Failed to send snapshot to ${clientId}, disconnecting:`, err);
          this.handleDisconnection(clientId);
        }
      }
    }
  }

  public broadcastMessage(msg: any): void {
    const payload = typeof msg === "string" ? msg : JSON.stringify(msg);
    for (const client of this.clients.values()) {
      if (client.ws.readyState === WebSocket.OPEN) {
        try {
          client.ws.send(payload);
        } catch (_) { }
      }
    }
  }

  private retransmitPendingGrappleEvents(): void {
    if (this.simulation.pendingGrappleEvents.size === 0 || this.clients.size === 0) return;
    const now = performance.now();
    const connectedIds = Array.from(this.clients.keys());
    for (const [id, record] of this.simulation.pendingGrappleEvents.entries()) {
      if (record.targetClientId) {
        if (record.acks.has(record.targetClientId) || !this.clients.has(record.targetClientId)) {
          this.simulation.pendingGrappleEvents.delete(id);
          continue;
        }
        if (now - record.lastPushMs >= 50) {
          const targetClient = this.clients.get(record.targetClientId);
          if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
            try {
              targetClient.ws.send(JSON.stringify({ type: "grapple_state_event", event: record.event }));
            } catch (_) { }
          }
          record.lastPushMs = now;
        }
        continue;
      }
      if (connectedIds.every((cId) => record.acks.has(cId))) {
        this.simulation.pendingGrappleEvents.delete(id);
        continue;
      }
      if (now - record.lastPushMs >= 50) {
        const payload = JSON.stringify({ type: "grapple_state_event", event: record.event });
        for (const [clientId, client] of this.clients.entries()) {
          if (!record.acks.has(clientId) && client.ws.readyState === WebSocket.OPEN) {
            try {
              client.ws.send(payload);
            } catch (_) { }
          }
        }
        record.lastPushMs = now;
      }
    }
  }

  /**
   * Immediately pushes a priority character presence transition to every connected client,
   * bypassing snapshot cadence & backpressure skipping. Retransmitted every 50ms until ACKed.
   */
  public broadcastCharacterPresence(
    charId: string,
    state: "choosing" | "spawned",
    deathEvent?: DeathRespawnEvent
  ): void {
    const sChar = this.simulation.characters.get(charId);
    const seq = ++this.presenceSeq;
    const event: CharacterPresenceEvent = {
      eventId: `presence_${state}_${seq}_${this.simulation.currentTick}`,
      seq,
      charId,
      state,
      spawnEpoch: sChar ? ((sChar as any).spawnEpoch ?? 1) : 0,
      tick: this.simulation.currentTick,
      deathEvent,
    };
    const now = performance.now();
    this.pendingPresenceEvents.set(event.eventId, { event, acks: new Set<string>(), createdMs: now, lastPushMs: now });
    for (const [clientId, client] of this.clients.entries()) {
      this.sendPresenceTo(clientId, client, event);
    }
  }

  private sendPresenceTo(clientId: string, client: ConnectedRoomClient, event: CharacterPresenceEvent): void {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    let payloadEvent = event;
    if (event.state === "spawned") {
      const sChar = this.simulation.characters.get(event.charId);
      if (!sChar || sChar.isDying || (sChar as any).isAwaitingCharacterSelect) return;
      const canSeeSpawn =
        !this.simulation.sightSettings.serverWithholdOutOfView ||
        this.simulation.sightSettings.visionMode === "seeEverything" ||
        this.simulation.visibilityManager.isCharVisibleToRecipient(
          clientId,
          event.charId,
          this.simulation.allCharacters,
          this.simulation.arena,
          this.simulation.sightSettings
        );
      if (canSeeSpawn) {
        // Reuse the exact sanitized per-recipient character serializer (private energy stripped for non-owners)
        const snap = ServerTelemetryBroadcaster.createGhostSnapshot(
          this.simulation.currentTick,
          this.simulation.allCharacters,
          this.simulation.characters,
          [],
          this.simulation.arena,
          new Map(),
          [],
          [],
          client.lastPingMs || 0,
          clientId
        );
        const charState = snap.characters?.find((c) => c.id === event.charId);
        if (charState) payloadEvent = { ...event, character: charState };
      }
    }
    try {
      client.ws.send(JSON.stringify({ type: "character_presence", event: payloadEvent }));
    } catch (_) { }
  }

  private retransmitPendingPresenceEvents(): void {
    if (this.pendingPresenceEvents.size === 0) return;
    const now = performance.now();
    for (const [id, record] of this.pendingPresenceEvents.entries()) {
      if (now - record.createdMs > 3000) {
        this.pendingPresenceEvents.delete(id);
        continue;
      }
      const waiting = Array.from(this.clients.entries()).filter(([cId]) => !record.acks.has(cId));
      if (waiting.length === 0) {
        this.pendingPresenceEvents.delete(id);
        continue;
      }
      if (now - record.lastPushMs >= 50) {
        for (const [cId, client] of waiting) {
          this.sendPresenceTo(cId, client, record.event);
        }
        record.lastPushMs = now;
      }
    }
  }

  public applyPrefabToServerCharacter(character: Character, prefabId?: string): void {
    const targetPrefabId = prefabId || "prefab_player";
    const prefab = this.simulation.prefabManager.get(targetPrefabId);

    const savedId = character.id;
    const savedServerCharId = (character as any).serverCharId;
    const savedPlayerId = character.playerId;
    const savedPlayerNum = character.playerNumber;
    const savedColor = character.playerColor || character.color;
    const savedName = character.name;
    const savedHasCustom = character.hasCustomName;
    const savedPos = { ...character.position };
    const savedSpawnEpoch = (character as any).spawnEpoch ?? 1;

    character.releaseAllGrabs(this.simulation.arena);
    character.resetTransientControlState();

    if (prefab && prefab.archetype instanceof Character) {
      const config = serializeCharacter(prefab.archetype);
      applyCharacterConfig(character, config);
      const schemaToApply = prefab.controlSchema || prefab.archetype.controlSchema;
      if (schemaToApply) {
        character.controlSchema = JSON.parse(JSON.stringify(schemaToApply));
      }
    } else if (targetPrefabId === "prefab_player" && this.currentWorldConfig?.player) {
      applyCharacterConfig(character, this.currentWorldConfig.player);
    }

    const canonicalId = savedServerCharId || savedPlayerId || savedId;
    character.id = canonicalId;
    (character as any).serverCharId = canonicalId;
    character.playerId = canonicalId;
    character.playerNumber = savedPlayerNum;
    character.color = savedColor;
    character.playerColor = savedColor;
    character.name = resolvePlayerDisplayName(savedName, savedPlayerNum, this.simulation.prefabManager);
    character.hasCustomName = savedHasCustom && !this.isReservedOrArchetypeName(character.name);
    character.prefabId = targetPrefabId;
    character.position.x = savedPos.x;
    character.position.y = savedPos.y;
    character.position.z = savedPos.z;
    character.isDying = false;
    (character as any).isAwaitingRespawn = false;
    (character as any).isAwaitingCharacterSelect = false;
    (character as any).isRespawnLocked = false;
    (character as any).spawnEpoch = savedSpawnEpoch;
    (character as any).isServerEntity = true;
    character.lastCollisionTime = 0;
    character.knockbackUntilTime = 0;
    character.resetDynamicValues();
    this.simulation.ensureDeathRespawnHook(character);
  }

  public handleAuthoritativeGrab(serverCharId: string, targetObjectId: string): void {
    let sChar = this.simulation.characters.get(serverCharId);
    if (!sChar) {
      sChar = this.simulation.allCharacters.find(
        (c) =>
          c.playerId === serverCharId ||
          (c as any).serverCharId === serverCharId ||
          c.id === serverCharId
      );
    }
    if (!sChar || (sChar.healthModule && sChar.healthModule.getCurrentHp(sChar.properties) <= 0.001)) return;
    if (sChar.heldObject || sChar.grappledTarget || sChar.telekineticTarget) return;

    const target: GameObject | undefined =
      this.simulation.objects.find((o) => o.id === targetObjectId) ||
      this.simulation.allCharacters.find(
        (c) =>
          c !== sChar &&
          (c.id === targetObjectId || c.playerId === targetObjectId || (c as any).serverCharId === targetObjectId)
      );
    if (!target) return;

    const pickupR = sChar.pickupModule?.enabled ? sChar.pickupModule.pickupReachProp.get(sChar.properties) : 0;
    const grappleR = sChar.grappleModule?.enabled ? sChar.grappleModule.getGrappleReach(sChar.properties) : 0;
    const tkR = sChar.telekinesisModule?.enabled ? sChar.telekinesisModule.getTelekinesisReach(sChar.properties) : 0;
    const maxReach = Math.max(pickupR, grappleR, tkR, 1.5) * 1.5;

    const charZ = Math.max(sChar.position.z, sChar.supportingSurfaceHeight ?? 0);
    const targetZ = Math.max(target.position.z, target.supportingSurfaceHeight ?? 0);
    const dist3D = Math.hypot(
      target.position.x - sChar.position.x,
      target.position.y - sChar.position.y,
      targetZ - charZ
    );
    if (dist3D > maxReach) return;

    if (target === sChar || sChar.wouldCreateHoldCycle(target)) {
      return;
    }

    if (
      (target.isHeld && target.heldBy && target.heldBy !== sChar) ||
      ((target as any).grappledBy && (target as any).grappledBy !== sChar) ||
      ((target as any).telekinesedBy && (target as any).telekinesedBy !== sChar)
    ) {
      // Already controlled by another client
      return;
    }

    // Uncontested or first arrival: winner!
    let itemToHold = target;
    if (target.spawnerModule && target.spawnerModule.enabled) {
      const clone = target.spawnerModule.triggerClone(target, this.simulation.arena, this.simulation.objects);
      if (clone) itemToHold = clone;
    }

    const grabRes = GrabIntentArbiter.executeGrab(sChar, itemToHold, this.simulation.arena.wallHeight);
    let mode = grabRes.mode;
    if (!grabRes.success && !itemToHold.isImmovable) {
      if (sChar.pickupModule?.enabled && GrabIntentArbiter.canLift(sChar, itemToHold) && dist3D <= pickupR * 1.5) {
        sChar.pickupModule.pickup(sChar, itemToHold);
        if ((sChar.heldObject as GameObject | null) === itemToHold) {
          itemToHold.isHeld = true;
          itemToHold.heldBy = sChar;
          mode = "pickup";
        }
      } else if (sChar.grappleModule?.enabled && dist3D <= grappleR * 1.5) {
        sChar.grappledTarget = itemToHold;
        (itemToHold as any).grappledBy = sChar;
        mode = "grapple";
      } else if (sChar.telekinesisModule?.enabled && dist3D <= tkR * 1.5) {
        if (TelekinesisCapability.grabTarget(sChar, itemToHold)) {
          mode = "telekinesis";
        }
      }
    }

    if (mode === "none") return;

    sChar.hasDiedAwaitingNewPickup = false;
    (sChar as any)._lastServerPickupTime = performance.now();
    (sChar as any)._serverPickupConfirmedByClient = false;

    const netTargetId = itemToHold instanceof Character
      ? (itemToHold.playerId || (itemToHold as any).serverCharId || itemToHold.id)
      : itemToHold.id;
    const resultMsg = {
      type: "grab_result",
      eventId: `grab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      tick: this.simulation.currentTick,
      targetObjectId: netTargetId,
      playerId: sChar.playerId || serverCharId,
      grabMode: mode,
    };
    this.broadcastMessage(resultMsg);
    this.simulation.syncGrappleTransitions();
  }

  private isReservedOrArchetypeName(rawName?: string): boolean {
    return isReservedOrArchetypeName(rawName, this.simulation.prefabManager);
  }

  public allocatePlayerNumber(): number {
    const used = new Set<number>();
    for (const char of this.simulation.characters.values()) {
      if (char.characterModule?.role === "dummy" || char.controllerType === "none" || char.id === "dummy-1") {
        continue;
      }
      if (char.playerNumber && char.playerNumber > 0) {
        used.add(char.playerNumber);
      }
    }
    for (const client of this.clients.values()) {
      for (const entry of client.characters.values()) {
        if (entry.playerNumber && entry.playerNumber > 0) {
          used.add(entry.playerNumber);
        }
      }
    }
    for (let i = 1; i <= 16; i++) {
      if (!used.has(i)) return i;
    }
    return this.simulation.characters.size + 1;
  }

  public resolveActionPlayerId(
    client: ConnectedRoomClient,
    act: ReliableActionCommand,
    fallbackServerCharId: string
  ): string {
    if (!act.playerId) return fallbackServerCharId;
    // 1. If act.playerId is directly a registered serverCharId for this client, preserve it!
    for (const charEntry of client.characters.values()) {
      if (act.playerId === charEntry.serverCharId) {
        return charEntry.serverCharId;
      }
    }
    // 2. If act.playerId matches a localPlayerId for this client (e.g. "gamepad-0" or "keyboard"), resolve to its serverCharId
    if (client.characters.has(act.playerId)) {
      return client.characters.get(act.playerId)!.serverCharId;
    }
    // 3. If act.playerId contains a colon (e.g. client_xxx:gamepad-0), check if client owns it
    if (act.playerId.startsWith(`${client.id}:`)) {
      return act.playerId;
    }
    return fallbackServerCharId;
  }

  /**
   * Trashes any memory of the online map the moment no players are connected.
   */
  public trashMapMemory(): void {
    console.log("🌐 [UniversalRoom] All players left. Trashing online map memory...");
    for (const obj of this.simulation.objects) {
      obj.isHeld = false;
      obj.heldBy = null;
      (obj as any).grappledBy = null;
      (obj as any).telekinesedBy = null;
    }
    for (const char of this.simulation.characters.values()) {
      char.releaseAllGrabs(this.simulation.arena);
      char.cleanupBeforeRemoval();
    }
    this.simulation.characters.clear();
    this.simulation.objects = [];
    this.simulation.bulletManager.clear();
    this.simulation.recentBulletShotEvents = [];
    this.simulation.jitterBuffer.clear();
    this.simulation.pendingGrappleEvents.clear();
    this.simulation.lastSyncedGrappleByChar.clear();
    this.simulation.clearLeaderboard();
    this.simulation.arena.entities = [];
    this.accumulator = 0;
    this.needsMapReload = true;
    this.roomMapInitializedForSession = false;
    this.currentMapId = DEFAULT_MAP_ID;
    console.log("🌐 [UniversalRoom] Online map memory trashed cleanly.");
  }

  public getRoomHostClient(): ConnectedRoomClient | null {
    let oldest: ConnectedRoomClient | null = null;
    let oldestOrder = Infinity;
    for (const c of this.clients.values()) {
      if (c.connectedOrder < oldestOrder) {
        oldestOrder = c.connectedOrder;
        oldest = c;
      }
    }
    return oldest;
  }

  public getRoomHostInfo(): { hostClientId: string | null; hostName: string | null } {
    const host = this.getRoomHostClient();
    if (!host) return { hostClientId: null, hostName: null };
    const primary = host.characters.get("keyboard") || host.characters.values().next().value;
    const hostName = primary?.name || `Player ${primary?.playerNumber ?? 1}`;
    return { hostClientId: host.id, hostName };
  }

  public applyRoomMap(mapId: string, broadcast: boolean): boolean {
    if (!isValidMapId(mapId)) return false;
    const mapDef = getMapDefinition(mapId);
    this.currentMapId = mapDef.id;
    const relocated = ServerWorldInitializer.loadMap(this.simulation, mapDef, {
      preservePlayers: true,
    });

    const relocatedPayload: Array<{
      serverCharId: string;
      localPlayerId?: string;
      clientId?: string;
      x: number;
      y: number;
      z: number;
      spawnEpoch?: number;
    }> = [];

    for (const loc of relocated) {
      let matchedLocalId: string | undefined;
      let matchedClientId: string | undefined;
      let matchedEpoch: number | undefined;
      for (const c of this.clients.values()) {
        for (const entry of c.characters.values()) {
          if (entry.serverCharId === loc.serverCharId) {
            entry.spawnPos = { x: loc.x, y: loc.y, z: loc.z };
            entry.spawnEpoch = (entry.spawnEpoch ?? 1) + 1;
            matchedLocalId = entry.localPlayerId;
            matchedClientId = c.id;
            matchedEpoch = entry.spawnEpoch;
            break;
          }
        }
        if (matchedClientId) break;
      }
      relocatedPayload.push({
        serverCharId: loc.serverCharId,
        localPlayerId: matchedLocalId,
        clientId: matchedClientId,
        x: loc.x,
        y: loc.y,
        z: loc.z,
        spawnEpoch: matchedEpoch,
      });
    }

    this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
    console.log(`🗺️ [UniversalRoom] Loaded map "${mapDef.id}" (${mapDef.width}×${mapDef.height})`);

    for (const c of this.clients.values()) {
      c.deltaEncoder?.reset();
    }

    if (broadcast) {
      const hostInfo = this.getRoomHostInfo();
      const payload = JSON.stringify({
        type: "map_changed",
        mapId: this.currentMapId,
        hostClientId: hostInfo.hostClientId,
        hostName: hostInfo.hostName,
        arena: {
          width: this.simulation.arena.width,
          height: this.simulation.arena.height,
          wallHeight: this.simulation.arena.wallHeight,
          tileGrid: this.simulation.arena.tileGrid,
          mapId: this.currentMapId,
        },
        relocatedPlayers: relocatedPayload,
        worldSnapshot: this.simulation.getAuthoritativeWorldSnapshot(),
      });
      for (const other of this.clients.values()) {
        if (other.ws.readyState === WebSocket.OPEN) {
          try {
            other.ws.send(payload);
          } catch (_) { }
        }
      }
    }
    return true;
  }

  /**
   * Reloads the pristine default scenario when a player tries to connect to an empty room.
   */
  public reloadMap(): void {
    console.log("🌐 [UniversalRoom] Player connecting. Reloading fresh online map...");
    if (this.currentWorldConfig) {
      this.simulation.initializeFromConfig(this.currentWorldConfig);
    } else {
      this.simulation.initializeDefaultScenario();
    }
    // Remove placeholder player-1 so only real connecting players occupy slots
    if (this.simulation.characters.has("player-1")) {
      const p1 = this.simulation.characters.get("player-1");
      p1?.cleanupBeforeRemoval();
      this.simulation.characters.delete("player-1");
      this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
    }
    this.lastTimeHr = process.hrtime.bigint();
    this.accumulator = 0;
    this.needsMapReload = false;
    console.log("🌐 [UniversalRoom] Fresh online map reloaded. Ready for players.");
  }

  public registerCharacter(
    client: ConnectedRoomClient,
    localPlayerId: string,
    name?: string,
    _spawnPos?: { x: number; y: number; z?: number },
    prefabId?: string
  ): ClientCharacterEntry {
    const requestedPrefabId = prefabId || "prefab_player";
    const existing = client.characters.get(localPlayerId);
    if (existing) {
      const sChar = this.simulation.characters.get(existing.serverCharId);
      if (name && !this.isReservedOrArchetypeName(name)) {
        existing.name = name.trim();
        if (sChar) {
          sChar.name = existing.name;
          sChar.hasCustomName = true;
        }
      }
      if (sChar && (sChar.isDying || (sChar as any).isAwaitingCharacterSelect || (sChar as any).isAwaitingRespawn)) {
        existing.prefabId = requestedPrefabId;
        this.applyPrefabToServerCharacter(sChar, requestedPrefabId);
        sChar.isDying = false;
        (sChar as any).isAwaitingCharacterSelect = false;
        (sChar as any).isAwaitingRespawn = false;
        (sChar as any).awaitingSpawnConfirmation = true;
        (sChar as any).isRespawnLocked = true;
        sChar.velocity.x = 0;
        sChar.velocity.y = 0;
        if (sChar.hasVerticalVelocity) sChar.verticalVelocity = 0;
        if (sChar.rollModule) {
          sChar.rollModule.angularVelocity.x = 0;
          sChar.rollModule.angularVelocity.y = 0;
          sChar.rollModule.angularVelocity.z = 0;
        }
        sChar.resetDynamicValues();
        const revivedSpawn = HealthModule.getRandomSpawnPosition({
          existingEntities: Array.from(this.simulation.characters.values()).filter(
            (c) => c !== sChar && !c.isDying && !(c as any).isAwaitingCharacterSelect
          ),
        });
        sChar.position.x = revivedSpawn.x;
        sChar.position.y = revivedSpawn.y;
        sChar.position.z = revivedSpawn.z ?? 0;
        sChar.supportingSurfaceHeight = revivedSpawn.z ?? 0;
        const nextEpoch = ((sChar as any).spawnEpoch ?? existing.spawnEpoch ?? 1) + 1;
        (sChar as any).spawnEpoch = nextEpoch;
        (sChar as any).authoritativeSpawnPos = { x: sChar.position.x, y: sChar.position.y, z: sChar.position.z };
        (sChar as any).authoritativeRespawnPos = { x: sChar.position.x, y: sChar.position.y, z: sChar.position.z };
        existing.spawnPos = { x: sChar.position.x, y: sChar.position.y, z: sChar.position.z };
        existing.spawnEpoch = nextEpoch;
        for (const [evId, rec] of this.simulation.pendingDeathRespawnEvents.entries()) {
          if (
            rec.event.targetEntityId === existing.serverCharId ||
            rec.event.targetEntityId === sChar.id ||
            rec.event.targetEntityId === sChar.playerId
          ) {
            this.simulation.pendingDeathRespawnEvents.delete(evId);
          }
        }
      } else if (prefabId && existing.prefabId !== requestedPrefabId) {
        existing.prefabId = requestedPrefabId;
        if (sChar) {
          this.applyPrefabToServerCharacter(sChar, requestedPrefabId);
        }
      }
      return existing;
    }

    const playerNumber = this.allocatePlayerNumber();
    const color = PLAYER_COLORS[(playerNumber - 1) % PLAYER_COLORS.length];
    const serverCharId = localPlayerId === "keyboard"
      ? client.id
      : `${client.id}:${localPlayerId}`;

    const isExplicitCustom = !this.isReservedOrArchetypeName(name);
    const charName = isExplicitCustom ? name!.trim() : `Player ${playerNumber}`;

    // SERVER-AUTHORITATIVE SPAWN POSITIONS:
    // The server assigns starting 2D coordinates (x, y) and vertical elevation (z)
    // based on available open clearing spawn locations, or explicit spawn position if provided:
    const defaultSpawn = HealthModule.getRandomSpawnPosition({
      existingEntities: Array.from(this.simulation.characters.values()).filter(
        (c) => !c.isDying && !(c as any).isAwaitingCharacterSelect
      ),
    });
    const spawnX = defaultSpawn.x;
    const spawnY = defaultSpawn.y;
    const spawnZ = defaultSpawn.z ?? 0;

    const character = new Character({
      id: serverCharId,
      x: spawnX,
      y: spawnY,
      color,
      colliderRadius: 0.44,
      mass: 1.2,
      strength: 1.0,
      playerId: serverCharId,
      playerNumber,
      name: charName,
      hasCustomName: isExplicitCustom,
    });
    character.position.z = spawnZ;
    character.serverCharId = serverCharId;

    this.applyPrefabToServerCharacter(character, requestedPrefabId);
    (character as any).spawnEpoch = 1;
    (character as any).awaitingSpawnConfirmation = true;
    (character as any).isRespawnLocked = true;
    (character as any).authoritativeSpawnPos = { x: character.position.x, y: character.position.y, z: character.position.z };
    (character as any).authoritativeRespawnPos = { x: character.position.x, y: character.position.y, z: character.position.z };

    // Gentle overlap resolution on spawn: if character overlaps an existing creature or object,
    // gently separate them away from each other. If directly on top of each other, choose a random direction.
    const otherEntities: (Character | GameObject)[] = [
      ...this.simulation.allCharacters,
      ...this.simulation.objects,
    ];
    for (const ent of otherEntities) {
      if (ent.isHeld || (ent as any).isDying || (ent as any).isAwaitingCharacterSelect) continue;
      const minDistance = character.colliderRadius + ent.colliderRadius;
      const ox = ent.position.x - character.position.x;
      const oy = ent.position.y - character.position.y;
      const oDist = Math.hypot(ox, oy);
      if (oDist < minDistance) {
        const charZ = character.position.z;
        const entZ = ent.position.z;
        if (Math.abs(charZ - entZ) < 0.8) {
          const overlap = minDistance - oDist + 0.04;
          let nx: number;
          let ny: number;
          if (oDist > 0.001) {
            nx = ox / oDist;
            ny = oy / oDist;
          } else {
            const randomAngle = Math.random() * Math.PI * 2;
            nx = Math.cos(randomAngle);
            ny = Math.sin(randomAngle);
          }
          character.position.x -= nx * (overlap * 0.5);
          character.position.y -= ny * (overlap * 0.5);
          ent.position.x += nx * (overlap * 0.5);
          ent.position.y += ny * (overlap * 0.5);
          ent.wakeUp();
        }
      }
    }

    this.simulation.characters.set(serverCharId, character);
    this.simulation.registerPlayerForLeaderboard(serverCharId);
    this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];

    const entry: ClientCharacterEntry = {
      localPlayerId,
      serverCharId,
      playerNumber,
      color,
      name: charName,
      prefabId: requestedPrefabId,
      spawnPos: { x: character.position.x, y: character.position.y, z: character.position.z },
      spawnEpoch: 1,
    };
    client.characters.set(localPlayerId, entry);

    console.log(
      `🌐 [UniversalRoom] Acknowledged character: ${serverCharId} as P${playerNumber} (${color}, "${charName}") for client ${client.id}`
    );
    return entry;
  }

  public unregisterCharacter(client: ConnectedRoomClient, localPlayerId: string): void {
    const entry = client.characters.get(localPlayerId);
    if (!entry) return;

    client.characters.delete(localPlayerId);
    const sChar = this.simulation.characters.get(entry.serverCharId);
    if (sChar) {
      sChar.releaseAllGrabs(this.simulation.arena);
      sChar.cleanupBeforeRemoval();
      this.simulation.characters.delete(entry.serverCharId);
      this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
    }
    this.simulation.jitterBuffer.clear(entry.serverCharId);
    this.simulation.latestClockSync.delete(entry.serverCharId);
    this.simulation.clientAckedTicks.delete(entry.serverCharId);
    this.simulation.removePlayerFromLeaderboard(entry.serverCharId);
    console.log(`🌐 [UniversalRoom] Character removed: ${entry.serverCharId} from client ${client.id}`);

    // Broadcast removal to remaining clients immediately
    const leftPayload = JSON.stringify({
      type: "player_left",
      clientId: client.id,
      removedCharIds: [entry.serverCharId],
      playerCount: this.simulation.characters.size,
    });
    for (const other of this.clients.values()) {
      if (other.ws.readyState === WebSocket.OPEN) {
        try {
          other.ws.send(leftPayload);
        } catch (_) { }
      }
    }
    this.simulation.syncGrappleTransitions();
    this.broadcastSnapshot();
  }

  public handleConnection(ws: WebSocket, req: IncomingMessage): void {
    // Tune underlying TCP socket for low-latency gaming frames
    const rawSock = ((req as any)?.socket || (ws as any)?._socket) as any;
    try {
      rawSock?.setNoDelay?.(true);
      rawSock?.setKeepAlive?.(true, 15000);
    } catch (_) { }

    // If room was empty or needs reload, reload fresh map immediately
    if (this.needsMapReload || this.clients.size === 0) {
      this.reloadMap();
    }

    const clientId = `client_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const client: ConnectedRoomClient = {
      id: clientId,
      connectedOrder: this.nextClientConnectedOrder++,
      ws,
      characters: new Map(),
      lastPingMs: 0,
      smoothedPingMs: 0,
      lastSeen: Date.now(),
      connectionQuality: "good",
      criticalSinceMs: null,
      lastQualityNotifyMs: 0,
      pendingServerPingId: null,
      pendingServerPingSentAt: null,
      snapshotSkipCount: 0,
      isMobile: false,
      snapshotTickCounter: 0,
      lastLeaderboardSig: undefined,
      lastLeaderboardSentTick: undefined,
      pendingServerPings: new Map(),
      lastProtocolPingSentAt: null,
      deltaEncoder: new SnapshotDeltaEncoder(),
    };
    this.clients.set(clientId, client);

    ws.on("pong", () => {
      if (!this.clients.has(clientId)) return;
      const now = Date.now();
      client.lastSeen = now;
      if (client.lastProtocolPingSentAt !== null && client.lastProtocolPingSentAt !== undefined) {
        const transportRtt = Math.max(1, Math.min(30000, Math.round(now - client.lastProtocolPingSentAt)));
        client.lastProtocolPingSentAt = null;
        if (client.smoothedPingMs === 0) {
          client.lastPingMs = transportRtt;
          client.smoothedPingMs = transportRtt;
        } else if (transportRtt < client.smoothedPingMs * 0.7) {
          client.smoothedPingMs = Math.round(client.smoothedPingMs * 0.65 + transportRtt * 0.35);
          client.lastPingMs = Math.min(client.lastPingMs, client.smoothedPingMs);
        }
      }
    });

    console.log(`🌐 [UniversalRoom] Client connected: ${clientId} (Total clients in room: ${this.clients.size})`);

    // Note: Do NOT register or spawn any character on raw WebSocket connection.
    // The server waits until the client sends join_room with its chosen spawn position.

    // Listen for incoming messages
    ws.on("message", (raw) => {
      try {
        if (!this.clients.has(clientId)) return;
        client.lastSeen = Date.now();
        const text = raw.toString();
        const data = JSON.parse(text);

        if (data.type === "leave_room") {
          this.handleDisconnection(clientId);
          try { ws.close(); } catch (_) { }
          return;
        }

        if (data.type === "join_room") {
          if (data.clientProfile && typeof data.clientProfile === "object") {
            client.isMobile = Boolean(data.clientProfile.isMobile);
          }
          // First player joining an empty/fresh online room sets the room map to their local map
          if (!this.roomMapInitializedForSession) {
            if (typeof data.preferredMapId === "string" && isValidMapId(data.preferredMapId)) {
              this.applyRoomMap(data.preferredMapId, false);
            }
            this.roomMapInitializedForSession = true;
          }
          const newlySpawnedCharIds: string[] = [];
          // Only register local players that explicitly picked a creature (hasPickedCharacter === true + prefabId).
          // Any empty list OR legacy/cached client sending an unpicked placeholder ({ localPlayerId: "keyboard" }
          // without prefabId / hasPickedCharacter) must NOT spawn a character or enter the leaderboard until add_player.
          const validLocalPlayers = Array.isArray(data.localPlayers)
            ? data.localPlayers.filter(
              (lp: any) =>
                Boolean(
                  lp &&
                  lp.localPlayerId &&
                  lp.hasPickedCharacter === true &&
                  typeof lp.prefabId === "string" &&
                  lp.prefabId.length > 0
                )
            )
            : [];

          if (validLocalPlayers.length > 0) {
            const requestedLocalIds = new Set(validLocalPlayers.map((lp: any) => lp.localPlayerId));
            for (const localId of Array.from(client.characters.keys())) {
              if (!requestedLocalIds.has(localId)) {
                this.unregisterCharacter(client, localId);
              }
            }
            for (const lp of validLocalPlayers) {
              const isNew = !client.characters.has(lp.localPlayerId);
              const requestedName = lp.name || (lp.localPlayerId === "keyboard" ? data.name : undefined);
              const reg = this.registerCharacter(client, lp.localPlayerId, requestedName, lp.spawnPos, lp.prefabId);
              reg.isDefaultPlaceholder = false;
              if (isNew) newlySpawnedCharIds.push(reg.serverCharId);
            }
          } else if (client.characters.size > 0) {
            // Re-joining without any picked character: remove any stale characters for this client
            for (const localId of Array.from(client.characters.keys())) {
              this.unregisterCharacter(client, localId);
            }
          }

          const primary = client.characters.get("keyboard") || client.characters.values().next().value;
          const previewNumber = primary ? primary.playerNumber : this.allocatePlayerNumber();
          const playerNumber = previewNumber;
          const name = primary
            ? primary.name
            : (typeof data.name === "string" && !this.isReservedOrArchetypeName(data.name)
              ? data.name.trim()
              : `Player ${previewNumber}`);
          const color = primary ? primary.color : PLAYER_COLORS[(previewNumber - 1) % PLAYER_COLORS.length];

          const hostInfo = this.getRoomHostInfo();
          ws.send(JSON.stringify({
            type: "room_joined",
            clientId,
            playerNumber,
            name,
            color,
            mapId: this.currentMapId,
            hostClientId: hostInfo.hostClientId,
            hostName: hostInfo.hostName,
            registeredPlayers: Array.from(client.characters.values()),
            arena: {
              width: this.simulation.arena.width,
              height: this.simulation.arena.height,
              wallHeight: this.simulation.arena.wallHeight,
              tileGrid: this.simulation.arena.tileGrid,
              mapId: this.currentMapId,
            },
            worldSnapshot: this.simulation.getAuthoritativeWorldSnapshot(),
          }));
          client.deltaEncoder?.reset();
          this.simulation.emitActiveGrapplesForClient(clientId);
          for (const charId of newlySpawnedCharIds) {
            this.broadcastCharacterPresence(charId, "spawned");
          }
          return;
        }

        if (data.type === "change_map") {
          const host = this.getRoomHostClient();
          if (!host || host.id !== clientId) {
            const hostInfo = this.getRoomHostInfo();
            ws.send(JSON.stringify({
              type: "map_change_denied",
              reason: "Only the oldest connected player (room host) can change the map.",
              hostClientId: hostInfo.hostClientId,
              hostName: hostInfo.hostName,
            }));
            return;
          }
          if (typeof data.mapId === "string" && isValidMapId(data.mapId)) {
            this.applyRoomMap(data.mapId, true);
          }
          return;
        }

        if (data.type === "character_presence_ack") {
          const ids: string[] = Array.isArray(data.eventIds) ? data.eventIds : (data.eventId ? [data.eventId] : []);
          for (const id of ids) {
            this.pendingPresenceEvents.get(id)?.acks.add(clientId);
          }
          return;
        }

        if (data.type === "add_player") {
          const localPlayerId = data.localPlayerId || `player-${client.characters.size + 1}`;

          // If this client currently only has the initial unsteered "keyboard" placeholder,
          // and is adding a non-keyboard device (e.g. "gamepad-0"), unregister the placeholder "keyboard"
          // so the client's actual controller cleanly claims the slot without leaving a phantom behind!
          const kbEntry = client.characters.get("keyboard");
          if (
            localPlayerId !== "keyboard" &&
            kbEntry &&
            kbEntry.isDefaultPlaceholder &&
            !client.hasReceivedKeyboardInput &&
            client.characters.size === 1
          ) {
            console.log(`🌐 [UniversalRoom] Replacing unused default placeholder "keyboard" with first real player "${localPlayerId}" for client ${clientId}`);
            this.unregisterCharacter(client, "keyboard");
          }

          const entry = this.registerCharacter(client, localPlayerId, data.name, data.spawnPos, data.prefabId);
          entry.isDefaultPlaceholder = false;
          ws.send(JSON.stringify({
            type: "player_added",
            localPlayerId: entry.localPlayerId,
            serverCharId: entry.serverCharId,
            playerNumber: entry.playerNumber,
            color: entry.color,
            name: entry.name,
            prefabId: entry.prefabId,
            spawnPos: entry.spawnPos,
            spawnEpoch: entry.spawnEpoch ?? 1,
          }));
          // Priority: tell every client the new character exists right now (not on next snapshot)
          this.broadcastCharacterPresence(entry.serverCharId, "spawned");
          return;
        }

        if (data.type === "switch_character") {
          const localPlayerId = data.localPlayerId || "keyboard";
          let charEntry = client.characters.get(localPlayerId);
          if (!charEntry && data.prefabId) {
            // Reconnected while choosing (no server character yet): create it now that a creature is picked
            charEntry = this.registerCharacter(client, localPlayerId, data.name, undefined, data.prefabId);
            charEntry.isDefaultPlaceholder = false;
          }
          if (charEntry) {
            const newPrefabId = data.prefabId || "prefab_player";
            charEntry.prefabId = newPrefabId;
            const sChar = this.simulation.characters.get(charEntry.serverCharId);
            if (sChar) {
              const wasDying = Boolean(sChar.isDying || (sChar as any).isAwaitingCharacterSelect);
              const nextEpoch = ((sChar as any).spawnEpoch ?? charEntry.spawnEpoch ?? 1) + 1;
              this.applyPrefabToServerCharacter(sChar, newPrefabId);
              sChar.isDying = false;
              (sChar as any).isAwaitingCharacterSelect = false;
              (sChar as any).isAwaitingRespawn = false;
              for (const [evId, rec] of this.simulation.pendingDeathRespawnEvents.entries()) {
                if (
                  rec.event.targetEntityId === charEntry.serverCharId ||
                  rec.event.targetEntityId === sChar.id ||
                  rec.event.targetEntityId === sChar.playerId
                ) {
                  this.simulation.pendingDeathRespawnEvents.delete(evId);
                }
              }
              sChar.velocity.x = 0;
              sChar.velocity.y = 0;
              if (sChar.hasVerticalVelocity) sChar.verticalVelocity = 0;
              const newSpawn = data.spawnPos || data.respawnPos;
              if (
                newSpawn &&
                typeof newSpawn.x === "number" &&
                typeof newSpawn.y === "number"
              ) {
                const maxW = this.simulation.arena.width;
                const maxH = this.simulation.arena.height;
                if (
                  newSpawn.x >= 0 &&
                  newSpawn.x <= maxW &&
                  newSpawn.y >= 0 &&
                  newSpawn.y <= maxH
                ) {
                  sChar.position.x = newSpawn.x;
                  sChar.position.y = newSpawn.y;
                  sChar.position.z = typeof newSpawn.z === "number" ? newSpawn.z : 0;
                  sChar.supportingSurfaceHeight = sChar.position.z;
                }
              } else if (wasDying) {
                const picked = HealthModule.getRandomSpawnPosition({
                  excludeNearPos: { x: sChar.position.x, y: sChar.position.y },
                  existingEntities: this.simulation.allCharacters.filter((c) => c !== sChar && !c.isDying),
                });
                sChar.position.x = picked.x;
                sChar.position.y = picked.y;
                sChar.position.z = picked.z ?? 0;
                sChar.supportingSurfaceHeight = sChar.position.z;
              }
              const confirmedPos = { x: sChar.position.x, y: sChar.position.y, z: sChar.position.z };
              (sChar as any).spawnEpoch = nextEpoch;
              (sChar as any).awaitingSpawnConfirmation = true;
              (sChar as any).isRespawnLocked = true;
              (sChar as any).authoritativeSpawnPos = confirmedPos;
              (sChar as any).authoritativeRespawnPos = confirmedPos;
              charEntry.spawnPos = confirmedPos;
              charEntry.spawnEpoch = nextEpoch;
              if (ws.readyState === WebSocket.OPEN) {
                try {
                  ws.send(JSON.stringify({
                    type: "spawn_confirmed",
                    localPlayerId: charEntry.localPlayerId,
                    serverCharId: charEntry.serverCharId,
                    playerNumber: charEntry.playerNumber,
                    color: charEntry.color,
                    name: charEntry.name,
                    prefabId: charEntry.prefabId,
                    spawnPos: confirmedPos,
                    spawnEpoch: nextEpoch,
                  }));
                } catch (_) { }
              }
              // Priority: reveal the freshly spawned creature to every client immediately
              this.broadcastCharacterPresence(charEntry.serverCharId, "spawned");
            }
            this.simulation.syncGrappleTransitions();
            this.broadcastSnapshot();
          }
          return;
        }

        if (data.type === "remove_player") {
          const localPlayerId = data.localPlayerId;
          if (localPlayerId) {
            this.unregisterCharacter(client, localPlayerId);
            ws.send(JSON.stringify({
              type: "player_removed",
              localPlayerId,
            }));
          }
          return;
        }

        if (data.type === "player_input" && data.packet) {
          const localPlayerId = data.localPlayerId || "keyboard";
          let charEntry = client.characters.get(localPlayerId);
          if (!charEntry) {
            // Never auto-create characters from raw input: a client without a registered character
            // is still choosing its creature and must stay absent from the world until add_player.
            return;
          }
          const serverCharId = charEntry.serverCharId;

          const pkt = data.packet as PlayerInputPacket;
          pkt.playerId = serverCharId;

          // Track if keyboard has sent active input
          if (localPlayerId === "keyboard") {
            if (pkt.moveX !== 0 || pkt.moveY !== 0 || pkt.isJumpHeld || pkt.isGrabHeld || pkt.isAiming) {
              charEntry.isDefaultPlaceholder = false;
              client.hasReceivedKeyboardInput = true;
            }
          }

          let sChar = this.simulation.characters.get(serverCharId);
          if (!sChar) {
            // Instantiate physical character using server-authoritative spawn position!
            const fallbackSpawn = HealthModule.getRandomSpawnPosition({
              existingEntities: Array.from(this.simulation.characters.values()),
            });
            const spawnX = charEntry.spawnPos?.x ?? fallbackSpawn.x;
            const spawnY = charEntry.spawnPos?.y ?? fallbackSpawn.y;
            const spawnZ = charEntry.spawnPos?.z ?? (fallbackSpawn.z ?? 0);
            const newChar = new Character({
              id: serverCharId,
              x: spawnX,
              y: spawnY,
              color: charEntry.color,
              colliderRadius: 0.44,
              mass: 1.2,
              strength: 1.0,
              playerId: serverCharId,
              playerNumber: charEntry.playerNumber,
              name: charEntry.name,
              hasCustomName: !/^Player(\s+\d+)?$/i.test(charEntry.name.trim()),
            });
            newChar.serverCharId = serverCharId;
            newChar.position.z = spawnZ;
            this.applyPrefabToServerCharacter(newChar, charEntry.prefabId);
            (newChar as any).spawnEpoch = charEntry.spawnEpoch ?? 1;
            (newChar as any).awaitingSpawnConfirmation = true;
            (newChar as any).isRespawnLocked = true;
            (newChar as any).authoritativeSpawnPos = { x: spawnX, y: spawnY, z: spawnZ };
            (newChar as any).authoritativeRespawnPos = { x: spawnX, y: spawnY, z: spawnZ };
            this.simulation.characters.set(serverCharId, newChar);
            this.simulation.registerPlayerForLeaderboard(serverCharId);
            this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
            sChar = newChar;
          }

          if (sChar && pkt.playerName && pkt.playerName !== sChar.name) {
            // Only adopt explicit custom name from packet, never overwrite with default template or creature archetype name
            if (!this.isReservedOrArchetypeName(pkt.playerName)) {
              sChar.name = pkt.playerName.trim();
              sChar.hasCustomName = true;
              charEntry.name = pkt.playerName.trim();
            }
          }

          // Process consumed object deletions from client (credit any energy the server hasn't processed yet)
          if (Array.isArray(data.consumedObjectIds) && data.consumedObjectIds.length > 0) {
            for (const objId of data.consumedObjectIds) {
              this.simulation.settleClientConsumedObject(serverCharId, objId);
            }
          }

          // Process contested grab acknowledgments from client
          if (Array.isArray(data.ackContestedEventIds) && data.ackContestedEventIds.length > 0) {
            this.simulation.acknowledgeContestedEvents(serverCharId, data.ackContestedEventIds);
          }

          // Process death & respawn event acknowledgments from client
          if (Array.isArray(data.ackDeathRespawnEventIds) && data.ackDeathRespawnEventIds.length > 0) {
            this.simulation.acknowledgeDeathRespawnEvents(serverCharId, data.ackDeathRespawnEventIds);
          }

          // Process object deletion event acknowledgments from client
          if (Array.isArray(data.ackObjectDeletionEventIds) && data.ackObjectDeletionEventIds.length > 0) {
            this.simulation.acknowledgeObjectDeletionEvents(serverCharId, data.ackObjectDeletionEventIds);
          }

          // Process priority grapple connect/disconnect acknowledgments from client
          if (Array.isArray(data.ackGrappleEventIds) && data.ackGrappleEventIds.length > 0) {
            this.simulation.acknowledgeGrappleEvents(clientId, data.ackGrappleEventIds);
          }

          // While dead and waiting for character selection, do not enqueue movement/actions or sync stale telemetry
          if (sChar && sChar.isDying && (sChar as any).isAwaitingCharacterSelect) {
            return;
          }

          this.simulation.queueInput(pkt);

          // Process reliable actions FIRST before syncCharacterFromPacket clears heldObject
          if (Array.isArray(data.reliableActions) && data.reliableActions.length > 0) {
            for (const act of data.reliableActions) {
              act.playerId = this.resolveActionPlayerId(client, act, serverCharId);
            }
            this.simulation.processReliableActions(data.reliableActions);
          }

          if (data.character) {
            data.character.id = serverCharId;
            if (sChar) {
              data.character.name = sChar.name;
              data.character.color = sChar.color;
              if (
                data.character.isUsingItem !== undefined &&
                !(sChar as any)._serverEatingActive &&
                performance.now() - ((sChar as any)._lastPriorityEatMs ?? 0) >= 250
              ) {
                sChar.isUsingItem = Boolean(data.character.isUsingItem);
              }
              if (data.character.lastVisualPunchTime !== undefined && sChar.meleeModule) {
                const prevPunch = (sChar as any)._lastTelemetryPunchTime ?? 0;
                if (data.character.lastVisualPunchTime !== prevPunch && data.character.lastVisualPunchTime > 0) {
                  (sChar as any)._lastTelemetryPunchTime = data.character.lastVisualPunchTime;
                  sChar.meleeModule.lastVisualPunchTime = this.simulation.currentTick;
                  if (data.character.visualPunchDirX !== undefined && data.character.visualPunchDirY !== undefined) {
                    sChar.meleeModule.lastVisualPunchDir = { x: data.character.visualPunchDirX, y: data.character.visualPunchDirY };
                  }
                }
              }
              if (sChar.laserModule && data.character.isLaserAiming !== undefined) {
                sChar.isLaserAiming = Boolean(data.character.isLaserAiming);
                sChar.isLaserFiring = Boolean(data.character.isLaserFiring);
                if (data.character.laserAimX !== undefined && data.character.laserAimY !== undefined) {
                  sChar.laserAimTarget = { x: data.character.laserAimX, y: data.character.laserAimY };
                }
              }
            }
            this.simulation.queueCharacterTelemetry(serverCharId, pkt.tick ?? 0, data.character);
          }

          if (Array.isArray(data.objects) && data.objects.length > 0) {
            this.simulation.syncObjectsFromPacket(data.objects, serverCharId);
          }
          return;
        }

        if (data.type === "laser_fire_state") {
          const localPlayerId = data.localPlayerId || "keyboard";
          const charEntry = client.characters.get(localPlayerId);
          const serverCharId = charEntry ? charEntry.serverCharId : (data.serverCharId || clientId);
          const sChar = this.simulation.characters.get(serverCharId);
          if (sChar && sChar.laserModule && !sChar.isDying) {
            const isFiring = Boolean(data.isFiring);
            sChar.isLaserFiring = isFiring;
            sChar.laserModule.isFiring = isFiring;
            (sChar as any).laserStarvedTicks = isFiring ? 0 : 999;
            if (data.laserAimX !== undefined && data.laserAimY !== undefined) {
              sChar.laserAimTarget = { x: data.laserAimX, y: data.laserAimY };
            }
            if (data.laserPowerFraction !== undefined) {
              sChar.laserPowerFraction = data.laserPowerFraction;
            }
          }
          return;
        }

        if (data.type === "eat_state") {
          const localPlayerId = data.localPlayerId || "keyboard";
          const charEntry = client.characters.get(localPlayerId);
          const serverCharId = charEntry ? charEntry.serverCharId : (data.serverCharId || clientId);
          const sChar = this.simulation.characters.get(serverCharId);
          if (sChar && !sChar.isDying) {
            (sChar as any)._lastPriorityEatMs = performance.now();
            if (Boolean(data.isEating)) {
              sChar.isUsingItem = true;
              (sChar as any)._serverEatingActive = true;
              (sChar as any)._eatStarvedTicks = 0;
              if ((sChar as any)._serverEatSessionObjId !== data.targetObjectId) {
                (sChar as any)._serverEatSessionObjId = data.targetObjectId ?? null;
                (sChar as any)._serverEatSessionConsumedJ = 0;
              }
            } else {
              sChar.isUsingItem = false;
              (sChar as any)._serverEatingActive = false;
              (sChar as any)._eatStarvedTicks = 999;
              const targetId = typeof data.targetObjectId === "string" ? data.targetObjectId : null;
              const heldCandidate = sChar.heldObject || sChar.grappledTarget || sChar.telekineticTarget || null;
              let targetObj: GameObject | null = null;
              if (heldCandidate && (!targetId || heldCandidate.id === targetId)) {
                targetObj = heldCandidate;
              } else if (targetId) {
                const found = this.simulation.objects.find((o) => o.id === targetId) || null;
                if (
                  found &&
                  (found.heldBy === sChar ||
                    (found as any).grappledBy === sChar ||
                    (found as any).telekinesedBy === sChar ||
                    (sChar as any)._serverEatSessionObjId === targetId)
                ) {
                  targetObj = found;
                }
              }
              if (
                targetObj?.consumableModule &&
                !targetObj.consumableModule.unlimited &&
                typeof data.remainingEnergyJoules === "number" &&
                Number.isFinite(data.remainingEnergyJoules)
              ) {
                const serverRem = targetObj.consumableModule.getRemainingEnergy(targetObj.properties);
                const clientRem = data.remainingEnergyJoules;
                if (clientRem > serverRem + 0.05) {
                  const sessionConsumed = Number((sChar as any)._serverEatSessionConsumedJ ?? 0);
                  const maxRollback =
                    sessionConsumed > 0
                      ? sessionConsumed
                      : Math.max(150, targetObj.consumableModule.getConsumeRate(targetObj.properties) * 1.0);
                  targetObj.consumableModule.reconcileServerOvershoot(
                    clientRem,
                    sChar,
                    targetObj,
                    targetObj.properties,
                    maxRollback
                  );
                  EnergyGrowthCapability.tick(sChar);
                } else if (clientRem < serverRem - 0.05 && clientRem > 0.001) {
                  targetObj.consumableModule.applyServerSyncDelta(
                    clientRem,
                    sChar,
                    targetObj,
                    targetObj.properties
                  );
                  EnergyGrowthCapability.tick(sChar);
                }
              }
              (sChar as any)._serverEatSessionConsumedJ = 0;
            }
          }
          return;
        }

        if (data.type === "vomit_deposit_state") {
          const localPlayerId = data.localPlayerId || "keyboard";
          const charEntry = client.characters.get(localPlayerId);
          const serverCharId = charEntry ? charEntry.serverCharId : (data.serverCharId || clientId);
          const sChar = this.simulation.characters.get(serverCharId);
          if (sChar && !sChar.isDying) {
            (sChar as any)._lastPriorityVomitDepositMs = performance.now();
            if (Boolean(data.isDepositing)) {
              (sChar as any)._serverVomitDepositActive = true;
              (sChar as any)._vomitDepositStarvedTicks = 0;
              if (typeof data.rateWatts === "number" && Number.isFinite(data.rateWatts)) {
                sChar.vomitDepositRateWatts = Math.max(100, Math.min(20000, data.rateWatts));
              }
              if (data.targetCapEnergy !== undefined) {
                sChar.vomitDepositTargetCapEnergy =
                  typeof data.targetCapEnergy === "number" && Number.isFinite(data.targetCapEnergy) && data.targetCapEnergy > 0
                    ? data.targetCapEnergy
                    : null;
              }
            } else {
              (sChar as any)._serverVomitDepositActive = false;
              sChar.isVomitDepositing = false;
              (sChar as any)._vomitDepositStarvedTicks = 999;
              const globId = typeof data.globId === "string" ? data.globId : null;
              let barfBall: GameObject | null = null;
              if (sChar.heldObject && (!globId || sChar.heldObject.id === globId)) {
                barfBall = sChar.heldObject;
              } else if (sChar.grappledTarget && (!globId || sChar.grappledTarget.id === globId)) {
                barfBall = sChar.grappledTarget;
              } else if (globId) {
                barfBall =
                  this.simulation.objects.find(
                    (o) => o.id === globId && (o.heldBy === sChar || (o as any).grappledBy === sChar)
                  ) || null;
              }
              if (
                barfBall &&
                barfBall.id.startsWith("vomit_glob_") &&
                typeof data.ballEnergyJoules === "number" &&
                Number.isFinite(data.ballEnergyJoules)
              ) {
                VomitCapability.reconcileServerBarfBallEnergy(
                  sChar,
                  barfBall,
                  data.ballEnergyJoules,
                  this.simulation.arena
                );
                EnergyGrowthCapability.tick(sChar);
              }
            }
          }
          return;
        }

        if (data.type === "grab_request" && data.targetObjectId) {
          const localPlayerId = data.localPlayerId || "keyboard";
          const charEntry = client.characters.get(localPlayerId);
          const serverCharId = charEntry ? charEntry.serverCharId : (data.serverCharId || clientId);
          this.handleAuthoritativeGrab(serverCharId, data.targetObjectId);
          return;
        }

        if (data.type === "grapple_state_ack") {
          const eventIds = Array.isArray(data.eventIds) ? data.eventIds : (data.eventId ? [data.eventId] : []);
          if (eventIds.length > 0) {
            this.simulation.acknowledgeGrappleEvents(clientId, eventIds);
            if (data.serverCharId && data.serverCharId !== clientId) {
              this.simulation.acknowledgeGrappleEvents(data.serverCharId, eventIds);
            }
          }
          return;
        }

        if (data.type === "reliable_action" && data.action) {
          const localPlayerId = data.localPlayerId || "keyboard";
          const charEntry = client.characters.get(localPlayerId);
          const fallbackServerCharId = charEntry ? charEntry.serverCharId : (data.serverCharId || clientId);

          const act = data.action as ReliableActionCommand;
          act.playerId = this.resolveActionPlayerId(client, act, fallbackServerCharId);
          const sCharForAct = this.simulation.characters.get(act.playerId);
          const ackedIds =
            sCharForAct && sCharForAct.isDying && (sCharForAct as any).isAwaitingCharacterSelect
              ? [act.actionId]
              : this.simulation.processReliableActions([act]);
          if (ackedIds.length > 0 && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({
                type: "reliable_action_ack",
                actionIds: ackedIds,
              }));
            } catch (_) { }
          }
          return;
        }

        if (data.type === "rename_player") {
          if (data.name && typeof data.name === "string" && data.name.trim().length > 0) {
            const trimmed = data.name.trim();
            const isCustom = !this.isReservedOrArchetypeName(trimmed);
            const localPlayerId = data.localPlayerId || "keyboard";
            let charEntry = client.characters.get(localPlayerId);
            if (!charEntry) {
              charEntry = client.characters.get("keyboard") || client.characters.values().next().value;
            }
            if (charEntry) {
              const sChar = this.simulation.characters.get(charEntry.serverCharId);
              const pNum = sChar?.playerNumber || charEntry.playerNumber || 1;
              const resolved = isCustom ? trimmed : `Player ${pNum}`;
              charEntry.name = resolved;
              if (sChar) {
                sChar.name = resolved;
                sChar.hasCustomName = isCustom;
              }
            } else if (data.serverCharId) {
              const sChar = this.simulation.characters.get(data.serverCharId);
              if (sChar) {
                const pNum = sChar.playerNumber || 1;
                sChar.name = isCustom ? trimmed : `Player ${pNum}`;
                sChar.hasCustomName = isCustom;
              }
            }
            this.simulation.syncGrappleTransitions();
            this.broadcastSnapshot();
          }
          return;
        }

        if (data.type === "ping") {
          if (
            typeof data.reportedPingMs === "number" &&
            Number.isFinite(data.reportedPingMs) &&
            data.reportedPingMs > 0 &&
            client.smoothedPingMs === 0
          ) {
            const clamped = Math.max(1, Math.min(10000, Math.round(data.reportedPingMs)));
            client.lastPingMs = clamped;
            client.smoothedPingMs = clamped;
          }
          ws.send(JSON.stringify({
            type: "pong",
            clientTimestamp: data.clientTimestamp,
            serverTick: this.simulation.currentTick,
          }));
          return;
        }

        if (data.type === "server_pong") {
          const pingId = typeof data.pingId === "number" ? data.pingId : null;
          let sentAt: number | undefined;
          if (pingId !== null && client.pendingServerPings?.has(pingId)) {
            sentAt = client.pendingServerPings.get(pingId);
          } else if (
            typeof data.serverSentAt === "number" &&
            Number.isFinite(data.serverSentAt) &&
            (client.pendingServerPingId === null || data.pingId === client.pendingServerPingId)
          ) {
            sentAt = data.serverSentAt;
          }

          if (sentAt !== undefined && Number.isFinite(sentAt)) {
            const rtt = Math.max(1, Math.min(30000, Math.round(Date.now() - sentAt)));
            client.lastPingMs = rtt;
            if (client.smoothedPingMs > 0) {
              const alpha = rtt < client.smoothedPingMs ? 0.5 : 0.25;
              client.smoothedPingMs = Math.round(client.smoothedPingMs * (1 - alpha) + rtt * alpha);
            } else {
              client.smoothedPingMs = rtt;
            }
            if (pingId !== null && client.pendingServerPings) {
              for (const id of Array.from(client.pendingServerPings.keys())) {
                if (id <= pingId) {
                  client.pendingServerPings.delete(id);
                }
              }
            }
            if (
              pingId === client.pendingServerPingId ||
              !client.pendingServerPings ||
              client.pendingServerPings.size === 0
            ) {
              client.pendingServerPingId = null;
              client.pendingServerPingSentAt = null;
            }
          }
          return;
        }
      } catch (err) {
        console.warn(`[UniversalRoom] Error handling packet from ${clientId}:`, err);
      }
    });

    ws.on("close", () => {
      this.handleDisconnection(clientId);
    });

    ws.on("error", (err) => {
      console.warn(`[UniversalRoom] Socket error for ${clientId}:`, err.message);
      this.handleDisconnection(clientId);
    });

    // Send immediate welcome packet
    ws.send(JSON.stringify({
      type: "room_welcome",
      clientId,
    }));
  }

  public handleDisconnection(clientId: string): void {
    const client = this.clients.get(clientId);
    if (!client) return;
    this.simulation.visibilityManager.removeClient(clientId);

    const prevHostId = this.getRoomHostClient()?.id ?? null;
    const removedCharIds: string[] = [];

    // Clean up all characters registered by this client (plus any matching clientId prefix in simulation.characters)
    const charIdsToRemove = new Set<string>();
    for (const entry of client.characters.values()) {
      charIdsToRemove.add(entry.serverCharId);
    }
    for (const existingId of this.simulation.characters.keys()) {
      if (existingId === clientId || existingId.startsWith(`${clientId}:`)) {
        charIdsToRemove.add(existingId);
      }
    }
    for (const serverCharId of charIdsToRemove) {
      removedCharIds.push(serverCharId);
      const char = this.simulation.characters.get(serverCharId);
      if (char) {
        char.releaseAllGrabs(this.simulation.arena);
        char.cleanupBeforeRemoval();
        this.simulation.characters.delete(serverCharId);
      }
      this.simulation.jitterBuffer.clear(serverCharId);
      this.simulation.clearCharacterTelemetry(serverCharId);
      this.simulation.latestClockSync.delete(serverCharId);
      this.simulation.clientAckedTicks.delete(serverCharId);
      this.simulation.removePlayerFromLeaderboard(serverCharId);
    }
    client.characters.clear();
    this.simulation.arena.entities = [...this.simulation.allCharacters, ...this.simulation.objects];
    this.clients.delete(clientId);

    console.log(
      `🌐 [UniversalRoom] Client disconnected: ${clientId} (Remaining clients: ${this.clients.size}, removed characters: ${removedCharIds.join(", ")})`
    );

    // TRASH ANY MEMORY OF ONLINE MAP IF NO PLAYERS REMAIN
    if (this.clients.size === 0) {
      this.trashMapMemory();
    } else {
      this.simulation.syncGrappleTransitions();
      const remainingIds = Array.from(this.clients.keys());
      for (const [evId, rec] of this.simulation.pendingGrappleEvents.entries()) {
        if (rec.targetClientId === clientId) {
          this.simulation.pendingGrappleEvents.delete(evId);
        } else if (!rec.targetClientId && remainingIds.length > 0 && remainingIds.every((id) => rec.acks.has(id))) {
          this.simulation.pendingGrappleEvents.delete(evId);
        }
      }
      // Notify all remaining clients immediately that these characters have left
      const leftPayload = JSON.stringify({
        type: "player_left",
        clientId,
        removedCharIds,
        playerCount: this.simulation.characters.size,
      });
      for (const other of this.clients.values()) {
        if (other.ws.readyState === WebSocket.OPEN) {
          try {
            other.ws.send(leftPayload);
          } catch (_) { }
        }
      }
      // Broadcast an immediate snapshot reflecting the character deletion without waiting for next tick
      this.broadcastSnapshot();

      // If the oldest connected player (room host) changed, notify remaining clients
      const nextHostInfo = this.getRoomHostInfo();
      if (prevHostId === clientId || nextHostInfo.hostClientId !== prevHostId) {
        const hostPayload = JSON.stringify({
          type: "room_host_changed",
          hostClientId: nextHostInfo.hostClientId,
          hostName: nextHostInfo.hostName,
          mapId: this.currentMapId,
        });
        for (const other of this.clients.values()) {
          if (other.ws.readyState === WebSocket.OPEN) {
            try {
              other.ws.send(hostPayload);
            } catch (_) { }
          }
        }
      }
    }
  }
}
