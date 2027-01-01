import type { Character } from "../../character/Character.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import type { GameObject } from "../../engine/GameObject.js";
import type { TouchWidgetConfig } from "../../input/schema/ControlSchemaTypes.js";
import {
  TouchControlsRuntime,
  isWidgetVisibleForCharacter,
} from "../../input/touch/TouchControlsRuntime.js";
import {
  getNormalizedRingBounds,
  getWidgetIcon,
  normalizeTouchWidgetType,
  parseTouchSignalCode,
} from "../../input/touch/TouchSignalCatalog.js";

interface WidgetDomNodes {
  kind: string;
  root: HTMLElement;
  base?: HTMLElement;
  ringsLayer?: HTMLElement;
  ringEls?: Map<string, HTMLElement>;
  deadzoneEl?: HTMLElement;
  handle?: HTMLElement;
  handleIcon?: HTMLElement;
  lockPieRing?: HTMLElement;
  lockBadge?: HTMLElement;
  detentNeg?: HTMLElement;
  detentMid?: HTMLElement;
  detentPos?: HTMLElement;
  detentSub?: HTMLElement;
  springTrack?: HTMLElement;
  springDetent?: HTMLElement;
  dragPuck?: HTMLElement;
  lastRingSignature?: string;
}

/**
 * Live multi-touch mobile controls overlay rendered on top of the game viewport.
 * NOTE: Intentionally NEVER renders widget `name` text (names are builder-only).
 */
export class TouchControlsOverlay {
  private static styleCache = new WeakMap<HTMLElement, Record<string, string>>();
  private static textCache = new WeakMap<HTMLElement, string>();

  private static setStyle(el: HTMLElement, prop: string, value: string): void {
    let cache = TouchControlsOverlay.styleCache.get(el);
    if (!cache) {
      cache = Object.create(null) as Record<string, string>;
      TouchControlsOverlay.styleCache.set(el, cache);
    }
    if (cache[prop] === value) return;
    cache[prop] = value;
    (el.style as any)[prop] = value;
  }

  private static setText(el: HTMLElement, value: string): void {
    if (TouchControlsOverlay.textCache.get(el) === value) return;
    TouchControlsOverlay.textCache.set(el, value);
    el.textContent = value;
  }

  private container: HTMLElement;
  private overlayEl: HTMLElement;
  private runtime: TouchControlsRuntime;
  private visible = false;
  private mouseEmulationEnabled = false;
  private activeMousePointerId: number | null = null;
  private readonly MOUSE_TOUCH_POINTER_ID = -100;
  private nodes: Map<string, WidgetDomNodes> = new Map();
  private zoneEls: Map<string, HTMLElement> = new Map();
  private lastWidgets: TouchWidgetConfig[] = [];
  private activeWidgetsById: Map<string, TouchWidgetConfig> = new Map();
  private lastStanceCharId: string | null = null;
  private lastLocomotionMode: string | null = null;
  private lastSeededTkTargetId: string | null = null;
  private lastTkMovementSuppressed = false;
  private cachedOverlayRect: DOMRect | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private readonly invalidateOverlayRect = () => {
    this.cachedOverlayRect = null;
  };

  constructor(container: HTMLElement, runtime: TouchControlsRuntime) {
    this.container = container;
    this.runtime = runtime;

    this.overlayEl = document.createElement("div");
    this.overlayEl.id = "touch-controls-overlay";
    this.overlayEl.style.cssText = [
      "position: absolute",
      "inset: 0",
      "z-index: 40",
      "pointer-events: none",
      "user-select: none",
      "-webkit-user-select: none",
      "touch-action: none",
      "overflow: hidden",
      "contain: layout style",
      "display: none",
    ].join(";");
    this.container.appendChild(this.overlayEl);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(this.invalidateOverlayRect);
      this.resizeObserver.observe(this.overlayEl);
    }
    window.addEventListener("resize", this.invalidateOverlayRect);
    window.addEventListener("orientationchange", this.invalidateOverlayRect);
    window.addEventListener("scroll", this.invalidateOverlayRect, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this.invalidateOverlayRect);
      window.visualViewport.addEventListener("scroll", this.invalidateOverlayRect);
    }

    this.bindTouchListeners();
  }

  private getOverlayRect(forceRefresh = false): DOMRect {
    if (
      !forceRefresh &&
      this.cachedOverlayRect &&
      this.cachedOverlayRect.width > 0 &&
      this.cachedOverlayRect.height > 0
    ) {
      return this.cachedOverlayRect;
    }
    const rect = this.overlayEl.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.cachedOverlayRect = rect;
    }
    return rect;
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setMouseEmulation(enabled: boolean): void {
    this.mouseEmulationEnabled = enabled;
    if (!enabled && this.activeMousePointerId !== null) {
      const pid = this.activeMousePointerId;
      this.activeMousePointerId = null;
      this.runtime.handleWidgetTouchEnd(pid, performance.now(), true);
    }
  }

  public setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.overlayEl.style.display = visible ? "block" : "none";
    if (visible) {
      this.invalidateOverlayRect();
    } else {
      this.activeMousePointerId = null;
      this.lastStanceCharId = null;
      this.lastLocomotionMode = null;
      this.runtime.clearAllTouches();
    }
  }

  public destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener("resize", this.invalidateOverlayRect);
    window.removeEventListener("orientationchange", this.invalidateOverlayRect);
    window.removeEventListener("scroll", this.invalidateOverlayRect);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", this.invalidateOverlayRect);
      window.visualViewport.removeEventListener("scroll", this.invalidateOverlayRect);
    }
    this.overlayEl.remove();
    this.nodes.clear();
    this.zoneEls.clear();
  }

  private getZoneCss(zone: string): { left: string; top: string; width: string; height: string } | null {
    switch (zone) {
      case "leftHalf":
        return { left: "0%", top: "0%", width: "50%", height: "100%" };
      case "rightHalf":
        return { left: "50%", top: "0%", width: "50%", height: "100%" };
      case "leftSide":
        return { left: "0%", top: "0%", width: "38%", height: "100%" };
      case "rightSide":
        return { left: "62%", top: "0%", width: "38%", height: "100%" };
      case "fullScreen":
        return { left: "0%", top: "0%", width: "100%", height: "100%" };
      default:
        return null;
    }
  }

  private ensureZoneEl(widget: TouchWidgetConfig): HTMLElement {
    let el = this.zoneEls.get(widget.id);
    if (!el) {
      el = document.createElement("div");
      el.dataset.zoneWidgetId = widget.id;
      el.style.cssText = [
        "position: absolute",
        "pointer-events: auto",
        "touch-action: none",
        "background: transparent",
        "z-index: 1",
      ].join(";");
      el.addEventListener(
        "touchstart",
        (e: TouchEvent) => {
          if (!this.visible) return;
          const latestWidget = this.activeWidgetsById.get(widget.id);
          if (!latestWidget) return;
          if (e.cancelable) e.preventDefault();
          const rect = this.getOverlayRect(true);
          const now = performance.now();
          if (e.changedTouches.length > 0) {
            const t = e.changedTouches[0];
            this.runtime.handleWidgetTouchStart(latestWidget, t.identifier, t.clientX, t.clientY, rect, now, true);
          }
        },
        { passive: false }
      );
      el.addEventListener("mousedown", (e: MouseEvent) => {
        if (!this.visible || !this.mouseEmulationEnabled || e.button !== 0) return;
        const latestWidget = this.activeWidgetsById.get(widget.id);
        if (!latestWidget) return;
        e.preventDefault();
        e.stopPropagation();
        this.activeMousePointerId = this.MOUSE_TOUCH_POINTER_ID;
        const rect = this.getOverlayRect(true);
        this.runtime.handleWidgetTouchStart(
          latestWidget,
          this.MOUSE_TOUCH_POINTER_ID,
          e.clientX,
          e.clientY,
          rect,
          performance.now(),
          true
        );
      });
      this.overlayEl.insertBefore(el, this.overlayEl.firstChild);
      this.zoneEls.set(widget.id, el);
    }
    return el;
  }

  private bindTouchListeners(): void {
    const onTouchMove = (e: TouchEvent) => {
      if (!this.visible) return;
      const rect = this.getOverlayRect(false);
      const now = performance.now();
      let handled = false;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (this.runtime.getState(this.findWidgetIdByPointer(t.identifier) || "")) {
          this.runtime.handleWidgetTouchMove(t.identifier, t.clientX, t.clientY, rect, now);
          handled = true;
        }
      }
      if (handled && e.cancelable) {
        e.preventDefault();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const now = performance.now();
      const isCancel = e.type === "touchcancel";
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        this.runtime.handleWidgetTouchEnd(t.identifier, now, isCancel);
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!this.visible || !this.mouseEmulationEnabled || this.activeMousePointerId === null) return;
      const rect = this.getOverlayRect(false);
      this.runtime.handleWidgetTouchMove(
        this.activeMousePointerId,
        e.clientX,
        e.clientY,
        rect,
        performance.now()
      );
    };

    const onMouseUp = (e: MouseEvent) => {
      if (this.activeMousePointerId === null || e.button !== 0) return;
      const pid = this.activeMousePointerId;
      this.activeMousePointerId = null;
      this.runtime.handleWidgetTouchEnd(pid, performance.now(), false);
    };

    const onBlur = () => {
      if (this.activeMousePointerId === null) return;
      const pid = this.activeMousePointerId;
      this.activeMousePointerId = null;
      this.runtime.handleWidgetTouchEnd(pid, performance.now(), true);
    };

    window.addEventListener("touchmove", onTouchMove, { passive: false });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("blur", onBlur);
  }

  private findWidgetIdByPointer(pointerId: number): string | null {
    for (const w of this.lastWidgets) {
      const st = this.runtime.getState(w.id);
      if (st && st.touching && st.pointerId === pointerId) return w.id;
    }
    return null;
  }

  private createDragPuck(): HTMLDivElement {
    const dragPuck = document.createElement("div");
    dragPuck.style.cssText = [
      "position: absolute",
      "left: 0",
      "top: 0",
      "border-radius: 999px",
      "pointer-events: none",
      "transform: translate3d(0, 0, 0) translate(-50%, -50%)",
      "will-change: transform",
      "display: none",
      "align-items: center",
      "justify-content: center",
      "box-sizing: border-box",
      "z-index: 26",
      "line-height: 1",
      "user-select: none",
    ].join(";");
    dragPuck.textContent = "🔒";
    return dragPuck;
  }

  private createWidgetDom(widget: TouchWidgetConfig): WidgetDomNodes {
    const kind = normalizeTouchWidgetType(widget.type);
    const root = document.createElement("div");
    root.dataset.widgetId = widget.id;
    root.style.cssText = [
      "position: absolute",
      "left: 0",
      "top: 0",
      `z-index: ${kind === "button" ? "15" : "10"}`,
      "pointer-events: auto",
      "touch-action: none",
      "box-sizing: border-box",
      "transform: translate(-50%, -50%)",
    ].join(";");

    root.addEventListener(
      "touchstart",
      (e: TouchEvent) => {
        if (!this.visible) return;
        const latestWidget = this.activeWidgetsById.get(widget.id);
        if (!latestWidget) return;
        e.stopPropagation();
        if (e.cancelable) e.preventDefault();
        const rect = this.getOverlayRect(true);
        const now = performance.now();
        if (e.changedTouches.length > 0) {
          const t = e.changedTouches[0];
          this.runtime.handleWidgetTouchStart(latestWidget, t.identifier, t.clientX, t.clientY, rect, now);
        }
      },
      { passive: false }
    );
    root.addEventListener("mousedown", (e: MouseEvent) => {
      if (!this.visible || !this.mouseEmulationEnabled || e.button !== 0) return;
      const latestWidget = this.activeWidgetsById.get(widget.id);
      if (!latestWidget) return;
      e.preventDefault();
      e.stopPropagation();
      this.activeMousePointerId = this.MOUSE_TOUCH_POINTER_ID;
      const rect = this.getOverlayRect(true);
      this.runtime.handleWidgetTouchStart(
        latestWidget,
        this.MOUSE_TOUCH_POINTER_ID,
        e.clientX,
        e.clientY,
        rect,
        performance.now()
      );
    });

    const nodes: WidgetDomNodes = { kind, root };

    if (kind === "joystick") {
      const base = document.createElement("div");
      base.style.cssText = [
        "position: absolute",
        "left: 0",
        "top: 0",
        "z-index: 11",
        "border-radius: 999px",
        "pointer-events: none",
        "box-sizing: border-box",
        "transform: translate3d(0, 0, 0) translate(-50%, -50%)",
        "will-change: transform",
        "border: 1.5px solid rgba(255,255,255,0.22)",
        "background: transparent",
      ].join(";");

      const ringsLayer = document.createElement("div");
      ringsLayer.style.cssText = "position:absolute;inset:0;pointer-events:none;border-radius:999px;";
      base.appendChild(ringsLayer);

      const deadzoneEl = document.createElement("div");
      deadzoneEl.style.cssText = [
        "position: absolute",
        "left: 50%",
        "top: 50%",
        "transform: translate(-50%, -50%)",
        "border-radius: 999px",
        "border: 1px dashed rgba(255,255,255,0.28)",
        "pointer-events: none",
        "box-sizing: border-box",
      ].join(";");
      base.appendChild(deadzoneEl);

      const lockPieRing = document.createElement("div");
      lockPieRing.style.cssText = [
        "position: absolute",
        "inset: -7px",
        "border-radius: 999px",
        "pointer-events: none",
        "display: none",
        "box-sizing: border-box",
        "-webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 5px), #000 calc(100% - 4.5px))",
        "mask: radial-gradient(farthest-side, transparent calc(100% - 5px), #000 calc(100% - 4.5px))",
      ].join(";");
      base.appendChild(lockPieRing);

      const handle = document.createElement("div");
      handle.style.cssText = [
        "position: absolute",
        "left: 0",
        "top: 0",
        "z-index: 12",
        "border-radius: 999px",
        "pointer-events: none",
        "transform: translate3d(0, 0, 0) translate(-50%, -50%)",
        "will-change: transform",
        "display: flex",
        "align-items: center",
        "justify-content: center",
        "box-sizing: border-box",
        "box-shadow: 0 4px 14px rgba(0,0,0,0.45)",
        "transition: border-color 0.08s linear, background-color 0.08s linear",
      ].join(";");

      const handleIcon = document.createElement("span");
      handleIcon.style.cssText = "line-height:1;pointer-events:none;user-select:none;";
      handle.appendChild(handleIcon);

      const lockBadge = document.createElement("span");
      lockBadge.textContent = "🔒";
      lockBadge.style.cssText = [
        "position: absolute",
        "right: -3px",
        "bottom: -3px",
        "border-radius: 999px",
        "background: rgba(15, 23, 42, 0.92)",
        "border: 1.5px solid rgba(255, 255, 255, 0.7)",
        "display: none",
        "align-items: center",
        "justify-content: center",
        "line-height: 1",
        "pointer-events: none",
        "user-select: none",
        "box-sizing: border-box",
        "box-shadow: 0 2px 6px rgba(0, 0, 0, 0.55)",
      ].join(";");
      handle.appendChild(lockBadge);

      const springTrack = document.createElement("div");
      springTrack.style.cssText = [
        "position: absolute",
        "border-radius: 999px",
        "pointer-events: none",
        "box-sizing: border-box",
        "transform: translate(-50%, -50%)",
        "border: 1.5px solid rgba(255,255,255,0.32)",
        "background: transparent",
        "display: none",
        "z-index: 11",
        "transition: border-color 0.08s linear, box-shadow 0.08s linear",
      ].join(";");
      const springDetent = document.createElement("div");
      springDetent.style.cssText = [
        "position: absolute",
        "width: 8px",
        "height: 8px",
        "border-radius: 999px",
        "transform: translate(-50%, -50%)",
        "border: 1.5px solid rgba(255,255,255,0.4)",
        "background: transparent",
        "pointer-events: none",
        "box-sizing: border-box",
        "transition: border-color 0.08s linear, background-color 0.08s linear, box-shadow 0.08s linear",
      ].join(";");
      springTrack.appendChild(springDetent);

      this.overlayEl.appendChild(base);
      this.overlayEl.appendChild(springTrack);
      this.overlayEl.appendChild(handle);

      nodes.base = base;
      nodes.springTrack = springTrack;
      nodes.springDetent = springDetent;
      nodes.ringsLayer = ringsLayer;
      nodes.ringEls = new Map();
      nodes.deadzoneEl = deadzoneEl;
      nodes.handle = handle;
      nodes.handleIcon = handleIcon;
      nodes.lockPieRing = lockPieRing;
      nodes.lockBadge = lockBadge;
    } else if (kind === "button") {
      root.style.borderRadius = "999px";
      root.style.display = "flex";
      root.style.alignItems = "center";
      root.style.justifyContent = "center";
      root.style.boxShadow = "0 4px 14px rgba(0,0,0,0.42)";
      const iconEl = document.createElement("span");
      iconEl.style.cssText = "line-height:1;pointer-events:none;user-select:none;";
      root.appendChild(iconEl);
      nodes.handleIcon = iconEl;
      if (this.runtime.isLockButtonWidget(widget)) {
        const dragPuck = this.createDragPuck();
        this.overlayEl.appendChild(dragPuck);
        nodes.dragPuck = dragPuck;
      }
    } else if (kind === "switch") {
      // Hollow pill track (revealed only when dragging or switchAppearance === "full")
      const track = document.createElement("div");
      track.style.cssText = [
        "position: absolute",
        "border-radius: 999px",
        "pointer-events: none",
        "box-sizing: border-box",
        "transform: translate(-50%, -50%)",
        "border: 1.5px solid rgba(255,255,255,0.28)",
        "background: transparent",
        "display: none",
        "z-index: 11",
        "transition: border-color 0.08s linear, box-shadow 0.08s linear",
      ].join(";");

      const mkDetent = () => {
        const d = document.createElement("div");
        d.style.cssText = [
          "position: absolute",
          "width: 8px",
          "height: 8px",
          "border-radius: 999px",
          "transform: translate(-50%, -50%)",
          "border: 1.5px solid rgba(255,255,255,0.35)",
          "background: transparent",
          "pointer-events: none",
          "box-sizing: border-box",
          "transition: border-color 0.08s linear, background-color 0.08s linear, box-shadow 0.08s linear",
        ].join(";");
        return d;
      };
      const detentNeg = mkDetent();
      const detentMid = mkDetent();
      detentMid.style.display = "none";
      const detentPos = mkDetent();
      const detentSub = mkDetent();
      detentSub.style.display = "none";
      track.appendChild(detentNeg);
      track.appendChild(detentMid);
      track.appendChild(detentPos);
      track.appendChild(detentSub);
      this.overlayEl.appendChild(track);

      // Circular knob (looks just like a circular button when idle/tapping/holding)
      const handle = document.createElement("div");
      handle.style.cssText = [
        "position: absolute",
        "border-radius: 999px",
        "pointer-events: none",
        "transform: translate3d(-50%, -50%, 0)",
        "will-change: transform",
        "display: flex",
        "align-items: center",
        "justify-content: center",
        "box-sizing: border-box",
        "box-shadow: 0 4px 14px rgba(0,0,0,0.42)",
        "z-index: 12",
        "transition: transform 0.11s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.08s linear, background-color 0.08s linear, box-shadow 0.08s linear",
      ].join(";");
      const handleIcon = document.createElement("span");
      handleIcon.style.cssText = "line-height:1;pointer-events:none;user-select:none;";
      handle.appendChild(handleIcon);
      this.overlayEl.appendChild(handle);

      nodes.base = track;
      nodes.detentNeg = detentNeg;
      nodes.detentMid = detentMid;
      nodes.detentPos = detentPos;
      nodes.detentSub = detentSub;
      nodes.handle = handle;
      nodes.handleIcon = handleIcon;
    } else if (kind === "trackpad") {
      root.style.borderRadius = "14px";
      root.style.backgroundImage =
        "radial-gradient(rgba(255,255,255,0.18) 1px, transparent 1px)";
      root.style.backgroundSize = "14px 14px";
      const knob = document.createElement("div");
      knob.style.cssText = [
        "position: absolute",
        "width: 24px",
        "height: 24px",
        "border-radius: 999px",
        "transform: translate(-50%, -50%)",
        "pointer-events: none",
        "display: none",
      ].join(";");
      root.appendChild(knob);
      nodes.handle = knob;
    }

    this.overlayEl.appendChild(root);
    return nodes;
  }

  public renderFrame(
    widgets: TouchWidgetConfig[],
    char: Character | null | undefined,
    targetInReach: GameObject | null | undefined
  ): void {
    if (!this.visible) return;
    const setStyle = TouchControlsOverlay.setStyle;
    const setText = TouchControlsOverlay.setText;
    const rect = this.getOverlayRect(false);
    const wPx = Math.max(1, rect.width);
    const hPx = Math.max(1, rect.height);

    this.lastWidgets = widgets || [];
    this.activeWidgetsById.clear();

    const curStance = char?.locomotionMode ?? "walk";
    const curCharId = char?.id ?? null;

    // Discover stance-paired joysticks sharing the same broad activationZone (e.g. Roll & Brake/Walk on "leftHalf")
    const stancePairByWidgetId = new Map<
      string,
      {
        rollWidget: TouchWidgetConfig;
        walkWidget: TouchWidgetConfig;
        leftSlot: { x: number; y: number };
        rightSlot: { x: number; y: number };
      }
    >();
    const zoneGroups = new Map<string, TouchWidgetConfig[]>();
    for (const w of this.lastWidgets) {
      if (!w || !w.id) continue;
      if (normalizeTouchWidgetType(w.type) !== "joystick") continue;
      if (!w.activationZone || w.activationZone === "widget") continue;
      if (w.activationZoneStance !== "roll" && w.activationZoneStance !== "walk") continue;
      let list = zoneGroups.get(w.activationZone);
      if (!list) {
        list = [];
        zoneGroups.set(w.activationZone, list);
      }
      list.push(w);
    }
    for (const list of zoneGroups.values()) {
      const rollWidget = list.find((w) => w.activationZoneStance === "roll");
      const walkWidget = list.find((w) => w.activationZoneStance === "walk");
      if (!rollWidget || !walkWidget) continue;
      const rx = rollWidget.x ?? 0.11;
      const ry = rollWidget.y ?? 0.72;
      const wx = walkWidget.x ?? 0.26;
      const wy = walkWidget.y ?? 0.78;
      const leftSlot = rx <= wx ? { x: rx, y: ry } : { x: wx, y: wy };
      const rightSlot = rx <= wx ? { x: wx, y: wy } : { x: rx, y: ry };
      const pair = { rollWidget, walkWidget, leftSlot, rightSlot };
      stancePairByWidgetId.set(rollWidget.id, pair);
      stancePairByWidgetId.set(walkWidget.id, pair);

      // Mutate an active stick in-place between Roll <-> Walk when stance changes mid-press
      if (
        this.lastStanceCharId === curCharId &&
        this.lastLocomotionMode &&
        this.lastLocomotionMode !== curStance
      ) {
        const now = performance.now();
        if (
          curStance === "walk" &&
          this.runtime.getState(rollWidget.id)?.touching &&
          !this.runtime.getState(walkWidget.id)?.touching
        ) {
          this.runtime.transferActivePointer(rollWidget.id, walkWidget, rect, now);
        } else if (
          curStance === "roll" &&
          this.runtime.getState(walkWidget.id)?.touching &&
          !this.runtime.getState(rollWidget.id)?.touching
        ) {
          this.runtime.transferActivePointer(walkWidget.id, rollWidget, rect, now);
        }
      }
    }
    this.lastStanceCharId = curCharId;
    this.lastLocomotionMode = curStance;

    const visibleIds = new Set<string>();
    for (const w of this.lastWidgets) {
      if (!w || !w.id) continue;
      const wSt = this.runtime.getState(w.id);
      if (Boolean(wSt?.touching) || isWidgetVisibleForCharacter(w, char, targetInReach)) {
        visibleIds.add(w.id);
      }
    }
    this.runtime.setCurrentStance(curStance);
    this.runtime.setVisibleWidgetIds(visibleIds);
    const lockDragInfo = this.runtime.getActiveLockDragInfo();

    // Hoist repeated schema block lookups outside the per-widget loop
    const touchBlocks = char?.controlSchema?.touch?.blocks;

    const tkMoveWidget = this.lastWidgets.find(
      (w) => w && w.id === "tk_move_stick" && w.positionLockTrigger === "always"
    );
    if (char?.telekineticTarget && char.telekinesisModule?.enabled && tkMoveWidget) {
      const isTkSuppressedNow = TelekinesisCapability.isMovementSuppressed(char);
      const isNewTkTarget = char.telekineticTarget.id !== this.lastSeededTkTargetId;
      const justResumedControl = !isNewTkTarget && this.lastTkMovementSuppressed && !isTkSuppressedNow;
      if (isNewTkTarget || justResumedControl) {
        this.lastSeededTkTargetId = char.telekineticTarget.id;
        const reach = char.telekinesisModule.getTelekinesisReach(char.properties);
        const maxHold = Math.max(0.5, reach * 0.92);
        const touchTkBlk = touchBlocks?.find(
          (b) => b && b.enabled && b.type === "telekinesis"
        ) as { touchAimVectorCode?: string | null } | undefined;
        const parsedTkAim = parseTouchSignalCode(touchTkBlk?.touchAimVectorCode);
        let innerBoundary = 0;
        let outerBoundary = 1.0;
        if (parsedTkAim && parsedTkAim.widgetId === tkMoveWidget.id) {
          if (parsedTkAim.kind === "ringVec" && parsedTkAim.ringId) {
            const matchedRing = tkMoveWidget.rings?.find((r) => r && r.id === parsedTkAim.ringId);
            if (matchedRing) {
              const bounds = getNormalizedRingBounds(matchedRing);
              innerBoundary = bounds.inner;
              outerBoundary = bounds.outer;
            }
          } else if (parsedTkAim.kind === "vector") {
            innerBoundary = Math.max(0, Math.min(0.92, tkMoveWidget.centerDeadzone ?? 0.28));
            outerBoundary = 1.0;
          }
        }
        const tkSt = this.runtime.getState(tkMoveWidget.id);
        const isStickInOuterRing =
          innerBoundary <= 0.001
            ? true
            : Boolean(tkSt && (tkSt.touching || tkSt.lockedActive) && tkSt.rawMag > innerBoundary + 1e-4);
        if (!isStickInOuterRing) {
          this.runtime.seedAlwaysLockOffset(tkMoveWidget.id, 0, 0, true, tkMoveWidget);
        } else {
          const nx = (char.telekineticTarget.position.x - char.position.x) / maxHold;
          const ny = (char.telekineticTarget.position.y - char.position.y) / maxHold;
          const targetMag = Math.hypot(nx, ny);
          let seedX = nx;
          let seedY = ny;
          if (innerBoundary > 0.001) {
            const span = Math.max(0.001, outerBoundary - innerBoundary);
            if (targetMag <= 0.001) {
              const prevAngle =
                tkSt && Math.hypot(tkSt.rawVector.x, tkSt.rawVector.y) > 0.001
                  ? Math.atan2(tkSt.rawVector.y, tkSt.rawVector.x)
                  : (char.facingAngle ?? 0);
              const minOutsideMag = innerBoundary + 0.002 * span;
              seedX = Math.cos(prevAngle) * minOutsideMag;
              seedY = Math.sin(prevAngle) * minOutsideMag;
            } else {
              const seedMag = innerBoundary + Math.min(1, targetMag) * span;
              seedX = (nx / targetMag) * seedMag;
              seedY = (ny / targetMag) * seedMag;
            }
          }
          this.runtime.seedAlwaysLockOffset(tkMoveWidget.id, seedX, seedY, true, tkMoveWidget);
        }
      }
      this.lastTkMovementSuppressed = isTkSuppressedNow;
    } else {
      this.lastSeededTkTargetId = null;
      this.lastTkMovementSuppressed = false;
    }

    const touchWalkBlk = touchBlocks?.find(
      (b) => b && b.enabled && (b.type === "walkSprint" || (b.type as string) === "locomotion")
    ) as { touchMoveVectorCode?: string | null; doubleTapDirectionToSprint?: boolean; sprint?: { code?: string | null; mode?: string } } | undefined;
    const touchThrowBlk = touchBlocks?.find((b) => b && b.enabled && b.type === "throw") as
      | { throwStyleToggleTrigger?: { code?: string | null } }
      | undefined;
    const touchFlightBlk = touchBlocks?.find(
      (b) => b && b.enabled && b.type === "flight"
    ) as { flightToggleTrigger?: { code?: string | null } } | undefined;

    const touchMoveCode = touchWalkBlk?.touchMoveVectorCode;
    const touchMoveWid =
      touchMoveCode && touchMoveCode.startsWith("Touch:") ? touchMoveCode.split(":")[1] : "move_stick";
    const hasWalkSprintConfig = Boolean(touchWalkBlk?.sprint?.code || touchWalkBlk?.doubleTapDirectionToSprint);
    const sprintBtnCode = touchWalkBlk?.sprint?.code;
    const sprintBtnWid =
      touchWalkBlk?.sprint?.mode === "toggle" && sprintBtnCode && sprintBtnCode.startsWith("Touch:")
        ? sprintBtnCode.split(":")[1]
        : null;
    const throwStyleCode = touchThrowBlk?.throwStyleToggleTrigger?.code;
    const throwStyleWid =
      throwStyleCode && throwStyleCode.startsWith("Touch:") ? throwStyleCode.split(":")[1] : null;
    const flightToggleCode = touchFlightBlk?.flightToggleTrigger?.code;
    const flightToggleWid =
      flightToggleCode && flightToggleCode.startsWith("Touch:") ? flightToggleCode.split(":")[1] : null;

    const seenIds = new Set<string>();
    const seenZoneIds = new Set<string>();
    for (const widget of this.lastWidgets) {
      if (!widget || !widget.id) continue;
      seenIds.add(widget.id);
      this.activeWidgetsById.set(widget.id, widget);

      const kind = normalizeTouchWidgetType(widget.type);
      let nodes = this.nodes.get(widget.id);
      if (nodes && nodes.kind !== kind) {
        nodes.root.remove();
        nodes.base?.remove();
        nodes.springTrack?.remove();
        nodes.dragPuck?.remove();
        nodes.handle?.remove();
        this.nodes.delete(widget.id);
        nodes = undefined;
      }
      if (!nodes) {
        nodes = this.createWidgetDom(widget);
        this.nodes.set(widget.id, nodes);
      }

      const st = this.runtime.getState(widget.id);
      const isTouching = Boolean(st?.touching);
      const visibleForChar = isTouching || isWidgetVisibleForCharacter(widget, char, targetInReach);

      if (!visibleForChar) {
        if (st?.lockedActive || st?.positionLockEnabled || (st?.lockHoldProgress ?? 0) > 0) {
          this.runtime.clearWidgetLock(widget.id, true);
        }
        setStyle(nodes.root, "display", "none");
        if (nodes.base) setStyle(nodes.base, "display", "none");
        if (nodes.handle) setStyle(nodes.handle, "display", "none");
        if (nodes.springTrack) setStyle(nodes.springTrack, "display", "none");
        if (nodes.dragPuck) setStyle(nodes.dragPuck, "display", "none");
        const zEl = this.zoneEls.get(widget.id);
        if (zEl) setStyle(zEl, "display", "none");
        continue;
      }

      const zoneStanceOk =
        !widget.activationZoneStance ||
        widget.activationZoneStance === "any" ||
        curStance === widget.activationZoneStance;
      const stancePair = stancePairByWidgetId.get(widget.id);
      const zoneCss = kind === "joystick" && widget.activationZone && widget.activationZone !== "widget"
        ? this.getZoneCss(widget.activationZone)
        : null;
      if (zoneCss && zoneStanceOk) {
        seenZoneIds.add(widget.id);
        const zEl = this.ensureZoneEl(widget);
        setStyle(zEl, "display", "block");
        setStyle(zEl, "left", zoneCss.left);
        setStyle(zEl, "top", zoneCss.top);
        setStyle(zEl, "width", zoneCss.width);
        setStyle(zEl, "height", zoneCss.height);
      } else {
        const zEl = this.zoneEls.get(widget.id);
        if (zEl) setStyle(zEl, "display", "none");
      }
      const color = widget.color || "#38bdf8";
      const icon =
        (widget.id === "brake_stick" || (widget.id === "move_stick" && char?.rollMovementModule?.enabled)) &&
        curStance === "walk"
          ? "🚶"
          : getWidgetIcon(widget);
      const slotPos = stancePair
        ? (zoneStanceOk ? stancePair.leftSlot : stancePair.rightSlot)
        : { x: widget.x ?? 0.5, y: widget.y ?? 0.5 };
      const homePxX = slotPos.x * wPx;
      const homePxY = slotPos.y * hPx;
      const radiusPx = Math.max(22, (widget.scale ?? (kind === "button" ? 0.085 : 0.14)) * hPx);

      if (kind === "joystick") {
        const isAltModeWidget = Boolean(widget.tapTogglesAltMode || widget.doubleTapTogglesAltMode);
        const isAltModeActive = Boolean(st?.altModeActive);
        const isAltButtonMode = isAltModeWidget && !isAltModeActive;
        const isAltJoystickMode = isAltModeWidget && isAltModeActive;
        const springDir = widget.buttonModeSpringSwitch || "none";
        const isSpringSwitchDrag = Boolean(
          isAltButtonMode && springDir !== "none" && isTouching && st?.switchDragActive
        );
        const isSpringSwitchOn = Boolean(isSpringSwitchDrag && st?.switchOn);
        const handleOnlyUntilActive = widget.appearance === "handleOnlyUntilActive";
        const isActiveStanceZoneOwner = Boolean(
          widget.activationZoneStance &&
          widget.activationZoneStance !== "any" &&
          zoneStanceOk
        );
        const effectiveHandleOnly = isAltButtonMode
          ? true
          : stancePair
            ? !zoneStanceOk
            : (handleOnlyUntilActive && !isActiveStanceZoneOwner);
        const handleDiameter = Math.max(14, radiusPx * 2 * (widget.handleScale ?? 0.42));
        const hasBroadZone = Boolean(widget.activationZone && widget.activationZone !== "widget");
        const dragShowThresholdPx = Math.max(5, Math.min(10, radiusPx * 0.08));
        const hasStartedDragging = Boolean(
          isTouching && st && st.maxPointerTravelPx > dragShowThresholdPx
        );
        const showBase = !isAltButtonMode && (!effectiveHandleOnly || hasStartedDragging);
        const basePxX = isTouching && st ? st.basePxX : homePxX;
        const basePxY = isTouching && st ? st.basePxY : homePxY;

        const springHandleRadiusPx = Math.max(7, radiusPx * (widget.handleScale ?? 0.42));
        const springThrowPx = Math.max(48, springHandleRadiusPx * 2.2);
        const springHorizontal = springDir === "left" || springDir === "right";
        const springDirSign = springDir === "down" || springDir === "right" ? 1 : -1;
        const springOffsetPx = isSpringSwitchDrag && st ? st.switchVisualOffset * springThrowPx : 0;

        const isAlwaysLockVisual = Boolean(
          showBase &&
            !isTouching &&
            st?.lockedActive &&
            widget.positionLockTrigger === "always" &&
            (!widget.positionLockStance ||
              widget.positionLockStance === "any" ||
              widget.positionLockStance === curStance)
        );
        const thumbPxX = isSpringSwitchDrag
          ? homePxX + (springHorizontal ? springOffsetPx : 0)
          : isAltButtonMode
            ? homePxX
            : isTouching && st
              ? (showBase ? st.thumbPxX : (hasBroadZone ? st.basePxX : homePxX))
              : isAlwaysLockVisual && st
                ? homePxX + st.lockedOffsetNormX * radiusPx
                : homePxX;
        const thumbPxY = isSpringSwitchDrag
          ? homePxY + (springHorizontal ? 0 : springOffsetPx)
          : isAltButtonMode
            ? homePxY
            : isTouching && st
              ? (showBase ? st.thumbPxY : (hasBroadZone ? st.basePxY : homePxY))
              : isAlwaysLockVisual && st
                ? homePxY + st.lockedOffsetNormY * radiusPx
                : homePxY;

        if (nodes.springTrack) {
          if (isSpringSwitchDrag) {
            const trackLenPx = handleDiameter + springThrowPx + 10;
            const trackCx = homePxX + (springHorizontal ? springDirSign * springThrowPx * 0.5 : 0);
            const trackCy = homePxY + (springHorizontal ? 0 : springDirSign * springThrowPx * 0.5);
            setStyle(nodes.springTrack, "display", "block");
            setStyle(nodes.springTrack, "left", `${trackCx.toFixed(1)}px`);
            setStyle(nodes.springTrack, "top", `${trackCy.toFixed(1)}px`);
            setStyle(nodes.springTrack, "width", `${(springHorizontal ? trackLenPx : handleDiameter + 10).toFixed(1)}px`);
            setStyle(nodes.springTrack, "height", `${(springHorizontal ? handleDiameter + 10 : trackLenPx).toFixed(1)}px`);
            setStyle(nodes.springTrack, "borderColor", isSpringSwitchOn ? "#22c55e" : `${color}99`);
            setStyle(nodes.springTrack, "boxShadow", isSpringSwitchOn ? "0 0 10px rgba(34, 197, 94, 0.55)" : "none");
            if (nodes.springDetent) {
              if (springDir === "down") {
                setStyle(nodes.springDetent, "left", "50%");
                setStyle(nodes.springDetent, "top", "calc(100% - 14px)");
              } else if (springDir === "up") {
                setStyle(nodes.springDetent, "left", "50%");
                setStyle(nodes.springDetent, "top", "14px");
              } else if (springDir === "right") {
                setStyle(nodes.springDetent, "left", "calc(100% - 14px)");
                setStyle(nodes.springDetent, "top", "50%");
              } else {
                setStyle(nodes.springDetent, "left", "14px");
                setStyle(nodes.springDetent, "top", "50%");
              }
              setStyle(nodes.springDetent, "borderColor", isSpringSwitchOn ? "#ffffff" : "#22c55e99");
              setStyle(nodes.springDetent, "background", isSpringSwitchOn ? "#22c55e" : "transparent");
              setStyle(nodes.springDetent, "boxShadow", isSpringSwitchOn ? "0 0 8px #22c55e" : "none");
            }
          } else {
            setStyle(nodes.springTrack, "display", "none");
          }
        }

        // Hit target stays at home center with generous touch area
        const hitDiameter = effectiveHandleOnly ? Math.max(handleDiameter + 18, 56) : radiusPx * 2;
        setStyle(nodes.root, "display", "block");
        setStyle(nodes.root, "left", `${homePxX.toFixed(1)}px`);
        setStyle(nodes.root, "top", `${homePxY.toFixed(1)}px`);
        setStyle(nodes.root, "width", `${hitDiameter.toFixed(1)}px`);
        setStyle(nodes.root, "height", `${hitDiameter.toFixed(1)}px`);
        setStyle(nodes.root, "borderRadius", "999px");
        setStyle(nodes.root, "background", "transparent");

        if (nodes.base) {
          setStyle(nodes.base, "display", showBase ? "block" : "none");
          setStyle(
            nodes.base,
            "transform",
            `translate3d(${basePxX.toFixed(1)}px, ${basePxY.toFixed(1)}px, 0) translate(-50%, -50%)`
          );
          const baseDiam = (radiusPx * 2).toFixed(1);
          setStyle(nodes.base, "width", `${baseDiam}px`);
          setStyle(nodes.base, "height", `${baseDiam}px`);
          setStyle(
            nodes.base,
            "borderColor",
            st?.inCancelZone
              ? "rgba(239, 68, 68, 0.85)"
              : isTouching
                ? color
                : !zoneStanceOk
                  ? `${color}38`
                  : `${color}66`
          );
          setStyle(nodes.base, "background", "transparent");

          // Sync concentric rings
          const rings = widget.rings || [];
          const sig = rings
            .map((r) => `${r.id}:${r.innerRadius ?? 0}:${r.outerRadius ?? 1}:${r.color ?? ""}:${r.edgeOnly ? 1 : 0}`)
            .join("|");
          if (nodes.ringsLayer && nodes.ringEls && nodes.lastRingSignature !== sig) {
            nodes.lastRingSignature = sig;
            nodes.ringsLayer.textContent = "";
            nodes.ringEls.clear();
            for (const r of rings) {
              if (!r || !r.id) continue;
              const { outer } = getNormalizedRingBounds(r);
              const rEl = document.createElement("div");
              const pct = Math.max(4, Math.min(100, outer * 100));
              rEl.style.cssText = [
                "position: absolute",
                "left: 50%",
                "top: 50%",
                "transform: translate(-50%, -50%)",
                `width: ${pct}%`,
                `height: ${pct}%`,
                "border-radius: 999px",
                "box-sizing: border-box",
                "pointer-events: none",
              ].join(";");
              nodes.ringsLayer.appendChild(rEl);
              nodes.ringEls.set(r.id, rEl);
            }
          }
          if (nodes.ringEls) {
            for (const r of rings) {
              const rEl = nodes.ringEls.get(r.id);
              if (!rEl) continue;
              const rColor = r.color || color;
              const isActive = Boolean(st?.activeRingIds.has(r.id));
              if (r.edgeOnly) {
                setStyle(rEl, "border", `${isActive ? 3 : 1.5}px solid ${isActive ? rColor : `${rColor}55`}`);
                setStyle(rEl, "boxShadow", isActive ? `0 0 10px ${rColor}` : "none");
                setStyle(rEl, "background", "transparent");
              } else {
                setStyle(rEl, "border", `${isActive ? 2 : 1}px solid ${isActive ? rColor : `${rColor}55`}`);
                setStyle(rEl, "boxShadow", "none");
                setStyle(rEl, "background", "transparent");
              }
            }
          }
          if (nodes.deadzoneEl) {
            const cz = Math.max(0, Math.min(0.9, widget.centerDeadzone ?? 0.28));
            const pct = Math.max(0, cz * 100);
            const showDeadzone = pct > 8 || (widget.enableDragCancel !== false && pct > 2);
            setStyle(nodes.deadzoneEl, "display", showDeadzone ? "block" : "none");
            const pctStr = `${pct.toFixed(1)}%`;
            setStyle(nodes.deadzoneEl, "width", pctStr);
            setStyle(nodes.deadzoneEl, "height", pctStr);
            setStyle(
              nodes.deadzoneEl,
              "borderColor",
              st?.inCancelZone ? "rgba(239, 68, 68, 0.9)" : "rgba(255, 255, 255, 0.3)"
            );
          }
        }

        const isHoveredByLockDrag = Boolean(lockDragInfo && lockDragInfo.targetWidgetId === widget.id);
        const isEligibleForLockDrag = Boolean(
          lockDragInfo && !isHoveredByLockDrag && this.runtime.isWidgetLockableByActiveDrag(widget)
        );
        if (nodes.handle) {
          const isTouchMoveStick = widget.id === touchMoveWid || widget.id === "move_stick";
          const isTouchSprintToggleWidget = Boolean(
            touchWalkBlk?.sprint?.mode === "toggle" &&
            touchWalkBlk?.sprint?.code === `Touch:${widget.id}:tap`
          );
          const isTouchSprintOn = Boolean(
            hasWalkSprintConfig &&
            (isTouchSprintToggleWidget || isTouchMoveStick) &&
            (char?.isSprinting || (char as any)?._touchSprintToggledOn)
          );
          const isLockEnabled = Boolean(st?.positionLockEnabled);
          const isLockActive = Boolean(st?.lockedActive);
          const lockProgress = st?.lockHoldProgress ?? 0;
          const isRollForwardMode = Boolean(
            widget.id === "move_stick" &&
            isTouching &&
            (char as any)?._touchRollForwardModeActive
          );
          const isTkManuallyDisabled =
            widget.id === "tk_move_stick" &&
            Boolean(char?.telekinesisModule?.isMovementDisabled);
          const isTkLowEnergyPaused =
            widget.id === "tk_move_stick" &&
            !isTkManuallyDisabled &&
            Boolean(char && TelekinesisCapability.isBelowMinEnergy(char));
          const isSelfLockedFloat = Boolean(
            widget.tapTogglesHoldBeforeDrag && st?.lockedHoldBeforeDrag
          );
          const isFloatToggledVisual = Boolean(
            isSelfLockedFloat && !isTkManuallyDisabled && !isTkLowEnergyPaused
          );
          const isHoldLiftOn = Boolean(
            (isTouching && st?.holdBeforeDragActive && widget.positionLockTrigger === "always") ||
              (!isTouching && st?.lockedHoldBeforeDrag && (st?.positionLockEnabled || widget.tapTogglesHoldBeforeDrag))
          );
          const isAlwaysLockWidget = widget.positionLockTrigger === "always";
          const isGroupedAlwaysLock = isAlwaysLockWidget && Boolean((widget.positionLockGroup || "").trim());
          const showLockActiveGlow = isLockActive && (!isAlwaysLockWidget || isGroupedAlwaysLock);
          const idleAccentColor = isTkManuallyDisabled
            ? "#ef4444"
            : isTkLowEnergyPaused
              ? "#f59e0b"
              : isTouchSprintOn
                ? "#f59e0b"
                : isSpringSwitchOn
                  ? "#22c55e"
                  : isHoldLiftOn
                    ? "#38bdf8"
                    : isRollForwardMode
                      ? "#22d3ee"
                      : isAltJoystickMode
                        ? "#bef264"
                        : color;

          const scaleSuffix = isHoveredByLockDrag
            ? " scale(1.12)"
            : isFloatToggledVisual
              ? " scale(0.93)"
              : "";
          const handleDiamStr = `${handleDiameter.toFixed(1)}px`;
          setStyle(nodes.handle, "display", "flex");
          setStyle(
            nodes.handle,
            "transform",
            `translate3d(${thumbPxX.toFixed(1)}px, ${thumbPxY.toFixed(1)}px, 0) translate(-50%, -50%)${scaleSuffix}`
          );
          setStyle(nodes.handle, "width", handleDiamStr);
          setStyle(nodes.handle, "height", handleDiamStr);
          setStyle(
            nodes.handle,
            "border",
            `2px solid ${
              isHoveredByLockDrag
                ? "#ffffff"
                : st?.inCancelZone
                  ? "#ef4444"
                  : isSpringSwitchOn
                    ? "#22c55e"
                    : isRollForwardMode
                      ? "#22d3ee"
                      : isAltJoystickMode
                        ? "#bef264"
                        : isTouching || isFloatToggledVisual
                          ? "#ffffff"
                          : idleAccentColor
            }`
          );
          setStyle(
            nodes.handle,
            "background",
            st?.inCancelZone
              ? "rgba(239, 68, 68, 0.55)"
              : isHoveredByLockDrag
                ? `${idleAccentColor}cc`
                : isTouching || isFloatToggledVisual
                  ? `${idleAccentColor}99`
                  : isTouchSprintOn
                    ? "rgba(245, 158, 11, 0.28)"
                    : isAltJoystickMode
                      ? "rgba(132, 204, 22, 0.28)"
                      : "rgba(15, 23, 42, 0.68)"
          );
          setStyle(
            nodes.handle,
            "boxShadow",
            isHoveredByLockDrag
              ? `0 0 18px ${idleAccentColor}, 0 0 8px #ffffff, 0 4px 14px rgba(0,0,0,0.45)`
              : isEligibleForLockDrag
                ? `0 0 10px ${idleAccentColor}99, 0 4px 14px rgba(0,0,0,0.45)`
                : isSpringSwitchOn
                  ? "0 0 12px #22c55e, 0 4px 14px rgba(0,0,0,0.45)"
                  : isRollForwardMode
                    ? "0 0 12px #22d3ee, 0 4px 14px rgba(0,0,0,0.45)"
                    : isAltJoystickMode
                      ? "0 0 10px #bef264, 0 4px 14px rgba(0,0,0,0.45)"
                      : isFloatToggledVisual
                        ? `inset 0 2px 6px rgba(0,0,0,0.45), 0 0 14px ${idleAccentColor}`
                        : isTouching
                          ? "0 4px 14px rgba(0,0,0,0.45)"
                          : showLockActiveGlow
                            ? `0 0 12px ${idleAccentColor}, 0 4px 14px rgba(0,0,0,0.45)`
                            : isLockEnabled || isTouchSprintOn
                              ? `0 0 7px ${idleAccentColor}88, 0 4px 14px rgba(0,0,0,0.45)`
                              : "0 4px 14px rgba(0,0,0,0.45)"
          );
          setStyle(
            nodes.handle,
            "opacity",
            isTkManuallyDisabled
              ? "0.48"
              : isTkLowEnergyPaused
                ? "0.72"
                : isTouching || isFloatToggledVisual
                  ? "0.95"
                  : showLockActiveGlow
                    ? "0.92"
                    : isLockEnabled || isTouchSprintOn
                      ? "0.84"
                      : "0.72"
          );
          if (nodes.lockPieRing) {
            const clampedProgress = Math.max(0, Math.min(1, lockProgress));
            const effectiveProgress = isTouching ? clampedProgress : (isLockEnabled ? 1 : clampedProgress);
            const showPie = (!isAlwaysLockWidget || (isGroupedAlwaysLock && isLockEnabled)) && effectiveProgress > 0.01 && !st?.inCancelZone;
            setStyle(nodes.lockPieRing, "display", showPie ? "block" : "none");
            if (showPie) {
              const deg = Math.round(effectiveProgress * 360);
              const isFull = deg >= 359;
              setStyle(
                nodes.lockPieRing,
                "background",
                isFull
                  ? `conic-gradient(from -90deg, ${idleAccentColor} 0deg 360deg)`
                  : `conic-gradient(from -90deg, ${idleAccentColor} ${deg}deg, rgba(255,255,255,0.16) ${deg}deg 360deg)`
              );
              setStyle(nodes.lockPieRing, "filter", isFull ? `drop-shadow(0 0 4px ${idleAccentColor})` : "none");
            }
          }
          if (nodes.lockBadge) {
            const showDropBadge = isSpringSwitchOn;
            const showHoverLockBadge = isHoveredByLockDrag;
            const showTkPauseBadge = !showDropBadge && !showHoverLockBadge && (isTkManuallyDisabled || isTkLowEnergyPaused);
            const showManualLock =
              !showTkPauseBadge &&
              (!isAlwaysLockWidget || isGroupedAlwaysLock) &&
              isLockEnabled;
            const showLiftBadge =
              !showDropBadge &&
              !showHoverLockBadge &&
              !showTkPauseBadge &&
              !showManualLock &&
              !widget.tapTogglesHoldBeforeDrag &&
              isHoldLiftOn;
            const showAltBadge = !showDropBadge && !showHoverLockBadge && !showTkPauseBadge && !showLiftBadge && isAltJoystickMode && !showManualLock;
            const showAnyBadge = showTkPauseBadge || showManualLock || showAltBadge || showDropBadge || showHoverLockBadge || showLiftBadge;
            setStyle(nodes.lockBadge, "display", showAnyBadge ? "flex" : "none");
            if (showAnyBadge) {
              const badgeSize = Math.max(16, Math.round(handleDiameter * 0.34));
              const badgeSizeStr = `${badgeSize}px`;
              setStyle(nodes.lockBadge, "width", badgeSizeStr);
              setStyle(nodes.lockBadge, "height", badgeSizeStr);
              setStyle(nodes.lockBadge, "fontSize", `${Math.max(9, Math.round(badgeSize * 0.58))}px`);
              setStyle(
                nodes.lockBadge,
                "borderColor",
                showHoverLockBadge
                  ? "#ffffff"
                  : showDropBadge
                    ? "#22c55e"
                    : isTkManuallyDisabled
                      ? "#ef4444"
                      : isTkLowEnergyPaused
                        ? "#f59e0b"
                        : showLiftBadge
                          ? "#38bdf8"
                          : showAltBadge
                            ? "#bef264"
                            : isLockActive
                              ? idleAccentColor
                              : "rgba(255, 255, 255, 0.7)"
              );
              const springArrow =
                springDir === "up" ? "⬆️" : springDir === "left" ? "⬅️" : springDir === "right" ? "➡️" : "⬇️";
              setText(
                nodes.lockBadge,
                showHoverLockBadge
                  ? "🔒"
                  : showDropBadge
                    ? springArrow
                    : isTkManuallyDisabled
                      ? "⏸"
                      : isTkLowEnergyPaused
                        ? "⚡"
                        : showLiftBadge
                          ? "⬆️"
                          : showAltBadge
                            ? "🎯"
                            : "🔒"
              );
            }
          }
        }
        if (nodes.handleIcon) {
          const isRollForwardIcon = Boolean(
            widget.id === "move_stick" &&
            isTouching &&
            (char as any)?._touchRollForwardModeActive
          );
          setText(nodes.handleIcon, st?.inCancelZone ? "✕" : isRollForwardIcon ? "⏩" : icon);
          setStyle(nodes.handleIcon, "fontSize", `${Math.round(handleDiameter * 0.44)}px`);
          setStyle(nodes.handleIcon, "color", st?.inCancelZone ? "#ffffff" : "#f8fafc");
        }
      } else if (kind === "button") {
        const diam = radiusPx * 2;
        const diamStr = `${diam.toFixed(1)}px`;
        const isThrowStyleBtn = widget.id === "throw_style_btn" || (throwStyleWid !== null && widget.id === throwStyleWid);
        const isSprintToggleBtn = widget.id === "sprint_btn" || (sprintBtnWid !== null && widget.id === sprintBtnWid);
        const isFlightToggleBtn = widget.id === "flight_btn" || (flightToggleWid !== null && widget.id === flightToggleWid);
        const isLockToggleBtn = Boolean(
          widget.lockTargetGroup || widget.lockTargetWidgetId || widget.id === "lock_toggle_btn"
        );

        setStyle(nodes.root, "display", "flex");
        setStyle(nodes.root, "left", `${homePxX.toFixed(1)}px`);
        setStyle(nodes.root, "top", `${homePxY.toFixed(1)}px`);
        setStyle(nodes.root, "width", diamStr);
        setStyle(nodes.root, "height", diamStr);
        setStyle(
          nodes.root,
          "transform",
          isTouching ? "translate(-50%, -50%) scale(0.92)" : "translate(-50%, -50%) scale(1)"
        );

        if (isLockToggleBtn) {
          const targetGroup = (widget.lockTargetGroup || (widget.lockTargetWidgetId ? "" : "aim")).trim();
          const lockedEntry = this.runtime.getActiveLockedWidgetInGroup(
            targetGroup,
            widget.lockTargetWidgetId
          );
          const isGroupArmed = targetGroup ? this.runtime.isLockGroupArmed(targetGroup) : false;
          const isLocked = Boolean(lockedEntry) || isGroupArmed;
          const activeColor = lockedEntry?.widget.color || color;
          setStyle(nodes.root, "border", `2px solid ${isTouching ? "#ffffff" : (isLocked ? activeColor : color)}`);
          setStyle(
            nodes.root,
            "background",
            isLocked
              ? (isTouching ? `${activeColor}99` : `${activeColor}44`)
              : (isTouching ? `${color}99` : "rgba(15, 23, 42, 0.68)")
          );
          const isLockDragging = Boolean(isTouching && st?.lockDragActive);
          if (isLockDragging && st) {
            const targetWidget = st.lockDragTargetWidgetId
              ? this.activeWidgetsById.get(st.lockDragTargetWidgetId)
              : undefined;
            const puckAccent = targetWidget?.color || color;
            setStyle(nodes.root, "border", `2px dashed ${color}88`);
            setStyle(nodes.root, "background", "rgba(15, 23, 42, 0.25)");
            setStyle(nodes.root, "boxShadow", "none");
            setStyle(nodes.root, "opacity", "0.32");
            if (!nodes.dragPuck) {
              const dragPuck = this.createDragPuck();
              this.overlayEl.appendChild(dragPuck);
              nodes.dragPuck = dragPuck;
            }
            const puckDiam = diam * 1.1;
            const puckDiamStr = `${puckDiam.toFixed(1)}px`;
            setStyle(nodes.dragPuck, "display", "flex");
            setStyle(
              nodes.dragPuck,
              "transform",
              `translate3d(${st.thumbPxX.toFixed(1)}px, ${st.thumbPxY.toFixed(1)}px, 0) translate(-50%, -50%)`
            );
            setStyle(nodes.dragPuck, "width", puckDiamStr);
            setStyle(nodes.dragPuck, "height", puckDiamStr);
            setStyle(nodes.dragPuck, "fontSize", `${Math.round(puckDiam * 0.44)}px`);
            setStyle(nodes.dragPuck, "border", `2px solid ${targetWidget ? "#ffffff" : puckAccent}`);
            setStyle(nodes.dragPuck, "background", targetWidget ? `${puckAccent}cc` : `${puckAccent}88`);
            setStyle(
              nodes.dragPuck,
              "boxShadow",
              targetWidget
                ? `0 0 18px ${puckAccent}, 0 0 6px #ffffff`
                : `0 0 12px ${puckAccent}99, 0 4px 14px rgba(0,0,0,0.45)`
            );
          } else {
            if (nodes.dragPuck) setStyle(nodes.dragPuck, "display", "none");
            setStyle(
              nodes.root,
              "boxShadow",
              isLocked
                ? `0 0 12px ${activeColor}99, 0 4px 14px rgba(0,0,0,0.42)`
                : "0 4px 14px rgba(0,0,0,0.42)"
            );
            setStyle(
              nodes.root,
              "opacity",
              isLocked ? (isTouching ? "0.98" : "0.92") : (isTouching ? "0.96" : "0.72")
            );
          }
          if (nodes.handleIcon) {
            setText(nodes.handleIcon, isLocked ? "🔒" : "🔓");
            setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.42)}px`);
          }
        } else if (isThrowStyleBtn) {
          const isPower = (char?.throwStyleMode ?? "power") === "power";
          const activeColor = isPower ? "#f59e0b" : "#38bdf8";
          setStyle(nodes.root, "border", `2px solid ${isTouching ? "#ffffff" : activeColor}`);
          setStyle(
            nodes.root,
            "background",
            isPower
              ? (isTouching ? "#f59e0b99" : "rgba(245, 158, 11, 0.30)")
              : (isTouching ? "#38bdf899" : "rgba(15, 23, 42, 0.68)")
          );
          setStyle(
            nodes.root,
            "boxShadow",
            isPower
              ? "0 0 12px rgba(245, 158, 11, 0.55), 0 4px 14px rgba(0,0,0,0.42)"
              : "0 4px 14px rgba(0,0,0,0.42)"
          );
          setStyle(
            nodes.root,
            "opacity",
            isPower ? (isTouching ? "0.98" : "0.88") : (isTouching ? "0.96" : "0.68")
          );
          if (nodes.handleIcon) {
            setText(nodes.handleIcon, isPower ? "💥" : "🎯");
            setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.42)}px`);
          }
        } else if (isFlightToggleBtn) {
          const isFlightOn = Boolean(char?.flightModule?.enabled);
          setStyle(nodes.root, "border", `2px solid ${isTouching ? "#ffffff" : (isFlightOn ? "#38bdf8" : color)}`);
          setStyle(
            nodes.root,
            "background",
            isFlightOn
              ? (isTouching ? "#38bdf899" : "rgba(56, 189, 248, 0.32)")
              : (isTouching ? `${color}99` : "rgba(15, 23, 42, 0.68)")
          );
          setStyle(
            nodes.root,
            "boxShadow",
            isFlightOn
              ? "0 0 12px rgba(56, 189, 248, 0.6), 0 4px 14px rgba(0,0,0,0.42)"
              : "0 4px 14px rgba(0,0,0,0.42)"
          );
          setStyle(
            nodes.root,
            "opacity",
            isFlightOn ? (isTouching ? "0.98" : "0.92") : (isTouching ? "0.96" : "0.72")
          );
          if (nodes.handleIcon) {
            setText(nodes.handleIcon, icon);
            setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.42)}px`);
          }
        } else if (isSprintToggleBtn) {
          const isSprintOn = Boolean(char?.isSprinting || (char as any)?._touchSprintToggledOn);
          setStyle(nodes.root, "border", `2px solid ${isTouching ? "#ffffff" : (isSprintOn ? "#f59e0b" : color)}`);
          setStyle(
            nodes.root,
            "background",
            isSprintOn
              ? (isTouching ? "#f59e0b99" : "rgba(245, 158, 11, 0.30)")
              : (isTouching ? `${color}99` : "rgba(15, 23, 42, 0.68)")
          );
          setStyle(
            nodes.root,
            "boxShadow",
            isSprintOn
              ? "0 0 12px rgba(245, 158, 11, 0.55), 0 4px 14px rgba(0,0,0,0.42)"
              : "0 4px 14px rgba(0,0,0,0.42)"
          );
          setStyle(
            nodes.root,
            "opacity",
            isSprintOn ? (isTouching ? "0.98" : "0.92") : (isTouching ? "0.96" : "0.72")
          );
          if (nodes.handleIcon) {
            setText(nodes.handleIcon, icon);
            setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.42)}px`);
          }
        } else {
          const isJumpLockedBtn =
            widget.id === "jump_btn" && Boolean((char as any)?._touchDoubleTapJumpActive);
          const isPressed = isTouching || isJumpLockedBtn;
          setStyle(
            nodes.root,
            "transform",
            isPressed ? "translate(-50%, -50%) scale(0.92)" : "translate(-50%, -50%) scale(1)"
          );
          setStyle(nodes.root, "border", `2px solid ${isPressed ? "#ffffff" : color}`);
          setStyle(nodes.root, "background", isPressed ? `${color}99` : "rgba(15, 23, 42, 0.68)");
          setStyle(
            nodes.root,
            "boxShadow",
            isPressed
              ? `0 0 12px ${color}88, inset 0 2px 6px rgba(0,0,0,0.45)`
              : "0 4px 14px rgba(0,0,0,0.42)"
          );
          setStyle(nodes.root, "opacity", isPressed ? "0.98" : "0.72");
          if (nodes.handleIcon) {
            setText(nodes.handleIcon, icon);
            setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.42)}px`);
          }
        }
      } else if (kind === "switch") {
        const notchCount = Math.max(2, Math.round(widget.switchNotches ?? 2));
        const diam = radiusPx * 2;
        const diamStr = `${diam.toFixed(1)}px`;
        const isHorizontal = widget.switchAxis === "horizontal";

        if (notchCount >= 3) {
          const trackMult = widget.switchTrackLength ?? 2.5;
          const halfSpanPx = Math.max(38, radiusPx * Math.max(1.1, trackMult - 1.0) * 0.92);
          const totalSpanPx = halfSpanPx * 2;
          const hasNeg = Boolean(widget.switchNegativeNotch);
          const minNotch = hasNeg ? -1 : 0;
          const maxNotch = notchCount - 1;
          const stepPx = totalSpanPx / (notchCount - 1);
          const trackSpanPx = (maxNotch - minNotch) * stepPx;
          const trackLenPx = diam + trackSpanPx + 10;
          const midOffsetPx = ((minNotch + maxNotch) / 2) * stepPx;
          const trackCx = homePxX + (isHorizontal ? midOffsetPx : 0);
          const trackCy = homePxY - (isHorizontal ? 0 : midOffsetPx);
          const curNotch = Math.max(minNotch, Math.min(maxNotch, st?.switchNotch ?? 0));
          const showTrack =
            widget.switchAppearance === "full" ||
            curNotch !== 0 ||
            Boolean(isTouching && st?.switchDragActive);
          const defaultColors = ["#94a3b8", "#38bdf8", "#f59e0b"];
          const defaultIcons = ["⏸", "🌀", "⚡"];

          if (!showTrack) {
            const isInstantBaseHold = isTouching;
            const btnColor = widget.switchNotchColors?.[1] || color;
            const btnIcon = icon;
            setStyle(nodes.root, "display", "block");
            setStyle(nodes.root, "left", `${homePxX.toFixed(1)}px`);
            setStyle(nodes.root, "top", `${homePxY.toFixed(1)}px`);
            setStyle(nodes.root, "width", diamStr);
            setStyle(nodes.root, "height", diamStr);
            setStyle(nodes.root, "borderRadius", "999px");
            setStyle(nodes.root, "background", "transparent");
            if (nodes.base) setStyle(nodes.base, "display", "none");
            if (nodes.handle) {
              setStyle(nodes.handle, "display", "flex");
              setStyle(nodes.handle, "left", `${homePxX.toFixed(1)}px`);
              setStyle(nodes.handle, "top", `${homePxY.toFixed(1)}px`);
              setStyle(nodes.handle, "width", diamStr);
              setStyle(nodes.handle, "height", diamStr);
              const scaleVal = isInstantBaseHold ? 0.92 : 1;
              setStyle(nodes.handle, "transform", `translate3d(-50%, -50%, 0) scale(${scaleVal})`);
              setStyle(nodes.handle, "border", `2px solid ${isInstantBaseHold ? "#ffffff" : btnColor}`);
              setStyle(
                nodes.handle,
                "background",
                isInstantBaseHold ? `${btnColor}99` : "rgba(15, 23, 42, 0.68)"
              );
              setStyle(
                nodes.handle,
                "boxShadow",
                isInstantBaseHold
                  ? `0 0 12px ${btnColor}88, inset 0 2px 6px rgba(0,0,0,0.45)`
                  : "0 4px 14px rgba(0,0,0,0.42)"
              );
              setStyle(nodes.handle, "opacity", isInstantBaseHold ? "0.98" : "0.72");
            }
            if (nodes.handleIcon) {
              setText(nodes.handleIcon, btnIcon);
              setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.44)}px`);
            }
            continue;
          }

          const visNotch = isTouching && st ? st.switchVisualNotch : curNotch;
          const offsetPx = isHorizontal ? visNotch * stepPx : -visNotch * stepPx;
          const offsetX = isHorizontal ? offsetPx : 0;
          const offsetY = isHorizontal ? 0 : offsetPx;

          const notchColor =
            curNotch < 0
              ? (widget.switchNegativeNotchColor || "#ef4444")
              : (widget.switchNotchColors?.[curNotch] || defaultColors[curNotch] || color);
          const notchIcon =
            curNotch < 0
              ? (widget.switchNegativeNotchIcon || "🛑")
              : curNotch === 1
                ? ((widget.icon && widget.icon.trim()) || widget.switchNotchIcons?.[1] || defaultIcons[1] || icon)
                : (widget.switchNotchIcons?.[curNotch] || defaultIcons[curNotch] || icon);
          const isActive = curNotch !== 0;

          // Hit target spans the full track anchored from minNotch to maxNotch around home
          setStyle(nodes.root, "display", "block");
          setStyle(nodes.root, "left", `${trackCx.toFixed(1)}px`);
          setStyle(nodes.root, "top", `${trackCy.toFixed(1)}px`);
          setStyle(nodes.root, "width", `${(isHorizontal ? trackLenPx + 12 : Math.max(diam + 18, 56)).toFixed(1)}px`);
          setStyle(nodes.root, "height", `${(isHorizontal ? Math.max(diam + 18, 56) : trackLenPx + 12).toFixed(1)}px`);
          setStyle(nodes.root, "borderRadius", "999px");
          setStyle(nodes.root, "background", "transparent");

          if (nodes.base) {
            setStyle(nodes.base, "display", "block");
            setStyle(nodes.base, "left", `${trackCx.toFixed(1)}px`);
            setStyle(nodes.base, "top", `${trackCy.toFixed(1)}px`);
            setStyle(nodes.base, "width", `${(isHorizontal ? trackLenPx : diam + 10).toFixed(1)}px`);
            setStyle(nodes.base, "height", `${(isHorizontal ? diam + 10 : trackLenPx).toFixed(1)}px`);
            setStyle(nodes.base, "borderColor", isActive ? notchColor : "rgba(255,255,255,0.34)");
            setStyle(nodes.base, "boxShadow", isActive ? `0 0 10px ${notchColor}66` : "none");

            const setDotAtNotch = (dot: HTMLElement | undefined, notchIdx: number) => {
              if (!dot) return;
              setStyle(dot, "display", "block");
              if (isHorizontal) {
                setStyle(dot, "left", `${((notchIdx - minNotch) * stepPx + diam * 0.5 + 5).toFixed(1)}px`);
                setStyle(dot, "top", "50%");
              } else {
                setStyle(dot, "left", "50%");
                setStyle(dot, "top", `${((maxNotch - notchIdx) * stepPx + diam * 0.5 + 5).toFixed(1)}px`);
              }
              const dCol =
                notchIdx < 0
                  ? (widget.switchNegativeNotchColor || "#ef4444")
                  : (widget.switchNotchColors?.[notchIdx] || defaultColors[notchIdx] || color);
              const on = curNotch === notchIdx;
              setStyle(dot, "borderColor", on ? "#ffffff" : `${dCol}99`);
              setStyle(dot, "background", on ? dCol : "transparent");
              setStyle(dot, "boxShadow", on ? `0 0 8px ${dCol}` : "none");
            };
            setDotAtNotch(nodes.detentNeg, maxNotch);
            setDotAtNotch(nodes.detentMid, 1);
            setDotAtNotch(nodes.detentPos, 0);
            if (hasNeg) {
              setDotAtNotch(nodes.detentSub, -1);
            } else if (nodes.detentSub) {
              setStyle(nodes.detentSub, "display", "none");
            }
          }

          if (nodes.handle) {
            setStyle(nodes.handle, "display", "flex");
            setStyle(nodes.handle, "left", `${homePxX.toFixed(1)}px`);
            setStyle(nodes.handle, "top", `${homePxY.toFixed(1)}px`);
            setStyle(nodes.handle, "width", diamStr);
            setStyle(nodes.handle, "height", diamStr);
            const scaleVal = isTouching ? 1.05 : isActive ? 0.96 : 1;
            setStyle(
              nodes.handle,
              "transform",
              `translate3d(calc(-50% + ${offsetX.toFixed(1)}px), calc(-50% + ${offsetY.toFixed(1)}px), 0) scale(${scaleVal})`
            );
            setStyle(nodes.handle, "border", `2px solid ${isTouching ? "#ffffff" : notchColor}`);
            setStyle(nodes.handle, "background", isActive ? `${notchColor}88` : "rgba(15, 23, 42, 0.72)");
            setStyle(
              nodes.handle,
              "boxShadow",
              isActive
                ? `0 0 12px ${notchColor}99, inset 0 2px 6px rgba(0,0,0,0.45)`
                : "0 4px 14px rgba(0,0,0,0.42)"
            );
            setStyle(nodes.handle, "opacity", isActive || isTouching ? "0.98" : "0.78");
          }
          if (nodes.handleIcon) {
            setText(nodes.handleIcon, notchIcon);
            setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.44)}px`);
          }
          continue;
        }

        if (nodes.detentMid) setStyle(nodes.detentMid, "display", "none");
        if (nodes.detentSub) setStyle(nodes.detentSub, "display", "none");
        const isDirectional = (widget.switchSlideMode || "directional") === "directional";
        const trackMult = widget.switchTrackLength ?? 2.2;
        const throwPx = isDirectional
          ? Math.max(44, radiusPx * trackMult * 0.85)
          : Math.max(36, radiusPx * trackMult * 0.55);
        const trackLenPx = isDirectional
          ? diam + throwPx + 10
          : Math.max(diam + 44, diam * trackMult);
        const isSwitchOn = Boolean(st?.switchOn);
        const isJumpLocked = widget.id === "jump_btn" && Boolean((char as any)?._touchDoubleTapJumpActive);
        const isLockedVisually = isSwitchOn || isJumpLocked;
        const isDragActive = Boolean(isTouching && st?.switchDragActive);
        const showTrack = widget.switchAppearance === "full" || isDragActive;
        const visualNorm = isDragActive && st ? st.switchVisualOffset : 0;
        const offsetPx = visualNorm * throwPx;
        const offsetX = isHorizontal ? offsetPx : 0;
        const offsetY = isHorizontal ? 0 : offsetPx;
        const isDetent = Boolean(isDragActive && st?.switchDetentEngaged);
        const isTurningOff = Boolean(isDragActive && st?.switchOnAtTouchStart);
        const isPressedVisually = (isTouching && !isDragActive) || isLockedVisually || (isDetent && !isTurningOff);

        const defaultDir = isSwitchOn
          ? (isHorizontal ? -1 : 1)
          : (isHorizontal ? 1 : -1);
        const trackDir = isDirectional
          ? (isDragActive && st?.switchDetentDir ? st.switchDetentDir : defaultDir)
          : 0;
        const trackCx = homePxX + (isHorizontal ? trackDir * throwPx * 0.5 : 0);
        const trackCy = homePxY + (isHorizontal ? 0 : trackDir * throwPx * 0.5);

        // Hit target stays at home center as a circular button
        setStyle(nodes.root, "display", "block");
        setStyle(nodes.root, "left", `${homePxX.toFixed(1)}px`);
        setStyle(nodes.root, "top", `${homePxY.toFixed(1)}px`);
        setStyle(nodes.root, "width", diamStr);
        setStyle(nodes.root, "height", diamStr);
        setStyle(nodes.root, "borderRadius", "999px");
        setStyle(nodes.root, "background", "transparent");

        if (nodes.base) {
          setStyle(nodes.base, "display", showTrack ? "block" : "none");
          if (showTrack) {
            setStyle(nodes.base, "left", `${trackCx.toFixed(1)}px`);
            setStyle(nodes.base, "top", `${trackCy.toFixed(1)}px`);
            setStyle(nodes.base, "width", `${(isHorizontal ? trackLenPx : diam + 10).toFixed(1)}px`);
            setStyle(nodes.base, "height", `${(isHorizontal ? diam + 10 : trackLenPx).toFixed(1)}px`);
            const targetAccent = isTurningOff ? "#94a3b8" : color;
            setStyle(
              nodes.base,
              "borderColor",
              isDetent || (isSwitchOn && !isTurningOff) ? targetAccent : `${targetAccent}88`
            );
            setStyle(nodes.base, "boxShadow", isDetent ? `0 0 10px ${targetAccent}66` : "none");
            if (nodes.detentNeg && nodes.detentPos) {
              setStyle(nodes.detentNeg, "left", isHorizontal ? "14px" : "50%");
              setStyle(nodes.detentNeg, "top", isHorizontal ? "50%" : "14px");
              setStyle(nodes.detentPos, "left", isHorizontal ? "calc(100% - 14px)" : "50%");
              setStyle(nodes.detentPos, "top", isHorizontal ? "50%" : "calc(100% - 14px)");
              setStyle(nodes.detentNeg, "display", isDirectional && trackDir > 0 ? "none" : "block");
              setStyle(nodes.detentPos, "display", isDirectional && trackDir < 0 ? "none" : "block");
              const negOn = isDetent && (st?.switchDetentDir ?? 0) < 0;
              const posOn = isDetent && (st?.switchDetentDir ?? 0) > 0;
              const negCol = isTurningOff ? "#94a3b8" : color;
              const posCol = isTurningOff ? "#94a3b8" : color;
              setStyle(nodes.detentNeg, "borderColor", negOn ? "#ffffff" : `${negCol}99`);
              setStyle(nodes.detentNeg, "background", negOn ? negCol : "transparent");
              setStyle(nodes.detentNeg, "boxShadow", negOn ? `0 0 8px ${negCol}` : "none");
              setStyle(nodes.detentPos, "borderColor", posOn ? "#ffffff" : `${posCol}99`);
              setStyle(nodes.detentPos, "background", posOn ? posCol : "transparent");
              setStyle(nodes.detentPos, "boxShadow", posOn ? `0 0 8px ${posCol}` : "none");
            }
          }
        }

        if (nodes.handle) {
          setStyle(nodes.handle, "display", "flex");
          setStyle(nodes.handle, "left", `${homePxX.toFixed(1)}px`);
          setStyle(nodes.handle, "top", `${homePxY.toFixed(1)}px`);
          setStyle(nodes.handle, "width", diamStr);
          setStyle(nodes.handle, "height", diamStr);
          const scaleVal = isPressedVisually ? 0.92 : 1;
          setStyle(
            nodes.handle,
            "transform",
            `translate3d(calc(-50% + ${offsetX.toFixed(1)}px), calc(-50% + ${offsetY.toFixed(1)}px), 0) scale(${scaleVal})`
          );
          const handleBorder = isDetent && isTurningOff ? "#cbd5e1" : (isPressedVisually ? "#ffffff" : color);
          setStyle(nodes.handle, "border", `2px solid ${handleBorder}`);
          setStyle(
            nodes.handle,
            "background",
            isDetent && isTurningOff
              ? "rgba(51, 65, 85, 0.85)"
              : isPressedVisually
                ? `${color}99`
                : "rgba(15, 23, 42, 0.68)"
          );
          setStyle(
            nodes.handle,
            "boxShadow",
            isLockedVisually || isDetent
              ? `0 0 12px ${isDetent && isTurningOff ? "rgba(148,163,184,0.5)" : `${color}88`}, inset 0 2px 6px rgba(0,0,0,0.45)`
              : isTouching && !isDragActive
                ? `0 0 8px ${color}66, inset 0 2px 5px rgba(0,0,0,0.4)`
                : "0 4px 14px rgba(0,0,0,0.42)"
          );
          setStyle(
            nodes.handle,
            "opacity",
            isPressedVisually ? "0.98" : (isDetent && isTurningOff ? "0.88" : "0.72")
          );
        }
        if (nodes.handleIcon) {
          setText(nodes.handleIcon, icon);
          setStyle(nodes.handleIcon, "fontSize", `${Math.round(diam * 0.42)}px`);
        }
      } else if (kind === "trackpad") {
        const heightPx = radiusPx * 2;
        const widthPx = heightPx * (widget.aspectRatio ?? 1.5);
        setStyle(nodes.root, "display", "block");
        setStyle(nodes.root, "left", `${homePxX.toFixed(1)}px`);
        setStyle(nodes.root, "top", `${homePxY.toFixed(1)}px`);
        setStyle(nodes.root, "width", `${widthPx.toFixed(1)}px`);
        setStyle(nodes.root, "height", `${heightPx.toFixed(1)}px`);
        setStyle(nodes.root, "border", `1.5px solid ${isTouching ? color : `${color}66`}`);
        setStyle(nodes.root, "backgroundColor", isTouching ? `${color}26` : "rgba(15, 23, 42, 0.38)");
        setStyle(nodes.root, "opacity", isTouching ? "0.95" : "0.65");
        if (nodes.handle) {
          if (isTouching && st) {
            setStyle(nodes.handle, "display", "block");
            setStyle(nodes.handle, "left", `${(st.thumbPxX - (homePxX - widthPx / 2)).toFixed(1)}px`);
            setStyle(nodes.handle, "top", `${(st.thumbPxY - (homePxY - heightPx / 2)).toFixed(1)}px`);
            setStyle(nodes.handle, "background", `${color}aa`);
            setStyle(nodes.handle, "border", "2px solid #fff");
          } else {
            setStyle(nodes.handle, "display", "none");
          }
        }
      }
    }

    // Remove DOM nodes for deleted widgets
    for (const [id, nodes] of this.nodes.entries()) {
      if (!seenIds.has(id)) {
        nodes.root.remove();
        nodes.base?.remove();
        nodes.springTrack?.remove();
        nodes.dragPuck?.remove();
        nodes.handle?.remove();
        this.nodes.delete(id);
      }
    }
    for (const [id, zEl] of this.zoneEls.entries()) {
      if (!seenZoneIds.has(id)) {
        zEl.remove();
        this.zoneEls.delete(id);
      }
    }
  }
}
