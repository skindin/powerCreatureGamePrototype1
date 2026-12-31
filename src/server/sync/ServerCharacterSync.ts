/**
 * ServerCharacterSync.ts
 *
 * TIER 2 (Protected) Module:
 * Extracted from ServerGameSimulation.ts:
 * Synchronizes authoritative server characters from incoming client telemetry packets.
 * Includes the Dual Competing Authority Channels guard (`hasPendingThrow`) so raw telemetry
 * never drops a held object before a queued `isThrow` packet or reliable throw action executes.
 */

import type { ServerGameSimulation } from "../ServerGameSimulation.js";
import type { GhostEntityState } from "../../network/RelayClient.js";
import { Character } from "../../character/Character.js";

export class ServerCharacterSync {
  /**
   * Synchronizes all authoritative server characters from client telemetry packets.
   */
  public static syncCharactersFromPacket(sim: ServerGameSimulation, clientChars: GhostEntityState[]): void {
    if (!Array.isArray(clientChars) || clientChars.length === 0) return;
    for (const c of clientChars) {
      ServerCharacterSync.syncCharacterFromPacket(sim, c);
    }
  }

  /**
   * Synchronizes the authoritative server character from client telemetry packets.
   * Updates velocity and coordinates directly so the server player ghost stays locked to the client.
   */
  public static syncCharacterFromPacket(sim: ServerGameSimulation, clientChar: GhostEntityState): void {
    if (!clientChar) return;

    const charId = clientChar.id || "keyboard";
    const sChar = sim.characters.get(charId);
    if (!sChar) {
      // In authoritative server mode, ignore telemetry for unknown/unregistered characters
      return;
    }

    // Hold dead server player characters stationary and dead until the server explicitly spawns them on switch_character.
    if (sChar.isDying || (sChar as any).isAwaitingCharacterSelect) {
      sChar.velocity.x = 0;
      sChar.velocity.y = 0;
      if (sChar.hasVerticalVelocity) sChar.verticalVelocity = 0;
      return;
    }

    const serverEpoch = (sChar as any).spawnEpoch ?? 0;
    const clientEpoch = clientChar.spawnEpoch;

    // Reject stale telemetry from any earlier spawn epoch so delayed packets never pull a respawned player back
    if (clientEpoch !== undefined && serverEpoch > 0 && clientEpoch < serverEpoch) {
      return;
    }

    // Server-authoritative spawn confirmation lock (connect & respawn):
    // Keep server character locked at authoritative spawn coordinates until client confirms matching spawnEpoch
    // (or aligns within 1.5m when legacy packets omit spawnEpoch).
    if ((sChar as any).awaitingSpawnConfirmation || (sChar as any).isRespawnLocked) {
      const authPos = (sChar as any).authoritativeSpawnPos || (sChar as any).authoritativeRespawnPos;
      let isConfirmed = false;
      if (clientEpoch !== undefined && serverEpoch > 0) {
        isConfirmed = clientEpoch === serverEpoch;
      } else if (authPos) {
        isConfirmed = Math.hypot(clientChar.x - authPos.x, clientChar.y - authPos.y) <= 1.5;
      }
      if (isConfirmed) {
        (sChar as any).awaitingSpawnConfirmation = false;
        (sChar as any).isRespawnLocked = false;
      } else {
        if (authPos) {
          sChar.position.x = authPos.x;
          sChar.position.y = authPos.y;
          sChar.position.z = authPos.z ?? 0;
        }
        sChar.velocity.x = 0;
        sChar.velocity.y = 0;
        if (sChar.hasVerticalVelocity) sChar.verticalVelocity = 0;
        return;
      }
    }

    // Secondary check against active unacknowledged pending death events
    for (const pending of sim.pendingDeathRespawnEvents.values()) {
      const isTarget = pending.event.targetEntityId === charId ||
                       pending.event.targetEntityId === sChar.id ||
                       pending.event.targetEntityId === sChar.playerId ||
                       pending.event.targetEntityId === (sChar as any).serverCharId;
      const hasAcked = pending.acks.has(charId) ||
                       pending.acks.has(sChar.id) ||
                       (sChar.playerId && pending.acks.has(sChar.playerId)) ||
                       ((sChar as any).serverCharId && pending.acks.has((sChar as any).serverCharId));
      if (isTarget && !hasAcked) {
        sChar.position.x = pending.event.respawnX;
        sChar.position.y = pending.event.respawnY;
        sChar.position.z = pending.event.respawnZ;
        sChar.velocity.x = 0;
        sChar.velocity.y = 0;
        if (sChar.hasVerticalVelocity) sChar.verticalVelocity = 0;
        return;
      }
    }

    const now = performance.now();

    if (clientChar.isDying) {
      sChar.isDying = true;
      sChar.velocity.x = 0;
      sChar.velocity.y = 0;
      if (sChar.hasVerticalVelocity) sChar.verticalVelocity = 0;
      return;
    }

    // Sync caster telekinetic intent fields from clientChar
    if (sChar.telekinesisModule) {
      if (clientChar.tkIsGroundedHold !== undefined) {
        sChar.telekinesisModule.isGroundedHold = Boolean(clientChar.tkIsGroundedHold);
      }
      if (clientChar.tkIsMovementDisabled !== undefined) {
        sChar.telekinesisModule.isMovementDisabled = Boolean(clientChar.tkIsMovementDisabled);
        if (sChar.telekinesisModule.isMovementDisabled) {
          sChar.telekinesisModule.targetHoldZ = null;
          sChar.isTelekineticElevationControl = false;
        }
      }
      if (clientChar.tkTargetHoldZ !== undefined && clientChar.tkTargetHoldZ !== null && !sChar.telekinesisModule.isMovementDisabled) {
        sChar.telekinesisModule.targetHoldZ = clientChar.tkTargetHoldZ;
      }
    }
    if (clientChar.tkAimX !== undefined && clientChar.tkAimY !== undefined) {
      sChar.telekineticAimPos = { x: clientChar.tkAimX, y: clientChar.tkAimY };
    }

    // If carried overhead by another character on the server, the carrier dictates position & velocity
    if (sChar.isHeld && sChar.heldBy) {
      if (clientChar.facingAngle !== undefined) {
        sChar.facingAngle = clientChar.facingAngle;
      }
      return;
    }

    // If in ballistic flight (just thrown / TK-flung), let authoritative server physics drive arc & landing
    if (sChar.isInFlight) {
      if (clientChar.facingAngle !== undefined) {
        sChar.facingAngle = clientChar.facingAngle;
      }
      return;
    }

    const isClientMoving = Math.hypot(clientChar.vx, clientChar.vy) > 0.1;

    // If telekinetically levitated by another character on the server, let caster's TK actuation + victim's live input solve in one shared tick
    const rawServerTkCaster =
      ((sChar as any).telekinesedBy instanceof Character ? ((sChar as any).telekinesedBy as Character) : null) ||
      sim.allCharacters.find((other) => other !== sChar && other.telekineticTarget === sChar) ||
      null;
    const serverTkCaster =
      rawServerTkCaster && !rawServerTkCaster.telekinesisModule?.isMovementSuppressed(rawServerTkCaster)
        ? rawServerTkCaster
        : null;
    const serverGrappler =
      ((sChar as any).grappledBy instanceof Character ? ((sChar as any).grappledBy as Character) : null) ||
      sim.allCharacters.find((other) => other !== sChar && other.grappledTarget === sChar) ||
      null;
    const isGrapplingCharacter = Boolean(sChar.grappledTarget instanceof Character);
    const isTelekinesingCharacter = Boolean(
      sChar.telekineticTarget instanceof Character &&
      !sChar.telekinesisModule?.isMovementSuppressed(sChar)
    );

    const syncClientExhaustion = () => {
      if (clientChar.isExhausted === undefined) return;
      const prevClientExhausted = Boolean((sChar as any)._prevClientExhausted);
      const nextClientExhausted = Boolean(clientChar.isExhausted);
      (sChar as any)._prevClientExhausted = nextClientExhausted;
      if (
        nextClientExhausted &&
        !prevClientExhausted &&
        sChar.energyPool?.enabled &&
        !sChar.energyPool.infiniteEnergy &&
        !sChar.energyPool.isExhausted
      ) {
        const maxS = sChar.energyPool.getMaxStamina(sChar.properties);
        const curS = sChar.energyPool.getCurrentStamina(sChar.properties);
        if (curS < maxS * Math.max(0.25, sChar.energyPool.recoveryThresholdRatio * 1.25)) {
          sChar.energyPool.setCurrentStamina(0, sChar.properties);
        }
      }
    };

    const syncCoupledMetadata = () => {
      if (clientChar.facingAngle !== undefined) {
        sChar.facingAngle = clientChar.facingAngle;
      }
      if (
        clientChar.isUsingItem !== undefined &&
        !(sChar as any)._serverEatingActive &&
        performance.now() - ((sChar as any)._lastPriorityEatMs ?? 0) > 200
      ) {
        sChar.isUsingItem = Boolean(clientChar.isUsingItem);
      }
      syncClientExhaustion();
      if (clientChar.locomotionMode !== undefined) {
        sChar.locomotionMode = clientChar.locomotionMode;
      }
      if (clientChar.isBraking !== undefined) {
        (sChar as any).isBraking = Boolean(clientChar.isBraking);
      }
      if (sChar.flightModule && clientChar.flightEnabled !== undefined) {
        sChar.flightModule.enabled = Boolean(clientChar.flightEnabled);
      }
      (sChar as any)._freshClientFlightState = null;
    };

    if (serverTkCaster) {
      sChar.isClimbing = false;
      syncCoupledMetadata();
      return;
    }

    // Character-vs-character grapple or TK caster: consolidate both players' live inputs in one shared server tick
    if (serverGrappler || isGrapplingCharacter || isTelekinesingCharacter) {
      if (clientChar.isClimbing !== undefined) {
        sChar.isClimbing = clientChar.isClimbing;
      }
      syncCoupledMetadata();
      if (sChar.flightModule && clientChar.isActivelyFlying !== undefined) {
        sChar.flightModule.isActivelyFlying = Boolean(clientChar.isActivelyFlying);
      }
      return;
    }

    const impactWindowMs = sChar.locomotionMode === "roll" ? 100 : 400;
    const isActivelyFlyingNow = Boolean(
      sChar.flightModule?.enabled &&
      (sChar.flightModule.isActivelyFlying || clientChar.isActivelyFlying)
    );
    const hasRecentImpact = sChar.isUnderKnockback || (
      !isActivelyFlyingNow &&
      sChar.lastCollisionTime > 0 &&
      (now - sChar.lastCollisionTime < impactWindowMs)
    );
    const hasRecentServerDash =
      ((sChar as any)._lastServerDashTime ?? 0) > 0 &&
      now - ((sChar as any)._lastServerDashTime ?? 0) < 220;
    const hasRecentDashReject =
      ((sChar as any)._lastServerDashRejectTime ?? 0) > 0 &&
      now - ((sChar as any)._lastServerDashRejectTime ?? 0) < 350;

    const prevX = sChar.position.x;
    const prevY = sChar.position.y;
    const prevZ = sChar.position.z;
    const prevVx = sChar.velocity.x;
    const prevVy = sChar.velocity.y;

    // 1. Synchronize Linear and Vertical Velocity
    if (hasRecentDashReject) {
      // Server rejected an unauthorized/unaffordable self-throw dash: keep authoritative server velocities
    } else if (hasRecentServerDash && Math.hypot(clientChar.vx, clientChar.vy) < Math.hypot(sChar.velocity.x, sChar.velocity.y) - 4.0) {
      // Protect freshly executed authoritative server self-throw velocity from stale pre-dash client packets
    } else if (hasRecentImpact) {
      // Character has an active collision impulse on the server (e.g. was pushed or hit by thrown object).
      // Blend voluntary client velocity with impulse velocity instead of wiping out the impulse!
      if (isClientMoving) {
        sChar.velocity.x += (clientChar.vx - sChar.velocity.x) * 0.3;
        sChar.velocity.y += (clientChar.vy - sChar.velocity.y) * 0.3;
      }
    } else if (serverGrappler) {
      // Blend velocity smoothly so GrappleCapability can solve inverse-mass tug-of-war on the server
      sChar.velocity.x += (clientChar.vx - sChar.velocity.x) * 0.5;
      sChar.velocity.y += (clientChar.vy - sChar.velocity.y) * 0.5;
    } else {
      sChar.velocity.x = clientChar.vx;
      sChar.velocity.y = clientChar.vy;
    }

    if (sChar.hasVerticalVelocity && clientChar.vz !== undefined && !hasRecentDashReject) {
      const surfaceZ = sChar.supportingSurfaceHeight ?? 0;
      const isServerGrounded = sChar.isRestingOnSurface ||
        (Math.abs(sChar.position.z - surfaceZ) <= 0.08 && Math.abs(sChar.verticalVelocity) <= 0.8);

      // If client took off jumping while server character was grounded, authoritatively execute jump
      // so energy and stamina are deducted and synchronized on the authoritative server
      // Guard: flying characters adjust verticalVelocity via FlightCapability rather than discrete jump()
      const hasFlight = Boolean(sChar.flightModule?.enabled || clientChar.flightEnabled || clientChar.isActivelyFlying);
      if (
        isServerGrounded &&
        !sChar.isClimbing &&
        !sChar.isHeld &&
        !hasRecentImpact &&
        !hasFlight &&
        clientChar.vz > 1.0
      ) {
        const moveInput = isClientMoving ? { x: clientChar.vx, y: clientChar.vy } : undefined;
        sChar.jump(sim.arena, moveInput);
      }

      if (hasRecentServerDash && clientChar.vz < sChar.verticalVelocity - 3.0) {
        // Keep authoritative server upward launch velocity against stale pre-dash client packets
      } else if (!hasRecentImpact || clientChar.vz > sChar.verticalVelocity) {
        sChar.verticalVelocity = clientChar.vz;
      }
    }

    // 2. Synchronize Physical Coordinates
    const dx = clientChar.x - sChar.position.x;
    const dy = clientChar.y - sChar.position.y;
    const dist = Math.hypot(dx, dy);
    const isHardSnap = dist > 3.5 || (dist > 2.5 && !serverGrappler);

    if (hasRecentDashReject) {
      // Hold authoritative server coordinates while client reconciles back from a rejected dash
    } else if (isHardSnap) {
      // Large difference (teleport or initial join): snap
      sChar.position.x = clientChar.x;
      sChar.position.y = clientChar.y;
      sChar.position.z = clientChar.z;
    } else if (serverGrappler && !hasRecentImpact) {
      // Allow natural inverse-mass tug-of-war & breakout on server without hard tether clamping
      sChar.position.x += dx * 0.35;
      sChar.position.y += dy * 0.35;
      if (clientChar.isGrounded && sChar.position.z <= (clientChar.surfaceZ ?? 0) + 0.15) {
        sChar.position.z = clientChar.z;
      }
    } else if (hasRecentImpact || serverGrappler) {
      // During active collision, shove, or impact while grappled: preserve physical impulse
      if (isClientMoving) {
        sChar.position.x += dx * 0.25;
        sChar.position.y += dy * 0.25;
      }
      if (!hasRecentImpact || (clientChar.isGrounded && sChar.position.z <= (clientChar.surfaceZ ?? 0) + 0.15)) {
        sChar.position.z = clientChar.z;
      }
    } else {
      // When not colliding, sync directly to eliminate drift
      sChar.position.x = clientChar.x;
      sChar.position.y = clientChar.y;
      sChar.position.z = clientChar.z;
    }

    if (!hasRecentImpact && !isHardSnap) {
      ServerCharacterSync.detectAndApplySweptWallImpact(
        sim,
        sChar,
        prevX,
        prevY,
        prevZ,
        prevVx,
        prevVy,
        clientChar,
        now
      );
    }

    // 3. Synchronize Surface & Elevation States
    if (clientChar.surfaceZ !== undefined) {
      sChar.supportingSurfaceHeight = clientChar.surfaceZ;
    }
    if (
      clientChar.surfaceZ !== undefined &&
      clientChar.surfaceZ >= sim.arena.wallHeight - 0.05 &&
      clientChar.z >= sim.arena.wallHeight - 0.12
    ) {
      sChar.isDismountFreefall = false;
      if (sChar.climbingModule) {
        sChar.climbingModule.isDismountFreefall = false;
      }
      const wall = sim.arena.getSupportingWall(sChar.position.x, sChar.position.y, sChar.colliderRadius);
      if (wall) {
        sChar.standingWall = wall;
        sChar.supportingSurfaceHeight = wall.wallHeight;
      }
      if (clientChar.isGrounded && sChar.position.z < sChar.supportingSurfaceHeight) {
        sChar.position.z = sChar.supportingSurfaceHeight;
        sChar.verticalVelocity = 0;
      }
    }
    if (clientChar.isGrounded && !(clientChar.isActivelyFlying && clientChar.z > (clientChar.surfaceZ ?? 0) + 0.03)) {
      const surfaceZ = sChar.supportingSurfaceHeight ?? clientChar.surfaceZ ?? 0;
      if (sChar.position.z <= surfaceZ + 0.1) {
        sChar.position.z = surfaceZ;
        sChar.verticalVelocity = 0;
      }
    }
    if (clientChar.isClimbing !== undefined) {
      sChar.isClimbing = clientChar.isClimbing;
    }
    if (clientChar.facingAngle !== undefined) {
      sChar.facingAngle = clientChar.facingAngle;
    }
    if (
      clientChar.isUsingItem !== undefined &&
      !(sChar as any)._serverEatingActive &&
      now - ((sChar as any)._lastPriorityEatMs ?? 0) > 200
    ) {
      sChar.isUsingItem = Boolean(clientChar.isUsingItem);
    }
    syncClientExhaustion();
    if (clientChar.locomotionMode !== undefined) {
      sChar.locomotionMode = clientChar.locomotionMode;
    }
    if (clientChar.isBraking !== undefined) {
      (sChar as any).isBraking = Boolean(clientChar.isBraking);
    }
    if (sChar.flightModule) {
      (sChar as any)._hasClientFlightTelemetry = true;
      const waveOffsetZ = clientChar.flightWaveOffsetZ ?? 0;
      const waveVz = clientChar.flightWaveVz ?? 0;
      sChar.flightModule.appliedWaveOffsetZ = waveOffsetZ;
      sChar.flightModule.appliedWaveVz = waveVz;
      if (clientChar.flightEnabled !== undefined) {
        sChar.flightModule.enabled = Boolean(clientChar.flightEnabled);
      }
      if (clientChar.isActivelyFlying !== undefined) {
        sChar.flightModule.isActivelyFlying = Boolean(clientChar.isActivelyFlying);
      }
      if (!hasRecentImpact && !serverGrappler) {
        (sChar as any)._freshClientFlightState = {
          tick: sim.currentTick,
          x: clientChar.x,
          y: clientChar.y,
          z: clientChar.z,
          vx: clientChar.vx,
          vy: clientChar.vy,
          vz: clientChar.vz ?? 0,
          waveOffsetZ,
          waveVz,
          surfaceZ: clientChar.surfaceZ,
          isGrounded: clientChar.isGrounded,
        };
      }
    }
    if (
      sChar.rollModule &&
      clientChar.angX !== undefined &&
      clientChar.angY !== undefined &&
      clientChar.angZ !== undefined
    ) {
      sChar.rollModule.angularVelocity.x = clientChar.angX;
      sChar.rollModule.angularVelocity.y = clientChar.angY;
      sChar.rollModule.angularVelocity.z = clientChar.angZ;
    }

    // 4. Synchronize Held / Grappled / Telekinetic Object or Character state
    // Authoritative Server Protection: A client cannot simply claim an object upon joining or telemetry.
    // An object is only kept held if the server's authoritative state already has it held by this character,
    // or if the client explicitly releases/drops an object it was holding.
    if (clientChar.heldObjectId) {
      if (sChar.hasDiedAwaitingNewPickup) {
        // Character died and has not yet picked up a new item; ignore stale heldObjectId packet
      } else {
        const sObj =
          sim.objects.find((o) => o.id === clientChar.heldObjectId) ||
          sim.allCharacters.find(
            (c) =>
              c !== sChar &&
              (c.id === clientChar.heldObjectId ||
                c.playerId === clientChar.heldObjectId ||
                (c as any).serverCharId === clientChar.heldObjectId)
          );
        if (sObj && sObj.heldBy === sChar && sChar.heldObject === sObj) {
          (sChar as any)._serverPickupConfirmedByClient = true;
          // Keep synced with hands
          const relPos = sChar.calculateHeldObjectPosition(sim.arena);
          sObj.position.x = relPos.x;
          sObj.position.y = relPos.y;
          sObj.position.z = relPos.z;
          sObj.velocity.x = sChar.velocity.x;
          sObj.velocity.y = sChar.velocity.y;
          if ((sObj as any).hasVerticalVelocity) sObj.verticalVelocity = 0;
        }
      }
    } else if (sChar.heldObject && clientChar.isHolding === false) {
      const heldObj = sChar.heldObject;
      const clientGrappledId = clientChar.grappledTargetId;
      if (
        clientGrappledId &&
        sChar.grappleModule?.enabled &&
        (heldObj.id === clientGrappledId ||
          (heldObj as any).playerId === clientGrappledId ||
          (heldObj as any).serverCharId === clientGrappledId)
      ) {
        sChar.transitionHeldToGrapple(sim.arena);
        sim.syncGrappleTransitions();
        return;
      }

      // Dual Authority Channel Guard:
      // 1) Never allow raw telemetry to unhold/drop an object if a throw packet is queued or just executed.
      // 2) Never allow in-flight pre-ACK telemetry (sent before the client received grab_result) to drop
      //    a newly granted held item out of the player's hands on the server!
      const hasPendingThrow =
        (((sChar as any)._pendingThrowUntilMs ?? 0) > now) ||
        (now - ((sChar as any)._lastServerThrowTime ?? 0) < 250);
      const timeSincePickup = now - ((sChar as any)._lastServerPickupTime ?? 0);
      const awaitingClientHoldConfirm =
        !(sChar as any)._serverPickupConfirmedByClient && timeSincePickup < 1500;
      const isActivelyDepositingVomit = Boolean(
        (sChar.isVomitDepositing || (sChar as any)._serverVomitDepositActive) &&
        sChar.heldObject &&
        sChar.heldObject.id.startsWith("vomit_glob_")
      );
      if (hasPendingThrow || awaitingClientHoldConfirm || timeSincePickup < 500 || isActivelyDepositingVomit) {
        return;
      }

      const sObj = sChar.heldObject;
      if (!(sObj instanceof Character) && sObj.consumableModule && (sObj.consumableModule.isConsumed || sObj.consumableModule.getRemainingEnergy(sObj.properties) <= 0.05)) {
        sim.triggerObjectDeletion(sObj.id);
      } else {
        sObj.isHeld = false;
        sObj.heldBy = null;
        sChar.heldObject = null;
      }
    }
  }

  /**
   * Detects when a client resolved a wall or boundary bounce locally before sending telemetry,
   * and applies authoritative server-side wall impact damage from the server's pre-bounce velocity.
   */
  private static detectAndApplySweptWallImpact(
    sim: ServerGameSimulation,
    sChar: Character,
    prevX: number,
    prevY: number,
    prevZ: number,
    prevVx: number,
    prevVy: number,
    clientChar: GhostEntityState,
    now: number
  ): void {
    if (!sChar.hasCollider || !sChar.healthModule?.enabled || !sChar.damageSolverModule?.enabled) {
      return;
    }
    if (Math.hypot(prevVx, prevVy) < 2.0) {
      return;
    }

    const dt = sim.fixedDt || (1 / 60);
    const r = sChar.colliderRadius;
    const arena = sim.arena;

    let bestApproachSpeed = 0;
    let bestNx = 0;
    let bestNy = 0;

    const checkCandidate = (nx: number, ny: number, gapBefore: number, gapAfter: number): void => {
      const vnBefore = prevVx * nx + prevVy * ny;
      if (vnBefore > -2.0) return;

      const approachSpeed = -vnBefore;
      const vnAfter = clientChar.vx * nx + clientChar.vy * ny;
      if (vnAfter < -0.5 || vnAfter - vnBefore < Math.max(3.0, approachSpeed * 0.75)) {
        return;
      }

      const maxApproachGap = approachSpeed * dt * 5.0 + 0.45;
      const maxAfterGap = Math.max(0.55, Math.abs(vnAfter) * dt * 5.0 + 0.45);
      if (gapBefore < -r || gapBefore > maxApproachGap) return;
      if (gapAfter < -r || gapAfter > maxAfterGap) return;

      if (approachSpeed > bestApproachSpeed) {
        bestApproachSpeed = approachSpeed;
        bestNx = nx;
        bestNy = ny;
      }
    };

    // 4 outer arena boundaries
    checkCandidate(1, 0, prevX - r, clientChar.x - r);
    checkCandidate(-1, 0, arena.width - r - prevX, arena.width - r - clientChar.x);
    checkCandidate(0, 1, prevY - r, clientChar.y - r);
    checkCandidate(0, -1, arena.height - r - prevY, arena.height - r - clientChar.y);

    // Internal arena walls at entity elevation
    for (const wall of arena.walls) {
      if (prevZ >= wall.wallHeight - 0.05 || clientChar.z >= wall.wallHeight - 0.05) {
        continue;
      }
      const cx = Math.max(wall.x, Math.min(prevX, wall.x + wall.width));
      const cy = Math.max(wall.y, Math.min(prevY, wall.y + wall.height));
      const wdx = prevX - cx;
      const wdy = prevY - cy;
      const dist = Math.hypot(wdx, wdy);

      let nx = 0;
      let ny = 0;
      let gapBefore = 0;
      if (dist > 0.0001) {
        nx = wdx / dist;
        ny = wdy / dist;
        gapBefore = dist - r;
      } else {
        const leftDist = Math.abs(prevX - wall.x);
        const rightDist = Math.abs(wall.x + wall.width - prevX);
        const topDist = Math.abs(prevY - wall.y);
        const bottomDist = Math.abs(wall.y + wall.height - prevY);
        const minDist = Math.min(leftDist, rightDist, topDist, bottomDist);
        if (minDist === leftDist) nx = -1;
        else if (minDist === rightDist) nx = 1;
        else if (minDist === topDist) ny = -1;
        else ny = 1;
        gapBefore = -r;
      }

      const cCx = Math.max(wall.x, Math.min(clientChar.x, wall.x + wall.width));
      const cCy = Math.max(wall.y, Math.min(clientChar.y, wall.y + wall.height));
      const gapAfter = Math.hypot(clientChar.x - cCx, clientChar.y - cCy) - r;
      checkCandidate(nx, ny, gapBefore, gapAfter);
    }

    if (bestApproachSpeed > 0) {
      sChar.applyWallImpactDamage(bestNx, bestNy, bestApproachSpeed);
      sChar.lastCollisionTime = now;
    }
  }
}
