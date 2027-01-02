import type {
  ControlBlock,
  TouchConfig,
  TouchDeflectionRing,
  TouchWidgetConfig,
} from "../schema/ControlSchemaTypes.js";

export type TouchSignalKind =
  | "press"
  | "switchOn"
  | "notch"
  | "touch"
  | "tap"
  | "doubleTap"
  | "doubleTapHold"
  | "hold"
  | "holdBeforeDrag"
  | "centerHold"
  | "centerHoldRelease"
  | "drag"
  | "dragRelease"
  | "dragCancel"
  | "holdOrDrag"
  | "commitRelease"
  | "tapOrDragRelease"
  | "tapOrHoldOrDragRelease"
  | "ring"
  | "ringRelease"
  | "ringOrCenterHold"
  | "vector"
  | "rawVector"
  | "ringVec"
  | "delta";

export interface ParsedTouchSignal {
  widgetId: string;
  kind: TouchSignalKind;
  ringId?: string;
}

export interface TouchDropdownOption {
  code: string;
  label: string;
}

export interface TouchDropdownGroup {
  groupLabel: string;
  widgetId: string;
  options: TouchDropdownOption[];
}

export function normalizeTouchWidgetType(
  type: TouchWidgetConfig["type"]
): "joystick" | "button" | "trackpad" | "switch" {
  if (type === "actionButton") return "button";
  if (type === "gestureZone") return "trackpad";
  if (type === "joystick" || type === "button" || type === "trackpad" || type === "switch") return type;
  return "button";
}

export function getNormalizedRingBounds(ring: TouchDeflectionRing): {
  inner: number;
  outer: number;
  includeBeyondOuter: boolean;
  edgeOnly: boolean;
} {
  if (Boolean(ring.edgeOnly)) {
    return { inner: 1.0, outer: 1.0, includeBeyondOuter: true, edgeOnly: true };
  }
  const rawInner = ring.innerRadius ?? ring.minDeflection ?? 0;
  const rawOuter = ring.outerRadius ?? ring.maxDeflection ?? 1;
  const inner = Math.max(0, Math.min(1, Number.isFinite(rawInner) ? rawInner : 0));
  const outer = Math.max(inner + 0.001, Math.min(1, Number.isFinite(rawOuter) ? rawOuter : 1));
  const includeBeyondOuter =
    ring.includeBeyondOuter !== undefined ? Boolean(ring.includeBeyondOuter) : outer >= 0.99;
  return { inner, outer, includeBeyondOuter, edgeOnly: false };
}

export function getWidgetDisplayName(widget: TouchWidgetConfig): string {
  return (widget.name || widget.label || widget.id || "Control").trim();
}

export function getWidgetIcon(widget: TouchWidgetConfig): string {
  if (widget.icon && widget.icon.trim()) return widget.icon.trim();
  const kind = normalizeTouchWidgetType(widget.type);
  if (kind === "joystick") return "🕹️";
  if (kind === "trackpad") return "⬜";
  if (kind === "switch") return "🔀";
  return "🔘";
}

export function parseTouchSignalCode(code?: string | null): ParsedTouchSignal | null {
  if (!code || !code.startsWith("Touch:")) return null;
  const parts = code.split(":");
  if (parts.length < 3) return null;
  const widgetId = parts[1];
  const kind = parts[2] as TouchSignalKind;
  if (!widgetId || !kind) return null;
  const ringId = parts.length >= 4 ? parts.slice(3).join(":") : undefined;
  return { widgetId, kind, ringId };
}

export function isTouchSignalCode(code?: string | null): boolean {
  return Boolean(code && code.startsWith("Touch:"));
}

export function getCompatibleTriggerOptions(widgets: TouchWidgetConfig[]): TouchDropdownGroup[] {
  const groups: TouchDropdownGroup[] = [];
  for (const w of widgets || []) {
    if (!w || !w.id) continue;
    const type = normalizeTouchWidgetType(w.type);
    const name = getWidgetDisplayName(w);
    const icon = getWidgetIcon(w);
    const opts: TouchDropdownOption[] = [];

    if (type === "button") {
      opts.push(
        { code: `Touch:${w.id}:press`, label: `${name} — Press / Hold` },
        { code: `Touch:${w.id}:tap`, label: `${name} — Quick Tap` },
        { code: `Touch:${w.id}:hold`, label: `${name} — Hold (Past Threshold)` }
      );
    } else if (type === "switch") {
      const notchCount = Math.max(2, Math.round(w.switchNotches ?? 2));
      if (notchCount >= 3) {
        opts.push({ code: `Touch:${w.id}:switchOn`, label: `${name} — Any Active Notch (> 0)` });
        if (w.switchNegativeNotch) {
          const negLabel = (w.switchNegativeNotchLabel || "Brake / Below Default").trim();
          opts.push({ code: `Touch:${w.id}:notch:-1`, label: `${name} — ${negLabel} (Below Default)` });
        }
        for (let i = 0; i < notchCount; i++) {
          const posLabel = i === 0 ? " (Bottom)" : i === notchCount - 1 ? " (Top)" : " (Middle)";
          opts.push({ code: `Touch:${w.id}:notch:${i}`, label: `${name} — Notch ${i + 1}${posLabel}` });
        }
        opts.push({ code: `Touch:${w.id}:touch`, label: `${name} — Physical Touch` });
      } else {
        opts.push(
          { code: `Touch:${w.id}:press`, label: `${name} — Active (Hold or Switch ON)` },
          { code: `Touch:${w.id}:switchOn`, label: `${name} — Switch Locked ON` },
          { code: `Touch:${w.id}:touch`, label: `${name} — Physical Touch / Hold` },
          { code: `Touch:${w.id}:tap`, label: `${name} — Quick Tap (No Slide)` },
          { code: `Touch:${w.id}:hold`, label: `${name} — Hold (No Slide)` }
        );
      }
    } else if (type === "joystick") {
      opts.push(
        { code: `Touch:${w.id}:touch`, label: `${name} — Any Touch / Hold` },
        { code: `Touch:${w.id}:tap`, label: `${name} — Tap Handle (No Drag)` },
        { code: `Touch:${w.id}:doubleTap`, label: `${name} — Double Tap` },
        { code: `Touch:${w.id}:hold`, label: `${name} — Hold (Button Mode)` },
        { code: `Touch:${w.id}:holdBeforeDrag`, label: `${name} — Hold Before Drag (Lift / Persist)` },
        { code: `Touch:${w.id}:switchOn`, label: `${name} — Spring Switch Pulled` },
        { code: `Touch:${w.id}:doubleTapHold`, label: `${name} — Double-Tap & Hold` },
        { code: `Touch:${w.id}:centerHold`, label: `${name} — Center Hold (No Drag)` },
        { code: `Touch:${w.id}:centerHoldRelease`, label: `${name} — Center Hold Release` },
        { code: `Touch:${w.id}:drag`, label: `${name} — Drag Outside Center` },
        { code: `Touch:${w.id}:dragRelease`, label: `${name} — Release After Drag` },
        { code: `Touch:${w.id}:dragCancel`, label: `${name} — Drag Back to Center (Cancel)` },
        { code: `Touch:${w.id}:holdOrDrag`, label: `${name} — Center Hold or Drag (Cancelable)` },
        { code: `Touch:${w.id}:commitRelease`, label: `${name} — Commit Release (Hold or Drag)` },
        { code: `Touch:${w.id}:tapOrDragRelease`, label: `${name} — Tap or Drag Release (No Hold)` },
        { code: `Touch:${w.id}:tapOrHoldOrDragRelease`, label: `${name} — Tap / Center Hold / Drag Release` }
      );
      for (const r of w.rings || []) {
        if (!r || !r.id) continue;
        const rName = (r.name || r.signalId || r.id).trim();
        const { inner, outer, edgeOnly } = getNormalizedRingBounds(r);
        const rangeLabel = edgeOnly ? "(Edge Only)" : `(${inner.toFixed(2)}–${outer.toFixed(2)})`;
        opts.push({
          code: `Touch:${w.id}:ring:${r.id}`,
          label: `${name} — Ring: ${rName} ${rangeLabel}`,
        });
        opts.push({
          code: `Touch:${w.id}:ringRelease:${r.id}`,
          label: `${name} — Release in Ring: ${rName} ${rangeLabel}`,
        });
        opts.push({
          code: `Touch:${w.id}:ringOrCenterHold:${r.id}`,
          label: `${name} — Center Hold OR Ring: ${rName} ${rangeLabel}`,
        });
      }
    } else if (type === "trackpad") {
      opts.push(
        { code: `Touch:${w.id}:touch`, label: `${name} — Touch / Hold` },
        { code: `Touch:${w.id}:tap`, label: `${name} — Tap` },
        { code: `Touch:${w.id}:doubleTap`, label: `${name} — Double Tap` },
        { code: `Touch:${w.id}:hold`, label: `${name} — Hold` }
      );
    }

    groups.push({
      groupLabel: `${icon} ${name}`,
      widgetId: w.id,
      options: opts,
    });
  }
  return groups;
}

export function getCompatibleVectorOptions(
  widgets: TouchWidgetConfig[],
  options?: { includeDelta?: boolean }
): TouchDropdownGroup[] {
  const includeDelta = Boolean(options?.includeDelta);
  const groups: TouchDropdownGroup[] = [];

  for (const w of widgets || []) {
    if (!w || !w.id) continue;
    const type = normalizeTouchWidgetType(w.type);
    const name = getWidgetDisplayName(w);
    const icon = getWidgetIcon(w);
    const opts: TouchDropdownOption[] = [];

    if (type === "joystick") {
      opts.push(
        { code: `Touch:${w.id}:vector`, label: `${name} — Stick Vector (Deadzoned)` },
        { code: `Touch:${w.id}:rawVector`, label: `${name} — Raw Stick Vector (0–1)` }
      );
      for (const r of w.rings || []) {
        if (!r || !r.id) continue;
        const rName = (r.name || r.signalId || r.id).trim();
        const { inner, outer } = getNormalizedRingBounds(r);
        opts.push({
          code: `Touch:${w.id}:ringVec:${r.id}`,
          label: `${name} — Ring Vector: ${rName} (${inner.toFixed(2)}–${outer.toFixed(2)})`,
        });
      }
    } else if (type === "trackpad") {
      if (includeDelta) {
        opts.push({ code: `Touch:${w.id}:delta`, label: `${name} — Drag Delta (Cursor)` });
      }
      opts.push({ code: `Touch:${w.id}:vector`, label: `${name} — Drag Offset Vector` });
    }

    if (opts.length > 0) {
      groups.push({
        groupLabel: `${icon} ${name}`,
        widgetId: w.id,
        options: opts,
      });
    }
  }
  return groups;
}

export function formatTouchSignalLabel(
  code: string | null | undefined,
  widgets: TouchWidgetConfig[]
): string {
  if (!code) return "None (Unassigned)";
  const parsed = parseTouchSignalCode(code);
  if (!parsed) return code;
  const widget = (widgets || []).find((w) => w.id === parsed.widgetId);
  const wName = widget ? getWidgetDisplayName(widget) : parsed.widgetId;

  if (parsed.kind === "ring" || parsed.kind === "ringRelease" || parsed.kind === "ringVec" || parsed.kind === "ringOrCenterHold") {
    const ring = widget?.rings?.find((r) => r.id === parsed.ringId);
    const rName = ring ? (ring.name || ring.signalId || ring.id) : parsed.ringId || "Ring";
    if (parsed.kind === "ringVec") return `${wName} · ${rName} Vec`;
    if (parsed.kind === "ringRelease") return `${wName} · Release in ${rName}`;
    if (parsed.kind === "ringOrCenterHold") return `${wName} · Hold / ${rName}`;
    return `${wName} · ${rName}`;
  }

  if (parsed.kind === "notch") {
    const idx = Number(parsed.ringId ?? 0);
    if (Number.isFinite(idx) && idx < 0) {
      return `${wName} · ${(widget?.switchNegativeNotchLabel || "Below Default").trim()}`;
    }
    return `${wName} · Notch ${Number.isFinite(idx) ? idx + 1 : parsed.ringId}`;
  }

  const kindLabels: Record<TouchSignalKind, string> = {
    press: "Press",
    switchOn: "Switch ON",
    notch: "Notch",
    touch: "Touch",
    tap: "Tap",
    doubleTap: "Double Tap",
    doubleTapHold: "Double-Tap & Hold",
    hold: "Hold",
    holdBeforeDrag: "Hold Before Drag",
    centerHold: "Center Hold",
    centerHoldRelease: "Center Hold Release",
    drag: "Drag",
    dragRelease: "Drag Release",
    dragCancel: "Drag Cancel",
    holdOrDrag: "Hold or Drag",
    commitRelease: "Commit Release",
    tapOrDragRelease: "Tap / Drag Release",
    tapOrHoldOrDragRelease: "Tap / Hold / Drag Release",
    ring: "Ring",
    ringRelease: "Ring Release",
    ringOrCenterHold: "Hold or Ring",
    vector: "Vector",
    rawVector: "Raw Vector",
    ringVec: "Ring Vector",
    delta: "Delta",
  };
  return `${wName} · ${kindLabels[parsed.kind] || parsed.kind}`;
}

export function createDefaultLaserGoatTouchConfig(): TouchConfig {
  return {
    mockAspectRatio: "19.5/9",
    centerRingScale: 0.34,
    tags: [],
    rules: [],
    widgets: [
      {
        id: "move_stick",
        name: "Move Stick",
        type: "joystick",
        x: 0.13,
        y: 0.72,
        scale: 0.175,
        color: "#38bdf8",
        icon: "🏃",
        visibilityCondition: "always",
        appearance: "full",
        handleScale: 0.42,
        recenterOnTouch: true,
        activationZone: "leftHalf",
        followDrag: true,
        followDragThreshold: 1.0,
        snapBackOnRelease: true,
        centerDeadzone: 0.10,
        tapMaxMs: 220,
        holdMinMs: 220,
        enableDragCancel: false,
        rings: [
          {
            id: "ring_walk",
            name: "Walk Area",
            innerRadius: 0.0,
            outerRadius: 1.0,
            color: "#38bdf8",
            icon: "🏃",
            includeBeyondOuter: true,
          },
        ],
      },
      {
        id: "throw_stick",
        name: "Throw",
        type: "joystick",
        x: 0.86,
        y: 0.72,
        scale: 0.175,
        color: "#f59e0b",
        icon: "⚾",
        visibilityCondition: "holdingAnyItem",
        appearance: "handleOnlyUntilActive",
        handleScale: 0.42,
        recenterOnTouch: true,
        followDrag: true,
        followDragThreshold: 1.0,
        snapBackOnRelease: true,
        centerDeadzone: 0.28,
        tapMaxMs: 220,
        holdMinMs: 220,
        enableDragCancel: true,
        tapTogglesPositionLock: false,
        positionLockTrigger: "external",
        positionLockGroup: "aim",
        showCharacterRing: true,
        rings: [
          {
            id: "ring_cancel",
            name: "Center / Cancel",
            innerRadius: 0.0,
            outerRadius: 0.28,
            color: "#ef4444",
            includeBeyondOuter: false,
          },
          {
            id: "ring_throw_aim",
            name: "Throw Range",
            innerRadius: 0.28,
            outerRadius: 1.0,
            color: "#f59e0b",
            icon: "⚾",
            includeBeyondOuter: true,
          },
        ],
      },
      {
        id: "laser_stick",
        name: "Laser",
        type: "joystick",
        x: 0.85,
        y: 0.45,
        scale: 0.175,
        color: "#ef4444",
        icon: "☢️",
        visibilityCondition: "hasLaser",
        appearance: "handleOnlyUntilActive",
        handleScale: 0.42,
        recenterOnTouch: true,
        followDrag: true,
        followDragThreshold: 1.0,
        snapBackOnRelease: true,
        centerDeadzone: 0.06,
        tapMaxMs: 220,
        holdMinMs: 220,
        enableDragCancel: false,
        tapTogglesPositionLock: false,
        positionLockTrigger: "external",
        positionLockGroup: "aim",
        showCharacterRing: true,
        rings: [
          {
            id: "ring_laser_fire",
            name: "Fire Edge",
            innerRadius: 1.0,
            outerRadius: 1.0,
            color: "#ef4444",
            icon: "☢️",
            includeBeyondOuter: true,
            edgeOnly: true,
          },
          {
            id: "ring_laser_aim",
            name: "Aim Area",
            innerRadius: 0.0,
            outerRadius: 1.0,
            color: "#f87171",
            icon: "🎯",
            includeBeyondOuter: true,
          },
        ],
      },
      {
        id: "gun_stick",
        name: "Gun",
        type: "joystick",
        x: 0.77,
        y: 0.56,
        scale: 0.175,
        color: "#fb923c",
        icon: "🔫",
        visibilityCondition: "holdingGun",
        appearance: "handleOnlyUntilActive",
        handleScale: 0.42,
        recenterOnTouch: true,
        followDrag: true,
        followDragThreshold: 1.0,
        snapBackOnRelease: true,
        centerDeadzone: 0.06,
        tapMaxMs: 220,
        holdMinMs: 220,
        enableDragCancel: false,
        tapTogglesPositionLock: false,
        positionLockTrigger: "external",
        positionLockGroup: "aim",
        showCharacterRing: true,
        rings: [
          {
            id: "ring_gun_fire",
            name: "Fire Edge",
            innerRadius: 1.0,
            outerRadius: 1.0,
            color: "#fb923c",
            icon: "🔫",
            includeBeyondOuter: true,
            edgeOnly: true,
          },
          {
            id: "ring_gun_aim",
            name: "Aim Area",
            innerRadius: 0.0,
            outerRadius: 1.0,
            color: "#f97316",
            icon: "🎯",
            includeBeyondOuter: true,
          },
        ],
      },
      {
        id: "food_stick",
        name: "Eat / Food",
        type: "joystick",
        x: 0.65,
        y: 0.80,
        scale: 0.175,
        color: "#22c55e",
        icon: "🍎",
        visibilityCondition: "always",
        appearance: "handleOnlyUntilActive",
        handleScale: 0.42,
        recenterOnTouch: true,
        followDrag: true,
        followDragThreshold: 1.0,
        snapBackOnRelease: true,
        centerDeadzone: 0.28,
        tapMaxMs: 220,
        holdMinMs: 220,
        enableDragCancel: true,
        showCharacterRing: true,
        rings: [
          {
            id: "ring_food_deadzone",
            name: "Center Deadzone",
            innerRadius: 0.0,
            outerRadius: 0.28,
            color: "#94a3b8",
            includeBeyondOuter: false,
          },
          {
            id: "ring_food_select",
            name: "Selection Range",
            innerRadius: 0.28,
            outerRadius: 1.0,
            color: "#22c55e",
            icon: "🍎",
            includeBeyondOuter: true,
          },
        ],
      },
      {
        id: "grab_stick",
        name: "Grab / Swap",
        type: "joystick",
        x: 0.74,
        y: 0.78,
        scale: 0.175,
        color: "#10b981",
        icon: "✋",
        visibilityCondition: "always",
        appearance: "handleOnlyUntilActive",
        handleScale: 0.42,
        recenterOnTouch: true,
        followDrag: true,
        followDragThreshold: 1.0,
        snapBackOnRelease: true,
        centerDeadzone: 0.25,
        tapMaxMs: 220,
        holdMinMs: 180,
        enableDragCancel: true,
        showCharacterRing: true,
        rings: [
          {
            id: "ring_grab_deadzone",
            name: "Center Deadzone",
            innerRadius: 0.0,
            outerRadius: 0.25,
            color: "#94a3b8",
            includeBeyondOuter: false,
          },
          {
            id: "ring_grab_select",
            name: "Selection Range",
            innerRadius: 0.25,
            outerRadius: 1.0,
            color: "#10b981",
            icon: "✋",
            includeBeyondOuter: true,
          },
        ],
      },
      {
        id: "throw_style_btn",
        name: "Hard Throw Mode",
        type: "button",
        x: 0.09,
        y: 0.34,
        scale: 0.078,
        color: "#f59e0b",
        icon: "💥",
        visibilityCondition: "always",
        tapMaxMs: 220,
        holdMinMs: 220,
      },
      {
        id: "jump_btn",
        name: "Jump",
        type: "switch",
        x: 0.83,
        y: 0.84,
        scale: 0.085,
        color: "#38bdf8",
        icon: "🦘",
        visibilityCondition: "always",
        tapMaxMs: 220,
        holdMinMs: 220,
        switchAxis: "vertical",
        switchTrackLength: 2.2,
        switchAppearance: "handleOnlyUntilDragged",
        switchSlideMode: "directional",
        switchSnapInPlace: true,
      },
      {
        id: "sprint_btn",
        name: "Sprint Toggle",
        type: "button",
        x: 0.93,
        y: 0.84,
        scale: 0.08,
        color: "#f59e0b",
        icon: "⚡",
        visibilityCondition: "always",
        tapMaxMs: 220,
        holdMinMs: 220,
      },
      {
        id: "lock_toggle_btn",
        name: "Lock Toggle",
        type: "button",
        x: 0.945,
        y: 0.45,
        scale: 0.07,
        color: "#ef4444",
        icon: "🔒",
        visibilityCondition: "always",
        tapMaxMs: 220,
        holdMinMs: 220,
        lockTargetGroup: "aim",
      },
      {
        id: "melee_btn",
        name: "Melee",
        type: "button",
        x: 0.80,
        y: 0.32,
        scale: 0.08,
        color: "#a855f7",
        icon: "🥊",
        visibilityCondition: "hasMelee",
        tapMaxMs: 220,
        holdMinMs: 220,
      },
    ],
    blocks: [
      {
        type: "walkSprint",
        id: "block-touch-walk",
        name: "Walk & Sprint",
        enabled: true,
        mode: "analogStick",
        touchMoveVectorCode: "Touch:move_stick:ringVec:ring_walk",
        sprint: {
          code: "Touch:sprint_btn:press",
          mode: "toggle",
          requireCleanPress: true,
        },
        doubleTapDirectionToSprint: false,
      },
      {
        type: "jump",
        id: "block-touch-jump",
        name: "Jump",
        enabled: true,
        jump: {
          code: "Touch:jump_btn:press",
          requireCleanPress: false,
        },
        requireCleanPress: false,
      },
      {
        type: "melee",
        id: "block-touch-melee",
        name: "Melee Combat",
        enabled: true,
        punch: {
          code: "Touch:melee_btn:press",
          requireCleanPress: true,
        },
        punchInMovementDirection: true,
        holdToRepeat: false,
      },
      {
        type: "laser",
        id: "block-touch-laser",
        name: "Laser Beam",
        enabled: true,
        aimTrigger: {
          code: "Touch:laser_stick:touch",
          requireCleanPress: false,
        },
        fireTrigger: {
          code: "Touch:laser_stick:ringOrCenterHold:ring_laser_fire",
          autoFireWhenAiming: false,
          requireCleanPress: false,
        },
        aimMode: "rawDirection",
        touchAimVectorCode: "Touch:laser_stick:ringVec:ring_laser_aim",
      },
      {
        type: "throw",
        id: "block-touch-throw",
        name: "Throwing & Ballistics",
        enabled: true,
        mode: "holdAndRelease",
        defaultThrowStyle: "power",
        powerThrowMode: "maxForce",
        throwStyleToggleTrigger: {
          code: "Touch:throw_style_btn:press",
          requireCleanPress: true,
        },
        chargeTrigger: {
          code: "Touch:throw_stick:holdOrDrag",
          requireCleanPress: false,
        },
        cancelTrigger: {
          code: "Touch:throw_stick:dragCancel",
          requireCleanPress: false,
        },
        enableProximityCancel: false,
        touchAimVectorCode: "Touch:throw_stick:ringVec:ring_throw_aim",
      },
      {
        type: "itemInteraction",
        id: "block-touch-items",
        name: "Item Interaction",
        enabled: true,
        pickup: {
          code: null,
          requireCleanPress: true,
        },
        drop: {
          code: "Touch:throw_stick:tap",
          requireCleanPress: true,
        },
        swap: {
          code: "Touch:grab_stick:tapOrHoldOrDragRelease",
          requireCleanPress: true,
        },
        fireWeapon: {
          code: "Touch:gun_stick:ringOrCenterHold:ring_gun_fire",
          requireCleanPress: false,
        },
        consume: {
          code: "Touch:food_stick:tapOrHoldOrDragRelease",
          requireCleanPress: false,
          mode: "toggle",
        },
        consumeMode: "toggle",
        consumeHoldContinue: true,
        consumeHoldThresholdMs: 220,
        consumeChainPickupOnHold: true,
        consumeToggleStopWhenFull: true,
        swapRequiresHolding: false,
        triggerPickupWhenEmptyHanded: true,
        pickupAndConsumeWhenEmpty: true,
        pickupAndConsumeSwapNonFood: true,
        touchGunAimVectorCode: "Touch:gun_stick:ringVec:ring_gun_aim",
        touchGrabAimVectorCode: "Touch:grab_stick:ringVec:ring_grab_select",
        touchConsumeAimVectorCode: "Touch:food_stick:ringVec:ring_food_select",
      },
      {
        type: "facing",
        id: "block-touch-facing",
        name: "Heading / Facing",
        enabled: true,
        mode: "fromMovement",
        touchAimVectorCode: null,
      },
    ],
  };
}

function makeInheritedTouchWidgetStub(
  w: TouchWidgetConfig,
  parentPrefabId = "prefab_player"
): TouchWidgetConfig {
  return {
    id: w.id,
    type: w.type,
    inheritFromPrefabId: parentPrefabId,
    inheritPosition: true,
    inheritScale: true,
  };
}

export function createDefaultSpeedBallTouchConfig(): TouchConfig {
  const base = createDefaultLaserGoatTouchConfig();
  const widgets = (base.widgets || [])
    .filter((w) => w.id !== "sprint_btn" && w.id !== "brake_stick")
    .map((w) => makeInheritedTouchWidgetStub(w));
  const moveIdx = widgets.findIndex((w) => w.id === "move_stick");
  const moveStick: TouchWidgetConfig = {
    id: "move_stick",
    name: "Move / Steer",
    type: "joystick",
    x: 0.11,
    y: 0.72,
    scale: 0.165,
    color: "#38bdf8",
    icon: "🌀",
    visibilityCondition: "always",
    appearance: "full",
    handleScale: 0.44,
    recenterOnTouch: true,
    activationZone: "leftHalf",
    followDrag: true,
    followDragThreshold: 1.0,
    snapBackOnRelease: true,
    centerDeadzone: 0.10,
    tapMaxMs: 220,
    holdMinMs: 220,
    enableDragCancel: false,
    positionLockTrigger: "always",
    positionLockStance: "roll",
    showCharacterRing: false,
    rings: [
      {
        id: "ring_move",
        name: "Move / Steer",
        innerRadius: 0.0,
        outerRadius: 1.0,
        color: "#38bdf8",
        icon: "🌀",
        includeBeyondOuter: true,
      },
    ],
  };
  const brakeBtn: TouchWidgetConfig = {
    id: "brake_btn",
    name: "Brake",
    type: "button",
    x: 0.26,
    y: 0.78,
    scale: 0.082,
    color: "#ef4444",
    icon: "🛑",
    visibilityCondition: "always",
    tapMaxMs: 220,
    holdMinMs: 220,
  };
  const accelSwitch: TouchWidgetConfig = {
    id: "accel_switch",
    name: "Accel Throttle",
    type: "switch",
    x: 0.94,
    y: 0.74,
    scale: 0.068,
    color: "#38bdf8",
    icon: "🌀",
    visibilityCondition: "always",
    tapMaxMs: 220,
    holdMinMs: 220,
    switchAxis: "vertical",
    switchTrackLength: 2.5,
    switchAppearance: "handleOnlyUntilDragged",
    switchSlideMode: "directional",
    switchNotches: 3,
    switchNotchIcons: ["⏸", "🌀", "⚡"],
    switchNotchColors: ["#94a3b8", "#38bdf8", "#f59e0b"],
    switchSnapInPlace: true,
    switchNegativeNotch: true,
    switchNegativeNotchSpringBack: true,
    switchNegativeNotchLabel: "Brake",
    switchNegativeNotchIcon: "🛑",
    switchNegativeNotchColor: "#ef4444",
  };
  if (moveIdx >= 0) {
    widgets.splice(moveIdx, 1, moveStick, brakeBtn);
  } else {
    widgets.unshift(moveStick, brakeBtn);
  }
  widgets.push(accelSwitch);

  const baseBlocks: ControlBlock[] = (base.blocks || []).map((b) => {
    if (b.type === "walkSprint") {
      return {
        ...b,
        mode: "analogStick" as const,
        touchMoveVectorCode: "Touch:move_stick:ringVec:ring_move",
        sprint: {
          code: null,
          mode: "hold" as const,
          requireCleanPress: false,
        },
        doubleTapDirectionToSprint: false,
      };
    }
    if (b.type === "melee") {
      return {
        ...b,
        punch: {
          ...b.punch,
          requireCleanPress: false,
        },
        holdToRepeat: true,
      };
    }
    return {
      type: b.type,
      id: b.id,
      name: b.name,
      enabled: b.enabled,
      inheritFromPrefabId: "prefab_player",
    } as ControlBlock;
  });

  const rollBlock: ControlBlock = {
    type: "rollMovement",
    id: "block-touch-roll",
    name: "Roll Movement & Brake",
    enabled: true,
    mode: "stickDirectionDriveButton",
    touchMoveVectorCode: "Touch:move_stick:rawVector",
    forwardTrigger: {
      code: "Touch:accel_switch:switchOn",
      requireCleanPress: false,
    },
    sprint: {
      code: "Touch:accel_switch:notch:2",
      mode: "hold",
      requireCleanPress: false,
    },
    brake: {
      code: "Touch:brake_btn:press",
      requireCleanPress: false,
    },
    additionalBrake: {
      code: "Touch:accel_switch:notch:-1",
      requireCleanPress: false,
    },
    autoWalkOnFullBrakeStop: true,
    reenterRollOnAccelerateTrigger: true,
    reenterRollOnAccelerateTriggerAtEmptyEnergy: true,
    reenterRollOnDoubleTapDirection: false,
    faceRollDirection: true,
    showRollTrajectory: true,
    showTriggerMeter: false,
  };

  const stanceGateBlock: ControlBlock = {
    type: "stanceAbilityGate",
    id: "block-touch-stance-gate",
    name: "Stance Ability Gate",
    enabled: true,
    whenStances: ["roll"],
    disabledBlockTypes: ["melee"],
  };

  const locomotionStanceBlock: ControlBlock = {
    type: "locomotionStance",
    id: "block-touch-locomotion-stance",
    name: "Locomotion Stance Switcher",
    enabled: true,
    cycleTrigger: { code: null, requireCleanPress: true },
    walkTrigger: { code: "Touch:melee_btn:press", requireCleanPress: false },
    rollTrigger: { code: null, requireCleanPress: false },
    flyTrigger: { code: null, requireCleanPress: false },
  };

  return {
    ...base,
    widgets,
    blocks: [rollBlock, stanceGateBlock, ...baseBlocks, locomotionStanceBlock],
  };
}

export function createDefaultBulkerTouchConfig(): TouchConfig {
  const base = createDefaultLaserGoatTouchConfig();
  const barfStick: TouchWidgetConfig = {
    id: "barf_stick",
    name: "Barf / Auto-Barf",
    type: "joystick",
    x: 0.85,
    y: 0.45,
    scale: 0.175,
    color: "#84cc16",
    icon: "🤮",
    visibilityCondition: "always",
    appearance: "handleOnlyUntilActive",
    handleScale: 0.42,
    recenterOnTouch: true,
    followDrag: true,
    followDragThreshold: 1.0,
    snapBackOnRelease: true,
    centerDeadzone: 0.06,
    tapMaxMs: 220,
    holdMinMs: 220,
    enableDragCancel: false,
    tapTogglesPositionLock: false,
    positionLockTrigger: "external",
    positionLockGroup: "aim",
    tapTogglesAltMode: true,
    buttonModeSpringSwitch: "down",
    switchSnapInPlace: true,
    showCharacterRing: true,
    rings: [
      {
        id: "ring_barf_fire",
        name: "Auto-Barf Edge",
        innerRadius: 1.0,
        outerRadius: 1.0,
        color: "#84cc16",
        icon: "🤮",
        includeBeyondOuter: true,
        edgeOnly: true,
      },
      {
        id: "ring_barf_aim",
        name: "Auto-Barf Aim",
        innerRadius: 0.0,
        outerRadius: 1.0,
        color: "#a3e635",
        icon: "🎯",
        includeBeyondOuter: true,
      },
    ],
  };

  const widgets = (base.widgets || []).map((w) =>
    w.id === "laser_stick" ? barfStick : makeInheritedTouchWidgetStub(w)
  );
  if (!widgets.some((w) => w.id === "barf_stick")) {
    widgets.push(barfStick);
  }

  const blocks: ControlBlock[] = [];
  for (const b of base.blocks || []) {
    if (b.type === "laser" || b.id === "block-touch-laser") {
      blocks.push({
        type: "vomit",
        id: "block-touch-vomit",
        name: "Throw Up / Vomit",
        enabled: true,
        mode: "depositInMouth",
        depositTrigger: {
          code: "Touch:barf_stick:hold",
          requireCleanPress: false,
        },
        autoBarfTrigger: {
          code: "Touch:barf_stick:ringOrCenterHold:ring_barf_fire",
          requireCleanPress: false,
        },
        touchAimVectorCode: "Touch:barf_stick:ringVec:ring_barf_aim",
        chargeBallSize: true,
        sizeChargeRate: 10000,
        arcStrategy: "horizontalDirection",
        autoDropAtFullSizeOnDropHold: true,
      });
      continue;
    }
    if (b.type === "melee" || b.id === "block-touch-melee") {
      blocks.push({
        type: "slam",
        id: "block-touch-slam",
        name: "Ground Slam",
        enabled: true,
        slamTrigger: {
          code: "Touch:melee_btn:press",
          requireCleanPress: false,
        },
      });
    }
    blocks.push({
      type: b.type,
      id: b.id,
      name: b.name,
      enabled: b.enabled,
      inheritFromPrefabId: "prefab_player",
    } as ControlBlock);
  }

  return {
    ...base,
    widgets,
    blocks,
  };
}

export function createDefaultTelepathTouchConfig(): TouchConfig {
  const base = createDefaultLaserGoatTouchConfig();
  const tkMoveStick: TouchWidgetConfig = {
    id: "tk_move_stick",
    name: "Object Move",
    type: "joystick",
    x: 0.85,
    y: 0.45,
    scale: 0.175,
    color: "#a855f7",
    icon: "🪄",
    visibilityCondition: "always",
    appearance: "handleOnlyUntilActive",
    handleScale: 0.42,
    recenterOnTouch: true,
    followDrag: true,
    followDragThreshold: 1.0,
    snapBackOnRelease: true,
    centerDeadzone: 0.25,
    tapMaxMs: 220,
    holdMinMs: 220,
    enableDragCancel: false,
    positionLockTrigger: "always",
    tapTogglesHoldBeforeDrag: true,
    showCharacterRing: true,
    rings: [
      {
        id: "ring_tk_deadzone",
        name: "Under Character",
        innerRadius: 0.0,
        outerRadius: 0.25,
        color: "#94a3b8",
        includeBeyondOuter: false,
      },
      {
        id: "ring_tk_move",
        name: "Object Reach",
        innerRadius: 0.25,
        outerRadius: 1.0,
        color: "#a855f7",
        icon: "🪄",
        includeBeyondOuter: true,
      },
    ],
  };
  const telepunchStick: TouchWidgetConfig = {
    id: "melee_btn",
    name: "Telepunch",
    type: "joystick",
    x: 0.8,
    y: 0.32,
    scale: 0.175,
    color: "#a855f7",
    icon: "🥊",
    visibilityCondition: "hasMelee",
    appearance: "handleOnlyUntilActive",
    handleScale: 0.42,
    recenterOnTouch: true,
    followDrag: true,
    followDragThreshold: 1.0,
    snapBackOnRelease: true,
    centerDeadzone: 0.28,
    tapMaxMs: 220,
    holdMinMs: 220,
    enableDragCancel: true,
    showCharacterRing: true,
    rings: [
      {
        id: "ring_tp_cancel",
        name: "Center / Cancel",
        innerRadius: 0.0,
        outerRadius: 0.28,
        color: "#ef4444",
        includeBeyondOuter: false,
      },
      {
        id: "ring_tp_aim",
        name: "Aim Direction",
        innerRadius: 0.28,
        outerRadius: 1.0,
        color: "#a855f7",
        icon: "🥊",
        includeBeyondOuter: true,
      },
    ],
  };
  const flightBtn: TouchWidgetConfig = {
    id: "flight_btn",
    name: "Flight Toggle",
    type: "button",
    x: 0.83,
    y: 0.84,
    scale: 0.085,
    color: "#38bdf8",
    icon: "🪽",
    visibilityCondition: "always",
    tapMaxMs: 220,
    holdMinMs: 220,
  };
  const dashBtn: TouchWidgetConfig = {
    id: "dash_btn",
    name: "Dash",
    type: "button",
    x: 0.93,
    y: 0.84,
    scale: 0.08,
    color: "#f59e0b",
    icon: "💨",
    visibilityCondition: "always",
    tapMaxMs: 220,
    holdMinMs: 220,
  };

  const widgets = (base.widgets || []).map((w) => {
    if (w.id === "laser_stick") return tkMoveStick;
    if (w.id === "jump_btn") return flightBtn;
    if (w.id === "sprint_btn") return dashBtn;
    if (w.id === "melee_btn") return telepunchStick;
    return makeInheritedTouchWidgetStub(w);
  });

  const blocks: ControlBlock[] = [
    {
      type: "walkSprint",
      id: "block-touch-walk",
      name: "Walk & Sprint",
      enabled: true,
      inheritFromPrefabId: "prefab_player",
    },
    {
      type: "flight",
      id: "block-touch-flight",
      name: "Flight & Dash",
      enabled: true,
      mode: "analogStick",
      touchMoveVectorCode: "Touch:move_stick:ringVec:ring_walk",
      flightToggleTrigger: {
        code: "Touch:flight_btn:press",
        requireCleanPress: true,
      },
      flightActivationMode: "toggle",
      altitudeMode: "fixedSurfaceOffset",
      coastHeight: 1.5,
      faceFlightDirection: true,
      dashMode: "quickPress",
      dashRetriggerOnHold: true,
      dashTrigger: {
        code: "Touch:dash_btn:press",
        requireCleanPress: false,
      },
      dashTargetDistance: 10,
    },
    {
      type: "telepunch",
      id: "block-touch-telepunch",
      name: "Telepunch",
      enabled: true,
      trigger: {
        code: "Touch:melee_btn:tapOrDragRelease",
        requireCleanPress: true,
      },
      touchAimVectorCode: "Touch:melee_btn:ringVec:ring_tp_aim",
      punchInMovementDirection: true,
    },
    {
      type: "telekinesis",
      id: "block-touch-telekinesis",
      name: "Telekinesis Object Move",
      enabled: true,
      elevationControlTrigger: {
        code: "Touch:tk_move_stick:holdBeforeDrag",
        requireCleanPress: false,
      },
      movementToggleTrigger: {
        code: "Touch:tk_move_stick:doubleTap",
        requireCleanPress: true,
      },
      touchAimVectorCode: "Touch:tk_move_stick:ringVec:ring_tk_move",
      elevationMode: "fixedSurfaceOffset",
      floatHeight: 1.5,
      floatActivationMode: "hold",
      faceHeldObject: true,
      frozenObjectAnchor: "player",
    },
    {
      type: "throw",
      id: "block-touch-throw",
      name: "Throwing & Ballistics",
      enabled: true,
      inheritFromPrefabId: "prefab_player",
    } as ControlBlock,
    {
      type: "itemInteraction",
      id: "block-touch-items",
      name: "Item Interaction",
      enabled: true,
      inheritFromPrefabId: "prefab_player",
    } as ControlBlock,
    {
      type: "facing",
      id: "block-touch-facing",
      name: "Heading / Facing",
      enabled: true,
      inheritFromPrefabId: "prefab_player",
    } as ControlBlock,
  ];

  return {
    ...base,
    widgets,
    blocks,
  };
}
