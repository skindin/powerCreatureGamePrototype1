/**
 * ServerWorldInitializer.ts
 *
 * Extracted from ServerGameSimulation.ts:
 * Handles authoritative server world initialization & hot-reload:
 * - initializeFromWorld (replicates client arena, characters, objects, and held attachments)
 * - initializeDefaultScenario (Quarry preset, Player 1, Sparring Dummy, Quarry stones)
 * - initializeFromConfig (persistent WorldConfig hot-reload, prefabs, spawners)
 */

import type { ServerGameSimulation } from "../ServerGameSimulation.js";
import type { Arena } from "../../engine/Arena.js";
import { GameObject } from "../../engine/GameObject.js";
import { Character } from "../../character/Character.js";
import { RollModule } from "../../engine/RollModule.js";
import { ConsumableModule } from "../../engine/ConsumableModule.js";
import { quarryPreset, QUARRY_DUMMY_SPAWN, createQuarryStones } from "../../engine/maps/QuarryMap.js";
import type { GameMapDefinition } from "../../engine/maps/MapRegistry.js";
import { HealthModule } from "../../character/HealthModule.js";
import { WorldConfig, deserializeGameObject, applyCharacterConfig } from "../../config/WorldConfig.js";
import { sanitizeSightSettings } from "../../engine/sight/SightSettings.js";

export class ServerWorldInitializer {
  /**
   * Initializes or syncs the server simulation world from the client arena and entities.
   */
  public static initializeFromWorld(
    sim: ServerGameSimulation,
    clientArena: Arena,
    clientCharacters: Character[],
    clientObjects: GameObject[]
  ): void {
    // 1. Replicate Arena dimensions and walls
    sim.arena.width = clientArena.width;
    sim.arena.height = clientArena.height;
    sim.arena.tileSize = clientArena.tileSize;
    sim.arena.wallHeight = clientArena.wallHeight;
    sim.arena.tileGrid = clientArena.tileGrid.map((row) => [...row]);
    sim.arena.rows = sim.arena.tileGrid.length || Math.floor(sim.arena.height / sim.arena.tileSize);
    sim.arena.cols = sim.arena.tileGrid[0]?.length || Math.floor(sim.arena.width / sim.arena.tileSize);
    sim.arena.rebuildWalls();

    // 2. Replicate Characters
    sim.characters.clear();
    for (const c of clientCharacters) {
      const serverChar = new Character({
        x: c.position.x,
        y: c.position.y,
        color: c.playerColor || c.color || "#f59e0b",
        colliderRadius: c.colliderRadius,
        mass: c.baseMass || 1.2,
        strength: c.strength,
        playerId: c.playerId || "keyboard",
        playerNumber: c.playerNumber || 1,
        name: c.name || "Server Character",
      });
      serverChar.position.z = c.position.z;
      serverChar.velocity.x = c.velocity.x;
      serverChar.velocity.y = c.velocity.y;
      serverChar.verticalVelocity = c.verticalVelocity;
      serverChar.facingAngle = c.facingAngle;
      serverChar.isClimbing = c.isClimbing;
      serverChar.isSprinting = c.isSprinting;
      (serverChar as any).isServerEntity = true;
      sim.characters.set(serverChar.playerId, serverChar);
    }

    // 3. Replicate Freebody Objects
    sim.objects = clientObjects.map((o) => {
      const serverObj = new GameObject({
        id: o.id,
        name: o.name,
        position: { x: o.position.x, y: o.position.y, z: o.position.z },
        velocity: { x: o.velocity.x, y: o.velocity.y },
        verticalVelocity: o.verticalVelocity,
        mass: o.mass,
        colliderRadius: o.colliderRadius,
        color: o.color,
        bounceMod: o.bounceMod,
        staticGroundFrictionMod: o.staticGroundFrictionMod,
        dynamicGroundFrictionMod: o.dynamicGroundFrictionMod,
        visualShape: o.visualShape,
        rollModule: o.rollModule
          ? new RollModule({
              rollResistance: o.rollModule.rollResistance,
              angularVelocity: { ...o.rollModule.angularVelocity },
              bumpyRollEnabled: o.rollModule.bumpyRollEnabled,
              bumpiness: o.rollModule.bumpiness,
              seed: o.rollModule.seed,
            })
          : undefined,
        consumableModule: o.consumableModule
          ? new ConsumableModule({
              tag: o.consumableModule.tag,
              totalEnergyJoules: o.consumableModule.getTotalEnergy(o.properties),
              remainingEnergyJoules: o.consumableModule.getRemainingEnergy(o.properties),
              consumeRateWatts: o.consumableModule.getConsumeRate(o.properties),
              healRate: o.consumableModule.getHealRate(o.properties),
              minScaleFloor: o.consumableModule.minScaleFloor,
              minRadiusFloor: o.consumableModule.minRadiusFloor,
              enabled: o.consumableModule.enabled,
            })
          : undefined,
      });
      serverObj.isSleeping = o.isSleeping;
      return serverObj;
    });

    // 4. Synchronize held object relations
    for (const clientChar of clientCharacters) {
      if (clientChar.heldObject) {
        const sChar = sim.characters.get(clientChar.playerId || "keyboard");
        const sObj = sim.objects.find((o) => o.id === clientChar.heldObject!.id);
        if (sChar && sObj) {
          sChar.heldObject = sObj;
          sObj.isHeld = true;
          sObj.heldBy = sChar;
        }
      }
    }

    sim.arena.syncEntitiesWithWalls([...sim.allCharacters, ...sim.objects]);
    sim.jitterBuffer.clear();
  }

  /**
   * Initializes default standard arena and freebodies if starting standalone without client.
   */
  public static initializeDefaultScenario(sim: ServerGameSimulation): void {
    // Generate Quarry preset walls
    sim.arena.loadWallPreset(quarryPreset.id);

    // Spawn player 1
    const p1Spawn = HealthModule.RESPAWN_SPAWNS[0];
    const player1 = new Character({
      x: p1Spawn.x,
      y: p1Spawn.y,
      color: "#f59e0b",
      colliderRadius: 0.44,
      mass: 1.2,
      strength: 1.0,
      playerId: "player-1",
      playerNumber: 1,
      name: "Server Player 1",
    });
    player1.position.z = p1Spawn.z ?? 0;
    sim.characters.set(player1.playerId, player1);

    // Spawn authoritative Sparring Dummy (inert character with controllerType "none")
    const dummy = new Character({
      id: "dummy-1",
      x: QUARRY_DUMMY_SPAWN.x,
      y: QUARRY_DUMMY_SPAWN.y,
      color: "#64748b",
      colliderRadius: 0.44,
      mass: 1.5,
      strength: 0,
      name: "Sparring Dummy",
      controllerType: "none",
      role: "dummy",
    });
    sim.characters.set(dummy.id, dummy);

    // Spawn default freebody test stones and prefill start-up spawners
    sim.objects = createQuarryStones();
    sim.sceneSpawnerManager.prefillAll(sim.arena, sim.objects);

    sim.arena.syncEntitiesWithWalls([...sim.allCharacters, ...sim.objects]);
    sim.jitterBuffer.clear();
  }

  /**
   * Loads a GameMapDefinition onto the authoritative server simulation, updating arena dimensions,
   * tile grid, spawners, initial loot, dummy spawn, and optionally relocating live players.
   */
  public static loadMap(
    sim: ServerGameSimulation,
    mapDef: GameMapDefinition,
    options?: { preservePlayers?: boolean }
  ): Array<{ serverCharId: string; x: number; y: number; z: number }> {
    const preservePlayers = options?.preservePlayers !== false;

    // Release all held/grappled/telekinesed references before wiping objects
    for (const obj of sim.objects) {
      obj.isHeld = false;
      obj.heldBy = null;
      (obj as any).grappledBy = null;
      (obj as any).telekinesedBy = null;
    }
    for (const char of sim.characters.values()) {
      char.releaseAllGrabs(sim.arena);
    }

    sim.bulletManager.clear();
    sim.recentBulletShotEvents = [];
    sim.pendingGrappleEvents.clear();
    sim.lastSyncedGrappleByChar.clear();

    // Update arena geometry & wall grid
    sim.arena.width = mapDef.width;
    sim.arena.height = mapDef.height;
    sim.arena.tileSize = 1.0;
    sim.arena.cols = Math.floor(mapDef.width / sim.arena.tileSize);
    sim.arena.rows = Math.floor(mapDef.height / sim.arena.tileSize);
    sim.arena.wallHeight = mapDef.wallHeight;
    sim.arena.currentPresetId = mapDef.id;
    sim.arena.tileGrid = mapDef.generateGrid();
    sim.arena.rebuildWalls();

    // Update active respawn pool for this map
    HealthModule.setActiveRespawnSpawns(mapDef.playerSpawns);

    // Replace objects and reconfigure/prefill spawners for this map
    sim.objects = mapDef.createInitialObjects();
    sim.sceneSpawnerManager.configureForMap(mapDef);
    sim.sceneSpawnerManager.prefillAll(sim.arena, sim.objects);

    // Move or reset sparring dummy
    const dummy = sim.characters.get("dummy-1");
    if (dummy) {
      dummy.position.x = mapDef.dummySpawn.x;
      dummy.position.y = mapDef.dummySpawn.y;
      dummy.position.z = mapDef.dummySpawn.z ?? 0;
      dummy.velocity.x = 0;
      dummy.velocity.y = 0;
      dummy.verticalVelocity = 0;
      if (dummy.rollModule) {
        dummy.rollModule.angularVelocity.x = 0;
        dummy.rollModule.angularVelocity.y = 0;
        dummy.rollModule.angularVelocity.z = 0;
      }
      dummy.isClimbing = false;
      (dummy as any).standingWall = null;
      dummy.supportingSurfaceHeight = 0;
    }

    const relocatedPlayers: Array<{ serverCharId: string; x: number; y: number; z: number }> = [];
    if (preservePlayers) {
      const spawns = mapDef.playerSpawns.length > 0 ? mapDef.playerSpawns : [{ x: mapDef.width / 2, y: mapDef.height / 2, z: 0 }];
      let spawnIdx = 0;
      for (const [serverCharId, char] of sim.characters.entries()) {
        if (char.role === "dummy" || serverCharId === "dummy-1") continue;
        const sp = spawns[spawnIdx % spawns.length];
        spawnIdx++;
        char.position.x = sp.x;
        char.position.y = sp.y;
        char.position.z = sp.z ?? 0;
        char.velocity.x = 0;
        char.velocity.y = 0;
        char.verticalVelocity = 0;
        if (char.rollModule) {
          char.rollModule.angularVelocity.x = 0;
          char.rollModule.angularVelocity.y = 0;
          char.rollModule.angularVelocity.z = 0;
        }
        char.isClimbing = false;
        (char as any).standingWall = null;
        char.supportingSurfaceHeight = 0;
        char.resetTransientControlState();
        relocatedPlayers.push({ serverCharId, x: sp.x, y: sp.y, z: sp.z ?? 0 });
      }
    }

    sim.arena.syncEntitiesWithWalls([...sim.allCharacters, ...sim.objects]);
    sim.arena.entities = [...sim.allCharacters, ...sim.objects];
    sim.jitterBuffer.clear();

    return relocatedPlayers;
  }

  /**
   * Initializes or hot-reloads the authoritative server simulation world from a persistent WorldConfig.
   */
  public static initializeFromConfig(sim: ServerGameSimulation, config: WorldConfig): void {
    if (config.arena) {
      if (config.arena.width && config.arena.height) {
        sim.arena.width = config.arena.width;
        sim.arena.height = config.arena.height;
        sim.arena.cols = Math.floor(sim.arena.width / sim.arena.tileSize);
        sim.arena.rows = Math.floor(sim.arena.height / sim.arena.tileSize);
      }
      if (config.arena.wallHeight !== undefined) {
        sim.arena.wallHeight = config.arena.wallHeight;
      }
      if (config.arena.tileGrid) {
        sim.arena.tileGrid = config.arena.tileGrid.map((row) => [...row]);
        sim.arena.rows = sim.arena.tileGrid.length;
        sim.arena.cols = sim.arena.tileGrid[0]?.length ?? Math.floor(sim.arena.width / sim.arena.tileSize);
        sim.arena.rebuildWalls();
      } else if (config.arena.presetId) {
        sim.arena.loadWallPreset(config.arena.presetId);
      } else {
        sim.arena.tileGrid = Array.from({ length: sim.arena.rows }, (_, r) =>
          Array.from({ length: sim.arena.cols }, (_, c) => sim.arena.tileGrid[r]?.[c] ?? 0)
        );
        sim.arena.rebuildWalls();
      }
    }

    if (config.globalPhysics) {
      if (config.globalPhysics.gravity !== undefined) {
        sim.arena.gravity = config.globalPhysics.gravity;
      }
      if (config.globalPhysics.collisionDamageScale !== undefined) {
        GameObject.globalWorldCollisionDamageScale = config.globalPhysics.collisionDamageScale;
      }
      if (config.globalPhysics.collisionMode) {
        sim.collisionMode = config.globalPhysics.collisionMode;
      }
    }

    const legacySight =
      !config.sightSettings && config.radarSettings
        ? {
          visionMode: (config.radarSettings as any).visionMode,
          maxRange: (config.radarSettings as any).maxRange,
          losColliderSamples: (config.radarSettings as any).losColliderSamples,
        }
        : null;
    sim.sightSettings = sanitizeSightSettings(config.sightSettings ?? legacySight);
    sim.visibilityManager.invalidateAll();

    // Preserve existing players, or spawn defaults deterministically at quarry spawn points
    if (sim.characters.size === 0) {
      const p1Spawn = HealthModule.RESPAWN_SPAWNS[0];
      const player1 = new Character({
        x: p1Spawn.x,
        y: p1Spawn.y,
        color: "#f59e0b",
        colliderRadius: 0.44,
        mass: 1.2,
        strength: 1.0,
        playerId: "player-1",
        playerNumber: 1,
        name: "Server Player 1",
      });
      player1.position.z = p1Spawn.z ?? 0;
      if (config.player) {
        applyCharacterConfig(player1, config.player);
        player1.playerId = "player-1";
        player1.playerNumber = 1;
      }
      (player1 as any).isServerEntity = true;
      sim.characters.set(player1.playerId, player1);

      const dummy = new Character({
        id: "dummy-1",
        x: QUARRY_DUMMY_SPAWN.x,
        y: QUARRY_DUMMY_SPAWN.y,
        color: "#64748b",
        colliderRadius: 0.44,
        mass: 1.5,
        strength: 0,
        name: "Sparring Dummy",
        controllerType: "none",
        role: "dummy",
      });
      (dummy as any).isServerEntity = true;
      sim.characters.set(dummy.id, dummy);
    } else if (config.player) {
      // Update all existing connected player characters with newly saved player configuration
      for (const char of sim.characters.values()) {
        if (char.characterModule?.role === "dummy" || char.controllerType === "none") continue;
        if (char.prefabId && char.prefabId !== "prefab_player") continue;
        const savedPlayerId = char.playerId;
        const savedPlayerNum = char.playerNumber;
        const savedColor = char.color;
        const savedName = char.name;
        const hasCustom = char.hasCustomName;
        applyCharacterConfig(char, config.player);
        char.playerId = savedPlayerId;
        char.playerNumber = savedPlayerNum;
        char.color = savedColor;
        if (hasCustom) {
          char.name = savedName;
          char.hasCustomName = true;
        }
      }
    }

    // Load prefabs if present
    if (config.prefabs && Array.isArray(config.prefabs)) {
      sim.prefabManager.loadFromConfig(config.prefabs);
    }

    // Load spawners if present
    if (config.spawners && Array.isArray(config.spawners)) {
      sim.sceneSpawnerManager.loadFromConfig(config.spawners);
    }

    // Load objects ONLY IF room is currently uninitialized/empty!
    // If simulation is already running with active players, preserve live freebody positions, velocities and in-flight states!
    if (sim.objects.length === 0) {
      if (config.objects && config.objects.length > 0) {
        sim.objects = config.objects.map(deserializeGameObject);
      } else {
        sim.objects = createQuarryStones();
      }
      sim.sceneSpawnerManager.prefillAll(sim.arena, sim.objects);
      sim.arena.syncEntitiesWithWalls([...sim.allCharacters, ...sim.objects]);
      sim.jitterBuffer.clear();
    }
  }
}
