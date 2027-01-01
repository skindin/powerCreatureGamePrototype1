import { Arena } from "./Arena.js";
import { Character } from "../character/Character.js";
import { HealthModule } from "../character/HealthModule.js";
import { GameObject } from "./GameObject.js";
import { InputManager, type GamepadSlotState } from "../ui/InputManager.js";
import { ActiveAimCursor } from "./Renderer.js";
import { PlayerInputPacket, ReliableActionCommand } from "./physics/StateHistoryBuffer.js";
import { TrajectoryRenderer } from "./rendering/TrajectoryRenderer.js";
import { ClientActionDispatcher } from "../network/ClientActionDispatcher.js";
import { ControlsInspector } from "../ui/devpanel/inspectors/ControlsInspector.js";
import { ControlSchemaArbiter } from "../input/schema/ControlSchemaArbiter.js";
import { ModularBlockEvaluator } from "../input/schema/ModularBlockEvaluator.js";
import { ControlBlockInheritance } from "../input/schema/ControlBlockInheritance.js";
import { TouchWidgetInheritance } from "../input/schema/TouchWidgetInheritance.js";
import { TouchControlsRuntime } from "../input/touch/TouchControlsRuntime.js";
import { projectStickToViewportEdge, resolveRawVectorPresetMaxDistance } from "../input/schema/RawVectorAimHelper.js";
import {
  DefaultControlBlocks,
  DefaultGamepadControlBlocks,
  DEFAULT_RAW_VECTOR_PRESETS,
} from "../input/schema/presets/DefaultControlSchemas.js";
import { stepProportionalStickLerp, type ControlExecutionContext, type ControlRule } from "../input/schema/ControlSchemaTypes.js";
import { getGlobalGamepadStickLerp } from "../input/GamepadStickLerpStore.js";
import { prefabManager } from "./prefab/PrefabManager.js";
import { applyCharacterConfig, serializeCharacter } from "../config/WorldConfig.js";
import { CharacterSelectModal } from "../ui/CharacterSelectModal.js";
import { GrabIntentArbiter } from "../character/capabilities/GrabIntentArbiter.js";
import { RollMovementCapability } from "../character/capabilities/RollMovementCapability.js";
import { TelekinesisCapability } from "../character/capabilities/TelekinesisCapability.js";
import { BulletManager } from "./bullet/BulletManager.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "./PlayerNamePolicy.js";
import {
  BotController,
  attachBotController,
  getBotController,
  detachBotController,
  type BotProfilePatch,
} from "../ai/index.js";

export interface PlayerEntry {
  id: string; // "keyboard" | "gamepad-0" | "gamepad-1" | ...
  name: string;
  deviceInfo?: string;
  playerNumber: number; // 1, 2, 3, 4
  localJoinOrder?: number;
  color: string;
  isKeyboard: boolean;
  isTouch?: boolean;
  slotIndex?: number;
  character: Character;
  wasCursorVisible?: boolean;
  aimMovedWhileInRange?: boolean;
  lastCheckedMouseMoveTime?: number;
  wasHoldingObject?: boolean;
  wasThrowActive?: boolean;
}

export interface GrabSuppressionState {
  grabSuppressed: boolean;
  mouseGrabSuppressed: boolean;
  keyEGrabSuppressed: boolean;
  rtGrabSuppressed: boolean;
  bGrabSuppressed: boolean;
  useItemSuppressed: boolean;
}

export const PLAYER_COLORS = [
  "#f59e0b", // P1: Amber Gold
  "#06b6d4", // P2: Cyan
  "#10b981", // P3: Emerald
  "#a855f7", // P4: Violet
  "#f43f5e", // P5: Rose
  "#3b82f6", // P6: Blue
];

/**
 * PlayerManager
 *
 * Dedicated manager for multiplayer slots, joining/dropping devices (Keyboard & Gamepads),
 * player character lifecycle, movement input dispatch, and cursor aim tracking.
 */
export class PlayerManager {
  public static getNetworkEntityId(ent: GameObject | null | undefined): string | null {
    if (!ent) return null;
    if (ent instanceof Character) {
      return (
        ent.serverCharId ||
        (ent.isDummy ? ent.id : "") ||
        (ent.playerId && ent.playerId !== "keyboard" && !ent.playerId.startsWith("gamepad-") ? ent.playerId : "") ||
        ent.id
      );
    }
    return ent.id;
  }

  private matchesEntityId(ent: GameObject, id: string): boolean {
    if (ent.id === id) return true;
    if (ent instanceof Character) {
      return (
        ent.serverCharId === id ||
        ent.playerId === id ||
        PlayerManager.getNetworkEntityId(ent) === id
      );
    }
    return false;
  }

  private arena: Arena;
  private inputManager: InputManager;

  public players: Map<string, PlayerEntry> = new Map();
  public remotePlayers: Map<string, Character> = new Map();
  public dummyCharacters: Character[] = [];
  public botCharacters: Character[] = [];
  private botTickCounter = 0;
  public onPlayersChanged?: () => void;
  public onTouchUiVisibilityChanged?: (visible: boolean) => void;
  public isTouchPrimarySession: boolean = false;
  public touchSessionPlayerId: string | null = null;
  public activeTouchSessionDevice: "touch" | "gamepad" | "keyboard" = "touch";
  public activeTouchSessionGamepadSlot: number | null = null;
  public touchControlsRuntime: TouchControlsRuntime = new TouchControlsRuntime();
  public onReliableActionDispatched?: (action: ReliableActionCommand) => void;
  private lastHeldObjectIds: Map<string, string | null> = new Map();
  private activeSweptGrabSeekers: Array<{
    playerId: string;
    entry?: PlayerEntry;
    char: Character;
    aimTarget: { x: number; y: number } | null;
    isKeyboardPlayer: boolean;
    slotIndex?: number;
    pktTick: number;
    isReplay: boolean;
  }> = [];
  private lastGrappledTargetIds: Map<string, string | null> = new Map();
  private grabSuppressedStates: Map<string, GrabSuppressionState> = new Map();
  public baseCharacter: Character;
  public onPlayerJoined?: (player: PlayerEntry) => void;
  public onPlayerRemoved?: (playerId: string) => void;
  public onPlayerPrefabChanged?: (player: PlayerEntry, prefabId: string) => void;
  public onObjectDepleted?: (objectId: string) => void;
  public isOnlineMode: boolean = false;
  public onPriorityGrabRequested?: (localPlayerId: string, charId: string, targetObjectId: string) => void;
  public onBeforePromptCharacterSelect?: (info: {
    playerId: string;
    localJoinOrder: number;
    slotIndex?: number;
    deviceName?: string;
    proceed: () => void;
    onCancel: () => void;
  }) => boolean;
  public onCharacterSelectCancelled?: (playerId: string) => void;
  private localJoinOrderByPlayerId: Map<string, number> = new Map();
  private nextLocalJoinOrder: number = 1;
  private pendingOnlineUsernames: Map<string, { name: string; isCustom: boolean }> = new Map();
  private pendingSelectPlayerNumbers: Map<string, number> = new Map();
  private prevKeysPressed: Set<string> = new Set();
  private prevMouseButtons: Set<number> = new Set();
  private prevGamepadButtons: Map<number, Set<number>> = new Map();

  /**
   * Retrieves or initializes the grab input suppression tracking state for an entity.
   */
  public getGrabSuppressionState(entityId: string): GrabSuppressionState {
    let state = this.grabSuppressedStates.get(entityId);
    if (!state) {
      state = {
        grabSuppressed: false,
        mouseGrabSuppressed: false,
        keyEGrabSuppressed: false,
        rtGrabSuppressed: false,
        bGrabSuppressed: false,
        useItemSuppressed: false,
      };
      this.grabSuppressedStates.set(entityId, state);
    }
    return state;
  }

  constructor(options: {
    arena: Arena;
    inputManager: InputManager;
    character?: Character;
  }) {
    this.arena = options.arena;
    this.inputManager = options.inputManager;

    const initialHandle = (() => {
      try {
        return localStorage.getItem("pcg_player_handle") || "Player 1";
      } catch {
        return "Player 1";
      }
    })();
    const initialHasCustomName = !isReservedOrArchetypeName(initialHandle, prefabManager);
    const resolvedInitialName = resolvePlayerDisplayName(initialHandle, 1, prefabManager);

    // Base character that exists in the arena waiting for a device to claim it
    const initialSpawn = HealthModule.RESPAWN_SPAWNS[Math.floor(Math.random() * HealthModule.RESPAWN_SPAWNS.length)];
    this.baseCharacter = options.character || new Character({
      name: resolvedInitialName,
      hasCustomName: initialHasCustomName,
      color: PLAYER_COLORS[0],
      x: initialSpawn.x,
      y: initialSpawn.y,
      colliderRadius: 0.44,
      mass: 1.2,
      strength: 1.0,
      playerNumber: 1,
    });
    this.baseCharacter.playerId = ""; // Unassigned
    this.baseCharacter.playerNumber = 1;
    this.baseCharacter.playerColor = PLAYER_COLORS[0];
    this.baseCharacter.color = PLAYER_COLORS[0];
    this.baseCharacter.name = resolvedInitialName;
    this.baseCharacter.hasCustomName = initialHasCustomName;
    if (!this.baseCharacter.prefabId) {
      this.baseCharacter.prefabId = "prefab_player";
    }
    this.inputManager.isKeyboardActive = false;
    this.arena.syncEntitiesWithWalls([this.baseCharacter]);

    // Hook input manager on-demand join & disconnect callbacks
    this.inputManager.onKeyboardJoin = () => {
      if (CharacterSelectModal.getInstance().isOpen("touch")) return;
      if (this.isTouchPrimarySession) {
        this.switchTouchSessionToKeyboard();
        return;
      }
      this.promptCharacterSelect("keyboard");
    };

    this.inputManager.onGamepadJoin = (slotIndex: number) => {
      if (CharacterSelectModal.getInstance().isOpen("touch")) return;
      if (this.isTouchPrimarySession) {
        this.switchTouchSessionToGamepad(slotIndex);
        return;
      }
      const slot = this.inputManager.gamepadSlots.get(slotIndex);
      this.promptCharacterSelect(`gamepad-${slotIndex}`, slotIndex, slot?.id);
    };

    this.inputManager.onAuthenticTouch = () => {
      if (CharacterSelectModal.getInstance().isOpen()) {
        return;
      }
      if (!this.isTouchPrimarySession) {
        if (this.players.size === 1) {
          this.adoptSinglePlayerIntoTouchSession();
          return;
        }
        if (this.players.size > 0) {
          return;
        }
        this.promptCharacterSelect("touch");
      } else {
        this.switchTouchSessionToTouch();
      }
    };

    this.inputManager.onTouchSessionKeyboardInput = () => {
      if (this.isTouchPrimarySession) {
        this.switchTouchSessionToKeyboard();
      }
    };

    this.inputManager.onTouchSessionGamepadInput = (slotIndex: number) => {
      if (this.isTouchPrimarySession) {
        this.switchTouchSessionToGamepad(slotIndex);
      }
    };

    this.inputManager.getTouchSessionGamepadSlot = () =>
      this.isTouchPrimarySession && this.activeTouchSessionDevice === "gamepad"
        ? this.activeTouchSessionGamepadSlot
        : null;

    this.inputManager.getTouchSessionCharacter = () =>
      this.getTouchSessionEntry()?.character ?? null;

    this.inputManager.onGamepadDisconnected = (slotIndex: number) => {
      if (this.isTouchPrimarySession) {
        const wasActiveSlot = this.activeTouchSessionGamepadSlot === slotIndex;
        if (wasActiveSlot) {
          this.switchTouchSessionToTouch();
        }
        if (wasActiveSlot || this.touchSessionPlayerId === `gamepad-${slotIndex}`) {
          return;
        }
      }
      this.removeGamepadPlayer(slotIndex);
    };

    this.inputManager.canLockAim = () => {
      return this.isKeyboardAimingTrajectory();
    };
  }

  /**
   * Checks whether the local keyboard player is currently in aiming / throwing / trajectory mode.
   */
  public isKeyboardAimingTrajectory(): boolean {
    if (this.inputManager.devPanel?.isEditMode) return false;
    const kChar = this.players.get("keyboard")?.character ?? this.primaryCharacter;
    if (!kChar || (!kChar.heldObject && !(kChar.telekineticTarget && kChar.isTelekineticObjectControl))) {
      return false;
    }
    if (kChar.isLaserAiming || kChar.isEatingFood) return false;
    return Boolean(kChar.isAimingTrajectory);
    /* const _isAltDown = Boolean(
      this.inputManager.isCombatModifierActive ? this.inputManager.isCombatModifierActive() : (
        this.inputManager.isAltHeld ||
        this.inputManager.isKeyPressed("AltLeft") ||
        this.inputManager.isKeyPressed("AltRight") ||
        this.inputManager.isKeyPressed("ControlLeft") ||
        this.inputManager.isKeyPressed("ControlRight") ||
        this.inputManager.isKeyPressed("KeyF")
      )
    );
    if (isAltDown) {
      return false;
    }
    if (kChar.isPrimaryAbilityNonDirectional()) {
      return Boolean(this.inputManager.isRightMouseDown || this.inputManager.isThrowingPress);
    }
    return true; */
  }

  public get allCharacters(): Character[] {
    const activeChars = Array.from(this.players.values()).map((p) => p.character);
    const remotes = Array.from(this.remotePlayers.values()).map((r: any) => r.character || r);
    const dummies = this.dummyCharacters;
    return [...activeChars, ...remotes, ...dummies, ...this.botCharacters];
  }

  public addBotCharacter(char: Character, controller?: BotController): Character {
    char.controllerType = "ai";
    char.role = "local_ai";
    if (controller) {
      attachBotController(char, controller);
    } else if (!getBotController(char)) {
      attachBotController(char, new BotController());
    }
    if (!this.botCharacters.includes(char)) {
      this.botCharacters.push(char);
    }
    this.arena.syncEntitiesWithWalls([char]);
    this.onPlayersChanged?.();
    return char;
  }

  public spawnBot(options?: {
    name?: string;
    prefabId?: string;
    scriptId?: string;
    profile?: BotProfilePatch;
    x?: number;
    y?: number;
    color?: string;
  }): Character {
    const index = this.botCharacters.length + 1;
    const defaultSpawn = HealthModule.getRandomSpawnPosition({
      existingEntities: this.allCharacters,
      fallbackSlotIndex: index,
    });
    const x = options?.x ?? defaultSpawn.x;
    const y = options?.y ?? defaultSpawn.y;
    const color = options?.color ?? "#38bdf8";
    const name = options?.name ?? `🤖 Bot ${index}`;
    const botId = `bot_${Date.now()}_${index}`;
    const resolvedPrefabId = options?.prefabId || "prefab_bot";

    const char = new Character({
      id: botId,
      x,
      y,
      color,
      colliderRadius: 0.44,
      mass: 1.2,
      strength: 1.0,
      playerId: botId,
      playerNumber: 0,
      name,
      hasCustomName: true,
      controllerType: "ai",
      role: "local_ai",
    });

    const pf = prefabManager.get(resolvedPrefabId) ?? prefabManager.get("prefab_player");
    const usedFallbackGoat = Boolean(pf && pf.id === "prefab_player" && resolvedPrefabId === "prefab_bot");
    if (pf && pf.archetype instanceof Character) {
      applyCharacterConfig(char, serializeCharacter(pf.archetype, { skipControlSchema: true }));
    }
    if (usedFallbackGoat) {
      char.laserModule = null;
    }
    if (char.rigidbodyModule) {
      char.baseMass = char.rigidbodyModule.mass;
    }
    char.prefabId = resolvedPrefabId;
    char.id = botId;
    char.playerId = botId;
    char.name = name;
    char.hasCustomName = true;
    char.color = color;
    char.playerColor = color;
    char.position.x = x;
    char.position.y = y;
    char.position.z = defaultSpawn.z ?? 0;

    const controller = new BotController({
      scriptId: options?.scriptId,
      profile: options?.profile,
    });
    return this.addBotCharacter(char, controller);
  }

  public removeBotCharacter(charOrId: Character | string): boolean {
    const idx = this.botCharacters.findIndex((b) =>
      typeof charOrId === "string" ? b.id === charOrId || b.playerId === charOrId : b === charOrId
    );
    if (idx === -1) return false;
    const [removed] = this.botCharacters.splice(idx, 1);
    removed.cleanupBeforeRemoval();
    detachBotController(removed);
    this.onPlayersChanged?.();
    return true;
  }

  public get primaryCharacter(): Character {
    const k = this.players.get("keyboard");
    if (k) return k.character;
    const first = this.players.values().next().value;
    if (first) return first.character;
    return this.baseCharacter;
  }

  public renamePlayer(playerId: string, newName: string): boolean {
    const trimmed = newName.trim();
    if (!trimmed) return false;
    const isCustom = !isReservedOrArchetypeName(trimmed, prefabManager);

    let found = false;
    const player = this.players.get(playerId);
    if (player) {
      const resolved = resolvePlayerDisplayName(trimmed, player.playerNumber || 1, prefabManager);
      player.name = resolved;
      player.character.name = resolved;
      player.character.hasCustomName = isCustom;
      if (player.isKeyboard || playerId === "keyboard") {
        try { localStorage.setItem("pcg_player_handle", resolved); } catch (_) { }
      }
      found = true;
    }

    if (this.baseCharacter && (this.baseCharacter.playerId === playerId || playerId === "keyboard" || this.baseCharacter.playerId === "")) {
      const resolved = resolvePlayerDisplayName(trimmed, this.baseCharacter.playerNumber || 1, prefabManager);
      this.baseCharacter.name = resolved;
      this.baseCharacter.hasCustomName = isCustom;
      try { localStorage.setItem("pcg_player_handle", resolved); } catch (_) { }
      found = true;
    }

    const remote = this.remotePlayers.get(playerId);
    if (remote) {
      const resolved = resolvePlayerDisplayName(trimmed, remote.playerNumber || 1, prefabManager);
      remote.name = resolved;
      remote.hasCustomName = isCustom;
      found = true;
    }

    if (found) {
      this.onPlayersChanged?.();
      return true;
    }

    return false;
  }

  public syncRemoteCharacter(data: {
    id: string;
    name?: string;
    playerNumber?: number;
    color?: string;
    x: number;
    y: number;
    z: number;
    radius?: number;
    visualSpriteRadius?: number;
    mass?: number;
    prefabId?: string;
    isDying?: boolean;
    facingAngle?: number;
    isClimbing?: boolean;
  }): Character {
    let char = this.remotePlayers.get(data.id);
    if (!char) {
      const pNum = data.playerNumber ?? (this.players.size + this.remotePlayers.size + 1);
      const color = data.color || PLAYER_COLORS[(pNum - 1) % PLAYER_COLORS.length];
      const hasCustom = !isReservedOrArchetypeName(data.name, prefabManager);
      const resolvedName = resolvePlayerDisplayName(data.name, pNum, prefabManager);
      char = new Character({
        id: data.id,
        x: data.x,
        y: data.y,
        color,
        colliderRadius: data.radius || 0.44,
        mass: data.mass ?? 1.2,
        strength: 1.0,
        playerId: data.id,
        playerNumber: pNum,
        name: resolvedName,
        hasCustomName: hasCustom,
        controllerType: "remote",
        role: "remote_player",
      });
      (char as any).isRemotePlayer = true;
      if (data.prefabId) {
        const pf = prefabManager.get(data.prefabId);
        if (pf && pf.archetype instanceof Character) {
          applyCharacterConfig(char, serializeCharacter(pf.archetype));
        }
        char.prefabId = data.prefabId;
      }
      char.id = data.id;
      char.serverCharId = data.id;
      char.controllerType = "remote";
      char.role = "remote_player";
      (char as any).isRemotePlayer = true;
      char.playerId = data.id;
      char.playerNumber = pNum;
      char.color = color;
      char.playerColor = color;
      char.name = resolvedName;
      char.hasCustomName = hasCustom;
      char.position.x = data.x;
      char.position.y = data.y;
      char.position.z = data.z;
      if (data.facingAngle !== undefined) char.facingAngle = data.facingAngle;
      if (data.isClimbing !== undefined) char.isClimbing = data.isClimbing;
      if (data.isDying !== undefined) char.isDying = Boolean(data.isDying);
      if (data.radius !== undefined) {
        char.colliderRadius = data.radius;
        if (char.colliderModule) char.colliderModule.radius = data.radius;
      }
      if (data.visualSpriteRadius !== undefined) {
        char.visualSpriteRadius = data.visualSpriteRadius;
      }
      if (data.mass !== undefined) {
        char.mass = data.mass;
      }
      this.remotePlayers.set(data.id, char);
      this.arena.syncEntitiesWithWalls(this.allCharacters);
      this.onPlayersChanged?.();
    } else {
      if (data.prefabId && data.prefabId !== char.prefabId) {
        const pf = prefabManager.get(data.prefabId);
        if (pf && pf.archetype instanceof Character) {
          const savedPos = { x: char.position.x, y: char.position.y, z: char.position.z };
          const savedColor = data.color || char.playerColor || char.color;
          const savedPNum = data.playerNumber ?? char.playerNumber;
          const savedRawName = data.name || char.name;
          const savedHasCustom = !isReservedOrArchetypeName(savedRawName, prefabManager);
          const savedName = resolvePlayerDisplayName(savedRawName, savedPNum, prefabManager);
          applyCharacterConfig(char, serializeCharacter(pf.archetype));
          char.prefabId = data.prefabId;
          char.id = data.id;
          char.serverCharId = data.id;
          char.playerId = data.id;
          char.playerNumber = savedPNum;
          char.color = savedColor;
          char.playerColor = savedColor;
          char.name = savedName;
          char.hasCustomName = savedHasCustom;
          char.position.x = savedPos.x;
          char.position.y = savedPos.y;
          char.position.z = savedPos.z;
          char.controllerType = "remote";
          char.role = "remote_player";
          (char as any).isRemotePlayer = true;
        }
      }
      if (data.name) {
        const hasCustom = !isReservedOrArchetypeName(data.name, prefabManager);
        const nextName = resolvePlayerDisplayName(data.name, data.playerNumber ?? char.playerNumber ?? 1, prefabManager);
        if (char.name !== nextName) {
          char.name = nextName;
        }
        char.hasCustomName = hasCustom;
      }
      if (data.color && data.color !== char.color) {
        char.color = data.color;
        char.playerColor = data.color;
      }
      if (data.playerNumber !== undefined) {
        char.playerNumber = data.playerNumber;
      }
      if (data.radius !== undefined && Math.abs(char.colliderRadius - data.radius) > 0.005) {
        char.colliderRadius = data.radius;
        if (char.colliderModule) char.colliderModule.radius = data.radius;
      }
      if (data.visualSpriteRadius !== undefined) {
        char.visualSpriteRadius = data.visualSpriteRadius;
      }
      if (data.mass !== undefined && Math.abs(char.mass - data.mass) > 0.01) {
        char.mass = data.mass;
      }
      if (data.isDying !== undefined) {
        char.isDying = Boolean(data.isDying);
      }
    }
    return char;
  }

  public removeRemoteCharacter(id: string): void {
    const char = this.remotePlayers.get(id);
    if (char) {
      char.cleanupBeforeRemoval();
      this.remotePlayers.delete(id);
      this.arena.syncEntitiesWithWalls(this.allCharacters);
      this.onPlayersChanged?.();
    }
  }

  public clearRemoteCharacters(): void {
    for (const char of this.remotePlayers.values()) {
      char.cleanupBeforeRemoval();
    }
    this.remotePlayers.clear();
    this.arena.syncEntitiesWithWalls(this.allCharacters);
    this.onPlayersChanged?.();
  }

  public static readonly MAX_LOCAL_PLAYERS = 4;

  public getNextPlayerNumber(excludePlayerId?: string): number {
    const used = new Set<number>();
    for (const p of this.players.values()) {
      used.add(p.playerNumber);
    }
    const modal = CharacterSelectModal.getInstance();
    for (const [pid, num] of this.pendingSelectPlayerNumbers.entries()) {
      if (pid === excludePlayerId) continue;
      if (!modal.isOpen(pid) && !this.players.has(pid)) {
        this.pendingSelectPlayerNumbers.delete(pid);
        continue;
      }
      used.add(num);
    }
    for (let num = 1; num <= PlayerManager.MAX_LOCAL_PLAYERS; num++) {
      if (!used.has(num)) return num;
    }
    return Math.min(PlayerManager.MAX_LOCAL_PLAYERS, this.players.size + 1);
  }

  /**
   * Enforces sequential player slot numbers (P1, P2, P3, P4) and distinct theme colors
   * across all active local player devices, keeping character colors and name tags in sync.
   */
  public syncLocalPlayerSlots(): void {
    if (this.isOnlineMode) return;
    const entries = Array.from(this.players.values()).sort((a, b) => a.playerNumber - b.playerNumber);
    entries.forEach((p, index) => {
      const slotNum = index + 1;
      const slotColor = PLAYER_COLORS[(slotNum - 1) % PLAYER_COLORS.length];
      p.playerNumber = slotNum;
      p.color = slotColor;
      p.character.playerNumber = slotNum;
      p.character.playerColor = slotColor;
      p.character.color = slotColor;
      if (!p.character.hasCustomName || isReservedOrArchetypeName(p.character.name, prefabManager)) {
        p.character.name = `Player ${slotNum}`;
        p.character.hasCustomName = false;
        p.name = `Player ${slotNum}`;
      }
    });
    if (this.players.size === 0 && this.baseCharacter) {
      this.baseCharacter.playerNumber = 1;
      this.baseCharacter.playerColor = PLAYER_COLORS[0];
      this.baseCharacter.color = PLAYER_COLORS[0];
      if (!this.baseCharacter.hasCustomName || isReservedOrArchetypeName(this.baseCharacter.name, prefabManager)) {
        this.baseCharacter.name = "Player 1";
        this.baseCharacter.hasCustomName = false;
      }
    }
  }

  public getOrAssignLocalJoinOrder(playerId: string): number {
    const existing = this.localJoinOrderByPlayerId.get(playerId);
    if (existing !== undefined) return existing;
    const assigned = this.nextLocalJoinOrder++;
    this.localJoinOrderByPlayerId.set(playerId, assigned);
    return assigned;
  }

  public getLocalJoinOrder(playerId: string): number {
    return this.localJoinOrderByPlayerId.get(playerId) ?? this.nextLocalJoinOrder;
  }

  public getOldestLocalPlayer(): PlayerEntry | null {
    let oldest: PlayerEntry | null = null;
    let oldestOrder = Infinity;
    for (const p of this.players.values()) {
      const order = p.localJoinOrder ?? this.getLocalJoinOrder(p.id);
      if (order < oldestOrder) {
        oldestOrder = order;
        oldest = p;
      }
    }
    return oldest;
  }

  public isOldestLocalPlayer(playerId: string | null): boolean {
    if (this.players.size === 0) return true;
    if (!playerId) return false;
    return this.getOldestLocalPlayer()?.id === playerId;
  }

  public setPendingOnlineUsername(playerId: string, name: string, isCustom: boolean): void {
    this.pendingOnlineUsernames.set(playerId, { name, isCustom });
  }

  public clearPendingOnlineUsernames(): void {
    this.pendingOnlineUsernames.clear();
  }

  public promptCharacterSelect(playerId: string, slotIndex?: number, deviceName?: string): void {
    if (this.isTouchPrimarySession && playerId !== "touch") {
      if (playerId === "keyboard") {
        this.switchTouchSessionToKeyboard();
      } else if (slotIndex !== undefined) {
        this.switchTouchSessionToGamepad(slotIndex);
      }
      return;
    }
    if (this.players.has(playerId)) return;
    if (this.players.size >= PlayerManager.MAX_LOCAL_PLAYERS) return;

    const modal = CharacterSelectModal.getInstance();
    if (modal.isOpen(playerId)) return;

    const hadJoinOrder = this.localJoinOrderByPlayerId.has(playerId);
    const localJoinOrder = this.getOrAssignLocalJoinOrder(playerId);
    const cancelJoin = () => {
      this.pendingSelectPlayerNumbers.delete(playerId);
      this.pendingOnlineUsernames.delete(playerId);
      if (!hadJoinOrder && !this.players.has(playerId)) {
        this.localJoinOrderByPlayerId.delete(playerId);
        if (this.players.size === 0 && this.localJoinOrderByPlayerId.size === 0) {
          this.nextLocalJoinOrder = 1;
        }
      }
      this.onCharacterSelectCancelled?.(playerId);
    };
    const openModal = () => {
      if (this.players.has(playerId)) return;
      if (this.players.size >= PlayerManager.MAX_LOCAL_PLAYERS) return;
      if (modal.isOpen(playerId)) return;

      const playerNum = this.getNextPlayerNumber(playerId);
      this.pendingSelectPlayerNumbers.set(playerId, playerNum);
      modal.open({
        playerNumber: playerNum,
        playerId,
        allowCancel: true,
        onSelect: (prefabId) => {
          this.pendingSelectPlayerNumbers.delete(playerId);
          this.spawnPlayerWithPrefab(playerId, prefabId, playerNum, slotIndex, deviceName);
        },
        onCancel: cancelJoin,
      });
    };

    if (this.isOnlineMode && this.onBeforePromptCharacterSelect) {
      const intercepted = this.onBeforePromptCharacterSelect({
        playerId,
        localJoinOrder,
        slotIndex,
        deviceName,
        proceed: openModal,
        onCancel: cancelJoin,
      });
      if (intercepted) return;
    }

    openModal();
  }

  private resetCharacterLifecycleForSpawn(char: Character): void {
    char.isDying = false;
    (char as any).isAwaitingCharacterSelect = false;
    (char as any).isAwaitingRespawn = false;
    (char as any).isAwaitingInitialServerAdd = false;
    (char as any).awaitingServerSpawnConfirm = false;
    char.hasDiedAwaitingNewPickup = false;
    char.isClimbing = false;
    char.standingWall = null;
    char.isInFlight = false;
    char.knockbackUntilTime = 0;
    char.velocity.x = 0;
    char.velocity.y = 0;
    if (char.hasVerticalVelocity) {
      char.verticalVelocity = 0;
    }
    if (char.rollModule) {
      char.rollModule.angularVelocity.x = 0;
      char.rollModule.angularVelocity.y = 0;
      char.rollModule.angularVelocity.z = 0;
    }
  }

  public spawnPlayerWithPrefab(
    playerId: string,
    prefabId: string,
    playerNum: number,
    slotIndex?: number,
    _deviceName?: string
  ): Character {
    const isKeyboard = playerId === "keyboard";
    const isTouch = playerId === "touch";
    const existing = this.players.get(playerId);
    if (existing) return existing.character;

    this.pendingSelectPlayerNumbers.delete(playerId);
    const usedPlayerNums = new Set<number>();
    for (const p of this.players.values()) {
      usedPlayerNums.add(p.playerNumber);
    }
    const assignedPlayerNum = usedPlayerNums.has(playerNum)
      ? this.getNextPlayerNumber(playerId)
      : playerNum;

    const targetPrefab = prefabManager.get(prefabId);
    const color = PLAYER_COLORS[(assignedPlayerNum - 1) % PLAYER_COLORS.length];
    const slotSpawn = HealthModule.getRandomSpawnPosition({ existingEntities: this.allCharacters, fallbackSlotIndex: assignedPlayerNum - 1 });

    const localJoinOrder = this.getOrAssignLocalJoinOrder(playerId);
    const pendingOnline = this.isOnlineMode ? this.pendingOnlineUsernames.get(playerId) : undefined;
    if (pendingOnline) {
      this.pendingOnlineUsernames.delete(playerId);
    }

    const isBaseUnassigned = !Array.from(this.players.values()).some((p) => p.character === this.baseCharacter);
    const defaultHandle = pendingOnline
      ? pendingOnline.name
      : (isKeyboard || isBaseUnassigned)
        ? (() => {
          try {
            const h = localStorage.getItem("pcg_player_handle");
            if (h && !isReservedOrArchetypeName(h, prefabManager)) return h.trim();
          } catch { }
          return `Player ${assignedPlayerNum}`;
        })()
        : `Player ${assignedPlayerNum}`;

    let char: Character;
    let preservedServerIdentity: {
      serverCharId: string;
      playerNumber: number;
      color: string;
      position: { x: number; y: number; z: number };
      name: string;
      hasCustomName: boolean;
    } | null = null;

    if (isBaseUnassigned) {
      char = this.baseCharacter;
      if (this.isOnlineMode && char.serverCharId && !usedPlayerNums.has(char.playerNumber)) {
        preservedServerIdentity = {
          serverCharId: char.serverCharId,
          playerNumber: char.playerNumber,
          color: char.playerColor || char.color,
          position: { x: char.position.x, y: char.position.y, z: char.position.z },
          name: char.name,
          hasCustomName: char.hasCustomName,
        };
      }
      char.playerId = playerId;
      char.playerNumber = preservedServerIdentity?.playerNumber ?? assignedPlayerNum;
      char.playerColor = preservedServerIdentity?.color ?? color;
      char.color = preservedServerIdentity?.color ?? color;
      char.name = preservedServerIdentity?.hasCustomName ? preservedServerIdentity.name : defaultHandle;
    } else {
      char = new Character({
        x: slotSpawn.x,
        y: slotSpawn.y,
        color,
        colliderRadius: 0.44,
        mass: 1.2,
        strength: 1.0,
        playerId,
        playerNumber: assignedPlayerNum,
        name: defaultHandle,
        hasCustomName: false,
      });
    }

    const resolvedNum = preservedServerIdentity?.playerNumber ?? assignedPlayerNum;
    const preservedHasCustom = pendingOnline
      ? pendingOnline.isCustom
      : preservedServerIdentity
        ? (preservedServerIdentity.hasCustomName && !isReservedOrArchetypeName(preservedServerIdentity.name, prefabManager))
        : !isReservedOrArchetypeName(defaultHandle, prefabManager);
    const preservedName = pendingOnline
      ? (pendingOnline.isCustom ? pendingOnline.name.trim() : `Player ${resolvedNum}`)
      : preservedServerIdentity?.hasCustomName
        ? resolvePlayerDisplayName(preservedServerIdentity.name, resolvedNum, prefabManager)
        : resolvePlayerDisplayName(defaultHandle, resolvedNum, prefabManager);

    char.resetTransientControlState();
    if (targetPrefab && targetPrefab.archetype instanceof Character) {
      const config = serializeCharacter(targetPrefab.archetype, { skipControlSchema: true });
      applyCharacterConfig(char, config);
    }
    this.resetCharacterLifecycleForSpawn(char);
    char.resetDynamicValues();

    if (preservedServerIdentity) {
      char.serverCharId = preservedServerIdentity.serverCharId;
      char.position.x = preservedServerIdentity.position.x;
      char.position.y = preservedServerIdentity.position.y;
      char.position.z = preservedServerIdentity.position.z;
      char.playerNumber = preservedServerIdentity.playerNumber;
      char.playerColor = preservedServerIdentity.color;
      char.color = preservedServerIdentity.color;
    } else {
      char.position.x = slotSpawn.x;
      char.position.y = slotSpawn.y;
      char.position.z = slotSpawn.z ?? 0;
      char.playerNumber = playerNum;
      char.playerColor = color;
      char.color = color;
    }
    char.prefabId = prefabId;
    char.playerId = playerId;
    char.name = preservedName;
    char.hasCustomName = preservedHasCustom;

    const schemaToApply = targetPrefab?.controlSchema || (targetPrefab?.archetype instanceof Character ? targetPrefab.archetype.controlSchema : undefined);
    if (schemaToApply) {
      char.controlSchema = JSON.parse(JSON.stringify(schemaToApply));
    }

    this.arena.syncEntitiesWithWalls([char]);

    if (isTouch) {
      ControlsInspector.getActiveSchema(char);
      this.isTouchPrimarySession = true;
      this.inputManager.isTouchPrimarySession = true;
      this.touchSessionPlayerId = playerId;
      this.activeTouchSessionDevice = "touch";
      this.activeTouchSessionGamepadSlot = null;
      this.inputManager.notifyTouchActive();
    } else if (isKeyboard) {
      this.inputManager.isKeyboardActive = true;
      this.inputManager.hasGameViewFocus = true;
      this.inputManager.isKeyboardSuspended = false;
      this.inputManager.updateCanvasCursorClass();
    } else if (slotIndex !== undefined) {
      const slot = this.inputManager.gamepadSlots.get(slotIndex);
      if (slot) {
        slot.isActive = true;
      }
    }

    const entry: PlayerEntry = {
      id: playerId,
      name: char.name,
      ...(isTouch ? { deviceInfo: "Mobile Touch" } : {}),
      playerNumber: char.playerNumber,
      localJoinOrder,
      color: char.playerColor,
      character: char,
      isKeyboard,
      ...(isTouch ? { isTouch: true } : {}),
      slotIndex,
    };

    this.players.set(playerId, entry);
    this.syncLocalPlayerSlots();
    if (isTouch) {
      this.onTouchUiVisibilityChanged?.(true);
    }
    this.onPlayersChanged?.();
    this.onPlayerJoined?.(entry);

    return char;
  }

  public spawnKeyboardPlayer(): Character {
    const current = this.players.get("keyboard");
    if (current) return current.character;
    if (this.players.size >= PlayerManager.MAX_LOCAL_PLAYERS) {
      return this.primaryCharacter || this.baseCharacter;
    }

    // Check if baseCharacter is currently unassigned (no player device controlling it)
    const isBaseUnassigned = !Array.from(this.players.values()).some((p) => p.character === this.baseCharacter);
    let char: Character;

    if (isBaseUnassigned) {
      char = this.baseCharacter;
      char.playerId = "keyboard";
      if (!char.prefabId) {
        char.prefabId = "prefab_player";
      }
      char.playerNumber = 1;
      char.playerColor = PLAYER_COLORS[0];
      char.color = char.playerColor;
      const savedHandle = (() => {
        try { return localStorage.getItem("pcg_player_handle") || ""; } catch { return ""; }
      })();
      const candidate = !isReservedOrArchetypeName(char.name, prefabManager)
        ? char.name
        : savedHandle;
      char.hasCustomName = !isReservedOrArchetypeName(candidate, prefabManager);
      char.name = resolvePlayerDisplayName(candidate, 1, prefabManager);
    } else {
      const playerNum = this.getNextPlayerNumber();
      const color = PLAYER_COLORS[(playerNum - 1) % PLAYER_COLORS.length];
      const slotSpawn = HealthModule.getRandomSpawnPosition({ existingEntities: this.allCharacters, fallbackSlotIndex: playerNum - 1 });
      const targetPrefabId = this.baseCharacter?.prefabId || "prefab_player";
      const targetPrefab = prefabManager.get(targetPrefabId);

      const savedHandle = (() => {
        try { return localStorage.getItem("pcg_player_handle") || ""; } catch { return ""; }
      })();
      const kbHasCustom = !isReservedOrArchetypeName(savedHandle, prefabManager);
      const defaultName = resolvePlayerDisplayName(savedHandle, playerNum, prefabManager);
      char = new Character({
        x: slotSpawn.x,
        y: slotSpawn.y,
        color,
        colliderRadius: this.baseCharacter.colliderRadius ?? 0.44,
        mass: this.baseCharacter.mass ?? 1.2,
        strength: this.baseCharacter.strength ?? 1.0,
        playerId: "keyboard",
        playerNumber: playerNum,
        name: defaultName,
        hasCustomName: kbHasCustom,
      });

      // Synchronize all attributes from the player prefab archetype (or baseCharacter)
      const sourceChar = (targetPrefab?.archetype instanceof Character) ? targetPrefab.archetype : this.baseCharacter;
      if (sourceChar instanceof Character) {
        const config = serializeCharacter(sourceChar);
        applyCharacterConfig(char, config);
      }

      char.position.x = slotSpawn.x;
      char.position.y = slotSpawn.y;
      char.position.z = slotSpawn.z ?? 0;
      char.playerNumber = playerNum;
      char.playerColor = color;
      char.color = color;
      char.name = defaultName;
      char.hasCustomName = kbHasCustom;
      char.prefabId = targetPrefabId;
      char.playerId = "keyboard";

      const schemaToApply = targetPrefab?.controlSchema || this.baseCharacter.controlSchema;
      if (schemaToApply) {
        char.controlSchema = JSON.parse(JSON.stringify(schemaToApply));
      }
      this.arena.syncEntitiesWithWalls([char]);
    }
    char.resetTransientControlState();
    this.resetCharacterLifecycleForSpawn(char);
    char.resetDynamicValues();

    this.inputManager.isKeyboardActive = true;
    const entry: PlayerEntry = {
      id: "keyboard",
      name: char.name || "Keyboard & Mouse",
      playerNumber: char.playerNumber,
      localJoinOrder: this.getOrAssignLocalJoinOrder("keyboard"),
      color: char.playerColor,
      isKeyboard: true,
      character: char,
    };
    char.onSprintChange = (sprinting: boolean) => {
      if (!sprinting) {
        if (!this.inputManager.isShiftHeld()) {
          this.inputManager.isKeyboardSprintActive = false;
        }
      }
    };
    this.players.set("keyboard", entry);
    this.syncLocalPlayerSlots();

    this.onPlayersChanged?.();
    this.onPlayerJoined?.(entry);
    return char;
  }

  public removeKeyboardPlayer(): void {
    const entry = this.players.get("keyboard");
    if (!entry) return;

    entry.character.cleanupBeforeRemoval();
    entry.character.resetTransientControlState();
    entry.character.velocity.x = 0;
    entry.character.velocity.y = 0;

    const isLastPlayer = this.players.size <= 1;
    if (isLastPlayer) {
      // Don't delete the character! Just remove the keyboard connection
      this.resetCharacterLifecycleForSpawn(entry.character);
      entry.character.playerId = "";
      this.baseCharacter = entry.character;
    } else {
      if (entry.character === this.baseCharacter) {
        const other = Array.from(this.players.values()).find((p) => p.id !== "keyboard");
        if (other) {
          this.baseCharacter = other.character;
        }
      }
    }

    this.players.delete("keyboard");
    this.localJoinOrderByPlayerId.delete("keyboard");
    if (this.players.size === 0) {
      this.isTouchPrimarySession = false;
      this.inputManager.isTouchPrimarySession = false;
      this.touchSessionPlayerId = null;
      this.activeTouchSessionDevice = "touch";
      this.activeTouchSessionGamepadSlot = null;
      this.touchControlsRuntime.clearAllTouches();
      this.onTouchUiVisibilityChanged?.(false);
    } else if (this.touchSessionPlayerId === "keyboard") {
      this.isTouchPrimarySession = false;
      this.inputManager.isTouchPrimarySession = false;
      this.touchSessionPlayerId = null;
      this.activeTouchSessionDevice = "touch";
      this.activeTouchSessionGamepadSlot = null;
      this.touchControlsRuntime.clearAllTouches();
      this.onTouchUiVisibilityChanged?.(false);
    }
    this.inputManager.isKeyboardActive = false;
    this.syncLocalPlayerSlots();
    this.onPlayersChanged?.();
    this.onPlayerRemoved?.("keyboard");
  }

  public spawnGamepadPlayer(slotIndex: number, gamepadName?: string): Character {
    const key = `gamepad-${slotIndex}`;
    const existing = this.players.get(key);
    if (existing) return existing.character;
    if (this.players.size >= PlayerManager.MAX_LOCAL_PLAYERS) {
      return this.primaryCharacter || this.baseCharacter;
    }

    const cleanName = gamepadName
      ? (gamepadName.length > 28 ? gamepadName.slice(0, 28) + "…" : gamepadName)
      : `Controller #${slotIndex + 1}`;

    // If keyboard was created or placeholder exists but keyboard is NOT active (no keyboard/mouse input was ever used)
    // and keyboard is the only player holding baseCharacter, remove it so the controller claims baseCharacter!
    if (this.players.has("keyboard") && !this.inputManager.isKeyboardActive && this.players.size === 1) {
      this.removeKeyboardPlayer();
    }

    const isBaseUnassigned = !Array.from(this.players.values()).some((p) => p.character === this.baseCharacter);
    let char: Character;

    if (isBaseUnassigned) {
      char = this.baseCharacter;
      char.playerId = key;
      if (!char.prefabId) {
        char.prefabId = "prefab_player";
      }
      char.playerNumber = 1;
      char.playerColor = PLAYER_COLORS[0];
      char.color = char.playerColor;
      if (!char.hasCustomName || isReservedOrArchetypeName(char.name, prefabManager)) {
        const savedHandle = (() => {
          try { return localStorage.getItem("pcg_player_handle") || ""; } catch { return ""; }
        })();
        const resolved = resolvePlayerDisplayName(savedHandle, 1, prefabManager);
        char.name = resolved;
        char.hasCustomName = !isReservedOrArchetypeName(resolved, prefabManager);
      }
    } else {
      const playerNum = this.getNextPlayerNumber();
      const color = PLAYER_COLORS[(playerNum - 1) % PLAYER_COLORS.length];
      const slotSpawn = HealthModule.getRandomSpawnPosition({ existingEntities: this.allCharacters, fallbackSlotIndex: playerNum - 1 });
      const targetPrefabId = this.baseCharacter?.prefabId || "prefab_player";
      const targetPrefab = prefabManager.get(targetPrefabId);

      const defaultName = `Player ${playerNum}`;
      char = new Character({
        x: slotSpawn.x,
        y: slotSpawn.y,
        color,
        colliderRadius: this.baseCharacter.colliderRadius ?? 0.44,
        mass: this.baseCharacter.mass ?? 1.2,
        strength: this.baseCharacter.strength ?? 1.0,
        playerId: key,
        playerNumber: playerNum,
        name: defaultName,
        hasCustomName: false,
      });

      // Synchronize all attributes from the player prefab archetype (or baseCharacter)
      const sourceChar = (targetPrefab?.archetype instanceof Character) ? targetPrefab.archetype : this.baseCharacter;
      if (sourceChar instanceof Character) {
        const config = serializeCharacter(sourceChar);
        applyCharacterConfig(char, config);
      }

      char.position.x = slotSpawn.x;
      char.position.y = slotSpawn.y;
      char.position.z = slotSpawn.z ?? 0;
      char.playerNumber = playerNum;
      char.playerColor = color;
      char.color = color;
      char.name = defaultName;
      char.hasCustomName = false;
      char.prefabId = targetPrefabId;
      char.playerId = key;

      const schemaToApply = targetPrefab?.controlSchema || this.baseCharacter.controlSchema;
      if (schemaToApply) {
        char.controlSchema = JSON.parse(JSON.stringify(schemaToApply));
      }
      this.arena.syncEntitiesWithWalls([char]);
    }
    char.resetTransientControlState();
    this.resetCharacterLifecycleForSpawn(char);
    char.resetDynamicValues();

    const entry: PlayerEntry = {
      id: key,
      name: char.hasCustomName && char.name ? char.name : `Player ${char.playerNumber}`,
      deviceInfo: cleanName,
      playerNumber: char.playerNumber,
      localJoinOrder: this.getOrAssignLocalJoinOrder(key),
      color: char.playerColor,
      isKeyboard: false,
      slotIndex,
      character: char,
    };
    char.onSprintChange = (sprinting: boolean) => {
      if (!sprinting && entry.slotIndex !== undefined) {
        const gSlot = this.inputManager.gamepadSlots.get(entry.slotIndex);
        if (gSlot) gSlot.sprintArmed = false;
      }
    };
    this.players.set(key, entry);
    this.syncLocalPlayerSlots();

    const slot = this.inputManager.gamepadSlots.get(slotIndex);
    if (slot) {
      slot.isActive = true;
      slot.aimOffsetInitialized = false;
    }

    this.onPlayersChanged?.();
    this.onPlayerJoined?.(entry);
    return char;
  }

  public removeGamepadPlayer(slotIndex: number): void {
    const key = `gamepad-${slotIndex}`;
    const entry = this.players.get(key);
    if (!entry) return;

    entry.character.cleanupBeforeRemoval();
    entry.character.resetTransientControlState();
    entry.character.velocity.x = 0;
    entry.character.velocity.y = 0;

    const isLastPlayer = this.players.size <= 1;
    if (isLastPlayer) {
      // Don't delete the character! Just remove the gamepad connection
      this.resetCharacterLifecycleForSpawn(entry.character);
      entry.character.playerId = "";
      this.baseCharacter = entry.character;
    } else {
      if (entry.character === this.baseCharacter) {
        const other = Array.from(this.players.values()).find((p) => p.id !== key);
        if (other) {
          this.baseCharacter = other.character;
        }
      }
    }

    this.players.delete(key);
    this.localJoinOrderByPlayerId.delete(key);
    if (this.players.size === 0 || this.touchSessionPlayerId === key) {
      this.isTouchPrimarySession = false;
      this.inputManager.isTouchPrimarySession = false;
      this.touchSessionPlayerId = null;
      this.activeTouchSessionDevice = "touch";
      this.activeTouchSessionGamepadSlot = null;
      this.touchControlsRuntime.clearAllTouches();
      this.onTouchUiVisibilityChanged?.(false);
    }

    const slot = this.inputManager.gamepadSlots.get(slotIndex);
    if (slot) {
      slot.isActive = false;
    }

    this.syncLocalPlayerSlots();
    this.onPlayersChanged?.();
    this.onPlayerRemoved?.(key);
  }

  public getTouchSessionEntry(): PlayerEntry | null {
    if (!this.isTouchPrimarySession) return null;
    if (this.touchSessionPlayerId) {
      const byId = this.players.get(this.touchSessionPlayerId);
      if (byId) return byId;
    }
    const direct = this.players.get("touch");
    if (direct) return direct;
    for (const p of this.players.values()) {
      if (p.isTouch) return p;
    }
    return null;
  }

  public adoptSinglePlayerIntoTouchSession(): boolean {
    if (this.isTouchPrimarySession) {
      this.switchTouchSessionToTouch();
      return true;
    }
    if (this.players.size !== 1 || CharacterSelectModal.getInstance().isOpen()) {
      return false;
    }
    const soleEntry = this.players.values().next().value;
    if (!soleEntry) return false;
    ControlsInspector.getActiveSchema(soleEntry.character);
    soleEntry.isTouch = true;
    soleEntry.isKeyboard = false;
    soleEntry.slotIndex = undefined;
    this.isTouchPrimarySession = true;
    this.inputManager.isTouchPrimarySession = true;
    this.touchSessionPlayerId = soleEntry.id;
    this.activeTouchSessionDevice = "gamepad";
    this.activeTouchSessionGamepadSlot = null;
    this.switchTouchSessionToTouch();
    return true;
  }

  public spawnTouchPlayer(): Character {
    const existing = this.players.get("touch");
    if (existing) {
      this.switchTouchSessionToTouch();
      return existing.character;
    }

    const char = this.baseCharacter;
    char.playerId = "touch";
    if (!char.prefabId) {
      char.prefabId = "prefab_player";
    }
    char.playerNumber = 1;
    char.playerColor = PLAYER_COLORS[0];
    char.color = char.playerColor;
    const savedHandle = (() => {
      try { return localStorage.getItem("pcg_player_handle") || ""; } catch { return ""; }
    })();
    const candidate = !isReservedOrArchetypeName(char.name, prefabManager) ? char.name : savedHandle;
    char.hasCustomName = !isReservedOrArchetypeName(candidate, prefabManager);
    char.name = resolvePlayerDisplayName(candidate, 1, prefabManager);

    // Ensure touch schema widgets/blocks are initialized (defaults to Laser Goat)
    ControlsInspector.getActiveSchema(char);
    char.resetTransientControlState();
    this.resetCharacterLifecycleForSpawn(char);
    char.resetDynamicValues();

    this.isTouchPrimarySession = true;
    this.inputManager.isTouchPrimarySession = true;
    this.touchSessionPlayerId = "touch";
    this.activeTouchSessionDevice = "touch";
    this.activeTouchSessionGamepadSlot = null;
    this.inputManager.notifyTouchActive();

    const entry: PlayerEntry = {
      id: "touch",
      name: char.name || "Touch Player",
      deviceInfo: "Mobile Touch",
      playerNumber: char.playerNumber,
      localJoinOrder: this.getOrAssignLocalJoinOrder("touch"),
      color: char.playerColor,
      isKeyboard: false,
      isTouch: true,
      character: char,
    };
    this.players.set("touch", entry);
    this.syncLocalPlayerSlots();
    this.onTouchUiVisibilityChanged?.(true);
    this.onPlayersChanged?.();
    this.onPlayerJoined?.(entry);
    return char;
  }

  public switchTouchSessionToGamepad(slotIndex: number): void {
    if (!this.isTouchPrimarySession) return;
    if (this.activeTouchSessionDevice === "gamepad" && this.activeTouchSessionGamepadSlot === slotIndex) {
      return;
    }
    this.touchControlsRuntime.clearAllTouches();
    this.inputManager.clearHeldInputs();
    this.inputManager.isKeyboardActive = false;
    this.activeTouchSessionDevice = "gamepad";
    this.activeTouchSessionGamepadSlot = slotIndex;
    const touchEntry = this.getTouchSessionEntry();
    if (touchEntry) {
      touchEntry.slotIndex = slotIndex;
    }
    const slot = this.inputManager.gamepadSlots.get(slotIndex);
    if (slot) {
      slot.isActive = true;
      slot.aimOffsetInitialized = false;
    }
    this.onTouchUiVisibilityChanged?.(false);
    this.onPlayersChanged?.();
  }

  public switchTouchSessionToKeyboard(): void {
    if (!this.isTouchPrimarySession) return;
    if (this.activeTouchSessionDevice === "keyboard") return;
    this.touchControlsRuntime.clearAllTouches();
    this.inputManager.suppressHeldGamepadButtons();
    this.activeTouchSessionDevice = "keyboard";
    this.activeTouchSessionGamepadSlot = null;
    const touchEntry = this.getTouchSessionEntry();
    if (touchEntry) {
      touchEntry.slotIndex = undefined;
    }
    this.inputManager.isKeyboardActive = true;
    this.inputManager.hasGameViewFocus = true;
    this.inputManager.isKeyboardSuspended = false;
    this.onTouchUiVisibilityChanged?.(false);
    this.onPlayersChanged?.();
  }

  public switchTouchSessionToTouch(): void {
    if (!this.isTouchPrimarySession) return;
    if (this.activeTouchSessionDevice === "touch") {
      this.inputManager.notifyTouchActive();
      this.onTouchUiVisibilityChanged?.(true);
      return;
    }
    this.inputManager.clearHeldInputs();
    this.inputManager.suppressHeldGamepadButtons();
    this.inputManager.notifyTouchActive();
    this.activeTouchSessionDevice = "touch";
    this.activeTouchSessionGamepadSlot = null;
    const touchEntry = this.getTouchSessionEntry();
    if (touchEntry) {
      touchEntry.slotIndex = undefined;
    }
    this.onTouchUiVisibilityChanged?.(true);
    this.onPlayersChanged?.();
  }

  public removeTouchPlayer(): void {
    const entry = this.players.get("touch") || this.getTouchSessionEntry();
    if (!entry) return;
    const removedId = entry.id;
    this.touchControlsRuntime.clearAllTouches();
    entry.character.cleanupBeforeRemoval();
    entry.character.resetTransientControlState();
    this.resetCharacterLifecycleForSpawn(entry.character);
    entry.character.playerId = "";
    this.baseCharacter = entry.character;
    this.players.delete(removedId);
    this.localJoinOrderByPlayerId.delete(removedId);
    if (this.players.size === 0 || this.touchSessionPlayerId === removedId) {
      this.isTouchPrimarySession = false;
      this.inputManager.isTouchPrimarySession = false;
      this.touchSessionPlayerId = null;
      this.activeTouchSessionDevice = "touch";
      this.activeTouchSessionGamepadSlot = null;
      this.onTouchUiVisibilityChanged?.(false);
    }
    this.syncLocalPlayerSlots();
    this.onPlayersChanged?.();
    this.onPlayerRemoved?.(removedId);
  }

  public removePlayer(playerId: string): void {
    if (playerId === "touch") {
      this.removeTouchPlayer();
    } else if (playerId === "keyboard") {
      this.removeKeyboardPlayer();
    } else if (playerId.startsWith("gamepad-")) {
      const idx = parseInt(playerId.replace("gamepad-", ""), 10);
      if (!isNaN(idx)) {
        this.removeGamepadPlayer(idx);
      }
    }
  }

  /**
   * Captures the input packets for all active players in the arena on the current tick.
   */
  public capturePlayerInputs(isEditMode: boolean, objects: GameObject[] = []): Map<string, PlayerInputPacket> {
    const map = new Map<string, PlayerInputPacket>();
    const input = this.inputManager;

    // 1. Keyboard & Mouse Input Capture (Fully Schema-Driven via kSchema)
    const tEntry = this.getTouchSessionEntry();
    const touchUsingKeyboard = Boolean(tEntry && this.isTouchPrimarySession && this.activeTouchSessionDevice === "keyboard");
    const rawKbEntry = this.players.get("keyboard");
    const kEntry =
      rawKbEntry && (!rawKbEntry.isTouch || touchUsingKeyboard)
        ? rawKbEntry
        : touchUsingKeyboard
          ? tEntry ?? undefined
          : undefined;
    const isUnassignedKeyboard = !kEntry && !this.isTouchPrimarySession && this.players.size === 0 && input.isKeyboardActive && !input.isKeyboardSuspended;
    const kCharCheck = kEntry ? kEntry.character : this.baseCharacter;
    if ((kEntry || isUnassignedKeyboard) && !input.isKeyboardSuspended && !input.isKeyboardMenuBlockingInput?.() && !kCharCheck.isDying && !(kCharCheck as any).isAwaitingRespawn) {
      const kChar = kEntry ? kEntry.character : this.baseCharacter;
      const kSchema = ControlsInspector.getActiveSchema(kChar);
      const isHolding = kChar.heldObject !== null || Boolean(kChar.grappledTarget) || Boolean(kChar.telekineticTarget);
      const isHoldingConsumable = Boolean(kChar.canConsumeHeldObject ? kChar.canConsumeHeldObject() : false);

      // Target discovery in reach for pickup, grapple, swap, or telekinesis
      let grabTargetObject: GameObject | null = null;
      if (kChar.pickupModule || kChar.grappleModule || kChar.telekinesisModule) {
        const candidateEntities = [...this.allCharacters.filter((c) => c !== kChar), ...objects].filter(
          (c) => c !== kChar.heldObject && c !== (kChar as any).grappledTarget && c !== kChar.telekineticTarget
        );
        const target = GrabIntentArbiter.findTarget(
          kChar,
          input.actualMousePos.x,
          input.actualMousePos.y,
          candidateEntities,
          this.arena.wallHeight,
          Infinity,
          this.arena.visualAltitudeScale ?? 0.5
        );
        if (target) {
          grabTargetObject = target;
        }
      }

      // Input state accessors for schema evaluation
      const keyStates = {
        isDown: (code: string) => input.isKeyPressed(code),
        justPressed: (code: string) => input.isKeyPressed(code) && !this.prevKeysPressed.has(code),
        justReleased: (code: string) => !input.isKeyPressed(code) && this.prevKeysPressed.has(code),
      };

      const isMouseBtnDown = (btn: number) => {
        if (btn === 0) return input.isMouseDown;
        if (btn === 1) return Boolean(input.isMiddleMouseDown);
        if (btn === 2) return input.isRightMouseDown;
        return false;
      };
      const mouseStates = {
        isDown: isMouseBtnDown,
        justPressed: (btn: number) => isMouseBtnDown(btn) && !this.prevMouseButtons.has(btn),
        justReleased: (btn: number) => !isMouseBtnDown(btn) && this.prevMouseButtons.has(btn),
        worldPos: input.actualMousePos,
      };

      const execCtx: ControlExecutionContext = {
        character: kChar,
        arena: this.arena,
        dt: 1 / 60,
        schema: kSchema,
        isHoldingItem: isHolding,
        heldItemIsEdible: isHoldingConsumable,
        heldItemHasPrimaryAbility: Boolean(kChar.hasPrimaryItemAbility ? kChar.hasPrimaryItemAbility() : false),
        targetInReach: grabTargetObject,
        isGrounded: Boolean(kChar.isRestingOnSurface),
        isClimbing: Boolean(kChar.isClimbing),
        stagedAction: kChar.stagedAction,
        stagedActions: kChar.stagedActions,
        getStage: (group = "default") => kChar.getStage(group),
        facingAngle: kChar.facingAngle ?? 0,
        mouseAimPos: input.actualMousePos,
        reticleAimPos: input.actualMousePos,
        isKeyDown: (code: string) => input.isKeyPressed(code),
        isMouseButtonDown: isMouseBtnDown,
        isGamepadButtonDown: () => false,
        getGamepadAxis: () => ({ x: 0, y: 0 }),
        keyStates,
        mouseStates,
      };

      if (!kSchema.keyboardMouse.blocks) {
        kSchema.keyboardMouse.blocks = JSON.parse(JSON.stringify(DefaultControlBlocks));
      }
      if (kSchema.keyboardMouse.blocks && kSchema.keyboardMouse.blocks.length > 0) {
        const packet = ModularBlockEvaluator.evaluateBlocks(kSchema.keyboardMouse.blocks, execCtx, input);
        const targetId = touchUsingKeyboard ? (tEntry?.id || "touch") : "keyboard";
        packet.playerId = targetId;
        map.set(targetId, packet);
        input.aimLockRawDelta = 0;
        input.aimLockRawDx = 0;
        input.aimLockRawDy = 0;
      } else if (kSchema.keyboardMouse.channels) {
        const packet = ControlSchemaArbiter.evaluateChannels(kSchema.keyboardMouse.channels, execCtx, input);
        const targetId = touchUsingKeyboard ? (tEntry?.id || "touch") : "keyboard";
        packet.playerId = targetId;
        map.set(targetId, packet);
        input.aimLockRawDelta = 0;
        input.aimLockRawDx = 0;
        input.aimLockRawDy = 0;
      } else {
        // 1. Locomotion Movement Vector
        let moveX = 0;
        let moveY = 0;
        const locoCfg = kSchema.keyboardMouse.locomotion;
        if (locoCfg.mode === "forwardFacingDrive") {
          const aimDx = input.actualMousePos.x - kChar.position.x;
          const aimDy = input.actualMousePos.y - kChar.position.y;
          if (Math.hypot(aimDx, aimDy) > 0.05) {
            kChar.facingAngle = Math.atan2(aimDy, aimDx);
          }

          const isFwd = locoCfg.forwardTrigger
            ? ControlSchemaArbiter.isTriggerActive(locoCfg.forwardTrigger, execCtx, keyStates, mouseStates)
            : false;

          const fwdAngle = kChar.facingAngle ?? 0;
          const fwdX = Math.cos(fwdAngle);
          const fwdY = Math.sin(fwdAngle);
          const leftX = -fwdY;
          const leftY = fwdX;

          if (isFwd) {
            moveX += fwdX;
            moveY += fwdY;
          }
          if (locoCfg.reverseKey && keyStates.isDown(locoCfg.reverseKey)) {
            moveX -= fwdX * 0.75;
            moveY -= fwdY * 0.75;
          }
          if (locoCfg.strafeLeftKey && keyStates.isDown(locoCfg.strafeLeftKey)) {
            moveX += leftX * 0.85;
            moveY += leftY * 0.85;
          }
          if (locoCfg.strafeRightKey && keyStates.isDown(locoCfg.strafeRightKey)) {
            moveX -= leftX * 0.85;
            moveY -= leftY * 0.85;
          }
        } else {
          // Direct 8-Way Vector — strictly schema-driven (no unconfigured key fallbacks)
          const upKey = locoCfg.moveForwardKey;
          const downKey = locoCfg.reverseKey;
          const leftKey = locoCfg.strafeLeftKey;
          const rightKey = locoCfg.strafeRightKey;

          if (upKey && keyStates.isDown(upKey)) moveY -= 1;
          if (downKey && keyStates.isDown(downKey)) moveY += 1;
          if (leftKey && keyStates.isDown(leftKey)) moveX -= 1;
          if (rightKey && keyStates.isDown(rightKey)) moveX += 1;
        }

        const moveMag = Math.hypot(moveX, moveY);
        if (moveMag > 1.0) {
          moveX /= moveMag;
          moveY /= moveMag;
        }

        // 2. Aiming Paradigm & Facing Angle
        const aimCfg = kSchema.keyboardMouse.aiming;
        if (aimCfg.mode === "faceMouseCursor") {
          const aimDx = input.actualMousePos.x - kChar.position.x;
          const aimDy = input.actualMousePos.y - kChar.position.y;
          if (Math.hypot(aimDx, aimDy) > 0.05) {
            kChar.facingAngle = Math.atan2(aimDy, aimDx);
          }
        } else if (aimCfg.mode === "faceMovement") {
          if (moveMag > 0.05) {
            kChar.facingAngle = Math.atan2(moveY, moveX);
          }
        }

        // 3. Schema Action Rules Evaluation (Sorted by priority descending)
        let isSprinting = false;
        let isJumpHeld = false;
        let isGrabHeld = false;
        let isDrop = false;
        let isSwap = false;
        let isThrow = false;
        let isUsingItem = false;
        let isLaserAiming = false;
        let isLaserFiring = false;
        let isMeleeRequested = false;
        let isAimingTrajectory = false;

        const executedKbmThreads = new Set<string>();
        const executeKbmRules = (ruleList: ControlRule[]) => {
          const sortedRules = [...ruleList].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
          for (const rule of sortedRules) {
            if (rule.enabled === false) continue;
            const threadKey = rule.threadId ?? null;
            if (threadKey && executedKbmThreads.has(threadKey)) {
              continue;
            }

            if (!ControlSchemaArbiter.isRuleApplicable(rule, execCtx, kSchema, "keyboardMouse", keyStates, mouseStates)) {
              continue;
            }

            if (threadKey) {
              executedKbmThreads.add(threadKey);
            }
            ControlsInspector.notifyRuleFired(rule.id);

            const statements = ControlSchemaArbiter.getRuleBody(rule);
            const effTrigger = ControlSchemaArbiter.resolveEffectiveTrigger(rule, kSchema, "keyboardMouse");

            for (const stmt of statements) {
              if (stmt.type === "action") {
                const act = stmt.action;
                const mid = act.moduleId;
                const intent = act.intent;

                if (mid === "locomotion") {
                  if (intent === "jump") isJumpHeld = true;
                  else if (intent === "holdSprint") isSprinting = true;
                  else if (intent === "toggleSprint") {
                    if (effTrigger.mode === "press" ? (keyStates.justPressed(effTrigger.code) || mouseStates.justPressed(effTrigger.code === "MouseLeft" ? 0 : 2)) : true) {
                      kChar.setSprinting(!kChar.isSprinting);
                    }
                    isSprinting = Boolean(kChar.isSprinting);
                  }
                } else if (mid === "throw" || mid === "throwPickup") {
                  if (intent === "aimThrow") isAimingTrajectory = true;
                  else if (intent === "releaseThrow") isThrow = true;
                  else if (intent === "pickupReach") isGrabHeld = true;
                  else if (intent === "dropItem") isDrop = true;
                  else if (intent === "swap" || intent === "swapItem") isSwap = true;
                } else if (mid === "pickup") {
                  if (intent === "pickupReach") isGrabHeld = true;
                  else if (intent === "dropItem") isDrop = true;
                  else if (intent === "swap" || intent === "swapItem") isSwap = true;
                } else if (mid === "laser") {
                  if (intent === "aimLaser") isLaserAiming = true;
                  else if (intent === "fireLaser") {
                    isLaserFiring = true;
                    isLaserAiming = true;
                  }
                } else if (mid === "melee") {
                  if (intent === "punch") isMeleeRequested = true;
                } else if (mid === "heldItem" || mid === "item" || mid === "consume") {
                  if (intent === "primaryItemAbility" || intent === "eatHeldItem") isUsingItem = true;
                } else if (mid === "staging") {
                  if (intent === "setStage") {
                    kChar.setStage(act.args?.group || act.args?.stageSet || "default", act.args?.stage || "none");
                  } else if (intent.includes("Laser")) {
                    kChar.stagedAction = "laser";
                  } else if (intent.includes("Throw")) {
                    kChar.stagedAction = "throw";
                  } else if (intent.includes("Pickup") || intent.includes("Grab")) {
                    kChar.stagedAction = "pickup";
                  } else if (intent.includes("Melee")) {
                    kChar.stagedAction = "melee";
                  } else if (intent === "clearStage") {
                    kChar.stagedAction = "none";
                  }
                }
              } else if (stmt.type === "nestedThread") {
                executeKbmRules(stmt.rules);
              }
            }
          }
        };

        executeKbmRules(kSchema.keyboardMouse.rules);

        kChar.isAimingTrajectory = isAimingTrajectory;
        kChar.isLaserAiming = isLaserAiming;
        kChar.isLaserFiring = isLaserFiring;
        kChar.isMeleeRequested = isMeleeRequested;

        // When aiming or holding with directional intent, face aim cursor
        if (isLaserAiming || isLaserFiring || isMeleeRequested || isAimingTrajectory) {
          const aimDx = input.actualMousePos.x - kChar.position.x;
          const laserScale = (isLaserAiming || isLaserFiring) ? (this.arena.visualAltitudeScale ?? 0.5) : 0;
          const aimDy = (input.actualMousePos.y + (kChar.position.z ?? 0) * laserScale) - kChar.position.y;
          if (Math.hypot(aimDx, aimDy) > 0.05) {
            kChar.facingAngle = Math.atan2(aimDy, aimDx);
            if (isAimingTrajectory) {
              kChar.lastThrowAimAngle = kChar.facingAngle;
            }
          }
        }

        const isMouseAiming = !isEditMode && (isLaserAiming || isAimingTrajectory);

        const kLaunchVel = isThrow && kChar.activeTrajectory?.launchVel ? kChar.activeTrajectory.launchVel : undefined;
        const kLaunchPos = isThrow && kChar.activeTrajectory?.launchPos ? kChar.activeTrajectory.launchPos : undefined;

        map.set("keyboard", {
          playerId: "keyboard",
          moveX,
          moveY,
          isSprinting: isSprinting || Boolean(kChar.isSprinting),
          isJumpHeld,
          isGrabHeld,
          grabTargetObjectId: (isGrabHeld || isSwap) && grabTargetObject ? PlayerManager.getNetworkEntityId(grabTargetObject) : null,
          isDrop,
          isThrow,
          isSwap,
          isUsingItem,
          isLaserAiming,
          isLaserFiring,
          laserAimX: input.actualMousePos.x,
          laserAimY: input.actualMousePos.y,
          isMeleeRequested,
          meleeAimDirX: (input.actualMousePos.x - kChar.position.x) / (Math.hypot(input.actualMousePos.x - kChar.position.x, input.actualMousePos.y - kChar.position.y) || 1),
          meleeAimDirY: (input.actualMousePos.y - kChar.position.y) / (Math.hypot(input.actualMousePos.x - kChar.position.x, input.actualMousePos.y - kChar.position.y) || 1),
          meleeAimX: input.actualMousePos.x,
          meleeAimY: input.actualMousePos.y,
          aimX: input.actualMousePos.x,
          aimY: input.actualMousePos.y,
          isAiming: isMouseAiming,
          isLockHeld: false,
          lockedAimPos: null,
          aimLockDelta: 0,
          facingAngle: kChar.facingAngle,
          ...(kLaunchVel ? {
            launchVx: kLaunchVel.vx,
            launchVy: kLaunchVel.vy,
            launchVz: kLaunchVel.vz,
          } : {}),
          ...(kLaunchPos ? {
            launchStartX: kLaunchPos.x,
            launchStartY: kLaunchPos.y,
            launchStartZ: kLaunchPos.z,
          } : {}),
        } as any);
        input.aimLockRawDelta = 0;
        input.aimLockRawDx = 0;
        input.aimLockRawDy = 0;
      }
    }

    // 1b. Mobile Touch Input Capture (mutually exclusive with keyboard/gamepad on the same character)
    if (tEntry && this.isTouchPrimarySession && this.activeTouchSessionDevice === "touch") {
      const tChar = tEntry.character;
      if (!tChar.isDying && !(tChar as any).isAwaitingRespawn) {
        const tSchema = ControlsInspector.getActiveSchema(tChar);
        const touchWidgets = TouchWidgetInheritance.resolveWidgets(tSchema.touch?.widgets || [], tChar.prefabId ?? undefined);
        const touchBlocks = tSchema.touch?.blocks || [];
        if (tChar.rollMovementModule?.enabled && !RollMovementCapability.hasRollEnergy(tChar, 1 / 60)) {
          const rollBlk = touchBlocks.find(
            (blk) => blk && blk.enabled && blk.type === "rollMovement"
          ) as { forwardTrigger?: { code?: string | null }; sprint?: { code?: string | null } } | undefined;
          if (rollBlk) {
            const unlockIds = new Set<string>();
            for (const code of [rollBlk.forwardTrigger?.code, rollBlk.sprint?.code]) {
              if (typeof code === "string" && code.startsWith("Touch:")) {
                const wid = code.split(":")[1];
                if (wid) unlockIds.add(wid);
              }
            }
            for (const wid of unlockIds) {
              this.touchControlsRuntime.unlockSwitch(wid);
            }
          }
        }
        const touchStates = this.touchControlsRuntime.stepFrame(performance.now(), touchWidgets);
        const charRings = this.touchControlsRuntime.getActiveCharacterRings(
          touchWidgets,
          tSchema.touch?.centerRingScale
        );
        (tChar as any)._touchCharacterRings = charRings.length > 0 ? charRings : null;
        const switchIndicators = this.touchControlsRuntime.getActiveSwitchStageIndicators(
          touchWidgets,
          performance.now()
        );
        (tChar as any)._touchSwitchIndicators = switchIndicators.length > 0 ? switchIndicators : null;
        const isHolding = tChar.heldObject !== null || Boolean(tChar.grappledTarget) || Boolean(tChar.telekineticTarget);
        const isHoldingConsumable = Boolean(tChar.canConsumeHeldObject ? tChar.canConsumeHeldObject() : false);

        // Target discovery: use active grab/consume selection cursor when dragging, otherwise closest target to character for quick-tap pickup
        let grabTargetObject: GameObject | null = null;
        if (tChar.pickupModule || tChar.grappleModule || tChar.telekinesisModule) {
          const candidateEntities = [...this.allCharacters.filter((c) => c !== tChar), ...objects].filter(
            (c) => c !== tChar.heldObject && c !== (tChar as any).grappledTarget && c !== tChar.telekineticTarget
          );
          const touchItemBlk = touchBlocks.find((blk) => blk && blk.enabled && blk.type === "itemInteraction") as any;
          const getWid = (code?: string | null) =>
            code && code.startsWith("Touch:") ? (code.split(":")[1] || null) : null;
          const grabWid = getWid(touchItemBlk?.touchGrabAimVectorCode) || getWid(touchItemBlk?.swap?.code);
          const consumeWid = getWid(touchItemBlk?.touchConsumeAimVectorCode) || getWid(touchItemBlk?.consume?.code);
          const grabCursor = (tChar as any)._touchGrabCursorPos as { x: number; y: number; active: boolean } | undefined;
          const lastGrabCursor = (tChar as any)._touchLastGrabCursorPos as { x: number; y: number } | undefined;
          const consumeCursor = (tChar as any)._touchConsumeCursorPos as { x: number; y: number; active: boolean } | undefined;
          const lastConsumeCursor = (tChar as any)._touchLastConsumeCursorPos as { x: number; y: number } | undefined;

          const grabReleased = Boolean(grabWid && touchStates.isDown(`Touch:${grabWid}:dragRelease`));
          const consumeReleased = Boolean(consumeWid && touchStates.isDown(`Touch:${consumeWid}:dragRelease`));

          const hoverScale = this.arena.visualAltitudeScale ?? 0.5;
          const charVisualPos = {
            x: tChar.position.x,
            y: tChar.position.y - (tChar.position.z ?? 0) * hoverScale,
          };
          const queryPos = grabCursor?.active
            ? { x: grabCursor.x, y: grabCursor.y }
            : consumeCursor?.active
              ? { x: consumeCursor.x, y: consumeCursor.y }
              : (lastGrabCursor && grabReleased)
                ? lastGrabCursor
                : (lastConsumeCursor && consumeReleased)
                  ? lastConsumeCursor
                  : charVisualPos;
          grabTargetObject = GrabIntentArbiter.findTarget(
            tChar,
            queryPos.x,
            queryPos.y,
            candidateEntities,
            this.arena.wallHeight,
            Infinity,
            hoverScale
          );
        }

        const tExecCtx: ControlExecutionContext = {
          character: tChar,
          arena: this.arena,
          dt: 1 / 60,
          schema: tSchema,
          isHoldingItem: isHolding,
          heldItemIsEdible: isHoldingConsumable,
          heldItemHasPrimaryAbility: Boolean(tChar.hasPrimaryItemAbility ? tChar.hasPrimaryItemAbility() : false),
          targetInReach: grabTargetObject,
          isGrounded: Boolean(tChar.isRestingOnSurface),
          isClimbing: Boolean(tChar.isClimbing),
          stagedAction: tChar.stagedAction,
          stagedActions: tChar.stagedActions,
          getStage: (group = "default") => tChar.getStage(group),
          facingAngle: tChar.facingAngle ?? 0,
          mouseAimPos: { x: tChar.position.x + Math.cos(tChar.facingAngle ?? 0) * 4, y: tChar.position.y + Math.sin(tChar.facingAngle ?? 0) * 4 },
          reticleAimPos: { x: tChar.position.x + Math.cos(tChar.facingAngle ?? 0) * 4, y: tChar.position.y + Math.sin(tChar.facingAngle ?? 0) * 4 },
          isKeyDown: () => false,
          isMouseButtonDown: () => false,
          isGamepadButtonDown: () => false,
          getGamepadAxis: () => ({ x: 0, y: 0 }),
          touchStates,
        };

        const packet = ModularBlockEvaluator.evaluateBlocks(touchBlocks, tExecCtx, input);
        packet.playerId = tEntry.id;
        packet.playerName = tChar.name;
        map.set(tEntry.id, packet);
      } else {
        (tChar as any)._touchCharacterRings = null;
        tChar.telepunchAimPreview = null;
        (tChar as any)._touchSwitchIndicators = null;
        (tChar as any)._touchSuppressGrabHighlight = false;
        (tChar as any)._touchTkCursorPos = null;
      }
    } else if (tEntry) {
      (tEntry.character as any)._touchCharacterRings = null;
      tEntry.character.telepunchAimPreview = null;
      (tEntry.character as any)._touchSwitchIndicators = null;
      (tEntry.character as any)._touchSuppressGrabHighlight = false;
      (tEntry.character as any)._touchTkCursorPos = null;
    }

    // 2. Gamepads (Fully Schema-Driven via gpSchema)
    for (const entry of this.players.values()) {
      const isTouchUsingGp = Boolean(
        entry.isTouch &&
        this.isTouchPrimarySession &&
        this.activeTouchSessionDevice === "gamepad" &&
        this.activeTouchSessionGamepadSlot !== null
      );
      const effectiveSlotIndex = isTouchUsingGp ? this.activeTouchSessionGamepadSlot! : entry.slotIndex;
      if ((entry.isKeyboard || (entry.isTouch && !isTouchUsingGp)) || effectiveSlotIndex === undefined) continue;
      const slot = input.gamepadSlots.get(effectiveSlotIndex);
      if (!slot || !slot.connected) continue;

      const cChar = entry.character;
      if (cChar.isDying || (cChar as any).isAwaitingRespawn) continue;
      const gpSchema = ControlsInspector.getActiveSchema(cChar);
      const isCharHolding = cChar.heldObject !== null || Boolean(cChar.grappledTarget) || Boolean(cChar.telekineticTarget);
      const isCharHoldingConsumable = Boolean(cChar.canConsumeHeldObject ? cChar.canConsumeHeldObject() : false);

      let aimX = slot.aimPos.x;
      let aimY = slot.aimPos.y;

      let grabTargetObject: GameObject | null = null;
      if (cChar.pickupModule || cChar.grappleModule || cChar.telekinesisModule) {
        const candidateEntities = [...this.allCharacters.filter((c) => c !== cChar), ...objects].filter(
          (c) => c !== cChar.heldObject && c !== (cChar as any).grappledTarget && c !== cChar.telekineticTarget
        );
        const target = this.findGamepadGrabTarget(cChar, slot, effectiveSlotIndex, candidateEntities);
        if (target) {
          grabTargetObject = target;
        }
      }

      // Gamepad button edge detection accessors
      const slotIdx = effectiveSlotIndex;
      let prevGpSet = this.prevGamepadButtons.get(slotIdx);
      if (!prevGpSet) {
        prevGpSet = new Set();
        this.prevGamepadButtons.set(slotIdx, prevGpSet);
      }

      // Apply global per-stick proportional (exponential) lerp smoothing across all characters & controllers
      const stickLerpCfg = getGlobalGamepadStickLerp();
      const leftCfg = stickLerpCfg?.leftStick;
      const rightCfg = stickLerpCfg?.rightStick;
      const rawLeft = slot.movementVector;
      const rawRight = slot.aimStickVector || { x: 0, y: 0 };
      const leftStick = leftCfg?.enabled
        ? stepProportionalStickLerp(slot.smoothedMovementVector ?? rawLeft, rawLeft, leftCfg.speed ?? 22, 1 / 60)
        : { x: rawLeft.x, y: rawLeft.y };
      const rightStick = rightCfg?.enabled
        ? stepProportionalStickLerp(slot.smoothedAimStickVector ?? rawRight, rawRight, rightCfg.speed ?? 22, 1 / 60)
        : { x: rawRight.x, y: rawRight.y };
      slot.smoothedMovementVector = leftStick;
      slot.smoothedAimStickVector = rightStick;
      if (leftCfg?.enabled && Math.hypot(leftStick.x, leftStick.y) > 0.05) {
        cChar.lastMovementInputAngle = Math.atan2(leftStick.y, leftStick.x);
      }

      const gpStates = {
        slotIndex: slotIdx,
        isDown: (btn: number) => Boolean(slot.buttons && slot.buttons[btn]),
        justPressed: (btn: number) => Boolean(slot.buttons && slot.buttons[btn] && !prevGpSet.has(btn)),
        justReleased: (btn: number) => Boolean(slot.buttons && !slot.buttons[btn] && prevGpSet.has(btn)),
        getValue: (btn: number) => slot.buttonValues?.[btn] ?? (slot.buttons?.[btn] ? 1.0 : 0.0),
        leftStick,
        rightStick,
      };

      const gpExecCtx: ControlExecutionContext = {
        character: cChar,
        arena: this.arena,
        dt: 1 / 60,
        schema: gpSchema,
        isHoldingItem: isCharHolding,
        heldItemIsEdible: isCharHoldingConsumable,
        heldItemHasPrimaryAbility: Boolean(cChar.hasPrimaryItemAbility ? cChar.hasPrimaryItemAbility() : false),
        targetInReach: grabTargetObject,
        isGrounded: Boolean(cChar.isRestingOnSurface),
        isClimbing: Boolean(cChar.isClimbing),
        stagedAction: cChar.stagedAction,
        stagedActions: cChar.stagedActions,
        getStage: (group = "default") => cChar.getStage(group),
        facingAngle: cChar.facingAngle ?? 0,
        mouseAimPos: { x: aimX, y: aimY },
        reticleAimPos: { x: aimX, y: aimY },
        isKeyDown: () => false,
        isMouseButtonDown: () => false,
        isGamepadButtonDown: (_sIdx: number, btn: number) => Boolean(slot.buttons && slot.buttons[btn]),
        getGamepadButtonValue: (_sIdx: number, btn: number) => slot.buttonValues?.[btn] ?? (slot.buttons?.[btn] ? 1.0 : 0.0),
        getGamepadAxis: (_sIdx: number, axis: "LeftStick" | "RightStick") =>
          axis === "LeftStick" ? leftStick : rightStick,
        gamepadStates: gpStates,
      };

      gpStates.leftStick = leftStick;
      gpExecCtx.mouseAimPos = { x: aimX, y: aimY };
      gpExecCtx.reticleAimPos = { x: aimX, y: aimY };

      if (!gpSchema.gamepad.blocks) {
        gpSchema.gamepad.blocks = JSON.parse(JSON.stringify(DefaultGamepadControlBlocks));
      }
      const packet = ModularBlockEvaluator.evaluateBlocks(gpSchema.gamepad.blocks!, gpExecCtx, input);
      packet.playerId = entry.id;
      packet.playerName = cChar.name;
      (packet as any).isLockHeld = slot.isLockHeld ?? false;
      (packet as any).lockedAimPos = slot.lockedAimPos ? { ...slot.lockedAimPos } : null;
      map.set(entry.id, packet);
      slot.isDropRequested = false;
      slot.isThrowRequested = false;
      slot.isJumpRequested = false;
      slot.isMeleeRequested = false;
      continue;
    }

    // Update historical button buffers for edge detection (justPressed / justReleased)
    this.prevKeysPressed = new Set(input.getActiveKeys());
    this.prevMouseButtons = new Set();
    if (input.isMouseDown) this.prevMouseButtons.add(0);
    if (input.isMiddleMouseDown) this.prevMouseButtons.add(1);
    if (input.isRightMouseDown) this.prevMouseButtons.add(2);

    for (const [slotIdx, slot] of input.gamepadSlots) {
      if (!slot.connected || !slot.buttons) continue;
      const set = new Set<number>();
      for (let i = 0; i < slot.buttons.length; i++) {
        if (slot.buttons[i]) set.add(i);
      }
      this.prevGamepadButtons.set(slotIdx, set);
    }

    return map;
  }

  /**
   * Applies player input packets to characters deterministically.
   */
  public applyPlayerInputs(
    inputs: Map<string, PlayerInputPacket>,
    dt: number,
    objects: GameObject[],
    isEditMode: boolean,
    isReplay = false
  ): void {
    const input = this.inputManager;
    const getBarfBallEnergy = (obj?: GameObject | null): number | undefined => {
      if (!obj || !obj.id.startsWith("vomit_glob_") || !obj.consumableModule) return undefined;
      return obj.consumableModule.getRemainingEnergy(obj.properties);
    };
    (this.arena as any).worldObjects = objects;
    this.activeSweptGrabSeekers = [];

    for (const [playerId, pkt] of inputs) {
      const entry = this.players.get(playerId);
      const char = entry ? entry.character : (this.players.size === 0 && playerId === "keyboard" ? this.baseCharacter : null);
      if (!char) continue;
      if (char.isDying || (char as any).isAwaitingRespawn) {
        char.velocity.x = 0;
        char.velocity.y = 0;
        char.verticalVelocity = 0;
        this.lastHeldObjectIds.set(char.id, null);
        continue;
      }
      if ((char as any)._justRespawnedSuppressGrab) {
        (char as any)._justRespawnedSuppressGrab = false;
        this.lastHeldObjectIds.set(char.id, null);
        const gState = this.getGrabSuppressionState(char.id);
        gState.grabSuppressed = true;
        gState.mouseGrabSuppressed = true;
        gState.keyEGrabSuppressed = true;
        gState.rtGrabSuppressed = true;
        gState.bGrabSuppressed = true;
      }
      if (input.draggedEntity === char) {
        char.velocity.x = 0;
        char.velocity.y = 0;
        continue;
      }

      if (char.isSprinting !== pkt.isSprinting) {
        char.setSprinting(pkt.isSprinting);
      }

      const aimTarget = pkt.aimX !== undefined && pkt.aimY !== undefined ? { x: pkt.aimX, y: pkt.aimY } : null;

      const extractRollLaunchState = (ent: GameObject | null | undefined) => {
        if (!ent?.rollModule) return undefined;
        const rm = ent.rollModule;
        return {
          qx: rm.orientation.x,
          qy: rm.orientation.y,
          qz: rm.orientation.z,
          qw: rm.orientation.w,
          angX: rm.angularVelocity.x,
          angY: rm.angularVelocity.y,
          angZ: rm.angularVelocity.z,
          lastContactRadius: rm.lastContactRadius,
        };
      };

      // Dedicated Drop (Q / Y)
      if (pkt.isDrop && char.heldObject && char.pickupModule) {
        const droppedObj = char.heldObject;
        char.pickupModule.drop(char);
        input.arcModulationCursor = null;
        input.arcModulationDeltaY = 0;
        if (entry && entry.slotIndex !== undefined) {
          const slot = input.gamepadSlots.get(entry.slotIndex);
          if (slot) {
            slot.isLockHeld = false;
            slot.lockedAimPos = null;
            slot.arcModulationCursor = null;
            slot.arcModulationDeltaY = 0;
            slot.lastThrowAimAngle = undefined;
          }
        }
        const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
        ClientActionDispatcher.dispatchDrop(
          this.onReliableActionDispatched,
          isReplay,
          actPlayerId,
          pkt.tick ?? 0,
          PlayerManager.getNetworkEntityId(droppedObj) || droppedObj.id,
          { x: droppedObj.position.x, y: droppedObj.position.y, z: droppedObj.position.z },
          {
            vx: droppedObj.velocity.x,
            vy: droppedObj.velocity.y,
            vz: droppedObj.hasVerticalVelocity ? droppedObj.verticalVelocity : 0,
          },
          extractRollLaunchState(droppedObj),
          getBarfBallEnergy(droppedObj)
        );
        if (this.isOnlineMode) {
          pkt.isDrop = false;
        }
      }

      // Dedicated Telekinetic Fling (when telekinetically holding a target without hand/grapple hold)
      if (pkt.isThrow && char.telekineticTarget && !char.heldObject && !char.grappledTarget && char.telekinesisModule) {
        if (!char.isThrowCancelZone) {
          const tkTarget = char.telekineticTarget;
          const launchOrigin = { x: tkTarget.position.x, y: tkTarget.position.y };
          const throwAimX = aimTarget ? aimTarget.x : (char.position.x + Math.cos(char.facingAngle) * 4);
          const throwAimY = aimTarget ? aimTarget.y : (char.position.y + Math.sin(char.facingAngle) * 4);
          const clientLaunchVel = (pkt as any).launchVx !== undefined
            ? { vx: (pkt as any).launchVx, vy: (pkt as any).launchVy, vz: (pkt as any).launchVz }
            : char.activeTrajectory?.launchVel;
          const wasObjectControl = char.isTelekineticObjectControl;
          const flung = TelekinesisCapability.flingTarget(char, { x: throwAimX, y: throwAimY }, this.arena, 1.0, clientLaunchVel);
          if (wasObjectControl && entry?.isKeyboard) {
            input.endTelekineticObjectControl(launchOrigin);
          }
          char.isUsingItem = false;
          char.eatRateWatts = 0;
          char.activeTrajectory = null;
          if (flung) {
            (char as any)._lastThrowRecoilTime = performance.now();
            const executedFlingVel = {
              vx: flung.velocity.x,
              vy: flung.velocity.y,
              vz: flung.hasVerticalVelocity ? flung.verticalVelocity : 0,
            };
            const executedFlingPos = {
              x: flung.position.x,
              y: flung.position.y,
              z: flung.position.z,
            };
            const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
            ClientActionDispatcher.dispatchTkFling(
              this.onReliableActionDispatched,
              isReplay,
              actPlayerId,
              pkt.tick ?? 0,
              PlayerManager.getNetworkEntityId(flung) || flung.id,
              throwAimX,
              throwAimY,
              1.0,
              executedFlingVel,
              executedFlingPos,
              extractRollLaunchState(flung)
            );
            if (this.isOnlineMode) {
              pkt.isThrow = false;
            }
          }
        }
      }

      // Dedicated Throw (RT / Left Click)
      if (pkt.isThrow && char.heldObject && char.throwModule) {
        if (char.isThrowCancelZone) {
          // Throw was cancelled inside character cancel deadzone
          return;
        }
        const thrownObj = char.heldObject;
        const throwAimX = aimTarget ? aimTarget.x : (char.position.x + Math.cos(char.facingAngle) * 3);
        const throwAimY = aimTarget ? aimTarget.y : (char.position.y + Math.sin(char.facingAngle) * 3);

        // Immediately orient character to throw target direction
        const aimDx = throwAimX - char.position.x;
        const aimDy = throwAimY - char.position.y;
        if (Math.hypot(aimDx, aimDy) > 0.05) {
          char.facingAngle = Math.atan2(aimDy, aimDx);
        }

        // Use the exact pre-calculated launch velocity and start position from the packet or client's active trajectory preview
        const clientLaunchVel = (pkt as any).launchVx !== undefined
          ? { vx: (pkt as any).launchVx, vy: (pkt as any).launchVy, vz: (pkt as any).launchVz }
          : char.activeTrajectory?.launchVel;
        const clientLaunchPos = (pkt as any).launchStartX !== undefined
          ? { x: (pkt as any).launchStartX, y: (pkt as any).launchStartY, z: (pkt as any).launchStartZ }
          : char.activeTrajectory?.launchPos;

        const thrown = char.throwModule.throwHeldObject(
          char,
          throwAimX,
          throwAimY,
          this.arena,
          undefined,
          undefined,
          pkt.isLockHeld,
          clientLaunchVel,
          clientLaunchPos
        );

        if (thrown) {
          thrown.applyKnockbackWindow(2500);
          thrown.isInFlight = true;
          thrown.wakeUp();
          (char as any)._lastThrowRecoilTime = performance.now();
          char.isUsingItem = false;
          char.eatRateWatts = 0;
          input.arcModulationCursor = null;
          input.arcModulationDeltaY = 0;

          // Once the throw completes and character is empty-handed, reset aim stick movement flags & lock state
          if (entry && entry.slotIndex !== undefined) {
            const slot = input.gamepadSlots.get(entry.slotIndex);
            if (slot) {
              slot.hasMovedAimStick = false;
              slot.aimMovedWhileInRange = false;
              slot.isLockHeld = false;
              slot.lockedAimPos = null;
              slot.arcModulationCursor = null;
              slot.arcModulationDeltaY = 0;
              slot.lastThrowAimAngle = undefined;
            }
          }

          const executedLaunchVel = {
            vx: thrown.velocity.x,
            vy: thrown.velocity.y,
            vz: thrown.hasVerticalVelocity ? thrown.verticalVelocity : 0,
          };
          const executedLaunchPos = {
            x: thrown.position.x,
            y: thrown.position.y,
            z: thrown.position.z,
          };
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchThrow(
            this.onReliableActionDispatched,
            isReplay,
            actPlayerId,
            pkt.tick ?? 0,
            PlayerManager.getNetworkEntityId(thrownObj) || thrownObj.id,
            throwAimX,
            throwAimY,
            Boolean(pkt.isLockHeld),
            executedLaunchVel,
            executedLaunchPos,
            extractRollLaunchState(thrown),
            getBarfBallEnergy(thrown)
          );
          if (this.isOnlineMode) {
            pkt.isThrow = false;
          }
        } else if (char.throwModule.consumesEnergy && char.energyPool) {
          const heldMass = thrownObj.hasMass ? Math.max(0.1, thrownObj.mass) : 1.0;
          const launchSpeed = clientLaunchVel
            ? Math.hypot(clientLaunchVel.vx, clientLaunchVel.vy, clientLaunchVel.vz)
            : 10.0;
          const mechWorkJoules = 0.5 * heldMass * (launchSpeed * launchSpeed);
          const poolEfficiency = Math.max(0.01, char.energyPool.getMuscleEfficiency(char.properties));
          const metabolicJoules = Math.max(5, mechWorkJoules / poolEfficiency);
          char.energyPool.notifyInsufficientEnergy({
            abilityId: "throw",
            demandedAmount: metabolicJoules,
            isBurst: true,
            registry: char.properties,
          });
        }
      }

      if (entry?.isKeyboard) {
        this.updateArcModulation(char);
      } else if (entry?.slotIndex !== undefined) {
        const slot = input.gamepadSlots.get(entry.slotIndex);
        if (slot) {
          this.updateArcModulation(char, slot);
        }
      }

      // Set Laser inputs on character before physical capability update so laser demand is registered before bus.update
      if (char.laserModule) {
        char.isLaserAiming = Boolean((pkt as any).isLaserAiming);
        char.isLaserFiring = Boolean((pkt as any).isLaserFiring);
        char.laserAimTarget = (pkt as any).laserAimX !== undefined
          ? { x: (pkt as any).laserAimX, y: (pkt as any).laserAimY }
          : null;
        char.laserAimDir = (pkt as any).laserAimDirX !== undefined && (pkt as any).laserAimDirY !== undefined
          ? { x: (pkt as any).laserAimDirX, y: (pkt as any).laserAimDirY }
          : null;
        char.laserPowerFraction = typeof (pkt as any).laserPowerFraction === "number"
          ? (pkt as any).laserPowerFraction
          : 1.0;
        char.laserCandidateEntities = [...this.allCharacters.filter((c) => c !== char), ...(objects || [])];
      }

      // Set Melee inputs on character before physical capability update
      if (char.meleeModule) {
        char.isMeleeRequested = Boolean((pkt as any).isMeleeRequested);
        char.meleeAimDir = (pkt as any).meleeAimDirX !== undefined && (pkt as any).meleeAimDirY !== undefined
          ? { x: (pkt as any).meleeAimDirX, y: (pkt as any).meleeAimDirY }
          : ((pkt as any).meleeAimX !== undefined
            ? { x: (pkt as any).meleeAimX - char.position.x, y: (pkt as any).meleeAimY - char.position.y }
            : null);
        char.meleeCandidateEntities = [...this.allCharacters.filter((c) => c !== char), ...(objects || [])];
        char.onPunchExecuted = (res, dirX, dirY) => {
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          const hitTargetIds = res.hitTargets
            .map((t) => PlayerManager.getNetworkEntityId(t) || t.id)
            .filter((id): id is string => Boolean(id));
          ClientActionDispatcher.dispatchPunch(
            this.onReliableActionDispatched,
            isReplay,
            actPlayerId,
            pkt.tick ?? 0,
            char.position.x + dirX * 3,
            char.position.y + dirY * 3,
            { x: dirX, y: dirY },
            { x: char.position.x, y: char.position.y },
            hitTargetIds
          );
          if (this.isOnlineMode) {
            (pkt as any).isMeleeRequested = false;
          }
        };
      }

      // Set Telepunch inputs on character before physical capability update
      if (char.telepunchModule) {
        char.telepunchBulletManager = BulletManager.getInstance();
        char.isTelepunchRequested =
          Boolean((pkt as any).isTelepunchRequested) &&
          !char.telepunchModule.isBlockedByHeldItem(char);
        char.telepunchAimDir = (pkt as any).telepunchAimDirX !== undefined && (pkt as any).telepunchAimDirY !== undefined
          ? { x: (pkt as any).telepunchAimDirX, y: (pkt as any).telepunchAimDirY }
          : (char.meleeAimDir ? { ...char.meleeAimDir } : null);
        char.onTelepunchExecuted = (wave) => {
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchTelepunch(
            this.onReliableActionDispatched,
            isReplay,
            actPlayerId,
            pkt.tick ?? 0,
            char.position.x + wave.dirX * 3,
            char.position.y + wave.dirY * 3,
            { x: wave.dirX, y: wave.dirY },
            { x: wave.originX, y: wave.originY, z: wave.originZ }
          );
          if (this.isOnlineMode) {
            (pkt as any).isTelepunchRequested = false;
          }
        };
      }

      // Set Ground Slam inputs on character before physical capability update
      if (char.slamModule) {
        char.isSlamHeld = Boolean((pkt as any).isSlamHeld);
        if (!char.meleeModule) {
          char.meleeCandidateEntities = [...this.allCharacters.filter((c) => c !== char), ...(objects || [])];
        }
        char.onSlamExecuted = (res) => {
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchSlam(
            this.onReliableActionDispatched,
            isReplay,
            actPlayerId,
            pkt.tick ?? 0,
            { x: res.originX, y: res.originY, z: res.originZ },
            res.impactSpeed
          );
        };
      } else {
        char.isSlamHeld = false;
        char.isSlamArmed = false;
      }

      // Wire optimistic mouth-deposited Barf Ball creation to server validation
      if (char.vomitModule) {
        if ((pkt as any).isVomitDepositing !== undefined) {
          char.isVomitDepositing = Boolean((pkt as any).isVomitDepositing);
        }
        if (typeof (pkt as any).vomitDepositRateWatts === "number") {
          char.vomitDepositRateWatts = (pkt as any).vomitDepositRateWatts;
        }
        if ((pkt as any).vomitDepositTargetCapEnergy !== undefined) {
          char.vomitDepositTargetCapEnergy = (pkt as any).vomitDepositTargetCapEnergy;
        }
        char.onBarfBallCreated = (glob, initialEnergy, rateWatts) => {
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchVomitDeposit(
            this.onReliableActionDispatched,
            isReplay,
            actPlayerId,
            pkt.tick ?? 0,
            {
              globId: glob.id,
              rateWatts,
              initialEnergy,
              targetCapEnergy: char.vomitDepositTargetCapEnergy ?? null,
            }
          );
        };
      }

      // Wire optimistic Self-Throw Dash execution to authoritative server validation & remote VFX broadcast
      if (char.flightModule) {
        char.onSelfThrowExecuted = (res) => {
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchSelfThrow(
            this.onReliableActionDispatched,
            isReplay,
            actPlayerId,
            pkt.tick ?? 0,
            { x: res.originX, y: res.originY, z: res.originZ },
            { x: res.dirX, y: res.dirY },
            res.magnitude
          );
        };
      }

      if (pkt.facingAngle !== undefined) {
        char.facingAngle = pkt.facingAngle;
      }

      // Keep telekinetic target frozen horizontally at anchor point during Object Control Mode, Elevation Control Mode, or while holding/firing a remote gun trigger;
      // horizontal movement remains locked even if the gun overheats until the trigger / LMB is released.
      if (char.telekineticTarget) {
        const isFiringTkGun = Boolean(
          ((char as any).isFiringWeapon || (char as any).isHoldingTkGunFire) &&
          char.telekineticTarget.gunModule?.enabled
        );
        if ((char.isTelekineticObjectControl || char.isTelekineticElevationControl || isFiringTkGun) && char.telekineticFrozenPos) {
          (char as any)._tkFiringFallbackOffset = null;
          char.telekineticAimPos = { x: char.telekineticFrozenPos.x, y: char.telekineticFrozenPos.y };
        } else if (isFiringTkGun) {
          let offset = (char as any)._tkFiringFallbackOffset as { dx: number; dy: number } | null | undefined;
          if (!offset) {
            const basePos = char.telekineticAimPos ?? char.telekineticTarget.position;
            offset = { dx: basePos.x - char.position.x, dy: basePos.y - char.position.y };
            (char as any)._tkFiringFallbackOffset = offset;
          }
          char.telekineticAimPos = { x: char.position.x + offset.dx, y: char.position.y + offset.dy };
        } else if (aimTarget) {
          (char as any)._tkFiringFallbackOffset = null;
          char.telekineticAimPos = { x: aimTarget.x, y: aimTarget.y };
        }
      } else {
        (char as any).isHoldingTkGunFire = false;
        (char as any)._tkFiringFallbackOffset = null;
        char.telekineticAimPos = aimTarget ? { x: aimTarget.x, y: aimTarget.y } : null;
      }

      const actPlayerIdForEvents = entry?.id || char.playerId || playerId || "keyboard";
      if ((pkt as any).releasedTkTargetId) {
        const relId = (pkt as any).releasedTkTargetId as string;
        const relObj = objects.find((o) => o.id === relId);
        ClientActionDispatcher.dispatchTkRelease(
          this.onReliableActionDispatched,
          isReplay,
          actPlayerIdForEvents,
          pkt.tick ?? 0,
          relId,
          relObj ? { x: relObj.position.x, y: relObj.position.y, z: relObj.position.z } : undefined,
          relObj
            ? {
              vx: relObj.velocity.x,
              vy: relObj.velocity.y,
              vz: relObj.hasVerticalVelocity ? relObj.verticalVelocity : 0,
            }
            : undefined,
          extractRollLaunchState(relObj)
        );
      }
      if ((pkt as any).releasedGrappleTargetId) {
        (char as any)._localGrappleReleasedAtMs = performance.now();
        (char as any)._dispatchedGrappleReleaseThisTick = true;
        const relId = (pkt as any).releasedGrappleTargetId as string;
        const relObj = objects.find((o) => o.id === relId);
        ClientActionDispatcher.dispatchGrappleRelease(
          this.onReliableActionDispatched,
          isReplay,
          actPlayerIdForEvents,
          pkt.tick ?? 0,
          relId,
          relObj ? { x: relObj.position.x, y: relObj.position.y, z: relObj.position.z } : undefined,
          relObj
            ? {
              vx: relObj.velocity.x,
              vy: relObj.velocity.y,
              vz: relObj.hasVerticalVelocity ? relObj.verticalVelocity : 0,
            }
            : undefined,
          extractRollLaunchState(relObj),
          getBarfBallEnergy(relObj)
        );
      }
      if ((pkt as any).shoveExecuted) {
        const nowShoveMs = performance.now();
        (char as any)._localGrappleReleasedAtMs = nowShoveMs;
        (char as any)._dispatchedGrappleReleaseThisTick = true;
        (char as any)._lastThrowRecoilTime = nowShoveMs;
        const sh = (pkt as any).shoveExecuted;
        const shovedObj = objects.find((o) => o.id === sh.targetId);
        ClientActionDispatcher.dispatchShove(
          this.onReliableActionDispatched,
          isReplay,
          actPlayerIdForEvents,
          pkt.tick ?? 0,
          sh.targetId,
          sh.angle,
          sh.charge,
          shovedObj
            ? {
              vx: shovedObj.velocity.x,
              vy: shovedObj.velocity.y,
              vz: shovedObj.hasVerticalVelocity ? shovedObj.verticalVelocity : 0,
            }
            : undefined,
          shovedObj
            ? { x: shovedObj.position.x, y: shovedObj.position.y, z: shovedObj.position.z }
            : undefined,
          extractRollLaunchState(shovedObj),
          getBarfBallEnergy(shovedObj)
        );
      }
      if ((pkt as any).firedBullet) {
        ClientActionDispatcher.dispatchFireBullet(
          this.onReliableActionDispatched,
          isReplay,
          actPlayerIdForEvents,
          pkt.tick ?? 0,
          (pkt as any).firedBullet
        );
      }

      if (!char.onVomitExecuted) {
        char.onVomitExecuted = (glob, expelledEnergy) => {
          const pId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchVomit(
            this.onReliableActionDispatched,
            isReplay,
            pId,
            pkt.tick ?? 0,
            {
              globId: glob.id,
              spawnX: glob.position.x,
              spawnY: glob.position.y,
              spawnZ: glob.position.z,
              vx: glob.velocity.x,
              vy: glob.velocity.y,
              vz: glob.verticalVelocity,
              expelledEnergy,
              globRadius: glob.colliderRadius,
              globMass: glob.mass,
              color: glob.color,
              tag: glob.consumableModule?.tag || "food",
              consumeRateWatts: glob.consumableModule?.getConsumeRate(glob.properties) ?? 1000,
            }
          );
        };
      }
      if (!char.onZeroEnergyDeath) {
        char.onZeroEnergyDeath = () => {
          const pId = entry?.id || char.playerId || playerId || "keyboard";
          ClientActionDispatcher.dispatchZeroEnergyDeath(
            this.onReliableActionDispatched,
            isReplay,
            pId,
            pkt.tick ?? 0
          );
        };
      }

      if ((pkt as any).rollSteerX !== undefined && (pkt as any).rollSteerY !== undefined) {
        char.rollSteerDirection = { x: (pkt as any).rollSteerX, y: (pkt as any).rollSteerY };
      } else if ((pkt as any).fromBlocks) {
        char.rollSteerDirection = null;
      }

      (char as any)._isReplayTick = isReplay;
      try {
        char.updateCharacter(
          dt,
          { x: pkt.moveX, y: pkt.moveY },
          pkt.isAiming,
          aimTarget,
          this.arena,
          pkt.isJumpHeld,
          this.arena.entities,
          false,
          (pkt as any).lockedAimPos ?? null,
          (pkt as any).aimLockDelta ?? 0,
          pkt.facingAngle !== undefined
        );
      } finally {
        (char as any)._isReplayTick = false;
      }

      // Track explicit & distance-breakout grapple disconnections to dispatch priority grapple_release
      const curGrappledNetId = char.grappledTarget
        ? (PlayerManager.getNetworkEntityId(char.grappledTarget) || char.grappledTarget.id)
        : null;
      const prevGrappledNetId = this.lastGrappledTargetIds.get(char.id) ?? null;
      if (
        prevGrappledNetId !== null &&
        curGrappledNetId === null &&
        !(char as any)._serverClearedGrappleThisTick &&
        !(char as any)._dispatchedGrappleReleaseThisTick
      ) {
        (char as any)._localGrappleReleasedAtMs = performance.now();
        ClientActionDispatcher.dispatchGrappleRelease(
          this.onReliableActionDispatched,
          isReplay,
          actPlayerIdForEvents,
          pkt.tick ?? 0,
          prevGrappledNetId
        );
      }
      this.lastGrappledTargetIds.set(char.id, curGrappledNetId);
      (char as any)._dispatchedGrappleReleaseThisTick = false;
      (char as any)._serverClearedGrappleThisTick = false;

      // Detect newly acquired or released held/grappled/telekinetic object to reliably dispatch action
      const activeHeldOrGrappled = char.heldObject || char.grappledTarget || char.telekineticTarget;
      const currentHeldId = activeHeldOrGrappled ? activeHeldOrGrappled.id : null;
      const prevHeldId = this.lastHeldObjectIds.get(char.id) ?? null;
      if (currentHeldId !== prevHeldId) {
        this.lastHeldObjectIds.set(char.id, currentHeldId);
        if (prevHeldId !== null && currentHeldId === null) {
          // Hand just became empty (eaten, dropped, thrown)!
          // Suppress grab if any grab/action input was held at this exact transition
          const gState = this.getGrabSuppressionState(char.id);
          if (this.inputManager.isMouseDown) gState.mouseGrabSuppressed = true;
          if (this.inputManager.isEKeyDepressed || this.inputManager.isKeyPressed("KeyE")) gState.keyEGrabSuppressed = true;
          if (entry?.slotIndex !== undefined) {
            const slot = this.inputManager.gamepadSlots.get(entry.slotIndex);
            if (slot?.rtHeld) gState.rtGrabSuppressed = true;
            if (slot?.bHeld) gState.bGrabSuppressed = true;
          }
        }
        if (currentHeldId) {
          if (prevHeldId === null || (char as any)._pendingConsumeAfterGrab) {
            char.isUsingItem = false;
            char.eatRateWatts = 0;
            char.isChargingThrow = false;
            char.isAimingWallClear = false;
            char.isHoldingThrowRelease = false;
            char.activeTrajectory = null;
            if ((char as any)._pendingConsumeAfterGrab && activeHeldOrGrappled && char.canConsumeHeldObject()) {
              (char as any)._pendingConsumeAfterGrab = false;
              (char as any)._pendingConsumeTargetId = null;
              (char as any)._isConsumeToggledOn = true;
              (char as any)._toggledConsumeItemId = currentHeldId;
              char.isUsingItem = true;
            }
          }
          // Direct pickup fallback: if spawner itself was grabbed directly by external code,
          // spawn a clone for hands and restore spawner to its resting position.
          if (char.heldObject && char.heldObject.spawnerModule && char.heldObject.spawnerModule.enabled) {
            const spawner = char.heldObject;
            const sm = spawner.spawnerModule;
            if (sm && char.pickupModule) {
              const clone = sm.triggerClone(spawner, this.arena, objects);
              if (clone) {
                char.pickupModule.drop(char);
                spawner.position.x = sm.spawnPosition.x || spawner.position.x;
                spawner.position.y = sm.spawnPosition.y || spawner.position.y;
                spawner.position.z = sm.spawnPosition.z || spawner.position.z;
                spawner.velocity.x = 0;
                spawner.velocity.y = 0;
                spawner.verticalVelocity = 0;
                char.pickupModule.pickup(char, clone);
                this.lastHeldObjectIds.set(char.id, clone.id);
                char.isUsingItem = false;
                char.eatRateWatts = 0;
              }
            }
          }
          const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
          const netTargetId = char.heldObject
            ? (PlayerManager.getNetworkEntityId(char.heldObject) || char.heldObject.id)
            : (activeHeldOrGrappled ? (PlayerManager.getNetworkEntityId(activeHeldOrGrappled) || activeHeldOrGrappled.id) : currentHeldId);
          if (!this.isOnlineMode) {
            if (char.grappledTarget && !char.heldObject) {
              ClientActionDispatcher.dispatchGrappleConnect(
                this.onReliableActionDispatched,
                isReplay,
                actPlayerId,
                pkt.tick ?? 0,
                netTargetId
              );
            } else {
              ClientActionDispatcher.dispatchPickup(
                this.onReliableActionDispatched,
                isReplay,
                actPlayerId,
                pkt.tick ?? 0,
                netTargetId
              );
            }
          }
        }
      }

      let justDepletedConsumable = false;
      if (char.heldObject) {
        const heldPos = char.calculateHeldObjectPosition(this.arena);
        char.heldObject.position.x = heldPos.x;
        char.heldObject.position.y = heldPos.y;
        char.heldObject.position.z = heldPos.z;
      }

      // Primary Item Ability: Actuates held, grappled, or telekinetic object's primary ability (e.g. consuming for consumables)
      const grabState = this.getGrabSuppressionState(char.id);
      const isUsingItem = Boolean((pkt as any).isUsingItem) && !char.isVomitDepositing;
      if (char.isVomitDepositing) {
        char.isUsingItem = false;
        (char as any)._isConsumeToggledOn = false;
        (char as any)._toggledConsumeItemId = null;
      }
      const activeConsumable = char.heldObject || char.grappledTarget || char.telekineticTarget;
      if (isUsingItem && activeConsumable && char.hasPrimaryItemAbility()) {
        char.isUsingItem = true;
        const heldItem = activeConsumable;
        let isDepleted = false;

        if (heldItem.hasOwnPrimaryItemAbility()) {
          const res = heldItem.usePrimaryItemAbility(dt, char, objects, this.arena);
          char.eatRateWatts = res.watts ?? 0;
          isDepleted = Boolean(res.isDepleted);
        } else if (char.consumeModule && char.consumeModule.canConsume(heldItem)) {
          const consumeResult = char.consumeModule.consume(dt, char, heldItem, objects, this.arena);
          char.eatRateWatts = consumeResult.watts;
          isDepleted = Boolean(consumeResult.isDepleted);
        }

        if (isDepleted) {
          console.log(`🍎 [PlayerManager] Local consumption of ${heldItem?.id} depleted! Removing and unlinking locally`);
          justDepletedConsumable = true;
          if (heldItem?.id) {
            this.onObjectDepleted?.(heldItem.id);
          }
          grabState.mouseGrabSuppressed = true;
          grabState.keyEGrabSuppressed = true;
          grabState.rtGrabSuppressed = true;
          grabState.bGrabSuppressed = true;
          char.isUsingItem = false;
          (char as any)._isConsumeToggledOn = false;
          (char as any)._toggledConsumeItemId = null;
          char.eatRateWatts = 0;
          char.isChargingThrow = false;
          char.isAimingWallClear = false;
          char.isHoldingThrowRelease = false;
          char.activeTrajectory = null;
          if (char.heldObject === heldItem) {
            char.heldObject = null;
          }
          if (char.grappledTarget === heldItem) {
            const depletedNetId = PlayerManager.getNetworkEntityId(heldItem) || heldItem.id;
            (char as any)._localGrappleReleasedAtMs = performance.now();
            (char as any)._dispatchedGrappleReleaseThisTick = true;
            this.lastGrappledTargetIds.set(char.id, null);
            char.releaseGrapple();
            ClientActionDispatcher.dispatchGrappleRelease(
              this.onReliableActionDispatched,
              isReplay,
              entry?.id || char.playerId || playerId || "keyboard",
              pkt.tick ?? 0,
              depletedNetId
            );
          }
          if (char.telekineticTarget === heldItem) {
            TelekinesisCapability.releaseTarget(char);
          }
          if (heldItem) {
            heldItem.isHeld = false;
            heldItem.heldBy = null;
            const idx = objects.indexOf(heldItem);
            if (idx !== -1) {
              objects.splice(idx, 1);
            }
            if (Array.isArray((this.arena as any).entities)) {
              const eIdx = (this.arena as any).entities.indexOf(heldItem);
              if (eIdx !== -1) {
                (this.arena as any).entities.splice(eIdx, 1);
              }
            }
          }
        }
      } else {
        char.isUsingItem = false;
        char.eatRateWatts = 0;
      }

      // Explicit grab target resolution
      const isKeyboardPlayer = !entry || entry.isKeyboard;

      // Reset grab suppression as soon as the grab action is not held
      if (!pkt.isGrabHeld && !(pkt as any).isSwap) {
        grabState.grabSuppressed = false;
        grabState.mouseGrabSuppressed = false;
        grabState.keyEGrabSuppressed = false;
        grabState.rtGrabSuppressed = false;
        grabState.bGrabSuppressed = false;
      }
      if (!(pkt as any).isUsingItem) {
        grabState.useItemSuppressed = false;
      }

      const fromBlocks = Boolean((pkt as any).fromBlocks);
      const isDeviceSuppressed = grabState.grabSuppressed || (
        !fromBlocks && (
          isKeyboardPlayer
            ? (grabState.mouseGrabSuppressed && grabState.keyEGrabSuppressed)
            : (grabState.rtGrabSuppressed && grabState.bGrabSuppressed)
        )
      );

      // Dedicated Swap Action: drops current item (or releases grappled/telekinetic target), excludes it, and grabs selected item
      if (!isEditMode && (pkt as any).isSwap && !isDeviceSuppressed && (char.pickupModule || char.grappleModule || char.telekinesisModule)) {
        const currentlyHeld = char.heldObject || char.grappledTarget || char.telekineticTarget;
        const otherEntities = [...this.allCharacters.filter((c) => c !== char), ...objects].filter((e) => e !== currentlyHeld);
        let targetObj: GameObject | null = null;
        if (pkt.grabTargetObjectId && pkt.grabTargetObjectId !== PlayerManager.getNetworkEntityId(currentlyHeld) && pkt.grabTargetObjectId !== currentlyHeld?.id) {
          targetObj = otherEntities.find((e) => this.matchesEntityId(e, pkt.grabTargetObjectId!)) || null;
        }
        if (!targetObj && aimTarget) {
          targetObj = GrabIntentArbiter.findTarget(
            char,
            aimTarget.x,
            aimTarget.y,
            otherEntities,
            this.arena.wallHeight,
            Infinity,
            this.arena.visualAltitudeScale ?? 0.5
          );
        }

        const isTargetInReach = Boolean(
          targetObj &&
          GrabIntentArbiter.isTargetInReach(char, targetObj, this.arena.wallHeight)
        );

        // SWAP REQUIREMENT: If holding/dragging/telekinesing an item, do NOT drop it unless another object is near enough to swap with!
        if (currentlyHeld && !isTargetInReach) {
          // No candidate object in reach: preserve held/grappled/telekinetic object
          (char as any)._pendingConsumeAfterGrab = false;
          (char as any)._pendingConsumeTargetId = null;
        } else {
          const droppedObj = currentlyHeld;
          if (droppedObj) {
            const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
            const droppedNetId = PlayerManager.getNetworkEntityId(droppedObj) || droppedObj.id;
            let wasGrappledDrop = false;
            if (char.telekineticTarget === droppedObj) {
              TelekinesisCapability.releaseTarget(char);
            } else if (char.grappledTarget === droppedObj) {
              wasGrappledDrop = true;
              (char as any)._localGrappleReleasedAtMs = performance.now();
              (char as any)._dispatchedGrappleReleaseThisTick = true;
              this.lastGrappledTargetIds.set(char.id, null);
              char.releaseGrapple();
            } else if (char.pickupModule) {
              char.pickupModule.drop(char);
            }
            input.arcModulationCursor = null;
            input.arcModulationDeltaY = 0;
            if (entry && entry.slotIndex !== undefined) {
              const slot = input.gamepadSlots.get(entry.slotIndex);
              if (slot) {
                slot.isLockHeld = false;
                slot.lockedAimPos = null;
                slot.arcModulationCursor = null;
                slot.arcModulationDeltaY = 0;
                slot.lastThrowAimAngle = undefined;
              }
            }
            if (wasGrappledDrop) {
              ClientActionDispatcher.dispatchGrappleRelease(
                this.onReliableActionDispatched,
                isReplay,
                actPlayerId,
                pkt.tick ?? 0,
                droppedNetId,
                { x: droppedObj.position.x, y: droppedObj.position.y, z: droppedObj.position.z },
                {
                  vx: droppedObj.velocity.x,
                  vy: droppedObj.velocity.y,
                  vz: droppedObj.hasVerticalVelocity ? droppedObj.verticalVelocity : 0,
                },
                undefined,
                getBarfBallEnergy(droppedObj)
              );
            } else {
              ClientActionDispatcher.dispatchDrop(
                this.onReliableActionDispatched,
                isReplay,
                actPlayerId,
                pkt.tick ?? 0,
                droppedNetId,
                { x: droppedObj.position.x, y: droppedObj.position.y, z: droppedObj.position.z },
                {
                  vx: droppedObj.velocity.x,
                  vy: droppedObj.velocity.y,
                  vz: droppedObj.hasVerticalVelocity ? droppedObj.verticalVelocity : 0,
                },
                undefined,
                getBarfBallEnergy(droppedObj)
              );
            }
          }

          if (targetObj && isTargetInReach) {
            const snapCursorToTelekineticTarget = (newTkObj: GameObject) => {
              const snapX = newTkObj.position.x;
              const snapY = newTkObj.position.y;
              char.telekineticAimPos = { x: snapX, y: snapY };
              char.telekineticFrozenPos = null;
              (char as any)._tkCursorState = null;
              char.aimTarget = { x: snapX, y: snapY };
              if (entry && entry.slotIndex !== undefined) {
                const slot = input.gamepadSlots.get(entry.slotIndex);
                if (slot) {
                  slot.aimPos = { x: snapX, y: snapY };
                  input.clampWorldPosToView(slot.aimPos, input.getGamepadViewport(entry.slotIndex), 10, this.arena);
                  input.syncGamepadViewportPosFromWorldPos(entry.slotIndex, slot.aimPos);
                  slot.aimOffset = {
                    x: slot.aimPos.x - char.position.x,
                    y: slot.aimPos.y - char.position.y,
                  };
                  slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
                  slot.aimOffsetInitialized = true;
                  char.telekineticAimPos = { x: slot.aimPos.x, y: slot.aimPos.y };
                  char.aimTarget = { x: slot.aimPos.x, y: slot.aimPos.y };
                }
              } else if (isKeyboardPlayer && (input.keyboardPlayerCursorVirtualActive || input.telekineticVirtualMouseActive)) {
                input.actualMousePos.x = snapX;
                input.actualMousePos.y = snapY;
                input.clampWorldPosToView(input.actualMousePos, input.keyboardViewport, 10, this.arena);
                input.mousePos.x = input.actualMousePos.x;
                input.mousePos.y = input.actualMousePos.y;
                input.recordedMousePos = { x: input.actualMousePos.x, y: input.actualMousePos.y };
                char.telekineticAimPos = { x: input.actualMousePos.x, y: input.actualMousePos.y };
                char.aimTarget = { x: input.actualMousePos.x, y: input.actualMousePos.y };
              }
            };

            grabState.grabSuppressed = true;
            if (isKeyboardPlayer) {
              grabState.mouseGrabSuppressed = true;
              grabState.keyEGrabSuppressed = true;
            } else {
              grabState.rtGrabSuppressed = true;
              grabState.bGrabSuppressed = true;
            }
            const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
            const netTargetId = PlayerManager.getNetworkEntityId(targetObj) || targetObj.id;
            const expectsGrapple = Boolean(
              char.grappleModule?.enabled &&
              (!char.pickupModule?.enabled || !GrabIntentArbiter.canLift(char, targetObj)) &&
              !char.telekinesisModule?.enabled
            );
            if (this.isOnlineMode) {
              if (droppedObj) {
                const ignoreUntil = performance.now() + 250;
                (droppedObj as any)._swapIgnoreTargetId = targetObj.id;
                (droppedObj as any)._swapIgnoreUntilMs = ignoreUntil;
                (targetObj as any)._swapIgnorePartnerId = droppedObj.id;
                (targetObj as any)._swapIgnoreUntilMs = ignoreUntil;
                if (!targetObj.isCharacter) {
                  (targetObj as any)._swapIgnoreCharId = char.id;
                }
              }
              if (char.telekinesisModule?.enabled && !expectsGrapple) {
                snapCursorToTelekineticTarget(targetObj);
              }
              this.onPriorityGrabRequested?.(playerId, char.id, netTargetId);
              if (expectsGrapple) {
                ClientActionDispatcher.dispatchGrappleConnect(
                  this.onReliableActionDispatched,
                  isReplay,
                  actPlayerId,
                  pkt.tick ?? 0,
                  netTargetId
                );
              } else {
                ClientActionDispatcher.dispatchPickup(
                  this.onReliableActionDispatched,
                  isReplay,
                  actPlayerId,
                  pkt.tick ?? 0,
                  netTargetId
                );
              }
              (pkt as any).isSwap = false;
            } else {
              let itemToHold: GameObject = targetObj;
              if (targetObj.spawnerModule && targetObj.spawnerModule.enabled) {
                const clone = targetObj.spawnerModule.triggerClone(targetObj, this.arena, objects);
                if (clone) itemToHold = clone;
              }
              const grabRes = GrabIntentArbiter.executeGrab(char, itemToHold, this.arena.wallHeight);
              const pickedUp = grabRes.success;
              if (!pickedUp) {
                (char as any)._pendingConsumeAfterGrab = false;
                (char as any)._pendingConsumeTargetId = null;
                if (itemToHold !== targetObj) {
                  const idx = objects.indexOf(itemToHold);
                  if (idx !== -1) objects.splice(idx, 1);
                }
              } else if (pickedUp) {
                this.lastHeldObjectIds.set(char.id, itemToHold.id);
                char.isUsingItem = false;
                char.eatRateWatts = 0;
                if ((char as any)._pendingConsumeAfterGrab) {
                  (char as any)._pendingConsumeAfterGrab = false;
                  (char as any)._pendingConsumeTargetId = null;
                  if (char.canConsumeHeldObject()) {
                    (char as any)._isConsumeToggledOn = true;
                    (char as any)._toggledConsumeItemId = itemToHold.id;
                    char.isUsingItem = true;
                  }
                }
                if (char.telekineticTarget === itemToHold) {
                  snapCursorToTelekineticTarget(itemToHold);
                }
                ClientActionDispatcher.dispatchPickup(
                  this.onReliableActionDispatched,
                  isReplay,
                  actPlayerId,
                  pkt.tick ?? 0,
                  PlayerManager.getNetworkEntityId(itemToHold) || itemToHold.id
                );
              }
            }
          } else if (aimTarget && !this.isOnlineMode) {
            const pickedUp = char.pickupModule ? char.pickupModule.pickupAndSwap(char, otherEntities, this.arena.wallHeight, aimTarget.x, aimTarget.y) : false;
            const held = char.heldObject as GameObject | null;
            if (pickedUp && held) {
              grabState.grabSuppressed = true;
              if (isKeyboardPlayer) {
                grabState.mouseGrabSuppressed = true;
                grabState.keyEGrabSuppressed = true;
              } else {
                grabState.rtGrabSuppressed = true;
                grabState.bGrabSuppressed = true;
              }
              this.lastHeldObjectIds.set(char.id, held.id);
              char.isUsingItem = false;
              char.eatRateWatts = 0;
              char.isChargingThrow = false;
              char.isAimingWallClear = false;
              char.isHoldingThrowRelease = false;
              char.activeTrajectory = null;
              if ((char as any)._pendingConsumeAfterGrab) {
                (char as any)._pendingConsumeAfterGrab = false;
                (char as any)._pendingConsumeTargetId = null;
                if (char.canConsumeHeldObject()) {
                  (char as any)._isConsumeToggledOn = true;
                  (char as any)._toggledConsumeItemId = held.id;
                  char.isUsingItem = true;
                }
              }
              const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
              ClientActionDispatcher.dispatchPickup(
                this.onReliableActionDispatched,
                isReplay,
                actPlayerId,
                pkt.tick ?? 0,
                PlayerManager.getNetworkEntityId(held) || held.id
              );
            }
          }
        }
      }
      const isSeeking = !justDepletedConsumable && pkt.isGrabHeld && !isDeviceSuppressed;
      if (!isEditMode && isSeeking && !char.heldObject && !char.grappledTarget && !char.telekineticTarget && (char.pickupModule || char.grappleModule || char.telekinesisModule)) {
        if (pkt.grabTargetObjectId !== undefined) {
          if (pkt.grabTargetObjectId !== null) {
            const otherEntities = [...this.allCharacters.filter((c) => c !== char), ...objects];
            const targetObj = otherEntities.find((e) => this.matchesEntityId(e, pkt.grabTargetObjectId!));
            if (targetObj) {
              const netTargetId = PlayerManager.getNetworkEntityId(targetObj) || targetObj.id;
              if (this.isOnlineMode) {
                // Online Mode: Do NOT assume pickup was successful! Send priority message to server.
                const gState = this.getGrabSuppressionState(char.id);
                gState.grabSuppressed = true;
                if (isKeyboardPlayer) {
                  gState.mouseGrabSuppressed = true;
                  gState.keyEGrabSuppressed = true;
                } else {
                  gState.rtGrabSuppressed = true;
                  gState.bGrabSuppressed = true;
                }
                const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
                const expectsGrapple = Boolean(
                  char.grappleModule?.enabled &&
                  (!char.pickupModule?.enabled || !GrabIntentArbiter.canLift(char, targetObj)) &&
                  !char.telekinesisModule?.enabled
                );
                this.onPriorityGrabRequested?.(playerId, char.id, netTargetId);
                if (expectsGrapple) {
                  ClientActionDispatcher.dispatchGrappleConnect(
                    this.onReliableActionDispatched,
                    isReplay,
                    actPlayerId,
                    pkt.tick ?? 0,
                    netTargetId
                  );
                } else {
                  ClientActionDispatcher.dispatchPickup(
                    this.onReliableActionDispatched,
                    isReplay,
                    actPlayerId,
                    pkt.tick ?? 0,
                    netTargetId
                  );
                }
              } else {
                let itemToHold: GameObject = targetObj;
                if (targetObj.spawnerModule && targetObj.spawnerModule.enabled) {
                  // Spawner entity stays put at its location!
                  // Dispense an identical clone without spawner behavior to go into character's hands.
                  const clone = targetObj.spawnerModule.triggerClone(targetObj, this.arena, objects);
                  if (clone) {
                    itemToHold = clone;
                  }
                }
                const result = GrabIntentArbiter.executeGrab(char, itemToHold, this.arena.wallHeight);
                if (!result.success) {
                  (char as any)._pendingConsumeAfterGrab = false;
                  (char as any)._pendingConsumeTargetId = null;
                  if (itemToHold !== targetObj) {
                    // Insufficient lift energy or failed pickup: clean up orphaned clone
                    const idx = objects.indexOf(itemToHold);
                    if (idx !== -1) objects.splice(idx, 1);
                  }
                } else {
                  this.lastHeldObjectIds.set(char.id, itemToHold.id);
                  char.isUsingItem = false;
                  char.eatRateWatts = 0;
                  if ((char as any)._pendingConsumeAfterGrab) {
                    (char as any)._pendingConsumeAfterGrab = false;
                    (char as any)._pendingConsumeTargetId = null;
                    if (char.canConsumeHeldObject()) {
                      (char as any)._isConsumeToggledOn = true;
                      (char as any)._toggledConsumeItemId = itemToHold.id;
                      char.isUsingItem = true;
                    }
                  }
                  const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
                  ClientActionDispatcher.dispatchPickup(
                    this.onReliableActionDispatched,
                    isReplay,
                    actPlayerId,
                    pkt.tick ?? 0,
                    PlayerManager.getNetworkEntityId(itemToHold) || itemToHold.id
                  );
                }
              }
            }
          }
        } else if (aimTarget) {
          // Fallback for legacy calls without grabTargetObjectId
          const otherEntities = [...this.allCharacters.filter((c) => c !== char), ...objects];
          const target = GrabIntentArbiter.findTarget(
            char,
            aimTarget.x,
            aimTarget.y,
            otherEntities,
            this.arena.wallHeight,
            Infinity,
            this.arena.visualAltitudeScale ?? 0.5
          );
          if (target) {
            const netTargetId = PlayerManager.getNetworkEntityId(target) || target.id;
            if (this.isOnlineMode) {
              const gState = this.getGrabSuppressionState(char.id);
              gState.grabSuppressed = true;
              if (isKeyboardPlayer) {
                gState.mouseGrabSuppressed = true;
                gState.keyEGrabSuppressed = true;
              } else {
                gState.rtGrabSuppressed = true;
                gState.bGrabSuppressed = true;
              }
              const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
              this.onPriorityGrabRequested?.(playerId, char.id, netTargetId);
              ClientActionDispatcher.dispatchPickup(
                this.onReliableActionDispatched,
                isReplay,
                actPlayerId,
                pkt.tick ?? 0,
                netTargetId
              );
            } else if (target.spawnerModule && target.spawnerModule.enabled) {
              const clone = target.spawnerModule.triggerClone(target, this.arena, objects);
              if (clone) {
                const pickedUp = char.pickupModule ? char.pickupModule.pickup(char, clone) : false;
                if (!pickedUp) {
                  const idx = objects.indexOf(clone);
                  if (idx !== -1) objects.splice(idx, 1);
                } else {
                  this.lastHeldObjectIds.set(char.id, clone.id);
                  char.isUsingItem = false;
                  char.eatRateWatts = 0;
                  const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
                  ClientActionDispatcher.dispatchPickup(
                    this.onReliableActionDispatched,
                    isReplay,
                    actPlayerId,
                    pkt.tick ?? 0,
                    clone.id
                  );
                }
              }
            } else {
              const pickedUp = char.pickupModule ? char.pickupModule.pickupAndSwap(char, otherEntities, this.arena.wallHeight, aimTarget.x, aimTarget.y) : false;
              const held = char.heldObject as GameObject | null;
              if (pickedUp && held) {
                this.lastHeldObjectIds.set(char.id, held.id);
                char.isUsingItem = false;
                char.eatRateWatts = 0;
                const actPlayerId = entry?.id || char.playerId || playerId || "keyboard";
                ClientActionDispatcher.dispatchPickup(
                  this.onReliableActionDispatched,
                  isReplay,
                  actPlayerId,
                  pkt.tick ?? 0,
                  PlayerManager.getNetworkEntityId(held) || held.id
                );
              }
            }
          }
        }
      }
      if (
        !isEditMode &&
        isSeeking &&
        !char.heldObject &&
        !char.grappledTarget &&
        !char.telekineticTarget &&
        !char.isDying &&
        !(char as any).isAwaitingRespawn &&
        (char.pickupModule?.enabled || char.grappleModule?.enabled || char.telekinesisModule?.enabled) &&
        !this.getGrabSuppressionState(char.id).grabSuppressed
      ) {
        this.activeSweptGrabSeekers.push({
          playerId,
          entry,
          char,
          aimTarget,
          isKeyboardPlayer,
          slotIndex: entry?.slotIndex,
          pktTick: pkt.tick ?? 0,
          isReplay,
        });
      }
    }

    // When no player device is connected and no keyboard packet was processed, settle baseCharacter naturally
    if (this.players.size === 0 && !inputs.has("keyboard")) {
      if (input.draggedEntity !== this.baseCharacter) {
        if (this.baseCharacter.laserModule) {
          this.baseCharacter.isLaserAiming = false;
          this.baseCharacter.isLaserFiring = false;
          this.baseCharacter.laserAimTarget = null;
          this.baseCharacter.laserAimDir = null;
          this.baseCharacter.laserCandidateEntities = [];
        }
        if (this.baseCharacter.meleeModule) {
          this.baseCharacter.isMeleeRequested = false;
          this.baseCharacter.meleeAimDir = null;
        }
        this.baseCharacter.updateCharacter(
          dt,
          { x: 0, y: 0 },
          false,
          null,
          this.arena,
          false,
          this.arena.entities
        );
      }
    }

    // Update any registered player characters whose inputs were suspended or missing (e.g. window blurred/background)
    for (const [playerId, entry] of this.players) {
      if (!inputs.has(playerId)) {
        const char = entry.character;
        if (char && input.draggedEntity !== char) {
          char.updateCharacter(
            dt,
            { x: 0, y: 0 },
            false,
            null,
            this.arena,
            false,
            this.arena.entities,
            false
          );
          if (char.heldObject) {
            const heldPos = char.calculateHeldObjectPosition(this.arena);
            char.heldObject.position.x = heldPos.x;
            char.heldObject.position.y = heldPos.y;
            char.heldObject.position.z = heldPos.z;
          }
        }
      }
    }

    if (!isReplay && !isEditMode) {
      this.botTickCounter++;
    }
    const botNowMs = performance.now();
    const botAllChars = this.allCharacters;

    // Always update dummy characters physics, health and ground settling (or run attached bot controller)
    for (const dummy of this.dummyCharacters) {
      if (input.draggedEntity !== dummy) {
        const ctrl = getBotController(dummy);
        if (ctrl && ctrl.enabled && !isReplay && !isEditMode) {
          ctrl.stepCharacter({
            character: dummy,
            arena: this.arena,
            characters: botAllChars,
            objects,
            tick: this.botTickCounter,
            dt,
            nowMs: botNowMs,
          });
        } else {
          dummy.updateCharacter(
            dt,
            { x: 0, y: 0 },
            false,
            null,
            this.arena,
            false,
            this.arena.entities
          );
        }
      }
    }

    // Update autonomous bot characters
    for (const bot of this.botCharacters) {
      if (input.draggedEntity !== bot) {
        const ctrl = getBotController(bot);
        if (ctrl && ctrl.enabled && !isReplay && !isEditMode) {
          ctrl.stepCharacter({
            character: bot,
            arena: this.arena,
            characters: botAllChars,
            objects,
            tick: this.botTickCounter,
            dt,
            nowMs: botNowMs,
          });
        } else {
          bot.updateCharacter(
            dt,
            { x: 0, y: 0 },
            false,
            null,
            this.arena,
            false,
            this.arena.entities
          );
        }
      }
    }
  }

  /**
   * Updates character physics and input integration for all active players
   */
  public processContinuousSweptGrabs(objects: GameObject[], isEditMode: boolean): void {
    if (isEditMode || this.activeSweptGrabSeekers.length === 0) {
      this.activeSweptGrabSeekers = [];
      return;
    }
    const seekers = this.activeSweptGrabSeekers;
    this.activeSweptGrabSeekers = [];

    for (const seeker of seekers) {
      const char = seeker.char;
      if (char.isDying || (char as any).isAwaitingRespawn) continue;
      if (char.heldObject || char.grappledTarget || char.telekineticTarget) continue;
      if (this.getGrabSuppressionState(char.id).grabSuppressed) continue;

      const otherEntities = [...this.allCharacters.filter((c) => c !== char), ...objects];
      let targetObj: GameObject | null = null;
      if (!seeker.isKeyboardPlayer && seeker.slotIndex !== undefined) {
        const slot = this.inputManager.gamepadSlots.get(seeker.slotIndex);
        if (slot && slot.connected) {
          targetObj = this.findGamepadGrabTarget(char, slot, seeker.slotIndex, otherEntities);
        }
      } else if (seeker.aimTarget) {
        targetObj = GrabIntentArbiter.findTarget(
          char,
          seeker.aimTarget.x,
          seeker.aimTarget.y,
          otherEntities,
          this.arena.wallHeight,
          Infinity,
          this.arena.visualAltitudeScale ?? 0.5
        );
      } else {
        targetObj = GrabIntentArbiter.findTargetByDirection(
          char,
          Math.cos(char.facingAngle),
          Math.sin(char.facingAngle),
          false,
          otherEntities,
          this.arena.wallHeight
        );
      }
      if (!targetObj) continue;

      const netTargetId = PlayerManager.getNetworkEntityId(targetObj) || targetObj.id;
      const actPlayerId = seeker.entry?.id || char.playerId || seeker.playerId || "keyboard";
      if (this.isOnlineMode) {
        const gState = this.getGrabSuppressionState(char.id);
        gState.grabSuppressed = true;
        if (seeker.isKeyboardPlayer) {
          gState.mouseGrabSuppressed = true;
          gState.keyEGrabSuppressed = true;
        } else {
          gState.rtGrabSuppressed = true;
          gState.bGrabSuppressed = true;
        }
        const expectsGrapple = Boolean(
          char.grappleModule?.enabled &&
          (!char.pickupModule?.enabled || !GrabIntentArbiter.canLift(char, targetObj)) &&
          !char.telekinesisModule?.enabled
        );
        this.onPriorityGrabRequested?.(seeker.playerId, char.id, netTargetId);
        if (expectsGrapple) {
          ClientActionDispatcher.dispatchGrappleConnect(
            this.onReliableActionDispatched,
            seeker.isReplay,
            actPlayerId,
            seeker.pktTick,
            netTargetId
          );
        } else {
          ClientActionDispatcher.dispatchPickup(
            this.onReliableActionDispatched,
            seeker.isReplay,
            actPlayerId,
            seeker.pktTick,
            netTargetId
          );
        }
      } else {
        let itemToHold: GameObject = targetObj;
        if (targetObj.spawnerModule && targetObj.spawnerModule.enabled) {
          const clone = targetObj.spawnerModule.triggerClone(targetObj, this.arena, objects);
          if (clone) itemToHold = clone;
        }
        const result = GrabIntentArbiter.executeGrab(char, itemToHold, this.arena.wallHeight);
        if (!result.success) {
          (char as any)._pendingConsumeAfterGrab = false;
          (char as any)._pendingConsumeTargetId = null;
          if (itemToHold !== targetObj) {
            const idx = objects.indexOf(itemToHold);
            if (idx !== -1) objects.splice(idx, 1);
          }
        } else {
          this.lastHeldObjectIds.set(char.id, itemToHold.id);
          char.isUsingItem = false;
          char.eatRateWatts = 0;
          if ((char as any)._pendingConsumeAfterGrab) {
            (char as any)._pendingConsumeAfterGrab = false;
            (char as any)._pendingConsumeTargetId = null;
            if (char.canConsumeHeldObject()) {
              (char as any)._isConsumeToggledOn = true;
              (char as any)._toggledConsumeItemId = itemToHold.id;
              char.isUsingItem = true;
            }
          }
          ClientActionDispatcher.dispatchPickup(
            this.onReliableActionDispatched,
            seeker.isReplay,
            actPlayerId,
            seeker.pktTick,
            PlayerManager.getNetworkEntityId(itemToHold) || itemToHold.id
          );
        }
      }
    }
  }

  public updatePlayers(
    dt: number,
    objects: GameObject[],
    isEditMode: boolean
  ): Map<string, PlayerInputPacket> {
    const inputs = this.capturePlayerInputs(isEditMode, objects);
    this.applyPlayerInputs(inputs, dt, objects, isEditMode);
    return inputs;
  }

  /**
   * Calculates cursor visibility and target grab entities for all active players
   */
  public computeAimCursorsAndGrabTargets(
    objects: GameObject[],
    isEditMode: boolean
  ): {
    targetGrabEntities: Map<Character, GameObject | null>;
    activeAimCursors: ActiveAimCursor[];
  } {
    const targetGrabEntities = new Map<Character, GameObject | null>();
    const activeAimCursors: ActiveAimCursor[] = [];

    if (isEditMode) {
      return { targetGrabEntities, activeAimCursors };
    }

    for (const entry of this.players.values()) {
      const char = entry.character;
      const isHolding = char.heldObject !== null;

      if (entry.isKeyboard) {
        if (!this.inputManager.isKeyboardActive || this.inputManager.isKeyboardSuspended) {
          entry.wasCursorVisible = false;
          this.inputManager.isCursorVisible = false;
          continue;
        }
        const mouseMoved = (this.inputManager.lastMouseMoveTime > (entry.lastCheckedMouseMoveTime ?? 0));
        entry.lastCheckedMouseMoveTime = this.inputManager.lastMouseMoveTime;

        entry.wasHoldingObject = isHolding;

        if (mouseMoved) {
          entry.aimMovedWhileInRange = true;
        }

        // Keyboard cursor is always visible (do NOT snap back to recordedMousePos when in Telekinetic Object Control Mode unless beginRawDrag locked aim)
        if (
          this.inputManager.lockedAimPos ||
          this.inputManager.isAwaitingUnlock ||
          (!this.inputManager.isTelekineticObjectControl && typeof document !== "undefined" && document.pointerLockElement)
        ) {
          if (this.inputManager.recordedMousePos) {
            this.inputManager.mousePos.x = this.inputManager.recordedMousePos.x;
            this.inputManager.mousePos.y = this.inputManager.recordedMousePos.y;
            this.inputManager.actualMousePos.x = this.inputManager.recordedMousePos.x;
            this.inputManager.actualMousePos.y = this.inputManager.recordedMousePos.y;
          }
        } else {
          this.inputManager.mousePos.x = this.inputManager.actualMousePos.x;
          this.inputManager.mousePos.y = this.inputManager.actualMousePos.y;
        }

        // Unified single-object target selection via GrabIntentArbiter (suppressed during Alt Telekinetic Object Control Mode):
        if (!char.isTelekineticObjectControl && (char.pickupModule?.enabled || char.grappleModule?.enabled || char.telekinesisModule?.enabled)) {
          const candidateEntities = [...this.allCharacters.filter((c) => c !== char), ...objects].filter(
            (o) =>
              o !== char.heldObject &&
              o !== (char as any).grappledTarget &&
              o !== char.telekineticTarget &&
              !o.isHeld &&
              !(o as any).grappledBy &&
              !(o as any).telekinesedBy
          );
          const target = GrabIntentArbiter.findTarget(
            char,
            this.inputManager.actualMousePos.x,
            this.inputManager.actualMousePos.y,
            candidateEntities,
            this.arena.wallHeight,
            Infinity,
            this.arena.visualAltitudeScale ?? 0.5
          );
          if (target) {
            targetGrabEntities.set(char, target);
          }
        }

        entry.wasCursorVisible = true;
        this.inputManager.isCursorVisible = true;

        const aimPos = this.inputManager.lockedAimPos
          ? this.inputManager.lockedAimPos
          : this.inputManager.mousePos;
        this.inputManager.clampWorldPosToView(aimPos, this.inputManager.keyboardViewport, 0, this.arena);
        if (aimPos === this.inputManager.mousePos) {
          this.inputManager.actualMousePos.x = aimPos.x;
          this.inputManager.actualMousePos.y = aimPos.y;
        }

        activeAimCursors.push({
          x: aimPos.x,
          y: aimPos.y,
          color: char.playerColor,
          playerNumber: char.playerNumber,
          character: char,
          isGamepad: false,
        });
      } else if (entry.slotIndex !== undefined) {
        const slot = this.inputManager.gamepadSlots.get(entry.slotIndex);
        if (!slot || !slot.connected) continue;

        let initializedAimPos = false;
        if (!slot.aimPos) {
          const facing = char.facingAngle ?? 0;
          slot.aimPos = {
            x: char.position.x + Math.cos(facing) * 3.0,
            y: char.position.y + Math.sin(facing) * 3.0,
          };
          slot.lastPlayerAnchorPos = { x: char.position.x, y: char.position.y };
          initializedAimPos = true;
        }

        // Keep Stick-to-Player cursor locked to character displacement even near map edges, and clamp within viewport & arena bounds
        if (slot.stickToPlayer && !slot.isTkControlActive) {
          this.inputManager.syncGamepadStickToPlayer(
            entry.slotIndex,
            char.position,
            this.inputManager.getGamepadViewport(entry.slotIndex),
            this.arena
          );
        } else {
          this.inputManager.clampWorldPosToView(
            slot.aimPos,
            this.inputManager.getGamepadViewport(entry.slotIndex),
            10,
            this.arena
          );
          if (initializedAimPos || !slot.aimViewportPos) {
            this.inputManager.syncGamepadViewportPosFromWorldPos(entry.slotIndex, slot.aimPos);
          }

          if (!slot.aimOffset) {
            slot.aimOffset = { x: 0, y: 0 };
          }
          slot.aimOffset.x = slot.aimPos.x - char.position.x;
          slot.aimOffset.y = slot.aimPos.y - char.position.y;
        }

        // Dynamic single-object target selection via GrabIntentArbiter (adapts to Cursor vs Raw Vector mode):
        if (!char.isTelekineticObjectControl && (char.pickupModule?.enabled || char.grappleModule?.enabled || char.telekinesisModule?.enabled)) {
          const candidateEntities = [...this.allCharacters.filter((c) => c !== char), ...objects].filter(
            (o) =>
              o !== char.heldObject &&
              o !== (char as any).grappledTarget &&
              o !== char.telekineticTarget &&
              !o.isHeld &&
              !(o as any).grappledBy &&
              !(o as any).telekinesedBy
          );
          const target = this.findGamepadGrabTarget(char, slot, entry.slotIndex, candidateEntities);
          if (target) {
            targetGrabEntities.set(char, target);
          }
        }

        const effectiveAimMode = (char as any).effectiveAimInputMode ?? slot.effectiveAimInputMode ?? "rawVector";
        if (effectiveAimMode === "cursor") {
          entry.wasCursorVisible = true;
          slot.isCursorVisible = true;

          activeAimCursors.push({
            x: slot.aimPos.x,
            y: slot.aimPos.y,
            color: char.playerColor,
            playerNumber: char.playerNumber,
            character: char,
            isGamepad: true,
            aimMode: "cursor",
            boostVisual: slot.cursorBoostVisual?.active
              ? {
                stickX: slot.cursorBoostVisual.stickX,
                stickY: slot.cursorBoostVisual.stickY,
                threshold: slot.cursorBoostVisual.threshold,
                isBoosted: slot.cursorBoostVisual.isBoosted,
              }
              : null,
          });
        } else if (slot.showRawAimReticle && slot.rawAimTargetPos) {
          entry.wasCursorVisible = true;
          slot.isCursorVisible = true;

          activeAimCursors.push({
            x: slot.rawAimTargetPos.x,
            y: slot.rawAimTargetPos.y,
            color: char.playerColor,
            playerNumber: char.playerNumber,
            character: char,
            isGamepad: true,
            aimMode: "rawVector",
            boostVisual: null,
          });
        } else {
          entry.wasCursorVisible = false;
          slot.isCursorVisible = false;
        }
      }
    }

    // Always highlight nearest pickable target for mobile touch players + show active selection/gun aim cursors
    const touchEntry = this.getTouchSessionEntry();
    if (touchEntry && this.isTouchPrimarySession && this.activeTouchSessionDevice === "touch") {
      const tChar = touchEntry.character;
      const grabCursor = (tChar as any)._touchGrabCursorPos as { x: number; y: number; active: boolean } | undefined;
      const consumeCursor = (tChar as any)._touchConsumeCursorPos as { x: number; y: number; active: boolean } | undefined;
      const tkCursor = (tChar as any)._touchTkCursorPos as { x: number; y: number; active: boolean } | undefined;
      const gunAimPos = (tChar as any)._touchGunAimPos as { x: number; y: number; active: boolean } | undefined;

      if (tkCursor?.active && tChar.telekineticTarget) {
        activeAimCursors.push({
          x: tkCursor.x,
          y: tkCursor.y,
          color: tChar.playerColor,
          playerNumber: tChar.playerNumber,
          character: tChar,
          isGamepad: true,
          aimMode: "cursor",
          boostVisual: null,
        });
      }

      if (
        gunAimPos?.active &&
        (tChar.heldObject?.gunModule?.enabled || tChar.telekineticTarget?.gunModule?.enabled)
      ) {
        activeAimCursors.push({
          x: gunAimPos.x,
          y: gunAimPos.y,
          color: tChar.playerColor,
          playerNumber: tChar.playerNumber,
          character: tChar,
          isGamepad: true,
          aimMode: "rawVector",
          boostVisual: null,
        });
      }

      if (grabCursor?.active) {
        activeAimCursors.push({
          x: grabCursor.x,
          y: grabCursor.y,
          color: tChar.playerColor,
          playerNumber: tChar.playerNumber,
          character: tChar,
          isGamepad: true,
          aimMode: "cursor",
          boostVisual: null,
        });
      } else if (consumeCursor?.active) {
        activeAimCursors.push({
          x: consumeCursor.x,
          y: consumeCursor.y,
          color: tChar.playerColor,
          playerNumber: tChar.playerNumber,
          character: tChar,
          isGamepad: true,
          aimMode: "cursor",
          boostVisual: null,
        });
      }

      if (
        !tChar.isTelekineticObjectControl &&
        !(tChar as any)._touchSuppressGrabHighlight &&
        (tChar.pickupModule?.enabled || tChar.grappleModule?.enabled || tChar.telekinesisModule?.enabled)
      ) {
        const candidateEntities = [...this.allCharacters.filter((c) => c !== tChar), ...objects].filter(
          (o) =>
            o !== tChar.heldObject &&
            o !== (tChar as any).grappledTarget &&
            o !== tChar.telekineticTarget &&
            !o.isHeld &&
            !(o as any).grappledBy &&
            !(o as any).telekinesedBy
        );
        const hoverScale = this.arena.visualAltitudeScale ?? 0.5;
        const charVisualPos = {
          x: tChar.position.x,
          y: tChar.position.y - (tChar.position.z ?? 0) * hoverScale,
        };
        const queryPos = grabCursor?.active
          ? { x: grabCursor.x, y: grabCursor.y }
          : consumeCursor?.active
            ? { x: consumeCursor.x, y: consumeCursor.y }
            : charVisualPos;
        const target = GrabIntentArbiter.findTarget(
          tChar,
          queryPos.x,
          queryPos.y,
          candidateEntities,
          this.arena.wallHeight,
          Infinity,
          hoverScale
        );
        if (target) {
          targetGrabEntities.set(tChar, target);
        }
      }
    }

    return { targetGrabEntities, activeAimCursors };
  }

  private findGamepadGrabTarget(
    char: Character,
    slot: GamepadSlotState,
    slotIndex: number,
    candidates: GameObject[]
  ): GameObject | null {
    const schema = ControlsInspector.getActiveSchema(char);
    const ownerPrefabId = char.prefabId || (char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);
    const gpBlocks = ControlBlockInheritance.resolveBlocks(schema?.gamepad?.blocks || [], "gamepad", ownerPrefabId);
    const cursorBlock = gpBlocks.find((b) => b && b.enabled && b.type === "cursor") as any;
    const cursorBlockForPresets = gpBlocks.find((b) => b && b.type === "cursor") as any;
    const itemBlock = gpBlocks.find((b) => b && b.enabled && b.type === "itemInteraction") as any;
    const facingBlock = gpBlocks.find((b) => b && b.enabled && b.type === "facing") as any;
    const itemOv = itemBlock?.aimInputModeOverride;
    const resolvedOv = itemOv && itemOv !== "inherit" ? itemOv : facingBlock?.aimInputModeOverride;
    const defaultMode: "rawVector" | "cursor" = cursorBlock?.defaultAimMode === "cursor" ? "cursor" : "rawVector";
    const baseMode: "rawVector" | "cursor" =
      (resolvedOv === "cursor" || resolvedOv === "rawVector")
        ? resolvedOv
        : ((char as any).effectiveAimInputMode ?? slot.effectiveAimInputMode ?? defaultMode);
    const hoverScale = this.arena.visualAltitudeScale ?? 0.5;

    if (baseMode === "cursor") {
      return GrabIntentArbiter.findTarget(
        char,
        slot.aimPos.x,
        slot.aimPos.y,
        candidates,
        this.arena.wallHeight,
        Infinity,
        hoverScale
      );
    }

    const aimStick = cursorBlock?.stick === "leftStick"
      ? (slot.smoothedMovementVector ?? slot.movementVector)
      : (slot.smoothedAimStickVector ?? slot.aimStickVector);
    if (aimStick && Math.hypot(aimStick.x, aimStick.y) > 0.02) {
      const rawPresetId = itemBlock?.rawVectorPresetId || facingBlock?.rawVectorPresetId;
      const rawPresetSource = itemBlock?.rawVectorPresetId ? itemBlock : facingBlock;
      const effectivePresetCursor = ControlBlockInheritance.resolvePresetCursorBlockForBlock(
        rawPresetSource,
        cursorBlockForPresets,
        "gamepad",
        ownerPrefabId
      );
      const rawPool = effectivePresetCursor?.rawVectorPresets && effectivePresetCursor.rawVectorPresets.length > 0
        ? effectivePresetCursor.rawVectorPresets
        : (cursorBlockForPresets?.rawVectorPresets && cursorBlockForPresets.rawVectorPresets.length > 0
          ? cursorBlockForPresets.rawVectorPresets
          : DEFAULT_RAW_VECTOR_PRESETS);
      const activeRawPreset = rawPresetId
        ? (rawPool.find((p: any) => p.id === rawPresetId)
          ?? cursorBlockForPresets?.rawVectorPresets?.find((p: any) => p.id === rawPresetId)
          ?? DEFAULT_RAW_VECTOR_PRESETS.find((p) => p.id === rawPresetId))
        : undefined;
      const activeVp = this.inputManager.getGamepadViewport(slotIndex) || this.inputManager.keyboardViewport;
      const rawVisualOrigin = {
        x: char.position.x,
        y: char.position.y - (char.position.z ?? 0) * hoverScale,
      };
      const rawProj = projectStickToViewportEdge(rawVisualOrigin, aimStick, activeVp, this.arena, {
        marginPx: 10,
        deadzone: 0.001,
        mappingMode: activeRawPreset?.mappingMode ?? "warpedViewport",
        maxDistance: resolveRawVectorPresetMaxDistance(activeRawPreset, char),
        minDistance: activeRawPreset?.minDistance ?? 0,
        responseCurve: activeRawPreset?.responseCurve ?? 1.0,
      });
      return GrabIntentArbiter.findTarget(
        char,
        rawProj.x,
        rawProj.y,
        candidates,
        this.arena.wallHeight,
        Infinity,
        hoverScale
      );
    }

    const lStick = slot.movementVector;
    if (lStick && Math.hypot(lStick.x, lStick.y) > 0.12) {
      return GrabIntentArbiter.findTargetByDirection(
        char,
        lStick.x,
        lStick.y,
        false,
        candidates,
        this.arena.wallHeight
      );
    }

    const facing = char.facingAngle ?? 0;
    return GrabIntentArbiter.findTargetByDirection(
      char,
      Math.cos(facing),
      Math.sin(facing),
      false,
      candidates,
      this.arena.wallHeight
    );
  }

  /**
   * Updates trajectory height modulation when right-click lock is held:
   * 1. Uses the middle of the flattest (lowest) and steepest (highest) trajectories (forming a perfectly vertical line).
   * 2. Initializes the game cursor on that vertical dotted line if not yet initialized.
  /**
   * Updates trajectory height modulation when right-click lock is held:
   * 1. Uses the vertical midpoint rail calculated from the average 2D position (average X and average Y)
   *    between the object held position and the trajectory end position.
   * 2. Modulates savedArcRatio directly using vertical mouse movement along the rail.
   * 3. Clamps savedArcRatio strictly between 0.0 (lowest / flattest trajectory) and 1.0 (highest / steepest trajectory).
   */
  public updateArcModulation(char: Character, slot?: GamepadSlotState): void {
    const input = this.inputManager;
    const isModulationActive = slot
      ? Boolean(slot.isLockHeld && slot.lockedAimPos)
      : this.isKeyboardAimingTrajectory();

    if (!isModulationActive || !char.heldObject || !char.throwModule) {
      return;
    }

    const traj = char.activeTrajectory;
    if (!traj) return;

    const ppu = this.inputManager.pixelsPerUnit;
    const hoverScale = this.arena.visualAltitudeScale ?? 0.5;

    const rail = TrajectoryRenderer.calculateMidpointRail(char, this.arena, traj, ppu, hoverScale);
    if (!rail) return;

    const { midScreenX, lowScreenY, lineDy, lineLen, optRatio } = rail;

    let deltaY = 0;
    if (slot) {
      if (slot.arcModulationDeltaY) {
        deltaY = slot.arcModulationDeltaY;
        slot.arcModulationDeltaY = 0;
      }
    } else {
      if (input.arcModulationDeltaY) {
        deltaY = input.arcModulationDeltaY;
        input.arcModulationDeltaY = 0;
      }
    }

    if (lineLen <= 1) {
      return;
    }

    const effRailHeight = Math.max(30, lineLen);

    if (char.hasUserSetArcRatio && char.savedArcRatio !== undefined) {
      char.throwModule.hasUserSetArcRatio = true;
      char.throwModule.savedArcRatio = char.savedArcRatio;
    }

    if (Math.abs(deltaY) > 0.001) {
      if (!char.throwModule.hasUserSetArcRatio) {
        char.throwModule.savedArcRatio = optRatio;
      }
      // Moving up (negative deltaY) increases ratio towards 1.0 (steepest/highest)
      // Moving down (positive deltaY) decreases ratio towards 0.0 (flattest/lowest)
      const deltaRatio = -deltaY / effRailHeight;
      char.throwModule.savedArcRatio = Math.max(0.0, Math.min(1.0, char.throwModule.savedArcRatio + deltaRatio));
      char.throwModule.hasUserSetArcRatio = true;
      char.savedArcRatio = char.throwModule.savedArcRatio;
      char.hasUserSetArcRatio = true;
    } else {
      // When moving without modulating, if user hasn't customized arc yet, track optRatio live
      if (!char.throwModule.hasUserSetArcRatio) {
        char.throwModule.savedArcRatio = optRatio;
      }
    }

    // Keep cursor aligned with the current arc ratio on the live rail
    const curRatio = char.throwModule.savedArcRatio;
    const curCursorY = lowScreenY + curRatio * lineDy;

    if (slot) {
      if (!slot.arcModulationCursor) {
        slot.arcModulationCursor = { x: midScreenX, y: curCursorY };
      } else {
        slot.arcModulationCursor.x = midScreenX;
        slot.arcModulationCursor.y = curCursorY;
      }
    } else {
      if (!input.arcModulationCursor) {
        input.arcModulationCursor = { x: midScreenX, y: curCursorY };
      } else {
        input.arcModulationCursor.x = midScreenX;
        input.arcModulationCursor.y = curCursorY;
      }
    }
  }
}
