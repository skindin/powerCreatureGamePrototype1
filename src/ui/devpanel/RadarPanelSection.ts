import type { DevPanel } from "../DevPanel.js";
import { DevConfigPersistence } from "./DevConfigPersistence.js";
import {
  radarSettingsStore,
  type RadarDisplayMode,
  type RadarSettings,
} from "../RadarSettings.js";
import {
  sightSettingsStore,
  type SightSettings,
  type SightVisionMode,
} from "../../engine/sight/SightSettings.js";

function modeLabel(mode: RadarDisplayMode): string {
  if (!radarSettingsStore.isAnyModeAllowed()) return "Disabled";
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
    const sight = sightSettingsStore.getSettings();
    const mode = radarSettingsStore.getModeForPlayer("primary");
    const isOnlineLocked = Boolean((panel as any).isOnlineLocked);
    const hasUnsaved = radarSettingsStore.hasUnsavedChanges() || sightSettingsStore.hasUnsavedChanges();
    const anyAllowed = radarSettingsStore.isAnyModeAllowed();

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

    const rowSightToggle = (key: keyof SightSettings, label: string, checked: boolean) => `
      <label style="display:flex;align-items:center;gap:6px;font-size:0.74rem;color:#e2e8f0;cursor:pointer;">
        <input type="checkbox" data-sight-bool="${key}" ${checked ? "checked" : ""} />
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
          <span data-radar-val="${key}" style="font-family:monospace;color:#38bdf8;font-weight:700;">${Number(value.toFixed(2))}${suffix}</span>
        </div>
        <input type="range" data-radar-num="${key}" data-radar-suffix="${suffix}" min="${min}" max="${max}" step="${step}" value="${value}" style="width:100%;" />
      </div>
    `;

    const rowSightSlider = (
      key: keyof SightSettings,
      label: string,
      value: number,
      min: number,
      max: number,
      step: number,
      suffix: string
    ) => {
      const zeroLabel =
        key === "maxRange" ? "Unlimited" : key === "alwaysVisibleRadius" ? "Strict LOS" : null;
      return `
      <div style="display:flex;flex-direction:column;gap:2px;margin-top:6px;">
        <div style="display:flex;justify-content:space-between;font-size:0.72rem;color:#cbd5e1;">
          <span>${label}</span>
          <span data-sight-val="${key}" style="font-family:monospace;color:#a78bfa;font-weight:700;">${
            zeroLabel && value === 0 ? zeroLabel : `${Number(value.toFixed(2))}${suffix}`
          }</span>
        </div>
        <input type="range" data-sight-num="${key}" data-sight-suffix="${suffix}" min="${min}" max="${max}" step="${step}" value="${value}" style="width:100%;" />
      </div>
    `;
    };

    container.innerHTML = `
      <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;padding:6px;border-radius:6px;background:rgba(15,23,42,0.7);border:1px solid rgba(148,163,184,0.22);">
        <button type="button" id="btn-radar-save-project" class="secondary-btn" ${isOnlineLocked ? "disabled" : ""} style="padding:4px 8px;font-size:0.72rem;white-space:nowrap;${
          isOnlineLocked ? "opacity:0.45;cursor:not-allowed;" : "background:rgba(34,197,94,0.18);border-color:rgba(34,197,94,0.5);color:#bbf7d0;font-weight:700;"
        }">💾 Save to Project</button>
        <span id="radar-save-status" style="font-size:0.68rem;font-weight:600;color:${
          isOnlineLocked ? "#94a3b8" : hasUnsaved ? "#f59e0b" : "#4ade80"
        };">${
          isOnlineLocked
            ? "🔒 Online read-only"
            : hasUnsaved
            ? "● Unsaved changes"
            : "✓ Saved to project"
        }</span>
      </div>

      <div style="margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid rgba(148,163,184,0.18);">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:4px;">Feature Availability (Dev Locks)</div>
        <div style="display:grid;grid-template-columns:1fr;gap:4px;">
          ${rowToggle("allowCompass", "Allow Compass (M / D-Pad / Touch)", s.allowCompass)}
          ${rowToggle("allowMap", "Allow Minimap (M / D-Pad / Touch)", s.allowMap)}
        </div>
        <div style="display:flex;align-items:center;gap:6px;margin-top:6px;">
          <label for="sel-radar-default-mode" style="font-size:0.72rem;color:#cbd5e1;white-space:nowrap;">Default Mode on Boot</label>
          <select id="sel-radar-default-mode" style="flex:1;font-size:0.72rem;padding:3px 6px;background:rgba(15,23,42,0.85);color:#f1f5f9;border:1px solid rgba(148,163,184,0.35);border-radius:6px;">
            <option value="off" ${s.defaultMode === "off" ? "selected" : ""}>Off</option>
            <option value="compass" ${s.defaultMode === "compass" ? "selected" : ""} ${!s.allowCompass ? "disabled" : ""}>Compass</option>
            <option value="map" ${s.defaultMode === "map" ? "selected" : ""} ${!s.allowMap ? "disabled" : ""}>Minimap</option>
          </select>
        </div>
        ${
          !anyAllowed
            ? `<div style="margin-top:5px;font-size:0.68rem;color:#fca5a5;background:rgba(127,29,29,0.35);border:1px solid rgba(248,113,113,0.4);border-radius:5px;padding:4px 6px;">Compass &amp; Minimap are disabled for all players and controllers.</div>`
            : ""
        }
      </div>

      <div style="display:flex;gap:4px;margin-bottom:8px;">
        ${(["off", "compass", "map"] as RadarDisplayMode[])
          .map((m) => {
            const allowed = radarSettingsStore.isModeAllowed(m);
            const active = mode === m && allowed;
            return `
            <button type="button" data-radar-set-mode="${m}" class="secondary-btn" ${allowed ? "" : "disabled"} style="flex:1;padding:4px 6px;font-size:0.72rem;${
              !allowed
                ? "opacity:0.4;cursor:not-allowed;"
                : active
                ? "background:rgba(56,189,248,0.28);border-color:#38bdf8;color:#f8fafc;font-weight:700;"
                : ""
            }">${m === "off" ? "Off" : m === "compass" ? "🧭 Compass" : "🗺️ Map"}</button>
          `;
          })
          .join("")}
      </div>

      <div style="margin-bottom:8px;padding:6px 7px;border-radius:6px;background:rgba(30,27,75,0.45);border:1px solid rgba(167,139,250,0.35);">
        <div style="font-size:0.72rem;font-weight:700;color:#c4b5fd;margin-bottom:4px;">👁️ Sight &amp; Fog-of-War (${sight.serverWithholdOutOfView ? "Server Withholding" : "Client Concealing"})</div>
        <select id="sel-sight-vision-mode" style="width:100%;font-size:0.74rem;padding:4px 6px;background:rgba(15,23,42,0.85);color:#f1f5f9;border:1px solid rgba(167,139,250,0.45);border-radius:6px;">
          <option value="lineOfSight" ${sight.visionMode === "lineOfSight" ? "selected" : ""}>3D Line of Sight</option>
          <option value="rangeOnly" ${sight.visionMode === "rangeOnly" ? "selected" : ""}>Range Only (Ignore Walls)</option>
          <option value="seeEverything" ${sight.visionMode === "seeEverything" ? "selected" : ""}>See Everything (Disable Culling)</option>
        </select>
        <div style="margin-top:6px;padding:5px 6px;border-radius:5px;background:rgba(15,23,42,0.45);border:1px solid rgba(167,139,250,0.22);">
          ${rowSightToggle("serverWithholdOutOfView", "Server Withholds Out-of-View Objects", sight.serverWithholdOutOfView)}
          <div style="margin-top:3px;font-size:0.66rem;line-height:1.25;color:#94a3b8;">
            ${
              sight.serverWithholdOutOfView
                ? "Server omits hidden objects/players from snapshots (higher traffic when moving fast)."
                : "Server sends all objects; client conceals out-of-view entities locally on map &amp; screen (lower traffic)."
            }
          </div>
        </div>
        ${rowSightSlider("maxRange", "Max Sight Range (0 = Unlimited)", sight.maxRange, 0, 100, 1, "m")}
        ${rowSightSlider("alwaysVisibleRadius", "Always-Visible Bubble (0 = Strict)", sight.alwaysVisibleRadius, 0, 60, 1, "m")}
        <div style="${sight.serverWithholdOutOfView ? "" : "opacity:0.45;"}">
          ${rowSightSlider("predictiveLookaheadSec", "Fast-Object Lookahead", sight.predictiveLookaheadSec, 0, 1.5, 0.05, "s")}
          ${rowSightSlider("serverUpdateHz", "Server Sight Rate", sight.serverUpdateHz, 5, 60, 5, "Hz")}
        </div>
        <div style="display:grid;grid-template-columns:1fr;gap:4px;margin-top:6px;">
          ${rowSightToggle("losColliderSamples", "Any Collider Edge LOS (not center-only)", sight.losColliderSamples)}
        </div>
      </div>

      <div style="margin-bottom:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);">
        <div style="font-size:0.72rem;font-weight:700;color:#94a3b8;margin-bottom:4px;">🧭 Compass &amp; Minimap Display</div>
        <div style="display:grid;grid-template-columns:1fr;gap:4px;">
          ${rowToggle("showOnScreenTargetsOnCompass", "Show On-Screen Targets on Compass", s.showOnScreenTargetsOnCompass)}
          ${rowToggle("hideOnScreenObjectsOnCompass", "Hide On-Screen Objects on Compass", s.hideOnScreenObjectsOnCompass)}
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
        ${rowSlider("compassIconScale", "Icon Size Multiplier", s.compassIconScale, 0.5, 3.0, 0.05, "x")}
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
        ${rowSlider("mapIconScale", "Icon Size Multiplier", s.mapIconScale, 0.5, 3.0, 0.05, "x")}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:5px;">
          ${rowToggle("mapShowWalls", "Show Walls", s.mapShowWalls)}
          ${rowToggle("mapShowWallHeights", "Shade Heights", s.mapShowWallHeights)}
        </div>
      </div>

      <button type="button" id="btn-radar-reset-defaults" class="secondary-btn" style="width:100%;padding:5px;font-size:0.72rem;">Reset Defaults</button>
    `;

    // Bind dynamic inner controls
    const saveBtn = container.querySelector("#btn-radar-save-project") as HTMLButtonElement | null;
    const saveStatus = container.querySelector("#radar-save-status") as HTMLElement | null;
    saveBtn?.addEventListener("click", async () => {
      if (saveBtn.disabled) return;
      saveBtn.disabled = true;
      saveBtn.textContent = "⏳ Saving...";
      if (saveStatus) {
        saveStatus.textContent = "Saving...";
        saveStatus.style.color = "#94a3b8";
      }
      const res = await DevConfigPersistence.saveRadarSettingsToProject(panel);
      if (!res.ok) {
        saveBtn.disabled = Boolean((panel as any).isOnlineLocked);
        saveBtn.textContent = "💾 Save to Project";
        if (saveStatus) {
          saveStatus.textContent = `❌ ${res.error || "Save failed"}`;
          saveStatus.style.color = "#f87171";
        }
      }
    });

    const defaultModeSel = container.querySelector("#sel-radar-default-mode") as HTMLSelectElement | null;
    defaultModeSel?.addEventListener("change", () => {
      radarSettingsStore.updateSettings({ defaultMode: defaultModeSel.value as RadarDisplayMode });
    });

    container.querySelectorAll<HTMLButtonElement>("[data-radar-set-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.disabled) return;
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

    const sightVisionSel = container.querySelector("#sel-sight-vision-mode") as HTMLSelectElement | null;
    sightVisionSel?.addEventListener("change", () => {
      sightSettingsStore.updateSettings({ visionMode: sightVisionSel.value as SightVisionMode });
    });

    container.querySelectorAll<HTMLInputElement>("[data-sight-bool]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const key = cb.dataset.sightBool as keyof SightSettings;
        sightSettingsStore.updateSettings({ [key]: cb.checked } as Partial<SightSettings>);
      });
    });

    container.querySelectorAll<HTMLInputElement>("[data-sight-num]").forEach((slider) => {
      slider.addEventListener("input", () => {
        const key = slider.dataset.sightNum as keyof SightSettings;
        const suffix = slider.dataset.sightSuffix || "";
        const val = Number(slider.value);
        const valEl = container.querySelector(`[data-sight-val="${key}"]`) as HTMLElement | null;
        if (valEl) {
          const zeroLabel =
            key === "maxRange" ? "Unlimited" : key === "alwaysVisibleRadius" ? "Strict LOS" : null;
          valEl.textContent = zeroLabel && val === 0 ? zeroLabel : `${Number(val.toFixed(2))}${suffix}`;
        }
        sightSettingsStore.updateSettings({ [key]: val } as Partial<SightSettings>);
      });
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
          valEl.textContent = `${Number(val.toFixed(2))}${suffix}`;
        }
        radarSettingsStore.updateSettings({ [key]: val } as Partial<RadarSettings>);
      });
    });

    const resetBtn = container.querySelector("#btn-radar-reset-defaults") as HTMLButtonElement | null;
    resetBtn?.addEventListener("click", () => {
      sightSettingsStore.resetSettings();
      radarSettingsStore.resetSettings();
    });
  }

  public static bindStaticControls(panel: DevPanel): void {
    if (RadarPanelSection.boundPanels.has(panel)) return;
    RadarPanelSection.boundPanels.add(panel);

    const panelEl = (panel as any).container as HTMLElement;
    const handleStoreUpdate = () => {
      const badge = panelEl.querySelector("#badge-radar-mode") as HTMLElement | null;
      if (badge) {
        badge.textContent = modeLabel(radarSettingsStore.getModeForPlayer("primary"));
      }
      const body = panelEl.querySelector("#collapse-body-radar-settings") as HTMLElement | null;
      // Avoid tearing down a slider mid-drag: only re-render when the active element is not a radar/sight slider
      const active = document.activeElement as HTMLInputElement | null;
      const draggingSlider = Boolean(
        active && (active.dataset?.radarNum || active.dataset?.sightNum) && body?.contains(active)
      );
      if (!draggingSlider && body && body.style.display !== "none") {
        RadarPanelSection.render(panel);
      }
    };
    radarSettingsStore.subscribe(handleStoreUpdate);
    sightSettingsStore.subscribe(handleStoreUpdate);

    RadarPanelSection.render(panel);
  }
}
