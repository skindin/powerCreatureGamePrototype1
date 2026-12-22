import type { Character } from "../../../character/Character.js";
import type { GameObject } from "../../../engine/GameObject.js";
import { PropertyControl } from "../../PropertyControl.js";
import type { DevPanel } from "../../DevPanel.js";

/**
 * Isolated 1-to-1 DevPanel inspector binder for TelepunchModule.
 */
export class TelepunchInspector {
  public static bindControls(
    panel: DevPanel,
    char: Character,
    bindToggleSave: (checkboxId: string, owner: GameObject, keyPath: string, label: string, onApply?: (val: boolean) => void) => void
  ): void {
    if (!char.telepunchModule) return;
    const container = (panel as any).container as HTMLElement;
    const tp = char.telepunchModule;

    const bindProp = (selector: string, prop: any, label: string, step: number, min?: number, max?: number) => {
      const el = container.querySelector(selector);
      if (el && prop) {
        const ctrl = new PropertyControl({
          property: prop,
          owner: char,
          label,
          step,
          min,
          max,
        });
        el.appendChild(ctrl.element);
      }
    };

    bindProp("#prop-socket-telepunch-start-offset", tp.startOffsetProp, "Focal Start Offset (m)", 0.05, 0, 3);
    bindProp("#prop-socket-telepunch-max-range", tp.maxRangeProp, "Max Wave Reach (m)", 0.1, 0.5);
    bindProp("#prop-socket-telepunch-wave-speed", tp.waveSpeedProp, "Wave Speed (u/s)", 0.5, 1);
    bindProp("#prop-socket-telepunch-arc-deg", tp.arcAngleDegProp, "Radiating Arc Angle (Deg)", 5, 15, 360);
    bindProp("#prop-socket-telepunch-impact-force", tp.impactForceProp, "Outward Wave Force (N)", 10, 1);
    bindProp("#prop-socket-telepunch-max-power", tp.maxPowerProp, "Max Wave Power (Watts)", 25, 0);
    bindProp("#prop-socket-telepunch-frequency", tp.frequencyProp, "Wave Frequency (Hz)", 0.25, 0.1);
    bindProp("#prop-socket-telepunch-damage-mult", tp.damageMultiplierProp, "Damage Shock Multiplier (x)", 0.05, 0, 3);
    bindProp("#prop-socket-telepunch-kickback-mult", tp.kickbackMultiplierProp, "Kickback Multiplier (x)", 0.05, 0, 3);

    const layerSelect = container.querySelector("#select-telepunch-layer-span") as HTMLSelectElement | null;
    if (layerSelect) {
      layerSelect.addEventListener("change", () => {
        const parsed = parseInt(layerSelect.value, 10);
        tp.verticalLayerSpan = Number.isFinite(parsed) ? Math.max(0, Math.min(4, parsed)) : 1;
        panel.markDirty("player", char);
        panel.updateInspector();
      });
      const layerSaveBtn = container.querySelector("#btn-save-telepunch-layer-span") as HTMLButtonElement | null;
      layerSaveBtn?.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const parsed = parseInt(layerSelect.value, 10);
        const val = Number.isFinite(parsed) ? Math.max(0, Math.min(4, parsed)) : 1;
        tp.verticalLayerSpan = val;
        panel.saveIndividualToggle(char, "telepunchModule.verticalLayerSpan", val as any, "Telepunch Vertical Layer Span", layerSaveBtn);
      });
    }

    bindToggleSave("check-telepunch-require-empty-handed", char, "telepunchModule.requireEmptyHanded", "Require Empty-Handed", (v) => {
      tp.requireEmptyHanded = v;
    });
    bindToggleSave("check-telepunch-deflect-bullets", char, "telepunchModule.deflectBullets", "Deflect Incoming Bullets", (v) => {
      tp.deflectBullets = v;
    });
    const checkEnergy = container.querySelector("#check-telepunch-consumes-energy") as HTMLInputElement | null;
    const fieldPartial = container.querySelector("#field-telepunch-partial-power") as HTMLElement | null;
    checkEnergy?.addEventListener("change", () => {
      tp.consumesEnergy = checkEnergy.checked;
      if (fieldPartial) fieldPartial.style.display = checkEnergy.checked ? "block" : "none";
      panel.markDirty("player", char);
    });
    bindToggleSave("check-telepunch-consumes-energy", char, "telepunchModule.consumesEnergy", "Telepunch Consumes Energy", (v) => {
      tp.consumesEnergy = v;
      if (fieldPartial) fieldPartial.style.display = v ? "block" : "none";
    });

    bindToggleSave("check-telepunch-partial-power", char, "telepunchModule.allowPartialPower", "Telepunch Partial Power", (v) => {
      tp.allowPartialPower = v;
    });
  }
}
