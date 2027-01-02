import { OnlineRoomClient, type OnlineRoomStats } from "./OnlineRoomClient.js";
import type { GameLoop } from "../engine/GameLoop.js";
import { Character } from "../character/Character.js";
import type { GameObject } from "../engine/GameObject.js";
import type { PlayerInputPacket } from "../engine/physics/StateHistoryBuffer.js";
import type { GhostSnapshot, GrappleStateEvent, CharacterPresenceEvent } from "./RelayClient.js";
import { OnlineHudController } from "./OnlineHudController.js";
import { LocalPlayerNetReconciler } from "./reconcilers/LocalPlayerNetReconciler.js";
import { RemotePlayerNetReconciler } from "./reconcilers/RemotePlayerNetReconciler.js";
import { ConsumableNetReconciler } from "./reconcilers/ConsumableNetReconciler.js";
import { GrabIntentArbiter } from "../character/capabilities/GrabIntentArbiter.js";
import { TelekinesisCapability } from "../character/capabilities/TelekinesisCapability.js";
import { GrappleCapability } from "../character/capabilities/GrappleCapability.js";
import { BulletManager } from "../engine/bullet/BulletManager.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "../engine/PlayerNamePolicy.js";
import { PLAYER_COLORS } from "../engine/PlayerManager.js";
import { prefabManager } from "../engine/prefab/PrefabManager.js";
import { sceneSpawnerManager } from "../engine/spawner/SceneSpawnerManager.js";
import {
  getSavedPlayerHandle,
  savePlayerHandle,
  type OnlineUsernamePrompt,
  type OnlineUsernamePromptRequest,
} from "../ui/OnlineUsernamePrompt.js";
import { SnapshotDeltaDecoder } from "./SnapshotDeltaCodec.js";

export interface OnlineSessionDOMElements {
  badgeStatus: HTMLElement | null;
  connectBtn: HTMLElement | null;
  statusPill: HTMLElement | null;
  pingDisplay: HTMLElement | null;
  playerBadge: HTMLElement | null;
  nameDisplay: HTMLElement | null;
  mySlot: HTMLElement | null;
  myName: HTMLElement | null;
  rttCurrent: HTMLElement | null;
  playersCount: HTMLElement | null;
  rosterList: HTMLElement | null;
  persistentPingHud?: HTMLElement | null;
  persistentPingVal?: HTMLElement | null;
  leaderboardHud?: HTMLElement | null;
  leaderboardBody?: HTMLElement | null;
  connectionBanner?: HTMLElement | null;
  connectionBannerText?: HTMLElement | null;
  connectionBannerReconnect?: HTMLElement | null;
  connectionBannerDismiss?: HTMLElement | null;
  mobileReconnectBtn?: HTMLButtonElement | null;
  mobileReconnectBtnText?: HTMLElement | null;
  mobileMenuReconnectBtn?: HTMLButtonElement | null;
}

/**
 * OnlineSessionManager
 *
 * Encapsulates the online multiplayer networking session:
 * - Connects and coordinates OnlineRoomClient with GameLoop and PlayerManager
 * - Delegates HUD & UI roster updates to OnlineHudController
 * - Streams multi-character telemetry on 60Hz physics ticks
 * - Orchestrates authoritative server snapshot reconciliation across dedicated domain reconcilers
 *
 * Decouples all networking lifecycle and telemetry hooks out of main.ts.
 */
export class OnlineSessionManager {
  public client: OnlineRoomClient;
  private gameLoop: GameLoop | null = null;
  private dom: OnlineSessionDOMElements;
  private defaultCharacter: Character | null = null;
  private spawnAlignedPlayerIds: Set<string> = new Set<string>();
  private processedDeathRespawnEventIds: Set<string> = new Set<string>();
  private processedBulletIds: Set<string> = new Set<string>();
  private processedGrappleEventIds: Set<string> = new Set<string>();
  private latestGrappleSeqByGrappler: Map<string, number> = new Map<string, number>();
  /** Latest priority presence state per remote character (monotonic by spawnEpoch). */
  private remotePresence: Map<string, { epoch: number; state: "choosing" | "spawned" }> = new Map();
  private lastAppliedSnapshotSeq: number = 0;
  private promptedOnlinePlayerIds: Set<string> = new Set();
  private hasPromptedInitialOnlineSlot: boolean = false;
  private pendingInitialSlotUsername: { name: string; isCustom: boolean } | null = null;
  private deferredFirstJoinCallback: (() => void) | null = null;
  private sessionPromptController: OnlineUsernamePrompt | null = null;
  private pendingCoalescedSnapshot: GhostSnapshot | null = null;
  private pendingReconcileRafId: number | null = null;
  private lastFullReconcileMs: number = 0;
  private autoReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private autoReconnectAttempts: number = 0;
  private wasConnectedBeforePageHide: boolean = false;
  private snapshotDeltaDecoder = new SnapshotDeltaDecoder();
  private hasReceivedRoomJoined: boolean = false;
  private initialAddRetryTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

  private clearInitialAddRetry(localPlayerId?: string): void {
    if (localPlayerId !== undefined) {
      const timer = this.initialAddRetryTimers.get(localPlayerId);
      if (timer !== undefined) {
        clearTimeout(timer);
        this.initialAddRetryTimers.delete(localPlayerId);
      }
      return;
    }
    for (const timer of this.initialAddRetryTimers.values()) {
      clearTimeout(timer);
    }
    this.initialAddRetryTimers.clear();
  }

  private scheduleInitialAddPlayerRetry(localPlayerId: string, attempt: number = 1): void {
    this.clearInitialAddRetry(localPlayerId);
    const timer = setTimeout(() => {
      this.initialAddRetryTimers.delete(localPlayerId);
      const p = this.gameLoop?.playerManager?.players.get(localPlayerId);
      if (!p) return;
      if (this.gameLoop?.activeMode !== "online") {
        (p.character as any).isAwaitingInitialServerAdd = false;
        (p.character as any).isAwaitingCharacterSelect = false;
        return;
      }
      if (!(p.character as any).isAwaitingInitialServerAdd || this.spawnAlignedPlayerIds.has(localPlayerId)) {
        return;
      }
      if (this.client.status === "connected") {
        this.client.addPlayer(
          p.id,
          this.resolveCustomPlayerName(p.id, p.character),
          undefined,
          p.character.prefabId || "prefab_player"
        );
        if (attempt < 3) {
          this.scheduleInitialAddPlayerRetry(localPlayerId, attempt + 1);
        } else {
          console.warn(`⚠️ [OnlineSession] add_player retry limit reached for ${localPlayerId}; clearing awaiting select fallback`);
          (p.character as any).isAwaitingCharacterSelect = false;
          (p.character as any).isAwaitingInitialServerAdd = false;
        }
      } else {
        (p.character as any).isAwaitingCharacterSelect = false;
      }
    }, 1000);
    this.initialAddRetryTimers.set(localPlayerId, timer);
  }

  private clearCoalescedSnapshot(): void {
    this.pendingCoalescedSnapshot = null;
    if (this.pendingReconcileRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.pendingReconcileRafId);
    }
    this.pendingReconcileRafId = null;
    this.lastFullReconcileMs = 0;
  }

  private clearAutoReconnect(): void {
    if (this.autoReconnectTimer !== null) {
      clearTimeout(this.autoReconnectTimer);
      this.autoReconnectTimer = null;
    }
  }

  public setUsernamePrompt(prompt: OnlineUsernamePrompt): void {
    this.sessionPromptController = prompt;
  }

  private resetUsernamePromptSessionState(): void {
    this.promptedOnlinePlayerIds.clear();
    this.hasPromptedInitialOnlineSlot = false;
    this.pendingInitialSlotUsername = null;
    this.deferredFirstJoinCallback = null;
    this.gameLoop?.playerManager?.clearPendingOnlineUsernames();
    this.sessionPromptController?.cancelAll();
  }

  private predictNextOnlineSlot(extraOffset: number = 0): { playerNumber: number; color: string } {
    const used = new Set<number>();
    const ghostChars = this.client.latestGhostSnapshot?.characters;
    if (Array.isArray(ghostChars)) {
      for (const ch of ghostChars) {
        if (ch.isDummy || ch.role === "dummy" || ch.id === "dummy-1" || ch.controllerType === "none") continue;
        if (typeof ch.playerNumber === "number" && ch.playerNumber > 0) {
          used.add(ch.playerNumber);
        }
      }
    }
    for (const lp of this.client.localPlayers.values()) {
      if (typeof lp.playerNumber === "number" && lp.playerNumber > 0) {
        used.add(lp.playerNumber);
      }
    }
    let nextNum = 1;
    let remaining = extraOffset;
    while (true) {
      if (!used.has(nextNum)) {
        if (remaining <= 0) break;
        remaining--;
      }
      nextNum++;
    }
    const color = PLAYER_COLORS[(nextNum - 1) % PLAYER_COLORS.length];
    return { playerNumber: nextNum, color };
  }

  public getPreferredLocalMapId?: () => string;
  public onAuthoritativeMapSync?: (info: {
    mapId: string;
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
  }) => void;
  public onRoomHostChanged?: () => void;

  public applyOnlineUsername(
    localPlayerId: string,
    rawName: string,
    isCustom: boolean,
    fallbackPlayerNumber?: number
  ): string {
    const reg = this.client.localPlayers.get(localPlayerId);
    const p = this.gameLoop?.playerManager?.players.get(localPlayerId);
    const pNum =
      reg?.playerNumber ??
      p?.playerNumber ??
      fallbackPlayerNumber ??
      this.client.playerNumber ??
      1;
    const resolved = isCustom ? rawName.trim() : `Player ${pNum}`;

    if (p) {
      p.name = resolved;
      p.character.name = resolved;
      p.character.hasCustomName = isCustom;
    }

    const firstLocal = this.gameLoop?.playerManager?.players.values().next().value;
    const isPrimary =
      localPlayerId === "keyboard" ||
      !this.gameLoop?.playerManager?.players.size ||
      firstLocal?.id === localPlayerId;
    const localJoinOrder =
      this.gameLoop?.playerManager?.getOrAssignLocalJoinOrder(localPlayerId) ??
      (isPrimary ? 1 : 2);

    if (isPrimary) {
      this.client.playerName = resolved;
      this.client.hasCustomName = isCustom;
      if (this.gameLoop?.playerManager?.baseCharacter) {
        this.gameLoop.playerManager.baseCharacter.name = resolved;
        this.gameLoop.playerManager.baseCharacter.hasCustomName = isCustom;
      }
      if (this.defaultCharacter) {
        this.defaultCharacter.name = resolved;
        this.defaultCharacter.hasCustomName = isCustom;
      }
      if (this.dom.nameDisplay) {
        this.dom.nameDisplay.textContent = resolved;
      }
      if (this.dom.myName) {
        this.dom.myName.textContent = resolved;
      }
    }
    savePlayerHandle(localJoinOrder, resolved, isCustom);

    if (this.client.status === "connected" && this.client.localPlayers.has(localPlayerId)) {
      this.client.renamePlayer(resolved, localPlayerId);
    }
    this.gameLoop?.playerManager?.onPlayersChanged?.();
    this.refreshHud();
    return resolved;
  }

  constructor(client: OnlineRoomClient, dom: OnlineSessionDOMElements) {
    this.client = client;
    this.dom = dom;
    this.bindClientCallbacks();

    this.dom.connectionBannerDismiss?.addEventListener("click", () => {
      this.client.clearKickNotice();
    });
    this.dom.connectionBannerReconnect?.addEventListener("click", () => {
      this.reconnect();
    });
    this.dom.mobileReconnectBtn?.addEventListener("click", () => {
      this.reconnect();
    });
    this.dom.mobileMenuReconnectBtn?.addEventListener("click", () => {
      this.reconnect();
    });

    // Ensure prompt cleanup when closing the tab or navigating away
    window.addEventListener("beforeunload", () => {
      if (this.client.status === "connected" || this.client.status === "connecting") {
        this.disconnect();
      }
    });
    window.addEventListener("pagehide", (ev) => {
      if (this.client.status === "connected" || this.client.status === "connecting") {
        if ((ev as PageTransitionEvent).persisted) {
          this.wasConnectedBeforePageHide = true;
        }
        this.disconnect();
      }
    });
    window.addEventListener("pageshow", () => {
      if (this.wasConnectedBeforePageHide && this.gameLoop?.activeMode === "online") {
        this.wasConnectedBeforePageHide = false;
        this.reconnect();
      } else {
        this.wasConnectedBeforePageHide = false;
      }
    });
  }

  public setGameLoop(gameLoop: GameLoop, defaultCharacter?: Character): void {
    this.gameLoop = gameLoop;
    if (defaultCharacter) {
      this.defaultCharacter = defaultCharacter;
    }
    this.setupPlayerManagerHooks();
  }

  /**
   * Connects to the online universal room, pre-populating active local players.
   */
  public connect(): void {
    this.clearCoalescedSnapshot();
    this.clearAutoReconnect();
    this.clearInitialAddRetry();
    this.hasReceivedRoomJoined = false;
    this.snapshotDeltaDecoder.reset();
    this.resetUsernamePromptSessionState();
    this.spawnAlignedPlayerIds.clear();
    this.processedBulletIds.clear();
    this.processedGrappleEventIds.clear();
    this.latestGrappleSeqByGrappler.clear();
    this.remotePresence.clear();
    this.lastAppliedSnapshotSeq = 0;
    (this.dom as any)._lastStatsSig = "";
    if (this.dom.rosterList) {
      (this.dom.rosterList as any)._lastSig = "";
    }
    if (this.gameLoop) {
      this.gameLoop.lastAppliedObjectSeq = -1;
      this.gameLoop.deletedConsumableIds?.clear();
      this.gameLoop.historyBuffer.clear();
      (this.gameLoop as any)._authoritativeGrappleEvents?.clear?.();
      (this.gameLoop as any)._currentSnapshotSeq = 0;
    }
    this.client.localPlayers.clear();
    if (this.gameLoop?.playerManager) {
      this.gameLoop.playerManager.isOnlineMode = true;
      for (const ch of this.gameLoop.allCharacters) {
        (ch as any)._isInOnlineMode = true;
        (ch as any).awaitingServerSpawnConfirm = true;
        (ch as any).confirmedSpawnEpoch = 0;
        (ch as any)._lastReconciledAckedTick = 0;
        ch.velocity.x = 0;
        ch.velocity.y = 0;
        if (ch.hasVerticalVelocity) ch.verticalVelocity = 0;
        if (ch.rollModule) {
          ch.rollModule.angularVelocity.x = 0;
          ch.rollModule.angularVelocity.y = 0;
          ch.rollModule.angularVelocity.z = 0;
        }
        if (ch.healthModule && !(ch as any).isServerEntity) {
          ch.healthModule.isServerAuthoritativeOnly = true;
        }
      }
      if (this.gameLoop.playerManager.baseCharacter) {
        const base = this.gameLoop.playerManager.baseCharacter;
        (base as any)._isInOnlineMode = true;
        (base as any).awaitingServerSpawnConfirm = true;
        (base as any).confirmedSpawnEpoch = 0;
        (base as any)._lastReconciledAckedTick = 0;
        base.velocity.x = 0;
        base.velocity.y = 0;
        if (base.hasVerticalVelocity) base.verticalVelocity = 0;
        if (base.rollModule) {
          base.rollModule.angularVelocity.x = 0;
          base.rollModule.angularVelocity.y = 0;
          base.rollModule.angularVelocity.z = 0;
        }
      }
      for (const p of this.gameLoop.playerManager.players.values()) {
        const ch = p.character as any;
        if (ch.isDying || ch.isAwaitingRespawn || (ch.isAwaitingCharacterSelect && !ch.isAwaitingInitialServerAdd)) continue;
        this.client.localPlayers.set(p.id, {
          localPlayerId: p.id,
          serverCharId: p.id === "keyboard"
            ? (this.client.clientId || "keyboard")
            : `${this.client.clientId || "client"}:${p.id}`,
          playerNumber: p.playerNumber,
          color: p.color,
          name: this.resolveCustomPlayerName(p.id, p.character) || `Player ${p.playerNumber}`,
          prefabId: p.character.prefabId || "prefab_player",
        });
      }
    }
    sceneSpawnerManager.resetTimers();
    if (this.gameLoop?.objects) {
      for (let i = this.gameLoop.objects.length - 1; i >= 0; i--) {
        const obj = this.gameLoop.objects[i];
        if (obj.isRuntimeSpawned) {
          for (const ch of this.gameLoop.allCharacters) {
            if (ch.heldObject === obj) ch.heldObject = null;
            if (ch.grappledTarget === obj) GrappleCapability.releaseGrapple(ch);
            if (ch.telekineticTarget === obj) TelekinesisCapability.releaseTarget(ch);
          }
          obj.isHeld = false;
          obj.heldBy = null;
          (obj as any).grappledBy = null;
          (obj as any).telekinesedBy = null;
          this.gameLoop.objects.splice(i, 1);
          if (Array.isArray((this.gameLoop.arena as any)?.entities)) {
            const eIdx = (this.gameLoop.arena as any).entities.indexOf(obj);
            if (eIdx !== -1) {
              (this.gameLoop.arena as any).entities.splice(eIdx, 1);
            }
          }
          continue;
        }
        (obj as any)._isInOnlineMode = true;
        if (obj.healthModule && !(obj as any).isServerEntity) {
          obj.healthModule.isServerAuthoritativeOnly = true;
        }
      }
    }

    this.client.preferredMapId = this.getPreferredLocalMapId?.() || "quarry";
    this.client.connect();

    // If socket was already open, notify server of local players
    if (this.client.status === "connected" && this.gameLoop?.playerManager) {
      if (!this.gameLoop.playerManager.players.has("keyboard") && this.client.localPlayers.has("keyboard")) {
        this.client.removePlayer("keyboard");
        this.client.localPlayers.delete("keyboard");
      }
      for (const p of this.gameLoop.playerManager.players.values()) {
        const ch = p.character as any;
        if (ch.isDying || ch.isAwaitingRespawn || (ch.isAwaitingCharacterSelect && !ch.isAwaitingInitialServerAdd)) continue;
        this.client.addPlayer(
          p.id,
          this.resolveCustomPlayerName(p.id, p.character),
          undefined,
          p.character.prefabId || "prefab_player"
        );
      }
    }
  }

  public disconnect(): void {
    this.clearCoalescedSnapshot();
    this.clearAutoReconnect();
    this.clearInitialAddRetry();
    this.hasReceivedRoomJoined = false;
    this.snapshotDeltaDecoder.reset();
    this.autoReconnectAttempts = 0;
    this.resetUsernamePromptSessionState();
    this.spawnAlignedPlayerIds.clear();
    this.processedDeathRespawnEventIds.clear();
    this.processedBulletIds.clear();
    this.processedGrappleEventIds.clear();
    this.latestGrappleSeqByGrappler.clear();
    this.remotePresence.clear();
    this.lastAppliedSnapshotSeq = 0;
    (this.dom as any)._lastStatsSig = "";
    if (this.dom.rosterList) {
      (this.dom.rosterList as any)._lastSig = "";
    }
    if (this.gameLoop) {
      this.gameLoop.lastAppliedObjectSeq = -1;
      this.gameLoop.deletedConsumableIds?.clear();
      (this.gameLoop as any)._authoritativeGrappleEvents?.clear?.();
      (this.gameLoop as any)._currentSnapshotSeq = 0;
    }
    if (this.gameLoop?.playerManager) {
      this.gameLoop.playerManager.isOnlineMode = false;
    }
    if (this.gameLoop) {
      const charsToReset = new Set<Character>(this.gameLoop.allCharacters);
      if (this.gameLoop.playerManager?.baseCharacter) {
        charsToReset.add(this.gameLoop.playerManager.baseCharacter);
      }
      const activePlayers = Array.from(this.gameLoop.playerManager?.players.values() || []);
      for (const ch of charsToReset) {
        (ch as any)._isInOnlineMode = false;
        (ch as any)._serverVisibilityState = undefined;
        (ch as any).awaitingServerSpawnConfirm = false;
        (ch as any).isAwaitingInitialServerAdd = false;
        const isUnassignedBase =
          ch === this.gameLoop.playerManager?.baseCharacter &&
          !activePlayers.some((p) => p.character === ch);
        if ((!ch.isDying && !(ch as any).isAwaitingRespawn) || isUnassignedBase) {
          (ch as any).isAwaitingCharacterSelect = false;
        }
        if (ch.healthModule && !(ch as any).isRemotePlayer) {
          ch.healthModule.isServerAuthoritativeOnly = false;
        }
      }
      for (const obj of this.gameLoop.objects) {
        (obj as any)._isInOnlineMode = false;
        (obj as any)._serverVisibilityState = undefined;
        if (obj.healthModule) {
          obj.healthModule.isServerAuthoritativeOnly = false;
        }
      }
    }
    this.client.disconnect();
    if (this.dom.leaderboardHud && this.gameLoop?.activeMode !== "local") {
      this.dom.leaderboardHud.classList.add("hidden");
    }
    if (this.dom.leaderboardBody) {
      this.dom.leaderboardBody.innerHTML = "";
      (this.dom.leaderboardBody as any)._lastSig = "";
    }
  }

  public toggleConnect(): void {
    if (this.client.status === "connected") {
      this.disconnect();
    } else {
      this.connect();
    }
  }

  public reconnect(): void {
    this.clearAutoReconnect();
    this.autoReconnectAttempts = 0;
    if (this.client.status === "connected" || this.client.status === "connecting") {
      this.disconnect();
    }
    this.client.lastKickReason = null;
    this.connect();
    this.refreshHud();
  }

  public refreshHud(): void {
    this.updateStatsUI(this.client.getStats());
  }

  /**
   * Streams local inputs and character/held-object telemetry to the server on fixed tick.
   */
  public sendTickTelemetry(): void {
    if (!this.gameLoop || this.client.status !== "connected") return;

    const activePlayers = Array.from(this.gameLoop.players.values());
    if (activePlayers.length > 0) {
      for (const p of activePlayers) {
        const pkt: PlayerInputPacket = this.gameLoop.lastInputs.get(p.id) || {
          playerId: p.id,
          playerName: p.character.name || this.client.playerName,
          tick: this.gameLoop.currentTick,
          moveX: 0,
          moveY: 0,
          isSprinting: p.character.isSprinting ?? false,
          isJumpHeld: false,
          isGrabHeld: false,
          isLockHeld: false,
          isAiming: false,
        };
        // The client must not send any position information until its position has been corrected
        // and it is fully connected and registered with an authoritative spawn position,
        // and NOT while dead or awaiting server spawn confirmation.
        const isSpawnAligned =
          this.spawnAlignedPlayerIds.has(p.id) &&
          !p.character.isDying &&
          !(p.character as any).isAwaitingRespawn &&
          !(p.character as any).awaitingServerSpawnConfirm;
        const charToSend = isSpawnAligned ? p.character : undefined;
        const objsToSend = isSpawnAligned ? this.gameLoop.objects : undefined;
        this.client.sendPlayerInput(p.id, pkt, charToSend, objsToSend);
      }
    }
  }

  private findEntityById(id: string): GameObject | null {
    if (!this.gameLoop || !id) return null;
    const obj = this.gameLoop.objects.find((o) => o.id === id);
    if (obj) return obj;
    if (this.client.clientId) {
      if (id === this.client.clientId) {
        const kb =
          this.gameLoop.players.get("keyboard")?.character ||
          this.gameLoop.playerManager.baseCharacter;
        if (kb) return kb;
      } else if (id.startsWith(`${this.client.clientId}:`)) {
        const localPid = id.slice(this.client.clientId.length + 1);
        const lpChar = this.gameLoop.players.get(localPid)?.character;
        if (lpChar) return lpChar;
      }
    }
    return this.gameLoop.allCharacters.find(
      (c) => c.id === id || c.playerId === id || c.serverCharId === id
    ) || null;
  }

  private wireCharacterOnlineHooks(char: Character, localPlayerId: string): void {
    const isOnlineNow = Boolean(
      this.gameLoop?.activeMode === "online" || this.gameLoop?.playerManager?.isOnlineMode
    );
    (char as any)._isInOnlineMode = isOnlineNow;
    if (char.healthModule && !(char as any).isServerEntity) {
      char.healthModule.isServerAuthoritativeOnly = isOnlineNow || Boolean((char as any).isRemotePlayer);
    }
    (char as any)._onConsumableConsumed = (objId: string) => {
      this.client.unacknowledgedConsumedObjectIds.add(objId);
    };
    char.onRespawnPrefabSelected = (prefabId, respawnPos) => {
      if (this.gameLoop?.activeMode === "online" && this.client.status === "connected") {
        this.spawnAlignedPlayerIds.delete(localPlayerId);
        (char as any).awaitingServerSpawnConfirm = true;
        (char as any).isAwaitingRespawn = true;
        this.client.markAwaitingSpawnConfirm(localPlayerId);
        this.client.sendSwitchCharacter(localPlayerId, prefabId, respawnPos);
      }
    };
  }

  private setupPlayerManagerHooks(): void {
    if (!this.gameLoop?.playerManager) return;

    this.gameLoop.playerManager.onBeforePromptCharacterSelect = ({ playerId, localJoinOrder, slotIndex, proceed, onCancel }) => {
      if (this.gameLoop?.activeMode !== "online" || !this.sessionPromptController) {
        return false;
      }
      if (this.promptedOnlinePlayerIds.has(playerId)) {
        return false;
      }

      const pm = this.gameLoop.playerManager;
      if (pm.players.size === 0) {
        if (this.hasPromptedInitialOnlineSlot) {
          const initialChoice = this.pendingInitialSlotUsername || {
            name: `Player ${localJoinOrder}`,
            isCustom: false,
          };
          this.promptedOnlinePlayerIds.add(playerId);
          pm.setPendingOnlineUsername(playerId, initialChoice.name, initialChoice.isCustom);
          return false;
        }
        if (
          this.sessionPromptController.isOpen() ||
          this.client.status === "connecting" ||
          (this.client.status === "connected" && !this.hasReceivedRoomJoined)
        ) {
          this.deferredFirstJoinCallback = () => {
            const initialChoice = this.pendingInitialSlotUsername || {
              name: `Player ${localJoinOrder}`,
              isCustom: false,
            };
            this.promptedOnlinePlayerIds.add(playerId);
            pm.setPendingOnlineUsername(playerId, initialChoice.name, initialChoice.isCustom);
            proceed();
          };
          return true;
        }
      }

      const gpMatch = /^gamepad-(\d+)$/.exec(playerId);
      const targetGamepadIndex = gpMatch ? parseInt(gpMatch[1], 10) : (typeof slotIndex === "number" ? slotIndex : null);
      const deviceLabel =
        playerId === "keyboard"
          ? "Keyboard & Mouse"
          : targetGamepadIndex !== null
            ? `Controller #${targetGamepadIndex + 1}`
            : undefined;
      const predicted = this.predictNextOnlineSlot();
      const defaultUsername = getSavedPlayerHandle(localJoinOrder) || `Player ${localJoinOrder}`;

      this.sessionPromptController.enqueue({
        key: playerId,
        localPlayerId: playerId,
        localJoinOrder,
        onlineConnectionOrder: predicted.playerNumber,
        assignedColor: predicted.color,
        deviceLabel,
        defaultUsername,
        targetGamepadIndex,
        allowCancel: true,
        onSubmit: (rawName, isCustom) => {
          this.promptedOnlinePlayerIds.add(playerId);
          pm.setPendingOnlineUsername(playerId, rawName, isCustom);
          const resolved = isCustom ? rawName.trim() : `Player ${predicted.playerNumber}`;
          savePlayerHandle(localJoinOrder, resolved, isCustom);
          if (localJoinOrder === 1) {
            this.client.playerName = resolved;
            this.client.hasCustomName = isCustom;
            if (this.dom.nameDisplay) this.dom.nameDisplay.textContent = resolved;
            if (this.dom.myName) this.dom.myName.textContent = resolved;
          }
          proceed();
        },
        onCancel,
      });
      return true;
    };

    this.gameLoop.playerManager.onCharacterSelectCancelled = (playerId: string) => {
      if (!this.gameLoop?.playerManager.players.has(playerId)) {
        this.promptedOnlinePlayerIds.delete(playerId);
      }
    };

    const prevOnJoined = this.gameLoop.playerManager.onPlayerJoined;
    this.gameLoop.playerManager.onPlayerJoined = (player) => {
      this.pendingInitialSlotUsername = null;
      prevOnJoined?.(player);
      this.wireCharacterOnlineHooks(player.character, player.id);
      if (this.gameLoop?.activeMode === "online" && this.client.status === "connected") {
        if (player.id !== "keyboard" && !this.gameLoop!.playerManager.players.has("keyboard") && this.client.localPlayers.has("keyboard")) {
          this.client.removePlayer("keyboard");
          this.client.localPlayers.delete("keyboard");
        }
        const existingReg = this.client.localPlayers.get(player.id);
        this.spawnAlignedPlayerIds.delete(player.id);
        (player.character as any).awaitingServerSpawnConfirm = true;
        if (existingReg && existingReg.spawnPos) {
          player.character.serverCharId = existingReg.serverCharId;
          player.character.playerNumber = existingReg.playerNumber;
          player.character.color = existingReg.color;
          player.character.playerColor = existingReg.color;
          player.color = existingReg.color;
          player.playerNumber = existingReg.playerNumber;
          player.character.position.x = existingReg.spawnPos.x;
          player.character.position.y = existingReg.spawnPos.y;
          player.character.position.z = existingReg.spawnPos.z ?? 0;
          player.character.velocity.x = 0;
          player.character.velocity.y = 0;
          if (player.character.hasVerticalVelocity) player.character.verticalVelocity = 0;
          this.client.markAwaitingSpawnConfirm(player.id);
          this.client.sendSwitchCharacter(
            player.id,
            player.character.prefabId || "prefab_player"
          );
        } else {
          // Brand-new creature picked: keep it hidden & non-telemetry until the server confirms its spawn
          (player.character as any).isAwaitingCharacterSelect = true;
          (player.character as any).isAwaitingInitialServerAdd = true;
          this.client.addPlayer(
            player.id,
            this.resolveCustomPlayerName(player.id, player.character),
            undefined,
            player.character.prefabId || "prefab_player"
          );
          this.scheduleInitialAddPlayerRetry(player.id);
        }
      } else if (this.gameLoop?.activeMode === "online") {
        (player.character as any).isAwaitingInitialServerAdd = true;
      }
    };

    this.gameLoop.playerManager.onPlayerPrefabChanged = (player, prefabId) => {
      this.wireCharacterOnlineHooks(player.character, player.id);
      if (this.gameLoop?.activeMode === "online" && this.client.status === "connected") {
        const existingReg = this.client.localPlayers.get(player.id);
        if (existingReg) {
          this.spawnAlignedPlayerIds.delete(player.id);
          (player.character as any).awaitingServerSpawnConfirm = true;
          this.client.markAwaitingSpawnConfirm(player.id);
          this.client.sendSwitchCharacter(player.id, prefabId);
        }
      }
    };

    const prevOnRemoved = this.gameLoop.playerManager.onPlayerRemoved;
    this.gameLoop.playerManager.onPlayerRemoved = (playerId) => {
      this.clearInitialAddRetry(playerId);
      prevOnRemoved?.(playerId);
      if (this.gameLoop?.activeMode === "online" && this.client.status === "connected") {
        this.client.removePlayer(playerId);
      }
    };

    this.gameLoop.playerManager.onPriorityGrabRequested = (localPlayerId, _charId, targetObjectId) => {
      if (this.gameLoop?.activeMode === "online" && this.client.status === "connected") {
        this.client.sendGrabRequest(localPlayerId, targetObjectId);
      }
    };
  }

  private bindClientCallbacks(): void {
    this.client.getLocalPlayers = () => {
      const list: Array<{ localPlayerId: string; name?: string; prefabId?: string; spawnPos?: { x: number; y: number; z?: number } }> = [];
      if (this.gameLoop?.playerManager) {
        for (const p of this.gameLoop.playerManager.players.values()) {
          // Players still choosing (dead / awaiting respawn) have no server character yet;
          // they get one via switch_character once they pick.
          const ch = p.character as any;
          if (ch.isDying || ch.isAwaitingRespawn || (ch.isAwaitingCharacterSelect && !ch.isAwaitingInitialServerAdd)) continue;
          list.push({
            localPlayerId: p.id,
            name: this.resolveCustomPlayerName(p.id, p.character),
            prefabId: p.character.prefabId || "prefab_player",
          });
        }
      }
      return list;
    };

    this.client.onStatsChange = (stats: OnlineRoomStats) => {
      this.updateStatsUI(stats);
    };

    this.client.onKicked = () => {
      this.clearCoalescedSnapshot();
      this.clearAutoReconnect();
      this.clearInitialAddRetry();
      this.hasReceivedRoomJoined = false;
      this.snapshotDeltaDecoder.reset();
      this.autoReconnectAttempts = 0;
      this.resetUsernamePromptSessionState();
      this.spawnAlignedPlayerIds.clear();
      this.processedDeathRespawnEventIds.clear();
      this.processedGrappleEventIds.clear();
      this.latestGrappleSeqByGrappler.clear();
      this.remotePresence.clear();
      this.lastAppliedSnapshotSeq = 0;
      if (this.gameLoop) {
        (this.gameLoop as any)._authoritativeGrappleEvents?.clear?.();
        (this.gameLoop as any)._currentSnapshotSeq = 0;
        if (this.gameLoop.playerManager) {
          this.gameLoop.playerManager.isOnlineMode = false;
        }
        const charsToReset = new Set<Character>(this.gameLoop.allCharacters);
        if (this.gameLoop.playerManager?.baseCharacter) {
          charsToReset.add(this.gameLoop.playerManager.baseCharacter);
        }
        const activePlayers = Array.from(this.gameLoop.playerManager?.players.values() || []);
        for (const ch of charsToReset) {
          (ch as any)._isInOnlineMode = false;
          (ch as any).awaitingServerSpawnConfirm = false;
          (ch as any).isAwaitingInitialServerAdd = false;
          const isUnassignedBase =
            ch === this.gameLoop.playerManager?.baseCharacter &&
            !activePlayers.some((p) => p.character === ch);
          if ((!ch.isDying && !(ch as any).isAwaitingRespawn) || isUnassignedBase) {
            (ch as any).isAwaitingCharacterSelect = false;
          }
          if (ch.healthModule && !(ch as any).isRemotePlayer) {
            ch.healthModule.isServerAuthoritativeOnly = false;
          }
        }
        for (const obj of this.gameLoop.objects) {
          (obj as any)._isInOnlineMode = false;
          if (obj.healthModule) {
            obj.healthModule.isServerAuthoritativeOnly = false;
          }
        }
      }
    };

    this.client.onUnexpectedClose = () => {
      if (this.gameLoop?.activeMode !== "online") return;
      if (this.autoReconnectAttempts >= 3 || this.autoReconnectTimer !== null) return;
      const delays = [1000, 2000, 4000];
      const delayMs = delays[Math.min(this.autoReconnectAttempts, delays.length - 1)];
      this.autoReconnectAttempts += 1;
      console.warn(`🔄 [OnlineSession] Unexpected close — auto-reconnecting in ${delayMs}ms (attempt ${this.autoReconnectAttempts}/3)`);
      this.autoReconnectTimer = setTimeout(() => {
        this.autoReconnectTimer = null;
        if (this.gameLoop?.activeMode === "online" && this.client.status !== "connected" && this.client.status !== "connecting") {
          this.connect();
        }
      }, delayMs);
    };

    this.client.onJoined = (info) => {
      this.clearAutoReconnect();
      this.autoReconnectAttempts = 0;
      this.handleJoined(info);
    };

    this.client.onMapChanged = (info) => {
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.clearCoalescedSnapshot();
        this.snapshotDeltaDecoder.reset();
        this.lastAppliedSnapshotSeq = 0;
        this.processedBulletIds.clear();
        this.processedGrappleEventIds.clear();
        this.latestGrappleSeqByGrappler.clear();
        BulletManager.getInstance().clear();
        this.gameLoop.historyBuffer.clear();
        for (const ch of this.gameLoop.allCharacters) {
          (ch as any)._lastReconciledAckedTick = 0;
        }
        this.gameLoop.lastAppliedObjectSeq = -1;
        this.gameLoop.deletedConsumableIds?.clear();
        (this.gameLoop as any)._currentSnapshotSeq = 0;
        this.onAuthoritativeMapSync?.({
          mapId: info.mapId,
          arena: info.arena,
          relocatedPlayers: info.relocatedPlayers,
        });
        this.onRoomHostChanged?.();
      }
    };

    this.client.onHostChanged = () => {
      this.onRoomHostChanged?.();
    };

    this.client.onPlayerRegistered = (info) => {
      this.handlePlayerRegistered(info);
    };

    this.client.onSpawnConfirmed = (info) => {
      this.handleSpawnConfirmed(info);
    };

    this.client.onPlayerRemoved = (localPlayerId: string) => {
      this.spawnAlignedPlayerIds.delete(localPlayerId);
      if (this.gameLoop?.playerManager?.players.has(localPlayerId)) {
        if (localPlayerId === "keyboard") {
          this.gameLoop.playerManager.removeKeyboardPlayer();
        } else if (localPlayerId.startsWith("gamepad-")) {
          const slot = parseInt(localPlayerId.replace("gamepad-", ""), 10);
          if (!isNaN(slot)) {
            this.gameLoop.playerManager.removeGamepadPlayer(slot);
          }
        }
      }
    };

    this.client.onPlayerLeft = (charId: string) => {
      this.handlePlayerLeft(charId);
    };

    this.client.onClockSync = (sync) => {
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.gameLoop.applyClockSync(sync);
      }
    };

    this.client.onContestedGrabEvents = (events) => {
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.handleContestedGrabEvents(events);
      }
    };

    this.client.onGrabResult = (result) => {
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.handleGrabResult(result);
      }
    };

    this.client.onGrappleStateEvents = (events) => {
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.handleGrappleStateEvents(events);
      }
    };

    this.client.onCharacterPresence = (event) => {
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.handleCharacterPresence(event);
      }
    };

    this.client.onSnapshotReceived = (snapshot: GhostSnapshot) => {
      const decoded = this.snapshotDeltaDecoder.decodeInPlace(snapshot);
      if (!decoded) return;
      if (this.gameLoop && this.gameLoop.activeMode === "online") {
        this.handleSnapshotReceived(snapshot);
      }
    };
  }

  private handleContestedGrabEvents(events: import("../server/ContestedGrabArbiter.js").ContestedGrabResult[]): void {
    if (!this.gameLoop || !Array.isArray(events) || events.length === 0) return;

    for (const ev of events) {
      console.log(`⚡ [OnlineSession] Contested Grab Arbitration Event: Winner=${ev.winnerPlayerId}, Losers=[${ev.loserPlayerIds.join(", ")}], Object=${ev.targetObjectId}, Reason=${ev.reason}`);

      // Identify if any local player on this client machine lost the contest
      for (const p of this.gameLoop.players.values()) {
        const localChar = p.character;
        const matchesLoser = ev.loserPlayerIds.some((loserId) =>
          loserId === p.id ||
          loserId === localChar.playerId ||
          loserId === localChar.serverCharId ||
          (this.client.clientId !== null && (loserId === this.client.clientId || loserId === `${this.client.clientId}:${p.id}`))
        );

        if (matchesLoser) {
          // Explicit authoritative loser notification: immediately drop/release the target locally if held/grappled/telekinesed
          if (localChar.heldObject && localChar.heldObject.id === ev.targetObjectId) {
            const held = localChar.heldObject;
            held.isHeld = false;
            held.heldBy = null;
            held.wakeUp();
            localChar.heldObject = null;
          }
          if (localChar.grappledTarget && localChar.grappledTarget.id === ev.targetObjectId) {
            GrappleCapability.releaseGrapple(localChar);
          }
          if (localChar.telekineticTarget && localChar.telekineticTarget.id === ev.targetObjectId) {
            TelekinesisCapability.releaseTarget(localChar);
          }
        }

        const matchesWinner =
          ev.winnerPlayerId === p.id ||
          ev.winnerPlayerId === localChar.playerId ||
          ev.winnerPlayerId === localChar.serverCharId ||
          (this.client.clientId !== null && (ev.winnerPlayerId === this.client.clientId || ev.winnerPlayerId === `${this.client.clientId}:${p.id}`));

        if (matchesWinner && !localChar.isDying && !(localChar as any).isAwaitingRespawn) {
          // Confirm local possession of winning target if not already holding it
          const targetObj = this.findEntityById(ev.targetObjectId);
          if (
            targetObj &&
            localChar.heldObject !== targetObj &&
            localChar.grappledTarget !== targetObj &&
            localChar.telekineticTarget !== targetObj
          ) {
            localChar.hasDiedAwaitingNewPickup = false;
            GrabIntentArbiter.executeGrab(localChar, targetObj, this.gameLoop.arena.wallHeight);
          }
        }
      }
    }
  }

  private handleGrabResult(data: {
    type?: string;
    targetObjectId: string;
    playerId?: string;
    winnerPlayerId?: string;
    eventId?: string;
    tick?: number;
    loserPlayerId?: string;
    loserPlayerIds?: string[];
    success?: boolean;
    grabMode?: "pickup" | "grapple" | "telekinesis";
  }): void {
    if (!this.gameLoop) return;
    const targetObj = this.findEntityById(data.targetObjectId);
    if (!targetObj) return;
    (targetObj as any)._swapIgnoreUntilMs = 0;
    (targetObj as any)._swapIgnorePartnerId = null;
    (targetObj as any)._swapIgnoreCharId = null;

    const winnerId = data.playerId || data.winnerPlayerId;
    if (!winnerId) return;

    const applyGrabMode = (char: Character, target: GameObject) => {
      char.hasDiedAwaitingNewPickup = false;
      if (char.heldObject === target || char.grappledTarget === target || char.telekineticTarget === target) {
        return;
      }
      // Clear any stale exclusive references to `target` from any other character on this client
      for (const other of this.gameLoop!.allCharacters) {
        if (other === char) continue;
        if (other.heldObject === target) other.heldObject = null;
        if (other.grappledTarget === target) GrappleCapability.releaseGrapple(other);
        if (other.telekineticTarget === target) TelekinesisCapability.releaseTarget(other);
      }
      if (target.isHeld && target.heldBy && target.heldBy !== char) {
        target.isHeld = false;
        target.heldBy = null;
      }
      if (data.grabMode === "pickup") {
        if (char.heldObject && char.heldObject !== target) {
          char.heldObject.isHeld = false;
          char.heldObject.heldBy = null;
          char.heldObject = null;
        }
        char.pickupModule?.pickup(char, target);
        char.heldObject = target;
        (char as any)._heldAttachedAtMs = performance.now();
        target.isHeld = true;
        target.heldBy = char;
        const relPos = char.calculateHeldObjectPosition(this.gameLoop!.arena);
        target.position.x = relPos.x;
        target.position.y = relPos.y;
        target.position.z = relPos.z;
      } else if (data.grabMode === "grapple") {
        if (char.grappleModule) {
          char.grappleModule.grapple(char, target);
        } else {
          char.grappledTarget = target;
          (target as any).grappledBy = char;
          (char as any)._grappleAttachedAtMs = performance.now();
        }
      } else if (data.grabMode === "telekinesis") {
        TelekinesisCapability.grabTarget(char, target);
      } else {
        GrabIntentArbiter.executeGrab(char, target, this.gameLoop!.arena.wallHeight);
      }
    };

    // Check if winner is one of our local characters
    let localWinnerChar: Character | null = null;
    const isForeignClientPrefix =
      Boolean(this.client.clientId && winnerId.startsWith("client_") && winnerId !== this.client.clientId && !winnerId.startsWith(`${this.client.clientId}:`));
    if (!isForeignClientPrefix) {
      for (const p of this.gameLoop.players.values()) {
        const localChar = p.character;
        const isWinner =
          winnerId === p.id ||
          winnerId === localChar.playerId ||
          winnerId === localChar.serverCharId ||
          (this.client.clientId !== null && (winnerId === this.client.clientId || winnerId === `${this.client.clientId}:${p.id}`));
        if (isWinner) {
          localWinnerChar = localChar;
          break;
        }
      }
      if (!localWinnerChar && this.gameLoop.players.size === 0) {
        const baseChar = this.gameLoop.playerManager.baseCharacter;
        if (
          winnerId === "keyboard" ||
          winnerId === baseChar.playerId ||
          winnerId === baseChar.serverCharId ||
          (this.client.clientId !== null && winnerId === this.client.clientId)
        ) {
          localWinnerChar = baseChar;
        }
      }
    }

    if (localWinnerChar) {
      if (localWinnerChar.isDying || (localWinnerChar as any).isAwaitingRespawn) {
        return;
      }
      applyGrabMode(localWinnerChar, targetObj);
    } else {
      // Remote player won or local client lost
      for (const p of this.gameLoop.players.values()) {
        if (p.character.heldObject === targetObj) {
          p.character.heldObject = null;
        }
        if (p.character.grappledTarget === targetObj) {
          GrappleCapability.releaseGrapple(p.character);
        }
        if (p.character.telekineticTarget === targetObj) {
          TelekinesisCapability.releaseTarget(p.character);
        }
      }
      if (this.gameLoop.playerManager.baseCharacter.heldObject === targetObj) {
        this.gameLoop.playerManager.baseCharacter.heldObject = null;
      }

      // Attach to remote winning character strictly from remotePlayers (never matching unprefixed local IDs)
      const remWinner = Array.from(this.gameLoop.playerManager.remotePlayers.values()).find(
        (c) =>
          c.playerId === winnerId ||
          c.serverCharId === winnerId ||
          c.id === winnerId
      );
      if (remWinner && !remWinner.isDying && !(remWinner as any).isAwaitingRespawn) {
        applyGrabMode(remWinner, targetObj);
      }
    }
  }

  private updateStatsUI(stats: OnlineRoomStats): void {
    OnlineHudController.updateStatsUI(this.dom, this.client, this.gameLoop, stats);
  }

  private handleJoined(info: {
    clientId: string;
    playerNumber: number;
    name: string;
    color: string;
    mapId?: string;
    hostClientId?: string | null;
    hostName?: string | null;
    arena?: { width: number; height: number; wallHeight: number; tileGrid: number[][]; mapId?: string };
  }): void {
    console.log(`🌐 [OnlineSession] Joined universal room as ${info.name} (P${info.playerNumber}) with color ${info.color}`);
    this.hasReceivedRoomJoined = true;
    const joinedMapId = info.mapId || info.arena?.mapId;
    if (joinedMapId && this.onAuthoritativeMapSync) {
      this.onAuthoritativeMapSync({ mapId: joinedMapId, arena: info.arena });
    } else if (info.arena && this.gameLoop?.arena) {
      const arena = this.gameLoop.arena;
      if (typeof info.arena.width === "number" && info.arena.width > 0) arena.width = info.arena.width;
      if (typeof info.arena.height === "number" && info.arena.height > 0) arena.height = info.arena.height;
      if (typeof info.arena.wallHeight === "number") arena.wallHeight = info.arena.wallHeight;
      if (Array.isArray(info.arena.tileGrid) && info.arena.tileGrid.length > 0) {
        arena.tileGrid = info.arena.tileGrid.map((row) => [...row]);
        arena.rows = arena.tileGrid.length;
        arena.cols = arena.tileGrid[0]?.length ?? Math.floor(arena.width / arena.tileSize);
        arena.rebuildWalls();
      } else {
        arena.cols = Math.floor(arena.width / arena.tileSize);
        arena.rows = Math.floor(arena.height / arena.tileSize);
        arena.tileGrid = Array.from({ length: arena.rows }, (_, r) =>
          Array.from({ length: arena.cols }, (_, c) => arena.tileGrid[r]?.[c] ?? 0)
        );
        arena.rebuildWalls();
      }
      arena.syncEntitiesWithWalls([...this.gameLoop.allCharacters, ...this.gameLoop.objects]);
    }
    if (this.gameLoop?.allCharacters) {
      for (const char of this.gameLoop.allCharacters) {
        this.wireCharacterOnlineHooks(char, char.playerId || "keyboard");
      }
    }
    const hero = this.gameLoop?.players.get("keyboard")?.character || this.defaultCharacter;
    const isPromptingThisSession = Boolean(this.sessionPromptController && this.gameLoop?.activeMode === "online");
    const savedHandle = (() => {
      if (isPromptingThisSession) return "";
      try {
        return localStorage.getItem("pcg_player_handle") || "";
      } catch {
        return "";
      }
    })();
    const candidateNames = [
      this.client.hasCustomName ? this.client.playerName : undefined,
      savedHandle,
      hero?.hasCustomName ? hero.name : undefined,
      info.name,
    ];
    const pickedCustom = candidateNames.find((raw) => !isReservedOrArchetypeName(raw, prefabManager));
    const isCustom = Boolean(pickedCustom);
    const resolvedChosenName = resolvePlayerDisplayName(pickedCustom || info.name, info.playerNumber, prefabManager);

    const playersMap = this.gameLoop?.playerManager?.players;
    const activePlayersCount = playersMap?.size ?? 0;
    const keyboardPlayer = playersMap?.get("keyboard");
    const firstActivePlayer = activePlayersCount > 0 ? Array.from(playersMap!.values())[0] : undefined;
    const infoSlotTakenByOther = Array.from(playersMap?.values() ?? []).some(
      (p) => p.id !== "keyboard" && p.playerNumber === info.playerNumber
    );
    if (activePlayersCount === 0) {
      if (hero) {
        hero.playerNumber = info.playerNumber;
        hero.color = info.color;
        hero.playerColor = info.color;
        hero.name = resolvedChosenName;
        hero.hasCustomName = isCustom;
      }
      if (this.gameLoop?.playerManager?.baseCharacter) {
        const base = this.gameLoop.playerManager.baseCharacter;
        base.playerNumber = info.playerNumber;
        base.color = info.color;
        base.playerColor = info.color;
        base.name = resolvedChosenName;
        base.hasCustomName = isCustom;
      }
    } else if (keyboardPlayer && !infoSlotTakenByOther) {
      keyboardPlayer.color = info.color;
      keyboardPlayer.playerNumber = info.playerNumber;
      keyboardPlayer.name = resolvedChosenName;
      keyboardPlayer.character.playerId = "keyboard";
      keyboardPlayer.character.playerNumber = info.playerNumber;
      keyboardPlayer.character.color = info.color;
      keyboardPlayer.character.playerColor = info.color;
      keyboardPlayer.character.name = resolvedChosenName;
      keyboardPlayer.character.hasCustomName = isCustom;
    }
    if (isCustom && isReservedOrArchetypeName(info.name, prefabManager) && this.client.localPlayers.size > 0) {
      this.client.renamePlayer(resolvedChosenName, "keyboard");
    }
    const hudPlayer = keyboardPlayer || firstActivePlayer;
    const hudSlotNum = hudPlayer?.playerNumber ?? info.playerNumber;
    const hudColor = hudPlayer?.color ?? info.color;
    const hudName = hudPlayer?.name ?? resolvedChosenName;
    if (this.dom.mySlot) {
      this.dom.mySlot.textContent = `P${hudSlotNum} ${hudSlotNum === 1 ? '(Host)' : ''}`;
      this.dom.mySlot.style.color = hudColor;
      this.dom.mySlot.style.background = `${hudColor}33`;
    }
    if (this.dom.playerBadge) {
      this.dom.playerBadge.textContent = `P${hudSlotNum}`;
      this.dom.playerBadge.style.color = hudColor;
      this.dom.playerBadge.style.background = `${hudColor}33`;
    }
    if (this.dom.myName) {
      this.dom.myName.textContent = hudName;
    }
    if (this.dom.nameDisplay) {
      this.dom.nameDisplay.textContent = hudName;
    }

    this.promptOnlineUsernamesOnJoin(info);

    if (this.gameLoop?.playerManager) {
      for (const p of this.gameLoop.playerManager.players.values()) {
        if (
          (p.character as any).isAwaitingInitialServerAdd &&
          !this.spawnAlignedPlayerIds.has(p.id) &&
          !this.client.localPlayers.has(p.id)
        ) {
          this.client.addPlayer(
            p.id,
            this.resolveCustomPlayerName(p.id, p.character),
            undefined,
            p.character.prefabId || "prefab_player"
          );
          this.scheduleInitialAddPlayerRetry(p.id);
        }
      }
    }
  }

  private promptOnlineUsernamesOnJoin(info: {
    playerNumber: number;
    color: string;
  }): void {
    if (!this.sessionPromptController || this.gameLoop?.activeMode !== "online") return;

    const pm = this.gameLoop.playerManager;
    const activePlayers = Array.from(pm.players.values()).sort(
      (a, b) => pm.getOrAssignLocalJoinOrder(a.id) - pm.getOrAssignLocalJoinOrder(b.id)
    );

    if (activePlayers.length > 0) {
      const batch: OnlineUsernamePromptRequest[] = [];
      for (const p of activePlayers) {
        if (this.promptedOnlinePlayerIds.has(p.id)) continue;
        const localJoinOrder = pm.getOrAssignLocalJoinOrder(p.id);
        const reg = this.client.localPlayers.get(p.id);
        const onlineConnectionOrder = reg?.playerNumber ?? p.playerNumber ?? info.playerNumber;
        const assignedColor = reg?.color ?? p.color ?? info.color;
        const targetGamepadIndex = p.isKeyboard ? null : (p.slotIndex ?? null);
        const deviceLabel = p.isKeyboard
          ? "Keyboard & Mouse"
          : targetGamepadIndex !== null
            ? `Controller #${targetGamepadIndex + 1}`
            : undefined;
        const existingCustom =
          p.character?.hasCustomName && !isReservedOrArchetypeName(p.name, prefabManager)
            ? p.name.trim()
            : null;
        const defaultUsername = existingCustom || getSavedPlayerHandle(localJoinOrder) || `Player ${localJoinOrder}`;

        batch.push({
          key: p.id,
          localPlayerId: p.id,
          localJoinOrder,
          onlineConnectionOrder,
          assignedColor,
          deviceLabel,
          defaultUsername,
          targetGamepadIndex,
          onSubmit: (rawName, isCustom) => {
            this.promptedOnlinePlayerIds.add(p.id);
            this.applyOnlineUsername(p.id, rawName, isCustom, onlineConnectionOrder);
          },
        });
      }
      if (batch.length > 0) {
        this.sessionPromptController.enqueueBatch(batch);
      }
      return;
    }

    if (this.hasPromptedInitialOnlineSlot || this.sessionPromptController.hasPending("__initial__")) {
      return;
    }

    this.sessionPromptController.enqueue({
      key: "__initial__",
      localPlayerId: null,
      localJoinOrder: 1,
      onlineConnectionOrder: info.playerNumber,
      assignedColor: info.color,
      defaultUsername: getSavedPlayerHandle(1) || "Player 1",
      targetGamepadIndex: null,
      onSubmit: (rawName, isCustom) => {
        this.hasPromptedInitialOnlineSlot = true;
        const resolved = isCustom ? rawName.trim() : `Player ${info.playerNumber}`;
        this.pendingInitialSlotUsername = { name: resolved, isCustom };
        this.client.playerName = resolved;
        this.client.hasCustomName = isCustom;

        if (this.gameLoop?.playerManager?.baseCharacter) {
          this.gameLoop.playerManager.baseCharacter.name = resolved;
          this.gameLoop.playerManager.baseCharacter.hasCustomName = isCustom;
        }
        if (this.defaultCharacter) {
          this.defaultCharacter.name = resolved;
          this.defaultCharacter.hasCustomName = isCustom;
        }
        if (this.dom.myName) this.dom.myName.textContent = resolved;
        if (this.dom.nameDisplay) this.dom.nameDisplay.textContent = resolved;
        savePlayerHandle(1, resolved, isCustom);
        this.refreshHud();

        const deferred = this.deferredFirstJoinCallback;
        this.deferredFirstJoinCallback = null;
        deferred?.();
      },
    });
  }

  private resolveCustomPlayerName(localPlayerId: string, char?: Character | null): string | undefined {
    if (char?.hasCustomName && !isReservedOrArchetypeName(char.name, prefabManager)) {
      return char.name.trim();
    }
    if (this.promptedOnlinePlayerIds.has(localPlayerId)) {
      return undefined;
    }
    if (localPlayerId === "keyboard" && this.client.hasCustomName && !isReservedOrArchetypeName(this.client.playerName, prefabManager)) {
      return this.client.playerName.trim();
    }
    try {
      if (localPlayerId === "keyboard") {
        const saved = localStorage.getItem("pcg_player_handle");
        if (saved && !isReservedOrArchetypeName(saved, prefabManager)) {
          return saved.trim();
        }
      }
    } catch { }
    return undefined;
  }

  private handlePlayerRegistered(info: { localPlayerId: string; serverCharId: string; playerNumber: number; color: string; name: string; spawnPos?: { x: number; y: number; z?: number }; spawnEpoch?: number }): void {
    console.log(`🌐 [OnlineSession] Local player ${info.localPlayerId} registered as P${info.playerNumber} (${info.color}, "${info.name}") serverId=${info.serverCharId}`);
    this.clearInitialAddRetry(info.localPlayerId);
    const p = this.gameLoop?.playerManager.players.get(info.localPlayerId);
    const targetChar = p?.character || (info.localPlayerId === "keyboard" ? this.gameLoop?.playerManager.baseCharacter : null);

    if (targetChar) {
      this.wireCharacterOnlineHooks(targetChar, info.localPlayerId);
      targetChar.isDying = false;
      (targetChar as any).isAwaitingCharacterSelect = false;
      (targetChar as any).isAwaitingRespawn = false;
      (targetChar as any).isAwaitingInitialServerAdd = false;
      (targetChar as any).awaitingServerSpawnConfirm = false;
      targetChar.playerNumber = info.playerNumber;
      targetChar.color = info.color;
      targetChar.playerColor = info.color;
      targetChar.serverCharId = info.serverCharId;
      const preferredCustom = this.resolveCustomPlayerName(info.localPlayerId, targetChar);
      if (preferredCustom) {
        targetChar.name = preferredCustom;
        targetChar.hasCustomName = true;
        if (p) p.name = preferredCustom;
      } else {
        targetChar.name = resolvePlayerDisplayName(info.name, info.playerNumber, prefabManager);
        targetChar.hasCustomName = !isReservedOrArchetypeName(info.name, prefabManager);
        if (p) p.name = targetChar.name;
      }

      // Authoritative Spawn Positioning (Phase 5):
      // Snap position to server-dictated spawn coordinates and cancel local held objects
      if (info.spawnPos) {
        targetChar.position.x = info.spawnPos.x;
        targetChar.position.y = info.spawnPos.y;
        targetChar.position.z = info.spawnPos.z ?? 0;
        targetChar.supportingSurfaceHeight = info.spawnPos.z ?? 0;
        targetChar.velocity.x = 0;
        targetChar.velocity.y = 0;
        if (targetChar.hasVerticalVelocity) {
          targetChar.verticalVelocity = 0;
        }
        if (targetChar.rollModule) {
          targetChar.rollModule.angularVelocity.x = 0;
          targetChar.rollModule.angularVelocity.y = 0;
          targetChar.rollModule.angularVelocity.z = 0;
        }
        (targetChar as any)._lastReconciledAckedTick = 0;
        targetChar.isActivelyWalking = false;
        targetChar.isSprinting = false;
        (targetChar as any).confirmedSpawnEpoch = info.spawnEpoch ?? 1;
        (targetChar as any).awaitingServerSpawnConfirm = false;
        (targetChar as any).isAwaitingRespawn = false;
        (targetChar as any).isAwaitingCharacterSelect = false;

        // Also ensure primaryCharacter / baseCharacter stay in sync if separate
        if (this.gameLoop?.primaryCharacter && this.gameLoop.primaryCharacter !== targetChar && info.localPlayerId === "keyboard") {
          this.gameLoop.primaryCharacter.position.x = info.spawnPos.x;
          this.gameLoop.primaryCharacter.position.y = info.spawnPos.y;
          this.gameLoop.primaryCharacter.position.z = info.spawnPos.z ?? 0;
          this.gameLoop.primaryCharacter.velocity.x = 0;
          this.gameLoop.primaryCharacter.velocity.y = 0;
          if (this.gameLoop.primaryCharacter.rollModule) {
            this.gameLoop.primaryCharacter.rollModule.angularVelocity.x = 0;
            this.gameLoop.primaryCharacter.rollModule.angularVelocity.y = 0;
            this.gameLoop.primaryCharacter.rollModule.angularVelocity.z = 0;
          }
          (this.gameLoop.primaryCharacter as any)._lastReconciledAckedTick = 0;
          (this.gameLoop.primaryCharacter as any).confirmedSpawnEpoch = info.spawnEpoch ?? 1;
          (this.gameLoop.primaryCharacter as any).awaitingServerSpawnConfirm = false;
        }

        // Local player is now strictly aligned with server-authoritative spawn position!
        this.spawnAlignedPlayerIds.add(info.localPlayerId);
      }

      // Clear any prior interpolator & prediction history for this character/id
      this.gameLoop?.interpolator.clearEntity(info.serverCharId);
      this.gameLoop?.interpolator.clearEntity(info.localPlayerId);
      this.gameLoop?.interpolator.clearEntity(targetChar.id);
      this.gameLoop?.historyBuffer.clear();

      // Release any object falsely carried over from local sandbox
      targetChar.releaseAllGrabs(this.gameLoop?.arena);
    }

    if (p) {
      p.color = info.color;
      p.playerNumber = info.playerNumber;
      p.name = p.character.name;
    }
    this.gameLoop?.playerManager.onPlayersChanged?.();
  }

  private handleSpawnConfirmed(info: { localPlayerId: string; serverCharId: string; playerNumber: number; color: string; name: string; prefabId?: string; spawnPos: { x: number; y: number; z?: number }; spawnEpoch: number }): void {
    if (!this.gameLoop) return;
    this.clearInitialAddRetry(info.localPlayerId);
    const p = this.gameLoop.playerManager.players.get(info.localPlayerId);
    const targetChar = p?.character || (info.localPlayerId === "keyboard" ? this.gameLoop.playerManager.baseCharacter : null);
    if (!targetChar) return;

    this.clearCoalescedSnapshot();
    this.wireCharacterOnlineHooks(targetChar, info.localPlayerId);
    targetChar.serverCharId = info.serverCharId;
    targetChar.playerNumber = info.playerNumber;
    targetChar.color = info.color;
    targetChar.playerColor = info.color;

    targetChar.releaseAllGrabs(this.gameLoop.arena);
    targetChar.resetTransientControlState();
    targetChar.position.x = info.spawnPos.x;
    targetChar.position.y = info.spawnPos.y;
    targetChar.position.z = info.spawnPos.z ?? 0;
    targetChar.supportingSurfaceHeight = info.spawnPos.z ?? 0;
    targetChar.velocity.x = 0;
    targetChar.velocity.y = 0;
    if (targetChar.hasVerticalVelocity) {
      targetChar.verticalVelocity = 0;
    }
    if (targetChar.rollModule) {
      targetChar.rollModule.angularVelocity.x = 0;
      targetChar.rollModule.angularVelocity.y = 0;
      targetChar.rollModule.angularVelocity.z = 0;
    }
    (targetChar as any)._lastReconciledAckedTick = 0;
    targetChar.isClimbing = false;
    targetChar.standingWall = null;
    targetChar.isInFlight = false;
    targetChar.knockbackUntilTime = 0;
    targetChar.isDying = false;
    (targetChar as any).isAwaitingCharacterSelect = false;
    (targetChar as any).isAwaitingRespawn = false;
    (targetChar as any).isAwaitingInitialServerAdd = false;
    (targetChar as any).awaitingServerSpawnConfirm = false;
    (targetChar as any).confirmedSpawnEpoch = info.spawnEpoch;
    (targetChar as any)._respawnChosenAtMs = performance.now();
    targetChar.hasDiedAwaitingNewPickup = true;
    targetChar.resetDynamicValues();
    targetChar.healthModule?.clearAttackerState();
    (targetChar as any)._lastServerHpSnapMs = performance.now();
    this.gameLoop.renderer.cameraSmoothedPositions.delete(targetChar.playerId || "single-cam");
    this.gameLoop.renderer.cameraSmoothedPositions.delete("single-cam");
    if (info.localPlayerId) {
      this.gameLoop.renderer.cameraSmoothedPositions.delete(info.localPlayerId);
    }

    if (info.localPlayerId === "keyboard" && this.gameLoop.primaryCharacter && this.gameLoop.primaryCharacter !== targetChar) {
      const prim = this.gameLoop.primaryCharacter;
      prim.position.x = info.spawnPos.x;
      prim.position.y = info.spawnPos.y;
      prim.position.z = info.spawnPos.z ?? 0;
      prim.velocity.x = 0;
      prim.velocity.y = 0;
      if (prim.rollModule) {
        prim.rollModule.angularVelocity.x = 0;
        prim.rollModule.angularVelocity.y = 0;
        prim.rollModule.angularVelocity.z = 0;
      }
      (prim as any)._lastReconciledAckedTick = 0;
      prim.isDying = false;
      (prim as any).isAwaitingRespawn = false;
      (prim as any).awaitingServerSpawnConfirm = false;
      (prim as any).confirmedSpawnEpoch = info.spawnEpoch;
    }

    this.spawnAlignedPlayerIds.add(info.localPlayerId);
    this.gameLoop.interpolator.clearEntity(info.serverCharId);
    this.gameLoop.interpolator.clearEntity(info.localPlayerId);
    this.gameLoop.interpolator.clearEntity(targetChar.id);
    this.gameLoop.historyBuffer.clear();
  }

  private handlePlayerLeft(charId: string): void {
    this.remotePresence.delete(charId);
    console.log(`🌐 [OnlineSession] Remote player left: ${charId}`);
    this.gameLoop?.playerManager.removeRemoteCharacter(charId);
    this.gameLoop?.interpolator.clearEntity(charId);
    const matchesLeft = (ent: any) =>
      ent && (ent.playerId === charId || ent.serverCharId === charId || ent.id === charId);
    for (const obj of this.gameLoop?.objects || []) {
      if (matchesLeft(obj.heldBy)) {
        obj.isHeld = false;
        obj.heldBy = null;
        obj.wakeUp();
      }
      if (matchesLeft((obj as any).grappledBy)) {
        (obj as any).grappledBy = null;
      }
      if (matchesLeft((obj as any).telekinesedBy)) {
        (obj as any).telekinesedBy = null;
      }
    }
    for (const ch of this.gameLoop?.allCharacters || []) {
      if (matchesLeft(ch.heldBy)) {
        ch.isHeld = false;
        ch.heldBy = null;
        ch.wakeUp();
      }
      if (matchesLeft(ch.grappledBy)) {
        ch.grappledBy = null;
      }
      if (matchesLeft(ch.telekinesedBy)) {
        ch.telekinesedBy = null;
      }
      if (matchesLeft(ch.grappledTarget)) {
        GrappleCapability.releaseGrapple(ch);
      }
      if (matchesLeft(ch.telekineticTarget)) {
        TelekinesisCapability.releaseTarget(ch);
      }
    }
  }

  private isLocalNetId(charId: string): boolean {
    const cid = this.client.clientId;
    return Boolean(cid && (charId === cid || charId.startsWith(`${cid}:`)));
  }

  /**
   * Priority presence transitions pushed immediately by the server (bypassing snapshot cadence):
   * - "choosing": player died / is picking a creature -> remove it from this client entirely
   * - "spawned": player picked -> create/reveal it right away at its authoritative spawn
   */
  private handleCharacterPresence(ev: CharacterPresenceEvent): void {
    if (!this.gameLoop || !ev || !ev.charId) return;

    // Apply the authoritative death immediately (deduplicated with the snapshot copy by eventId)
    if (ev.state === "choosing" && ev.deathEvent) {
      LocalPlayerNetReconciler.processDeathRespawnEvents(
        this.gameLoop,
        this.client,
        this.processedDeathRespawnEventIds,
        [ev.deathEvent]
      );
    }
    // Local characters are driven by spawn_confirmed / player_added / death events
    if (this.isLocalNetId(ev.charId)) return;

    const prev = this.remotePresence.get(ev.charId);
    if (prev && (ev.spawnEpoch < prev.epoch || (ev.spawnEpoch === prev.epoch && ev.state === prev.state))) {
      return; // stale or duplicate retransmit
    }
    this.remotePresence.set(ev.charId, { epoch: ev.spawnEpoch, state: ev.state });

    if (ev.state === "choosing") {
      RemotePlayerNetReconciler.removeHiddenRemoteCharacter(this.gameLoop, ev.charId);
      return;
    }
    if (ev.character && !ev.character.isDying && !ev.character.isAwaitingCharacterSelect) {
      this.gameLoop.interpolator.clearEntity(ev.charId);
      RemotePlayerNetReconciler.syncRemoteCharacterState(this.gameLoop, ev.character);
    }
  }

  private handleGrappleStateEvents(events: GrappleStateEvent[]): void {
    if (!this.gameLoop || !Array.isArray(events) || events.length === 0) return;
    if (!(this.gameLoop as any)._authoritativeGrappleEvents) {
      (this.gameLoop as any)._authoritativeGrappleEvents = new Map();
    }
    const authMap: Map<string, any> = (this.gameLoop as any)._authoritativeGrappleEvents;
    const sorted = [...events].sort((a, b) => a.seq - b.seq);

    const recordProcessed = (eventId: string) => {
      this.processedGrappleEventIds.add(eventId);
      if (this.processedGrappleEventIds.size > 500) {
        const oldest = this.processedGrappleEventIds.values().next().value;
        if (oldest) this.processedGrappleEventIds.delete(oldest);
      }
      this.client.acknowledgeGrappleEvent(eventId);
    };

    const matchesEntityRef = (ent: any, refId: string, resolvedChar?: Character | null): boolean => {
      if (!ent) return false;
      return (
        ent === resolvedChar ||
        ent.id === refId ||
        ent.playerId === refId ||
        ent.serverCharId === refId
      );
    };

    for (const ev of sorted) {
      if (this.processedGrappleEventIds.has(ev.eventId)) {
        // Re-acknowledge in case a previous ACK packet was dropped before server cleared it
        this.client.acknowledgeGrappleEvent(ev.eventId);
        continue;
      }

      const prevSeq = this.latestGrappleSeqByGrappler.get(ev.grapplerId) ?? 0;
      if (ev.seq < prevSeq) {
        recordProcessed(ev.eventId);
        continue;
      }

      const grapplerEnt = this.findEntityById(ev.grapplerId);
      const grappler = grapplerEnt instanceof Character ? grapplerEnt : null;
      const target = this.findEntityById(ev.targetId);

      if (ev.action === "connect") {
        // Only apply and acknowledge once BOTH grappler and target exist on this client
        if (!grappler || !target) {
          continue;
        }
        if (grappler.grappledTarget && grappler.grappledTarget !== target) {
          GrappleCapability.releaseGrapple(grappler);
        }
        if (grappler.grappledTarget !== target) {
          if (grappler.grappleModule) {
            grappler.grappleModule.grapple(grappler, target);
          }
          if (grappler.grappledTarget !== target) {
            grappler.grappledTarget = target;
            (target as any).grappledBy = grappler;
            (grappler as any)._grappleAttachedAtMs = performance.now();
            grappler.hasDiedAwaitingNewPickup = false;
          }
        }
        (grappler as any)._localGrappleReleasedAtMs = 0;
        this.latestGrappleSeqByGrappler.set(ev.grapplerId, ev.seq);
        if (this.latestGrappleSeqByGrappler.size > 128) {
          const oldestKey = this.latestGrappleSeqByGrappler.keys().next().value;
          if (oldestKey !== undefined) this.latestGrappleSeqByGrappler.delete(oldestKey);
        }
        authMap.set(ev.grapplerId, {
          seq: ev.seq,
          tick: ev.tick,
          action: "connect",
          targetId: ev.targetId,
          appliedAtMs: performance.now(),
        });
        if (authMap.size > 128) {
          const oldestKey = authMap.keys().next().value;
          if (oldestKey !== undefined) authMap.delete(oldestKey);
        }
        recordProcessed(ev.eventId);
      } else if (ev.action === "disconnect") {
        if (grappler) {
          (grappler as any)._serverClearedGrappleThisTick = true;
          (grappler as any)._grappleAttachedAtMs = 0;
          GrappleCapability.releaseGrapple(grappler);
        }
        if (target && (target as any).grappledBy && matchesEntityRef((target as any).grappledBy, ev.grapplerId, grappler)) {
          (target as any).grappledBy = null;
        }
        // Defensive sweep so no orphaned tether remains on any entity
        for (const ent of [...this.gameLoop.allCharacters, ...this.gameLoop.objects]) {
          if ((ent as any).grappledBy && matchesEntityRef((ent as any).grappledBy, ev.grapplerId, grappler)) {
            (ent as any).grappledBy = null;
          }
        }
        this.latestGrappleSeqByGrappler.set(ev.grapplerId, ev.seq);
        if (this.latestGrappleSeqByGrappler.size > 128) {
          const oldestKey = this.latestGrappleSeqByGrappler.keys().next().value;
          if (oldestKey !== undefined) this.latestGrappleSeqByGrappler.delete(oldestKey);
        }
        authMap.set(ev.grapplerId, {
          seq: ev.seq,
          tick: ev.tick,
          action: "disconnect",
          targetId: ev.targetId,
          appliedAtMs: performance.now(),
        });
        if (authMap.size > 128) {
          const oldestKey = authMap.keys().next().value;
          if (oldestKey !== undefined) authMap.delete(oldestKey);
        }
        recordProcessed(ev.eventId);
      }
    }
  }

  private handleSnapshotReceived(snapshot: GhostSnapshot): void {
    if (!this.gameLoop) return;
    if (snapshot.seq > 0 && snapshot.seq <= this.lastAppliedSnapshotSeq) {
      return;
    }
    if (snapshot.seq > 0) {
      this.lastAppliedSnapshotSeq = snapshot.seq;
    }
    (this.gameLoop as any)._currentSnapshotSeq = snapshot.seq;

    // 1. Immediate discrete events & interpolator samples (always run synchronously for every packet)
    LocalPlayerNetReconciler.processDeathRespawnEvents(
      this.gameLoop,
      this.client,
      this.processedDeathRespawnEventIds,
      snapshot.deathRespawnEvents
    );

    ConsumableNetReconciler.processObjectDeletionEvents(
      this.gameLoop,
      this.client,
      snapshot.objectDeletionEvents
    );

    if (Array.isArray(snapshot.bulletShotEvents) && snapshot.bulletShotEvents.length > 0) {
      const localPlayers = Array.from(this.gameLoop.players.values());
      const bm = BulletManager.getInstance();
      for (const ev of snapshot.bulletShotEvents) {
        if (this.processedBulletIds.has(ev.bulletId)) continue;
        this.processedBulletIds.add(ev.bulletId);
        if (this.processedBulletIds.size > 600) {
          const oldest = this.processedBulletIds.values().next().value;
          if (oldest) this.processedBulletIds.delete(oldest);
        }
        const isLocalShooter =
          (this.client.clientId !== null && (ev.shooterId === this.client.clientId || ev.shooterId.startsWith(`${this.client.clientId}:`))) ||
          localPlayers.some((p) => p.id === ev.shooterId || p.character.id === ev.shooterId || p.character.playerId === ev.shooterId || p.character.serverCharId === ev.shooterId);
        if (!isLocalShooter) {
          bm.spawnReplicatedBullet(ev, true);
        }
      }
    }

    const ghostChars = (snapshot.characters && snapshot.characters.length > 0)
      ? snapshot.characters
      : (snapshot.character ? [snapshot.character] : []);
    RemotePlayerNetReconciler.pushInterpolatorSamples(this.gameLoop, this.client, snapshot, ghostChars);

    // 2. Coalesce heavy world/DOM reconciliation during TCP bursts on visible browsers
    const canCoalesce =
      typeof requestAnimationFrame === "function" &&
      typeof document !== "undefined" &&
      !document.hidden;
    const nowMs = performance.now();
    if (canCoalesce && this.lastFullReconcileMs > 0 && nowMs - this.lastFullReconcileMs < 10) {
      this.pendingCoalescedSnapshot = snapshot;
      if (this.pendingReconcileRafId === null) {
        this.pendingReconcileRafId = requestAnimationFrame(() => {
          this.pendingReconcileRafId = null;
          const latest = this.pendingCoalescedSnapshot;
          this.pendingCoalescedSnapshot = null;
          if (latest && this.gameLoop && this.gameLoop.activeMode === "online") {
            this.lastFullReconcileMs = performance.now();
            this.applyFullSnapshotReconciliation(latest);
          }
        });
      }
      return;
    }

    this.pendingCoalescedSnapshot = null;
    if (this.pendingReconcileRafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.pendingReconcileRafId);
      this.pendingReconcileRafId = null;
    }
    this.lastFullReconcileMs = nowMs;
    this.applyFullSnapshotReconciliation(snapshot);
  }

  private applyFullSnapshotReconciliation(snapshot: GhostSnapshot): void {
    if (!this.gameLoop) return;

    // 1. Sync characters in playerManager
    const outOfViewCharSet = new Set<string>(snapshot.outOfViewCharIds || []);
    const prestreamCharSet = new Set<string>(snapshot.prestreamCharIds || []);
    if (Array.isArray(snapshot.characters)) {
      const activeCharIds = new Set<string>();
      for (const hid of outOfViewCharSet) {
        activeCharIds.add(hid);
        RemotePlayerNetReconciler.markRemoteCharacterOutOfView(this.gameLoop, hid);
      }
      for (const c of snapshot.characters) {
        activeCharIds.add(c.id);
        const isDummy = c.isDummy || c.role === "dummy" || c.id === "dummy-1" || c.controllerType === "none";
        const isLocal = c.id === this.client.clientId || (this.client.clientId !== null && c.id.startsWith(`${this.client.clientId}:`));
        const nextVis: "visible" | "prestream" = prestreamCharSet.has(c.id) ? "prestream" : "visible";
        if (isDummy) {
          RemotePlayerNetReconciler.applyRemoteVisibilitySnapIfReentered(this.gameLoop, c, nextVis);
          RemotePlayerNetReconciler.syncDummyCharacter(this.gameLoop, c);
        } else if (!isLocal) {
          // Never let a delayed alive snapshot resurrect a player that is choosing its next creature
          const pres = this.remotePresence.get(c.id);
          const isStaleAlive =
            !c.isDying && pres && pres.state === "choosing" && (c.spawnEpoch ?? 0) <= pres.epoch;
          if (isStaleAlive) {
            RemotePlayerNetReconciler.removeHiddenRemoteCharacter(this.gameLoop, c.id);
          } else {
            const existingRem = this.gameLoop.playerManager.remotePlayers.get(c.id);
            const wasOutOfView = (existingRem as any)?._serverVisibilityState === "outOfView";
            RemotePlayerNetReconciler.syncRemoteCharacterState(this.gameLoop, c, snapshot.sentAt);
            if (wasOutOfView) {
              RemotePlayerNetReconciler.applyRemoteVisibilitySnapIfReentered(this.gameLoop, c, nextVis);
            } else {
              const syncedRem = this.gameLoop.playerManager.remotePlayers.get(c.id);
              if (syncedRem) (syncedRem as any)._serverVisibilityState = nextVis;
            }
          }
        } else {
          LocalPlayerNetReconciler.reconcileLocalCharacterStats(this.gameLoop, this.client, c);
        }
      }

      // Remove disconnected remote players
      RemotePlayerNetReconciler.pruneDisconnectedRemotePlayers(this.gameLoop, activeCharIds);

      // Update Roster chips UI using full position-free server roster when available
      this.updateRosterUI(
        snapshot.roster && snapshot.roster.length > 0 ? snapshot.roster : snapshot.characters
      );
    }

    if (snapshot.leaderboard !== undefined) {
      OnlineHudController.updateLeaderboardUI(this.dom, this.client, this.gameLoop, snapshot.leaderboard);
    }

    const ghostChars = (snapshot.characters && snapshot.characters.length > 0)
      ? snapshot.characters
      : (snapshot.character ? [snapshot.character] : []);

    // 2. Synchronize external server pushes & impulses on local characters (chronological tick-matched)
    const ackedClientTicks = (snapshot as any).lastProcessedInputTick as Record<string, number> | undefined;
    LocalPlayerNetReconciler.reconcileLocalCharacterPushes(this.gameLoop, this.client, ghostChars, ackedClientTicks);

    // 3. Sync authoritative freebody objects
    if (Array.isArray(snapshot.objects)) {
      this.gameLoop.syncAuthoritativeObjects(
        snapshot.objects,
        this.client.clientId || undefined,
        snapshot.seq,
        this.client.pingMs || 0,
        ackedClientTicks,
        {
          outOfViewObjectIds: snapshot.outOfViewObjectIds,
          prestreamObjectIds: snapshot.prestreamObjectIds,
        }
      );
    }

    // 4. Ensure physics & telemetry continue stepping at 60Hz via WebSocket I/O even if window is unfocused or minimized
    this.gameLoop.stepIfBackgrounded(performance.now());
  }

  private updateRosterUI(characters: any[]): void {
    OnlineHudController.updateRosterUI(this.dom, this.client, this.gameLoop, characters);
  }
}
