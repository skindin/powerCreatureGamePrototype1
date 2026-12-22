import type { Character } from "./Character.js";
import { GameObject } from "../engine/GameObject.js";
import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

export class PickupModule {
  public id = "pickup";
  public name = "Pickup Ability";
  public enabled = true;
  public pickupReachProp: DynamicProperty;
  public crossLayerReachRatio = 1.0; // Deprecated: single 3D pickup range now governs reach across all layers

  /**
   * Whether picking up objects consumes energy from EnergyPool.
   */
  public consumesEnergy: boolean = false;
  /** Whether picking up is allowed when power cannot provide 100% full lift */
  public allowPartialPower: boolean = false;

  // Behavior-driven maximum pickup power capacity (Watts)
  public maxPowerProp: DynamicProperty;

  // Maximum 3D relative speed (u/s) allowed to grab/catch an object
  public maxGrabRelativeVelocityProp: DynamicProperty;
  public enforceMaxGrabRelativeVelocity: boolean = true;

  constructor(options?: {
    pickupReach?: number;
    maxPower?: number;
    maxGrabRelativeVelocity?: number;
    enforceMaxGrabRelativeVelocity?: boolean;
    consumesEnergy?: boolean;
    allowPartialPower?: boolean;
    enabled?: boolean;
  }) {
    this.pickupReachProp = new DynamicProperty(options?.pickupReach ?? 1.3);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 250.0);
    this.maxGrabRelativeVelocityProp = new DynamicProperty(options?.maxGrabRelativeVelocity ?? 25.0);
    if (options?.enforceMaxGrabRelativeVelocity !== undefined) {
      this.enforceMaxGrabRelativeVelocity = options.enforceMaxGrabRelativeVelocity;
    }
    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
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

  public isWithinRelativeVelocity(character: Character, obj: GameObject): boolean {
    if (!this.enforceMaxGrabRelativeVelocity) return true;
    const relSpeed = Math.hypot(
      (obj.velocity?.x ?? 0) - (character.velocity?.x ?? 0),
      (obj.velocity?.y ?? 0) - (character.velocity?.y ?? 0),
      (obj.verticalVelocity ?? 0) - (character.verticalVelocity ?? 0)
    );
    return relSpeed <= this.maxGrabRelativeVelocityProp.get(character.properties) + 1e-4;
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

  public get pickupReach(): number {
    return this.pickupReachProp.literalValue;
  }

  public set pickupReach(val: number) {
    this.pickupReachProp.literalValue = val;
  }

  public getPickupReach(registry?: ObjectPropertiesRegistry): number {
    return this.pickupReachProp.get(registry);
  }

  /**
   * Returns true if the object is within the character's physical grab reach using true 3D math.
   * Gets the delta magnitude of the 3D positions (dx, dy, dz) and forces the character
   * to be within a single pickup range.
   */
  public isObjectInReach(
    character: Character,
    obj: GameObject,
    wallHeight: number = 1.0
  ): boolean {
    if (!this.enabled || obj === character || obj.isHeld || character.wouldCreateHoldCycle(obj)) return false;
    // Cannot grab an object you just threw while it is departing your reach
    if (obj.lastThrower === character) return false;
    if (!this.isWithinRelativeVelocity(character, obj)) return false;

    // Characters can only be hoisted overhead if the carrier meets the lift strength/mass ratio
    if (obj.isCharacter) {
      const targetMass = obj.hasMass ? obj.mass : 0.5;
      const carrierMass = character.hasMass ? (character.baseMass ?? character.mass) : 1.2;
      const carrierStrength = character.hasStrength ? character.strength : 1.0;
      const liftRatio = 2.0;
      if ((carrierMass * carrierStrength) < targetMass * liftRatio) {
        return false;
      }
    }

    // Real 3D z-positions (accounting for elevation on wall tops)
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

    const c0x = character.hasPrevPosition ? character.prevPosition.x : character.position.x;
    const c0y = character.hasPrevPosition ? character.prevPosition.y : character.position.y;
    const c0z = character.hasPrevPosition ? character.prevPosition.z : charZ;
    const o0x = obj.hasPrevPosition ? obj.prevPosition.x : obj.position.x;
    const o0y = obj.hasPrevPosition ? obj.prevPosition.y : obj.position.y;
    const o0z = obj.hasPrevPosition ? obj.prevPosition.z : objZ;

    const r0x = o0x - c0x;
    const r0y = o0y - c0y;
    const r0z = o0z - c0z;
    const r1x = obj.position.x - character.position.x;
    const r1y = obj.position.y - character.position.y;
    const r1z = objZ - charZ;
    const drx = r1x - r0x;
    const dry = r1y - r0y;
    const drz = r1z - r0z;
    const drSq = drx * drx + dry * dry + drz * drz;
    const t = drSq > 1e-10
      ? Math.max(0, Math.min(1, -(r0x * drx + r0y * dry + r0z * drz) / drSq))
      : 1;
    const minDist = Math.hypot(r0x + t * drx, r0y + t * dry, r0z + t * drz);

    // Force the character to have to be within a single pickup range along the swept path
    const reach = this.pickupReachProp.get(character.properties);
    return minDist <= reach;
  }

  /**
   * Finds the nearest grabbable object to the mouse/aim location within character reach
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
      if (!this.isObjectInReach(character, obj, wallHeight)) continue;

      // Distance from object to mouse/aim position: pick the one closest to the cursor within maxSelectDistance
      const distToMouse = Math.hypot(obj.position.x - targetX, obj.position.y - targetY);
      if (distToMouse <= maxSelectDistance && distToMouse < shortestDist) {
        shortestDist = distToMouse;
        bestCandidate = obj;
      }
    }

    return bestCandidate;
  }

  /**
   * Picks up the specified object and transfers its incoming momentum/force to the character
   */
  public pickup(character: Character, target: GameObject): boolean {
    if (!this.enabled) return false;
    if (character.heldObject) return false;
    if (target === character || target.isHeld || character.wouldCreateHoldCycle(target)) return false;
    if (!this.isWithinRelativeVelocity(character, target)) return false;

    // Always enforce pickup power capacity (maxPower) regardless of whether energy is consumed.
    const targetMass = target.hasMass ? Math.max(0.2, target.mass) : 0.5;
    const liftHeight = 0.45;
    const rawMetabolicJoules = Math.max(5, (targetMass * 9.81 * liftHeight) / 0.25);
    const maxPower = this.maxPowerProp.get(character.properties);
    let metabolicJoules = rawMetabolicJoules;
    if (metabolicJoules > maxPower) {
      if (!this.allowPartialPower) {
        return false;
      }
      metabolicJoules = maxPower;
    }

    // Energy consumption: physical work of lifting the object to hand height.
    // W_mech = m * g * h, metabolic cost = W_mech / 0.25 (muscle efficiency).
    // Cost is charged for the intended lift regardless of whether the object is heavy/resisted.
    if (this.consumesEnergy) {
      const pool = character.energyPool;
      if (pool && pool.enabled) {
        const fraction = pool.requestEnergy(metabolicJoules, 0.15, character.properties, this.allowPartialPower, "pickup");
        if (fraction <= 0 || (!this.allowPartialPower && fraction < 1.0)) {
          // Not enough energy to complete the lift
          return false;
        }
      }
    }

    // Apply incoming object force/momentum to the character (symmetric with throw recoil)
    const objVx = target.velocity.x;
    const objVy = target.velocity.y;
    const momentumRatio = target.mass / Math.max(0.2, character.mass);

    character.velocity.x += objVx * momentumRatio;
    character.velocity.y += objVy * momentumRatio;

    // If character is airborne, also transfer vertical momentum
    if (character.isAboveGround && Math.abs(target.verticalVelocity) > 0.1) {
      character.verticalVelocity += target.verticalVelocity * momentumRatio;
    }

    character.heldObject = target;
    if (character.heldObject !== target) return false;
    target.wakeUp();
    target.isHeld = true;
    target.heldBy = character;
    target.isInFlight = false;
    target.lastThrower = null;
    target.originalThrower = null;
    target.velocity.x = 0;
    target.velocity.y = 0;
    target.verticalVelocity = 0;
    if (target.rollModule) {
      target.rollModule.angularVelocity.x = 0;
      target.rollModule.angularVelocity.y = 0;
      target.rollModule.angularVelocity.z = 0;
    }
    const heldPos = character.calculateHeldObjectPosition();
    target.position.x = heldPos.x;
    target.position.y = heldPos.y;
    target.position.z = heldPos.z;
    return true;
  }

  /**
   * Drops the currently held object onto the ground, inheriting character velocity
   */
  public drop(character: Character): GameObject | null {
    if (!character.heldObject) return null;

    const dropped = character.heldObject;
    character.heldObject = null;
    dropped.wakeUp();
    dropped.isHeld = false;
    dropped.heldBy = null;
    dropped.lastThrower = null; // Instantly available to pick back up
    dropped.originalThrower = null;
    dropped.isInFlight = false;
    dropped.velocity.x = character.velocity.x;
    dropped.velocity.y = character.velocity.y;
    dropped.verticalVelocity = character.isAboveGround ? character.verticalVelocity : 0;

    if (dropped.hasFriction && dropped.rollModule && dropped.rollModule.enabled) {
      const R = dropped.colliderRadius > 0 ? dropped.colliderRadius : 0.3;
      dropped.rollModule.angularVelocity.y = dropped.velocity.x / R;
      dropped.rollModule.angularVelocity.x = -dropped.velocity.y / R;
    }

    return dropped;
  }

  /**
   * Pickup and swap:
   * - If aimX/aimY provided, targets reachable object closest to the cursor.
   * - If holding an object and another reachable object is nearby, drops the held object and grabs the new one.
   * - If holding an object and no other object is nearby, drops the held object.
   * - If not holding an object, picks up the closest reachable object.
   */
  public pickupAndSwap(
    character: Character,
    objects: GameObject[],
    wallHeight: number,
    aimX?: number,
    aimY?: number
  ): boolean {
    if (!this.enabled) return false;

    // Find reachable object closest to cursor (if aimX/aimY provided) or fallback to closest to character
    let bestTarget: GameObject | null = null;
    if (aimX !== undefined && aimY !== undefined) {
      bestTarget = this.findTargetObject(character, aimX, aimY, objects, wallHeight);
    }
    if (!bestTarget) {
      let bestDist = Infinity;
      const charZ = Math.max(
        character.position.z,
        character.supportingSurfaceHeight ?? 0,
        character.standingWall ? wallHeight : 0
      );
      for (const obj of objects) {
        if (obj === character || obj === character.heldObject || obj.isHeld) continue;
        if (this.isObjectInReach(character, obj, wallHeight)) {
          const objZ = Math.max(
            obj.position.z,
            obj.supportingSurfaceHeight ?? 0,
            obj.standingWall ? wallHeight : 0
          );
          const d = Math.hypot(
            obj.position.x - character.position.x,
            obj.position.y - character.position.y,
            objZ - charZ
          );
          if (d < bestDist) {
            bestDist = d;
            bestTarget = obj;
          }
        }
      }
    }

    if (character.heldObject) {
      if (bestTarget) {
        // Swap: drop old, pick up new!
        this.drop(character);
        return this.pickup(character, bestTarget);
      }
      return false;
    } else {
      if (bestTarget) {
        return this.pickup(character, bestTarget);
      }
    }

    return false;
  }
}
