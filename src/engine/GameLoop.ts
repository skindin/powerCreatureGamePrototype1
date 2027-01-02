import { Arena } from "./Arena.js";
import { Character } from "../character/Character.js";
import { GameObject } from "./GameObject.js";
import { Renderer, RollbackPathPoint, SplitScreenPlayerView } from "./Renderer.js";
import { InputManager, type CanvasViewport } from "../ui/InputManager.js";
import { DevPanel } from "../ui/DevPanel.js";
import { PlayerManager, PlayerEntry, PLAYER_COLORS } from "./PlayerManager.js";
import { CollisionResolver, CollisionMode } from "./physics/CollisionResolver.js";
import { SnapshotManager, WorldSnapshot } from "./physics/Snapshot.js";
import { StateHistoryBuffer, RollbackResult, PlayerInputPacket, ReliableActionCommand } from "./physics/StateHistoryBuffer.js";
import { IslandManager } from "./physics/IslandManager.js";
import { PredictionReconciliation, ReconciliationResult } from "./physics/PredictionReconciliation.js";
import { RemoteEntityInterpolator, RemoteEntitySample } from "./physics/RemoteEntityInterpolator.js";
import type { AuthoritativeWorldSnapshot } from "../server/AuthoritativeSnapshotManager.js";
import type { GhostEntityState } from "../network/RelayClient.js";
import { sceneSpawnerManager } from "./spawner/SceneSpawnerManager.js";
import { ObjectBallisticsReconciler } from "../network/reconcilers/ObjectBallisticsReconciler.js";
import { BulletManager } from "./bullet/BulletManager.js";

export type { PlayerEntry, CollisionMode, WorldSnapshot, RollbackResult, ReconciliationResult };
export { PLAYER_COLORS, StateHistoryBuffer, IslandManager, PredictionReconciliation };


export class GameLoop {
  public arena: Arena;
  public objects: GameObject[];
  public renderer: Renderer;
  public inputManager: InputManager;
  public devPanel: DevPanel;

  // Dedicated player session manager
  public playerManager: PlayerManager;

  public get players(): Map<string, PlayerEntry> {
    return this.playerManager.players;
  }
  public get onPlayersChanged(): (() => void) | undefined {
    return this.playerManager.onPlayersChanged;
  }
  public set onPlayersChanged(cb: (() => void) | undefined) {
    this.playerManager.onPlayersChanged = cb;
  }
  public get baseCharacter(): Character {
    return this.playerManager.baseCharacter;
  }
  public set baseCharacter(char: Character) {
    this.playerManager.baseCharacter = char;
  }
  public get allCharacters(): Character[] {
    return this.playerManager.allCharacters;
  }
  public get primaryCharacter(): Character {
    return this.playerManager.primaryCharacter;
  }
  public get character(): Character {
    return this.primaryCharacter;
  }

  private isRunning = false;
  private lastTime = 0;
  private lastInspectorUpdateMs = 0;
  private accumulator = 0;
  private readonly fixedDt = 1 / 60; // 60Hz fixed simulation timestep
  public renderFpsCap = 60;
  private targetFrameMs = 1000 / 60;
  private readonly renderDeadlineToleranceMs = 2.0;
  private nextRenderTimeMs = 0;
  private lastRenderTimeMs = 0;
  private hudDeltaAccum = 0;
  private lastHudUpdateMs = 0;
  private rafId: number | null = null;

  /**
   * Sets the visual render FPS cap (30, 45, or 60). Physics & controls remain 60 Hz deterministic.
   */
  public setRenderFpsCap(fps: number): void {
    const allowed = fps === 30 || fps === 45 || fps === 60 ? fps : 60;
    this.renderFpsCap = allowed;
    this.targetFrameMs = 1000 / allowed;
    this.nextRenderTimeMs = 0;
  }
  private clockResyncGraceUntilMs = 0;
  private clockListenersBound = false;
  private readonly handleWindowFocusOrVisible = () => {
    if (typeof document !== "undefined" && document.hidden) {
      this.syncBackgroundDriver();
      return;
    }
    this.syncBackgroundDriver();
    const now = performance.now();
    this.lastTime = now;
    this.accumulator = 0;
    this.nextRenderTimeMs = 0;
    this.lastRenderTimeMs = 0;
    this.clockResyncGraceUntilMs = now + 300;
    if (this.activeMode !== "online") {
      this.timeDilation = 1.0;
      this.targetTimeDilation = 1.0;
    }
  };

  private syncBackgroundDriver(): void {
    const isHidden = typeof document !== "undefined" && document.hidden;
    if (isHidden && this.isRunning) {
      if (this.backgroundTimerId === null) {
        this.backgroundTimerId = setInterval(() => this.stepIfBackgrounded(performance.now()), 16);
      }
    } else if (this.backgroundTimerId !== null) {
      clearInterval(this.backgroundTimerId);
      this.backgroundTimerId = null;
    }
  }

  public getGhostSnapshot?: (dt: number) => import("../network/RelayClient.js").GhostSnapshot | null;
  public getShowGhostClones?: () => boolean;
  public showGhostClones = true;
  public onPhysicsTick?: (dt: number, nowMs: number) => void;
  public onReliableAction?: (action: ReliableActionCommand) => void;

  public currentTick = 0;
  public timeDilation = 1.0;
  public targetTimeDilation = 1.0;
  public timeDilationLerpRate = 0.08;
  public latestClockSync: import("../server/ServerJitterBuffer.js").ClockSyncPacket | null = null;
  public isPhysicsPaused = false;
  private _hasRuntimeSpawned: boolean = false;
  private _hasSimulationStarted: boolean = true;
  public onSimulationStateChanged?: () => void;
  public globalCollisionMode: CollisionMode = "dynamic";
  /** World physics conversion multiplier for converting absorbed impact shock to raw HP damage */
  public get worldCollisionDamageScale(): number {
    return GameObject.globalWorldCollisionDamageScale;
  }
  public set worldCollisionDamageScale(val: number) {
    GameObject.globalWorldCollisionDamageScale = val;
  }
  public lastSnapshot: WorldSnapshot | null = null;
  public lastInputs = new Map<string, PlayerInputPacket>();
  public historyBuffer = new StateHistoryBuffer(60, 30);
  public islandManager = new IslandManager();
  public interpolator = new RemoteEntityInterpolator();
  public splitClientSimsEnabled = false;
  public isMultiplayerMode = false;
  private _activeMode: "local" | "boomerang" | "online" = "local";
  public get activeMode(): "local" | "boomerang" | "online" {
    return this._activeMode;
  }
  public set activeMode(val: "local" | "boomerang" | "online") {
    this._activeMode = val;
    if (this.playerManager) {
      this.playerManager.isOnlineMode = (val === "online");
    }
  }
  public onPlayerRenamed?: (playerId: string, newName: string) => void;
  public lastAppliedObjectSeq = -1;
  public deletedConsumableIds = new Set<string>();
  public energyHud?: { update: (deltaSeconds?: number) => void };
  public onTouchFrame?: () => void;
  public onFrameRendered?: (nowMs: number) => void;

  public get isSplitScreen(): boolean {
    return this.playerManager.players.size >= 2;
  }

  public renamePlayer(playerId: string, newName: string): boolean {
    const success = this.playerManager.renamePlayer(playerId, newName);
    if (success) {
      this.onPlayerRenamed?.(playerId, newName);
    }
    return success;
  }

  public get isPaused(): boolean {
    return this.isPhysicsPaused;
  }
  public set isPaused(val: boolean) {
    this.isPhysicsPaused = val;
  }

  public get hasSimulationStarted(): boolean {
    return this._hasSimulationStarted || !this.isPhysicsPaused || this.currentTick > 0;
  }

  public get isSceneObjectSaveLocked(): boolean {
    return this.hasSimulationStarted || this.hasSceneSpawnedAnything;
  }

  public get hasSceneSpawnedAnything(): boolean {
    return this._hasRuntimeSpawned || this.objects.some((o) => o.isRuntimeSpawned);
  }

  public markRuntimeSpawned(): void {
    if (!this._hasRuntimeSpawned) {
      this._hasRuntimeSpawned = true;
      this.onSimulationStateChanged?.();
    }
  }

  public resetRuntimeSpawnedFlag(): void {
    this._hasRuntimeSpawned = false;
    this._hasSimulationStarted = false;
    this.onSimulationStateChanged?.();
  }

  public runInitialSpawnerPrefill(): void {
    const isOnlineModeActive = this.activeMode === "online" || this.playerManager.isOnlineMode;
    if (isOnlineModeActive) return;
    const spawned = sceneSpawnerManager.prefillAll(this.arena, this.objects);
    if (spawned.length > 0) {
      this.arena.syncEntitiesWithWalls(spawned);
      this.markRuntimeSpawned();
      this.devPanel.updateSelectorOptions();
      this.devPanel.renderScenePrefabs();
    }
  }

  public setPhysicsPaused(paused: boolean): void {
    this.isPhysicsPaused = paused;
    if (paused) {
      this.inputManager.hasGameViewFocus = false;
      this.inputManager.updateCanvasCursorClass();
      this.inputManager.clearHeldInputs();
    } else {
      this._hasSimulationStarted = true;
      this.runInitialSpawnerPrefill();
      this.lastTime = performance.now();
      this.accumulator = 0;
      this.nextRenderTimeMs = 0;
      this.lastRenderTimeMs = 0;
    }
    this.onSimulationStateChanged?.();
  }

  public stepSingleTick(): void {
    this._hasSimulationStarted = true;
    this.updatePhysics(this.fixedDt);
    if (this.onPhysicsTick) {
      this.onPhysicsTick(this.fixedDt, performance.now());
    }
    this.renderFrame(this.fixedDt);
    this.devPanel.updateInspector();
    this.onSimulationStateChanged?.();
  }

  /**
   * Applies an adaptive clock synchronization packet from the server (Phase 6.3).
   * Gently dilates client accumulator by +/-1% to maintain 2 frames on server buffer.
   */
  public applyClockSync(sync: import("../server/ServerJitterBuffer.js").ClockSyncPacket): void {
    this.latestClockSync = sync;
    // Strictly clamp within [0.98, 1.02] (imperceptible to human eye)
    const clamped = Math.max(0.98, Math.min(1.02, sync.dilationFactor));
    this.targetTimeDilation = clamped;
  }


  constructor(options: {
    arena: Arena;
    character?: Character;
    objects: GameObject[];
    renderer: Renderer;
    inputManager: InputManager;
    devPanel: DevPanel;
  }) {
    this.arena = options.arena;
    this.objects = options.objects;
    (this.arena as any).worldObjects = this.objects;
    if (typeof window !== "undefined") {
      (window as any).gameObjects = this.objects;
    }
    this.renderer = options.renderer;
    this.inputManager = options.inputManager;
    this.inputManager.isGameRunning = () => !this.isPhysicsPaused;
    this.devPanel = options.devPanel;

    this.playerManager = new PlayerManager({
      arena: this.arena,
      inputManager: this.inputManager,
      character: options.character,
    });

    this.playerManager.onReliableActionDispatched = (action) => {
      this.onReliableAction?.(action);
    };

    this.playerManager.onObjectDepleted = (objectId) => {
      this.deletedConsumableIds.add(objectId);
      if (this.deletedConsumableIds.size > 500) {
        const oldest = this.deletedConsumableIds.values().next().value;
        if (oldest !== undefined) this.deletedConsumableIds.delete(oldest);
      }
    };
  }

  public spawnKeyboardPlayer(): Character {
    this.lastTime = performance.now();
    this.accumulator = 0;
    return this.playerManager.spawnKeyboardPlayer();
  }

  public removeKeyboardPlayer(): void {
    this.playerManager.removeKeyboardPlayer();
  }

  public spawnGamepadPlayer(slotIndex: number, gamepadName?: string): Character {
    this.lastTime = performance.now();
    this.accumulator = 0;
    return this.playerManager.spawnGamepadPlayer(slotIndex, gamepadName);
  }

  public removeGamepadPlayer(slotIndex: number): void {
    this.playerManager.removeGamepadPlayer(slotIndex);
  }

  public removePlayer(playerId: string): void {
    this.playerManager.removePlayer(playerId);
  }

  private backgroundTimerId: ReturnType<typeof setInterval> | null = null;

  public start(): void {
    if (this.isRunning) return;
    if (this.backgroundTimerId !== null) clearInterval(this.backgroundTimerId);
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (!this.clockListenersBound && typeof window !== "undefined") {
      window.addEventListener("focus", this.handleWindowFocusOrVisible);
      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", this.handleWindowFocusOrVisible);
      }
      this.clockListenersBound = true;
    }
    this.isRunning = true;
    this.syncBackgroundDriver();
    this.lastTime = performance.now();
    this.accumulator = 0;
    this.nextRenderTimeMs = 0;
    this.lastRenderTimeMs = 0;
    this.clockResyncGraceUntilMs = this.lastTime + 300;
    if (!this.isPhysicsPaused) {
      this.runInitialSpawnerPrefill();
    }
    this.syncKeyboardViewport(false);
    this.rafId = requestAnimationFrame(() => this.tick());
  }

  public stepIfBackgrounded(nowMs: number = performance.now()): void {
    if (!this.isRunning || this.isPhysicsPaused || this.activeMode !== "online") return;
    const isHidden = typeof document !== "undefined" && document.hidden;
    if (!isHidden) return;

    let deltaSeconds = (nowMs - this.lastTime) / 1000;
    this.lastTime = nowMs;
    if (deltaSeconds <= 0) return;
    if (deltaSeconds > 0.1) {
      deltaSeconds = this.fixedDt;
      this.accumulator = 0;
    }

    if (Math.abs(this.timeDilation - this.targetTimeDilation) > 0.0001) {
      this.timeDilation += (this.targetTimeDilation - this.timeDilation) * this.timeDilationLerpRate;
    } else {
      this.timeDilation = this.targetTimeDilation;
    }

    this.accumulator += deltaSeconds * this.timeDilation;
    const maxAccum = this.fixedDt * 2;
    if (this.accumulator > maxAccum) {
      this.accumulator = maxAccum;
    }
    while (this.accumulator >= this.fixedDt) {
      this.syncKeyboardViewport(false);
      this.updatePhysics(this.fixedDt);
      if (this.onPhysicsTick) {
        this.onPhysicsTick(this.fixedDt, nowMs);
      }
      this.accumulator -= this.fixedDt;
    }
  }

  public stop(): void {
    if (this.backgroundTimerId !== null) {
      clearInterval(this.backgroundTimerId);
      this.backgroundTimerId = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.clockListenersBound && typeof window !== "undefined") {
      window.removeEventListener("focus", this.handleWindowFocusOrVisible);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", this.handleWindowFocusOrVisible);
      }
      this.clockListenersBound = false;
    }
    this.isRunning = false;
    this.nextRenderTimeMs = 0;
    this.lastRenderTimeMs = 0;
  }

  public syncKeyboardViewport(advanceSmoother = false): void {
    if (this.isSplitScreen) {
      const activeEntries = Array.from(this.playerManager.players.values())
        .sort((a, b) => a.playerNumber - b.playerNumber);
      const isQuadrant = activeEntries.length >= 3;
      const vpW = this.renderer.getLogicalWidth() / 2;
      const vpH = isQuadrant ? this.renderer.getLogicalHeight() / 2 : this.renderer.getLogicalHeight();
      const ppu = Renderer.computeSplitScreenPpu(vpW, isQuadrant);

      const quadOffsets = [
        { x: 0, y: 0 },
        { x: vpW, y: 0 },
        { x: 0, y: vpH },
        { x: vpW, y: vpH },
      ];

      let kbVp: CanvasViewport | null = null;
      this.inputManager.gamepadViewports.clear();
      for (let i = 0; i < activeEntries.length && i < 4; i++) {
        const entry = activeEntries[i];
        const vpX = isQuadrant ? quadOffsets[i].x : i * vpW;
        const vpY = isQuadrant ? quadOffsets[i].y : 0;
        const vp = this.renderer.computeCameraViewport(this.arena, entry.character, vpX, vpY, vpW, vpH, ppu, advanceSmoother);
        if (entry.isKeyboard) {
          kbVp = vp;
        }
        if (entry.slotIndex !== undefined) {
          this.inputManager.setGamepadViewport(entry.slotIndex, vp);
        }
      }
      this.inputManager.setKeyboardViewport(kbVp);
    } else {
      const localHeroChar = this.playerManager.players.get("keyboard")?.character
        || Array.from(this.playerManager.players.values())[0]?.character
        || this.playerManager.baseCharacter
        || null;
      const singleVp = this.renderer.computeCameraViewport(
        this.arena,
        localHeroChar,
        0,
        0,
        this.renderer.getLogicalWidth(),
        this.renderer.getLogicalHeight(),
        undefined,
        advanceSmoother
      );
      this.inputManager.gamepadViewports.clear();
      this.inputManager.setKeyboardViewport(singleVp);
    }
  }

  private renderFrame(deltaSeconds: number): void {
    // 1. Advance camera viewports and update keyboard viewport BEFORE computing aim cursors so the mouse is 100% in sync with camera!
    this.syncKeyboardViewport(true);

    const { targetGrabEntities, activeAimCursors } = this.playerManager.computeAimCursorsAndGrabTargets(
      this.objects,
      this.devPanel.isEditMode
    );

    const isWallEditor = this.devPanel.isEditMode && this.devPanel.editTool === "walls";
    const ghostData = this.getGhostSnapshot ? this.getGhostSnapshot(deltaSeconds) : null;

    this.renderer.globalCollisionMode = this.globalCollisionMode;
    this.renderer.showGhostClones = this.getShowGhostClones ? this.getShowGhostClones() : this.showGhostClones;
    this.renderer.historyBufferStatus = {
      count: this.historyBuffer.getCount(),
      capacity: this.historyBuffer.getCapacity(),
    };
    this.renderer.islandStats = this.islandManager.getStats();
    this.renderer.timeDilation = this.timeDilation;
    this.renderer.clockSyncStatus = this.latestClockSync;

    // Apply clock sync feedback from server if present
    if (ghostData?.clockSync) {
      this.applyClockSync(ghostData.clockSync);
    }

    // Update live continuous buffer trail diagnostics for selected entity (or player)
    if (this.renderer.showBufferTrail) {
      const targetEntity = this.devPanel?.selectedEntity || this.allCharacters[0];
      if (targetEntity) {
        const targetId = targetEntity.id;
        const allFrames = this.historyBuffer.getAllFrames();
        const trailPoints: RollbackPathPoint[] = [];
        for (const f of allFrames) {
          const snap = f.snapshot.entities.find((e) => e.id === targetId);
          if (snap) {
            trailPoints.push({ x: snap.x, y: snap.y, z: snap.z, tick: f.tick });
          }
        }
        trailPoints.push({
          x: targetEntity.position.x,
          y: targetEntity.position.y,
          z: targetEntity.position.z,
          tick: this.currentTick,
        });

        const depth = this.devPanel?.rollbackDepthTicks ?? 30;
        const targetDepthTick = Math.max(this.historyBuffer.getOldestTick(), this.currentTick - depth);

        this.renderer.liveBufferTrail = {
          enabled: true,
          points: trailPoints,
          targetDepthTick,
          radius: targetEntity.colliderRadius,
          entityName: targetEntity.name,
        };
      } else {
        this.renderer.liveBufferTrail = null;
      }
    } else {
      this.renderer.liveBufferTrail = null;
    }

    // Feed incoming server state to the Phase 9 RemoteEntityInterpolator
    if (ghostData) {
      const now = performance.now();
      const samples: RemoteEntitySample[] = [];
      const ghostChars = (ghostData.characters && ghostData.characters.length > 0)
        ? ghostData.characters
        : (ghostData.character ? [ghostData.character] : []);

      for (const gc of ghostChars) {
        samples.push({
          id: gc.id,
          x: gc.x,
          y: gc.y,
          z: gc.z,
          vx: gc.vx,
          vy: gc.vy,
          vz: gc.vz || 0,
          facingAngle: gc.facingAngle ?? 0,
          isClimbing: gc.isClimbing,
          isAboveWalls: gc.isAboveWalls,
          isGrounded: gc.isGrounded,
          surfaceZ: gc.surfaceZ,
          heldObjectId: gc.isHeld ? "held" : null,
          heldBy: gc.heldBy,
          color: gc.color,
          radius: gc.radius,
        });
      }
      this.interpolator.pushSnapshot(ghostData.seq, samples, now);
    }

    if (this.isSplitScreen) {
      const activeEntries = Array.from(this.playerManager.players.values())
        .sort((a, b) => a.playerNumber - b.playerNumber);

      const playerViews: SplitScreenPlayerView[] = activeEntries.map((pe) => {
        const cursor = Array.isArray(activeAimCursors)
          ? activeAimCursors.find((c) => c.character === pe.character)
          : null;
        return {
          playerNumber: pe.playerNumber,
          playerName: pe.name,
          playerColor: pe.color,
          isKeyboard: pe.isKeyboard,
          character: pe.character,
          activeAimCursor: cursor,
        };
      });

      // Sample remote player interpolated states for all non-local characters
      const remoteOverrides = new Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>();
      const now = performance.now();
      const rttMs = ghostData?.rttMs ?? 0;
      for (const char of this.allCharacters) {
        if (char.isDummy || char.characterModule?.role === "dummy") continue;
        const isLocalChar = Array.from(this.playerManager.players.values()).some((p) => p.character === char);
        if (isLocalChar && !this.splitClientSimsEnabled) continue;
        if ((char as any)._serverVisibilityState === "outOfView") continue;
        if (this.shouldSkipRemoteRenderOverride(char, now)) continue;
        const interp =
          this.interpolator.getInterpolatedState(char.playerId, now, rttMs) ??
          (char.serverCharId ? this.interpolator.getInterpolatedState(char.serverCharId, now, rttMs) : null);
        if (interp) {
          const ovr = {
            x: interp.x,
            y: interp.y,
            z: interp.z,
            facingAngle: interp.facingAngle,
            isClimbing: interp.isClimbing,
          };
          remoteOverrides.set(char.playerId, ovr);
          if (char.serverCharId && char.serverCharId !== char.playerId) {
            remoteOverrides.set(char.serverCharId, ovr);
          }
        }
      }

      const renderGhostData = this.activeMode === "online" ? null : ghostData;
      this.renderer.isOnlineMode = this.activeMode === "online";

      this.renderer.renderSplitScreen(
        this.arena,
        playerViews,
        this.objects,
        renderGhostData,
        remoteOverrides,
        targetGrabEntities,
        this.devPanel.isEditMode,
        this.inputManager.hoverEntity,
        this.inputManager.selectedCanvasEntity,
        this.allCharacters
      );

      // Keyboard viewport was already set at start of frame for 0-lag cursor sync
    } else {
      const localHeroChar = this.playerManager.players.get("keyboard")?.character
        || Array.from(this.playerManager.players.values())[0]?.character
        || this.playerManager.baseCharacter
        || null;

      // Sample remote player interpolated states for all non-local characters
      const remoteOverrides = new Map<string, { x: number; y: number; z: number; facingAngle?: number; isClimbing?: boolean }>();
      const now = performance.now();
      const rttMs = ghostData?.rttMs ?? 0;
      for (const char of this.allCharacters) {
        if (localHeroChar && char === localHeroChar) continue;
        if (char.isDummy || char.characterModule?.role === "dummy") continue;
        const isLocalChar = Array.from(this.playerManager.players.values()).some((p) => p.character === char);
        if (isLocalChar) continue;
        if ((char as any)._serverVisibilityState === "outOfView") continue;
        if (this.shouldSkipRemoteRenderOverride(char, now)) continue;
        const interp =
          this.interpolator.getInterpolatedState(char.playerId, now, rttMs) ??
          (char.serverCharId ? this.interpolator.getInterpolatedState(char.serverCharId, now, rttMs) : null);
        if (interp) {
          const ovr = {
            x: interp.x,
            y: interp.y,
            z: interp.z,
            facingAngle: interp.facingAngle,
            isClimbing: interp.isClimbing,
          };
          remoteOverrides.set(char.playerId, ovr);
          if (char.serverCharId && char.serverCharId !== char.playerId) {
            remoteOverrides.set(char.serverCharId, ovr);
          }
        }
      }

      const renderGhostData = this.activeMode === "online" ? null : ghostData;
      this.renderer.isOnlineMode = this.activeMode === "online";

      this.renderer.render(
        this.arena,
        this.allCharacters,
        this.objects,
        this.inputManager.selectedCanvasEntity,
        this.devPanel.isEditMode,
        this.inputManager.hoverEntity,
        targetGrabEntities,
        isWallEditor,
        this.inputManager.hoverWallTile,
        renderGhostData,
        activeAimCursors,
        undefined,
        false,
        localHeroChar,
        remoteOverrides
      );
      // Viewport was set at start of frame for 0-lag cursor sync
    }
  }

  /**
   * Returns true when a remote character's real rendered position is driven directly by
   * a carrier / local grab / telekinesis / recent throw rather than raw interpolator snapshots.
   */
  public shouldSkipRemoteRenderOverride(char: Character, nowMs: number = performance.now()): boolean {
    if (
      char.isHeld ||
      char.heldBy !== null ||
      this.allCharacters.some((c) => c.heldObject === char)
    ) {
      return true;
    }

    const isLocalPlayerChar = (c: any): boolean => {
      if (!c) return false;
      if (this.players.size === 0 && this.baseCharacter === c) return true;
      for (const p of this.players.values()) {
        if (p.character === c) return true;
      }
      return false;
    };

    const isGrappledByLocal =
      (this.players.size === 0 && this.baseCharacter?.grappledTarget === char) ||
      Array.from(this.players.values()).some((p) => p.character.grappledTarget === char) ||
      isLocalPlayerChar((char as any).grappledBy);
    if (isGrappledByLocal) return true;

    const isTkByLocal =
      (this.players.size === 0 && this.baseCharacter?.telekineticTarget === char) ||
      Array.from(this.players.values()).some((p) => p.character.telekineticTarget === char) ||
      isLocalPlayerChar((char as any).telekinesedBy);
    if (isTkByLocal) return true;

    const isRecentlyLaunchedByLocal = Boolean(
      (char.isInFlight || nowMs < char.knockbackUntilTime) &&
      char.lastThrower &&
      isLocalPlayerChar(char.lastThrower)
    );
    if (isRecentlyLaunchedByLocal) return true;

    return false;
  }

  private tick(): void {
    if (!this.isRunning) return;

    const currentTime = performance.now();
    let deltaSeconds = (currentTime - this.lastTime) / 1000;
    this.lastTime = currentTime;

    if (deltaSeconds < 0) {
      deltaSeconds = 0;
    }

    // Discard large inactivity / unfocus / freeze gaps instead of running multi-step catch-up bursts
    if (deltaSeconds > 0.1) {
      deltaSeconds = this.fixedDt;
      this.accumulator = 0;
    }

    if (!this.isPhysicsPaused) {
      // Phase 6.3: Smoothly steer timeDilation toward targetTimeDilation
      if (Math.abs(this.timeDilation - this.targetTimeDilation) > 0.0001) {
        this.timeDilation += (this.targetTimeDilation - this.timeDilation) * this.timeDilationLerpRate;
      } else {
        this.timeDilation = this.targetTimeDilation;
      }

      this.accumulator += deltaSeconds * this.timeDilation;
      const maxAccum = currentTime < this.clockResyncGraceUntilMs ? this.fixedDt : this.fixedDt * 2;
      if (this.accumulator > maxAccum) {
        this.accumulator = maxAccum;
      }

      // Fixed timestep simulation updates
      while (this.accumulator >= this.fixedDt) {
        this.syncKeyboardViewport(false);
        this.updatePhysics(this.fixedDt);
        if (this.onPhysicsTick) {
          this.onPhysicsTick(this.fixedDt, currentTime);
        }
        this.accumulator -= this.fixedDt;
      }
    }

    const shouldRender =
      this.nextRenderTimeMs === 0 ||
      currentTime >= this.nextRenderTimeMs - this.renderDeadlineToleranceMs;

    if (shouldRender) {
      const renderDeltaSeconds =
        this.lastRenderTimeMs > 0
          ? Math.min(0.1, Math.max(0, (currentTime - this.lastRenderTimeMs) / 1000))
          : this.fixedDt;
      this.lastRenderTimeMs = currentTime;

      if (this.nextRenderTimeMs === 0) {
        this.nextRenderTimeMs = currentTime + this.targetFrameMs;
      } else {
        this.nextRenderTimeMs += this.targetFrameMs;
        if (this.nextRenderTimeMs < currentTime - this.renderDeadlineToleranceMs) {
          this.nextRenderTimeMs = currentTime + this.targetFrameMs;
        }
      }

      if (this.isPhysicsPaused) {
        // Allow controller Menu / Burger button (button 9) to open quick menu even while paused
        this.inputManager.pollGamepadMenuButton();
      }

      this.renderFrame(renderDeltaSeconds);
      this.onFrameRendered?.(currentTime);
      if (currentTime - this.lastInspectorUpdateMs >= 100) {
        this.lastInspectorUpdateMs = currentTime;
        const panelContainer = (this.devPanel as any)?.container as HTMLElement | undefined;
        if (!panelContainer || (!panelContainer.classList.contains("collapsed") && !panelContainer.classList.contains("hidden"))) {
          this.devPanel.updateInspector();
        }
      }
      this.hudDeltaAccum += renderDeltaSeconds;
      if (this.lastHudUpdateMs === 0 || currentTime - this.lastHudUpdateMs >= 33) {
        this.lastHudUpdateMs = currentTime;
        const hudDt = this.hudDeltaAccum;
        this.hudDeltaAccum = 0;
        this.energyHud?.update(hudDt);
      }
      this.onTouchFrame?.();
    }

    this.rafId = requestAnimationFrame(() => this.tick());
  }

  private updatePhysics(dt: number): void {
    this.currentTick++;
    const input = this.inputManager;

    if (!this.isPhysicsPaused) {
      this.runInitialSpawnerPrefill();
    }

    // Synchronize active entities and visual altitude scale on arena
    (this.arena as any).worldObjects = this.objects;
    this.arena.entities = [...this.allCharacters, ...this.objects];
    this.arena.visualAltitudeScale = this.renderer.getHoverScale();

    // Snapshot start-of-tick 3D positions for continuous swept grab detection
    for (const ch of this.allCharacters) ch.snapshotPrevPosition(this.arena.wallHeight);
    for (const obj of this.objects) obj.snapshotPrevPosition(this.arena.wallHeight);

    // 1. Poll connected Gamepads (rising-edge A button to join, analog sticks, triggers)
    input.pollGamepadSlots(
      this.players,
      this.objects,
      this.arena,
      this.allCharacters,
      (entity) => this.renderer.getVisualPosition(entity)
    );
    // 2. Update players (keyboard, gamepads, or idle baseCharacter) and capture inputs
    const currentInputs = this.playerManager.updatePlayers(dt, this.objects, this.devPanel.isEditMode);
    this.lastInputs = currentInputs;

    // Synchronize remote characters from interpolation so local physics & queries reflect real positions
    const nowPhys = performance.now();
    const isLocalPlayerChar = (c: any): boolean => {
      if (!c) return false;
      if (this.players.size === 0 && this.baseCharacter === c) return true;
      for (const p of this.players.values()) {
        if (p.character === c) return true;
      }
      return false;
    };

    for (const rc of this.playerManager.remotePlayers.values()) {
      rc.isImmovable = false;
      const isHeldByLocal =
        (this.players.size === 0 && this.baseCharacter?.heldObject === rc) ||
        Array.from(this.players.values()).some((p) => p.character.heldObject === rc) ||
        (rc.isHeld && isLocalPlayerChar(rc.heldBy));
      const isGrappledByLocal =
        (this.players.size === 0 && this.baseCharacter?.grappledTarget === rc) ||
        Array.from(this.players.values()).some((p) => p.character.grappledTarget === rc) ||
        isLocalPlayerChar((rc as any).grappledBy);
      const isTkByLocal =
        (this.players.size === 0 && this.baseCharacter?.telekineticTarget === rc) ||
        Array.from(this.players.values()).some((p) => p.character.telekineticTarget === rc) ||
        isLocalPlayerChar((rc as any).telekinesedBy);
      const isRecentlyLaunchedByLocal = Boolean(
        (rc.isInFlight || nowPhys < rc.knockbackUntilTime) &&
        rc.lastThrower &&
        isLocalPlayerChar(rc.lastThrower)
      );

      const interp =
        this.interpolator.getInterpolatedState(rc.playerId, nowPhys) ??
        (rc.serverCharId ? this.interpolator.getInterpolatedState(rc.serverCharId, nowPhys) : null);

      if (isHeldByLocal) {
        if (interp && interp.facingAngle !== undefined) rc.facingAngle = interp.facingAngle;
      } else if (isRecentlyLaunchedByLocal) {
        rc.updatePosition(dt, this.arena);
        if (interp && interp.facingAngle !== undefined) rc.facingAngle = interp.facingAngle;
      } else if ((isGrappledByLocal || isTkByLocal) && interp) {
        // Remote player controlled by remote human + tethered locally via grapple or telekinesis:
        // track interpolated server-consolidated position smoothly at 60Hz instead of isolated local integration
        const dx = interp.x - rc.position.x;
        const dy = interp.y - rc.position.y;
        const dist = Math.hypot(dx, dy);
        const snapThreshold = isTkByLocal ? 4.5 : 4.0;
        if (dist > snapThreshold) {
          rc.position.x = interp.x;
          rc.position.y = interp.y;
          rc.position.z = interp.z;
        } else {
          const alpha = Math.min(1.0, dt * (isTkByLocal ? 22.0 : 18.0));
          rc.position.x += dx * alpha;
          rc.position.y += dy * alpha;
          rc.position.z += (interp.z - rc.position.z) * alpha;
        }
        rc.velocity.x = interp.vx;
        rc.velocity.y = interp.vy;
        if (rc.hasVerticalVelocity) rc.verticalVelocity = interp.vz;
        rc.supportingSurfaceHeight = interp.surfaceZ;
        if (interp.facingAngle !== undefined) rc.facingAngle = interp.facingAngle;
      } else if (isTkByLocal) {
        rc.updatePosition(dt, this.arena);
        if (interp && interp.facingAngle !== undefined) rc.facingAngle = interp.facingAngle;
      } else if (interp) {
        const dx = interp.x - rc.position.x;
        const dy = interp.y - rc.position.y;
        const dz = interp.z - rc.position.z;
        const dist = Math.hypot(dx, dy);

        if (dist > 2.5) {
          // Large difference (teleport or initial join): snap directly (exact main branch)
          rc.position.x = interp.x;
          rc.position.y = interp.y;
          rc.position.z = interp.z;
          rc.velocity.x = interp.vx;
          rc.velocity.y = interp.vy;
          if (rc.hasVerticalVelocity) rc.verticalVelocity = interp.vz;
        } else if (nowPhys - rc.lastCollisionTime < 400) {
          // ACTIVE RECENT COLLISION (exact main branch behavior):
          // Integrate physics so push impulse carries through while smoothly blending (0.25) toward
          // the authoritative interpolated position so pushed players never diverge meters away.
          rc.updatePosition(dt, this.arena);
          const blend = 0.25;
          rc.position.x += dx * blend;
          rc.position.y += dy * blend;
          rc.position.z += dz * blend;
          const isInterpMoving = Math.hypot(interp.vx, interp.vy) > 0.1;
          if (isInterpMoving) {
            rc.velocity.x += (interp.vx - rc.velocity.x) * blend;
            rc.velocity.y += (interp.vy - rc.velocity.y) * blend;
            if (rc.hasVerticalVelocity) {
              rc.verticalVelocity += (interp.vz - rc.verticalVelocity) * blend;
            }
          }
        } else {
          // Normal state: follow interpolated network position smoothly in 3D (don't freeze vertical flight bob/ascent!)
          if (dist > 0.005 || Math.abs(dz) > 0.003) {
            rc.position.x = interp.x;
            rc.position.y = interp.y;
            rc.position.z = interp.z;
            rc.velocity.x = interp.vx;
            rc.velocity.y = interp.vy;
            if (rc.hasVerticalVelocity) rc.verticalVelocity = interp.vz;
          } else {
            rc.position.z = interp.z;
            if (rc.hasVerticalVelocity) rc.verticalVelocity = interp.vz;
            // Deadzone: if player is standing still, zero out velocity to prevent micro-jitter
            if (Math.hypot(interp.vx, interp.vy) < 0.05) {
              rc.velocity.x = 0;
              rc.velocity.y = 0;
            }
          }
        }

        rc.supportingSurfaceHeight = interp.surfaceZ;
        if (interp.facingAngle !== undefined) rc.facingAngle = interp.facingAngle;
        if (interp.isClimbing !== undefined) rc.isClimbing = interp.isClimbing;
        if (rc.rollModule && rc.rollModule.enabled) {
          if (interp.angX !== undefined) rc.rollModule.angularVelocity.x = interp.angX;
          if (interp.angY !== undefined) rc.rollModule.angularVelocity.y = interp.angY;
          if (interp.angZ !== undefined) rc.rollModule.angularVelocity.z = interp.angZ;
          const wMag = Math.hypot(
            rc.rollModule.angularVelocity.x,
            rc.rollModule.angularVelocity.y,
            rc.rollModule.angularVelocity.z
          );
          if (wMag > 0.02) {
            rc.rollModule.visualPhase = (rc.rollModule.visualPhase + wMag * dt) % (Math.PI * 2);
          }
        }
      }
      // If remote character is holding an object, update the held object's transform to match hands!
      if (rc.heldObject) {
        rc.heldObject.isImmovable = false;
        const heldPos = rc.calculateHeldObjectPosition(this.arena);
        rc.heldObject.position.x = heldPos.x;
        rc.heldObject.position.y = heldPos.y;
        rc.heldObject.position.z = heldPos.z;
        rc.heldObject.velocity.x = rc.velocity.x;
        rc.heldObject.velocity.y = rc.velocity.y;
        rc.heldObject.isHeld = true;
        rc.heldObject.heldBy = rc;
      }
    }

    // 3. Update all freebody objects (skip physics integration while manually dragged in Edit Mode)
    const isOnlineModeActive =
      this.activeMode === "online" ||
      Boolean(this.playerManager?.isOnlineMode);
    for (const ch of this.allCharacters) {
      if (!(ch as any).isServerEntity) {
        const isLocalAiBot = ch.controllerType === "ai" && ch.role === "local_ai";
        (ch as any)._isInOnlineMode = isLocalAiBot ? false : isOnlineModeActive;
        if (ch.healthModule) {
          ch.healthModule.isServerAuthoritativeOnly = isLocalAiBot
            ? false
            : (isOnlineModeActive || Boolean((ch as any).isRemotePlayer));
        }
      }
    }
    for (const obj of this.objects) {
      if (!(obj as any).isServerEntity) {
        (obj as any)._isInOnlineMode = isOnlineModeActive;
        if (obj.healthModule) {
          obj.healthModule.isServerAuthoritativeOnly = isOnlineModeActive;
        }
      }
      if (input.draggedEntity === obj) continue;
      if (isOnlineModeActive && (obj as any)._serverVisibilityState === "outOfView") continue;
      obj.updatePosition(dt, this.arena);
      // Process health logic on objects that are not characters
      if (obj.healthModule && obj.healthModule.enabled && !obj.isCharacter) {
        obj.healthModule.update(dt, obj as any, this.arena);
      }
    }

    // 3b. Process Damage Aura emitters across all entities
    const allEntities = [...this.allCharacters, ...this.objects];
    for (const ent of allEntities) {
      if (isOnlineModeActive && (ent as any)._serverVisibilityState === "outOfView") continue;
      if (ent.damageAuraModule && ent.damageAuraModule.enabled) {
        ent.damageAuraModule.update(dt, ent, this.arena);
      }
    }

    // 3c. Update background scene spawners (periodic random item dispensing in offline mode when running)
    if (!isOnlineModeActive && !this.isPhysicsPaused) {
      const spawned = sceneSpawnerManager.update(dt, this.arena, this.objects);
      if (spawned.length > 0) {
        this.markRuntimeSpawned();
        this.devPanel.updateSelectorOptions();
        this.devPanel.renderScenePrefabs();
      }
    }

    // Check if any runtime action (e.g. vomit, clone spawner) spawned an object this tick
    if (!this._hasRuntimeSpawned && this.objects.some((o) => o.isRuntimeSpawned)) {
      this.markRuntimeSpawned();
    }

    // 3d. Update active ballistic bullets and gun overheat cooldown
    BulletManager.getInstance().update(dt, this.arena, this.allCharacters, this.objects);

    // 3e. Continuous swept grab interception (catches fast objects passing through reach mid-tick before collision impact)
    const activeObjects = isOnlineModeActive
      ? this.objects.filter((o) => (o as any)._serverVisibilityState !== "outOfView")
      : this.objects;
    this.playerManager.processContinuousSweptGrabs(activeObjects, this.devPanel.isEditMode);

    // 4. Resolve collisions across all characters and objects via CollisionResolver
    const collidableEntities = isOnlineModeActive
      ? [...this.allCharacters, ...this.objects].filter((e) => (e as any)._serverVisibilityState !== "outOfView")
      : [...this.allCharacters, ...this.objects];
    CollisionResolver.resolveEntityCollisions(
      collidableEntities,
      this.arena,
      dt,
      input.draggedEntity,
      this.globalCollisionMode
    );

    const panelContainer = (this.devPanel as any)?.container as HTMLElement | undefined;
    const isDevPanelOpen = Boolean(
      panelContainer &&
      !panelContainer.classList.contains("collapsed") &&
      !panelContainer.classList.contains("hidden")
    );
    const needsHistoryAndIslands =
      this.activeMode !== "local" ||
      this.renderer.showBufferTrail ||
      isDevPanelOpen;

    if (needsHistoryAndIslands) {
      // 4b. Phase 3: Update physical interaction islands
      this.islandManager.updateIslands(
        this.allCharacters,
        this.objects,
        this.currentTick,
        this.arena
      );

      // 5. Capture deterministic state snapshot for history, reconciliation, and networking
      this.lastSnapshot = SnapshotManager.capture(
        this.currentTick,
        this.allCharacters,
        this.objects
      );

      // 6. Record frame into circular history buffer
      this.historyBuffer.push(this.currentTick, this.lastSnapshot, currentInputs);
    }
  }

  public enableAuthoritativeObjectSync: boolean = true;
  public maxObjectDrift: number = 0;

  /**
   * Synchronizes freebody objects with the authoritative server simulation snapshot in a smart, smooth way.
   * Delegates to ObjectBallisticsReconciler for isolated ballistics, landing, and consumable synchronization.
   */
  public syncAuthoritativeObjects(
    serverObjects: GhostEntityState[],
    localClientId?: string,
    serverSeq?: number,
    pingMs?: number,
    ackedClientTicks?: Record<string, number>,
    visibilityInfo?: { outOfViewObjectIds?: string[]; prestreamObjectIds?: string[] }
  ): void {
    ObjectBallisticsReconciler.syncAuthoritativeObjects(
      this,
      serverObjects,
      localClientId,
      serverSeq,
      pingMs,
      ackedClientTicks,
      visibilityInfo
    );
  }

  /**
   * Phase 8: Reconciles an authoritative world snapshot against client-side prediction history.
   * Compares the snapshot with the client frame at serverSnapshot.lastProcessedInputTick[playerId].
   * If within deadzones (pos < 0.05u, vel < 0.15u/s), confirms prediction without re-simulating.
   * If diverged, rewinds local player, re-simulates to present, and applies visual smoothing dampeners.
   */
  public reconcileWorldSnapshot(snapshot: AuthoritativeWorldSnapshot): ReconciliationResult {
    const localChar = this.primaryCharacter;
    const localPlayerId = localChar?.serverCharId || localChar?.playerId || "keyboard";
    return PredictionReconciliation.reconcile(
      snapshot,
      this.historyBuffer,
      this.currentTick,
      localPlayerId,
      this.allCharacters,
      this.objects,
      this.arena,
      this.playerManager,
      this.fixedDt,
      this.globalCollisionMode,
      this.devPanel.isEditMode
    );
  }

  /**
   * Rewinds the simulation back by N ticks and re-simulates forward using historical inputs,
   * verifying bit-level deterministic state reproduction.
   */
  public simulateRollbackTest(ticksBack: number = 30): RollbackResult {
    const startTime = performance.now();
    const currentTick = this.currentTick;
    const availableTicks = this.historyBuffer.getCount() - 1;

    if (availableTicks <= 0) {
      return {
        success: false,
        startTick: currentTick,
        endTick: currentTick,
        ticksReplayed: 0,
        durationMs: 0,
        diverged: false,
        maxDeltaPos: 0,
        maxDeltaVel: 0,
        message: "History buffer is empty. Let the simulation run for a few ticks first.",
      };
    }

    const clampedTicksBack = Math.max(1, Math.min(ticksBack, this.historyBuffer.maxRollbackTicks, availableTicks));
    const targetTick = currentTick - clampedTicksBack;
    const targetFrame = this.historyBuffer.get(targetTick);

    if (!targetFrame) {
      return {
        success: false,
        startTick: targetTick,
        endTick: currentTick,
        ticksReplayed: 0,
        durationMs: 0,
        diverged: false,
        maxDeltaPos: 0,
        maxDeltaVel: 0,
        message: `Historical snapshot for tick #${targetTick} not found in buffer.`,
      };
    }

    // 1. Capture original present state for exact verification
    const originalPresent = SnapshotManager.capture(currentTick, this.allCharacters, this.objects);

    // 2. Roll back state to targetTick
    SnapshotManager.apply(targetFrame.snapshot, this.allCharacters, this.objects);
    let simTick = targetTick;

    const targetEntity = this.devPanel?.selectedEntity || this.allCharacters[0];
    const replayedPath: RollbackPathPoint[] = [{
      x: targetEntity.position.x,
      y: targetEntity.position.y,
      z: targetEntity.position.z,
      tick: targetTick,
    }];

    // 3. Re-simulate forward tick-by-tick up to currentTick using recorded inputs
    while (simTick < currentTick) {
      simTick++;
      const frame = this.historyBuffer.get(simTick);
      const inputs = frame ? frame.inputs : new Map();

      // Apply historical inputs
      this.playerManager.applyPlayerInputs(inputs, this.fixedDt, this.objects, this.devPanel.isEditMode);

      // Step objects (skipping sleeping bodies)
      for (const obj of this.objects) {
        if (obj.isSleeping) continue;
        obj.updatePosition(this.fixedDt, this.arena);
      }

      // Resolve collisions
      CollisionResolver.resolveEntityCollisions(
        [...this.allCharacters, ...this.objects],
        this.arena,
        this.fixedDt,
        null,
        this.globalCollisionMode
      );

      replayedPath.push({
        x: targetEntity.position.x,
        y: targetEntity.position.y,
        z: targetEntity.position.z,
        tick: simTick,
      });
    }

    // 4. Capture replayed state and check divergence against original
    const replayedPresent = SnapshotManager.capture(currentTick, this.allCharacters, this.objects);
    const divergence = SnapshotManager.hasDivergence(originalPresent, replayedPresent, 0.0001, 0.0001);
    const elapsedMs = performance.now() - startTime;

    // Display replayed ghost trace on canvas
    this.renderer.rollbackDiagnostics = {
      type: "pure_replay",
      targetName: targetEntity.name,
      startTick: targetTick,
      endTick: currentTick,
      timestamp: performance.now(),
      durationMs: 3500,
      radius: targetEntity.colliderRadius,
      originalPath: replayedPath,
      reconciledPath: replayedPath,
      deltaPos: divergence.maxDeltaPos,
    };

    return {
      success: true,
      startTick: targetTick,
      endTick: currentTick,
      ticksReplayed: clampedTicksBack,
      durationMs: elapsedMs,
      diverged: divergence.diverged,
      entityId: divergence.entityId,
      maxDeltaPos: divergence.maxDeltaPos,
      maxDeltaVel: divergence.maxDeltaVel,
      message: divergence.diverged
        ? `DIVERGENCE DETECTED: Entity ${divergence.entityId} deviated by ${divergence.maxDeltaPos.toFixed(4)}u!`
        : `PERFECT REPLAY: ${clampedTicksBack} ticks re-simulated in ${elapsedMs.toFixed(2)}ms with 0.0000u divergence!`,
    };
  }

  /**
   * Injects a physical perturbation into the past (Tick T - N) and re-simulates forward,
   * demonstrating how client-side prediction reconciles when a server packet alters past state.
   */
  public injectPerturbationTest(ticksBack: number = 20, targetOverride?: GameObject | null): RollbackResult {
    const startTime = performance.now();
    const currentTick = this.currentTick;
    const availableTicks = this.historyBuffer.getCount() - 1;

    if (availableTicks <= 0) {
      return {
        success: false,
        startTick: currentTick,
        endTick: currentTick,
        ticksReplayed: 0,
        durationMs: 0,
        diverged: false,
        maxDeltaPos: 0,
        maxDeltaVel: 0,
        message: "History buffer is empty. Let the simulation run for a few ticks first.",
      };
    }

    const clampedTicksBack = Math.max(1, Math.min(ticksBack, this.historyBuffer.maxRollbackTicks, availableTicks));
    const targetTick = currentTick - clampedTicksBack;
    const targetFrame = this.historyBuffer.get(targetTick);

    if (!targetFrame) {
      return {
        success: false,
        startTick: targetTick,
        endTick: currentTick,
        ticksReplayed: 0,
        durationMs: 0,
        diverged: false,
        maxDeltaPos: 0,
        maxDeltaVel: 0,
        message: `Historical snapshot for tick #${targetTick} not found in buffer.`,
      };
    }

    // 1. Capture original present state
    const originalPresent = SnapshotManager.capture(currentTick, this.allCharacters, this.objects);

    // Identify target entity to apply the simulated tackle to
    let candidate: GameObject | null | undefined = targetOverride || this.devPanel?.selectedEntity;
    if (candidate && !candidate.hasRigidbody) {
      candidate = null;
    }
    const targetEntity = candidate || this.objects.find(o => o.hasRigidbody) || this.allCharacters[0];
    const targetId = targetEntity.id;

    // Capture the original predicted path from the history buffer for comparison
    const originalPath: RollbackPathPoint[] = [];
    for (let t = targetTick; t <= currentTick; t++) {
      const f = this.historyBuffer.get(t);
      if (f) {
        const entSnap = f.snapshot.entities.find(e => e.id === targetId);
        if (entSnap) {
          originalPath.push({ x: entSnap.x, y: entSnap.y, z: entSnap.z, tick: t });
        }
      }
    }
    originalPath.push({
      x: targetEntity.position.x,
      y: targetEntity.position.y,
      z: targetEntity.position.z,
      tick: currentTick,
    });

    // 2. Roll back state to targetTick
    SnapshotManager.apply(targetFrame.snapshot, this.allCharacters, this.objects);
    const impactPos = { x: targetEntity.position.x, y: targetEntity.position.y, z: targetEntity.position.z };

    // 3. Inject past tackle impulse (simulating an external hit or collision from another player)
    targetEntity.wakeUp();
    if (targetEntity.hasRigidbody) {
      const speed = Math.hypot(targetEntity.velocity.x, targetEntity.velocity.y);
      if (speed > 1.0) {
        const perpX = -targetEntity.velocity.y / speed;
        const perpY = targetEntity.velocity.x / speed;
        targetEntity.velocity.x += perpX * 12.0;
        targetEntity.velocity.y += perpY * 12.0;
      } else {
        targetEntity.velocity.x += 12.0;
        targetEntity.velocity.y -= 10.0;
      }
    }

    const reconciledPath: RollbackPathPoint[] = [{
      x: targetEntity.position.x,
      y: targetEntity.position.y,
      z: targetEntity.position.z,
      tick: targetTick,
    }];

    let simTick = targetTick;

    // Update targetTick snapshot with the newly perturbed state
    this.historyBuffer.updateSnapshot(
      targetTick,
      SnapshotManager.capture(targetTick, this.allCharacters, this.objects)
    );

    // 4. Re-simulate forward to currentTick, using Island optimization (only re-simulating active/influenced bodies)
    while (simTick < currentTick) {
      simTick++;
      const frame = this.historyBuffer.get(simTick);
      const inputs = frame ? frame.inputs : new Map();

      this.playerManager.applyPlayerInputs(inputs, this.fixedDt, this.objects, this.devPanel.isEditMode);

      // Phase 3: Only update active, non-sleeping entities
      for (const obj of this.objects) {
        if (obj.isSleeping) continue;
        obj.updatePosition(this.fixedDt, this.arena);
      }

      CollisionResolver.resolveEntityCollisions(
        [...this.allCharacters, ...this.objects],
        this.arena,
        this.fixedDt,
        null,
        this.globalCollisionMode
      );

      // Overwrite the historical snapshot in the ring buffer with the newly simulated reality
      const stepSnapshot = SnapshotManager.capture(simTick, this.allCharacters, this.objects);
      this.historyBuffer.updateSnapshot(simTick, stepSnapshot);

      reconciledPath.push({
        x: targetEntity.position.x,
        y: targetEntity.position.y,
        z: targetEntity.position.z,
        tick: simTick,
      });
    }

    // 5. Update lastSnapshot
    this.lastSnapshot = SnapshotManager.capture(currentTick, this.allCharacters, this.objects);
    const divergence = SnapshotManager.hasDivergence(originalPresent, this.lastSnapshot, 0.05, 0.1);
    const elapsedMs = performance.now() - startTime;

    // Trigger ghost visual diagnostics showing old vs. new path
    this.renderer.rollbackDiagnostics = {
      type: "desync_tackle",
      targetName: targetEntity.name,
      startTick: targetTick,
      endTick: currentTick,
      timestamp: performance.now(),
      durationMs: 4500, // 4.5 seconds of smooth visibility
      radius: targetEntity.colliderRadius,
      originalPath,
      reconciledPath,
      impactPos,
      deltaPos: divergence.maxDeltaPos,
    };

    return {
      success: true,
      startTick: targetTick,
      endTick: currentTick,
      ticksReplayed: clampedTicksBack,
      durationMs: elapsedMs,
      diverged: divergence.diverged,
      entityId: targetEntity ? targetEntity.id : undefined,
      maxDeltaPos: divergence.maxDeltaPos,
      maxDeltaVel: divergence.maxDeltaVel,
      message: `PAST TACKLE RECONCILED: Injected tackle impulse at tick #${targetTick} on ${targetEntity?.name || 'entity'}; forward timeline re-routed by ${divergence.maxDeltaPos.toFixed(2)}u in ${elapsedMs.toFixed(2)}ms.`,
    };
  }

  public resolveFreebodyCollisions(dt: number = this.fixedDt): void {
    CollisionResolver.resolveEntityCollisions(
      [...this.allCharacters, ...this.objects],
      this.arena,
      dt,
      this.inputManager.draggedEntity,
      this.globalCollisionMode
    );
  }

  public legacyResolveFreebodyCollisions(): void {
    const all = [...this.allCharacters, ...this.objects];
    const input = this.inputManager;

    // Iterative separation solver: pushes entities away until not overlapping
    const iterations = 3;
    for (let iter = 0; iter < iterations; iter++) {
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) {
          const a = all[i];
          const b = all[j];

          // Skip if either is currently held in hands or actively dragged in Edit Mode
          if (a.isHeld || b.isHeld || a === input.draggedEntity || b === input.draggedEntity) continue;

          // Skip if either entity does not have an active collider
          if (!a.hasCollider || !b.hasCollider) continue;

          // Infinite Virtual Layer Collision Rule:
          // Objects only collide if they are on the exact same layer (height / wallHeight).
          // Only Layer 1 has walls.
          const layerA = GameObject.getEntityLayer(a, this.arena.wallHeight);
          const layerB = GameObject.getEntityLayer(b, this.arena.wallHeight);
          if (layerA !== layerB) continue;

          // 2D planar distance between the centers of the two colliders
          const dx = b.position.x - a.position.x;
          const dy = b.position.y - a.position.y;
          const dist2DSq = dx * dx + dy * dy;
          const minDist = a.colliderRadius + b.colliderRadius;

          if (dist2DSq < minDist * minDist && dist2DSq > 0.000001) {
            const dist = Math.sqrt(dist2DSq);
            const overlap = minDist - dist;
            const normX = dx / dist;
            const normY = dy / dist;

            // Relative 2D velocity (B relative to A)
            const relVx = b.velocity.x - a.velocity.x;
            const relVy = b.velocity.y - a.velocity.y;
            const velAlongNormal = relVx * normX + relVy * normY;

            const isMasslessA = !a.hasMass;
            const isMasslessB = !b.hasMass;

            // Case 1: Both objects are massless (50/50 separation without mass ratio)
            if (isMasslessA && isMasslessB) {
              a.position.x -= normX * overlap * 0.5;
              a.position.y -= normY * overlap * 0.5;
              b.position.x += normX * overlap * 0.5;
              b.position.y += normY * overlap * 0.5;

              if (velAlongNormal < 0) {
                const impulse = -velAlongNormal * 0.5;
                a.velocity.x -= impulse * normX;
                a.velocity.y -= impulse * normY;
                b.velocity.x += impulse * normX;
                b.velocity.y += impulse * normY;
              }
              continue;
            }

            // Case 2: A is Massive, B is Massless
            // "massless objects will inherit velocity, but they will ONLY inherit velocity.
            // don't let the massive object be affected at all unless it's pressing the massless object against a wall."
            if (!isMasslessA && isMasslessB) {
              const isBPinned = this.isEntityPinnedAgainstWall(b, normX, normY);
              if (isBPinned) {
                // B is pinned against wall; A cannot push through B
                a.position.x -= normX * overlap;
                a.position.y -= normY * overlap;
                a.velocity.x = 0;
                a.velocity.y = 0;
              } else {
                // A is completely unaffected! B absorbs entire separation and inherits velocity from A
                b.position.x += normX * overlap;
                b.position.y += normY * overlap;

                if (velAlongNormal < 0) {
                  // B inherits closing velocity along normal from A without dampening A
                  b.velocity.x += (a.velocity.x - b.velocity.x) * Math.abs(normX);
                  b.velocity.y += (a.velocity.y - b.velocity.y) * Math.abs(normY);
                }
              }
              continue;
            }

            // Case 3: A is Massless, B is Massive
            if (isMasslessA && !isMasslessB) {
              const isAPinned = this.isEntityPinnedAgainstWall(a, -normX, -normY);
              if (isAPinned) {
                b.position.x += normX * overlap;
                b.position.y += normY * overlap;
                b.velocity.x = 0;
                b.velocity.y = 0;
              } else {
                a.position.x -= normX * overlap;
                a.position.y -= normY * overlap;

                if (velAlongNormal < 0) {
                  a.velocity.x += (b.velocity.x - a.velocity.x) * Math.abs(normX);
                  a.velocity.y += (b.velocity.y - a.velocity.y) * Math.abs(normY);
                }
              }
              continue;
            }

            // Case 4: Both objects are massive - standard mass-weighted physics
            const invMassA = 1 / a.mass;
            const invMassB = 1 / b.mass;
            const invMassSum = invMassA + invMassB;
            if (invMassSum <= 0.0001) continue;

            const ratioA = invMassA / invMassSum;
            const ratioB = invMassB / invMassSum;

            // Positional separation in 2D
            a.position.x -= normX * overlap * ratioA;
            a.position.y -= normY * overlap * ratioA;
            b.position.x += normX * overlap * ratioB;
            b.position.y += normY * overlap * ratioB;

            if (velAlongNormal < 0) {
              // When actively walking against an object, contact is an inelastic continuous push (restitution = 0)
              const isActivelyPushing = (a instanceof Character && a.isActivelyWalking) || (b instanceof Character && b.isActivelyWalking);
              const canBounce = a.hasBounce && b.hasBounce;
              const eA = (a.isCharacter || !a.hasBounce) ? 0.0 : (a.bounceMod ?? 0.0);
              const eB = (b.isCharacter || !b.hasBounce) ? 0.0 : (b.bounceMod ?? 0.0);
              const restitution = (isActivelyPushing || !canBounce) ? 0.0 : Math.max(0.0, Math.min(0.98, Math.max(eA, eB)));

              // Normal impulse magnitude J_n (strictly conserving linear momentum)
              const normalImpulse = -(1 + restitution) * velAlongNormal / invMassSum;

              a.velocity.x -= normalImpulse * invMassA * normX;
              a.velocity.y -= normalImpulse * invMassA * normY;

              b.velocity.x += normalImpulse * invMassB * normX;
              b.velocity.y += normalImpulse * invMassB * normY;

              // Tangential relative velocity (perpendicular to normal)
              const tangX = -normY;
              const tangY = normX;
              const relVt = relVx * tangX + relVy * tangY;

              if (Math.abs(relVt) > 0.001) {
                // Contact friction
                const muObj = 0.35 * Math.sqrt(a.dynamicGroundFrictionMod * b.dynamicGroundFrictionMod);
                const beta = 0.4; // Sphere rotational inertia factor
                const stickImpulse = Math.abs(relVt) / (invMassSum * (1 + 1 / beta));
                const maxFricImpulse = muObj * Math.abs(normalImpulse);
                const fricImpulse = Math.min(stickImpulse, maxFricImpulse) * Math.sign(relVt);

                // Tangential impulse opposes relative sliding velocity
                a.velocity.x += fricImpulse * invMassA * tangX;
                a.velocity.y += fricImpulse * invMassA * tangY;

                b.velocity.x -= fricImpulse * invMassB * tangX;
                b.velocity.y -= fricImpulse * invMassB * tangY;

                // Rotational coupling if roll module is present
                if (a.rollModule && a.rollModule.enabled) {
                  const spinImpulse = fricImpulse / (beta * a.mass * a.colliderRadius);
                  a.rollModule.angularVelocity.z += spinImpulse;
                  a.rollModule.angularVelocity.z = Math.max(-30, Math.min(30, a.rollModule.angularVelocity.z));

                  if (a.isRestingOnSurface) {
                    a.rollModule.angularVelocity.y = a.velocity.x / a.colliderRadius;
                    a.rollModule.angularVelocity.x = -a.velocity.y / a.colliderRadius;
                  }
                }

                if (b.rollModule && b.rollModule.enabled) {
                  const spinImpulseB = fricImpulse / (beta * b.mass * b.colliderRadius);
                  b.rollModule.angularVelocity.z -= spinImpulseB;
                  b.rollModule.angularVelocity.z = Math.max(-30, Math.min(30, b.rollModule.angularVelocity.z));

                  if (b.isRestingOnSurface) {
                    b.rollModule.angularVelocity.y = b.velocity.x / b.colliderRadius;
                    b.rollModule.angularVelocity.x = -b.velocity.y / b.colliderRadius;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  private isEntityPinnedAgainstWall(entity: GameObject, pushDirX: number, pushDirY: number): boolean {
    const r = entity.colliderRadius > 0 ? entity.colliderRadius : 0.3;
    const eps = 0.05;

    // Arena outer boundaries
    if (pushDirX > 0.3 && entity.position.x >= this.arena.width - r - eps) return true;
    if (pushDirX < -0.3 && entity.position.x <= r + eps) return true;
    if (pushDirY > 0.3 && entity.position.y >= this.arena.height - r - eps) return true;
    if (pushDirY < -0.3 && entity.position.y <= r + eps) return true;

    // Arena internal walls
    for (const wall of this.arena.walls) {
      if (entity.position.z < wall.wallHeight - 0.05) {
        const testX = entity.position.x + pushDirX * eps;
        const testY = entity.position.y + pushDirY * eps;
        const closestX = Math.max(wall.x, Math.min(testX, wall.x + wall.width));
        const closestY = Math.max(wall.y, Math.min(testY, wall.y + wall.height));
        const dx = testX - closestX;
        const dy = testY - closestY;
        if (dx * dx + dy * dy < r * r) {
          return true;
        }
      }
    }
    return false;
  }
}
