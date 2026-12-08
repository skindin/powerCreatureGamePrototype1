import { Character } from "../../character/Character.js";
import { GameObject } from "../../engine/GameObject.js";
import type { GameLoop } from "../../engine/GameLoop.js";
import type { GhostEntityState } from "../RelayClient.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";
import { ConsumableModule } from "../../engine/ConsumableModule.js";
import { DamageAuraModule } from "../../engine/DamageAuraModule.js";
import { RollModule } from "../../engine/RollModule.js";
import { GunModule } from "../../engine/GunModule.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import { GrappleCapability } from "../../character/capabilities/GrappleCapability.js";
import { ConsumableNetReconciler } from "./ConsumableNetReconciler.js";
import { shouldDeferSnapshotGrapple } from "../GrappleSyncGuard.js";

/**
 * Isolated Network Reconciler for Dynamic Freebody Objects & Ballistics (Tier 2 Protected)
 *
 * Handles:
 * - Authoritative server prefab/object instantiation on the client
 * - Remote player hold/release and Instant Throw Hand-Off (zero hesitation)
 * - Local player throw/drop RTT prediction guard
 * - Ballistic in-flight, ground landing transition, and ground rollout latency envelopes
 * - Sleeping body snapping and smooth convergence
 */
export class ObjectBallisticsReconciler {
  private static syncRollOrientation(localObj: GameObject, sObj: GhostEntityState): void {
    if (
      localObj.rollModule &&
      sObj.qx !== undefined &&
      sObj.qy !== undefined &&
      sObj.qz !== undefined &&
      sObj.qw !== undefined
    ) {
      const qMag = Math.hypot(sObj.qx, sObj.qy, sObj.qz, sObj.qw);
      if (qMag > 1e-5) {
        localObj.rollModule.orientation.x = sObj.qx / qMag;
        localObj.rollModule.orientation.y = sObj.qy / qMag;
        localObj.rollModule.orientation.z = sObj.qz / qMag;
        localObj.rollModule.orientation.w = sObj.qw / qMag;
      }
    }
  }

  public static syncAuthoritativeObjects(
    gameLoop: GameLoop,
    serverObjects: GhostEntityState[],
    localClientId?: string,
    serverSeq?: number
  ): void {
    if (!gameLoop.enableAuthoritativeObjectSync) return;
    if (!serverObjects) return;
    if (gameLoop.devPanel?.isEditMode) return;

    // Reject out-of-order or duplicate server snapshots
    if (serverSeq !== undefined && serverSeq <= gameLoop.lastAppliedObjectSeq) {
      return;
    }
    if (serverSeq !== undefined) {
      gameLoop.lastAppliedObjectSeq = serverSeq;
    }

    let maxDrift = 0;

    for (const sObj of serverObjects) {
      if (gameLoop.deletedConsumableIds.has(sObj.id)) {
        const existingIdx = gameLoop.objects.findIndex((o) => o.id === sObj.id);
        if (existingIdx !== -1) {
          const removed = gameLoop.objects.splice(existingIdx, 1)[0];
          if (removed.heldBy && (removed.heldBy as Character).heldObject === removed) {
            (removed.heldBy as Character).heldObject = null;
          }
        }
        continue;
      }

      let localObj = gameLoop.objects.find((o) => o.id === sObj.id);
      if (!localObj) {
        if (
          gameLoop.deletedConsumableIds.has(sObj.id) ||
          (sObj.remainingEnergyJoules !== undefined && sObj.remainingEnergyJoules <= 0.001)
        ) {
          continue;
        }
        localObj = this.instantiateServerObject(gameLoop, sObj);
      }

      // Strict Server-Only HP Authority for objects
      (localObj as any)._isInOnlineMode = true;
    localObj.isRuntimeSpawned = Boolean(
      sObj.id.startsWith("spawner_") ||
      sObj.id.startsWith("vomit_glob_") ||
      sObj.id.startsWith("inst_")
    );
      if (localObj.healthModule) {
        localObj.healthModule.isServerAuthoritativeOnly = true;
        if (sObj.maxHp !== undefined) {
          localObj.healthModule.maxHpProp.set(sObj.maxHp, localObj.properties);
        }
        if (sObj.currentHp !== undefined) {
          const curHp = localObj.healthModule.getCurrentHp(localObj.properties);
          if (curHp - sObj.currentHp > 0.01) {
            localObj.healthModule.takeDamage(curHp - sObj.currentHp, localObj.properties, {
              id: "server_damage",
              name: "💢",
              type: "instant",
              amount: curHp - sObj.currentHp,
              color: "#f87171",
              isHeal: false,
              fromServer: true,
            });
          } else if (sObj.currentHp - curHp > 0.01) {
            localObj.healthModule.heal(sObj.currentHp - curHp, localObj.properties, {
              id: "server_heal",
              name: "❤️‍🩹",
              type: "continuous",
              rate: (sObj.currentHp - curHp) * 20,
              color: "#22c55e",
              isHeal: true,
              fromServer: true,
            });
          }
          localObj.healthModule.currentHpProp.set(sObj.currentHp, localObj.properties);
        }
      }

      // Synchronize explicit overrides sent from server on existing object
      if (sObj.name !== undefined && localObj.name !== sObj.name) localObj.name = sObj.name;
      if (sObj.color !== undefined && localObj.color !== sObj.color) localObj.color = sObj.color;
      if (sObj.shape !== undefined && localObj.visualShape !== sObj.shape) localObj.visualShape = sObj.shape;
      if (sObj.mass !== undefined && Math.abs(localObj.mass - sObj.mass) > 0.001) localObj.mass = sObj.mass;
      if (sObj.bounceMod !== undefined && Math.abs((localObj.bounceMod ?? 0) - sObj.bounceMod) > 0.001) {
        localObj.bounceMod = sObj.bounceMod;
      }

      // 1. Identify if held, grappled, or telekinetically controlled by any local player
      const matchesLocalPlayerRef = (ref: unknown): boolean => {
        if (!ref) return false;
        if (typeof ref === "string") {
          if (localClientId && ref.startsWith("client_")) {
            return ref === localClientId || ref.startsWith(`${localClientId}:`);
          }
          return (
            Boolean(localClientId && (ref === localClientId || ref.startsWith(`${localClientId}:`))) ||
            Array.from(gameLoop.players.values()).some(
              (p) => ref === p.id || ref === p.character.playerId || ref === p.character.serverCharId || ref === p.character.id
            )
          );
        }
        const c = ref as Character;
        return Array.from(gameLoop.players.values()).some(
          (p) =>
            p.character === c ||
            (c.playerId && p.character.playerId === c.playerId) ||
            (c.id && p.character.id === c.id)
        );
      };

      const isHeldByAnyLocalPlayer = Boolean(
        (localObj.isHeld && localObj.heldBy && matchesLocalPlayerRef(localObj.heldBy)) ||
          Array.from(gameLoop.players.values()).some((p) => p.character.heldObject === localObj)
      );
      const isGrappledByAnyLocalPlayer = Boolean(
        ((localObj as any).grappledBy && matchesLocalPlayerRef((localObj as any).grappledBy)) ||
          Array.from(gameLoop.players.values()).some((p) => p.character.grappledTarget === localObj)
      );
      const isTkByAnyLocalPlayer = Boolean(
        ((localObj as any).telekinesedBy && matchesLocalPlayerRef((localObj as any).telekinesedBy)) ||
          Array.from(gameLoop.players.values()).some((p) => p.character.telekineticTarget === localObj)
      );
      const isControlledByAnyLocalPlayer =
        isHeldByAnyLocalPlayer || isGrappledByAnyLocalPlayer || isTkByAnyLocalPlayer;

      // Delegate consumable remaining Joules & volumetric scale reconciliation
      const wasDepleted = ConsumableNetReconciler.syncConsumableObject(
        gameLoop,
        localObj,
        sObj,
        isControlledByAnyLocalPlayer
      );
      if (wasDepleted) {
        continue;
      }

      // Sync gun telemetry (heat/overheat/facingAngle) when not actively wielded locally
      if (localObj.gunModule) {
        if (!isControlledByAnyLocalPlayer) {
          if (sObj.gunHeat !== undefined) localObj.gunModule.heat = sObj.gunHeat;
          if (sObj.gunOverheated !== undefined) localObj.gunModule.isOverheated = sObj.gunOverheated;
          if (sObj.gunFacingAngle !== undefined) (localObj as any).facingAngle = sObj.gunFacingAngle;
        }
      }

      // If the server explicitly says a remote player holds/grapples/telekineses this object,
      // force local client to relinquish possession if it mistakenly thought it was controlling it!
      const sControllerId =
        (sObj.isHeld ? sObj.heldBy : undefined) || sObj.grappledBy || sObj.telekinesedBy;
      const isServerControlledByRemote = Boolean(
        sControllerId && !matchesLocalPlayerRef(sControllerId)
      );

      if (isControlledByAnyLocalPlayer && isServerControlledByRemote) {
        if (localObj.heldBy instanceof Character && localObj.heldBy.heldObject === localObj) {
          localObj.heldBy.heldObject = null;
        }
        for (const p of gameLoop.players.values()) {
          if (p.character.heldObject === localObj) p.character.heldObject = null;
          if (p.character.grappledTarget === localObj) {
            (p.character as any)._serverClearedGrappleThisTick = true;
            GrappleCapability.releaseGrapple(p.character);
          }
          if (p.character.telekineticTarget === localObj) {
            TelekinesisCapability.releaseTarget(p.character);
          }
        }
        localObj.isHeld = false;
        localObj.heldBy = null;
        (localObj as any).grappledBy = null;
        (localObj as any).telekinesedBy = null;
        if (matchesLocalPlayerRef(localObj.lastThrower)) {
          localObj.lastThrower = null;
        }
        if (matchesLocalPlayerRef(localObj.originalThrower)) {
          localObj.originalThrower = null;
        }
      } else if (isHeldByAnyLocalPlayer || isTkByAnyLocalPlayer) {
        continue;
      } else if (isGrappledByAnyLocalPlayer) {
        // Grappled object controlled locally: detach if server broke the grapple after attach grace window
        const nowObjMs = performance.now();
        let stillGrappledLocally = false;
        for (const p of gameLoop.players.values()) {
          if (p.character.grappledTarget === localObj) {
            const gracePassed = nowObjMs - ((p.character as any)._grappleAttachedAtMs ?? 0) > 320;
            const deferDisc = shouldDeferSnapshotGrapple(
              gameLoop,
              p.character.serverCharId || p.character.playerId || p.id,
              p.character,
              "disconnect",
              serverSeq
            );
            if (!sObj.grappledBy && gracePassed && !deferDisc) {
              (p.character as any)._serverClearedGrappleThisTick = true;
              GrappleCapability.releaseGrapple(p.character);
            } else {
              stillGrappledLocally = true;
            }
          }
        }
        if (stillGrappledLocally) {
          const gdx = sObj.x - localObj.position.x;
          const gdy = sObj.y - localObj.position.y;
          const gDrift = Math.hypot(gdx, gdy);
          if (gDrift > 1.0) {
            const blend = gDrift > 3.0 ? 0.6 : 0.2;
            localObj.position.x += gdx * blend;
            localObj.position.y += gdy * blend;
            localObj.velocity.x += (sObj.vx - localObj.velocity.x) * blend;
            localObj.velocity.y += (sObj.vy - localObj.velocity.y) * blend;
          }
          continue;
        }
      }

      // 2. If dragged by user mouse in editor, user drag governs
      if (gameLoop.inputManager?.draggedEntity === localObj) continue;

      // 3. Remote Player Holding / Releasing Synchronizer:
      const isHeldByMyClient = Boolean(
        sObj.heldBy &&
          localClientId &&
          (sObj.heldBy === localClientId || sObj.heldBy.startsWith(`${localClientId}:`))
      );
      const isMyLocalId = Array.from(gameLoop.players.values()).some(
        (p) => sObj.heldBy === p.id || sObj.heldBy === p.character.playerId
      );
      const isRecentlyDroppedByMe = Boolean(
        localObj.lastDroppedTime > 0 &&
          performance.now() - localObj.lastDroppedTime < 400 &&
          (localObj.lastHolder === gameLoop.character ||
            localObj.lastHolder === gameLoop.primaryCharacter ||
            Array.from(gameLoop.players.values()).some((p) => localObj!.lastHolder === p.character))
      );
      const wasHeldByMe =
        isHeldByMyClient ||
        isMyLocalId ||
        localObj.lastThrower === gameLoop.character ||
        localObj.lastThrower === gameLoop.primaryCharacter ||
        localObj.originalThrower === gameLoop.character ||
        localObj.originalThrower === gameLoop.primaryCharacter ||
        isRecentlyDroppedByMe ||
        Array.from(gameLoop.players.values()).some(
          (p) => localObj!.lastThrower === p.character || localObj!.originalThrower === p.character
        );

      const isLocalChar = (c: Character) =>
        Array.from(gameLoop.players.values()).some(
          (p) => p.character === c || p.character.playerId === c.playerId || p.id === c.playerId
        );
      const remoteHolder = gameLoop.allCharacters.find(
        (c) => !isLocalChar(c) && (c.heldObject === localObj || localObj!.heldBy === c)
      );

      const groundZ = localObj.supportingSurfaceHeight ?? 0;
      const isLocalAirborne = !localObj.isRestingOnSurface && localObj.position.z > groundZ + 0.05;
      const isServerAirborne = !sObj.isGrounded && sObj.z > groundZ + 0.05;
      const localHorizSpeed = Math.hypot(localObj.velocity.x, localObj.velocity.y);
      const isLocalPlayerPushing =
        !localObj.isHeld &&
        !sObj.isHeld &&
        !isLocalAirborne &&
        Array.from(gameLoop.players.values()).some((p) => {
          const ch = p.character;
          if (!ch || ch.isDying) return false;
          const touchDist = (ch.colliderRadius || 0.44) + (localObj!.colliderRadius || 0.26) + 0.65;
          const distToChar = Math.hypot(localObj!.position.x - ch.position.x, localObj!.position.y - ch.position.y);
          const dzToChar = Math.abs((localObj!.position.z ?? 0) - (ch.position.z ?? 0));
          const charSpeed = Math.hypot(ch.velocity.x, ch.velocity.y);
          return distToChar <= touchDist && dzToChar <= 1.0 && (charSpeed > 0.1 || localHorizSpeed > 0.15);
        });

      // 3b. Remote Telekinesis & Grapple Synchronization
      if (sObj.telekinesedBy && !matchesLocalPlayerRef(sObj.telekinesedBy)) {
        const remoteTkHolder = gameLoop.allCharacters.find(
          (c) =>
            (c.playerId === sObj.telekinesedBy ||
              c.serverCharId === sObj.telekinesedBy ||
              c.id === sObj.telekinesedBy) &&
            !isLocalChar(c)
        );
        if (remoteTkHolder) {
          if (remoteTkHolder.telekineticTarget && remoteTkHolder.telekineticTarget !== localObj) {
            (remoteTkHolder.telekineticTarget as any).telekinesedBy = null;
          }
          remoteTkHolder.telekineticTarget = localObj;
          (localObj as any).telekinesedBy = remoteTkHolder;
        }
      } else {
        const prevTkHolder = (localObj as any).telekinesedBy as Character | undefined;
        if (prevTkHolder && !isLocalChar(prevTkHolder)) {
          if (prevTkHolder.telekineticTarget === localObj) {
            prevTkHolder.telekineticTarget = null;
          }
          (localObj as any).telekinesedBy = null;
        }
      }

      if (sObj.grappledBy && !matchesLocalPlayerRef(sObj.grappledBy)) {
        const remoteGrappler = gameLoop.allCharacters.find(
          (c) =>
            (c.playerId === sObj.grappledBy ||
              c.serverCharId === sObj.grappledBy ||
              c.id === sObj.grappledBy) &&
            !isLocalChar(c)
        );
        if (remoteGrappler && !shouldDeferSnapshotGrapple(gameLoop, sObj.grappledBy, remoteGrappler, "connect", serverSeq)) {
          remoteGrappler.grappledTarget = localObj;
          (localObj as any).grappledBy = remoteGrappler;
        }
      } else {
        const prevGrappler = (localObj as any).grappledBy as Character | undefined;
        if (prevGrappler && !isLocalChar(prevGrappler)) {
          const deferDisc = shouldDeferSnapshotGrapple(
            gameLoop,
            prevGrappler.serverCharId || prevGrappler.playerId || prevGrappler.id,
            prevGrappler,
            "disconnect",
            serverSeq
          );
          if (!deferDisc) {
            if (prevGrappler.grappledTarget === localObj) {
              prevGrappler.grappledTarget = null;
            }
            (localObj as any).grappledBy = null;
          }
        }
      }

      if (sObj.isHeld && sObj.heldBy) {
        const targetRemoteHolder = gameLoop.allCharacters.find(
          (c) =>
            (c.playerId === sObj.heldBy ||
              c.serverCharId === sObj.heldBy ||
              c.id === sObj.heldBy) &&
            !isLocalChar(c)
        );
        if (targetRemoteHolder && !wasHeldByMe) {
          for (const ch of gameLoop.allCharacters) {
            if (ch !== targetRemoteHolder && ch.heldObject === localObj) {
              ch.heldObject = null;
            }
          }
          if (targetRemoteHolder.heldObject && targetRemoteHolder.heldObject !== localObj) {
            targetRemoteHolder.heldObject.isHeld = false;
            targetRemoteHolder.heldObject.heldBy = null;
          }
          localObj.isHeld = true;
          localObj.heldBy = targetRemoteHolder;
          targetRemoteHolder.heldObject = localObj;
          localObj.originalThrower = null;
          localObj.lastThrower = null;
          const relPos = targetRemoteHolder.calculateHeldObjectPosition(gameLoop.arena);
          localObj.position.x = relPos.x;
          localObj.position.y = relPos.y;
          localObj.position.z = relPos.z;
          localObj.velocity.x = targetRemoteHolder.velocity.x;
          localObj.velocity.y = targetRemoteHolder.velocity.y;
          localObj.verticalVelocity = 0;
          localObj.isInFlight = false;
          continue;
        }
      } else {
        const isServerAirborneLaunch =
          !sObj.isHeld &&
          (Boolean(sObj.isInFlight) || isServerAirborne || (sObj.vz !== undefined && sObj.vz > 0.5));
        const isRemoteGroundImpulseFromRest =
          !sObj.isHeld &&
          !isLocalPlayerPushing &&
          Math.hypot(sObj.vx, sObj.vy) > 1.2 &&
          localHorizSpeed < 0.25 &&
          Math.hypot(sObj.x - localObj.position.x, sObj.y - localObj.position.y) > 0.2;
        const isServerLaunched = isServerAirborneLaunch || isRemoteGroundImpulseFromRest;
        if (
          remoteHolder ||
          (localObj.isHeld && localObj.heldBy && !isLocalChar(localObj.heldBy as Character)) ||
          (isServerLaunched && !localObj.isInFlight && !wasHeldByMe)
        ) {
          const prevHolder = (localObj.heldBy as Character) || remoteHolder;
          if (prevHolder && prevHolder.heldObject === localObj) {
            prevHolder.heldObject = null;
          }
          localObj.isHeld = false;
          localObj.heldBy = null;

          // INSTANT THROW HAND-OFF (Zero Hesitation):
          localObj.position.x = sObj.x;
          localObj.position.y = sObj.y;
          localObj.position.z = sObj.z;
          localObj.velocity.x = sObj.vx;
          localObj.velocity.y = sObj.vy;
          localObj.verticalVelocity = sObj.vz ?? 0;
          localObj.isInFlight = sObj.isInFlight !== undefined ? sObj.isInFlight : !sObj.isGrounded;
          localObj.wakeUp();
          if (
            localObj.rollModule &&
            sObj.angX !== undefined &&
            sObj.angY !== undefined &&
            sObj.angZ !== undefined
          ) {
            localObj.rollModule.angularVelocity.x = sObj.angX;
            localObj.rollModule.angularVelocity.y = sObj.angY;
            localObj.rollModule.angularVelocity.z = sObj.angZ;
          }
          this.syncRollOrientation(localObj, sObj);
          continue;
        }
      }

      // 4. Client-Side Prediction for Thrown / Dropped / Released Objects by LOCAL player:
      const isServerStillAttachedToMe = Boolean(
        (sObj.isHeld && matchesLocalPlayerRef(sObj.heldBy)) ||
        (sObj.telekinesedBy && matchesLocalPlayerRef(sObj.telekinesedBy)) ||
        (sObj.grappledBy && matchesLocalPlayerRef(sObj.grappledBy))
      );

      if ((sObj.isHeld || isServerStillAttachedToMe) && !localObj.isHeld && (wasHeldByMe || localObj.isInFlight)) {
        continue;
      }

      // 5. Ballistic In-Flight & Landing Prediction for Dynamic Freebody Objects:
      const horizDist = Math.hypot(sObj.x - localObj.position.x, sObj.y - localObj.position.y);
      const localSpeed = Math.hypot(localObj.velocity.x, localObj.velocity.y);
      const serverSpeed = Math.hypot(sObj.vx, sObj.vy);

      // Only clear local airborne flight state when local object has also touched down;
      // keep originalThrower intact through rollout until the server confirms sleep so
      // Step 3 remote launch hand-off never snaps a locally thrown rolling object backward.
      if (sObj.isGrounded && !isLocalAirborne) {
        localObj.isInFlight = false;
      }

      // 5a. Resting / Sleeping State Synchronization:
      if (sObj.isSleeping) {
        if (isLocalPlayerPushing && horizDist < 2.5) {
          continue;
        }
        if (horizDist < 1.5 && localSpeed < 0.6) {
          localObj.position.x = sObj.x;
          localObj.position.y = sObj.y;
          localObj.position.z = sObj.z;
          localObj.velocity.x = 0;
          localObj.velocity.y = 0;
          localObj.verticalVelocity = 0;
          if (localObj.rollModule) {
            localObj.rollModule.angularVelocity.x = 0;
            localObj.rollModule.angularVelocity.y = 0;
            localObj.rollModule.angularVelocity.z = 0;
          }
          this.syncRollOrientation(localObj, sObj);
          localObj.putToSleep();
          localObj.isInFlight = false;
          localObj.originalThrower = null;
          localObj.lastThrower = null;
          continue;
        }
        localObj.isInFlight = false;
        localObj.originalThrower = null;
        localObj.lastThrower = null;
      }

      const inFlightMaxDist = wasHeldByMe ? 12.0 : 4.5;
      const landingMaxDist = wasHeldByMe ? 8.0 : 3.0;
      const rolloutMaxDist = wasHeldByMe ? 8.0 : 2.5;
      const teleportMaxDist = wasHeldByMe ? 12.0 : 4.5;

      // 5b. In-Flight State: Object is in ballistic flight on client or server.
      // Never mutate localObj.position.z or localObj.verticalVelocity here: doing so kills
      // real ground-bounce and bumpy-roll hop vertical impulses on the client, causing the
      // client object to drag on ground friction and stop meters shorter than the server!
      if ((localObj.isInFlight || isLocalAirborne) && !sObj.isSleeping) {
        if (horizDist < inFlightMaxDist) {
          continue;
        }
      }

      // 5c. Ground Landing Transition: Local has landed (or just bounced off ground with vz > 0),
      // while server ghost is still trailing in the air. Skip reconciliation cleanly without
      // clamping z or verticalVelocity so client bounces and bumpy-roll hops match the server!
      if (!isLocalAirborne && isServerAirborne && !sObj.isSleeping && (wasHeldByMe || localObj.isInFlight)) {
        if (horizDist < landingMaxDist) {
          continue;
        }
      }

      // 5d. Ground Rollout / Active Local Push:
      // Both have landed and object is rolling out or being actively pushed by a local player.
      if (
        !isLocalAirborne &&
        !isServerAirborne &&
        !sObj.isSleeping &&
        (isLocalPlayerPushing || localSpeed > 0.1 || (wasHeldByMe && serverSpeed > 0.05))
      ) {
        if (horizDist < rolloutMaxDist) {
          continue;
        }
      }

      // 6. Check physical distance to authoritative server position
      const dx = sObj.x - localObj.position.x;
      const dy = sObj.y - localObj.position.y;
      const dz = sObj.z - localObj.position.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxDrift) maxDrift = dist;

      // 7. Hard Teleport on Massive Divergence
      if (dist > teleportMaxDist) {
        localObj.position.x = sObj.x;
        localObj.position.y = sObj.y;
        localObj.position.z = sObj.z;
        localObj.velocity.x = sObj.vx;
        localObj.velocity.y = sObj.vy;
        localObj.verticalVelocity = sObj.vz ?? 0;
        if (
          localObj.rollModule &&
          sObj.angX !== undefined &&
          sObj.angY !== undefined &&
          sObj.angZ !== undefined
        ) {
          localObj.rollModule.angularVelocity.x = sObj.angX;
          localObj.rollModule.angularVelocity.y = sObj.angY;
          localObj.rollModule.angularVelocity.z = sObj.angZ;
        }
        this.syncRollOrientation(localObj, sObj);
        continue;
      }

      // 8. Deadzone & micro-flutter filter:
      if (dist < 0.02) {
        if (!isLocalAirborne && localSpeed < 0.05 && serverSpeed < 0.05) {
          this.syncRollOrientation(localObj, sObj);
        }
        continue;
      }

      if (localObj.isInFlight || isLocalAirborne) {
        continue;
      }

      // 9. Smart Smooth Convergence for stationary/pushed/diverged objects
      const blend = localSpeed > 0.2 ? 0.3 : 0.25;
      localObj.position.x += dx * blend;
      localObj.position.y += dy * blend;
      localObj.velocity.x += (sObj.vx - localObj.velocity.x) * blend;
      localObj.velocity.y += (sObj.vy - localObj.velocity.y) * blend;

      if (!isLocalAirborne && dz > 0 && sObj.z > groundZ + 0.05) {
        localObj.position.z = groundZ;
      } else {
        localObj.position.z += dz * blend;
        if (sObj.vz !== undefined) {
          localObj.verticalVelocity += (sObj.vz - localObj.verticalVelocity) * blend;
        }
      }
      if (
        localObj.rollModule &&
        sObj.angX !== undefined &&
        sObj.angY !== undefined &&
        sObj.angZ !== undefined
      ) {
        localObj.rollModule.angularVelocity.x +=
          (sObj.angX - localObj.rollModule.angularVelocity.x) * blend;
        localObj.rollModule.angularVelocity.y +=
          (sObj.angY - localObj.rollModule.angularVelocity.y) * blend;
        localObj.rollModule.angularVelocity.z +=
          (sObj.angZ - localObj.rollModule.angularVelocity.z) * blend;
      }
    }

    // 10. Server-authoritative object deletion / phantom cleanup fallback
    const serverObjIds = new Set(serverObjects.map((o) => o.id));
    for (let i = gameLoop.objects.length - 1; i >= 0; i--) {
      const obj = gameLoop.objects[i];
      if (!serverObjIds.has(obj.id)) {
        const isFreshLocalVomitGlob =
          obj.id.startsWith("vomit_glob_") &&
          Date.now() - ((obj as any)._localCreatedAtMs ?? 0) < 1000;
        if (isFreshLocalVomitGlob) {
          continue;
        }
        if (obj.heldBy && (obj.heldBy as Character).heldObject === obj) {
          (obj.heldBy as Character).heldObject = null;
        }
        for (const c of gameLoop.allCharacters) {
          if (c.heldObject === obj) c.heldObject = null;
          if (c.grappledTarget === obj) {
            GrappleCapability.releaseGrapple(c);
          }
          if (c.telekineticTarget === obj) {
            TelekinesisCapability.releaseTarget(c);
          }
        }
        obj.isHeld = false;
        obj.heldBy = null;
        (obj as any).grappledBy = null;
        (obj as any).telekinesedBy = null;
        gameLoop.objects.splice(i, 1);
        if (Array.isArray((gameLoop.arena as any).entities)) {
          const eIdx = (gameLoop.arena as any).entities.indexOf(obj);
          if (eIdx !== -1) {
            (gameLoop.arena as any).entities.splice(eIdx, 1);
          }
        }
      }
    }

    gameLoop.maxObjectDrift = maxDrift;
  }

  private static instantiateServerObject(gameLoop: GameLoop, sObj: GhostEntityState): GameObject {
    const pId =
      sObj.prefabId ||
      (sObj.name === "Apple" || sObj.id.startsWith("apple-")
        ? "prefab_apple"
        : sObj.hasGunModule || sObj.name === "Blaster"
        ? "prefab_blaster"
        : undefined);
    const prefab = pId ? prefabManager.get(pId) : undefined;
    let localObj: GameObject;

    if (prefab) {
      localObj = prefab.instantiate({ x: sObj.x, y: sObj.y, z: sObj.z }, gameLoop.arena);
      localObj.id = sObj.id;
      localObj.velocity.x = sObj.vx;
      localObj.velocity.y = sObj.vy;
      localObj.verticalVelocity = sObj.vz ?? 0;
      if (sObj.isSleeping) {
        localObj.putToSleep();
      }

      if (sObj.name !== undefined) localObj.name = sObj.name;
      if (sObj.color !== undefined) localObj.color = sObj.color;
      if (sObj.shape !== undefined) localObj.visualShape = sObj.shape;
      if (sObj.radius !== undefined) {
        localObj.colliderRadius = sObj.radius;
        if (localObj.consumableModule) {
          localObj.consumableModule.initialColliderRadius = sObj.radius;
        }
      }
      if (sObj.mass !== undefined) localObj.mass = sObj.mass;
      if (sObj.bounceMod !== undefined) localObj.bounceMod = sObj.bounceMod;
      if (sObj.consumableTag !== undefined && localObj.consumableModule) {
        localObj.consumableModule.tag = sObj.consumableTag;
      }
      if (sObj.unlimited !== undefined && localObj.consumableModule) {
        localObj.consumableModule.unlimited = sObj.unlimited;
      }
      if (sObj.totalEnergyJoules !== undefined && localObj.consumableModule) {
        localObj.consumableModule.totalEnergyJoulesProp.set(
          sObj.totalEnergyJoules,
          localObj.properties
        );
      }
      if (sObj.remainingEnergyJoules !== undefined && localObj.consumableModule) {
        localObj.consumableModule.remainingEnergyJoulesProp.set(
          sObj.remainingEnergyJoules,
          localObj.properties
        );
        const currentScale = localObj.consumableModule.getScale(localObj.properties);
        const initialRadius =
          localObj.consumableModule.initialColliderRadius || localObj.colliderRadius;
        const targetRadius = Math.max(
          localObj.consumableModule.minRadiusFloor,
          initialRadius * currentScale
        );
        localObj.colliderRadius = targetRadius;
        if (localObj.colliderModule) localObj.colliderModule.radius = targetRadius;
      }
    } else {
      localObj = new GameObject({
        id: sObj.id,
        name: sObj.name || "Server Object",
        position: { x: sObj.x, y: sObj.y, z: sObj.z },
        velocity: { x: sObj.vx, y: sObj.vy },
        verticalVelocity: sObj.vz ?? 0,
        mass: sObj.mass ?? 1.0,
        bounceMod: sObj.bounceMod ?? 0.0,
        color: sObj.color || "#22c55e",
        colliderRadius: sObj.radius || 0.25,
        visualShape: sObj.shape || "circle",
        consumableModule: sObj.consumableTag
          ? new ConsumableModule({
              tag: sObj.consumableTag,
              totalEnergyJoules: sObj.totalEnergyJoules ?? 4000,
              remainingEnergyJoules:
                sObj.remainingEnergyJoules ?? sObj.totalEnergyJoules ?? 4000,
              unlimited: sObj.unlimited,
            })
          : undefined,
        damageAuraModule:
          sObj.damageAuraRadius !== undefined || sObj.damageAuraRate !== undefined
            ? new DamageAuraModule({
                damageRadius: sObj.damageAuraRadius ?? 2.5,
                damageRate: sObj.damageAuraRate ?? 25.0,
              })
            : undefined,
        gunModule: sObj.hasGunModule
          ? new GunModule({
              fireRate: sObj.gunFireRate ?? 5.0,
              damagePerBullet: sObj.gunDamage ?? 15.0,
              bulletSpeed: sObj.gunBulletSpeed ?? 22.0,
              bulletMass: sObj.gunBulletMass ?? 0.2,
              bulletColor: sObj.gunBulletColor ?? "#facc15",
            })
          : undefined,
        rollModule:
          sObj.angX !== undefined || sObj.angY !== undefined || sObj.angZ !== undefined
            ? new RollModule({
                rollResistance: 0.0,
                angularVelocity: {
                  x: sObj.angX ?? 0,
                  y: sObj.angY ?? 0,
                  z: sObj.angZ ?? 0,
                },
              })
            : undefined,
      });
      if (localObj.gunModule) {
        if (sObj.gunHeat !== undefined) localObj.gunModule.heat = sObj.gunHeat;
        if (sObj.gunOverheated !== undefined) localObj.gunModule.isOverheated = sObj.gunOverheated;
      }
      if (sObj.gunFacingAngle !== undefined) {
        (localObj as any).facingAngle = sObj.gunFacingAngle;
      }
      if (localObj.consumableModule) {
        localObj.consumableModule.initialColliderRadius =
          sObj.radius || localObj.colliderRadius;
      }
      if (sObj.isSleeping) {
        localObj.putToSleep();
      }
    }
    if (localObj.gunModule) {
      if (sObj.gunHeat !== undefined) localObj.gunModule.heat = sObj.gunHeat;
      if (sObj.gunOverheated !== undefined) localObj.gunModule.isOverheated = sObj.gunOverheated;
      if (sObj.gunFacingAngle !== undefined) (localObj as any).facingAngle = sObj.gunFacingAngle;
    }
    this.syncRollOrientation(localObj, sObj);

    (localObj as any)._isInOnlineMode = true;
    localObj.isRuntimeSpawned = Boolean(
      sObj.id.startsWith("spawner_") ||
      sObj.id.startsWith("vomit_glob_") ||
      sObj.id.startsWith("inst_")
    );
    if (localObj.healthModule) {
      localObj.healthModule.isServerAuthoritativeOnly = true;
      if (sObj.maxHp !== undefined) {
        localObj.healthModule.maxHpProp.set(sObj.maxHp, localObj.properties);
      }
      if (sObj.currentHp !== undefined) {
        localObj.healthModule.currentHpProp.set(sObj.currentHp, localObj.properties);
      }
    }

    gameLoop.objects.push(localObj);
    if (Array.isArray((gameLoop.arena as any).entities)) {
      (gameLoop.arena as any).entities.push(localObj);
    }
    return localObj;
  }
}
