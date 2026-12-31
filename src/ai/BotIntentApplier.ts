import type { Character } from "../character/Character.js";
import { GrabIntentArbiter } from "../character/capabilities/GrabIntentArbiter.js";
import { GrappleCapability } from "../character/capabilities/GrappleCapability.js";
import type { Arena } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import type { BotControlIntent } from "./BotControls.js";

export interface BotIntentApplyContext {
  character: Character;
  intent: BotControlIntent;
  dt: number;
  arena: Arena;
  allCharacters: readonly Character[];
  objects: GameObject[];
}

/**
 * Translates a constrained BotControlIntent into standard Character actions and calls
 * `character.updateCharacter(...)` so bots obey identical physics, energy, and cooldown rules.
 */
export function applyBotControlIntent(ctx: BotIntentApplyContext): void {
  const { character, intent, dt, arena, allCharacters, objects } = ctx;

  const otherEntities: GameObject[] = [];
  const allEntities: GameObject[] = [];
  for (let i = 0; i < allCharacters.length; i++) {
    const c = allCharacters[i];
    allEntities.push(c);
    if (c !== character) otherEntities.push(c);
  }
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i];
    allEntities.push(obj);
    otherEntities.push(obj);
  }

  // Aiming & facing
  const aimDir = intent.aimDir;
  const hasAuthoredFacingAngle = aimDir !== null;
  if (aimDir) {
    character.facingAngle = Math.atan2(aimDir.y, aimDir.x);
  }

  const aimTargetPos =
    intent.aimTarget ??
    (aimDir
      ? {
          x: character.position.x + aimDir.x * 4,
          y: character.position.y + aimDir.y * 4,
        }
      : null);

  const isAiming = Boolean(aimTargetPos || intent.throwHold || intent.laserAim);

  // Sprint & Jump
  character.setSprinting(intent.sprint);
  if (intent.jump) {
    character.jump(arena, intent.move);
  }

  // Pickup
  if (
    intent.pickup &&
    !character.heldObject &&
    !character.grappledTarget &&
    !character.telekineticTarget
  ) {
    const candidates = otherEntities.filter(
      (o) =>
        !o.isHeld &&
        !(o as { grappledBy?: unknown }).grappledBy &&
        !(o as { telekinesedBy?: unknown }).telekinesedBy &&
        !(o as { isDying?: boolean }).isDying
    );

    const targetObj = aimTargetPos
      ? GrabIntentArbiter.findTarget(
          character,
          aimTargetPos.x,
          aimTargetPos.y,
          candidates,
          arena.wallHeight,
          Infinity,
          arena.visualAltitudeScale ?? 0.5
        )
      : GrabIntentArbiter.findTargetByDirection(
          character,
          aimDir ? aimDir.x : Math.cos(character.facingAngle),
          aimDir ? aimDir.y : Math.sin(character.facingAngle),
          false,
          candidates,
          arena.wallHeight
        );

    if (targetObj) {
      let itemToHold: GameObject = targetObj;
      if (targetObj.spawnerModule && targetObj.spawnerModule.enabled) {
        const clone = targetObj.spawnerModule.triggerClone(targetObj, arena, objects);
        if (clone) itemToHold = clone;
      }
      const grabResult = GrabIntentArbiter.executeGrab(character, itemToHold, arena.wallHeight);
      if (!grabResult.success && itemToHold !== targetObj) {
        const idx = objects.indexOf(itemToHold);
        if (idx !== -1) objects.splice(idx, 1);
      }
    }
  }

  // Drop
  if (intent.drop) {
    if (character.heldObject) {
      const dropped = character.unhold();
      if (dropped) {
        const dropPos = character.calculateHeldObjectPosition(arena);
        dropped.position.x = dropPos.x;
        dropped.position.y = dropPos.y;
        dropped.position.z = dropPos.z;
        dropped.velocity.x = 0;
        dropped.velocity.y = 0;
        dropped.verticalVelocity = 0;
        dropped.wakeUp();
      }
    } else if (character.grappledTarget) {
      character.releaseGrapple();
    }
  }

  // Throw / Heavy-Object Shove
  if (character.heldObject && character.throwModule?.enabled) {
    character.isChargingShove = false;
    character.shoveChargeStartTime = null;
    character.shoveChargeProgress = 0;

    if (intent.throwArcRatio !== null) {
      character.savedArcRatio = intent.throwArcRatio;
      character.hasUserSetArcRatio = true;
      character.throwModule.savedArcRatio = intent.throwArcRatio;
      character.throwModule.hasUserSetArcRatio = true;
    }

    character.isAimingTrajectory = intent.throwHold && !intent.throwRelease;

    if (intent.throwRelease) {
      const tx = aimTargetPos
        ? aimTargetPos.x
        : character.position.x + Math.cos(character.facingAngle) * 5;
      const ty = aimTargetPos
        ? aimTargetPos.y
        : character.position.y + Math.sin(character.facingAngle) * 5;
      character.throwModule.throwHeldObject(
        character,
        tx,
        ty,
        arena,
        allEntities,
        arena.visualAltitudeScale ?? 0.5
      );
      character.isAimingTrajectory = false;
    }
  } else if (character.grappledTarget && character.grappleModule?.enabled) {
    character.isAimingTrajectory = false;
    const grappled = character.grappledTarget;
    let shoveAngle = character.facingAngle;
    if (aimTargetPos) {
      const sDx = aimTargetPos.x - grappled.position.x;
      const sDy = aimTargetPos.y - grappled.position.y;
      if (Math.hypot(sDx, sDy) > 0.05) {
        shoveAngle = Math.atan2(sDy, sDx);
      } else if (aimDir) {
        shoveAngle = Math.atan2(aimDir.y, aimDir.x);
      }
    } else if (aimDir) {
      shoveAngle = Math.atan2(aimDir.y, aimDir.x);
    }

    if (intent.throwRelease) {
      const now = performance.now();
      const chargeProgress =
        character.shoveChargeStartTime !== null
          ? Math.min(1.0, Math.max(0.25, (now - character.shoveChargeStartTime) / 700))
          : intent.throwArcRatio !== null
            ? Math.max(0.25, intent.throwArcRatio)
            : 0.85;
      GrappleCapability.executeShove(character, shoveAngle, chargeProgress);
      character.isChargingShove = false;
      character.shoveChargeStartTime = null;
      character.shoveChargeProgress = 0;
    } else if (intent.throwHold) {
      const now = performance.now();
      character.isChargingShove = true;
      if (character.shoveChargeStartTime === null) {
        character.shoveChargeStartTime = now;
      }
      character.shoveChargeProgress = Math.min(
        1.0,
        Math.max(0.0, (now - character.shoveChargeStartTime) / 700)
      );
      character.shoveAimAngle = shoveAngle;
    } else {
      character.isChargingShove = false;
      character.shoveChargeStartTime = null;
      character.shoveChargeProgress = 0;
    }
  } else {
    character.isAimingTrajectory = false;
    character.isChargingShove = false;
    character.shoveChargeStartTime = null;
    character.shoveChargeProgress = 0;
  }

  // Consume / Use Held Item
  if ((intent.consume && character.canConsumeHeldObject()) || intent.useHeldItem) {
    character.isUsingItem = true;
    character.useHeldItemPrimaryAbility(dt, objects, arena);
  } else {
    character.isUsingItem = false;
    character.eatRateWatts = 0;
  }

  // Melee
  const fallbackDir = aimDir ?? {
    x: Math.cos(character.facingAngle),
    y: Math.sin(character.facingAngle),
  };
  character.meleeCandidateEntities = otherEntities;
  character.isMeleeRequested = intent.melee;
  character.meleeAimDir = intent.melee ? { x: fallbackDir.x, y: fallbackDir.y } : null;

  // Laser
  character.laserCandidateEntities = otherEntities;
  character.isLaserAiming = intent.laserAim;
  character.isLaserFiring = intent.laserAim && intent.laserFire;
  character.laserAimDir = intent.laserAim ? { x: fallbackDir.x, y: fallbackDir.y } : null;
  character.laserAimTarget = intent.laserAim ? aimTargetPos : null;
  if (intent.laserPowerRatio !== null) {
    character.laserPowerFraction = intent.laserPowerRatio;
  }

  // Step character simulation
  character.updateCharacter(
    dt,
    intent.move,
    isAiming,
    aimTargetPos,
    arena,
    intent.climb,
    allEntities,
    false,
    null,
    0,
    hasAuthoredFacingAngle
  );
}
