import { GameObject } from "../GameObject.js";
import { Arena } from "../Arena.js";
import { SceneSpawner, SceneSpawnerOptions } from "./SceneSpawner.js";
import { prefabManager, PrefabManager } from "../prefab/PrefabManager.js";

import { QUARRY_APPLE_SPAWN_POINTS, QUARRY_GUN_SPAWN_POINTS } from "../maps/QuarryMap.js";
import type { GameMapDefinition } from "../maps/MapRegistry.js";

export class SceneSpawnerManager {
  private spawners: Map<string, SceneSpawner> = new Map();
  private onSpawnersChangedCallbacks: Set<() => void> = new Set();
  public prefabManager: PrefabManager;

  constructor(pm: PrefabManager = prefabManager) {
    this.prefabManager = pm;
    this.initDefaultSpawners();
  }

  private initDefaultSpawners(): void {
    // Default Apple Spawner: spawns apples at designated clearings throughout the arena
    const appleSpawner = new SceneSpawner({
      id: "spawner_apple_default",
      name: "Apple Spawner",
      enabled: true,
      prefabId: "prefab_apple",
      intervalMinutes: 0.25, // every 15 seconds
      maxCount: 5,           // up to 5 apples in scene at once
      prefillOnStart: true,
      designatedSpawnPoints: QUARRY_APPLE_SPAWN_POINTS,
    });

    this.spawners.set(appleSpawner.id, appleSpawner);

    // Default Automatic Blaster Spawner: maintains rapid-fire automatic blasters in the arena
    const gunSpawner = new SceneSpawner({
      id: "spawner_gun_default",
      name: "Automatic Blaster Spawner",
      enabled: true,
      prefabId: "prefab_blaster",
      intervalMinutes: 0.5,
      maxCount: 2,
      prefillOnStart: true,
      designatedSpawnPoints: QUARRY_GUN_SPAWN_POINTS,
    });

    this.spawners.set(gunSpawner.id, gunSpawner);

    // Default Pistol Spawner: maintains tactical pistols in the arena
    const pistolSpawner = new SceneSpawner({
      id: "spawner_pistol_default",
      name: "Tactical Pistol Spawner",
      enabled: true,
      prefabId: "prefab_pistol",
      intervalMinutes: 0.5,
      maxCount: 1,
      prefillOnStart: true,
      designatedSpawnPoints: QUARRY_GUN_SPAWN_POINTS,
    });

    this.spawners.set(pistolSpawner.id, pistolSpawner);

    // Default Medpack Spawner: spawns HP-only medpacks less often and with a lower cap than apples
    const medpackSpawner = new SceneSpawner({
      id: "spawner_medpack_default",
      name: "Medpack Spawner",
      enabled: true,
      prefabId: "prefab_medpack",
      intervalMinutes: 0.6,
      maxCount: 2,
      prefillOnStart: true,
      designatedSpawnPoints: QUARRY_APPLE_SPAWN_POINTS,
    });

    this.spawners.set(medpackSpawner.id, medpackSpawner);
  }

  public configureForMap(mapDef: GameMapDefinition): void {
    this.spawners.delete("spawner_super_apple_default");
    this.spawners.set(
      "spawner_apple_default",
      new SceneSpawner({
        id: "spawner_apple_default",
        name: "Apple Spawner",
        enabled: true,
        prefabId: "prefab_apple",
        intervalMinutes: 0.25,
        maxCount: mapDef.maxApples,
        prefillOnStart: true,
        designatedSpawnPoints: mapDef.appleSpawns,
      })
    );
    this.spawners.set(
      "spawner_gun_default",
      new SceneSpawner({
        id: "spawner_gun_default",
        name: "Automatic Blaster Spawner",
        enabled: true,
        prefabId: "prefab_blaster",
        intervalMinutes: 0.5,
        maxCount: mapDef.maxBlasters,
        prefillOnStart: true,
        designatedSpawnPoints: mapDef.gunSpawns,
      })
    );
    this.spawners.set(
      "spawner_pistol_default",
      new SceneSpawner({
        id: "spawner_pistol_default",
        name: "Tactical Pistol Spawner",
        enabled: true,
        prefabId: "prefab_pistol",
        intervalMinutes: 0.5,
        maxCount: mapDef.maxPistols,
        prefillOnStart: true,
        designatedSpawnPoints: mapDef.gunSpawns,
      })
    );
    this.spawners.set(
      "spawner_medpack_default",
      new SceneSpawner({
        id: "spawner_medpack_default",
        name: "Medpack Spawner",
        enabled: true,
        prefabId: "prefab_medpack",
        intervalMinutes: 0.6,
        maxCount: mapDef.maxMedpacks,
        prefillOnStart: true,
        designatedSpawnPoints: mapDef.medpackSpawns ?? mapDef.appleSpawns,
      })
    );
    this.resetTimers();
    this.notifyChanged();
  }

  public getAll(): SceneSpawner[] {
    return Array.from(this.spawners.values());
  }

  public get(id: string): SceneSpawner | undefined {
    return this.spawners.get(id);
  }

  public create(options: SceneSpawnerOptions): SceneSpawner {
    const spawner = new SceneSpawner(options);
    this.spawners.set(spawner.id, spawner);
    this.notifyChanged();
    return spawner;
  }

  public delete(id: string): boolean {
    const deleted = this.spawners.delete(id);
    if (deleted) {
      this.notifyChanged();
    }
    return deleted;
  }

  public loadFromConfig(spawnersData: SceneSpawnerOptions[]): void {
    this.spawners.clear();
    for (const data of spawnersData) {
      const spawner = new SceneSpawner(data);
      this.spawners.set(spawner.id, spawner);
    }
    const hasMedpackSpawner = Array.from(this.spawners.values()).some((s) => s.prefabId === "prefab_medpack");
    if (!hasMedpackSpawner) {
      const appleSpawner = Array.from(this.spawners.values()).find((s) => s.prefabId === "prefab_apple");
      const maxCount = Math.max(1, Math.min(3, Math.floor((appleSpawner?.maxCount ?? 5) / 4) || 2));
      this.spawners.set(
        "spawner_medpack_default",
        new SceneSpawner({
          id: "spawner_medpack_default",
          name: "Medpack Spawner",
          enabled: true,
          prefabId: "prefab_medpack",
          intervalMinutes: 0.6,
          maxCount,
          prefillOnStart: true,
          designatedSpawnPoints: appleSpawner?.designatedSpawnPoints?.length
            ? appleSpawner.designatedSpawnPoints
            : QUARRY_APPLE_SPAWN_POINTS,
        })
      );
    }
    this.notifyChanged();
  }

  public update(dt: number, arena: Arena, objects: GameObject[]): GameObject[] {
    const spawned: GameObject[] = [];
    for (const spawner of this.spawners.values()) {
      if (spawner.enabled) {
        const inst = spawner.update(dt, arena, objects, this.prefabManager);
        if (inst) spawned.push(inst);
      }
    }
    return spawned;
  }

  public prefillAll(arena: Arena, objects: GameObject[]): GameObject[] {
    const spawned: GameObject[] = [];
    for (const spawner of this.spawners.values()) {
      if (spawner.enabled && spawner.prefillOnStart && !spawner.hasPrefilled) {
        const batch = spawner.prefillToMax(arena, objects, this.prefabManager);
        if (batch.length > 0) spawned.push(...batch);
      }
    }
    return spawned;
  }

  public resetTimers(): void {
    for (const spawner of this.spawners.values()) {
      spawner.timerSeconds = 0;
      spawner.hasPrefilled = false;
    }
  }

  public onSpawnersChanged(cb: () => void): () => void {
    this.onSpawnersChangedCallbacks.add(cb);
    return () => this.onSpawnersChangedCallbacks.delete(cb);
  }

  private notifyChanged(): void {
    for (const cb of this.onSpawnersChangedCallbacks) {
      cb();
    }
  }
}

export const sceneSpawnerManager = new SceneSpawnerManager();
