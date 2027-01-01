import type { Character } from "../../../character/Character.js";
import { PropertyControl } from "../../PropertyControl.js";
import type { DevPanel } from "../../DevPanel.js";

/**
 * Isolated 1-to-1 DevPanel inspector binder for EnergyPool & Stamina Reservoir.
 */
export class EnergyPoolInspector {
  public static bindControls(panel: DevPanel, char: Character): void {
    if (!char.energyPool) return;
    const container = (panel as any).container as HTMLElement;
    const ep = char.energyPool;

    const curEnergyEl = container.querySelector("#prop-socket-energy-cur");
    if (curEnergyEl) {
      const curCtrl = new PropertyControl({
        property: ep.currentEnergyProp,
        owner: char,
        label: "Current Energy (J)",
        step: 50.0,
      });
      curEnergyEl.appendChild(curCtrl.element);
    }

    const maxEnergyEl = container.querySelector("#prop-socket-energy-max");
    if (maxEnergyEl) {
      const maxCtrl = new PropertyControl({
        property: ep.maxEnergyProp,
        owner: char,
        label: "Max Energy Capacity (J)",
        step: 100.0,
        min: 0.0,
        onUserChange: (val) => {
          ep.baseMaxEnergyProp.set(val, char.properties);
        },
      });
      maxEnergyEl.appendChild(maxCtrl.element);
    }

    const curStaminaEl = container.querySelector("#prop-socket-energy-stamina-cur");
    if (curStaminaEl) {
      const csCtrl = new PropertyControl({
        property: ep.currentStaminaProp,
        owner: char,
        label: "Current Stamina (Joules)",
        step: 50.0,
        min: 0.0,
      });
      curStaminaEl.appendChild(csCtrl.element);
    }

    const maxStaminaEl = container.querySelector("#prop-socket-energy-stamina-max");
    if (maxStaminaEl) {
      const msCtrl = new PropertyControl({
        property: ep.maxStaminaProp,
        owner: char,
        label: "Stamina Reservoir Capacity (Joules)",
        step: 100.0,
        min: 0.0,
        onUserChange: (val) => {
          ep.baseMaxStaminaProp.set(val, char.properties);
        },
      });
      maxStaminaEl.appendChild(msCtrl.element);
    }

    const regenEl = container.querySelector("#prop-socket-energy-stamina-regen");
    if (regenEl) {
      const rCtrl = new PropertyControl({
        property: ep.staminaRegenRateProp,
        owner: char,
        label: "Stamina Regen Rate (Watts = J/s)",
        step: 25.0,
        min: 0.0,
      });
      regenEl.appendChild(rCtrl.element);
    }

    const checkRegenWhileActive = container.querySelector("#check-energy-regen-while-active") as HTMLInputElement | null;
    checkRegenWhileActive?.addEventListener("change", () => {
      ep.regenStaminaWhileUsingEnergy = checkRegenWhileActive.checked;
    });

    const effEl = container.querySelector("#prop-socket-energy-efficiency");
    if (effEl) {
      const eCtrl = new PropertyControl({
        property: ep.muscleEfficiencyProp,
        owner: char,
        label: "Muscle Metabolic Efficiency (Ratio)",
        step: 0.05,
        min: 0.01,
        max: 1.0,
      });
      effEl.appendChild(eCtrl.element);
    }

    const sliderRecoveryThresh = container.querySelector("#slider-energy-recovery-thresh") as HTMLInputElement | null;
    const labelRecoveryThresh = container.querySelector("#label-energy-recovery-thresh") as HTMLElement | null;
    sliderRecoveryThresh?.addEventListener("input", (ev) => {
      const val = parseFloat((ev.target as HTMLInputElement).value);
      ep.recoveryThresholdRatio = val;
      if (labelRecoveryThresh) {
        labelRecoveryThresh.textContent = `${(val * 100).toFixed(0)}%`;
      }
    });

    const checkLowWarning = container.querySelector("#check-energy-low-warning") as HTMLInputElement | null;
    checkLowWarning?.addEventListener("change", () => {
      ep.lowEnergyWarningEnabled = checkLowWarning.checked;
    });

    const inputLowWarningPct = container.querySelector("#input-energy-low-warning-pct") as HTMLInputElement | null;
    const labelLowWarningJoules = container.querySelector("#label-energy-low-warning-joules") as HTMLElement | null;
    const applyLowWarningPct = (clampInput: boolean) => {
      if (!inputLowWarningPct) return;
      const parsed = parseFloat(inputLowWarningPct.value);
      if (!Number.isFinite(parsed)) return;
      const clamped = Math.max(0, Math.min(100, parsed));
      ep.lowEnergyWarningPercent = clamped;
      if (clampInput && parsed !== clamped) {
        inputLowWarningPct.value = String(clamped);
      }
      if (labelLowWarningJoules) {
        const maxE = ep.getMaxEnergy(char.properties);
        labelLowWarningJoules.textContent = `(${Math.round((clamped / 100) * maxE)} J)`;
      }
    };
    inputLowWarningPct?.addEventListener("input", () => applyLowWarningPct(false));
    inputLowWarningPct?.addEventListener("change", () => applyLowWarningPct(true));

    const checkInfinite = container.querySelector("#check-energy-infinite") as HTMLInputElement;
    checkInfinite?.addEventListener("change", () => {
      ep.infiniteEnergy = checkInfinite.checked;
    });

    const checkAutoRefill = container.querySelector("#check-energy-autorefill") as HTMLInputElement;
    checkAutoRefill?.addEventListener("change", () => {
      ep.debugAutoRefillOnEmpty = checkAutoRefill.checked;
    });

    container.querySelector("#btn-energy-sub100")?.addEventListener("click", () => {
      ep.consume(100, char.properties);
      panel.updateInspector();
    });

    container.querySelector("#btn-energy-refill")?.addEventListener("click", () => {
      ep.refill(char.properties);
      panel.updateInspector();
    });
  }
}

