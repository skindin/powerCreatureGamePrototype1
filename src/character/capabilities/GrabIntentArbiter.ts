import type { Character } from "../Character.js";
import type { GameObject } from "../../engine/GameObject.js";

export interface SweptGrabApproach {
  minDist3D: number;
  endDist3D: number;
  t: number;
  catchObjPos: { x: number; y: number; z: number };
  catchCharPos: { x: number; y: number; z: number };
}

/**
 * Coordinates player grab intention between PickupModule (overhead lift),
 * GrappleModule (grounded tether / drag), and TelekinesisModule (remote levitation).
 */
export class GrabIntentArbiter {
  public static getRelativeSpeed(character: Character, obj: GameObject): number {
    return Math.hypot(
      (obj.velocity?.x ?? 0) - (character.velocity?.x ?? 0),
      (obj.velocity?.y ?? 0) - (character.velocity?.y ?? 0),
      (obj.verticalVelocity ?? 0) - (character.verticalVelocity ?? 0)
    );
  }

  public static computeSweptGrabApproach(
    character: Character,
    obj: GameObject,
    wallHeight: number = 1.0
  ): SweptGrabApproach {
    const c1z = Math.max(
      character.position.z,
      character.supportingSurfaceHeight ?? 0,
      character.standingWall ? wallHeight : 0
    );
    const o1z = Math.max(
      obj.position.z,
      obj.supportingSurfaceHeight ?? 0,
      obj.standingWall ? wallHeight : 0
    );
    const c1x = character.position.x;
    const c1y = character.position.y;
    const o1x = obj.position.x;
    const o1y = obj.position.y;

    const c0x = character.hasPrevPosition ? character.prevPosition.x : c1x;
    const c0y = character.hasPrevPosition ? character.prevPosition.y : c1y;
    const c0z = character.hasPrevPosition ? character.prevPosition.z : c1z;
    const o0x = obj.hasPrevPosition ? obj.prevPosition.x : o1x;
    const o0y = obj.hasPrevPosition ? obj.prevPosition.y : o1y;
    const o0z = obj.hasPrevPosition ? obj.prevPosition.z : o1z;

    const r0x = o0x - c0x;
    const r0y = o0y - c0y;
    const r0z = o0z - c0z;
    const r1x = o1x - c1x;
    const r1y = o1y - c1y;
    const r1z = o1z - c1z;
    const drx = r1x - r0x;
    const dry = r1y - r0y;
    const drz = r1z - r0z;
    const drSq = drx * drx + dry * dry + drz * drz;
    const t = drSq > 1e-10
      ? Math.max(0, Math.min(1, -(r0x * drx + r0y * dry + r0z * drz) / drSq))
      : 1;

    const minDist3D = Math.hypot(r0x + t * drx, r0y + t * dry, r0z + t * drz);
    const endDist3D = Math.hypot(r1x, r1y, r1z);

    return {
      minDist3D,
      endDist3D,
      t,
      catchObjPos: {
        x: o0x + (o1x - o0x) * t,
        y: o0y + (o1y - o0y) * t,
        z: o0z + (o1z - o0z) * t,
      },
      catchCharPos: {
        x: c0x + (c1x - c0x) * t,
        y: c0y + (c1y - c0y) * t,
        z: c0z + (c1z - c0z) * t,
      },
    };
  }

  public static snapTargetToSweptCatchPoint(
    character: Character,
    target: GameObject,
    approach: SweptGrabApproach,
    maxReach: number
  ): void {
    if (approach.minDist3D > maxReach + 0.05 || approach.endDist3D <= maxReach) return;
    let relX = approach.catchObjPos.x - approach.catchCharPos.x;
    let relY = approach.catchObjPos.y - approach.catchCharPos.y;
    let relZ = approach.catchObjPos.z - approach.catchCharPos.z;
    const relDist = Math.hypot(relX, relY, relZ);
    const safeMax = Math.max(0.05, maxReach * 0.95);
    if (relDist > safeMax && relDist > 1e-5) {
      const s = safeMax / relDist;
      relX *= s;
      relY *= s;
      relZ *= s;
    }
    target.position.x = character.position.x + relX;
    target.position.y = character.position.y + relY;
    if ((target as any).hasVerticalPosition !== false) {
      target.position.z = Math.max(0, character.position.z + relZ);
    }
  }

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
    const pickupReach =
      isLiftable &&
      character.pickupModule?.enabled &&
      character.pickupModule.isWithinRelativeVelocity(character, obj)
        ? character.pickupModule.pickupReachProp.get(character.properties)
        : 0;
    const grappleReach =
      character.grappleModule?.enabled &&
      character.grappleModule.isWithinRelativeVelocity(character, obj)
        ? character.grappleModule.grappleReachProp.get(character.properties)
        : 0;
    const tkReach = character.telekinesisModule?.enabled && !obj.isImmovable
      ? character.telekinesisModule.getTelekinesisReach(character.properties)
      : 0;

    const allowedReach = Math.max(pickupReach, grappleReach, tkReach);
    if (allowedReach <= 0) {
      return false;
    }

    const approach = GrabIntentArbiter.computeSweptGrabApproach(character, obj, wallHeight);
    return approach.minDist3D <= allowedReach;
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

      const approach = GrabIntentArbiter.computeSweptGrabApproach(character, obj, wallHeight);
      const visualObjY = approach.catchObjPos.y - (approach.catchObjPos.z ?? 0) * visualAltitudeScale;
      const aimDx = approach.catchObjPos.x - targetX;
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

      const approach = GrabIntentArbiter.computeSweptGrabApproach(character, obj, wallHeight);
      const dx = approach.catchObjPos.x - approach.catchCharPos.x;
      const dy = approach.catchObjPos.y - approach.catchCharPos.y;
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

    const approach = GrabIntentArbiter.computeSweptGrabApproach(character, target, wallHeight);
    const dist3D = approach.minDist3D;

    const isLiftable = GrabIntentArbiter.canLift(character, target);
    const pickupReach = character.pickupModule?.enabled
      ? character.pickupModule.pickupReachProp.get(character.properties)
      : 0;
    const grappleReach = character.grappleModule?.enabled
      ? character.grappleModule.grappleReachProp.get(character.properties)
      : 0;

    // 1. If liftable and within physical pickup reach -> Lift overhead
    if (
      isLiftable &&
      character.pickupModule &&
      character.pickupModule.enabled &&
      character.pickupModule.isWithinRelativeVelocity(character, target) &&
      dist3D <= pickupReach + 0.05
    ) {
      const pickedUp = character.pickupModule.pickup(character, target);
      if (pickedUp) {
        return { success: true, mode: "pickup" };
      }
    }

    // 2. If within physical grapple reach and GrappleModule enabled -> Grapple
    if (
      character.grappleModule &&
      character.grappleModule.enabled &&
      character.grappleModule.isWithinRelativeVelocity(character, target) &&
      dist3D <= grappleReach + 0.05
    ) {
      const grappled = character.grappleModule.grapple(character, target);
      if (grappled) {
        if (approach.endDist3D > grappleReach) {
          GrabIntentArbiter.snapTargetToSweptCatchPoint(character, target, approach, grappleReach);
        }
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
