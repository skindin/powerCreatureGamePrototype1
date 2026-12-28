/**
 * ServerReliableActionProcessor.ts
 *
 *TIER 2 (Protected) Module:
 * Extracted from ServerGameSimulation.ts:
 * Authoritatively processes high-priority reliable action commands (pickup, drop, throw, punch).
 * Idempotent: Deduplicates actions so retransmissions are acknowledged without re-executing.
 * Stamps `_lastServerThrowTime` on throw execution so raw telemetry packets never override a throw.
 */

import type { ServerGameSimulation } from "../ServerGameSimulation.js";
import type { ReliableActionCommand } from "../../engine/physics/StateHistoryBuffer.js";
import { Character } from "../../character/Character.js";
import { GameObject } from "../../engine/GameObject.js";
import { GrabIntentArbiter } from "../../character/capabilities/GrabIntentArbiter.js";
import { GrappleCapability } from "../../character/capabilities/GrappleCapability.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import { FlightCapability } from "../../character/capabilities/FlightCapability.js";
import { VomitCapability } from "../../character/capabilities/VomitCapability.js";
import { EnergyGrowthCapability } from "../../character/capabilities/EnergyGrowthCapability.js";
import { ServerObjectSync } from "./ServerObjectSync.js";

export class ServerReliableActionProcessor {
  /**
   * Authoritatively processes high-priority reliable action commands (pickup, drop, throw, punch).
   */
  public static processReliableActions(
    sim: ServerGameSimulation,
    actions: ReliableActionCommand[],
    processedActionIds: Set<string>,
    recentAckedActionIds: string[]
  ): string[] {
    const newlyAcked: string[] = [];

    for (const act of actions) {
      newlyAcked.push(act.actionId);
      if (!recentAckedActionIds.includes(act.actionId)) {
        recentAckedActionIds.push(act.actionId);
        if (recentAckedActionIds.length > 100) {
          recentAckedActionIds.shift();
        }
      }

      // Idempotency: skip if already processed
      if (processedActionIds.has(act.actionId)) {
        continue;
      }
      processedActionIds.add(act.actionId);
      if (processedActionIds.size > 2000) {
        const first = processedActionIds.values().next().value;
        if (first) processedActionIds.delete(first);
      }

      // Execute authoritative action
      let char = sim.characters.get(act.playerId || "keyboard");
      if (!char && act.playerId) {
        char = sim.allCharacters.find(
          (c) => c.playerId === act.playerId ||
                 (c as any).serverCharId === act.playerId ||
                 c.id === act.playerId
        );
      }
      if (!char && !act.playerId && sim.allCharacters.length === 1) {
        char = sim.allCharacters[0];
      }
      if (!char) continue;

      const findTargetById = (id?: string): GameObject | undefined => {
        if (!id) return undefined;
        return (
          sim.objects.find((o) => o.id === id) ||
          sim.allCharacters.find(
            (c) =>
              c !== char &&
              (c.id === id || c.playerId === id || (c as any).serverCharId === id)
          )
        );
      };

      const actType = act.type as string;
      const actAny = act as any;
      const applyBoundedReleasePos = (ent: GameObject, maxOffset: number, useCharHandFallback: boolean): void => {
        const hasDropXY =
          typeof actAny.dropX === "number" && Number.isFinite(actAny.dropX) &&
          typeof actAny.dropY === "number" && Number.isFinite(actAny.dropY);
        if (!hasDropXY && !useCharHandFallback) return;
        const fallbackPos = useCharHandFallback
          ? char.calculateHeldObjectPosition(sim.arena)
          : { x: ent.position.x, y: ent.position.y, z: ent.position.z };
        let targetX = fallbackPos.x;
        let targetY = fallbackPos.y;
        let targetZ = fallbackPos.z;
        if (hasDropXY) {
          const dx = actAny.dropX - char.position.x;
          const dy = actAny.dropY - char.position.y;
          const dist = Math.hypot(dx, dy);
          if (dist <= maxOffset) {
            targetX = actAny.dropX;
            targetY = actAny.dropY;
          } else if (dist > 0.0001) {
            targetX = char.position.x + (dx / dist) * maxOffset;
            targetY = char.position.y + (dy / dist) * maxOffset;
          }
          if (typeof actAny.dropZ === "number" && Number.isFinite(actAny.dropZ)) {
            targetZ = Math.max(0, Math.min(8, actAny.dropZ));
          }
        }
        ServerObjectSync.applyBoundedPositionWithWallSweep(ent, targetX, targetY, targetZ, sim.arena);
        if ((ent as any).hasVerticalPosition !== false) {
          ent.position.z = Math.max(0, Math.min(8, targetZ));
        }
      };
      const applyBoundedReleaseVel = (ent: GameObject): void => {
        if (
          typeof actAny.dropVx === "number" && Number.isFinite(actAny.dropVx) &&
          typeof actAny.dropVy === "number" && Number.isFinite(actAny.dropVy)
        ) {
          const maxSpeed = Math.max(12, Math.hypot(char.velocity.x, char.velocity.y) + 4);
          const speed = Math.hypot(actAny.dropVx, actAny.dropVy);
          if (speed <= maxSpeed) {
            ent.velocity.x = actAny.dropVx;
            ent.velocity.y = actAny.dropVy;
          } else if (speed > 0.0001) {
            ent.velocity.x = (actAny.dropVx / speed) * maxSpeed;
            ent.velocity.y = (actAny.dropVy / speed) * maxSpeed;
          }
          if (typeof actAny.dropVz === "number" && Number.isFinite(actAny.dropVz) && (ent as any).hasVerticalVelocity) {
            ent.verticalVelocity = Math.max(-maxSpeed, Math.min(maxSpeed, actAny.dropVz));
          }
        }
      };
      const applyRollStateFromAction = (ent: GameObject): void => {
        if (!ent.rollModule) return;
        if (
          typeof actAny.qx === "number" && Number.isFinite(actAny.qx) &&
          typeof actAny.qy === "number" && Number.isFinite(actAny.qy) &&
          typeof actAny.qz === "number" && Number.isFinite(actAny.qz) &&
          typeof actAny.qw === "number" && Number.isFinite(actAny.qw)
        ) {
          const qMag = Math.hypot(actAny.qx, actAny.qy, actAny.qz, actAny.qw);
          if (qMag > 1e-5) {
            ent.rollModule.orientation.x = actAny.qx / qMag;
            ent.rollModule.orientation.y = actAny.qy / qMag;
            ent.rollModule.orientation.z = actAny.qz / qMag;
            ent.rollModule.orientation.w = actAny.qw / qMag;
          }
        }
        if (
          typeof actAny.angX === "number" && Number.isFinite(actAny.angX) &&
          typeof actAny.angY === "number" && Number.isFinite(actAny.angY) &&
          typeof actAny.angZ === "number" && Number.isFinite(actAny.angZ)
        ) {
          ent.rollModule.angularVelocity.x = actAny.angX;
          ent.rollModule.angularVelocity.y = actAny.angY;
          ent.rollModule.angularVelocity.z = actAny.angZ;
        }
        ent.rollModule.lastContactRadius =
          typeof actAny.lastContactRadius === "number" && Number.isFinite(actAny.lastContactRadius)
            ? actAny.lastContactRadius
            : ent.rollModule.getContactRadius(ent.colliderRadius, ent.properties);
      };
      const syncSurfaceHeightAtPos = (ent: GameObject): void => {
        const r = ent.hasCollider ? ent.colliderRadius : 0.35;
        const supWall = sim.arena.getSupportingWall(ent.position.x, ent.position.y, r);
        ent.supportingSurfaceHeight =
          supWall && ent.position.z >= supWall.wallHeight - 0.05 ? supWall.wallHeight : 0;
      };
      const reconcileBarfBallBeforeRelease = (target: GameObject | null | undefined): void => {
        (char as any)._serverVomitDepositActive = false;
        char.isVomitDepositing = false;
        (char as any)._serverEatingActive = false;
        char.isUsingItem = false;
        if (
          target &&
          target.id.startsWith("vomit_glob_") &&
          typeof actAny.barfBallEnergy === "number" &&
          Number.isFinite(actAny.barfBallEnergy)
        ) {
          VomitCapability.reconcileServerBarfBallEnergy(char, target, actAny.barfBallEnergy, sim.arena);
          EnergyGrowthCapability.tick(char);
        }
      };

      if (actType === "pickup") {
        if (char.isDying || (char as any).isAwaitingRespawn) continue;
        if (
          !char.heldObject &&
          !char.grappledTarget &&
          !char.telekineticTarget &&
          act.targetObjectId
        ) {
          const target = findTargetById(act.targetObjectId);
          if (
            target &&
            (!target.isHeld || target.heldBy === char) &&
            (!(target as any).grappledBy || (target as any).grappledBy === char) &&
            (!(target as any).telekinesedBy || (target as any).telekinesedBy === char)
          ) {
            let itemToHold = target;
            if (target.spawnerModule && target.spawnerModule.enabled) {
              const clone = target.spawnerModule.triggerClone(target, sim.arena, sim.objects);
              if (clone) itemToHold = clone;
            }
            const grabRes = GrabIntentArbiter.executeGrab(char, itemToHold, sim.arena.wallHeight);
            let mode = grabRes.mode;
            if (!grabRes.success) {
              // Network latency reach tolerance (up to 1.45x reach, using continuous swept 3D closest approach)
              const approach = GrabIntentArbiter.computeSweptGrabApproach(char, itemToHold, sim.arena.wallHeight);
              const dist3D = approach.minDist3D;
              const basePickupReach = char.pickupModule?.enabled
                ? char.pickupModule.pickupReachProp.get(char.properties)
                : 0;
              const baseGrappleReach = char.grappleModule?.enabled
                ? char.grappleModule.getGrappleReach(char.properties)
                : 0;
              const baseTkReach = char.telekinesisModule?.enabled
                ? char.telekinesisModule.getTelekinesisReach(char.properties)
                : 0;
              const maxToleranceReach = Math.max(basePickupReach, baseGrappleReach, baseTkReach) * 1.45;
              if (dist3D <= maxToleranceReach && !itemToHold.isImmovable) {
                const tkReach = baseTkReach * 1.45;
                const pickupReach = basePickupReach * 1.45;
                const grappleReach = baseGrappleReach * 1.45;
                if (
                  char.pickupModule?.enabled &&
                  GrabIntentArbiter.canLift(char, itemToHold) &&
                  char.pickupModule.isWithinRelativeVelocity(char, itemToHold) &&
                  dist3D <= pickupReach
                ) {
                  char.pickupModule.pickup(char, itemToHold);
                  if ((char.heldObject as GameObject | null) === itemToHold) {
                    itemToHold.isHeld = true;
                    itemToHold.heldBy = char;
                    mode = "pickup";
                  }
                } else if (
                  char.grappleModule?.enabled &&
                  char.grappleModule.isWithinRelativeVelocity(char, itemToHold) &&
                  dist3D <= grappleReach
                ) {
                  if (approach.endDist3D > baseGrappleReach) {
                    GrabIntentArbiter.snapTargetToSweptCatchPoint(char, itemToHold, approach, baseGrappleReach);
                  }
                  char.grappledTarget = itemToHold;
                  (itemToHold as any).grappledBy = char;
                  char.hasDiedAwaitingNewPickup = false;
                  mode = "grapple";
                } else if (char.telekinesisModule?.enabled && dist3D <= tkReach) {
                  if (TelekinesisCapability.grabTarget(char, itemToHold)) {
                    mode = "telekinesis";
                  }
                }
              }
            }

            if (mode !== "none") {
              char.hasDiedAwaitingNewPickup = false;
              (char as any)._lastServerPickupTime = performance.now();
              (char as any)._serverPickupConfirmedByClient = false;
            }

            if (mode !== "none" && sim.onGrabResult) {
              const netTargetId = itemToHold instanceof Character
                ? (itemToHold.playerId || (itemToHold as any).serverCharId || itemToHold.id)
                : itemToHold.id;
              sim.onGrabResult({
                type: "grab_result",
                eventId: `grab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                tick: sim.currentTick,
                targetObjectId: netTargetId,
                playerId: char.playerId || char.id,
                grabMode: mode,
              });
            }
            if (mode === "grapple") {
              sim.syncGrappleTransitions();
            }
          }
        }
      } else if (actType === "drop") {
        const matchesDropTarget = (ent: GameObject | null | undefined): boolean => {
          if (!act.targetObjectId) return true;
          if (!ent) return false;
          return (
            ent.id === act.targetObjectId ||
            (ent as any).playerId === act.targetObjectId ||
            (ent as any).serverCharId === act.targetObjectId
          );
        };
        let releasedAny = false;
        if (char.heldObject && char.pickupModule && matchesDropTarget(char.heldObject)) {
          const held = char.heldObject;
          reconcileBarfBallBeforeRelease(held);
          applyBoundedReleasePos(held, 2.2, true);
          char.pickupModule.drop(char);
          if (held) {
            applyBoundedReleaseVel(held);
            applyRollStateFromAction(held);
            syncSurfaceHeightAtPos(held);
            held.isHeld = false;
            held.heldBy = null;
          }
          releasedAny = true;
        }
        if (char.grappledTarget && matchesDropTarget(char.grappledTarget)) {
          const gr = char.grappledTarget;
          reconcileBarfBallBeforeRelease(gr);
          GrappleCapability.releaseGrapple(char);
          if (!gr.isCharacter) {
            const maxGrOffset = Math.max(2.2, (char.grappleModule?.getGrappleReach(char.properties) ?? 1.35) * 1.45);
            applyBoundedReleasePos(gr, maxGrOffset, false);
            applyBoundedReleaseVel(gr);
            applyRollStateFromAction(gr);
            syncSurfaceHeightAtPos(gr);
          }
          releasedAny = true;
        }
        if (char.telekineticTarget && matchesDropTarget(char.telekineticTarget)) {
          const tk = char.telekineticTarget;
          TelekinesisCapability.releaseTarget(char);
          if (!tk.isCharacter) {
            const maxTkOffset = Math.max(2.5, (char.telekinesisModule?.getTelekinesisReach(char.properties) ?? 6.5) * 1.45);
            applyBoundedReleasePos(tk, maxTkOffset, false);
            applyBoundedReleaseVel(tk);
            applyRollStateFromAction(tk);
            syncSurfaceHeightAtPos(tk);
          }
          releasedAny = true;
        }
        if (releasedAny) {
          (char as any)._lastServerDropTime = performance.now();
        }
        sim.syncGrappleTransitions();
      } else if (actType === "throw") {
        const throwTarget =
          char.heldObject ||
          (char.grappledTarget && (!act.targetObjectId || char.grappledTarget.id === act.targetObjectId)
            ? char.grappledTarget
            : null) ||
          (act.targetObjectId ? (() => {
            const t = findTargetById(act.targetObjectId);
            return t && (!t.isHeld || t.heldBy === char) ? t : null;
          })() : null);
        if (throwTarget && char.throwModule) {
          reconcileBarfBallBeforeRelease(throwTarget);
          if (char.grappledTarget === throwTarget) {
            GrappleCapability.releaseGrapple(char);
          }
          if (!char.heldObject) {
            char.heldObject = throwTarget;
            throwTarget.isHeld = true;
            throwTarget.heldBy = char;
          }
          const aimX = act.aimX ?? (char.position.x + Math.cos(char.facingAngle) * 3);
          const aimY = act.aimY ?? (char.position.y + Math.sin(char.facingAngle) * 3);
          const launchVel = (act as any).launchVx !== undefined ? {
            vx: (act as any).launchVx,
            vy: (act as any).launchVy,
            vz: (act as any).launchVz ?? 0
          } : undefined;
          const launchPos = (act as any).launchStartX !== undefined ? {
            x: (act as any).launchStartX,
            y: (act as any).launchStartY,
            z: (act as any).launchStartZ ?? 0
          } : undefined;
          const savedMaxPower = char.throwModule.maxPowerProp.literalValue;
          let bumpedMaxPower = false;
          let usedRttStaminaTopUp = false;
          const throwConsumesEnergy = Boolean(char.throwModule.consumesEnergy && char.energyPool && char.energyPool.enabled && !char.energyPool.infiniteEnergy);
          if (throwConsumesEnergy && char.energyPool) {
            if (char.energyPool.isExhausted || char.energyPool.getCurrentStamina(char.properties) <= 0.5) {
              continue;
            }
          }
          if (char.energyPool && launchVel) {
            const pool = char.energyPool;
            const heldMass = throwTarget.hasMass ? Math.max(0.1, throwTarget.mass) : 1.0;
            const launchSpeed = Math.hypot(launchVel.vx, launchVel.vy, launchVel.vz);
            const poolEfficiency = Math.max(0.01, pool.getMuscleEfficiency(char.properties));
            const actualCost = (0.5 * heldMass * launchSpeed * launchSpeed) / poolEfficiency;
            const curStam = pool.getCurrentStamina(char.properties);
            // Allow only a tiny RTT tolerance without clearing exhaustion or minting free stamina/energy
            if (
              !pool.isExhausted &&
              !pool.infiniteEnergy &&
              curStam < actualCost &&
              curStam >= actualCost * 0.85 &&
              actualCost - curStam <= 60
            ) {
              pool.currentStaminaProp.set(
                Math.min(pool.getMaxStamina(char.properties), actualCost),
                char.properties
              );
              usedRttStaminaTopUp = true;
            }
            if (char.throwModule.maxPowerProp.get(char.properties) < actualCost) {
              char.throwModule.maxPowerProp.set(actualCost, char.properties);
              bumpedMaxPower = true;
            }
          }
          let thrown: GameObject | null = null;
          try {
            thrown = char.throwModule.throwHeldObject(
              char,
              aimX,
              aimY,
              sim.arena,
              undefined,
              undefined,
              act.isLockHeld ?? false,
              launchVel,
              launchPos
            );
          } finally {
            if (bumpedMaxPower && char.throwModule) {
              char.throwModule.maxPowerProp.literalValue = savedMaxPower;
            }
          }
          if (thrown) {
            if (
              throwConsumesEnergy &&
              char.energyPool &&
              (usedRttStaminaTopUp || char.energyPool.getCurrentStamina(char.properties) <= 5.0)
            ) {
              char.energyPool.setCurrentStamina(0, char.properties);
            }
            throwTarget.isHeld = false;
            throwTarget.heldBy = null;
            thrown.isInFlight = true;
            thrown.applyKnockbackWindow(2500);
            thrown.wakeUp();
            applyRollStateFromAction(thrown);
            syncSurfaceHeightAtPos(thrown);
            EnergyGrowthCapability.tick(char);
            (char as any)._lastServerThrowTime = performance.now();
            (char as any)._pendingThrowUntilMs = 0;
          }
        }
      } else if (actType === "punch") {
        if (char.isDying || (char as any).isAwaitingRespawn) continue;
        if (char.meleeModule && char.meleeModule.enabled) {
          const nowPunch = performance.now();
          const cooldownMs = 1000 / char.meleeModule.getPunchFrequency(char.properties);
          const elapsedMs = nowPunch - char.meleeModule.lastPunchTime;
          if (elapsedMs < cooldownMs * 0.5) continue;
          const bypassCooldown = elapsedMs >= Math.min(cooldownMs * 0.8, cooldownMs - 75);

          if (char.meleeModule.consumesEnergy && char.energyPool && char.energyPool.enabled && !char.energyPool.infiniteEnergy) {
            const pool = char.energyPool;
            const maxForce = char.meleeModule.getMaxForce(char.properties);
            const eff = Math.max(0.01, pool.getMuscleEfficiency(char.properties));
            const maxPwr = char.meleeModule.getMaxPower(char.properties);
            const demanded = Math.min((maxForce * 1.2) / eff, Math.max(0, maxPwr));
            const curEnergy = pool.getCurrentEnergy(char.properties);
            const curStam = pool.getCurrentStamina(char.properties);
            if (curEnergy > 1) {
              if (pool.isExhausted && curEnergy >= demanded * 0.5 && curStam >= demanded * 0.25) {
                pool.isExhausted = false;
              }
              if (curStam < demanded && curStam >= demanded * 0.35) {
                pool.currentStaminaProp.set(
                  Math.min(pool.getMaxStamina(char.properties), demanded),
                  char.properties
                );
              }
            }
          }

          let dirX: number;
          let dirY: number;
          if (
            typeof actAny.dirX === "number" &&
            Number.isFinite(actAny.dirX) &&
            typeof actAny.dirY === "number" &&
            Number.isFinite(actAny.dirY) &&
            Math.hypot(actAny.dirX, actAny.dirY) > 0.001
          ) {
            dirX = actAny.dirX;
            dirY = actAny.dirY;
          } else {
            const aimX = act.aimX !== undefined ? act.aimX : (char.position.x + Math.cos(char.facingAngle) * 3);
            const aimY = act.aimY !== undefined ? act.aimY : (char.position.y + Math.sin(char.facingAngle) * 3);
            dirX = aimX - char.position.x;
            dirY = aimY - char.position.y;
          }
          const mag = Math.hypot(dirX, dirY);
          const normDirX = mag > 0.001 ? dirX / mag : Math.cos(char.facingAngle);
          const normDirY = mag > 0.001 ? dirY / mag : Math.sin(char.facingAngle);
          char.facingAngle = Math.atan2(normDirY, normDirX);
          const candidates = [...sim.allCharacters.filter((c) => c !== char), ...sim.objects];
          const forcedTargetIds =
            Array.isArray(actAny.hitTargetIds) && actAny.hitTargetIds.length > 0
              ? new Set<string>(actAny.hitTargetIds)
              : undefined;
          const hitRes = char.melee(sim.arena, candidates, normDirX, normDirY, {
            bypassCooldown,
            extraReach: 0.25,
            extraWidth: 0.2,
            forcedTargetIds,
          });
          if (hitRes) {
            (char as any)._lastServerPunchTime = nowPunch;
          }
        }
      } else if (actType === "telepunch") {
        if (char.isDying || (char as any).isAwaitingRespawn) continue;
        if (char.telepunchModule && char.telepunchModule.enabled) {
          if (char.telepunchModule.isBlockedByHeldItem(char)) continue;
          const nowTp = performance.now();
          const cooldownMs = 1000 / char.telepunchModule.getFrequency(char.properties);
          const elapsedMs = nowTp - char.telepunchModule.lastFireTime;
          if (elapsedMs < cooldownMs * 0.5) continue;
          const bypassCooldown = elapsedMs >= Math.min(cooldownMs * 0.8, cooldownMs - 75);

          let dirX: number;
          let dirY: number;
          if (
            typeof actAny.dirX === "number" &&
            Number.isFinite(actAny.dirX) &&
            typeof actAny.dirY === "number" &&
            Number.isFinite(actAny.dirY) &&
            Math.hypot(actAny.dirX, actAny.dirY) > 0.001
          ) {
            dirX = actAny.dirX;
            dirY = actAny.dirY;
          } else {
            const aimX = act.aimX !== undefined ? act.aimX : (char.position.x + Math.cos(char.facingAngle) * 3);
            const aimY = act.aimY !== undefined ? act.aimY : (char.position.y + Math.sin(char.facingAngle) * 3);
            dirX = aimX - char.position.x;
            dirY = aimY - char.position.y;
          }
          const mag = Math.hypot(dirX, dirY);
          const normDirX = mag > 0.001 ? dirX / mag : Math.cos(char.facingAngle);
          const normDirY = mag > 0.001 ? dirY / mag : Math.sin(char.facingAngle);
          char.facingAngle = Math.atan2(normDirY, normDirX);
          char.telepunchBulletManager = sim.bulletManager;
          const wave = char.telepunch({ x: normDirX, y: normDirY }, sim.arena, nowTp, {
            bypassCooldown,
          });
          if (wave) {
            (char as any)._lastServerTelepunchTime = nowTp;
          }
        }
      } else if (actType === "slam") {
        if (char.isDying || (char as any).isAwaitingRespawn) continue;
        if (char.slamModule && char.slamModule.enabled) {
          const nowSlam = performance.now();
          const cooldownMs = char.slamModule.getCooldownSec(char.properties) * 1000.0;
          const sinceLast = nowSlam - ((char as any)._lastServerSlamTime ?? 0);
          if (sinceLast < Math.max(160, cooldownMs * 0.5)) continue;
          const elapsedMod = nowSlam - char.slamModule.lastSlamTime;
          if (elapsedMod < cooldownMs * 0.72) continue;

          // Allow slight network jitter tolerance on slam cooldown
          if (!char.slamModule.canSlamNow(nowSlam, char.properties)) {
            char.slamModule.lastSlamTime = nowSlam - cooldownMs - 5;
          }
          const rawImpact = Number(actAny.impactSpeed ?? 0);
          const clampedImpact = Number.isFinite(rawImpact) ? Math.max(0, Math.min(28, rawImpact)) : 0;
          const candidates = [...sim.allCharacters.filter((c) => c !== char), ...sim.objects];
          const res = char.slamModule.executeSlam(char, clampedImpact, candidates, sim.arena, nowSlam);
          if (res) {
            (char as any)._lastServerSlamTime = nowSlam;
            char.isSlamArmed = false;
            char.slamPeakDownwardSpeed = 0;
          }
        }
      } else if (actType === "self_throw") {
        if (char.isDying || (char as any).isAwaitingRespawn) continue;
        if (char.flightModule && char.flightModule.dashEnabled) {
          const nowDash = performance.now();
          const cooldownMs = char.flightModule.getDashCooldownSec(char.properties) * 1000.0;
          const sinceLast = nowDash - ((char as any)._lastServerDashTime ?? 0);
          if (sinceLast < Math.max(120, cooldownMs * 0.5)) continue;
          const elapsedMod = nowDash - char.flightModule.lastDashTime;
          if (cooldownMs > 0 && elapsedMod < cooldownMs * 0.72) continue;

          // Allow small network jitter tolerance on dash cooldown
          if (cooldownMs > 0 && nowDash - char.flightModule.lastDashTime < cooldownMs) {
            char.flightModule.lastDashTime = nowDash - cooldownMs - 5;
          }

          const rawDirX = Number(actAny.dirX ?? Math.cos(char.facingAngle || 0));
          const rawDirY = Number(actAny.dirY ?? Math.sin(char.facingAngle || 0));
          const dirMag = Math.hypot(rawDirX, rawDirY);
          const dirX = dirMag > 0.001 && Number.isFinite(rawDirX) ? rawDirX / dirMag : Math.cos(char.facingAngle || 0);
          const dirY = dirMag > 0.001 && Number.isFinite(rawDirY) ? rawDirY / dirMag : Math.sin(char.facingAngle || 0);

          const rawMag = Number(actAny.magnitude ?? 1.0);
          const clampedMag = Number.isFinite(rawMag) ? Math.max(0.1, Math.min(1.0, rawMag)) : 1.0;

          const res = FlightCapability.executeSelfThrow(char, dirX, dirY, sim.arena, {
            skipCooldownCheck: true,
            magnitude: clampedMag,
          });
          if (res) {
            (char as any)._lastServerDashTime = nowDash;
            (char as any)._lastServerDashRejectTime = 0;
          } else {
            (char as any)._lastServerDashRejectTime = nowDash;
          }
        } else {
          (char as any)._lastServerDashRejectTime = performance.now();
        }
      } else if (actType === "grapple_connect") {
        if (
          !char.heldObject &&
          !char.grappledTarget &&
          !char.telekineticTarget &&
          !(char as any).isDying &&
          act.targetObjectId &&
          char.grappleModule?.enabled
        ) {
          const target = findTargetById(act.targetObjectId);
          if (
            target &&
            target !== char &&
            !(target as any).isDying &&
            !char.wouldCreateHoldCycle(target) &&
            (!target.isHeld || target.heldBy === char) &&
            (!(target as any).grappledBy || (target as any).grappledBy === char) &&
            (!(target as any).telekinesedBy || (target as any).telekinesedBy === char) &&
            !target.isImmovable
          ) {
            let itemToGrapple = target;
            if (target.spawnerModule && target.spawnerModule.enabled) {
              const clone = target.spawnerModule.triggerClone(target, sim.arena, sim.objects);
              if (clone) itemToGrapple = clone;
            }
            const dx = itemToGrapple.position.x - char.position.x;
            const dy = itemToGrapple.position.y - char.position.y;
            const dz = (itemToGrapple.position.z ?? 0) - (char.position.z ?? 0);
            const dist3D = Math.hypot(dx, dy, dz);
            const grappleReach = char.grappleModule.getGrappleReach(char.properties) * 1.5;
            if (dist3D <= grappleReach) {
              const attached = char.grappleModule.grapple(char, itemToGrapple);
              if (!attached) {
                char.grappledTarget = itemToGrapple;
                (itemToGrapple as any).grappledBy = char;
              }
              (char as any)._grappleAttachedAtMs = performance.now();
              char.hasDiedAwaitingNewPickup = false;
              const netTargetId = itemToGrapple instanceof Character
                ? (itemToGrapple.playerId || (itemToGrapple as any).serverCharId || itemToGrapple.id)
                : itemToGrapple.id;
              if (sim.onGrabResult) {
                sim.onGrabResult({
                  type: "grab_result",
                  eventId: `grab_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
                  tick: sim.currentTick,
                  targetObjectId: netTargetId,
                  playerId: char.playerId || char.id,
                  grabMode: "grapple",
                });
              }
              sim.syncGrappleTransitions();
            }
          }
        }
      } else if (actType === "grapple_release") {
        const charId = char.playerId || (char as any).serverCharId || char.id;
        const prevTarget = char.grappledTarget || (act.targetObjectId ? findTargetById(act.targetObjectId) : null);
        reconcileBarfBallBeforeRelease(prevTarget);
        const wasGrappled = Boolean(char.grappledTarget);
        GrappleCapability.releaseGrapple(char);
        if (wasGrappled && prevTarget && !prevTarget.isCharacter) {
          const maxGrOffset = Math.max(2.2, (char.grappleModule?.getGrappleReach(char.properties) ?? 1.35) * 1.45);
          applyBoundedReleasePos(prevTarget, maxGrOffset, false);
          applyBoundedReleaseVel(prevTarget);
          applyRollStateFromAction(prevTarget);
          syncSurfaceHeightAtPos(prevTarget);
        }
        (char as any)._lastServerDropTime = performance.now();
        for (const ent of [...sim.objects, ...sim.allCharacters]) {
          if ((ent as any).grappledBy === char) {
            (ent as any).grappledBy = null;
          }
        }
        if (act.targetObjectId) {
          const explicitTarget = findTargetById(act.targetObjectId);
          if (explicitTarget && (explicitTarget as any).grappledBy === char) {
            (explicitTarget as any).grappledBy = null;
          }
        }
        (char as any)._lastServerGrappleReleaseMs = performance.now();
        sim.syncGrappleTransitions();
        if (!wasGrappled && act.targetObjectId) {
          sim.forceEmitGrappleDisconnect(charId, act.targetObjectId);
        }
      } else if (actType === "shove") {
        const candidateTarget = char.grappledTarget || (act.targetObjectId ? findTargetById(act.targetObjectId) : null);
        if (candidateTarget) {
          reconcileBarfBallBeforeRelease(candidateTarget);
        }
        if (candidateTarget && (char.heldObject === candidateTarget || (candidateTarget.isHeld && candidateTarget.heldBy === char))) {
          if (char.heldObject === candidateTarget) char.heldObject = null;
          candidateTarget.isHeld = false;
          candidateTarget.heldBy = null;
        }
        if (!char.grappledTarget && candidateTarget) {
          if (!(candidateTarget as any).grappledBy || (candidateTarget as any).grappledBy === char) {
            char.grappledTarget = candidateTarget;
            (candidateTarget as any).grappledBy = char;
          }
        }
        if (char.grappledTarget) {
          const shoveTarget = char.grappledTarget;
          const shoveAngle = (act as any).shoveAngle ?? act.aimX ?? char.facingAngle;
          const shoveCharge = (act as any).shoveCharge ?? (act as any).chargeProgress ?? 1.0;
          const shoveConsumesEnergy = Boolean(
            char.grappleModule?.consumesEnergy !== false &&
            char.energyPool &&
            char.energyPool.enabled &&
            !char.energyPool.infiniteEnergy
          );
          let usedRttStaminaTopUp = false;
          if (shoveConsumesEnergy && char.energyPool) {
            if (char.energyPool.isExhausted || char.energyPool.getCurrentStamina(char.properties) <= 0.5) {
              continue;
            }
            const kin = GrappleCapability.calculateShoveKinematics(char, shoveTarget, shoveCharge);
            const curStam = char.energyPool.getCurrentStamina(char.properties);
            if (
              curStam < kin.demandedMetabolicJoules &&
              curStam >= kin.demandedMetabolicJoules * 0.9 &&
              kin.demandedMetabolicJoules - curStam <= 60
            ) {
              char.energyPool.currentStaminaProp.set(
                Math.min(char.energyPool.getMaxStamina(char.properties), kin.demandedMetabolicJoules),
                char.properties
              );
              usedRttStaminaTopUp = true;
            }
          }
          const shoved = GrappleCapability.executeShove(char, shoveAngle, shoveCharge);
          if (
            shoved &&
            shoveConsumesEnergy &&
            char.energyPool &&
            (usedRttStaminaTopUp || char.energyPool.getCurrentStamina(char.properties) <= 5.0)
          ) {
            char.energyPool.setCurrentStamina(0, char.properties);
          }
          if (shoved && !shoveTarget.isCharacter) {
            if (
              typeof actAny.launchStartX === "number" && Number.isFinite(actAny.launchStartX) &&
              typeof actAny.launchStartY === "number" && Number.isFinite(actAny.launchStartY)
            ) {
              const maxGrOffset = Math.max(2.5, (char.grappleModule?.getGrappleReach(char.properties) ?? 1.35) * 1.55);
              const dx = actAny.launchStartX - char.position.x;
              const dy = actAny.launchStartY - char.position.y;
              const dist = Math.hypot(dx, dy);
              const targetX = dist <= maxGrOffset || dist <= 1e-4
                ? actAny.launchStartX
                : char.position.x + (dx / dist) * maxGrOffset;
              const targetY = dist <= maxGrOffset || dist <= 1e-4
                ? actAny.launchStartY
                : char.position.y + (dy / dist) * maxGrOffset;
              const targetZ = typeof actAny.launchStartZ === "number" && Number.isFinite(actAny.launchStartZ)
                ? Math.max(0, Math.min(8, actAny.launchStartZ))
                : shoveTarget.position.z;
              ServerObjectSync.applyBoundedPositionWithWallSweep(shoveTarget, targetX, targetY, targetZ, sim.arena);
              if (shoveTarget.hasVerticalPosition) {
                shoveTarget.position.z = targetZ;
              }
            }
            if (
              typeof actAny.launchVx === "number" && Number.isFinite(actAny.launchVx) &&
              typeof actAny.launchVy === "number" && Number.isFinite(actAny.launchVy)
            ) {
              const maxShoveSpeed = 45.0;
              const sp = Math.hypot(actAny.launchVx, actAny.launchVy);
              if (sp <= maxShoveSpeed) {
                shoveTarget.velocity.x = actAny.launchVx;
                shoveTarget.velocity.y = actAny.launchVy;
              } else if (sp > 1e-4) {
                shoveTarget.velocity.x = (actAny.launchVx / sp) * maxShoveSpeed;
                shoveTarget.velocity.y = (actAny.launchVy / sp) * maxShoveSpeed;
              }
              if (typeof actAny.launchVz === "number" && Number.isFinite(actAny.launchVz) && shoveTarget.hasVerticalVelocity) {
                shoveTarget.verticalVelocity = actAny.launchVz;
              }
            }
            applyRollStateFromAction(shoveTarget);
            syncSurfaceHeightAtPos(shoveTarget);
            shoveTarget.wakeUp();
            EnergyGrowthCapability.tick(char);
          }
          (char as any)._lastServerThrowTime = performance.now();
          sim.syncGrappleTransitions();
        }
      } else if (actType === "tk_release") {
        const prevTk = char.telekineticTarget;
        TelekinesisCapability.releaseTarget(char);
        if (prevTk && !prevTk.isCharacter) {
          const maxTkOffset = Math.max(2.5, (char.telekinesisModule?.getTelekinesisReach(char.properties) ?? 6.5) * 1.45);
          applyBoundedReleasePos(prevTk, maxTkOffset, false);
          applyBoundedReleaseVel(prevTk);
          applyRollStateFromAction(prevTk);
          syncSurfaceHeightAtPos(prevTk);
        }
      } else if (actType === "tk_fling") {
        if (!char.telekineticTarget && act.targetObjectId) {
          const t = findTargetById(act.targetObjectId);
          if (t && (!(t as any).telekinesedBy || (t as any).telekinesedBy === char)) {
            TelekinesisCapability.grabTarget(char, t);
          }
        }
        if (char.telekineticTarget) {
          const aimX = act.aimX ?? (char.position.x + Math.cos(char.facingAngle) * 5);
          const aimY = act.aimY ?? (char.position.y + Math.sin(char.facingAngle) * 5);
          const explicitVel = (act as any).launchVx !== undefined ? {
            vx: (act as any).launchVx,
            vy: (act as any).launchVy,
            vz: (act as any).launchVz ?? 0,
          } : undefined;
          let explicitPos: { x: number; y: number; z: number } | undefined;
          if (
            typeof actAny.launchStartX === "number" && Number.isFinite(actAny.launchStartX) &&
            typeof actAny.launchStartY === "number" && Number.isFinite(actAny.launchStartY)
          ) {
            const maxTkOffset = Math.max(2.5, (char.telekinesisModule?.getTelekinesisReach(char.properties) ?? 6.5) * 1.55);
            const dx = actAny.launchStartX - char.position.x;
            const dy = actAny.launchStartY - char.position.y;
            const dist = Math.hypot(dx, dy);
            explicitPos = {
              x: dist <= maxTkOffset || dist <= 1e-4 ? actAny.launchStartX : char.position.x + (dx / dist) * maxTkOffset,
              y: dist <= maxTkOffset || dist <= 1e-4 ? actAny.launchStartY : char.position.y + (dy / dist) * maxTkOffset,
              z: typeof actAny.launchStartZ === "number" && Number.isFinite(actAny.launchStartZ)
                ? Math.max(0, Math.min(8, actAny.launchStartZ))
                : char.telekineticTarget.position.z,
            };
          }
          const flung = TelekinesisCapability.flingTarget(
            char,
            { x: aimX, y: aimY },
            sim.arena,
            (act as any).tkPowerScale ?? (act as any).powerScale ?? 1.0,
            explicitVel,
            explicitPos,
            Boolean(explicitVel)
          );
          if (flung) {
            if (!flung.isCharacter) {
              applyRollStateFromAction(flung);
              syncSurfaceHeightAtPos(flung);
            }
            (char as any)._lastServerThrowTime = performance.now();
            (char as any)._pendingThrowUntilMs = 0;
          }
        }
      } else if (actType === "vomit") {
        const aAny = act as any;
        if (aAny.globId && !sim.objects.some((o) => o.id === aAny.globId)) {
          VomitCapability.spawnAuthoritativeGlob(
            char,
            {
              globId: aAny.globId,
              spawnX: aAny.spawnX ?? char.position.x,
              spawnY: aAny.spawnY ?? char.position.y,
              spawnZ: aAny.spawnZ ?? char.position.z,
              vx: aAny.vx ?? 0,
              vy: aAny.vy ?? 0,
              vz: aAny.vz ?? 0,
              expelledEnergy: aAny.expelledEnergy ?? 500,
              globRadius: aAny.globRadius ?? 0.22,
              globMass: aAny.globMass ?? 0.5,
              color: aAny.color,
              tag: aAny.tag,
              consumeRateWatts: aAny.consumeRateWatts,
            },
            sim.objects,
            sim.arena
          );
          EnergyGrowthCapability.tick(char);
          sim.arena.entities = [...sim.allCharacters, ...sim.objects];
        }
      } else if (actType === "vomit_deposit") {
        const aAny = act as any;
        const globId = typeof aAny.globId === "string" ? aAny.globId : "";
        if (globId) {
          if (char.isDying || (char as any).isAwaitingRespawn) {
            sim.triggerObjectDeletion(globId);
          } else {
            const created = VomitCapability.createAuthoritativeDepositGlob(
              char,
              globId,
              typeof aAny.initialEnergy === "number" ? aAny.initialEnergy : 80,
              sim.objects,
              sim.arena,
              typeof aAny.rateWatts === "number" ? aAny.rateWatts : undefined,
              typeof aAny.targetCapEnergy === "number" ? aAny.targetCapEnergy : null
            );
            if (created) {
              EnergyGrowthCapability.tick(char);
              sim.arena.entities = [...sim.allCharacters, ...sim.objects];
            } else {
              // Server rejected optimistic barf ball (insufficient energy, exhausted, or hands busy):
              // emit authoritative deletion so the client immediately removes it and reconciles energy/scale.
              sim.triggerObjectDeletion(globId);
            }
          }
        }
      } else if (actType === "fire_bullet") {
        const aAny = act as any;
        const gunEntity = aAny.gunId ? findTargetById(aAny.gunId) : (
          (char.heldObject?.gunModule && char.heldObject) ||
          (char.grappledTarget?.gunModule && char.grappledTarget) ||
          (char.telekineticTarget?.gunModule && char.telekineticTarget) ||
          undefined
        );
        const gunMod = gunEntity?.gunModule || char.gunModule;
        if (gunMod && gunMod.enabled) {
          // Ensure shot cadence tolerance over network jitter
          if (!gunMod.canFire()) {
            gunMod.timeSinceLastShot = Math.max(gunMod.timeSinceLastShot, 1 / Math.max(0.01, gunMod.fireRate));
            gunMod.isOverheated = false;
          }
          const aimX = act.aimX ?? (char.position.x + Math.cos(char.facingAngle) * 5);
          const aimY = act.aimY ?? (char.position.y + Math.sin(char.facingAngle) * 5);
          const bullet = sim.bulletManager.fireBullet(
            char,
            gunMod,
            { x: aimX, y: aimY },
            sim.arena,
            gunEntity,
            {
              bulletId: aAny.bulletId,
              x: aAny.x,
              y: aAny.y,
              z: aAny.z,
              vx: aAny.vx,
              vy: aAny.vy,
              vz: aAny.vz,
            }
          );
          if (bullet) {
            sim.recordBulletShot({
              bulletId: bullet.id,
              x: bullet.x,
              y: bullet.y,
              z: bullet.z,
              vx: bullet.vx,
              vy: bullet.vy,
              vz: bullet.vz,
              damage: bullet.damage,
              bulletMass: bullet.bulletMass,
              bulletSpeed: bullet.bulletSpeed,
              color: bullet.color,
              shooterId: bullet.shooterId,
              shooterGunId: bullet.shooterGunId,
              tick: sim.currentTick,
            });
          }
        }
      } else if (actType === "zero_energy_death") {
        sim.ensureDeathRespawnHook(char);
        char.isDying = false;
        char.releaseAllGrabs(sim.arena);
        if (char.energyPool) {
          char.energyPool.currentEnergyProp.set(0, char.properties);
          char.energyPool.currentStaminaProp.set(0, char.properties);
        }
        char.dieAndRespawn(sim.arena);
      }
    }

    return newlyAcked;
  }
}
