import type { Character, AnticipatedModifier } from "../Character.js";
import type { Vector2D } from "../../engine/GameObject.js";
import type { Arena } from "../../engine/Arena.js";

export interface SelfThrowPlan {
  canExecute: boolean;
  isCancelZone?: boolean;
  reason?: "DISABLED" | "UNANCHORED" | "COOLDOWN" | "MIN_ENERGY" | "EXHAUSTED" | "LOW_ENERGY" | "HELD" | "CANCEL_ZONE";
  dirX: number;
  dirY: number;
  magnitude: number;
  vx: number;
  vy: number;
  vz: number;
  horizontalSpeed: number;
  upwardSpeed: number;
  demandedJoules: number;
  effectiveJoules: number;
  speedScale: number;
  isAnchored: boolean;
}

export interface SelfThrowResult {
  originX: number;
  originY: number;
  originZ: number;
  dirX: number;
  dirY: number;
  magnitude: number;
  vx: number;
  vy: number;
  vz: number;
  horizontalSpeed: number;
  upwardSpeed: number;
  energySpentJoules: number;
}

export interface SelfThrowPreview {
  plan: SelfThrowPlan;
  points: { x: number; y: number; z: number }[];
  endX: number;
  endY: number;
  endZ: number;
  hitWall: boolean;
  hitSurface: boolean;
}

export interface FlightKinematicsPlan {
  /** Desired active 3D acceleration vector created by pushing against the ground anchor (u/s^2) */
  axCreate: number;
  ayCreate: number;
  /** Tier 1 anti-gravity / anti-fall / sink-cap vertical acceleration (u/s^2) */
  hoverAz: number;
  /** Tier 2 voluntary extra upward climb acceleration (u/s^2) */
  extraAz: number;
  /** Uncapped horizontal, Tier 1 hover, and Tier 2 extra vertical metabolic power demand (Watts) */
  horizWatts: number;
  hoverWatts: number;
  extraVertWatts: number;
  /** Uncapped total metabolic watts required for full 3D thrust vector */
  rawDemandedWatts: number;
  /** Capped metabolic watts to request from EnergyPool */
  requestedWatts: number;
  /** Whether the character is currently airborne or actively lifting off */
  isFlyingActive: boolean;
}

/**
 * Isolated 1-to-1 capability slice for Telekinetic & Aerodynamic Flight (`FlightModule`).
 *
 * Implements the unified paid Newton's 3rd Law momentum-exchange model:
 * - Pushing off the ground (within `groundAnchorRange`) generates equal-and-opposite thrust on the
 *   character to sustain hover, climb, brake incoming recoil/knockback, and accelerate horizontally.
 * - Requires continuous metabolic power `P = (0.5 * g * ||F||) / efficiency`, strictly bounded by
 *   `maxPower`, stamina, and caloric energy reserve (vertical lift prioritized over horizontal thrust).
 */
export class FlightCapability {
  public static isBelowMinEnergy(char: Character): boolean {
    const mod = char.flightModule;
    if (!mod || !mod.consumesEnergy || !char.energyPool || !char.energyPool.enabled || char.energyPool.infiniteEnergy) {
      return false;
    }
    const reg = char.properties;
    const minE = mod.getMinEnergy(reg);
    if (minE <= 0) return false;
    return char.energyPool.getCurrentEnergy(reg) <= minE;
  }

  public static canFly(char: Character): boolean {
    if (Boolean((char as any).telekinesedBy)) {
      return false;
    }
    if (FlightCapability.isBelowMinEnergy(char)) {
      return false;
    }
    return Boolean(char.flightModule && char.flightModule.enabled && char.hasVerticalPosition);
  }

  public static getHighestSurfaceBelow(
    char: Character,
    arena: Arena,
    referenceZ: number
  ): number {
    let highest = 0;
    const radius = char.hasCollider ? char.colliderRadius : (char.colliderModule?.radius ?? 0.35);
    const zTolerance = referenceZ + 0.25;

    if (char.standingWall && char.standingWall.wallHeight <= zTolerance) {
      highest = Math.max(highest, char.standingWall.wallHeight);
    }
    const supHeight = char.supportingSurfaceHeight ?? 0;
    if (supHeight <= zTolerance) {
      highest = Math.max(highest, supHeight);
    }

    for (const wall of arena.walls) {
      if (wall.wallHeight > highest && wall.wallHeight <= zTolerance) {
        if (arena.testWallOverlap(char.position.x, char.position.y, radius, wall)) {
          highest = wall.wallHeight;
        }
      }
    }

    return Math.max(0, highest);
  }

  /**
   * Computes the vertical intent [-1, +1] for flight:
   * +1 = ascend (holding jump/climb input)
   * -1 = descend (holding crouch/descend input or braking in air)
   *  0 = hold altitude (hover)
   */
  public static getVerticalIntent(_char: Character, isAscendInput: boolean, isDescendInput: boolean = false): number {
    if (isAscendInput && !isDescendInput) return 1.0;
    if (isDescendInput && !isAscendInput) return -1.0;
    return 0.0;
  }

  /**
   * Computes the paid flight thrust plan without mutating velocity yet,
   * so `registerDemand` and `actuate` share identical math.
   */
  public static computePlan(
    char: Character,
    movementInput: Vector2D,
    verticalIntent: number,
    dt: number,
    arena: Arena
  ): FlightKinematicsPlan | null {
    if (!FlightCapability.canFly(char) || !char.flightModule) return null;

    const mod = char.flightModule;
    const reg = char.properties;
    const safeDt = Math.max(dt, 1 / 120);
    const g = arena.gravity || 30.0;

    const isFixedSurfaceMode = char.flightAltitudeMode === "fixedSurfaceOffset";
    const rawMeanZ = Math.max(0, char.position.z - mod.appliedWaveOffsetZ);
    const surfaceHeight = isFixedSurfaceMode
      ? FlightCapability.getHighestSurfaceBelow(char, arena, rawMeanZ)
      : Math.max(
        0,
        char.supportingSurfaceHeight ?? 0,
        char.standingWall ? arena.wallHeight : 0
      );
    const meanZ = Math.max(surfaceHeight, rawMeanZ);
    const heightAboveSurface = Math.max(0, meanZ - surfaceHeight);
    const isAirborne = heightAboveSurface > 0.02 || Math.max(0, char.position.z - surfaceHeight) > 0.02;
    const anchorRange = mod.getGroundAnchorRange(reg);
    const isAnchored = heightAboveSurface <= anchorRange + 0.05;

    const rawInputMag = Math.hypot(movementInput.x, movementInput.y);
    const inputMag = Math.min(1.0, rawInputMag);
    const hasHorizInput = inputMag > 0.05;
    const ux = hasHorizInput ? movementInput.x / rawInputMag : 0;
    const uy = hasHorizInput ? movementInput.y / rawInputMag : 0;

    const maxHorizSpeed = mod.getMaxHorizontalSpeed(reg);
    const maxAscentSpeed = mod.getMaxAscentSpeed(reg);
    const maxSinkSpeed = Math.max(0.1, mod.getMaxSinkSpeed(reg));
    const maxAlt = mod.getMaxFlightAltitude(reg);
    const effectiveMaxAlt = Math.min(maxAlt, surfaceHeight + anchorRange);

    const vWantMag = hasHorizInput ? inputMag * maxHorizSpeed : 0;

    const totalMass = Math.max(0.2, char.hasMass ? char.mass : 1.2) + (char.carriedMass || 0);
    const efficiency = Math.max(0.01, char.energyPool ? char.energyPool.getMuscleEfficiency(reg) : 0.25);
    const cap = mod.getMaxPower(reg);
    const forcePowerFactor = 0.5 * g;
    const aMaxAtCap = cap > 0 ? (cap * efficiency) / (forcePowerFactor * totalMass) : 60.0;

    const coastHeight = Math.max(0.1, Number.isFinite(char.flightCoastHeight) ? char.flightCoastHeight : 1.5);
    const hoverTargetZ = isFixedSurfaceMode
      ? Math.min(effectiveMaxAlt, surfaceHeight + coastHeight)
      : surfaceHeight + 0.2;

    // Current actual velocities before flight actuation (strip previous tick's Z-wave bias so demand stays steady)
    const vx0 = char.velocity.x;
    const vy0 = char.velocity.y;
    const vz0 = char.verticalVelocity - mod.appliedWaveVz;

    // Self-throw ballistic phase: stay ballistic (no mid-air horizontal air-braking) until
    // descending back right near hover elevation (or grounded), so momentum carries all the way
    // through the arc until the character actually reaches hover height.
    if (mod.isDashBallistic) {
      const nearHoverCatch = isFixedSurfaceMode ? (meanZ <= hoverTargetZ + 0.35) : true;
      if ((vz0 <= 0.25 && isAnchored && nearHoverCatch) || (!isAirborne && vz0 <= 0.25)) {
        mod.isDashBallistic = false;
      }
    }
    const suppressDashHorizBrake = mod.isDashBallistic;

    // Determine desired vertical velocity vzWant using wave-stripped meanZ so oscillation never changes power cost
    let vzWant = 0;
    if (isFixedSurfaceMode) {
      const targetZ = hoverTargetZ;
      const errZ = targetZ - meanZ;
      if (Math.abs(errZ) <= 0.015) {
        vzWant = 0;
      } else if (errZ > 0) {
        const vStopUp = Math.sqrt(2 * g * 0.65 * errZ);
        vzWant = Math.min(maxAscentSpeed, errZ * 7.0, vStopUp);
      } else if (mod.isDashBallistic) {
        // During a self-throw ballistic descent, do not artificially cap sink speed high in the air;
        // let gravity carry the arc and only apply upward catch thrust at the last possible braking curve into hover elevation.
        const maxCatchDecel = Math.max(12.0, (aMaxAtCap - g) * 0.92);
        const vStopDown = Math.sqrt(2 * maxCatchDecel * Math.abs(errZ));
        vzWant = -vStopDown;
      } else {
        const brakeDecel = Math.max(8.0, Math.min(30.0, aMaxAtCap - g));
        const vStopDown = Math.sqrt(2 * brakeDecel * 0.65 * Math.abs(errZ));
        vzWant = -Math.min(maxSinkSpeed, Math.abs(errZ) * 7.0, vStopDown);
      }
    } else if (verticalIntent > 0.05) {
      vzWant = verticalIntent * maxAscentSpeed;
      if (meanZ >= effectiveMaxAlt) {
        vzWant = 0;
      } else if (meanZ + vzWant * 0.25 > effectiveMaxAlt) {
        vzWant = Math.max(0, (effectiveMaxAlt - meanZ) / 0.25);
      }
    } else if (verticalIntent < -0.05) {
      vzWant = verticalIntent * maxSinkSpeed; // Negative (controlled descent)
    } else {
      // Hold altitude (hover at vz = 0), or gently lift into a 0.2u hover skim when moving horizontally on ground
      if (!isAirborne && hasHorizInput && heightAboveSurface < 0.2) {
        vzWant = Math.min(maxAscentSpeed, 1.5);
      } else {
        vzWant = 0;
      }
    }

    let axCreate = 0;
    let ayCreate = 0;
    let hoverAz = 0;
    let extraAz = 0;

    const isActivelyDescending = verticalIntent < -0.05;
    const isFlyingActive = isAnchored && (isAirborne || vzWant > 0.01 || hasHorizInput);

    // Ground-anchored thrust (horizontal & vertical lift) only works while within groundAnchorRange of a surface.
    if (isAnchored) {
      const vxWant = hasHorizInput ? ux * vWantMag : 0;
      const vyWant = hasHorizInput ? uy * vWantMag : 0;
      if (!suppressDashHorizBrake && (isAirborne || hasHorizInput || vzWant > 0.01)) {
        const dvx = vxWant - vx0;
        const dvy = vyWant - vy0;
        const dvMag = Math.hypot(dvx, dvy);
        if (dvMag > 0.001) {
          const maxHorizA = Math.max(36.0, aMaxAtCap);
          const rawAH = dvMag / safeDt;
          const clampedAH = Math.min(maxHorizA, rawAH);
          axCreate = (dvx / dvMag) * clampedAH;
          ayCreate = (dvy / dvMag) * clampedAH;
        }
      }

      if (isAirborne || vzWant > 0.01) {
        if (isFixedSurfaceMode) {
          if (vzWant < -0.01) {
            if (vz0 > vzWant) {
              // Descend smoothly via gravity until reaching desired sink speed toward surface offset
              hoverAz = 0;
              extraAz = 0;
            } else {
              hoverAz = g + Math.max(0, (vzWant - vz0) / safeDt);
              extraAz = 0;
            }
          } else if (vzWant > 0.01) {
            const antiFallAz = g + Math.max(0, -vz0 / safeDt);
            const desiredTotalAz = Math.max(0, g + Math.max(-g, (vzWant - vz0) / safeDt));
            hoverAz = Math.min(desiredTotalAz, antiFallAz);
            extraAz = Math.min(Math.max(24.0, aMaxAtCap * 0.6), Math.max(0, desiredTotalAz - hoverAz));
          } else {
            const climbAccel = Math.max(-g, (0 - vz0) / safeDt);
            hoverAz = Math.max(0, g + climbAccel);
            extraAz = 0;
          }
        } else if (isActivelyDescending) {
          if (vz0 > vzWant) {
            // Player wants to descend and hasn't exceeded maxSinkSpeed yet: gravity accelerates downward for 0 W
            hoverAz = 0;
            extraAz = 0;
          } else {
            // Sink speed exceeded: paid upward thrust to cap descent at maxSinkSpeed stays Tier 1
            hoverAz = g + Math.max(0, (vzWant - vz0) / safeDt);
            extraAz = 0;
          }
        } else if (verticalIntent > 0.05) {
          // Voluntary Space ascent: holding against gravity + any downward fall/recoil is Tier 1;
          // voluntary upward climb acceleration is Tier 2 so holding Space + WASD shares remaining power.
          const antiFallAz = g + Math.max(0, -vz0 / safeDt);
          const desiredTotalAz = Math.max(0, g + Math.max(-g, (vzWant - vz0) / safeDt));
          hoverAz = Math.min(desiredTotalAz, antiFallAz);
          extraAz = Math.min(Math.max(24.0, aMaxAtCap * 0.6), Math.max(0, desiredTotalAz - hoverAz));
        } else {
          // Hovering (verticalIntent <= 0.05): keep altitude stability as Tier 1
          const climbAccel = Math.max(-g, (vzWant - vz0) / safeDt);
          hoverAz = Math.max(0, g + climbAccel);
          extraAz = 0;
        }
      }
    }

    // Unified Force-Proportional Power Law:
    // Metabolic power scales directly with total 3D thrust force magnitude: P = (0.5 * g * ||F||) / efficiency
    const horizForce = totalMass * Math.hypot(axCreate, ayCreate);
    const hoverWatts = (forcePowerFactor * totalMass * hoverAz) / efficiency;
    const extraVertWatts = (forcePowerFactor * totalMass * Math.abs(extraAz)) / efficiency;
    const horizWatts = (forcePowerFactor * horizForce) / efficiency;
    const vertForce = totalMass * Math.abs(hoverAz + extraAz);
    const rawDemandedWatts = (forcePowerFactor * Math.hypot(horizForce, vertForce)) / efficiency;

    let requestedWatts = rawDemandedWatts;
    if (requestedWatts > cap) {
      requestedWatts = mod.allowPartialPower ? cap : 0;
    }

    return {
      axCreate,
      ayCreate,
      hoverAz,
      extraAz,
      horizWatts,
      hoverWatts,
      extraVertWatts,
      rawDemandedWatts,
      requestedWatts,
      isFlyingActive,
    };
  }

  /**
   * Phase 1 of Character tick: Registers flight power demand on EnergyPool.
   */
  public static registerDemand(
    char: Character,
    movementInput: Vector2D,
    verticalIntent: number,
    dt: number,
    arena: Arena
  ): boolean {
    const plan = FlightCapability.computePlan(char, movementInput, verticalIntent, dt, arena);
    if (!plan || !char.flightModule) return false;

    if (
      plan.isFlyingActive &&
      char.flightModule.consumesEnergy &&
      char.energyPool &&
      char.energyPool.enabled &&
      plan.rawDemandedWatts > 0.01
    ) {
      if (char.energyPool.isExhausted || (!char.flightModule.allowPartialPower && plan.requestedWatts <= 0)) {
        char.energyPool.notifyInsufficientEnergy({
          abilityId: "flight",
          demandedAmount: plan.rawDemandedWatts,
          isBurst: false,
          unit: "W/s",
          registry: char.properties,
        });
      } else {
        char.energyPool.activeLocomotionId = "flight";
        char.energyPool.registerDemand("flight", plan.requestedWatts, char.flightModule.allowPartialPower);
      }
    }

    return true;
  }

  /**
   * Phase 2 of Character tick: Requests power from EnergyPool, resolves Euclidean 3D force budget
   * (prioritizing vertical lift over horizontal thrust), applies paid acceleration, and applies stability oscillation.
   */
  public static actuate(
    char: Character,
    movementInput: Vector2D,
    verticalIntent: number,
    dt: number,
    arena: Arena
  ): void {
    if (char.flightModule) {
      char.flightModule.isActivelyFlying = false;
    }
    const plan = FlightCapability.computePlan(char, movementInput, verticalIntent, dt, arena);
    if (!plan || !char.flightModule) return;

    const mod = char.flightModule;
    const reg = char.properties;
    const safeDt = Math.max(dt, 1 / 120);
    const checksEnergy = mod.consumesEnergy && Boolean(char.energyPool) && char.energyPool!.enabled && !char.energyPool!.infiniteEnergy;

    // Strip previous tick's vertical stability wave offset before resolving this tick
    if (mod.appliedWaveVz !== 0) {
      char.verticalVelocity -= mod.appliedWaveVz;
      mod.appliedWaveVz = 0;
    }
    mod.appliedWaveVx = 0;
    mod.appliedWaveVy = 0;

    // When out of energy, below minEnergy cutoff, out of stamina, or exhausted: no flight lift and no stability wave —
    // character must fall naturally under gravity.
    if (
      checksEnergy &&
      char.energyPool &&
      (char.energyPool.isExhausted ||
        char.energyPool.getCurrentEnergy(reg) <= 0.0001 ||
        char.energyPool.getCurrentStamina(reg) <= 0.0001 ||
        FlightCapability.isBelowMinEnergy(char))
    ) {
      mod.appliedWaveOffsetZ = 0;
      mod.oscillationPhase = 0;
      if (plan.isFlyingActive && plan.rawDemandedWatts > 0.01) {
        char.energyPool.notifyInsufficientEnergy({
          abilityId: "flight",
          demandedAmount: plan.rawDemandedWatts,
          isBurst: false,
          unit: "W/s",
          registry: reg,
        });
      }
      return;
    }

    // Resolve 2-tier Euclidean 3D power budget:
    // Tier 1: Anti-gravity / anti-fall / sink-cap hold (hoverWatts).
    // Tier 2: Orthogonal share of horizontal movement/recoil resistance + voluntary extra ascent.
    const cap = mod.getMaxPower(reg);
    let hoverScale = 0;
    let extraScale = 0;
    if (plan.rawDemandedWatts > 0.01) {
      let budgetWatts = 0;
      if (checksEnergy && char.energyPool) {
        if (plan.requestedWatts > 0) {
          const grantedWatts = char.energyPool.requestPower(
            plan.requestedWatts,
            safeDt,
            reg,
            false,
            "flight",
            mod.allowPartialPower
          );
          if (
            grantedWatts <= 0.0001 ||
            char.energyPool.isExhausted ||
            char.energyPool.getCurrentEnergy(reg) <= 0.0001 ||
            char.energyPool.getCurrentStamina(reg) <= 0.0001 ||
            FlightCapability.isBelowMinEnergy(char)
          ) {
            mod.appliedWaveOffsetZ = 0;
            mod.oscillationPhase = 0;
            return;
          }
          budgetWatts = grantedWatts;
        }
      } else {
        budgetWatts = cap > 0 ? plan.requestedWatts : plan.rawDemandedWatts;
      }

      if (budgetWatts > 0.0001) {
        if (budgetWatts <= plan.hoverWatts + 1e-6) {
          hoverScale = plan.hoverWatts > 0.0001 ? Math.min(1.0, budgetWatts / plan.hoverWatts) : 0;
          extraScale = 0;
        } else {
          hoverScale = 1.0;
          const A = plan.horizWatts * plan.horizWatts + plan.extraVertWatts * plan.extraVertWatts;
          const B = 2.0 * plan.hoverWatts * (plan.extraAz >= 0 ? plan.extraVertWatts : -plan.extraVertWatts);
          const C = plan.hoverWatts * plan.hoverWatts - budgetWatts * budgetWatts;
          extraScale = A > 1e-6
            ? Math.max(0, Math.min(1.0, (-B + Math.sqrt(Math.max(0, B * B - 4 * A * C))) / (2 * A)))
            : 1.0;
        }
      }
    }

    // Apply paid 3D acceleration (pushing against ground anchor within energy/power limits)
    const actualAz = plan.hoverAz * hoverScale + plan.extraAz * extraScale;
    if (extraScale > 0.0001) {
      char.velocity.x += plan.axCreate * extraScale * safeDt;
      char.velocity.y += plan.ayCreate * extraScale * safeDt;
    }
    if (Math.abs(actualAz) > 0.0001) {
      char.verticalVelocity += actualAz * safeDt;
    }

    // Apply Long-Period, High-Amplitude Telekinetic Stability Wave on elevation (Z) strictly while powered & airborne
    const stability = mod.getStability(reg);
    const instability = Math.max(0, Math.min(1, 1.0 - stability));
    const rawMeanZNow = Math.max(0, char.position.z - mod.appliedWaveOffsetZ);
    const surfaceHeight = char.flightAltitudeMode === "fixedSurfaceOffset"
      ? FlightCapability.getHighestSurfaceBelow(char, arena, rawMeanZNow)
      : Math.max(
        0,
        char.supportingSurfaceHeight ?? 0,
        char.standingWall ? arena.wallHeight : 0
      );
    const meanZNow = Math.max(surfaceHeight, rawMeanZNow);
    const heightAboveSurface = Math.max(0, meanZNow - surfaceHeight);
    const isAirborne = heightAboveSurface > 0.02 || Math.max(0, char.position.z - surfaceHeight) > 0.02;

    // Auto-disable FlightModule when the player intentionally descends all the way down to the ground
    if (char.flightAltitudeMode !== "fixedSurfaceOffset" && verticalIntent < -0.05 && heightAboveSurface <= 0.04 && char.verticalVelocity <= 0.05) {
      mod.enabled = false;
      (char as any)._flightAutoGroundedOff = true;
      mod.appliedWaveVx = 0;
      mod.appliedWaveVy = 0;
      mod.appliedWaveVz = 0;
      mod.appliedWaveOffsetZ = 0;
      char.position.z = surfaceHeight;
      char.verticalVelocity = 0;
      return;
    }

    const isAnchoredNow = heightAboveSurface <= mod.getGroundAnchorRange(reg) + 0.05;
    const canSustainHover = isAnchoredNow && actualAz > 0.01 && (!checksEnergy || hoverScale > 0.0001 || extraScale > 0.0001);
    const hasFlightPower = !checksEnergy || hoverScale > 0.0001 || extraScale > 0.0001 || plan.rawDemandedWatts <= 0.01;
    mod.isActivelyFlying = Boolean(isAnchoredNow && hasFlightPower && (isAirborne || (plan.isFlyingActive && actualAz > 0.01)));
    if (mod.isActivelyFlying && !char.isUnderKnockback) {
      char.isInFlight = false;
      char.originalThrower = null;
      char.lastThrower = null;
    }
    const isServerClientSynced = Boolean((char as any).isServerEntity && (char as any)._hasClientFlightTelemetry);
    if (!isServerClientSynced && instability > 0.001 && isAirborne && canSustainHover) {
      mod.oscillationPhase += safeDt * (1.25 + instability * 1.15);
      const p = mod.oscillationPhase;
      const waveZ = (Math.sin(p * 0.79) * 0.70 + Math.sin(p * 1.47) * 0.30) * instability * 1.5;
      const waveVz = (waveZ - mod.appliedWaveOffsetZ) / safeDt;

      char.verticalVelocity += waveVz;
      mod.appliedWaveVx = 0;
      mod.appliedWaveVy = 0;
      mod.appliedWaveVz = waveVz;
      mod.appliedWaveOffsetZ = waveZ;
    } else {
      mod.appliedWaveVx = 0;
      mod.appliedWaveVy = 0;
      mod.appliedWaveVz = 0;
      if (!(isServerClientSynced && isAirborne && canSustainHover)) {
        mod.appliedWaveOffsetZ = 0;
        mod.oscillationPhase = 0;
      }
    }
  }

  // =========================================================================
  // SELF-THROW / TELEKINETIC DASH (part of FlightModule)
  // =========================================================================

  public static isDashBelowMinEnergy(char: Character): boolean {
    const mod = char.flightModule;
    if (!mod || !mod.dashConsumesEnergy || !char.energyPool || !char.energyPool.enabled || char.energyPool.infiniteEnergy) {
      return false;
    }
    const reg = char.properties;
    const minE = mod.getDashMinEnergy(reg);
    if (minE <= 0) return false;
    return char.energyPool.getCurrentEnergy(reg) <= minE;
  }

  public static isDashAnchored(char: Character, arena: Arena): boolean {
    const mod = char.flightModule;
    if (!mod) return false;
    const reg = char.properties;
    const rawMeanZ = Math.max(0, char.position.z - mod.appliedWaveOffsetZ);
    const surfaceHeight = FlightCapability.getHighestSurfaceBelow(char, arena, rawMeanZ);
    const heightAboveSurface = Math.max(0, Math.max(surfaceHeight, rawMeanZ) - surfaceHeight);
    return heightAboveSurface <= mod.getGroundAnchorRange(reg) + 0.05;
  }

  public static isDashSurfaceGrounded(char: Character, arena: Arena): boolean {
    const mod = char.flightModule;
    if (!mod) return false;
    const rawMeanZ = Math.max(0, char.position.z - mod.appliedWaveOffsetZ);
    const surfaceHeight = FlightCapability.getHighestSurfaceBelow(char, arena, rawMeanZ);
    const heightAboveSurface = Math.max(0, Math.max(surfaceHeight, rawMeanZ) - surfaceHeight);
    const actualHeightAboveSurface = Math.max(0, char.position.z - surfaceHeight);
    return heightAboveSurface <= 0.06 && actualHeightAboveSurface <= 0.06 && char.verticalVelocity <= 0.5;
  }

  public static syncDashBallisticState(char: Character, arena: Arena): void {
    const mod = char.flightModule;
    if (!mod || !mod.isDashBallistic) return;
    if (FlightCapability.isDashSurfaceGrounded(char, arena)) {
      mod.isDashBallistic = false;
      return;
    }
    if (
      !FlightCapability.canFly(char) &&
      !mod.dashRequireGroundOrActiveFlight &&
      !mod.dashRequireGroundAnchor &&
      char.verticalVelocity <= 0.25
    ) {
      mod.isDashBallistic = false;
    }
  }

  public static computeSelfThrowPlan(
    char: Character,
    dirX: number,
    dirY: number,
    arena: Arena,
    options?: { skipCooldownCheck?: boolean; magnitude?: number; isCancelZone?: boolean }
  ): SelfThrowPlan {
    const mod = char.flightModule;
    const reg = char.properties;
    const rawMag = Math.hypot(dirX, dirY);
    const ux = rawMag > 0.001 ? dirX / rawMag : Math.cos(char.facingAngle || 0);
    const uy = rawMag > 0.001 ? dirY / rawMag : Math.sin(char.facingAngle || 0);
    const magnitude = Number.isFinite(options?.magnitude)
      ? Math.max(0, Math.min(1.0, Number(options!.magnitude)))
      : 1.0;

    if (options?.isCancelZone || magnitude <= 0.001) {
      return {
        canExecute: false,
        isCancelZone: true,
        reason: "CANCEL_ZONE",
        dirX: ux,
        dirY: uy,
        magnitude: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        horizontalSpeed: 0,
        upwardSpeed: 0,
        demandedJoules: 0,
        effectiveJoules: 0,
        speedScale: 0,
        isAnchored: FlightCapability.isDashAnchored(char, arena),
      };
    }

    if (!mod || !mod.dashEnabled || !char.hasVerticalPosition) {
      return {
        canExecute: false,
        reason: "DISABLED",
        dirX: ux,
        dirY: uy,
        magnitude,
        vx: 0,
        vy: 0,
        vz: 0,
        horizontalSpeed: 0,
        upwardSpeed: 0,
        demandedJoules: 0,
        effectiveJoules: 0,
        speedScale: 0,
        isAnchored: false,
      };
    }

    if (char.isHeld || Boolean((char as any).telekinesedBy)) {
      return {
        canExecute: false,
        reason: "HELD",
        dirX: ux,
        dirY: uy,
        magnitude,
        vx: 0,
        vy: 0,
        vz: 0,
        horizontalSpeed: 0,
        upwardSpeed: 0,
        demandedJoules: 0,
        effectiveJoules: 0,
        speedScale: 0,
        isAnchored: false,
      };
    }

    // Scaling both horizontal & vertical launch speed by sqrt(magnitude) makes ballistic
    // range (R ~ v_h * v_z / g), peak height (H ~ v_z^2 / 2g), and kinetic energy scale
    // cleanly & linearly with stick magnitude while keeping a natural launch arc.
    const magSpeedScale = Math.sqrt(magnitude);
    const isAnchored = FlightCapability.isDashAnchored(char, arena);
    const isGrounded = FlightCapability.isDashSurfaceGrounded(char, arena);
    const baseHoriz = mod.getDashHorizontalSpeed(reg) * magSpeedScale;
    const baseUp = mod.getDashUpwardSpeed(reg) * magSpeedScale;
    const totalMass = Math.max(0.2, char.hasMass ? char.mass : 1.2) + (char.carriedMass || 0);
    const pool = char.energyPool;
    const efficiency = Math.max(0.01, pool ? pool.getMuscleEfficiency(reg) : 0.25);

    const mechanicalJoules = 0.5 * totalMass * (baseHoriz * baseHoriz + baseUp * baseUp);
    const rawMetabolicJoules = Math.max(15, mechanicalJoules / efficiency);
    const dashCap = mod.getDashMaxPower(reg);
    const demandedJoules = dashCap > 0 ? Math.min(rawMetabolicJoules, dashCap) : rawMetabolicJoules;
    const capScale = rawMetabolicJoules > 0.001 ? Math.sqrt(Math.min(1, demandedJoules / rawMetabolicJoules)) : 1.0;

    if (mod.dashRequireGroundOrActiveFlight) {
      const hasActiveFlightInRange = FlightCapability.canFly(char) && isAnchored;
      if (!isGrounded && !hasActiveFlightInRange) {
        return {
          canExecute: false,
          reason: "UNANCHORED",
          dirX: ux,
          dirY: uy,
          magnitude,
          vx: ux * baseHoriz * capScale,
          vy: uy * baseHoriz * capScale,
          vz: baseUp * capScale,
          horizontalSpeed: baseHoriz * capScale,
          upwardSpeed: baseUp * capScale,
          demandedJoules,
          effectiveJoules: demandedJoules,
          speedScale: capScale,
          isAnchored: false,
        };
      }
    } else if (mod.dashRequireGroundAnchor && !isAnchored) {
      return {
        canExecute: false,
        reason: "UNANCHORED",
        dirX: ux,
        dirY: uy,
        magnitude,
        vx: ux * baseHoriz * capScale,
        vy: uy * baseHoriz * capScale,
        vz: baseUp * capScale,
        horizontalSpeed: baseHoriz * capScale,
        upwardSpeed: baseUp * capScale,
        demandedJoules,
        effectiveJoules: demandedJoules,
        speedScale: capScale,
        isAnchored: false,
      };
    }

    const now = performance.now();
    const cooldownMs = mod.getDashCooldownSec(reg) * 1000;
    if (!options?.skipCooldownCheck && cooldownMs > 0 && now - mod.lastDashTime < cooldownMs) {
      return {
        canExecute: false,
        reason: "COOLDOWN",
        dirX: ux,
        dirY: uy,
        magnitude,
        vx: ux * baseHoriz * capScale,
        vy: uy * baseHoriz * capScale,
        vz: baseUp * capScale,
        horizontalSpeed: baseHoriz * capScale,
        upwardSpeed: baseUp * capScale,
        demandedJoules,
        effectiveJoules: demandedJoules,
        speedScale: capScale,
        isAnchored,
      };
    }

    let effectiveJoules = demandedJoules;
    let energyScale = 1.0;

    const checksEnergy = mod.dashConsumesEnergy && Boolean(pool) && pool!.enabled && !pool!.infiniteEnergy;
    if (checksEnergy && pool) {
      if (FlightCapability.isDashBelowMinEnergy(char)) {
        return {
          canExecute: false,
          reason: "MIN_ENERGY",
          dirX: ux,
          dirY: uy,
          magnitude,
          vx: 0,
          vy: 0,
          vz: 0,
          horizontalSpeed: 0,
          upwardSpeed: 0,
          demandedJoules,
          effectiveJoules: 0,
          speedScale: 0,
          isAnchored,
        };
      }
      if (pool.isExhausted) {
        return {
          canExecute: false,
          reason: "EXHAUSTED",
          dirX: ux,
          dirY: uy,
          magnitude,
          vx: 0,
          vy: 0,
          vz: 0,
          horizontalSpeed: 0,
          upwardSpeed: 0,
          demandedJoules,
          effectiveJoules: 0,
          speedScale: 0,
          isAnchored,
        };
      }

      const curEnergy = pool.getCurrentEnergy(reg);
      const minE = mod.getDashMinEnergy(reg);
      const availAboveMin = Math.max(0, curEnergy - minE);
      const curStamina = pool.getCurrentStamina(reg);
      const maxDeliverable = Math.min(demandedJoules, curStamina, availAboveMin);

      if (!mod.dashAllowPartialPower) {
        if (availAboveMin < demandedJoules - 0.05 || !pool.canSatisfyFullEnergy(demandedJoules, 0.05, reg)) {
          return {
            canExecute: false,
            reason: "LOW_ENERGY",
            dirX: ux,
            dirY: uy,
            magnitude,
            vx: 0,
            vy: 0,
            vz: 0,
            horizontalSpeed: 0,
            upwardSpeed: 0,
            demandedJoules,
            effectiveJoules: 0,
            speedScale: 0,
            isAnchored,
          };
        }
      } else {
        if (maxDeliverable <= 1.0) {
          return {
            canExecute: false,
            reason: "LOW_ENERGY",
            dirX: ux,
            dirY: uy,
            magnitude,
            vx: 0,
            vy: 0,
            vz: 0,
            horizontalSpeed: 0,
            upwardSpeed: 0,
            demandedJoules,
            effectiveJoules: 0,
            speedScale: 0,
            isAnchored,
          };
        }
        effectiveJoules = maxDeliverable;
        energyScale = demandedJoules > 0.001 ? Math.sqrt(Math.min(1, effectiveJoules / demandedJoules)) : 1.0;
      }
    }

    const totalScale = capScale * energyScale;
    const effHoriz = baseHoriz * totalScale;
    const effUp = baseUp * totalScale;

    return {
      canExecute: true,
      isCancelZone: false,
      dirX: ux,
      dirY: uy,
      magnitude,
      vx: ux * effHoriz,
      vy: uy * effHoriz,
      vz: effUp,
      horizontalSpeed: effHoriz,
      upwardSpeed: effUp,
      demandedJoules,
      effectiveJoules,
      speedScale: totalScale,
      isAnchored,
    };
  }

  public static executeSelfThrow(
    char: Character,
    dirX: number,
    dirY: number,
    arena: Arena,
    options?: {
      skipCooldownCheck?: boolean;
      magnitude?: number;
      isCancelZone?: boolean;
      suppressInsufficientEnergyNotice?: boolean;
    }
  ): SelfThrowResult | null {
    const mod = char.flightModule;
    if (!mod) return null;

    const plan = FlightCapability.computeSelfThrowPlan(char, dirX, dirY, arena, options);
    const pool = char.energyPool;
    const reg = char.properties;

    if (!plan.canExecute) {
      if (
        !options?.suppressInsufficientEnergyNotice &&
        pool &&
        pool.enabled &&
        !pool.infiniteEnergy &&
        (plan.reason === "MIN_ENERGY" || plan.reason === "EXHAUSTED" || plan.reason === "LOW_ENERGY")
      ) {
        pool.notifyInsufficientEnergy({
          abilityId: "flight_dash",
          demandedAmount: plan.demandedJoules,
          isBurst: true,
          registry: reg,
        });
      }
      return null;
    }

    let finalScale = 1.0;
    let energySpentJoules = 0;

    if (mod.dashConsumesEnergy && pool && pool.enabled && !pool.infiniteEnergy && plan.effectiveJoules > 0.01) {
      const burstRes = pool.requestInstantBurst({
        abilityId: "flight_dash",
        demandedJoules: plan.effectiveJoules,
        allowPartialPower: mod.dashAllowPartialPower,
        registry: reg,
      });
      if (!burstRes.granted || burstRes.fraction <= 0.001) {
        return null;
      }
      finalScale = Math.sqrt(Math.min(1, burstRes.fraction));
      energySpentJoules = burstRes.grantedJoules;
    }

    // Strip any pending flight stability oscillation before launch
    if (mod.appliedWaveVz !== 0) {
      char.verticalVelocity -= mod.appliedWaveVz;
    }
    mod.appliedWaveVx = 0;
    mod.appliedWaveVy = 0;
    mod.appliedWaveVz = 0;
    mod.appliedWaveOffsetZ = 0;
    mod.oscillationPhase = 0;

    const vx = plan.vx * finalScale;
    const vy = plan.vy * finalScale;
    const vz = plan.vz * finalScale;

    const originX = char.position.x;
    const originY = char.position.y;
    const originZ = char.position.z;

    char.velocity.x = vx;
    char.velocity.y = vy;
    char.verticalVelocity = vz;
    char.facingAngle = Math.atan2(plan.dirY, plan.dirX);
    char.wakeUp();

    const now = performance.now();
    mod.isDashBallistic = true;
    mod.lastDashTime = now;
    mod.isAimingDash = false;
    mod.lastVisualDashTime = now;
    mod.lastVisualDashPos = { x: originX, y: originY, z: originZ };
    mod.lastVisualDashDir = { x: plan.dirX, y: plan.dirY };
    mod.lastVisualDashSpeed = Math.hypot(vx, vy);

    return {
      originX,
      originY,
      originZ,
      dirX: plan.dirX,
      dirY: plan.dirY,
      magnitude: plan.magnitude,
      vx,
      vy,
      vz,
      horizontalSpeed: Math.hypot(vx, vy),
      upwardSpeed: vz,
      energySpentJoules,
    };
  }

  /**
   * Simulates the ballistic self-throw arc for the Dash Aim Mode preview
   * until the character reaches a wall, arena boundary, or re-enters ground-anchor range while descending.
   */
  public static computeDashPreview(
    char: Character,
    dirX: number,
    dirY: number,
    arena: Arena,
    options?: { magnitude?: number; isCancelZone?: boolean }
  ): SelfThrowPreview | null {
    const mod = char.flightModule;
    if (!mod || !mod.dashEnabled) return null;

    const plan = FlightCapability.computeSelfThrowPlan(char, dirX, dirY, arena, {
      skipCooldownCheck: true,
      magnitude: options?.magnitude,
      isCancelZone: options?.isCancelZone,
    });
    const g = arena.gravity || 30.0;
    const radius = char.hasCollider ? char.colliderRadius : (char.colliderModule?.radius ?? 0.36);
    const anchorRange = mod.getGroundAnchorRange(char.properties);
    const isFixedSurfaceMode = char.flightAltitudeMode === "fixedSurfaceOffset";
    const coastHeight = Math.max(0.1, Number.isFinite(char.flightCoastHeight) ? char.flightCoastHeight : 1.5);

    let px = char.position.x;
    let py = char.position.y;
    let pz = Math.max(0, char.position.z - mod.appliedWaveOffsetZ);
    const vx = plan.vx;
    const vy = plan.vy;
    let vz = plan.vz;

    const points: { x: number; y: number; z: number }[] = [{ x: px, y: py, z: pz }];
    const stepDt = 1 / 60;
    const maxSteps = 150;
    let hitWall = false;
    let hitSurface = false;

    const getSurfaceAt = (x: number, y: number, refZ: number): number => {
      let h = 0;
      const zTol = refZ + 0.25;
      for (const wall of arena.walls) {
        if (wall.wallHeight > h && wall.wallHeight <= zTol) {
          if (arena.testWallOverlap(x, y, radius, wall)) {
            h = wall.wallHeight;
          }
        }
      }
      return h;
    };

    const hitsWallSide = (x: number, y: number, z: number): boolean => {
      for (const wall of arena.walls) {
        if (z < wall.wallHeight - 0.15 && arena.testWallOverlap(x, y, radius, wall)) {
          return true;
        }
      }
      return false;
    };

    if (plan.canExecute && Math.hypot(vx, vy, vz) > 0.05) {
      for (let i = 1; i <= maxSteps; i++) {
        const nextX = px + vx * stepDt;
        const nextY = py + vy * stepDt;
        const nextVz = vz - g * stepDt;
        const nextZ = pz + (vz + nextVz) * 0.5 * stepDt;

        // World bounds check
        if (
          nextX - radius < 0 ||
          nextX + radius > arena.width ||
          nextY - radius < 0 ||
          nextY + radius > arena.height
        ) {
          px = Math.max(radius, Math.min(arena.width - radius, nextX));
          py = Math.max(radius, Math.min(arena.height - radius, nextY));
          pz = Math.max(0, nextZ);
          points.push({ x: px, y: py, z: pz });
          hitWall = true;
          break;
        }

        // Wall side collision check
        if (hitsWallSide(nextX, nextY, Math.max(0, nextZ))) {
          points.push({ x: nextX, y: nextY, z: Math.max(0, nextZ) });
          px = nextX;
          py = nextY;
          pz = Math.max(0, nextZ);
          hitWall = true;
          break;
        }

        px = nextX;
        py = nextY;
        pz = nextZ;
        vz = nextVz;

        const surfaceH = getSurfaceAt(px, py, Math.max(0, pz));
        // Landed on surface or descended back to coast/anchor catch height (only catches in air if active flight is enabled & above minEnergy)
        const willFlightCatch = isFixedSurfaceMode && mod.enabled && !FlightCapability.isBelowMinEnergy(char);
        const catchZ = willFlightCatch ? surfaceH + Math.min(coastHeight, anchorRange) : surfaceH;
        if (vz <= 0 && pz <= catchZ) {
          pz = Math.max(surfaceH, catchZ);
          points.push({ x: px, y: py, z: pz });
          hitSurface = true;
          break;
        }

        if (i % 2 === 0) {
          points.push({ x: px, y: py, z: Math.max(0, pz) });
        }
      }
    }

    return {
      plan,
      points,
      endX: px,
      endY: py,
      endZ: Math.max(0, pz),
      hitWall,
      hitSurface,
    };
  }

  public static getAnticipatedModifier(char: Character): AnticipatedModifier | null {
    const mod = char.flightModule;
    if (!mod || !mod.dashEnabled || !mod.isAimingDash || !mod.dashConsumesEnergy) {
      return null;
    }
    const preview = char.activeDashPreview;
    if (!preview || !preview.plan.canExecute || preview.plan.effectiveJoules <= 0.5) {
      return null;
    }
    return {
      id: "anticipated_flight_dash",
      abilityId: "flight_dash",
      name: "💨",
      color: "#a855f7",
      amount: Math.round(preview.plan.effectiveJoules),
      isBurst: true,
      isPositive: false,
      order: 940,
    };
  }
}
