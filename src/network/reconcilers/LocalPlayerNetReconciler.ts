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
        const justChoseRespawn = performance.now() - ((targetChar as any)._respawnChosenAtMs ?? 0) < 600;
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
          const resolvedLocalPid =
            targetChar.playerId === "keyboard" || !targetChar.playerId?.includes(":")
              ? "keyboard"
              : targetChar.playerId.split(":")[1];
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
    const localChar = p?.character || (localPlayerId === "keyboard" ? (gameLoop.players.get("keyboard")?.character || gameLoop.playerManager.baseCharacter) : null);
    if (!localChar) return;
    const justChoseRespawn = performance.now() - ((localChar as any)._respawnChosenAtMs ?? 0) < 600;
    if (c.isDying) {
      if (justChoseRespawn) {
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
    } else if (c.isDying === false && justChoseRespawn) {
      (localChar as any)._respawnChosenAtMs = 0;
    }
    if (localChar.isDying || (localChar as any).awaitingServerSpawnConfirm) return;
    const localEpoch = (localChar as any).confirmedSpawnEpoch ?? 0;
    if (c.spawnEpoch !== undefined && localEpoch > 0 && c.spawnEpoch < localEpoch) {
      return;
    }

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
    if (localChar.grappledTarget && c.grappledTargetId === null && grappleAttachGracePassed && !deferDisconnect) {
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
        targetObj.isHeld = true;
        targetObj.heldBy = localChar;
        localChar.hasDiedAwaitingNewPickup = false;
      }
    }

    // Strict Server-Only HP Authority: always adopt server maxHp and currentHp cleanly without client HP mutation
    if (localChar.healthModule) {
      localChar.healthModule.isServerAuthoritativeOnly = true;
    }
    if (c.maxHp !== undefined && localChar.healthModule) {
      localChar.healthModule.maxHpProp.set(c.maxHp, localChar.properties);
    }
    let hpDropped = false;
    if (c.currentHp !== undefined && localChar.healthModule) {
      const nowHpMs = performance.now();
      const prevHpSnapMs = (localChar as any)._lastServerHpSnapMs ?? (nowHpMs - 50);
      const snapDt = Math.max(0.03, Math.min(0.25, (nowHpMs - prevHpSnapMs) / 1000));
      (localChar as any)._lastServerHpSnapMs = nowHpMs;

      const curHp = localChar.healthModule.getCurrentHp(localChar.properties);
      const wasDeadOrZero = curHp <= 0.0001;
      const damageTaken = curHp - c.currentHp;
      if (damageTaken > 0.01) {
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
      } else if (c.currentHp - curHp > 0.01) {
        // If server restored HP from 0 (respawn occurred), reset dynamic values cleanly
        if (wasDeadOrZero && c.currentHp > 10.0) {
          localChar.resetDynamicValues();
          localChar.healthModule.reset(localChar.properties);
        } else {
          // Only synthesize a network-smoothed server_heal bar if no local 60Hz continuous heal
          // modifier (passive_heal or consumable_nutrition) is already actively displayed.
          const hasLocalContinuousHeal = localChar.healthModule.hasActiveContinuousModifier(true, ["server_heal"]);
          if (!hasLocalContinuousHeal) {
            localChar.healthModule.heal(c.currentHp - curHp, localChar.properties, {
              id: "server_heal",
              name: "❤️‍🩹",
              type: "continuous",
              rate: (c.currentHp - curHp) / snapDt,
              color: "#22c55e",
              isHeal: true,
              fromServer: true,
              graceTicks: 8,
            });
          }
        }
      }
      localChar.healthModule.currentHpProp.set(c.currentHp, localChar.properties);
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
      const isActivelyEating = Boolean(localChar.isUsingItem && localChar.canConsumeHeldObject());
      if (isActivelyEating) {
        (localChar as any)._lastEatTime = performance.now();
      }
      const timeSinceEating = performance.now() - ((localChar as any)._lastEatTime || 0);
      const isRecentlyEating = isActivelyEating || timeSinceEating < 1500;

      // If actively eating locally or within settling window, server telemetry trails by network RTT.
      // Never roll back local predicted energy to a lower trailing server value during this window.
      if (isRecentlyEating) {
        if (c.currentEnergyJoules > curEnergy) {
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
    if (localChar.energyPool && c.maxStaminaSeconds !== undefined && c.maxStaminaSeconds > 0) {
      const localMaxS = localChar.energyPool.getMaxStamina(localChar.properties);
      if (Math.abs(c.maxStaminaSeconds - localMaxS) > 1.0) {
        localChar.energyPool.maxStaminaProp.set(c.maxStaminaSeconds, localChar.properties);
        if (localChar.energyGrowthModule?.enabled) {
          localChar.energyGrowthModule.lastAppliedValues["stamina.maxStamina"] = c.maxStaminaSeconds;
        }
      }
    }
    if (localChar.energyPool && c.recoveryThresholdRatio !== undefined) {
      localChar.energyPool.recoveryThresholdRatio = c.recoveryThresholdRatio;
    }
    const mainBus = localChar.getEnergyBus("bus_main") || localChar.energyBusses.values().next().value;
    if (mainBus && c.currentStaminaSeconds !== undefined) {
      const curStam = mainBus.getCurrentStamina(localChar.properties);
      const maxS = mainBus.getMaxStamina(localChar.properties);
      if (c.currentStaminaSeconds <= 0.01) {
        mainBus.currentStaminaProp.set(0, localChar.properties);
      } else if (c.isExhausted) {
        const regenW = Math.max(0, mainBus.getStaminaRegenRate(localChar.properties));
        const recoverCap = Math.max(0, maxS * mainBus.recoveryThresholdRatio - 0.5);
        const projected = Math.min(recoverCap, c.currentStaminaSeconds + regenW * lagSec);
        if (Math.abs(projected - curStam) > 250) {
          mainBus.currentStaminaProp.set(projected, localChar.properties);
        } else {
          mainBus.currentStaminaProp.set(curStam + (projected - curStam) * 0.35, localChar.properties);
        }
      } else {
        const staminaDeadzone = Math.max(150.0, activeDrainWatts * Math.max(0.2, rttSec));
        const stamErr = c.currentStaminaSeconds - curStam;
        if (Math.abs(stamErr) > Math.max(1200.0, staminaDeadzone * 2.5)) {
          mainBus.currentStaminaProp.set(Math.max(0, Math.min(maxS, c.currentStaminaSeconds)), localChar.properties);
        } else if (Math.abs(stamErr) > staminaDeadzone) {
          mainBus.currentStaminaProp.set(Math.max(0, Math.min(maxS, curStam + stamErr * 0.2)), localChar.properties);
        }
      }
    }
    if (c.isExhausted !== undefined && localChar.energyPool) {
      const wasExhausted = localChar.energyPool.isExhausted;
      localChar.energyPool.isExhausted = c.isExhausted;
      if (wasExhausted && !c.isExhausted) {
        const alert = localChar.energyPool.lastInsufficientAlert;
        if (alert && (alert.limitingResource === "stamina" || alert.limitingResource === "both")) {
          localChar.energyPool.lastInsufficientAlert = null;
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
    ghostChars: GhostEntityState[]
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
        const nowMs = performance.now();
        const localSpeed = Math.hypot(localChar.velocity.x, localChar.velocity.y);
        const hasMoveInput = Math.hypot(localChar.movementInput?.x ?? 0, localChar.movementInput?.y ?? 0) > 0.01;
        const isVoluntarilyFlying = Boolean(
          localChar.flightModule?.enabled &&
          (localChar.isFlightAscendHeld ||
            localChar.isFlightDescendHeld ||
            (localChar.flightModule.isActivelyFlying && hasMoveInput))
        );
        const isLocomoting =
          localChar.isActivelyWalking ||
          localChar.isSprinting ||
          isVoluntarilyFlying ||
          Boolean(localChar.locomotionMode === "roll" && (hasMoveInput || Boolean((localChar as any).isBraking))) ||
          hasMoveInput;
        if (isLocomoting) {
          (localChar as any)._lastVoluntaryMoveTime = nowMs;
          (localChar as any)._hasSettledAfterMove = false;
        } else if (localSpeed < 0.08) {
          (localChar as any)._hasSettledAfterMove = true;
        }
        const timeSinceThrow = nowMs - ((localChar as any)._lastThrowRecoilTime ?? 0);
        const isRecoilingFromThrow =
          timeSinceThrow < 750 || (timeSinceThrow < 1500 && localSpeed > 0.15);
        const rttMs = Math.max(0, client.pingMs ?? 0);
        const settleMs = Math.max(280, Math.min(650, rttMs + 140));
        const timeSinceVoluntaryMove = nowMs - ((localChar as any)._lastVoluntaryMoveTime ?? 0);
        const isCoastingFromMove =
          !(localChar as any)._hasSettledAfterMove &&
          !myServerState.isUnderKnockback &&
          localSpeed > 0.15 &&
          timeSinceVoluntaryMove < 600;
        const isRecentlyLocomoting =
          isLocomoting ||
          isRecoilingFromThrow ||
          isCoastingFromMove ||
          timeSinceVoluntaryMove < settleMs;
        const isBackgrounded =
          (typeof document !== "undefined" && document.hidden) ||
          (nowMs - ((gameLoop as any).lastTime ?? nowMs) >= 250);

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
        const isRollingRecentBounce =
          localChar.locomotionMode === "roll" &&
          localChar.lastCollisionTime > 0 &&
          nowMs - localChar.lastCollisionTime < 350;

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
        } else if (dist > 6.0 || (!isRecentlyLocomoting && (dist > 1.5 || isBackgrounded))) {
          localChar.position.x = myServerState.x;
          localChar.position.y = myServerState.y;
          if (myServerState.z !== undefined) {
            applySafeZ(myServerState.z, 1.0, true);
          }
          if (gameLoop.arena && localChar.position.z >= gameLoop.arena.wallHeight - 0.05) {
            const w = gameLoop.arena.getSupportingWall(
              localChar.position.x,
              localChar.position.y,
              localChar.colliderRadius
            );
            if (w) {
              localChar.standingWall = w;
              localChar.supportingSurfaceHeight = w.wallHeight;
              localChar.isDismountFreefall = false;
              if (localChar.climbingModule) localChar.climbingModule.isDismountFreefall = false;
            }
          }
          localChar.velocity.x = myServerState.vx ?? 0;
          localChar.velocity.y = myServerState.vy ?? 0;
        } else if (!isRecentlyLocomoting && dist > 0.025) {
          // Player is idle (not commanding movement): converge promptly toward authoritative position
          // when pushed/bumped externally so stale idle coordinates are not sent back to the server.
          const isLaserOnWallTop = Boolean(
            wallUnderLocal && (localChar.isLaserAiming || localChar.isLaserFiring)
          );
          const blend = dist > 0.6 ? 0.65 : dist > 0.2 ? 0.45 : 0.28;
          if (!(isLaserOnWallTop && dist < 0.25 && !myServerState.isUnderKnockback && !myServerState.grappledBy)) {
            localChar.position.x += dx * blend;
            localChar.position.y += dy * blend;
          }
          if (myServerState.z !== undefined) {
            applySafeZ(myServerState.z, blend);
          }
          const serverVx = myServerState.vx ?? 0;
          const serverVy = myServerState.vy ?? 0;
          const serverSpeed = Math.hypot(serverVx, serverVy);
          if (serverSpeed > 0.5 && localSpeed < 0.35) {
            localChar.velocity.x = serverVx;
            localChar.velocity.y = serverVy;
          } else {
            localChar.velocity.x += (serverVx - localChar.velocity.x) * blend;
            localChar.velocity.y += (serverVy - localChar.velocity.y) * blend;
          }
        } else if (isRecentlyLocomoting) {
          const isContactingRemoteChar = Array.from(gameLoop.playerManager?.remotePlayers?.values?.() ?? []).some((rc) => {
            if (!rc || rc.isDying || rc === localChar) return false;
            const touchR = (localChar.colliderRadius || 0.44) + (rc.colliderRadius || 0.44) + 0.55;
            return Math.hypot(rc.position.x - localChar.position.x, rc.position.y - localChar.position.y) <= touchR;
          });
          if (Boolean(myServerState.grappledBy) && dist > 0.2) {
            localChar.position.x += dx * 0.22;
            localChar.position.y += dy * 0.22;
          } else if (Boolean(myServerState.isUnderKnockback) && !isRollingRecentBounce && dist > 0.15) {
            localChar.position.x += dx * 0.15;
            localChar.position.y += dy * 0.15;
          } else if (isContactingRemoteChar && dist > 0.25) {
            localChar.position.x += dx * 0.25;
            localChar.position.y += dy * 0.25;
          }
        }
      }
    }
  }
}
