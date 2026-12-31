import type { Character, AnticipatedModifier } from "../Character.js";
import type { GameObject } from "../../engine/GameObject.js";
import type { Arena } from "../../engine/Arena.js";
import type { TrajectoryCalculation } from "../ThrowModule.js";
import { BallisticTrajectorySolver } from "../BallisticTrajectorySolver.js";
import type { ThrowControlBlock } from "../../input/schema/ControlSchemaTypes.js";
import { getCanonicalEntityId, recordHostileImpulse } from "../../engine/KillAttribution.js";

export interface ShoveKinematics {
  shoveSpeed: number;
  recoilSpeed: number;
  demandedMetabolicJoules: number;
  mechanicalJoules: number;
}

export interface CompensatedShoveVelocity {
  finalVx: number;
  finalVy: number;
  finalSpeed: number;
  finalAngle: number;
  impulseDirX: number;
  impulseDirY: number;
  dvX: number;
  dvY: number;
  fullyCompensated: boolean;
}

/**
 * Isolated capability slice for Grapple & Drag physics, two-way leash distance constraint,
 * tug-of-war mass distribution, breakout detection, and grounded shove impulse.
 */
export class GrappleCapability {
  /**
   * Deterministic physical evaluation of whether a carrier can hoist target overhead into a Full Lift.
   * Target must be <= 50% of (carrierMass * carrierStrength) to be lifted (ratio 2.0).
   * Also requires an active PickupModule.
   */
  public static canLift(character: Character, target: GameObject): boolean {
    if (!character.pickupModule || !character.pickupModule.enabled) return false;
    const targetMass = Math.max(0.1, target.hasMass ? target.mass : 0.5);
    const carrierMass = Math.max(0.1, character.hasMass ? (character.baseMass ?? character.mass) : 1.2);
    const carrierStrength = character.hasStrength ? character.strength : 1.0;
    const liftRatio = 2.0;

    return (carrierMass * carrierStrength) >= targetMass * liftRatio;
  }

  /**
   * Deterministic physical evaluation with slight hysteresis (ratio 1.8)
   * to prevent rapid 60Hz toggling/chatter at the threshold boundary.
   */
  public static canHold(character: Character, target: GameObject): boolean {
    if (!character.pickupModule || !character.pickupModule.enabled) return false;
    const targetMass = Math.max(0.1, target.hasMass ? target.mass : 0.5);
    const carrierMass = Math.max(0.1, character.hasMass ? (character.baseMass ?? character.mass) : 1.2);
    const carrierStrength = character.hasStrength ? character.strength : 1.0;
    const holdRatio = 1.8;

    return (carrierMass * carrierStrength) >= targetMass * holdRatio;
  }

  /**
   * Releases any active grapple on the character and notifies target
   */
  public static releaseGrapple(character: Character): GameObject | null {
    character.isChargingShove = false;
    character.shoveChargeStartTime = null;
    character.shoveChargeProgress = 0;
    character.shoveAimAngle = undefined;

    const target = character.grappledTarget;
    if (!target) return null;

    character.grappledTarget = null;
    if ((target as any).grappledBy === character) {
      (target as any).grappledBy = null;
    }
    target.isInFlight = false;
    target.knockbackUntilTime = 0;
    target.lastThrower = null;
    target.originalThrower = null;
    return target;
  }

  /**
   * Computes shove kinematics and metabolic energy cost scaled by chargeProgress (0.0 to 1.0)
   * and aligned with ThrowModule power capacity so shoving while dragging scales comparably to throwing.
   */
  public static calculateShoveKinematics(
    character: Character,
    target: GameObject,
    chargeProgress: number = 1.0
  ): ShoveKinematics {
    const strength = character.hasStrength ? character.strength : 1.0;
    const grappleCap = character.grappleModule
      ? character.grappleModule.maxPowerProp.get(character.properties)
      : 1000.0;
    const throwCap = character.throwModule
      ? character.throwModule.maxPowerProp.get(character.properties)
      : 1000.0;
    const baseCap = Math.max(grappleCap, throwCap);
    const maxPowerCap = Math.max(25, baseCap * strength);

    const shoveImpulse = character.grappleModule
      ? character.grappleModule.shoveImpulseProp.get(character.properties)
      : 16.0;
    const impulseScale = Math.max(0.25, shoveImpulse / 16.0);

    const clampedCharge = Math.max(0, Math.min(1, chargeProgress));
    // Speed scales from 35% on an instant tap (0 charge) up to 100% at full charge
    const speedFraction = 0.35 + 0.65 * clampedCharge;
    const energyFractionOfCap = Math.min(1.5, (speedFraction * speedFraction) * (impulseScale * impulseScale));

    const demandedMetabolicJoules = Math.max(25, maxPowerCap * energyFractionOfCap);

    const pool = character.energyPool;
    const efficiency = Math.max(0.01, pool ? pool.getMuscleEfficiency(character.properties) : 0.25);
    const mechanicalJoules = demandedMetabolicJoules * efficiency;

    const targetMass = Math.max(0.2, target.hasMass ? target.mass : 1.0);
    const charMass = Math.max(0.2, character.hasMass ? character.mass : 1.2);

    // Conservation of momentum & energy partitioning between target and character recoil:
    // v_recoil = 0.45 * (m_target / m_char) * v_shove
    // W_mech = 0.5 * m_target * v_shove^2 + 0.5 * m_char * v_recoil^2
    //        = 0.5 * m_target * v_shove^2 * (1 + 0.45^2 * (m_target / m_char))
    const recoilMomentumFactor = 0.45;
    const recoilWorkFactor = 1.0 + (recoilMomentumFactor * recoilMomentumFactor) * (targetMass / charMass);
    const shoveSpeed = Math.sqrt((2.0 * mechanicalJoules) / (targetMass * recoilWorkFactor));
    const recoilSpeed = shoveSpeed * recoilMomentumFactor * (targetMass / charMass);

    return {
      shoveSpeed,
      recoilSpeed,
      demandedMetabolicJoules,
      mechanicalJoules,
    };
  }

  /**
   * Solves the velocity-compensated shove impulse for a delta-v budget `dvBudget` so the
   * grappled target travels along `aimAngle` whenever physically reachable.
   *
   * Decomposes the target's current velocity relative to `u = (cos(aimAngle), sin(aimAngle))`:
   * - If `|vPerp| <= dvBudget` and `vPar + sqrt(dvBudget^2 - |vPerp|^2) >= 0`, cancels all
   *   perpendicular drift and puts the remaining budget along `aimAngle` (`fullyCompensated = true`).
   * - Otherwise, spends the full `dvBudget` steering toward `u * dvBudget` (`fullyCompensated = false`),
   *   returning the exact resulting velocity and angle so preview matches physics 1:1.
   */
  public static resolveCompensatedShoveVelocity(
    v0x: number,
    v0y: number,
    aimAngle: number,
    dvBudget: number
  ): CompensatedShoveVelocity {
    const ux = Math.cos(aimAngle);
    const uy = Math.sin(aimAngle);
    const dv = Math.max(0, Number.isFinite(dvBudget) ? dvBudget : 0);

    if (dv <= 1e-6) {
      const finalSpeed = Math.hypot(v0x, v0y);
      return {
        finalVx: v0x,
        finalVy: v0y,
        finalSpeed,
        finalAngle: finalSpeed > 1e-5 ? Math.atan2(v0y, v0x) : aimAngle,
        impulseDirX: ux,
        impulseDirY: uy,
        dvX: 0,
        dvY: 0,
        fullyCompensated: false,
      };
    }

    const vPar = v0x * ux + v0y * uy;
    const vPerpX = v0x - vPar * ux;
    const vPerpY = v0y - vPar * uy;
    const vPerpSq = vPerpX * vPerpX + vPerpY * vPerpY;
    const dvSq = dv * dv;

    if (vPerpSq <= dvSq) {
      const dvPar = Math.sqrt(Math.max(0, dvSq - vPerpSq));
      const s = vPar + dvPar;
      if (s >= 0) {
        const finalVx = ux * s;
        const finalVy = uy * s;
        const dvX = finalVx - v0x;
        const dvY = finalVy - v0y;
        const dvMag = Math.hypot(dvX, dvY);
        const impulseDirX = dvMag > 1e-6 ? dvX / dvMag : ux;
        const impulseDirY = dvMag > 1e-6 ? dvY / dvMag : uy;
        return {
          finalVx,
          finalVy,
          finalSpeed: s,
          finalAngle: aimAngle,
          impulseDirX,
          impulseDirY,
          dvX,
          dvY,
          fullyCompensated: true,
        };
      }
    }

    // Fallback: target's sideways or backward velocity exceeds our delta-v budget.
    // Spend the entire budget steering toward `u * dv`.
    const steerX = ux * dv - v0x;
    const steerY = uy * dv - v0y;
    const steerMag = Math.hypot(steerX, steerY);
    const impulseDirX = steerMag > 1e-6 ? steerX / steerMag : ux;
    const impulseDirY = steerMag > 1e-6 ? steerY / steerMag : uy;
    const dvX = impulseDirX * dv;
    const dvY = impulseDirY * dv;
    const finalVx = v0x + dvX;
    const finalVy = v0y + dvY;
    const finalSpeed = Math.hypot(finalVx, finalVy);
    return {
      finalVx,
      finalVy,
      finalSpeed,
      finalAngle: finalSpeed > 1e-5 ? Math.atan2(finalVy, finalVx) : aimAngle,
      impulseDirX,
      impulseDirY,
      dvX,
      dvY,
      fullyCompensated: false,
    };
  }

  /**
   * Computes any live anticipated energy modifier for the HUD while charging a shove.
   */
  public static getAnticipatedModifier(character: Character): AnticipatedModifier | null {
    if (
      !character.isChargingShove ||
      !character.grappledTarget ||
      character.isThrowCancelZone ||
      (character.grappleModule && !character.grappleModule.consumesEnergy) ||
      !character.energyPool ||
      !character.energyPool.enabled
    ) {
      return null;
    }

    const kinematics = GrappleCapability.calculateShoveKinematics(
      character,
      character.grappledTarget,
      character.shoveChargeProgress ?? 0
    );
    const allowPartial = character.grappleModule ? character.grappleModule.allowPartialPower : false;
    const pool = character.energyPool;
    if (pool.isExhausted || (!allowPartial && !pool.canSatisfyFullEnergy(kinematics.demandedMetabolicJoules, 0.05, character.properties))) {
      return null;
    }

    return {
      id: "anticipated_shove",
      abilityId: "grapple",
      name: "🥌",
      color: "#f43f5e",
      amount: Math.round(kinematics.demandedMetabolicJoules),
      isBurst: true,
      isPositive: false,
      order: 950,
    };
  }

  /**
   * Updates `character.activeTrajectory` while charging a shove so `TrajectoryRenderer`
   * renders the exact same dotted trajectory line, ghost full-charge dots, green/red landing
   * collider footprint, sightline, and cancel reticle as throwing.
   */
  public static updateShoveTrajectoryPreview(
    character: Character,
    arena: Arena,
    aimTargetPos: { x: number; y: number } | null
  ): void {
    const target = character.grappledTarget;
    if (!character.isChargingShove || !target || !aimTargetPos) {
      character.activeTrajectory = null;
      return;
    }

    const throwBlock = (character.controlSchema?.gamepad?.blocks || character.controlSchema?.keyboardMouse?.blocks)?.find(
      (b) => b.type === "throw"
    ) as ThrowControlBlock | undefined;

    const enableProximityCancel = throwBlock ? Boolean(throwBlock.enableProximityCancel) : true;
    const cancelRadius = throwBlock?.cancelRadius ?? Math.max(1.0, (character.colliderRadius ?? 0.35) + 0.65);

    const charAimDx = aimTargetPos.x - character.position.x;
    const charAimDy = aimTargetPos.y - character.position.y;
    const distToCharAim = Math.hypot(charAimDx, charAimDy);

    const isTouchShove = Boolean((character as any)._touchShoveAimActive);
    if (isTouchShove && character.isThrowCancelZone) {
      character.activeTrajectory = null;
      return;
    }

    const isRawVectorShove =
      ((character as any).effectiveAimInputMode === "rawVector" || isTouchShove) &&
      character.shoveAimAngle !== undefined;
    if (!isRawVectorShove && enableProximityCancel && distToCharAim < cancelRadius) {
      character.activeTrajectory = null;
      character.isThrowCancelZone = true;
      return;
    }
    character.isThrowCancelZone = false;

    // Direction of shove: respect instantaneous raw stick / touch angle, or vector from target to cursor
    const targetAimDx = aimTargetPos.x - target.position.x;
    const targetAimDy = aimTargetPos.y - target.position.y;
    const distToTargetAim = Math.hypot(targetAimDx, targetAimDy);
    const shoveAngle = isRawVectorShove
      ? (character.shoveAimAngle as number)
      : (distToTargetAim > 0.05
        ? Math.atan2(targetAimDy, targetAimDx)
        : (distToCharAim > 0.05 ? Math.atan2(charAimDy, charAimDx) : (character.shoveAimAngle ?? character.facingAngle ?? 0)));
    character.shoveAimAngle = shoveAngle;
    if (isRawVectorShove) {
      character.facingAngle = shoveAngle;
    } else if (distToCharAim > 0.05) {
      character.facingAngle = Math.atan2(charAimDy, charAimDx);
    }

    const now = performance.now();
    const start = character.shoveChargeStartTime ?? now;
    const chargeProgress = Math.min(1.0, Math.max(0.0, (now - start) / 700));
    character.shoveChargeProgress = chargeProgress;

    const curKin = GrappleCapability.calculateShoveKinematics(character, target, chargeProgress);
    const maxKin = GrappleCapability.calculateShoveKinematics(character, target, 1.0);
    const targetVx = target.velocity?.x ?? 0;
    const targetVy = target.velocity?.y ?? 0;
    const curComp = GrappleCapability.resolveCompensatedShoveVelocity(
      targetVx,
      targetVy,
      shoveAngle,
      curKin.shoveSpeed
    );
    const maxComp = GrappleCapability.resolveCompensatedShoveVelocity(
      targetVx,
      targetVy,
      shoveAngle,
      maxKin.shoveSpeed
    );

    const fric = (arena.frictionCoeff || 10.4) * Math.max(0.25, target.dynamicGroundFrictionMod || 1.0);
    const isRoller = Boolean(target.rollModule && target.rollModule.enabled && !target.isCharacter);
    const decel = isRoller ? Math.max(3.5, fric * 0.38) : Math.max(6.0, fric);

    const startX = target.position.x;
    const startY = target.position.y;
    const startZ = Math.max(
      target.position.z,
      target.supportingSurfaceHeight ?? 0,
      target.standingWall ? arena.wallHeight : 0
    );
    const targetRadius = target.colliderRadius ?? 0.35;

    const traj = BallisticTrajectorySolver.simulatePowerThrowTrajectoryForParams(
      {
        startX,
        startY,
        startZ,
        colliderRadius: targetRadius,
        maxSpeed: Math.max(0.5, curComp.finalSpeed),
        hasGravity: Boolean(target.hasGravity),
        hasVerticalVelocity: Boolean(target.hasVerticalVelocity),
        visualShape: target.visualShape,
      },
      curComp.finalAngle,
      arena,
      {
        entities: arena.entities ? [...(arena.entities as GameObject[]), character] : [character],
        ignoreEntities: [target],
        restitution: target.bounceModule?.enabled ? target.bounceModule.getBounceMod(target.properties) : 0.15,
        verticalBounce: target.bounceModule?.enabled ? target.bounceModule.verticalBounce : false,
        groundDecel: decel,
        powerChargeProgress: chargeProgress,
        maxPossibleSpeed: Math.max(0.5, maxComp.finalSpeed),
      }
    );
    (traj as any).isGroundShove = true;

    // Mirror executeShove's exact energy / exhaustion check so the player sees immediately if the shove won't fire
    const pool = character.energyPool;
    const grappleConsumesEnergy = character.grappleModule ? character.grappleModule.consumesEnergy : true;
    if (grappleConsumesEnergy && pool && pool.enabled) {
      const allowPartial = character.grappleModule ? character.grappleModule.allowPartialPower : false;
      const curStamina = pool.getCurrentStamina(character.properties);
      const curPool = pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(character.properties);
      const availJ = Math.max(0, Math.min(curStamina, curPool));
      if (pool.isExhausted) {
        (traj as any).insufficientEnergy = true;
        (traj as any).insufficientEnergyReason = "EXHAUSTED";
        (traj as any).demandedEnergyJ = curKin.demandedMetabolicJoules;
        (traj as any).availableEnergyJ = availJ;
      } else if (
        (!allowPartial && !pool.canSatisfyFullEnergy(curKin.demandedMetabolicJoules, 0.05, character.properties)) ||
        availJ <= 0.05
      ) {
        (traj as any).insufficientEnergy = true;
        (traj as any).insufficientEnergyReason = "LOW ENERGY";
        (traj as any).demandedEnergyJ = curKin.demandedMetabolicJoules;
        (traj as any).availableEnergyJ = availJ;
      }
    }

    character.activeTrajectory = traj as TrajectoryCalculation;
  }

  /**
   * Executes a grounded shove / push on the grappled target along the aim angle or character facing angle
   */
  public static executeShove(
    character: Character,
    aimAngle?: number,
    chargeProgress: number = 1.0
  ): boolean {
    const target = character.grappledTarget;
    if (!target) return false;

    const angle = aimAngle !== undefined ? aimAngle : (character.shoveAimAngle ?? character.facingAngle ?? 0);

    const { shoveSpeed, recoilSpeed, demandedMetabolicJoules } =
      GrappleCapability.calculateShoveKinematics(character, target, chargeProgress);

    const pool = character.energyPool;
    const consumesEnergy = character.grappleModule ? character.grappleModule.consumesEnergy : true;
    const allowPartial = character.grappleModule ? character.grappleModule.allowPartialPower : false;

    let energyFraction = 1.0;
    if (consumesEnergy && pool && pool.enabled) {
      if (pool.isExhausted) {
        pool.notifyInsufficientEnergy({
          abilityId: "grapple",
          demandedAmount: demandedMetabolicJoules,
          isBurst: true,
          registry: character.properties,
        });
        character.isChargingShove = false;
        character.shoveChargeStartTime = null;
        character.shoveChargeProgress = 0;
        character.activeTrajectory = null;
        return false;
      }
      if (!allowPartial && !pool.canSatisfyFullEnergy(demandedMetabolicJoules, 0.05, character.properties)) {
        pool.notifyInsufficientEnergy({
          abilityId: "grapple",
          demandedAmount: demandedMetabolicJoules,
          isBurst: true,
          registry: character.properties,
        });
        character.isChargingShove = false;
        character.shoveChargeStartTime = null;
        character.shoveChargeProgress = 0;
        character.activeTrajectory = null;
        return false;
      }
      const burstRes = pool.requestInstantBurst({
        abilityId: "grapple",
        demandedJoules: demandedMetabolicJoules,
        allowPartialPower: allowPartial,
        registry: character.properties,
      });
      if (!burstRes.granted || burstRes.grantedJoules <= 0.001 || (!allowPartial && burstRes.fraction < 1.0)) {
        character.isChargingShove = false;
        character.shoveChargeStartTime = null;
        character.shoveChargeProgress = 0;
        character.activeTrajectory = null;
        return false;
      }
      energyFraction = burstRes.fraction;
    }

    // Kinetic energy scales with v^2, so speed scales with sqrt(energyFraction)
    const speedScale = Math.sqrt(Math.max(0, energyFraction));
    const effShoveSpeed = shoveSpeed * speedScale;
    const effRecoilSpeed = recoilSpeed * speedScale;

    // Release the grapple first, then apply shove velocity and knockback window
    character.activeTrajectory = null;
    const wasHeldByTarget = Boolean(character.isHeld && character.heldBy === target);
    GrappleCapability.releaseGrapple(character);
    if (wasHeldByTarget) {
      const holder = target as unknown as { unhold?: () => GameObject | null; heldObject?: GameObject | null };
      if (typeof holder.unhold === "function") {
        holder.unhold();
      } else {
        holder.heldObject = null;
        character.isHeld = false;
        character.heldBy = null;
      }
    }

    // Compensate for target's current velocity so the shove steers along the aimed direction
    const comp = GrappleCapability.resolveCompensatedShoveVelocity(
      target.velocity.x,
      target.velocity.y,
      angle,
      effShoveSpeed
    );
    target.velocity.x = comp.finalVx;
    target.velocity.y = comp.finalVy;
    target.lastThrower = character;
    target.originalThrower = character;
    recordHostileImpulse(target, getCanonicalEntityId(character));
    target.wakeUp();
    target.applyKnockbackWindow(800);

    // Symmetrical recoil on character strictly opposite the actual impulse applied
    character.velocity.x -= comp.impulseDirX * effRecoilSpeed;
    character.velocity.y -= comp.impulseDirY * effRecoilSpeed;

    return true;
  }

  /**
   * Updates active grapple leash constraints, tug-of-war position relaxation, and breakout snapping
   */
  public static updateGrapple(character: Character, _dt: number, _arena?: Arena): void {
    const target = character.grappledTarget;
    if (!target) return;

    // Target cleanup check
    if (target === character) {
      GrappleCapability.releaseGrapple(character);
      return;
    }
    if (target.isHeld && target.heldBy !== character) {
      GrappleCapability.releaseGrapple(character);
      return;
    }
    if ((target as any).isDying) {
      GrappleCapability.releaseGrapple(character);
      return;
    }
    if (!(target as any).grappledBy) {
      (target as any).grappledBy = character;
    }

    const reach = character.grappleModule
      ? character.grappleModule.grappleReachProp.get(character.properties)
      : 1.3;
    const breakoutRatio = character.grappleModule
      ? character.grappleModule.breakoutDistanceRatioProp.get(character.properties)
      : 1.4;
    const maxBreakoutDist = reach * breakoutRatio;

    const dx = target.position.x - character.position.x;
    const dy = target.position.y - character.position.y;
    const dz = target.position.z - character.position.z;
    const dist = Math.hypot(dx, dy, dz);

    // Option A Breakout: Distance exceeds this grappler's breakout threshold -> this grip snaps!
    // On authoritative server entities, tolerate transient 1-2 tick RTT spikes & initial attach latency.
    // On online remote players, never prematurely snap locally (authoritative priority disconnect events govern).
    const isOnlineClient = Boolean((character as any)._isInOnlineMode) && !(character as any).isServerEntity;
    const isOnlineRemote = isOnlineClient && (Boolean((character as any).isRemotePlayer) || character.controllerType === "remote");

    if ((character as any).isServerEntity) {
      const serverBreakoutDist = maxBreakoutDist * 1.15;
      const inAttachGrace = performance.now() - ((character as any)._grappleAttachedAtMs ?? 0) < 180;
      if (dist > maxBreakoutDist * 1.5 || (!inAttachGrace && dist > maxBreakoutDist * 1.4)) {
        GrappleCapability.releaseGrapple(character);
        return;
      }
      if (!inAttachGrace && dist > serverBreakoutDist) {
        const ticks = ((character as any)._grappleOverstretchTicks ?? 0) + 1;
        (character as any)._grappleOverstretchTicks = ticks;
        if (ticks >= 3) {
          GrappleCapability.releaseGrapple(character);
          return;
        }
      } else {
        (character as any)._grappleOverstretchTicks = 0;
      }
    } else if (!isOnlineRemote) {
      const clientBreakoutDist = isOnlineClient ? maxBreakoutDist * 1.25 : maxBreakoutDist;
      if (dist > clientBreakoutDist) {
        GrappleCapability.releaseGrapple(character);
        return;
      }
    }

    // While carried directly in target's hands, avoid tug-of-war pulling against the carrier's hand transform
    if (character.isHeld && character.heldBy === target) {
      return;
    }

    // Mutual grapple: shorter grapple reach governs the primary leash until that grip breaks or disconnects.
    const isMutualGrapple = (target as any).grappledTarget === character;
    let effectiveReach = reach;
    if (isMutualGrapple) {
      const otherReach = (target as any).grappleModule
        ? (target as any).grappleModule.grappleReachProp.get((target as any).properties)
        : 1.3;
      effectiveReach = Math.min(reach, otherReach);
      // Solve the mutual leash constraint once per tick from the primary (shorter-reach) owner
      const isPrimaryLeashOwner =
        reach < otherReach - 1e-6 ||
        (Math.abs(reach - otherReach) <= 1e-6 && character.id < target.id);
      if (!isPrimaryLeashOwner) {
        return;
      }
    }

    // Leash constraint: If dist > effectiveReach, enforce two-way tug-of-war along the leash normal
    if (dist > effectiveReach && dist > 0.001) {
      const overExtension = dist - effectiveReach;
      const nx = dx / dist;
      const ny = dy / dist;

      // Inverse masses dictate how much each body moves to satisfy the constraint
      const charMass = Math.max(0.2, character.hasMass ? character.mass : 1.2);
      const targetMass = Math.max(0.2, target.hasMass ? target.mass : 1.0);
      const wChar = 1.0 / charMass;
      const wTarget = 1.0 / targetMass;
      const invSum = wChar + wTarget;

      const fractionChar = wChar / invSum;
      const fractionTarget = wTarget / invSum;

      // Position correction
      character.position.x += nx * overExtension * fractionChar;
      character.position.y += ny * overExtension * fractionChar;
      target.position.x -= nx * overExtension * fractionTarget;
      target.position.y -= ny * overExtension * fractionTarget;

      // Dampen separating relative velocity along the leash
      const relVx = target.velocity.x - character.velocity.x;
      const relVy = target.velocity.y - character.velocity.y;
      const separatingSpeed = relVx * nx + relVy * ny;

      if (separatingSpeed > 0) {
        const restitution = 0.0; // Inelastic leash
        const deltaV = (1.0 + restitution) * separatingSpeed;

        character.velocity.x += nx * deltaV * fractionChar;
        character.velocity.y += ny * deltaV * fractionChar;
        target.velocity.x -= nx * deltaV * fractionTarget;
        target.velocity.y -= ny * deltaV * fractionTarget;
      }
    }
  }
}
