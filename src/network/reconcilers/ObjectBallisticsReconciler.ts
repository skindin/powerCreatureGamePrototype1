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
    serverSeq?: number,
    pingMs?: number,
    ackedClientTicks?: Record<string, number>,
    visibilityInfo?: { outOfViewObjectIds?: string[]; prestreamObjectIds?: string[] }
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

    const effectivePingMs = Math.max(0, pingMs ?? 0);
    const rttSec = Math.min(0.22, effectivePingMs / 1000);
    const oneWaySec = Math.min(0.12, rttSec * 0.5);
    const localPlayerChars: Character[] = [];
    for (const p of gameLoop.players.values()) {
      localPlayerChars.push(p.character);
    }
    if (localPlayerChars.length === 0 && gameLoop.primaryCharacter) {
      localPlayerChars.push(gameLoop.primaryCharacter);
    }

    // Resolve the primary local player's authoritative acked client tick for chronological history checks
    let localAckedTick: number | undefined;
    if (ackedClientTicks) {
      for (const lc of localPlayerChars) {
        const sid =
          lc.serverCharId ||
          (lc.playerId === "keyboard"
            ? localClientId || "keyboard"
            : localClientId
              ? `${localClientId}:${lc.playerId}`
              : lc.playerId);
        const t = ackedClientTicks[sid];
        if (t !== undefined && t > 0) {
          localAckedTick = localAckedTick === undefined ? t : Math.max(localAckedTick, t);
        }
      }
      if (localAckedTick === undefined && localClientId && ackedClientTicks[localClientId] > 0) {
        localAckedTick = ackedClientTicks[localClientId];
      }
    }
    const localHistFrame =
      localAckedTick !== undefined ? gameLoop.historyBuffer.get(localAckedTick) : null;

    const prestreamSet = new Set<string>(visibilityInfo?.prestreamObjectIds || []);
    if (visibilityInfo?.outOfViewObjectIds && visibilityInfo.outOfViewObjectIds.length > 0) {
      for (const oid of visibilityInfo.outOfViewObjectIds) {
        const hiddenObj = gameLoop.objects.find((o) => o.id === oid);
        if (!hiddenObj) continue;
        const heldByLocal = localPlayerChars.some(
          (lc) =>
            lc.heldObject === hiddenObj ||
            lc.grappledTarget === hiddenObj ||
            lc.telekineticTarget === hiddenObj ||
            hiddenObj.heldBy === lc ||
            (hiddenObj as any).grappledBy === lc ||
            (hiddenObj as any).telekinesedBy === lc
        );
        if (heldByLocal) continue;
        (hiddenObj as any)._serverVisibilityState = "outOfView";
        hiddenObj.velocity.x = 0;
        hiddenObj.velocity.y = 0;
        hiddenObj.verticalVelocity = 0;
        hiddenObj.isInFlight = false;
        hiddenObj.isSleeping = true;
        if (hiddenObj.rollModule) {
          hiddenObj.rollModule.angularVelocity.x = 0;
          hiddenObj.rollModule.angularVelocity.y = 0;
          hiddenObj.rollModule.angularVelocity.z = 0;
        }
      }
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

      // Synchronize explicit overrides sent from server on existing object
      // Defer consumable name/mass updates on locally controlled, in-flight, or barf-ball items to ConsumableNetReconciler
      const deferConsumableVisuals = Boolean(
        localObj.consumableModule &&
        (isControlledByAnyLocalPlayer || localObj.isInFlight || localObj.id.startsWith("vomit_glob_"))
      );
      if (!deferConsumableVisuals && sObj.name !== undefined && localObj.name !== sObj.name) {
        localObj.name = sObj.name;
      }
      if (sObj.color !== undefined && localObj.color !== sObj.color) localObj.color = sObj.color;
      if (sObj.shape !== undefined && localObj.visualShape !== sObj.shape) localObj.visualShape = sObj.shape;
      if (!deferConsumableVisuals && sObj.mass !== undefined && Math.abs(localObj.mass - sObj.mass) > 0.001) {
        localObj.mass = sObj.mass;
      }
      if (sObj.bounceMod !== undefined && Math.abs((localObj.bounceMod ?? 0) - sObj.bounceMod) > 0.001) {
        localObj.bounceMod = sObj.bounceMod;
      }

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
        const serverStillHoldsLocally = Boolean(sObj.isHeld && matchesLocalPlayerRef(sObj.heldBy));
        let stillGrappledLocally = false;
        for (const p of gameLoop.players.values()) {
          if (p.character.grappledTarget === localObj) {
            const gracePassed = nowObjMs - ((p.character as any)._grappleAttachedAtMs ?? 0) > 450;
            const deferDisc = shouldDeferSnapshotGrapple(
              gameLoop,
              p.character.serverCharId || p.character.playerId || p.id,
              p.character,
              "disconnect",
              serverSeq
            );
            if (!sObj.grappledBy && !serverStillHoldsLocally && gracePassed && !deferDisc) {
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

      // 2b. Track server visibility transitions; hard-snap when re-entering view from outOfView
      const prevVisState = (localObj as any)._serverVisibilityState as string | undefined;
      const nextVisState = prestreamSet.has(sObj.id) ? "prestream" : "visible";
      (localObj as any)._serverVisibilityState = nextVisState;
      if (prevVisState === "outOfView" && !isControlledByAnyLocalPlayer) {
        localObj.position.x = sObj.x;
        localObj.position.y = sObj.y;
        localObj.position.z = sObj.z;
        localObj.velocity.x = sObj.vx;
        localObj.velocity.y = sObj.vy;
        localObj.verticalVelocity = sObj.vz ?? 0;
        localObj.supportingSurfaceHeight = sObj.surfaceZ ?? 0;
        localObj.isInFlight = Boolean(sObj.isInFlight);
        localObj.isSleeping = Boolean(sObj.isSleeping);
        localObj.visualOffset = { x: 0, y: 0 };
        this.syncRollOrientation(localObj, sObj);
        if (localObj.rollModule) {
          if (sObj.angX !== undefined) localObj.rollModule.angularVelocity.x = sObj.angX;
          if (sObj.angY !== undefined) localObj.rollModule.angularVelocity.y = sObj.angY;
          if (sObj.angZ !== undefined) localObj.rollModule.angularVelocity.z = sObj.angZ;
        }
        continue;
      }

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
      } else if (
        remoteHolder ||
        (localObj.isHeld && localObj.heldBy && !isLocalChar(localObj.heldBy as Character))
      ) {
          const prevHolder = (localObj.heldBy as Character) || remoteHolder;
          if (prevHolder && prevHolder.heldObject === localObj) {
            prevHolder.heldObject = null;
          }
          localObj.isHeld = false;
          localObj.heldBy = null;

          // INSTANT THROW HAND-OFF (Zero Hesitation — matching main branch):
          // Only triggers when a remote player actually releases/throws a held object.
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

      // 4. Client-Side Prediction for Thrown / Dropped / Released Objects by LOCAL player:
      const isServerStillAttachedToMe = Boolean(
        (sObj.isHeld && matchesLocalPlayerRef(sObj.heldBy)) ||
        (sObj.telekinesedBy && matchesLocalPlayerRef(sObj.telekinesedBy)) ||
        (sObj.grappledBy && matchesLocalPlayerRef(sObj.grappledBy))
      );

      if ((sObj.isHeld || isServerStillAttachedToMe) && !localObj.isHeld && (wasHeldByMe || localObj.isInFlight)) {
        continue;
      }

      // 5. Ballistic In-Flight Prediction for LOCAL player's throw:
      const thrower = (localObj.originalThrower || localObj.lastThrower) as Character | null;
      const wasThrownByLocal = Boolean(thrower && isLocalChar(thrower));
      if (sObj.isGrounded) {
        localObj.isInFlight = false;
        localObj.originalThrower = null;
      }
      if (wasThrownByLocal && localObj.isInFlight && isLocalAirborne && !sObj.isSleeping && !sObj.isGrounded) {
        const flightDx = sObj.x - localObj.position.x;
        const flightDy = sObj.y - localObj.position.y;
        if (Math.hypot(flightDx, flightDy) < 0.6) {
          continue;
        }
      }

      // 6. Chronological StateHistoryBuffer Check for Locally Thrown / Locally Pushed Objects:
      // Compare server state at `localAckedTick` against what this client simulated for this
      // exact object at `localAckedTick` — completely eliminating landing, bounce, friction slide,
      // and ground push jitter at high ping while immediately converging on real divergences.
      const localSpeed = Math.hypot(localObj.velocity.x, localObj.velocity.y);
      const serverSpeed = Math.hypot(sObj.vx, sObj.vy);
      const objR = localObj.hasCollider ? localObj.colliderRadius : 0.25;
      let isLocalPushingNow = false;
      for (const lc of localPlayerChars) {
        if (lc.isDying || Math.abs(lc.position.z - localObj.position.z) > 1.2) continue;
        const pDist = Math.hypot(lc.position.x - localObj.position.x, lc.position.y - localObj.position.y);
        const contactDist = (lc.hasCollider ? lc.colliderRadius : 0.35) + objR;
        if (pDist <= contactDist + 0.3 && Math.hypot(lc.velocity.x, lc.velocity.y) > 0.2) {
          isLocalPushingNow = true;
          break;
        }
      }

      if ((wasThrownByLocal || isLocalPushingNow) && localHistFrame && localAckedTick !== undefined) {
        const histObj = localHistFrame.snapshot.entities.find((e) => e.id === localObj.id);
        if (histObj) {
          const errX = sObj.x - histObj.x;
          const errY = sObj.y - histObj.y;
          const errZ = sObj.z - histObj.z;
          const errDist = Math.hypot(errX, errY, errZ);
          if (errDist > maxDrift) maxDrift = errDist;

          if (sObj.isSleeping && errDist < 1.0 && localSpeed < 0.3) {
            localObj.position.x = sObj.x;
            localObj.position.y = sObj.y;
            localObj.position.z = sObj.z;
            this.syncRollOrientation(localObj, sObj);
            localObj.putToSleep();
            localObj.originalThrower = null;
            localObj.lastThrower = null;
            continue;
          }

          if (errDist > 3.0) {
            localObj.position.x = sObj.x;
            localObj.position.y = sObj.y;
            localObj.position.z = sObj.z;
            localObj.velocity.x = sObj.vx;
            localObj.velocity.y = sObj.vy;
            localObj.verticalVelocity = sObj.vz ?? 0;
            this.syncRollOrientation(localObj, sObj);
            continue;
          }

          if (errDist < 0.04) {
            if (!isLocalAirborne && localSpeed < 0.05 && serverSpeed < 0.05) {
              this.syncRollOrientation(localObj, sObj);
            }
            continue;
          }

          const blend = 0.25;
          const prevX = localObj.position.x;
          const prevY = localObj.position.y;
          const prevZ = localObj.position.z;
          localObj.position.x = Math.max(objR, Math.min(gameLoop.arena.width - objR, prevX + errX * blend));
          localObj.position.y = Math.max(objR, Math.min(gameLoop.arena.height - objR, prevY + errY * blend));
          localObj.position.z = Math.max(0, prevZ + errZ * blend);
          const appliedX = localObj.position.x - prevX;
          const appliedY = localObj.position.y - prevY;
          const appliedZ = localObj.position.z - prevZ;

          // Shift recorded object history [localAckedTick .. currentTick] by the exact applied delta
          // so subsequent ticks converge monotonically with zero oscillation.
          for (let t = localAckedTick; t <= gameLoop.currentTick; t++) {
            const f = gameLoop.historyBuffer.get(t);
            if (!f) continue;
            const ent = f.snapshot.entities.find((e) => e.id === localObj.id);
            if (ent) {
              ent.x += appliedX;
              ent.y += appliedY;
              ent.z = Math.max(0, ent.z + appliedZ);
            }
          }

          const velErrX = sObj.vx - histObj.vx;
          const velErrY = sObj.vy - histObj.vy;
          if (Math.hypot(velErrX, velErrY) > 0.25) {
            localObj.velocity.x += velErrX * blend;
            localObj.velocity.y += velErrY * blend;
          }
          if (sObj.vz !== undefined && Math.abs(sObj.vz - histObj.vz) > 0.35) {
            localObj.verticalVelocity += (sObj.vz - histObj.vz) * blend;
          }
          continue;
        }
      }

      // 6b. Latency-projected authoritative server position (non-overshooting, wall-safe):
      // Used for remotely-pushed / free-rolling objects or when ackedTick is outside the history buffer.
      let targetX = sObj.x;
      let targetY = sObj.y;
      if (!sObj.isSleeping && serverSpeed > 0.05) {
        const leadSec =
          wasThrownByLocal || isLocalPushingNow
            ? Math.min(0.20, rttSec + 0.016)
            : oneWaySec;
        if (leadSec > 0.001) {
          const dirX = sObj.vx / serverSpeed;
          const dirY = sObj.vy / serverSpeed;
          const aheadAlongVel =
            (localObj.position.x - sObj.x) * dirX + (localObj.position.y - sObj.y) * dirY;
          const projDist = Math.max(0, Math.min(serverSpeed * leadSec, aheadAlongVel));
          if (projDist > 0.001) {
            const candX = Math.max(objR, Math.min(gameLoop.arena.width - objR, sObj.x + dirX * projDist));
            const candY = Math.max(objR, Math.min(gameLoop.arena.height - objR, sObj.y + dirY * projDist));
            let hitsWall = false;
            if (sObj.z < gameLoop.arena.wallHeight - 0.05) {
              for (const wall of gameLoop.arena.walls) {
                if (sObj.z >= wall.wallHeight - 0.05) continue;
                if (gameLoop.arena.testWallOverlap(candX, candY, objR, wall)) {
                  hitsWall = true;
                  break;
                }
              }
            }
            if (!hitsWall) {
              targetX = candX;
              targetY = candY;
            }
          }
        }
      }

      // Avoid lifting a just-landed locally thrown object back into the air while the server snapshot
      // is still finishing the last RTT of downward descent (still apply real upward bounces).
      const isTrailingLandingDescent = Boolean(
        wasThrownByLocal &&
          !isLocalAirborne &&
          !sObj.isGrounded &&
          sObj.z > groundZ + 0.05 &&
          (sObj.vz ?? 0) <= 0.2 &&
          Math.hypot(targetX - localObj.position.x, targetY - localObj.position.y) < 1.5
      );

      const dx = targetX - localObj.position.x;
      const dy = targetY - localObj.position.y;
      const dz = isTrailingLandingDescent ? 0 : sObj.z - localObj.position.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxDrift) maxDrift = dist;

      // 7. Server Sleeping / Resting State Synchronization (exact main branch 42f81da):
      if (sObj.isSleeping) {
        const rawDist = Math.hypot(sObj.x - localObj.position.x, sObj.y - localObj.position.y, sObj.z - localObj.position.z);
        if (rawDist < 1.0 && localSpeed < 0.3) {
          localObj.position.x = sObj.x;
          localObj.position.y = sObj.y;
          localObj.position.z = sObj.z;
          this.syncRollOrientation(localObj, sObj);
          localObj.putToSleep();
          localObj.originalThrower = null;
          localObj.lastThrower = null;
          continue;
        }
      }

      // 8. Hard Teleport on Massive Divergence (> 3.0 units, exact main branch)
      if (dist > 3.0) {
        localObj.position.x = targetX;
        localObj.position.y = targetY;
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

      // 9. Deadzone & micro-flutter filter:
      if (dist < 0.02) {
        if (!isLocalAirborne && localSpeed < 0.05 && serverSpeed < 0.05) {
          this.syncRollOrientation(localObj, sObj);
        }
        continue;
      }

      // 10. Smart Smooth Convergence toward the latency-projected server target:
      const isSmoothLocalSlide = (wasThrownByLocal || isLocalPushingNow) && !isLocalAirborne && dist < 0.3;
      const blend = isSmoothLocalSlide ? 0.14 : (localSpeed > 0.2 ? 0.30 : 0.25);
      localObj.position.x += dx * blend;
      localObj.position.y += dy * blend;
      if (!isTrailingLandingDescent) {
        localObj.position.z += dz * blend;
      }
      localObj.velocity.x += (sObj.vx - localObj.velocity.x) * blend;
      localObj.velocity.y += (sObj.vy - localObj.velocity.y) * blend;
      if (!isTrailingLandingDescent && sObj.vz !== undefined) {
        localObj.verticalVelocity += (sObj.vz - localObj.verticalVelocity) * blend;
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
        const isExplicitlyDeleted = gameLoop.deletedConsumableIds.has(obj.id);
        const isFreshLocalVomitGlob =
          !isExplicitlyDeleted &&
          obj.id.startsWith("vomit_glob_") &&
          Date.now() - ((obj as any)._localCreatedAtMs ?? 0) < 1500;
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
          sObj.id.startsWith("vomit_glob_")
            ? new RollModule({
                rollResistance: 0.25,
                enabled: true,
                bumpyRollEnabled: true,
                bumpiness: 0.65,
                seed: (() => {
                  let h = 2166136261 >>> 0;
                  for (let ci = 0; ci < sObj.id.length; ci++) {
                    h ^= sObj.id.charCodeAt(ci);
                    h = Math.imul(h, 16777619) >>> 0;
                  }
                  return (h % 99999) + 1;
                })(),
                angularVelocity: {
                  x: sObj.angX ?? 0,
                  y: sObj.angY ?? 0,
                  z: sObj.angZ ?? 0,
                },
              })
            : (sObj.angX !== undefined || sObj.angY !== undefined || sObj.angZ !== undefined
                ? new RollModule({
                    rollResistance: 0.0,
                    angularVelocity: {
                      x: sObj.angX ?? 0,
                      y: sObj.angY ?? 0,
                      z: sObj.angZ ?? 0,
                    },
                  })
                : undefined),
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
