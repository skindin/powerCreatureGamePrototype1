import type { Character } from "../../../character/Character.js";
import type { GameObject } from "../../../engine/GameObject.js";
import type { DynamicProperty } from "../../../engine/properties/DynamicProperty.js";
import { PropertyControl } from "../../PropertyControl.js";
import type { DevPanel } from "../../DevPanel.js";

/**
 * Isolated 1-to-1 DevPanel inspector binder for SlamModule (Ground Slam).
 */
export class SlamInspector {
  public static bindControls(
    panel: DevPanel,
    char: Character,
    bindToggleSave: (checkboxId: string, owner: GameObject, keyPath: string, label: string, onApply?: (val: boolean) => void) => void
  ): void {
    if (!char.slamModule) return;
    const container = (panel as any).container as HTMLElement;
    const sm = char.slamModule;

    const bindProp = (selector: string, prop: DynamicProperty, label: string, step: number, min = 0) => {
      const el = container.querySelector(selector);
      if (!el) return;
      const ctrl = new PropertyControl({
        property: prop,
        owner: char,
        label,
        step,
        min,
      });
      el.appendChild(ctrl.element);
    };

    bindProp("#prop-socket-slam-max-force", sm.maxForceProp, "Ground Punch Force (Newtons)", 20.0, 0);
    bindProp("#prop-socket-slam-max-power", sm.maxPowerProp, "Max Slam Power (Watts)", 50.0, 0);
    bindProp("#prop-socket-slam-momentum-scale", sm.momentumScaleProp, "Momentum Contribution (x)", 0.05, 0);
    bindProp("#prop-socket-slam-base-radius", sm.baseRadiusProp, "Base Radius (Meters)", 0.1, 0.25);
    bindProp("#prop-socket-slam-max-radius", sm.maxRadiusProp, "Max Radius (Meters)", 0.25, 0.5);
    bindProp("#prop-socket-slam-radius-scale", sm.radiusScaleProp, "Radius Impact Scaling (x)", 0.1, 0);
    bindProp("#prop-socket-slam-outward-knockback", sm.outwardKnockbackScaleProp, "Outward Knockback Scale (x)", 0.05, 0);
    bindProp("#prop-socket-slam-upward-launch", sm.upwardLaunchScaleProp, "Upward Pop Scale (x)", 0.05, 0);
    bindProp("#prop-socket-slam-damage-mult", sm.damageMultiplierProp, "Damage Shock Multiplier (x)", 0.05, 0);
    bindProp("#prop-socket-slam-min-height", sm.minTriggerHeightProp, "Min Fall Height to Arm (Meters)", 0.05, 0.02);
    bindProp("#prop-socket-slam-ground-tol", sm.groundHeightToleranceProp, "Shockwave Height Tolerance (Meters)", 0.1, 0.1);
    bindProp("#prop-socket-slam-cooldown", sm.cooldownSecProp, "Cooldown (Seconds)", 0.05, 0.05);

    const checkEnergy = container.querySelector("#check-slam-consumes-energy") as HTMLInputElement | null;
    const fieldPartial = container.querySelector("#field-slam-partial-power") as HTMLElement | null;
    checkEnergy?.addEventListener("change", () => {
      sm.consumesEnergy = checkEnergy.checked;
      if (fieldPartial) fieldPartial.style.display = checkEnergy.checked ? "block" : "none";
      panel.markDirty("player", char);
    });
    bindToggleSave("check-slam-consumes-energy", char, "slamModule.consumesEnergy", "Slam Consumes Energy", (v) => {
      sm.consumesEnergy = v;
      if (fieldPartial) fieldPartial.style.display = v ? "block" : "none";
    });

    bindToggleSave("check-slam-partial-power", char, "slamModule.allowPartialPower", "Slam Partial Power", (v) => {
      sm.allowPartialPower = v;
    });
  }
}
