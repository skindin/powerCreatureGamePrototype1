import type { Character } from "./Character.js";
import { GameObject } from "../engine/GameObject.js";
import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

export interface GrappleModuleOptions {
  grappleReach?: number;
  shoveImpulse?: number;
  breakoutDistanceRatio?: number;
  maxGrabRelativeVelocity?: number;
  enforceMaxGrabRelativeVelocity?: boolean;
  consumesEnergy?: boolean;
  allowPartialPower?: boolean;
  maxPower?: number;
  enabled?: boolean;
}

/**
 * GrappleModule ("Grapple & Drag Ability")
 * Handles tethering, leashing, and grounded dragging of heavy objects and equal-mass characters
 * without suspending their physical simulation or ground locomotion.
 */
export class GrappleModule {
  public id = "grapple";
  public name = "Grapple & Drag Ability";
  public enabled = true;

  /** Maximum 3D distance at which a grapple can be initiated */
  public grappleReachProp: DynamicProperty;

  /** Physical impulse imparted along the ground when shoving/pushing a grappled entity */
  public shoveImpulseProp: DynamicProperty;

  /** Multiplier on grappleReach before the physical leash snaps from over-extension (default 1.4x) */
  public breakoutDistanceRatioProp: DynamicProperty;

  /** Whether maintaining or initiating a grapple consumes energy from EnergyPool */
  public consumesEnergy: boolean = true;

  /** Whether grapple actions are permitted at partial wattage when energy is low */
  public allowPartialPower: boolean = false;

  /** Maximum wattage capacity for grapple operations */
  public maxPowerProp: DynamicProperty;

  /** Maximum 3D relative speed (u/s) allowed to grapple/catch a target */
  public maxGrabRelativeVelocityProp: DynamicProperty;
  public enforceMaxGrabRelativeVelocity: boolean = true;

  constructor(options?: GrappleModuleOptions) {
    this.grappleReachProp = new DynamicProperty(options?.grappleReach ?? 1.3);
    this.shoveImpulseProp = new DynamicProperty(options?.shoveImpulse ?? 16.0);
    this.breakoutDistanceRatioProp = new DynamicProperty(options?.breakoutDistanceRatio ?? 1.4);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 1000.0);
    this.maxGrabRelativeVelocityProp = new DynamicProperty(options?.maxGrabRelativeVelocity ?? 25.0);
    if (options?.enforceMaxGrabRelativeVelocity !== undefined) {
      this.enforceMaxGrabRelativeVelocity = options.enforceMaxGrabRelativeVelocity;
    }

    this.consumesEnergy = options?.consumesEnergy ?? true;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;
    if (options?.enabled !== undefined) this.enabled = options.enabled;
  }

  public get maxGrabRelativeVelocity(): number {
    return this.maxGrabRelativeVelocityProp.literalValue;
  }
  public set maxGrabRelativeVelocity(val: number) {
    this.maxGrabRelativeVelocityProp.literalValue = val;
  }
  public getMaxGrabRelativeVelocity(registry?: ObjectPropertiesRegistry): number {
    return this.maxGrabRelativeVelocityProp.get(registry);
  }

  public isWithinRelativeVelocity(character: Character, target: GameObject): boolean {
    if (!this.enforceMaxGrabRelativeVelocity) return true;
    const relSpeed = Math.hypot(
      (target.velocity?.x ?? 0) - (character.velocity?.x ?? 0),
      (target.velocity?.y ?? 0) - (character.velocity?.y ?? 0),
      (target.verticalVelocity ?? 0) - (character.verticalVelocity ?? 0)
    );
    return relSpeed <= this.maxGrabRelativeVelocityProp.get(character.properties) + 1e-4;
  }

  public get grappleReach(): number {
    return this.grappleReachProp.literalValue;
  }
  public set grappleReach(val: number) {
    this.grappleReachProp.literalValue = val;
  }
  public getGrappleReach(registry?: ObjectPropertiesRegistry): number {
    return this.grappleReachProp.get(registry);
  }

  public get shoveImpulse(): number {
    return this.shoveImpulseProp.literalValue;
  }
  public set shoveImpulse(val: number) {
    this.shoveImpulseProp.literalValue = val;
  }
  public getShoveImpulse(registry?: ObjectPropertiesRegistry): number {
    return this.shoveImpulseProp.get(registry);
  }

  public get breakoutDistanceRatio(): number {
    return this.breakoutDistanceRatioProp.literalValue;
  }
  public set breakoutDistanceRatio(val: number) {
    this.breakoutDistanceRatioProp.literalValue = val;
  }
  public getBreakoutDistanceRatio(registry?: ObjectPropertiesRegistry): number {
    return this.breakoutDistanceRatioProp.get(registry);
  }

  public get maxPower(): number {
    return this.maxPowerProp.literalValue;
  }
  public set maxPower(val: number) {
    this.maxPowerProp.literalValue = val;
  }
  public getMaxPower(registry?: ObjectPropertiesRegistry): number {
    return this.maxPowerProp.get(registry);
  }

  /**
   * Tests if the candidate object or character is physically within 3D reach of the character
   */
  public isTargetInReach(
    character: Character,
    target: GameObject,
    wallHeight: number = 1.0
  ): boolean {
    if (!this.enabled || target === character || target.isHeld) return false;
    if (target.lastThrower === character) return false;
    if (!this.isWithinRelativeVelocity(character, target)) return false;

    const charZ = Math.max(
      character.position.z,
      character.supportingSurfaceHeight ?? 0,
      character.standingWall ? wallHeight : 0
    );
    const targetZ = Math.max(
      target.position.z,
      target.supportingSurfaceHeight ?? 0,
      target.standingWall ? wallHeight : 0
    );

    const c0x = character.hasPrevPosition ? character.prevPosition.x : character.position.x;
    const c0y = character.hasPrevPosition ? character.prevPosition.y : character.position.y;
    const c0z = character.hasPrevPosition ? character.prevPosition.z : charZ;
    const o0x = target.hasPrevPosition ? target.prevPosition.x : target.position.x;
    const o0y = target.hasPrevPosition ? target.prevPosition.y : target.position.y;
    const o0z = target.hasPrevPosition ? target.prevPosition.z : targetZ;

    const r0x = o0x - c0x;
    const r0y = o0y - c0y;
    const r0z = o0z - c0z;
    const r1x = target.position.x - character.position.x;
    const r1y = target.position.y - character.position.y;
    const r1z = targetZ - charZ;
    const drx = r1x - r0x;
    const dry = r1y - r0y;
    const drz = r1z - r0z;
    const drSq = drx * drx + dry * dry + drz * drz;
    const t = drSq > 1e-10
      ? Math.max(0, Math.min(1, -(r0x * drx + r0y * dry + r0z * drz) / drSq))
      : 1;
    const minDist3D = Math.hypot(r0x + t * drx, r0y + t * dry, r0z + t * drz);

    const reach = this.grappleReachProp.get(character.properties);
    return minDist3D <= reach;
  }

  /**
   * Finds the best candidate in reach closest to the aim location
   */
  public findTargetObject(
    character: Character,
    targetX: number,
    targetY: number,
    objects: GameObject[],
    wallHeight: number = 1.0,
    maxSelectDistance: number = Infinity
  ): GameObject | null {
    if (!this.enabled) return null;

    let bestCandidate: GameObject | null = null;
    let shortestDist = Infinity;

    for (const obj of objects) {
      if (obj === character || obj === character.heldObject || obj.isHeld) continue;
      if (!this.isTargetInReach(character, obj, wallHeight)) continue;

      const distToAim = Math.hypot(obj.position.x - targetX, obj.position.y - targetY);
      if (distToAim <= maxSelectDistance && distToAim < shortestDist) {
        shortestDist = distToAim;
        bestCandidate = obj;
      }
    }

    return bestCandidate;
  }

  /**
   * Establishes a grounded tether/grapple with target
   */
  public grapple(character: Character, target: GameObject): boolean {
    if (!this.enabled) return false;
    if (character.heldObject || (character as any).grappledTarget) return false;
    if (!this.isWithinRelativeVelocity(character, target)) return false;

    // Wake target up
    target.wakeUp();

    (character as any).grappledTarget = target;
    (target as any).grappledBy = character;
    (character as any)._grappleAttachedAtMs = performance.now();
    (character as any)._grappleOverstretchTicks = 0;
    character.hasDiedAwaitingNewPickup = false;

    // On authoritative server, latency-tolerant grab arbitration can accept a grab at 1.4x-1.5x reach.
    // Gently pull initial separation within 1.05x reach so the grapple doesn't snap on the first tick.
    if ((character as any).isServerEntity) {
      const reach = this.getGrappleReach(character.properties);
      const dx = target.position.x - character.position.x;
      const dy = target.position.y - character.position.y;
      const dz = target.position.z - character.position.z;
      const dist = Math.hypot(dx, dy, dz);
      const maxInitDist = reach * 1.05;
      if (dist > maxInitDist && dist <= reach * 1.65 && dist > 0.001) {
        const pullDist = dist - maxInitDist;
        const nx = dx / dist;
        const ny = dy / dist;
        const wChar = character.isImmovable ? 0 : 1.0 / Math.max(0.2, character.hasMass ? character.mass : 1.2);
        const wTarget = target.isImmovable ? 0 : 1.0 / Math.max(0.2, target.hasMass ? target.mass : 1.0);
        const invSum = wChar + wTarget;
        if (invSum > 0) {
          character.position.x += nx * pullDist * (wChar / invSum);
          character.position.y += ny * pullDist * (wChar / invSum);
          target.position.x -= nx * pullDist * (wTarget / invSum);
          target.position.y -= ny * pullDist * (wTarget / invSum);
        }
      }
    }

    // Zero out flight states
    target.isInFlight = false;
    target.lastThrower = null;
    return true;
  }

  /**
   * Releases current tether/grapple
   */
  public release(character: Character): GameObject | null {
    const target = (character as any).grappledTarget as GameObject | null;
    (character as any)._grappleReleasedAtMs = performance.now();
    (character as any)._grappleOverstretchTicks = 0;
    if (!target) return null;

    (character as any).grappledTarget = null;
    if ((target as any).grappledBy === character) {
      (target as any).grappledBy = null;
    }
    return target;
  }
}
