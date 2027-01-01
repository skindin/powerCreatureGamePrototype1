import { Character } from "../../character/Character.js";
import type { Prefab } from "../../engine/prefab/Prefab.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";
import {
  getControlSchemaRevision,
  type ControlBlock,
  type ControlSchema,
  type CursorControlBlock,
} from "./ControlSchemaTypes.js";
import {
  DefaultControlSchema,
  DefaultControlBlocks,
  DefaultGamepadControlBlocks,
} from "./presets/DefaultControlSchemas.js";
import { TouchWidgetInheritance } from "./TouchWidgetInheritance.js";

export type BlockDeviceChannel = "keyboardMouse" | "gamepad" | "touch";

export const LOCAL_BLOCK_META_KEYS = new Set<string>([
  "id",
  "type",
  "name",
  "enabled",
  "inheritFromPrefabId",
  "overriddenFields",
]);

export const INHERITED_STUB_KEYS = new Set<string>([
  "id",
  "type",
  "name",
  "enabled",
  "inheritFromPrefabId",
]);

export interface InheritanceCandidate {
  prefabId: string;
  prefabName: string;
  label: string;
  hasMatchingBlock: boolean;
  wouldCycle: boolean;
}

export interface InheritanceStatus {
  isInheriting: boolean;
  parentPrefabId?: string;
  parentLabel?: string;
  parentMissing: boolean;
  overriddenFields: string[];
}

/**
 * Resolves live cross-schema control module inheritance and tracks per-field local overrides.
 */
export class ControlBlockInheritance {
  /** Normalizes legacy "locomotion" block type to "walkSprint". */
  public static normalizeBlockType(type: string): string {
    return type === "locomotion" ? "walkSprint" : type;
  }

  private static getPrefabSchema(prefab: Prefab): ControlSchema | undefined {
    return prefab.controlSchema || (prefab.archetype instanceof Character ? prefab.archetype.controlSchema : undefined);
  }

  private static isCharacterPrefab(prefab: Prefab): boolean {
    return (
      prefab.archetype instanceof Character ||
      Boolean((prefab.archetype as any)?.isCharacter) ||
      Boolean(prefab.controlSchema)
    );
  }

  /** Builds a human-readable label combining creature prefab name and schema name. */
  public static formatSchemaDisplayName(prefab: Prefab): string {
    const schemaName = this.getPrefabSchema(prefab)?.name || "";
    if (!schemaName || schemaName === "Default (Action Context)") {
      return `${prefab.name} · Default`;
    }
    if (schemaName.toLowerCase().startsWith(prefab.name.toLowerCase())) {
      return schemaName;
    }
    return `${prefab.name} · ${schemaName}`;
  }

  /** Returns the control blocks list on `prefab` for the specified device channel. */
  public static getPrefabBlocksForDevice(prefab: Prefab, device: BlockDeviceChannel): ControlBlock[] {
    const schema = this.getPrefabSchema(prefab);
    if (device === "gamepad") {
      return schema?.gamepad?.blocks ?? (DefaultGamepadControlBlocks as ControlBlock[]);
    }
    if (device === "touch") {
      return schema?.touch?.blocks ?? [];
    }
    return schema?.keyboardMouse?.blocks ?? (DefaultControlBlocks as ControlBlock[]);
  }

  /** Finds the first control block matching the normalized type. */
  public static findMatchingBlock(blocks: ControlBlock[] | undefined, blockType: string): ControlBlock | undefined {
    if (!blocks) return undefined;
    const norm = this.normalizeBlockType(blockType);
    return blocks.find((b) => b && this.normalizeBlockType(b.type) === norm);
  }

  /** Detects whether inheriting from `candidateParentPrefabId` would introduce a reference cycle. */
  public static wouldCreateCycle(
    ownerPrefabId: string | undefined,
    candidateParentPrefabId: string,
    blockType: string,
    device: BlockDeviceChannel
  ): boolean {
    if (ownerPrefabId && ownerPrefabId === candidateParentPrefabId) {
      return true;
    }
    const seen = new Set<string>();
    if (ownerPrefabId) {
      seen.add(ownerPrefabId);
    }
    let currentId: string | null | undefined = candidateParentPrefabId;
    while (currentId) {
      if (seen.has(currentId)) {
        return true;
      }
      seen.add(currentId);
      const prefab = prefabManager.get(currentId);
      if (!prefab) {
        return false;
      }
      const match = this.findMatchingBlock(this.getPrefabBlocksForDevice(prefab, device), blockType);
      currentId = match?.inheritFromPrefabId;
    }
    return false;
  }

  /** Resolves a single control block against its inheritance chain and local `overriddenFields`. */
  public static resolveBlock<T extends ControlBlock>(
    rawBlock: T,
    device: BlockDeviceChannel,
    ownerPrefabId?: string,
    deepClone = false,
    visited?: Set<string>
  ): T {
    const cloneVal = <V>(val: V): V =>
      val === undefined ? val : (JSON.parse(JSON.stringify(val)) as V);

    if (!rawBlock.inheritFromPrefabId) {
      return deepClone ? cloneVal(rawBlock) : rawBlock;
    }

    const seen = visited ? new Set(visited) : new Set<string>();
    if (ownerPrefabId) {
      seen.add(ownerPrefabId);
    }
    if (seen.has(rawBlock.inheritFromPrefabId)) {
      return deepClone ? cloneVal(rawBlock) : rawBlock;
    }
    seen.add(rawBlock.inheritFromPrefabId);

    const parentPrefab = prefabManager.get(rawBlock.inheritFromPrefabId);
    if (!parentPrefab) {
      return deepClone ? cloneVal(rawBlock) : rawBlock;
    }
    const parentBlock = this.findMatchingBlock(this.getPrefabBlocksForDevice(parentPrefab, device), rawBlock.type);
    if (!parentBlock) {
      return deepClone ? cloneVal(rawBlock) : rawBlock;
    }

    const resolvedParent = this.resolveBlock(parentBlock, device, parentPrefab.id, false, seen);
    const merged: Record<string, any> = {};

    for (const [k, v] of Object.entries(resolvedParent as Record<string, any>)) {
      if (!LOCAL_BLOCK_META_KEYS.has(k)) {
        merged[k] = v;
      }
    }

    merged.id = rawBlock.id;
    merged.type = rawBlock.type;
    if (rawBlock.name !== undefined) merged.name = rawBlock.name;
    merged.enabled = rawBlock.enabled;
    merged.inheritFromPrefabId = rawBlock.inheritFromPrefabId;
    if (rawBlock.overriddenFields !== undefined) {
      merged.overriddenFields = rawBlock.overriddenFields;
    }

    for (const key of rawBlock.overriddenFields ?? []) {
      if (!LOCAL_BLOCK_META_KEYS.has(key) && key in rawBlock) {
        merged[key] = (rawBlock as Record<string, any>)[key];
      }
    }

    return (deepClone ? cloneVal(merged) : merged) as T;
  }

  /**
   * Resolves the effective CursorControlBlock that owns presets referenced by `sourceBlock` (read-only).
   * When `sourceBlock` inherits from another prefab, walks the inheritance chain to its root prefab
   * and resolves that prefab's cursor block (including any inheritance on that cursor block) so
   * inherited ability blocks always resolve preset IDs against their inherited module's own presets
   * rather than shadowed local cursor presets.
   */
  public static resolvePresetCursorBlockForBlock(
    sourceBlock: ControlBlock | undefined,
    localCursorBlock: CursorControlBlock | undefined,
    device: BlockDeviceChannel,
    ownerPrefabId?: string
  ): CursorControlBlock | undefined {
    if (sourceBlock?.inheritFromPrefabId) {
      const visited = new Set<string>();
      if (ownerPrefabId) visited.add(ownerPrefabId);

      let nextParentId: string | null | undefined = sourceBlock.inheritFromPrefabId;
      let rootPrefab: Prefab | undefined;
      while (nextParentId && !visited.has(nextParentId)) {
        visited.add(nextParentId);
        const parentPrefab = prefabManager.get(nextParentId);
        if (!parentPrefab) break;
        rootPrefab = parentPrefab;
        const match = this.findMatchingBlock(this.getPrefabBlocksForDevice(parentPrefab, device), sourceBlock.type);
        nextParentId = match?.inheritFromPrefabId;
      }

      if (rootPrefab) {
        const parentBlocks = this.getPrefabBlocksForDevice(rootPrefab, device);
        const parentCursorRaw = this.findMatchingBlock(parentBlocks, "cursor") as CursorControlBlock | undefined;
        if (parentCursorRaw) {
          return this.resolveBlock(parentCursorRaw, device, rootPrefab.id, false);
        }
      }
    }
    return localCursorBlock;
  }

  private static resolveBlocksCache = new WeakMap<
    ControlBlock[],
    Map<string, { rev: number; result: ControlBlock[] }>
  >();

  /** Resolves all blocks for runtime evaluation, returning the original array directly when none inherit. */
  public static resolveBlocks(
    rawBlocks: ControlBlock[],
    device: BlockDeviceChannel,
    ownerPrefabId?: string
  ): ControlBlock[] {
    if (!rawBlocks.some((b) => Boolean(b.inheritFromPrefabId))) {
      return rawBlocks;
    }
    const rev = getControlSchemaRevision();
    const cacheKey = `${device}|${ownerPrefabId ?? ""}`;
    let perArray = this.resolveBlocksCache.get(rawBlocks);
    if (!perArray) {
      perArray = new Map();
      this.resolveBlocksCache.set(rawBlocks, perArray);
    } else {
      const cached = perArray.get(cacheKey);
      if (cached && cached.rev === rev) {
        return cached.result;
      }
    }
    const result = rawBlocks.map((b) => this.resolveBlock(b, device, ownerPrefabId, false));
    perArray.set(cacheKey, { rev, result });
    return result;
  }

  /** Materializes resolved settings onto `rawBlock` and clears inheritance metadata so it becomes independent. */
  public static detachInheritance(
    rawBlock: ControlBlock,
    device: BlockDeviceChannel,
    ownerPrefabId?: string
  ): void {
    const resolved = this.resolveBlock(rawBlock, device, ownerPrefabId, true) as Record<string, any>;
    const rawRec = rawBlock as Record<string, any>;
    for (const key of Object.keys(rawRec)) {
      if (!LOCAL_BLOCK_META_KEYS.has(key)) {
        delete rawRec[key];
      }
    }
    for (const [key, val] of Object.entries(resolved)) {
      if (!LOCAL_BLOCK_META_KEYS.has(key)) {
        rawRec[key] = val;
      }
    }
    delete rawRec.inheritFromPrefabId;
    delete rawRec.overriddenFields;
  }

  /** Lists all other character prefabs as selectable inheritance sources for a block type and device. */
  public static getInheritanceCandidates(
    blockType: string,
    device: BlockDeviceChannel,
    ownerPrefabId?: string
  ): InheritanceCandidate[] {
    const candidates: InheritanceCandidate[] = [];
    for (const p of prefabManager.getAll()) {
      if (!this.isCharacterPrefab(p) || p.id === ownerPrefabId) {
        continue;
      }
      const match = this.findMatchingBlock(this.getPrefabBlocksForDevice(p, device), blockType);
      const hasMatchingBlock = Boolean(match);
      const wouldCycle = hasMatchingBlock
        ? this.wouldCreateCycle(ownerPrefabId, p.id, blockType, device)
        : false;
      candidates.push({
        prefabId: p.id,
        prefabName: p.name,
        label: this.formatSchemaDisplayName(p),
        hasMatchingBlock,
        wouldCycle,
      });
    }

    candidates.sort((a, b) => {
      const aOk = a.hasMatchingBlock && !a.wouldCycle ? 0 : 1;
      const bOk = b.hasMatchingBlock && !b.wouldCycle ? 0 : 1;
      if (aOk !== bOk) return aOk - bOk;
      return a.prefabName.localeCompare(b.prefabName);
    });
    return candidates;
  }

  /** Returns other character prefabs whose matching block currently inherits directly from `ownerPrefabId`. */
  public static getDependentPrefabs(
    ownerPrefabId: string | undefined,
    blockType: string,
    device: BlockDeviceChannel
  ): Array<{ prefabId: string; prefabName: string }> {
    if (!ownerPrefabId) return [];
    const deps: Array<{ prefabId: string; prefabName: string }> = [];
    for (const p of prefabManager.getAll()) {
      if (!this.isCharacterPrefab(p) || p.id === ownerPrefabId) {
        continue;
      }
      const match = this.findMatchingBlock(this.getPrefabBlocksForDevice(p, device), blockType);
      if (match && match.inheritFromPrefabId === ownerPrefabId) {
        deps.push({ prefabId: p.id, prefabName: p.name });
      }
    }
    deps.sort((a, b) => a.prefabName.localeCompare(b.prefabName));
    return deps;
  }

  /** Computes UI display status for a raw block's inheritance configuration. */
  public static getInheritanceStatus(
    rawBlock: ControlBlock,
    device: BlockDeviceChannel,
    ownerPrefabId?: string
  ): InheritanceStatus {
    const parentPrefabId = rawBlock.inheritFromPrefabId ?? undefined;
    if (!parentPrefabId) {
      return {
        isInheriting: false,
        parentMissing: false,
        overriddenFields: [],
      };
    }
    const parentPrefab = prefabManager.get(parentPrefabId);
    const parentMatch = parentPrefab
      ? this.findMatchingBlock(this.getPrefabBlocksForDevice(parentPrefab, device), rawBlock.type)
      : undefined;
    const cycle = this.wouldCreateCycle(ownerPrefabId, parentPrefabId, rawBlock.type, device);
    const parentMissing = !parentPrefab || !parentMatch || cycle;
    return {
      isInheriting: true,
      parentPrefabId,
      parentLabel: parentPrefab ? this.formatSchemaDisplayName(parentPrefab) : parentPrefabId,
      parentMissing,
      overriddenFields: [...(rawBlock.overriddenFields ?? [])],
    };
  }

  /** Returns mutable control blocks for `prefab` on `device`, initializing cloned defaults if absent. */
  public static ensureMutablePrefabBlocksForDevice(
    prefab: Prefab,
    device: BlockDeviceChannel
  ): ControlBlock[] {
    if (!prefab.controlSchema) {
      const baseSchema =
        prefab.archetype instanceof Character && prefab.archetype.controlSchema
          ? prefab.archetype.controlSchema
          : DefaultControlSchema;
      prefab.controlSchema = JSON.parse(JSON.stringify(baseSchema));
    }
    const channel = prefab.controlSchema![device];
    if (!channel.blocks) {
      channel.blocks = device === "touch"
        ? []
        : JSON.parse(
            JSON.stringify(device === "gamepad" ? DefaultGamepadControlBlocks : DefaultControlBlocks)
          );
    }
    if (prefab.archetype instanceof Character) {
      prefab.archetype.controlSchema = prefab.controlSchema;
    }
    return channel.blocks!;
  }

  /**
   * Walks the inheritance chain upward from `rawBlock` to find the root parent prefab and matching block
   * so edits on an inheriting module propagate directly to the shared parent module.
   */
  public static resolveParentWriteTarget(
    rawBlock: ControlBlock,
    device: BlockDeviceChannel,
    ownerPrefabId?: string
  ): { rootPrefab: Prefab; rootBlock: ControlBlock; chainPrefabs: Prefab[]; chainBlocks: ControlBlock[] } | null {
    if (!rawBlock.inheritFromPrefabId) return null;

    const visited = new Set<string>();
    if (ownerPrefabId) {
      visited.add(ownerPrefabId);
    }

    let nextParentId: string | null | undefined = rawBlock.inheritFromPrefabId;
    let rootPrefab: Prefab | null = null;
    let rootBlock: ControlBlock | null = null;
    const chainPrefabs: Prefab[] = [];
    const chainBlocks: ControlBlock[] = [];

    while (nextParentId && !visited.has(nextParentId)) {
      visited.add(nextParentId);
      const parentPrefab = prefabManager.get(nextParentId);
      if (!parentPrefab) break;

      const blocks = this.ensureMutablePrefabBlocksForDevice(parentPrefab, device);
      const parentBlock = this.findMatchingBlock(blocks, rawBlock.type);
      if (!parentBlock) break;

      rootPrefab = parentPrefab;
      rootBlock = parentBlock;
      chainPrefabs.push(parentPrefab);
      chainBlocks.push(parentBlock);

      nextParentId = parentBlock.inheritFromPrefabId;
    }

    if (!rootPrefab || !rootBlock) {
      return null;
    }
    return { rootPrefab, rootBlock, chainPrefabs, chainBlocks };
  }

  /** Collects all parent/ancestor prefab IDs transitively referenced by blocks in `schema`. */
  public static collectReferencedParentPrefabIds(schema: ControlSchema): string[] {
    const referenced = new Set<string>();
    const collectFromBlocks = (blocks: ControlBlock[] | undefined, device: BlockDeviceChannel) => {
      if (!Array.isArray(blocks)) return;
      for (const blk of blocks) {
        if (!blk?.inheritFromPrefabId) continue;
        const seen = new Set<string>();
        let curId: string | null | undefined = blk.inheritFromPrefabId;
        while (curId && !seen.has(curId)) {
          seen.add(curId);
          referenced.add(curId);
          const parentPrefab = prefabManager.get(curId);
          if (!parentPrefab) break;
          const match = this.findMatchingBlock(this.getPrefabBlocksForDevice(parentPrefab, device), blk.type);
          curId = match?.inheritFromPrefabId;
        }
      }
    };
    collectFromBlocks(schema.keyboardMouse?.blocks, "keyboardMouse");
    collectFromBlocks(schema.gamepad?.blocks, "gamepad");
    collectFromBlocks(schema.touch?.blocks, "touch");
    for (const pid of TouchWidgetInheritance.collectReferencedParentPrefabIds(schema)) {
      referenced.add(pid);
    }
    return [...referenced];
  }

  /** Removes all inherited value copies and empty override metadata from an inheriting block. */
  public static stripToInheritanceStub(rawBlock: ControlBlock): void {
    if (!rawBlock.inheritFromPrefabId) return;
    const rawRec = rawBlock as Record<string, any>;
    for (const key of Object.keys(rawRec)) {
      if (!INHERITED_STUB_KEYS.has(key)) {
        delete rawRec[key];
      }
    }
  }

  /**
   * Flushes any local overrides/values on inheriting blocks in `schema` directly onto their root
   * parent blocks, syncs parent archetypes, and strips every inheriting block down to its minimal
   * inheritance stub (`id`, `type`, `name`, `enabled`, `inheritFromPrefabId`).
   */
  public static flushAndStripInheritedBlocks(
    schema: ControlSchema,
    ownerPrefabId?: string
  ): string[] {
    const affectedParentIds = new Set<string>();
    for (const device of ["keyboardMouse", "gamepad", "touch"] as const) {
      const blocks = schema[device]?.blocks;
      if (!Array.isArray(blocks)) continue;
      for (const blk of blocks) {
        if (!blk?.inheritFromPrefabId) continue;
        const target = this.resolveParentWriteTarget(blk, device, ownerPrefabId);
        if (!target) continue;

        const rootRec = target.rootBlock as Record<string, any>;
        const flushOverridesFromBlock = (srcBlk: ControlBlock): void => {
          const srcRec = srcBlk as Record<string, any>;
          for (const key of srcBlk.overriddenFields ?? []) {
            if (!LOCAL_BLOCK_META_KEYS.has(key) && key in srcRec) {
              const val = srcRec[key];
              rootRec[key] = val === undefined ? undefined : JSON.parse(JSON.stringify(val));
            }
          }
        };

        for (const chainBlk of [...target.chainBlocks].reverse()) {
          if (chainBlk === target.rootBlock) continue;
          flushOverridesFromBlock(chainBlk);
          this.stripToInheritanceStub(chainBlk);
        }
        flushOverridesFromBlock(blk);

        if (target.rootPrefab.archetype instanceof Character && target.rootPrefab.controlSchema) {
          (target.rootPrefab.archetype as Character).controlSchema = JSON.parse(
            JSON.stringify(target.rootPrefab.controlSchema)
          );
        }

        this.stripToInheritanceStub(blk);
        affectedParentIds.add(target.rootPrefab.id);
        for (const p of target.chainPrefabs) {
          affectedParentIds.add(p.id);
        }
      }
    }
    for (const pid of TouchWidgetInheritance.flushAndStripInheritedWidgets(schema, ownerPrefabId)) {
      affectedParentIds.add(pid);
    }
    return [...affectedParentIds];
  }

  /**
   * Wraps an inheriting block in a Proxy over a deep-cloned resolved snapshot so any top-level or nested
   * field mutation writes directly to the root shared parent module (clearing shadowed local overrides).
   */
  public static createOverrideTrackingProxy<T extends ControlBlock>(
    rawBlock: T,
    device: BlockDeviceChannel,
    ownerPrefabId?: string,
    onParentMutated?: (rootPrefabId: string, affectedPrefabIds: string[]) => void
  ): T {
    if (!rawBlock.inheritFromPrefabId) {
      return rawBlock;
    }

    const resolved = this.resolveBlock(rawBlock, device, ownerPrefabId, true) as Record<string, any>;
    const rawRec = rawBlock as Record<string, any>;

    const clearFieldOverrideOnBlock = (blk: ControlBlock, topKey: string): void => {
      const blkRec = blk as Record<string, any>;
      delete blkRec[topKey];
      if (Array.isArray(blk.overriddenFields)) {
        blk.overriddenFields = blk.overriddenFields.filter((f) => f !== topKey);
        if (blk.overriddenFields.length === 0) {
          delete blk.overriddenFields;
        }
      }
    };

    const commitFieldMutation = (topKey: string, isDelete: boolean): void => {
      if (LOCAL_BLOCK_META_KEYS.has(topKey)) return;

      const parentTarget = this.resolveParentWriteTarget(rawBlock, device, ownerPrefabId);
      if (parentTarget) {
        const rootRec = parentTarget.rootBlock as Record<string, any>;
        if (isDelete) {
          delete rootRec[topKey];
        } else {
          const val = resolved[topKey];
          rootRec[topKey] = val === undefined ? undefined : JSON.parse(JSON.stringify(val));
        }

        if (parentTarget.rootPrefab.archetype instanceof Character && parentTarget.rootPrefab.controlSchema) {
          (parentTarget.rootPrefab.archetype as Character).controlSchema = JSON.parse(
            JSON.stringify(parentTarget.rootPrefab.controlSchema)
          );
        }

        clearFieldOverrideOnBlock(rawBlock, topKey);
        for (const blk of parentTarget.chainBlocks) {
          if (blk !== parentTarget.rootBlock) {
            clearFieldOverrideOnBlock(blk, topKey);
          }
        }

        onParentMutated?.(
          parentTarget.rootPrefab.id,
          parentTarget.chainPrefabs.map((p) => p.id)
        );
        return;
      }

      // Fallback if parent schema/block is missing: mutate locally
      if (isDelete) {
        delete rawRec[topKey];
      } else {
        const val = resolved[topKey];
        rawRec[topKey] = val === undefined ? undefined : JSON.parse(JSON.stringify(val));
      }
      if (!Array.isArray(rawBlock.overriddenFields)) {
        rawBlock.overriddenFields = [];
      }
      if (!rawBlock.overriddenFields.includes(topKey)) {
        rawBlock.overriddenFields.push(topKey);
      }
    };

    const isPlainObjOrArray = (val: unknown): val is Record<string, any> => {
      if (!val || typeof val !== "object") return false;
      if (Array.isArray(val)) return true;
      const proto = Object.getPrototypeOf(val);
      return proto === Object.prototype || proto === null;
    };

    const wrapNested = (obj: Record<string, any>, topKey: string): any => {
      return new Proxy(obj, {
        get(target, prop, receiver) {
          const v = Reflect.get(target, prop, receiver);
          if (typeof prop === "symbol" || !isPlainObjOrArray(v)) {
            return v;
          }
          return wrapNested(v, topKey);
        },
        set(target, prop, value, receiver) {
          const ok = Reflect.set(target, prop, value, receiver);
          commitFieldMutation(topKey, false);
          return ok;
        },
        deleteProperty(target, prop) {
          const ok = Reflect.deleteProperty(target, prop);
          commitFieldMutation(topKey, false);
          return ok;
        },
      });
    };

    return new Proxy(resolved, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && LOCAL_BLOCK_META_KEYS.has(prop)) {
          return rawRec[prop];
        }
        const v = Reflect.get(target, prop, receiver);
        if (typeof prop !== "string" || !isPlainObjOrArray(v)) {
          return v;
        }
        return wrapNested(v, prop);
      },
      set(target, prop, value, receiver) {
        if (typeof prop === "string" && LOCAL_BLOCK_META_KEYS.has(prop)) {
          rawRec[prop] = value;
          return Reflect.set(target, prop, value, receiver);
        }
        const ok = Reflect.set(target, prop, value, receiver);
        if (typeof prop === "string") {
          commitFieldMutation(prop, false);
        }
        return ok;
      },
      deleteProperty(target, prop) {
        if (typeof prop === "string" && LOCAL_BLOCK_META_KEYS.has(prop)) {
          return Reflect.deleteProperty(rawRec, prop) && Reflect.deleteProperty(target, prop);
        }
        const ok = Reflect.deleteProperty(target, prop);
        if (typeof prop === "string") {
          commitFieldMutation(prop, true);
        }
        return ok;
      },
    }) as T;
  }
}
