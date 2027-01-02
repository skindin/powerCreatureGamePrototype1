import type { Character } from "../../../character/Character.js";
import type { GameObject } from "../../../engine/GameObject.js";
import { PropertyControl } from "../../PropertyControl.js";

/**
 * Isolated DevPanel control binder for character locomotion modules:
 * Walking, Sprint, Muscle Strength, Jump, WallEdgeAssist, and Climbing.
 */
export class LocomotionModulesInspector {
  public static bindControls(
    container: HTMLElement,
    char: Character,
    bindToggleSave: (checkboxId: string, owner: GameObject, keyPath: string, label: string, onApply?: (val: boolean) => void) => void
  ): void {
    
    // Roll Movement Module sockets & controls
    if (char.rollMovementModule) {
      const baseAccelEl = container.querySelector("#prop-socket-roll-base-accel");
      if (baseAccelEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.baseAccelerationProp,
          owner: char,
          label: "Base Acceleration (u/s²)",
          step: 0.5,
        });
        baseAccelEl.appendChild(c.element);
      }
      const sprintAccelEl = container.querySelector("#prop-socket-roll-sprint-accel");
      if (sprintAccelEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.sprintAccelerationProp,
          owner: char,
          label: "Sprint Acceleration (u/s²)",
          step: 0.5,
        });
        sprintAccelEl.appendChild(c.element);
      }
      const maxSpeedEl = container.querySelector("#prop-socket-roll-max-speed");
      if (maxSpeedEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.maxRollSpeedProp,
          owner: char,
          label: "Max Roll Speed (u/s)",
          step: 0.2,
        });
        maxSpeedEl.appendChild(c.element);
      }
      const sprintSpeedEl = container.querySelector("#prop-socket-roll-sprint-speed");
      if (sprintSpeedEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.maxSprintSpeedProp,
          owner: char,
          label: "Max Sprint Speed (u/s)",
          step: 0.2,
        });
        sprintSpeedEl.appendChild(c.element);
      }
      const freeResEl = container.querySelector("#prop-socket-roll-free-resistance");
      if (freeResEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.freeRollResistanceProp,
          owner: char,
          label: "Free Roll Resistance (u/s²)",
          step: 0.01,
          onUserChange: (val: number) => {
            if (char.rollModule) {
              char.rollModule.rollResistanceProp.set(val, char.properties);
            }
          },
        });
        freeResEl.appendChild(c.element);
      }
      const brakeResEl = container.querySelector("#prop-socket-roll-brake-resistance");
      if (brakeResEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.brakeRollResistanceProp,
          owner: char,
          label: "Braking Roll Resistance (u/s²)",
          step: 0.1,
        });
        brakeResEl.appendChild(c.element);
      }
      const rollBounceEl = container.querySelector("#prop-socket-roll-bounce");
      if (rollBounceEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.rollBounceProp,
          owner: char,
          label: "Rolling Bounciness (0-1)",
          step: 0.05,
          onUserChange: (val: number) => {
            if (char.bounceModule && !char.rollMovementModule?.isBraking && char.locomotionMode === "roll") {
              const clamped = Math.max(0, Math.min(1, val));
              char.bounceModule.bounceModProp.set(clamped, char.properties);
              char.properties?.set("bounceMod", clamped);
            }
          },
        });
        rollBounceEl.appendChild(c.element);
      }
      const brakeBounceEl = container.querySelector("#prop-socket-roll-brake-bounce");
      if (brakeBounceEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.brakeBounceProp,
          owner: char,
          label: "Braking Bounciness (0-1)",
          step: 0.05,
          onUserChange: (val: number) => {
            if (
              char.bounceModule &&
              (char.rollMovementModule?.isBraking || char.locomotionStanceModule?.isRollDisabledByWalkStance)
            ) {
              const clamped = Math.max(0, Math.min(1, val));
              char.bounceModule.bounceModProp.set(clamped, char.properties);
              char.properties?.set("bounceMod", clamped);
            }
          },
        });
        brakeBounceEl.appendChild(c.element);
      }
      const antiDriftEl = container.querySelector("#prop-socket-roll-anti-drift-resistance");
      if (antiDriftEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.antiDriftResistanceProp,
          owner: char,
          label: "Anti-Drift Resistance (u/s²)",
          step: 0.1,
        });
        antiDriftEl.appendChild(c.element);
      }
      const rollPowerEl = container.querySelector("#prop-socket-roll-power-cap");
      if (rollPowerEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.maxRollPowerProp,
          owner: char,
          label: "Max Roll Power (W)",
          step: 10,
        });
        rollPowerEl.appendChild(c.element);
      }
      const sprintPowerEl = container.querySelector("#prop-socket-roll-sprint-power-cap");
      if (sprintPowerEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.maxSprintPowerProp,
          owner: char,
          label: "Max Sprint Power (W)",
          step: 50,
        });
        sprintPowerEl.appendChild(c.element);
      }
      const brakePowerEl = container.querySelector("#prop-socket-roll-brake-power-cap");
      if (brakePowerEl) {
        const c = new PropertyControl({
          property: char.rollMovementModule.maxBrakePowerProp,
          owner: char,
          label: "Max Brake Power (W)",
          step: 25,
        });
        brakePowerEl.appendChild(c.element);
      }

      bindToggleSave("check-roll-enforce-max-speed", char, "rollMovementModule.enforceMaxRollSpeed", "Enforce Max Roll Speed", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.enforceMaxRollSpeed = v;
      });
      bindToggleSave("check-roll-enforce-max-sprint-speed", char, "rollMovementModule.enforceMaxSprintSpeed", "Enforce Max Sprint Speed", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.enforceMaxSprintSpeed = v;
      });

      const checkRollEnergy = container.querySelector("#check-roll-energy") as HTMLInputElement | null;
      const fieldRollPartial = container.querySelector("#field-roll-partial-power") as HTMLElement | null;
      checkRollEnergy?.addEventListener("change", () => {
        if (fieldRollPartial) fieldRollPartial.style.display = checkRollEnergy.checked ? "block" : "none";
      });
      bindToggleSave("check-roll-energy", char, "rollMovementModule.consumesEnergy", "Roll Consumes Energy", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.rollConsumesEnergy = v;
      });
      bindToggleSave("check-roll-partial-power", char, "rollMovementModule.allowPartialPower", "Allow Partial Power", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.rollAllowPartialPower = v;
      });

      const checkSprintEnergy = container.querySelector("#check-roll-sprint-energy") as HTMLInputElement | null;
      const fieldSprintPartial = container.querySelector("#field-roll-sprint-partial-power") as HTMLElement | null;
      checkSprintEnergy?.addEventListener("change", () => {
        if (fieldSprintPartial) fieldSprintPartial.style.display = checkSprintEnergy.checked ? "block" : "none";
      });
      bindToggleSave("check-roll-sprint-energy", char, "rollMovementModule.sprintConsumesEnergy", "Sprint Consumes Energy", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.sprintConsumesEnergy = v;
      });
      bindToggleSave("check-roll-sprint-partial-power", char, "rollMovementModule.sprintAllowPartialPower", "Allow Partial Power (Sprint)", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.sprintAllowPartialPower = v;
      });

      const checkBrakeEnergy = container.querySelector("#check-roll-brake-energy") as HTMLInputElement | null;
      const fieldBrakePartial = container.querySelector("#field-roll-brake-partial-power") as HTMLElement | null;
      checkBrakeEnergy?.addEventListener("change", () => {
        if (fieldBrakePartial) fieldBrakePartial.style.display = checkBrakeEnergy.checked ? "block" : "none";
      });
      bindToggleSave("check-roll-brake-energy", char, "rollMovementModule.brakeConsumesEnergy", "Brake Consumes Energy", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.brakeConsumesEnergy = v;
      });
      bindToggleSave("check-roll-brake-partial-power", char, "rollMovementModule.brakeAllowPartialPower", "Allow Partial Power (Brake)", (v) => {
        if (char.rollMovementModule) char.rollMovementModule.brakeAllowPartialPower = v;
      });
    }

    const checkWalkInAir = container.querySelector("#check-walk-in-air") as HTMLInputElement;
    checkWalkInAir?.addEventListener("change", () => {
      if (char.walkingModule) {
        char.walkingModule.walkInAir = checkWalkInAir.checked;
      }
    });
    bindToggleSave("check-walk-in-air", char, "walkInAir", "Air Control (Walk in Air)", (v) => {
      if (char.walkingModule) char.walkingModule.walkInAir = v;
    });

    const canSprintCheck = container.querySelector("#check-can-sprint") as HTMLInputElement;
    canSprintCheck?.addEventListener("change", () => {
      if (char.walkingModule) {
        char.walkingModule.canSprint = canSprintCheck.checked;
      }
    });
    bindToggleSave("check-can-sprint", char, "canSprint", "Can Sprint", (v) => {
      if (char.walkingModule) char.walkingModule.canSprint = v;
    });

    // Walking sockets
    const walkForceSocketEl = container.querySelector("#prop-socket-walk-force");
    if (walkForceSocketEl && char.walkingModule) {
      const wfCtrl = new PropertyControl({
        property: char.walkingModule.maxWalkForceProp,
        owner: char,
        label: "Max Walk Force (N)",
        step: 1.0,
      });
      walkForceSocketEl.appendChild(wfCtrl.element);
    }
    const walkSpeedSocketEl = container.querySelector("#prop-socket-walk-speed");
    if (walkSpeedSocketEl && char.walkingModule) {
      const wsCtrl = new PropertyControl({
        property: char.walkingModule.maxWalkSpeedProp,
        owner: char,
        label: "Max Walk Speed (u/s)",
        step: 0.2,
      });
      walkSpeedSocketEl.appendChild(wsCtrl.element);
    }
    const walkPowerCapSocketEl = container.querySelector("#prop-socket-walk-power-cap");
    if (walkPowerCapSocketEl && char.walkingModule) {
      const wpCtrl = new PropertyControl({
        property: char.walkingModule.maxWalkPowerProp,
        owner: char,
        label: "Max Walk Power (Watts)",
        step: 25.0,
      });
      walkPowerCapSocketEl.appendChild(wpCtrl.element);
    }
    const sprintSpeedSocketEl = container.querySelector("#prop-socket-sprint-speed");
    if (sprintSpeedSocketEl && char.walkingModule) {
      const ssCtrl = new PropertyControl({
        property: char.walkingModule.maxSprintSpeedProp,
        owner: char,
        label: "Max Sprint Speed (u/s)",
        step: 0.2,
      });
      sprintSpeedSocketEl.appendChild(ssCtrl.element);
    }
    const sprintPowerCapSocketEl = container.querySelector("#prop-socket-sprint-power-cap");
    if (sprintPowerCapSocketEl && char.walkingModule) {
      const spCtrl = new PropertyControl({
        property: char.walkingModule.maxSprintPowerProp,
        owner: char,
        label: "Max Sprint Power (Watts)",
        step: 25.0,
      });
      sprintPowerCapSocketEl.appendChild(spCtrl.element);
    }
    const airFricSocketEl = container.querySelector("#prop-socket-air-fric");
    if (airFricSocketEl && char.walkingModule) {
      const afCtrl = new PropertyControl({
        property: char.walkingModule.airFrictionProp,
        owner: char,
        label: "Air / Floating Friction",
        step: 0.05,
      });
      airFricSocketEl.appendChild(afCtrl.element);
    }

    // Energy consumption checkboxes
    const checkWalkEnergy = container.querySelector("#check-walk-energy") as HTMLInputElement;
    const fieldWalkPartialPower = container.querySelector("#field-walk-partial-power") as HTMLElement;
    const checkWalkPartialPower = container.querySelector("#check-walk-partial-power") as HTMLInputElement;
    checkWalkEnergy?.addEventListener("change", () => {
      if (char.walkingModule) {
        char.walkingModule.walkConsumesEnergy = checkWalkEnergy.checked;
        if (fieldWalkPartialPower) fieldWalkPartialPower.style.display = checkWalkEnergy.checked ? "flex" : "none";
      }
    });
    bindToggleSave("check-walk-energy", char, "walkConsumesEnergy", "Walk Consumes Energy", (v) => {
      if (char.walkingModule) char.walkingModule.walkConsumesEnergy = v;
    });
    bindToggleSave("check-walk-partial-power", char, "walkingModule.walkAllowPartialPower", "Walk Partial Power", (v) => {
      if (char.walkingModule) char.walkingModule.walkAllowPartialPower = v;
    });
    checkWalkPartialPower?.addEventListener("change", () => {
      if (char.walkingModule) {
        char.walkingModule.walkAllowPartialPower = checkWalkPartialPower.checked;
      }
    });

    const checkSprintEnergy = container.querySelector("#check-sprint-energy") as HTMLInputElement;
    const fieldSprintPartialPower = container.querySelector("#field-sprint-partial-power") as HTMLElement;
    const checkSprintPartialPower = container.querySelector("#check-sprint-partial-power") as HTMLInputElement;
    checkSprintEnergy?.addEventListener("change", () => {
      if (char.walkingModule) {
        char.walkingModule.sprintConsumesEnergy = checkSprintEnergy.checked;
        if (fieldSprintPartialPower) fieldSprintPartialPower.style.display = checkSprintEnergy.checked ? "block" : "none";
      }
    });
    bindToggleSave("check-sprint-energy", char, "sprintConsumesEnergy", "Sprint Consumes Energy", (v) => {
      if (char.walkingModule) char.walkingModule.sprintConsumesEnergy = v;
    });
    bindToggleSave("check-sprint-partial-power", char, "walkingModule.sprintAllowPartialPower", "Sprint Partial Power", (v) => {
      if (char.walkingModule) char.walkingModule.sprintAllowPartialPower = v;
    });
    checkSprintPartialPower?.addEventListener("change", () => {
      if (char.walkingModule) {
        char.walkingModule.sprintAllowPartialPower = checkSprintPartialPower.checked;
      }
    });

    // Jump sockets
    const jumpStrSocketEl = container.querySelector("#prop-socket-jump-strength");
    if (jumpStrSocketEl && char.jumpModule) {
      const jsCtrl = new PropertyControl({
        property: char.jumpModule.jumpStrengthProp,
        owner: char,
        label: "Jump Strength (N·s)",
        step: 0.5,
      });
      jumpStrSocketEl.appendChild(jsCtrl.element);
    }
    const jumpSpeedSocketEl = container.querySelector("#prop-socket-jump-max-speed");
    if (jumpSpeedSocketEl && char.jumpModule) {
      const jspCtrl = new PropertyControl({
        property: char.jumpModule.maxInitialSpeedProp,
        owner: char,
        label: "Max Takeoff Speed (u/s)",
        step: 0.1,
      });
      jumpSpeedSocketEl.appendChild(jspCtrl.element);
    }
    const jumpPowerCapSocketEl = container.querySelector("#prop-socket-jump-power-cap");
    if (jumpPowerCapSocketEl && char.jumpMaxPowerProp) {
      const jpCtrl = new PropertyControl({
        property: char.jumpMaxPowerProp,
        owner: char,
        label: "Max Jump Power (Watts)",
        step: 50.0,
      });
      jumpPowerCapSocketEl.appendChild(jpCtrl.element);
    }
    const checkJumpRequireVzLteZero = container.querySelector("#check-jump-require-vz-lte-zero") as HTMLInputElement;
    checkJumpRequireVzLteZero?.addEventListener("change", () => {
      char.jumpRequireNonPositiveVelocity = checkJumpRequireVzLteZero.checked;
    });
    bindToggleSave("check-jump-require-vz-lte-zero", char, "jumpModule.jumpRequireNonPositiveVelocity", "Require Vz <= 0", (v) => {
      char.jumpRequireNonPositiveVelocity = v;
    });

    const checkJumpEnergy = container.querySelector("#check-jump-energy") as HTMLInputElement;
    const fieldJumpPartialPower = container.querySelector("#field-jump-partial-power") as HTMLElement;
    const checkJumpPartialPower = container.querySelector("#check-jump-partial-power") as HTMLInputElement;
    checkJumpEnergy?.addEventListener("change", () => {
      char.jumpConsumesEnergy = checkJumpEnergy.checked;
      if (fieldJumpPartialPower) fieldJumpPartialPower.style.display = checkJumpEnergy.checked ? "flex" : "none";
    });
    bindToggleSave("check-jump-energy", char, "jumpConsumesEnergy", "Consumes Energy", (v) => {
      char.jumpConsumesEnergy = v;
    });
    bindToggleSave("check-jump-partial-power", char, "jumpModule.jumpAllowPartialPower", "Jump Partial Power", (v) => {
      char.jumpAllowPartialPower = v;
    });
    checkJumpPartialPower?.addEventListener("change", () => {
      char.jumpAllowPartialPower = checkJumpPartialPower.checked;
    });

    // Wall Edge Assist
    const btnEdgeWalkOff = container.querySelector("#toggle-edge-walkoff") as HTMLButtonElement;
    btnEdgeWalkOff?.addEventListener("click", () => {
      if (char.wallEdgeAssistModule) {
        char.wallEdgeAssistModule.preventWalkOff = !char.wallEdgeAssistModule.preventWalkOff;
        btnEdgeWalkOff.classList.toggle("active", char.wallEdgeAssistModule.preventWalkOff);
        btnEdgeWalkOff.textContent = char.wallEdgeAssistModule.preventWalkOff ? "Active" : "Inactive";
      }
    });
    const edgeHangSocketEl = container.querySelector("#prop-socket-edge-hang");
    if (edgeHangSocketEl && char.wallEdgeAssistModule) {
      const ehCtrl = new PropertyControl({
        property: char.wallEdgeAssistModule.hangDistanceProp,
        owner: char,
        label: "Ledge Hang Distance (u)",
        step: 0.01,
      });
      edgeHangSocketEl.appendChild(ehCtrl.element);
    }

    // Climbing
    const btnClimbSideways = container.querySelector("#toggle-climb-sideways") as HTMLButtonElement;
    btnClimbSideways?.addEventListener("click", () => {
      if (char.climbingModule) {
        char.climbingModule.horizontalClimb = !char.climbingModule.horizontalClimb;
        btnClimbSideways.classList.toggle("active", char.climbingModule.horizontalClimb);
        btnClimbSideways.textContent = char.climbingModule.horizontalClimb ? "Active" : "Inactive";
      }
    });
    const climbAdhesionSocketEl = container.querySelector("#prop-socket-climb-adhesion");
    if (climbAdhesionSocketEl && char.climbingModule) {
      const caCtrl = new PropertyControl({
        property: char.climbingModule.maxAdhesionProp,
        owner: char,
        label: "Max Adhesion (N)",
        step: 5.0,
      });
      climbAdhesionSocketEl.appendChild(caCtrl.element);
    }
    const climbSpeedSocketEl = container.querySelector("#prop-socket-climb-speed");
    if (climbSpeedSocketEl && char.climbingModule) {
      const csCtrl = new PropertyControl({
        property: char.climbingModule.maxClimbSpeedProp,
        owner: char,
        label: "Max Climb Speed (u/s)",
        step: 0.1,
      });
      climbSpeedSocketEl.appendChild(csCtrl.element);
    }
    const climbPowerCapSocketEl = container.querySelector("#prop-socket-climb-power-cap");
    if (climbPowerCapSocketEl && char.climbingModule) {
      const cpCtrl = new PropertyControl({
        property: char.climbingModule.maxPowerProp,
        owner: char,
        label: "Max Climb Power (Watts)",
        step: 25.0,
      });
      climbPowerCapSocketEl.appendChild(cpCtrl.element);
    }
    const checkClimbEnergy = container.querySelector("#check-climb-energy") as HTMLInputElement;
    const fieldClimbPartialPower = container.querySelector("#field-climb-partial-power") as HTMLElement;
    const checkClimbPartialPower = container.querySelector("#check-climb-partial-power") as HTMLInputElement;
    checkClimbEnergy?.addEventListener("change", () => {
      if (char.climbingModule) {
        char.climbingModule.consumesEnergy = checkClimbEnergy.checked;
        if (fieldClimbPartialPower) fieldClimbPartialPower.style.display = checkClimbEnergy.checked ? "block" : "none";
      }
    });
    bindToggleSave("check-climb-energy", char, "climbConsumesEnergy", "Consumes Energy", (v) => {
      if (char.climbingModule) char.climbingModule.consumesEnergy = v;
    });
    bindToggleSave("check-climb-partial-power", char, "climbingModule.allowPartialPower", "Climb Partial Power", (v) => {
      if (char.climbingModule) char.climbingModule.allowPartialPower = v;
    });
    checkClimbPartialPower?.addEventListener("change", () => {
      if (char.climbingModule) {
        char.climbingModule.allowPartialPower = checkClimbPartialPower.checked;
      }
    });

    // Locomotion Stance Module controls
    if (char.locomotionStanceModule) {
      const cycleBtn = container.querySelector("#btn-dev-cycle-stance");
      if (cycleBtn) {
        cycleBtn.addEventListener("click", () => {
          char.cycleLocomotionMode();
          const badge = container.querySelector("#badge-active-stance");
          if (badge) badge.textContent = char.locomotionMode;
        });
      }

      const walkChk = container.querySelector("#check-stance-support-walk") as HTMLInputElement | null;
      if (walkChk) {
        walkChk.addEventListener("change", () => {
          const mod = char.locomotionStanceModule;
          if (mod) {
            if (walkChk.checked && !mod.supportedModes.includes("walk")) mod.supportedModes.push("walk");
            if (!walkChk.checked) mod.supportedModes = mod.supportedModes.filter((m) => m !== "walk");
          }
        });
      }

      const rollChk = container.querySelector("#check-stance-support-roll") as HTMLInputElement | null;
      if (rollChk) {
        rollChk.addEventListener("change", () => {
          const mod = char.locomotionStanceModule;
          if (mod) {
            if (rollChk.checked && !mod.supportedModes.includes("roll")) mod.supportedModes.push("roll");
            if (!rollChk.checked) mod.supportedModes = mod.supportedModes.filter((m) => m !== "roll");
          }
        });
      }

      const flyChk = container.querySelector("#check-stance-support-fly") as HTMLInputElement | null;
      if (flyChk) {
        flyChk.addEventListener("change", () => {
          const mod = char.locomotionStanceModule;
          if (mod) {
            if (flyChk.checked && !mod.supportedModes.includes("fly")) mod.supportedModes.push("fly");
            if (!flyChk.checked) mod.supportedModes = mod.supportedModes.filter((m) => m !== "fly");
          }
        });
      }

      const walkWhileRollingChk = container.querySelector("#check-stance-walk-while-rolling") as HTMLInputElement | null;
      if (walkWhileRollingChk) {
        walkWhileRollingChk.addEventListener("change", () => {
          if (char.locomotionStanceModule) {
            char.locomotionStanceModule.canWalkWhileRolling = walkWhileRollingChk.checked;
          }
        });
      }
      bindToggleSave("check-stance-walk-while-rolling", char, "locomotionStanceModule.canWalkWhileRolling", "Allow Walking While Rolling", (v) => {
        if (char.locomotionStanceModule) char.locomotionStanceModule.canWalkWhileRolling = v;
      });

      const autoWalkNoEnergyChk = container.querySelector("#check-stance-auto-walk-no-energy") as HTMLInputElement | null;
      if (autoWalkNoEnergyChk) {
        autoWalkNoEnergyChk.addEventListener("change", () => {
          if (char.locomotionStanceModule) {
            char.locomotionStanceModule.autoWalkWhenOutOfRollEnergy = autoWalkNoEnergyChk.checked;
          }
        });
      }
      bindToggleSave("check-stance-auto-walk-no-energy", char, "locomotionStanceModule.autoWalkWhenOutOfRollEnergy", "Auto-Walk When Out of Roll Energy", (v) => {
        if (char.locomotionStanceModule) char.locomotionStanceModule.autoWalkWhenOutOfRollEnergy = v;
      });
    }

    // Flight & Hover Module
    if (char.flightModule) {
      const fm = char.flightModule;
      const attachFlightSocket = (selector: string, prop: any, label: string, step: number) => {
        const el = container.querySelector(selector);
        if (el) {
          const ctrl = new PropertyControl({ property: prop, owner: char, label, step });
          el.appendChild(ctrl.element);
        }
      };

      attachFlightSocket("#prop-socket-flight-max-power", fm.maxPowerProp, "Max Flight Power (Watts)", 50.0);
      attachFlightSocket("#prop-socket-flight-horiz-speed", fm.maxHorizontalSpeedProp, "Max Horizontal Speed (u/s)", 0.5);
      attachFlightSocket("#prop-socket-flight-ascent-speed", fm.maxAscentSpeedProp, "Max Ascent Speed (u/s)", 0.5);
      attachFlightSocket("#prop-socket-flight-sink-speed", fm.maxSinkSpeedProp, "Max Sink Speed (u/s)", 0.2);
      attachFlightSocket("#prop-socket-flight-max-alt", fm.maxFlightAltitudeProp, "Max Flight Altitude (u)", 0.5);
      attachFlightSocket("#prop-socket-flight-anchor-range", fm.groundAnchorRangeProp, "Ground Anchor Range (u)", 0.5);
      attachFlightSocket("#prop-socket-flight-stability", fm.stabilityProp, "Telekinetic Stability (0-1)", 0.05);
      attachFlightSocket("#prop-socket-flight-min-energy", fm.minEnergyProp, "Min Energy Cutoff (J)", 50.0);

      const checkFlightEnergy = container.querySelector("#check-flight-consumes-energy") as HTMLInputElement | null;
      checkFlightEnergy?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.consumesEnergy = checkFlightEnergy.checked;
      });
      bindToggleSave("check-flight-consumes-energy", char, "flightModule.consumesEnergy", "Flight Consumes Energy", (v) => {
        if (char.flightModule) char.flightModule.consumesEnergy = v;
      });

      const checkFlightPartial = container.querySelector("#check-flight-partial-power") as HTMLInputElement | null;
      checkFlightPartial?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.allowPartialPower = checkFlightPartial.checked;
      });
      bindToggleSave("check-flight-partial-power", char, "flightModule.allowPartialPower", "Flight Partial Power", (v) => {
        if (char.flightModule) char.flightModule.allowPartialPower = v;
      });

      // Self-Throw Dash controls inside FlightModule
      attachFlightSocket("#prop-socket-flight-dash-horiz", fm.dashHorizontalSpeedProp, "Dash Forward Speed (u/s)", 1.0);
      attachFlightSocket("#prop-socket-flight-dash-upward", fm.dashUpwardSpeedProp, "Dash Upward Velocity (u/s)", 1.0);
      attachFlightSocket("#prop-socket-flight-dash-max-power", fm.dashMaxPowerProp, "Dash Max Energy Budget (J)", 50.0);
      attachFlightSocket("#prop-socket-flight-dash-cooldown", fm.dashCooldownSecProp, "Dash Cooldown (s)", 0.05);
      attachFlightSocket("#prop-socket-flight-dash-min-energy", fm.dashMinEnergyProp, "Dash Min Energy Cutoff (J)", 50.0);

      const checkDashEnabled = container.querySelector("#check-flight-dash-enabled") as HTMLInputElement | null;
      checkDashEnabled?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.dashEnabled = checkDashEnabled.checked;
      });
      bindToggleSave("check-flight-dash-enabled", char, "flightModule.dashEnabled", "Self-Throw Dash Enabled", (v) => {
        if (char.flightModule) char.flightModule.dashEnabled = v;
      });

      const checkDashEnergy = container.querySelector("#check-flight-dash-consumes-energy") as HTMLInputElement | null;
      checkDashEnergy?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.dashConsumesEnergy = checkDashEnergy.checked;
      });
      bindToggleSave("check-flight-dash-consumes-energy", char, "flightModule.dashConsumesEnergy", "Dash Consumes Energy", (v) => {
        if (char.flightModule) char.flightModule.dashConsumesEnergy = v;
      });

      const checkDashPartial = container.querySelector("#check-flight-dash-partial-power") as HTMLInputElement | null;
      checkDashPartial?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.dashAllowPartialPower = checkDashPartial.checked;
      });
      bindToggleSave("check-flight-dash-partial-power", char, "flightModule.dashAllowPartialPower", "Dash Partial Power", (v) => {
        if (char.flightModule) char.flightModule.dashAllowPartialPower = v;
      });

      const checkDashAnchor = container.querySelector("#check-flight-dash-anchor") as HTMLInputElement | null;
      checkDashAnchor?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.dashRequireGroundAnchor = checkDashAnchor.checked;
      });
      bindToggleSave("check-flight-dash-anchor", char, "flightModule.dashRequireGroundAnchor", "Dash Require Ground Anchor", (v) => {
        if (char.flightModule) char.flightModule.dashRequireGroundAnchor = v;
      });

      const checkDashGroundOrFlight = container.querySelector("#check-flight-dash-ground-or-flight") as HTMLInputElement | null;
      checkDashGroundOrFlight?.addEventListener("change", () => {
        if (char.flightModule) char.flightModule.dashRequireGroundOrActiveFlight = checkDashGroundOrFlight.checked;
      });
      bindToggleSave("check-flight-dash-ground-or-flight", char, "flightModule.dashRequireGroundOrActiveFlight", "Dash Require Ground or Active Flight", (v) => {
        if (char.flightModule) char.flightModule.dashRequireGroundOrActiveFlight = v;
      });
    }
  }
}

