/**
 * RemotePlayerNetReconciler.ts
 *
 * Extracted from OnlineSessionManager.ts:
 * Handles remote player & dummy character synchronization from server snapshots:
 * - Inert physical combat dummy sync (HP, position, knockback)
 * - Remote player state sync (HP, laser 3-frame jitter debounce, melee strike seq, heldObject attachment)
 * - Disconnected remote player pruning
 * - Pushing snapshot samples into RemoteEntityInterpolator with latency-adaptive interpDelayMs
 */

import type { GameLoop } from "../../engine/GameLoop.js";
import type { OnlineRoomClient } from "../OnlineRoomClient.js";
import type { GhostEntityState, GhostSnapshot } from "../RelayClient.js";
import { Character } from "../../character/Character.js";
import type { GameObject } from "../../engine/GameObject.js";
import { GrappleCapability } from "../../character/capabilities/GrappleCapability.js";
import { TelekinesisCapability } from "../../character/capabilities/TelekinesisCapability.js";
import { shouldDeferSnapshotGrapple } from "../GrappleSyncGuard.js";
import { isReservedOrArchetypeName, resolvePlayerDisplayName } from "../../engine/PlayerNamePolicy.js";
import { prefabManager } from "../../engine/prefab/PrefabManager.js";
import { BulletManager } from "../../engine/bullet/BulletManager.js";

function findEntity(gameLoop: GameLoop, id: string | null | undefined): GameObject | null {
  if (!id) return null;
  const obj = gameLoop.objects.find((o) => o.id === id);
  if (obj) return obj;
  return gameLoop.allCharacters.find(
    (ch) => ch.id === id || ch.playerId === id || ch.serverCharId === id
  ) || null;
}

export class RemotePlayerNetReconciler {
  private static lastSeenVisualSeqs = new Map<
    string,
    { punch: number; slam: number; dash: number; telepunch: number }
  >();

  /**
   * Synchronize an inert physical combat dummy character from server state.
   */
  public static syncDummyCharacter(gameLoop: GameLoop, c: GhostEntityState): void {
    const dummy = gameLoop.playerManager.dummyCharacters.find((d) => d.id === c.id || d.id === "dummy-1")
      || gameLoop.allCharacters.find((ac) => ac.id === c.id || ac.id === "dummy-1");
    if (!dummy) return;

    if (c.maxHp !== undefined && dummy.healthModule) {
      dummy.healthModule.isServerAuthoritativeOnly = true;
      dummy.healthModule.maxHpProp.set(c.maxHp, dummy.properties);
    }
    if (c.currentHp !== undefined && dummy.healthModule) {
      dummy.healthModule.isServerAuthoritativeOnly = true;
      const curHp = dummy.healthModule.getCurrentHp(dummy.properties);
      const damage = curHp - c.currentHp;
      if (damage > 0.05) {
        dummy.healthModule.takeDamage(damage, dummy.properties, {
          id: "server_damage",
          name: "💢",
          type: "instant",
          amount: damage,
          color: "#f87171",
          isHeal: false,
          fromServer: true,
        });
      } else if (c.currentHp - curHp > 0.05) {
        dummy.healthModule.heal(c.currentHp - curHp, dummy.properties, {
          id: "server_heal",
          name: "❤️‍🩹",
          type: "continuous",
          rate: (c.currentHp - curHp) * 20,
          color: "#22c55e",
          isHeal: true,
          fromServer: true,
        });
      }
      dummy.healthModule.currentHpProp.set(c.currentHp, dummy.properties);
    }

    const isLocalControllerRef = (ch: any): boolean => {
      if (!ch) return false;
      if (gameLoop.players.size === 0 && gameLoop.playerManager.baseCharacter === ch) return true;
      for (const p of gameLoop.players.values()) {
        if (p.character === ch) return true;
      }
      return false;
    };

    const isDummyHeldOrTkOrLaunched =
      Array.from(gameLoop.players.values()).some(
        (p) =>
          p.character.heldObject === dummy ||
          p.character.telekineticTarget === dummy
      ) ||
      Boolean(
        dummy.isInFlight && dummy.lastThrower && isLocalControllerRef(dummy.lastThrower)
      ) ||
      isLocalControllerRef(dummy.heldBy) ||
      isLocalControllerRef(dummy.telekinesedBy);
    const isDummyGrappledByLocal =
      Array.from(gameLoop.players.values()).some((p) => p.character.grappledTarget === dummy) ||
      isLocalControllerRef(dummy.grappledBy);
    const isDummyLocallyControlled = isDummyHeldOrTkOrLaunched || isDummyGrappledByLocal;

    // Sync held/grappled/telekinetic state on dummy ONLY when server says a remote player controls it (or releasing after remote)
    const serverRemoteController = c.heldBy || c.grappledBy || c.telekinesedBy;
    const isServerControlledByLocal = serverRemoteController
      ? Boolean(
        Array.from(gameLoop.players.values()).some(
          (p) =>
            p.id === serverRemoteController ||
            p.character.playerId === serverRemoteController ||
            p.character.serverCharId === serverRemoteController ||
            p.character.id === serverRemoteController
        )
      )
      : false;

    // Sync physical coordinates and velocities
    if (isDummyGrappledByLocal && !isDummyHeldOrTkOrLaunched && c.x !== undefined && c.y !== undefined) {
      const dx = c.x - dummy.position.x;
      const dy = c.y - dummy.position.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 0.35) {
        const blend = dist > 3.0 ? 0.5 : 0.18;
        dummy.position.x += dx * blend;
        dummy.position.y += dy * blend;
        if (c.vx !== undefined) dummy.velocity.x += (c.vx - dummy.velocity.x) * blend;
        if (c.vy !== undefined) dummy.velocity.y += (c.vy - dummy.velocity.y) * blend;
      }
      if (c.facingAngle !== undefined) {
        dummy.facingAngle = c.facingAngle;
      }
    } else if (!isDummyLocallyControlled && c.x !== undefined && c.y !== undefined) {
      const dx = c.x - dummy.position.x;
      const dy = c.y - dummy.position.y;
      const dist = Math.hypot(dx, dy);
      if (dist > 3.0) {
        // Hard snap on large divergence
        dummy.position.x = c.x;
        dummy.position.y = c.y;
        dummy.position.z = c.z ?? dummy.position.z;
        dummy.velocity.x = c.vx ?? 0;
        dummy.velocity.y = c.vy ?? 0;
      } else if (dist > 0.02) {
        // Smooth convergence blend
        const blend = 0.35;
        dummy.position.x += dx * blend;
        dummy.position.y += dy * blend;
        if (c.z !== undefined) {
          dummy.position.z += (c.z - dummy.position.z) * blend;
        }
        if (c.vx !== undefined) dummy.velocity.x += (c.vx - dummy.velocity.x) * blend;
        if (c.vy !== undefined) dummy.velocity.y += (c.vy - dummy.velocity.y) * blend;
      }
      if (c.isUnderKnockback && c.vx !== undefined && c.vy !== undefined) {
        dummy.velocity.x = c.vx;
        dummy.velocity.y = c.vy;
        dummy.applyKnockbackWindow(350);
      }
      if (c.facingAngle !== undefined) {
        dummy.facingAngle = c.facingAngle;
      }
    }

    // Sync held/grappled/telekinetic state on dummy so players can grab/drag/throw the dummy
    if (c.isHeld && c.heldBy) {
      const carrier = gameLoop.allCharacters.find(
        (ch) => ch.playerId === c.heldBy || ch.serverCharId === c.heldBy || ch.id === c.heldBy
      );
      if (carrier && !isServerControlledByLocal) {
        dummy.isHeld = true;
        dummy.heldBy = carrier;
        carrier.heldObject = dummy;
        const relPos = carrier.calculateHeldObjectPosition(gameLoop.arena);
        dummy.position.x = relPos.x;
        dummy.position.y = relPos.y;
        dummy.position.z = relPos.z;
      }
    } else if (dummy.isHeld && c.isHeld === false && !isDummyLocallyControlled) {
      if (dummy.heldBy instanceof Character && dummy.heldBy.heldObject === dummy) {
        dummy.heldBy.heldObject = null;
      }
      dummy.isHeld = false;
      dummy.heldBy = null;
    }
    if (c.grappledBy && !isServerControlledByLocal) {
      const grappler = gameLoop.allCharacters.find(
        (ch) => ch.playerId === c.grappledBy || ch.serverCharId === c.grappledBy || ch.id === c.grappledBy
      );
      if (grappler && !shouldDeferSnapshotGrapple(gameLoop, c.grappledBy, grappler, "connect")) {
        dummy.grappledBy = grappler;
        grappler.grappledTarget = dummy;
      }
    } else if (dummy.grappledBy && c.grappledBy === null && !isDummyLocallyControlled) {
      if (!shouldDeferSnapshotGrapple(gameLoop, dummy.grappledBy.serverCharId || dummy.grappledBy.playerId || dummy.grappledBy.id, dummy.grappledBy, "disconnect")) {
        if (dummy.grappledBy.grappledTarget === dummy) {
          dummy.grappledBy.grappledTarget = null;
        }
        dummy.grappledBy = null;
      }
    }
    if (c.telekinesedBy && !isServerControlledByLocal) {
      const caster = gameLoop.allCharacters.find(
        (ch) => ch.playerId === c.telekinesedBy || ch.serverCharId === c.telekinesedBy || ch.id === c.telekinesedBy
      );
      if (caster) {
        dummy.telekinesedBy = caster;
        caster.telekineticTarget = dummy;
      }
    } else if (dummy.telekinesedBy && c.telekinesedBy === null && !isDummyLocallyControlled) {
      if (dummy.telekinesedBy.telekineticTarget === dummy) {
        dummy.telekinesedBy.telekineticTarget = null;
      }
      dummy.telekinesedBy = null;
    }
  }

  public static markRemoteCharacterOutOfView(gameLoop: GameLoop, charId: string): void {
    const ch =
      gameLoop.playerManager.remotePlayers.get(charId) ??
      gameLoop.allCharacters.find(
        (ac) => ac.id === charId || ac.playerId === charId || ac.serverCharId === charId
      );
    if (!ch) return;
    const isLocal = Array.from(gameLoop.players.values()).some((p) => p.character === ch);
    if (isLocal) return;
    (ch as any)._serverVisibilityState = "outOfView";
    ch.velocity.x = 0;
    ch.velocity.y = 0;
    ch.verticalVelocity = 0;
    ch.isLaserAiming = false;
    ch.isLaserFiring = false;
    if (ch.laserModule) {
      ch.laserModule.isFiring = false;
      ch.laserModule.isAiming = false;
    }
    if (ch.flightModule) {
      ch.flightModule.isActivelyFlying = false;
    }
    gameLoop.interpolator.clearEntity(charId);
    if (ch.playerId) gameLoop.interpolator.clearEntity(ch.playerId);
    if (ch.serverCharId) gameLoop.interpolator.clearEntity(ch.serverCharId);
  }

  public static applyRemoteVisibilitySnapIfReentered(
    gameLoop: GameLoop,
    c: GhostEntityState,
    state: "visible" | "prestream"
  ): void {
    const ch =
      gameLoop.playerManager.remotePlayers.get(c.id) ??
      gameLoop.allCharacters.find(
        (ac) => ac.id === c.id || ac.playerId === c.id || ac.serverCharId === c.id
      );
    if (!ch) return;
    const prev = (ch as any)._serverVisibilityState as string | undefined;
    (ch as any)._serverVisibilityState = state;
    if (prev === "outOfView") {
      ch.position.x = c.x;
      ch.position.y = c.y;
      ch.position.z = c.z;
      ch.velocity.x = c.vx;
      ch.velocity.y = c.vy;
      ch.verticalVelocity = c.vz ?? 0;
      if (c.facingAngle !== undefined) ch.facingAngle = c.facingAngle;
      ch.visualOffset = { x: 0, y: 0 };
      gameLoop.interpolator.clearEntity(c.id);
      if (ch.playerId) gameLoop.interpolator.clearEntity(ch.playerId);
      if (ch.serverCharId) gameLoop.interpolator.clearEntity(ch.serverCharId);
    }
  }

  /**
   * Fully removes a remote character that is dead / choosing its next creature so it does not exist
   * on this client at all (no rendering, collisions, targeting, grabs, or stale interpolation).
   */
  public static removeHiddenRemoteCharacter(gameLoop: GameLoop, charId: string): void {
    const remChar = gameLoop.playerManager.remotePlayers.get(charId);
    if (remChar) {
      remChar.isDying = true;
      (remChar as any).isAwaitingRespawn = true;
      remChar.isLaserAiming = false;
      remChar.isLaserFiring = false;
      if (remChar.laserModule) {
        remChar.laserModule.isFiring = false;
        remChar.laserModule.isAiming = false;
      }
      if (remChar.flightModule) remChar.flightModule.isActivelyFlying = false;
      remChar.releaseAllGrabs(gameLoop.arena);
      gameLoop.playerManager.removeRemoteCharacter(charId);
      if (remChar.playerId) gameLoop.interpolator.clearEntity(remChar.playerId);
      if (remChar.serverCharId) gameLoop.interpolator.clearEntity(remChar.serverCharId);
    }
    gameLoop.interpolator.clearEntity(charId);
    const matches = (ent: any) =>
      Boolean(ent && (ent === remChar || ent.playerId === charId || ent.serverCharId === charId || ent.id === charId));
    for (const obj of gameLoop.objects) {
      if (matches(obj.heldBy)) {
        obj.isHeld = false;
        obj.heldBy = null;
        obj.wakeUp();
      }
      if (matches((obj as any).grappledBy)) (obj as any).grappledBy = null;
      if (matches((obj as any).telekinesedBy)) (obj as any).telekinesedBy = null;
    }
    for (const ch of gameLoop.allCharacters) {
      if (matches(ch.heldBy)) {
        ch.isHeld = false;
        ch.heldBy = null;
      }
      if (matches(ch.heldObject)) ch.heldObject = null;
      if (matches(ch.grappledBy)) ch.grappledBy = null;
      if (matches(ch.telekinesedBy)) ch.telekinesedBy = null;
      if (matches(ch.grappledTarget)) GrappleCapability.releaseGrapple(ch);
      if (matches(ch.telekineticTarget)) TelekinesisCapability.releaseTarget(ch);
    }
  }

  /**
   * Synchronize a remote player character (HP, laser debounce, melee punch sequence, heldObject).
   */
  public static syncRemoteCharacterState(gameLoop: GameLoop, c: GhostEntityState, snapshotSentAt?: number): void {
    // Dead / choosing remote players must not exist on this client until they spawn again
    if (c.isDying || c.isAwaitingCharacterSelect) {
      RemotePlayerNetReconciler.removeHiddenRemoteCharacter(gameLoop, c.id);
      return;
    }
    const prevRemChar = gameLoop.playerManager.remotePlayers.get(c.id);
    const wasDying = Boolean(prevRemChar?.isDying);
    gameLoop.playerManager.syncRemoteCharacter(c);
    const remChar = gameLoop.playerManager.remotePlayers.get(c.id);
    if (!remChar) return;
    const isNewlyCreatedRemote = !prevRemChar || prevRemChar !== remChar;

    if (c.name) {
      const resolved = resolvePlayerDisplayName(c.name, c.playerNumber ?? remChar.playerNumber ?? 1, prefabManager);
      if (remChar.name !== resolved) {
        remChar.name = resolved;
      }
      remChar.hasCustomName = !isReservedOrArchetypeName(c.name, prefabManager);
    }
    if (c.controllerType) {
      remChar.controllerType = c.controllerType;
    }
    if (c.isUsingItem !== undefined) {
      remChar.isUsingItem = Boolean(c.isUsingItem);
    }
    const prevSpawnEpoch = (remChar as any).lastSpawnEpoch as number | undefined;
    const epochChanged =
      c.spawnEpoch !== undefined &&
      prevSpawnEpoch !== undefined &&
      c.spawnEpoch > prevSpawnEpoch;
    if (c.spawnEpoch !== undefined) {
      (remChar as any).lastSpawnEpoch = c.spawnEpoch;
    }

    if (c.isDying) {
      remChar.isDying = true;
      remChar.isLaserAiming = false;
      remChar.isLaserFiring = false;
      if (remChar.laserModule) {
        remChar.laserModule.isFiring = false;
        remChar.laserModule.isAiming = false;
      }
      if (remChar.flightModule) {
        remChar.flightModule.isActivelyFlying = false;
      }
      if (remChar.heldObject || remChar.grappledTarget || remChar.telekineticTarget) {
        remChar.releaseAllGrabs(gameLoop.arena);
      }
      if (remChar.healthModule && c.currentHp !== undefined) {
        remChar.healthModule.isServerAuthoritativeOnly = true;
        remChar.healthModule.currentHpProp.set(0, remChar.properties);
      }
      return;
    } else if ((wasDying && c.isDying === false) || epochChanged) {
      remChar.isDying = false;
      (remChar as any).isAwaitingRespawn = false;
      if (remChar.playerId) gameLoop.interpolator.clearEntity(remChar.playerId);
      if (remChar.serverCharId) gameLoop.interpolator.clearEntity(remChar.serverCharId);
      gameLoop.interpolator.clearEntity(remChar.id);
      if (c.x !== undefined && c.y !== undefined) {
        remChar.position.x = c.x;
        remChar.position.y = c.y;
        remChar.position.z = c.z ?? 0;
        remChar.velocity.x = c.vx ?? 0;
        remChar.velocity.y = c.vy ?? 0;
        if (remChar.hasVerticalVelocity) remChar.verticalVelocity = c.vz ?? 0;
        remChar.supportingSurfaceHeight = c.surfaceZ ?? 0;
      }
    } else if (c.isDying !== undefined) {
      remChar.isDying = Boolean(c.isDying);
    }

    // Immediate cold-buffer position fallback so newly joined or lag-stalled remote players
    // always reflect authoritative coordinates even before 2 interpolator samples accumulate
    if (
      !c.isDying &&
      c.x !== undefined &&
      c.y !== undefined &&
      !remChar.isHeld &&
      !(remChar as any).telekinesedBy &&
      !gameLoop.interpolator?.getInterpolatedState?.(remChar.playerId) &&
      !(remChar.serverCharId && gameLoop.interpolator?.getInterpolatedState?.(remChar.serverCharId))
    ) {
      remChar.position.x = c.x;
      remChar.position.y = c.y;
      remChar.position.z = c.z ?? remChar.position.z;
      if (c.vx !== undefined) remChar.velocity.x = c.vx;
      if (c.vy !== undefined) remChar.velocity.y = c.vy;
      if (remChar.hasVerticalVelocity && c.vz !== undefined) remChar.verticalVelocity = c.vz;
      if (c.surfaceZ !== undefined) remChar.supportingSurfaceHeight = c.surfaceZ;
      if (c.facingAngle !== undefined) remChar.facingAngle = c.facingAngle;
    }
    if (c.locomotionMode) {
      remChar.locomotionMode = c.locomotionMode;
    }
    if (c.isBraking !== undefined) {
      remChar.isBraking = Boolean(c.isBraking);
    }
    if (remChar.rollModule && c.angX !== undefined && c.angY !== undefined && c.angZ !== undefined) {
      remChar.rollModule.angularVelocity.x = c.angX;
      remChar.rollModule.angularVelocity.y = c.angY;
      remChar.rollModule.angularVelocity.z = c.angZ;
    }
    if (remChar.flightModule) {
      if (c.flightEnabled !== undefined) {
        remChar.flightModule.enabled = Boolean(c.flightEnabled);
      }
      if (c.isActivelyFlying !== undefined) {
        remChar.flightModule.isActivelyFlying = Boolean(c.isActivelyFlying);
      }
    }
    const prevMaxHp = remChar.healthModule
      ? Math.max(1, remChar.healthModule.getMaxHp(remChar.properties))
      : 100;
    const nextMaxHp = c.maxHp !== undefined ? Math.max(1, c.maxHp) : prevMaxHp;
    if (c.maxHp !== undefined && remChar.healthModule) {
      remChar.healthModule.isServerAuthoritativeOnly = true;
      remChar.healthModule.maxHpProp.set(nextMaxHp, remChar.properties);
      if (remChar.energyGrowthModule?.enabled) {
        remChar.energyGrowthModule.lastAppliedValues["health.maxHealth"] = nextMaxHp;
      }
    }
    if (c.currentHp !== undefined && remChar.healthModule) {
      remChar.healthModule.isServerAuthoritativeOnly = true;
      const curHp = remChar.healthModule.getCurrentHp(remChar.properties);
      const maxHpChanged = Math.abs(nextMaxHp - prevMaxHp) > 0.05;
      const expectedHp = curHp * (nextMaxHp / prevMaxHp);
      const hpEps = maxHpChanged ? 0.25 : 0.05;
      const damage = expectedHp - c.currentHp;
      const healAmt = c.currentHp - expectedHp;
      if (damage > hpEps) {
        remChar.healthModule.takeDamage(damage, remChar.properties, {
          id: "server_damage",
          name: "💢",
          type: "instant",
          amount: damage,
          color: "#f87171",
          isHeal: false,
          fromServer: true,
        });
      } else if (healAmt > hpEps) {
        remChar.healthModule.heal(healAmt, remChar.properties, {
          id: "server_heal",
          name: "❤️‍🩹",
          type: "continuous",
          rate: healAmt * 20,
          color: "#22c55e",
          isHeal: true,
          fromServer: true,
        });
      }
      remChar.healthModule.currentHpProp.set(c.currentHp, remChar.properties);
    }
    // Sync Laser state on remote character
    if (remChar.laserModule) {
      remChar.isLaserAiming = false; // Aiming line is client-private; remote clients must not render it
      if (c.isLaserFiring) {
        remChar.isLaserFiring = true;
        remChar.laserModule.isFiring = true;
        (remChar as any).laserMissedTicks = 0;
      } else {
        // Absorb 1-2 frame snapshot jitter: require 3 consecutive non-firing snapshots (~50ms) to turn off
        const missed = ((remChar as any).laserMissedTicks ?? 0) + 1;
        (remChar as any).laserMissedTicks = missed;
        if (missed >= 3 || !remChar.isLaserFiring) {
          remChar.isLaserFiring = false;
          remChar.laserModule.isFiring = false;
        }
      }
      if (c.laserAimX !== undefined && c.laserAimY !== undefined) {
        remChar.laserAimTarget = { x: c.laserAimX, y: c.laserAimY };
        // NOTE: Do not clamp currentEndpoint to cursor position! LaserRenderer will raycast to wall or offscreen.
      }
      if (c.laserPowerFraction !== undefined) {
        remChar.laserPowerFraction = c.laserPowerFraction;
      }
    }
    let seen = RemotePlayerNetReconciler.lastSeenVisualSeqs.get(c.id);
    if (!seen) {
      seen = { punch: 0, slam: 0, dash: 0, telepunch: 0 };
      RemotePlayerNetReconciler.lastSeenVisualSeqs.set(c.id, seen);
    }
    const consumeVisualEvent = (
      kind: "punch" | "slam" | "dash" | "telepunch",
      eventTime: number | undefined
    ): boolean => {
      if (eventTime === undefined || !Number.isFinite(eventTime) || eventTime <= 0) return false;
      if (snapshotSentAt !== undefined && seen![kind] > snapshotSentAt + 2000) {
        seen![kind] = 0; // Server restart detected
      }
      if (eventTime <= seen![kind]) return false;
      seen![kind] = eventTime;
      if (snapshotSentAt !== undefined && snapshotSentAt - eventTime > 1500) {
        return false; // Suppress stale historical effect
      }
      if (snapshotSentAt === undefined && (isNewlyCreatedRemote || wasDying || epochChanged)) {
        return false; // Seed baseline on spawn/presence sync without replaying old effect
      }
      return true;
    };

    // Sync Melee visual strike on remote character using local clock
    if (remChar.meleeModule && c.lastVisualPunchTime !== undefined) {
      if (consumeVisualEvent("punch", c.lastVisualPunchTime)) {
        (remChar as any)._lastReceivedPunchSeq = c.lastVisualPunchTime;
        remChar.meleeModule.lastVisualPunchTime = performance.now();
        remChar.meleeModule.lastVisualPunchReach = remChar.meleeModule.getReach(remChar.properties);
        remChar.meleeModule.lastVisualPunchWidth = remChar.meleeModule.getWidth(remChar.properties);
        if (c.visualPunchDirX !== undefined && c.visualPunchDirY !== undefined) {
          remChar.meleeModule.lastVisualPunchDir = { x: c.visualPunchDirX, y: c.visualPunchDirY };
        }
      }
    }
    // Sync Ground Slam visual shockwave ring & armed indicator on remote character using local clock
    remChar.isSlamArmed = Boolean(c.isSlamArmed);
    if (remChar.slamModule && c.lastSlamTime !== undefined) {
      if (consumeVisualEvent("slam", c.lastSlamTime)) {
        (remChar as any)._lastReceivedSlamSeq = c.lastSlamTime;
        remChar.slamModule.lastVisualSlamTime = performance.now();
        remChar.slamModule.lastVisualSlamPos = {
          x: c.slamOriginX ?? remChar.position.x,
          y: c.slamOriginY ?? remChar.position.y,
          z: c.slamOriginZ ?? remChar.position.z,
        };
        remChar.slamModule.lastVisualSlamRadius = c.slamRadius ?? 2.4;
      }
    }
    // Sync Self-Throw / Telekinetic Dash visual launch burst on remote character using local clock
    if (remChar.flightModule && c.lastDashTime !== undefined) {
      if (consumeVisualEvent("dash", c.lastDashTime)) {
        (remChar as any)._lastReceivedDashSeq = c.lastDashTime;
        remChar.flightModule.lastVisualDashTime = performance.now();
        remChar.flightModule.lastVisualDashPos = {
          x: c.dashOriginX ?? remChar.position.x,
          y: c.dashOriginY ?? remChar.position.y,
          z: c.dashOriginZ ?? remChar.position.z,
        };
        remChar.flightModule.lastVisualDashDir = {
          x: c.dashDirX ?? Math.cos(remChar.facingAngle ?? 0),
          y: c.dashDirY ?? Math.sin(remChar.facingAngle ?? 0),
        };
        remChar.flightModule.lastVisualDashSpeed = c.dashSpeed ?? 18.0;
      }
    }
    // Sync Emergency Telepathy link-only low-power indicator so remote clients see the calm dashed aura & trickle
    (remChar as any).isTkLowPowerRemote = Boolean(c.isTkLowPower);
    // Sync Telepunch visual wave & client bullet deflection on remote character using local clock
    if (remChar.telepunchModule && c.lastTelepunchTime !== undefined) {
      if (consumeVisualEvent("telepunch", c.lastTelepunchTime)) {
        (remChar as any)._lastReceivedTelepunchSeq = c.lastTelepunchTime;
        const dirX = c.telepunchDirX ?? Math.cos(remChar.facingAngle ?? 0);
        const dirY = c.telepunchDirY ?? Math.sin(remChar.facingAngle ?? 0);
        const originOverride =
          c.telepunchOriginX !== undefined && c.telepunchOriginY !== undefined
            ? {
              x: c.telepunchOriginX,
              y: c.telepunchOriginY,
              z: c.telepunchOriginZ ?? remChar.position.z,
            }
            : undefined;
        remChar.telepunchBulletManager = BulletManager.getInstance();
        const wave = remChar.telepunchModule.fire(
          remChar,
          dirX,
          dirY,
          gameLoop.arena,
          performance.now(),
          { isVisualOnly: true, bypassCooldown: true, originOverride }
        );
        if (wave && remChar.telepunchModule.deflectBullets) {
          BulletManager.getInstance().deflectBulletsInArc(
            remChar,
            { x: wave.dirX, y: wave.dirY },
            wave.maxTravelDist + 0.25,
            wave.arcAngleDeg,
            {
              originX: wave.originX,
              originY: wave.originY,
              originZ: wave.originZ,
              verticalTolerance: wave.verticalTolerance,
              minLayer: wave.minLayer,
              maxLayer: wave.maxLayer,
              layerHeight: wave.layerHeight,
              alreadyDeflectedIds: wave.deflectedBulletIds,
            }
          );
        }
      }
    }
    // Remote character energy, stamina, and wattage are private to that client and not updated on remote entities
    if (c.heldObjectId) {
      const targetObj = findEntity(gameLoop, c.heldObjectId);
      if (targetObj && targetObj !== remChar) {
        // Detach any other local or remote character still claiming this object so two players never hold the same item
        for (const ch of gameLoop.allCharacters) {
          if (ch !== remChar && ch.heldObject === targetObj) {
            ch.heldObject = null;
          }
        }
        for (const p of gameLoop.players.values()) {
          if (p.character !== remChar && p.character.heldObject === targetObj) {
            p.character.heldObject = null;
          }
        }
        if (gameLoop.playerManager.baseCharacter !== remChar && gameLoop.playerManager.baseCharacter.heldObject === targetObj) {
          gameLoop.playerManager.baseCharacter.heldObject = null;
        }
        if (remChar.heldObject && remChar.heldObject !== targetObj) {
          remChar.heldObject.isHeld = false;
          remChar.heldObject.heldBy = null;
        }
        remChar.heldObject = targetObj;
        targetObj.isHeld = true;
        targetObj.heldBy = remChar;
      }
    } else if (remChar.heldObject && remChar.heldObject instanceof Character) {
      // Release carried character when server says it is no longer held
      const carried = remChar.heldObject;
      remChar.heldObject = null;
      carried.isHeld = false;
      carried.heldBy = null;
    }

    // Sync Grapple tether target on remote character
    if (c.grappledTargetId) {
      if (!shouldDeferSnapshotGrapple(gameLoop, c.id, remChar, "connect")) {
        const gTarget = findEntity(gameLoop, c.grappledTargetId);
        if (gTarget && gTarget !== remChar) {
          remChar.grappledTarget = gTarget;
          (gTarget as any).grappledBy = remChar;
        }
      }
    } else if (remChar.grappledTarget && c.grappledTargetId === null) {
      if (!shouldDeferSnapshotGrapple(gameLoop, c.id, remChar, "disconnect")) {
        GrappleCapability.releaseGrapple(remChar);
      }
    }

    // Sync Telekinetic levitation target on remote character
    if (c.telekineticTargetId) {
      const tkTarget = findEntity(gameLoop, c.telekineticTargetId);
      if (tkTarget && tkTarget !== remChar) {
        remChar.telekineticTarget = tkTarget;
        (tkTarget as any).telekinesedBy = remChar;
      }
    } else if (remChar.telekineticTarget && c.telekineticTargetId === null) {
      TelekinesisCapability.releaseTarget(remChar);
    }
    // Note: If c.heldObjectId is absent for non-character objects, do NOT prematurely null remChar.heldObject here!
    // GameLoop.syncAuthoritativeObjects() needs to detect that remChar was holding it so
    // it can execute the instantaneous throw hand-off and apply ballistic launch physics.
  }

  /**
   * Prune disconnected remote players that are no longer in the authoritative snapshot.
   */
  public static pruneDisconnectedRemotePlayers(gameLoop: GameLoop, activeCharIds: Set<string>): void {
    for (const remId of RemotePlayerNetReconciler.lastSeenVisualSeqs.keys()) {
      if (!activeCharIds.has(remId)) {
        RemotePlayerNetReconciler.lastSeenVisualSeqs.delete(remId);
      }
    }
    for (const remId of gameLoop.playerManager.remotePlayers.keys()) {
      if (!activeCharIds.has(remId)) {
        gameLoop.playerManager.removeRemoteCharacter(remId);
        gameLoop.interpolator.clearEntity(remId);
        for (const obj of gameLoop.objects) {
          if (obj.heldBy && (obj.heldBy as any).playerId === remId) {
            obj.isHeld = false;
            obj.heldBy = null;
            obj.wakeUp();
          }
        }
      }
    }
  }

  /**
   * Push snapshot character samples into RemoteEntityInterpolator with dynamic latency-adaptive delay.
   */
  public static pushInterpolatorSamples(
    gameLoop: GameLoop,
    client: OnlineRoomClient,
    snapshot: GhostSnapshot,
    ghostChars: GhostEntityState[]
  ): void {
    const outOfViewSet = new Set<string>(snapshot.outOfViewCharIds || []);
    const samples: any[] = [];
    for (const gc of ghostChars) {
      if (gc.isDying || gc.isAwaitingCharacterSelect) continue;
      if (outOfViewSet.has(gc.id)) continue;
      samples.push({
        id: gc.id,
        x: gc.x,
        y: gc.y,
        z: gc.z,
        vx: gc.vx,
        vy: gc.vy,
        vz: gc.vz || 0,
        facingAngle: gc.facingAngle ?? 0,
        isClimbing: gc.isClimbing,
        isAboveWalls: gc.isAboveWalls,
        isGrounded: gc.isGrounded,
        surfaceZ: gc.surfaceZ,
        heldObjectId: gc.heldObjectId || (gc.isHolding ? "held" : null),
        heldBy: gc.heldBy,
        color: gc.color,
        radius: gc.radius,
        angX: gc.angX,
        angY: gc.angY,
        angZ: gc.angZ,
      });
    }

    const nowMs = performance.now();

    // Smoothly slew latency-adaptive interpolation delay bounded by elapsed wall-clock time
    // so TCP bursts never step renderTime = nowMs - interpDelayMs backwards.
    if (client.pingMs > 0) {
      const targetDelay = Math.max(65, Math.min(220, client.pingMs * 0.6 + 45));
      const currentDelay = gameLoop.interpolator.interpDelayMs || 65;
      const delta = targetDelay - currentDelay;
      const prevMs = (gameLoop.interpolator as any)._lastDelaySlewMs ?? 0;
      const dtMs = prevMs > 0 ? Math.max(0, Math.min(100, nowMs - prevMs)) : 16.67;
      (gameLoop.interpolator as any)._lastDelaySlewMs = nowMs;
      const maxStep = Math.min(1.5, dtMs * 0.15);
      const step = Math.max(-maxStep, Math.min(maxStep, delta * 0.08));
      gameLoop.interpolator.interpDelayMs = Number((currentDelay + step).toFixed(2));
    }

    // Chronological 60Hz server-timeline stamping:
    // WebSocket/TCP packets at >=45ms ping often arrive in clumps (e.g. 3 snapshots within 0.4ms).
    // Stamping samples on the server's true 60Hz seq timeline (anchored smoothly to local nowMs)
    // preserves exact 16.67ms spacing between consecutive snapshots so remote players never
    // alternate between slow-mo gaps and burst-teleport snaps.
    let sampleTimestampMs = nowMs;
    if (snapshot.seq > 0) {
      const serverTimeMs = snapshot.seq * (1000 / 60);
      const sampleOffsetMs = nowMs - serverTimeMs;
      const interpAny = gameLoop.interpolator as any;
      let clockOffsetMs: number | undefined = interpAny._serverClockOffsetMs;
      if (clockOffsetMs === undefined || Math.abs(sampleOffsetMs - clockOffsetMs) > 500) {
        clockOffsetMs = sampleOffsetMs;
      } else {
        // Track the lower-latency arrival envelope faster than delayed bursts so TCP clumps
        // don't push the playback clock forward and starve the buffer.
        const alpha = sampleOffsetMs < clockOffsetMs ? 0.12 : 0.015;
        clockOffsetMs += (sampleOffsetMs - clockOffsetMs) * alpha;
      }
      interpAny._serverClockOffsetMs = clockOffsetMs;
      const lastStampedMs: number = interpAny._lastStampedSnapshotMs ?? -Infinity;
      let virtualMs = serverTimeMs + clockOffsetMs;
      if (virtualMs <= lastStampedMs) {
        virtualMs = lastStampedMs + 1;
      }
      interpAny._lastStampedSnapshotMs = virtualMs;
      sampleTimestampMs = virtualMs;
    }

    gameLoop.interpolator.pushSnapshot(snapshot.seq, samples, sampleTimestampMs);
  }
}
