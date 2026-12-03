import { Arena } from "./Arena.js";
import { GameObject } from "./GameObject.js";

/**
 * Handles vertical physics (gravity integration, surface impact bounce,
 * roll angular velocity coupling) and ground friction deceleration.
 */
export class MotionIntegrator {
  /**
   * Integrates vertical velocity and position under gravity, resolving surface contact and bounces.
   */
  public static integrateVerticalMotion(
    entity: GameObject,
    surfaceHeight: number,
    dt: number,
    arena: Arena
  ): void {
    if (entity.hasGravity && entity.hasVerticalVelocity) {
      if (entity.position.z > surfaceHeight || entity.verticalVelocity !== 0) {
        entity.verticalVelocity -= arena.gravity * dt;
        entity.position.z += entity.verticalVelocity * dt;

        // Surface impact (hitting floor or top of wall from above)
        if (entity.position.z <= surfaceHeight) {
          entity.position.z = surfaceHeight;
          if (entity.isDismountFreefall && (surfaceHeight === 0 || entity.position.z <= 0.05)) {
            entity.isDismountFreefall = false;
            if ((entity as any).climbingModule) {
              (entity as any).climbingModule.isDismountFreefall = false;
            }
          }
          if (entity.rollModule) {
            entity.rollModule.lastContactRadius = 0;
          }
          const impactVz = Math.abs(entity.verticalVelocity);
          const fullSpeed = Math.hypot(entity.velocity.x, entity.velocity.y, impactVz);
          // Contextual collision damage: Involuntary crashes (thrown bodies in flight or under knockback)
          // always take full damage when striking with meaningful speed (> 2.5 u/s, and for characters a non-trivial
          // downward impact > 1.0 u/s so low-speed horizontal grazing of a floor/wall top does not count as a crash).
          // Intentional jumps and falls scale by selfImpactWeight (default 0.0 arcade immunity).
          const isThreat = Boolean(
            (entity.isUnderKnockback || entity.isInFlight) &&
            !(entity as any).grappledBy &&
            (!entity.isCharacter || (impactVz > 1.0 && fullSpeed > 2.5))
          );
          const kSelf = isThreat
            ? 1.0
            : (entity.damageSolverModule ? Math.max(0, Math.min(1.0, entity.damageSolverModule.getSelfImpactWeight(entity.properties))) : 0.0);
          const impactSpeed = isThreat ? fullSpeed : impactVz;
          const effectiveSpeed = impactSpeed * kSelf;

          if (effectiveSpeed > 0.01) {
            const bMod = entity.hasBounce && entity.bounceMod !== null ? entity.bounceMod : (entity.isCharacter ? 0.2 : 0);
            const absFrac = Math.max(0, 1.0 - Math.min(1.0, bMod * bMod));
            const shock = effectiveSpeed * 60 * absFrac;
            if (shock > 0.01) {
              entity.dispatchImpact({
                absorbedShock: shock,
                impactSpeed: effectiveSpeed,
                otherEntity: null,
                normalX: 0,
                normalY: 0,
              });
            }
          }
          const landingHorizSpeed = Math.hypot(entity.velocity.x, entity.velocity.y);
          if ((entity.isInFlight || entity.originalThrower) && landingHorizSpeed < 0.25) {
            entity.isInFlight = false;
            entity.originalThrower = null;
          }
          const bounceThreshold = Math.max(0.25, 1.25 * arena.gravity * dt);
          if (
            (!entity.isCharacter || (entity as any).rollMovementModule) &&
            entity.hasVerticalBounce &&
            entity.bounceMod !== null &&
            entity.bounceMod > 0 &&
            Math.abs(entity.verticalVelocity) > bounceThreshold
          ) {
            const impactVz = Math.abs(entity.verticalVelocity);
            entity.verticalVelocity = -entity.verticalVelocity * entity.bounceMod;

            // Vertical bounce couples into rolling dynamics only if surface friction is present
            if (entity.hasFriction && entity.rollModule && entity.rollModule.enabled) {
              const roll = entity.rollModule;
              const R = entity.colliderRadius > 0 ? entity.colliderRadius : 0.3;
              const beta = 0.4;
              const e = entity.bounceMod;
              const normalImpulse = (1 + e) * entity.mass * impactVz;

              const muBounce = arena.frictionCoeff * entity.dynamicGroundFrictionMod * 0.05;
              const vSlipX = entity.velocity.x - roll.angularVelocity.y * R;
              const vSlipY = entity.velocity.y + roll.angularVelocity.x * R;
              const slipSpeed = Math.hypot(vSlipX, vSlipY);

              if (slipSpeed > 0.001 && muBounce > 0) {
                const maxFricImpulse = muBounce * normalImpulse;
                const stickImpulse = (slipSpeed * entity.mass) / (1 + 1 / beta);
                const actualImpulse = Math.min(stickImpulse, maxFricImpulse);

                const impX = (vSlipX / slipSpeed) * actualImpulse;
                const impY = (vSlipY / slipSpeed) * actualImpulse;

                entity.velocity.x -= impX / entity.mass;
                entity.velocity.y -= impY / entity.mass;

                roll.angularVelocity.y += impX / (beta * entity.mass * R);
                roll.angularVelocity.x -= impY / (beta * entity.mass * R);
              }

              const spinDamp = Math.max(0.65, 1.0 - (1 - e) * 0.35);
              roll.angularVelocity.x *= spinDamp;
              roll.angularVelocity.y *= spinDamp;
              roll.angularVelocity.z *= spinDamp;
            }
          } else {
            // No bounce: dead stick impact
            entity.verticalVelocity = 0;
          }
        }
      }
    } else {
      // Zero gravity: maintains elevation unless vertical velocity is present
      if (entity.hasVerticalVelocity && entity.verticalVelocity !== 0) {
        entity.position.z += entity.verticalVelocity * dt;
        if (entity.position.z <= surfaceHeight) {
          entity.position.z = surfaceHeight;
          if (entity.isDismountFreefall && (surfaceHeight === 0 || entity.position.z <= 0.05)) {
            entity.isDismountFreefall = false;
            if ((entity as any).climbingModule) {
              (entity as any).climbingModule.isDismountFreefall = false;
            }
          }
          const landingHorizSpeed2 = Math.hypot(entity.velocity.x, entity.velocity.y);
          if (entity.isInFlight && landingHorizSpeed2 < 0.25) {
            entity.isInFlight = false;
          }
          const bounceThreshold = Math.max(0.25, 1.25 * arena.gravity * dt);
          if (
            entity.hasVerticalBounce &&
            entity.bounceMod !== null &&
            entity.bounceMod > 0 &&
            Math.abs(entity.verticalVelocity) > bounceThreshold
          ) {
            entity.verticalVelocity = -entity.verticalVelocity * entity.bounceMod;
          } else {
            entity.verticalVelocity = 0;
          }
        }
      }
    }
  }

  /**
   * Applies ground friction, roll resistance, and rolling angular coupling to an entity resting on a surface.
   */
  public static integrateGroundFrictionAndRoll(
    entity: GameObject,
    surfaceHeight: number,
    dt: number,
    arena: Arena
  ): void {
    const restVzThreshold = Math.max(0.05, 1.1 * arena.gravity * dt);
    const isResting =
      Math.abs(entity.position.z - surfaceHeight) <= 0.02 &&
      Math.abs(entity.verticalVelocity) <= restVzThreshold;

    if (isResting && entity.hasFriction) {
      const horizSpeed = Math.hypot(entity.velocity.x, entity.velocity.y);
      if (horizSpeed < 1.5) {
        entity.isInFlight = false;
        entity.lastThrower = null;
        entity.originalThrower = null;
      }
      const isActivelyWalking =
        entity.isCharacter &&
        (entity as any).locomotionMode === "walk" &&
        (entity as any).walkingModule?.enabled &&
        (entity as any).isActivelyWalking;

      if (!isActivelyWalking) {
        if (entity.rollModule && entity.rollModule.enabled) {
          const roll = entity.rollModule;
          const R = entity.colliderRadius > 0 ? entity.colliderRadius : 0.3;
          const muG = arena.frictionCoeff * entity.dynamicGroundFrictionMod;
          const beta = 0.4;

          const vSlipX = entity.velocity.x - roll.angularVelocity.y * R;
          const vSlipY = entity.velocity.y + roll.angularVelocity.x * R;
          const slipSpeed = Math.hypot(vSlipX, vSlipY);

          if (muG > 0 && slipSpeed > 0.001) {
            const maxSlipDelta = muG * (1 + 1 / beta) * dt;
            if (slipSpeed <= maxSlipDelta) {
              const totalMomX = entity.velocity.x + beta * roll.angularVelocity.y * R;
              const totalMomY = entity.velocity.y - beta * roll.angularVelocity.x * R;
              const rollVx = totalMomX / (1 + beta);
              const rollVy = totalMomY / (1 + beta);
              entity.velocity.x = rollVx;
              entity.velocity.y = rollVy;
              roll.angularVelocity.y = rollVx / R;
              roll.angularVelocity.x = -rollVy / R;
            } else {
              const fx = (vSlipX / slipSpeed) * muG * dt;
              const fy = (vSlipY / slipSpeed) * muG * dt;
              entity.velocity.x -= fx;
              entity.velocity.y -= fy;
              roll.angularVelocity.y += fx / (beta * R);
              roll.angularVelocity.x -= fy / (beta * R);
            }
          }

          // Roll Resistance
          const speed = Math.hypot(entity.velocity.x, entity.velocity.y);
          const rollResistance = roll.rollResistanceProp.get(entity.properties);
          if (speed > 0) {
            if (rollResistance > 0) {
              const decel = rollResistance * dt;
              const newSpeed = Math.max(0, speed - decel);
              if (newSpeed < 0.005) {
                entity.velocity.x = 0;
                entity.velocity.y = 0;
                roll.angularVelocity.x = 0;
                roll.angularVelocity.y = 0;
              } else {
                const ratio = newSpeed / speed;
                entity.velocity.x *= ratio;
                entity.velocity.y *= ratio;
                roll.angularVelocity.x *= ratio;
                roll.angularVelocity.y *= ratio;
              }
            }
          } else {
            const spinSpeed = Math.hypot(roll.angularVelocity.x, roll.angularVelocity.y);
            if (spinSpeed > 0 && muG > 0) {
              const spinDecel = (muG / (beta * R)) * dt;
              const newSpin = Math.max(0, spinSpeed - spinDecel);
              const ratio = spinSpeed > 0 ? newSpin / spinSpeed : 0;
              roll.angularVelocity.x *= ratio;
              roll.angularVelocity.y *= ratio;
            }
          }

          if (Math.abs(roll.angularVelocity.z) > 0.001) {
            if (rollResistance > 0) {
              const zDecel = (rollResistance / (beta * R)) * dt;
              const signZ = Math.sign(roll.angularVelocity.z);
              const magZ = Math.abs(roll.angularVelocity.z);
              roll.angularVelocity.z = magZ <= zDecel ? 0 : signZ * (magZ - zDecel);
            }
          }

          // Bumpy Roll Feature: irregular surface facets kick upward into mini airborne hops
          if (roll.bumpyRollEnabled && dt > 0) {
            const currentR = roll.getContactRadius(R, entity.properties);
            if (roll.lastContactRadius <= 0) {
              roll.lastContactRadius = currentR;
            }
            const deltaR = currentR - roll.lastContactRadius;
            roll.lastContactRadius = currentR;

            const vzBump = deltaR / dt;
            const currentSpeed = Math.hypot(entity.velocity.x, entity.velocity.y);

            // Natural kinematic liftoff when upward facet slope kicks center of mass
            if (vzBump > 0.08 && currentSpeed > 0.1) {
              const mass = entity.mass > 0 ? entity.mass : 1.0;
              const curKinetic = 0.5 * mass * (currentSpeed * currentSpeed);
              // Max upward kinetic energy is bounded by total horizontal kinetic energy
              const vzLift = Math.min(vzBump, currentSpeed);
              const liftEnergy = 0.5 * mass * (vzLift * vzLift);

              entity.verticalVelocity = Math.max(entity.verticalVelocity, vzLift);

              // Natural rolling resistance from collision impact: kinetic energy conversion
              const newKinetic = Math.max(0, curKinetic - liftEnergy);
              const speedRatio = curKinetic > 0.0001 ? Math.sqrt(newKinetic / curKinetic) : 0;

              entity.velocity.x *= speedRatio;
              entity.velocity.y *= speedRatio;
              roll.angularVelocity.x *= speedRatio;
              roll.angularVelocity.y *= speedRatio;
            }
          }

          roll.updateVisualPhase(dt);
        } else {
          // Standard sliding ground friction
          const speed = Math.hypot(entity.velocity.x, entity.velocity.y);
          if (speed > 0) {
            const staticThreshold = arena.staticFrictionThreshold * entity.staticGroundFrictionMod;
            if (speed < staticThreshold) {
              entity.velocity.x = 0;
              entity.velocity.y = 0;
            } else {
              const frictionForce = arena.frictionCoeff * entity.dynamicGroundFrictionMod * dt;
              const newSpeed = Math.max(0, speed - frictionForce);
              const ratio = newSpeed / speed;
              entity.velocity.x *= ratio;
              entity.velocity.y *= ratio;
            }
          }
        }
      }
    } else {
      // Frictionless or airborne or no mass: spin is NOT affected by ground!
      if (entity.rollModule && entity.rollModule.enabled) {
        entity.rollModule.updateVisualPhase(dt);
      }
    }
  }
}
