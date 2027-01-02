import type { DevPanel } from "../DevPanel.js";
import {
  radarSettingsStore,
  type RadarDisplayMode,
  type RadarSettings,
  type RadarVisionMode,
} from "../RadarSettings.js";

function modeLabel(mode: RadarDisplayMode): string {
  if (mode === "compass") return "Compass";
  if (mode === "map") return "Map";
  return "Off";
}

export class RadarPanelSection {
  private static boundPanels = new WeakSet<DevPanel>();

  public static render(panel: DevPanel): void {
    const panelEl = (panel as any).container as HTMLElement;
    const container = panelEl.querySelector("#radar-settings-content") as HTMLElement | null;
    if (!container) return;

    const s = radarSettingsStore.getSettings();
    const mode = radarSettingsStore.getModeForPlayer("primary");

    const badge = panelEl.querySelector("#badge-radar-mode") as HTMLElement | null;
    if (badge) {
      badge.textContent = modeLabel(mode);
    }

    const rowToggle = (key: keyof RadarSettings, label: string, checked: boolean) => `
      <label style="display:flex;align-items:center;gap:6px;font-size:0.74rem;color:#e2e8f0;cursor:pointer;">
        <input type="checkbox" data-radar-bool="${key}" ${checked ? "checked" : ""} />
        <span>${label}</span>
      </label>
    `;

    const rowSlider = (
      key: keyof RadarSettings,
      label: string,
      value: number,
      min: number,
      max: number,
      step: number,
      suffix: string
    ) => `
      <div style="display:flex;flex-direction:column;gap:2px;margin-top:6px;">
        <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:#cbd5e1;">
          <span>${label}</span>
          <span data-radar-val="${key}" style="font-family:monospace;color:#38bdf8;font-weight:700;">${
            key === "maxRange" && value === 0 ? "Unlimited" : `${Number(value.toFixed(2))}${suffix}`
          }</span>
        </div>
        <input type="range" data-radar-num="${key}" data-radar-suffix="${suffix}" min="${min}" max="${max}" step="${step}" value="${value}" style="width:100%;" />
      </div>
    `;

    container.innerHTML = `
      <div style="display:flex;gap:4px;margin-bottom:8px;">
        ${(["off", "compass", "map"] as RadarDisplayMode[])
          .map(
            (m) => `
            <button type="button" data-radar-set-mode="${m}" class="secondary-btn" style="flex:1;padding:4px 6px;font-size:0.72rem;${
              mode === m
                ? "background:rgba(56,189,248,0.28);border-color:#38bdf8;color:#f8fafc;font-weight:700;"
                : ""
            }">${m === "off" ? "Off" : m === "compass" ? "🧭 Compass" : "🗺️ Map"}</button>
          `
          )
          .join("")}
      </div>

      <div style="margin-bottom:8px;">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:4px;">Vision Rules</div>
        <select id="sel-radar-vision-mode" style="width:100%;font-size:0.74rem;padding:4px 6px;background:rgba(15,23,42,0.85);color:#f1f5f9;border:1px solid rgba(148,163,184,0.35);border-radius:6px;">
          <option value="lineOfSight" ${s.visionMode === "lineOfSight" ? "selected" : ""}>3D Line of Sight</option>
          <option value="rangeOnly" ${s.visionMode === "rangeOnly" ? "selected" : ""}>Range Only (Ignore Walls)</option>
          <option value="seeEverything" ${s.visionMode === "seeEverything" ? "selected" : ""}>See Everything</option>
        </select>
        ${rowSlider("maxRange", "Max Range (0 = Unlimited)", s.maxRange, 0, 50, 1, "m")}
        <div style="display:grid;grid-template-columns:1fr;gap:4px;margin-top:6px;">
          ${rowToggle("losColliderSamples", "Any Collider Edge LOS (not center-only)", s.losColliderSamples)}
          ${rowToggle("showOnScreenTargetsOnCompass", "Show On-Screen Targets on Compass", s.showOnScreenTargetsOnCompass)}
          ${rowToggle("hideHeldBySelf", "Hide Item Held by Self", s.hideHeldBySelf)}
        </div>
      </div>

      <div style="margin-bottom:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:4px;">Visible Categories</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;">
          ${rowToggle("showCharacters", "Characters", s.showCharacters)}
          ${rowToggle("showFood", "Food 🍎", s.showFood)}
          ${rowToggle("showMedpacks", "Medpacks 🩹", s.showMedpacks)}
          ${rowToggle("showGuns", "Guns 🔫", s.showGuns)}
          ${rowToggle("showOtherItems", "Other Items 🪨", s.showOtherItems)}
          ${rowToggle("showBullets", "Bullets •", s.showBullets)}
        </div>
      </div>

      <div style="margin-bottom:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
          <span style="font-size:0.72rem;font-weight:700;color:#94a3b8;">Information Detail</span>
          <div style="display:flex;gap:3px;">
            <button type="button" data-radar-preset="minimal" class="secondary-btn" style="padding:1px 5px;font-size:0.66rem;">Min</button>
            <button type="button" data-radar-preset="standard" class="secondary-btn" style="padding:1px 5px;font-size:0.66rem;">Std</button>
            <button type="button" data-radar-preset="full" class="secondary-btn" style="padding:1px 5px;font-size:0.66rem;">Full</button>
          </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;">
          ${rowToggle("showEmoji", "Emojis", s.showEmoji)}
          ${rowToggle("showColor", "Colors", s.showColor)}
          ${rowToggle("showDistanceScale", "Distance Scale", s.showDistanceScale)}
          ${rowToggle("showDistanceText", "Distance Text", s.showDistanceText)}
          ${rowToggle("showElevationIndicator", "Elevation ▲/▼", s.showElevationIndicator)}
          ${rowToggle("showHealthRing", "HP Ring", s.showHealthRing)}
          ${rowToggle("showCharacterNames", "Names", s.showCharacterNames)}
          ${rowToggle("showFacingDirection", "Facing Cone", s.showFacingDirection)}
        </div>
      </div>

      <div style="margin-bottom:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:2px;">Lost-Sight Memory</div>
        ${rowSlider("lostSightCharactersFadeSec", "Compass Character Fade", s.lostSightCharactersFadeSec, 0, 10, 0.25, "s")}
        ${rowSlider("lostSightItemsFadeSec", "Compass Item Fade", s.lostSightItemsFadeSec, 0, 10, 0.25, "s")}
        ${rowSlider("mapLostSightExpandSec", "Map Airbrush Duration", s.mapLostSightExpandSec, 0, 12, 0.25, "s")}
        ${rowSlider("mapLostSightExpandSpeed", "Map Airbrush Speed", s.mapLostSightExpandSpeed, 0, 10, 0.25, "m/s")}
        <div style="margin-top:5px;">
          ${rowToggle("mapLostSightAffectsItems", "Airbrush Items on Map Too", s.mapLostSightAffectsItems)}
        </div>
      </div>

      <div style="margin-bottom:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:2px;">Compass Appearance</div>
        ${rowSlider("compassRadiusPx", "Radius", s.compassRadiusPx, 60, 260, 5, "px")}
        ${rowSlider("compassOpacity", "Opacity", s.compassOpacity, 0.15, 1, 0.05, "")}
        ${rowSlider("compassEdgeMarginPx", "Edge Warp Margin", s.compassEdgeMarginPx, 10, 64, 2, "px")}
        <div style="margin-top:5px;">
          ${rowToggle("compassShowRingOutline", "Show Ring Outline & Cardinals", s.compassShowRingOutline)}
        </div>
      </div>

      <div style="margin-bottom:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:2px;">Minimap Appearance</div>
        ${rowSlider("mapOpacity", "Overlay Opacity", s.mapOpacity, 0.1, 1, 0.05, "")}
        ${rowSlider("mapScale", "Overlay Size", s.mapScale, 0.3, 0.95, 0.02, "")}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:5px;">
          ${rowToggle("mapShowWalls", "Show Walls", s.mapShowWalls)}
          ${rowToggle("mapShowWallHeights", "Shade Heights", s.mapShowWallHeights)}
        </div>
      </div>

      <button type="button" id="btn-radar-reset-defaults" class="secondary-btn" style="width:100%;padding:5px;font-size:0.72rem;">Reset Defaults</button>
    `;

    // Bind dynamic inner controls
    container.querySelectorAll<HTMLButtonElement>("[data-radar-set-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.radarSetMode as RadarDisplayMode | undefined;
        if (next) radarSettingsStore.setModeForPlayer(next, "primary");
      });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-radar-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = btn.dataset.radarPreset as "minimal" | "standard" | "full" | undefined;
        if (preset) radarSettingsStore.applyDetailPreset(preset);
      });
    });

    const visionSel = container.querySelector("#sel-radar-vision-mode") as HTMLSelectElement | null;
    visionSel?.addEventListener("change", () => {
      radarSettingsStore.updateSettings({ visionMode: visionSel.value as RadarVisionMode });
    });

    container.querySelectorAll<HTMLInputElement>("[data-radar-bool]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const key = cb.dataset.radarBool as keyof RadarSettings;
        radarSettingsStore.updateSettings({ [key]: cb.checked } as Partial<RadarSettings>);
      });
    });

    container.querySelectorAll<HTMLInputElement>("[data-radar-num]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const key = slider.dataset.radarNum as keyof RadarSettings;
        const suffix = slider.dataset.radarSuffix || "";
        const val = Number(slider.value);
        const valEl = container.querySelector(`[data-radar-val="${key}"]`) as HTMLElement | null;
        if (valEl) {
          valEl.textContent = key === "maxRange" && val === 0 ? "Unlimited" : `${Number(val.toFixed(2))}${suffix}`;
        }
        radarSettingsStore.updateSettings({ [key]: val } as Partial<RadarSettings>);
      });
    });

    const resetBtn = container.querySelector("#btn-radar-reset-defaults") as HTMLButtonElement | null;
    resetBtn?.addEventListener("click", () => {
      radarSettingsStore.resetSettings();
    });
  }

  public static bindStaticControls(panel: DevPanel): void {
    if (RadarPanelSection.boundPanels.has(panel)) return;
    RadarPanelSection.boundPanels.add(panel);

    const panelEl = (panel as any).container as HTMLElement;
    radarSettingsStore.subscribe(() => {
      const badge = panelEl.querySelector("#badge-radar-mode") as HTMLElement | null;
      if (badge) {
        badge.textContent = modeLabel(radarSettingsStore.getModeForPlayer("primary"));
      }
      const body = panelEl.querySelector("#collapse-body-radar-settings") as HTMLElement | null;
      // Avoid tearing down a slider mid-drag: only re-render when the active element is not a radar slider
      const active = document.activeElement as HTMLInputElement | null;
      const draggingSlider = Boolean(active && active.dataset?.radarNum && body?.contains(active));
      if (!draggingSlider && body && body.style.display !== "none") {
        RadarPanelSection.render(panel);
      }
    });

    RadarPanelSection.render(panel);
  }
}
