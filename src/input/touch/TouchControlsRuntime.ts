import type { Character } from "../../character/Character.js";
import type { GameObject, Vector2D } from "../../engine/GameObject.js";
import type {
  TouchExecutionState,
  TouchPositionLockTrigger,
  TouchWidgetConfig,
} from "../schema/ControlSchemaTypes.js";
import {
  getNormalizedRingBounds,
  getWidgetIcon,
  normalizeTouchWidgetType,
  parseTouchSignalCode,
} from "./TouchSignalCatalog.js";

export interface LiveTouchWidgetState {
  id: string;
  pointerId: number | null;
  touching: boolean;
  touchStartMs: number;
  // Normalized container coordinates (0..1) of current dynamic base center & thumb knob
  homeX: number;
  homeY: number;
  basePxX: number;
  basePxY: number;
  thumbPxX: number;
  thumbPxY: number;
  lastClientX: number;
  lastClientY: number;
  // Joystick vector & gesture state
  rawMag: number;
  rawVector: Vector2D;
  vector: Vector2D;
  hasDraggedOut: boolean;
  isDragging: boolean;
  isCenterHold: boolean;
  emittedCenterHoldFrame: boolean;
  holdBeforeDragActive: boolean;
  lockedHoldBeforeDrag: boolean;
  isDoubleTapHold: boolean;
  inCancelZone: boolean;
  isHold: boolean;
  altModeActive: boolean;
  altModeBeforeLastTap: boolean;
  positionLockEnabled: boolean;
  lockedActive: boolean;
  lockHoldProgress: number;
  wasLockOnAtTouchStart: boolean;
  lockToggledThisTouch: boolean;
  transferredLockOnTouchStart: boolean;
  lockedOffsetNormX: number;
  lockedOffsetNormY: number;
  lockedHasDraggedOut: boolean;
  lockedIsCenterHold: boolean;
  lockedPreFollowMag: number;
  lastPreFollowMag: number;
  maxPointerTravelPx: number;
  activeRingIds: Set<string>;
  ringVectors: Map<string, Vector2D>;
  // Release preservation (valid for the exact frame the release pulse fires)
  lastReleaseVector: Vector2D;
  lastReleaseRingVectors: Map<string, Vector2D>;
  // Switch state (independent of joystick position lock groups)
  switchOn: boolean;
  switchOnAtTouchStart: boolean;
  switchDragActive: boolean;
  switchDetentEngaged: boolean;
  switchDetentDir: number;
  switchVisualOffset: number;
  switchNotch: number;
  switchVisualNotch: number;
  // Lock button drag-to-lock state
  lockDragActive: boolean;
  lockDragTargetWidgetId: string | null;
  // Trackpad state
  startPxX: number;
  startPxY: number;
  pendingDeltaPxX: number;
  pendingDeltaPxY: number;
  frameDelta: Vector2D;
  lastTapReleaseMs: number;
  lastPointerDownMs: number;
  lastContainerW: number;
  lastContainerH: number;
}

export function isWidgetVisibleForCharacter(
  widget: TouchWidgetConfig,
  char: Character | null | undefined,
  targetInReach: GameObject | null | undefined
): boolean {
  const cond = widget.visibilityCondition || "always";
  if (cond === "always") return true;
  if (!char) return false;

  const held = char.heldObject || char.grappledTarget || char.telekineticTarget || null;
  const isHolding = Boolean(held);
  const isGun = Boolean(held?.gunModule && held.gunModule.enabled);
  const isConsumable = Boolean(
    held &&
      (char.canConsumeHeldObject?.() ||
        (held.consumableModule && held.consumableModule.enabled && !held.consumableModule.isConsumed))
  );

  switch (cond) {
    case "holdingAnyItem":
      return isHolding;
    case "holdingGun":
      return isGun;
    case "holdingThrowable":
      return isHolding && !isGun;
    case "holdingConsumable":
      return isConsumable;
    case "emptyHanded":
      return !isHolding;
    case "hasLaser":
      return Boolean(char.laserModule && char.laserModule.enabled);
    case "hasMelee":
      return Boolean(
        (char.meleeModule && char.meleeModule.enabled) ||
          (char.telepunchModule && char.telepunchModule.enabled)
      );
    case "targetInReach":
      return Boolean(targetInReach);
    default:
      return true;
  }
}

export const DEFAULT_TOUCH_CENTER_RING_SCALE = 0.34;

export interface TouchCharacterRingIndicator {
  widgetId: string;
  slot: "left" | "right" | "center";
  color: string;
  screenRadiusFraction: number; // Uniform screen-space radius as fraction of canvas min dimension
  rawX: number; // -1..1 exact normalized stick offset inside base
  rawY: number;
  rawMag: number;
  centerDeadzone: number;
  enableDragCancel: boolean;
  inCancelZone: boolean;
  isEdgeActive: boolean;
  cursorIcon: string;
  cursorColor: string;
  rings: Array<{
    id: string;
    inner: number;
    outer: number;
    color: string;
    edgeOnly: boolean;
    active: boolean;
  }>;
}

export interface TouchSwitchStageIndicator {
  widgetId: string;
  activeNotch: number;
  latchedNotch: number;
  minNotch: number;
  maxNotch: number;
  isTouching: boolean;
  isDragging: boolean;
  isLocked: boolean;
  isMomentaryHold: boolean;
  fadeAlpha: number;
  notches: Array<{
    index: number;
    icon: string;
    color: string;
    label: string;
  }>;
}

const DEFAULT_RING_ICONS_BY_ID: Record<string, string> = {
  ring_grab_drop: "⬇️",
  ring_grab_select: "✋",
  ring_food_select: "🍎",
  ring_throw_aim: "⚾",
  ring_laser_aim: "🎯",
  ring_laser_fire: "☢️",
  ring_gun_aim: "🎯",
  ring_gun_fire: "🔫",
  ring_walk: "🏃",
};

const LEGACY_RIGHT_SIDE_CHARACTER_RING_IDS = new Set([
  "throw_stick",
  "laser_stick",
  "gun_stick",
  "food_stick",
  "grab_stick",
]);

export function isTouchCharacterRingEnabled(widget?: TouchWidgetConfig | null): boolean {
  if (!widget || normalizeTouchWidgetType(widget.type) !== "joystick") return false;
  if (typeof widget.showCharacterRing === "boolean") return widget.showCharacterRing;
  return LEGACY_RIGHT_SIDE_CHARACTER_RING_IDS.has(widget.id);
}

export class TouchControlsRuntime {
  private states: Map<string, LiveTouchWidgetState> = new Map();
  private pointerToWidgetId: Map<number, string> = new Map();
  private activeCodes: Set<string> = new Set();
  private prevActiveCodes: Set<string> = new Set();
  private pendingPulseCodes: Set<string> = new Set();
  private currentFramePulses: Set<string> = new Set();
  private analogValues: Map<string, number> = new Map();
  private lastWidgetsById: Map<string, TouchWidgetConfig> = new Map();
  private armedLockGroups: Set<string> = new Set();
  private visibleWidgetIds: Set<string> = new Set();
  private currentStance: string = "walk";
  private switchLastActiveMs: Map<string, number> = new Map();

  public setCurrentStance(stance: string): void {
    if (!stance || stance === this.currentStance) return;
    this.currentStance = stance;
    for (const [id, w] of this.lastWidgetsById.entries()) {
      if (w.positionLockStance && w.positionLockStance !== "any" && w.positionLockStance !== stance) {
        this.clearWidgetLock(id, true);
      }
    }
  }

  public setVisibleWidgetIds(ids: Iterable<string>): void {
    this.visibleWidgetIds = new Set(ids);
  }

  public getState(widgetId: string): LiveTouchWidgetState | undefined {
    return this.states.get(widgetId);
  }

  public getOrCreateState(widget: TouchWidgetConfig): LiveTouchWidgetState {
    let st = this.states.get(widget.id);
    if (!st) {
      st = {
        id: widget.id,
        pointerId: null,
        touching: false,
        touchStartMs: 0,
        homeX: widget.x ?? 0.5,
        homeY: widget.y ?? 0.5,
        basePxX: 0,
        basePxY: 0,
        thumbPxX: 0,
        thumbPxY: 0,
        lastClientX: 0,
        lastClientY: 0,
        rawMag: 0,
        rawVector: { x: 0, y: 0 },
        vector: { x: 0, y: 0 },
        hasDraggedOut: false,
        isDragging: false,
        isCenterHold: false,
        emittedCenterHoldFrame: false,
        holdBeforeDragActive: false,
        lockedHoldBeforeDrag: false,
        isDoubleTapHold: false,
        inCancelZone: false,
        isHold: false,
        altModeActive: false,
        altModeBeforeLastTap: false,
        positionLockEnabled: false,
        lockedActive: false,
        lockHoldProgress: 0,
        wasLockOnAtTouchStart: false,
        lockToggledThisTouch: false,
        transferredLockOnTouchStart: false,
        lockedOffsetNormX: 0,
        lockedOffsetNormY: 0,
        lockedHasDraggedOut: false,
        lockedIsCenterHold: false,
        lockedPreFollowMag: 0,
        lastPreFollowMag: 0,
        maxPointerTravelPx: 0,
        activeRingIds: new Set(),
        ringVectors: new Map(),
        lastReleaseVector: { x: 0, y: 0 },
        lastReleaseRingVectors: new Map(),
        switchOn: false,
        switchOnAtTouchStart: false,
        switchDragActive: false,
        switchDetentEngaged: false,
        switchDetentDir: 0,
        switchVisualOffset: 0,
        switchNotch: 0,
        switchVisualNotch: 0,
        lockDragActive: false,
        lockDragTargetWidgetId: null,
        startPxX: 0,
        startPxY: 0,
        pendingDeltaPxX: 0,
        pendingDeltaPxY: 0,
        frameDelta: { x: 0, y: 0 },
        lastTapReleaseMs: -1e9,
        lastPointerDownMs: 0,
        lastContainerW: 1,
        lastContainerH: 1,
      };
      this.states.set(widget.id, st);
    }
    st.homeX = widget.x ?? 0.5;
    st.homeY = widget.y ?? 0.5;
    return st;
  }

  public isAnyWidgetTouched(): boolean {
    return this.pointerToWidgetId.size > 0;
  }

  public isAltModeActive(widgetId: string): boolean {
    return Boolean(this.states.get(widgetId)?.altModeActive);
  }

  private evaluateRingsForState(
    widget: TouchWidgetConfig | undefined,
    st: LiveTouchWidgetState,
    dirX: number,
    dirY: number,
    rawMag: number,
    preFollowMag: number
  ): void {
    st.activeRingIds.clear();
    st.ringVectors.clear();
    for (const r of widget?.rings || []) {
      if (!r || !r.id) continue;
      const { inner, outer, includeBeyondOuter, edgeOnly } = getNormalizedRingBounds(r);
      const inRing = edgeOnly
        ? (rawMag >= 0.985 || preFollowMag >= 0.985)
        : (rawMag >= inner && (includeBeyondOuter ? true : rawMag <= outer));
      if (inRing) {
        st.activeRingIds.add(r.id);
        if (edgeOnly) {
          st.ringVectors.set(
            r.id,
            rawMag > 0.001 ? { x: dirX, y: dirY } : { x: 0, y: 0 }
          );
        } else if (rawMag > 0.001) {
          const span = Math.max(0.001, outer - inner);
          const scaledMag = Math.max(0, Math.min(1, (rawMag - inner) / span));
          st.ringVectors.set(r.id, {
            x: dirX * scaledMag,
            y: dirY * scaledMag,
          });
        } else {
          st.ringVectors.set(r.id, { x: 0, y: 0 });
        }
      }
    }
  }

  public seedAlwaysLockOffset(
    widgetId: string,
    normX: number,
    normY: number,
    preserveHoldBeforeDrag = false,
    widget?: TouchWidgetConfig
  ): void {
    const w = widget ?? this.lastWidgetsById.get(widgetId);
    if (widget) {
      this.lastWidgetsById.set(widget.id, widget);
    }
    let st = this.states.get(widgetId);
    if (!st) {
      if (!w) return;
      st = this.getOrCreateState(w);
    }
    if (st.touching) return;
    const len = Math.hypot(normX, normY);
    const scale = len > 1 ? 1 / len : 1;
    const cx = normX * scale;
    const cy = normY * scale;
    const mag = Math.min(1, len);
    const cz = w ? Math.max(0, Math.min(0.92, w.centerDeadzone ?? 0.28)) : 0;
    const dirX = len > 0.001 && mag > 0 ? cx / mag : 0;
    const dirY = len > 0.001 && mag > 0 ? cy / mag : 0;
    st.lockedActive = true;
    st.lockedOffsetNormX = cx;
    st.lockedOffsetNormY = cy;
    st.lockedHasDraggedOut = mag > Math.max(0.04, cz);
    st.lockedIsCenterHold = false;
    st.lockedPreFollowMag = mag;
    if (!preserveHoldBeforeDrag && !w?.tapTogglesHoldBeforeDrag) {
      st.holdBeforeDragActive = false;
      st.lockedHoldBeforeDrag = false;
    }
    st.rawVector = { x: cx, y: cy };
    if (mag > cz) {
      const denom = Math.max(0.01, 1 - cz);
      const scaled = Math.min(1, (mag - cz) / denom);
      st.vector = { x: dirX * scaled, y: dirY * scaled };
    } else {
      st.vector = { x: 0, y: 0 };
    }
    st.rawMag = mag;
    st.lastPreFollowMag = mag;
    st.hasDraggedOut = st.lockedHasDraggedOut;
    this.evaluateRingsForState(w, st, dirX, dirY, mag, mag);
  }

  private getPositionLockTrigger(widget?: TouchWidgetConfig | null): TouchPositionLockTrigger {
    if (!widget) return "none";
    if (
      widget.positionLockStance &&
      widget.positionLockStance !== "any" &&
      widget.positionLockStance !== this.currentStance
    ) {
      return "none";
    }
    if (
      (widget.tapTogglesAltMode || widget.doubleTapTogglesAltMode) &&
      !this.states.get(widget.id)?.altModeActive
    ) {
      return "none";
    }
    if (widget.positionLockTrigger) return widget.positionLockTrigger;
    if (widget.tapTogglesPositionLock) return "tap";
    if (widget.id === "throw_stick") return "external";
    return "none";
  }

  public isLockButtonWidget(widget?: TouchWidgetConfig | null): boolean {
    return Boolean(
      widget &&
        normalizeTouchWidgetType(widget.type) === "button" &&
        (widget.lockTargetGroup || widget.lockTargetWidgetId || widget.id === "lock_toggle_btn")
    );
  }

  private isAlwaysWithGroup(widget?: TouchWidgetConfig | null): boolean {
    return Boolean(
      widget &&
        widget.positionLockTrigger === "always" &&
        (widget.positionLockGroup || "").trim().length > 0
    );
  }

  private hasConfiguredPositionLock(widget?: TouchWidgetConfig | null): boolean {
    if (!widget || normalizeTouchWidgetType(widget.type) !== "joystick") return false;
    if (widget.positionLockTrigger === "always") return this.isAlwaysWithGroup(widget);
    if (widget.positionLockTrigger) return widget.positionLockTrigger !== "none";
    if (widget.tapTogglesPositionLock) return true;
    return widget.id === "throw_stick";
  }

  private isCandidateForLockButton(
    buttonWidget: TouchWidgetConfig,
    candidate: TouchWidgetConfig
  ): boolean {
    if (!this.hasConfiguredPositionLock(candidate)) return false;
    const normGroup =
      (buttonWidget.lockTargetGroup || "").trim().toLowerCase() ||
      (buttonWidget.lockTargetWidgetId ? "" : "aim");
    const defaultId = (buttonWidget.lockTargetWidgetId || "").trim();
    const candGroup =
      candidate.positionLockGroup !== undefined
        ? candidate.positionLockGroup.trim().toLowerCase()
        : candidate.id === "laser_stick" ||
            candidate.id === "barf_stick" ||
            candidate.id === "gun_stick" ||
            candidate.id === "throw_stick"
          ? "aim"
          : "";
    const matchesGroup =
      normGroup === "*" || (Boolean(normGroup) && candGroup === normGroup);
    const matchesFallback = Boolean(defaultId) && candidate.id === defaultId;
    return matchesGroup || matchesFallback;
  }

  public getActiveLockDragInfo(): {
    buttonWidgetId: string;
    targetWidgetId: string | null;
    x: number;
    y: number;
  } | null {
    for (const [id, st] of this.states.entries()) {
      if (!st.touching || !st.lockDragActive) continue;
      const w = this.lastWidgetsById.get(id);
      if (!this.isLockButtonWidget(w)) continue;
      return {
        buttonWidgetId: id,
        targetWidgetId: st.lockDragTargetWidgetId,
        x: st.thumbPxX,
        y: st.thumbPxY,
      };
    }
    return null;
  }

  public isWidgetLockableByActiveDrag(candidate: TouchWidgetConfig): boolean {
    const info = this.getActiveLockDragInfo();
    if (!info) return false;
    const btn = this.lastWidgetsById.get(info.buttonWidgetId);
    if (!btn) return false;
    return this.isCandidateForLockButton(btn, candidate);
  }

  private lockWidgetFromLockButton(
    buttonWidget: TouchWidgetConfig,
    targetWidgetId: string
  ): void {
    const targetWidget = this.lastWidgetsById.get(targetWidgetId);
    if (!targetWidget || !this.isCandidateForLockButton(buttonWidget, targetWidget)) return;
    const targetSt = this.getOrCreateState(targetWidget);
    if (targetWidget.tapTogglesAltMode || targetWidget.doubleTapTogglesAltMode) {
      targetSt.altModeActive = true;
    }
    const normGroup =
      this.getEffectiveLockGroup(targetWidget) ||
      (buttonWidget.lockTargetGroup || "").trim().toLowerCase() ||
      (buttonWidget.lockTargetWidgetId ? "" : "aim");
    if (normGroup) {
      this.unlockOtherWidgetsInGroup(targetWidget.id, normGroup);
      this.armedLockGroups.delete(normGroup);
    }
    targetSt.positionLockEnabled = true;
    targetSt.lockHoldProgress = 1;
    if (targetWidget.positionLockTrigger === "always") {
      targetSt.holdBeforeDragActive = true;
      targetSt.lockedHoldBeforeDrag = true;
    }
    try {
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(14);
      }
    } catch {}
  }

  private getEffectiveLockGroup(widget?: TouchWidgetConfig | null): string {
    if (!widget) return "";
    if (widget.positionLockGroup !== undefined) {
      return widget.positionLockGroup.trim().toLowerCase();
    }
    const lt = this.getPositionLockTrigger(widget);
    if (
      lt !== "none" &&
      (widget.id === "laser_stick" ||
        widget.id === "barf_stick" ||
        widget.id === "gun_stick" ||
        widget.id === "throw_stick")
    ) {
      return "aim";
    }
    return "";
  }

  private unlockOtherWidgetsInGroup(widgetId: string, group?: string): void {
    const norm = (group || "").trim().toLowerCase();
    if (!norm) return;
    for (const [otherId, otherWidget] of this.lastWidgetsById.entries()) {
      if (otherId === widgetId) continue;
      if (this.getEffectiveLockGroup(otherWidget) !== norm) continue;
      const otherSt = this.states.get(otherId);
      const wasLockedActive = Boolean(otherSt?.lockedActive);
      if (otherSt) {
        otherSt.positionLockEnabled = false;
        otherSt.lockHoldProgress = 0;
        otherSt.holdBeforeDragActive = false;
        otherSt.lockedHoldBeforeDrag = false;
      }
      if (otherWidget.positionLockTrigger === "always") {
        // Preserve sticky X/Y offset for always-locked sticks (e.g. tk_move_stick drops in place instead of snapping to center)
        continue;
      }
      if (wasLockedActive) {
        this.pendingPulseCodes.add(`Touch:${otherId}:dragCancel`);
      }
      this.clearWidgetLock(otherId);
    }
  }

  public isLockGroupArmed(group?: string): boolean {
    const norm = (group || "").trim().toLowerCase();
    return Boolean((norm && this.armedLockGroups.has(norm)) || this.armedLockGroups.has("*"));
  }

  private hasOtherLockedWidgetInGroup(widgetId: string, group?: string): boolean {
    const norm = (group || "").trim().toLowerCase();
    for (const [otherId, otherWidget] of this.lastWidgetsById.entries()) {
      if (otherId === widgetId) continue;
      if (normalizeTouchWidgetType(otherWidget.type) !== "joystick") continue;
      const otherLt = this.getPositionLockTrigger(otherWidget);
      if (otherLt === "none" || (otherLt === "always" && !this.isAlwaysWithGroup(otherWidget))) continue;
      const otherSt = this.states.get(otherId);
      if (!otherSt) continue;
      const isEffectivelyLocked =
        otherLt === "always"
          ? otherSt.positionLockEnabled
          : (otherSt.positionLockEnabled || otherSt.lockedActive);
      if (!isEffectivelyLocked) continue;
      if (this.armedLockGroups.has("*")) return true;
      if (norm && this.getEffectiveLockGroup(otherWidget) === norm) return true;
    }
    return false;
  }

  private tryTransferArmedGroupLock(
    widget?: TouchWidgetConfig | null,
    st?: LiveTouchWidgetState | null
  ): boolean {
    if (!widget || !st) return false;
    if (normalizeTouchWidgetType(widget.type) !== "joystick") return false;
    const lt = this.getPositionLockTrigger(widget);
    if (lt === "none" || (lt === "always" && !this.isAlwaysWithGroup(widget))) return false;
    if (st.positionLockEnabled) return false;

    const lockGroup = this.getEffectiveLockGroup(widget);
    if (!this.isLockGroupArmed(lockGroup) && !this.hasOtherLockedWidgetInGroup(widget.id, lockGroup)) {
      return false;
    }

    if (lockGroup) {
      this.unlockOtherWidgetsInGroup(widget.id, lockGroup);
    } else if (this.armedLockGroups.has("*")) {
      for (const [otherId, otherWidget] of this.lastWidgetsById.entries()) {
        if (otherId === widget.id) continue;
        if (normalizeTouchWidgetType(otherWidget.type) !== "joystick") continue;
        const otherLt = this.getPositionLockTrigger(otherWidget);
        if (otherLt === "none" || (otherLt === "always" && !this.isAlwaysWithGroup(otherWidget))) continue;
        const otherSt = this.states.get(otherId);
        const wasLockedActive = Boolean(otherSt?.lockedActive);
        if (otherSt) {
          otherSt.positionLockEnabled = false;
          otherSt.lockHoldProgress = 0;
          otherSt.holdBeforeDragActive = false;
          otherSt.lockedHoldBeforeDrag = false;
        }
        if (otherLt === "always") continue;
        if (wasLockedActive) {
          this.pendingPulseCodes.add(`Touch:${otherId}:dragCancel`);
        }
        this.clearWidgetLock(otherId);
      }
    }

    st.positionLockEnabled = true;
    st.lockHoldProgress = 1;
    if (lt === "always") {
      st.lockedHoldBeforeDrag = st.holdBeforeDragActive || st.lockedHoldBeforeDrag;
    }
    return true;
  }

  public getActiveLockedWidgetInGroup(
    group?: string,
    fallbackWidgetId?: string
  ): { widget: TouchWidgetConfig; state: LiveTouchWidgetState } | null {
    const normGroup = (group || "").trim().toLowerCase();
    const fallbackId = (fallbackWidgetId || "").trim();
    for (const [id, w] of this.lastWidgetsById.entries()) {
      if (normalizeTouchWidgetType(w.type) !== "joystick") continue;
      const lt = this.getPositionLockTrigger(w);
      if (lt === "none" || (lt === "always" && !this.isAlwaysWithGroup(w))) continue;
      const matchesGroup =
        normGroup === "*" || (Boolean(normGroup) && this.getEffectiveLockGroup(w) === normGroup);
      const matchesFallback = Boolean(fallbackId) && id === fallbackId;
      if (!matchesGroup && !matchesFallback) continue;
      const st = this.states.get(id);
      if (st && st.positionLockEnabled) {
        return { widget: w, state: st };
      }
    }
    return null;
  }

  private triggerLockToggleButton(buttonWidget: TouchWidgetConfig): void {
    const normGroup =
      (buttonWidget.lockTargetGroup || "").trim().toLowerCase() ||
      (buttonWidget.lockTargetWidgetId ? "" : "aim");
    const defaultId = (buttonWidget.lockTargetWidgetId || "").trim();
    const candidates: Array<{ widget: TouchWidgetConfig; state: LiveTouchWidgetState }> = [];
    for (const [id, w] of this.lastWidgetsById.entries()) {
      if (normalizeTouchWidgetType(w.type) !== "joystick") continue;
      const lt = this.getPositionLockTrigger(w);
      if (lt === "none" || (lt === "always" && !this.isAlwaysWithGroup(w))) continue;
      const matchesGroup =
        normGroup === "*" || (Boolean(normGroup) && this.getEffectiveLockGroup(w) === normGroup);
      const matchesDefault = Boolean(defaultId) && id === defaultId;
      if (!matchesGroup && !matchesDefault) continue;
      const st = this.getOrCreateState(w);
      candidates.push({ widget: w, state: st });
    }
    if (candidates.length === 0) {
      if (normGroup) {
        if (this.armedLockGroups.has(normGroup)) {
          this.armedLockGroups.delete(normGroup);
        } else {
          this.armedLockGroups.add(normGroup);
        }
      }
      return;
    }

    // Priority 1: Currently touched candidate
    const touched = candidates.find((c) => c.state.touching);
    if (touched) {
      const { widget: w, state: st } = touched;
      st.positionLockEnabled = !st.positionLockEnabled;
      st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
      if (st.positionLockEnabled) {
        if (w.positionLockTrigger === "always") {
          st.holdBeforeDragActive = true;
          st.lockedHoldBeforeDrag = true;
        }
        if (normGroup) {
          this.armedLockGroups.add(normGroup);
          this.unlockOtherWidgetsInGroup(w.id, normGroup);
        }
      } else {
        if (normGroup) {
          this.armedLockGroups.delete(normGroup);
        }
        st.holdBeforeDragActive = false;
        st.lockedHoldBeforeDrag = false;
        if (w.positionLockTrigger !== "always") {
          st.lockedActive = false;
          st.lockedOffsetNormX = 0;
          st.lockedOffsetNormY = 0;
          st.lockedHasDraggedOut = false;
          st.lockedIsCenterHold = false;
          st.lockedPreFollowMag = 0;
        }
      }
      return;
    }

    // Priority 2: Any candidate currently locked OR group is currently armed -> disarm & unlock
    const locked = candidates.find((c) =>
      c.widget.positionLockTrigger === "always"
        ? c.state.positionLockEnabled
        : (c.state.positionLockEnabled || c.state.lockedActive)
    );
    const groupArmed = Boolean(normGroup && this.armedLockGroups.has(normGroup));
    if (locked || groupArmed) {
      if (normGroup) {
        this.armedLockGroups.delete(normGroup);
      }
      if (locked) {
        const { widget: w, state: st } = locked;
        if (w.positionLockTrigger === "always") {
          st.positionLockEnabled = false;
          st.lockHoldProgress = 0;
          st.holdBeforeDragActive = false;
          st.lockedHoldBeforeDrag = false;
          return;
        }
        if (
          st.lockedActive &&
          !st.inCancelZone &&
          (st.hasDraggedOut || st.isCenterHold)
        ) {
          st.lastReleaseVector = { x: st.vector.x, y: st.vector.y };
          st.lastReleaseRingVectors = new Map();
          for (const [rId, vec] of st.ringVectors.entries()) {
            st.lastReleaseRingVectors.set(rId, { x: vec.x, y: vec.y });
          }
          this.pendingPulseCodes.add(`Touch:${w.id}:commitRelease`);
          this.pendingPulseCodes.add(
            st.hasDraggedOut ? `Touch:${w.id}:dragRelease` : `Touch:${w.id}:centerHoldRelease`
          );
        }
        this.clearWidgetLock(w.id, true);
      }
      return;
    }

    // Priority 3: None touched, none locked, not armed -> arm group WITHOUT putting a lock badge on any stick yet
    if (normGroup) {
      this.armedLockGroups.add(normGroup);
      return;
    }

    // Single-widget button with no group configured
    const single = defaultId ? candidates.find((c) => c.widget.id === defaultId) : null;
    if (single) {
      single.state.positionLockEnabled = true;
      single.state.lockHoldProgress = 1;
    }
  }

  public unlockSwitch(widgetId: string): boolean {
    const st = this.states.get(widgetId);
    if (!st || st.touching) return false;
    if (st.switchNotch <= 0 && !st.switchOn) return false;
    st.switchNotch = 0;
    st.switchVisualNotch = 0;
    st.switchOn = false;
    st.switchOnAtTouchStart = false;
    st.switchDragActive = false;
    st.switchDetentEngaged = false;
    st.switchDetentDir = 0;
    st.switchVisualOffset = 0;
    this.switchLastActiveMs.set(widgetId, performance.now());
    return true;
  }

  public clearWidgetLock(widgetId: string, clearEnabled = false): void {
    const st = this.states.get(widgetId);
    if (!st) return;
    if (clearEnabled) {
      st.positionLockEnabled = false;
    }
    st.lockedActive = false;
    st.lockHoldProgress = 0;
    st.lockedOffsetNormX = 0;
    st.lockedOffsetNormY = 0;
    st.lockedHasDraggedOut = false;
    st.lockedIsCenterHold = false;
    st.lockedPreFollowMag = 0;
    if (!st.touching) {
      st.rawMag = 0;
      st.rawVector.x = 0;
      st.rawVector.y = 0;
      st.vector.x = 0;
      st.vector.y = 0;
      st.hasDraggedOut = false;
      st.isDragging = false;
      st.isCenterHold = false;
      st.emittedCenterHoldFrame = false;
      st.holdBeforeDragActive = false;
      st.lockedHoldBeforeDrag = false;
      st.isDoubleTapHold = false;
      st.inCancelZone = false;
      st.isHold = false;
      st.lastPreFollowMag = 0;
      st.maxPointerTravelPx = 0;
      st.activeRingIds.clear();
      st.ringVectors.clear();
    }
  }

  public clearAllTouches(): void {
    this.pointerToWidgetId.clear();
    this.activeCodes.clear();
    this.prevActiveCodes.clear();
    this.pendingPulseCodes.clear();
    this.currentFramePulses.clear();
    this.analogValues.clear();
    this.armedLockGroups.clear();
    this.switchLastActiveMs.clear();
    for (const st of this.states.values()) {
      st.pointerId = null;
      st.touching = false;
      st.rawMag = 0;
      st.rawVector.x = 0;
      st.rawVector.y = 0;
      st.vector.x = 0;
      st.vector.y = 0;
      st.hasDraggedOut = false;
      st.isDragging = false;
      st.isCenterHold = false;
      st.emittedCenterHoldFrame = false;
      st.holdBeforeDragActive = false;
      st.lockedHoldBeforeDrag = false;
      st.isDoubleTapHold = false;
      st.inCancelZone = false;
      st.isHold = false;
      st.positionLockEnabled = false;
      st.lockedActive = false;
      st.lockHoldProgress = 0;
      st.wasLockOnAtTouchStart = false;
      st.lockToggledThisTouch = false;
      st.transferredLockOnTouchStart = false;
      st.lockedOffsetNormX = 0;
      st.lockedOffsetNormY = 0;
      st.lockedHasDraggedOut = false;
      st.lockedIsCenterHold = false;
      st.lockedPreFollowMag = 0;
      st.lastPreFollowMag = 0;
      st.maxPointerTravelPx = 0;
      st.activeRingIds.clear();
      st.ringVectors.clear();
      st.switchOn = false;
      st.switchOnAtTouchStart = false;
      st.switchDragActive = false;
      st.switchDetentEngaged = false;
      st.switchDetentDir = 0;
      st.switchVisualOffset = 0;
      st.switchNotch = 0;
      st.switchVisualNotch = 0;
      st.lockDragActive = false;
      st.lockDragTargetWidgetId = null;
      st.pendingDeltaPxX = 0;
      st.pendingDeltaPxY = 0;
      st.frameDelta.x = 0;
      st.frameDelta.y = 0;
      st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
      st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
      st.thumbPxX = st.basePxX;
      st.thumbPxY = st.basePxY;
    }
  }

  private isRightSideJoystick(widget?: TouchWidgetConfig | null): boolean {
    if (!widget || normalizeTouchWidgetType(widget.type) !== "joystick") return false;
    return (widget.x ?? 0.5) >= 0.5;
  }

  private preemptRightSideJoystick(
    otherWidget: TouchWidgetConfig,
    otherSt: LiveTouchWidgetState,
    now: number
  ): void {
    const prevPointerId = otherSt.pointerId;
    const otherLockTrigger = this.getPositionLockTrigger(otherWidget);
    if (otherLockTrigger === "always") {
      if (prevPointerId !== null && this.pointerToWidgetId.get(prevPointerId) === otherSt.id) {
        this.pointerToWidgetId.delete(prevPointerId);
      }
      const radiusPx = Math.max(24, (otherWidget.scale ?? 0.14) * Math.max(1, otherSt.lastContainerH));
      const offX = (otherSt.thumbPxX - otherSt.basePxX) / radiusPx;
      const offY = (otherSt.thumbPxY - otherSt.basePxY) / radiusPx;
      const offLen = Math.hypot(offX, offY);
      const cz = Math.max(0, Math.min(0.92, otherWidget.centerDeadzone ?? 0));
      const snapToCenter = otherWidget.appearance === "handleOnlyUntilActive" && cz > 0 && offLen <= cz;
      const clampedScale = offLen > 1 ? 1 / offLen : 1;
      otherSt.holdBeforeDragActive = otherSt.lockedHoldBeforeDrag;
      otherSt.lockedActive = true;
      otherSt.lockHoldProgress = otherSt.positionLockEnabled ? 1 : 0;
      if (snapToCenter) {
        otherSt.lockedOffsetNormX = 0;
        otherSt.lockedOffsetNormY = 0;
        otherSt.lockedHasDraggedOut = false;
        otherSt.lockedPreFollowMag = 0;
        otherSt.rawMag = 0;
        otherSt.rawVector = { x: 0, y: 0 };
        otherSt.vector = { x: 0, y: 0 };
        otherSt.lastPreFollowMag = 0;
        otherSt.hasDraggedOut = false;
        this.evaluateRingsForState(otherWidget, otherSt, 0, 0, 0, 0);
      } else {
        otherSt.lockedOffsetNormX = offX * clampedScale;
        otherSt.lockedOffsetNormY = offY * clampedScale;
        otherSt.lockedHasDraggedOut = otherSt.hasDraggedOut;
        otherSt.lockedPreFollowMag = otherSt.lastPreFollowMag;
      }
      otherSt.lockedIsCenterHold = otherSt.isCenterHold;
      otherSt.pointerId = null;
      otherSt.touching = false;
      otherSt.isDragging = false;
      otherSt.pendingDeltaPxX = 0;
      otherSt.pendingDeltaPxY = 0;
      if (otherWidget.snapBackOnRelease !== false) {
        otherSt.basePxX = otherSt.homeX * Math.max(1, otherSt.lastContainerW);
        otherSt.basePxY = otherSt.homeY * Math.max(1, otherSt.lastContainerH);
        otherSt.thumbPxX = otherSt.basePxX + otherSt.lockedOffsetNormX * radiusPx;
        otherSt.thumbPxY = otherSt.basePxY + otherSt.lockedOffsetNormY * radiusPx;
      }
      return;
    }

    const wasActiveHoldOrDrag = otherSt.hasDraggedOut || otherSt.isCenterHold;
    otherSt.positionLockEnabled = false;
    otherSt.lockedActive = false;
    otherSt.lockHoldProgress = 0;
    otherSt.lockedOffsetNormX = 0;
    otherSt.lockedOffsetNormY = 0;
    otherSt.lockedHasDraggedOut = false;
    otherSt.lockedIsCenterHold = false;
    otherSt.lockedPreFollowMag = 0;
    otherSt.lockedHoldBeforeDrag = false;
    if (prevPointerId !== null) {
      this.handleWidgetTouchEnd(prevPointerId, now, true);
    }
    otherSt.lastReleaseVector = { x: 0, y: 0 };
    otherSt.lastReleaseRingVectors.clear();
    if (wasActiveHoldOrDrag) {
      this.pendingPulseCodes.add(`Touch:${otherSt.id}:dragCancel`);
    }
  }

  public handleWidgetTouchStart(
    widget: TouchWidgetConfig,
    pointerId: number,
    clientX: number,
    clientY: number,
    containerRect: DOMRect,
    now: number,
    forceRecenter = false
  ): void {
    if (!widget || !widget.id) return;
    // Prevent a second finger from hijacking an already-active widget
    const st = this.getOrCreateState(widget);
    if (st.touching && st.pointerId !== null && st.pointerId !== pointerId) {
      return;
    }

    // If this pointer was somehow still mapped elsewhere, end it cleanly
    if (this.pointerToWidgetId.has(pointerId)) {
      this.handleWidgetTouchEnd(pointerId, now, true);
    }

    // Enforce single active joystick on the right side across all characters:
    // touching a new right-side joystick silently cancels the previous one without firing on-release actions.
    if (this.isRightSideJoystick(widget)) {
      for (const [otherId, otherSt] of this.states.entries()) {
        if (otherId === widget.id || !otherSt.touching) continue;
        const otherWidget = this.lastWidgetsById.get(otherId);
        if (!this.isRightSideJoystick(otherWidget)) continue;
        this.preemptRightSideJoystick(otherWidget!, otherSt, now);
      }
    }

    this.lastWidgetsById.set(widget.id, widget);
    this.pointerToWidgetId.set(pointerId, widget.id);

    const w = Math.max(1, containerRect.width);
    const h = Math.max(1, containerRect.height);
    const localX = clientX - containerRect.left;
    const localY = clientY - containerRect.top;
    const kind = normalizeTouchWidgetType(widget.type);

    st.pointerId = pointerId;
    st.touching = true;
    st.touchStartMs = now;
    st.lastPointerDownMs = now;
    st.lastClientX = clientX;
    st.lastClientY = clientY;
    st.lastContainerW = w;
    st.lastContainerH = h;
    st.homeX = widget.x ?? 0.5;
    st.homeY = widget.y ?? 0.5;
    if (kind === "joystick") {
      const doubleTapWindowMs = 340;
      st.isDoubleTapHold = !widget.tapTogglesAltMode && now - st.lastTapReleaseMs <= doubleTapWindowMs;
      if (st.isDoubleTapHold) {
        st.lastTapReleaseMs = -1e9;
      }
      st.switchOn = false;
      st.switchDragActive = false;
      st.switchDetentEngaged = false;
      st.switchDetentDir = 0;
      st.switchVisualOffset = 0;
    } else {
      st.isDoubleTapHold = false;
    }
    const radiusPx = Math.max(24, (widget.scale ?? 0.14) * h);
    const isAltButtonModeOnStart = Boolean(
      kind === "joystick" &&
        (widget.tapTogglesAltMode || widget.doubleTapTogglesAltMode) &&
        !st.altModeActive
    );
    st.maxPointerTravelPx = 0;
    const wasAlreadyLocked = st.positionLockEnabled;
    const startLockTrigger = this.getPositionLockTrigger(widget);
    st.lockToggledThisTouch = false;
    st.transferredLockOnTouchStart = false;
    if (startLockTrigger === "always") {
      st.holdBeforeDragActive = Boolean(
        st.lockedHoldBeforeDrag &&
          (st.positionLockEnabled || widget.tapTogglesHoldBeforeDrag)
      );
    } else {
      st.holdBeforeDragActive = false;
    }
    if (
      kind === "joystick" &&
      !isAltButtonModeOnStart &&
      !st.positionLockEnabled &&
      startLockTrigger !== "none" &&
      (startLockTrigger !== "always" || this.isAlwaysWithGroup(widget))
    ) {
      st.transferredLockOnTouchStart = this.tryTransferArmedGroupLock(widget, st);
    }
    st.wasLockOnAtTouchStart = Boolean(
      kind === "joystick" &&
        !isAltButtonModeOnStart &&
        startLockTrigger === "centerHold" &&
        wasAlreadyLocked
    );
    if (isAltButtonModeOnStart) {
      st.basePxX = st.homeX * w;
      st.basePxY = st.homeY * h;
      st.hasDraggedOut = false;
      st.isCenterHold = false;
      st.lastPreFollowMag = 0;
      st.lockHoldProgress = 0;
    } else if (
      kind === "joystick" &&
      (startLockTrigger === "always" || (startLockTrigger !== "none" && st.positionLockEnabled)) &&
      st.lockedActive
    ) {
      st.basePxX = localX - st.lockedOffsetNormX * radiusPx;
      st.basePxY = localY - st.lockedOffsetNormY * radiusPx;
      st.hasDraggedOut = st.lockedHasDraggedOut;
      st.isCenterHold = st.lockedIsCenterHold;
      st.lastPreFollowMag = st.lockedPreFollowMag;
      st.lockHoldProgress = startLockTrigger === "always" ? 0 : 1;
    } else if (kind === "joystick" && (widget.recenterOnTouch || forceRecenter)) {
      const margin = Math.min(radiusPx * 0.45, w * 0.15, h * 0.15);
      st.basePxX = Math.max(margin, Math.min(w - margin, localX));
      st.basePxY = Math.max(margin, Math.min(h - margin, localY));
      st.hasDraggedOut = false;
      st.isCenterHold = false;
      st.lastPreFollowMag = 0;
      st.lockHoldProgress = st.positionLockEnabled || st.wasLockOnAtTouchStart ? 1 : 0;
    } else {
      st.basePxX = st.homeX * w;
      st.basePxY = st.homeY * h;
      st.hasDraggedOut = false;
      st.isCenterHold = false;
      st.lastPreFollowMag = 0;
      st.lockHoldProgress = st.positionLockEnabled || st.wasLockOnAtTouchStart ? 1 : 0;
    }
    st.thumbPxX = localX;
    st.thumbPxY = localY;
    st.startPxX = localX;
    st.startPxY = localY;
    st.pendingDeltaPxX = 0;
    st.pendingDeltaPxY = 0;
    st.isDragging = false;
    st.emittedCenterHoldFrame = false;
    st.inCancelZone = false;
    st.isHold = false;
    st.lockDragActive = false;
    st.lockDragTargetWidgetId = null;
    st.activeRingIds.clear();
    st.ringVectors.clear();
    if (kind === "switch") {
      if ((widget.switchNotches ?? 2) >= 3) {
        st.switchOnAtTouchStart = st.switchNotch !== 0;
        st.switchDragActive = false;
        st.switchVisualNotch = st.switchNotch;
      } else {
        st.switchOnAtTouchStart = st.switchOn;
        st.switchDragActive = false;
        st.switchDetentEngaged = false;
        st.switchDetentDir = 0;
        st.switchVisualOffset = 0;
      }
    }

    this.updateWidgetGeometry(widget, st, localX, localY, w, h, now);
  }

  public handleWidgetTouchMove(
    pointerId: number,
    clientX: number,
    clientY: number,
    containerRect: DOMRect,
    now: number
  ): void {
    const widgetId = this.pointerToWidgetId.get(pointerId);
    if (!widgetId) return;
    const widget = this.lastWidgetsById.get(widgetId);
    const st = this.states.get(widgetId);
    if (!widget || !st || !st.touching) return;

    const w = Math.max(1, containerRect.width);
    const h = Math.max(1, containerRect.height);
    const localX = clientX - containerRect.left;
    const localY = clientY - containerRect.top;

    const dxClient = clientX - st.lastClientX;
    const dyClient = clientY - st.lastClientY;
    st.pendingDeltaPxX += dxClient;
    st.pendingDeltaPxY += dyClient;
    st.lastClientX = clientX;
    st.lastClientY = clientY;
    st.lastContainerW = w;
    st.lastContainerH = h;
    st.maxPointerTravelPx = Math.max(
      st.maxPointerTravelPx,
      Math.hypot(localX - st.startPxX, localY - st.startPxY)
    );

    this.updateWidgetGeometry(widget, st, localX, localY, w, h, now);
  }

  public handleWidgetTouchEnd(
    pointerId: number,
    now: number,
    isCancel = false
  ): void {
    const widgetId = this.pointerToWidgetId.get(pointerId);
    if (!widgetId) return;
    this.pointerToWidgetId.delete(pointerId);

    const widget = this.lastWidgetsById.get(widgetId);
    const st = this.states.get(widgetId);
    if (!st) return;

    const kind = widget ? normalizeTouchWidgetType(widget.type) : "button";
    const heldMs = Math.max(0, now - st.touchStartMs);
    const tapMaxMs = widget?.tapMaxMs ?? 220;
    const holdMinMs = widget?.holdMinMs ?? 220;

    if (!isCancel) {
      if (kind === "button") {
        if (this.isLockButtonWidget(widget)) {
          if (st.lockDragActive) {
            if (st.lockDragTargetWidgetId) {
              this.lockWidgetFromLockButton(widget!, st.lockDragTargetWidgetId);
            }
          } else {
            this.triggerLockToggleButton(widget!);
          }
        } else if (heldMs < tapMaxMs) {
          this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
        }
      } else if (kind === "switch") {
        if ((widget?.switchNotches ?? 2) >= 3) {
          if (st.switchNotch < 0 && widget?.switchNegativeNotchSpringBack !== false) {
            st.switchNotch = 0;
            st.switchVisualNotch = 0;
            st.switchOn = false;
          } else if (!st.switchDragActive) {
            if (st.switchOnAtTouchStart && heldMs < tapMaxMs) {
              st.switchNotch = 0;
              st.switchVisualNotch = 0;
              st.switchOn = false;
              this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
            } else if (!st.switchOnAtTouchStart) {
              st.switchNotch = 0;
              st.switchVisualNotch = 0;
              st.switchOn = false;
            } else {
              st.switchVisualNotch = st.switchNotch;
              st.switchOn = st.switchNotch > 0;
            }
          } else {
            st.switchVisualNotch = st.switchNotch;
            st.switchOn = st.switchNotch > 0;
          }
        } else if (!st.switchDragActive && heldMs < tapMaxMs) {
          this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
          if (st.switchOnAtTouchStart) {
            st.switchOn = false;
          }
        }
        st.switchDragActive = false;
        st.switchDetentEngaged = false;
        st.switchDetentDir = 0;
        st.switchVisualOffset = 0;
      } else if (kind === "joystick") {
        // Snapshot release vector & ring vectors so release-triggered actions (throw / swap) read exact release direction
        st.lastReleaseVector = { x: st.vector.x, y: st.vector.y };
        st.lastReleaseRingVectors = new Map();
        for (const [rId, vec] of st.ringVectors.entries()) {
          st.lastReleaseRingVectors.set(rId, { x: vec.x, y: vec.y });
        }

        const isAltButtonModeOnEnd = Boolean(
          (widget?.tapTogglesAltMode || widget?.doubleTapTogglesAltMode) && !st.altModeActive
        );
        const lockTrigger = this.getPositionLockTrigger(widget);
        if (isAltButtonModeOnEnd && st.switchDragActive) {
          // Releasing the spring-loaded switch simply snaps it back and stops :switchOn without firing tap/drag pulses
          st.switchOn = false;
        } else if (lockTrigger !== "none") {
          const radiusPx = Math.max(24, (widget?.scale ?? 0.14) * Math.max(1, st.lastContainerH));
          if (lockTrigger === "always") {
            const offX = (st.thumbPxX - st.basePxX) / radiusPx;
            const offY = (st.thumbPxY - st.basePxY) / radiusPx;
            const offLen = Math.hypot(offX, offY);
            const clampedScale = offLen > 1 ? 1 / offLen : 1;
            const tapMaxTravelPx = Math.max(10, radiusPx * 0.14);
            const isQuickTap = heldMs < tapMaxMs && st.maxPointerTravelPx <= tapMaxTravelPx;
            if (widget?.tapTogglesHoldBeforeDrag) {
              if (isQuickTap) {
                if (st.isDoubleTapHold) {
                  // Double-tap: cancel Tap 1's float flip and emit :doubleTap (e.g. toggle TK movement control)
                  st.lockedHoldBeforeDrag = !st.lockedHoldBeforeDrag;
                  st.holdBeforeDragActive = st.lockedHoldBeforeDrag;
                  this.pendingPulseCodes.add(`Touch:${st.id}:doubleTap`);
                  try {
                    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                      navigator.vibrate(16);
                    }
                  } catch {}
                } else {
                  st.lastTapReleaseMs = now;
                  st.lockedHoldBeforeDrag = !st.lockedHoldBeforeDrag;
                  st.holdBeforeDragActive = st.lockedHoldBeforeDrag;
                  this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                  try {
                    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                      navigator.vibrate(12);
                    }
                  } catch {}
                }
              } else {
                // Hold-before-drag momentary float drops on release unless float was already tap-toggled ON
                st.holdBeforeDragActive = st.lockedHoldBeforeDrag;
              }
            } else if (isQuickTap) {
              if (st.isDoubleTapHold) {
                this.pendingPulseCodes.add(`Touch:${st.id}:doubleTap`);
              } else {
                st.lastTapReleaseMs = now;
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
              }
              if (st.positionLockEnabled) {
                st.lockedHoldBeforeDrag = st.holdBeforeDragActive || st.lockedHoldBeforeDrag;
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup && st.lockedHoldBeforeDrag) {
                  this.unlockOtherWidgetsInGroup(st.id, lockGroup);
                }
              } else {
                st.holdBeforeDragActive = false;
                st.lockedHoldBeforeDrag = false;
              }
            } else if (st.positionLockEnabled) {
              st.lockedHoldBeforeDrag = st.holdBeforeDragActive || st.lockedHoldBeforeDrag;
              const lockGroup = this.getEffectiveLockGroup(widget);
              if (lockGroup && st.lockedHoldBeforeDrag) {
                this.unlockOtherWidgetsInGroup(st.id, lockGroup);
              }
            } else {
              st.holdBeforeDragActive = false;
              st.lockedHoldBeforeDrag = false;
            }
            st.isDoubleTapHold = false;
            st.lockedActive = true;
            st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
            const cz = Math.max(0, Math.min(0.92, widget?.centerDeadzone ?? 0));
            const snapToCenter = widget?.appearance === "handleOnlyUntilActive" && cz > 0 && offLen <= cz;
            if (snapToCenter) {
              st.lockedOffsetNormX = 0;
              st.lockedOffsetNormY = 0;
              st.lockedHasDraggedOut = false;
              st.lockedPreFollowMag = 0;
              st.rawMag = 0;
              st.rawVector = { x: 0, y: 0 };
              st.vector = { x: 0, y: 0 };
              st.lastPreFollowMag = 0;
              st.hasDraggedOut = false;
              this.evaluateRingsForState(widget, st, 0, 0, 0, 0);
            } else {
              st.lockedOffsetNormX = offX * clampedScale;
              st.lockedOffsetNormY = offY * clampedScale;
              st.lockedHasDraggedOut = st.hasDraggedOut;
              st.lockedPreFollowMag = st.lastPreFollowMag;
            }
            st.lockedIsCenterHold = st.isCenterHold;
            st.pointerId = null;
            st.touching = false;
            st.pendingDeltaPxX = 0;
            st.pendingDeltaPxY = 0;
            if (widget?.snapBackOnRelease !== false) {
              st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
              st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
              st.thumbPxX = st.basePxX + st.lockedOffsetNormX * radiusPx;
              st.thumbPxY = st.basePxY + st.lockedOffsetNormY * radiusPx;
            }
            return;
          }
          const tapMaxTravelPx = Math.max(10, radiusPx * 0.14);
          const isQuickTap = heldMs < tapMaxMs && st.maxPointerTravelPx <= tapMaxTravelPx;
          if (!isQuickTap && !st.positionLockEnabled && !st.lockToggledThisTouch && !st.inCancelZone) {
            this.tryTransferArmedGroupLock(widget, st);
          }
          if (lockTrigger === "external") {
            if (isQuickTap) {
              if (widget?.tapTogglesAltMode) {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) this.armedLockGroups.delete(lockGroup);
                this.armedLockGroups.delete("*");
                st.altModeActive = !st.altModeActive;
                st.lastTapReleaseMs = now;
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.transferredLockOnTouchStart = false;
                this.clearWidgetLock(st.id);
                st.lockedOffsetNormX = 0;
                st.lockedOffsetNormY = 0;
                st.lockedHasDraggedOut = false;
                st.lockedIsCenterHold = false;
                st.lockedPreFollowMag = 0;
              } else if (st.positionLockEnabled && st.lockedActive) {
                // Keep lock active; quick tap on the stick itself does not toggle lock when lockTrigger === "external"
                st.pointerId = null;
                st.touching = false;
                st.pendingDeltaPxX = 0;
                st.pendingDeltaPxY = 0;
                if (widget?.snapBackOnRelease !== false) {
                  st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
                  st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
                  st.thumbPxX = st.basePxX;
                  st.thumbPxY = st.basePxY;
                }
                return;
              } else {
                st.lastTapReleaseMs = now;
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
                if (!st.emittedCenterHoldFrame) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
                }
              }
            } else if (st.positionLockEnabled) {
              if (st.inCancelZone) {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) this.armedLockGroups.delete(lockGroup);
                this.armedLockGroups.delete("*");
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.lockedOffsetNormX = 0;
                st.lockedOffsetNormY = 0;
                st.lockedHasDraggedOut = false;
                st.lockedIsCenterHold = false;
                st.lockedPreFollowMag = 0;
                this.pendingPulseCodes.add(`Touch:${st.id}:dragCancel`);
              } else {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) {
                  this.unlockOtherWidgetsInGroup(st.id, lockGroup);
                }
                const offX = (st.thumbPxX - st.basePxX) / radiusPx;
                const offY = (st.thumbPxY - st.basePxY) / radiusPx;
                const offLen = Math.hypot(offX, offY);
                const clampedScale = offLen > 1 ? 1 / offLen : 1;
                st.lockedActive = true;
                st.lockHoldProgress = 1;
                st.lockedOffsetNormX = offX * clampedScale;
                st.lockedOffsetNormY = offY * clampedScale;
                st.lockedHasDraggedOut = st.hasDraggedOut;
                st.lockedIsCenterHold = st.isCenterHold;
                st.lockedPreFollowMag = st.lastPreFollowMag;
                st.pointerId = null;
                st.touching = false;
                st.pendingDeltaPxX = 0;
                st.pendingDeltaPxY = 0;
                if (widget?.snapBackOnRelease !== false) {
                  st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
                  st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
                  st.thumbPxX = st.basePxX;
                  st.thumbPxY = st.basePxY;
                }
                return;
              }
            } else if (!st.hasDraggedOut) {
              if (heldMs < tapMaxMs) {
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
              }
              if (!st.emittedCenterHoldFrame) {
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
              }
              if (heldMs >= holdMinMs || st.isCenterHold) {
                this.pendingPulseCodes.add(`Touch:${st.id}:centerHoldRelease`);
                this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
              }
              for (const rId of st.activeRingIds) {
                this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
              }
            } else if (!st.inCancelZone) {
              this.pendingPulseCodes.add(`Touch:${st.id}:dragRelease`);
              this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
              this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
              this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
              for (const rId of st.activeRingIds) {
                this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
              }
            }
          } else if (lockTrigger === "tap") {
            if (isQuickTap) {
              const wasLockEnabled = st.positionLockEnabled;
              const wasLockedActive = st.lockedActive;
              const shouldCommitThrowOnUnlock =
                wasLockEnabled &&
                wasLockedActive &&
                !st.inCancelZone &&
                (st.hasDraggedOut || st.isCenterHold);
              if (widget?.tapTogglesAltMode) {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) this.armedLockGroups.delete(lockGroup);
                this.armedLockGroups.delete("*");
                st.altModeActive = !st.altModeActive;
                st.lastTapReleaseMs = now;
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.transferredLockOnTouchStart = false;
                this.clearWidgetLock(st.id);
              } else if (st.isDoubleTapHold && widget?.doubleTapTogglesAltMode) {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) this.armedLockGroups.delete(lockGroup);
                this.armedLockGroups.delete("*");
                this.pendingPulseCodes.add(`Touch:${st.id}:doubleTap`);
                st.lastTapReleaseMs = -1e9;
                st.altModeActive = !st.altModeActive;
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.transferredLockOnTouchStart = false;
                this.clearWidgetLock(st.id);
              } else {
                st.lastTapReleaseMs = now;
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
                if (!st.emittedCenterHoldFrame) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
                }
                if (st.transferredLockOnTouchStart) {
                  // Keep the newly transferred lock active on the same quick tap
                  st.positionLockEnabled = true;
                  st.lockHoldProgress = 1;
                  st.transferredLockOnTouchStart = false;
                } else {
                  st.positionLockEnabled = !wasLockEnabled;
                  st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
                  const lockGroup = this.getEffectiveLockGroup(widget);
                  if (st.positionLockEnabled && lockGroup) {
                    this.unlockOtherWidgetsInGroup(st.id, lockGroup);
                  } else if (!st.positionLockEnabled) {
                    if (lockGroup) this.armedLockGroups.delete(lockGroup);
                    this.armedLockGroups.delete("*");
                    if (shouldCommitThrowOnUnlock) {
                      this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
                      this.pendingPulseCodes.add(
                        st.hasDraggedOut ? `Touch:${st.id}:dragRelease` : `Touch:${st.id}:centerHoldRelease`
                      );
                    }
                  }
                }
              }
              st.lockedActive = false;
              st.lockedOffsetNormX = 0;
              st.lockedOffsetNormY = 0;
              st.lockedHasDraggedOut = false;
              st.lockedIsCenterHold = false;
              st.lockedPreFollowMag = 0;
            } else if (st.positionLockEnabled) {
              if (st.inCancelZone) {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) this.armedLockGroups.delete(lockGroup);
                this.armedLockGroups.delete("*");
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.lockedOffsetNormX = 0;
                st.lockedOffsetNormY = 0;
                st.lockedHasDraggedOut = false;
                st.lockedIsCenterHold = false;
                st.lockedPreFollowMag = 0;
                this.pendingPulseCodes.add(`Touch:${st.id}:dragCancel`);
              } else {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) {
                  this.unlockOtherWidgetsInGroup(st.id, lockGroup);
                }
                const offX = (st.thumbPxX - st.basePxX) / radiusPx;
                const offY = (st.thumbPxY - st.basePxY) / radiusPx;
                const offLen = Math.hypot(offX, offY);
                const clampedScale = offLen > 1 ? 1 / offLen : 1;
                st.lockedActive = true;
                st.lockHoldProgress = 1;
                st.lockedOffsetNormX = offX * clampedScale;
                st.lockedOffsetNormY = offY * clampedScale;
                st.lockedHasDraggedOut = st.hasDraggedOut;
                st.lockedIsCenterHold = st.isCenterHold;
                st.lockedPreFollowMag = st.lastPreFollowMag;
                st.pointerId = null;
                st.touching = false;
                st.pendingDeltaPxX = 0;
                st.pendingDeltaPxY = 0;
                if (widget?.snapBackOnRelease !== false) {
                  st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
                  st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
                  st.thumbPxX = st.basePxX;
                  st.thumbPxY = st.basePxY;
                }
                return;
              }
            } else if (!st.hasDraggedOut) {
              if (heldMs < tapMaxMs) {
                this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
              }
              if (!st.emittedCenterHoldFrame) {
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
              }
              if (heldMs >= holdMinMs || st.isCenterHold) {
                this.pendingPulseCodes.add(`Touch:${st.id}:centerHoldRelease`);
                this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
              }
              for (const rId of st.activeRingIds) {
                this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
              }
            } else if (!st.inCancelZone) {
              this.pendingPulseCodes.add(`Touch:${st.id}:dragRelease`);
              this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
              this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
              this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
              for (const rId of st.activeRingIds) {
                this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
              }
            }
          } else {
            // lockTrigger === "centerHold"
            if (isQuickTap && st.positionLockEnabled) {
              if (st.transferredLockOnTouchStart) {
                st.positionLockEnabled = true;
                st.lockHoldProgress = 1;
                st.transferredLockOnTouchStart = false;
              } else {
                // Unlock & commit/release active throw WITHOUT emitting :tap (so Drop never fires)
                const shouldCommit = !st.inCancelZone && (st.hasDraggedOut || st.isCenterHold);
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) this.armedLockGroups.delete(lockGroup);
                this.armedLockGroups.delete("*");
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.lockedOffsetNormX = 0;
                st.lockedOffsetNormY = 0;
                st.lockedHasDraggedOut = false;
                st.lockedIsCenterHold = false;
                st.lockedPreFollowMag = 0;
                if (shouldCommit) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
                  this.pendingPulseCodes.add(
                    st.hasDraggedOut ? `Touch:${st.id}:dragRelease` : `Touch:${st.id}:centerHoldRelease`
                  );
                } else {
                  this.pendingPulseCodes.add(`Touch:${st.id}:dragCancel`);
                }
              }
            } else if (isQuickTap && !st.positionLockEnabled) {
              this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
              this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
              if (!st.emittedCenterHoldFrame) {
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
              }
              st.lockHoldProgress = 0;
            } else if (st.positionLockEnabled) {
              if (st.inCancelZone) {
                // Dragged back into red cancel zone & released -> cancel & unlock
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                st.lockedOffsetNormX = 0;
                st.lockedOffsetNormY = 0;
                st.lockedHasDraggedOut = false;
                st.lockedIsCenterHold = false;
                st.lockedPreFollowMag = 0;
                this.pendingPulseCodes.add(`Touch:${st.id}:dragCancel`);
              } else {
                const lockGroup = this.getEffectiveLockGroup(widget);
                if (lockGroup) {
                  this.unlockOtherWidgetsInGroup(st.id, lockGroup);
                }
                const offX = (st.thumbPxX - st.basePxX) / radiusPx;
                const offY = (st.thumbPxY - st.basePxY) / radiusPx;
                const offLen = Math.hypot(offX, offY);
                const clampedScale = offLen > 1 ? 1 / offLen : 1;
                st.lockedActive = true;
                st.lockHoldProgress = 1;
                st.lockedOffsetNormX = offX * clampedScale;
                st.lockedOffsetNormY = offY * clampedScale;
                st.lockedHasDraggedOut = st.hasDraggedOut;
                st.lockedIsCenterHold = st.isCenterHold;
                st.lockedPreFollowMag = st.lastPreFollowMag;
                st.pointerId = null;
                st.touching = false;
                st.pendingDeltaPxX = 0;
                st.pendingDeltaPxY = 0;
                if (widget?.snapBackOnRelease !== false) {
                  st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
                  st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
                  st.thumbPxX = st.basePxX;
                  st.thumbPxY = st.basePxY;
                }
                return;
              }
            } else {
              st.lockHoldProgress = 0;
              if (st.lockToggledThisTouch && !st.hasDraggedOut) {
                this.pendingPulseCodes.add(`Touch:${st.id}:dragCancel`);
              } else if (!st.hasDraggedOut) {
                if (heldMs < tapMaxMs) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
                  this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
                }
                if (!st.emittedCenterHoldFrame) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
                }
                if (heldMs >= holdMinMs || st.isCenterHold) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:centerHoldRelease`);
                  this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
                }
                for (const rId of st.activeRingIds) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
                }
              } else if (!st.inCancelZone) {
                this.pendingPulseCodes.add(`Touch:${st.id}:dragRelease`);
                this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
                this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
                for (const rId of st.activeRingIds) {
                  this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
                }
              }
            }
          }
        } else if (!st.hasDraggedOut) {
          if (heldMs < tapMaxMs) {
            if (st.isDoubleTapHold) {
              this.pendingPulseCodes.add(`Touch:${st.id}:doubleTap`);
              st.lastTapReleaseMs = -1e9;
              if (widget?.doubleTapTogglesAltMode && !widget?.tapTogglesAltMode) {
                st.altModeActive = !st.altModeActive;
                if (!st.altModeActive) {
                  st.positionLockEnabled = false;
                  this.clearWidgetLock(st.id);
                }
              }
            } else {
              this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
              this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
              st.lastTapReleaseMs = now;
              if (widget?.tapTogglesAltMode) {
                st.altModeBeforeLastTap = st.altModeActive;
                st.altModeActive = !st.altModeActive;
                st.positionLockEnabled = false;
                st.lockedActive = false;
                st.lockHoldProgress = 0;
                this.clearWidgetLock(st.id);
              }
            }
          }
          if (!st.emittedCenterHoldFrame) {
            this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
          }
          if (heldMs >= holdMinMs || st.isCenterHold) {
            this.pendingPulseCodes.add(`Touch:${st.id}:centerHoldRelease`);
            this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
          }
          for (const rId of st.activeRingIds) {
            this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
          }
        } else if (!st.inCancelZone) {
          this.pendingPulseCodes.add(`Touch:${st.id}:dragRelease`);
          this.pendingPulseCodes.add(`Touch:${st.id}:commitRelease`);
          this.pendingPulseCodes.add(`Touch:${st.id}:tapOrDragRelease`);
          this.pendingPulseCodes.add(`Touch:${st.id}:tapOrHoldOrDragRelease`);
          for (const rId of st.activeRingIds) {
            this.pendingPulseCodes.add(`Touch:${st.id}:ringRelease:${rId}`);
          }
        }
      } else if (kind === "trackpad") {
        const moveDist = Math.hypot(st.thumbPxX - st.startPxX, st.thumbPxY - st.startPxY);
        if (heldMs < tapMaxMs && moveDist < 14) {
          this.pendingPulseCodes.add(`Touch:${st.id}:tap`);
          if (now - st.lastTapReleaseMs <= 300) {
            this.pendingPulseCodes.add(`Touch:${st.id}:doubleTap`);
            st.lastTapReleaseMs = -1e9;
          } else {
            st.lastTapReleaseMs = now;
          }
        }
      }
    }

    st.pointerId = null;
    st.touching = false;
    st.rawMag = 0;
    st.rawVector = { x: 0, y: 0 };
    st.vector = { x: 0, y: 0 };
    st.hasDraggedOut = false;
    st.isDragging = false;
    st.isCenterHold = false;
    st.emittedCenterHoldFrame = false;
    st.holdBeforeDragActive = false;
    st.isDoubleTapHold = false;
    st.inCancelZone = false;
    st.isHold = false;
    st.transferredLockOnTouchStart = false;
    if (kind === "joystick") {
      st.switchOn = false;
    }
    st.switchDragActive = false;
    st.switchDetentEngaged = false;
    st.switchDetentDir = 0;
    st.switchVisualOffset = 0;
    st.lockDragActive = false;
    st.lockDragTargetWidgetId = null;
    if (!st.positionLockEnabled) {
      st.lockHoldProgress = 0;
    }
    st.lastPreFollowMag = 0;
    st.maxPointerTravelPx = 0;
    st.activeRingIds.clear();
    st.ringVectors.clear();
    st.pendingDeltaPxX = 0;
    st.pendingDeltaPxY = 0;

    if (widget?.snapBackOnRelease !== false) {
      st.basePxX = st.homeX * Math.max(1, st.lastContainerW);
      st.basePxY = st.homeY * Math.max(1, st.lastContainerH);
      st.thumbPxX = st.basePxX;
      st.thumbPxY = st.basePxY;
    }
  }

  /**
   * Transfers an active finger/pointer from one joystick widget to another in-place
   * (preserving base/thumb position so mutating Roll <-> Walk mid-press never jumps).
   */
  public transferActivePointer(
    fromWidgetId: string,
    toWidget: TouchWidgetConfig,
    containerRect: DOMRect,
    now: number
  ): boolean {
    if (!fromWidgetId || !toWidget || !toWidget.id || fromWidgetId === toWidget.id) {
      return false;
    }
    const fromSt = this.states.get(fromWidgetId);
    if (!fromSt || !fromSt.touching || fromSt.pointerId === null) {
      return false;
    }
    const pointerId = fromSt.pointerId;
    const toSt = this.getOrCreateState(toWidget);
    if (toSt.touching && toSt.pointerId !== null && toSt.pointerId !== pointerId) {
      return false;
    }

    const w = Math.max(1, containerRect.width);
    const h = Math.max(1, containerRect.height);
    const localX = fromSt.lastClientX - containerRect.left;
    const localY = fromSt.lastClientY - containerRect.top;

    this.lastWidgetsById.set(toWidget.id, toWidget);
    this.pointerToWidgetId.set(pointerId, toWidget.id);

    // Copy active touch geometry & timing in-place
    toSt.pointerId = pointerId;
    toSt.touching = true;
    toSt.touchStartMs = fromSt.touchStartMs;
    toSt.lastPointerDownMs = fromSt.lastPointerDownMs;
    toSt.lastClientX = fromSt.lastClientX;
    toSt.lastClientY = fromSt.lastClientY;
    toSt.lastContainerW = w;
    toSt.lastContainerH = h;
    toSt.homeX = toWidget.x ?? toSt.homeX;
    toSt.homeY = toWidget.y ?? toSt.homeY;
    toSt.basePxX = fromSt.basePxX;
    toSt.basePxY = fromSt.basePxY;
    toSt.thumbPxX = fromSt.thumbPxX;
    toSt.thumbPxY = fromSt.thumbPxY;
    toSt.startPxX = fromSt.startPxX;
    toSt.startPxY = fromSt.startPxY;
    toSt.maxPointerTravelPx = fromSt.maxPointerTravelPx;
    toSt.hasDraggedOut = fromSt.hasDraggedOut;
    toSt.isDragging = fromSt.isDragging;
    toSt.isDoubleTapHold = fromSt.isDoubleTapHold;
    toSt.isCenterHold = false;
    toSt.emittedCenterHoldFrame = false;
    toSt.inCancelZone = false;
    toSt.isHold = fromSt.isHold;
    toSt.activeRingIds.clear();
    toSt.ringVectors.clear();

    // Clear source widget cleanly
    fromSt.pointerId = null;
    fromSt.touching = false;
    fromSt.rawMag = 0;
    fromSt.rawVector = { x: 0, y: 0 };
    fromSt.vector = { x: 0, y: 0 };
    fromSt.hasDraggedOut = false;
    fromSt.isDragging = false;
    fromSt.isCenterHold = false;
    fromSt.emittedCenterHoldFrame = false;
    fromSt.isDoubleTapHold = false;
    fromSt.inCancelZone = false;
    fromSt.isHold = false;
    fromSt.lastPreFollowMag = 0;
    fromSt.maxPointerTravelPx = 0;
    fromSt.activeRingIds.clear();
    fromSt.ringVectors.clear();

    this.updateWidgetGeometry(toWidget, toSt, localX, localY, w, h, now);
    return true;
  }

  private updateWidgetGeometry(
    widget: TouchWidgetConfig,
    st: LiveTouchWidgetState,
    localX: number,
    localY: number,
    containerW: number,
    containerH: number,
    now: number
  ): void {
    const kind = normalizeTouchWidgetType(widget.type);
    const heldMs = Math.max(0, now - st.touchStartMs);
    const holdMinMs = widget.holdMinMs ?? 220;
    st.isHold = heldMs >= holdMinMs;

    if (kind === "trackpad") {
      st.thumbPxX = localX;
      st.thumbPxY = localY;
      const sens = widget.sensitivity ?? 1.0;
      const denom = Math.max(40, containerH * 0.25);
      st.rawVector = {
        x: Math.max(-1, Math.min(1, ((localX - st.startPxX) / denom) * sens)),
        y: Math.max(-1, Math.min(1, ((localY - st.startPxY) / denom) * sens)),
      };
      st.vector = { ...st.rawVector };
      st.rawMag = Math.min(1, Math.hypot(st.rawVector.x, st.rawVector.y));
      st.isDragging = Math.hypot(localX - st.startPxX, localY - st.startPxY) > 10;
      return;
    }

    if (kind === "button") {
      if (this.isLockButtonWidget(widget)) {
        const radiusPx = Math.max(22, (widget.scale ?? 0.085) * containerH);
        const dragStartPx = Math.max(10, radiusPx * 0.35);
        const dist = Math.hypot(localX - st.startPxX, localY - st.startPxY);
        if (dist >= dragStartPx) {
          st.lockDragActive = true;
        }
        if (st.lockDragActive) {
          st.thumbPxX = localX;
          st.thumbPxY = localY;
          let bestId: string | null = null;
          let bestDist = Infinity;
          for (const cand of this.lastWidgetsById.values()) {
            if (!cand || !cand.id) continue;
            if (this.visibleWidgetIds.size > 0 && !this.visibleWidgetIds.has(cand.id)) continue;
            if (!this.isCandidateForLockButton(widget, cand)) continue;
            const candSt = this.states.get(cand.id);
            const cx = candSt?.touching ? candSt.basePxX : (cand.x ?? 0.5) * containerW;
            const cy = candSt?.touching ? candSt.basePxY : (cand.y ?? 0.5) * containerH;
            const candRadiusPx = Math.max(24, (cand.scale ?? 0.14) * containerH);
            const candHandleRadiusPx = Math.max(7, candRadiusPx * (cand.handleScale ?? 0.42));
            const hitRadiusPx = Math.max(candHandleRadiusPx + 26, candRadiusPx * 0.68);
            const d = Math.hypot(localX - cx, localY - cy);
            if (d <= hitRadiusPx && d < bestDist) {
              bestDist = d;
              bestId = cand.id;
            }
          }
          if (bestId !== st.lockDragTargetWidgetId) {
            st.lockDragTargetWidgetId = bestId;
            if (bestId) {
              try {
                if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                  navigator.vibrate(10);
                }
              } catch {}
            }
          }
        } else {
          st.thumbPxX = st.basePxX;
          st.thumbPxY = st.basePxY;
          st.lockDragTargetWidgetId = null;
        }
      } else {
        st.thumbPxX = st.basePxX;
        st.thumbPxY = st.basePxY;
      }
      return;
    }

    if (kind === "switch") {
      const notchCount = Math.max(2, Math.round(widget.switchNotches ?? 2));
      const isHorizontal = widget.switchAxis === "horizontal";

      if (notchCount >= 3) {
        const radiusPx = Math.max(20, (widget.scale ?? 0.068) * containerH);
        const trackMult = widget.switchTrackLength ?? 2.5;
        const halfSpanPx = Math.max(38, radiusPx * Math.max(1.1, trackMult - 1.0) * 0.92);
        const totalSpanPx = halfSpanPx * 2;
        const hasNeg = Boolean(widget.switchNegativeNotch);
        const minNotch = hasNeg ? -1 : 0;
        const maxNotch = notchCount - 1;
        const stepPx = totalSpanPx / (notchCount - 1);
        if (!st.switchDragActive) {
          const dragStartPx = Math.max(10, radiusPx * 0.25);
          if (!st.switchOnAtTouchStart) {
            const progressPx = isHorizontal ? localX - st.startPxX : st.startPxY - localY;
            const started = hasNeg ? Math.abs(progressPx) >= dragStartPx : progressPx >= dragStartPx;
            if (started) {
              st.switchDragActive = true;
              st.switchNotch = 0;
              st.switchOn = false;
            } else {
              st.thumbPxX = st.basePxX;
              st.thumbPxY = st.basePxY;
              return;
            }
          } else {
            const axisDelta = isHorizontal ? localX - st.startPxX : localY - st.startPxY;
            if (Math.abs(axisDelta) >= dragStartPx) {
              st.switchDragActive = true;
            } else {
              return;
            }
          }
        }
        const rawNotch = isHorizontal
          ? (localX - st.basePxX) / stepPx
          : (st.basePxY - localY) / stepPx;
        const t = Math.max(minNotch, Math.min(maxNotch, rawNotch));
        let nextNotch = Math.max(minNotch, Math.min(maxNotch, st.switchNotch));
        while (nextNotch < maxNotch && t >= nextNotch + 0.52) nextNotch++;
        while (nextNotch > minNotch && t <= nextNotch - 0.52) nextNotch--;
        if (nextNotch !== st.switchNotch) {
          st.switchNotch = nextNotch;
          st.switchOn = nextNotch > 0;
          try {
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(nextNotch !== 0 ? 12 : 8);
            }
          } catch {}
        } else {
          st.switchOn = st.switchNotch > 0;
        }
        if (widget.switchSnapInPlace) {
          st.switchVisualNotch = st.switchNotch;
        } else {
          const delta = t - st.switchNotch;
          const pull = Math.sign(delta) * Math.pow(Math.min(1, Math.abs(delta) / 0.52), 1.35) * 0.28;
          st.switchVisualNotch = Math.max(minNotch, Math.min(maxNotch, st.switchNotch + pull));
        }
        st.thumbPxX = isHorizontal ? st.basePxX + st.switchVisualNotch * stepPx : st.basePxX;
        st.thumbPxY = isHorizontal ? st.basePxY : st.basePxY - st.switchVisualNotch * stepPx;
        return;
      }

      const radiusPx = Math.max(22, (widget.scale ?? 0.085) * containerH);
      const slideMode = widget.switchSlideMode || "directional";
      const axisDelta = isHorizontal ? localX - st.startPxX : localY - st.startPxY;
      const dragStartPx = Math.max(10, radiusPx * 0.24);
      const engageThresh = 0.62;
      const disengageThresh = 0.32;

      if (slideMode === "directional") {
        // Vertical: OFF -> drag UP (-1) to turn ON; ON -> drag DOWN (+1) to turn OFF
        // Horizontal: OFF -> drag RIGHT (+1) to turn ON; ON -> drag LEFT (-1) to turn OFF
        const validDir = st.switchOnAtTouchStart
          ? (isHorizontal ? -1 : 1)
          : (isHorizontal ? 1 : -1);
        const progressPx = axisDelta * validDir;
        const throwPx = Math.max(44, radiusPx * (widget.switchTrackLength ?? 2.2) * 0.85);

        if (progressPx >= dragStartPx) {
          st.switchDragActive = true;
        }
        if (!st.switchDragActive) {
          st.switchVisualOffset = 0;
          st.switchDetentEngaged = false;
          st.switchDetentDir = 0;
          st.thumbPxX = st.basePxX;
          st.thumbPxY = st.basePxY;
          return;
        }

        st.switchDetentDir = validDir;
        const rawNorm = Math.max(0, Math.min(1, progressPx / throwPx));
        if (!st.switchDetentEngaged && rawNorm >= engageThresh) {
          st.switchDetentEngaged = true;
          st.switchOn = !st.switchOnAtTouchStart;
          try {
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(12);
            }
          } catch {}
        } else if (st.switchDetentEngaged && rawNorm <= disengageThresh) {
          st.switchDetentEngaged = false;
          st.switchOn = st.switchOnAtTouchStart;
          try {
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(8);
            }
          } catch {}
        }

        const visualFrac = st.switchDetentEngaged
          ? 1.0
          : widget.switchSnapInPlace
            ? 0
            : Math.pow(Math.min(1, rawNorm / engageThresh), 1.35) * 0.48;
        st.switchVisualOffset = validDir * visualFrac;
        st.thumbPxX = isHorizontal ? st.basePxX + st.switchVisualOffset * throwPx : st.basePxX;
        st.thumbPxY = isHorizontal ? st.basePxY : st.basePxY + st.switchVisualOffset * throwPx;
        return;
      }

      const halfThrowPx = Math.max(36, radiusPx * (widget.switchTrackLength ?? 2.2) * 0.55);

      if (Math.abs(axisDelta) >= dragStartPx) {
        st.switchDragActive = true;
      }
      if (!st.switchDragActive) {
        st.switchVisualOffset = 0;
        st.switchDetentEngaged = false;
        st.switchDetentDir = 0;
        st.thumbPxX = st.basePxX;
        st.thumbPxY = st.basePxY;
        return;
      }

      const rawNorm = Math.max(-1, Math.min(1, axisDelta / halfThrowPx));
      const absNorm = Math.abs(rawNorm);

      if (!st.switchDetentEngaged && absNorm >= engageThresh) {
        st.switchDetentEngaged = true;
        st.switchDetentDir = rawNorm < 0 ? -1 : 1;
        st.switchOn = !st.switchOnAtTouchStart;
        try {
          if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
            navigator.vibrate(12);
          }
        } catch {}
      } else if (st.switchDetentEngaged) {
        if (absNorm <= disengageThresh || (rawNorm !== 0 && Math.sign(rawNorm) !== st.switchDetentDir)) {
          st.switchDetentEngaged = false;
          st.switchDetentDir = 0;
          st.switchOn = st.switchOnAtTouchStart;
          try {
            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(8);
            }
          } catch {}
        }
      }

      st.switchVisualOffset = st.switchDetentEngaged
        ? st.switchDetentDir
        : widget.switchSnapInPlace
          ? 0
          : Math.sign(rawNorm) * Math.pow(Math.min(1, absNorm / engageThresh), 1.35) * 0.48;
      st.thumbPxX = isHorizontal ? st.basePxX + st.switchVisualOffset * halfThrowPx : st.basePxX;
      st.thumbPxY = isHorizontal ? st.basePxY : st.basePxY + st.switchVisualOffset * halfThrowPx;
      return;
    }

    // Joystick geometry & follow-drag logic
    const radiusPx = Math.max(24, (widget.scale ?? 0.14) * containerH);
    let dx = localX - st.basePxX;
    let dy = localY - st.basePxY;
    let dist = Math.hypot(dx, dy);
    const preFollowDist = dist;

    if ((widget.tapTogglesAltMode || widget.doubleTapTogglesAltMode) && !st.altModeActive) {
      // Button mode: suppress joystick rings/vectors; optionally drive a directional spring-loaded switch
      st.rawMag = 0;
      st.rawVector = { x: 0, y: 0 };
      st.vector = { x: 0, y: 0 };
      st.lastPreFollowMag = 0;
      st.isDragging = false;
      st.isCenterHold = false;
      st.inCancelZone = false;
      st.activeRingIds.clear();
      st.ringVectors.clear();

      const springDir = widget.buttonModeSpringSwitch || "none";
      if (springDir !== "none") {
        const handleRadiusPx = Math.max(7, radiusPx * (widget.handleScale ?? 0.42));
        const isHorizontal = springDir === "left" || springDir === "right";
        const dirSign = springDir === "down" || springDir === "right" ? 1 : -1;
        const axisDelta = isHorizontal ? localX - st.startPxX : localY - st.startPxY;
        const progressPx = axisDelta * dirSign;
        const dragStartPx = Math.max(10, handleRadiusPx * 0.42);
        const throwPx = Math.max(48, handleRadiusPx * 2.2);

        if (progressPx >= dragStartPx) {
          st.switchDragActive = true;
          st.hasDraggedOut = true;
        }
        if (st.switchDragActive) {
          st.switchDetentDir = dirSign;
          const rawNorm = Math.max(0, Math.min(1, progressPx / throwPx));
          const engageThresh = 0.62;
          const disengageThresh = 0.32;
          if (!st.switchDetentEngaged && rawNorm >= engageThresh) {
            st.switchDetentEngaged = true;
            st.switchOn = true;
            try {
              if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                navigator.vibrate(12);
              }
            } catch {}
          } else if (st.switchDetentEngaged && rawNorm <= disengageThresh) {
            st.switchDetentEngaged = false;
            st.switchOn = false;
            try {
              if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                navigator.vibrate(8);
              }
            } catch {}
          }
          const visualFrac = st.switchDetentEngaged
            ? 1.0
            : widget.switchSnapInPlace
              ? 0
              : Math.pow(Math.min(1, rawNorm / engageThresh), 1.35) * 0.48;
          st.switchVisualOffset = dirSign * visualFrac;
          st.thumbPxX = isHorizontal ? st.basePxX + st.switchVisualOffset * throwPx : st.basePxX;
          st.thumbPxY = isHorizontal ? st.basePxY : st.basePxY + st.switchVisualOffset * throwPx;
        } else {
          st.hasDraggedOut = false;
          st.switchOn = false;
          st.switchDetentEngaged = false;
          st.switchDetentDir = 0;
          st.switchVisualOffset = 0;
          st.thumbPxX = st.basePxX;
          st.thumbPxY = st.basePxY;
        }
      } else {
        st.hasDraggedOut = false;
        st.switchOn = false;
        st.switchDragActive = false;
        st.switchDetentEngaged = false;
        st.switchDetentDir = 0;
        st.switchVisualOffset = 0;
        st.thumbPxX = st.basePxX;
        st.thumbPxY = st.basePxY;
      }
      return;
    }

    if (widget.followDrag) {
      const followThresholdPx = radiusPx * Math.max(0.25, widget.followDragThreshold ?? 1.0);
      if (dist > followThresholdPx && dist > 0.001) {
        const excess = dist - followThresholdPx;
        const dirX = dx / dist;
        const dirY = dy / dist;
        const nextBaseX = st.basePxX + dirX * excess;
        const nextBaseY = st.basePxY + dirY * excess;
        const margin = Math.min(radiusPx * 0.5, containerW * 0.15, containerH * 0.15);
        st.basePxX = Math.max(margin, Math.min(containerW - margin, nextBaseX));
        st.basePxY = Math.max(margin, Math.min(containerH - margin, nextBaseY));
        dx = localX - st.basePxX;
        dy = localY - st.basePxY;
        dist = Math.hypot(dx, dy);
      }
    }

    const clampedDist = Math.min(radiusPx, dist);
    const dirX = dist > 0.001 ? dx / dist : 0;
    const dirY = dist > 0.001 ? dy / dist : 0;
    st.thumbPxX = st.basePxX + dirX * clampedDist;
    st.thumbPxY = st.basePxY + dirY * clampedDist;

    const rawMag = Math.min(1, dist / radiusPx);
    const preFollowMag = preFollowDist / radiusPx;
    st.rawMag = rawMag;
    st.lastPreFollowMag = preFollowMag;
    st.rawVector = {
      x: dirX * rawMag,
      y: dirY * rawMag,
    };

    const cz = Math.max(0, Math.min(0.92, widget.centerDeadzone ?? 0.28));
    if (rawMag > cz) {
      st.hasDraggedOut = true;
      st.isDragging = true;
      st.isCenterHold = false;
      st.inCancelZone = false;
      const denom = Math.max(0.01, 1 - cz);
      const scaled = Math.min(1, (rawMag - cz) / denom);
      st.vector = { x: dirX * scaled, y: dirY * scaled };
    } else {
      st.vector = { x: 0, y: 0 };
      st.isDragging = false;
      if (st.hasDraggedOut && widget.enableDragCancel !== false) {
        st.inCancelZone = true;
      } else {
        st.inCancelZone = false;
        if (!st.hasDraggedOut && heldMs >= holdMinMs) {
          st.isCenterHold = true;
        }
      }
    }

    if (
      st.touching &&
      !st.positionLockEnabled &&
      !st.lockToggledThisTouch &&
      (st.hasDraggedOut || (st.isCenterHold && !st.wasLockOnAtTouchStart))
    ) {
      this.tryTransferArmedGroupLock(widget, st);
    }

    // Evaluate all configured rings (overlapping rings allowed, including inner=0 outer=1 alongside [0..cz]!)
    this.evaluateRingsForState(widget, st, dirX, dirY, rawMag, preFollowMag);
  }

  public stepFrame(now: number, widgets: TouchWidgetConfig[]): TouchExecutionState {
    // Sync widget definitions and prune obsolete IDs
    const currentIds = new Set<string>();
    this.lastWidgetsById.clear();
    for (const w of widgets || []) {
      if (!w || !w.id) continue;
      currentIds.add(w.id);
      this.lastWidgetsById.set(w.id, w);
      this.getOrCreateState(w);
    }

    // Rotate active/pulse code sets
    this.prevActiveCodes = new Set(this.activeCodes);
    this.currentFramePulses = new Set(this.pendingPulseCodes);
    this.pendingPulseCodes.clear();

    this.activeCodes.clear();
    this.analogValues.clear();

    for (const w of widgets || []) {
      if (!w || !w.id) continue;
      const st = this.getOrCreateState(w);
      const kind = normalizeTouchWidgetType(w.type);

      // Keep frame delta cleanly consumed once per frame
      if (kind === "trackpad") {
        const sens = w.sensitivity ?? 1.0;
        const scale = Math.max(120, st.lastContainerH);
        st.frameDelta = {
          x: (st.pendingDeltaPxX / scale) * sens,
          y: (st.pendingDeltaPxY / scale) * sens,
        };
        st.pendingDeltaPxX = 0;
        st.pendingDeltaPxY = 0;
      } else {
        st.frameDelta = { x: 0, y: 0 };
      }

      const isVirtuallyActive =
        st.touching ||
        (kind === "joystick" && st.lockedActive) ||
        (kind === "switch" && (st.switchOn || st.switchNotch !== 0 || (w.switchNotches ?? 2) >= 3));
      if (!isVirtuallyActive) continue;

      if (st.touching) {
        const heldMs = Math.max(0, now - st.touchStartMs);
        const holdMinMs = w.holdMinMs ?? 220;
        st.isHold = heldMs >= holdMinMs;
      }

      if (kind === "button") {
        this.activeCodes.add(`Touch:${w.id}:press`);
        this.analogValues.set(`Touch:${w.id}:press`, 1.0);
        if (st.isHold) {
          this.activeCodes.add(`Touch:${w.id}:hold`);
          this.analogValues.set(`Touch:${w.id}:hold`, 1.0);
        }
      } else if (kind === "switch") {
        const notchCount = Math.max(2, Math.round(w.switchNotches ?? 2));
        if (notchCount >= 3) {
          const isInstantButtonHold =
            w.switchAppearance !== "full" &&
            st.touching &&
            !st.switchDragActive &&
            st.switchNotch === 0;
          if (isInstantButtonHold) {
            this.activeCodes.add(`Touch:${w.id}:touch`);
            this.analogValues.set(`Touch:${w.id}:touch`, 1.0);
            this.activeCodes.add(`Touch:${w.id}:notch:1`);
            this.analogValues.set(`Touch:${w.id}:notch:1`, 1.0);
            this.activeCodes.add(`Touch:${w.id}:switchOn`);
            this.analogValues.set(`Touch:${w.id}:switchOn`, 0.5);
            this.activeCodes.add(`Touch:${w.id}:press`);
            this.analogValues.set(`Touch:${w.id}:press`, 0.5);
          } else {
            const minNotch = w.switchNegativeNotch ? -1 : 0;
            const curNotch = Math.max(minNotch, Math.min(notchCount - 1, st.switchNotch));
            if (st.touching) {
              this.activeCodes.add(`Touch:${w.id}:touch`);
              this.analogValues.set(`Touch:${w.id}:touch`, 1.0);
            }
            this.activeCodes.add(`Touch:${w.id}:notch:${curNotch}`);
            this.analogValues.set(`Touch:${w.id}:notch:${curNotch}`, 1.0);
            if (curNotch > 0) {
              const level = curNotch / (notchCount - 1);
              this.activeCodes.add(`Touch:${w.id}:switchOn`);
              this.analogValues.set(`Touch:${w.id}:switchOn`, level);
              this.activeCodes.add(`Touch:${w.id}:press`);
              this.analogValues.set(`Touch:${w.id}:press`, level);
            }
          }
        } else {
          if (st.touching) {
            this.activeCodes.add(`Touch:${w.id}:touch`);
            this.analogValues.set(`Touch:${w.id}:touch`, 1.0);
            if (st.isHold && !st.switchDragActive) {
              this.activeCodes.add(`Touch:${w.id}:hold`);
              this.analogValues.set(`Touch:${w.id}:hold`, 1.0);
            }
          }
          if (st.switchOn) {
            this.activeCodes.add(`Touch:${w.id}:switchOn`);
            this.analogValues.set(`Touch:${w.id}:switchOn`, 1.0);
          }
          if (st.switchOn || (st.touching && !st.switchDragActive)) {
            this.activeCodes.add(`Touch:${w.id}:press`);
            this.analogValues.set(`Touch:${w.id}:press`, 1.0);
          }
        }
      } else if (kind === "joystick") {
        // Re-check centerHold time threshold and centerHold position-lock pie progress even when finger stays stationary
        if (st.touching) {
          const heldMs = Math.max(0, now - st.touchStartMs);
          const holdMinMs = w.holdMinMs ?? 220;
          const cz = Math.max(0, Math.min(0.92, w.centerDeadzone ?? 0.28));
          const rPx = Math.max(24, (w.scale ?? 0.14) * Math.max(1, st.lastContainerH));
          const holdStillPx = Math.max(10, rPx * 0.14);
          const lockTrigger = this.getPositionLockTrigger(w);
          const isInActiveAltOrStdMode =
            !(w.tapTogglesAltMode || w.doubleTapTogglesAltMode) || st.altModeActive;
          if (
            lockTrigger === "external" &&
            st.positionLockEnabled &&
            st.lockedActive &&
            st.hasDraggedOut &&
            isInActiveAltOrStdMode &&
            st.maxPointerTravelPx <= holdStillPx &&
            heldMs >= Math.max(holdMinMs, w.tapMaxMs ?? 220)
          ) {
            // Holding a locked external-lock stick still recenters it to middle (facing direction) without unlocking
            st.basePxX = st.thumbPxX;
            st.basePxY = st.thumbPxY;
            st.hasDraggedOut = false;
            st.isDragging = false;
            st.isCenterHold = true;
            st.inCancelZone = false;
            st.rawMag = 0;
            st.rawVector = { x: 0, y: 0 };
            st.vector = { x: 0, y: 0 };
            st.lastPreFollowMag = 0;
            st.activeRingIds.clear();
            st.ringVectors.clear();
            st.lockedOffsetNormX = 0;
            st.lockedOffsetNormY = 0;
            st.lockedHasDraggedOut = false;
            st.lockedIsCenterHold = true;
            st.lockedPreFollowMag = 0;
            try {
              if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                navigator.vibrate(14);
              }
            } catch {}
          }
          if (
            !w.tapTogglesHoldBeforeDrag &&
            !st.holdBeforeDragActive &&
            st.maxPointerTravelPx <= holdStillPx &&
            heldMs >= holdMinMs
          ) {
            st.holdBeforeDragActive = true;
            if (holdMinMs > 0) {
              try {
                if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
                  navigator.vibrate(12);
                }
              } catch {}
            }
          }
          if (!st.hasDraggedOut && st.rawMag <= cz && heldMs >= holdMinMs) {
            st.isCenterHold = true;
          }
          if (
            !st.positionLockEnabled &&
            !st.lockToggledThisTouch &&
            (this.isAlwaysWithGroup(w)
              ? st.holdBeforeDragActive
              : (st.hasDraggedOut || (st.isCenterHold && !st.wasLockOnAtTouchStart)))
          ) {
            this.tryTransferArmedGroupLock(w, st);
          }
          if (lockTrigger === "centerHold") {
            const radiusPx = Math.max(24, (w.scale ?? 0.14) * Math.max(1, st.lastContainerH));
            const holdStillPx = Math.max(12, radiusPx * 0.16);
            const lockMs = Math.max(240, w.centerHoldLockMs ?? 420);
            const startFillMs = Math.min(120, lockMs * 0.3);
            if (!st.wasLockOnAtTouchStart && !st.lockToggledThisTouch && !st.positionLockEnabled) {
              if (!st.hasDraggedOut && st.rawMag <= cz) {
                st.lockHoldProgress = Math.max(
                  0,
                  Math.min(1, (heldMs - startFillMs) / Math.max(80, lockMs - startFillMs))
                );
                if (heldMs >= lockMs) {
                  st.lockToggledThisTouch = true;
                  st.positionLockEnabled = true;
                  st.lockHoldProgress = 1;
                  const lockGroup = this.getEffectiveLockGroup(w);
                  if (lockGroup) {
                    this.unlockOtherWidgetsInGroup(w.id, lockGroup);
                  }
                }
              } else {
                st.lockHoldProgress = 0;
              }
            } else if (st.wasLockOnAtTouchStart && !st.lockToggledThisTouch) {
              const holdingStill = st.maxPointerTravelPx <= holdStillPx;
              if (holdingStill) {
                const frac = Math.max(
                  0,
                  Math.min(1, (heldMs - startFillMs) / Math.max(80, lockMs - startFillMs))
                );
                st.lockHoldProgress = 1 - frac;
                if (heldMs >= lockMs) {
                  st.lockToggledThisTouch = true;
                  st.positionLockEnabled = false;
                  st.lockedActive = false;
                  st.lockHoldProgress = 0;
                  st.lockedOffsetNormX = 0;
                  st.lockedOffsetNormY = 0;
                  st.lockedHasDraggedOut = false;
                  st.lockedIsCenterHold = false;
                  st.lockedPreFollowMag = 0;
                  const lockGroup = this.getEffectiveLockGroup(w);
                  if (lockGroup) {
                    this.armedLockGroups.delete(lockGroup);
                    this.unlockOtherWidgetsInGroup(w.id, lockGroup);
                  }
                  this.armedLockGroups.delete("*");
                }
              } else {
                st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
              }
            } else {
              st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
            }
          } else {
            st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
          }
        } else if (st.lockedActive) {
          st.lockHoldProgress = st.positionLockEnabled ? 1 : 0;
        }

        this.activeCodes.add(`Touch:${w.id}:touch`);
        this.analogValues.set(`Touch:${w.id}:touch`, 1.0);
        if (
          (st.touching && st.holdBeforeDragActive) ||
          (!st.touching && st.lockedHoldBeforeDrag && (st.positionLockEnabled || w.tapTogglesHoldBeforeDrag))
        ) {
          this.activeCodes.add(`Touch:${w.id}:holdBeforeDrag`);
          this.analogValues.set(`Touch:${w.id}:holdBeforeDrag`, 1.0);
        }
        if (st.touching && st.isDoubleTapHold) {
          this.activeCodes.add(`Touch:${w.id}:doubleTapHold`);
          this.analogValues.set(`Touch:${w.id}:doubleTapHold`, 1.0);
        }
        if ((w.tapTogglesAltMode || w.doubleTapTogglesAltMode) && !st.altModeActive) {
          if (st.touching && st.switchOn) {
            this.activeCodes.add(`Touch:${w.id}:switchOn`);
            this.analogValues.set(`Touch:${w.id}:switchOn`, 1.0);
          } else if (
            st.touching &&
            !st.switchDragActive &&
            now - st.touchStartMs >= Math.max(w.holdMinMs ?? 220, w.tapMaxMs ?? 220)
          ) {
            this.activeCodes.add(`Touch:${w.id}:hold`);
            this.analogValues.set(`Touch:${w.id}:hold`, 1.0);
          }
          continue;
        }
        if (st.isCenterHold && !st.hasDraggedOut) {
          st.emittedCenterHoldFrame = true;
          this.activeCodes.add(`Touch:${w.id}:centerHold`);
          this.analogValues.set(`Touch:${w.id}:centerHold`, 1.0);
          this.activeCodes.add(`Touch:${w.id}:tapOrHoldOrDragRelease`);
          this.analogValues.set(`Touch:${w.id}:tapOrHoldOrDragRelease`, 1.0);
        }
        if (st.isDragging) {
          this.activeCodes.add(`Touch:${w.id}:drag`);
          this.analogValues.set(`Touch:${w.id}:drag`, st.rawMag);
        }
        if (st.inCancelZone) {
          this.activeCodes.add(`Touch:${w.id}:dragCancel`);
          this.analogValues.set(`Touch:${w.id}:dragCancel`, 1.0);
        }
        if (((st.isCenterHold && !st.hasDraggedOut) || st.isDragging) && !st.inCancelZone) {
          this.activeCodes.add(`Touch:${w.id}:holdOrDrag`);
          this.analogValues.set(`Touch:${w.id}:holdOrDrag`, st.isDragging ? st.rawMag : 1.0);
        }
        for (const rId of st.activeRingIds) {
          this.activeCodes.add(`Touch:${w.id}:ring:${rId}`);
          const rVec = st.ringVectors.get(rId);
          this.analogValues.set(
            `Touch:${w.id}:ring:${rId}`,
            rVec ? Math.min(1, Math.hypot(rVec.x, rVec.y)) : 1.0
          );
        }
        for (const r of w.rings || []) {
          if (!r || !r.id) continue;
          if (st.activeRingIds.has(r.id) || (st.isCenterHold && !st.hasDraggedOut)) {
            this.activeCodes.add(`Touch:${w.id}:ringOrCenterHold:${r.id}`);
            this.analogValues.set(`Touch:${w.id}:ringOrCenterHold:${r.id}`, 1.0);
          }
        }
      } else if (kind === "trackpad") {
        this.activeCodes.add(`Touch:${w.id}:touch`);
        this.analogValues.set(`Touch:${w.id}:touch`, 1.0);
        if (
          (st.touching && st.holdBeforeDragActive) ||
          (!st.touching && st.lockedHoldBeforeDrag && (st.positionLockEnabled || w.tapTogglesHoldBeforeDrag))
        ) {
          this.activeCodes.add(`Touch:${w.id}:holdBeforeDrag`);
          this.analogValues.set(`Touch:${w.id}:holdBeforeDrag`, 1.0);
        }
        if (st.touching && st.isDoubleTapHold) {
          this.activeCodes.add(`Touch:${w.id}:doubleTapHold`);
          this.analogValues.set(`Touch:${w.id}:doubleTapHold`, 1.0);
        }
        if ((w.tapTogglesAltMode || w.doubleTapTogglesAltMode) && !st.altModeActive) {
          const depositHoldMinMs = Math.max(w.holdMinMs ?? 220, w.tapMaxMs ?? 220);
          if (st.touching && now - st.touchStartMs >= depositHoldMinMs) {
            this.activeCodes.add(`Touch:${w.id}:hold`);
            this.analogValues.set(`Touch:${w.id}:hold`, 1.0);
          }
          continue;
        }
        if (st.isHold) {
          this.activeCodes.add(`Touch:${w.id}:hold`);
          this.analogValues.set(`Touch:${w.id}:hold`, 1.0);
        }
      }
    }

    // Merge one-frame release/tap pulses into activeCodes so clean-press down/hold checks fire accurately
    for (const pulse of this.currentFramePulses) {
      this.activeCodes.add(pulse);
      this.analogValues.set(pulse, 1.0);
    }

    const activeSnapshot = this.activeCodes;
    const prevSnapshot = this.prevActiveCodes;
    const pulsesSnapshot = this.currentFramePulses;
    const analogSnapshot = this.analogValues;
    const statesMap = this.states;
    const widgetsMap = this.lastWidgetsById;

    return {
      isDown: (code: string) => activeSnapshot.has(code),
      justPressed: (code: string) =>
        pulsesSnapshot.has(code) || (activeSnapshot.has(code) && !prevSnapshot.has(code)),
      justReleased: (code: string) =>
        !activeSnapshot.has(code) && prevSnapshot.has(code) && !pulsesSnapshot.has(code),
      getValue: (code: string) => analogSnapshot.get(code) ?? (activeSnapshot.has(code) ? 1.0 : 0.0),
      getVector: (code: string): Vector2D => {
        const parsed = parseTouchSignalCode(code);
        if (!parsed) return { x: 0, y: 0 };
        const st = statesMap.get(parsed.widgetId);
        if (!st) return { x: 0, y: 0 };
        const activeStick = st.touching || st.lockedActive;
        // On release-pulse frame (e.g. Swap on dragRelease), fall back to preserved release vector
        const useRelease = !activeStick && (
          pulsesSnapshot.has(`Touch:${parsed.widgetId}:dragRelease`) ||
          pulsesSnapshot.has(`Touch:${parsed.widgetId}:commitRelease`)
        );
        if (parsed.kind === "rawVector") {
          return activeStick ? { ...st.rawVector } : { x: 0, y: 0 };
        }
        if (parsed.kind === "ringVec" && parsed.ringId) {
          const src = activeStick
            ? st.ringVectors.get(parsed.ringId)
            : useRelease
              ? st.lastReleaseRingVectors.get(parsed.ringId)
              : undefined;
          return src ? { ...src } : { x: 0, y: 0 };
        }
        if (parsed.kind === "vector") {
          const src = activeStick ? st.vector : useRelease ? st.lastReleaseVector : undefined;
          return src ? { ...src } : { x: 0, y: 0 };
        }
        if (parsed.kind === "delta") {
          return { ...st.frameDelta };
        }
        return { x: 0, y: 0 };
      },
      getDelta: (code: string): Vector2D => {
        const parsed = parseTouchSignalCode(code);
        if (!parsed) return { x: 0, y: 0 };
        const st = statesMap.get(parsed.widgetId);
        return st ? { ...st.frameDelta } : { x: 0, y: 0 };
      },
      isWidgetInCancelZone: (widgetId: string) => Boolean(statesMap.get(widgetId)?.inCancelZone),
      isWidgetDragging: (widgetId: string) => Boolean(statesMap.get(widgetId)?.isDragging),
      hasWidgetDraggedOut: (widgetId: string) => {
        const st = statesMap.get(widgetId);
        if (!st) return false;
        const w = widgetsMap.get(widgetId);
        if (w && (w.tapTogglesAltMode || w.doubleTapTogglesAltMode) && !st.altModeActive) {
          return false;
        }
        return Boolean(st.hasDraggedOut);
      },
      isWidgetCenterHold: (widgetId: string) =>
        Boolean(statesMap.get(widgetId)?.isCenterHold && !statesMap.get(widgetId)?.hasDraggedOut),
      isWidgetTouching: (widgetId: string) =>
        Boolean(statesMap.get(widgetId)?.touching || statesMap.get(widgetId)?.lockedActive),
      isWidgetPhysicallyTouching: (widgetId: string) =>
        Boolean(statesMap.get(widgetId)?.touching),
      getActiveCodes: () => new Set(activeSnapshot),
    };
  }

  public isCharacterRingEnabled(widget?: TouchWidgetConfig | null): boolean {
    return isTouchCharacterRingEnabled(widget);
  }

  public getActiveCharacterRings(
    widgets: TouchWidgetConfig[],
    centerRingScale?: number
  ): TouchCharacterRingIndicator[] {
    const out: TouchCharacterRingIndicator[] = [];
    const screenRadiusFraction =
      typeof centerRingScale === "number" && Number.isFinite(centerRingScale) && centerRingScale > 0
        ? Math.max(0.08, Math.min(0.49, centerRingScale))
        : DEFAULT_TOUCH_CENTER_RING_SCALE;
    const isLeftSideWidget = (w: TouchWidgetConfig): boolean =>
      w.activationZone === "leftHalf" ||
      w.activationZone === "leftSide" ||
      (w.activationZone !== "rightHalf" &&
        w.activationZone !== "rightSide" &&
        (w.x ?? 0.5) < 0.5);
    let hasLeftRing = false;
    let hasRightRing = false;
    for (const w of widgets) {
      if (!w || !w.id || !this.isCharacterRingEnabled(w)) continue;
      if (isLeftSideWidget(w)) {
        hasLeftRing = true;
      } else {
        hasRightRing = true;
      }
    }
    const useSideBySide = hasLeftRing && hasRightRing;
    for (const w of widgets) {
      if (!w || !w.id || !this.isCharacterRingEnabled(w)) continue;
      const st = this.states.get(w.id);
      if ((w.tapTogglesAltMode || w.doubleTapTogglesAltMode) && !st?.altModeActive) continue;
      // Show while actively touching: sticks without drag-cancel (e.g. Speed Ball roll stick) appear as soon as deflected
      const showWhenDeflected = w.enableDragCancel === false;
      if (!st || !st.touching || (!st.hasDraggedOut && !(showWhenDeflected && st.rawMag > 0.04))) continue;

      const rawRings = (w.rings || []).filter((r) => Boolean(r && r.id));
      const mappedRings = rawRings.map((r) => {
        const { inner, outer, edgeOnly } = getNormalizedRingBounds(r);
        return {
          id: r.id,
          inner,
          outer,
          color: r.color || w.color || "#38bdf8",
          edgeOnly: Boolean(edgeOnly),
          active: st.activeRingIds.has(r.id),
        };
      });

      const isEdgeActive = mappedRings.some((r) => r.edgeOnly && r.active) || st.rawMag >= 0.985;

      let cursorIcon = getWidgetIcon(w);
      let cursorColor = w.color || "#38bdf8";
      if (st.inCancelZone) {
        cursorIcon = "❌";
        cursorColor = "#ef4444";
      } else {
        const activePairs = rawRings
          .map((src, idx) => ({ src, mapped: mappedRings[idx] }))
          .filter((p) => p.mapped.active);

        const edgeMatch = activePairs.find((p) => p.mapped.edgeOnly);
        if (edgeMatch) {
          cursorIcon = edgeMatch.src.icon?.trim() || DEFAULT_RING_ICONS_BY_ID[edgeMatch.src.id] || cursorIcon;
          cursorColor = edgeMatch.mapped.color;
        } else {
          const isDeadzoneRing = (id: string) => id === "ring_cancel" || id.endsWith("_deadzone");
          const nonDz = activePairs
            .filter((p) => !isDeadzoneRing(p.src.id))
            .sort((a, b) => (a.mapped.outer - a.mapped.inner) - (b.mapped.outer - b.mapped.inner));
          const withIcon = nonDz.find((p) => Boolean(p.src.icon?.trim() || DEFAULT_RING_ICONS_BY_ID[p.src.id]));
          const chosen = withIcon || nonDz[0] || activePairs[0];
          if (chosen) {
            cursorIcon = chosen.src.icon?.trim() || DEFAULT_RING_ICONS_BY_ID[chosen.src.id] || cursorIcon;
            cursorColor = chosen.mapped.color;
          }
        }
      }

      out.push({
        widgetId: w.id,
        slot: useSideBySide ? (isLeftSideWidget(w) ? "left" : "right") : "center",
        color: w.color || "#38bdf8",
        screenRadiusFraction,
        rawX: st.rawVector.x,
        rawY: st.rawVector.y,
        rawMag: st.rawMag,
        centerDeadzone: Math.max(0, Math.min(0.92, w.centerDeadzone ?? 0.28)),
        enableDragCancel: w.enableDragCancel !== false,
        inCancelZone: Boolean(st.inCancelZone),
        isEdgeActive,
        cursorIcon,
        cursorColor,
        rings: mappedRings,
      });
    }
    return out;
  }

  public getActiveSwitchStageIndicators(
    widgets: TouchWidgetConfig[],
    now: number = performance.now()
  ): TouchSwitchStageIndicator[] {
    const out: TouchSwitchStageIndicator[] = [];
    const FADE_MS = 450;
    const defaultIcons = ["⏸", "🛞", "⚡"];
    const defaultColors = ["#94a3b8", "#38bdf8", "#f59e0b"];
    const defaultLabels = ["OFF", "ACCEL", "MAX"];

    for (const w of widgets || []) {
      if (!w || !w.id || normalizeTouchWidgetType(w.type) !== "switch") continue;
      const notchCount = Math.max(2, Math.round(w.switchNotches ?? 2));
      if (notchCount < 3) continue;
      const st = this.states.get(w.id);
      if (!st) continue;

      const hasNeg = Boolean(w.switchNegativeNotch);
      const minNotch = hasNeg ? -1 : 0;
      const maxNotch = notchCount - 1;
      const latchedNotch = Math.max(minNotch, Math.min(maxNotch, st.switchNotch));
      const isMomentaryHold = Boolean(
        w.switchAppearance !== "full" && st.touching && !st.switchDragActive && latchedNotch === 0
      );
      const activeNotch = isMomentaryHold ? 1 : latchedNotch;
      const isDragging = Boolean(st.touching && st.switchDragActive);
      const isLocked = !st.touching && latchedNotch !== 0;
      const isActiveNow = st.touching || latchedNotch !== 0;

      let fadeAlpha = 1;
      if (isActiveNow) {
        this.switchLastActiveMs.set(w.id, now);
      } else {
        const lastMs = this.switchLastActiveMs.get(w.id) ?? -1e9;
        const elapsed = now - lastMs;
        if (elapsed < 0 || elapsed >= FADE_MS) continue;
        fadeAlpha = Math.max(0, 1 - elapsed / FADE_MS);
      }

      const notches: TouchSwitchStageIndicator["notches"] = [];
      for (let idx = minNotch; idx <= maxNotch; idx++) {
        if (idx < 0) {
          notches.push({
            index: idx,
            icon: w.switchNegativeNotchIcon || "🛑",
            color: w.switchNegativeNotchColor || "#ef4444",
            label: (w.switchNegativeNotchLabel || "BRAKE").toUpperCase(),
          });
        } else if (idx === 1) {
          notches.push({
            index: idx,
            icon: (w.icon && w.icon.trim()) || w.switchNotchIcons?.[1] || defaultIcons[1],
            color: w.switchNotchColors?.[1] || w.color || defaultColors[1],
            label: defaultLabels[1],
          });
        } else {
          notches.push({
            index: idx,
            icon: w.switchNotchIcons?.[idx] || defaultIcons[idx] || String(idx),
            color: w.switchNotchColors?.[idx] || defaultColors[idx] || w.color || "#38bdf8",
            label: defaultLabels[idx] || `STAGE ${idx}`,
          });
        }
      }

      out.push({
        widgetId: w.id,
        activeNotch,
        latchedNotch,
        minNotch,
        maxNotch,
        isTouching: Boolean(st.touching),
        isDragging,
        isLocked,
        isMomentaryHold,
        fadeAlpha,
        notches,
      });
    }
    return out;
  }
}
