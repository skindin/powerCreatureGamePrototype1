import { Character } from "../../character/Character.js";
import { EnergyGrowthModule } from "../../character/EnergyGrowthModule.js";
import { EnergyGrowthCapability } from "../../character/capabilities/EnergyGrowthCapability.js";
import { HealthModule } from "../../character/HealthModule.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import { GameObject } from "../../engine/GameObject.js";
import type { DynamicProperty } from "../../engine/properties/DynamicProperty.js";
import type { Prefab } from "../../engine/prefab/Prefab.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";
import { sceneSpawnerManager } from "../../engine/spawner/SceneSpawnerManager.js";
import { BulletManager } from "../../engine/bullet/BulletManager.js";
import { QUARRY_DUMMY_SPAWN } from "../../engine/maps/QuarryMap.js";
import { StateHistoryBuffer } from "../../engine/physics/StateHistoryBuffer.js";
import {
  type WorldConfig,
  type WorldConfigDelta,
  type SerializedPrefabConfig,
  type SerializedViewSettingsConfig,
  serializeGameObject,
  deserializeGameObject,
  serializePrefab,
  serializeCharacter,
  applyCharacterConfig,
} from "../../config/WorldConfig.js";
import { PlayerDeltaBuilder } from "./PlayerDeltaBuilder.js";
import { EntityModuleLifecycle } from "./EntityModuleLifecycle.js";
import type { DevPanel } from "../DevPanel.js";
import type { ControlSchema, GamepadStickLerpSettings } from "../../input/schema/ControlSchemaTypes.js";
import { GAMEPAD_STICK_LERP_WORLD_SIG_KEY, setGlobalGamepadStickLerp } from "../../input/GamepadStickLerpStore.js";
import { ControlBlockInheritance } from "../../input/schema/ControlBlockInheritance.js";
import { bumpControlSchemaRevision } from "../../input/schema/ControlLegendBuilder.js";
import { musicMixer } from "../../audio/MusicMixer.js";
import { radarSettingsStore } from "../RadarSettings.js";
import { sightSettingsStore } from "../../engine/sight/SightSettings.js";
import { RadarPanelSection } from "./RadarPanelSection.js";

/**
 * Isolated DevPanel persistence service for saving individual properties,
 * toggles, prefabs, arena/spawner configs, and git data sync.
 */
export class DevConfigPersistence {
  public static async saveStandaloneEntity(
    panel: DevPanel,
    entity: GameObject
  ): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }
    if (entity.isRuntimeSpawned) {
      panel.showSaveToast("⚠️ Cannot save a runtime-spawned object without a prefab to Scene Config", true);
      return;
    }
    const dirtyState = (panel as any).dirtyState;
    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion,
      sections: ["objects"],
      objectsDelta: {
        upsert: [serializeGameObject(entity)],
      },
    };
    const resp = await fetch("/api/dev/save-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delta),
    });
    if (!resp.ok) {
      throw new Error(`Server returned ${resp.status}`);
    }
    const res = await resp.json();
    (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
    dirtyState?.modifiedObjects?.delete(entity.id);
    panel.updateDirtyBadge();
    panel.showSaveToast(`💾 Saved modules for ${entity.name} to Scene Config`);
  }

  public static async saveIndividualProperty(
    panel: DevPanel,
    owner: GameObject,
    prop: DynamicProperty,
    value: number,
    label?: string
  ): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;
    const getAllCharacters = (panel as any).getAllCharacters as (() => Character[]) | undefined;

    const canonicalPath = PlayerDeltaBuilder.resolvePropertyPath(owner, prop, label);
    const isChar = owner instanceof Character || (owner as any).isCharacter;
    if (isChar) {
      const char = owner as Character;
      const isNonPrefabTempChar =
        !char.prefabId &&
        (Boolean((char as any).isDummy) ||
          Boolean((char as any).isRemote) ||
          char.id.startsWith("remote_") ||
          char.id.startsWith("dummy_"));
      if (isNonPrefabTempChar) {
        return;
      }
      const targetPrefabId = char.prefabId || "prefab_player";
      const playerPrefab = prefabManager.get(targetPrefabId);
      const allChars = getAllCharacters ? getAllCharacters() : [char];
      let valueForPrefab = value;
      if (playerPrefab) {
        if (playerPrefab.archetype instanceof Character) {
          if (
            canonicalPath === "energyPool.currentEnergy" &&
            char.energyGrowthModule?.enabled &&
            playerPrefab.archetype.energyGrowthModule
          ) {
            const newStartMult = char.energyGrowthModule.computeScaleMultiplierForEnergy(char, value);
            char.energyGrowthModule.startingScaleMultiplier = newStartMult;
            playerPrefab.archetype.energyGrowthModule.startingScaleMultiplier = newStartMult;
            for (const c of allChars) {
              if (c !== char && c.prefabId === targetPrefabId && c.energyGrowthModule) {
                c.energyGrowthModule.startingScaleMultiplier = newStartMult;
              }
            }
          } else {
            valueForPrefab = EnergyGrowthModule.syncSavedPropertyToGrowthBase(
              char,
              playerPrefab.archetype,
              canonicalPath,
              value,
              allChars
            );
          }
        }
        playerPrefab.setProperty(canonicalPath, valueForPrefab, allChars);
        if (
          canonicalPath === "energyPool.energyPoolCapacity" &&
          playerPrefab.archetype instanceof Character &&
          playerPrefab.archetype.energyGrowthModule?.enabled &&
          playerPrefab.archetype.energyPool
        ) {
          const startFrac = playerPrefab.archetype.energyGrowthModule.getStartingEnergyFraction();
          playerPrefab.archetype.energyPool.currentEnergyProp.set(
            startFrac * valueForPrefab,
            playerPrefab.archetype.properties
          );
        }
        for (const c of allChars) {
          if ((c === char || c.prefabId === targetPrefabId) && c.energyGrowthModule?.enabled) {
            EnergyGrowthCapability.tick(c);
          }
        }
      }

      const isDefaultPlayer = targetPrefabId === "prefab_player";
      const sections: ("player" | "prefabs")[] = isDefaultPlayer ? ["player", "prefabs"] : ["prefabs"];
      const playerDelta = isDefaultPlayer
        ? (playerPrefab && playerPrefab.archetype instanceof Character
          ? serializeCharacter(playerPrefab.archetype as Character)
          : PlayerDeltaBuilder.buildSinglePropertyPlayerDelta(canonicalPath, valueForPrefab))
        : undefined;
      const delta: WorldConfigDelta = {
        clientVersion: (panel as any).currentConfigVersion,
        sections,
        ...(playerDelta ? { player: playerDelta } : {}),
        prefabsDelta: {
          replaceAll: prefabManager.getAll().map(serializePrefab),
        },
        prefabs: prefabManager.getAll().map(serializePrefab) as any,
      };

      const resp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });

      if (!resp.ok) {
        throw new Error(`Server returned ${resp.status}`);
      }
      const res = await resp.json();
      (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
      dirtyState.player = false;
      panel.updateDirtyBadge();
      panel.showSaveToast(`💾 Saved ${label || canonicalPath}: ${Number(value.toFixed(2))} to ${playerPrefab ? playerPrefab.name : "Player"} Prefab & Config`);
    } else {
      let affectedObjects: GameObject[] = [owner];
      let prefabsUpsert: SerializedPrefabConfig[] | undefined = undefined;
      const sections: ("objects" | "prefabs")[] = [];

      if (owner.prefabId) {
        const prefab = prefabManager.get(owner.prefabId);
        if (prefab) {
          EntityModuleLifecycle.syncAllModules(owner, prefab.archetype);
          owner.overriddenProperties.delete(canonicalPath);
          prefab.setProperty(canonicalPath, value, objects);
          prefabsUpsert = [serializePrefab(prefab)];
          sections.push("prefabs");
          affectedObjects = objects.filter((o) => o.prefabId === owner.prefabId && !o.overriddenProperties.has(canonicalPath));
          if (!affectedObjects.includes(owner)) affectedObjects.push(owner);
        }
      }

      const persistedAffected = affectedObjects.filter((o) => !o.isRuntimeSpawned);
      if (!owner.prefabId && persistedAffected.length === 0) {
        panel.showSaveToast("⚠️ Runtime-spawned object has no prefab — not saved to Scene Config", true);
        return;
      }
      if (persistedAffected.length > 0) {
        sections.push("objects");
      }

      const delta: WorldConfigDelta = {
        clientVersion: (panel as any).currentConfigVersion,
        sections,
        ...(persistedAffected.length > 0
          ? {
            objectsDelta: {
              upsert: persistedAffected.map(serializeGameObject),
            },
          }
          : {}),
        prefabsDelta: prefabsUpsert ? { upsert: prefabsUpsert } : undefined,
      };

      const resp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });

      if (!resp.ok) {
        throw new Error(`Server returned ${resp.status}`);
      }
      const res = await resp.json();
      (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
      for (const obj of persistedAffected) {
        dirtyState.modifiedObjects.delete(obj.id);
      }
      panel.updateDirtyBadge();
      const instanceText = persistedAffected.length > 1 ? ` (${persistedAffected.length} instances)` : "";
      const targetSuffix = owner.prefabId
        ? (persistedAffected.length > 0 ? " Prefab & Scene" : " Prefab")
        : "";
      panel.showSaveToast(`💾 Saved ${label || canonicalPath}: ${Number(value.toFixed(2))} to ${owner.name}${targetSuffix}${instanceText}`);
    }
  }

  public static async saveIndividualToggle(
    panel: DevPanel,
    owner: GameObject,
    keyPath: string,
    value: boolean,
    label: string,
    saveBtn?: HTMLButtonElement | null
  ): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;
    const getAllCharacters = (panel as any).getAllCharacters as (() => Character[]) | undefined;

    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.style.opacity = "0.5";
    }

    try {
      const isChar = owner instanceof Character || (owner as any).isCharacter;
      if (isChar) {
        const char = owner as Character;
        const isNonPrefabTempChar =
          !char.prefabId &&
          (Boolean((char as any).isDummy) ||
            Boolean((char as any).isRemote) ||
            char.id.startsWith("remote_") ||
            char.id.startsWith("dummy_"));
        if (isNonPrefabTempChar) {
          return;
        }
        const targetPrefabId = char.prefabId || "prefab_player";
        const playerPrefab = prefabManager.get(targetPrefabId);
        if (playerPrefab) {
          playerPrefab.setProperty(keyPath, value, getAllCharacters ? getAllCharacters() : [char]);
        }

        const isDefaultPlayer = targetPrefabId === "prefab_player";
        const sections: ("player" | "prefabs")[] = isDefaultPlayer ? ["player", "prefabs"] : ["prefabs"];
        const playerDelta = isDefaultPlayer
          ? (playerPrefab && playerPrefab.archetype instanceof Character
            ? serializeCharacter(playerPrefab.archetype as Character)
            : PlayerDeltaBuilder.buildSinglePropertyPlayerDelta(keyPath, value))
          : undefined;
        const delta: WorldConfigDelta = {
          clientVersion: (panel as any).currentConfigVersion,
          sections,
          ...(playerDelta ? { player: playerDelta } : {}),
          prefabsDelta: {
            replaceAll: prefabManager.getAll().map(serializePrefab),
          },
          prefabs: prefabManager.getAll().map(serializePrefab) as any,
        };

        const resp = await fetch("/api/dev/save-config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(delta),
        });

        if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
        const res = await resp.json();
        (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
        dirtyState.player = false;
        panel.updateDirtyBadge();
        panel.showSaveToast(`💾 Saved ${label}: ${value ? "ON" : "OFF"} to ${playerPrefab ? playerPrefab.name : "Player"} Prefab & Config`);
      } else {
        let affectedObjects: GameObject[] = [owner];
        let prefabsUpsert: SerializedPrefabConfig[] | undefined = undefined;
        const sections: ("objects" | "prefabs")[] = [];

        if (owner.prefabId) {
          const prefab = prefabManager.get(owner.prefabId);
          if (prefab) {
            EntityModuleLifecycle.syncAllModules(owner, prefab.archetype);
            prefab.setProperty(keyPath, value, objects);
            prefabsUpsert = [serializePrefab(prefab)];
            sections.push("prefabs");
            affectedObjects = objects.filter((o) => o.prefabId === owner.prefabId && !o.overriddenProperties.has(keyPath));
            if (!affectedObjects.includes(owner)) affectedObjects.push(owner);
          }
        }
        const persistedAffected = affectedObjects.filter((o) => !o.isRuntimeSpawned);
        if (!owner.prefabId && persistedAffected.length === 0) {
          panel.showSaveToast("⚠️ Runtime-spawned object has no prefab — not saved to Scene Config", true);
          return;
        }
        if (persistedAffected.length > 0) {
          sections.push("objects");
        }
        const delta: WorldConfigDelta = {
          clientVersion: (panel as any).currentConfigVersion,
          sections,
          ...(persistedAffected.length > 0
            ? {
              objectsDelta: {
                upsert: persistedAffected.map(serializeGameObject),
              },
            }
            : {}),
          prefabsDelta: prefabsUpsert ? { upsert: prefabsUpsert } : undefined,
        };
        const resp = await fetch("/api/dev/save-config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(delta),
        });
        if (!resp.ok) throw new Error(`Server returned ${resp.status}`);
        const res = await resp.json();
        (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
        for (const obj of persistedAffected) {
          dirtyState.modifiedObjects.delete(obj.id);
        }
        panel.updateDirtyBadge();
        const instanceText = persistedAffected.length > 1 ? ` (${persistedAffected.length} instances)` : "";
        const targetSuffix = owner.prefabId
          ? (persistedAffected.length > 0 ? " Prefab & Scene" : " Prefab")
          : "";
        panel.showSaveToast(`💾 Saved ${label}: ${value ? "ON" : "OFF"} to ${owner.name}${targetSuffix}${instanceText}`);
      }
    } catch (err: any) {
      console.error(`Failed to save toggle ${label}:`, err);
      panel.showSaveToast(`❌ Failed to save ${label}: ${err.message || err}`, true);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.style.opacity = "1";
      }
    }
  }

  public static async savePrefabProperty(
    panel: DevPanel,
    prefab: Prefab,
    propKey: string,
    value: any,
    label?: string
  ): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;
    const getAllCharacters = (panel as any).getAllCharacters as (() => Character[]) | undefined;
    const isChar = prefab.archetype instanceof Character;

    const selected = panel.selectedEntity;
    if (
      selected &&
      (selected.prefabId === prefab.id || selected === prefab.archetype) &&
      (!(selected instanceof Character) || !selected.energyGrowthModule || !selected.energyGrowthModule.enabled)
    ) {
      EntityModuleLifecycle.syncAllModules(selected, prefab.archetype);
    }

    const allChars = getAllCharacters ? getAllCharacters() : objects.filter((o): o is Character => o instanceof Character);
    const valueForPrefab = value;
    if (isChar && prefab.archetype instanceof Character && typeof value === "number") {
      EnergyGrowthModule.syncUnscaledArchetypePropertyToLiveInstances(
        prefab.archetype,
        propKey,
        value,
        allChars
      );
    }

    if (isChar) {
      prefab.setProperty(propKey, valueForPrefab, allChars);
      for (const c of allChars) {
        if ((c.prefabId === prefab.id || c === selected) && c.energyGrowthModule?.enabled) {
          EnergyGrowthCapability.tick(c);
        }
      }
    } else {
      prefab.setProperty(propKey, valueForPrefab, objects);
    }
    const affectedObjects = objects.filter((o) => o.prefabId === prefab.id && !o.overriddenProperties.has(propKey));
    const persistedAffected = affectedObjects.filter((o) => !o.isRuntimeSpawned);

    const isDefaultPlayer = isChar && prefab.id === "prefab_player";
    const sections: ("prefabs" | "objects" | "player")[] = ["prefabs"];
    if (persistedAffected.length > 0) sections.push("objects");
    if (isDefaultPlayer) sections.push("player");

    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion,
      sections,
      prefabsDelta: {
        replaceAll: prefabManager.getAll().map(serializePrefab),
        upsert: [serializePrefab(prefab)],
      },
      prefabs: prefabManager.getAll().map(serializePrefab) as any,
      ...(persistedAffected.length > 0
        ? {
          objectsDelta: {
            upsert: persistedAffected.map(serializeGameObject),
          },
        }
        : {}),
      player: isDefaultPlayer ? serializeCharacter(prefab.archetype as Character) : undefined,
    };

    const resp = await fetch("/api/dev/save-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delta),
    });

    if (!resp.ok) {
      throw new Error(`Server returned ${resp.status}`);
    }
    const res = await resp.json();
    (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
    for (const obj of persistedAffected) {
      dirtyState.modifiedObjects.delete(obj.id);
    }
    panel.updateDirtyBadge();
    const valDisplay = typeof value === "number" ? Number(value.toFixed(2)) : value;
    const savedInstancesText = persistedAffected.length > 0
      ? ` & ${persistedAffected.length} scene instance${persistedAffected.length === 1 ? "" : "s"}`
      : "";
    panel.showSaveToast(`💾 Saved ${label || propKey}: ${valDisplay} to ${prefab.name} Prefab${savedInstancesText}`);
  }

  public static async savePrefab(
    panel: DevPanel,
    prefab: Prefab,
    options?: { skipLiveSync?: boolean }
  ): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;

    const selected = panel.selectedEntity;
    if (
      !options?.skipLiveSync &&
      selected &&
      (selected.prefabId === prefab.id || selected === prefab.archetype)
    ) {
      if (!(selected instanceof Character) || !selected.energyGrowthModule || !selected.energyGrowthModule.enabled) {
        EntityModuleLifecycle.syncAllModules(selected, prefab.archetype);
      } else {
        EnergyGrowthCapability.tick(selected);
        EntityModuleLifecycle.syncModule(selected, prefab.archetype, "energyGrowth");
      }
    }

    const affectedObjects = objects.filter((o) => o.prefabId === prefab.id);
    const persistedAffected = affectedObjects.filter((o) => !o.isRuntimeSpawned);
    const isChar = prefab.archetype instanceof Character;
    const isDefaultPlayer = isChar && prefab.id === "prefab_player";
    const sections: ("prefabs" | "objects" | "player")[] = ["prefabs"];
    if (persistedAffected.length > 0) sections.push("objects");
    if (isDefaultPlayer) sections.push("player");

    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion,
      sections,
      prefabsDelta: {
        replaceAll: prefabManager.getAll().map(serializePrefab),
        upsert: [serializePrefab(prefab)],
      },
      prefabs: prefabManager.getAll().map(serializePrefab) as any,
      ...(persistedAffected.length > 0
        ? {
          objectsDelta: {
            upsert: persistedAffected.map(serializeGameObject),
          },
        }
        : {}),
      player: isDefaultPlayer ? serializeCharacter(prefab.archetype as Character) : undefined,
    };

    const resp = await fetch("/api/dev/save-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delta),
    });

    if (!resp.ok) {
      throw new Error(`Server returned ${resp.status}`);
    }
    const res = await resp.json();
    (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
    for (const obj of persistedAffected) {
      dirtyState.modifiedObjects.delete(obj.id);
    }
    panel.updateDirtyBadge();
    const savedInstancesText = persistedAffected.length > 0
      ? ` & ${persistedAffected.length} scene instance${persistedAffected.length === 1 ? "" : "s"}`
      : "";
    panel.showSaveToast(`💾 Saved ${prefab.name} Prefab to Project${savedInstancesText}`);
  }

  public static async savePrefabDeletion(panel: DevPanel, prefabId: string, prefabName: string): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const objects = ((panel as any).objects as GameObject[]) || [];
    const objectsToRemove = objects.filter((o) => o.prefabId === prefabId || o.id === prefabId);
    for (const obj of objectsToRemove) {
      (panel as any).onDestroyObject?.(obj);
    }

    prefabManager.delete(prefabId, objects);
    const remainingPrefabs = prefabManager.getAll().map(serializePrefab);

    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion,
      sections: ["prefabs", "objects"],
      prefabsDelta: {
        replaceAll: remainingPrefabs,
        deletedIds: [prefabId],
      },
      objectsDelta: {
        deletedIds: [prefabId, ...objectsToRemove.map((o) => o.id)],
      },
      prefabs: remainingPrefabs as any,
    };

    const resp = await fetch("/api/dev/save-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delta),
    });

    if (!resp.ok) {
      throw new Error(`Server returned ${resp.status}`);
    }
    const res = await resp.json();
    (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
    panel.updateDirtyBadge();
    panel.showSaveToast(`🗑️ Permanently removed ${prefabName} Prefab from project file!`);
  }

  public static async saveSpawnerDeletion(panel: DevPanel, spawnerId: string, spawnerName: string): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    sceneSpawnerManager.delete(spawnerId);

    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion,
      sections: ["spawners"],
      spawners: sceneSpawnerManager.getAll().map((s) => ({
        id: s.id,
        name: s.name,
        prefabId: s.prefabId,
        intervalMinutes: s.intervalMinutes,
        maxCount: s.maxCount,
        prefillOnStart: s.prefillOnStart,
        enabled: s.enabled,
        designatedSpawnPoints: s.designatedSpawnPoints,
      })) as any,
    };

    const resp = await fetch("/api/dev/save-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delta),
    });

    if (!resp.ok) {
      throw new Error(`Server returned ${resp.status}`);
    }
    const res = await resp.json();
    (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
    (panel as any).dirtyState.spawners = false;
    panel.updateDirtyBadge();
    panel.showSaveToast(`🗑️ Permanently removed ${spawnerName} Spawner from project file!`);
  }

  public static async saveControlSchema(
    panel: DevPanel | null,
    char: Character,
    schema: ControlSchema,
    extraPrefabIds?: Iterable<string>,
    explicitTargetPrefabId?: string
  ): Promise<void> {
    if ((panel as any)?.isOnlineLocked) {
      panel?.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    // 1. Flush any overrides onto inherited parent modules and strip child blocks to inheritance stubs
    const schemaToSave: ControlSchema = JSON.parse(JSON.stringify(schema));
    if (schemaToSave.gamepad && "stickLerp" in schemaToSave.gamepad) {
      delete (schemaToSave.gamepad as any).stickLerp;
    }
    const targetPrefabId = explicitTargetPrefabId || char.prefabId || (char.id.startsWith("archetype_") ? char.id.replace("archetype_", "prefab_") : undefined);
    const flushedParentIds = ControlBlockInheritance.flushAndStripInheritedBlocks(schemaToSave, targetPrefabId);

    // Assign cleaned schema to live character instance ONLY if it still belongs to targetPrefabId
    if (!targetPrefabId || char.prefabId === targetPrefabId) {
      char.controlSchema = JSON.parse(JSON.stringify(schemaToSave));
    }

    const sections: ("prefabs" | "player" | "objects")[] = [];
    const clientVersion = (panel as any)?.currentConfigVersion ?? 1;
    const delta: WorldConfigDelta = {
      clientVersion,
      sections,
    };

    // 2. Update linked prefab archetype if exists and sync to all live instances
    const prefab = targetPrefabId ? prefabManager.get(targetPrefabId) : undefined;
    if (prefab) {
      prefab.controlSchema = JSON.parse(JSON.stringify(schemaToSave));
      if (prefab.archetype instanceof Character) {
        (prefab.archetype as Character).controlSchema = JSON.parse(JSON.stringify(schemaToSave));
      }
      if (panel) {
        for (const ent of panel.getActiveCharacters()) {
          if (ent.prefabId === targetPrefabId) {
            ent.controlSchema = JSON.parse(JSON.stringify(schemaToSave));
          }
        }
      }
    }

    const prefabIdsToPersist = new Set<string>();
    if (targetPrefabId) {
      prefabIdsToPersist.add(targetPrefabId);
    }
    for (const parentId of flushedParentIds) {
      prefabIdsToPersist.add(parentId);
    }
    for (const refId of ControlBlockInheritance.collectReferencedParentPrefabIds(schemaToSave)) {
      prefabIdsToPersist.add(refId);
    }
    if (extraPrefabIds) {
      for (const extraId of extraPrefabIds) {
        if (extraId) prefabIdsToPersist.add(extraId);
      }
    }

    const upserts: SerializedPrefabConfig[] = [];
    for (const pid of prefabIdsToPersist) {
      const p = prefabManager.get(pid);
      if (!p) continue;
      if (pid !== targetPrefabId && p.controlSchema) {
        ControlBlockInheritance.flushAndStripInheritedBlocks(p.controlSchema, pid);
        const schemaCopy = JSON.parse(JSON.stringify(p.controlSchema));
        if (p.archetype instanceof Character) {
          (p.archetype as Character).controlSchema = schemaCopy;
        }
        if (panel) {
          for (const ent of panel.getActiveCharacters()) {
            if (ent.prefabId === pid) {
              ent.controlSchema = JSON.parse(JSON.stringify(schemaCopy));
            }
          }
        }
      }
      upserts.push(serializePrefab(p));
    }

    if (upserts.length > 0) {
      sections.push("prefabs");
      delta.prefabsDelta = {
        upsert: upserts,
      };
    }

    // 3. Save to player config if this is or references the default player prefab
    if (prefabIdsToPersist.has("prefab_player") || !targetPrefabId) {
      const playerPrefab = prefabManager.get("prefab_player");
      const playerSchema = playerPrefab?.controlSchema ?? schemaToSave;
      sections.push("player");
      delta.player = {
        controlSchema: JSON.parse(JSON.stringify(playerSchema)),
      } as any;
    }

    const resp = await fetch("/api/dev/save-config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(delta),
    });

    if (!resp.ok) {
      let detail = `Server returned status ${resp.status}`;
      try {
        const errBody = await resp.json();
        if (errBody?.error) detail = `${detail}: ${errBody.error}`;
      } catch {
        // ignore non-JSON error body
      }
      throw new Error(detail);
    }

    const res = await resp.json();
    bumpControlSchemaRevision();
    if (panel) {
      (panel as any).currentConfigVersion = res.version ?? (clientVersion + 1);
      panel.updateDirtyBadge?.();
      panel.showSaveToast(`💾 Saved & persisted controls for ${char.name || "Character"}${prefab ? ` to ${prefab.name} Prefab` : ""}!`);
    }
  }

  public static async saveProjectConfig(panel: DevPanel): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const container = (panel as any).container as HTMLElement;
    const arena = (panel as any).arena;
    const dirtyState = (panel as any).dirtyState;

    const sections: ("arena" | "globalPhysics" | "spawners")[] = [];
    if (dirtyState.globalPhysics) sections.push("globalPhysics");
    if (dirtyState.arena) sections.push("arena");
    if (dirtyState.spawners) sections.push("spawners");

    if (sections.length === 0) {
      sections.push("arena", "globalPhysics", "spawners");
    }

    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion,
      sections,
      spawners: sceneSpawnerManager.getAll().map((s) => ({
        id: s.id,
        name: s.name,
        enabled: s.enabled,
        prefabId: s.prefabId,
        intervalMinutes: s.intervalMinutes,
        maxCount: s.maxCount,
        prefillOnStart: s.prefillOnStart,
        designatedSpawnPoints: s.designatedSpawnPoints ? [...s.designatedSpawnPoints] : [],
      })),
    };

    if (sections.includes("globalPhysics")) {
      delta.globalPhysics = {
        gravity: arena.gravity,
        collisionDamageScale: GameObject.globalWorldCollisionDamageScale ?? 1.0,
      };
    }

    if (sections.includes("arena")) {
      const tileGrid: number[][] = [];
      for (let r = 0; r < arena.rows; r++) {
        tileGrid.push([...arena.tileGrid[r]]);
      }
      delta.arena = {
        width: arena.width,
        height: arena.height,
        wallHeight: arena.wallHeight,
        presetId: arena.currentPresetId,
        tileGrid,
      };
    }

    const btn = container.querySelector("#btn-save-project-config") as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "💾 Saving...";
    }

    try {
      const resp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(errText || `Server responded with status ${resp.status}`);
      }

      const res = await resp.json();
      (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);

      dirtyState.globalPhysics = false;
      dirtyState.arena = false;
      dirtyState.spawners = false;
      panel.updateDirtyBadge();

      if (btn) {
        btn.textContent = "✓ Saved Arena & Spawners!";
        setTimeout(() => {
          if (btn) {
            btn.disabled = false;
            btn.textContent = "💾 Save Arena & Spawners";
          }
        }, 1500);
      }

      panel.showSaveToast(`💾 Saved Physics, Arena & Spawners to project! (v${(panel as any).currentConfigVersion})`);
    } catch (err: any) {
      console.error("Failed to save project config:", err);
      panel.showSaveToast(`❌ Failed to save: ${err.message || String(err)}`, true);
      alert("Failed to save project configuration:\n" + (err.message || String(err)));
      if (btn) {
        btn.disabled = false;
        btn.textContent = "💾 Save Arena & Spawners";
      }
    }
  }

  public static async saveSceneObjects(panel: DevPanel): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 DevTools save disabled in online mode", true);
      return;
    }

    const loop = (panel as any).getGameLoop?.();
    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;
    const container = (panel as any).container as HTMLElement;

    if (loop?.isSceneObjectSaveLocked || loop?.hasSceneSpawnedAnything || objects.some((o) => o.isRuntimeSpawned)) {
      panel.showSaveToast("🚫 Cannot save scene objects once Play has started. Click Reset first.", true);
      panel.updateSceneSaveButtonState?.();
      return;
    }

    const persistedObjects = objects.filter((o) => !o.isRuntimeSpawned);
    const btn = container.querySelector("#btn-save-scene-objects") as HTMLButtonElement | null;
    if (btn) {
      btn.disabled = true;
      btn.textContent = "💾 Saving...";
    }

    try {
      const delta: WorldConfigDelta = {
        clientVersion: (panel as any).currentConfigVersion,
        sections: ["objects"],
        objectsDelta: {
          replaceAll: persistedObjects.map(serializeGameObject),
        },
      };

      const resp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(errText || `Server responded with status ${resp.status}`);
      }

      const res = await resp.json();
      (panel as any).currentConfigVersion = res.version ?? ((panel as any).currentConfigVersion + 1);
      dirtyState.modifiedObjects.clear();
      dirtyState.deletedObjectIds.clear();
      panel.updateDirtyBadge();
      panel.updateSceneSaveButtonState?.();

      if (btn) {
        btn.textContent = "✓ Saved Objects!";
        setTimeout(() => {
          panel.updateSceneSaveButtonState?.();
        }, 1200);
      }

      panel.showSaveToast(
        `💾 Saved ${persistedObjects.length} scene object${persistedObjects.length === 1 ? "" : "s"} to Scene Config (v${(panel as any).currentConfigVersion})`
      );
    } catch (err: any) {
      console.error("Failed to save scene objects:", err);
      panel.showSaveToast(`❌ Failed to save scene objects: ${err?.message || String(err)}`, true);
      panel.updateSceneSaveButtonState?.();
    }
  }

  public static async resetGame(panel: DevPanel, autoPlay: boolean = false): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 Reset disabled in online mode", true);
      return;
    }

    const arena = (panel as any).arena;
    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;
    const getAllCharacters = (panel as any).getAllCharacters as (() => Character[]) | undefined;
    const character = (panel as any).character as Character | undefined;
    const getGameLoop = (panel as any).getGameLoop as (() => any) | undefined;
    const loop = getGameLoop ? getGameLoop() : null;

    if (loop) {
      loop.setPhysicsPaused(true);
    }

    let config: WorldConfig | null = null;
    try {
      const resp = await fetch("/api/dev/world-config", { cache: "no-store" });
      if (resp.ok) {
        config = await resp.json();
      }
    } catch (err) {
      console.warn("resetGame: could not fetch /api/dev/world-config, resetting with in-memory state:", err);
    }

    BulletManager.getInstance().clear();

    // Gather all active characters (players, baseCharacter, dummies)
    const charSet = new Set<Character>();
    if (getAllCharacters) {
      for (const c of getAllCharacters()) charSet.add(c);
    } else if (character) {
      charSet.add(character);
    }
    if (loop?.playerManager) {
      if (loop.playerManager.baseCharacter) charSet.add(loop.playerManager.baseCharacter);
      for (const d of loop.playerManager.dummyCharacters || []) charSet.add(d);
    }
    const allChars = Array.from(charSet);

    // Release any held or telekinetic targets before clearing objects
    for (const c of allChars) {
      if (c.heldObject) {
        c.heldObject.isHeld = false;
        c.heldObject.heldBy = null;
        c.heldObject = null;
      }
      if (c.telekineticTarget) {
        TelekinesisCapability.releaseTarget(c);
      }
      c.grappledTarget = null;
      c.grappledBy = null;
    }

    if (config?.arena) {
      arena.setStandardWallHeight(config.arena.wallHeight);
      if (config.arena.tileGrid && config.arena.tileGrid.length > 0) {
        arena.tileGrid = config.arena.tileGrid.map((row) => [...row]);
        arena.rebuildWalls();
      } else if (config.arena.presetId) {
        arena.loadWallPreset(config.arena.presetId, [...allChars, ...objects]);
      }
      panel.updateWallPresetUI();
    }

    if (config?.globalPhysics) {
      arena.gravity = config.globalPhysics.gravity;
      GameObject.globalWorldCollisionDamageScale = config.globalPhysics.collisionDamageScale;
      if (loop) {
        loop.worldCollisionDamageScale = config.globalPhysics.collisionDamageScale;
      }
    }

    if (config?.viewSettings) {
      window.dispatchEvent(new CustomEvent("pcg-apply-view-settings", { detail: config.viewSettings }));
    }

    if (config?.sightSettings !== undefined || config?.radarSettings !== undefined) {
      sightSettingsStore.loadFromWorldConfig(config.sightSettings ?? null, {
        replaceAll: true,
        legacyRadarFallback: config.radarSettings as any,
      });
      radarSettingsStore.loadFromWorldConfig(config.radarSettings ?? null, { replaceAll: true });
      RadarPanelSection.render(panel);
    }

    if (config?.prefabs && Array.isArray(config.prefabs)) {
      prefabManager.loadFromConfig(config.prefabs);
    }

    if (config?.spawners && Array.isArray(config.spawners)) {
      sceneSpawnerManager.loadFromConfig(config.spawners);
    }
    sceneSpawnerManager.resetTimers();

    // Clear and restore scene-saved objects
    if (config && Array.isArray(config.objects)) {
      (panel as any).onClearObjects();
      for (const ser of config.objects) {
        const obj = deserializeGameObject(ser);
        obj.isRuntimeSpawned = false;
        (panel as any).onSpawnObject(obj);
      }
    } else {
      // Fallback if config fetch failed: remove any runtime-spawned objects and zero velocities
      for (let i = objects.length - 1; i >= 0; i--) {
        if (objects[i].isRuntimeSpawned) {
          objects.splice(i, 1);
        } else {
          objects[i].velocity.x = 0;
          objects[i].velocity.y = 0;
          objects[i].verticalVelocity = 0;
        }
      }
    }

    // Reset all characters cleanly to starting state & spawn locations
    let playerSpawnIdx = 0;
    for (const c of allChars) {
      const preservedId = c.id;
      const preservedName = c.name;
      const preservedPlayerId = c.playerId;
      const preservedPlayerNumber = c.playerNumber;
      const preservedPlayerColor = c.playerColor;
      const preservedColor = c.color;
      const preservedRole = c.role;
      const preservedCtrlType = c.controllerType;
      const preservedPrefabId = c.prefabId;

      c.resetTransientControlState();
      c.isDying = false;
      (c as any).isAwaitingCharacterSelect = false;
      (c as any).isAwaitingRespawn = false;
      (c as any).isAwaitingInitialServerAdd = false;
      (c as any).awaitingServerSpawnConfirm = false;
      c.hasDiedAwaitingNewPickup = false;
      c.velocity = { x: 0, y: 0 };
      c.verticalVelocity = 0;
      c.isClimbing = false;
      c.standingWall = null;
      c.isInFlight = false;
      c.isAiming = false;
      c.isAimingTrajectory = false;
      c.isChargingThrow = false;
      c.throwChargeStartTime = null;
      c.throwChargeProgress = 0;
      c.activeTrajectory = null;
      c.isLaserAiming = false;
      c.isLaserFiring = false;
      c.isVomitAiming = false;
      (c as any).lastVomitTrajectory = null;
      c.knockbackUntilTime = 0;
      c.setSprinting(false);
      if (c.laserModule) {
        c.laserModule.isAiming = false;
        c.laserModule.isFiring = false;
        c.laserModule.actualPowerWatts = 0;
      }

      if (c.isDummy || c.role === "dummy") {
        c.position.x = QUARRY_DUMMY_SPAWN.x;
        c.position.y = QUARRY_DUMMY_SPAWN.y;
        c.position.z = 0;
        c.resetDynamicValues();
      } else {
        const targetPrefabId = preservedPrefabId || "prefab_player";
        const prefab = prefabManager.get(targetPrefabId);
        if (prefab && prefab.archetype instanceof Character) {
          EntityModuleLifecycle.syncAllModules(prefab.archetype, c);
          applyCharacterConfig(c, serializeCharacter(prefab.archetype));
        }
        c.id = preservedId;
        c.name = preservedName;
        c.playerId = preservedPlayerId;
        c.playerNumber = preservedPlayerNumber;
        c.playerColor = preservedPlayerColor;
        c.color = preservedColor;
        c.role = preservedRole;
        c.controllerType = preservedCtrlType;
        c.prefabId = targetPrefabId;

        const spawn = c.spawnPos
          ? { x: c.spawnPos.x, y: c.spawnPos.y, z: c.spawnPos.z ?? 0 }
          : HealthModule.RESPAWN_SPAWNS[playerSpawnIdx % HealthModule.RESPAWN_SPAWNS.length];
        playerSpawnIdx++;
        c.position.x = spawn.x;
        c.position.y = spawn.y;
        c.position.z = spawn.z ?? 0;
        c.resetDynamicValues();
      }
    }

    arena.syncEntitiesWithWalls([...allChars, ...objects]);

    if (loop) {
      loop.currentTick = 0;
      loop.accumulator = 0;
      loop.lastTime = performance.now();
      loop.deletedConsumableIds.clear();
      loop.historyBuffer = new StateHistoryBuffer(
        loop.historyBuffer.getCapacity(),
        loop.historyBuffer.maxRollbackTicks
      );
      loop.resetRuntimeSpawnedFlag();
      loop.setPhysicsPaused(!autoPlay);
    }

    if (config) {
      (panel as any).currentConfigVersion = config.version;
    }
    dirtyState.arena = false;
    dirtyState.globalPhysics = false;
    dirtyState.spawners = false;
    dirtyState.modifiedObjects.clear();
    dirtyState.deletedObjectIds.clear();

    panel.updateDirtyBadge();
    panel.updateSelectorOptions();
    panel.renderEntityModules();
    panel.renderScenePrefabs();
    panel.renderSceneSpawners();
    (panel as any).syncEntitySliders();
    panel.updateInspector();
    panel.updateSimulationControlsUI?.();
    panel.updateSceneSaveButtonState?.();

    panel.showSaveToast(autoPlay ? "🔁 Game restarted & running" : "↺ Game reset to saved scene (Stopped)");
  }

  public static async persistViewSettingsDelta(
    panel: DevPanel | null | undefined,
    viewSettings: SerializedViewSettingsConfig
  ): Promise<{ ok: boolean; error?: string }> {
    const delta: WorldConfigDelta = {
      clientVersion: panel ? ((panel as any).currentConfigVersion ?? 1) : 1,
      sections: ["viewSettings"],
      viewSettings,
    };
    try {
      const resp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });
      if (!resp.ok) {
        let msg = `Server returned ${resp.status}`;
        try {
          const errBody = await resp.json();
          if (errBody?.error) msg = errBody.error;
        } catch {}
        return { ok: false, error: msg };
      }
      const res = await resp.json();
      if (panel) {
        if (res.version) {
          (panel as any).currentConfigVersion = res.version;
        }
        panel.showSaveToast?.("💾 View Settings saved to worldConfig.json (ready to Push Data)");
        (panel as any).pollGitStatus?.();
      }
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  public static async persistGamepadStickLerpDelta(
    panel: DevPanel | null | undefined,
    gamepadStickLerp: GamepadStickLerpSettings
  ): Promise<{ ok: boolean; error?: string }> {
    const normalized = setGlobalGamepadStickLerp(gamepadStickLerp, { saveToLocalStorage: true });
    if ((panel as any)?.isOnlineLocked) {
      return { ok: true };
    }
    const delta: WorldConfigDelta = {
      clientVersion: panel ? ((panel as any).currentConfigVersion ?? 1) : 1,
      sections: ["gamepadStickLerp"],
      gamepadStickLerp: normalized,
    };
    try {
      const resp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });
      if (!resp.ok) {
        let msg = `Server returned ${resp.status}`;
        try {
          const errBody = await resp.json();
          if (errBody?.error) msg = errBody.error;
        } catch {}
        return { ok: false, error: msg };
      }
      const res = await resp.json();
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(GAMEPAD_STICK_LERP_WORLD_SIG_KEY, JSON.stringify(normalized));
        }
      } catch {}
      if (panel) {
        if (res.version) {
          (panel as any).currentConfigVersion = res.version;
        }
        panel.showSaveToast?.("💾 Global Stick Smoothing saved to worldConfig.json");
        (panel as any).pollGitStatus?.();
      }
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  public static async saveMusicMixerToProject(
    panel: DevPanel
  ): Promise<{ ok: boolean; error?: string; uploaded?: number }> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 Music Mixer save disabled in online mode", true);
      return { ok: false, error: "Disabled in online mode" };
    }

    const tracks = musicMixer.getTracks();
    if (tracks.some((t) => t.status === "loading")) {
      panel.showSaveToast("⏳ Wait for audio files to finish decoding before saving", true);
      return { ok: false, error: "Tracks are still decoding" };
    }

    try {
      const unsaved = musicMixer.getUnsavedUploadTracks();
      let uploaded = 0;

      for (const item of unsaved) {
        const qs = new URLSearchParams({
          trackId: item.id,
          fileName: item.fileName,
        });
        const uploadResp = await fetch(`/api/dev/music/upload?${qs.toString()}`, {
          method: "POST",
          headers: { "Content-Type": item.mimeType || "application/octet-stream" },
          body: item.blob,
        });
        if (!uploadResp.ok) {
          let errMsg = `Upload failed (${uploadResp.status})`;
          try {
            const errJson = await uploadResp.json();
            if (errJson?.error) errMsg = errJson.error;
          } catch {}
          throw new Error(`${item.fileName}: ${errMsg}`);
        }
        const uploadRes = await uploadResp.json();
        musicMixer.setTrackPersistedUrl(item.id, uploadRes.url);
        uploaded++;
      }

      const mixerConfig = musicMixer.serializeForWorldConfig();
      const delta: WorldConfigDelta = {
        clientVersion: (panel as any).currentConfigVersion ?? 1,
        sections: ["musicMixer"],
        musicMixer: mixerConfig,
      };

      const saveResp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });
      if (!saveResp.ok) {
        let errMsg = `Save failed (${saveResp.status})`;
        try {
          const errJson = await saveResp.json();
          if (errJson?.error) errMsg = errJson.error;
        } catch {}
        throw new Error(errMsg);
      }

      const res = await saveResp.json();
      if (res.version !== undefined) {
        (panel as any).currentConfigVersion = res.version;
      }
      musicMixer.markSavedToProject();
      (panel as any).pollGitStatus?.();
      panel.showSaveToast("💾 Music Mixer saved to project! Ready to Push Data in app header.");
      return { ok: true, uploaded };
    } catch (err: any) {
      const msg = err?.message || String(err);
      panel.showSaveToast(`❌ Failed to save Music Mixer: ${msg}`, true);
      return { ok: false, error: msg };
    }
  }

  public static async saveRadarSettingsToProject(
    panel: DevPanel
  ): Promise<{ ok: boolean; error?: string }> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 Compass & Minimap save disabled in online mode", true);
      return { ok: false, error: "Disabled in online mode" };
    }

    const delta: WorldConfigDelta = {
      clientVersion: (panel as any).currentConfigVersion ?? 1,
      sections: ["sightSettings", "radarSettings"],
      sightSettings: sightSettingsStore.serializeForWorldConfig(),
      radarSettings: radarSettingsStore.serializeForWorldConfig(),
    };

    try {
      const saveResp = await fetch("/api/dev/save-config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(delta),
      });
      if (!saveResp.ok) {
        let errMsg = `Save failed (${saveResp.status})`;
        try {
          const errJson = await saveResp.json();
          if (errJson?.error) errMsg = errJson.error;
        } catch {}
        throw new Error(errMsg);
      }

      const res = await saveResp.json();
      if (res.version !== undefined) {
        (panel as any).currentConfigVersion = res.version;
      }
      sightSettingsStore.markSavedToProject();
      radarSettingsStore.markSavedToProject();
      (panel as any).pollGitStatus?.();
      panel.showSaveToast("💾 Sight, Compass & Minimap saved to project! Ready to Push Data in app header.");
      return { ok: true };
    } catch (err: any) {
      const msg = err?.message || String(err);
      panel.showSaveToast(`❌ Failed to save Compass & Minimap: ${msg}`, true);
      return { ok: false, error: msg };
    }
  }

  public static async pushDataToGit(panel: DevPanel): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 Git operations disabled in online mode", true);
      return;
    }

    try {
      panel.showSaveToast("⏳ Pushing data changes to GitHub...");
      const resp = await fetch("/api/dev/git-push-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(errText || `Server responded with status ${resp.status}`);
      }

      const res = await resp.json();
      panel.showSaveToast(`✅ Data pushed to GitHub! (${res.commitSha || "synced"})`);
    } catch (err: any) {
      console.error("Failed to push data to git:", err);
      panel.showSaveToast(`❌ Failed to push: ${err.message || String(err)}`, true);
      alert("Failed to push data to GitHub:\n" + (err.message || String(err)));
    }
  }

  public static async discardSavedData(panel: DevPanel): Promise<void> {
    if ((panel as any).isOnlineLocked) {
      panel.showSaveToast("🔒 Git operations disabled in online mode", true);
      return;
    }

    const confirmed = window.confirm(
      "Discard all saved, unpushed data in worldConfig.json and revert to the last pushed version?\n\nThis cannot be undone."
    );
    if (!confirmed) return;

    try {
      panel.showSaveToast("⏳ Discarding saved unpushed data...");
      const resp = await fetch("/api/dev/git-discard-data", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(errText || `Server responded with status ${resp.status}`);
      }

      const res = await resp.json();
      if (res.version !== undefined) {
        (panel as any).currentConfigVersion = res.version;
      }
      await DevConfigPersistence.reloadFromDisk(panel);
      panel.showSaveToast("🗑️ Discarded saved unpushed data & reloaded!");
    } catch (err: any) {
      console.error("Failed to discard saved data:", err);
      panel.showSaveToast(`❌ Failed to discard: ${err.message || String(err)}`, true);
      alert("Failed to discard saved unpushed data:\n" + (err.message || String(err)));
    }
  }

  public static async reloadFromDisk(panel: DevPanel): Promise<void> {
    const container = (panel as any).container as HTMLElement;
    const arena = (panel as any).arena;
    const objects = (panel as any).objects as GameObject[];
    const dirtyState = (panel as any).dirtyState;
    const getAllCharacters = (panel as any).getAllCharacters as (() => Character[]) | undefined;
    const character = (panel as any).character as Character | undefined;
    const getGameLoop = (panel as any).getGameLoop as (() => any) | undefined;

    try {
      const resp = await fetch("/api/dev/world-config");
      if (!resp.ok) {
        throw new Error(`Failed to fetch world-config: ${resp.status}`);
      }
      const config: WorldConfig = await resp.json();

      if (config.arena) {
        arena.setStandardWallHeight(config.arena.wallHeight);
        if (config.arena.tileGrid && config.arena.tileGrid.length > 0) {
          arena.tileGrid = config.arena.tileGrid.map((row) => [...row]);
          arena.rebuildWalls();
        } else if (config.arena.presetId) {
          const chars = getAllCharacters ? getAllCharacters() : (character ? [character] : []);
          arena.loadWallPreset(config.arena.presetId, [...chars, ...objects]);
        }
        const chars = getAllCharacters ? getAllCharacters() : (character ? [character] : []);
        arena.syncEntitiesWithWalls([...chars, ...objects]);
        panel.updateWallPresetUI();
      }

      if (config.globalPhysics) {
        arena.gravity = config.globalPhysics.gravity;
        GameObject.globalWorldCollisionDamageScale = config.globalPhysics.collisionDamageScale;
        const loop = getGameLoop ? getGameLoop() : null;
        if (loop) {
          loop.worldCollisionDamageScale = config.globalPhysics.collisionDamageScale;
        }
      }

      if (config.viewSettings) {
        window.dispatchEvent(new CustomEvent("pcg-apply-view-settings", { detail: config.viewSettings }));
      }
      if (config.gamepadStickLerp) {
        setGlobalGamepadStickLerp(config.gamepadStickLerp, {
          saveToLocalStorage: true,
          worldSig: JSON.stringify(config.gamepadStickLerp),
        });
      }

      await musicMixer.loadFromWorldConfig(config.musicMixer ?? null, { replaceAll: true });
      panel.renderMusicMixerSection();

      sightSettingsStore.loadFromWorldConfig(config.sightSettings ?? null, {
        replaceAll: true,
        legacyRadarFallback: config.radarSettings as any,
      });
      radarSettingsStore.loadFromWorldConfig(config.radarSettings ?? null, { replaceAll: true });
      RadarPanelSection.render(panel);

      if (Array.isArray(config.objects)) {
        (panel as any).onClearObjects();
        for (const ser of config.objects) {
          const obj = deserializeGameObject(ser);
          obj.isRuntimeSpawned = false;
          (panel as any).onSpawnObject(obj);
        }
      }

      if (config.prefabs && Array.isArray(config.prefabs)) {
        prefabManager.loadFromConfig(config.prefabs);
        const chars = getAllCharacters ? getAllCharacters() : (character ? [character] : []);
        for (const char of chars) {
          const targetPrefabId = char.prefabId || "prefab_player";
          const prefab = prefabManager.get(targetPrefabId);
          if (prefab && prefab.archetype instanceof Character) {
            EntityModuleLifecycle.syncAllModules(prefab.archetype, char);
            applyCharacterConfig(char, serializeCharacter(prefab.archetype));
          }
        }
        panel.renderScenePrefabs();
        bumpControlSchemaRevision();
      }

      if (config.spawners && Array.isArray(config.spawners)) {
        sceneSpawnerManager.loadFromConfig(config.spawners);
        sceneSpawnerManager.resetTimers();
        panel.renderSceneSpawners();
      }

      BulletManager.getInstance().clear();
      const loop = getGameLoop ? getGameLoop() : null;
      if (loop) {
        loop.currentTick = 0;
        loop.setPhysicsPaused?.(true);
        loop.resetRuntimeSpawnedFlag?.();
      }

      (panel as any).currentConfigVersion = config.version;
      dirtyState.arena = false;
      dirtyState.globalPhysics = false;
      dirtyState.spawners = false;
      dirtyState.modifiedObjects.clear();
      dirtyState.deletedObjectIds.clear();

      panel.updateDirtyBadge();
      panel.updateSelectorOptions();
      panel.renderEntityModules();
      (panel as any).syncEntitySliders();
      panel.updateInspector();
      panel.updateSimulationControlsUI?.();
      panel.updateSceneSaveButtonState?.();

      const popover = container.querySelector("#save-options-popover") as HTMLElement | null;
      if (popover) popover.style.display = "none";
    } catch (err: any) {
      console.error("Failed to reload config from disk:", err);
      alert("Failed to reload from disk:\n" + (err.message || String(err)));
    }
  }
}

