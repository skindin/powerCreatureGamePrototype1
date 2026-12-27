import { Character } from "../../../character/Character.js";
import type { GameObject } from "../../../engine/GameObject.js";
import { getConsumableEffectMeta, type ConsumableEffectType } from "../../../engine/ConsumableModule.js";
import { PropertyControl } from "../../PropertyControl.js";
import { TagSelectorControl } from "../../TagSelectorControl.js";
import type { DevPanel } from "../../DevPanel.js";

/**
 * Isolated DevPanel control binder for item interaction modules:
 * Pickup, Throw, Consume, and Consumable.
 */
export class InteractionModulesInspector {
  public static bindControls(
    panel: DevPanel,
    e: GameObject,
    char: Character | null,
    bindToggleSave: (checkboxId: string, owner: GameObject, keyPath: string, label: string, onApply?: (val: boolean) => void) => void
  ): void {
    const container = (panel as any).container as HTMLElement;

    if (char) {
      // Pickup sockets
      const pickupReachSocketEl = container.querySelector("#prop-socket-pickup-reach");
      if (pickupReachSocketEl && char.pickupModule) {
        const prCtrl = new PropertyControl({
          property: char.pickupModule.pickupReachProp,
          owner: char,
          label: "Pickup Reach (3D) (u)",
          step: 0.1,
        });
        pickupReachSocketEl.appendChild(prCtrl.element);
      }
      const pickupPowerCapSocketEl = container.querySelector("#prop-socket-pickup-power-cap");
      if (pickupPowerCapSocketEl && char.pickupModule) {
        const ppCtrl = new PropertyControl({
          property: char.pickupModule.maxPowerProp,
          owner: char,
          label: "Max Pickup Power (Watts)",
          step: 25.0,
        });
        pickupPowerCapSocketEl.appendChild(ppCtrl.element);
      }
      const pickupMaxRelVelEl = container.querySelector("#prop-socket-pickup-max-rel-vel");
      if (pickupMaxRelVelEl && char.pickupModule) {
        const pmrvCtrl = new PropertyControl({
          property: char.pickupModule.maxGrabRelativeVelocityProp,
          owner: char,
          label: "Max Grab Rel. Velocity (u/s)",
          step: 1.0,
        });
        pickupMaxRelVelEl.appendChild(pmrvCtrl.element);
      }
      bindToggleSave("check-pickup-enforce-max-rel-vel", char, "pickupModule.enforceMaxGrabRelativeVelocity", "Enforce Max Grab Rel. Velocity", (v) => {
        if (char.pickupModule) char.pickupModule.enforceMaxGrabRelativeVelocity = v;
      });
      const checkPickupEnergy = container.querySelector("#check-pickup-energy") as HTMLInputElement;
      const fieldPickupPartialPower = container.querySelector("#field-pickup-partial-power") as HTMLElement;
      const checkPickupPartialPower = container.querySelector("#check-pickup-partial-power") as HTMLInputElement;
      checkPickupEnergy?.addEventListener("change", () => {
        if (char.pickupModule) {
          char.pickupModule.consumesEnergy = checkPickupEnergy.checked;
          if (fieldPickupPartialPower) fieldPickupPartialPower.style.display = checkPickupEnergy.checked ? "block" : "none";
        }
      });
      bindToggleSave("check-pickup-energy", char, "pickupConsumesEnergy", "Consumes Energy", (v) => {
        if (char.pickupModule) char.pickupModule.consumesEnergy = v;
      });
      bindToggleSave("check-pickup-partial-power", char, "pickupModule.allowPartialPower", "Pickup Partial Power", (v) => {
        if (char.pickupModule) char.pickupModule.allowPartialPower = v;
      });
      checkPickupPartialPower?.addEventListener("change", () => {
        if (char.pickupModule) {
          char.pickupModule.allowPartialPower = checkPickupPartialPower.checked;
        }
      });

      // Grapple sockets
      const grappleReachSocketEl = container.querySelector("#prop-socket-grapple-reach");
      if (grappleReachSocketEl && char.grappleModule) {
        const grCtrl = new PropertyControl({
          property: char.grappleModule.grappleReachProp,
          owner: char,
          label: "Grapple Reach (3D) (u)",
          step: 0.1,
        });
        grappleReachSocketEl.appendChild(grCtrl.element);
      }
      const shoveImpulseSocketEl = container.querySelector("#prop-socket-grapple-shove-impulse");
      if (shoveImpulseSocketEl && char.grappleModule) {
        const siCtrl = new PropertyControl({
          property: char.grappleModule.shoveImpulseProp,
          owner: char,
          label: "Shove Impulse (N·s)",
          step: 1.0,
        });
        shoveImpulseSocketEl.appendChild(siCtrl.element);
      }
      const breakoutRatioSocketEl = container.querySelector("#prop-socket-grapple-breakout-ratio");
      if (breakoutRatioSocketEl && char.grappleModule) {
        const brCtrl = new PropertyControl({
          property: char.grappleModule.breakoutDistanceRatioProp,
          owner: char,
          label: "Breakout Distance Ratio (x Reach)",
          step: 0.05,
        });
        breakoutRatioSocketEl.appendChild(brCtrl.element);
      }
      const grapplePowerCapSocketEl = container.querySelector("#prop-socket-grapple-power-cap");
      if (grapplePowerCapSocketEl && char.grappleModule) {
        const gpCtrl = new PropertyControl({
          property: char.grappleModule.maxPowerProp,
          owner: char,
          label: "Max Grapple Power (Watts)",
          step: 25.0,
        });
        grapplePowerCapSocketEl.appendChild(gpCtrl.element);
      }
      const grappleMaxRelVelEl = container.querySelector("#prop-socket-grapple-max-rel-vel");
      if (grappleMaxRelVelEl && char.grappleModule) {
        const gmrvCtrl = new PropertyControl({
          property: char.grappleModule.maxGrabRelativeVelocityProp,
          owner: char,
          label: "Max Grab Rel. Velocity (u/s)",
          step: 1.0,
        });
        grappleMaxRelVelEl.appendChild(gmrvCtrl.element);
      }
      bindToggleSave("check-grapple-enforce-max-rel-vel", char, "grappleModule.enforceMaxGrabRelativeVelocity", "Enforce Max Grab Rel. Velocity", (v) => {
        if (char.grappleModule) char.grappleModule.enforceMaxGrabRelativeVelocity = v;
      });
      const checkGrappleEnergy = container.querySelector("#check-grapple-energy") as HTMLInputElement;
      const fieldGrapplePartialPower = container.querySelector("#field-grapple-partial-power") as HTMLElement;
      const checkGrapplePartialPower = container.querySelector("#check-grapple-partial-power") as HTMLInputElement;
      checkGrappleEnergy?.addEventListener("change", () => {
        if (char.grappleModule) {
          char.grappleModule.consumesEnergy = checkGrappleEnergy.checked;
          if (fieldGrapplePartialPower) fieldGrapplePartialPower.style.display = checkGrappleEnergy.checked ? "block" : "none";
        }
      });
      bindToggleSave("check-grapple-energy", char, "grappleModule.consumesEnergy", "Grapple Consumes Energy", (v) => {
        if (char.grappleModule) char.grappleModule.consumesEnergy = v;
      });
      bindToggleSave("check-grapple-partial-power", char, "grappleModule.allowPartialPower", "Grapple Partial Power", (v) => {
        if (char.grappleModule) char.grappleModule.allowPartialPower = v;
      });
      checkGrapplePartialPower?.addEventListener("change", () => {
        if (char.grappleModule) {
          char.grappleModule.allowPartialPower = checkGrapplePartialPower.checked;
        }
      });

      // Throw sockets
      const throwForceSocketEl = container.querySelector("#prop-socket-throw-force");
      if (throwForceSocketEl && char.throwModule) {
        const tfCtrl = new PropertyControl({
          property: char.throwModule.maxThrowSpeedProp,
          owner: char,
          label: "Max Throw Speed (u/s)",
          step: 0.5,
        });
        throwForceSocketEl.appendChild(tfCtrl.element);
      }
      const throwHeightSocketEl = container.querySelector("#prop-socket-throw-max-height");
      if (throwHeightSocketEl && char.throwModule) {
        const thCtrl = new PropertyControl({
          property: char.throwModule.maxThrowHeightProp,
          owner: char,
          label: "Max Throw Height (u)",
          step: 0.5,
        });
        throwHeightSocketEl.appendChild(thCtrl.element);
      }
      const throwPowerCapSocketEl = container.querySelector("#prop-socket-throw-power-cap");
      if (throwPowerCapSocketEl && char.throwModule) {
        const tpCtrl = new PropertyControl({
          property: char.throwModule.maxPowerProp,
          owner: char,
          label: "Max Throw Power (Watts)",
          step: 50.0,
        });
        throwPowerCapSocketEl.appendChild(tpCtrl.element);
      }
      const checkThrowEnergy = container.querySelector("#check-throw-energy") as HTMLInputElement;
      checkThrowEnergy?.addEventListener("change", () => {
        if (char.throwModule) {
          char.throwModule.consumesEnergy = checkThrowEnergy.checked;
        }
      });
      bindToggleSave("check-throw-energy", char, "throwConsumesEnergy", "Consumes Energy", (v) => {
        if (char.throwModule) char.throwModule.consumesEnergy = v;
      });

      // Consume Module controls
      if (char.consumeModule) {
        const speedMultSocketEl = container.querySelector("#prop-socket-consume-speed-multiplier");
        if (speedMultSocketEl) {
          const smCtrl = new PropertyControl({
            property: char.consumeModule.consumptionSpeedMultiplierProp,
            owner: char,
            label: "Consumption Speed Multiplier (x)",
            step: 0.1,
          });
          speedMultSocketEl.appendChild(smCtrl.element);
        }

        const consumeSocketEl = container.querySelector("#prop-socket-consume-tags");
        if (consumeSocketEl) {
          const tagCtrl = new TagSelectorControl({
            mode: "multi",
            label: "Accepted Consumable Tags",
            acceptedTags: char.consumeModule.acceptedTags,
            onTagsChanged: (tags) => {
              char.consumeModule!.acceptedTags = tags;
            },
          });
          consumeSocketEl.appendChild(tagCtrl.element);
        }
      }
    }

    // Consumable Module controls (applicable to any entity with ConsumableModule)
    if (e.consumableModule) {
      const cm = e.consumableModule;

      const unlimChk = container.querySelector<HTMLInputElement>("#chk-consumable-unlimited");
      if (unlimChk) {
        unlimChk.addEventListener("change", () => {
          cm.unlimited = unlimChk.checked;
          if (e.prefabId) {
            e.overriddenProperties.add("consumable_unlimited");
            panel.updatePrefabInfoBadge();
          }
          if (!(e instanceof Character)) {
            panel.markDirty("objects", e);
          }
        });
      }

      const tagSocketEl = container.querySelector("#prop-socket-consumable-tag");
      if (tagSocketEl) {
        const tagCtrl = new TagSelectorControl({
          mode: "single",
          label: "Consumable Tag",
          currentTag: cm.tag,
          onTagSelected: (tag) => {
            cm.tag = tag;
            if (e.prefabId) {
              e.overriddenProperties.add("consumable_tag");
              panel.updatePrefabInfoBadge();
            }
            if (!(e instanceof Character)) {
              panel.markDirty("objects", e);
            }
          },
        });
        tagSocketEl.appendChild(tagCtrl.element);
      }

      const markConsumableEffectsDirty = () => {
        if (e.prefabId) {
          e.overriddenProperties.add("consumable_effects");
          panel.updatePrefabInfoBadge();
        }
        if (!(e instanceof Character)) {
          panel.markDirty("objects", e);
        }
      };

      for (const ef of cm.effects) {
        const meta = getConsumableEffectMeta(ef.type);

        const totalSocketEl = container.querySelector(`#prop-socket-consumable-effect-${ef.type}-total`);
        if (totalSocketEl) {
          const totalCtrl = new PropertyControl({
            property: ef.totalAmountProp,
            owner: e,
            label: `Total ${meta.label} (${meta.unit})`,
            step: meta.amountStep,
            onUserChange: markConsumableEffectsDirty,
          });
          totalSocketEl.appendChild(totalCtrl.element);
        }

        const remSocketEl = container.querySelector(`#prop-socket-consumable-effect-${ef.type}-remaining`);
        if (remSocketEl) {
          const remCtrl = new PropertyControl({
            property: ef.remainingAmountProp,
            owner: e,
            label: `Remaining ${meta.label} (${meta.unit})`,
            step: Math.max(1, meta.amountStep * 0.5),
            onUserChange: () => {
              if (!(e instanceof Character)) {
                panel.markDirty("objects", e);
              }
            },
          });
          remSocketEl.appendChild(remCtrl.element);
        }

        const rateSocketEl = container.querySelector(`#prop-socket-consumable-effect-${ef.type}-rate`);
        if (rateSocketEl) {
          const rateCtrl = new PropertyControl({
            property: ef.rateProp,
            owner: e,
            label: `${meta.label} Rate (${meta.rateUnit})`,
            step: meta.rateStep,
            onUserChange: markConsumableEffectsDirty,
          });
          rateSocketEl.appendChild(rateCtrl.element);
        }
      }

      container.querySelectorAll(".btn-toggle-consumable-effect").forEach((btn) => {
        btn.addEventListener("click", () => {
          const type = (btn as HTMLElement).dataset.effectType as ConsumableEffectType | undefined;
          if (!type) return;
          const ef = cm.getEffect(type);
          if (!ef) return;
          ef.enabled = !ef.enabled;
          markConsumableEffectsDirty();
          panel.renderEntityModules();
        });
      });

      container.querySelectorAll(".btn-remove-consumable-effect").forEach((btn) => {
        btn.addEventListener("click", () => {
          const type = (btn as HTMLElement).dataset.effectType as ConsumableEffectType | undefined;
          if (!type) return;
          cm.removeEffect(type);
          markConsumableEffectsDirty();
          panel.renderEntityModules();
        });
      });

      const addEffectBtn = container.querySelector("#btn-add-consumable-effect") as HTMLButtonElement | null;
      const addEffectDropdown = container.querySelector("#dropdown-add-consumable-effect") as HTMLElement | null;
      if (addEffectBtn && addEffectDropdown) {
        addEffectBtn.addEventListener("click", () => {
          const isOpen = addEffectDropdown.style.display !== "none";
          addEffectDropdown.style.display = isOpen ? "none" : "block";
        });
      }

      container.querySelectorAll(".btn-add-consumable-effect-item").forEach((btn) => {
        btn.addEventListener("click", () => {
          const type = (btn as HTMLElement).dataset.effectType as ConsumableEffectType | undefined;
          if (!type) return;
          cm.addEffect({ type });
          markConsumableEffectsDirty();
          panel.renderEntityModules();
        });
      });
    }

    // Gun Module controls
    if (e.gunModule) {
      const gm = e.gunModule;

      const fireRateSocketEl = container.querySelector("#prop-socket-gun-fire-rate");
      if (fireRateSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.fireRateProp,
          owner: e,
          label: "Fire Rate (rounds/s)",
          step: 0.5,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
            const dpsEl = container.querySelector("#label-gun-dps");
            if (dpsEl) dpsEl.textContent = `${gm.dps.toFixed(1)} DPS`;
          },
        });
        fireRateSocketEl.appendChild(ctrl.element);
      }

      const dmgSocketEl = container.querySelector("#prop-socket-gun-damage-per-bullet");
      if (dmgSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.damagePerBulletProp,
          owner: e,
          label: "Damage Per Bullet",
          step: 1.0,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
            const dpsEl = container.querySelector("#label-gun-dps");
            if (dpsEl) dpsEl.textContent = `${gm.dps.toFixed(1)} DPS`;
          },
        });
        dmgSocketEl.appendChild(ctrl.element);
      }

      const speedSocketEl = container.querySelector("#prop-socket-gun-bullet-speed");
      if (speedSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.bulletSpeedProp,
          owner: e,
          label: "Bullet Speed (u/s)",
          step: 1.0,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        speedSocketEl.appendChild(ctrl.element);
      }

      const firingSecSocketEl = container.querySelector("#prop-socket-gun-firing-seconds");
      if (firingSecSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.firingSecondsProp,
          owner: e,
          label: "Firing Seconds (Overheat Cap)",
          step: 0.2,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        firingSecSocketEl.appendChild(ctrl.element);
      }

      const cooldownSocketEl = container.querySelector("#prop-socket-gun-cooldown-time");
      if (cooldownSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.cooldownTimeProp,
          owner: e,
          label: "Cooldown Time (s)",
          step: 0.1,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        cooldownSocketEl.appendChild(ctrl.element);
      }

      const cooldownDelaySocketEl = container.querySelector("#prop-socket-gun-cooldown-delay");
      if (cooldownDelaySocketEl) {
        const ctrl = new PropertyControl({
          property: gm.cooldownDelayProp,
          owner: e,
          label: "Cooldown Delay / Wait Time (s)",
          step: 0.05,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        cooldownDelaySocketEl.appendChild(ctrl.element);
      }

      const massSocketEl = container.querySelector("#prop-socket-gun-bullet-mass");
      if (massSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.bulletMassProp,
          owner: e,
          label: "Bullet Mass (kg - Recoil & Knockback)",
          step: 0.01,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        massSocketEl.appendChild(ctrl.element);
      }

      const turnSpeedSocketEl = container.querySelector("#prop-socket-gun-turn-speed");
      if (turnSpeedSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.turnSpeedProp,
          owner: e,
          label: "Aim Turn Speed (rad/s)",
          step: 1.0,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        turnSpeedSocketEl.appendChild(ctrl.element);
      }

      const aimToleranceSocketEl = container.querySelector("#prop-socket-gun-aim-tolerance");
      if (aimToleranceSocketEl) {
        const ctrl = new PropertyControl({
          property: gm.aimToleranceProp,
          owner: e,
          label: "Aim Tolerance to Fire (rad)",
          step: 0.01,
          onUserChange: () => {
            if (!(e instanceof Character)) panel.markDirty("objects", e);
          },
        });
        aimToleranceSocketEl.appendChild(ctrl.element);
      }
    }

    // Telekinesis sockets
    if (char?.telekinesisModule) {
      const tm = char.telekinesisModule;
      const attachTk = (selector: string, prop: any, label: string, step: number) => {
        const el = container.querySelector(selector);
        if (el) {
          const ctrl = new PropertyControl({ property: prop, owner: char, label, step });
          el.appendChild(ctrl.element);
        }
      };

      attachTk("#prop-socket-tk-max-power", tm.maxPowerProp, "Max Telekinesis Power (Watts)", 50.0);
      attachTk("#prop-socket-tk-reach", tm.telekinesisReachProp, "Telekinesis Reach (u)", 0.25);
      attachTk("#prop-socket-tk-move-speed", tm.maxMoveSpeedProp, "Max Move Speed (u/s)", 0.5);
      attachTk("#prop-socket-tk-hover-height", tm.holdHoverHeightProp, "Hold Hover Height (u)", 0.05);
      attachTk("#prop-socket-tk-anchor-range", tm.groundAnchorRangeProp, "Ground Anchor Range (u)", 0.5);
      attachTk("#prop-socket-tk-stability", tm.stabilityProp, "Telekinetic Stability (0-1)", 0.05);
      attachTk("#prop-socket-tk-min-energy", tm.minEnergyProp, "Min Energy Cutoff (J)", 50.0);

      const checkTkEnergy = container.querySelector("#check-tk-consumes-energy") as HTMLInputElement | null;
      checkTkEnergy?.addEventListener("change", () => {
        if (char.telekinesisModule) char.telekinesisModule.consumesEnergy = checkTkEnergy.checked;
      });
      bindToggleSave("check-tk-consumes-energy", char, "telekinesisModule.consumesEnergy", "Telekinesis Consumes Energy", (v) => {
        if (char.telekinesisModule) char.telekinesisModule.consumesEnergy = v;
      });

      const checkTkPartial = container.querySelector("#check-tk-partial-power") as HTMLInputElement | null;
      checkTkPartial?.addEventListener("change", () => {
        if (char.telekinesisModule) char.telekinesisModule.allowPartialPower = checkTkPartial.checked;
      });
      bindToggleSave("check-tk-partial-power", char, "telekinesisModule.allowPartialPower", "Telekinesis Partial Power", (v) => {
        if (char.telekinesisModule) char.telekinesisModule.allowPartialPower = v;
      });
    }
  }
}

