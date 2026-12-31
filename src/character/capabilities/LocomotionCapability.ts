import type { Character } from "../Character.js";
import type { Vector2D } from "../../engine/GameObject.js";
import type { Arena } from "../../engine/Arena.js";

/**
 * Isolated 1-to-1 capability slice for Ground Locomotion (Walking & Sprinting).
 * Encapsulates metabolic power demand registration, exhaustion sprint-cancellation,
 * and delegation to WalkingModule.
 */
export class LocomotionCapability {
  public static canWalk(char: Character): boolean {
    const stance = char.locomotionStanceModule;
    if (stance && stance.enabled) {
      if (stance.activeMode === "walk") {
        if (!stance.isRollDisabledByWalkStance) {
          const speed = Math.hypot(char.velocity.x, char.velocity.y);
          const spin = char.rollModule
            ? Math.hypot(
              char.rollModule.angularVelocity.x,
              char.rollModule.angularVelocity.y,
              char.rollModule.angularVelocity.z
            )
            : 0;
          if (speed > 0.25 || spin > 0.25) {
            if (stance.isAutoBrakingFromRoll || !stance.canWalkWhileRolling) {
              return false;
            }
          } else {
            // Fully stopped rolling and in walk mode: disable roll entirely until switching back out of walk mode
            const wasAutoBraking = stance.isAutoBrakingFromRoll;
            stance.isAutoBrakingFromRoll = false;
            if (wasAutoBraking) {
              char.isBraking = false;
            }
            stance.isRollDisabledByWalkStance = true;
            if (char.rollModule) {
              char.rollModule.enabled = false;
              char.rollModule.angularVelocity.x = 0;
              char.rollModule.angularVelocity.y = 0;
              char.rollModule.angularVelocity.z = 0;
            }
            if (char.rollMovementModule) {
              char.rollMovementModule.isRolling = false;
              char.rollMovementModule.isBraking = false;
              if (char.bounceModule) {
                const brakeBounce = Math.max(0, Math.min(1, char.rollMovementModule.brakeBounceProp.get(char.properties)));
                if (Math.abs(char.bounceModule.bounceModProp.get(char.properties) - brakeBounce) > 1e-6) {
                  char.bounceModule.bounceModProp.set(brakeBounce, char.properties);
                }
                char.properties?.set("bounceMod", brakeBounce);
              }
            }
          }
        } else {
          stance.isAutoBrakingFromRoll = false;
          if (char.rollModule && char.rollModule.enabled) {
            char.rollModule.enabled = false;
            char.rollModule.angularVelocity.x = 0;
            char.rollModule.angularVelocity.y = 0;
            char.rollModule.angularVelocity.z = 0;
          }
          if (char.rollMovementModule && char.bounceModule) {
            const brakeBounce = Math.max(0, Math.min(1, char.rollMovementModule.brakeBounceProp.get(char.properties)));
            if (Math.abs(char.bounceModule.bounceModProp.get(char.properties) - brakeBounce) > 1e-6) {
              char.bounceModule.bounceModProp.set(brakeBounce, char.properties);
            }
            char.properties?.set("bounceMod", brakeBounce);
          }
        }
      } else if (stance.isRollDisabledByWalkStance) {
        stance.isRollDisabledByWalkStance = false;
        if (char.rollModule) {
          char.rollModule.enabled = true;
        }
      }
    }

    // While FlightModule is active, suppress ground-walk braking
    if (char.hasFlight) {
      return false;
    }

    // While held by telekinesis, allow walking only when touching the ground and relying on ground friction
    if (Boolean(char.telekinesedBy)) {
      const isTouchingGround =
        char.isRestingOnSurface &&
        char.position.z <= (char.supportingSurfaceHeight ?? 0) + 0.05;
      return Boolean(
        isTouchingGround &&
        char.walkingModule &&
        char.walkingModule.enabled &&
        char.hasFriction &&
        char.frictionModule?.enabled &&
        char.dynamicGroundFrictionMod > 0.001
      );
    }

    return Boolean(
      char.walkingModule &&
      char.walkingModule.enabled &&
      (char.isRestingOnSurface ? char.hasFriction : char.walkingModule.walkInAir)
    );
  }

  private static canAffordWalkEnergy(char: Character, rawWalkWatts: number, dt: number): boolean {
    const wm = char.walkingModule;
    const pool = char.energyPool;
    if (!wm || !wm.walkConsumesEnergy || !pool || !pool.enabled || pool.infiniteEnergy) {
      return true;
    }
    if (pool.isExhausted || pool.getCurrentStamina(char.properties) <= 0.0001 || pool.getCurrentEnergy(char.properties) <= 0.0001) {
      return false;
    }
    if (!wm.walkAllowPartialPower) {
      const walkCap = wm.maxWalkPowerProp.get(char.properties);
      if (rawWalkWatts > walkCap || !pool.canSatisfyFullPower(rawWalkWatts, dt, char.properties, "walk")) {
        return false;
      }
    }
    return true;
  }

  private static computeRawWalkWatts(char: Character): number {
    const wm = char.walkingModule;
    if (!wm) return 0;
    const carriedMass = char.carriedMass;
    const baseMass = Math.max(0.2, char.baseMass || 1.2);
    const loadFactor = carriedMass / (baseMass * 6.5);
    const targetSpeed = wm.maxWalkSpeedProp.get(char.properties);
    const v = targetSpeed / (1.0 + loadFactor);
    const totalMass = char.hasMass ? Math.max(0.2, char.mass) : 1.0;
    const resForce = totalMass * 9.81 * 0.28;
    return (resForce * v) / 0.25;
  }

  public static registerDemand(char: Character, movementInput: Vector2D): boolean {
    const canWalk = LocomotionCapability.canWalk(char);
    const inputMag = Math.hypot(movementInput.x, movementInput.y);
    const isMoving = inputMag > 0.05;
    const isActivelySprinting = Boolean(char.walkingModule?.canSprint && char.isSprinting);
    let sprintingNow = isActivelySprinting;

    if (sprintingNow && char.walkingModule?.sprintConsumesEnergy) {
      const ep = char.energyPool;
      if (
        ep &&
        ep.enabled &&
        !ep.infiniteEnergy &&
        (ep.isExhausted || ep.getCurrentStamina(char.properties) <= 0.0001 || ep.getCurrentEnergy(char.properties) <= 0.0001)
      ) {
        sprintingNow = false;
        char.setSprinting(false);
        const Cr = 0.40;
        const totalMass = char.hasMass ? Math.max(0.2, char.mass) : 1.0;
        const targetSpeed = char.walkingModule.maxSprintSpeedProp.get(char.properties);
        const rawSprintWatts = (totalMass * 9.81 * Cr * targetSpeed) / 0.25;
        ep.notifyInsufficientEnergy({
          abilityId: "sprint",
          demandedAmount: rawSprintWatts,
          isBurst: false,
          unit: "W/s",
          registry: char.properties,
        });
      }
    }

    const locomotionConsumesEnergy = sprintingNow
      ? char.walkingModule?.sprintConsumesEnergy
      : char.walkingModule?.walkConsumesEnergy;

    if (canWalk && isMoving && locomotionConsumesEnergy && char.walkingModule && char.energyPool) {
      const carriedMass = char.carriedMass;
      const baseMass = Math.max(0.2, char.baseMass || 1.2);
      const loadFactor = carriedMass / (baseMass * 6.5);
      const targetSpeed = sprintingNow
        ? char.walkingModule.maxSprintSpeedProp.get(char.properties)
        : char.walkingModule.maxWalkSpeedProp.get(char.properties);
      const v = targetSpeed / (1.0 + loadFactor);
      const g = 9.81;
      const Cr = sprintingNow ? 0.40 : 0.28;
      const totalMass = char.hasMass ? Math.max(0.2, char.mass) : 1.0;
      const resForce = totalMass * g * Cr;
      const rawLocomotionWatts = (resForce * v) / 0.25;
      const cap = sprintingNow
        ? char.walkingModule.maxSprintPowerProp.get(char.properties)
        : char.walkingModule.maxWalkPowerProp.get(char.properties);
      const allowPartial = sprintingNow
        ? char.walkingModule.sprintAllowPartialPower
        : char.walkingModule.walkAllowPartialPower;
      let locomotionWatts = rawLocomotionWatts;
      if (locomotionWatts > cap) {
        locomotionWatts = allowPartial ? cap : 0;
      }
      const locomotionId = sprintingNow ? "sprint" : "walk";
      char.energyPool.activeLocomotionId = locomotionId;
      char.energyPool.registerDemand(locomotionId, locomotionWatts, allowPartial);
    }

    return canWalk;
  }

  public static actuate(char: Character, canWalk: boolean, movementInput: Vector2D, dt: number, arena: Arena): void {
    if (canWalk && char.walkingModule) {
      let effectiveInput = movementInput;
      const isMoving = Math.hypot(movementInput.x, movementInput.y) > 0.05;
      if (isMoving && char.walkingModule.walkConsumesEnergy && char.energyPool?.enabled && !char.energyPool.infiniteEnergy) {
        const rawWalkWatts = LocomotionCapability.computeRawWalkWatts(char);
        if (!LocomotionCapability.canAffordWalkEnergy(char, rawWalkWatts, dt)) {
          char.setSprinting(false);
          char.isActivelyWalking = false;
          char.energyPool.notifyInsufficientEnergy({
            abilityId: "walk",
            demandedAmount: rawWalkWatts,
            isBurst: false,
            unit: "W/s",
            registry: char.properties,
          });
          // Pass zeroed input so WalkingModule applies its normal stopping/friction braking instead of moving
          effectiveInput = { x: 0, y: 0 };
        }
      }
      char.walkingModule.update(char, effectiveInput, dt, arena);
    } else {
      char.isActivelyWalking = false;
    }
  }
}
