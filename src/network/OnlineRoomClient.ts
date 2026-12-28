import type { PlayerInputPacket, ReliableActionCommand } from "../engine/physics/StateHistoryBuffer.js";
import type { GhostSnapshot } from "./RelayClient.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "../engine/PlayerNamePolicy.js";
import { DEFAULT_MAP_ID } from "../engine/maps/MapRegistry.js";

export type OnlineConnectionStatus = "disconnected" | "connecting" | "connected" | "error";
export type OnlineConnectionQuality = "good" | "poor" | "critical";

export interface OnlineRoomStats {
  status: OnlineConnectionStatus;
  pingMs: number;
  playerCount: number;
  clientId: string | null;
  playerNumber: number;
  playerName: string;
  color: string;
  unackedActionsCount: number;
  connectionQuality: OnlineConnectionQuality;
  connectionWarningReason: string | null;
  kickCountdownMs: number | null;
  lastKickReason: string | null;
}

/**
 * OnlineRoomClient
 *
 * Dedicated, lightweight WebSocket client for Phase 10 Live Online Multiplayer.
 * Connects directly to the UniversalRoomManager at '/ws'.
 * Completely separate from RelayClient (the in-browser boomerang simulation).
 */
export class OnlineRoomClient {
  private ws: WebSocket | null = null;
  private pingInterval: any = null;
  private reliableRetryInterval: any = null;
  private lastPingSentAt: number = 0;

  public status: OnlineConnectionStatus = "disconnected";
  public pingMs: number = 0;
  public playerCount: number = 1;
  public clientId: string | null = null;
  public playerNumber: number = 1;
  public playerName: string = "Player 1";
  public hasCustomName: boolean = false;
  public assignedColor: string = "#f59e0b";
  public currentMapId: string = DEFAULT_MAP_ID;
  public preferredMapId: string = DEFAULT_MAP_ID;
  public hostClientId: string | null = null;
  public hostName: string | null = null;
  public connectionQuality: OnlineConnectionQuality = "good";
  public connectionWarningReason: string | null = null;
  public kickCountdownMs: number | null = null;
  public lastKickReason: string | null = null;
  public isMobileClient: boolean = false;
  public onUnexpectedClose?: (info: { code: number; reason: string }) => void;
  private _serverQualityOverrideUntilMs: number = 0;
  private _intentionalDisconnect: boolean = false;
  private _wasKicked: boolean = false;
  private _lastPingLoopTickMs: number = 0;
  private _wakeGraceUntilMs: number = 0;
  private _lastSentInputSigByPlayer = new Map<string, string>();
  private _inputSendCounterByPlayer = new Map<string, number>();

  public unacknowledgedActions = new Map<string, ReliableActionCommand>();
  public unacknowledgedContestedAcks = new Set<string>();
  public unacknowledgedObjectDeletionAcks = new Set<string>();
  public unacknowledgedConsumedObjectIds = new Set<string>();
  public unacknowledgedDeathRespawnAcks = new Set<string>();
  public unacknowledgedGrappleAcks = new Set<string>();
  public latestGhostSnapshot: GhostSnapshot | null = null;
  public localPlayers = new Map<string, { localPlayerId: string; serverCharId: string; playerNumber: number; color: string; name: string; prefabId?: string; spawnPos?: { x: number; y: number; z?: number }; spawnEpoch?: number; awaitingSpawnConfirm?: boolean }>();
  public lastServerMessageTime: number = 0;
  public lastSentLaserFiringByPlayer = new Map<string, boolean>();
  public lastSentEatingByPlayer = new Map<string, { isEating: boolean; targetObjectId: string | null }>();
  public lastSentVomitDepositByPlayer = new Map<string, { isDepositing: boolean; globId: string | null }>();

  public onStatsChange?: (stats: OnlineRoomStats) => void;
  public onJoined?: (info: {
    clientId: string;
    playerNumber: number;
    name: string;
    color: string;
    mapId?: string;
    hostClientId?: string | null;
    hostName?: string | null;
    arena?: { width: number; height: number; wallHeight: number; tileGrid: number[][]; mapId?: string };
  }) => void;
  public onMapChanged?: (info: {
    mapId: string;
    hostClientId?: string | null;
    hostName?: string | null;
    arena?: { width: number; height: number; wallHeight: number; tileGrid: number[][]; mapId?: string };
    relocatedPlayers?: Array<{
      serverCharId: string;
      localPlayerId?: string;
      clientId?: string;
      x: number;
      y: number;
      z: number;
      spawnEpoch?: number;
    }>;
    worldSnapshot?: any;
  }) => void;
  public onHostChanged?: (info: {
    hostClientId: string | null;
    hostName: string | null;
    mapId?: string;
  }) => void;
  public onPlayerRegistered?: (info: { localPlayerId: string; serverCharId: string; playerNumber: number; color: string; name: string; prefabId?: string; spawnPos?: { x: number; y: number; z?: number }; spawnEpoch?: number }) => void;
  public onSpawnConfirmed?: (info: { localPlayerId: string; serverCharId: string; playerNumber: number; color: string; name: string; prefabId?: string; spawnPos: { x: number; y: number; z?: number }; spawnEpoch: number }) => void;
  public onPlayerRemoved?: (localPlayerId: string) => void;
  public onPlayerLeft?: (charId: string) => void;
  public onSnapshotReceived?: (snapshot: GhostSnapshot) => void;
  public onContestedGrabEvents?: (events: import("../server/ContestedGrabArbiter.js").ContestedGrabResult[]) => void;
  public onGrappleStateEvents?: (events: import("./RelayClient.js").GrappleStateEvent[]) => void;
  public onCharacterPresence?: (event: import("./RelayClient.js").CharacterPresenceEvent) => void;
  public onGrabResult?: (result: {
    type: string;
    targetObjectId: string;
    playerId?: string;
    winnerPlayerId?: string;
    eventId?: string;
    tick?: number;
    loserPlayerId?: string;
    loserPlayerIds?: string[];
    success?: boolean;
    grabMode?: "pickup" | "grapple" | "telekinesis";
  }) => void;
  public onWorldSnapshotReceived?: (worldSnapshot: any) => void;
  public onClockSync?: (sync: any) => void;
  public onConnectionQualityChange?: (info: {
    quality: OnlineConnectionQuality;
    pingMs: number;
    reason: string | null;
    kickInMs: number | null;
  }) => void;
  public onKicked?: (info: { code: string; reason: string; pingMs: number }) => void;
  public getLocalPlayers?: () => Array<{ localPlayerId: string; name?: string; prefabId?: string; spawnPos?: { x: number; y: number; z?: number } }>;

  constructor(initialName?: string) {
    if (initialName) {
      this.playerName = initialName;
      this.hasCustomName = !/^Player(\s+\d+)?$/i.test(initialName.trim());
    }
    if (typeof window !== "undefined") {
      const coarsePointer = Boolean(window.matchMedia?.("(pointer: coarse)")?.matches);
      const mobileUa = typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
      this.isMobileClient = coarsePointer || mobileUa;
    }
  }

  public get unackedActionsCount(): number {
    return this.unacknowledgedActions.size;
  }

  public getLatestSnapshot(): GhostSnapshot | null {
    return this.latestGhostSnapshot;
  }

  public getStats(): OnlineRoomStats {
    return {
      status: this.status,
      pingMs: this.pingMs,
      playerCount: this.playerCount,
      clientId: this.clientId,
      playerNumber: this.playerNumber,
      playerName: this.playerName,
      color: this.assignedColor,
      unackedActionsCount: this.unacknowledgedActions.size,
      connectionQuality: this.connectionQuality,
      connectionWarningReason: this.connectionWarningReason,
      kickCountdownMs: this.kickCountdownMs,
      lastKickReason: this.lastKickReason,
    };
  }

  public clearKickNotice(): void {
    this.lastKickReason = null;
    if (this.status === "disconnected") {
      this.connectionQuality = "good";
      this.connectionWarningReason = null;
      this.kickCountdownMs = null;
    }
    this.notifyStats();
  }

  private notifyStats(): void {
    this.onStatsChange?.(this.getStats());
  }

  public queueReliableAction(action: ReliableActionCommand): void {
    const rawPlayerId = action.playerId || "keyboard";
    const serverCharId = this.getServerCharId(rawPlayerId);
    action.playerId = serverCharId;
    this.unacknowledgedActions.set(action.actionId, action);

    // Send standalone packet immediately if open for lowest latency
    (action as any)._lastSentMs = performance.now();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({
          type: "reliable_action",
          action,
          serverCharId,
          localPlayerId: rawPlayerId,
        }));
      } catch (_) {}
    }
  }

  public sendGrabRequest(localPlayerId: string, targetObjectId: string): void {
    const rawPlayerId = localPlayerId || "keyboard";
    const serverCharId = this.getServerCharId(rawPlayerId);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({
          type: "grab_request",
          localPlayerId: rawPlayerId,
          serverCharId,
          targetObjectId,
          timestamp: Date.now(),
        }));
      } catch (_) {}
    }
  }

  public acknowledgeActions(ackIds?: string[]): void {
    if (!ackIds || !Array.isArray(ackIds)) return;
    for (const id of ackIds) {
      this.unacknowledgedActions.delete(id);
    }
  }

  public connect(url?: string): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const wsUrl = url || (() => {
      const isSecure = typeof window !== "undefined" && window.location.protocol === "https:";
      const protocol = isSecure ? "wss:" : "ws:";
      const host = typeof window !== "undefined" ? window.location.host : "127.0.0.1:3000";
      return `${protocol}//${host}/ws`;
    })();

    this.connectionQuality = "good";
    this.connectionWarningReason = null;
    this.kickCountdownMs = null;
    this.lastKickReason = null;
    this._serverQualityOverrideUntilMs = 0;
    this._intentionalDisconnect = false;
    this._wasKicked = false;
    this._lastPingLoopTickMs = 0;
    this._wakeGraceUntilMs = 0;
    this._lastSentInputSigByPlayer.clear();
    this._inputSendCounterByPlayer.clear();
    this.lastSentEatingByPlayer.clear();
    this.lastSentVomitDepositByPlayer.clear();
    this.status = "connecting";
    this.notifyStats();

    try {
      console.log(`🌐 [OnlineRoomClient] Connecting to: ${wsUrl}`);
      this.ws = new WebSocket(wsUrl);

      this.ws.onopen = () => {
        console.log(`✅ [OnlineRoomClient] Connected to universal room at: ${wsUrl}`);
        this.status = "connected";
        this.notifyStats();

        // Send join room request with all local players currently active on this client
        let activeLocalPlayers: Array<{ localPlayerId: string; name?: string; prefabId?: string; spawnPos?: { x: number; y: number; z?: number } }> = [];
        if (this.getLocalPlayers) {
          activeLocalPlayers = this.getLocalPlayers();
        } else {
          activeLocalPlayers = Array.from(this.localPlayers.values()).map(p => ({
            localPlayerId: p.localPlayerId,
            prefabId: p.prefabId,
            name: !isReservedOrArchetypeName(p.name)
              ? p.name
              : (p.localPlayerId === "keyboard" && this.hasCustomName && !isReservedOrArchetypeName(this.playerName)
                ? this.playerName.trim()
                : undefined),
          }));
        }

        this.ws?.send(JSON.stringify({
          type: "join_room",
          name: this.hasCustomName ? this.playerName : undefined,
          prefabId: activeLocalPlayers[0]?.prefabId,
          preferredMapId: this.preferredMapId,
          clientProfile: { isMobile: this.isMobileClient },
          localPlayers: activeLocalPlayers.map(p => ({
            localPlayerId: p.localPlayerId,
            name: p.name,
            prefabId: p.prefabId,
            hasPickedCharacter: Boolean(p.prefabId),
          })),
        }));

        this.startPingLoop();
        this.startReliableRetryLoop();
      };

      this.ws.onmessage = (event: MessageEvent) => {
        try {
          const raw = typeof event.data === "string" ? event.data : event.data.toString();
          const msg = JSON.parse(raw);
          this.lastServerMessageTime = Date.now();

          if (msg.type === "room_welcome") {
            this.clientId = msg.clientId;
            this.notifyStats();
            return;
          }

          if (msg.type === "room_joined") {
            this.clientId = msg.clientId;
            this.playerNumber = msg.playerNumber || 1;
            if (msg.color) this.assignedColor = msg.color;
            if (typeof msg.mapId === "string" && msg.mapId.length > 0) {
              this.currentMapId = msg.mapId;
            } else if (typeof msg.arena?.mapId === "string" && msg.arena.mapId.length > 0) {
              this.currentMapId = msg.arena.mapId;
            }
            if (msg.hostClientId !== undefined) this.hostClientId = msg.hostClientId;
            if (msg.hostName !== undefined) this.hostName = msg.hostName;
            if (msg.name) {
              const serverIsCustom = !isReservedOrArchetypeName(msg.name);
              if (serverIsCustom) {
                this.playerName = msg.name.trim();
                this.hasCustomName = true;
              } else if (!(this.hasCustomName && !isReservedOrArchetypeName(this.playerName))) {
                this.playerName = resolvePlayerDisplayName(msg.name, this.playerNumber);
              }
            }

            if (Array.isArray(msg.registeredPlayers)) {
              for (const reg of msg.registeredPlayers) {
                this.localPlayers.set(reg.localPlayerId, {
                  ...reg,
                  spawnEpoch: reg.spawnEpoch ?? 1,
                  awaitingSpawnConfirm: false,
                });
                this.onPlayerRegistered?.(reg);
              }
            }
            // An empty registeredPlayers list means this client is still choosing its creature:
            // never fabricate a placeholder character.

            this.notifyStats();

            this.onJoined?.({
              clientId: msg.clientId,
              playerNumber: msg.playerNumber,
              name: msg.name,
              color: msg.color || this.assignedColor,
              mapId: this.currentMapId,
              hostClientId: this.hostClientId,
              hostName: this.hostName,
              arena: msg.arena,
            });
            return;
          }

          if (msg.type === "map_changed") {
            if (typeof msg.mapId === "string" && msg.mapId.length > 0) {
              this.currentMapId = msg.mapId;
            }
            if (msg.hostClientId !== undefined) this.hostClientId = msg.hostClientId;
            if (msg.hostName !== undefined) this.hostName = msg.hostName;
            this.latestGhostSnapshot = null;
            if (Array.isArray(msg.relocatedPlayers)) {
              for (const loc of msg.relocatedPlayers) {
                if (loc.clientId && loc.clientId === this.clientId && loc.localPlayerId) {
                  const prev = this.localPlayers.get(loc.localPlayerId);
                  if (prev) {
                    prev.spawnPos = { x: loc.x, y: loc.y, z: loc.z };
                    if (typeof loc.spawnEpoch === "number") {
                      prev.spawnEpoch = loc.spawnEpoch;
                    }
                    prev.awaitingSpawnConfirm = false;
                  }
                }
              }
            }
            this.onMapChanged?.({
              mapId: this.currentMapId,
              hostClientId: this.hostClientId,
              hostName: this.hostName,
              arena: msg.arena,
              relocatedPlayers: msg.relocatedPlayers,
              worldSnapshot: msg.worldSnapshot,
            });
            this.notifyStats();
            return;
          }

          if (msg.type === "room_host_changed") {
            this.hostClientId = msg.hostClientId ?? null;
            this.hostName = msg.hostName ?? null;
            if (typeof msg.mapId === "string" && msg.mapId.length > 0) {
              this.currentMapId = msg.mapId;
            }
            this.onHostChanged?.({
              hostClientId: this.hostClientId,
              hostName: this.hostName,
              mapId: this.currentMapId,
            });
            this.notifyStats();
            return;
          }

          if (msg.type === "player_added") {
            const isFirstRegistration = this.localPlayers.size === 0 ||
              Array.from(this.localPlayers.values()).every((e) => !e.spawnPos);
            this.localPlayers.set(msg.localPlayerId, {
              ...msg,
              spawnEpoch: msg.spawnEpoch ?? 1,
              awaitingSpawnConfirm: false,
            });
            // First creature picked after joining empty-handed: adopt its authoritative slot as this client's identity
            if ((msg.localPlayerId === "keyboard" || isFirstRegistration) && typeof msg.playerNumber === "number") {
              this.playerNumber = msg.playerNumber;
              if (msg.color) this.assignedColor = msg.color;
            }
            this.onPlayerRegistered?.(msg);
            this.notifyStats();
            return;
          }

          if (msg.type === "character_presence") {
            this.lastServerMessageTime = Date.now();
            if (msg.event && msg.event.eventId) {
              if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                try {
                  this.ws.send(JSON.stringify({ type: "character_presence_ack", eventIds: [msg.event.eventId] }));
                } catch (_) {}
              }
              this.onCharacterPresence?.(msg.event);
            }
            return;
          }

          if (msg.type === "spawn_confirmed") {
            const prev = this.localPlayers.get(msg.localPlayerId);
            this.localPlayers.set(msg.localPlayerId, {
              ...(prev || {}),
              ...msg,
              spawnEpoch: msg.spawnEpoch ?? ((prev?.spawnEpoch ?? 1) + 1),
              awaitingSpawnConfirm: false,
            });
            this.onSpawnConfirmed?.(msg);
            return;
          }

          this.lastServerMessageTime = Date.now();

          if (msg.type === "player_removed") {
            this.localPlayers.delete(msg.localPlayerId);
            this.onPlayerRemoved?.(msg.localPlayerId);
            return;
          }

          if (msg.type === "player_left") {
            if (Array.isArray(msg.removedCharIds)) {
              for (const charId of msg.removedCharIds) {
                this.onPlayerLeft?.(charId);
              }
            }
            if (typeof msg.playerCount === "number") {
              this.playerCount = msg.playerCount;
            }
            this.notifyStats();
            return;
          }

          if (msg.type === "pong") {
            const rtt = Math.round(performance.now() - msg.clientTimestamp);
            this.pingMs = Math.max(1, rtt);
            this.notifyStats();
            return;
          }

          if (msg.type === "server_ping") {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
              try {
                this.ws.send(JSON.stringify({
                  type: "server_pong",
                  pingId: msg.pingId,
                  serverSentAt: msg.serverSentAt,
                  clientPingMs: this.pingMs,
                }));
              } catch (_) {}
            }
            return;
          }

          if (msg.type === "connection_quality") {
            const q: OnlineConnectionQuality =
              msg.quality === "critical" || msg.quality === "poor" ? msg.quality : "good";
            this.connectionQuality = q;
            this.connectionWarningReason = typeof msg.reason === "string" ? msg.reason : null;
            this.kickCountdownMs = typeof msg.kickInMs === "number" ? Math.max(0, msg.kickInMs) : null;
            this._serverQualityOverrideUntilMs = Date.now() + 3000;
            this.onConnectionQualityChange?.({
              quality: q,
              pingMs: typeof msg.pingMs === "number" ? msg.pingMs : this.pingMs,
              reason: this.connectionWarningReason,
              kickInMs: this.kickCountdownMs,
            });
            this.notifyStats();
            return;
          }

          if (msg.type === "kicked") {
            const kickReason =
              typeof msg.reason === "string" && msg.reason.trim().length > 0
                ? msg.reason.trim()
                : "Disconnected due to poor connection.";
            const kickCode = typeof msg.code === "string" ? msg.code : "poor_connection";
            console.warn(`🚨 [OnlineRoomClient] Kicked by server (${kickCode}): ${kickReason}`);
            this._wasKicked = true;
            this.lastKickReason = kickReason;
            this.connectionQuality = "critical";
            this.connectionWarningReason = kickReason;
            this.kickCountdownMs = null;
            this.stopPingLoop();
            this.stopReliableRetryLoop();
            const wsRef = this.ws;
            this.ws = null;
            this.localPlayers.clear();
            this.unacknowledgedActions.clear();
            this.unacknowledgedGrappleAcks.clear();
            this.clientId = null;
            this.status = "disconnected";
            if (wsRef) {
              try {
                if (wsRef.readyState === WebSocket.OPEN || wsRef.readyState === WebSocket.CONNECTING) {
                  wsRef.close(4001, kickReason.slice(0, 120));
                }
              } catch (_) {}
            }
            this.onKicked?.({
              code: kickCode,
              reason: kickReason,
              pingMs: typeof msg.pingMs === "number" ? msg.pingMs : this.pingMs,
            });
            this.notifyStats();
            return;
          }

          if (msg.type === "grab_result") {
            this.onGrabResult?.(msg);
            return;
          }

          if (msg.type === "reliable_action_ack") {
            if (Array.isArray(msg.actionIds)) {
              this.acknowledgeActions(msg.actionIds);
              this.notifyStats();
            }
            return;
          }

          if (msg.type === "grapple_state_event") {
            if (msg.event) {
              this.onGrappleStateEvents?.([msg.event]);
            }
            return;
          }

          if (msg.type === "pc_server_snapshot") {
            const prevPlayerCount = this.playerCount;
            const prevUnacked = this.unacknowledgedActions.size;
            if (typeof msg.playerCount === "number") {
              this.playerCount = msg.playerCount;
            }

            if (msg.snapshot) {
              msg.snapshot.rttMs = this.pingMs;
              this.latestGhostSnapshot = msg.snapshot;

              if (Array.isArray(msg.snapshot.ackActionIds)) {
                this.acknowledgeActions(msg.snapshot.ackActionIds);
              }

              if (Array.isArray(msg.snapshot.contestedGrabEvents) && msg.snapshot.contestedGrabEvents.length > 0) {
                for (const ev of msg.snapshot.contestedGrabEvents) {
                  this.unacknowledgedContestedAcks.add(ev.eventId);
                }
                this.onContestedGrabEvents?.(msg.snapshot.contestedGrabEvents);
              }

              if (Array.isArray(msg.snapshot.objectDeletionEvents) && msg.snapshot.objectDeletionEvents.length > 0) {
                for (const ev of msg.snapshot.objectDeletionEvents) {
                  this.unacknowledgedObjectDeletionAcks.add(ev.eventId);
                  this.unacknowledgedConsumedObjectIds.delete(ev.objectId);
                }
              }

              const activeGrappleIds = new Set<string>(
                Array.isArray(msg.snapshot.grappleStateEvents)
                  ? msg.snapshot.grappleStateEvents.map((e: any) => e.eventId)
                  : []
              );
              for (const ackId of Array.from(this.unacknowledgedGrappleAcks)) {
                if (!activeGrappleIds.has(ackId)) {
                  this.unacknowledgedGrappleAcks.delete(ackId);
                }
              }
              if (msg.snapshot.clockSync) {
                this.onClockSync?.(msg.snapshot.clockSync);
              }

              this.onSnapshotReceived?.(msg.snapshot);

              if (Array.isArray(msg.snapshot.grappleStateEvents) && msg.snapshot.grappleStateEvents.length > 0) {
                this.onGrappleStateEvents?.(msg.snapshot.grappleStateEvents);
              }
            }

            if (msg.worldSnapshot) {
              this.onWorldSnapshotReceived?.(msg.worldSnapshot);
            }

            if (this.playerCount !== prevPlayerCount || this.unacknowledgedActions.size !== prevUnacked) {
              this.notifyStats();
            }
            return;
          }
        } catch (err) {
          console.warn("[OnlineRoomClient] Error parsing message:", err);
        }
      };

      this.ws.onclose = (event: CloseEvent) => {
        console.warn(`⚠️ [OnlineRoomClient] Disconnected (code: ${event.code}, reason: "${event.reason || "none"}")`);
        this.status = "disconnected";
        this.stopPingLoop();
        this.stopReliableRetryLoop();
        this.notifyStats();
        if (!this._intentionalDisconnect && !this._wasKicked) {
          this.onUnexpectedClose?.({ code: event.code, reason: event.reason || "" });
        }
      };

      this.ws.onerror = (err) => {
        console.error("[OnlineRoomClient] WebSocket error event:", err);
        this.status = "error";
        this.notifyStats();
      };
    } catch (err) {
      console.error("[OnlineRoomClient] Connect exception:", err);
      this.status = "error";
      this.notifyStats();
    }
  }

  public disconnect(): void {
    this._intentionalDisconnect = true;
    this.stopPingLoop();
    this.stopReliableRetryLoop();
    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({
            type: "leave_room",
            clientId: this.clientId,
          }));
        }
        this.ws.close();
      } catch (_) {}
      this.ws = null;
    }
    this.localPlayers.clear();
    this.unacknowledgedActions.clear();
    this.unacknowledgedGrappleAcks.clear();
    this.lastSentEatingByPlayer.clear();
    this.lastSentVomitDepositByPlayer.clear();
    this.clientId = null;
    this.status = "disconnected";
    this.notifyStats();
  }

  public getServerCharId(localPlayerId: string = "keyboard"): string {
    const reg = this.localPlayers.get(localPlayerId);
    if (reg) return reg.serverCharId;
    if (this.clientId && (localPlayerId === this.clientId || localPlayerId.startsWith(`${this.clientId}:`))) {
      return localPlayerId;
    }
    if (localPlayerId === "keyboard" || !localPlayerId) return this.clientId || "keyboard";
    return this.clientId ? `${this.clientId}:${localPlayerId}` : localPlayerId;
  }

  private resolveNetTargetId(ent: any): string | null {
    if (!ent) return null;
    if (ent.isCharacter) {
      return (
        ent.serverCharId ||
        (ent.isDummy ? ent.id : "") ||
        (ent.playerId && ent.playerId !== "keyboard" && !String(ent.playerId).startsWith("gamepad-")
          ? ent.playerId
          : "") ||
        ent.id ||
        null
      );
    }
    return ent.id ?? null;
  }

  public addPlayer(localPlayerId: string, name?: string, spawnPos?: { x: number; y: number; z?: number }, prefabId?: string): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      const isCustom = !isReservedOrArchetypeName(name);
      this.ws.send(JSON.stringify({
        type: "add_player",
        localPlayerId,
        name: isCustom ? name!.trim() : undefined,
        spawnPos,
        prefabId,
      }));
    } catch (_) {}
  }

  public markAwaitingSpawnConfirm(localPlayerId: string = "keyboard"): void {
    const entry = this.localPlayers.get(localPlayerId);
    if (entry) {
      entry.awaitingSpawnConfirm = true;
      entry.spawnPos = undefined;
    }
  }

  public sendSwitchCharacter(localPlayerId: string, prefabId: string, respawnPos?: { x: number; y: number; z?: number }): void {
    const entry = this.localPlayers.get(localPlayerId);
    if (entry) {
      entry.prefabId = prefabId;
      entry.awaitingSpawnConfirm = true;
      entry.spawnPos = undefined;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({
        type: "switch_character",
        localPlayerId,
        serverCharId: this.getServerCharId(localPlayerId),
        prefabId,
        respawnPos,
      }));
    } catch (_) {}
  }

  public isRoomHost(): boolean {
    return Boolean(this.clientId && this.hostClientId && this.clientId === this.hostClientId);
  }

  public requestMapChange(mapId: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify({
        type: "change_map",
        mapId,
      }));
      return true;
    } catch (_) {
      return false;
    }
  }

  public removePlayer(localPlayerId: string): void {
    this.localPlayers.delete(localPlayerId);
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({
        type: "remove_player",
        localPlayerId,
      }));
    } catch (_) {}
  }

  /**
   * Streams local player inputs to the server along with local character & object telemetry.
   * Enables the authoritative server to maintain locked coordinates and velocity for each local character.
   */
  public sendPlayerInput(
    localPlayerIdOrPacket: string | PlayerInputPacket,
    packetOrCharacter?: PlayerInputPacket | any,
    characterOrObjects?: any,
    objects?: any[]
  ): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      let localPlayerId: string;
      let packet: PlayerInputPacket;
      let character: any;
      let actualObjects: any[] | undefined = objects;

      if (typeof localPlayerIdOrPacket === "string") {
        localPlayerId = localPlayerIdOrPacket;
        packet = packetOrCharacter;
        character = characterOrObjects;
      } else {
        localPlayerId = "keyboard";
        packet = localPlayerIdOrPacket;
        character = packetOrCharacter;
        actualObjects = characterOrObjects;
      }

      const serverCharId = this.getServerCharId(localPlayerId);
      packet.playerId = serverCharId;

      const isCustomCharacter = Boolean(character?.hasCustomName && !isReservedOrArchetypeName(character?.name));
      const fallbackPlayerName = `Player ${character?.playerNumber || this.playerNumber || 1}`;
      if (isCustomCharacter) {
        packet.playerName = character.name.trim();
      } else if (localPlayerId === "keyboard" && this.hasCustomName && !isReservedOrArchetypeName(this.playerName)) {
        packet.playerName = this.playerName.trim();
      } else {
        packet.playerName = fallbackPlayerName;
      }

      const reliableActions = this.unacknowledgedActions.size > 0
        ? Array.from(this.unacknowledgedActions.values())
        : undefined;

      // The client must not send any position information until its position has been corrected
      // and it is fully connected and registered with an authoritative spawn position,
      // and NOT while dead/awaiting authoritative server spawn confirmation!
      const localReg = this.localPlayers.get(localPlayerId);
      const isSpawnAligned = Boolean(localReg && localReg.spawnPos && !localReg.awaitingSpawnConfirm);
      const isAwaitingRespawn = Boolean(
        character?.isAwaitingRespawn ||
        character?.isDying ||
        character?.isAwaitingCharacterSelect ||
        (character as any)?.awaitingServerSpawnConfirm
      );

      const isLaserFiringNow = Boolean(character?.laserModule ? (character.laserModule.enabled && character.laserModule.isFiring) : character?.isLaserFiring);

      const hasUrgentPayload =
        (reliableActions !== undefined && reliableActions.length > 0) ||
        this.unacknowledgedConsumedObjectIds.size > 0 ||
        this.unacknowledgedContestedAcks.size > 0 ||
        this.unacknowledgedObjectDeletionAcks.size > 0 ||
        this.unacknowledgedDeathRespawnAcks.size > 0 ||
        this.unacknowledgedGrappleAcks.size > 0;

      const inputSig = [
        Number((packet.moveX ?? 0).toFixed(2)),
        Number((packet.moveY ?? 0).toFixed(2)),
        packet.isSprinting ? 1 : 0,
        packet.isJumpHeld ? 1 : 0,
        packet.isGrabHeld ? 1 : 0,
        packet.isAiming ? 1 : 0,
        packet.isLockHeld ? 1 : 0,
        (packet as any).isFlightAscendHeld ? 1 : 0,
        (packet as any).isFlightDescendHeld ? 1 : 0,
        (packet as any).isBraking ? 1 : 0,
        (packet as any).locomotionMode ?? "",
        isLaserFiringNow ? 1 : 0,
        (packet as any).isUsingItem ? 1 : 0,
        (packet as any).isVomitDepositing ? 1 : 0,
      ].join("|");
      const inputChanged = this._lastSentInputSigByPlayer.get(localPlayerId) !== inputSig;
      const bufferedBytes = this.ws.bufferedAmount || 0;

      // Outbound backpressure guard: never flood a backed-up socket with stale telemetry
      // so ping/server_pong replies can clear promptly.
      if (bufferedBytes > 16384 && !hasUrgentPayload) {
        return;
      }

      // Mobile / congested steady-state uplink pacing: 30Hz when inputs are unchanged,
      // instant 60Hz whenever inputs change or urgent actions/ACKs are pending.
      if (
        (this.isMobileClient || this.pingMs >= 180 || bufferedBytes > 4096) &&
        !hasUrgentPayload &&
        !inputChanged
      ) {
        const count = (this._inputSendCounterByPlayer.get(localPlayerId) ?? 0) + 1;
        this._inputSendCounterByPlayer.set(localPlayerId, count);
        if (count % 2 !== 0) {
          return;
        }
      }
      this._lastSentInputSigByPlayer.set(localPlayerId, inputSig);

      // Priority message on laser start/stop transitions so remote clients never miss a firing edge
      const prevLaserFiring = this.lastSentLaserFiringByPlayer.get(localPlayerId) ?? false;
      if (isLaserFiringNow !== prevLaserFiring) {
        this.lastSentLaserFiringByPlayer.set(localPlayerId, isLaserFiringNow);
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(JSON.stringify({
              type: "laser_fire_state",
              localPlayerId,
              serverCharId,
              isFiring: isLaserFiringNow,
              laserAimX: character?.laserAimTarget ? Number(character.laserAimTarget.x.toFixed(3)) : undefined,
              laserAimY: character?.laserAimTarget ? Number(character.laserAimTarget.y.toFixed(3)) : undefined,
              laserPowerFraction: typeof character?.laserPowerFraction === "number" ? Number(character.laserPowerFraction.toFixed(2)) : undefined,
              timestamp: Date.now(),
            }));
          } catch (_) {}
        }
      }

      // Priority message on eating start/stop transitions (mirrors laser_fire_state)
      const isEatingNow = Boolean(character?.isUsingItem && character?.canConsumeHeldObject?.());
      const activeEatObj = character?.heldObject || character?.grappledTarget || character?.telekineticTarget || null;
      const activeEatTargetId = activeEatObj ? this.resolveNetTargetId(activeEatObj) : null;
      const prevEat = this.lastSentEatingByPlayer.get(localPlayerId) ?? { isEating: false, targetObjectId: null };
      if (isEatingNow !== prevEat.isEating || (isEatingNow && activeEatTargetId !== prevEat.targetObjectId)) {
        this.lastSentEatingByPlayer.set(localPlayerId, {
          isEating: isEatingNow,
          targetObjectId: isEatingNow ? activeEatTargetId : null,
        });
        const targetIdForMsg = isEatingNow ? activeEatTargetId : (activeEatTargetId || prevEat.targetObjectId);
        const refObj =
          activeEatObj && targetIdForMsg && this.resolveNetTargetId(activeEatObj) === targetIdForMsg
            ? activeEatObj
            : (targetIdForMsg && Array.isArray(actualObjects)
              ? actualObjects.find((o) => o && o.id === targetIdForMsg) ?? null
              : null);
        const remainingEnergyJoules =
          refObj?.consumableModule && !refObj.consumableModule.isConsumed
            ? Number(refObj.consumableModule.getRemainingEnergy(refObj.properties).toFixed(1))
            : undefined;
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(JSON.stringify({
              type: "eat_state",
              localPlayerId,
              serverCharId,
              isEating: isEatingNow,
              targetObjectId: targetIdForMsg,
              remainingEnergyJoules,
              tick: packet.tick ?? 0,
              timestamp: Date.now(),
            }));
          } catch (_) {}
        }
      }

      // Priority message on barf-ball deposit start/stop transitions
      const isDepNow = Boolean(character?.isVomitDepositing);
      const activeBarfObj = character?.heldObject?.id?.startsWith("vomit_glob_")
        ? character.heldObject
        : (character?.grappledTarget?.id?.startsWith("vomit_glob_") ? character.grappledTarget : null);
      const activeGlobId = activeBarfObj?.id ?? null;
      const prevDep = this.lastSentVomitDepositByPlayer.get(localPlayerId) ?? { isDepositing: false, globId: null };
      if (isDepNow !== prevDep.isDepositing || (isDepNow && activeGlobId !== prevDep.globId)) {
        this.lastSentVomitDepositByPlayer.set(localPlayerId, {
          isDepositing: isDepNow,
          globId: isDepNow ? activeGlobId : null,
        });
        const globIdForMsg = isDepNow ? activeGlobId : (activeGlobId || prevDep.globId);
        const refBall =
          activeBarfObj && (!globIdForMsg || activeBarfObj.id === globIdForMsg)
            ? activeBarfObj
            : (globIdForMsg && Array.isArray(actualObjects)
              ? actualObjects.find((o) => o && o.id === globIdForMsg) ?? null
              : null);
        const ballEnergyJoules =
          refBall?.consumableModule && !refBall.consumableModule.isConsumed
            ? Number(refBall.consumableModule.getRemainingEnergy(refBall.properties).toFixed(1))
            : undefined;
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(JSON.stringify({
              type: "vomit_deposit_state",
              localPlayerId,
              serverCharId,
              isDepositing: isDepNow,
              globId: globIdForMsg,
              rateWatts: typeof character?.vomitDepositRateWatts === "number" ? character.vomitDepositRateWatts : undefined,
              targetCapEnergy: character?.vomitDepositTargetCapEnergy ?? null,
              ballEnergyJoules,
              tick: packet.tick ?? 0,
              timestamp: Date.now(),
            }));
          } catch (_) {}
        }
      }

      const charTelemetry = (character && isSpawnAligned && !isAwaitingRespawn) ? {
        id: serverCharId,
        prefabId: character.prefabId || "prefab_player",
        name: packet.playerName,
        spawnEpoch: (character as any).confirmedSpawnEpoch || localReg?.spawnEpoch || undefined,
        x: Number((character.position?.x ?? 0).toFixed(3)),
        y: Number((character.position?.y ?? 0).toFixed(3)),
        z: Number((character.position?.z ?? 0).toFixed(3)),
        vx: Number((character.velocity?.x ?? 0).toFixed(3)),
        vy: Number((character.velocity?.y ?? 0).toFixed(3)),
        vz: Number(((character.hasVerticalVelocity ? character.verticalVelocity : 0) ?? 0).toFixed(3)),
        surfaceZ: Number((character.supportingSurfaceHeight ?? 0).toFixed(3)),
        isGrounded: character.isRestingOnSurface || (character.position?.z ?? 0) <= 0.005,
        radius: Number((character.colliderRadius ?? 0.44).toFixed(3)),
        visualSpriteRadius: character.visualSpriteRadius !== undefined ? Number(character.visualSpriteRadius.toFixed(3)) : undefined,
        mass: Number((character.mass ?? 1.2).toFixed(3)),
        color: character.playerColor || character.color,
        isClimbing: Boolean(character.isClimbing),
        isAboveWalls: Boolean(character.isAboveWalls),
        facingAngle: Number((character.facingAngle ?? 0).toFixed(4)),
        locomotionMode: character.locomotionMode,
        isBraking: Boolean(character.isBraking),
        isDying: Boolean(character.isDying),
        angX: character.rollModule ? Number(character.rollModule.angularVelocity.x.toFixed(3)) : undefined,
        angY: character.rollModule ? Number(character.rollModule.angularVelocity.y.toFixed(3)) : undefined,
        angZ: character.rollModule ? Number(character.rollModule.angularVelocity.z.toFixed(3)) : undefined,
        isActivelyFlying: Boolean(character.flightModule?.enabled && character.flightModule?.isActivelyFlying),
        flightEnabled: character.flightModule ? Boolean(character.flightModule.enabled) : undefined,
        flightWaveVz: character.flightModule ? Number((character.flightModule.appliedWaveVz ?? 0).toFixed(4)) : undefined,
        flightWaveOffsetZ: character.flightModule ? Number((character.flightModule.appliedWaveOffsetZ ?? 0).toFixed(4)) : undefined,
        heldObjectId: (!character.hasDiedAwaitingNewPickup && !(character as any).isAwaitingRespawn && character.heldObject) ? this.resolveNetTargetId(character.heldObject) : null,
        isHolding: (!character.hasDiedAwaitingNewPickup && !(character as any).isAwaitingRespawn) && Boolean(character.heldObject),
        grappledTargetId: (!character.hasDiedAwaitingNewPickup && !(character as any).isAwaitingRespawn && character.grappledTarget) ? this.resolveNetTargetId(character.grappledTarget) : null,
        telekineticTargetId: (!character.hasDiedAwaitingNewPickup && !(character as any).isAwaitingRespawn && character.telekineticTarget) ? this.resolveNetTargetId(character.telekineticTarget) : null,
        tkIsGroundedHold: character.telekinesisModule ? Boolean(character.telekinesisModule.isGroundedHold) : undefined,
        tkIsMovementDisabled: character.telekinesisModule ? Boolean(character.telekinesisModule.isMovementDisabled) : undefined,
        tkTargetHoldZ: character.telekinesisModule && character.telekinesisModule.targetHoldZ !== null && character.telekinesisModule.targetHoldZ !== undefined
          ? Number(character.telekinesisModule.targetHoldZ.toFixed(3))
          : null,
        tkAimX: character.telekineticAimPos ? Number(character.telekineticAimPos.x.toFixed(3)) : undefined,
        tkAimY: character.telekineticAimPos ? Number(character.telekineticAimPos.y.toFixed(3)) : undefined,
        isUsingItem: Boolean(character.isUsingItem),
        isExhausted: character.energyPool ? Boolean(character.energyPool.isExhausted) : undefined,
        isLaserAiming: Boolean(character.isLaserAiming),
        isLaserFiring: isLaserFiringNow,
        laserAimX: character.laserAimTarget ? Number(character.laserAimTarget.x.toFixed(3)) : undefined,
        laserAimY: character.laserAimTarget ? Number(character.laserAimTarget.y.toFixed(3)) : undefined,
        laserPowerFraction: typeof character.laserPowerFraction === "number" ? Number(character.laserPowerFraction.toFixed(2)) : undefined,
        lastVisualPunchTime: character.meleeModule ? character.meleeModule.lastVisualPunchTime : undefined,
        visualPunchDirX: character.meleeModule ? Number(character.meleeModule.lastVisualPunchDir.x.toFixed(3)) : undefined,
        visualPunchDirY: character.meleeModule ? Number(character.meleeModule.lastVisualPunchDir.y.toFixed(3)) : undefined,
      } : undefined;

      // Only stream telemetry for objects that this specific local character has authority over
      // (held in hands, telekinetically controlled, or actively grappled).
      // Never stream objects that are consumed or depleted, or if character has died and not picked up a new item!
      const canStreamHeld = isSpawnAligned && !character?.hasDiedAwaitingNewPickup && !(character as any)?.isAwaitingRespawn;
      const myHeldObjects = (canStreamHeld && Array.isArray(actualObjects) && actualObjects.length > 0)
        ? actualObjects.filter((obj) => {
            if (obj.consumableModule && obj.consumableModule.isConsumed) return false;
            const isHandHeld = Boolean(obj.isHeld && (obj.heldBy === character || character?.heldObject === obj));
            const isTkControlled = Boolean(character?.telekineticTarget === obj);
            const isGrappledObj = Boolean(character?.grappledTarget === obj);
            return isHandHeld || isTkControlled || isGrappledObj;
          })
        : [];

      const objTelemetry = myHeldObjects.length > 0 ? myHeldObjects.map((obj) => {
        const isHandHeld = Boolean(obj.isHeld && (obj.heldBy === character || character?.heldObject === obj));
        const isTkControlled = Boolean(character?.telekineticTarget === obj);
        const isGrappled = Boolean(character?.grappledTarget === obj);
        return {
          id: obj.id,
          name: obj.name,
          x: Number(obj.position.x.toFixed(3)),
          y: Number(obj.position.y.toFixed(3)),
          z: Number(obj.position.z.toFixed(3)),
          vx: Number(obj.velocity.x.toFixed(3)),
          vy: Number(obj.velocity.y.toFixed(3)),
          vz: Number((obj.hasVerticalVelocity ? obj.verticalVelocity : 0).toFixed(3)),
          surfaceZ: Number((obj.supportingSurfaceHeight ?? 0).toFixed(3)),
          isGrounded: obj.isRestingOnSurface || obj.position.z <= 0.005,
          radius: obj.colliderRadius,
          color: obj.color,
          shape: obj.visualShape,
          isHeld: isHandHeld,
          heldBy: isHandHeld ? serverCharId : null,
          grappledBy: isGrappled ? serverCharId : null,
          telekinesedBy: isTkControlled ? serverCharId : null,
          gunFacingAngle: (obj.gunModule && (obj as any).facingAngle !== undefined)
            ? Number(((obj as any).facingAngle).toFixed(4))
            : undefined,
          isAboveWalls: obj.isAboveWalls,
          angX: obj.rollModule ? Number(obj.rollModule.angularVelocity.x.toFixed(3)) : undefined,
          angY: obj.rollModule ? Number(obj.rollModule.angularVelocity.y.toFixed(3)) : undefined,
          angZ: obj.rollModule ? Number(obj.rollModule.angularVelocity.z.toFixed(3)) : undefined,
          isSleeping: obj.isSleeping,
          consumableTag: obj.consumableModule?.tag,
          remainingEnergyJoules: obj.consumableModule ? Number(obj.consumableModule.getRemainingEnergy(obj.properties).toFixed(1)) : undefined,
          totalEnergyJoules: obj.consumableModule ? Number(obj.consumableModule.getTotalEnergy(obj.properties).toFixed(1)) : undefined,
        };
      }) : undefined;

      const consumedObjectIds = this.unacknowledgedConsumedObjectIds.size > 0
        ? Array.from(this.unacknowledgedConsumedObjectIds.values())
        : undefined;

      const ackContestedEventIds = this.unacknowledgedContestedAcks.size > 0
        ? Array.from(this.unacknowledgedContestedAcks.values())
        : undefined;

      const ackObjectDeletionEventIds = this.unacknowledgedObjectDeletionAcks.size > 0
        ? Array.from(this.unacknowledgedObjectDeletionAcks.values())
        : undefined;

      const ackDeathRespawnEventIds = this.unacknowledgedDeathRespawnAcks.size > 0
        ? Array.from(this.unacknowledgedDeathRespawnAcks.values())
        : undefined;

      const ackGrappleEventIds = this.unacknowledgedGrappleAcks.size > 0
        ? Array.from(this.unacknowledgedGrappleAcks.values())
        : undefined;

      this.ws.send(JSON.stringify({
        type: "player_input",
        localPlayerId,
        serverCharId,
        packet,
        character: charTelemetry,
        objects: objTelemetry,
        consumedObjectIds,
        reliableActions,
        ackContestedEventIds,
        ackObjectDeletionEventIds,
        ackDeathRespawnEventIds,
        ackGrappleEventIds,
      }));
    } catch (err) {
      const nowMs = Date.now();
      if (nowMs - ((this as any)._lastSendErrLogMs ?? 0) > 2000) {
        (this as any)._lastSendErrLogMs = nowMs;
        console.warn("[OnlineRoomClient] sendPlayerInput failed:", err);
      }
    }
  }

  public acknowledgeDeathRespawn(eventId: string): void {
    if (eventId) {
      this.unacknowledgedDeathRespawnAcks.add(eventId);
    }
  }

  public acknowledgeGrappleEvent(eventId: string): void {
    if (!eventId) return;
    this.unacknowledgedGrappleAcks.add(eventId);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify({
          type: "grapple_state_ack",
          clientId: this.clientId,
          serverCharId: this.getServerCharId("keyboard"),
          eventIds: [eventId],
        }));
      } catch (_) {}
    }
  }

  public renamePlayer(newName: string, localPlayerId: string = "keyboard"): void {
    const trimmed = newName.trim();
    if (!trimmed) return;
    if (localPlayerId === "keyboard") {
      this.hasCustomName = !isReservedOrArchetypeName(trimmed);
      this.playerName = resolvePlayerDisplayName(trimmed, this.playerNumber);
    }
    const entry = this.localPlayers.get(localPlayerId);
    if (entry) entry.name = trimmed;
    this.notifyStats();
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify({
        type: "rename_player",
        localPlayerId,
        serverCharId: this.getServerCharId(localPlayerId),
        name: trimmed,
      }));
    } catch (_) {}
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this._lastPingLoopTickMs = Date.now();
    this.pingInterval = setInterval(() => {
      const nowMs = Date.now();
      const prevLoopMs = this._lastPingLoopTickMs;
      this._lastPingLoopTickMs = nowMs;

      // If the browser throttled timers (e.g., mobile wake / background stall), grant a short
      // wake grace window and send a fresh probe instead of disconnecting immediately.
      if (prevLoopMs > 0 && nowMs - prevLoopMs > 2500) {
        this._wakeGraceUntilMs = Math.max(this._wakeGraceUntilMs, nowMs + 3500);
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.lastPingSentAt = performance.now();
          try {
            this.ws.send(JSON.stringify({
              type: "ping",
              clientTimestamp: this.lastPingSentAt,
              reportedPingMs: this.pingMs,
            }));
          } catch (_) {}
        }
        return;
      }

      const silenceMs = this.lastServerMessageTime > 0 ? nowMs - this.lastServerMessageTime : 0;

      // Check for silent connection loss (12 seconds without any server message, outside wake grace)
      if (this.status === "connected" && this.lastServerMessageTime > 0 && silenceMs > 12000 && nowMs >= this._wakeGraceUntilMs) {
        console.warn("⚠️ [OnlineRoomClient] Server connection lost (heartbeat timeout). Evicting room session.");
        this.lastKickReason = "Connection lost (no response from server).";
        this.disconnect();
        this.onUnexpectedClose?.({ code: 4002, reason: this.lastKickReason });
        return;
      }

      // Local fallback quality warning when server hasn't sent a recent quality update
      if (this.status === "connected" && nowMs > this._serverQualityOverrideUntilMs) {
        let localQ: OnlineConnectionQuality = "good";
        let localReason: string | null = null;
        if (this.pingMs >= 1500 || silenceMs >= 7500) {
          localQ = "critical";
          localReason = silenceMs >= 7500
            ? "Connection stalled — waiting for server"
            : `Critical ping (${this.pingMs} ms)`;
        } else if (this.pingMs >= 350 || silenceMs >= 3500) {
          localQ = "poor";
          localReason = silenceMs >= 3500
            ? "Unstable connection — packets delayed"
            : `Unstable connection (${this.pingMs} ms ping)`;
        }
        if (localQ !== this.connectionQuality || localReason !== this.connectionWarningReason) {
          this.connectionQuality = localQ;
          this.connectionWarningReason = localReason;
          this.kickCountdownMs = null;
          this.notifyStats();
        }
      }

      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.lastPingSentAt = performance.now();
        try {
          this.ws.send(JSON.stringify({
            type: "ping",
            clientTimestamp: this.lastPingSentAt,
            reportedPingMs: this.pingMs,
          }));
        } catch (_) {}
      }
    }, 1000);
  }

  private stopPingLoop(): void {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  private startReliableRetryLoop(): void {
    this.stopReliableRetryLoop();
    this.reliableRetryInterval = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const now = performance.now();
      for (const action of this.unacknowledgedActions.values()) {
        if (now - ((action as any)._lastSentMs ?? 0) >= 45) {
          (action as any)._lastSentMs = now;
          try {
            const actLocalPid = action.playerId && action.playerId.includes(":") ? action.playerId.split(":")[1] : "keyboard";
            this.ws.send(JSON.stringify({
              type: "reliable_action",
              action,
              serverCharId: action.playerId || this.getServerCharId(actLocalPid),
              localPlayerId: actLocalPid,
            }));
          } catch (_) {}
        }
      }
      if (this.unacknowledgedGrappleAcks.size > 0) {
        try {
          this.ws.send(JSON.stringify({
            type: "grapple_state_ack",
            clientId: this.clientId,
            serverCharId: this.getServerCharId("keyboard"),
            eventIds: Array.from(this.unacknowledgedGrappleAcks),
          }));
        } catch (_) {}
      }
    }, 50);
  }

  private stopReliableRetryLoop(): void {
    if (this.reliableRetryInterval) {
      clearInterval(this.reliableRetryInterval);
      this.reliableRetryInterval = null;
    }
  }
}
