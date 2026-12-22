import type { Character } from "../../../character/Character.js";
import {
  EnergyGrowthModule,
  type GrowthCurveMode,
} from "../../../character/EnergyGrowthModule.js";
import { EnergyGrowthCapability } from "../../../character/capabilities/EnergyGrowthCapability.js";
import { BARF_BALL_PREFAB_ID, prefabManager } from "../../../engine/prefab/PrefabManager.js";
import { PropertyControl } from "../../PropertyControl.js";
import type { DevPanel } from "../../DevPanel.js";

/**
 * Isolated DevPanel inspector for Scale With Energy (EnergyGrowthModule)
 * and Projectile Vomit (VomitModule).
 */
export class EnergyGrowthAndVomitInspector {
  public static bindControls(
    panel: DevPanel,
    container: HTMLElement,
    char: Character
  ): void {
    // 1. Scale With Energy (EnergyGrowthModule)
    const growthRoot = container.querySelector("#energy-growth-inspector-root") as HTMLElement | null;
    if (growthRoot && char.energyGrowthModule) {
      this.renderAndBindEnergyGrowth(panel, growthRoot, char);
    }

    // 2. Projectile Vomit (VomitModule)
    const vomitRoot = container.querySelector("#vomit-inspector-root") as HTMLElement | null;
    if (vomitRoot && char.vomitModule) {
      this.renderAndBindVomit(panel, vomitRoot, char);
    }
  }

  private static renderAndBindEnergyGrowth(
    panel: DevPanel,
    root: HTMLElement,
    char: Character
  ): void {
    const eg = char.energyGrowthModule;
    if (!eg) return;

    const availableProps = EnergyGrowthModule.getAvailableProperties(char);
    const attachedKeys = new Set(eg.scaledProperties.map((r) => r.propertyKey || r.key || ""));
    const unattachedProps = availableProps.filter((p) => !attachedKeys.has(p.key));

    const findLabel = (key: string): string => {
      const found = availableProps.find((p) => p.key === key);
      return found ? `${found.moduleLabel || found.category} → ${found.label}` : key;
    };

    const baseOutOfRange =
      1.0 < eg.minScaleMultiplier - 0.0001 || 1.0 > eg.maxScaleMultiplier + 0.0001;

    root.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 6px;">
        <!-- Master Scale Multipliers (Min / Starting / Max) -->
        <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 5px; padding: 8px;">
          <div style="font-size: 0.72rem; font-weight: 700; color: #38bdf8; text-transform: uppercase; margin-bottom: 4px;">
            Master Mass / Volume Multipliers (M — 1.0x = Base)
          </div>
          <div style="font-size: 0.68rem; color: #94a3b8; margin-bottom: 6px; line-height: 1.3;">
            Stored energy scales Mass/Volume (M) linearly; Width/Size scales as M^(1/3). Live: <strong id="label-eg-subtitle-mult" style="color:#e2e8f0;">${eg.currentMassScale.toFixed(2)}x Mass (${eg.currentRadiusScale.toFixed(2)}x Width)</strong>; saving any property persists its <strong style="color:#22c55e;">1.0x base</strong>.
          </div>
          <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px;">
            <div>
              <label style="font-size: 0.68rem; color: #94a3b8; display: block; margin-bottom: 2px;">Min (0 J)</label>
              <input type="number" id="input-eg-min-mult" step="0.05" min="0.05" max="100" value="${eg.minScaleMultiplier}" style="width: 100%; padding: 3px 5px; font-size: 0.78rem; background: #0f172a; color: #f8fafc; border: 1px solid rgba(148,163,184,0.3); border-radius: 4px;" />
              <div id="hint-eg-min-width" style="font-size: 0.64rem; color: #94a3b8; font-family: monospace; margin-top: 2px;">= ${Math.cbrt(Math.max(0.05, eg.minScaleMultiplier)).toFixed(2)}x width</div>
            </div>
            <div>
              <label style="font-size: 0.68rem; color: #22c55e; display: block; margin-bottom: 2px;">Starting</label>
              <input type="number" id="input-eg-start-mult" step="0.05" min="0.05" max="100" value="${eg.startingScaleMultiplier}" style="width: 100%; padding: 3px 5px; font-size: 0.78rem; background: #0f172a; color: #22c55e; font-weight: 700; border: 1px solid rgba(34,197,94,0.4); border-radius: 4px;" />
              <div id="hint-eg-start-width" style="font-size: 0.64rem; color: #86efac; font-family: monospace; margin-top: 2px;">= ${Math.cbrt(Math.max(0.05, eg.startingScaleMultiplier)).toFixed(2)}x width</div>
            </div>
            <div>
              <label style="font-size: 0.68rem; color: #eab308; display: block; margin-bottom: 2px;">Max (Full J)</label>
              <input type="number" id="input-eg-max-mult" step="0.05" min="0.1" max="100" value="${eg.maxScaleMultiplier}" style="width: 100%; padding: 3px 5px; font-size: 0.78rem; background: #0f172a; color: #eab308; border: 1px solid rgba(234,179,8,0.4); border-radius: 4px;" />
              <div id="hint-eg-max-width" style="font-size: 0.64rem; color: #fde047; font-family: monospace; margin-top: 2px;">= ${Math.cbrt(Math.max(0.05, eg.maxScaleMultiplier)).toFixed(2)}x width</div>
            </div>
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px;">
            <button type="button" id="btn-eg-apply-start" class="btn-secondary-action" style="padding: 4px 6px; font-size: 0.70rem; color: #22c55e; border-color: rgba(34, 197, 94, 0.35);">
              ↺ Set Starting (${eg.startingScaleMultiplier}x)
            </button>
            <button type="button" id="btn-eg-preview-base" class="btn-secondary-action" ${baseOutOfRange ? "disabled" : ""} style="padding: 4px 6px; font-size: 0.70rem; color: #38bdf8; border-color: rgba(56, 189, 248, 0.35);" title="${baseOutOfRange ? "1.0x Base is outside current [Min, Max] range" : "Jump current energy so character is at exact 1.0x unscaled base stats"}">
              ⚖️ Preview 1.0x Base
            </button>
          </div>
        </div>

        <!-- Automatic Body Scaling Toggles -->
        <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 5px; padding: 8px; display: flex; flex-direction: column; gap: 4px;">
          <div style="font-size: 0.72rem; font-weight: 700; color: #38bdf8; text-transform: uppercase; margin-bottom: 2px;">
            Automatic Body Scaling
          </div>
          <label style="display: flex; align-items: center; justify-content: space-between; font-size: 0.76rem; color: #cbd5e1; cursor: pointer;">
            <span>Scale Mass (Linear with Energy)</span>
            <input type="checkbox" id="chk-eg-scale-mass" ${eg.scaleMass ? "checked" : ""} />
          </label>
          <label style="display: flex; align-items: center; justify-content: space-between; font-size: 0.76rem; color: #cbd5e1; cursor: pointer;">
            <span>Scale Collider Radius (Cube Root of Mass)</span>
            <input type="checkbox" id="chk-eg-scale-collider" ${eg.scaleCollider ? "checked" : ""} />
          </label>
          <label style="display: flex; align-items: center; justify-content: space-between; font-size: 0.76rem; color: #cbd5e1; cursor: pointer;">
            <span>Scale Visual Sprite Radius (Cube Root of Mass)</span>
            <input type="checkbox" id="chk-eg-scale-sprite" ${eg.scaleSprite ? "checked" : ""} />
          </label>
          <label style="display: flex; align-items: center; justify-content: space-between; font-size: 0.76rem; color: #cbd5e1; cursor: pointer;">
            <span>Keep Pickup Reach Margin Outside Collider</span>
            <input type="checkbox" id="chk-eg-scale-reach" ${eg.autoScaleReachWithCollider ? "checked" : ""} />
          </label>
        </div>

        <!-- Connected Module Properties List Box -->
        <div style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 5px; padding: 8px; display: flex; flex-direction: column; gap: 6px;">
          <div style="font-size: 0.72rem; font-weight: 700; color: #38bdf8; text-transform: uppercase;">
            Connected Module Properties (${eg.scaledProperties.length})
          </div>

          <div style="display: flex; flex-direction: column; gap: 6px;">
            ${
              eg.scaledProperties.length === 0
                ? `<div style="font-size: 0.72rem; color: #64748b; text-align: center; padding: 8px;">No module properties connected yet. Add one below!</div>`
                : eg.scaledProperties
                    .map((rule, idx) => {
                      const propKey = rule.propertyKey || rule.key || "";
                      const curve = rule.curveMode || rule.curve || "cross_section";
                      const propDef = availableProps.find((p) => p.key === propKey);
                      const baseVal = eg.baseValues[propKey] ?? propDef?.getCurrentValue(char);
                      const baseStr = baseVal !== undefined && Number.isFinite(baseVal) ? `1.0x Base: ${baseVal.toFixed(2)}` : "";
                      return `
                        <div style="background: rgba(2, 6, 23, 0.65); border: 1px solid rgba(148, 163, 184, 0.22); border-radius: 4px; padding: 6px;">
                          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                            <span style="font-size: 0.73rem; font-weight: 600; color: #e2e8f0;">${findLabel(propKey)}</span>
                            <div style="display: flex; align-items: center; gap: 6px;">
                              <span style="font-size: 0.66rem; color: #94a3b8; font-family: monospace;">${baseStr}</span>
                              <button type="button" class="btn-eg-remove-prop" data-rule-idx="${idx}" style="background: transparent; border: none; color: #ef4444; cursor: pointer; font-size: 0.75rem; padding: 0 3px;" title="Disconnect property">✕</button>
                            </div>
                          </div>
                          <div style="display: grid; grid-template-columns: 1fr 70px; gap: 6px; align-items: center;">
                            <select class="select-eg-curve dev-select" data-rule-idx="${idx}" style="font-size: 0.70rem; padding: 2px 4px; width: 100%;">
                              <option value="cross_section" ${curve === "cross_section" ? "selected" : ""}>Muscle / Area (M^2/3)</option>
                              <option value="cbrt" ${curve === "cbrt" ? "selected" : ""}>Radius / Stride (M^1/3)</option>
                              <option value="linear" ${curve === "linear" ? "selected" : ""}>Volume / Mass (M^1)</option>
                              <option value="custom" ${curve === "custom" ? "selected" : ""}>Custom Exponent</option>
                            </select>
                            <div style="display: flex; align-items: center; gap: 3px;" title="Rate Multiplier (1.0 = full curve rate)">
                              <span style="font-size: 0.65rem; color: #94a3b8;">Rate:</span>
                              <input type="number" class="input-eg-rate" data-rule-idx="${idx}" step="0.1" value="${rule.rateMultiplier ?? 1.0}" style="width: 100%; padding: 2px 4px; font-size: 0.72rem; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                            </div>
                          </div>
                          ${
                            curve === "custom"
                              ? `
                            <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 4px;">
                              <span style="font-size: 0.68rem; color: #94a3b8;">Custom Exponent (M^exp):</span>
                              <input type="number" class="input-eg-custom-exp" data-rule-idx="${idx}" step="0.05" value="${rule.customExponent ?? 1.0}" style="width: 70px; padding: 2px 4px; font-size: 0.72rem; background: #0f172a; color: #fff; border: 1px solid rgba(148,163,184,0.3); border-radius: 3px;" />
                            </div>
                          `
                              : ""
                          }
                        </div>
                      `;
                    })
                    .join("")
            }
          </div>

          <!-- + Add Property to Scale Row -->
          <div style="display: flex; gap: 6px; margin-top: 4px; padding-top: 6px; border-top: 1px dashed rgba(148, 163, 184, 0.2);">
            <select id="select-eg-add-prop" class="dev-select" style="flex: 1; font-size: 0.72rem; padding: 4px 6px;">
              ${
                unattachedProps.length === 0
                  ? `<option value="">All available properties connected</option>`
                  : `<option value="">+ Select property to scale...</option>` +
                    unattachedProps
                      .map(
                        (p) =>
                          `<option value="${p.key}" data-default-curve="${p.defaultCurve}">${p.moduleLabel || p.category}: ${p.label}</option>`
                      )
                      .join("")
              }
            </select>
            <button type="button" id="btn-eg-add-prop" class="btn-secondary-action" ${unattachedProps.length === 0 ? "disabled" : ""} style="padding: 4px 10px; font-size: 0.72rem; color: #38bdf8; border-color: rgba(56, 189, 248, 0.4); white-space: nowrap;">
              + Add
            </button>
          </div>
        </div>

        <button type="button" id="btn-eg-save-prefab" class="btn-secondary-action" style="width: 100%; padding: 5px 8px; font-size: 0.74rem; font-weight: 600; color: #38bdf8; border-color: rgba(56, 189, 248, 0.4);">
          💾 Save Scale With Energy Settings to Prefab
        </button>
      </div>
    `;

    const applyLiveGrowth = () => {
      EnergyGrowthCapability.tick(char);
      EnergyGrowthAndVomitInspector.updateLiveTelemetry(char);
      panel.markDirty("player", char);
    };

    const btnSavePrefab = root.querySelector("#btn-eg-save-prefab") as HTMLButtonElement | null;
    btnSavePrefab?.addEventListener("click", () => {
      void panel.saveModuleToPrefab("energyGrowth");
    });

    const minInput = root.querySelector("#input-eg-min-mult") as HTMLInputElement | null;
    minInput?.addEventListener("input", () => {
      const val = parseFloat(minInput.value);
      if (Number.isFinite(val) && val > 0) {
        eg.minScaleMultiplier = val;
        applyLiveGrowth();
      }
    });
    minInput?.addEventListener("change", () => {
      const val = parseFloat(minInput.value);
      if (Number.isFinite(val) && val > 0) {
        eg.minScaleMultiplier = val;
        applyLiveGrowth();
      }
    });

    const startInput = root.querySelector("#input-eg-start-mult") as HTMLInputElement | null;
    startInput?.addEventListener("input", () => {
      const val = parseFloat(startInput.value);
      if (Number.isFinite(val) && val > 0) {
        eg.startingScaleMultiplier = val;
        const applyBtn = root.querySelector("#btn-eg-apply-start");
        if (applyBtn) {
          applyBtn.textContent = `↺ Set Starting (${val}x)`;
        }
        applyLiveGrowth();
      }
    });
    startInput?.addEventListener("change", () => {
      const val = parseFloat(startInput.value);
      if (Number.isFinite(val) && val > 0) {
        eg.startingScaleMultiplier = val;
        applyLiveGrowth();
        this.renderAndBindEnergyGrowth(panel, root, char);
      }
    });

    const maxInput = root.querySelector("#input-eg-max-mult") as HTMLInputElement | null;
    maxInput?.addEventListener("input", () => {
      const val = parseFloat(maxInput.value);
      if (Number.isFinite(val) && val > 0) {
        eg.maxScaleMultiplier = val;
        applyLiveGrowth();
      }
    });
    maxInput?.addEventListener("change", () => {
      const val = parseFloat(maxInput.value);
      if (Number.isFinite(val) && val > 0) {
        eg.maxScaleMultiplier = val;
        applyLiveGrowth();
      }
    });

    const btnApplyStart = root.querySelector("#btn-eg-apply-start") as HTMLButtonElement | null;
    btnApplyStart?.addEventListener("click", () => {
      if (char.energyPool) {
        const frac = eg.getStartingEnergyFraction();
        const maxE = char.energyPool.getMaxEnergy(char.properties);
        char.energyPool.setCurrentEnergy(frac * maxE, char.properties);
        applyLiveGrowth();
        panel.updateInspector();
      }
    });

    const btnPreviewBase = root.querySelector("#btn-eg-preview-base") as HTMLButtonElement | null;
    btnPreviewBase?.addEventListener("click", () => {
      if (char.energyPool) {
        const span = eg.maxScaleMultiplier - eg.minScaleMultiplier;
        const frac = span > 0.0001
          ? Math.max(0, Math.min(1, (1.0 - eg.minScaleMultiplier) / span))
          : 1.0;
        const maxE = char.energyPool.getMaxEnergy(char.properties);
        char.energyPool.setCurrentEnergy(frac * maxE, char.properties);
        applyLiveGrowth();
        panel.updateInspector();
      }
    });

    const chkMass = root.querySelector("#chk-eg-scale-mass") as HTMLInputElement | null;
    chkMass?.addEventListener("change", () => {
      eg.scaleMass = chkMass.checked;
      if (!eg.scaleMass && eg.baseValues["mass"] !== undefined) {
        char.mass = eg.baseValues["mass"];
      }
      applyLiveGrowth();
    });

    const chkCol = root.querySelector("#chk-eg-scale-collider") as HTMLInputElement | null;
    chkCol?.addEventListener("change", () => {
      eg.scaleCollider = chkCol.checked;
      if (!eg.scaleCollider && eg.baseValues["colliderRadius"] !== undefined) {
        char.colliderRadius = eg.baseValues["colliderRadius"];
        if (char.colliderModule) char.colliderModule.radius = eg.baseValues["colliderRadius"];
      }
      applyLiveGrowth();
    });

    const chkSprite = root.querySelector("#chk-eg-scale-sprite") as HTMLInputElement | null;
    chkSprite?.addEventListener("change", () => {
      eg.scaleSprite = chkSprite.checked;
      applyLiveGrowth();
    });

    const chkReach = root.querySelector("#chk-eg-scale-reach") as HTMLInputElement | null;
    chkReach?.addEventListener("change", () => {
      eg.autoScaleReachWithCollider = chkReach.checked;
      if (!eg.autoScaleReachWithCollider && eg.baseValues["pickupReach"] !== undefined && char.pickupModule) {
        char.pickupModule.pickupReachProp.set(eg.baseValues["pickupReach"], char.properties);
      }
      applyLiveGrowth();
    });

    root.querySelectorAll(".select-eg-curve").forEach((sel) => {
      sel.addEventListener("change", () => {
        const idx = Number((sel as HTMLElement).dataset.ruleIdx);
        const rule = eg.scaledProperties[idx];
        if (rule) {
          const val = (sel as HTMLSelectElement).value as GrowthCurveMode;
          rule.curveMode = val;
          rule.curve = val;
          applyLiveGrowth();
          this.renderAndBindEnergyGrowth(panel, root, char);
        }
      });
    });

    root.querySelectorAll(".input-eg-rate").forEach((inp) => {
      inp.addEventListener("change", () => {
        const idx = Number((inp as HTMLElement).dataset.ruleIdx);
        const rule = eg.scaledProperties[idx];
        const val = parseFloat((inp as HTMLInputElement).value);
        if (rule && Number.isFinite(val)) {
          rule.rateMultiplier = val;
          applyLiveGrowth();
        }
      });
    });

    root.querySelectorAll(".input-eg-custom-exp").forEach((inp) => {
      inp.addEventListener("change", () => {
        const idx = Number((inp as HTMLElement).dataset.ruleIdx);
        const rule = eg.scaledProperties[idx];
        const val = parseFloat((inp as HTMLInputElement).value);
        if (rule && Number.isFinite(val)) {
          rule.customExponent = val;
          applyLiveGrowth();
        }
      });
    });

    root.querySelectorAll(".btn-eg-remove-prop").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number((btn as HTMLElement).dataset.ruleIdx);
        const removed = eg.scaledProperties.splice(idx, 1)[0];
        const rKey = removed?.propertyKey || removed?.key;
        if (rKey && eg.baseValues[rKey] !== undefined) {
          const propDef = availableProps.find((p) => p.key === rKey);
          if (propDef) {
            propDef.applyValue(char, eg.baseValues[rKey]);
          }
          delete eg.baseValues[rKey];
          delete eg.lastAppliedValues[rKey];
        } else if (rKey) {
          delete eg.lastAppliedValues[rKey];
        }
        applyLiveGrowth();
        this.renderAndBindEnergyGrowth(panel, root, char);
      });
    });

    const selectAdd = root.querySelector("#select-eg-add-prop") as HTMLSelectElement | null;
    const btnAdd = root.querySelector("#btn-eg-add-prop") as HTMLButtonElement | null;
    btnAdd?.addEventListener("click", () => {
      if (!selectAdd || !selectAdd.value) return;
      const key = selectAdd.value;
      const selectedOpt = selectAdd.selectedOptions[0];
      const defaultCurve = (selectedOpt?.dataset.defaultCurve as GrowthCurveMode) || "cross_section";
      eg.scaledProperties.push({
        propertyKey: key,
        key,
        enabled: true,
        curveMode: defaultCurve,
        curve: defaultCurve,
        customExponent: 1.0,
        rateMultiplier: 1.0,
      });
      applyLiveGrowth();
      this.renderAndBindEnergyGrowth(panel, root, char);
    });
  }

  private static renderAndBindVomit(
    panel: DevPanel,
    root: HTMLElement,
    char: Character
  ): void {
    const vm = char.vomitModule;
    if (!vm) return;

    const barfPrefab = prefabManager.get(BARF_BALL_PREFAB_ID);
    const currentGlobColor = barfPrefab?.archetype.color ?? vm.globColor;

    root.innerHTML = `
      <div style="display: flex; flex-direction: column; gap: 4px; margin-top: 6px;">
        <div id="prop-socket-vomit-energy"></div>
        <div id="prop-socket-vomit-max-ball-energy"></div>
        <div id="prop-socket-vomit-max-ball-radius"></div>
        <div id="prop-socket-vomit-max-launch-energy"></div>
        <div class="toggle-row" style="margin: 2px 0 4px 0; display: flex; align-items: center; justify-content: space-between; gap: 6px;">
          <label for="check-vomit-launch-energy" style="font-size: 0.76rem; color: #cbd5e1; cursor: pointer;">Launch Consumes Energy</label>
          <div style="display: flex; align-items: center; gap: 6px;">
            <input type="checkbox" id="check-vomit-launch-energy" ${vm.launchConsumesEnergy ? "checked" : ""} />
            <button type="button" class="prop-save-btn" id="btn-save-vomit-launch-energy" title="Save Launch Consumes Energy to project">💾</button>
          </div>
        </div>
        <div id="prop-socket-vomit-floor"></div>
        <div id="prop-socket-vomit-cooldown"></div>
        <div id="prop-socket-vomit-recoil"></div>
        <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 4px;">
          <span style="font-size: 0.76rem; color: #cbd5e1;">Barf Blob Color</span>
          <input type="color" id="input-vomit-color" value="${currentGlobColor}" style="width: 44px; height: 22px; background: transparent; border: none; cursor: pointer;" />
        </div>
        <div style="font-size: 0.71rem; color: #94a3b8; line-height: 1.3; margin-top: 2px;">
          Base appearance, physics &amp; consume speed (W) are editable on the 🤮 Barf Ball prefab in Scene Prefabs.
        </div>
        <button type="button" id="btn-test-vomit" class="btn-secondary-action" style="margin-top: 4px; padding: 5px 8px; font-size: 0.75rem; color: #84cc16; border-color: rgba(132, 204, 22, 0.4);">
          🤮 Eject Barf Ball Now
        </button>
      </div>
    `;

    const bindProp = (sel: string, prop: any, label: string, step: number) => {
      const el = root.querySelector(sel);
      if (el && prop) {
        const ctrl = new PropertyControl({
          property: prop,
          owner: char,
          label,
          step,
        });
        el.appendChild(ctrl.element);
      }
    };

    bindProp("#prop-socket-vomit-energy", vm.energyPerGlobProp, "Min / Base Barf Ball Energy (J)", 100);
    bindProp("#prop-socket-vomit-max-ball-energy", vm.maxBallEnergyProp, "Max Barf Ball Energy Cap (J)", 250);
    bindProp("#prop-socket-vomit-max-ball-radius", vm.maxBallRadiusProp, "Max Barf Ball Radius (u)", 0.05);
    bindProp("#prop-socket-vomit-max-launch-energy", vm.maxLaunchEnergyProp, "Max Launch Velocity Energy Cap (J)", 100);
    bindProp("#prop-socket-vomit-floor", vm.minRemainingEnergyFloorProp, "Min Remaining Energy Floor (J)", 100);
    bindProp("#prop-socket-vomit-cooldown", vm.cooldownSecondsProp, "Cooldown (s)", 0.05);
    bindProp("#prop-socket-vomit-recoil", vm.recoilMultiplierProp, "Recoil Multiplier (×)", 0.1);

    const checkLaunchEnergy = root.querySelector("#check-vomit-launch-energy") as HTMLInputElement | null;
    checkLaunchEnergy?.addEventListener("change", () => {
      vm.launchConsumesEnergy = checkLaunchEnergy.checked;
      panel.markDirty("player", char);
    });
    const btnSaveLaunchEnergy = root.querySelector("#btn-save-vomit-launch-energy") as HTMLButtonElement | null;
    btnSaveLaunchEnergy?.addEventListener("click", (evt) => {
      evt.stopPropagation();
      const val = Boolean(checkLaunchEnergy?.checked);
      vm.launchConsumesEnergy = val;
      panel.saveIndividualToggle(char, "vomitModule.launchConsumesEnergy", val, "Vomit Launch Consumes Energy", btnSaveLaunchEnergy);
    });

    const colorInput = root.querySelector("#input-vomit-color") as HTMLInputElement | null;
    colorInput?.addEventListener("change", () => {
      vm.globColor = colorInput.value;
      const liveBarfPrefab = prefabManager.get(BARF_BALL_PREFAB_ID);
      if (liveBarfPrefab) {
        liveBarfPrefab.setProperty("color", colorInput.value, (panel as any).objects || []);
        panel.renderScenePrefabs();
      }
      panel.markDirty("player", char);
    });

    const btnTest = root.querySelector("#btn-test-vomit") as HTMLButtonElement | null;
    btnTest?.addEventListener("click", () => {
      char.vomit();
      panel.updateInspector();
    });
  }

  public static updateLiveTelemetry(char: Character): void {
    const eg = char.energyGrowthModule;
    if (!eg) return;
    const label = document.getElementById("label-energy-growth-live");
    if (label) {
      label.textContent = `${eg.currentMassScale.toFixed(2)}x Mass / ${eg.currentRadiusScale.toFixed(2)}x Width`;
    }
    const subtitle = document.getElementById("label-eg-subtitle-mult");
    if (subtitle) {
      subtitle.textContent = `${eg.currentMassScale.toFixed(2)}x Mass (${eg.currentRadiusScale.toFixed(2)}x Width)`;
    }
    const hintMin = document.getElementById("hint-eg-min-width");
    if (hintMin) {
      hintMin.textContent = `= ${Math.cbrt(Math.max(0.05, eg.minScaleMultiplier)).toFixed(2)}x width`;
    }
    const hintStart = document.getElementById("hint-eg-start-width");
    if (hintStart) {
      hintStart.textContent = `= ${Math.cbrt(Math.max(0.05, eg.startingScaleMultiplier)).toFixed(2)}x width`;
    }
    const hintMax = document.getElementById("hint-eg-max-width");
    if (hintMax) {
      hintMax.textContent = `= ${Math.cbrt(Math.max(0.05, eg.maxScaleMultiplier)).toFixed(2)}x width`;
    }
    const btnPreviewBase = document.getElementById("btn-eg-preview-base") as HTMLButtonElement | null;
    if (btnPreviewBase) {
      const baseOutOfRange =
        1.0 < eg.minScaleMultiplier - 0.0001 || 1.0 > eg.maxScaleMultiplier + 0.0001;
      btnPreviewBase.disabled = baseOutOfRange;
      btnPreviewBase.title = baseOutOfRange
        ? "1.0x Base is outside current [Min, Max] range"
        : "Jump current energy so character is at exact 1.0x unscaled base stats";
    }
  }
}
