import type { Character } from "../Character.js";
import type { GameObject, Vector2D } from "../../engine/GameObject.js";
import type { Arena } from "../../engine/Arena.js";

export interface RollTrajectoryPreview {
  startX: number;
  startY: number;
  z: number;
  endX: number;
  endY: number;
  contactX: number;
  contactY: number;
  dirX: number;
  dirY: number;
  distance: number;
  ballRadius: number;
  hitType: "wall" | "object" | "character" | "none";
}

/**
 * RollMovementCapability: Isolated 1-to-1 capability slice for rolling creatures.
 * Exerts directional torque to accelerate, sustains roll momentum when input ceases,
 * registers metabolic energy demand, and handles active physical counter-torque braking.
 */
export class RollMovementCapability {
  public static applyBounceMod(char: Character, targetBounce: number): void {
    if (!char.bounceModule) return;
    const clamped = Math.max(0, Math.min(1, targetBounce));
    if (Math.abs(char.bounceModule.bounceModProp.get(char.properties) - clamped) > 1e-6) {
      char.bounceModule.bounceModProp.set(clamped, char.properties);
    }
    char.properties?.set("bounceMod", clamped);
  }

  private static applyAntiDrift(
    char: Character,
    dirX: number,
    dirY: number,
    antiDrift: number,
    dt: number
  ): boolean {
    if (!(antiDrift > 0.0001 && char.isRestingOnSurface)) return false;
    const perpX = -dirY;
    const perpY = dirX;
    const vPerp = char.velocity.x * perpX + char.velocity.y * perpY;
    const decel = antiDrift * dt;
    const newVPerp = Math.abs(vPerp) <= decel ? 0 : vPerp - Math.sign(vPerp) * decel;
    const dvPerp = newVPerp - vPerp;
    char.velocity.x += perpX * dvPerp;
    char.velocity.y += perpY * dvPerp;
    return true;
  }

  public static canRoll(char: Character): boolean {
    return Boolean(
      char.rollMovementModule &&
      char.rollMovementModule.enabled &&
      char.rollModule &&
      char.rollModule.enabled
    );
  }

  private static isBlockedByTelekinesis(char: Character): boolean {
    if (!Boolean((char as any).telekinesedBy)) return false;
    const isTouchingGround =
      char.isRestingOnSurface ||
      char.position.z <= (char.supportingSurfaceHeight ?? 0) + 0.05;
    const hasGroundFriction = Boolean(
      char.hasFriction &&
      char.frictionModule?.enabled &&
      char.dynamicGroundFrictionMod > 0.001
    );
    return !isTouchingGround || !hasGroundFriction;
  }

  public static hasRollEnergy(char: Character, dt: number = 1 / 60): boolean {
    const mod = char.rollMovementModule;
    const pool = char.energyPool;
    if (!mod || !mod.rollConsumesEnergy || !pool || !pool.enabled || pool.infiniteEnergy) {
      return true;
    }
    if (
      pool.isExhausted ||
      pool.getCurrentStamina(char.properties) <= 0.0001 ||
      pool.getCurrentEnergy(char.properties) <= 0.0001
    ) {
      return false;
    }
    if (!mod.rollAllowPartialPower) {
      const accel = mod.baseAccelerationProp.get(char.properties);
      const maxSpeed = mod.maxRollSpeedProp.get(char.properties);
      const enforceMax = mod.enforceMaxRollSpeed;
      const totalMass = Math.max(0.2, char.mass);
      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      const effSpeed = enforceMax
        ? Math.max(2.0, Math.min(maxSpeed, curSpeed + 2.0))
        : Math.max(2.0, curSpeed + 2.0);
      const rawWatts = (totalMass * accel * effSpeed) / 0.25;
      const cap = mod.maxRollPowerProp.get(char.properties);
      if (rawWatts > cap) {
        return false;
      }
      return pool.canSatisfyFullPower(rawWatts, Math.max(dt, 1 / 60), char.properties, "roll");
    }
    return true;
  }

  public static checkAutoReenterRoll(char: Character, dt: number): void {
    const stance = char.locomotionStanceModule;
    if (!stance || !stance.enabled || !stance.autoWalkWhenOutOfRollEnergy) return;
    if (!RollMovementCapability.hasRollEnergy(char, dt)) return;
    stance.hasAutoWalkedThisDepletion = false;
    if (char.isHeld) {
      stance.awaitMoveReleaseBeforeAutoWalk = false;
    }
    if (
      stance.autoEnteredWalkFromNoEnergy &&
      stance.activeMode === "walk" &&
      stance.supportedModes.includes("roll") &&
      Boolean(char.rollMovementModule && char.rollMovementModule.enabled)
    ) {
      const wasAutoBraking = stance.isAutoBrakingFromRoll;
      char.locomotionMode = "roll";
      if (wasAutoBraking) {
        char.isBraking = false;
      }
    }
  }

  public static updateAutoWalkStance(char: Character, movementInput: Vector2D, dt: number): void {
    const stance = char.locomotionStanceModule;
    if (!stance || !stance.enabled || !stance.autoWalkWhenOutOfRollEnergy) return;
    const isTryingToMove = Math.hypot(movementInput.x, movementInput.y) > 0.05;
    if (RollMovementCapability.hasRollEnergy(char, dt)) {
      stance.awaitMoveReleaseBeforeAutoWalk = isTryingToMove;
      RollMovementCapability.checkAutoReenterRoll(char, dt);
      return;
    }
    if (!isTryingToMove) {
      stance.awaitMoveReleaseBeforeAutoWalk = false;
      return;
    }
    if (stance.awaitMoveReleaseBeforeAutoWalk) {
      return;
    }
    if (
      stance.activeMode === "roll" &&
      !stance.hasAutoWalkedThisDepletion &&
      stance.supportedModes.includes("walk") &&
      Boolean(char.walkingModule && char.walkingModule.enabled) &&
      Boolean(char.rollMovementModule && char.rollMovementModule.enabled) &&
      !char.isBraking
    ) {
      char.enterWalkModeFromNoRollEnergy();
    }
  }

  public static registerDemand(
    char: Character,
    movementInput: Vector2D,
    isBraking: boolean,
    isSprinting: boolean
  ): boolean {
    if (!RollMovementCapability.canRoll(char) || !char.rollMovementModule) return false;
    if (RollMovementCapability.isBlockedByTelekinesis(char)) return false;

    const mod = char.rollMovementModule;
    const inputMag = Math.hypot(movementInput.x, movementInput.y);
    const isMoving = inputMag > 0.05;

    let sprintingNow = isSprinting;
    if (sprintingNow && mod.sprintConsumesEnergy && char.energyPool && char.energyPool.enabled && !char.energyPool.infiniteEnergy) {
      if (
        char.energyPool.isExhausted ||
        char.energyPool.getCurrentStamina(char.properties) <= 0.0001 ||
        char.energyPool.getCurrentEnergy(char.properties) <= 0.0001
      ) {
        sprintingNow = false;
        char.setSprinting(false);
      }
    }

    if (isBraking) {
      // Braking temporarily increases roll resistance and does not require energy
      return true;
    }

    const consumesEnergy = sprintingNow ? mod.sprintConsumesEnergy : mod.rollConsumesEnergy;
    if (isMoving && consumesEnergy && char.energyPool) {
      const targetSpeed = sprintingNow
        ? mod.maxSprintSpeedProp.get(char.properties)
        : mod.maxRollSpeedProp.get(char.properties);
      const accel = sprintingNow
        ? mod.sprintAccelerationProp.get(char.properties)
        : mod.baseAccelerationProp.get(char.properties);
      const enforceMax = sprintingNow
        ? mod.enforceMaxSprintSpeed
        : mod.enforceMaxRollSpeed;

      const totalMass = Math.max(0.2, char.mass);
      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      const effSpeed = enforceMax
        ? Math.max(2.0, Math.min(targetSpeed, curSpeed + 2.0))
        : Math.max(2.0, curSpeed + 2.0);

      // Mechanical driving power: P = (m * a * v) / efficiency (0.25)
      const rawWatts = (totalMass * accel * effSpeed) / 0.25;
      const cap = sprintingNow
        ? mod.maxSprintPowerProp.get(char.properties)
        : mod.maxRollPowerProp.get(char.properties);
      const allowPartial = sprintingNow ? mod.sprintAllowPartialPower : mod.rollAllowPartialPower;

      let watts = rawWatts;
      if (watts > cap) {
        watts = allowPartial ? cap : 0;
      }

      const abilityId = sprintingNow ? "sprint" : "roll";
      char.energyPool.activeLocomotionId = abilityId;
      char.energyPool.registerDemand(abilityId, watts, allowPartial);
    }

    return true;
  }

  public static actuate(
    char: Character,
    movementInput: Vector2D,
    isBraking: boolean,
    isSprinting: boolean,
    dt: number,
    _arena: Arena,
    hasAuthoredFacingAngle: boolean = false
  ): void {
    if (!RollMovementCapability.canRoll(char) || !char.rollMovementModule || !char.rollModule) return;

    char.isActivelyWalking = false;
    if (RollMovementCapability.isBlockedByTelekinesis(char)) {
      return;
    }
    const mod = char.rollMovementModule;
    const roll = char.rollModule;
    const R = Math.max(0.1, char.colliderRadius);

    if (isBraking) {
      mod.isBraking = true;
      mod.isRolling = false;

      // Active braking: temporarily increases roll resistance, lowers bounce, and does not require energy
      const brakeResistance = mod.brakeRollResistanceProp.get(char.properties);
      if (Math.abs(roll.rollResistanceProp.get(char.properties) - brakeResistance) > 1e-6) {
        roll.rollResistanceProp.set(brakeResistance, char.properties);
      }
      char.properties?.set("rollResistance", brakeResistance);
      RollMovementCapability.applyBounceMod(char, mod.brakeBounceProp.get(char.properties));

      const spinDecel = (brakeResistance / R) * dt;
      if (Math.abs(roll.angularVelocity.z) <= spinDecel) {
        roll.angularVelocity.z = 0;
      } else {
        roll.angularVelocity.z -= Math.sign(roll.angularVelocity.z) * spinDecel;
      }
      if (char.locomotionStanceModule?.isAutoBrakingFromRoll && !char.isRestingOnSurface) {
        const horizSpin = Math.hypot(roll.angularVelocity.x, roll.angularVelocity.y);
        if (horizSpin <= spinDecel) {
          roll.angularVelocity.x = 0;
          roll.angularVelocity.y = 0;
        } else {
          const scale = (horizSpin - spinDecel) / horizSpin;
          roll.angularVelocity.x *= scale;
          roll.angularVelocity.y *= scale;
        }
      }

      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      const spinSpeed = Math.hypot(roll.angularVelocity.x, roll.angularVelocity.y, roll.angularVelocity.z);
      if (curSpeed <= 0.01 && spinSpeed <= 0.01) {
        char.velocity.x = 0;
        char.velocity.y = 0;
        roll.angularVelocity.x = 0;
        roll.angularVelocity.y = 0;
        roll.angularVelocity.z = 0;
        return;
      }

      // When resting on ground and nearly stopped, clamp residual drift to prevent endless micro-sliding
      if (char.isRestingOnSurface && curSpeed < 0.05 && spinSpeed < 0.05) {
        char.velocity.x = 0;
        char.velocity.y = 0;
        roll.angularVelocity.x = 0;
        roll.angularVelocity.y = 0;
        roll.angularVelocity.z = 0;
      }

      return;
    }

    mod.isBraking = false;
    // When not braking, restore free roll resistance and rolling bounce
    const freeResistance = mod.freeRollResistanceProp.get(char.properties);
    if (Math.abs(roll.rollResistanceProp.get(char.properties) - freeResistance) > 1e-6) {
      roll.rollResistanceProp.set(freeResistance, char.properties);
    }
    char.properties?.set("rollResistance", freeResistance);
    RollMovementCapability.applyBounceMod(char, mod.rollBounceProp.get(char.properties));
    const inputMag = Math.hypot(movementInput.x, movementInput.y);

    if (inputMag > 0.05) {
      mod.isRolling = true;
      const dirX = movementInput.x / inputMag;
      const dirY = movementInput.y / inputMag;

      const sprintingNow =
        isSprinting &&
        !(
          mod.sprintConsumesEnergy &&
          char.energyPool?.enabled &&
          !char.energyPool.infiniteEnergy &&
          (char.energyPool.isExhausted ||
            char.energyPool.getCurrentStamina(char.properties) <= 0.0001 ||
            char.energyPool.getCurrentEnergy(char.properties) <= 0.0001)
        );
      const accel = sprintingNow
        ? mod.sprintAccelerationProp.get(char.properties)
        : mod.baseAccelerationProp.get(char.properties);
      const maxSpeed = sprintingNow
        ? mod.maxSprintSpeedProp.get(char.properties)
        : mod.maxRollSpeedProp.get(char.properties);
      const enforceMax = sprintingNow
        ? mod.enforceMaxSprintSpeed
        : mod.enforceMaxRollSpeed;

      const consumesEnergy = sprintingNow ? mod.sprintConsumesEnergy : mod.rollConsumesEnergy;
      let powerScale = 1.0;

      const totalMass = Math.max(0.2, char.mass);
      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      const effSpeed = enforceMax
        ? Math.max(2.0, Math.min(maxSpeed, curSpeed + 2.0))
        : Math.max(2.0, curSpeed + 2.0);
      const rawWatts = (totalMass * accel * effSpeed) / 0.25;
      const cap = sprintingNow
        ? mod.maxSprintPowerProp.get(char.properties)
        : mod.maxRollPowerProp.get(char.properties);
      const allowPartial = sprintingNow ? mod.sprintAllowPartialPower : mod.rollAllowPartialPower;

      let requestedWatts = rawWatts;
      if (requestedWatts > cap) {
        requestedWatts = allowPartial ? cap : 0;
      }

      const abilityId = sprintingNow ? "sprint" : "roll";
      if (requestedWatts <= 0.0001) {
        powerScale = 0;
        if (consumesEnergy && char.energyPool && rawWatts > 0.01) {
          char.energyPool.notifyInsufficientEnergy({
            abilityId,
            demandedAmount: rawWatts,
            isBurst: false,
            unit: "W/s",
            registry: char.properties,
          });
        }
      } else if (consumesEnergy && char.energyPool && char.energyPool.enabled) {
        const grantedWatts = char.energyPool.requestPower(
          requestedWatts,
          dt,
          char.properties,
          false,
          abilityId,
          allowPartial
        );
        powerScale = requestedWatts > 0 ? Math.min(1.0, grantedWatts / requestedWatts) : 0;
      } else {
        powerScale = 1.0;
      }

      // Anti-Drift: actively damp lateral velocity/torque perpendicular to intended movement direction (0 energy cost)
      const antiDrift = Math.max(0, mod.antiDriftResistanceProp.get(char.properties));
      RollMovementCapability.applyAntiDrift(char, dirX, dirY, antiDrift, dt);

      if (powerScale > 0.001) {
        const effectiveAccel = accel * powerScale;
        if (enforceMax) {
          // Max speed is enforced: check current velocity projected along input direction
          const preAccelSpeed = Math.hypot(char.velocity.x, char.velocity.y);
          const currentSpeedInDir = char.velocity.x * dirX + char.velocity.y * dirY;
          const allowPartialForCap = sprintingNow ? mod.sprintAllowPartialPower : mod.rollAllowPartialPower;
          const effectiveMaxSpeed = maxSpeed * (allowPartialForCap ? Math.max(0.2, powerScale) : 1.0);
          if (currentSpeedInDir < effectiveMaxSpeed) {
            const addedSpeed = Math.min(effectiveAccel * dt, effectiveMaxSpeed - currentSpeedInDir);
            char.velocity.x += dirX * addedSpeed;
            char.velocity.y += dirY * addedSpeed;
          }
          const maxAllowedSpeed = Math.max(preAccelSpeed, effectiveMaxSpeed);
          const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
          if (curSpeed > maxAllowedSpeed) {
            char.velocity.x = (char.velocity.x / curSpeed) * maxAllowedSpeed;
            char.velocity.y = (char.velocity.y / curSpeed) * maxAllowedSpeed;
          }
        } else {
          // Max speed is NOT enforced (off by default): accelerate freely without speed cap!
          char.velocity.x += dirX * effectiveAccel * dt;
          char.velocity.y += dirY * effectiveAccel * dt;
        }
      }

      // Couple linear velocity to roll angular velocity
      roll.angularVelocity.y = char.velocity.x / R;
      roll.angularVelocity.x = -char.velocity.y / R;

      // Update facing angle toward movement only when facing isn't authored by control schema or locked by aiming/firing
      const isAimingOrFiring = Boolean(
        (char as any).isFiringWeapon ||
        char.isLaserAiming ||
        char.isLaserFiring ||
        char.isAimingTrajectory ||
        char.isChargingThrow ||
        char.isHoldingThrowRelease ||
        char.isTriggerPullThrowing ||
        char.isVomitAiming ||
        char.isChargingShove ||
        char.isSteeringCursor ||
        char.telekineticTarget
      );
      if (!hasAuthoredFacingAngle && !isAimingOrFiring) {
        char.facingAngle = Math.atan2(dirY, dirX);
      }
    } else {
      mod.isRolling = false;
      // No acceleration input and not braking: apply anti-drift if actively steering a roll direction
      let appliedAntiDrift = false;
      if (char.rollSteerDirection) {
        const steerMag = Math.hypot(char.rollSteerDirection.x, char.rollSteerDirection.y);
        if (steerMag > 0.05) {
          const antiDrift = Math.max(0, mod.antiDriftResistanceProp.get(char.properties));
          appliedAntiDrift = RollMovementCapability.applyAntiDrift(
            char,
            char.rollSteerDirection.x / steerMag,
            char.rollSteerDirection.y / steerMag,
            antiDrift,
            dt
          );
        }
      }
      // Creature continues rolling freely!
      // Angular velocity matches linear velocity
      const curSpeed = Math.hypot(char.velocity.x, char.velocity.y);
      if (curSpeed > 0.01) {
        roll.angularVelocity.y = char.velocity.x / R;
        roll.angularVelocity.x = -char.velocity.y / R;
      } else if (appliedAntiDrift) {
        roll.angularVelocity.x = 0;
        roll.angularVelocity.y = 0;
      }
    }
  }

  /**
   * Computes a straight swept-circle roll trajectory along the ball's live velocity
   * (falling back to rollSteerDirection when nearly stationary), stopping at the first
   * arena boundary, wall face/corner, object, or character.
   */
  public static computeRollTrajectoryPreview(
    char: Character,
    arena: Arena,
    entities: GameObject[]
  ): RollTrajectoryPreview | null {
    let dirX = 0;
    let dirY = 0;
    const stickMag = char.rollStickDirection
      ? Math.hypot(char.rollStickDirection.x, char.rollStickDirection.y)
      : 0;
    const steerMag = char.rollSteerDirection
      ? Math.hypot(char.rollSteerDirection.x, char.rollSteerDirection.y)
      : 0;
    const speed = Math.hypot(char.velocity.x, char.velocity.y);
    if (stickMag > 0.05 && char.rollStickDirection) {
      dirX = char.rollStickDirection.x / stickMag;
      dirY = char.rollStickDirection.y / stickMag;
    } else if (steerMag > 0.05 && char.rollSteerDirection) {
      dirX = char.rollSteerDirection.x / steerMag;
      dirY = char.rollSteerDirection.y / steerMag;
    } else if (speed > 0.15) {
      dirX = char.velocity.x / speed;
      dirY = char.velocity.y / speed;
    } else {
      return null;
    }

    const R = char.hasCollider ? char.colliderRadius : (char.colliderModule?.radius ?? 0.44);
    const ox = char.position.x;
    const oy = char.position.y;
    const oz = char.position.z ?? 0;
    const eps = 1e-3;

    let bestDist = Infinity;
    let hitType: RollTrajectoryPreview["hitType"] = "none";
    let contactX = ox;
    let contactY = oy;

    // 1. Arena outer boundaries [R, width - R] x [R, height - R]
    const minX = R;
    const maxX = Math.max(R, arena.width - R);
    const minY = R;
    const maxY = Math.max(R, arena.height - R);
    if (dirX > 1e-6) {
      const t = (maxX - ox) / dirX;
      if (t >= 0 && t < bestDist) {
        bestDist = t;
        hitType = "wall";
        contactX = arena.width;
        contactY = oy + t * dirY;
      }
    } else if (dirX < -1e-6) {
      const t = (minX - ox) / dirX;
      if (t >= 0 && t < bestDist) {
        bestDist = t;
        hitType = "wall";
        contactX = 0;
        contactY = oy + t * dirY;
      }
    }
    if (dirY > 1e-6) {
      const t = (maxY - oy) / dirY;
      if (t >= 0 && t < bestDist) {
        bestDist = t;
        hitType = "wall";
        contactX = ox + t * dirX;
        contactY = arena.height;
      }
    } else if (dirY < -1e-6) {
      const t = (minY - oy) / dirY;
      if (t >= 0 && t < bestDist) {
        bestDist = t;
        hitType = "wall";
        contactX = ox + t * dirX;
        contactY = 0;
      }
    }

    // 2. Arena walls (exact swept circle vs AABB with Voronoi corner checks)
    const rWall = Math.max(0, R - eps);
    for (const wall of arena.walls) {
      if (oz >= wall.wallHeight - 0.02) continue;
      const x0 = wall.x;
      const x1 = wall.x + wall.width;
      const y0 = wall.y;
      const y1 = wall.y + wall.height;

      const ex0 = x0 - rWall;
      const ex1 = x1 + rWall;
      const ey0 = y0 - rWall;
      const ey1 = y1 + rWall;

      let tNear = -Infinity;
      let tFar = Infinity;
      if (Math.abs(dirX) > 1e-6) {
        let t1 = (ex0 - ox) / dirX;
        let t2 = (ex1 - ox) / dirX;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tNear = Math.max(tNear, t1);
        tFar = Math.min(tFar, t2);
      } else if (ox < ex0 || ox > ex1) {
        continue;
      }

      if (Math.abs(dirY) > 1e-6) {
        let t1 = (ey0 - oy) / dirY;
        let t2 = (ey1 - oy) / dirY;
        if (t1 > t2) {
          const tmp = t1;
          t1 = t2;
          t2 = tmp;
        }
        tNear = Math.max(tNear, t1);
        tFar = Math.min(tFar, t2);
      } else if (oy < ey0 || oy > ey1) {
        continue;
      }

      if (tNear > tFar || tFar < 0) continue;

      let tHit: number | null = null;
      let hitCx = ox;
      let hitCy = oy;

      if (tNear <= 0) {
        // Already touching or slightly inside expanded AABB: only block if moving into the wall
        const closestX = Math.max(x0, Math.min(x1, ox));
        const closestY = Math.max(y0, Math.min(y1, oy));
        const intoDot = (closestX - ox) * dirX + (closestY - oy) * dirY;
        if (intoDot > 1e-3) {
          tHit = 0;
          hitCx = closestX;
          hitCy = closestY;
        }
      } else {
        const hx = ox + tNear * dirX;
        const hy = oy + tNear * dirY;
        const onHorizFace = hx >= x0 && hx <= x1;
        const onVertFace = hy >= y0 && hy <= y1;
        if (onHorizFace || onVertFace) {
          tHit = tNear;
          hitCx = Math.max(x0, Math.min(x1, hx));
          hitCy = Math.max(y0, Math.min(y1, hy));
        } else {
          // Corner Voronoi region: swept circle vs corner circle of radius rWall
          const cornerX = hx < x0 ? x0 : x1;
          const cornerY = hy < y0 ? y0 : y1;
          const fx = ox - cornerX;
          const fy = oy - cornerY;
          const b = fx * dirX + fy * dirY;
          if (b < 0) {
            const c = fx * fx + fy * fy - rWall * rWall;
            const disc = b * b - c;
            if (c <= 0) {
              tHit = 0;
              hitCx = cornerX;
              hitCy = cornerY;
            } else if (disc >= 0) {
              const tCorner = -b - Math.sqrt(disc);
              if (tCorner >= 0) {
                tHit = tCorner;
                hitCx = cornerX;
                hitCy = cornerY;
              }
            }
          }
        }
      }

      if (tHit !== null && tHit < bestDist) {
        bestDist = tHit;
        hitType = "wall";
        contactX = hitCx;
        contactY = hitCy;
      }
    }

    // 3. Dynamic entities (objects and characters) on matching elevation layer
    for (const ent of entities) {
      if (ent === char || ent.isHeld || (ent as any).isDying || (ent as any).isAwaitingCharacterSelect) {
        continue;
      }
      if (!ent.hasCollider && !ent.colliderModule) continue;

      const entR = ent.hasCollider ? ent.colliderRadius : (ent.colliderModule?.radius ?? 0.35);
      const entZ = ent.position.z ?? 0;
      if (Math.abs(entZ - oz) > Math.max(0.85, (R + entR) * 1.2)) continue;

      const sumR = R + entR;
      const fx = ox - ent.position.x;
      const fy = oy - ent.position.y;
      const b = fx * dirX + fy * dirY;
      if (b >= -1e-4) continue;

      const c = fx * fx + fy * fy - sumR * sumR;
      let tHit: number | null = null;
      if (c <= 0) {
        tHit = 0;
      } else {
        const disc = b * b - c;
        if (disc >= 0) {
          tHit = -b - Math.sqrt(disc);
        }
      }

      if (tHit !== null && tHit >= 0 && tHit < bestDist) {
        bestDist = tHit;
        hitType = ent.isCharacter ? "character" : "object";
        const endX = ox + tHit * dirX;
        const endY = oy + tHit * dirY;
        const ratio = sumR > 1e-6 ? R / sumR : 0.5;
        contactX = endX + (ent.position.x - endX) * ratio;
        contactY = endY + (ent.position.y - endY) * ratio;
      }
    }

    if (!Number.isFinite(bestDist) || (bestDist < 0.02 && hitType === "none")) {
      return null;
    }

    const endX = ox + bestDist * dirX;
    const endY = oy + bestDist * dirY;
    return {
      startX: ox,
      startY: oy,
      z: oz,
      endX,
      endY,
      contactX,
      contactY,
      dirX,
      dirY,
      distance: bestDist,
      ballRadius: R,
      hitType,
    };
  }
}
