import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import type { Character } from "./Character.js";
import type { Arena, Wall } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import { ElevationRaycaster } from "../engine/physics/ElevationRaycaster.js";

export interface LaserModuleOptions {
  damageRate?: number;
  maxDamageRate?: number;
  thickness?: number;
  maxPower?: number;
  energyBusId?: string;
  allowPartialPower?: boolean;
  enabled?: boolean;
}

export interface LaserHitResult {
  endpoint: { x: number; y: number; z: number };
  hitWall: Wall | null;
  hitEntities: GameObject[];
  isBlockedByWall: boolean;
}

/**
 * LaserModule
 * 
 * Continuous straight-line laser blast ability.
 * - Aimed when holding Left Control (instant targeting line adapting to ground/wall elevation).
 * - Fired when holding Left Control + Left Click (active damaging beam).
 * - Damage rate is scroll-adjustable while holding Control and persists when turned off.
 * - Energy draw: Power = (damageRate / maxDamageRate) * maxPower.
 * - Pierces through entities up to the first blocking wall.
 */
export class LaserModule {
  public id = "laser_blast";
  public name = "Laser Blast";
  public enabled = true;

  /** Current active damage rate (HP / second). Persists when laser turns off! */
  public damageRateProp: DynamicProperty;
  /** Maximum damage rate (HP / second) */
  public maxDamageRateProp: DynamicProperty;
  /** Width/thickness of the laser beam in world units (dev tool property, effects hit detection) */
  public thicknessProp: DynamicProperty;
  /** Maximum power rating (Watts) demanded when operating at max damage rate */
  public maxPowerProp: DynamicProperty;

  /** Whether to allow partial power firing when pool cannot satisfy 100% wattage */
  public allowPartialPower: boolean = true;

  /** Live state */
  public isAiming: boolean = false;
  public isFiring: boolean = false;
  public throttle: number = 1.0;
  public actualPowerWatts: number = 0;
  public actualDamageRate: number = 0;
  public currentEndpoint: { x: number; y: number; z: number } | null = null;
  public startPoint: { x: number; y: number; z: number } | null = null;
  public hitWall: Wall | null = null;
  public hitEntities: GameObject[] = [];

  constructor(options?: LaserModuleOptions) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;

    const baseDamage = options?.damageRate ?? 50.0;
    const baseMaxDamage = options?.maxDamageRate ?? 50.0;
    const baseThickness = options?.thickness ?? 0.35;
    const baseMaxPower = options?.maxPower ?? 2000.0;

    this.damageRateProp = new DynamicProperty(baseDamage);
    this.maxDamageRateProp = new DynamicProperty(baseMaxDamage);
    this.thicknessProp = new DynamicProperty(baseThickness);
    this.maxPowerProp = new DynamicProperty(baseMaxPower);
  }

  public get damageRate(): number {
    return this.damageRateProp.literalValue;
  }

  public get maxDamageRate(): number {
    return this.maxDamageRateProp.literalValue;
  }

  public get thickness(): number {
    return this.thicknessProp.literalValue;
  }

  public get maxPower(): number {
    return this.maxPowerProp.literalValue;
  }

  public getDamageRate(registry?: ObjectPropertiesRegistry): number {
    return this.damageRateProp.get(registry);
  }

  public setDamageRate(val: number, registry?: ObjectPropertiesRegistry): void {
    const max = this.getMaxDamageRate(registry);
    const clamped = Math.max(0, Math.min(max, val));
    this.damageRateProp.set(clamped, registry);
  }

  public adjustDamageRate(delta: number, registry?: ObjectPropertiesRegistry): void {
    const cur = this.getDamageRate(registry);
    this.setDamageRate(cur + delta, registry);
  }

  public getMaxDamageRate(registry?: ObjectPropertiesRegistry): number {
    return this.maxDamageRateProp.get(registry);
  }

  public setMaxDamageRate(val: number, registry?: ObjectPropertiesRegistry): void {
    this.maxDamageRateProp.set(Math.max(1, val), registry);
  }

  public getThickness(registry?: ObjectPropertiesRegistry): number {
    return this.thicknessProp.get(registry);
  }

  public setThickness(val: number, registry?: ObjectPropertiesRegistry): void {
    this.thicknessProp.set(Math.max(0.05, Math.min(3.0, val)), registry);
  }

  public getMaxPower(registry?: ObjectPropertiesRegistry): number {
    return this.maxPowerProp.get(registry);
  }

  public setMaxPower(val: number, registry?: ObjectPropertiesRegistry): void {
    this.maxPowerProp.set(Math.max(1, val), registry);
  }

  /**
   * Calculates the demanded power in Watts based on current damage rate, max power property, and analog throttle:
   * Power = (damageRate / maxDamageRate) * maxPower * throttle
   */
  public calculateDemandedPower(registry?: ObjectPropertiesRegistry, throttle = 1.0): number {
    const maxDamage = Math.max(1, this.getMaxDamageRate(registry));
    const curDamage = Math.max(0, this.getDamageRate(registry));
    const maxPower = Math.max(0, this.getMaxPower(registry));
    const clampedThrottle = Math.max(0, Math.min(1.0, throttle));
    return (curDamage / maxDamage) * maxPower * clampedThrottle;
  }

  /**
   * Computes the 3D laser ray from the character to the surface point under the cursor,
   * testing for both ground-plane termination and 3D wall face / roof obstructions.
   */
  public calculateLaserRay(
    character: Character,
    targetScreenX: number,
    targetScreenY: number,
    arena: Arena,
    _hoverScale = 0
  ): LaserHitResult {
    const startX = character.position.x;
    const startY = character.position.y;
    const startZ = character.position.z;

    // Resolve cursor to physical 3D surface beneath it (ignoring visual roof elevation offset, matching throw aiming)
    const aimPoint = ElevationRaycaster.resolveSurfaceAimPoint(targetScreenX, targetScreenY, arena);
    const targetX = aimPoint.x;
    const targetY = aimPoint.y;
    const targetZ = aimPoint.z;

    const dx = targetX - startX;
    const dy = targetY - startY;
    const dz = targetZ - startZ;
    const dist3D = Math.hypot(dx, dy, dz);

    let ux = 1;
    let uy = 0;
    let uz = 0;

    if (dist3D >= 0.01) {
      ux = dx / dist3D;
      uy = dy / dist3D;
      uz = dz / dist3D;
    } else {
      const angle = character.facingAngle ?? 0;
      ux = Math.cos(angle);
      uy = Math.sin(angle);
      uz = 0;
    }

    // Raycast against ground plane and 3D arena walls: extend up to 150u unless stopped by ground or wall
    const maxLaserRange = 150.0;
    let closestDist = maxLaserRange;
    let hitWall: Wall | null = null;
    let isBlocked = false;

    if (uz < -1e-6) {
      const sGround = (0 - startZ) / uz;
      if (sGround >= 0 && sGround < closestDist) {
        closestDist = sGround;
        hitWall = null;
        isBlocked = false;
      }
    }

    for (const wall of arena.walls) {
      const isStandingOnWall =
        startX >= wall.x &&
        startX <= wall.x + wall.width &&
        startY >= wall.y &&
        startY <= wall.y + wall.height &&
        startZ >= wall.wallHeight - 0.05;

      const enterInfo = ElevationRaycaster.getRayWallEnterDistance(startX, startY, ux, uy, wall);
      if (!enterInfo) continue;

      if (isStandingOnWall) {
        if (uz < -1e-6 && aimPoint.wall !== wall && Number.isFinite(enterInfo.exitDist)) {
          const eyeZ = startZ + 0.35;
          const eyeDz = targetZ - eyeZ;
          if (eyeDz < -1e-6 && dist3D >= 0.01) {
            const zAtExit = eyeZ + eyeDz * (enterInfo.exitDist / dist3D);
            if (zAtExit < wall.wallHeight) {
              const sRoof = ((wall.wallHeight - eyeZ) / eyeDz) * dist3D;
              if (sRoof > 0.05 && sRoof < closestDist) {
                closestDist = sRoof;
                hitWall = wall;
                isBlocked = true;
              }
            }
          }
        }
        continue;
      }

      // 1. Vertical side face entry
      const sEnter = Math.max(0, enterInfo.enterDist);
      if (sEnter > 0.05 && sEnter < closestDist) {
        const zAtEnter = startZ + uz * sEnter;
        if (zAtEnter <= wall.wallHeight + 0.01) {
          closestDist = sEnter;
          hitWall = wall;
          isBlocked = true;
        }
      }

      // 2. Elevated wall roof top entry
      if (uz < -1e-6) {
        const sTop = (wall.wallHeight - startZ) / uz;
        if (
          sTop > 0.05 &&
          sTop < closestDist &&
          sTop >= enterInfo.enterDist - 1e-4 &&
          sTop <= enterInfo.exitDist + 1e-4
        ) {
          closestDist = sTop;
          hitWall = wall;
          isBlocked = true;
        }
      }
    }

    const endX = startX + ux * closestDist;
    const endY = startY + uy * closestDist;
    const endZ = Math.max(0, startZ + uz * closestDist);

    return {
      endpoint: { x: endX, y: endY, z: endZ },
      hitWall,
      hitEntities: [],
      isBlockedByWall: isBlocked,
    };
  }

  /**
   * Finds all entities intersecting the 3D laser capsule segment.
   */
  public findIntersectingEntities(
    start: { x: number; y: number; z: number },
    end: { x: number; y: number; z: number },
    thickness: number,
    candidates: GameObject[],
    exclude?: GameObject
  ): GameObject[] {
    const hits: GameObject[] = [];
    const segDx = end.x - start.x;
    const segDy = end.y - start.y;
    const segDz = end.z - start.z;
    const segLenSq = segDx * segDx + segDy * segDy + segDz * segDz;

    if (segLenSq < 0.0001) return hits;

    for (const ent of candidates) {
      if (ent === exclude || ent.isHeld) continue;

      const entRadius = ent.hasCollider ? ent.colliderRadius : (ent.colliderModule?.radius ?? 0.35);
      const hitRadius = entRadius + thickness * 0.5;

      const pDx = ent.position.x - start.x;
      const pDy = ent.position.y - start.y;
      const pDz = (ent.position.z ?? 0) - start.z;

      // Project onto segment: t = dot(P - A, B - A) / |B - A|^2
      const t = Math.max(0, Math.min(1, (pDx * segDx + pDy * segDy + pDz * segDz) / segLenSq));

      const projX = start.x + segDx * t;
      const projY = start.y + segDy * t;
      const projZ = start.z + segDz * t;

      const distSq = (ent.position.x - projX) ** 2 +
        (ent.position.y - projY) ** 2 +
        ((ent.position.z ?? 0) - projZ) ** 2;

      if (distSq <= hitRadius * hitRadius) {
        hits.push(ent);
      }
    }

    return hits;
  }

  /**
   * Per-frame update for LaserModule.
   * @param powerFraction Degree of trigger pull (0.0 to 1.0) scaling laser wattage and damage rate
   */
  public update(
    dt: number,
    character: Character,
    arena: Arena,
    targetPos: { x: number; y: number } | null,
    isAimingInput: boolean,
    isFiringInput: boolean,
    candidateEntities?: GameObject[],
    hoverScale = 0,
    powerFraction = 1.0
  ): void {
    if (!this.enabled || dt <= 0) {
      this.isAiming = false;
      this.isFiring = false;
      this.throttle = 1.0;
      this.actualPowerWatts = 0;
      this.actualDamageRate = 0;
      this.currentEndpoint = null;
      this.startPoint = null;
      this.hitWall = null;
      this.hitEntities = [];
      return;
    }

    const targetScreenX = targetPos ? targetPos.x : character.position.x + Math.cos(character.facingAngle) * 5;
    const targetScreenY = targetPos ? targetPos.y : character.position.y + Math.sin(character.facingAngle) * 5;

    this.isAiming = isAimingInput;
    this.isFiring = isAimingInput && isFiringInput;

    if (!this.isAiming && !this.isFiring) {
      this.throttle = 1.0;
      this.actualPowerWatts = 0;
      this.actualDamageRate = 0;
      this.currentEndpoint = null;
      this.startPoint = null;
      this.hitWall = null;
      this.hitEntities = [];
      return;
    }

    // Orient character towards laser target
    const aimDx = targetScreenX - character.position.x;
    const aimDy = targetScreenY - character.position.y;
    if (Math.hypot(aimDx, aimDy) > 0.05) {
      character.facingAngle = Math.atan2(aimDy, aimDx);
    }

    // Calculate laser ray endpoint & wall obstruction
    const rayResult = this.calculateLaserRay(character, targetScreenX, targetScreenY, arena, hoverScale);
    this.currentEndpoint = rayResult.endpoint;
    this.startPoint = {
      x: character.position.x,
      y: character.position.y,
      z: character.position.z,
    };
    this.hitWall = rayResult.hitWall;

    const registry = character.properties;
    const thickness = this.getThickness(registry);

    if (this.isFiring) {
      const throttle = Math.max(0.01, Math.min(1.0, powerFraction));
      this.throttle = throttle;

      // 1. Demand power from Energy Bus scaled by analog trigger throttle
      const demandedWatts = this.calculateDemandedPower(registry, throttle);
      let grantedWatts = 0;

      if (demandedWatts > 0) {
        const pool = character.energyPool;
        if (pool && pool.enabled && !pool.isExhausted) {
          grantedWatts = pool.requestPower(
            demandedWatts,
            dt,
            registry,
            false,
            "laser_blast",
            this.allowPartialPower
          );
        }
      }

      this.actualPowerWatts = grantedWatts;

      // If no power granted (or pool exhausted), laser cuts off and deals 0 damage
      if (demandedWatts > 0 && grantedWatts <= 0.001) {
        if (character.energyPool) {
          character.energyPool.notifyInsufficientEnergy({
            abilityId: "laser_blast",
            demandedAmount: demandedWatts,
            isBurst: false,
            unit: "W/s",
            registry,
          });
        }
        this.actualDamageRate = 0;
        this.isFiring = false;
        character.isLaserFiring = false;
        this.hitEntities = [];
        return;
      }

      const powerRatio = demandedWatts > 0 ? Math.min(1.0, grantedWatts / demandedWatts) : 1.0;
      const effectiveDamageRate = this.getDamageRate(registry) * throttle * powerRatio;
      this.actualDamageRate = effectiveDamageRate;

      // 2. Query intersecting entities along the beam up to the endpoint
      const list = candidateEntities ?? arena.entities ?? [];
      this.hitEntities = this.findIntersectingEntities(this.startPoint, this.currentEndpoint, thickness, list, character);

      // 3. Apply continuous damage to pierced entities
      const damageTick = effectiveDamageRate * dt;
      for (const ent of this.hitEntities) {
        if (ent.isCharacter) {
          const targetChar = ent as Character;
          if (targetChar.healthModule && targetChar.healthModule.enabled) {
            targetChar.healthModule.takeDamage(damageTick, targetChar.properties, {
              id: "laser_blast",
              name: "🔥",
              type: "continuous",
              rate: effectiveDamageRate,
              color: "#06b6d4",
            });
          }
        }
      }
    } else {
      // Aiming only: previewing line, not firing
      this.throttle = 1.0;
      this.actualPowerWatts = 0;
      this.actualDamageRate = 0;
      this.hitEntities = [];
    }
  }
}
