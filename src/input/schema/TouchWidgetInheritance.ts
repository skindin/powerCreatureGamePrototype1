import { Character } from "../../character/Character.js";
import type { Prefab } from "../../engine/prefab/Prefab.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";
import {
  getControlSchemaRevision,
  type ControlSchema,
  type TouchWidgetConfig,
} from "./ControlSchemaTypes.js";
import { DefaultControlSchema } from "./presets/DefaultControlSchemas.js";

export const LOCAL_WIDGET_META_KEYS = new Set<string>([
  "id",
  "inheritFromPrefabId",
  "inheritWidgetId",
  "inheritPosition",
  "inheritScale",
]);

export const POSITION_KEYS = new Set<string>(["x", "y"]);
export const SCALE_KEYS = new Set<string>(["scale", "handleScale"]);

const FLOAT_TOLERANCE = 1e-4;

export interface TouchWidgetInheritanceCandidate {
  prefabId: string;
  prefabName: string;
  label: string;
  hasMatchingWidget: boolean;
  wouldCycle: boolean;
}

export interface TouchWidgetInheritanceStatus {
  isInheriting: boolean;
  parentPrefabId?: string;
  parentLabel?: string;
  parentMissing: boolean;
  inheritPosition: boolean;
  inheritScale: boolean;
}

function getPrefabSchema(prefab: Prefab): ControlSchema | undefined {
  return (
    prefab.controlSchema ||
    (prefab.archetype instanceof Character ? prefab.archetype.controlSchema : undefined)
  );
}

function isCharacterPrefab(prefab: Prefab): boolean {
  return (
    prefab.archetype instanceof Character ||
    Boolean((prefab.archetype as any)?.isCharacter) ||
    Boolean(prefab.controlSchema)
  );
}

function formatSchemaDisplayName(prefab: Prefab): string {
  const schemaName = getPrefabSchema(prefab)?.name || "";
  if (!schemaName || schemaName === "Default (Action Context)") {
    return `${prefab.name} · Default`;
  }
  if (schemaName.toLowerCase().startsWith(prefab.name.toLowerCase())) {
    return schemaName;
  }
  return `${prefab.name} · ${schemaName}`;
}

function approxEqual(a: number | undefined, b: number | undefined): boolean {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return Math.abs(a - b) <= FLOAT_TOLERANCE;
}

function cloneValue<V>(val: V): V {
  return val === undefined ? val : (JSON.parse(JSON.stringify(val)) as V);
}

function isPlainObjOrArray(val: unknown): val is Record<string, any> {
  if (!val || typeof val !== "object") return false;
  if (Array.isArray(val)) return true;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Resolves live cross-schema mobile touch UI widget inheritance with per-element
 * toggles for tying/overriding Position (x, y) and Scale (scale).
 */
export class TouchWidgetInheritance {
  private static resolveWidgetsCache = new WeakMap<
    TouchWidgetConfig[],
    Map<string, { rev: number; result: TouchWidgetConfig[] }>
  >();

  /** Returns the touch UI widgets list on `prefab`. */
  public static getPrefabWidgets(prefab: Prefab): TouchWidgetConfig[] {
    const schema = getPrefabSchema(prefab);
    return schema?.touch?.widgets ?? [];
  }

  /** Finds a touch widget matching `widgetId`. */
  public static findMatchingWidget(
    widgets: TouchWidgetConfig[] | undefined,
    widgetId: string
  ): TouchWidgetConfig | undefined {
    if (!widgets || !widgetId) return undefined;
    return widgets.find((w) => w && w.id === widgetId);
  }

  /** Detects whether inheriting from `candidateParentPrefabId` would introduce a reference cycle. */
  public static wouldCreateCycle(
    ownerPrefabId: string | undefined,
    candidateParentPrefabId: string,
    widgetId: string
  ): boolean {
    if (ownerPrefabId && ownerPrefabId === candidateParentPrefabId) {
      return true;
    }
    const seen = new Set<string>();
    if (ownerPrefabId) {
      seen.add(ownerPrefabId);
    }
    let currentPrefabId: string | null | undefined = candidateParentPrefabId;
    let currentWidgetId: string = widgetId;
    while (currentPrefabId) {
      if (seen.has(currentPrefabId)) {
        return true;
      }
      seen.add(currentPrefabId);
      const prefab = prefabManager.get(currentPrefabId);
      if (!prefab) {
        return false;
      }
      const match = this.findMatchingWidget(this.getPrefabWidgets(prefab), currentWidgetId);
      currentPrefabId = match?.inheritFromPrefabId;
      currentWidgetId = match?.inheritWidgetId || match?.id || currentWidgetId;
    }
    return false;
  }

  /** Resolves a single touch widget against its inheritance chain and local position/scale overrides. */
  public static resolveWidget(
    rawWidget: TouchWidgetConfig,
    ownerPrefabId?: string,
    deepClone = false,
    visited?: Set<string>
  ): TouchWidgetConfig {
    if (!rawWidget.inheritFromPrefabId) {
      return deepClone ? cloneValue(rawWidget) : rawWidget;
    }

    const seen = visited ? new Set(visited) : new Set<string>();
    if (ownerPrefabId) {
      seen.add(ownerPrefabId);
    }
    if (seen.has(rawWidget.inheritFromPrefabId)) {
      return deepClone ? cloneValue(rawWidget) : rawWidget;
    }
    seen.add(rawWidget.inheritFromPrefabId);

    const parentPrefab = prefabManager.get(rawWidget.inheritFromPrefabId);
    if (!parentPrefab) {
      return deepClone ? cloneValue(rawWidget) : rawWidget;
    }
    const parentWidgetId = rawWidget.inheritWidgetId || rawWidget.id;
    const parentWidget = this.findMatchingWidget(this.getPrefabWidgets(parentPrefab), parentWidgetId);
    if (!parentWidget) {
      return deepClone ? cloneValue(rawWidget) : rawWidget;
    }

    const resolvedParent = this.resolveWidget(parentWidget, parentPrefab.id, false, seen);
    const merged: Record<string, any> = {};

    for (const [k, v] of Object.entries(resolvedParent as Record<string, any>)) {
      if (!LOCAL_WIDGET_META_KEYS.has(k)) {
        merged[k] = v;
      }
    }

    merged.id = rawWidget.id;
    merged.inheritFromPrefabId = rawWidget.inheritFromPrefabId;
    if (rawWidget.inheritWidgetId) {
      merged.inheritWidgetId = rawWidget.inheritWidgetId;
    }
    const inheritPos = rawWidget.inheritPosition !== false;
    const inheritSc = rawWidget.inheritScale !== false;
    merged.inheritPosition = inheritPos;
    merged.inheritScale = inheritSc;

    if (!inheritPos) {
      if (rawWidget.x !== undefined) merged.x = rawWidget.x;
      if (rawWidget.y !== undefined) merged.y = rawWidget.y;
    }
    if (!inheritSc) {
      if (rawWidget.scale !== undefined) merged.scale = rawWidget.scale;
      if (rawWidget.handleScale !== undefined) merged.handleScale = rawWidget.handleScale;
    }

    return (deepClone ? cloneValue(merged) : merged) as TouchWidgetConfig;
  }

  /** Resolves all touch widgets for runtime evaluation, returning the original array when none inherit. */
  public static resolveWidgets(
    rawWidgets: TouchWidgetConfig[],
    ownerPrefabId?: string
  ): TouchWidgetConfig[] {
    if (!rawWidgets || rawWidgets.length === 0) {
      return rawWidgets;
    }
    if (!rawWidgets.some((w) => Boolean(w?.inheritFromPrefabId))) {
      return rawWidgets;
    }
    const rev = getControlSchemaRevision();
    const cacheKey = ownerPrefabId ?? "";
    let perArray = this.resolveWidgetsCache.get(rawWidgets);
    if (!perArray) {
      perArray = new Map();
      this.resolveWidgetsCache.set(rawWidgets, perArray);
    } else {
      const cached = perArray.get(cacheKey);
      if (cached && cached.rev === rev) {
        return cached.result;
      }
    }
    const result = rawWidgets.map((w) => this.resolveWidget(w, ownerPrefabId, false));
    perArray.set(cacheKey, { rev, result });
    return result;
  }

  /** Strips an inheriting touch widget down to its minimal stub, keeping local x/y or scale only when untied. */
  public static stripToInheritanceStub(
    rawWidget: TouchWidgetConfig,
    ownerPrefabId?: string
  ): void {
    if (!rawWidget.inheritFromPrefabId) return;

    const resolved = this.resolveWidget(rawWidget, ownerPrefabId, false);
    const keepPos = rawWidget.inheritPosition === false;
    const keepScale = rawWidget.inheritScale === false;
    const fallbackType = resolved.type || rawWidget.type;
    const savedX = rawWidget.x;
    const savedY = rawWidget.y;
    const savedScale = rawWidget.scale;
    const savedHandleScale = rawWidget.handleScale;
    const savedInheritWidgetId = rawWidget.inheritWidgetId;

    const rawRec = rawWidget as Record<string, any>;
    for (const key of Object.keys(rawRec)) {
      if (!LOCAL_WIDGET_META_KEYS.has(key)) {
        delete rawRec[key];
      }
    }

    if (fallbackType) {
      rawWidget.type = fallbackType;
    }
    if (savedInheritWidgetId) {
      rawWidget.inheritWidgetId = savedInheritWidgetId;
    } else {
      delete rawWidget.inheritWidgetId;
    }
    rawWidget.inheritPosition = !keepPos;
    rawWidget.inheritScale = !keepScale;

    if (keepPos) {
      if (savedX !== undefined) rawWidget.x = savedX;
      if (savedY !== undefined) rawWidget.y = savedY;
    }
    if (keepScale) {
      if (savedScale !== undefined) rawWidget.scale = savedScale;
      if (savedHandleScale !== undefined) rawWidget.handleScale = savedHandleScale;
    }
  }

  /** Materializes resolved properties onto `rawWidget` and removes all inheritance metadata. */
  public static detachInheritance(
    rawWidget: TouchWidgetConfig,
    ownerPrefabId?: string
  ): void {
    const resolved = this.resolveWidget(rawWidget, ownerPrefabId, true) as Record<string, any>;
    const rawRec = rawWidget as Record<string, any>;
    for (const key of Object.keys(rawRec)) {
      if (!LOCAL_WIDGET_META_KEYS.has(key)) {
        delete rawRec[key];
      }
    }
    for (const [key, val] of Object.entries(resolved)) {
      if (!LOCAL_WIDGET_META_KEYS.has(key)) {
        rawRec[key] = val;
      }
    }
    delete rawRec.inheritFromPrefabId;
    delete rawRec.inheritWidgetId;
    delete rawRec.inheritPosition;
    delete rawRec.inheritScale;
  }

  /** Toggles whether X/Y position is tied to the parent widget or overridden locally. */
  public static setInheritPosition(
    rawWidget: TouchWidgetConfig,
    tiedToParent: boolean,
    ownerPrefabId?: string
  ): void {
    if (!rawWidget.inheritFromPrefabId) return;
    if (tiedToParent) {
      rawWidget.inheritPosition = true;
      delete rawWidget.x;
      delete rawWidget.y;
    } else {
      const resolved = this.resolveWidget(rawWidget, ownerPrefabId, false);
      if (resolved.x !== undefined) rawWidget.x = resolved.x;
      if (resolved.y !== undefined) rawWidget.y = resolved.y;
      rawWidget.inheritPosition = false;
    }
  }

  /** Toggles whether scale/size (and joystick handleScale ratio) is tied to the parent widget or overridden locally. */
  public static setInheritScale(
    rawWidget: TouchWidgetConfig,
    tiedToParent: boolean,
    ownerPrefabId?: string
  ): void {
    if (!rawWidget.inheritFromPrefabId) return;
    if (tiedToParent) {
      rawWidget.inheritScale = true;
      delete rawWidget.scale;
      delete rawWidget.handleScale;
    } else {
      const resolved = this.resolveWidget(rawWidget, ownerPrefabId, false);
      if (resolved.scale !== undefined) rawWidget.scale = resolved.scale;
      if (resolved.handleScale !== undefined) rawWidget.handleScale = resolved.handleScale;
      rawWidget.inheritScale = false;
    }
  }

  /**
   * Attaches inheritance to `parentPrefabId`, automatically tying position and scale
   * if they match the parent widget (within floating-point tolerance) or keeping local overrides if different.
   */
  public static attachInheritance(
    rawWidget: TouchWidgetConfig,
    parentPrefabId: string,
    ownerPrefabId?: string
  ): boolean {
    const parentWidgetId = rawWidget.inheritWidgetId || rawWidget.id;
    if (this.wouldCreateCycle(ownerPrefabId, parentPrefabId, parentWidgetId)) {
      return false;
    }
    const parentPrefab = prefabManager.get(parentPrefabId);
    if (!parentPrefab) return false;
    const parentWidgetRaw = this.findMatchingWidget(this.getPrefabWidgets(parentPrefab), parentWidgetId);
    if (!parentWidgetRaw) return false;

    const currentResolved = this.resolveWidget(rawWidget, ownerPrefabId, true);
    const parentResolved = this.resolveWidget(parentWidgetRaw, parentPrefab.id, true);

    const posMatches =
      (currentResolved.x === undefined && currentResolved.y === undefined) ||
      (approxEqual(currentResolved.x, parentResolved.x) && approxEqual(currentResolved.y, parentResolved.y));
    const scaleMatches =
      (currentResolved.scale === undefined || approxEqual(currentResolved.scale, parentResolved.scale)) &&
      (currentResolved.handleScale === undefined || approxEqual(currentResolved.handleScale, parentResolved.handleScale));

    rawWidget.inheritFromPrefabId = parentPrefabId;
    rawWidget.inheritPosition = posMatches;
    rawWidget.inheritScale = scaleMatches;
    if (!posMatches) {
      if (currentResolved.x !== undefined) rawWidget.x = currentResolved.x;
      if (currentResolved.y !== undefined) rawWidget.y = currentResolved.y;
    }
    if (!scaleMatches) {
      if (currentResolved.scale !== undefined) rawWidget.scale = currentResolved.scale;
      if (currentResolved.handleScale !== undefined) rawWidget.handleScale = currentResolved.handleScale;
    }
    this.stripToInheritanceStub(rawWidget, ownerPrefabId);
    return true;
  }

  /** Lists all other character prefabs as selectable inheritance sources for a widget ID. */
  public static getInheritanceCandidates(
    widgetId: string,
    ownerPrefabId?: string
  ): TouchWidgetInheritanceCandidate[] {
    const candidates: TouchWidgetInheritanceCandidate[] = [];
    for (const p of prefabManager.getAll()) {
      if (!isCharacterPrefab(p) || p.id === ownerPrefabId) {
        continue;
      }
      const match = this.findMatchingWidget(this.getPrefabWidgets(p), widgetId);
      const hasMatchingWidget = Boolean(match);
      const wouldCycle = hasMatchingWidget
        ? this.wouldCreateCycle(ownerPrefabId, p.id, widgetId)
        : false;
      candidates.push({
        prefabId: p.id,
        prefabName: p.name,
        label: formatSchemaDisplayName(p),
        hasMatchingWidget,
        wouldCycle,
      });
    }

    candidates.sort((a, b) => {
      const aOk = a.hasMatchingWidget && !a.wouldCycle ? 0 : 1;
      const bOk = b.hasMatchingWidget && !b.wouldCycle ? 0 : 1;
      if (aOk !== bOk) return aOk - bOk;
      return a.prefabName.localeCompare(b.prefabName);
    });
    return candidates;
  }

  /** Returns other character prefabs whose touch widget currently inherits directly from `ownerPrefabId`. */
  public static getDependentPrefabs(
    ownerPrefabId: string | undefined,
    widgetId: string
  ): Array<{ prefabId: string; prefabName: string }> {
    if (!ownerPrefabId) return [];
    const deps: Array<{ prefabId: string; prefabName: string }> = [];
    for (const p of prefabManager.getAll()) {
      if (!isCharacterPrefab(p) || p.id === ownerPrefabId) {
        continue;
      }
      const match = this.getPrefabWidgets(p).find(
        (w) =>
          w &&
          w.inheritFromPrefabId === ownerPrefabId &&
          (w.inheritWidgetId || w.id) === widgetId
      );
      if (match) {
        deps.push({ prefabId: p.id, prefabName: p.name });
      }
    }
    deps.sort((a, b) => a.prefabName.localeCompare(b.prefabName));
    return deps;
  }

  /** Computes UI display status for a raw widget's inheritance configuration. */
  public static getInheritanceStatus(
    rawWidget: TouchWidgetConfig,
    ownerPrefabId?: string
  ): TouchWidgetInheritanceStatus {
    const parentPrefabId = rawWidget.inheritFromPrefabId ?? undefined;
    if (!parentPrefabId) {
      return {
        isInheriting: false,
        parentMissing: false,
        inheritPosition: false,
        inheritScale: false,
      };
    }
    const parentPrefab = prefabManager.get(parentPrefabId);
    const parentWidgetId = rawWidget.inheritWidgetId || rawWidget.id;
    const parentMatch = parentPrefab
      ? this.findMatchingWidget(this.getPrefabWidgets(parentPrefab), parentWidgetId)
      : undefined;
    const cycle = this.wouldCreateCycle(ownerPrefabId, parentPrefabId, parentWidgetId);
    const parentMissing = !parentPrefab || !parentMatch || cycle;
    return {
      isInheriting: true,
      parentPrefabId,
      parentLabel: parentPrefab ? formatSchemaDisplayName(parentPrefab) : parentPrefabId,
      parentMissing,
      inheritPosition: rawWidget.inheritPosition !== false,
      inheritScale: rawWidget.inheritScale !== false,
    };
  }

  /** Returns mutable touch widgets for `prefab`, initializing cloned schema if absent. */
  public static ensureMutablePrefabWidgets(prefab: Prefab): TouchWidgetConfig[] {
    if (!prefab.controlSchema) {
      const baseSchema =
        prefab.archetype instanceof Character && prefab.archetype.controlSchema
          ? prefab.archetype.controlSchema
          : DefaultControlSchema;
      prefab.controlSchema = JSON.parse(JSON.stringify(baseSchema));
    }
    if (!prefab.controlSchema!.touch) {
      prefab.controlSchema!.touch = { widgets: [], rules: [] };
    }
    if (!Array.isArray(prefab.controlSchema!.touch.widgets)) {
      prefab.controlSchema!.touch.widgets = [];
    }
    if (prefab.archetype instanceof Character) {
      prefab.archetype.controlSchema = prefab.controlSchema;
    }
    return prefab.controlSchema!.touch.widgets;
  }

  /**
   * Walks the inheritance chain upward from `rawWidget` to find the root parent prefab and widget
   * so edits on shared properties propagate directly to the root shared widget.
   */
  public static resolveParentWriteTarget(
    rawWidget: TouchWidgetConfig,
    ownerPrefabId?: string
  ): {
    rootPrefab: Prefab;
    rootWidget: TouchWidgetConfig;
    chainPrefabs: Prefab[];
    chainWidgets: TouchWidgetConfig[];
  } | null {
    if (!rawWidget.inheritFromPrefabId) return null;

    const visited = new Set<string>();
    if (ownerPrefabId) {
      visited.add(ownerPrefabId);
    }

    let nextParentId: string | null | undefined = rawWidget.inheritFromPrefabId;
    let nextWidgetId: string = rawWidget.inheritWidgetId || rawWidget.id;
    let rootPrefab: Prefab | null = null;
    let rootWidget: TouchWidgetConfig | null = null;
    const chainPrefabs: Prefab[] = [];
    const chainWidgets: TouchWidgetConfig[] = [];

    while (nextParentId && !visited.has(nextParentId)) {
      visited.add(nextParentId);
      const parentPrefab = prefabManager.get(nextParentId);
      if (!parentPrefab) break;

      const widgets = this.ensureMutablePrefabWidgets(parentPrefab);
      const parentWidget = this.findMatchingWidget(widgets, nextWidgetId);
      if (!parentWidget) break;

      rootPrefab = parentPrefab;
      rootWidget = parentWidget;
      chainPrefabs.push(parentPrefab);
      chainWidgets.push(parentWidget);

      nextParentId = parentWidget.inheritFromPrefabId;
      nextWidgetId = parentWidget.inheritWidgetId || parentWidget.id;
    }

    if (!rootPrefab || !rootWidget) {
      return null;
    }
    return { rootPrefab, rootWidget, chainPrefabs, chainWidgets };
  }

  /** Collects all parent/ancestor prefab IDs transitively referenced by touch widgets in `schema`. */
  public static collectReferencedParentPrefabIds(schema: ControlSchema): string[] {
    const referenced = new Set<string>();
    const widgets = schema.touch?.widgets;
    if (!Array.isArray(widgets)) return [];
    for (const w of widgets) {
      if (!w?.inheritFromPrefabId) continue;
      const seen = new Set<string>();
      let curId: string | null | undefined = w.inheritFromPrefabId;
      let curWid: string = w.inheritWidgetId || w.id;
      while (curId && !seen.has(curId)) {
        seen.add(curId);
        referenced.add(curId);
        const parentPrefab = prefabManager.get(curId);
        if (!parentPrefab) break;
        const match = this.findMatchingWidget(this.getPrefabWidgets(parentPrefab), curWid);
        curId = match?.inheritFromPrefabId;
        curWid = match?.inheritWidgetId || match?.id || curWid;
      }
    }
    return [...referenced];
  }

  /**
   * Strips every inheriting touch widget in `schema.touch.widgets` cleanly to its stub
   * (preserving local `x`/`y` when `inheritPosition === false` and `scale` when `inheritScale === false`)
   * and returns all referenced ancestor prefab IDs so persistence saves them together.
   */
  public static flushAndStripInheritedWidgets(
    schema: ControlSchema,
    ownerPrefabId?: string
  ): string[] {
    const affectedParentIds = new Set<string>();
    const widgets = schema.touch?.widgets;
    if (!Array.isArray(widgets)) return [];

    for (const w of widgets) {
      if (!w?.inheritFromPrefabId) continue;
      const target = this.resolveParentWriteTarget(w, ownerPrefabId);
      if (target) {
        for (const chainW of target.chainWidgets) {
          if (chainW !== target.rootWidget && chainW.inheritFromPrefabId) {
            this.stripToInheritanceStub(chainW);
          }
        }
        if (target.rootPrefab.archetype instanceof Character && target.rootPrefab.controlSchema) {
          (target.rootPrefab.archetype as Character).controlSchema = JSON.parse(
            JSON.stringify(target.rootPrefab.controlSchema)
          );
        }
        affectedParentIds.add(target.rootPrefab.id);
        for (const p of target.chainPrefabs) {
          affectedParentIds.add(p.id);
        }
      }
      this.stripToInheritanceStub(w, ownerPrefabId);
    }
    return [...affectedParentIds];
  }

  /**
   * Wraps an inheriting touch widget in a Proxy over a deep-cloned resolved snapshot so:
   * - Editing `x`/`y` when `inheritPosition === false` writes ONLY to `rawWidget`.
   * - Editing `scale` when `inheritScale === false` writes ONLY to `rawWidget`.
   * - Editing any other property (or `x`/`y`/`scale` when tied) writes directly to the root shared parent widget.
   */
  public static createOverrideTrackingProxy(
    rawWidget: TouchWidgetConfig,
    ownerPrefabId?: string,
    onParentMutated?: (rootPrefabId: string, affectedPrefabIds: string[]) => void
  ): TouchWidgetConfig {
    if (!rawWidget.inheritFromPrefabId) {
      return rawWidget;
    }

    const resolved = this.resolveWidget(rawWidget, ownerPrefabId, true) as Record<string, any>;
    const rawRec = rawWidget as Record<string, any>;

    const isLocalOverrideKey = (topKey: string): boolean => {
      if (POSITION_KEYS.has(topKey) && rawWidget.inheritPosition === false) return true;
      if (SCALE_KEYS.has(topKey) && rawWidget.inheritScale === false) return true;
      return false;
    };

    const commitFieldMutation = (topKey: string, isDelete: boolean): void => {
      if (LOCAL_WIDGET_META_KEYS.has(topKey)) return;

      if (isLocalOverrideKey(topKey)) {
        if (isDelete) {
          delete rawRec[topKey];
        } else {
          rawRec[topKey] = cloneValue(resolved[topKey]);
        }
        return;
      }

      const parentTarget = this.resolveParentWriteTarget(rawWidget, ownerPrefabId);
      if (parentTarget) {
        const rootRec = parentTarget.rootWidget as Record<string, any>;
        if (isDelete) {
          delete rootRec[topKey];
        } else {
          rootRec[topKey] = cloneValue(resolved[topKey]);
        }

        if (topKey === "type" && !isDelete && resolved.type) {
          rawWidget.type = resolved.type;
        }
        if (POSITION_KEYS.has(topKey)) {
          delete rawRec[topKey];
        }
        if (SCALE_KEYS.has(topKey)) {
          delete rawRec[topKey];
        }

        if (parentTarget.rootPrefab.archetype instanceof Character && parentTarget.rootPrefab.controlSchema) {
          (parentTarget.rootPrefab.archetype as Character).controlSchema = JSON.parse(
            JSON.stringify(parentTarget.rootPrefab.controlSchema)
          );
        }

        onParentMutated?.(
          parentTarget.rootPrefab.id,
          parentTarget.chainPrefabs.map((p) => p.id)
        );
        return;
      }

      // Fallback if parent schema/widget is missing: mutate locally
      if (isDelete) {
        delete rawRec[topKey];
      } else {
        rawRec[topKey] = cloneValue(resolved[topKey]);
      }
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
        if (typeof prop === "string" && LOCAL_WIDGET_META_KEYS.has(prop)) {
          return rawRec[prop];
        }
        const v = Reflect.get(target, prop, receiver);
        if (typeof prop !== "string" || !isPlainObjOrArray(v)) {
          return v;
        }
        return wrapNested(v, prop);
      },
      set(target, prop, value, receiver) {
        if (typeof prop === "string" && LOCAL_WIDGET_META_KEYS.has(prop)) {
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
        if (typeof prop === "string" && LOCAL_WIDGET_META_KEYS.has(prop)) {
          return Reflect.deleteProperty(rawRec, prop) && Reflect.deleteProperty(target, prop);
        }
        const ok = Reflect.deleteProperty(target, prop);
        if (typeof prop === "string") {
          commitFieldMutation(prop, true);
        }
        return ok;
      },
    }) as TouchWidgetConfig;
  }
}
