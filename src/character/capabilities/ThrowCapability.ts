import type { Character, AnticipatedModifier } from "../Character.js";
import type { Arena } from "../../engine/Arena.js";
import type { GameObject, Vector2D } from "../../engine/GameObject.js";
import type { TrajectoryCalculation } from "../ThrowModule.js";
import type { ThrowControlBlock } from "../../input/schema/ControlSchemaTypes.js";
import { BallisticTrajectorySolver } from "../BallisticTrajectorySolver.js";

/**
 * Isolated 1-to-1 capability slice for Object Holding & Ballistic Throwing.
 * Encapsulates throw energy preview, trajectory calculation orchestration,
 * and held-object wall clearance math without modifying Tier 2 ThrowModule.ts.
 */
export class ThrowCapability {
  public static getAnticipatedModifier(char: Character): AnticipatedModifier | null {
    const activeThrownObj = char.heldObject || (char.isTelekineticObjectControl ? char.telekineticTarget : null);
    if (
      !char.isVomitAiming &&
      char.activeTrajectory &&
      activeThrownObj &&
      (char.heldObject
        ? (char.throwModule && char.throwModule.enabled && char.throwModule.consumesEnergy)
        : (char.telekinesisModule && char.telekinesisModule.enabled && char.telekinesisModule.consumesEnergy))
    ) {
      const launchVel = char.activeTrajectory.launchVel;
      if (launchVel) {
        const heldMass = activeThrownObj.hasMass ? Math.max(0.1, activeThrownObj.mass) : 1.0;
        const actualLaunchSpeed = Math.hypot(launchVel.vx, launchVel.vy, launchVel.vz);
        const mechWorkJoules = 0.5 * heldMass * (actualLaunchSpeed * actualLaunchSpeed);
        const pool = char.energyPool;
        const poolEfficiency = Math.max(0.01, pool ? pool.getMuscleEfficiency(char.properties) : 0.25);
        let metabolicJoules = Math.max(5, mechWorkJoules / poolEfficiency);

        if (pool && pool.enabled) {
          const throwCap = char.heldObject && char.throwModule
            ? char.throwModule.maxPowerProp.get(char.properties) * char.strength
            : (char.telekinesisModule ? Math.max(400, char.telekinesisModule.getMaxPower(char.properties) * 0.75) : 1000);
          const currentStamina = pool.currentStaminaProp.get(char.properties);
          const poolEnergy = pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(char.properties);
          const maxDeliverable = Math.min(
            throwCap,
            currentStamina,
            poolEnergy
          );

          metabolicJoules = Math.min(maxDeliverable, metabolicJoules);

          if (pool.isExhausted || !pool.canSatisfyFullEnergy(metabolicJoules, 0.08, char.properties)) {
            return null;
          }
        }

        return {
          id: "anticipated_throw",
          abilityId: "throw",
          name: "🎯",
          color: char.heldObject ? "#f43f5e" : "#a855f7",
          amount: Math.round(metabolicJoules),
          isBurst: true,
          isPositive: false,
          order: 950,
        };
      }
    }
    return null;
  }

  public static syncHeldObjectTransform(char: Character, arena: Arena): void {
    const visited = new Set<GameObject>([char]);
    let carrier: Character | null = char;
    while (carrier && carrier.heldObject) {
      const held: GameObject = carrier.heldObject;
      if (visited.has(held)) break;
      visited.add(held);

      if (!held.isCharacter && (held as any).facingAngle !== undefined) {
        delete (held as any).facingAngle;
      }
      const heldPos = ThrowCapability.calculateHeldObjectPosition(carrier, arena);
      held.position.x = heldPos.x;
      held.position.y = heldPos.y;
      held.position.z = heldPos.z;
      held.velocity.x = carrier.velocity.x;
      held.velocity.y = carrier.velocity.y;
      held.verticalVelocity = 0;

      carrier = held.isCharacter ? (held as Character) : null;
    }
  }

  public static updateTrajectoryPreview(
    char: Character,
    isAimingInput: boolean,
    aimTargetPos: Vector2D | null,
    canAimThrow: boolean,
    isLaserModeActive: boolean,
    arena: Arena,
    entities?: GameObject[],
    autoLock = false,
    lockedAimPos: Vector2D | null = null,
    aimLockDelta = 0
  ): void {
    const preservedFacing = char.facingAngle;
    char.isAiming = isAimingInput;
    char.aimTarget = isAimingInput ? aimTargetPos : null;

    if (char.isVomitAiming) {
      return;
    }

    // Telekinetic Object Control Mode (holding Alt while floating an object):
    // Draws ballistic throw trajectories starting directly from the floating object's 3D position
    // to the virtual mouse cursor, behaving identically to holding that object in hand.
    if (char.telekineticTarget && char.isTelekineticObjectControl && char.telekinesisModule?.enabled && !char.telekinesisModule.isMovementSuppressed(char)) {
      const tkObj = char.telekineticTarget;
      const isTkGun = Boolean(tkObj.gunModule && tkObj.gunModule.enabled);
      const isTkThrowOverride = isTkGun && Boolean(
        char.isChargingThrow || char.isAimingWallClear || char.isHoldingThrowRelease || char.isTriggerPullThrowing || char.isPowerThrowCharging || char.isAimingTrajectory
      );

      if (!isLaserModeActive && (!isTkGun || isTkThrowOverride) && canAimThrow && isAimingInput && (aimTargetPos || char.throwStyleMode === "power")) {
        const kbmThrowBlkTk = char.controlSchema?.keyboardMouse?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
        const gpThrowBlkTk = char.controlSchema?.gamepad?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
        const touchThrowBlkTk = char.controlSchema?.touch?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
        const throwBlockTk = (char as any)._lastControlDevice === "touch"
          ? (touchThrowBlkTk || kbmThrowBlkTk || gpThrowBlkTk)
          : (char as any)._lastControlDevice === "gamepad"
            ? (gpThrowBlkTk || kbmThrowBlkTk)
            : (kbmThrowBlkTk || gpThrowBlkTk);
        const isPowerStyleTk = char.throwStyleMode === "power";

        // Compute power-capped telekinetic launch speed matching TelekinesisCapability.flingTarget
        const mObj = Math.max(0.2, tkObj.hasMass ? tkObj.mass : 1.0);
        const capWatts = char.telekinesisModule.getMaxPower(char.properties);
        const maxBurstJoules = Math.max(400, capWatts * 0.75);
        const tkConsumesEnergy = Boolean(char.telekinesisModule.consumesEnergy);
        const eff = Math.max(0.01, char.energyPool ? char.energyPool.getMuscleEfficiency(char.properties) : 0.25);
        const availJoules = tkConsumesEnergy && char.energyPool && char.energyPool.enabled && !char.energyPool.infiniteEnergy
          ? Math.min(maxBurstJoules, char.energyPool.getCurrentEnergy(char.properties), char.energyPool.getCurrentStamina(char.properties))
          : maxBurstJoules;
        const maxEnergySpeed = Math.sqrt(Math.max(1.0, (2.0 * availJoules * eff) / mObj));
        const maxTkSpeed = Math.min(
          Math.max(8.0, char.telekinesisModule.getMaxMoveSpeed(char.properties) * 1.45),
          Math.max(4.0, maxEnergySpeed)
        );

        if (isPowerStyleTk) {
          char.isThrowCancelZone = false;
          char.throwChargingTowards = undefined;
          const pMode = throwBlockTk?.powerThrowMode ?? "maxForce";
          let chargeProg = 1.0;
          if (pMode === "chargeToMax" && char.isPowerThrowCharging) {
            const chargeSpeedPct = Math.max(10, throwBlockTk?.powerThrowChargeSpeed ?? 150);
            const now = performance.now();
            const start = char.powerThrowChargeStartTime ?? now;
            chargeProg = Math.min(1.0, Math.max(0.0, ((now - start) / 1000) * (chargeSpeedPct / 100)));
            char.powerThrowChargeProgress = chargeProg;
          } else {
            char.powerThrowChargeProgress = 1.0;
          }
          const minPowerSpeed = Math.min(maxTkSpeed, Math.max(2.5, maxTkSpeed * 0.22));
          const launchSpeed = pMode === "chargeToMax"
            ? minPowerSpeed + (maxTkSpeed - minPowerSpeed) * chargeProg
            : maxTkSpeed;

          let dirAngle = char.powerThrowAimAngle ?? char.facingAngle ?? 0;
          if (char.powerThrowAimAngle === null && aimTargetPos) {
            const hoverScale = arena.visualAltitudeScale ?? 0.5;
            const adx = aimTargetPos.x - tkObj.position.x;
            const ady = aimTargetPos.y - (tkObj.position.y - (tkObj.position.z ?? 0) * hoverScale);
            if (Math.hypot(adx, ady) > 0.05) {
              dirAngle = Math.atan2(ady, adx);
            }
          }

          const g = arena.gravity || 30.0;
          const groundDecel = ThrowCapability.estimateGroundDecel(tkObj, g);
          const tkTraj = BallisticTrajectorySolver.simulatePowerThrowTrajectoryForParams(
            {
              startX: tkObj.position.x,
              startY: tkObj.position.y,
              startZ: Math.max(0.15, tkObj.position.z),
              colliderRadius: tkObj.colliderRadius > 0 ? tkObj.colliderRadius : 0.25,
              maxSpeed: launchSpeed,
              hasGravity: Boolean(tkObj.hasGravity),
              hasVerticalVelocity: Boolean(tkObj.hasVerticalVelocity),
              visualShape: tkObj.visualShape,
            },
            dirAngle,
            arena,
            {
              entities: entities ?? (arena.entities as GameObject[] | undefined),
              ignoreEntities: [char, tkObj],
              restitution: tkObj.bounceModule?.enabled ? tkObj.bounceModule.getBounceMod(tkObj.properties) : 0.2,
              verticalBounce: tkObj.bounceModule?.enabled ? tkObj.bounceModule.verticalBounce : false,
              groundDecel,
              powerChargeProgress: chargeProg,
              maxPossibleSpeed: maxTkSpeed,
            }
          );
          const tkPool = char.energyPool;
          if (tkConsumesEnergy && tkPool && tkPool.enabled) {
            const tkNeedJ = (0.5 * mObj * launchSpeed * launchSpeed) / eff;
            const tkStam = tkPool.getCurrentStamina(char.properties);
            const tkCur = tkPool.infiniteEnergy ? Infinity : tkPool.getCurrentEnergy(char.properties);
            const tkAvail = Math.max(0, Math.min(tkStam, tkCur));
            if (tkPool.isExhausted) {
              (tkTraj as any).insufficientEnergy = true;
              (tkTraj as any).insufficientEnergyReason = "EXHAUSTED";
              (tkTraj as any).demandedEnergyJ = tkNeedJ;
              (tkTraj as any).availableEnergyJ = tkAvail;
            } else if (tkAvail <= 0.5 || !tkPool.canSatisfyFullEnergy(Math.min(maxBurstJoules, Math.max(0.1, tkNeedJ)), 0.08, char.properties)) {
              (tkTraj as any).insufficientEnergy = true;
              (tkTraj as any).insufficientEnergyReason = "LOW ENERGY";
              (tkTraj as any).demandedEnergyJ = tkNeedJ;
              (tkTraj as any).availableEnergyJ = tkAvail;
            }
          }
          char.activeTrajectory = tkTraj;
          return;
        }

        if (!aimTargetPos) {
          char.activeTrajectory = null;
          return;
        }
        const hoverScale = arena.visualAltitudeScale ?? 0.5;
        const cancelRadius = Math.max(0.55, (tkObj.colliderRadius ?? 0.25) + 0.3);
        const aimDx = aimTargetPos.x - tkObj.position.x;
        const aimDy = aimTargetPos.y - (tkObj.position.y - (tkObj.position.z ?? 0) * hoverScale);
        const distToAim = Math.hypot(aimDx, aimDy);

        if (distToAim < cancelRadius) {
          char.activeTrajectory = null;
          char.isThrowCancelZone = true;
          return;
        }
        char.isThrowCancelZone = false;

        const baseParams = {
          startX: tkObj.position.x,
          startY: tkObj.position.y,
          startZ: Math.max(0.15, tkObj.position.z),
          colliderRadius: tkObj.colliderRadius > 0 ? tkObj.colliderRadius : 0.25,
          maxSpeed: maxTkSpeed,
          hasGravity: Boolean(tkObj.hasGravity),
          hasVerticalVelocity: Boolean(tkObj.hasVerticalVelocity),
          visualShape: tkObj.visualShape,
          hasUserSetArcRatio: char.hasUserSetArcRatio,
          savedArcRatio: char.savedArcRatio,
        };

        if (char.isChargingThrow) {
          const clearRes = BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
            { ...baseParams, hasUserSetArcRatio: false },
            aimTargetPos.x,
            aimTargetPos.y,
            arena,
            arena.visualAltitudeScale,
            lockedAimPos
          );
          const startRatio = char.savedArcRatio ?? clearRes.bestRatio ?? clearRes.savedArcRatio ?? 0.5;
          const flattestBlocked = Boolean(clearRes.trajectory?.flattestPoints?.some((pt) => pt.collidesWall));

          const now = performance.now();
          const start = char.throwChargeStartTime ?? now;
          const chargeProgress = Math.min(1.0, Math.max(0, (now - start) / 700));
          char.throwChargeProgress = chargeProgress;

          const targetRatio = flattestBlocked ? 1.0 : 0.0;
          const chargedRatio = startRatio + (targetRatio - startRatio) * chargeProgress;
          char.throwChargingTowards = flattestBlocked ? "steepest" : "flattest";
          char.hasUserSetArcRatio = true;
          char.savedArcRatio = chargedRatio;

          char.activeTrajectory = chargeProgress > 0.001
            ? BallisticTrajectorySolver.calculateTrajectoryFromParams(
              { ...baseParams, hasUserSetArcRatio: true, savedArcRatio: chargedRatio },
              aimTargetPos.x,
              aimTargetPos.y,
              arena,
              arena.visualAltitudeScale,
              lockedAimPos
            )
            : clearRes.trajectory;

          if (char.activeTrajectory) {
            (char.activeTrajectory as any).chargingTowards = char.throwChargingTowards;
          }
        } else if (char.isHoldingThrowRelease || char.isAimingWallClear) {
          char.hasUserSetArcRatio = false;
          char.throwChargingTowards = undefined;
          const res = BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
            { ...baseParams, hasUserSetArcRatio: false },
            aimTargetPos.x,
            aimTargetPos.y,
            arena,
            arena.visualAltitudeScale,
            lockedAimPos
          );
          char.activeTrajectory = res.trajectory;
          char.savedArcRatio = res.bestRatio ?? res.savedArcRatio;
        } else {
          char.throwChargingTowards = undefined;
          const res = BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
            baseParams,
            aimTargetPos.x,
            aimTargetPos.y,
            arena,
            arena.visualAltitudeScale,
            lockedAimPos
          );
          char.activeTrajectory = res.trajectory;
        }
      } else {
        char.activeTrajectory = null;
        if (isTkGun && !isTkThrowOverride && isAimingInput && aimTargetPos) {
          const hoverScale = arena.visualAltitudeScale ?? 0.5;
          const tkGunShootDeadzone = Math.max(1.0, (tkObj.colliderRadius ?? 0.25) + 0.95);
          const distToAim = Math.hypot(aimTargetPos.x - tkObj.position.x, aimTargetPos.y - (tkObj.position.y - (tkObj.position.z ?? 0) * hoverScale));
          char.isThrowCancelZone = distToAim < tkGunShootDeadzone;
        } else {
          char.isThrowCancelZone = false;
        }
        char.throwChargingTowards = undefined;
      }
      return;
    }

    const isHoldingGun = Boolean(char.heldObject?.gunModule && char.heldObject.gunModule.enabled);
    const isThrowOverrideActive = isHoldingGun && Boolean(
      char.isChargingThrow || char.isAimingWallClear || char.isHoldingThrowRelease || char.isTriggerPullThrowing || char.isPowerThrowCharging || char.isAimingTrajectory
    );

    if (
      !isLaserModeActive &&
      (!isHoldingGun || isThrowOverrideActive) &&
      char.heldObject &&
      canAimThrow &&
      char.throwModule &&
      char.throwModule.enabled &&
      char.hasStrength &&
      isAimingInput &&
      (aimTargetPos || char.throwStyleMode === "power")
    ) {
      const kbmThrowBlk = char.controlSchema?.keyboardMouse?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
      const gpThrowBlk = char.controlSchema?.gamepad?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
      const touchThrowBlk = char.controlSchema?.touch?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
      const throwBlock = (char as any)._lastControlDevice === "touch"
        ? (touchThrowBlk || kbmThrowBlk || gpThrowBlk)
        : (char as any)._lastControlDevice === "gamepad"
          ? (gpThrowBlk || kbmThrowBlk)
          : (kbmThrowBlk || gpThrowBlk);

      if (char.throwStyleMode === "power") {
        if ((char as any)._lastControlDevice === "touch" && char.isThrowCancelZone) {
          char.activeTrajectory = null;
          return;
        }
        char.isThrowCancelZone = false;
        char.throwChargingTowards = undefined;
        char.hasUserSetArcRatio = false;
        if (char.throwModule) char.throwModule.hasUserSetArcRatio = false;

        const maxSpeed = char.throwModule.calculateMaxLaunchSpeed(char, char.heldObject);
        const pMode = throwBlock?.powerThrowMode ?? "maxForce";
        let chargeProg = 1.0;
        if (pMode === "chargeToMax" && char.isPowerThrowCharging) {
          const chargeSpeedPct = Math.max(10, throwBlock?.powerThrowChargeSpeed ?? 150);
          const now = performance.now();
          const start = char.powerThrowChargeStartTime ?? now;
          chargeProg = Math.min(1.0, Math.max(0.0, ((now - start) / 1000) * (chargeSpeedPct / 100)));
          char.powerThrowChargeProgress = chargeProg;
        } else {
          char.powerThrowChargeProgress = 1.0;
        }

        const minPowerSpeed = Math.min(maxSpeed, Math.max(2.5, maxSpeed * 0.22));
        const launchSpeed = pMode === "chargeToMax"
          ? minPowerSpeed + (maxSpeed - minPowerSpeed) * chargeProg
          : maxSpeed;

        let dirAngle = char.powerThrowAimAngle ?? char.facingAngle ?? 0;
        if (char.powerThrowAimAngle === null && aimTargetPos) {
          const hoverScale = arena.visualAltitudeScale ?? 0.5;
          const adx = aimTargetPos.x - char.position.x;
          const ady = aimTargetPos.y - (char.position.y - (char.position.z ?? 0) * hoverScale);
          if (Math.hypot(adx, ady) > 0.05) {
            dirAngle = Math.atan2(ady, adx);
          }
        }
        char.facingAngle = dirAngle;

        const heldPos = ThrowCapability.calculateHeldObjectPosition(char, arena);
        const g = arena.gravity || 30.0;
        const groundDecel = ThrowCapability.estimateGroundDecel(char.heldObject, g);

        const powerTraj = BallisticTrajectorySolver.simulatePowerThrowTrajectoryForParams(
          {
            startX: heldPos.x,
            startY: heldPos.y,
            startZ: heldPos.z,
            colliderRadius: char.heldObject.colliderRadius > 0 ? char.heldObject.colliderRadius : 0.26,
            maxSpeed: launchSpeed,
            hasGravity: Boolean(char.heldObject.hasGravity),
            hasVerticalVelocity: Boolean(char.heldObject.hasVerticalVelocity),
            visualShape: char.heldObject.visualShape,
          },
          dirAngle,
          arena,
          {
            entities: entities ?? (arena.entities as GameObject[] | undefined),
            ignoreEntities: [char, char.heldObject],
            restitution: char.heldObject.bounceModule?.enabled ? char.heldObject.bounceModule.getBounceMod(char.heldObject.properties) : 0.2,
            verticalBounce: char.heldObject.bounceModule?.enabled ? char.heldObject.bounceModule.verticalBounce : false,
            groundDecel,
            powerChargeProgress: chargeProg,
            maxPossibleSpeed: maxSpeed,
          }
        );

        // Mirror ThrowModule.throwHeldObject's exact energy / exhaustion refusal checks
        if (char.throwModule.consumesEnergy && char.energyPool && char.energyPool.enabled) {
          const pool = char.energyPool;
          const throwCap = char.throwModule.maxPowerProp.get(char.properties);
          const currentStamina = pool.getCurrentStamina(char.properties);
          const poolEnergy = pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(char.properties);
          const maxDeliverable = Math.min(throwCap * (char.strength ?? 1.0), currentStamina, poolEnergy);
          const heldMass = char.heldObject.hasMass ? Math.max(0.1, char.heldObject.mass) : 1.0;
          const poolEff = Math.max(0.01, pool.getMuscleEfficiency(char.properties));
          const mechWork = 0.5 * heldMass * (launchSpeed * launchSpeed);
          const demandedJ = Math.max(0.1, mechWork / poolEff);
          const metabolicJ = Math.min(maxDeliverable, demandedJ);
          const availJ = Math.max(0, Math.min(currentStamina, poolEnergy));
          if (pool.isExhausted) {
            (powerTraj as any).insufficientEnergy = true;
            (powerTraj as any).insufficientEnergyReason = "EXHAUSTED";
            (powerTraj as any).demandedEnergyJ = demandedJ;
            (powerTraj as any).availableEnergyJ = availJ;
          } else if (
            maxDeliverable <= 0.5 ||
            !pool.canSatisfyFullEnergy(metabolicJ, 0.08, char.properties)
          ) {
            (powerTraj as any).insufficientEnergy = true;
            (powerTraj as any).insufficientEnergyReason = "LOW ENERGY";
            (powerTraj as any).demandedEnergyJ = demandedJ;
            (powerTraj as any).availableEnergyJ = availJ;
          }
        }
        char.activeTrajectory = powerTraj;

        if (char.isSteeringCursor) {
          char.facingAngle = preservedFacing;
        }
        return;
      }

      if (!aimTargetPos) {
        char.activeTrajectory = null;
        return;
      }

      const hoverScale = arena.visualAltitudeScale ?? 0.5;
      const cancelRadius = throwBlock?.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + (char.heldObject?.colliderRadius ?? 0.26) + 0.3);
      const aimDx = aimTargetPos.x - char.position.x;
      const aimDy = aimTargetPos.y - (char.position.y - (char.position.z ?? 0) * hoverScale);
      const distToAim = Math.hypot(aimDx, aimDy);

      // Proximity cancel / minimum throw distance: Do not render trajectory when aiming within character body clearance
      if (distToAim < cancelRadius) {
        char.activeTrajectory = null;
        char.isThrowCancelZone = true;
        if (char.isSteeringCursor) char.facingAngle = preservedFacing;
        return;
      }
      char.isThrowCancelZone = false;

      if (char.isChargingThrow) {

        // Step 1: Baseline lowest energy wall-clearing trajectory calculation
        const clearTraj = ThrowCapability.findLowestEnergyWallClearTrajectory(
          char,
          arena,
          aimTargetPos.x,
          aimTargetPos.y,
          entities,
          autoLock,
          lockedAimPos,
          aimLockDelta
        );

        const startRatio = char.savedArcRatio ?? char.throwModule.savedArcRatio ?? 0.5;
        const flattestBlocked = Boolean(clearTraj?.flattestPoints?.some((pt) => pt.collidesWall));

        // Step 2: Compute charge progress (700ms charge window)
        const now = performance.now();
        const start = char.throwChargeStartTime ?? now;
        const holdMs = Math.max(0, now - start);
        const chargeDurationMs = 700;
        const chargeProgress = Math.min(1.0, holdMs / chargeDurationMs);
        char.throwChargeProgress = chargeProgress;

        // Step 3: Interpolate arc:
        // - If flattest trajectory has no wall collisions -> charge towards 0.0 (flattest / highest speed)
        // - If flattest trajectory is blocked by a wall -> charge towards 1.0 (increase height to loft over wall)
        const targetRatio = flattestBlocked ? 1.0 : 0.0;
        const chargedRatio = startRatio + (targetRatio - startRatio) * chargeProgress;

        char.throwChargingTowards = flattestBlocked ? "steepest" : "flattest";

        char.throwModule.hasUserSetArcRatio = true;
        char.throwModule.savedArcRatio = chargedRatio;
        char.hasUserSetArcRatio = true;
        char.savedArcRatio = chargedRatio;

        // Step 4: Final trajectory calculation with the charged arc ratio
        char.activeTrajectory = (chargeProgress > 0.001)
          ? char.throwModule.calculateTrajectory(
            char,
            aimTargetPos.x,
            aimTargetPos.y,
            arena,
            entities ?? arena.entities,
            arena.visualAltitudeScale,
            autoLock,
            lockedAimPos,
            aimLockDelta
          )
          : clearTraj;

        if (char.activeTrajectory) {
          (char.activeTrajectory as any).chargingTowards = char.throwChargingTowards;
        }
      } else if (char.isHoldingThrowRelease) {
        // Static lowest energy wall-clearing trajectory: compute and show arc, don't change arc height or charge
        char.hasUserSetArcRatio = false;
        if (char.throwModule) {
          char.throwModule.hasUserSetArcRatio = false;
        }
        char.throwChargingTowards = undefined;
        ThrowCapability.findLowestEnergyWallClearTrajectory(
          char,
          arena,
          aimTargetPos.x,
          aimTargetPos.y,
          entities,
          autoLock,
          lockedAimPos,
          aimLockDelta
        );
      } else if (char.isAimingWallClear) {
        ThrowCapability.findLowestEnergyWallClearTrajectory(
          char,
          arena,
          aimTargetPos.x,
          aimTargetPos.y,
          entities,
          autoLock,
          lockedAimPos,
          aimLockDelta
        );
      } else if (char.isTriggerPullThrowing) {

        // Baseline lowest energy wall clear trajectory:
        const clearTraj = ThrowCapability.findLowestEnergyWallClearTrajectory(
          char,
          arena,
          aimTargetPos.x,
          aimTargetPos.y,
          entities,
          autoLock,
          lockedAimPos,
          aimLockDelta
        );

        const startRatio = char.savedArcRatio ?? char.throwModule.savedArcRatio ?? 0.5;
        const flattestBlocked = Boolean(clearTraj?.flattestPoints?.some((pt) => pt.collidesWall));
        const targetRatio = flattestBlocked ? 1.0 : 0.0;
        const f = char.triggerThrowPower ?? 0;
        const scaledRatio = startRatio + (targetRatio - startRatio) * f;

        char.throwChargingTowards = flattestBlocked ? "steepest" : "flattest";
        char.throwModule.hasUserSetArcRatio = true;
        char.throwModule.savedArcRatio = scaledRatio;
        char.hasUserSetArcRatio = true;
        char.savedArcRatio = scaledRatio;

        char.activeTrajectory = (f > 0.001)
          ? char.throwModule.calculateTrajectory(
            char,
            aimTargetPos.x,
            aimTargetPos.y,
            arena,
            entities ?? arena.entities,
            arena.visualAltitudeScale,
            autoLock,
            lockedAimPos,
            aimLockDelta
          )
          : clearTraj;

        if (char.activeTrajectory) {
          (char.activeTrajectory as any).chargingTowards = char.throwChargingTowards;
          (char.activeTrajectory as any).isTriggerPull = true;
          if (clearTraj) {
            (char.activeTrajectory as any).optimalTrajectoryPoints = clearTraj.points;
            (char.activeTrajectory as any).flattestBlocked = flattestBlocked;
          }
        }
      } else {
        char.isThrowCancelZone = false;
        char.throwChargingTowards = undefined;
        if (char.hasUserSetArcRatio && char.savedArcRatio !== undefined) {
          char.throwModule.hasUserSetArcRatio = true;
          char.throwModule.savedArcRatio = char.savedArcRatio;
        } else if (char.throwModule.hasUserSetArcRatio) {
          char.hasUserSetArcRatio = true;
          char.savedArcRatio = char.throwModule.savedArcRatio;
        }
        char.activeTrajectory = char.throwModule.calculateTrajectory(
          char,
          aimTargetPos.x,
          aimTargetPos.y,
          arena,
          entities ?? arena.entities,
          arena.visualAltitudeScale,
          autoLock,
          lockedAimPos,
          aimLockDelta
        );
      }

      if (canAimThrow && lockedAimPos && char.heldObject) {
        const lockDx = lockedAimPos.x - char.position.x;
        const lockDy = lockedAimPos.y - char.position.y;
        if (Math.hypot(lockDx, lockDy) > 0.05) {
          char.facingAngle = Math.atan2(lockDy, lockDx);
          const heldPos = ThrowCapability.calculateHeldObjectPosition(char, arena);
          char.heldObject.position.x = heldPos.x;
          char.heldObject.position.y = heldPos.y;
          char.heldObject.position.z = heldPos.z;
        }
      }
    } else if (
      !isLaserModeActive &&
      !char.heldObject &&
      !char.grappledTarget &&
      !char.telekineticTarget &&
      char.isAutoBarfPreview &&
      canAimThrow &&
      char.throwModule &&
      char.throwModule.enabled &&
      char.hasStrength &&
      isAimingInput &&
      (aimTargetPos || char.throwStyleMode === "power")
    ) {
      const barfSpec = char.autoBarfPreviewSpec;
      if (!barfSpec) {
        char.activeTrajectory = null;
        char.isThrowCancelZone = false;
        char.throwChargingTowards = undefined;
        if (char.isSteeringCursor) {
          char.facingAngle = preservedFacing;
        }
        return;
      }

      const kbmThrowBlk = char.controlSchema?.keyboardMouse?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
      const gpThrowBlk = char.controlSchema?.gamepad?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
      const touchThrowBlk = char.controlSchema?.touch?.blocks?.find((b) => b.type === "throw" && b.enabled) as ThrowControlBlock | undefined;
      const throwBlock = (char as any)._lastControlDevice === "touch"
        ? (touchThrowBlk || kbmThrowBlk)
        : (char as any)._lastControlDevice === "gamepad"
          ? (gpThrowBlk || kbmThrowBlk)
          : (kbmThrowBlk || gpThrowBlk);

      const virtualBarfObj = {
        hasMass: true,
        mass: barfSpec.globMass,
        colliderRadius: barfSpec.globRadius,
        hasVerticalPosition: barfSpec.hasVerticalPosition,
      } as unknown as GameObject;

      const maxSpeed = char.throwModule.calculateMaxLaunchSpeed(char, virtualBarfObj);

      if (char.throwStyleMode === "power") {
        char.isThrowCancelZone = false;
        char.throwChargingTowards = undefined;
        char.hasUserSetArcRatio = false;
        char.throwModule.hasUserSetArcRatio = false;
        char.powerThrowChargeProgress = 1.0;

        let dirAngle = char.powerThrowAimAngle ?? char.facingAngle ?? 0;
        if (char.powerThrowAimAngle === null && aimTargetPos) {
          const hoverScale = arena.visualAltitudeScale ?? 0.5;
          const adx = aimTargetPos.x - char.position.x;
          const ady = aimTargetPos.y - (char.position.y - (char.position.z ?? 0) * hoverScale);
          if (Math.hypot(adx, ady) > 0.05) {
            dirAngle = Math.atan2(ady, adx);
          }
        }
        char.facingAngle = dirAngle;

        const heldPos = ThrowCapability.calculateHeldObjectPosition(char, arena, virtualBarfObj);
        const powerTraj = BallisticTrajectorySolver.simulatePowerThrowTrajectoryForParams(
          {
            startX: heldPos.x,
            startY: heldPos.y,
            startZ: heldPos.z,
            colliderRadius: barfSpec.globRadius,
            maxSpeed,
            hasGravity: barfSpec.hasGravity,
            hasVerticalVelocity: barfSpec.hasVerticalVelocity,
            visualShape: barfSpec.visualShape,
          },
          dirAngle,
          arena,
          {
            entities: entities ?? (arena.entities as GameObject[] | undefined),
            ignoreEntities: [char],
            restitution: barfSpec.restitution,
            verticalBounce: barfSpec.verticalBounce,
            groundDecel: barfSpec.groundDecel,
            powerChargeProgress: 1.0,
            maxPossibleSpeed: maxSpeed,
          }
        );

        if (powerTraj && char.throwModule.consumesEnergy && char.energyPool && char.energyPool.enabled) {
          const pool = char.energyPool;
          const throwCap = char.throwModule.maxPowerProp.get(char.properties);
          const currentStamina = pool.getCurrentStamina(char.properties);
          const poolEnergy = pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(char.properties);
          const maxDeliverable = Math.min(throwCap * (char.strength ?? 1.0), currentStamina, poolEnergy);
          const poolEff = Math.max(0.01, pool.getMuscleEfficiency(char.properties));
          const mechWork = 0.5 * barfSpec.globMass * (maxSpeed * maxSpeed);
          const demandedJ = Math.max(0.1, mechWork / poolEff);
          const metabolicJ = Math.min(maxDeliverable, demandedJ);
          const availJ = Math.max(0, Math.min(currentStamina, poolEnergy));
          if (pool.isExhausted) {
            (powerTraj as any).insufficientEnergy = true;
            (powerTraj as any).insufficientEnergyReason = "EXHAUSTED";
            (powerTraj as any).demandedEnergyJ = demandedJ;
            (powerTraj as any).availableEnergyJ = availJ;
          } else if (
            maxDeliverable <= 0.5 ||
            !pool.canSatisfyFullEnergy(metabolicJ, 0.08, char.properties)
          ) {
            (powerTraj as any).insufficientEnergy = true;
            (powerTraj as any).insufficientEnergyReason = "LOW ENERGY";
            (powerTraj as any).demandedEnergyJ = demandedJ;
            (powerTraj as any).availableEnergyJ = availJ;
          }
        }
        char.activeTrajectory = powerTraj;

        if (char.isSteeringCursor) {
          char.facingAngle = preservedFacing;
        }
        return;
      }

      if (!aimTargetPos) {
        char.activeTrajectory = null;
        if (char.isSteeringCursor) {
          char.facingAngle = preservedFacing;
        }
        return;
      }

      const hoverScale = arena.visualAltitudeScale ?? 0.5;
      const cancelRadius = throwBlock?.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + barfSpec.globRadius + 0.3);
      const aimDx = aimTargetPos.x - char.position.x;
      const aimDy = aimTargetPos.y - (char.position.y - (char.position.z ?? 0) * hoverScale);
      const distToAim = Math.hypot(aimDx, aimDy);

      if (distToAim < cancelRadius) {
        char.activeTrajectory = null;
        char.isThrowCancelZone = true;
        if (char.isSteeringCursor) {
          char.facingAngle = preservedFacing;
        }
        return;
      }
      char.isThrowCancelZone = false;
      char.throwChargingTowards = undefined;

      const faceTarget = lockedAimPos ?? aimTargetPos;
      const faceDx = faceTarget.x - char.position.x;
      const faceDy = faceTarget.y - char.position.y;
      if (Math.hypot(faceDx, faceDy) > 0.05) {
        char.facingAngle = Math.atan2(faceDy, faceDx);
      }

      const heldPos = ThrowCapability.calculateHeldObjectPosition(char, arena, virtualBarfObj);
      char.activeTrajectory = BallisticTrajectorySolver.calculateTrajectoryFromParams(
        {
          startX: heldPos.x,
          startY: heldPos.y,
          startZ: heldPos.z,
          colliderRadius: barfSpec.globRadius,
          maxSpeed,
          hasGravity: barfSpec.hasGravity,
          hasVerticalVelocity: barfSpec.hasVerticalVelocity,
          visualShape: barfSpec.visualShape,
          hasUserSetArcRatio: char.hasUserSetArcRatio,
          savedArcRatio: char.savedArcRatio,
        },
        aimTargetPos.x,
        aimTargetPos.y,
        arena,
        arena.visualAltitudeScale,
        lockedAimPos
      );

      if (char.isSteeringCursor) {
        char.facingAngle = preservedFacing;
      }
      return;
    } else {
      char.activeTrajectory = null;
      char.isThrowCancelZone = false;
      char.throwChargingTowards = undefined;
    }

    if (char.isSteeringCursor) {
      char.facingAngle = preservedFacing;
    }
  }

  public static estimateGroundDecel(obj: GameObject, gravity: number): number {
    const g = Math.max(1, gravity || 30.0);
    if (obj.rollModule && obj.rollModule.enabled) {
      const rr = Math.max(0.02, obj.rollModule.rollResistance ?? 0.25);
      return g * rr;
    }
    if (obj.frictionModule && obj.frictionModule.enabled) {
      const mu = Math.max(0.05, obj.frictionModule.getDynamicFrictionMod(obj.properties) || obj.frictionModule.getStaticFrictionMod(obj.properties) || 0.42);
      return g * mu;
    }
    return g * 0.3;
  }

  public static calculateHeldObjectPosition(
    char: Character,
    arena?: Arena,
    targetObjOverride?: GameObject | null
  ): { x: number; y: number; z: number } {
    const heldObj = targetObjOverride ?? char.heldObject;
    if (!heldObj) {
      return { x: char.position.x, y: char.position.y, z: char.position.z };
    }

    const defaultHandDist = char.colliderRadius + heldObj.colliderRadius * 0.5 + 0.08;
    const dirX = Math.cos(char.facingAngle);
    const dirY = Math.sin(char.facingAngle);
    const heldZ = heldObj.hasVerticalPosition ? (char.position.z + 0.45) : 0;

    if (!arena || char.position.z >= arena.wallHeight) {
      return {
        x: char.position.x + dirX * defaultHandDist,
        y: char.position.y + dirY * defaultHandDist,
        z: heldZ,
      };
    }

    const objRadius = heldObj.colliderRadius > 0 ? heldObj.colliderRadius : 0.26;
    const safetyMargin = 0.12;
    const requiredClearance = objRadius + safetyMargin;
    const extraThrowClearback = 0.08;

    let minHitDistance = Infinity;

    for (const wall of arena.walls) {
      const x1 = wall.x;
      const x2 = wall.x + wall.width;
      const y1 = wall.y;
      const y2 = wall.y + wall.height;
      const R = requiredClearance;

      if (dirX > 0.0001 && char.position.x < x1 - R) {
        const t = (x1 - R - char.position.x) / dirX;
        if (t > 0 && t < minHitDistance) {
          const hitY = char.position.y + t * dirY;
          if (hitY >= y1 && hitY <= y2) minHitDistance = t;
        }
      }
      if (dirX < -0.0001 && char.position.x > x2 + R) {
        const t = (x2 + R - char.position.x) / dirX;
        if (t > 0 && t < minHitDistance) {
          const hitY = char.position.y + t * dirY;
          if (hitY >= y1 && hitY <= y2) minHitDistance = t;
        }
      }
      if (dirY > 0.0001 && char.position.y < y1 - R) {
        const t = (y1 - R - char.position.y) / dirY;
        if (t > 0 && t < minHitDistance) {
          const hitX = char.position.x + t * dirX;
          if (hitX >= x1 && hitX <= x2) minHitDistance = t;
        }
      }
      if (dirY < -0.0001 && char.position.y > y2 + R) {
        const t = (y2 + R - char.position.y) / dirY;
        if (t > 0 && t < minHitDistance) {
          const hitX = char.position.x + t * dirX;
          if (hitX >= x1 && hitX <= x2) minHitDistance = t;
        }
      }

      const corners: Array<{ kx: number; ky: number; isExterior: (px: number, py: number) => boolean }> = [
        { kx: x1, ky: y1, isExterior: (px, py) => px <= x1 && py <= y1 },
        { kx: x2, ky: y1, isExterior: (px, py) => px >= x2 && py <= y1 },
        { kx: x1, ky: y2, isExterior: (px, py) => px <= x1 && py >= y2 },
        { kx: x2, ky: y2, isExterior: (px, py) => px >= x2 && py >= y2 },
      ];

      for (const corner of corners) {
        const wx = char.position.x - corner.kx;
        const wy = char.position.y - corner.ky;
        const B = 2 * (dirX * wx + dirY * wy);
        const C_quad = wx * wx + wy * wy - R * R;
        const disc = B * B - 4 * C_quad;

        if (disc >= 0) {
          const sqrtDisc = Math.sqrt(disc);
          const t1 = (-B - sqrtDisc) * 0.5;
          if (t1 > 0 && t1 < minHitDistance) {
            const px = char.position.x + t1 * dirX;
            const py = char.position.y + t1 * dirY;
            if (corner.isExterior(px, py)) {
              minHitDistance = t1;
            }
          }
        }
      }
    }

    let safeDistance = defaultHandDist;
    if (minHitDistance < Infinity) {
      safeDistance = Math.max(0, Math.min(defaultHandDist, minHitDistance - extraThrowClearback));
    }

    let targetX = char.position.x + dirX * safeDistance;
    let targetY = char.position.y + dirY * safeDistance;

    for (let iter = 0; iter < 3; iter++) {
      let adjusted = false;
      for (const wall of arena.walls) {
        const closestX = Math.max(wall.x, Math.min(targetX, wall.x + wall.width));
        const closestY = Math.max(wall.y, Math.min(targetY, wall.y + wall.height));
        const dx = targetX - closestX;
        const dy = targetY - closestY;
        const distSq = dx * dx + dy * dy;
        if (distSq < objRadius * objRadius) {
          adjusted = true;
          const dist = Math.sqrt(distSq);
          if (dist > 0.0001) {
            targetX += (dx / dist) * (objRadius + 0.02 - dist);
            targetY += (dy / dist) * (objRadius + 0.02 - dist);
          } else {
            targetX = char.position.x;
            targetY = char.position.y;
          }
        }
      }
      if (!adjusted) break;
    }

    return { x: targetX, y: targetY, z: heldZ };
  }

  /**
   * Calculates the lowest energy trajectory that does not collide with any wall, if one exists.
   * If the base optimal trajectory is already collision-free, it is returned directly.
   * Otherwise, samples candidate arc ratios to find the trajectory that reaches the target
   * without colliding with a wall while minimizing launch kinetic energy.
   * If no wall-clearing trajectory exists, falls back to the baseline optimal trajectory.
   */
  public static findLowestEnergyWallClearTrajectory(
    char: Character,
    arena: Arena,
    aimTargetX: number,
    aimTargetY: number,
    entities?: GameObject[],
    autoLock = false,
    lockedAimPos: Vector2D | null = null,
    aimLockDelta = 0
  ): TrajectoryCalculation | null {
    return BallisticTrajectorySolver.findLowestEnergyWallClearForCharacterThrow(
      char,
      arena,
      aimTargetX,
      aimTargetY,
      entities,
      autoLock,
      lockedAimPos,
      aimLockDelta
    );
  }
}
