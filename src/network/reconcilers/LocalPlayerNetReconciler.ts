/**
 * LocalPlayerNetReconciler.ts
 *
 * Extracted from OnlineSessionManager.ts:
 * Handles authoritative reconciliation for local client characters:
 * - Authoritative death & respawn events (with eventId deduplication and server ACK)
 * - Soft HP, knockback, energy (with 1500ms eating grace window), and stamina reconciliation
 * - Authoritative color, playerNumber, and default name sync
 * - External server pushes & collision convergence (preserving background/idle push sync)
 */

import type { GameLoop } from "../../engine/GameLoop.js";
import type { OnlineRoomClient } from "../OnlineRoomClient.js";
import type { GhostEntityState, DeathRespawnEvent } from "../RelayClient.js";
import { Character } from "../../character/Character.js";
import { GrappleCapability } from "../../character/capabilities/GrappleCapability.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import { shouldDeferSnapshotGrapple } from "../GrappleSyncGuard.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "../../engine/PlayerNamePolicy.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";

export class LocalPlayerNetReconciler {
  /**
   * Process authoritative server death & respawn events.
   */
  public static processDeathRespawnEvents(
    gameLoop: GameLoop,
    client: OnlineRoomClient,
    processedDeathRespawnEventIds: Set<string>,
    deathRespawnEvents?: DeathRespawnEvent[]
  ): void {
    if (!deathRespawnEvents || !Array.isArray(deathRespawnEvents)) return;

    for (const ev of deathRespawnEvents) {
      // Immediately queue acknowledgment back to server so it knows client received it
      client.acknowledgeDeathRespawn(ev.eventId);

      // Deduplicate: only execute dieAndRespawn once per event ID!
      if (processedDeathRespawnEventIds.has(ev.eventId)) {
        continue;
      }
      processedDeathRespawnEventIds.add(ev.eventId);
      if (processedDeathRespawnEventIds.size > 200) {
        const first = processedDeathRespawnEventIds.values().next().value;
        if (first) processedDeathRespawnEventIds.delete(first);
      }

      // Robust match for local character, serverCharId, playerId, or dummy
      let targetChar = gameLoop.allCharacters.find(
        (c) => c.id === ev.targetEntityId ||
          c.serverCharId === ev.targetEntityId ||
          c.playerId === ev.targetEntityId ||
          (c.isDummy && ev.targetEntityId === "dummy-1")
      ) || Array.from(gameLoop.players.values()).find(
        (p) => p.character.serverCharId === ev.targetEntityId ||
          p.id === ev.targetEntityId ||
          p.character.id === ev.targetEntityId ||
          p.character.playerId === ev.targetEntityId
      )?.character;

      const isLocalClientTarget =
        !client.clientId ||
        ev.targetEntityId === client.clientId ||
        ev.targetEntityId.startsWith(`${client.clientId}:`) ||
        ev.targetEntityId === "keyboard" ||
        ev.targetEntityId === "player-1";
      if (!targetChar && gameLoop.primaryCharacter && isLocalClientTarget) {
        targetChar = gameLoop.primaryCharacter;
      }

      if (targetChar) {
        const localEpoch = (targetChar as any).confirmedSpawnEpoch ?? 0;
        if (
          !targetChar.isDummy &&
          ev.spawnEpoch !== undefined &&
          localEpoch > 0 &&
          ev.spawnEpoch < localEpoch
        ) {
          client.acknowledgeDeathRespawn(ev.eventId);
          continue;
        }
        const justChoseRespawn =
          ev.spawnEpoch === undefined &&
          performance.now() - ((targetChar as any)._respawnChosenAtMs ?? 0) < 600;
        if (justChoseRespawn) {
          client.acknowledgeDeathRespawn(ev.eventId);
          continue;
        }

        const isRemoteTarget =
          !targetChar.isDummy &&
          (Boolean((targetChar as any).isRemotePlayer) ||
            targetChar.role === "remote_player" ||
            targetChar.controllerType === "remote");
        if (isRemoteTarget) {
          targetChar.isDying = true;
          (targetChar as any).isAwaitingRespawn = true;
          targetChar.releaseAllGrabs(gameLoop.arena);
          targetChar.resetTransientControlState();
          targetChar.velocity.x = 0;
          targetChar.velocity.y = 0;
          if (targetChar.hasVerticalVelocity) targetChar.verticalVelocity = 0;
          if (targetChar.healthModule) {
            targetChar.healthModule.currentHpProp.set(0, targetChar.properties);
          }
          if (targetChar.playerId) gameLoop.interpolator.clearEntity(targetChar.playerId);
          if (targetChar.serverCharId) gameLoop.interpolator.clearEntity(targetChar.serverCharId);
          gameLoop.interpolator.clearEntity(targetChar.id);
          continue;
        }

        console.log(`💀 [OnlineSession] Processing authoritative death for ${targetChar.id || targetChar.name} (awaiting selection -> (${ev.respawnX}, ${ev.respawnY}, ${ev.respawnZ}))`);
        const savedColor = targetChar.playerColor || targetChar.color;
        if (!targetChar.isDummy) {
          const matchedPlayer = Array.from(gameLoop.players.values()).find((p) => p.character === targetChar);
          const resolvedLocalPid =
            matchedPlayer?.id ||
            (targetChar.playerId?.includes(":")
              ? targetChar.playerId.split(":")[1]
              : (targetChar.playerId || "keyboard"));
          (targetChar as any).isAwaitingRespawn = true;
          (targetChar as any).awaitingServerSpawnConfirm = true;
          client.markAwaitingSpawnConfirm(resolvedLocalPid);
        }
        if (targetChar.isDummy || !targetChar.isDying) {
          targetChar.dieAndRespawn(gameLoop.arena, {
            x: ev.respawnX,
            y: ev.respawnY,
            z: ev.respawnZ
          });
        }
        // Clear awaitingRespawn flag only when immediate respawn occurred (dummies)
        if (targetChar.isDummy) {
          (targetChar as any).isAwaitingRespawn = false;
        }
        if (savedColor) {
          targetChar.playerColor = savedColor;
          targetChar.color = savedColor;
        }
        if (targetChar.isDummy) {
          targetChar.velocity.x = 0;
          targetChar.velocity.y = 0;
          if (targetChar.hasVerticalVelocity) {
            targetChar.verticalVelocity = 0;
          }
          targetChar.supportingSurfaceHeight = ev.respawnZ ?? 0;
        }

        if (targetChar.playerId) {
          gameLoop.interpolator.clearEntity(targetChar.playerId);
        }
        if (targetChar.serverCharId) {
          gameLoop.interpolator.clearEntity(targetChar.serverCharId);
        }
        gameLoop.interpolator.clearEntity(targetChar.id);
        gameLoop.historyBuffer.clear();

        client.acknowledgeDeathRespawn(ev.eventId);
      }
    }
  }

  /**
   * Softly reconcile local character HP, knockback, energy, stamina, and identity from server state.
   */
  public static reconcileLocalCharacterStats(
    gameLoop: GameLoop,
    client: OnlineRoomClient,
    c: GhostEntityState
  ): void {
    const localPlayerId = c.id.includes(":") ? c.id.split(":")[1] : "keyboard";
    const p = gameLoop.players.get(localPlayerId);
    const base = gameLoop.playerManager.baseCharacter;
    const canFallbackToBase = localPlayerId === "keyboard" && (gameLoop.players.size === 0 || base.serverCharId === c.id);
    const localChar = p?.character || (canFallbackToBase ? base : null);
    if (!localChar) return;
    const localEpoch = (localChar as any).confirmedSpawnEpoch ?? 0;
    if (c.spawnEpoch !== undefined && localEpoch > 0 && c.spawnEpoch < localEpoch) {
      return;
    }
    const justChoseRespawn =
      c.spawnEpoch === undefined &&
      performance.now() - ((localChar as any)._respawnChosenAtMs ?? 0) < 600;
    if (c.isDying) {
      if (justChoseRespawn || (localChar as any).awaitingServerSpawnConfirm) {
        return;
      }
      if (!localChar.isDummy) {
        (localChar as any).isAwaitingRespawn = true;
        (localChar as any).awaitingServerSpawnConfirm = true;
        client.markAwaitingSpawnConfirm(localPlayerId);
      }
      if (!localChar.isDying && !localChar.isDummy) {
        localChar.dieAndRespawn(gameLoop.arena);
      }
      return;
    } else if (c.isDying === false && (c.spawnEpoch === undefined || c.spawnEpoch >= localEpoch)) {
      (localChar as any)._respawnChosenAtMs = 0;
    }
    if (localChar.isDying || (localChar as any).awaitingServerSpawnConfirm) return;

    // Sync carrier hold / release if another player picked up or threw this local character
    if (c.isHeld && c.heldBy) {
      const remCarrier = gameLoop.allCharacters.find(
        (ch) => ch !== localChar && (ch.playerId === c.heldBy || ch.serverCharId === c.heldBy || ch.id === c.heldBy)
      );
      if (remCarrier) {
        localChar.isHeld = true;
        localChar.heldBy = remCarrier;
        remCarrier.heldObject = localChar;
        const relPos = remCarrier.calculateHeldObjectPosition(gameLoop.arena);
        localChar.position.x = relPos.x;
        localChar.position.y = relPos.y;
        localChar.position.z = relPos.z;
      }
    } else if (localChar.isHeld && c.isHeld === false) {
      if (localChar.heldBy instanceof Character && localChar.heldBy.heldObject === localChar) {
        localChar.heldBy.heldObject = null;
      }
      localChar.isHeld = false;
      localChar.heldBy = null;
      if (c.vx !== undefined && c.vy !== undefined) {
        localChar.velocity.x = c.vx;
        localChar.velocity.y = c.vy;
        if (c.vz !== undefined && localChar.hasVerticalVelocity) {
          localChar.verticalVelocity = c.vz;
        }
        localChar.applyKnockbackWindow(1200);
      }
    }

    // Sync incoming grapple tether if another player is grappling this local character
    if (c.grappledBy) {
      const remGrappler = gameLoop.allCharacters.find(
        (ch) => ch !== localChar && (ch.playerId === c.grappledBy || ch.serverCharId === c.grappledBy || ch.id === c.grappledBy)
      );
      if (remGrappler && !shouldDeferSnapshotGrapple(gameLoop, c.grappledBy, remGrappler, "connect")) {
        remGrappler.grappledTarget = localChar;
        localChar.grappledBy = remGrappler;
      }
    } else if (localChar.grappledBy && c.grappledBy === null) {
      const prevGrappler = localChar.grappledBy;
      const isRemoteGrappler = Array.from(gameLoop.players.values()).every((pl) => pl.character !== prevGrappler);
      if (isRemoteGrappler && !shouldDeferSnapshotGrapple(gameLoop, prevGrappler.serverCharId || prevGrappler.playerId || prevGrappler.id, prevGrappler, "disconnect")) {
        GrappleCapability.releaseGrapple(prevGrappler);
      }
    }

    // Sync incoming telekinetic levitation if another player is telekinesing this local character
    if (c.telekinesedBy) {
      const remCaster = gameLoop.allCharacters.find(
        (ch) => ch !== localChar && (ch.playerId === c.telekinesedBy || ch.serverCharId === c.telekinesedBy || ch.id === c.telekinesedBy)
      );
      if (remCaster) {
        remCaster.telekineticTarget = localChar;
        localChar.telekinesedBy = remCaster;
      }
    } else if (localChar.telekinesedBy && c.telekinesedBy === null) {
      const prevCaster = localChar.telekinesedBy;
      const isRemoteCaster = Array.from(gameLoop.players.values()).every((pl) => pl.character !== prevCaster);
      if (isRemoteCaster) {
        TelekinesisCapability.releaseTarget(prevCaster);
      }
    }

    // Sync outgoing grapple & telekinesis ownership: immediately detach if server snapped/released after attach grace window
    const nowMs = performance.now();
    const grappleAttachGracePassed = nowMs - ((localChar as any)._grappleAttachedAtMs ?? 0) > 320;
    const deferDisconnect = shouldDeferSnapshotGrapple(
      gameLoop,
      localChar.serverCharId || localChar.playerId || c.id,
      localChar,
      "disconnect"
    );
    const serverStillHoldsGrappled = Boolean(
      localChar.grappledTarget &&
      c.heldObjectId &&
      ((localChar.grappledTarget as any).id === c.heldObjectId ||
        (localChar.grappledTarget as any).playerId === c.heldObjectId ||
        (localChar.grappledTarget as any).serverCharId === c.heldObjectId)
    );
    if (localChar.grappledTarget && c.grappledTargetId === null && !serverStillHoldsGrappled && grappleAttachGracePassed && !deferDisconnect) {
      (localChar as any)._serverClearedGrappleThisTick = true;
      GrappleCapability.releaseGrapple(localChar);
    } else if (localChar.grappledTarget && c.grappledTargetId && grappleAttachGracePassed && !deferDisconnect) {
      const gTarget = localChar.grappledTarget as any;
      const matchesCurrent =
        gTarget.id === c.grappledTargetId ||
        gTarget.playerId === c.grappledTargetId ||
        gTarget.serverCharId === c.grappledTargetId;
      if (!matchesCurrent) {
        const rebound =
          gameLoop.objects.find((o) => o.id === c.grappledTargetId) ||
          gameLoop.allCharacters.find(
            (ch) =>
              ch !== localChar &&
              (ch.id === c.grappledTargetId || ch.playerId === c.grappledTargetId || ch.serverCharId === c.grappledTargetId)
          );
        if (rebound && localChar.grappleModule) {
          (localChar as any)._serverClearedGrappleThisTick = true;
          GrappleCapability.releaseGrapple(localChar);
          localChar.grappleModule.grapple(localChar, rebound);
        } else if (!rebound) {
          (localChar as any)._serverClearedGrappleThisTick = true;
          GrappleCapability.releaseGrapple(localChar);
        }
      }
    }

    const tkAttachGracePassed = nowMs - ((localChar as any)._tkAttachedAtMs ?? 0) > 320;
    if (localChar.telekineticTarget && c.telekineticTargetId === null && tkAttachGracePassed) {
      TelekinesisCapability.releaseTarget(localChar);
    }

    if (localChar.heldObject && !c.heldObjectId) {
      const held = localChar.heldObject;
      const serverStillGrapplesHeld = Boolean(
        c.grappledTargetId &&
        (held.id === c.grappledTargetId ||
          (held as any).playerId === c.grappledTargetId ||
          (held as any).serverCharId === c.grappledTargetId)
      );
      const heldAttachGracePassed = nowMs - ((localChar as any)._heldAttachedAtMs ?? 0) > 650;
      const isFreshLocalVomitGlob =
        held.id.startsWith("vomit_glob_") &&
        Date.now() - ((held as any)._localCreatedAtMs ?? 0) < 1200;
      if (!serverStillGrapplesHeld && heldAttachGracePassed && !isFreshLocalVomitGlob) {
        held.isHeld = false;
        held.heldBy = null;
        localChar.heldObject = null;
        localChar.isUsingItem = false;
      }
    }

    // Recover missed grab_result attachment when late-spawned object appears after server confirmed heldObjectId
    if (c.heldObjectId && !localChar.heldObject && !localChar.grappledTarget && !localChar.telekineticTarget) {
      const targetObj =
        gameLoop.objects.find((o) => o.id === c.heldObjectId) ||
        gameLoop.allCharacters.find(
          (ch) => ch !== localChar && (ch.id === c.heldObjectId || ch.playerId === c.heldObjectId || ch.serverCharId === c.heldObjectId)
        );
      if (
        targetObj &&
        nowMs - ((targetObj as any).lastDroppedTime || 0) > 400 &&
        nowMs - ((localChar as any)._lastThrowRecoilTime ?? 0) > 400
      ) {
        if (targetObj.heldBy && targetObj.heldBy !== localChar && (targetObj.heldBy as any).heldObject === targetObj) {
          (targetObj.heldBy as any).heldObject = null;
        }
        localChar.heldObject = targetObj;
        (localChar as any)._heldAttachedAtMs = nowMs;
        targetObj.isHeld = true;
        targetObj.heldBy = localChar;
        localChar.hasDiedAwaitingNewPickup = false;
      }
    }

    // Strict Server-Only HP Authority: compensate for EnergyGrowth maxHp scaling so energy changes
    // never trigger fake damage/heal modifiers or corrupt baseValues["health.maxHealth"].
    if (localChar.healthModule) {
      localChar.healthModule.isServerAuthoritativeOnly = true;
    }
    const isActivelyEatingNow = Boolean(localChar.isUsingItem && localChar.canConsumeHeldObject());
    if (isActivelyEatingNow) {
      (localChar as any)._lastEatTime = nowMs;
    }
    const isActivelyDepositingNow = Boolean(localChar.isVomitDepositing);
    if (isActivelyDepositingNow) {
      (localChar as any)._lastDepositTime = nowMs;
    }
    const isRecentlyEating = isActivelyEatingNow || nowMs - ((localChar as any)._lastEatTime || 0) < 500;
    const isRecentlyDepositing = isActivelyDepositingNow || nowMs - ((localChar as any)._lastDepositTime || 0) < 600;

    const hasGrowthMaxHp = Boolean(
      localChar.energyGrowthModule?.enabled &&
      localChar.energyGrowthModule.scaledProperties.some(
        (r) => r.enabled && (r.propertyKey || r.key) === "health.maxHealth"
      )
    );
    const prevMaxHp = localChar.healthModule
      ? Math.max(1, localChar.healthModule.getMaxHp(localChar.properties))
      : 100;
    const serverMaxHp = c.maxHp !== undefined ? Math.max(1, c.maxHp) : prevMaxHp;

    let hpDropped = false;
    if (c.currentHp !== undefined && localChar.healthModule) {
      const prevHpSnapMs = (localChar as any)._lastServerHpSnapMs ?? (nowMs - 50);
      const snapDt = Math.max(0.03, Math.min(0.25, (nowMs - prevHpSnapMs) / 1000));
      (localChar as any)._lastServerHpSnapMs = nowMs;

      const curHp = localChar.healthModule.getCurrentHp(localChar.properties);
      const wasDeadOrZero = curHp <= 0.0001;
      const maxHpChanged = Math.abs(serverMaxHp - prevMaxHp) > 0.05;
      const expectedHpAtServerMax = curHp * (serverMaxHp / prevMaxHp);
      const hpEps = maxHpChanged ? 0.25 : 0.02;
      const damageTaken = expectedHpAtServerMax - c.currentHp;
      const healGained = c.currentHp - expectedHpAtServerMax;
      if (damageTaken > hpEps) {
        const auraRate = localChar.healthModule.getActiveContinuousModifierRate(false, ["server_damage"]);
        const isExplainedByContinuousAura =
          auraRate > 0.001 && damageTaken <= auraRate * snapDt * 1.65 + 0.5;
        if (!isExplainedByContinuousAura) {
          hpDropped = true;
          localChar.healthModule.takeDamage(damageTaken, localChar.properties, {
            id: "server_damage",
            name: "💢",
            type: "instant",
            amount: damageTaken,
            color: "#f87171",
            isHeal: false,
            fromServer: true,
          });
        }
      } else if (healGained > hpEps) {
        // If server restored HP from 0 (respawn occurred), reset dynamic values cleanly
        if (wasDeadOrZero && c.currentHp > 10.0) {
          localChar.resetDynamicValues();
          localChar.healthModule.reset(localChar.properties);
        } else {
          // Only synthesize a network-smoothed server_heal bar if no local 60Hz continuous heal
          // modifier (passive_heal or consumable_nutrition) is already actively displayed.
          const hasLocalContinuousHeal = localChar.healthModule.hasActiveContinuousModifier(true, ["server_heal"]);
          if (!hasLocalContinuousHeal) {
            localChar.healthModule.heal(healGained, localChar.properties, {
              id: "server_heal",
              name: "❤️‍🩹",
              type: "continuous",
              rate: healGained / snapDt,
              color: "#22c55e",
              isHeal: true,
              fromServer: true,
              graceTicks: 8,
            });
          }
        }
      }

      if (hasGrowthMaxHp && localChar.energyGrowthModule) {
        const keepLocalMaxHp =
          isRecentlyEating ||
          isRecentlyDepositing ||
          Math.abs(serverMaxHp - prevMaxHp) <= Math.max(2.0, prevMaxHp * 0.12);
        if (!keepLocalMaxHp && c.maxHp !== undefined) {
          localChar.healthModule.maxHpProp.set(serverMaxHp, localChar.properties);
        }
        const effectiveMaxHp = Math.max(1, localChar.healthModule.getMaxHp(localChar.properties));
        localChar.energyGrowthModule.lastAppliedValues["health.maxHealth"] = effectiveMaxHp;
        const serverHpRatio = c.currentHp <= 0.0001 ? 0 : Math.max(0, Math.min(1, c.currentHp / serverMaxHp));
        localChar.healthModule.currentHpProp.set(effectiveMaxHp * serverHpRatio, localChar.properties);
      } else {
        if (c.maxHp !== undefined) {
          localChar.healthModule.maxHpProp.set(serverMaxHp, localChar.properties);
        }
        localChar.healthModule.currentHpProp.set(c.currentHp, localChar.properties);
      }
    } else if (c.maxHp !== undefined && localChar.healthModule) {
      if (!hasGrowthMaxHp) {
        localChar.healthModule.maxHpProp.set(serverMaxHp, localChar.properties);
      } else if (localChar.energyGrowthModule) {
        localChar.energyGrowthModule.lastAppliedValues["health.maxHealth"] =
          localChar.healthModule.getMaxHp(localChar.properties);
      }
    }

    // Apply authoritative knockback impulse only on rising edge (or HP drop), avoiding repeated RTT velocity overwrites
    const justEnteredKnockback = Boolean(c.isUnderKnockback) && !(localChar as any)._wasServerUnderKnockback;
    (localChar as any)._wasServerUnderKnockback = Boolean(c.isUnderKnockback);
    if ((hpDropped || justEnteredKnockback) && c.vx !== undefined && c.vy !== undefined) {
      const lastImpulseMs = (localChar as any)._lastAppliedServerImpulseMs ?? 0;
      const serverSpeed = Math.hypot(c.vx, c.vy);
      const localSpeedNow = Math.hypot(localChar.velocity.x, localChar.velocity.y);
      const isRollingRecentBounce =
        localChar.locomotionMode === "roll" &&
        localChar.lastCollisionTime > 0 &&
        nowMs - localChar.lastCollisionTime < 400 &&
        serverSpeed <= localSpeedNow + 6.0;

      if (nowMs - lastImpulseMs > 250 && serverSpeed > 1.0 && !isRollingRecentBounce) {
        localChar.velocity.x = c.vx;
        localChar.velocity.y = c.vy;
        localChar.applyKnockbackWindow(350);
        (localChar as any)._lastAppliedServerImpulseMs = nowMs;
      }
    }
    const activeDrainWatts = localChar.energyPool
      ? Math.max(0, localChar.energyPool.getCurrentWattage(localChar.properties) || 0)
      : 0;
    const rawRttMs = Math.max(0, client.pingMs ?? 0);
    const rttSec = Math.min(0.5, (rawRttMs + 50) / 1000);
    const lagSec = Math.min(0.4, (rawRttMs * 0.5 + 35) / 1000);

    if (c.currentEnergyJoules !== undefined && localChar.energyPool) {
      const curEnergy = localChar.energyPool.getCurrentEnergy(localChar.properties);

      // If actively eating or depositing into a barf ball locally (or within settling window),
      // server telemetry trails by network RTT. Never roll back local predicted energy against the active direction.
      if (isRecentlyEating) {
        if (c.currentEnergyJoules > curEnergy) {
          localChar.energyPool.currentEnergyProp.set(c.currentEnergyJoules, localChar.properties);
        }
      } else if (isRecentlyDepositing) {
        if (c.currentEnergyJoules <= 0.01) {
          localChar.energyPool.currentEnergyProp.set(0, localChar.properties);
        } else if (c.currentEnergyJoules < curEnergy - 50) {
          localChar.energyPool.currentEnergyProp.set(c.currentEnergyJoules, localChar.properties);
        }
      } else if (c.currentEnergyJoules <= 0.01) {
        localChar.energyPool.currentEnergyProp.set(0, localChar.properties);
      } else {
        const projectedServerEnergy = activeDrainWatts > 10
          ? Math.max(0, c.currentEnergyJoules - activeDrainWatts * lagSec)
          : c.currentEnergyJoules;
        const deadzone = Math.max(250.0, activeDrainWatts * Math.max(0.25, rttSec * 1.25));
        const err = projectedServerEnergy - curEnergy;
        if (Math.abs(err) > Math.max(1500.0, deadzone * 2.5)) {
          localChar.energyPool.currentEnergyProp.set(projectedServerEnergy, localChar.properties);
        } else if (Math.abs(err) > deadzone) {
          localChar.energyPool.setCurrentEnergy(curEnergy + err * 0.15, localChar.properties);
        }
      }
    }
    const hasGrowthMaxStamina = Boolean(
      localChar.energyGrowthModule?.enabled &&
      localChar.energyGrowthModule.scaledProperties.some(
        (r) => r.enabled && (r.propertyKey || r.key) === "stamina.maxStamina"
      )
    );
    const prevMaxStamina = localChar.energyPool
      ? Math.max(1, localChar.energyPool.getMaxStamina(localChar.properties))
      : 5000;
    const serverMaxStamina =
      c.maxStaminaSeconds !== undefined && c.maxStaminaSeconds > 0
        ? Math.max(1, c.maxStaminaSeconds)
        : prevMaxStamina;

    if (localChar.energyPool && c.maxStaminaSeconds !== undefined && c.maxStaminaSeconds > 0) {
      if (hasGrowthMaxStamina && localChar.energyGrowthModule) {
        const keepLocalMaxStamina =
          isRecentlyEating ||
          isRecentlyDepositing ||
          Math.abs(serverMaxStamina - prevMaxStamina) <= Math.max(25.0, prevMaxStamina * 0.12);
        if (!keepLocalMaxStamina && Math.abs(serverMaxStamina - prevMaxStamina) > 1.0) {
          const ratioS = Math.max(
            0,
            Math.min(1, localChar.energyPool.getCurrentStamina(localChar.properties) / prevMaxStamina)
          );
          localChar.energyPool.maxStaminaProp.set(serverMaxStamina, localChar.properties);
          localChar.energyPool.currentStaminaProp.set(serverMaxStamina * ratioS, localChar.properties);
        }
        localChar.energyGrowthModule.lastAppliedValues["stamina.maxStamina"] =
          localChar.energyPool.getMaxStamina(localChar.properties);
      } else if (Math.abs(serverMaxStamina - prevMaxStamina) > 1.0) {
        localChar.energyPool.maxStaminaProp.set(serverMaxStamina, localChar.properties);
      }
    }
    if (localChar.energyPool && c.recoveryThresholdRatio !== undefined) {
      localChar.energyPool.recoveryThresholdRatio = c.recoveryThresholdRatio;
    }
    const mainBus = localChar.getEnergyBus("bus_main") || localChar.energyBusses.values().next().value;
    const lastExhaustedMs = Number((localChar.energyPool as any)?._lastExhaustedAtMs ?? 0);
    const lastBurstMs = Number((localChar.energyPool as any)?._lastBurstAtMs ?? 0);
    const exhaustionGraceMs = Math.max(450, rawRttMs * 2 + 150);
    const burstGraceMs = Math.max(350, rawRttMs * 1.5 + 100);
    const isRecentlyExhaustedLocally = Boolean(
      localChar.energyPool?.isExhausted && nowMs - lastExhaustedMs < exhaustionGraceMs
    );
    const isRecentlyBurstLocally = Boolean(nowMs - lastBurstMs < burstGraceMs);
    const curStamForExhaust = mainBus ? mainBus.getCurrentStamina(localChar.properties) : 0;
    const maxSForExhaust = mainBus ? mainBus.getMaxStamina(localChar.properties) : 5000;
    const recoveryThreshold = maxSForExhaust * (mainBus ? mainBus.recoveryThresholdRatio : 0.2);
    const isLocallyExhaustedBelowThreshold = Boolean(
      localChar.energyPool?.isExhausted && curStamForExhaust < recoveryThreshold - 1.0
    );
    if (mainBus && c.currentStaminaSeconds !== undefined) {
      const curStam = curStamForExhaust;
      const maxS = maxSForExhaust;
      const effectiveServerStamina =
        hasGrowthMaxStamina && serverMaxStamina > 0
          ? Math.max(0, Math.min(maxS, (c.currentStaminaSeconds / serverMaxStamina) * maxS))
          : c.currentStaminaSeconds;
      if (c.currentStaminaSeconds <= 0.01) {
        mainBus.currentStaminaProp.set(0, localChar.properties);
      } else if (c.isExhausted) {
        const regenW = Math.max(0, mainBus.getStaminaRegenRate(localChar.properties));
        const recoverCap = Math.max(0, maxS * mainBus.recoveryThresholdRatio - 0.5);
        const projected = Math.min(recoverCap, effectiveServerStamina + regenW * lagSec);
        if (Math.abs(projected - curStam) > 250) {
          mainBus.currentStaminaProp.set(projected, localChar.properties);
        } else {
          mainBus.currentStaminaProp.set(curStam + (projected - curStam) * 0.35, localChar.properties);
        }
      } else if (
        (isRecentlyExhaustedLocally || isRecentlyBurstLocally || isLocallyExhaustedBelowThreshold) &&
        effectiveServerStamina > curStam
      ) {
        // Ignore trailing pre-burst/pre-exhaustion server stamina snapshots while recovering from local exhaustion
      } else {
        const staminaDeadzone = Math.max(150.0, activeDrainWatts * Math.max(0.2, rttSec));
        const stamErr = effectiveServerStamina - curStam;
        if (Math.abs(stamErr) > Math.max(1200.0, staminaDeadzone * 2.5)) {
          mainBus.currentStaminaProp.set(Math.max(0, Math.min(maxS, effectiveServerStamina)), localChar.properties);
        } else if (Math.abs(stamErr) > staminaDeadzone) {
          mainBus.currentStaminaProp.set(Math.max(0, Math.min(maxS, curStam + stamErr * 0.2)), localChar.properties);
        }
      }
    }
    if (c.isExhausted !== undefined && localChar.energyPool) {
      const wasExhausted = localChar.energyPool.isExhausted;
      if (c.isExhausted) {
        localChar.energyPool.isExhausted = true;
        if (!wasExhausted) {
          (localChar.energyPool as any)._lastExhaustedAtMs = nowMs;
        }
      } else if (
        !isRecentlyExhaustedLocally &&
        (!wasExhausted ||
          (c.currentStaminaSeconds !== undefined &&
            c.currentStaminaSeconds >= recoveryThreshold - 1.0 &&
            curStamForExhaust >= recoveryThreshold * 0.85))
      ) {
        localChar.energyPool.isExhausted = false;
        if (wasExhausted) {
          const alert = localChar.energyPool.lastInsufficientAlert;
          if (alert && (alert.limitingResource === "stamina" || alert.limitingResource === "both")) {
            localChar.energyPool.lastInsufficientAlert = null;
          }
        }
      }
    }
    const authoritativeColor = c.playerColor || c.color || (p ? p.color : client.assignedColor);
    if (authoritativeColor && (localChar.color !== authoritativeColor || localChar.playerColor !== authoritativeColor)) {
      localChar.color = authoritativeColor;
      localChar.playerColor = authoritativeColor;
      if (p) p.color = authoritativeColor;
    }
    if (c.playerNumber !== undefined && localChar.playerNumber !== c.playerNumber) {
      localChar.playerNumber = c.playerNumber;
      if (p) p.playerNumber = c.playerNumber;
    }
    if (!localChar.hasCustomName) {
      const authoritativeName = resolvePlayerDisplayName(c.name, localChar.playerNumber || 1, prefabManager);
      localChar.name = authoritativeName;
      localChar.hasCustomName = !isReservedOrArchetypeName(c.name, prefabManager);
      if (p) p.name = authoritativeName;
    }
  }

  /**
   * Synchronize external server pushes & impulses on local characters.
   */
  public static reconcileLocalCharacterPushes(
    gameLoop: GameLoop,
    client: OnlineRoomClient,
    ghostChars: GhostEntityState[],
    ackedClientTicks?: Record<string, number>
  ): void {
    const allLocalChars: Array<{ char: Character; serverId: string }> = [];
    if (gameLoop.playerManager) {
      for (const p of gameLoop.playerManager.players.values()) {
        const sid = p.character.serverCharId || (p.id === "keyboard" ? (client.clientId || "keyboard") : `${client.clientId}:${p.id}`);
        allLocalChars.push({ char: p.character, serverId: sid });
      }
    }
    if (allLocalChars.length === 0 && gameLoop.primaryCharacter) {
      const localChar = gameLoop.primaryCharacter;
      const localServerId = localChar.serverCharId || client.clientId || "keyboard";
      allLocalChars.push({ char: localChar, serverId: localServerId });
    }

    for (const { char: localChar, serverId: localServerId } of allLocalChars) {
      if (localChar.isDying || (localChar as any).awaitingServerSpawnConfirm || (localChar as any).isAwaitingRespawn) continue;
      if (localChar.isHeld && localChar.heldBy instanceof Character) {
        const relPos = localChar.heldBy.calculateHeldObjectPosition(gameLoop.arena);
        localChar.position.x = relPos.x;
        localChar.position.y = relPos.y;
        localChar.position.z = relPos.z;
        localChar.velocity.x = localChar.heldBy.velocity.x;
        localChar.velocity.y = localChar.heldBy.velocity.y;
        continue;
      }
      const myServerState = ghostChars.find((gc) => gc.id === localServerId);
      if (myServerState && myServerState.isDying) continue;
      const localEpoch = (localChar as any).confirmedSpawnEpoch ?? 0;
      if (myServerState && myServerState.spawnEpoch !== undefined && localEpoch > 0 && myServerState.spawnEpoch < localEpoch) {
        continue;
      }
      if (myServerState) {
        const localSpeed = Math.hypot(localChar.velocity.x, localChar.velocity.y);
        const dx = myServerState.x - localChar.position.x;
        const dy = myServerState.y - localChar.position.y;
        const dist = Math.hypot(dx, dy);
        const isExternallyLevitatedOrLaunched =
          Boolean(myServerState.telekinesedBy) || Boolean(myServerState.isInFlight);
        const isCoupledWithRemoteChar = Boolean(
          myServerState.grappledBy ||
          myServerState.telekinesedBy ||
          (localChar.grappledTarget && localChar.grappledTarget.isCharacter) ||
          (localChar.telekineticTarget && localChar.telekineticTarget.isCharacter)
        );

        const wallUnderLocal =
          localChar.standingWall &&
            gameLoop.arena?.testWallOverlap(
              localChar.position.x,
              localChar.position.y,
              localChar.colliderRadius,
              localChar.standingWall
            )
            ? localChar.standingWall
            : null;
        const protectWallTopZ = Boolean(
          wallUnderLocal && !myServerState.isUnderKnockback && !myServerState.grappledBy && !myServerState.telekinesedBy
        );
        const applySafeZ = (targetZ: number, blend: number, snap: boolean = false) => {
          const clampedZ =
            protectWallTopZ && targetZ < wallUnderLocal!.wallHeight - 0.02
              ? Math.max(localChar.position.z, wallUnderLocal!.wallHeight)
              : targetZ;
          if (snap) {
            localChar.position.z = clampedZ;
          } else if (Math.abs(clampedZ - localChar.position.z) > 0.01) {
            localChar.position.z += (clampedZ - localChar.position.z) * blend;
          }
          if (protectWallTopZ && wallUnderLocal && localChar.position.z < wallUnderLocal.wallHeight) {
            localChar.position.z = wallUnderLocal.wallHeight;
            localChar.supportingSurfaceHeight = wallUnderLocal.wallHeight;
            localChar.isDismountFreefall = false;
            if (localChar.climbingModule) localChar.climbingModule.isDismountFreefall = false;
          }
        };

        if (isExternallyLevitatedOrLaunched) {
          const blend = 0.55;
          localChar.position.x += dx * blend;
          localChar.position.y += dy * blend;
          if (myServerState.z !== undefined) {
            localChar.position.z += (myServerState.z - localChar.position.z) * blend;
          }
          if (myServerState.vx !== undefined) localChar.velocity.x = myServerState.vx;
          if (myServerState.vy !== undefined) localChar.velocity.y = myServerState.vy;
          if (myServerState.vz !== undefined && localChar.hasVerticalVelocity) {
            localChar.verticalVelocity = myServerState.vz;
          }
        } else if (isCoupledWithRemoteChar) {
          if (dist > 2.5) {
            localChar.position.x = myServerState.x;
            localChar.position.y = myServerState.y;
            if (myServerState.z !== undefined) applySafeZ(myServerState.z, 1.0, true);
            localChar.velocity.x = myServerState.vx ?? 0;
            localChar.velocity.y = myServerState.vy ?? 0;
          } else {
            if (dist > 0.04) {
              const posBlend = myServerState.grappledBy ? 0.24 : 0.18;
              localChar.position.x += dx * posBlend;
              localChar.position.y += dy * posBlend;
            }
            if (myServerState.z !== undefined && Math.abs(myServerState.z - localChar.position.z) > 0.025) {
              applySafeZ(myServerState.z, myServerState.grappledBy ? 0.24 : 0.18);
            }
            if (myServerState.vx !== undefined && myServerState.vy !== undefined) {
              const velBlend = myServerState.grappledBy ? 0.24 : 0.16;
              localChar.velocity.x += (myServerState.vx - localChar.velocity.x) * velBlend;
              localChar.velocity.y += (myServerState.vy - localChar.velocity.y) * velBlend;
            }
          }
        } else {
          // Chronological tick-matched reconciliation using StateHistoryBuffer:
          // Compare the server's authoritative state at `ackedTick` against what this client
          // actually predicted at that EXACT tick `ackedTick` (instead of comparing past server
          // coordinates against present client coordinates). This makes self-jitter against own
          // movement mathematically impossible at any ping while preserving immediate push/block sync.
          const serverVx = myServerState.vx ?? 0;
          const serverVy = myServerState.vy ?? 0;
          const serverSpeed = Math.hypot(serverVx, serverVy);
          const ackedTick = ackedClientTicks ? ackedClientTicks[localServerId] : undefined;
          const prevAckedTick: number = (localChar as any)._lastReconciledAckedTick ?? 0;

          if (ackedTick !== undefined && ackedTick > 0) {
            if (prevAckedTick > 0 && ackedTick < prevAckedTick) {
              if (prevAckedTick - ackedTick > 120) {
                (localChar as any)._lastReconciledAckedTick = ackedTick;
              } else {
                // Strictly reject older chronological snapshot
                continue;
              }
            } else {
              (localChar as any)._lastReconciledAckedTick = ackedTick;
            }
          }

          const histFrame =
            ackedTick !== undefined && ackedTick > 0 ? gameLoop.historyBuffer.get(ackedTick) : null;
          const histChar = histFrame
            ? histFrame.snapshot.entities.find((e) => e.id === localChar.id)
            : null;

          if (histChar && ackedTick !== undefined) {
            const errX = myServerState.x - histChar.x;
            const errY = myServerState.y - histChar.y;
            const errDist = Math.hypot(errX, errY);

            if (errDist > 0.08) {
              const blend = errDist > 2.5 ? 1.0 : 0.28;
              const prevX = localChar.position.x;
              const prevY = localChar.position.y;
              const r = localChar.hasCollider ? localChar.colliderRadius : 0.35;
              const candX = Math.max(r, Math.min(gameLoop.arena.width - r, prevX + errX * blend));
              const candY = Math.max(r, Math.min(gameLoop.arena.height - r, prevY + errY * blend));
              localChar.position.x = candX;
              localChar.position.y = candY;

              const appliedX = localChar.position.x - prevX;
              const appliedY = localChar.position.y - prevY;
              // Shift recorded history [ackedTick .. currentTick] by the exact applied delta
              // so subsequent ticks never re-apply the same correction or oscillate back and forth.
              for (let t = ackedTick; t <= gameLoop.currentTick; t++) {
                const f = gameLoop.historyBuffer.get(t);
                if (!f) continue;
                const ent = f.snapshot.entities.find((e) => e.id === localChar.id);
                if (ent) {
                  ent.x += appliedX;
                  ent.y += appliedY;
                }
              }

              const histSpeed = Math.hypot(histChar.vx, histChar.vy);
              const velErr = Math.hypot(serverVx - histChar.vx, serverVy - histChar.vy);
              if (velErr > 0.4 && (myServerState.isUnderKnockback || serverSpeed > histSpeed)) {
                localChar.velocity.x += (serverVx - localChar.velocity.x) * blend;
                localChar.velocity.y += (serverVy - localChar.velocity.y) * blend;
              }
            }
            // Apply authoritative upward knockback pop (e.g. from a remote player's Ground Slam)
            if (
              myServerState.isUnderKnockback &&
              myServerState.vz !== undefined &&
              localChar.hasVerticalVelocity &&
              myServerState.vz > (localChar.verticalVelocity ?? 0) + 0.6
            ) {
              localChar.verticalVelocity = myServerState.vz;
              localChar.standingWall = null;
              if (myServerState.z !== undefined && myServerState.z > localChar.position.z) {
                applySafeZ(myServerState.z, 0.5);
              }
            }
          } else {
            // Fallback when ackedTick is outside the 60-tick history buffer (e.g. initial join or >1000ms lag):
            // Wall-safe, non-overshooting latency projection along server velocity.
            const rawRttMs = Math.max(0, client.pingMs ?? 0);
            const leadSec = myServerState.isUnderKnockback
              ? Math.min(0.12, (rawRttMs * 0.5) / 1000)
              : Math.min(0.25, (rawRttMs + 16) / 1000);

            let targetX = myServerState.x;
            let targetY = myServerState.y;
            if (serverSpeed > 0.05 && leadSec > 0 && gameLoop.arena) {
              const dirX = serverVx / serverSpeed;
              const dirY = serverVy / serverSpeed;
              const maxProjDist = serverSpeed * leadSec;
              let projDist = maxProjDist;
              if (!myServerState.isUnderKnockback) {
                const aheadAlongVel = (-dx) * dirX + (-dy) * dirY;
                projDist = Math.max(0, Math.min(maxProjDist, aheadAlongVel));
              }
              if (projDist > 0.001) {
                const r = localChar.hasCollider ? localChar.colliderRadius : 0.35;
                const candX = Math.max(r, Math.min(gameLoop.arena.width - r, myServerState.x + dirX * projDist));
                const candY = Math.max(r, Math.min(gameLoop.arena.height - r, myServerState.y + dirY * projDist));
                let hitsWall = false;
                const sZ = myServerState.z ?? localChar.position.z;
                if (sZ < gameLoop.arena.wallHeight - 0.05) {
                  for (const wall of gameLoop.arena.walls) {
                    if (sZ >= wall.wallHeight - 0.05) continue;
                    if (gameLoop.arena.testWallOverlap(candX, candY, r, wall)) {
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

            const effDx = targetX - localChar.position.x;
            const effDy = targetY - localChar.position.y;
            const effDist = Math.hypot(effDx, effDy);
            const deadzone = myServerState.isUnderKnockback
              ? 0.06
              : Math.min(0.18, Math.max(0.06, serverSpeed * 0.02));
            if (effDist > deadzone) {
              const blend = effDist > 2.0 ? 1.0 : 0.25;
              localChar.position.x += effDx * blend;
              localChar.position.y += effDy * blend;
              if (serverSpeed > localSpeed) {
                localChar.velocity.x += (serverVx - localChar.velocity.x) * blend;
                localChar.velocity.y += (serverVy - localChar.velocity.y) * blend;
              }
            }
          }
        }
      }
    }
  }
}
