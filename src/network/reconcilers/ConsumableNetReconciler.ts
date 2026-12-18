import { Character } from "../../character/Character.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import type { GameObject } from "../../engine/GameObject.js";
import type { GameLoop } from "../../engine/GameLoop.js";
import type { GhostEntityState } from "../RelayClient.js";
import type { OnlineRoomClient } from "../OnlineRoomClient.js";

/**
 * Isolated Network Reconciler for Consumable Items (Apples / Food / Batteries).
 *
 * Handles remaining energy Joule synchronization, volumetric collider shrinking,
 * the 1500ms local-holder eating grace window, monotonic depletion guards, and authoritative object deletions.
 */
export class ConsumableNetReconciler {
  /**
   * Synchronizes consumable remaining energy and volumetric scale from a server object snapshot.
   * Returns `true` if the consumable was depleted and destroyed on this tick (caller should `continue`).
   */
  public static syncConsumableObject(
    gameLoop: GameLoop,
    localObj: GameObject,
    sObj: GhostEntityState,
    isHeldByAnyLocalPlayer: boolean
  ): boolean {
    if (localObj.consumableModule && sObj.unlimited !== undefined) {
      localObj.consumableModule.unlimited = sObj.unlimited;
    }

    if (
      localObj.consumableModule &&
      sObj.remainingEnergyJoules !== undefined &&
      !localObj.consumableModule.unlimited
    ) {
      if (sObj.totalEnergyJoules !== undefined && sObj.totalEnergyJoules > 0) {
        localObj.consumableModule.totalEnergyJoulesProp.set(sObj.totalEnergyJoules, localObj.properties);
      }
      if (
        !localObj.consumableModule.initialColliderRadius ||
        localObj.consumableModule.initialColliderRadius <= 0
      ) {
        localObj.consumableModule.initialColliderRadius = localObj.colliderRadius;
      }

      const currentRemaining = localObj.consumableModule.getRemainingEnergy(localObj.properties);
      const nowMs = performance.now();
      const controllerChar: Character | null =
        (localObj.heldBy instanceof Character ? localObj.heldBy : null) ||
        ((localObj as any).grappledBy instanceof Character ? ((localObj as any).grappledBy as Character) : null) ||
        ((localObj as any).telekinesedBy instanceof Character ? ((localObj as any).telekinesedBy as Character) : null) ||
        Array.from(gameLoop.players.values()).find(
          (p) =>
            p.character.heldObject === localObj ||
            p.character.grappledTarget === localObj ||
            p.character.telekineticTarget === localObj
        )?.character ||
        null;

      const isBarfBall =
        localObj.id.startsWith("vomit_glob_") ||
        (localObj.consumableModule.tag || "").trim().toLowerCase() === "vomit";

      if (isBarfBall) {
        if (sObj.remainingEnergyJoules <= 0.001) {
          const eater = controllerChar || (localObj.heldBy as Character) || gameLoop.primaryCharacter!;
          localObj.consumableModule.finishConsumption(eater, localObj, gameLoop.objects, gameLoop.arena);
          return true;
        }
        const isLocalDepositing = Boolean(
          isHeldByAnyLocalPlayer &&
          (controllerChar?.isVomitDepositing || nowMs - ((localObj as any)._lastLocalDepositMs ?? 0) < 450)
        );
        const isLocalEating = Boolean(
          isHeldByAnyLocalPlayer &&
          ((controllerChar && controllerChar.isUsingItem && controllerChar.canConsumeHeldObject()) ||
            nowMs - ((localObj as any)._lastLocalConsumeMs ?? 0) < 1200)
        );
        if (controllerChar && controllerChar.isUsingItem && controllerChar.canConsumeHeldObject() && isHeldByAnyLocalPlayer) {
          (controllerChar as any)._lastEatTime = nowMs;
          (localObj as any)._lastLocalConsumeMs = nowMs;
        }

        const shouldAcceptServer =
          !isHeldByAnyLocalPlayer ||
          (!isLocalDepositing && !isLocalEating) ||
          (isLocalDepositing && sObj.remainingEnergyJoules > currentRemaining) ||
          (isLocalDepositing && currentRemaining - sObj.remainingEnergyJoules > 450) ||
          (isLocalEating && sObj.remainingEnergyJoules < currentRemaining);

        if (shouldAcceptServer && !localObj.isInFlight) {
          localObj.consumableModule.remainingEnergyJoulesProp.set(sObj.remainingEnergyJoules, localObj.properties);
          localObj.consumableModule.isConsumed = false;
          if (typeof sObj.radius === "number" && sObj.radius > 0.05) {
            localObj.colliderRadius = sObj.radius;
            if (localObj.colliderModule) localObj.colliderModule.radius = sObj.radius;
            const curScale = Math.max(0.25, localObj.consumableModule.getScale(localObj.properties));
            localObj.consumableModule.initialColliderRadius = sObj.radius / curScale;
          }
          if (typeof sObj.mass === "number" && sObj.mass > 0.02) {
            localObj.mass = sObj.mass;
            if (localObj.rigidbodyModule) localObj.rigidbodyModule.mass = sObj.mass;
            const curScale = Math.max(0.25, localObj.consumableModule.getScale(localObj.properties));
            localObj.consumableModule.initialMass = sObj.mass / (curScale ** 3);
          }
          if (sObj.name) {
            localObj.name = sObj.name;
          }
        }
        return false;
      }

      if (isHeldByAnyLocalPlayer) {
        // Local holder/grappler/telekineser prediction: enforce monotonic non-increasing depletion
        const isHolderEating = Boolean(
          controllerChar && controllerChar.isUsingItem && controllerChar.canConsumeHeldObject()
        );
        if (isHolderEating && controllerChar) {
          (controllerChar as any)._lastEatTime = nowMs;
          (localObj as any)._lastLocalConsumeMs = nowMs;
        }
        const timeSinceEating = nowMs - ((controllerChar as any)?._lastEatTime || 0);
        const timeSinceObjConsumed = nowMs - ((localObj as any)._lastLocalConsumeMs || 0);
        const isRecentlyEating = isHolderEating || timeSinceEating < 1500 || timeSinceObjConsumed < 1500;
        const hasEverConsumedLocally = (localObj as any)._lastLocalConsumeMs !== undefined;

        // Always accept lower authoritative remaining energy; never roll back upwards while actively eating,
        // during settling, or after local consumption has begun on this finite consumable.
        if (sObj.remainingEnergyJoules < currentRemaining) {
          this.applyEnergyAndScale(localObj, sObj.remainingEnergyJoules);
        } else if (
          !isRecentlyEating &&
          !hasEverConsumedLocally &&
          Math.abs(currentRemaining - sObj.remainingEnergyJoules) > 100
        ) {
          this.applyEnergyAndScale(localObj, sObj.remainingEnergyJoules);
        }

        if (sObj.remainingEnergyJoules <= 0.001) {
          localObj.consumableModule.finishConsumption(
            controllerChar || (localObj.heldBy as Character) || gameLoop.primaryCharacter!,
            localObj,
            gameLoop.objects,
            gameLoop.arena
          );
          return true;
        }
      } else {
        if (sObj.remainingEnergyJoules <= 0.001) {
          const eater = controllerChar || gameLoop.primaryCharacter!;
          localObj.consumableModule.finishConsumption(
            eater,
            localObj,
            gameLoop.objects,
            gameLoop.arena
          );
          return true;
        }
        // Prevent lagging upward rollback after local consumption or while an object is in ballistic flight
        const timeSinceObjConsumed = nowMs - ((localObj as any)._lastLocalConsumeMs || 0);
        const hasEverConsumedLocally = (localObj as any)._lastLocalConsumeMs !== undefined;
        if (
          sObj.remainingEnergyJoules > currentRemaining &&
          (hasEverConsumedLocally || timeSinceObjConsumed < 1500 || localObj.isInFlight)
        ) {
          return false;
        }
        // Defer non-depleting radius/mass adjustments while thrown in flight so physics shapes don't pop mid-air
        if (localObj.isInFlight) {
          return false;
        }
        // Remote observer: display the consumable's authoritative eat progress and shrink in real time
        this.applyEnergyAndScale(localObj, sObj.remainingEnergyJoules);
      }
    }

    return false;
  }

  private static applyEnergyAndScale(localObj: GameObject, remainingJoules: number): void {
    if (!localObj.consumableModule) return;
    const prevRemaining = localObj.consumableModule.getRemainingEnergy(localObj.properties);
    if (
      localObj.consumableModule.initialColliderRadius > 0 &&
      Math.abs(prevRemaining - remainingJoules) < 0.05
    ) {
      return;
    }
    localObj.consumableModule.remainingEnergyJoulesProp.set(remainingJoules, localObj.properties);
    const currentScale = localObj.consumableModule.getScale(localObj.properties);
    const initialRadius =
      localObj.consumableModule.initialColliderRadius || localObj.colliderRadius;
    const targetRadius = Math.max(
      localObj.consumableModule.minRadiusFloor,
      initialRadius * currentScale
    );
    localObj.colliderRadius = targetRadius;
    if (localObj.colliderModule) {
      localObj.colliderModule.radius = targetRadius;
    }
    const initialMass = localObj.consumableModule.initialMass;
    if (initialMass > 0) {
      const targetMass = Math.max(0.05, initialMass * (currentScale ** 3));
      localObj.mass = targetMass;
      if (localObj.rigidbodyModule) {
        localObj.rigidbodyModule.mass = targetMass;
      }
    }
  }

  /**
   * Processes authoritative object deletion events (e.g. depleted food/apple) from a server snapshot.
   */
  public static processObjectDeletionEvents(
    gameLoop: GameLoop,
    client: OnlineRoomClient,
    objectDeletionEvents: Array<{ eventId: string; objectId: string; tick: number }> | undefined
  ): void {
    if (!Array.isArray(objectDeletionEvents) || objectDeletionEvents.length === 0) return;

    for (const del of objectDeletionEvents) {
      const objId = del.objectId;
      gameLoop.deletedConsumableIds.add(objId);
      if (gameLoop.deletedConsumableIds.size > 500) {
        const oldest = gameLoop.deletedConsumableIds.values().next().value;
        if (oldest !== undefined) gameLoop.deletedConsumableIds.delete(oldest);
      }

      // Acknowledge priority deletion event back to server
      client.unacknowledgedObjectDeletionAcks.add(del.eventId);

      // Unconditionally delete object from gameLoop and arena
      const idx = gameLoop.objects.findIndex((o) => o.id === objId);
      if (idx !== -1) {
        const targetObj = gameLoop.objects[idx];
        if (targetObj.heldBy && (targetObj.heldBy as Character).heldObject === targetObj) {
          (targetObj.heldBy as Character).heldObject = null;
        }
        targetObj.isHeld = false;
        targetObj.heldBy = null;
        (targetObj as any).grappledBy = null;
        (targetObj as any).telekinesedBy = null;
        gameLoop.objects.splice(idx, 1);
      }
      for (const p of gameLoop.players.values()) {
        if (p.character.heldObject && p.character.heldObject.id === objId) {
          p.character.heldObject = null;
        }
        if (p.character.grappledTarget && p.character.grappledTarget.id === objId) {
          p.character.releaseGrapple();
        }
        if (p.character.telekineticTarget && p.character.telekineticTarget.id === objId) {
          TelekinesisCapability.releaseTarget(p.character);
        }
      }
      for (const c of gameLoop.allCharacters) {
        if (c.heldObject && c.heldObject.id === objId) {
          c.heldObject = null;
        }
        if (c.grappledTarget && c.grappledTarget.id === objId) {
          c.releaseGrapple();
        }
        if (c.telekineticTarget && c.telekineticTarget.id === objId) {
          TelekinesisCapability.releaseTarget(c);
        }
      }
      if (Array.isArray((gameLoop.arena as any).entities)) {
        const eIdx = (gameLoop.arena as any).entities.findIndex((e: any) => e.id === objId);
        if (eIdx !== -1) {
          (gameLoop.arena as any).entities.splice(eIdx, 1);
        }
      }
    }
  }
}
