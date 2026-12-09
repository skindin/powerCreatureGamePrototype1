import type { Character } from "../Character.js";
import type { GameObject } from "../../engine/GameObject.js";

/**
 * Coordinates player grab intention between PickupModule (overhead lift),
 * GrappleModule (grounded tether / drag), and TelekinesisModule (remote levitation).
 */
export class GrabIntentArbiter {
  /**
   * Calculates whether a carrier is strong and heavy enough to lift target overhead.
   * Target must be <= 50% of (carrierMass * carrierStrength) to be lifted (ratio 2.0).
   * Also requires an active PickupModule.
   */
  public static canLift(carrier: Character, target: GameObject): boolean {
    if (!carrier.pickupModule || !carrier.pickupModule.enabled) return false;
    if (carrier.wouldCreateHoldCycle(target)) return false;
    const targetMass = Math.max(0.1, target.hasMass ? target.mass : 0.5);
    const carrierMass = Math.max(0.1, carrier.hasMass ? (carrier.baseMass ?? carrier.mass) : 1.2);
    const carrierStrength = carrier.hasStrength ? carrier.strength : 1.0;
    const liftRatio = 2.0;

    return (carrierMass * carrierStrength) >= targetMass * liftRatio;
  }

  /**
   * Returns true if target is within the character's applicable 3D reach:
   * - Liftable targets can be reached via PickupModule (`pickupReach`) or GrappleModule (`grappleReach`).
   * - Non-liftable targets (only strong enough to drag) can ONLY be reached via GrappleModule (`grappleReach`).
   */
  public static isTargetInReach(
    character: Character,
    obj: GameObject,
    wallHeight: number = 1.0
  ): boolean {
    if (!character.pickupModule?.enabled && !character.grappleModule?.enabled && !character.telekinesisModule?.enabled) {
      return false;
    }
    if (
      character.isDying ||
      (character as any).isAwaitingRespawn ||
      (obj as any).isDying ||
      (obj as any).isAwaitingRespawn ||
      obj === character ||
      obj === character.heldObject ||
      obj === character.grappledTarget ||
      obj === character.telekineticTarget ||
      (obj.isHeld && obj.heldBy !== character) ||
      Boolean((obj as any).grappledBy && (obj as any).grappledBy !== character) ||
      Boolean((obj as any).telekinesedBy && (obj as any).telekinesedBy !== character)
    ) {
      return false;
    }
    if (obj.lastThrower === character) {
      return false;
    }

    const isLiftable = GrabIntentArbiter.canLift(character, obj);
    const pickupReach = isLiftable && character.pickupModule?.enabled
      ? character.pickupModule.pickupReachProp.get(character.properties)
      : 0;
    const grappleReach = character.grappleModule?.enabled
      ? character.grappleModule.grappleReachProp.get(character.properties)
      : 0;
    const tkReach = character.telekinesisModule?.enabled && !obj.isImmovable
      ? character.telekinesisModule.getTelekinesisReach(character.properties)
      : 0;

    const allowedReach = Math.max(pickupReach, grappleReach, tkReach);
    if (allowedReach <= 0) {
      return false;
    }

    const charZ = Math.max(
      character.position.z,
      character.supportingSurfaceHeight ?? 0,
      character.standingWall ? wallHeight : 0
    );
    const objZ = Math.max(
      obj.position.z,
      obj.supportingSurfaceHeight ?? 0,
      obj.standingWall ? wallHeight : 0
    );

    const dx = obj.position.x - character.position.x;
    const dy = obj.position.y - character.position.y;
    const dz = objZ - charZ;
    const dist3D = Math.sqrt(dx * dx + dy * dy + dz * dz);

    return dist3D <= allowedReach;
  }

  /**
   * Finds the best reachable object or character based on active pickup/grapple/telekinesis capabilities
   */
  public static findTarget(
    character: Character,
    targetX: number,
    targetY: number,
    candidates: GameObject[],
    wallHeight: number = 1.0,
    maxSelectDistance: number = Infinity,
    visualAltitudeScale: number = 0
  ): GameObject | null {
    if (!character.pickupModule?.enabled && !character.grappleModule?.enabled && !character.telekinesisModule?.enabled) {
      return null;
    }

    let bestCandidate: GameObject | null = null;
    let shortestDist = Infinity;

    for (const obj of candidates) {
      if (!GrabIntentArbiter.isTargetInReach(character, obj, wallHeight)) {
        continue;
      }

      const visualObjY = obj.position.y - (obj.position.z ?? 0) * visualAltitudeScale;
      const aimDx = obj.position.x - targetX;
      const aimDy = visualObjY - targetY;
      const distToAim = Math.sqrt(aimDx * aimDx + aimDy * aimDy);

      if (distToAim <= maxSelectDistance && distToAim < shortestDist) {
        shortestDist = distToAim;
        bestCandidate = obj;
      }
    }

    return bestCandidate;
  }

  /**
   * Finds the best reachable object or character using a directional input vector
   * (either explicit right-stick aim vector or fallback movement/facing vector).
   */
  public static findTargetByDirection(
    character: Character,
    dirX: number,
    dirY: number,
    isExplicitAimStick: boolean,
    candidates: GameObject[],
    wallHeight: number = 1.0
  ): GameObject | null {
    if (!character.pickupModule?.enabled && !character.grappleModule?.enabled && !character.telekinesisModule?.enabled) {
      return null;
    }

    const dirLen = Math.hypot(dirX, dirY);
    const ux = dirLen > 1e-4 ? dirX / dirLen : Math.cos(character.facingAngle ?? 0);
    const uy = dirLen > 1e-4 ? dirY / dirLen : Math.sin(character.facingAngle ?? 0);

    let bestForward: GameObject | null = null;
    let bestForwardScore = Infinity;
    let bestFallback: GameObject | null = null;
    let bestFallbackScore = Infinity;

    for (const obj of candidates) {
      if (!GrabIntentArbiter.isTargetInReach(character, obj, wallHeight)) {
        continue;
      }

      const dx = obj.position.x - character.position.x;
      const dy = obj.position.y - character.position.y;
      const dist = Math.hypot(dx, dy);
      const dot = dist < 0.05 ? 1.0 : (dx * ux + dy * uy) / dist;

      if (isExplicitAimStick) {
        if (dot > 0.25) {
          const score = (1.0 - dot) * 2.5 + dist * 0.35;
          if (score < bestForwardScore) {
            bestForwardScore = score;
            bestForward = obj;
          }
        } else {
          const score = (1.0 - dot) * 2.5 + dist * 0.5;
          if (score < bestFallbackScore) {
            bestFallbackScore = score;
            bestFallback = obj;
          }
        }
      } else {
        const score = dist * 0.7 + (1.0 - dot) * 0.9;
        if (score < bestFallbackScore) {
          bestFallbackScore = score;
          bestFallback = obj;
        }
      }
    }

    return bestForward ?? bestFallback;
  }

  /**
   * Executes grab on target: arbitrates whether to lift overhead into heldObject,
   * tether with grappledTarget, or levitate remotely with telekineticTarget.
   */
  public static executeGrab(
    character: Character,
    target: GameObject,
    wallHeight: number = 1.0
  ): { success: boolean; mode: "pickup" | "grapple" | "telekinesis" | "none" } {
    if (
      character.isDying ||
      (character as any).isAwaitingRespawn ||
      (target as any).isDying ||
      (target as any).isAwaitingRespawn ||
      character.heldObject ||
      character.grappledTarget ||
      character.telekineticTarget ||
      (target.isHeld && target.heldBy && target.heldBy !== character) ||
      Boolean((target as any).grappledBy && (target as any).grappledBy !== character) ||
      Boolean((target as any).telekinesedBy && (target as any).telekinesedBy !== character)
    ) {
      return { success: false, mode: "none" };
    }

    const charZ = Math.max(
      character.position.z,
      character.supportingSurfaceHeight ?? 0,
      character.standingWall ? wallHeight : 0
    );
    const objZ = Math.max(
      target.position.z,
      target.supportingSurfaceHeight ?? 0,
      target.standingWall ? wallHeight : 0
    );
    const dist3D = Math.hypot(
      target.position.x - character.position.x,
      target.position.y - character.position.y,
      objZ - charZ
    );

    const isLiftable = GrabIntentArbiter.canLift(character, target);
    const pickupReach = character.pickupModule?.enabled
      ? character.pickupModule.pickupReachProp.get(character.properties)
      : 0;
    const grappleReach = character.grappleModule?.enabled
      ? character.grappleModule.grappleReachProp.get(character.properties)
      : 0;

    // 1. If liftable and within physical pickup reach -> Lift overhead
    if (isLiftable && character.pickupModule && character.pickupModule.enabled && dist3D <= pickupReach + 0.05) {
      const pickedUp = character.pickupModule.pickup(character, target);
      if (pickedUp) {
        return { success: true, mode: "pickup" };
      }
    }

    // 2. If within physical grapple reach and GrappleModule enabled -> Grapple
    if (character.grappleModule && character.grappleModule.enabled && dist3D <= grappleReach + 0.05) {
      const grappled = character.grappleModule.grapple(character, target);
      if (grappled) {
        return { success: true, mode: "grapple" };
      }
    }

    // 3. Remote / Telekinetic Grab via TelekinesisModule
    if (character.telekinesisModule && character.telekinesisModule.enabled) {
      const grabbed = character.telekinesisModule.grab(character, target);
      if (grabbed) {
        return { success: true, mode: "telekinesis" };
      }
    }

    return { success: false, mode: "none" };
  }
}
