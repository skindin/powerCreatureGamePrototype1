import type {
  ControlSchema,
  TouchActivationZone,
  TouchDeflectionRing,
  TouchVisibilityCondition,
  TouchWidgetConfig,
} from "../../../input/schema/ControlSchemaTypes.js";
import { TouchWidgetInheritance } from "../../../input/schema/TouchWidgetInheritance.js";
import {
  createDefaultLaserGoatTouchConfig,
  getCompatibleTriggerOptions,
  getCompatibleVectorOptions,
  getNormalizedRingBounds,
  getWidgetDisplayName,
  getWidgetIcon,
  normalizeTouchWidgetType,
} from "../../../input/touch/TouchSignalCatalog.js";
import {
  DEFAULT_TOUCH_CENTER_RING_SCALE,
  isTouchCharacterRingEnabled,
} from "../../../input/touch/TouchControlsRuntime.js";

function esc(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseMockAspect(ratio?: string): number {
  if (ratio === "20/9") return 20 / 9;
  if (ratio === "16/9") return 16 / 9;
  return 19.5 / 9;
}

function renderScaledMockIcon(
  icon: string,
  ratioPct: number,
  insetPx = -2,
  extraSpanStyle = ""
): string {
  return `<div style="position:absolute;inset:${insetPx}px;container-type:size;display:flex;align-items:center;justify-content:center;pointer-events:none;"><span style="font-size:${ratioPct}cqmin;line-height:1;pointer-events:none;user-select:none;${extraSpanStyle}">${esc(icon)}</span></div>`;
}

const VISIBILITY_OPTIONS: Array<{ value: TouchVisibilityCondition; label: string }> = [
  { value: "always", label: "Always Visible" },
  { value: "holdingAnyItem", label: "When Holding Any Item" },
  { value: "holdingGun", label: "When Holding a Gun" },
  { value: "holdingThrowable", label: "When Holding Non-Gun Item" },
  { value: "holdingConsumable", label: "When Holding Consumable" },
  { value: "emptyHanded", label: "When Empty-Handed" },
  { value: "hasLaser", label: "When Creature Has Laser" },
  { value: "hasMelee", label: "When Creature Has Melee" },
  { value: "targetInReach", label: "When Target Is In Reach" },
];

const ACTIVATION_ZONE_OPTIONS: Array<{ value: TouchActivationZone; label: string; css?: string }> = [
  { value: "widget", label: "Widget Area Only" },
  { value: "leftHalf", label: "Entire Left Half (0–50%)", css: "left:0;top:0;width:50%;height:100%;" },
  { value: "leftSide", label: "Left Side (0–38%)", css: "left:0;top:0;width:38%;height:100%;" },
  { value: "rightHalf", label: "Entire Right Half (50–100%)", css: "left:50%;top:0;width:50%;height:100%;" },
  { value: "rightSide", label: "Right Side (62–100%)", css: "left:62%;top:0;width:38%;height:100%;" },
  { value: "fullScreen", label: "Full Screen", css: "left:0;top:0;width:100%;height:100%;" },
];

export interface TouchBuilderCallbacks {
  getSchema: () => ControlSchema | null;
  getOwnerPrefabId?: () => string | undefined;
  getSelectedWidgetId: () => string | null;
  setSelectedWidgetId: (id: string | null) => void;
  onMutated: (rerender: boolean) => void;
  onParentMutated?: (rootPrefabId: string, affectedPrefabIds: string[]) => void;
  onResetLaserGoatPreset: () => void;
}

export class TouchControlsBuilderUi {
  public static renderStickyMockScreenHtml(
    schema: ControlSchema,
    selectedWidgetId: string | null,
    ownerPrefabId?: string
  ): string {
    const touch = schema.touch || { widgets: [], rules: [] };
    const widgets = TouchWidgetInheritance.resolveWidgets(touch.widgets || [], ownerPrefabId);
    const ratioKey = touch.mockAspectRatio || "19.5/9";
    const screenAspect = parseMockAspect(ratioKey);
    const gameAspect = 20 / 14;
    const gameWidthPct = Math.min(100, (gameAspect / screenAspect) * 100);
    const sideWidthPct = Math.max(0, (100 - gameWidthPct) / 2);

    const selectedWidget = widgets.find((w) => w.id === selectedWidgetId);
    const zoneDef = selectedWidget?.activationZone && selectedWidget.activationZone !== "widget"
      ? ACTIVATION_ZONE_OPTIONS.find((z) => z.value === selectedWidget.activationZone)
      : undefined;
    const selectedZoneOverlayHtml = zoneDef?.css
      ? `<div style="position:absolute;${zoneDef.css}background:rgba(56,189,248,0.10);border:1.5px dashed rgba(56,189,248,0.65);box-sizing:border-box;pointer-events:none;z-index:2;display:flex;align-items:flex-end;justify-content:center;padding-bottom:4px;">
          <span style="font-size:8px;font-weight:700;color:#7dd3fc;background:rgba(9,13,22,0.75);padding:1px 5px;border-radius:3px;">${esc(zoneDef.label)}</span>
        </div>`
      : "";

    const widgetsHtml = widgets
      .map((w) => {
        if (!w || !w.id) return "";
        const kind = normalizeTouchWidgetType(w.type);
        const isSelected = w.id === selectedWidgetId;
        const isInherited = Boolean(w.inheritFromPrefabId);
        const color = w.color || "#38bdf8";
        const icon = getWidgetIcon(w);
        const name = getWidgetDisplayName(w);
        const leftPct = Math.max(0, Math.min(100, (w.x ?? 0.5) * 100));
        const topPct = Math.max(0, Math.min(100, (w.y ?? 0.5) * 100));
        const sizeHPct = Math.max(6, Math.min(60, (w.scale ?? (kind === "button" ? 0.085 : 0.14)) * 2 * 100));
        const labelOnLeft = leftPct > 65;

        let innerHtml = "";
        let extraStyle = "";

        if (kind === "joystick") {
          const handleOnly = w.appearance === "handleOnlyUntilActive";
          const handlePct = Math.max(10, Math.min(100, Math.round((w.handleScale ?? 0.42) * 100)));
          const czPct = Math.round(Math.max(0, Math.min(0.92, w.centerDeadzone ?? 0.28)) * 100);
          const ringsHtml = (w.rings || [])
            .map((r) => {
              const { inner, outer } = getNormalizedRingBounds(r);
              const rColor = r.color || color;
              const oPct = Math.max(4, Math.min(100, outer * 100));
              const iPct = Math.max(0, Math.min(98, inner * 100));
              return `
                <div style="
                  position: absolute; left: 50%; top: 50%;
                  width: ${oPct}%; height: ${oPct}%;
                  transform: translate(-50%, -50%);
                  border-radius: 999px;
                  border: 1.5px solid ${esc(rColor)}cc;
                  background: ${esc(rColor)}14;
                  box-sizing: border-box;
                  pointer-events: none;
                " title="${esc(r.name || r.id)} (${inner.toFixed(2)}–${outer.toFixed(2)})"></div>
                ${iPct > 1 ? `
                  <div style="
                    position: absolute; left: 50%; top: 50%;
                    width: ${iPct}%; height: ${iPct}%;
                    transform: translate(-50%, -50%);
                    border-radius: 999px;
                    border: 1px dotted ${esc(rColor)}77;
                    box-sizing: border-box;
                    pointer-events: none;
                  "></div>
                ` : ""}
              `;
            })
            .join("");

          extraStyle = `
            height: ${sizeHPct}%;
            aspect-ratio: 1 / 1;
            border-radius: 999px;
            border: ${isSelected ? "2px solid #38bdf8" : `1.5px ${handleOnly ? "dashed" : "solid"} ${esc(color)}aa`};
            background: rgba(15, 23, 42, ${handleOnly ? "0.22" : "0.42"});
          `;
          innerHtml = `
            ${ringsHtml}
            ${czPct > 2 ? `<div style="position:absolute;left:50%;top:50%;width:${czPct}%;height:${czPct}%;transform:translate(-50%,-50%);border-radius:999px;border:1px dashed rgba(255,255,255,0.4);pointer-events:none;box-sizing:border-box;"></div>` : ""}
            <div style="
              position: absolute; left: 50%; top: 50%;
              width: ${handlePct}%; height: ${handlePct}%;
              transform: translate(-50%, -50%);
              border-radius: 999px;
              border: 2px solid ${esc(color)};
              background: rgba(15, 23, 42, 0.78);
              pointer-events: none;
              box-sizing: border-box;
            ">${renderScaledMockIcon(icon, 44, -2, "color:#f8fafc;")}</div>
            ${w.followDrag ? `<div style="position:absolute;bottom:2px;left:50%;transform:translateX(-50%);font-size:7px;padding:0 3px;border-radius:3px;background:rgba(56,189,248,0.28);color:#e0f2fe;pointer-events:none;white-space:nowrap;">↔ Follow</div>` : ""}
          `;
        } else if (kind === "button") {
          extraStyle = `
            height: ${sizeHPct}%;
            aspect-ratio: 1 / 1;
            border-radius: 999px;
            border: ${isSelected ? "2px solid #38bdf8" : `2px solid ${esc(color)}`};
            background: rgba(15, 23, 42, 0.65);
          `;
          innerHtml = renderScaledMockIcon(icon, 42, -2);
        } else if (kind === "switch") {
          const isHoriz = w.switchAxis === "horizontal";
          const trackPct = Math.min(58, sizeHPct * (w.switchTrackLength ?? 2.2));
          const switchIconPct = (w.switchNotches ?? 2) >= 3 ? 44 : 42;
          extraStyle = `
            width: ${isHoriz ? `${trackPct}%` : `${sizeHPct * 0.55}%`};
            height: ${isHoriz ? `${sizeHPct * 0.55}%` : `${trackPct}%`};
            aspect-ratio: auto;
            border-radius: 999px;
            border: ${isSelected ? "2px solid #38bdf8" : `1.5px dashed ${esc(color)}aa`};
            background: transparent;
            display: flex; align-items: center; justify-content: center;
          `;
          innerHtml = `<div style="position:relative;width:${isHoriz ? "auto" : "88%"};height:${isHoriz ? "88%" : "auto"};aspect-ratio:1/1;border-radius:999px;border:2px solid ${esc(color)};background:rgba(15,23,42,0.75);pointer-events:none;box-sizing:border-box;">${renderScaledMockIcon(icon, switchIconPct, -2)}</div>`;
        } else if (kind === "trackpad") {
          const ar = Math.max(0.5, Math.min(4, w.aspectRatio ?? 1.5));
          extraStyle = `
            height: ${sizeHPct}%;
            aspect-ratio: ${ar} / 1;
            border-radius: 8px;
            border: ${isSelected ? "2px solid #38bdf8" : `1.5px solid ${esc(color)}cc`};
            background-color: rgba(15, 23, 42, 0.42);
            background-image: radial-gradient(rgba(255,255,255,0.22) 1px, transparent 1px);
            background-size: 9px 9px;
          `;
          innerHtml = renderScaledMockIcon(icon, 40, 0, "opacity:0.8;");
        }

        return `
          <div
            class="touch-mock-widget"
            data-widget-id="${esc(w.id)}"
            style="
              position: absolute;
              left: ${leftPct}%;
              top: ${topPct}%;
              transform: translate(-50%, -50%);
              cursor: move;
              user-select: none;
              box-sizing: border-box;
              z-index: ${isSelected ? 12 : 6};
              box-shadow: ${isSelected ? "0 0 0 2px rgba(56, 189, 248, 0.5), 0 4px 14px rgba(0,0,0,0.55)" : "0 2px 6px rgba(0,0,0,0.4)"};
              ${extraStyle}
            "
          >
            ${innerHtml}
            <!-- Builder-Only Element Name Tag (never shown in live game view) -->
            <div style="
              position: absolute;
              top: -15px;
              ${labelOnLeft ? "right: 0;" : "left: 0;"}
              font-size: 9px;
              font-weight: 700;
              line-height: 1.15;
              padding: 1px 4px;
              border-radius: 3px;
              background: ${isSelected ? "rgba(56, 189, 248, 0.92)" : "rgba(15, 23, 42, 0.88)"};
              color: ${isSelected ? "#090d16" : "#f8fafc"};
              border: 1px solid ${isSelected ? "#7dd3fc" : isInherited ? "rgba(167, 139, 250, 0.6)" : "rgba(148,163,184,0.35)"};
              white-space: nowrap;
              pointer-events: none;
              letter-spacing: 0.01em;
            ">${isInherited ? "🔗 " : ""}${esc(name)}</div>
            ${isSelected ? `
              <div
                class="touch-mock-scale-handle"
                data-widget-id="${esc(w.id)}"
                title="Drag to scale element"
                style="
                  position: absolute;
                  right: -6px;
                  bottom: -6px;
                  width: 14px;
                  height: 14px;
                  border-radius: 4px;
                  background: #38bdf8;
                  color: #090d16;
                  border: 1.5px solid #090d16;
                  display: flex;
                  align-items: center;
                  justify-content: center;
                  font-size: 9px;
                  font-weight: 900;
                  cursor: nwse-resize;
                  z-index: 20;
                  box-shadow: 0 2px 6px rgba(0,0,0,0.5);
                "
              >⤡</div>
            ` : ""}
          </div>
        `;
      })
      .join("");

    return `
      <div
        id="touch-builder-sticky-header"
        style="
          position: sticky;
          top: -14px;
          z-index: 25;
          background: #090d16;
          margin: -14px -18px 0 -18px;
          padding: 10px 18px 10px 18px;
          border-bottom: 1px solid rgba(56, 189, 248, 0.28);
          box-shadow: 0 6px 18px rgba(0, 0, 0, 0.55);
          display: flex;
          flex-direction: column;
          gap: 8px;
        "
      >
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 6px;">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 0.78rem; font-weight: 700; color: #f8fafc;">📱 Mobile Screen Layout</span>
            <select id="select-touch-mock-aspect" class="dev-select" style="font-size: 0.66rem; padding: 2px 6px; background: #0f172a; color: #e2e8f0; border: 1px solid rgba(148,163,184,0.3); border-radius: 4px;">
              <option value="19.5/9" ${ratioKey === "19.5/9" ? "selected" : ""}>19.5:9 Phone</option>
              <option value="20/9" ${ratioKey === "20/9" ? "selected" : ""}>20:9 Wide</option>
              <option value="16/9" ${ratioKey === "16/9" ? "selected" : ""}>16:9 Tablet</option>
            </select>
            <label style="display:inline-flex;align-items:center;gap:4px;font-size:0.64rem;color:#cbd5e1;" title="Uniform radius of center-screen stick mirror rings (% of screen height, same size for all sticks)">
              <span style="color:#94a3b8;font-weight:700;">Center Ring:</span>
              <input id="input-touch-center-ring-scale" type="number" step="2" min="10" max="48" class="dev-input" value="${Math.round((touch.centerRingScale ?? DEFAULT_TOUCH_CENTER_RING_SCALE) * 100)}" style="width:46px;font-size:0.66rem;padding:1px 4px;background:#0f172a;color:#e2e8f0;border:1px solid rgba(148,163,184,0.3);border-radius:4px;" />
              <span style="color:#64748b;">%</span>
            </label>
            <span style="font-size: 0.62rem; color: #64748b;">Drag to move · Corner ⤡ to scale</span>
          </div>
          <div style="display: flex; gap: 5px; flex-wrap: wrap; align-items: center;">
            <button type="button" id="btn-touch-add-joystick" class="btn-secondary-action" style="font-size: 0.68rem; padding: 3px 8px; color: #38bdf8; border: 1px solid rgba(56,189,248,0.4); background: rgba(56,189,248,0.1); font-weight: 600;">+ 🕹️ Joystick</button>
            <button type="button" id="btn-touch-add-button" class="btn-secondary-action" style="font-size: 0.68rem; padding: 3px 8px; color: #e2e8f0; border: 1px solid rgba(148,163,184,0.35); background: rgba(255,255,255,0.06); font-weight: 600;">+ 🔘 Button</button>
            <button type="button" id="btn-touch-add-switch" class="btn-secondary-action" style="font-size: 0.68rem; padding: 3px 8px; color: #7dd3fc; border: 1px solid rgba(56,189,248,0.4); background: rgba(56,189,248,0.1); font-weight: 600;">+ 🔀 Switch</button>
            <button type="button" id="btn-touch-add-trackpad" class="btn-secondary-action" style="font-size: 0.68rem; padding: 3px 8px; color: #c084fc; border: 1px solid rgba(192,132,252,0.4); background: rgba(192,132,252,0.1); font-weight: 600;">+ ⬜ Trackpad</button>
            <button type="button" id="btn-touch-reset-laser-goat" class="btn-secondary-action" style="font-size: 0.66rem; padding: 3px 8px; color: #fbbf24; border: 1px solid rgba(251,191,36,0.4); background: rgba(251,191,36,0.1);" title="Reset touch layout and modules to default Laser Goat mobile controls">↺ Laser Goat Preset</button>
          </div>
        </div>

        <!-- Landscape Mobile Mock-Screen (Structural Barriers Only — NO Game Objects) -->
        <div
          id="touch-mock-screen"
          style="
            position: relative;
            width: 100%;
            max-width: 560px;
            aspect-ratio: ${ratioKey};
            max-height: 230px;
            margin: 0 auto;
            border-radius: 14px;
            border: 2px solid rgba(148, 163, 184, 0.45);
            background: #0b1120;
            overflow: hidden;
            box-shadow: inset 0 0 0 1px rgba(255,255,255,0.05), 0 6px 20px rgba(0,0,0,0.45);
            box-sizing: border-box;
          "
        >
          <!-- Left Sidebar Area -->
          <div style="position:absolute;left:0;top:0;bottom:0;width:${sideWidthPct}%;background:rgba(15,23,42,0.92);pointer-events:none;display:flex;align-items:flex-start;justify-content:center;padding-top:6px;">
            <span style="font-size:8px;font-weight:700;color:rgba(148,163,184,0.45);letter-spacing:0.06em;text-transform:uppercase;">Left Bar</span>
          </div>

          <!-- Center Game View Barrier (20:14) -->
          <div style="
            position: absolute;
            left: ${sideWidthPct}%;
            top: 0;
            bottom: 0;
            width: ${gameWidthPct}%;
            background: rgba(30, 41, 59, 0.22);
            border-left: 1.5px dashed rgba(56, 189, 248, 0.5);
            border-right: 1.5px dashed rgba(56, 189, 248, 0.5);
            box-sizing: border-box;
            pointer-events: none;
            display: flex;
            align-items: flex-start;
            justify-content: center;
            padding-top: 6px;
          ">
            <span style="font-size:8px;font-weight:700;color:rgba(56,189,248,0.55);letter-spacing:0.06em;text-transform:uppercase;">Game View (20:14)</span>
          </div>

          <!-- Right Sidebar Area -->
          <div style="position:absolute;right:0;top:0;bottom:0;width:${sideWidthPct}%;background:rgba(15,23,42,0.92);pointer-events:none;display:flex;align-items:flex-start;justify-content:center;padding-top:6px;">
            <span style="font-size:8px;font-weight:700;color:rgba(148,163,184,0.45);letter-spacing:0.06em;text-transform:uppercase;">Right Bar</span>
          </div>

          <!-- System Safe Markers: Top-Right Menu/Fullscreen & Bottom-Center HUD -->
          <div style="position:absolute;top:5px;right:6px;width:58px;height:18px;border:1px dashed rgba(148,163,184,0.35);border-radius:5px;background:rgba(15,23,42,0.45);pointer-events:none;display:flex;align-items:center;justify-content:center;font-size:7px;color:rgba(148,163,184,0.55);">FS · Menu</div>
          <div style="position:absolute;bottom:5px;left:50%;transform:translateX(-50%);width:42%;height:16px;border:1px dashed rgba(148,163,184,0.3);border-radius:4px;background:rgba(15,23,42,0.4);pointer-events:none;display:flex;align-items:center;justify-content:center;font-size:7px;color:rgba(148,163,184,0.5);">HP / Energy HUD</div>

          <!-- Selected Activation Zone Preview -->
          ${selectedZoneOverlayHtml}

          <!-- Placed UI Elements -->
          ${widgetsHtml}
        </div>
      </div>
    `;
  }

  public static renderSelectedWidgetEditorHtml(
    schema: ControlSchema,
    selectedWidgetId: string | null,
    ownerPrefabId?: string
  ): string {
    const rawWidgets = schema.touch?.widgets || [];
    const widgets = TouchWidgetInheritance.resolveWidgets(rawWidgets, ownerPrefabId);
    const rawWidget = selectedWidgetId ? rawWidgets.find((w) => w.id === selectedWidgetId) : undefined;
    const widget = selectedWidgetId ? widgets.find((w) => w.id === selectedWidgetId) : undefined;
    const renderChipLabel = (w: TouchWidgetConfig): string => {
      const inhPrefix = w.inheritFromPrefabId ? "🔗" : "";
      const hasDeps = TouchWidgetInheritance.getDependentPrefabs(ownerPrefabId, w.id).length > 0;
      const depSuffix = hasDeps ? " 📡" : "";
      return `${inhPrefix}${esc(getWidgetIcon(w))} ${esc(getWidgetDisplayName(w))}${depSuffix}`;
    };
    if (!widget || !rawWidget) {
      return `
        <div style="background: rgba(15, 23, 42, 0.72); border: 1px dashed rgba(148, 163, 184, 0.25); border-radius: 6px; padding: 8px 12px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;">
          <span style="font-size: 0.72rem; color: #94a3b8;">Click any UI element on the screen above to edit its name, inheritance, rings, deadzone, drag behavior, and visibility.</span>
          <div style="display: flex; gap: 4px; flex-wrap: wrap;">
            ${widgets
              .map(
                (w) => `
                <button type="button" class="btn-touch-select-chip btn-secondary-action" data-widget-id="${esc(w.id)}" style="font-size: 0.64rem; padding: 2px 7px; border-radius: 4px; border: 1px solid ${w.inheritFromPrefabId ? "rgba(167,139,250,0.45)" : "rgba(148,163,184,0.28)"}; background: ${w.inheritFromPrefabId ? "rgba(139,92,246,0.10)" : "rgba(255,255,255,0.05)"}; color: #e2e8f0;">
                  ${renderChipLabel(w)}
                </button>`
              )
              .join("")}
          </div>
        </div>
      `;
    }

    const status = TouchWidgetInheritance.getInheritanceStatus(rawWidget, ownerPrefabId);
    const candidates = TouchWidgetInheritance.getInheritanceCandidates(rawWidget.id, ownerPrefabId);
    const dependents = TouchWidgetInheritance.getDependentPrefabs(ownerPrefabId, rawWidget.id);
    const posTied = status.isInheriting && !status.parentMissing && status.inheritPosition;
    const scaleTied = status.isInheriting && !status.parentMissing && status.inheritScale;
    const posBadge = status.isInheriting && !status.parentMissing
      ? posTied
        ? `<span style="color:#c4b5fd;" title="Tied to parent schema — editing updates parent & all linked schemas">🔗</span>`
        : `<span style="color:#fbbf24;" title="Local override — editing updates only this schema">✏️</span>`
      : "";
    const scaleBadge = status.isInheriting && !status.parentMissing
      ? scaleTied
        ? `<span style="color:#c4b5fd;" title="Tied to parent schema — editing updates parent & all linked schemas">🔗</span>`
        : `<span style="color:#fbbf24;" title="Local override — editing updates only this schema">✏️</span>`
      : "";

    const kind = normalizeTouchWidgetType(widget.type);
    const rings = widget.rings || [];
    const getDisplayLockTrigger = (w: TouchWidgetConfig): "none" | "always" | "external" | "tap" | "centerHold" => {
      if (w.positionLockTrigger) return w.positionLockTrigger;
      if (w.tapTogglesPositionLock) return "tap";
      if (w.id === "throw_stick") return "external";
      return "none";
    };
    const getDisplayLockGroup = (w: TouchWidgetConfig): string => {
      if (w.positionLockGroup !== undefined) return w.positionLockGroup.trim();
      const lt = getDisplayLockTrigger(w);
      if (lt !== "none" && (w.id === "laser_stick" || w.id === "gun_stick" || w.id === "throw_stick")) return "aim";
      return "";
    };
    const selectedLockTrigger = getDisplayLockTrigger(widget);
    const charRingEnabled = isTouchCharacterRingEnabled(widget);
    const existingLockGroups = Array.from(
      new Set(
        widgets
          .map((w) => getDisplayLockGroup(w))
          .filter(Boolean)
      )
    );

    return `
      <div id="touch-widget-editor-card" style="background: rgba(15, 23, 42, 0.9); border: 1px solid ${status.isInheriting ? "rgba(167, 139, 250, 0.45)" : "rgba(56, 189, 248, 0.35)"}; border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap; border-bottom: 1px solid rgba(148,163,184,0.15); padding-bottom: 6px;">
          <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
            <span style="font-size: 0.74rem; font-weight: 700; color: #38bdf8;">Editing UI Element:</span>
            ${widgets
              .map(
                (w) => `
                <button type="button" class="btn-touch-select-chip btn-secondary-action" data-widget-id="${esc(w.id)}" style="font-size: 0.62rem; padding: 1px 6px; border-radius: 4px; border: 1px solid ${w.id === widget.id ? "#38bdf8" : w.inheritFromPrefabId ? "rgba(167,139,250,0.45)" : "rgba(148,163,184,0.22)"}; background: ${w.id === widget.id ? "rgba(56,189,248,0.22)" : w.inheritFromPrefabId ? "rgba(139,92,246,0.10)" : "rgba(255,255,255,0.04)"}; color: ${w.id === widget.id ? "#e0f2fe" : "#94a3b8"}; font-weight: ${w.id === widget.id ? "700" : "500"};">
                  ${renderChipLabel(w)}
                </button>`
              )
              .join("")}
            ${dependents.length > 0 ? `
              <span style="font-size: 0.60rem; padding: 1px 6px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; border-radius: 4px; font-weight: 600;" title="Changes to this UI element live-update these schemas">
                📡 Shared by: ${esc(dependents.map((d) => d.prefabName).join(", "))}
              </span>
            ` : ""}
          </div>
          <div style="display: flex; gap: 5px;">
            <button type="button" id="btn-touch-widget-duplicate" class="btn-secondary-action" style="font-size: 0.64rem; padding: 2px 7px; color: #e2e8f0; border: 1px solid rgba(148,163,184,0.3); background: rgba(255,255,255,0.06);">⧉ Duplicate</button>
            <button type="button" id="btn-touch-widget-delete" class="btn-secondary-action" style="font-size: 0.64rem; padding: 2px 7px; color: #ef4444; border: 1px solid rgba(239,68,68,0.35); background: rgba(239,68,68,0.12);">🗑️ Delete</button>
          </div>
        </div>

        <!-- Inheritance Bar -->
        <div style="display: flex; flex-direction: column; gap: 6px; padding: 6px 8px; background: ${status.isInheriting ? "rgba(139, 92, 246, 0.10)" : "rgba(255, 255, 255, 0.03)"}; border: 1px solid ${status.isInheriting ? "rgba(167, 139, 250, 0.35)" : "rgba(148, 163, 184, 0.14)"}; border-radius: 4px;">
          <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;">
            <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap;">
              <span style="font-size: 0.64rem; font-weight: 700; color: ${status.isInheriting ? "#c4b5fd" : "#94a3b8"};">🔗 Inherit from:</span>
              <select id="touch-w-inherit-source" class="dev-select" style="font-size: 0.68rem; padding: 2px 6px; background: #0f172a; color: #f8fafc; border: 1px solid ${status.isInheriting ? "rgba(167, 139, 250, 0.5)" : "rgba(148, 163, 184, 0.28)"}; border-radius: 4px;">
                <option value="" ${!rawWidget.inheritFromPrefabId ? "selected" : ""}>None (Local / Independent)</option>
                ${candidates.map((c) => {
                  const isSel = rawWidget.inheritFromPrefabId === c.prefabId;
                  const canSelect = (c.hasMatchingWidget && !c.wouldCycle) || isSel;
                  const suffix = !c.hasMatchingWidget
                    ? ` (no ${rawWidget.id} element)`
                    : c.wouldCycle
                      ? " (cycle)"
                      : "";
                  return `<option value="${esc(c.prefabId)}" ${isSel ? "selected" : ""} ${canSelect ? "" : "disabled"}>${esc(c.label + suffix)}</option>`;
                }).join("")}
              </select>
            </div>
            ${status.isInheriting ? `
              ${status.parentMissing ? `
                <span style="font-size: 0.62rem; color: #f59e0b; background: rgba(245, 158, 11, 0.12); border: 1px solid rgba(245, 158, 11, 0.35); border-radius: 4px; padding: 1px 6px; font-weight: 600;">
                  ⚠️ Source UI element missing — using local fallback
                </span>
              ` : `
                <span style="font-size: 0.62rem; color: #c4b5fd; background: rgba(139, 92, 246, 0.15); border: 1px solid rgba(167, 139, 250, 0.3); border-radius: 4px; padding: 1px 6px; font-weight: 600;">
                  ✨ Inherited from ${esc(status.parentLabel || "")} — edits to shared properties update parent &amp; all linked schemas
                </span>
              `}
            ` : ""}
          </div>
          ${status.isInheriting && !status.parentMissing ? `
            <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding-top: 4px; border-top: 1px dashed rgba(167, 139, 250, 0.25); font-size: 0.64rem; color: #e2e8f0;">
              <label style="display: inline-flex; align-items: center; gap: 5px; cursor: pointer;" title="When ON, X & Y position are tied to ${esc(status.parentLabel || "parent")}. When OFF, X & Y are overridden locally on this character.">
                <input id="touch-w-inherit-pos" type="checkbox" ${status.inheritPosition ? "checked" : ""} />
                <span>📍 Tie Position (X, Y) to Parent</span>
                <span style="font-size: 0.58rem; padding: 1px 5px; border-radius: 3px; font-weight: 700; ${status.inheritPosition ? "background: rgba(139,92,246,0.22); color: #ddd6fe; border: 1px solid rgba(167,139,250,0.4);" : "background: rgba(245,158,11,0.16); color: #fde68a; border: 1px solid rgba(251,191,36,0.4);"}">
                  ${status.inheritPosition ? "🔗 Shared" : "✏️ Local Override"}
                </span>
              </label>
              <label style="display: inline-flex; align-items: center; gap: 5px; cursor: pointer;" title="When ON, Scale (size) is tied to ${esc(status.parentLabel || "parent")}. When OFF, Scale is overridden locally on this character.">
                <input id="touch-w-inherit-scale" type="checkbox" ${status.inheritScale ? "checked" : ""} />
                <span>📐 Tie Scale (Size) to Parent</span>
                <span style="font-size: 0.58rem; padding: 1px 5px; border-radius: 3px; font-weight: 700; ${status.inheritScale ? "background: rgba(139,92,246,0.22); color: #ddd6fe; border: 1px solid rgba(167,139,250,0.4);" : "background: rgba(245,158,11,0.16); color: #fde68a; border: 1px solid rgba(251,191,36,0.4);"}">
                  ${status.inheritScale ? "🔗 Shared" : "✏️ Local Override"}
                </span>
              </label>
            </div>
          ` : ""}
        </div>

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 8px; align-items: end;">
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>NAME (Builder Only)</span>
            <input id="touch-w-name" type="text" class="dev-input" value="${esc(getWidgetDisplayName(widget))}" style="font-size:0.72rem;padding:3px 6px;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>TYPE</span>
            <select id="touch-w-type" class="dev-select" style="font-size:0.72rem;padding:3px 6px;">
              <option value="joystick" ${kind === "joystick" ? "selected" : ""}>🕹️ Joystick</option>
              <option value="button" ${kind === "button" ? "selected" : ""}>🔘 Button</option>
              <option value="switch" ${kind === "switch" ? "selected" : ""}>🔀 Switch</option>
              <option value="trackpad" ${kind === "trackpad" ? "selected" : ""}>⬜ Trackpad</option>
            </select>
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>ICON</span>
            <input id="touch-w-icon" type="text" class="dev-input" value="${esc(widget.icon ?? "")}" placeholder="e.g. 🦘" style="font-size:0.72rem;padding:3px 6px;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>COLOR</span>
            <input id="touch-w-color" type="color" value="${esc(widget.color || "#38bdf8")}" style="width:100%;height:26px;padding:1px;border-radius:4px;border:1px solid rgba(148,163,184,0.3);background:#0f172a;cursor:pointer;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>X (%) ${posBadge}</span>
            <input id="touch-w-x" type="number" step="0.5" min="0" max="100" class="dev-input" value="${((widget.x ?? 0.5) * 100).toFixed(1)}" style="font-size:0.72rem;padding:3px 6px;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>Y (%) ${posBadge}</span>
            <input id="touch-w-y" type="number" step="0.5" min="0" max="100" class="dev-input" value="${((widget.y ?? 0.5) * 100).toFixed(1)}" style="font-size:0.72rem;padding:3px 6px;" />
          </label>
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>SCALE (%) ${scaleBadge}</span>
            <input id="touch-w-scale" type="number" step="0.5" min="4" max="32" class="dev-input" value="${((widget.scale ?? 0.14) * 100).toFixed(1)}" style="font-size:0.72rem;padding:3px 6px;" />
          </label>
          ${kind === "joystick" ? `
            <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;" title="Stick handle diameter as a percentage ratio of the base/background scale (10%–100%)">
              <span>HANDLE (% BASE) ${scaleBadge}</span>
              <input id="touch-w-handle-scale" type="number" step="2" min="10" max="100" class="dev-input" value="${Math.round((widget.handleScale ?? 0.42) * 100)}" style="font-size:0.72rem;padding:3px 6px;" />
            </label>
          ` : ""}
          <label style="display:flex;flex-direction:column;gap:2px;font-size:0.62rem;color:#94a3b8;font-weight:700;">
            <span>VISIBILITY</span>
            <select id="touch-w-visibility" class="dev-select" style="font-size:0.68rem;padding:3px 6px;">
              ${VISIBILITY_OPTIONS.map((opt) => `<option value="${opt.value}" ${(widget.visibilityCondition || "always") === opt.value ? "selected" : ""}>${esc(opt.label)}</option>`).join("")}
            </select>
          </label>
        </div>

        ${kind === "joystick" ? `
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding-top:6px;border-top:1px solid rgba(148,163,184,0.12);font-size:0.66rem;color:#cbd5e1;">
            <label style="display:flex;align-items:center;gap:5px;">
              <span style="color:#94a3b8;font-weight:700;">Appearance:</span>
              <select id="touch-w-appearance" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="full" ${(widget.appearance || "full") === "full" ? "selected" : ""}>Always Full Joystick</option>
                <option value="handleOnlyUntilActive" ${widget.appearance === "handleOnlyUntilActive" ? "selected" : ""}>Circular Button Until Dragged</option>
              </select>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;" title="Move the entire stick center to your finger on touch-down so you have to drag a bit to input any direction">
              <input id="touch-w-recenter-on-touch" type="checkbox" ${widget.recenterOnTouch ? "checked" : ""} />
              <span>Center Moves to Finger</span>
            </label>
            <label style="display:flex;align-items:center;gap:5px;" title="Optionally let a whole side/region of the screen auto-detect a finger and spawn/assign this stick there">
              <span style="color:#94a3b8;font-weight:700;">Touch Zone:</span>
              <select id="touch-w-activation-zone" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                ${ACTIVATION_ZONE_OPTIONS.map((z) => `<option value="${z.value}" ${(widget.activationZone || "widget") === z.value ? "selected" : ""}>${esc(z.label)}</option>`).join("")}
              </select>
            </label>
            ${(widget.activationZone || "widget") !== "widget" ? `
              <label style="display:flex;align-items:center;gap:5px;" title="Limit when this stick captures background touches in its Touch Zone to a specific locomotion stance">
                <span style="color:#94a3b8;font-weight:700;">Zone Stance:</span>
                <select id="touch-w-activation-zone-stance" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                  <option value="any" ${(!widget.activationZoneStance || widget.activationZoneStance === "any") ? "selected" : ""}>Any Stance</option>
                  <option value="roll" ${widget.activationZoneStance === "roll" ? "selected" : ""}>Roll</option>
                  <option value="walk" ${widget.activationZoneStance === "walk" ? "selected" : ""}>Walk</option>
                  <option value="fly" ${widget.activationZoneStance === "fly" ? "selected" : ""}>Fly</option>
                </select>
              </label>
            ` : ""}
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input id="touch-w-follow-drag" type="checkbox" ${widget.followDrag ? "checked" : ""} />
              <span>Follow Drag (slide base)</span>
            </label>
            ${widget.followDrag ? `
              <label style="display:inline-flex;align-items:center;gap:4px;">
                <span style="color:#94a3b8;">Threshold:</span>
                <input id="touch-w-follow-thresh" type="number" step="0.05" min="0.5" max="2.0" class="dev-input" value="${(widget.followDragThreshold ?? 1.0).toFixed(2)}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
              </label>
            ` : ""}
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Deadzone:</span>
              <input id="touch-w-deadzone" type="number" step="0.02" min="0" max="0.85" class="dev-input" value="${(widget.centerDeadzone ?? 0.28).toFixed(2)}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Tap Max (ms):</span>
              <input id="touch-w-tap-ms" type="number" step="10" min="60" max="600" class="dev-input" value="${widget.tapMaxMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Hold Min (ms):</span>
              <input id="touch-w-hold-ms" type="number" step="10" min="0" max="1000" class="dev-input" value="${widget.holdMinMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input id="touch-w-drag-cancel" type="checkbox" ${widget.enableDragCancel !== false ? "checked" : ""} />
              <span>Drag-Back-to-Center Cancel</span>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;" title="Optionally swap this widget between button mode (hold emits :hold) and full joystick mode (aim/rings)">
              <span style="color:#94a3b8;font-weight:700;">Swap Mode:</span>
              <select id="touch-w-alt-mode-swap" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="none" ${(!widget.tapTogglesAltMode && !widget.doubleTapTogglesAltMode) ? "selected" : ""}>Off</option>
                <option value="tap" ${widget.tapTogglesAltMode ? "selected" : ""}>Single Tap</option>
                <option value="doubleTap" ${(!widget.tapTogglesAltMode && widget.doubleTapTogglesAltMode) ? "selected" : ""}>Double Tap</option>
              </select>
            </label>
            ${(widget.tapTogglesAltMode || widget.doubleTapTogglesAltMode) ? `
              <label style="display:inline-flex;align-items:center;gap:4px;" title="Spring-loaded switch available while in default button mode; pulls in the chosen direction to emit :switchOn and snaps back on release">
                <span style="color:#94a3b8;font-weight:700;">Spring Switch:</span>
                <select id="touch-w-spring-switch" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                  <option value="none" ${(!widget.buttonModeSpringSwitch || widget.buttonModeSpringSwitch === "none") ? "selected" : ""}>Off</option>
                  <option value="down" ${widget.buttonModeSpringSwitch === "down" ? "selected" : ""}>Pull Down</option>
                  <option value="up" ${widget.buttonModeSpringSwitch === "up" ? "selected" : ""}>Pull Up</option>
                  <option value="left" ${widget.buttonModeSpringSwitch === "left" ? "selected" : ""}>Pull Left</option>
                  <option value="right" ${widget.buttonModeSpringSwitch === "right" ? "selected" : ""}>Pull Right</option>
                </select>
              </label>
              ${widget.buttonModeSpringSwitch && widget.buttonModeSpringSwitch !== "none" ? `
                <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;" title="Snap strictly between rest and engaged positions without rubbery elastic slide before the threshold">
                  <input id="touch-w-switch-snap" type="checkbox" ${widget.switchSnapInPlace ? "checked" : ""} />
                  <span>Snap Switch in Place</span>
                </label>
              ` : ""}
            ` : ""}
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;" title="Draw a hollow ring at the center of the screen and a cursor mirroring this stick's position inside its base once you drag in a direction">
              <input id="touch-w-char-ring" type="checkbox" ${charRingEnabled ? "checked" : ""} />
              <span>Center Ring</span>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;" title="How this joystick enters Position Lock (keeps state active when released, and re-touching offsets base from finger).">
              <span style="color:#94a3b8;font-weight:700;">Position Lock:</span>
              <select id="touch-w-pos-lock-mode" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="none" ${selectedLockTrigger === "none" ? "selected" : ""}>Off</option>
                <option value="always" ${selectedLockTrigger === "always" ? "selected" : ""}>Always Locked (Sticky)</option>
                <option value="external" ${selectedLockTrigger === "external" ? "selected" : ""}>Lock Button Only</option>
                <option value="tap" ${selectedLockTrigger === "tap" ? "selected" : ""}>Quick Tap</option>
                <option value="centerHold" ${selectedLockTrigger === "centerHold" ? "selected" : ""}>Hold Center (Pie Bar)</option>
              </select>
            </label>
            ${selectedLockTrigger === "centerHold" ? `
              <label style="display:inline-flex;align-items:center;gap:4px;" title="Milliseconds to hold in the center deadzone before the pie bar fills and locks this stick">
                <span style="color:#94a3b8;">Lock Hold (ms):</span>
                <input id="touch-w-pos-lock-ms" type="number" step="20" min="240" max="1200" class="dev-input" value="${widget.centerHoldLockMs ?? 420}" style="width:54px;font-size:0.66rem;padding:1px 4px;" />
              </label>
            ` : ""}
            ${selectedLockTrigger !== "none" && selectedLockTrigger !== "always" ? `
              <label style="display:inline-flex;align-items:center;gap:4px;" title="Sticks sharing the same Lock Group automatically unlock each other when locked (e.g. 'aim'). Leave blank to lock independently.">
                <span style="color:#94a3b8;">Lock Group:</span>
                <input id="touch-w-pos-lock-group" type="text" list="touch-lock-group-suggestions" class="dev-input" value="${esc(getDisplayLockGroup(widget))}" placeholder="e.g. aim" style="width:76px;font-size:0.66rem;padding:1px 5px;" />
                <datalist id="touch-lock-group-suggestions">
                  ${existingLockGroups.map((g) => `<option value="${esc(g)}"></option>`).join("")}
                </datalist>
              </label>
            ` : ""}
          </div>

          <!-- Joystick Rings Editor (overlapping rings allowed, e.g. 0..1 with 0..0.28 inside!) -->
          <div style="padding-top:6px;border-top:1px solid rgba(148,163,184,0.12);display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span style="font-size:0.66rem;font-weight:700;color:#e2e8f0;">⭕ Joystick Rings (${rings.length}) — overlapping inner/outer bounds supported (e.g. 0.00–1.00 + 0.00–0.28)</span>
              <button type="button" id="btn-touch-add-ring" class="btn-secondary-action" style="font-size:0.64rem;padding:2px 8px;color:#38bdf8;border:1px solid rgba(56,189,248,0.4);background:rgba(56,189,248,0.1);font-weight:600;">+ Add Ring</button>
            </div>
            ${rings.length === 0 ? `<div style="font-size:0.64rem;color:#64748b;font-style:italic;">No rings configured. Click "+ Add Ring" to define inner/outer zones (like Walk, Sprint, Deadzone, or Selection Range).</div>` : `
              <div style="display:flex;flex-direction:column;gap:4px;">
                ${rings.map((r, idx) => {
                  const { inner, outer, includeBeyondOuter, edgeOnly } = getNormalizedRingBounds(r);
                  return `
                    <div class="touch-ring-row" data-ring-idx="${idx}" style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;background:rgba(0,0,0,0.28);border:1px solid rgba(148,163,184,0.2);border-radius:4px;padding:4px 6px;font-size:0.64rem;">
                      <input type="color" class="touch-ring-color" data-ring-idx="${idx}" value="${esc(r.color || widget.color || "#38bdf8")}" style="width:22px;height:22px;padding:0;border:none;background:transparent;cursor:pointer;" />
                      <input type="text" class="touch-ring-icon dev-input" data-ring-idx="${idx}" value="${esc(r.icon ?? "")}" placeholder="🎯" title="Optional emoji shown on the center-screen visualizer dot when inside this ring" style="width:32px;text-align:center;font-size:0.72rem;padding:1px 2px;" />
                      <input type="text" class="touch-ring-name dev-input" data-ring-idx="${idx}" value="${esc(r.name || r.signalId || r.id)}" placeholder="Ring Name" style="flex:1;min-width:95px;font-size:0.68rem;padding:2px 5px;" />
                      <label style="display:inline-flex;align-items:center;gap:3px;color:#fbbf24;cursor:pointer;" title="Trigger only when dragged all the way to the outer stick border edge (matches follow-drag)">
                        <input type="checkbox" class="touch-ring-edge-only" data-ring-idx="${idx}" ${edgeOnly ? "checked" : ""} />
                        <span>Edge Only</span>
                      </label>
                      <label style="display:inline-flex;align-items:center;gap:3px;color:#94a3b8;">
                        <span>Inner</span>
                        <input type="number" step="0.02" min="0" max="0.99" class="touch-ring-inner dev-input" data-ring-idx="${idx}" value="${inner.toFixed(2)}" ${edgeOnly ? "disabled" : ""} style="width:50px;font-size:0.66rem;padding:1px 4px;" />
                      </label>
                      <label style="display:inline-flex;align-items:center;gap:3px;color:#94a3b8;">
                        <span>Outer</span>
                        <input type="number" step="0.02" min="0.01" max="1" class="touch-ring-outer dev-input" data-ring-idx="${idx}" value="${outer.toFixed(2)}" ${edgeOnly ? "disabled" : ""} style="width:50px;font-size:0.66rem;padding:1px 4px;" />
                      </label>
                      <label style="display:inline-flex;align-items:center;gap:3px;color:#cbd5e1;cursor:pointer;" title="Keep this ring active if finger drags past the outer boundary">
                        <input type="checkbox" class="touch-ring-beyond" data-ring-idx="${idx}" ${includeBeyondOuter ? "checked" : ""} ${edgeOnly ? "disabled" : ""} />
                        <span>Beyond</span>
                      </label>
                      <button type="button" class="btn-touch-delete-ring" data-ring-idx="${idx}" style="font-size:0.64rem;color:#ef4444;background:transparent;border:none;cursor:pointer;padding:0 4px;" title="Delete Ring">✕</button>
                    </div>
                  `;
                }).join("")}
              </div>
            `}
          </div>
        ` : kind === "switch" ? `
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding-top:6px;border-top:1px solid rgba(148,163,184,0.12);font-size:0.66rem;color:#cbd5e1;">
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;font-weight:700;">Appearance:</span>
              <select id="touch-w-switch-appearance" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="handleOnlyUntilDragged" ${(widget.switchAppearance || "handleOnlyUntilDragged") === "handleOnlyUntilDragged" ? "selected" : ""}>Button Until Dragged</option>
                <option value="full" ${widget.switchAppearance === "full" ? "selected" : ""}>Always Show Track</option>
              </select>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;font-weight:700;">Axis:</span>
              <select id="touch-w-switch-axis" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="vertical" ${(widget.switchAxis || "vertical") === "vertical" ? "selected" : ""}>Vertical (Up / Down)</option>
                <option value="horizontal" ${widget.switchAxis === "horizontal" ? "selected" : ""}>Horizontal (Left / Right)</option>
              </select>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;font-weight:700;">Slide Mode:</span>
              <select id="touch-w-switch-mode" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="directional" ${(widget.switchSlideMode || "directional") === "directional" ? "selected" : ""}>Directional (Up/Right = ON, Down/Left = OFF)</option>
                <option value="eitherDirectionToggles" ${widget.switchSlideMode === "eitherDirectionToggles" ? "selected" : ""}>Either Direction Toggles</option>
              </select>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;font-weight:700;">Notches:</span>
              <select id="touch-w-switch-notches" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                <option value="2" ${(widget.switchNotches ?? 2) < 3 ? "selected" : ""}>2 (On / Off)</option>
                <option value="3" ${(widget.switchNotches ?? 2) >= 3 ? "selected" : ""}>3 (Bottom / Mid / Top)</option>
              </select>
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;" title="Snap strictly between states/notches without rubbery elastic slide before the threshold">
              <input id="touch-w-switch-snap" type="checkbox" ${widget.switchSnapInPlace ? "checked" : ""} />
              <span>Snap in Place</span>
            </label>
            ${(widget.switchNotches ?? 2) >= 3 ? `
              <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;" title="Add a state underneath/left of the default notch (emits :notch:-1)">
                <input id="touch-w-switch-neg-notch" type="checkbox" ${widget.switchNegativeNotch ? "checked" : ""} />
                <span>Below-Default State</span>
              </label>
              ${widget.switchNegativeNotch ? `
                <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;" title="Release from the below-default state springs back to default">
                  <input id="touch-w-switch-neg-spring" type="checkbox" ${widget.switchNegativeNotchSpringBack !== false ? "checked" : ""} />
                  <span>Spring Back</span>
                </label>
                <label style="display:inline-flex;align-items:center;gap:4px;">
                  <span style="color:#94a3b8;">Label:</span>
                  <input id="touch-w-switch-neg-label" type="text" class="dev-input" value="${esc(widget.switchNegativeNotchLabel ?? "")}" placeholder="Brake" style="width:68px;font-size:0.66rem;padding:1px 4px;" />
                </label>
                <label style="display:inline-flex;align-items:center;gap:4px;">
                  <span style="color:#94a3b8;">Icon:</span>
                  <input id="touch-w-switch-neg-icon" type="text" class="dev-input" value="${esc(widget.switchNegativeNotchIcon ?? "")}" placeholder="🛑" style="width:36px;text-align:center;font-size:0.68rem;padding:1px 2px;" />
                </label>
                <label style="display:inline-flex;align-items:center;gap:4px;">
                  <span style="color:#94a3b8;">Color:</span>
                  <input id="touch-w-switch-neg-color" type="color" value="${esc(widget.switchNegativeNotchColor || "#ef4444")}" style="width:24px;height:20px;padding:0;border:none;background:transparent;cursor:pointer;" />
                </label>
              ` : ""}
            ` : ""}
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Track Len (×):</span>
              <input id="touch-w-switch-len" type="number" step="0.1" min="1.4" max="3.8" class="dev-input" value="${(widget.switchTrackLength ?? 2.2).toFixed(1)}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Tap Max (ms):</span>
              <input id="touch-w-tap-ms" type="number" step="10" min="60" max="600" class="dev-input" value="${widget.tapMaxMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Hold Min (ms):</span>
              <input id="touch-w-hold-ms" type="number" step="10" min="0" max="1000" class="dev-input" value="${widget.holdMinMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
          </div>
        ` : kind === "trackpad" ? `
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding-top:6px;border-top:1px solid rgba(148,163,184,0.12);font-size:0.66rem;color:#cbd5e1;">
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Aspect Ratio:</span>
              <input id="touch-w-aspect" type="number" step="0.1" min="0.5" max="3.5" class="dev-input" value="${(widget.aspectRatio ?? 1.5).toFixed(1)}" style="width:54px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Sensitivity:</span>
              <input id="touch-w-sens" type="number" step="0.1" min="0.1" max="5.0" class="dev-input" value="${(widget.sensitivity ?? 1.0).toFixed(1)}" style="width:54px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Tap Max (ms):</span>
              <input id="touch-w-tap-ms" type="number" step="10" min="60" max="600" class="dev-input" value="${widget.tapMaxMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
          </div>
        ` : `
          <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding-top:6px;border-top:1px solid rgba(148,163,184,0.12);font-size:0.66rem;color:#cbd5e1;">
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Tap Max (ms):</span>
              <input id="touch-w-tap-ms" type="number" step="10" min="60" max="600" class="dev-input" value="${widget.tapMaxMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;">
              <span style="color:#94a3b8;">Hold Min (ms):</span>
              <input id="touch-w-hold-ms" type="number" step="10" min="0" max="1000" class="dev-input" value="${widget.holdMinMs ?? 220}" style="width:52px;font-size:0.66rem;padding:1px 4px;" />
            </label>
            <label style="display:inline-flex;align-items:center;gap:4px;" title="Optional: tapping this button toggles Position Lock for joysticks in this Lock Group (e.g. 'aim')">
              <span style="color:#94a3b8;">Lock Group:</span>
              <input id="touch-w-btn-lock-group" type="text" list="touch-btn-lock-group-suggestions" class="dev-input" value="${esc(widget.lockTargetGroup ?? "")}" placeholder="none" style="width:76px;font-size:0.66rem;padding:1px 5px;" />
              <datalist id="touch-btn-lock-group-suggestions">
                ${existingLockGroups.map((g) => `<option value="${esc(g)}"></option>`).join("")}
              </datalist>
            </label>
            ${(widget.lockTargetGroup || "").trim() ? `
              <label style="display:inline-flex;align-items:center;gap:4px;" title="Default joystick to lock when nothing in this group is currently touched or locked">
                <span style="color:#94a3b8;">Default Stick:</span>
                <select id="touch-w-btn-lock-widget" class="dev-select" style="font-size:0.66rem;padding:2px 6px;">
                  <option value="">Any Stick in Group (Armed Mode)</option>
                  ${widgets
                    .filter((w) => normalizeTouchWidgetType(w.type) === "joystick")
                    .map((w) => `<option value="${esc(w.id)}" ${widget.lockTargetWidgetId === w.id ? "selected" : ""}>${esc(getWidgetIcon(w))} ${esc(getWidgetDisplayName(w))}</option>`)
                    .join("")}
                </select>
              </label>
            ` : ""}
          </div>
        `}
      </div>
    `;
  }

  public static renderTouchSlotDropdownHtml(
    blockId: string,
    slotName: string,
    currentCode: string | null | undefined,
    widgets: TouchWidgetConfig[],
    gateIdx?: number
  ): string {
    const groups = getCompatibleTriggerOptions(widgets);
    const cls = gateIdx !== undefined ? "block-slot-touch-gate-select" : "block-slot-touch-select";
    const gateAttr = gateIdx !== undefined ? `data-gate-idx="${gateIdx}"` : "";
    let foundMatch = !currentCode;

    const groupsHtml = groups
      .map(
        (g) => `
        <optgroup label="${esc(g.groupLabel)}">
          ${g.options
            .map((opt) => {
              const selected = opt.code === currentCode;
              if (selected) foundMatch = true;
              return `<option value="${esc(opt.code)}" ${selected ? "selected" : ""}>${esc(opt.label)}</option>`;
            })
            .join("")}
        </optgroup>`
      )
      .join("");

    return `
      <select
        class="${cls} dev-select"
        data-block-id="${esc(blockId)}"
        data-slot-name="${esc(slotName)}"
        ${gateAttr}
        style="font-size: 0.68rem; font-weight: 600; padding: 2px 6px; background: #0f172a; color: ${currentCode ? "#f8fafc" : "#64748b"}; border: 1px solid rgba(56, 189, 248, 0.35); border-radius: 4px; max-width: 260px;"
      >
        <option value="" ${!currentCode ? "selected" : ""}>🚫 None (Unassigned)</option>
        ${groupsHtml}
        ${!foundMatch && currentCode ? `<option value="${esc(currentCode)}" selected>⚠️ ${esc(currentCode)} (Missing)</option>` : ""}
      </select>
    `;
  }

  public static renderTouchVectorDropdownHtml(
    blockId: string,
    fieldName: string,
    currentCode: string | null | undefined,
    widgets: TouchWidgetConfig[],
    label: string,
    includeDelta = false
  ): string {
    const groups = getCompatibleVectorOptions(widgets, { includeDelta });
    let foundMatch = !currentCode;

    const groupsHtml = groups
      .map(
        (g) => `
        <optgroup label="${esc(g.groupLabel)}">
          ${g.options
            .map((opt) => {
              const selected = opt.code === currentCode;
              if (selected) foundMatch = true;
              return `<option value="${esc(opt.code)}" ${selected ? "selected" : ""}>${esc(opt.label)}</option>`;
            })
            .join("")}
        </optgroup>`
      )
      .join("");

    return `
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:5px 8px;background:rgba(56,189,248,0.06);border:1px solid rgba(56,189,248,0.22);border-radius:4px;">
        <span style="font-size:0.64rem;font-weight:700;color:#38bdf8;white-space:nowrap;">${esc(label)}:</span>
        <select
          class="block-touch-vector-select dev-select"
          data-block-id="${esc(blockId)}"
          data-field-name="${esc(fieldName)}"
          style="flex:1;min-width:170px;font-size:0.68rem;font-weight:600;padding:2px 6px;background:#0f172a;color:${currentCode ? "#f8fafc" : "#64748b"};border:1px solid rgba(56,189,248,0.35);border-radius:4px;"
        >
          <option value="" ${!currentCode ? "selected" : ""}>🚫 None (Not Connected)</option>
          ${groupsHtml}
          ${!foundMatch && currentCode ? `<option value="${esc(currentCode)}" selected>⚠️ ${esc(currentCode)} (Missing)</option>` : ""}
        </select>
      </div>
    `;
  }

  public static attachListeners(root: HTMLElement, cb: TouchBuilderCallbacks): void {
    const doc = root.ownerDocument || document;
    const win = doc.defaultView || window;

    const getOwnerPrefabId = (): string | undefined => cb.getOwnerPrefabId?.();

    const getWidgets = (): TouchWidgetConfig[] => {
      const schema = cb.getSchema();
      if (!schema) return [];
      if (!schema.touch) schema.touch = { widgets: [], rules: [] };
      if (!Array.isArray(schema.touch.widgets)) schema.touch.widgets = [];
      return schema.touch.widgets;
    };

    const getRawSelected = (): TouchWidgetConfig | undefined => {
      const id = cb.getSelectedWidgetId();
      if (!id) return undefined;
      return getWidgets().find((w) => w.id === id);
    };

    const getEditableWidget = (wid: string): TouchWidgetConfig | undefined => {
      const raw = getWidgets().find((w) => w.id === wid);
      if (!raw) return undefined;
      return TouchWidgetInheritance.createOverrideTrackingProxy(
        raw,
        getOwnerPrefabId(),
        cb.onParentMutated
      );
    };

    const getResolvedWidget = (wid: string): TouchWidgetConfig | undefined => {
      const raw = getWidgets().find((w) => w.id === wid);
      if (!raw) return undefined;
      return TouchWidgetInheritance.resolveWidget(raw, getOwnerPrefabId(), false);
    };

    const getSelected = (): TouchWidgetConfig | undefined => {
      const id = cb.getSelectedWidgetId();
      if (!id) return undefined;
      return getEditableWidget(id);
    };

    // Aspect ratio switcher
    const aspectSelect = root.querySelector("#select-touch-mock-aspect") as HTMLSelectElement | null;
    aspectSelect?.addEventListener("change", () => {
      const schema = cb.getSchema();
      if (!schema) return;
      schema.touch.mockAspectRatio = aspectSelect.value as "19.5/9" | "20/9" | "16/9";
      cb.onMutated(true);
    });

    // Uniform center-screen mirror ring scale (% of screen min dimension)
    const centerRingScaleInput = root.querySelector("#input-touch-center-ring-scale") as HTMLInputElement | null;
    centerRingScaleInput?.addEventListener("change", () => {
      const schema = cb.getSchema();
      if (!schema) return;
      const v = Number(centerRingScaleInput.value);
      if (Number.isFinite(v)) {
        const clampedPct = Math.max(10, Math.min(48, Math.round(v)));
        centerRingScaleInput.value = String(clampedPct);
        schema.touch.centerRingScale = clampedPct / 100;
        cb.onMutated(false);
      }
    });

    // Add UI element buttons
    const addWidget = (type: "joystick" | "button" | "trackpad" | "switch") => {
      const widgets = getWidgets();
      const suffix = Date.now().toString(36).slice(-4);
      const count = widgets.filter((w) => normalizeTouchWidgetType(w.type) === type).length + 1;
      const newWidget: TouchWidgetConfig =
        type === "joystick"
          ? {
              id: `stick_${suffix}`,
              name: `Stick ${count}`,
              type: "joystick",
              x: 0.5,
              y: 0.55,
              scale: 0.135,
              color: "#38bdf8",
              icon: "🕹️",
              visibilityCondition: "always",
              appearance: "handleOnlyUntilActive",
              handleScale: 0.44,
              followDrag: false,
              snapBackOnRelease: true,
              centerDeadzone: 0.25,
              tapMaxMs: 220,
              holdMinMs: 220,
              enableDragCancel: true,
              rings: [
                {
                  id: `ring_${suffix}_main`,
                  name: "Outer Area",
                  innerRadius: 0.0,
                  outerRadius: 1.0,
                  color: "#38bdf8",
                  includeBeyondOuter: true,
                },
              ],
            }
          : type === "switch"
            ? {
                id: `switch_${suffix}`,
                name: `Switch ${count}`,
                type: "switch",
                x: 0.83,
                y: 0.72,
                scale: 0.085,
                color: "#38bdf8",
                icon: "🔀",
                visibilityCondition: "always",
                tapMaxMs: 220,
                holdMinMs: 220,
                switchAxis: "vertical",
                switchTrackLength: 2.2,
                switchAppearance: "handleOnlyUntilDragged",
                switchSlideMode: "directional",
                switchSnapInPlace: true,
              }
          : type === "trackpad"
            ? {
                id: `pad_${suffix}`,
                name: `Trackpad ${count}`,
                type: "trackpad",
                x: 0.72,
                y: 0.45,
                scale: 0.14,
                aspectRatio: 1.5,
                sensitivity: 1.0,
                color: "#c084fc",
                icon: "⬜",
                visibilityCondition: "always",
                tapMaxMs: 220,
                holdMinMs: 220,
              }
            : {
                id: `btn_${suffix}`,
                name: `Button ${count}`,
                type: "button",
                x: 0.85,
                y: 0.65,
                scale: 0.08,
                color: "#38bdf8",
                icon: "🔘",
                visibilityCondition: "always",
                tapMaxMs: 220,
                holdMinMs: 220,
              };
      widgets.push(newWidget);
      cb.setSelectedWidgetId(newWidget.id);
      cb.onMutated(true);
    };

    root.querySelector("#btn-touch-add-joystick")?.addEventListener("click", () => addWidget("joystick"));
    root.querySelector("#btn-touch-add-button")?.addEventListener("click", () => addWidget("button"));
    root.querySelector("#btn-touch-add-switch")?.addEventListener("click", () => addWidget("switch"));
    root.querySelector("#btn-touch-add-trackpad")?.addEventListener("click", () => addWidget("trackpad"));

    root.querySelector("#btn-touch-reset-laser-goat")?.addEventListener("click", () => {
      const schema = cb.getSchema();
      if (!schema) return;
      const preset = createDefaultLaserGoatTouchConfig();
      schema.touch = preset;
      cb.setSelectedWidgetId(preset.widgets[0]?.id ?? null);
      cb.onResetLaserGoatPreset();
    });

    // Selection chips
    root.querySelectorAll(".btn-touch-select-chip").forEach((el) => {
      el.addEventListener("click", () => {
        const wid = (el as HTMLElement).dataset.widgetId || null;
        cb.setSelectedWidgetId(wid);
        cb.onMutated(true);
      });
    });

    // Mock-screen dragging & scaling (uses ownerDocument/defaultView so popout windows work seamlessly!)
    const mockScreen = root.querySelector("#touch-mock-screen") as HTMLElement | null;
    if (mockScreen) {
      mockScreen.addEventListener("mousedown", (e: MouseEvent) => {
        if (e.target === mockScreen) {
          cb.setSelectedWidgetId(null);
          cb.onMutated(true);
        }
      });

      root.querySelectorAll(".touch-mock-widget").forEach((el) => {
        const widgetEl = el as HTMLElement;
        widgetEl.addEventListener("mousedown", (e: MouseEvent) => {
          const target = e.target as HTMLElement | null;
          if (target?.classList.contains("touch-mock-scale-handle")) return;
          e.preventDefault();
          e.stopPropagation();

          const wid = widgetEl.dataset.widgetId;
          if (!wid) return;
          const resolvedW = getResolvedWidget(wid);
          const widget = getEditableWidget(wid);
          if (!widget || !resolvedW) return;

          const didChangeSelection = cb.getSelectedWidgetId() !== wid;
          cb.setSelectedWidgetId(wid);

          const rect = mockScreen.getBoundingClientRect();
          const startX = e.clientX;
          const startY = e.clientY;
          const origX = resolvedW.x ?? 0.5;
          const origY = resolvedW.y ?? 0.5;
          let latestX = origX;
          let latestY = origY;
          let moved = false;

          const onMove = (ev: MouseEvent) => {
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;
            if (Math.hypot(dx, dy) > 2) moved = true;
            latestX = Math.max(0.03, Math.min(0.97, origX + dx / Math.max(1, rect.width)));
            latestY = Math.max(0.04, Math.min(0.96, origY + dy / Math.max(1, rect.height)));
            widgetEl.style.left = `${latestX * 100}%`;
            widgetEl.style.top = `${latestY * 100}%`;
          };

          const onUp = () => {
            win.removeEventListener("mousemove", onMove);
            win.removeEventListener("mouseup", onUp);
            if (moved) {
              widget.x = latestX;
              widget.y = latestY;
            }
            if (moved || didChangeSelection) {
              cb.onMutated(true);
            }
          };

          win.addEventListener("mousemove", onMove);
          win.addEventListener("mouseup", onUp);
        });
      });

      root.querySelectorAll(".touch-mock-scale-handle").forEach((el) => {
        const handleEl = el as HTMLElement;
        handleEl.addEventListener("mousedown", (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();

          const wid = handleEl.dataset.widgetId;
          if (!wid) return;
          const resolvedW = getResolvedWidget(wid);
          const widget = getEditableWidget(wid);
          if (!widget || !resolvedW) return;
          const widgetEl = handleEl.closest(".touch-mock-widget") as HTMLElement | null;

          const rect = mockScreen.getBoundingClientRect();
          const centerX = rect.left + (resolvedW.x ?? 0.5) * rect.width;
          const centerY = rect.top + (resolvedW.y ?? 0.5) * rect.height;
          const startDist = Math.max(10, Math.hypot(e.clientX - centerX, e.clientY - centerY));
          const origScale = resolvedW.scale ?? 0.14;
          let latestScale = origScale;
          let resized = false;

          const onMove = (ev: MouseEvent) => {
            const curDist = Math.max(10, Math.hypot(ev.clientX - centerX, ev.clientY - centerY));
            latestScale = Math.max(0.04, Math.min(0.32, origScale * (curDist / startDist)));
            resized = true;
            if (widgetEl) {
              const sizeHPct = Math.max(6, Math.min(60, latestScale * 2 * 100));
              if (normalizeTouchWidgetType(resolvedW.type) === "switch") {
                const isHoriz = resolvedW.switchAxis === "horizontal";
                const trackPct = Math.min(58, sizeHPct * (resolvedW.switchTrackLength ?? 2.2));
                widgetEl.style.width = isHoriz ? `${trackPct}%` : `${sizeHPct * 0.55}%`;
                widgetEl.style.height = isHoriz ? `${sizeHPct * 0.55}%` : `${trackPct}%`;
              } else {
                widgetEl.style.height = `${sizeHPct}%`;
              }
            }
          };

          const onUp = () => {
            win.removeEventListener("mousemove", onMove);
            win.removeEventListener("mouseup", onUp);
            if (resized) {
              widget.scale = latestScale;
            }
            cb.onMutated(true);
          };

          win.addEventListener("mousemove", onMove);
          win.addEventListener("mouseup", onUp);
        });
      });
    }

    // Selected widget editor controls
    const rawSelected = getRawSelected();
    const selected = getSelected();
    if (!selected || !rawSelected) return;

    const inheritSourceSel = root.querySelector("#touch-w-inherit-source") as HTMLSelectElement | null;
    inheritSourceSel?.addEventListener("change", () => {
      const ownerPrefabId = getOwnerPrefabId();
      const parentId = inheritSourceSel.value;
      if (!parentId) {
        TouchWidgetInheritance.detachInheritance(rawSelected, ownerPrefabId);
      } else {
        TouchWidgetInheritance.attachInheritance(rawSelected, parentId, ownerPrefabId);
      }
      cb.onMutated(true);
    });

    const inheritPosChk = root.querySelector("#touch-w-inherit-pos") as HTMLInputElement | null;
    inheritPosChk?.addEventListener("change", () => {
      TouchWidgetInheritance.setInheritPosition(rawSelected, inheritPosChk.checked, getOwnerPrefabId());
      cb.onMutated(true);
    });

    const inheritScaleChk = root.querySelector("#touch-w-inherit-scale") as HTMLInputElement | null;
    inheritScaleChk?.addEventListener("change", () => {
      TouchWidgetInheritance.setInheritScale(rawSelected, inheritScaleChk.checked, getOwnerPrefabId());
      cb.onMutated(true);
    });

    root.querySelector("#btn-touch-widget-delete")?.addEventListener("click", () => {
      const widgets = getWidgets();
      const idx = widgets.findIndex((w) => w.id === rawSelected.id);
      if (idx >= 0) {
        widgets.splice(idx, 1);
        cb.setSelectedWidgetId(null);
        cb.onMutated(true);
      }
    });

    root.querySelector("#btn-touch-widget-duplicate")?.addEventListener("click", () => {
      const widgets = getWidgets();
      const resolvedCopy = TouchWidgetInheritance.resolveWidget(rawSelected, getOwnerPrefabId(), true);
      delete resolvedCopy.inheritFromPrefabId;
      delete resolvedCopy.inheritWidgetId;
      delete resolvedCopy.inheritPosition;
      delete resolvedCopy.inheritScale;
      const suffix = Date.now().toString(36).slice(-4);
      resolvedCopy.id = `${rawSelected.id}_${suffix}`;
      resolvedCopy.name = `${getWidgetDisplayName(resolvedCopy)} Copy`;
      resolvedCopy.x = Math.min(0.95, (resolvedCopy.x ?? 0.5) + 0.05);
      resolvedCopy.y = Math.max(0.05, (resolvedCopy.y ?? 0.5) - 0.05);
      widgets.push(resolvedCopy);
      cb.setSelectedWidgetId(resolvedCopy.id);
      cb.onMutated(true);
    });

    const nameInput = root.querySelector("#touch-w-name") as HTMLInputElement | null;
    nameInput?.addEventListener("change", () => {
      selected.name = nameInput.value.trim() || selected.id;
      cb.onMutated(true);
    });

    const typeSelect = root.querySelector("#touch-w-type") as HTMLSelectElement | null;
    typeSelect?.addEventListener("change", () => {
      selected.type = typeSelect.value as TouchWidgetConfig["type"];
      if (selected.type === "joystick" && !Array.isArray(selected.rings)) {
        selected.rings = [];
      }
      cb.onMutated(true);
    });

    const iconInput = root.querySelector("#touch-w-icon") as HTMLInputElement | null;
    iconInput?.addEventListener("change", () => {
      const trimmed = iconInput.value.trim();
      selected.icon = trimmed;
      if (trimmed && Array.isArray(selected.switchNotchIcons) && selected.switchNotchIcons.length >= 2) {
        selected.switchNotchIcons[1] = trimmed;
      }
      cb.onMutated(true);
    });

    const colorInput = root.querySelector("#touch-w-color") as HTMLInputElement | null;
    colorInput?.addEventListener("input", () => {
      selected.color = colorInput.value;
      cb.onMutated(false);
    });
    colorInput?.addEventListener("change", () => {
      selected.color = colorInput.value;
      cb.onMutated(true);
    });

    const xInput = root.querySelector("#touch-w-x") as HTMLInputElement | null;
    xInput?.addEventListener("change", () => {
      const v = Number(xInput.value);
      if (Number.isFinite(v)) selected.x = Math.max(0, Math.min(1, v / 100));
      cb.onMutated(true);
    });

    const yInput = root.querySelector("#touch-w-y") as HTMLInputElement | null;
    yInput?.addEventListener("change", () => {
      const v = Number(yInput.value);
      if (Number.isFinite(v)) selected.y = Math.max(0, Math.min(1, v / 100));
      cb.onMutated(true);
    });

    const scaleInput = root.querySelector("#touch-w-scale") as HTMLInputElement | null;
    scaleInput?.addEventListener("change", () => {
      const v = Number(scaleInput.value);
      if (Number.isFinite(v)) selected.scale = Math.max(0.04, Math.min(0.32, v / 100));
      cb.onMutated(true);
    });

    const handleScaleInput = root.querySelector("#touch-w-handle-scale") as HTMLInputElement | null;
    handleScaleInput?.addEventListener("change", () => {
      const v = Number(handleScaleInput.value);
      if (Number.isFinite(v)) {
        const clamped = Math.max(0.10, Math.min(1.0, v / 100));
        selected.handleScale = Math.round(clamped * 1000) / 1000;
      }
      cb.onMutated(true);
    });

    const visSelect = root.querySelector("#touch-w-visibility") as HTMLSelectElement | null;
    visSelect?.addEventListener("change", () => {
      selected.visibilityCondition = visSelect.value as TouchVisibilityCondition;
      cb.onMutated(false);
    });

    const appSelect = root.querySelector("#touch-w-appearance") as HTMLSelectElement | null;
    appSelect?.addEventListener("change", () => {
      selected.appearance = appSelect.value as "full" | "handleOnlyUntilActive";
      cb.onMutated(true);
    });

    const recenterChk = root.querySelector("#touch-w-recenter-on-touch") as HTMLInputElement | null;
    recenterChk?.addEventListener("change", () => {
      selected.recenterOnTouch = recenterChk.checked;
      cb.onMutated(false);
    });

    const zoneSelect = root.querySelector("#touch-w-activation-zone") as HTMLSelectElement | null;
    zoneSelect?.addEventListener("change", () => {
      selected.activationZone = zoneSelect.value as TouchActivationZone;
      cb.onMutated(true);
    });

    const zoneStanceSelect = root.querySelector("#touch-w-activation-zone-stance") as HTMLSelectElement | null;
    zoneStanceSelect?.addEventListener("change", () => {
      selected.activationZoneStance = zoneStanceSelect.value as "any" | "roll" | "walk" | "fly";
      cb.onMutated(false);
    });

    const followChk = root.querySelector("#touch-w-follow-drag") as HTMLInputElement | null;
    followChk?.addEventListener("change", () => {
      selected.followDrag = followChk.checked;
      cb.onMutated(true);
    });

    const followThresh = root.querySelector("#touch-w-follow-thresh") as HTMLInputElement | null;
    followThresh?.addEventListener("change", () => {
      const v = Number(followThresh.value);
      if (Number.isFinite(v)) selected.followDragThreshold = Math.max(0.5, Math.min(2.0, v));
      cb.onMutated(false);
    });

    const dzInput = root.querySelector("#touch-w-deadzone") as HTMLInputElement | null;
    dzInput?.addEventListener("change", () => {
      const v = Number(dzInput.value);
      if (Number.isFinite(v)) selected.centerDeadzone = Math.max(0, Math.min(0.85, v));
      cb.onMutated(true);
    });

    const tapInput = root.querySelector("#touch-w-tap-ms") as HTMLInputElement | null;
    tapInput?.addEventListener("change", () => {
      const v = Number(tapInput.value);
      if (Number.isFinite(v)) selected.tapMaxMs = Math.max(60, Math.min(600, v));
      cb.onMutated(false);
    });

    const holdInput = root.querySelector("#touch-w-hold-ms") as HTMLInputElement | null;
    holdInput?.addEventListener("change", () => {
      const v = Number(holdInput.value);
      if (Number.isFinite(v)) selected.holdMinMs = Math.max(0, Math.min(1000, v));
      cb.onMutated(false);
    });

    const cancelChk = root.querySelector("#touch-w-drag-cancel") as HTMLInputElement | null;
    cancelChk?.addEventListener("change", () => {
      selected.enableDragCancel = cancelChk.checked;
      cb.onMutated(false);
    });

    const altModeSwapSel = root.querySelector("#touch-w-alt-mode-swap") as HTMLSelectElement | null;
    altModeSwapSel?.addEventListener("change", () => {
      const val = altModeSwapSel.value;
      selected.tapTogglesAltMode = val === "tap";
      selected.doubleTapTogglesAltMode = val === "doubleTap";
      cb.onMutated(true);
    });

    const springSwitchSel = root.querySelector("#touch-w-spring-switch") as HTMLSelectElement | null;
    springSwitchSel?.addEventListener("change", () => {
      selected.buttonModeSpringSwitch = springSwitchSel.value as "none" | "down" | "up" | "left" | "right";
      cb.onMutated(true);
    });

    const charRingChk = root.querySelector("#touch-w-char-ring") as HTMLInputElement | null;
    charRingChk?.addEventListener("change", () => {
      selected.showCharacterRing = Boolean(charRingChk.checked);
      cb.onMutated(true);
    });

    const posLockModeSel = root.querySelector("#touch-w-pos-lock-mode") as HTMLSelectElement | null;
    posLockModeSel?.addEventListener("change", () => {
      const mode = posLockModeSel.value as "none" | "always" | "external" | "tap" | "centerHold";
      selected.positionLockTrigger = mode;
      selected.tapTogglesPositionLock = mode === "tap";
      if (mode === "centerHold" && !selected.centerHoldLockMs) {
        selected.centerHoldLockMs = 420;
      }
      cb.onMutated(true);
    });

    const posLockMsInput = root.querySelector("#touch-w-pos-lock-ms") as HTMLInputElement | null;
    posLockMsInput?.addEventListener("change", () => {
      const v = Number(posLockMsInput.value);
      if (Number.isFinite(v)) {
        selected.centerHoldLockMs = Math.max(240, Math.min(1200, Math.round(v)));
      }
      cb.onMutated(false);
    });

    const posLockGroupInput = root.querySelector("#touch-w-pos-lock-group") as HTMLInputElement | null;
    posLockGroupInput?.addEventListener("change", () => {
      selected.positionLockGroup = posLockGroupInput.value.trim();
      cb.onMutated(false);
    });

    const btnLockGroupInput = root.querySelector("#touch-w-btn-lock-group") as HTMLInputElement | null;
    btnLockGroupInput?.addEventListener("change", () => {
      const trimmed = btnLockGroupInput.value.trim();
      selected.lockTargetGroup = trimmed || undefined;
      if (!trimmed) {
        selected.lockTargetWidgetId = undefined;
      }
      cb.onMutated(true);
    });

    const btnLockWidgetSel = root.querySelector("#touch-w-btn-lock-widget") as HTMLSelectElement | null;
    btnLockWidgetSel?.addEventListener("change", () => {
      selected.lockTargetWidgetId = btnLockWidgetSel.value || undefined;
      cb.onMutated(false);
    });

    const arInput = root.querySelector("#touch-w-aspect") as HTMLInputElement | null;
    arInput?.addEventListener("change", () => {
      const v = Number(arInput.value);
      if (Number.isFinite(v)) selected.aspectRatio = Math.max(0.5, Math.min(3.5, v));
      cb.onMutated(true);
    });

    const sensInput = root.querySelector("#touch-w-sens") as HTMLInputElement | null;
    sensInput?.addEventListener("change", () => {
      const v = Number(sensInput.value);
      if (Number.isFinite(v)) selected.sensitivity = Math.max(0.1, Math.min(5.0, v));
      cb.onMutated(false);
    });

    const swAppSel = root.querySelector("#touch-w-switch-appearance") as HTMLSelectElement | null;
    swAppSel?.addEventListener("change", () => {
      selected.switchAppearance = swAppSel.value as "full" | "handleOnlyUntilDragged";
      cb.onMutated(true);
    });

    const swAxisSel = root.querySelector("#touch-w-switch-axis") as HTMLSelectElement | null;
    swAxisSel?.addEventListener("change", () => {
      selected.switchAxis = swAxisSel.value as "vertical" | "horizontal";
      cb.onMutated(true);
    });

    const swModeSel = root.querySelector("#touch-w-switch-mode") as HTMLSelectElement | null;
    swModeSel?.addEventListener("change", () => {
      selected.switchSlideMode = swModeSel.value as "eitherDirectionToggles" | "directional";
      cb.onMutated(false);
    });

    const swNotchesSel = root.querySelector("#touch-w-switch-notches") as HTMLSelectElement | null;
    swNotchesSel?.addEventListener("change", () => {
      selected.switchNotches = Math.max(2, Math.min(3, Math.round(Number(swNotchesSel.value) || 2)));
      cb.onMutated(true);
    });

    const swSnapChk = root.querySelector("#touch-w-switch-snap") as HTMLInputElement | null;
    swSnapChk?.addEventListener("change", () => {
      selected.switchSnapInPlace = swSnapChk.checked;
      cb.onMutated(false);
    });

    const swNegNotchChk = root.querySelector("#touch-w-switch-neg-notch") as HTMLInputElement | null;
    swNegNotchChk?.addEventListener("change", () => {
      selected.switchNegativeNotch = swNegNotchChk.checked;
      if (swNegNotchChk.checked && selected.switchNegativeNotchSpringBack === undefined) {
        selected.switchNegativeNotchSpringBack = true;
      }
      cb.onMutated(true);
    });

    const swNegSpringChk = root.querySelector("#touch-w-switch-neg-spring") as HTMLInputElement | null;
    swNegSpringChk?.addEventListener("change", () => {
      selected.switchNegativeNotchSpringBack = swNegSpringChk.checked;
      cb.onMutated(false);
    });

    const swNegLabelInp = root.querySelector("#touch-w-switch-neg-label") as HTMLInputElement | null;
    swNegLabelInp?.addEventListener("change", () => {
      selected.switchNegativeNotchLabel = swNegLabelInp.value.trim() || undefined;
      cb.onMutated(true);
    });

    const swNegIconInp = root.querySelector("#touch-w-switch-neg-icon") as HTMLInputElement | null;
    swNegIconInp?.addEventListener("change", () => {
      selected.switchNegativeNotchIcon = swNegIconInp.value.trim() || undefined;
      cb.onMutated(false);
    });

    const swNegColorInp = root.querySelector("#touch-w-switch-neg-color") as HTMLInputElement | null;
    swNegColorInp?.addEventListener("change", () => {
      selected.switchNegativeNotchColor = swNegColorInp.value;
      cb.onMutated(false);
    });

    const swLenInput = root.querySelector("#touch-w-switch-len") as HTMLInputElement | null;
    swLenInput?.addEventListener("change", () => {
      const v = Number(swLenInput.value);
      if (Number.isFinite(v)) selected.switchTrackLength = Math.max(1.4, Math.min(3.8, Math.round(v * 10) / 10));
      cb.onMutated(true);
    });

    // Joystick rings editor (overlapping rings supported!)
    root.querySelector("#btn-touch-add-ring")?.addEventListener("click", () => {
      if (!Array.isArray(selected.rings)) selected.rings = [];
      const suffix = Date.now().toString(36).slice(-4);
      const newRing: TouchDeflectionRing = {
        id: `ring_${suffix}`,
        name: `Ring ${selected.rings.length + 1}`,
        innerRadius: 0.0,
        outerRadius: 1.0,
        color: selected.color || "#38bdf8",
        includeBeyondOuter: true,
      };
      selected.rings.push(newRing);
      cb.onMutated(true);
    });

    const getRing = (idx: number): TouchDeflectionRing | undefined =>
      Array.isArray(selected.rings) ? selected.rings[idx] : undefined;

    root.querySelectorAll(".touch-ring-color").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        r.color = inp.value;
        cb.onMutated(true);
      });
    });

    root.querySelectorAll(".touch-ring-icon").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        r.icon = inp.value.trim() || undefined;
        cb.onMutated(false);
      });
    });

    root.querySelectorAll(".touch-ring-name").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        r.name = inp.value.trim() || r.id;
        cb.onMutated(true);
      });
    });

    root.querySelectorAll(".touch-ring-inner").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        const v = Number(inp.value);
        if (Number.isFinite(v)) {
          r.innerRadius = Math.max(0, Math.min(0.99, v));
          if ((r.outerRadius ?? 1) <= r.innerRadius) {
            r.outerRadius = Math.min(1, r.innerRadius + 0.05);
          }
        }
        cb.onMutated(true);
      });
    });

    root.querySelectorAll(".touch-ring-outer").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        const v = Number(inp.value);
        if (Number.isFinite(v)) {
          r.outerRadius = Math.max(0.01, Math.min(1, v));
          if ((r.innerRadius ?? 0) >= r.outerRadius) {
            r.innerRadius = Math.max(0, r.outerRadius - 0.05);
          }
        }
        cb.onMutated(true);
      });
    });

    root.querySelectorAll(".touch-ring-edge-only").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        r.edgeOnly = inp.checked;
        if (r.edgeOnly) {
          r.innerRadius = 1.0;
          r.outerRadius = 1.0;
          r.includeBeyondOuter = true;
        } else if ((r.innerRadius ?? 0) >= 0.99) {
          r.innerRadius = 0.78;
          r.outerRadius = 1.0;
          r.includeBeyondOuter = true;
        }
        cb.onMutated(true);
      });
    });

    root.querySelectorAll(".touch-ring-beyond").forEach((el) => {
      const inp = el as HTMLInputElement;
      inp.addEventListener("change", () => {
        const r = getRing(Number(inp.dataset.ringIdx));
        if (!r) return;
        r.includeBeyondOuter = inp.checked;
        cb.onMutated(false);
      });
    });

    root.querySelectorAll(".btn-touch-delete-ring").forEach((el) => {
      const btn = el as HTMLButtonElement;
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.ringIdx);
        if (Array.isArray(selected.rings) && idx >= 0 && idx < selected.rings.length) {
          selected.rings.splice(idx, 1);
          cb.onMutated(true);
        }
      });
    });
  }
}
