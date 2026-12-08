import type { Character } from "./Character.js";
import type { Arena, Wall } from "../engine/Arena.js";
import { GameObject } from "../engine/GameObject.js";

export interface TrajectoryPoint {
  x: number;
  y: number;
  z: number;
  t: number;
  couldClearWall: boolean; // True if z > standard wall height
  isOverWall: boolean;     // True if intersecting a wall tile
  collidesWall: boolean;   // True if impacts wall
}

export interface TrajectoryCalculation {
  points: TrajectoryPoint[];
  flattestPoints?: TrajectoryPoint[];
  steepestPoints?: TrajectoryPoint[];
  landPoint: { x: number; y: number; z?: number };
  isBlockedByWall: boolean;
  blockedAtWallId?: string;
  isLandingOnWallTop?: boolean;
  targetObject?: GameObject | null;
  targetSurfaceHeight?: number;
  isAutoLocked?: boolean;
  peakHeight?: number;
  flightTime?: number;
  colliderRadius?: number;
  visualShape?: "circle" | "box";
  launchVel?: { vx: number; vy: number; vz: number };
  launchPos?: { x: number; y: number; z: number };
  lockedTargetPos?: { x: number; y: number } | null;
}

import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

export class ThrowModule {
  public id = "throw";
  public name = "Throw Ability";
  public enabled = true;

  // Tunable throw physics in wall-based units
  public maxThrowSpeedProp: DynamicProperty;
  public maxThrowAimDistanceProp: DynamicProperty;
  public maxThrowHeightProp: DynamicProperty;

  // Behavior-driven maximum throw power capacity (Watts)
  public maxPowerProp: DynamicProperty;

  // Backwards-compatible aliases
  public get throwPowerCapacityProp(): DynamicProperty { return this.maxPowerProp; }
  public set throwPowerCapacityProp(prop: DynamicProperty) { this.maxPowerProp = prop; }

  /**
   * Alias for backward compatibility with baseThrowForceProp.
   */
  public get baseThrowForceProp(): DynamicProperty {
    return this.maxThrowSpeedProp;
  }
  public set baseThrowForceProp(prop: DynamicProperty) {
    this.maxThrowSpeedProp = prop;
  }

  /**
   * Whether throwing consumes energy from EnergyPool.
   */
  public consumesEnergy: boolean = true;

  // Legacy bus identifier for backwards compatibility
  public energyBusId: string = "bus_main";

  /**
   * Remembered arc ratio: 0.0 (shortest / flattest possible arc) to 1.0 (tallest / steepest possible arc).
   * Trajectory manipulation is based on this ratio between the shortest and tallest arc available.
   * If the target moves farther so the maximum arc height flattens, ratio 1.0 continues to track the highest possible arc.
   */
  public savedArcRatio: number = 0.0;
  public hasUserSetArcRatio: boolean = false;

  public get savedArcSteepness(): number {
    return this.savedArcRatio * 2.0 - 1.0;
  }
  public set savedArcSteepness(val: number) {
    this.savedArcRatio = Math.max(0.0, Math.min(1.0, (val + 1.0) / 2.0));
    this.hasUserSetArcRatio = true;
  }

  constructor(options?: {
    maxThrowSpeed?: number;
    baseThrowForce?: number;
    maxThrowAimDistance?: number;
    maxThrowHeight?: number;
    maxPower?: number;
    throwPowerCapacity?: number;
    consumesEnergy?: boolean;
    enabled?: boolean;
  }) {
    const initialSpeed = options?.maxThrowSpeed ?? options?.baseThrowForce ?? 100.0;
    this.maxThrowSpeedProp = new DynamicProperty(initialSpeed);
    this.maxThrowAimDistanceProp = new DynamicProperty(options?.maxThrowAimDistance ?? 13.0);
    this.maxThrowHeightProp = new DynamicProperty(options?.maxThrowHeight ?? 5.0);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? options?.throwPowerCapacity ?? 1000.0);
    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
    if (options?.enabled !== undefined) this.enabled = options.enabled;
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

  public get throwPowerCapacity(): number {
    return this.maxPowerProp.literalValue;
  }

  public set throwPowerCapacity(val: number) {
    this.maxPowerProp.literalValue = val;
  }

  public getThrowPowerCapacity(registry?: ObjectPropertiesRegistry): number {
    return this.maxPowerProp.get(registry);
  }

  public get maxThrowSpeed(): number {
    return this.maxThrowSpeedProp.literalValue;
  }

  public set maxThrowSpeed(val: number) {
    this.maxThrowSpeedProp.literalValue = val;
  }

  public get baseThrowForce(): number {
    return this.maxThrowSpeed;
  }

  public set baseThrowForce(val: number) {
    this.maxThrowSpeed = val;
  }

  public get maxThrowAimDistance(): number {
    return this.maxThrowAimDistanceProp.literalValue;
  }

  public set maxThrowAimDistance(val: number) {
    this.maxThrowAimDistanceProp.literalValue = val;
  }

  public get maxThrowHeight(): number {
    return this.maxThrowHeightProp.literalValue;
  }

  public set maxThrowHeight(val: number) {
    this.maxThrowHeightProp.literalValue = val;
  }

  public getMaxThrowSpeed(registry?: ObjectPropertiesRegistry): number {
    return this.maxThrowSpeedProp.get(registry);
  }

  public getBaseThrowForce(registry?: ObjectPropertiesRegistry): number {
    return this.getMaxThrowSpeed(registry);
  }

  public getMaxThrowAimDistance(registry?: ObjectPropertiesRegistry): number {
    return this.maxThrowAimDistanceProp.get(registry);
  }

  public getMaxThrowHeight(registry?: ObjectPropertiesRegistry): number {
    return this.maxThrowHeightProp.get(registry);
  }

  /**
   * Helper: tests circle-AABB intersection with a wall tile (matching GameObject collision)
   */
  public static testWallIntersection(x: number, y: number, radius: number, wall: Wall): boolean {
    const closestX = Math.max(wall.x, Math.min(x, wall.x + wall.width));
    const closestY = Math.max(wall.y, Math.min(y, wall.y + wall.height));
    const dx = x - closestX;
    const dy = y - closestY;
    return (dx * dx + dy * dy) < (radius * radius);
  }

  /**
   * Clamps an object's start position so that it does not overlap any wall if starting on the ground.
   * If overlapping, pushes it out to the closest valid position outside the wall.
   * Also exposes a near-wall check: if the clamped position is within `safeDistance` of any wall
   * face, the caller should pull the start back to the character's own position.
   */
  public static clampStartOutsideWalls(
    x: number,
    y: number,
    radius: number,
    arena: Arena,
    charZ: number,
    charX: number,
    charY: number
  ): { x: number; y: number; nearWall: boolean } {
    if (charZ >= arena.wallHeight) {
      return { x, y, nearWall: false }; // On or above walls
    }

    let clampedX = x;
    let clampedY = y;
    const r = radius > 0 ? radius : 0.3;
    const requiredClearance = r + 0.04;
    // "near wall" threshold: within 1 physics step of clearance (vMax * fixedDt ≈ 16 * 1/60 ≈ 0.27u)
    const nearWallThreshold = r + 0.30;

    // Up to 3 iterations to resolve adjacent corners/walls
    for (let iter = 0; iter < 3; iter++) {
      let collided = false;
      for (const wall of arena.walls) {
        const closestX = Math.max(wall.x, Math.min(clampedX, wall.x + wall.width));
        const closestY = Math.max(wall.y, Math.min(clampedY, wall.y + wall.height));
        const dx = clampedX - closestX;
        const dy = clampedY - closestY;
        const distSq = dx * dx + dy * dy;

        if (distSq < requiredClearance * requiredClearance) {
          collided = true;
          const dist = Math.sqrt(distSq);
          if (dist > 0.0001) {
            const pushDist = (requiredClearance + 0.01) - dist;
            clampedX += (dx / dist) * pushDist;
            clampedY += (dy / dist) * pushDist;
          } else {
            const cdx = charX - closestX;
            const cdy = charY - closestY;
            const cdist = Math.hypot(cdx, cdy);
            if (cdist > 0.0001) {
              clampedX = closestX + (cdx / cdist) * (requiredClearance + 0.01);
              clampedY = closestY + (cdy / cdist) * (requiredClearance + 0.01);
            } else {
              const dL = clampedX - wall.x;
              const dR = wall.x + wall.width - clampedX;
              const dT = clampedY - wall.y;
              const dB = wall.y + wall.height - clampedY;
              const minD = Math.min(dL, dR, dT, dB);
              if (minD === dL) clampedX = wall.x - requiredClearance - 0.01;
              else if (minD === dR) clampedX = wall.x + wall.width + requiredClearance + 0.01;
              else if (minD === dT) clampedY = wall.y - requiredClearance - 0.01;
              else clampedY = wall.y + wall.height + requiredClearance + 0.01;
            }
          }
        }
      }
      if (!collided) break;
    }

    // Check if the clamped position is still dangerously close to any wall face
    let nearWall = false;
    for (const wall of arena.walls) {
      const closestX = Math.max(wall.x, Math.min(clampedX, wall.x + wall.width));
      const closestY = Math.max(wall.y, Math.min(clampedY, wall.y + wall.height));
      const dx = clampedX - closestX;
      const dy = clampedY - closestY;
      if (dx * dx + dy * dy < nearWallThreshold * nearWallThreshold) {
        nearWall = true;
        break;
      }
    }

    return { x: clampedX, y: clampedY, nearWall };
  }

  /**
   * Finds the entity directly under the aim target cursor (x, y), if any.
   * Excludes the thrower and the thrower's held object.
   * Checks both physical 2D ground footprint and pseudo-3D isometric visual position.
   */
  public findHoveredEntity(
    aimX: number,
    aimY: number,
    arena: Arena,
    exclude?: GameObject | null,
    heldObject?: GameObject | null,
    entities?: GameObject[],
    hoverScale?: number,
    tolerance = 0.35
  ): GameObject | null {
    const list = entities ?? arena.entities ?? [];
    const scale = hoverScale !== undefined ? hoverScale : (arena.visualAltitudeScale ?? 0.5);

    let bestEntity: GameObject | null = null;
    let bestDist = Infinity;

    for (let i = list.length - 1; i >= 0; i--) {
      const ent = list[i];
      if (ent === exclude || ent === heldObject || ent.isHeld) continue;

      const r = ent.hasCollider ? ent.colliderRadius : (ent.colliderModule?.radius ?? 0.35);
      const effectiveR = r > 0 ? r : 0.35;

      // Check ground footprint distance
      const distGround = Math.hypot(ent.position.x - aimX, ent.position.y - aimY);

      // Check pseudo-3D visual position distance
      const z = ent.position.z ?? 0;
      const visualY = ent.position.y - z * scale;
      const distVisual = Math.hypot(ent.position.x - aimX, visualY - aimY);

      // Also check 1:1 isometric distance in case scale is 1.0 or user clicks near top
      const dist1to1 = Math.hypot(ent.position.x - aimX, (ent.position.y - z) - aimY);

      const minDist = Math.min(distGround, distVisual, dist1to1);
      if (minDist <= effectiveR + tolerance) {
        if (minDist < bestDist) {
          bestDist = minDist;
          bestEntity = ent;
        }
      }
    }

    return bestEntity;
  }

  /**
   * Helper: tests if (aimX, aimY) in screen space is over a wall's pseudo-3D roof or front face.
   * If found, maps the screen aim point back to physical 3D world coordinates (physX, physY)
   * on top of the wall so that rendering at (physX, physY - wallHeight * hoverScale) aligns
   * EXACTLY with (aimX, aimY) on screen!
   */
  public static getWallUnderCursor(
    aimX: number,
    aimY: number,
    arena: Arena,
    hoverScale = 0
  ): { wall: Wall; physX: number; physY: number } | null {
    const hScale = hoverScale > 0 ? hoverScale : 0;
    // Check foreground walls first (descending Y in arena)
    const sortedWalls = [...arena.walls].sort((a, b) => b.y - a.y);
    for (const wall of sortedWalls) {
      const roofTopY = wall.y - wall.wallHeight * hScale;
      const roofBottomY = wall.y + wall.height - wall.wallHeight * hScale;
      const baseBottomY = wall.y + wall.height;

      // Check horizontal bounds with a small margin
      if (aimX >= wall.x - 0.05 && aimX <= wall.x + wall.width + 0.05) {
        // 1. Mouse is over the visual roof of the wall:
        if (aimY >= roofTopY && aimY <= roofBottomY) {
          const physX = Math.max(wall.x + 0.05, Math.min(wall.x + wall.width - 0.05, aimX));
          const physY = Math.max(wall.y + 0.05, Math.min(wall.y + wall.height - 0.05, aimY + wall.wallHeight * hScale));
          return { wall, physX, physY };
        }
        // 2. Mouse is over the front face / base:
        if (aimY > roofBottomY && aimY <= baseBottomY + 0.05) {
          const physX = Math.max(wall.x + 0.05, Math.min(wall.x + wall.width - 0.05, aimX));
          const physY = Math.max(wall.y + 0.05, Math.min(wall.y + wall.height - 0.05, wall.y + wall.height - 0.15));
          return { wall, physX, physY };
        }
        // 3. Fallback when hScale is 0 (pure 2D flat mode):
        if (hScale === 0 && aimY >= wall.y && aimY <= wall.y + wall.height) {
          const physX = Math.max(wall.x + 0.05, Math.min(wall.x + wall.width - 0.05, aimX));
          const physY = Math.max(wall.y + 0.05, Math.min(wall.y + wall.height - 0.05, aimY));
          return { wall, physX, physY };
        }
      }
    }
    return null;
  }

  /**
   * Helper: tests if an aim point (aimX, aimY) is directly over a wall tile footprint.
   * Only considers whether the cursor is over the physical 2D wall tile,
   * completely ignoring the upward-projected roof sprite depth so that the space
   * behind the wall can be freely targeted on open ground.
   */
  public static findWallOverlappingCollider(
    aimX: number,
    aimY: number,
    _radius = 0,
    arena: Arena,
    _hoverScale = 0
  ): { wall: Wall; targetSurfaceHeight: number; physX: number; physY: number } | null {
    let bestWall: Wall | null = null;
    let bestDist = Infinity;

    for (const wall of arena.walls) {
      // Check if cursor point is within the physical 2D bounds of the wall tile
      const isOverWallTile =
        aimX >= wall.x &&
        aimX <= wall.x + wall.width &&
        aimY >= wall.y &&
        aimY <= wall.y + wall.height;

      if (isOverWallTile) {
        const midX = wall.x + wall.width * 0.5;
        const midY = wall.y + wall.height * 0.5;
        const d = Math.hypot(midX - aimX, midY - aimY);
        if (d < bestDist) {
          bestDist = d;
          bestWall = wall;
        }
      }
    }

    if (bestWall) {
      return {
        wall: bestWall,
        targetSurfaceHeight: bestWall.wallHeight,
        physX: aimX,
        physY: aimY,
      };
    }

    return null;
  }

  /**
   * Helper: calculates the distance along ray (startX, startY) + s * (dirX, dirY)
   * where the ray enters and exits a wall's 2D bounding box.
   */
  public static getRayWallEnterDistance(
    startX: number,
    startY: number,
    dirX: number,
    dirY: number,
    wall: Wall
  ): { enterDist: number; exitDist: number } | null {
    let tNear = -Infinity;
    let tFar = Infinity;

    if (Math.abs(dirX) > 1e-6) {
      let t1 = (wall.x - startX) / dirX;
      let t2 = (wall.x + wall.width - startX) / dirX;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tNear = Math.max(tNear, t1);
      tFar = Math.min(tFar, t2);
    } else {
      if (startX <= wall.x || startX >= wall.x + wall.width) return null;
    }

    if (Math.abs(dirY) > 1e-6) {
      let t1 = (wall.y - startY) / dirY;
      let t2 = (wall.y + wall.height - startY) / dirY;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tNear = Math.max(tNear, t1);
      tFar = Math.min(tFar, t2);
    } else {
      if (startY <= wall.y || startY >= wall.y + wall.height) return null;
    }

    if (tNear <= tFar && tFar >= 0) {
      return { enterDist: Math.max(0, tNear), exitDist: tFar };
    }
    return null;
  }

  /**
   * Calculates the maximum launch speed for an object given:
   * 1. Character's maxThrowSpeed (governs light objects) scaled by character strength.
   * 2. Object mass and character energy bus power/energy limit (governs heavier objects).
   */
  public calculateMaxLaunchSpeed(
    thrower?: Character,
    heldObject?: GameObject | null
  ): number {
    const rawMaxSpeed = this.maxThrowSpeedProp.get(thrower?.properties);
    const strength = thrower?.strength ?? 1.0;
    const speedCap = Math.max(1.0, rawMaxSpeed * strength);

    // If no held object or mass is negligible, speedCap applies
    if (!heldObject || !heldObject.hasMass) {
      return speedCap;
    }

    const mass = Math.max(0.05, heldObject.mass);

    // If consumesEnergy, max throw speed is governed by maxThrowSpeed * strength (speedCap),
    // bounded by available burst power/energy (up to full burst capacity):
    // E_metabolic <= maxPower (1.0s full burst exertion = 500 Joules of muscle energy)
    // W_mech = E_metabolic * efficiency * strength
    // v_max = sqrt(2 * W_mech / m)
    if (this.consumesEnergy && thrower) {
      const ep = thrower.energyPool;
      if (ep && ep.enabled) {
        const throwCap = this.maxPowerProp.get(thrower.properties);
        const efficiency = Math.max(0.01, ep.getMuscleEfficiency(thrower.properties));
        const currentStamina = ep.currentStaminaProp.get(thrower.properties);
        const poolEnergy = ep.infiniteEnergy ? Infinity : ep.getCurrentEnergy(thrower.properties);
        // The maximum metabolic energy deliverable in an instantaneous throw burst:
        // Capped by throw power rating * strength, available stamina Joules, and reservoir pool energy:
        const maxDeliverableMetabolicJoules = Math.min(
          throwCap * strength,
          currentStamina,
          poolEnergy
        );
        const availableMechJoules = Math.max(0, maxDeliverableMetabolicJoules) * efficiency;
        const massLimitedSpeed = Math.sqrt((2 * Math.max(0.1, availableMechJoules)) / mass);
        return massLimitedSpeed;
      }
    }

    // Baseline fallback: F = m * a scaling against 1.0u reference mass
    const massLimitedSpeed = (speedCap * Math.sqrt(strength)) / Math.sqrt(Math.max(0.1, mass));
    return Math.min(speedCap, massLimitedSpeed);
  }

  /**
   * Computes launch velocities vx, vy, vz given start position, target position, arena parameters, and strength.
   * Adjusts total flight time and launch angles so the object lands EXACTLY at the targeted position,
   * whether on the ground, on top of an elevated wall, or on the layer of a targeted object.
   * If autoLock is true (e.g. holding right click), locks 2D coordinates to the overlapped object center.
   */
  public computeLaunchVelocity(
    startX: number,
    startY: number,
    startZ: number,
    targetX: number,
    targetY: number,
    arena: Arena,
    throwPower: number,
    hasGravity = true,
    hasVerticalVelocity = true,
    _colliderRadius = 0.35,
    _charVel?: { x: number; y: number; z?: number },
    _candidateEntities?: GameObject[],
    hoverScale?: number,
    thrower?: Character,
    _heldObject?: GameObject | null,
    _autoLock = false,
    lockedTargetPos?: { x: number; y: number } | null,
    _aimLockDelta = 0
  ): {
    vx: number;
    vy: number;
    vz: number;
    totalTime: number;
    finalTargetX: number;
    finalTargetY: number;
    targetSurfaceHeight: number;
    targetObject?: GameObject | null;
    isAutoLocked?: boolean;
    tMin?: number;
    tMax?: number;
    tOpt?: number;
  } | null {
    const scale = hoverScale !== undefined ? hoverScale : (arena.visualAltitudeScale ?? 0.5);

    // 1. Determine target coordinates:
    // 1. First figure out if the object at the mouse position would be on a wall or on the ground:
    const effectiveTargetX = lockedTargetPos ? lockedTargetPos.x : targetX;
    const effectiveTargetY = lockedTargetPos ? lockedTargetPos.y : targetY;
    const radius = _colliderRadius > 0 ? _colliderRadius : 0.35;

    let finalTargetX = effectiveTargetX;
    let finalTargetY = effectiveTargetY;
    let targetSurfaceHeight = 0;

    // 1. First figure out if the object at the mouse position would be on a wall or on the ground:
    // If the collider overlaps a wall AT ALL (ground, wall-top, or visual screen footprint),
    // assume the player wants to land on the wall:
    const wallOverlapping = ThrowModule.findWallOverlappingCollider(effectiveTargetX, effectiveTargetY, radius, arena, scale);

    if (wallOverlapping) {
      targetSurfaceHeight = wallOverlapping.targetSurfaceHeight;
      const desiredPhysX = wallOverlapping.physX;
      const desiredPhysY = wallOverlapping.physY;
      const wall = wallOverlapping.wall;

      const supWall = arena.getSupportingWall(desiredPhysX, desiredPhysY, radius) || wall;
      if (ThrowModule.testWallIntersection(desiredPhysX, desiredPhysY, radius, supWall)) {
        finalTargetX = desiredPhysX;
        finalTargetY = desiredPhysY;
      } else {
        const closestX = Math.max(supWall.x, Math.min(supWall.x + supWall.width, desiredPhysX));
        const closestY = Math.max(supWall.y, Math.min(supWall.y + supWall.height, desiredPhysY));
        const dx = desiredPhysX - closestX;
        const dy = desiredPhysY - closestY;
        const d = Math.hypot(dx, dy);
        if (d > 0.0001) {
          finalTargetX = closestX + (dx / d) * (radius - 0.02);
          finalTargetY = closestY + (dy / d) * (radius - 0.02);
        } else {
          finalTargetX = desiredPhysX;
          finalTargetY = desiredPhysY;
        }
      }
    } else {
      // Object fits cleanly on open ground:
      targetSurfaceHeight = 0;
      finalTargetX = effectiveTargetX;
      finalTargetY = effectiveTargetY;
    }

    // Limit how high the player can throw objects (effective max vertical target height above release)
    const maxThrowHeight = this.maxThrowHeightProp.get(thrower?.properties);
    const effectiveMaxHeight = maxThrowHeight * (thrower?.strength ?? 1.0);
    const maxAllowedTargetZ = startZ + effectiveMaxHeight;
    if (targetSurfaceHeight > maxAllowedTargetZ) {
      targetSurfaceHeight = maxAllowedTargetZ;
    }

    let dx = finalTargetX - startX;
    let dy = finalTargetY - startY;
    let dist = Math.hypot(dx, dy);
    if (dist < 0.1) return null;

    const launchSpeed = Math.max(1.0, throwPower);
    const g = arena.gravity;

    // Straight-line horizontal flight if zero-G or no vertical velocity module
    if (!hasGravity || !hasVerticalVelocity) {
      const totalTime = Math.max(0.14, dist / launchSpeed);
      const vx = (dx / dist) * (dist / totalTime);
      const vy = (dy / dist) * (dist / totalTime);
      const vz = 0;
      return { vx, vy, vz, totalTime, finalTargetX, finalTargetY, targetSurfaceHeight: startZ, targetObject: null, isAutoLocked: false };
    }

    const dirX = dist > 0.0001 ? dx / dist : 0;
    const dirY = dist > 0.0001 ? dy / dist : 0;

    // 2. If on the ground, check if an intermediate wall between thrower and target stops the throw:
    if (targetSurfaceHeight === 0) {
      let nearestBlockingWallDist = Infinity;
      for (const wall of arena.walls) {
        const rayHit = ThrowModule.getRayWallEnterDistance(startX, startY, dirX, dirY, wall);
        if (rayHit && rayHit.enterDist < dist && rayHit.enterDist > 0.1) {
          // Wall is between start and ground target.
          // Check if throw can clear the wall at maximum apex:
          const maxApexHeight = (launchSpeed * launchSpeed) / (2 * g);
          if (startZ + maxApexHeight < wall.wallHeight + 0.15) {
            if (rayHit.enterDist < nearestBlockingWallDist) {
              nearestBlockingWallDist = rayHit.enterDist;
            }
          }
        }
      }

      if (nearestBlockingWallDist < Infinity) {
        // Intermediate wall stops it: place target cleanly on the ground in front of the wall with safe clearance
        const safeDist = Math.max(0.2, nearestBlockingWallDist - radius - 0.05);
        if (dist > safeDist) {
          dist = safeDist;
          finalTargetX = startX + dirX * dist;
          finalTargetY = startY + dirY * dist;
        }
      }
    }

    // 3. Ensure target is within reachable distance for the target surface height:
    let deltaZ = targetSurfaceHeight - startZ;
    const apexMax = (launchSpeed * launchSpeed) / (2 * g) - 0.02;

    if (targetSurfaceHeight > 0) {
      // Elevated surface (wall top)
      const canReachHeight = deltaZ <= apexMax;
      const reachRadicand = canReachHeight ? Math.max(0, launchSpeed * launchSpeed - 2 * g * deltaZ) : 0;
      const maxReachWall = canReachHeight ? (launchSpeed / g) * Math.sqrt(reachRadicand) : 0;

      if (!canReachHeight || dist > maxReachWall) {
        if (canReachHeight && maxReachWall > 0.2) {
          dist = maxReachWall;
          finalTargetX = startX + dirX * dist;
          finalTargetY = startY + dirY * dist;
        } else {
          // Unreachable wall top: fall back to ground in front of wall
          targetSurfaceHeight = 0;
          deltaZ = targetSurfaceHeight - startZ;
          const groundRadicand = Math.max(0, launchSpeed * launchSpeed - 2 * g * deltaZ);
          const maxReachGround = (launchSpeed / g) * Math.sqrt(groundRadicand);
          dist = Math.min(dist, maxReachGround);
          finalTargetX = startX + dirX * dist;
          finalTargetY = startY + dirY * dist;
        }
      }
    } else {
      // Ground surface reach
      const reachRadicand = Math.max(0, launchSpeed * launchSpeed - 2 * g * deltaZ);
      const maxReach = (launchSpeed / g) * Math.sqrt(reachRadicand);
      if (dist > maxReach) {
        dist = maxReach;
        finalTargetX = startX + dirX * dist;
        finalTargetY = startY + dirY * dist;
      }
    }

    // Clamp aim distance to character reach if configured
    const maxThrowAimDistance = this.maxThrowAimDistanceProp.get(thrower?.properties);
    if (maxThrowAimDistance !== undefined && maxThrowAimDistance > 0 && dist > maxThrowAimDistance) {
      dist = maxThrowAimDistance;
      finalTargetX = startX + dirX * dist;
      finalTargetY = startY + dirY * dist;
    }

    dx = finalTargetX - startX;
    dy = finalTargetY - startY;
    dist = Math.hypot(dx, dy);
    deltaZ = targetSurfaceHeight - startZ;

    // 1. Compute baseline optimal (minimum energy) flight time T_opt:
    const dist3D = Math.sqrt(dist * dist + deltaZ * deltaZ);
    const tOpt = Math.sqrt((2 * dist3D) / g);

    // 2. Ballistics solver at maximum speed:
    // Solve for flight time T such that total launch speed = vMax (flattest trajectory possible)
    //   v_h = D / T,  v_z = deltaZ / T + 0.5 * g * T
    //   v_h^2 + v_z^2 = vMax^2
    // Quadratic in u = T^2:
    //   0.25 * g^2 * u^2 - (vMax^2 - g * deltaZ) * u + (D^2 + deltaZ^2) = 0.
    const aCoeff = 0.25 * g * g;
    const bCoeffMax = -(launchSpeed * launchSpeed - g * deltaZ);
    const cCoeff = dist * dist + deltaZ * deltaZ;

    const discMax = Math.max(0, bCoeffMax * bCoeffMax - 4 * aCoeff * cCoeff);
    const uLow = (-bCoeffMax - Math.sqrt(discMax)) / (2 * aCoeff);
    const tFlat = uLow > 0 ? Math.sqrt(uLow) : dist / launchSpeed;

    const uHigh = (-bCoeffMax + Math.sqrt(discMax)) / (2 * aCoeff);
    const tHigh = uHigh > 0 ? Math.sqrt(uHigh) : tFlat;

    const tMin = Math.max(0.02, tFlat);
    const tMax = Math.max(tMin, tHigh);

    // Default to most efficient trajectory (optRatio / tOpt) if the player hasn't customized their arc yet
    let totalTime = 1.0;
    if (!this.hasUserSetArcRatio) {
      const optRatio = (tMax - tMin > 0.001) ? Math.max(0.0, Math.min(1.0, (tOpt - tMin) / (tMax - tMin))) : 0.0;
      this.savedArcRatio = optRatio;
      totalTime = Math.max(tMin, Math.min(tMax, tOpt));
    } else {
      totalTime = tMin + this.savedArcRatio * (tMax - tMin);
    }

    if (totalTime <= 0) {
      totalTime = Math.max(0.02, dist / launchSpeed);
    }
    if (deltaZ > 0) {
      totalTime = Math.max(totalTime, Math.sqrt((2 * deltaZ) / g));
    }
    totalTime = Math.max(0.02, totalTime);

    const dtFixed = 1 / 60;
    let vz = (deltaZ + 0.5 * g * totalTime * (totalTime + dtFixed)) / totalTime;
    const horizontalSpeed = dist / totalTime;
    let vx = dirX * horizontalSpeed;
    let vy = dirY * horizontalSpeed;

    // In discrete Euler physics, vz includes a +0.5 * g * dtFixed discrete step correction (~0.082 m/s).
    // Proportional velocity scaling must allow for this discretization margin so that horizontal flight
    // velocities (vx = dirX * dist / totalTime) are never degraded, avoiding landing short or drifting.
    const eulerMargin = 0.5 * g * dtFixed + 0.05;
    const computedSpeed = Math.hypot(vx, vy, vz);
    if (computedSpeed > launchSpeed + eulerMargin && computedSpeed > 0.001) {
      const scale = (launchSpeed + eulerMargin) / computedSpeed;
      vx *= scale;
      vy *= scale;
      vz *= scale;
    }

    return {
      vx,
      vy,
      vz,
      totalTime,
      finalTargetX,
      finalTargetY,
      targetSurfaceHeight,
      targetObject: null,
      isAutoLocked: false,
      tMin,
      tMax,
      tOpt,
    };
  }

  /**
   * Pre-calculates trajectory points for real-time visualization overlay
   */
  public calculateTrajectory(
    character: Character,
    aimTargetX: number,
    aimTargetY: number,
    arena: Arena,
    _entities?: GameObject[],
    hoverScale?: number,
    _autoLock = false,
    lockedTargetPos?: { x: number; y: number } | null,
    aimLockDelta = 0
  ): TrajectoryCalculation | null {
    if (!this.enabled || !character.heldObject) return null;

    const held = character.heldObject;
    const scale = hoverScale !== undefined ? hoverScale : (arena.visualAltitudeScale ?? 0.5);

    // Orient character towards the locked landing position if active, or aimTarget
    const targetAimX = lockedTargetPos ? lockedTargetPos.x : aimTargetX;
    const targetAimY = lockedTargetPos ? lockedTargetPos.y : aimTargetY;
    const charAimDx = targetAimX - character.position.x;
    const charAimDy = targetAimY - character.position.y;
    if (Math.hypot(charAimDx, charAimDy) > 0.05) {
      character.facingAngle = Math.atan2(charAimDy, charAimDx);
      const alignedHeldPos = character.calculateHeldObjectPosition(arena);
      held.position.x = alignedHeldPos.x;
      held.position.y = alignedHeldPos.y;
      held.position.z = alignedHeldPos.z;
    }

    let startX = held.position.x;
    let startY = held.position.y;
    let startZ = held.position.z;

    // If starting on the ground, clamp horizontal start position outside walls
    if (character.position.z < arena.wallHeight) {
      const clamped = ThrowModule.clampStartOutsideWalls(
        startX,
        startY,
        held.colliderRadius,
        arena,
        character.position.z,
        character.position.x,
        character.position.y
      );
      startX = clamped.x;
      startY = clamped.y;
    }

    let maxSpeed = this.calculateMaxLaunchSpeed(character, held);
    const canFlyVertically = held.hasGravity && held.hasVerticalVelocity;

    // Check energy/power limits and calculate maximum achievable launch speed
    if (this.consumesEnergy) {
      const ep = character.energyPool;
      if (ep && ep.enabled) {
        if (ep.isExhausted) return null;

        const poolJoules = ep.infiniteEnergy ? Infinity : ep.getCurrentEnergy(character.properties);
        const currentStamina = ep.currentStaminaProp.get(character.properties);
        const throwCap = this.maxPowerProp.get(character.properties);
        if (currentStamina < 0.5 || poolJoules < 0.5) return null;

        const strength = character.strength ?? 1.0;
        const maxDeliverableMetabolicJoules = Math.min(
          throwCap * strength,
          currentStamina,
          poolJoules
        );
        const busEfficiency = Math.max(0.01, ep.getMuscleEfficiency(character.properties));
        const maxAffordableMechWork = maxDeliverableMetabolicJoules * busEfficiency;
        const heldMass = held.hasMass ? Math.max(0.1, held.mass) : 1.0;
        const maxSpeedFromEnergy = Math.sqrt((2 * maxAffordableMechWork) / heldMass);

        if (maxSpeedFromEnergy < 0.2) return null;
        maxSpeed = Math.min(maxSpeed, maxSpeedFromEnergy);
      }
    }

    const launch = this.computeLaunchVelocity(
      startX,
      startY,
      startZ,
      targetAimX,
      targetAimY,
      arena,
      maxSpeed,
      held.hasGravity,
      held.hasVerticalVelocity,
      held.colliderRadius,
      undefined,
      _entities,
      scale,
      character,
      held,
      _autoLock,
      lockedTargetPos,
      aimLockDelta
    );
    if (!launch) return null;

    let { vx, vy, vz, totalTime, finalTargetX, finalTargetY, targetSurfaceHeight, tMin, tMax } = launch;

    // Verify energy affordance and clamp launch velocity strictly within affordable speed
    if (this.consumesEnergy) {
      const ep = character.energyPool;
      if (ep && ep.enabled) {
        const heldMass = held.hasMass ? Math.max(0.1, held.mass) : 1.0;
        const poolEfficiency = Math.max(0.01, ep.getMuscleEfficiency(character.properties));
        const poolJoules = ep.infiniteEnergy ? Infinity : ep.getCurrentEnergy(character.properties);
        const currentStamina = ep.currentStaminaProp.get(character.properties);
        const throwCap = this.maxPowerProp.get(character.properties);
        const strength = character.strength ?? 1.0;
        const maxDeliverableMetabolicJoules = Math.min(
          throwCap * strength,
          currentStamina,
          poolJoules
        );

        const eulerMargin = 0.5 * arena.gravity * (1 / 60) + 0.05;
        let actualLaunchSpeed = Math.hypot(vx, vy, vz);
        if (actualLaunchSpeed > maxSpeed + eulerMargin && actualLaunchSpeed > 0.001) {
          const scale = (maxSpeed + eulerMargin) / actualLaunchSpeed;
          vx *= scale;
          vy *= scale;
          vz *= scale;
          actualLaunchSpeed = Math.hypot(vx, vy, vz);
        }
        const mechWorkJoules = 0.5 * heldMass * (actualLaunchSpeed * actualLaunchSpeed);
        // Clamp demanded metabolic energy strictly to available deliverable energy so discrete time-step margin in vz does not reject trajectory
        const metabolicJoules = Math.min(maxDeliverableMetabolicJoules, Math.max(0.1, mechWorkJoules / poolEfficiency));

        if (!ep.canSatisfyFullEnergy(metabolicJoules, 0.08, character.properties)) {
          return null;
        }
      }
    }
    const resolvedSurfaceHeight = targetSurfaceHeight;
    const deltaZ = targetSurfaceHeight - startZ;
    const g = arena.gravity;
    const dx = finalTargetX - startX;
    const dy = finalTargetY - startY;
    const dist = Math.hypot(dx, dy);
    const dirX = dist > 0.0001 ? dx / dist : 0;
    const dirY = dist > 0.0001 ? dy / dist : 0;

    // Fine simulation steps matching 120Hz physics precision
    const steps = 90;
    const dtStep = totalTime / steps;
    const points: TrajectoryPoint[] = [];

    let isBlocked = false;
    let isLandingOnWallTop = resolvedSurfaceHeight > 0;
    let blockedWallId: string | undefined;
    let peakHeight = startZ;

    for (let step = 0; step <= steps; step++) {
      const t = step * dtStep;
      // At the final step, enforce exact final target coordinates
      const currentX = step === steps ? finalTargetX : startX + vx * t;
      const currentY = step === steps ? finalTargetY : startY + vy * t;
      const dtFixed = 1 / 60;
      const calculatedZ = canFlyVertically ? (startZ + (vz - 0.5 * arena.gravity * dtFixed) * t - 0.5 * arena.gravity * t * t) : startZ;
      const currentZ = canFlyVertically ? (step === steps ? resolvedSurfaceHeight : (step > steps - 3 ? Math.max(resolvedSurfaceHeight, calculatedZ) : Math.max(0, calculatedZ))) : startZ;
      const currentVz = canFlyVertically ? (vz - 0.5 * arena.gravity * dtFixed - arena.gravity * t) : 0;

      if (currentZ > peakHeight) {
        peakHeight = currentZ;
      }

      // Blue section: height > standard wall height
      const couldClearWall = currentZ > arena.wallHeight;
      let isOverWall = false;
      let collidesWall = false;

      // Check wall collisions along the path
      for (const wall of arena.walls) {
        if (ThrowModule.testWallIntersection(currentX, currentY, held.colliderRadius, wall)) {
          isOverWall = true;
          // Only check collision if height is at or below the wall and not yet at the intentional landing step
          if (currentZ <= wall.wallHeight + 0.001) {
            const wasAbove = points.length > 0 && points[points.length - 1].z >= wall.wallHeight - 0.05;
            if (wasAbove && currentVz <= 0) {
              // Descending onto top of wall
              const isTargetedWall = targetSurfaceHeight > 0 &&
                ThrowModule.testWallIntersection(finalTargetX, finalTargetY, held.colliderRadius + 0.05, wall);

              if (isTargetedWall || (targetSurfaceHeight > 0 && step >= steps - 3)) {
                // This is the intended landing on top of the targeted wall!
                isLandingOnWallTop = true;
                break;
              } else if (targetSurfaceHeight === 0) {
                // Intermediate wall hit from above
                isLandingOnWallTop = true;
                collidesWall = true;
                isBlocked = true;
                blockedWallId = wall.id;
                break;
              }
            } else if (currentZ < wall.wallHeight - 0.05) {
              // Side wall collision (ignore departure at step <= 1 if starting in contact,
              // and ignore touchdown at final steps if intentionally landing on ground)
              const isGroundTouchdown = targetSurfaceHeight === 0 && step >= steps - 2 && currentZ <= 0.08;
              if (step > 1 && !isGroundTouchdown) {
                collidesWall = true;
                isBlocked = true;
                blockedWallId = wall.id;
                break;
              }
            }
          }
        }
      }

      points.push({
        x: currentX,
        y: currentY,
        z: currentZ,
        t,
        couldClearWall,
        isOverWall,
        collidesWall,
      });

      if (collidesWall) {
        break; // Trajectory truncated on collision
      }
    }

    // Helper to simulate boundary arc points for ghost previews
    const simulateGhostArc = (simFlightTime: number): TrajectoryPoint[] => {
      const gTime = Math.max(0.02, simFlightTime);
      const dtFixed = 1 / 60;
      const gVz = (deltaZ + 0.5 * g * gTime * (gTime + dtFixed)) / gTime;
      const gHSpd = dist / gTime;
      const gVx = dirX * gHSpd;
      const gVy = dirY * gHSpd;

      const gSteps = 60;
      const gDt = gTime / gSteps;
      const gPts: TrajectoryPoint[] = [];

      for (let s = 0; s <= gSteps; s++) {
        const t = s * gDt;
        const curX = s === gSteps ? finalTargetX : startX + gVx * t;
        const curY = s === gSteps ? finalTargetY : startY + gVy * t;
        const calcZ = canFlyVertically ? (startZ + (gVz - 0.5 * arena.gravity * dtFixed) * t - 0.5 * arena.gravity * t * t) : startZ;
        const curZ = canFlyVertically
          ? (s === gSteps ? resolvedSurfaceHeight : (s > gSteps - 3 ? Math.max(resolvedSurfaceHeight, calcZ) : Math.max(0, calcZ)))
          : startZ;

        let isOver = false;
        let collides = false;

        for (const wall of arena.walls) {
          if (ThrowModule.testWallIntersection(curX, curY, held.colliderRadius, wall)) {
            isOver = true;
            if (curZ <= wall.wallHeight + 0.001 && s > 1) {
              collides = true;
              break;
            }
          }
        }

        gPts.push({
          x: curX,
          y: curY,
          z: curZ,
          t,
          couldClearWall: curZ > arena.wallHeight,
          isOverWall: isOver,
          collidesWall: collides,
        });

        if (collides) break;
      }
      return gPts;
    };

    // If there is a valid range of arcs to slide between, calculate flattest and steepest ghost trajectories
    const hasArcRange = tMax !== undefined && tMin !== undefined && (tMax - tMin > 0.05);
    const flattestPoints = hasArcRange && tMin !== undefined ? simulateGhostArc(tMin) : undefined;
    const steepestPoints = hasArcRange && tMax !== undefined ? simulateGhostArc(tMax) : undefined;

    const lastPoint = points[points.length - 1];
    return {
      points,
      flattestPoints,
      steepestPoints,
      landPoint: {
        x: isBlocked ? lastPoint.x : finalTargetX,
        y: isBlocked ? lastPoint.y : finalTargetY,
        z: isBlocked ? lastPoint.z : targetSurfaceHeight,
      },
      isBlockedByWall: isBlocked,
      isLandingOnWallTop: isBlocked ? isLandingOnWallTop : (targetSurfaceHeight > 0),
      blockedAtWallId: blockedWallId,
      targetObject: null,
      targetSurfaceHeight,
      isAutoLocked: false,
      peakHeight,
      flightTime: totalTime,
      colliderRadius: held.colliderRadius,
      visualShape: held.visualShape,
      launchVel: { vx, vy, vz },
      launchPos: { x: startX, y: startY, z: startZ },
      lockedTargetPos: lockedTargetPos ? { ...lockedTargetPos } : null,
    };
  }

  /**
   * Executes the throw of the held object using the exact same launch parameters
   */
  public throwHeldObject(
    character: Character,
    aimTargetX: number,
    aimTargetY: number,
    arena: Arena,
    entities?: GameObject[],
    hoverScale?: number,
    autoLock = false,
    launchVel?: { vx: number; vy: number; vz: number },
    launchPos?: { x: number; y: number; z: number }
  ): GameObject | null {
    if (!this.enabled || !character.heldObject) return null;

    const held = character.heldObject;
    let targetAimX = aimTargetX;
    let targetAimY = aimTargetY;

    if (!launchPos) {
      const aimDx = targetAimX - character.position.x;
      const aimDy = targetAimY - character.position.y;
      if (Math.hypot(aimDx, aimDy) > 0.05) {
        character.facingAngle = Math.atan2(aimDy, aimDx);
        const alignedHeldPos = character.calculateHeldObjectPosition(arena);
        held.position.x = alignedHeldPos.x;
        held.position.y = alignedHeldPos.y;
        held.position.z = alignedHeldPos.z;
      }
    }

    let startX = launchPos ? launchPos.x : held.position.x;
    let startY = launchPos ? launchPos.y : held.position.y;
    let startZ = launchPos ? launchPos.z : held.position.z;

    if (!launchPos && character.position.z < arena.wallHeight) {
      const clamped = ThrowModule.clampStartOutsideWalls(
        startX,
        startY,
        held.colliderRadius,
        arena,
        character.position.z,
        character.position.x,
        character.position.y
      );
      startX = clamped.x;
      startY = clamped.y;
    }

    const candidateEntities = entities ?? arena.entities;
    const scale = hoverScale !== undefined ? hoverScale : (arena.visualAltitudeScale ?? 0.5);

    const charVel = {
      x: character.velocity.x,
      y: character.velocity.y,
      z: character.isAboveGround ? character.verticalVelocity : 0,
    };

    let maxSpeed = this.calculateMaxLaunchSpeed(character, held);
    const canFlyVertically = held.hasGravity && held.hasVerticalVelocity;

    if (this.consumesEnergy && !launchVel) {
      const pool = character.energyPool;
      if (pool && pool.enabled) {
        if (pool.isExhausted) return null;

        const poolJoules = pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(character.properties);
        const currentStamina = pool.getCurrentStamina(character.properties);
        const throwCap = this.maxPowerProp.get(character.properties);
        if (currentStamina < 0.5 || poolJoules < 0.5) return null;

        const strength = character.strength ?? 1.0;
        const maxDeliverableMetabolicJoules = Math.min(
          throwCap * strength,
          currentStamina,
          poolJoules
        );
        const poolEfficiency = Math.max(0.01, pool.getMuscleEfficiency(character.properties));
        const maxAffordableMechWork = maxDeliverableMetabolicJoules * poolEfficiency;
        const heldMass = held.hasMass ? Math.max(0.1, held.mass) : 1.0;
        const maxSpeedFromEnergy = Math.sqrt((2 * maxAffordableMechWork) / heldMass);

        if (maxSpeedFromEnergy < 0.2) return null;
        maxSpeed = Math.min(maxSpeed, maxSpeedFromEnergy);
      }
    }

    const aimDx = targetAimX - startX;
    const aimDy = targetAimY - startY;
    const aimDist = Math.hypot(aimDx, aimDy);

    let effectiveAimX = targetAimX;
    let effectiveAimY = targetAimY;
    if (!launchVel && aimDist > 0.05 && canFlyVertically) {
      const g = arena.gravity;
      const maxReach = (maxSpeed / g) * Math.sqrt(maxSpeed * maxSpeed + 2 * g * Math.max(0, startZ));
      if (aimDist > maxReach) {
        const clampedDist = Math.max(0.1, maxReach);
        effectiveAimX = startX + (aimDx / aimDist) * clampedDist;
        effectiveAimY = startY + (aimDy / aimDist) * clampedDist;
      }
    }

    let launch = launchVel
      ? {
          vx: launchVel.vx,
          vy: launchVel.vy,
          vz: launchVel.vz,
          totalTime: 1.0,
          finalTargetX: aimTargetX,
          finalTargetY: aimTargetY,
          targetSurfaceHeight: 0,
          targetObject: null as GameObject | null,
          isAutoLocked: false,
          tMin: 1.0,
          tMax: 1.0,
          tOpt: 1.0,
        }
      : this.computeLaunchVelocity(
          startX,
          startY,
          startZ,
          effectiveAimX,
          effectiveAimY,
          arena,
          maxSpeed,
          held.hasGravity,
          held.hasVerticalVelocity,
          held.colliderRadius,
          charVel,
          candidateEntities,
          scale,
          character,
          held,
          autoLock
        );

    if (!launch) return null;

    // Energy consumption check based on actual kinetic work of the launch:
    if (this.consumesEnergy) {
      const pool = character.energyPool;
      if (pool && pool.enabled) {
        if (pool.isExhausted) {
          return null;
        }
        const throwCap = this.maxPowerProp.get(character.properties);
        const currentStamina = pool.getCurrentStamina(character.properties);
        const poolEnergy = pool.infiniteEnergy ? Infinity : pool.getCurrentEnergy(character.properties);
        const maxDeliverableMetabolicJoules = Math.min(
          throwCap * (character.strength ?? 1.0),
          currentStamina,
          poolEnergy
        );

        if (maxDeliverableMetabolicJoules <= 0.001) {
          return null;
        }

        const heldMass = held.hasMass ? Math.max(0.1, held.mass) : 1.0;
        const poolEfficiency = Math.max(0.01, pool.getMuscleEfficiency(character.properties));
        let actualLaunchSpeed = Math.hypot(launch.vx, launch.vy, launch.vz);
        let mechWorkJoules = 0.5 * heldMass * (actualLaunchSpeed * actualLaunchSpeed);
        let metabolicJoules = Math.min(maxDeliverableMetabolicJoules, Math.max(0.1, mechWorkJoules / poolEfficiency));

        const eulerMargin = 0.5 * arena.gravity * (1 / 60) + 0.05;
        // Strictly clamp launch velocity and metabolic energy to maxDeliverableMetabolicJoules,
        // allowing the small Euler integration margin so horizontal distance is preserved.
        if (actualLaunchSpeed > maxSpeed + eulerMargin && actualLaunchSpeed > 0.001) {
          const scale = (maxSpeed + eulerMargin) / actualLaunchSpeed;
          launch.vx *= scale;
          launch.vy *= scale;
          launch.vz *= scale;
          actualLaunchSpeed = Math.hypot(launch.vx, launch.vy, launch.vz);
          mechWorkJoules = 0.5 * heldMass * (actualLaunchSpeed * actualLaunchSpeed);
          metabolicJoules = Math.min(maxDeliverableMetabolicJoules, Math.max(0.1, mechWorkJoules / poolEfficiency));
        }

        if (!pool.canSatisfyFullEnergy(metabolicJoules, 0.08, character.properties)) {
          return null;
        }

        const burstRes = pool.requestInstantBurst({
          abilityId: "throw",
          demandedJoules: metabolicJoules,
          allowPartialPower: false,
          registry: character.properties
        });

        if (!burstRes.granted || burstRes.fraction < 1.0) {
          return null;
        }
      }
    }

    if (Math.hypot(launch.vx, launch.vy) > 0.05) {
      character.facingAngle = Math.atan2(launch.vy, launch.vx);
    }

    // Refresh held object position along updated facing angle if not passed explicitly
    if (!launchPos) {
      const heldPos = character.calculateHeldObjectPosition(arena);
      startX = heldPos.x;
      startY = heldPos.y;
      startZ = heldPos.z;
    }

    held.isHeld = false;
    held.heldBy = null;
    held.lastThrower = character;
    held.originalThrower = character;
    held.isInFlight = true;
    held.wakeUp();
    held.position.x = startX;
    held.position.y = startY;
    held.velocity.x = launch.vx;
    held.velocity.y = launch.vy;
    held.verticalVelocity = launch.vz;
    held.position.z = held.hasVerticalPosition
      ? (launchPos ? startZ : Math.max(startZ, held.position.z))
      : 0;

    // If held object is rollable and has friction, impart rolling motion along throw direction
    if (held.hasFriction && held.rollModule && held.rollModule.enabled) {
      const R = held.colliderRadius > 0 ? held.colliderRadius : 0.3;
      held.rollModule.angularVelocity.y = launch.vx / R;
      held.rollModule.angularVelocity.x = -launch.vy / R;
    }

    // Apply opposite recoil velocity to character based on linear momentum conservation
    // Released object velocity change: deltaV = v_launch - v_initial (where v_initial = character.velocity)
    // Impulse on object: J_obj = m_held * deltaV
    // Recoil on character: J_char = -J_obj -> v_recoil = -(m_held / m_char) * (v_launch - character.velocity)
    // When throwing perpendicular to movement, countering the object's current velocity in hand
    // applies an additional forward reaction boost in the movement direction!
    const carriedMass = (held.hasMass) ? held.mass : 0;
    const charBaseMass = (character.hasMass) ? Math.max(0.2, character.baseMass) : 0;
    const recoilRatio = (carriedMass > 0 && charBaseMass > 0) ? (carriedMass / charBaseMass) : 0;

    // Detach from hands
    character.heldObject = null;

    const deltaVx = launch.vx - character.velocity.x;
    const deltaVy = launch.vy - character.velocity.y;

    character.velocity.x -= deltaVx * recoilRatio;
    character.velocity.y -= deltaVy * recoilRatio;

    if (character.isAboveGround && held.hasVerticalVelocity) {
      const deltaVz = launch.vz - character.verticalVelocity;
      character.verticalVelocity -= deltaVz * recoilRatio;
    }

    return held;
  }
}
