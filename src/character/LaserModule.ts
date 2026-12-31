import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import type { Character } from "./Character.js";
import type { Arena, Wall } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import { ElevationRaycaster } from "../engine/physics/ElevationRaycaster.js";
import { getCanonicalEntityId, recordHostileImpulse } from "../engine/KillAttribution.js";

export interface LaserModuleOptions {
  damageRate?: number;
  maxDamageRate?: number;
  thickness?: number;
  maxPower?: number;
  kickbackMultiplier?: number;
  energyBusId?: string;
  consumesEnergy?: boolean;
  allowPartialPower?: boolean;
  enabled?: boolean;
}

export interface LaserHitResult {
  endpoint: { x: number; y: number; z: number };
  hitWall: Wall | null;
  hitEntities: GameObject[];
  isBlockedByWall: boolean;
}

export interface LaserRecoilHit {
  entity: GameObject;
  enterDist: number;
  along: number;
  absorbedFraction: number;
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
  /** Base kickback force coefficient in Newtons per Watt of power spent (0.02 N/W = 20 N per 1000 W). */
  public static readonly KICKBACK_FORCE_PER_WATT: number = 0.02;

  /** Maximum power rating (Watts) demanded when operating at max damage rate */
  public maxPowerProp: DynamicProperty;
  /** Recoil kickback multiplier scaling force proportional to laser energy cost */
  public kickbackMultiplierProp: DynamicProperty;

  /** Whether firing the laser consumes energy from EnergyPool */
  public consumesEnergy: boolean = true;

  /** Whether to allow partial power firing when pool cannot satisfy 100% wattage */
  public allowPartialPower: boolean = true;

  /** Live state */
  public isAiming: boolean = false;
  public isFiring: boolean = false;
  public throttle: number = 1.0;
  public actualPowerWatts: number = 0;
  public actualDamageRate: number = 0;
  public lastKickbackForce: number = 0;
  public currentEndpoint: { x: number; y: number; z: number } | null = null;
  public startPoint: { x: number; y: number; z: number } | null = null;
  public hitWall: Wall | null = null;
  public hitEntities: GameObject[] = [];

  constructor(options?: LaserModuleOptions) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;

    const baseDamage = options?.damageRate ?? 50.0;
    const baseMaxDamage = options?.maxDamageRate ?? 50.0;
    const baseThickness = options?.thickness ?? 0.35;
    const baseMaxPower = options?.maxPower ?? 2000.0;
    const baseKickbackMultiplier = options?.kickbackMultiplier ?? 1.0;

    this.damageRateProp = new DynamicProperty(baseDamage);
    this.maxDamageRateProp = new DynamicProperty(baseMaxDamage);
    this.thicknessProp = new DynamicProperty(baseThickness);
    this.maxPowerProp = new DynamicProperty(baseMaxPower);
    this.kickbackMultiplierProp = new DynamicProperty(baseKickbackMultiplier);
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

  public get kickbackMultiplier(): number {
    return this.kickbackMultiplierProp.literalValue;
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

  public getKickbackMultiplier(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.kickbackMultiplierProp.get(registry));
  }

  public setKickbackMultiplier(val: number, registry?: ObjectPropertiesRegistry): void {
    this.kickbackMultiplierProp.set(Math.max(0, val), registry);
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
   * Computes the horizontal laser ray on the character's current elevation plane,
   * projecting the cursor screen Y onto that plane and ignoring walls at or below startZ.
   */
  public calculateLaserRay(
    character: Character,
    targetScreenX: number,
    targetScreenY: number,
    arena: Arena,
    hoverScale?: number,
    explicitDir?: { x: number; y: number } | null
  ): LaserHitResult {
    const startZ = character.position.z;
    const startX = character.position.x;
    const startY = character.position.y;

    let dirX = 1;
    let dirY = 0;

    if (explicitDir && Math.hypot(explicitDir.x, explicitDir.y) > 1e-6) {
      const dirLen = Math.hypot(explicitDir.x, explicitDir.y);
      dirX = explicitDir.x / dirLen;
      dirY = explicitDir.y / dirLen;
    } else {
      const scale = hoverScale !== undefined ? hoverScale : (arena.visualAltitudeScale ?? 0.5);
      const targetX = targetScreenX;
      const targetY = targetScreenY + startZ * scale;

      const dx = targetX - startX;
      const dy = targetY - startY;
      const dist2D = Math.hypot(dx, dy);

      if (dist2D >= 0.05) {
        dirX = dx / dist2D;
        dirY = dy / dist2D;
      } else {
        const angle = character.facingAngle ?? 0;
        dirX = Math.cos(angle);
        dirY = Math.sin(angle);
      }
    }

    // Raycast against arena walls strictly taller than the character's current elevation plane
    const maxLaserRange = 150.0;
    let closestWallDist = maxLaserRange;
    let hitWall: Wall | null = null;
    let isBlocked = false;

    for (const wall of arena.walls) {
      if (startZ >= wall.wallHeight - 0.02) continue;
      const enterInfo = ElevationRaycaster.getRayWallEnterDistance(startX, startY, dirX, dirY, wall);
      if (enterInfo && enterInfo.enterDist > 0.05 && enterInfo.enterDist < closestWallDist) {
        closestWallDist = enterInfo.enterDist;
        hitWall = wall;
        isBlocked = true;
      }
    }

    const endX = startX + dirX * closestWallDist;
    const endY = startY + dirY * closestWallDist;
    const endZ = startZ;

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
      if (ent === exclude || ent.isHeld || (ent as any).isDying) continue;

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
   * Computes front-to-back beam cross-section occlusion so closer entities subtract
   * their blocked portion of the laser's width from entities behind them.
   * Returned fractions sum to at most 1.0 (exact Newton's 3rd law recoil conservation).
   */
  public static computeBeamRecoilHits(
    start: { x: number; y: number; z: number },
    beamDirX: number,
    beamDirY: number,
    thickness: number,
    hitEntities: GameObject[]
  ): LaserRecoilHit[] {
    const safeThickness = Math.max(0.05, thickness);
    const halfW = safeThickness * 0.5;
    const perpX = -beamDirY;
    const perpY = beamDirX;

    const spans: Array<{
      entity: GameObject;
      enterDist: number;
      along: number;
      lo: number;
      hi: number;
    }> = [];

    for (const ent of hitEntities) {
      if (!ent.hasCollider || ent.isHeld || (ent as any).isDying) continue;

      const entRadius = ent.colliderRadius > 0 ? ent.colliderRadius : (ent.colliderModule?.radius ?? 0.35);
      const pDx = ent.position.x - start.x;
      const pDy = ent.position.y - start.y;
      const pDz = (ent.position.z ?? 0) - start.z;

      const along = pDx * beamDirX + pDy * beamDirY;
      const clampedDz = Math.max(-halfW, Math.min(halfW, pDz));
      const deltaZ = pDz - clampedDz;
      const rHSq = entRadius * entRadius - deltaZ * deltaZ;
      if (rHSq <= 1e-8) continue;

      const rH = Math.sqrt(rHSq);
      if (along + rH <= 1e-4) continue;

      const perp = pDx * perpX + pDy * perpY;
      const lo = perp - rH;
      const hi = perp + rH;
      if (hi <= -halfW || lo >= halfW) continue;

      spans.push({
        entity: ent,
        enterDist: along - rH,
        along,
        lo,
        hi,
      });
    }

    spans.sort((a, b) => {
      if (Math.abs(a.enterDist - b.enterDist) > 1e-6) return a.enterDist - b.enterDist;
      if (Math.abs(a.along - b.along) > 1e-6) return a.along - b.along;
      return (a.entity.id || "").localeCompare(b.entity.id || "");
    });

    let remainingIntervals: Array<[number, number]> = [[-halfW, halfW]];
    const results: LaserRecoilHit[] = [];

    for (const span of spans) {
      if (remainingIntervals.length === 0) break;

      let capturedWidth = 0;
      const nextIntervals: Array<[number, number]> = [];

      for (const [intLo, intHi] of remainingIntervals) {
        if (span.hi <= intLo || span.lo >= intHi) {
          nextIntervals.push([intLo, intHi]);
          continue;
        }

        const ovLo = Math.max(intLo, span.lo);
        const ovHi = Math.min(intHi, span.hi);
        if (ovHi > ovLo) {
          capturedWidth += ovHi - ovLo;
        }

        if (ovLo - intLo > 1e-6) {
          nextIntervals.push([intLo, ovLo]);
        }
        if (intHi - ovHi > 1e-6) {
          nextIntervals.push([ovHi, intHi]);
        }
      }

      remainingIntervals = nextIntervals;
      const absorbedFraction = Math.max(0, Math.min(1, capturedWidth / safeThickness));
      if (absorbedFraction > 1e-6) {
        results.push({
          entity: span.entity,
          enterDist: span.enterDist,
          along: span.along,
          absorbedFraction,
        });
      }
    }

    return results;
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
    hoverScale?: number,
    powerFraction = 1.0
  ): void {
    if (!this.enabled || dt <= 0) {
      this.isAiming = false;
      this.isFiring = false;
      this.throttle = 1.0;
      this.actualPowerWatts = 0;
      this.actualDamageRate = 0;
      this.lastKickbackForce = 0;
      this.currentEndpoint = null;
      this.startPoint = null;
      this.hitWall = null;
      this.hitEntities = [];
      return;
    }

    const scale = hoverScale !== undefined ? hoverScale : (arena.visualAltitudeScale ?? 0.5);
    const targetScreenX = targetPos ? targetPos.x : character.position.x + Math.cos(character.facingAngle) * 5;
    const targetScreenY = targetPos
      ? targetPos.y
      : (character.position.y - (character.position.z ?? 0) * scale) + Math.sin(character.facingAngle) * 5;

    this.isAiming = isAimingInput;
    this.isFiring = isAimingInput && isFiringInput;

    if (!this.isAiming && !this.isFiring) {
      this.throttle = 1.0;
      this.actualPowerWatts = 0;
      this.actualDamageRate = 0;
      this.lastKickbackForce = 0;
      this.currentEndpoint = null;
      this.startPoint = null;
      this.hitWall = null;
      this.hitEntities = [];
      return;
    }

    // Orient character towards laser direction (or projected cursor target) on character's elevation plane
    const explicitDir = character.laserAimDir && Math.hypot(character.laserAimDir.x, character.laserAimDir.y) > 1e-6
      ? character.laserAimDir
      : null;
    let rayResult: LaserHitResult;
    if (explicitDir) {
      const dirLen = Math.hypot(explicitDir.x, explicitDir.y);
      const dirX = explicitDir.x / dirLen;
      const dirY = explicitDir.y / dirLen;
      character.facingAngle = Math.atan2(dirY, dirX);
      rayResult = this.calculateLaserRay(character, targetScreenX, targetScreenY, arena, hoverScale, { x: dirX, y: dirY });
      character.laserAimTarget = {
        x: character.position.x + dirX * 5.0,
        y: (character.position.y - (character.position.z ?? 0) * scale) + dirY * 5.0,
      };
    } else {
      const aimDx = targetScreenX - character.position.x;
      const aimDy = (targetScreenY + character.position.z * scale) - character.position.y;
      if (Math.hypot(aimDx, aimDy) > 0.05) {
        character.facingAngle = Math.atan2(aimDy, aimDx);
      }
      rayResult = this.calculateLaserRay(character, targetScreenX, targetScreenY, arena, hoverScale);
    }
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

      if (this.consumesEnergy) {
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
          this.lastKickbackForce = 0;
          this.isFiring = false;
          character.isLaserFiring = false;
          this.hitEntities = [];
          return;
        }
      } else {
        grantedWatts = demandedWatts;
        this.actualPowerWatts = 0;
      }

      const powerRatio = demandedWatts > 0 ? Math.min(1.0, grantedWatts / demandedWatts) : 1.0;
      const effectiveDamageRate = this.getDamageRate(registry) * throttle * powerRatio;
      this.actualDamageRate = effectiveDamageRate;

      // Apply continuous kickback force opposite the beam direction, proportional to energy spent
      const segDx = this.currentEndpoint.x - this.startPoint.x;
      const segDy = this.currentEndpoint.y - this.startPoint.y;
      const segLen = Math.hypot(segDx, segDy);
      let beamDirX = Math.cos(character.facingAngle ?? 0);
      let beamDirY = Math.sin(character.facingAngle ?? 0);
      if (segLen > 1e-6) {
        beamDirX = segDx / segLen;
        beamDirY = segDy / segLen;
      }

      const kickbackMult = this.getKickbackMultiplier(registry);
      const kickbackForce = grantedWatts * LaserModule.KICKBACK_FORCE_PER_WATT * kickbackMult;
      this.lastKickbackForce = kickbackForce;

      if (
        kickbackForce > 0.0001 &&
        !character.isImmovable &&
        !character.isHeld &&
        character.hasRigidbody &&
        character.hasMass
      ) {
        const charMass = Math.max(0.2, character.mass);
        const dv = (kickbackForce * dt) / charMass;
        character.velocity.x -= beamDirX * dv;
        character.velocity.y -= beamDirY * dv;
        if (typeof (character as any).wakeUp === "function") {
          (character as any).wakeUp();
        }
      }

      // 2. Query intersecting entities along the beam up to the endpoint
      const list = candidateEntities ?? arena.entities ?? [];
      this.hitEntities = this.findIntersectingEntities(this.startPoint, this.currentEndpoint, thickness, list, character);

      const shooterId = getCanonicalEntityId(character);

      // 2b. Apply forward recoil to hit entities, front-to-back with beam width subtraction
      if (kickbackForce > 0.0001 && this.hitEntities.length > 0) {
        const recoilHits = LaserModule.computeBeamRecoilHits(
          this.startPoint,
          beamDirX,
          beamDirY,
          thickness,
          this.hitEntities
        );
        for (const hit of recoilHits) {
          const ent = hit.entity;
          if (ent.isImmovable || ent.isHeld || !ent.hasRigidbody || !ent.hasMass) continue;
          const targetForce = kickbackForce * hit.absorbedFraction;
          const targetMass = Math.max(0.2, ent.mass);
          const targetDv = (targetForce * dt) / targetMass;
          ent.velocity.x += beamDirX * targetDv;
          ent.velocity.y += beamDirY * targetDv;
          if (typeof (ent as any).wakeUp === "function") {
            (ent as any).wakeUp();
          }
          recordHostileImpulse(ent, shooterId);
        }
      }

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
              attackerId: targetChar === character ? null : shooterId,
            });
          }
        }
      }
    } else {
      // Aiming only: previewing line, not firing
      this.throttle = 1.0;
      this.actualPowerWatts = 0;
      this.actualDamageRate = 0;
      this.lastKickbackForce = 0;
      this.hitEntities = [];
    }
  }
}
