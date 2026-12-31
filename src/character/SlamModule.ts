import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import type { Character } from "./Character.js";
import type { Arena } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import { getCanonicalEntityId, recordHostileImpulse } from "../engine/KillAttribution.js";

export interface SlamModuleOptions {
  enabled?: boolean;
  /** Maximum active ground-punch force (Newtons) contributed by the character's strength/energy */
  maxForce?: number;
  /** Maximum burst power budget (Watts / Joules cap) for the ground-punch component */
  maxPower?: number;
  /** Multiplier converting downward impact momentum (mass * |v_z|) into slam impulse */
  momentumScale?: number;
  /** Minimum shockwave circle radius (meters) */
  baseRadius?: number;
  /** Maximum shockwave circle radius (meters) when scaled by impact strength */
  maxRadius?: number;
  /** Multiplier controlling how rapidly radius grows with total slam impulse */
  radiusScale?: number;
  /** Outward radial knockback impulse multiplier */
  outwardKnockbackScale?: number;
  /** Upward vertical launch impulse multiplier */
  upwardLaunchScale?: number;
  /** Damage shock multiplier relative to total slam impulse */
  damageMultiplier?: number;
  /** Minimum height above surface (meters) required to arm slam while falling */
  minTriggerHeight?: number;
  /** Maximum elevation delta (meters) from landing surface for targets to be hit by the ground shockwave */
  groundHeightTolerance?: number;
  /** Cooldown between slams (seconds) */
  cooldownSec?: number;
  /** Whether Ground Slam's punch component consumes energy from EnergyPool */
  consumesEnergy?: boolean;
  /** Whether partial energy bursts are allowed when stamina/energy is below 100% of demanded punch work */
  allowPartialPower?: boolean;
}

export interface SlamHitResult {
  hitTargets: GameObject[];
  originX: number;
  originY: number;
  originZ: number;
  effectiveRadius: number;
  totalForce: number;
  punchForce: number;
  momentumForce: number;
  impactSpeed: number;
  energySpentJoules: number;
}

/**
 * SlamModule
 *
 * Ground-slam shockwave attack triggered by holding the Slam input while falling
 * and carrying it into touchdown.
 * - Combines downward impact momentum (mass * |v_z|) with an energy-backed ground punch.
 * - Shockwave radius, damage, outward knockback, and upward pop scale with total impact strength
 *   and taper smoothly with radial distance from the landing epicenter.
 * - Ground-level shockwave hits targets near the landing elevation and passes through walls.
 */
export class SlamModule {
  public id = "slam_attack";
  public name = "Ground Slam";
  public enabled = true;

  public maxForceProp: DynamicProperty;
  public maxPowerProp: DynamicProperty;
  public momentumScaleProp: DynamicProperty;
  public baseRadiusProp: DynamicProperty;
  public maxRadiusProp: DynamicProperty;
  public radiusScaleProp: DynamicProperty;
  public outwardKnockbackScaleProp: DynamicProperty;
  public upwardLaunchScaleProp: DynamicProperty;
  public damageMultiplierProp: DynamicProperty;
  public minTriggerHeightProp: DynamicProperty;
  public groundHeightToleranceProp: DynamicProperty;
  public cooldownSecProp: DynamicProperty;

  public consumesEnergy: boolean = true;
  public allowPartialPower: boolean = true;

  /** Timestamp of last slam execution (performance.now ms) */
  public lastSlamTime: number = 0;

  /** Visual indicator state for rendering the radial slam circle */
  public lastVisualSlamTime: number = 0;
  public lastVisualSlamPos: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  public lastVisualSlamRadius: number = 2.5;
  public lastVisualSlamIntensity: number = 1.0;

  constructor(options?: SlamModuleOptions) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;

    this.maxForceProp = new DynamicProperty(options?.maxForce ?? 125.0);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 750.0);
    this.momentumScaleProp = new DynamicProperty(options?.momentumScale ?? 0.28);
    this.baseRadiusProp = new DynamicProperty(options?.baseRadius ?? 1.2);
    this.maxRadiusProp = new DynamicProperty(options?.maxRadius ?? 4.5);
    this.radiusScaleProp = new DynamicProperty(options?.radiusScale ?? 0.85);
    this.outwardKnockbackScaleProp = new DynamicProperty(options?.outwardKnockbackScale ?? 0.85);
    this.upwardLaunchScaleProp = new DynamicProperty(options?.upwardLaunchScale ?? 0.38);
    this.damageMultiplierProp = new DynamicProperty(options?.damageMultiplier ?? 1.0);
    this.minTriggerHeightProp = new DynamicProperty(options?.minTriggerHeight ?? 0.18);
    this.groundHeightToleranceProp = new DynamicProperty(options?.groundHeightTolerance ?? 0.9);
    this.cooldownSecProp = new DynamicProperty(options?.cooldownSec ?? 0.45);
  }

  public registerProperties(registry?: ObjectPropertiesRegistry): void {
    if (!registry) return;
    registry.set("slamMaxForce", this.maxForceProp.literalValue);
    registry.set("slamMaxPower", this.maxPowerProp.literalValue);
    registry.set("slamMomentumScale", this.momentumScaleProp.literalValue);
    registry.set("slamBaseRadius", this.baseRadiusProp.literalValue);
    registry.set("slamMaxRadius", this.maxRadiusProp.literalValue);
    registry.set("slamRadiusScale", this.radiusScaleProp.literalValue);
    registry.set("slamOutwardKnockbackScale", this.outwardKnockbackScaleProp.literalValue);
    registry.set("slamUpwardLaunchScale", this.upwardLaunchScaleProp.literalValue);
    registry.set("slamDamageMultiplier", this.damageMultiplierProp.literalValue);
    registry.set("slamMinTriggerHeight", this.minTriggerHeightProp.literalValue);
    registry.set("slamGroundHeightTolerance", this.groundHeightToleranceProp.literalValue);
    registry.set("slamCooldownSec", this.cooldownSecProp.literalValue);
  }

  public toConfig(registry?: ObjectPropertiesRegistry): SlamModuleOptions {
    return {
      enabled: this.enabled,
      maxForce: this.maxForceProp.get(registry),
      maxPower: this.maxPowerProp.get(registry),
      momentumScale: this.momentumScaleProp.get(registry),
      baseRadius: this.baseRadiusProp.get(registry),
      maxRadius: this.maxRadiusProp.get(registry),
      radiusScale: this.radiusScaleProp.get(registry),
      outwardKnockbackScale: this.outwardKnockbackScaleProp.get(registry),
      upwardLaunchScale: this.upwardLaunchScaleProp.get(registry),
      damageMultiplier: this.damageMultiplierProp.get(registry),
      minTriggerHeight: this.minTriggerHeightProp.get(registry),
      groundHeightTolerance: this.groundHeightToleranceProp.get(registry),
      cooldownSec: this.cooldownSecProp.get(registry),
      consumesEnergy: this.consumesEnergy,
      allowPartialPower: this.allowPartialPower,
    };
  }

  public getMaxForce(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.maxForceProp.get(registry));
  }

  public getMaxPower(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.maxPowerProp.get(registry));
  }

  public getMomentumScale(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.momentumScaleProp.get(registry));
  }

  public getBaseRadius(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.25, this.baseRadiusProp.get(registry));
  }

  public getMaxRadius(registry?: ObjectPropertiesRegistry): number {
    return Math.max(this.getBaseRadius(registry), this.maxRadiusProp.get(registry));
  }

  public getRadiusScale(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.radiusScaleProp.get(registry));
  }

  public getOutwardKnockbackScale(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.outwardKnockbackScaleProp.get(registry));
  }

  public getUpwardLaunchScale(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.upwardLaunchScaleProp.get(registry));
  }

  public getDamageMultiplier(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.damageMultiplierProp.get(registry));
  }

  public getMinTriggerHeight(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.02, this.minTriggerHeightProp.get(registry));
  }

  public getGroundHeightTolerance(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.1, this.groundHeightToleranceProp.get(registry));
  }

  public getCooldownSec(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.05, this.cooldownSecProp.get(registry));
  }

  public canSlamNow(now: number, registry?: ObjectPropertiesRegistry): boolean {
    const cooldownMs = this.getCooldownSec(registry) * 1000.0;
    return (now - this.lastSlamTime) >= cooldownMs;
  }

  public computeDemandedJoules(registry?: ObjectPropertiesRegistry): number {
    const maxForce = this.getMaxForce(registry);
    const maxPower = this.getMaxPower(registry);
    const muscleEff = registry?.get("muscleEfficiency") ?? 0.25;
    const referenceStroke = 1.4;
    const mechanicalWorkJoules = maxForce * referenceStroke;
    const rawDemandedJoules = mechanicalWorkJoules / Math.max(0.01, muscleEff);
    return Math.min(rawDemandedJoules, Math.max(0, maxPower));
  }

  public canAffordEnergy(attacker: Character): boolean {
    if (!this.consumesEnergy) return true;
    const pool = attacker.energyPool;
    if (!pool || !pool.enabled || pool.infiniteEnergy) return true;
    const demandedJoules = this.computeDemandedJoules(attacker.properties);
    if (demandedJoules <= 0.01) return true;
    if (pool.isExhausted) return false;
    const curEnergy = pool.getCurrentEnergy(attacker.properties);
    const curStamina = pool.getCurrentStamina(attacker.properties);
    if (curEnergy <= 0.01 || curStamina <= 0.01) return false;
    if (!this.allowPartialPower && (curEnergy < demandedJoules - 0.001 || curStamina < demandedJoules - 0.001)) {
      return false;
    }
    return true;
  }

  /**
   * Executes a radial ground-slam shockwave at the attacker's landing point.
   */
  public executeSlam(
    attacker: Character,
    impactSpeed: number,
    potentialTargets: GameObject[],
    _arena: Arena,
    now: number = performance.now()
  ): SlamHitResult | null {
    if (!this.enabled) return null;
    const registry = attacker.properties;
    if (!this.canSlamNow(now, registry)) return null;

    const contactDt = 0.05; // Matches MeleeModule stroke contact duration
    const clampedImpactSpeed = Math.max(0, impactSpeed);
    const attackerMass = Math.max(0.2, attacker.mass);

    // 1. Downward impact momentum contribution (p = m * |v_z|)
    const momentumScale = this.getMomentumScale(registry);
    const impactMomentum = attackerMass * clampedImpactSpeed;
    const momentumImpulse = impactMomentum * momentumScale;
    const momentumForce = momentumImpulse / contactDt;

    // 2. Energy-backed ground punch contribution
    const maxForce = this.getMaxForce(registry);
    const referenceStroke = 1.4;
    const mechanicalWorkJoules = maxForce * referenceStroke;
    const demandedJoules = this.computeDemandedJoules(registry);

    const powerCapRatio = Math.min(1.0, demandedJoules / Math.max(1.0, mechanicalWorkJoules));
    let punchForce = demandedJoules > 0.01 ? maxForce * powerCapRatio : 0;
    let energySpentJoules = 0;

    const pool = attacker.energyPool;
    if (this.consumesEnergy && pool && pool.enabled && demandedJoules > 0.01) {
      if (pool.isExhausted) {
        pool.notifyInsufficientEnergy({
          abilityId: "slam",
          demandedAmount: demandedJoules,
          isBurst: true,
          registry,
        });
        return null;
      } else {
        const burstRes = pool.requestInstantBurst({
          abilityId: "slam",
          demandedJoules,
          allowPartialPower: this.allowPartialPower,
          registry,
        });
        if (!burstRes.granted || burstRes.fraction <= 0.001) {
          return null;
        } else {
          punchForce = maxForce * burstRes.fraction * powerCapRatio;
          energySpentJoules = burstRes.grantedJoules;
        }
      }
    }

    const punchImpulse = punchForce * contactDt;
    const totalImpulse = punchImpulse + momentumImpulse;
    const totalForce = punchForce + momentumForce;

    // If neither punch nor fall momentum produced meaningful impact, abort cleanly
    if (totalImpulse <= 0.05) {
      return null;
    }

    // 3. Impact-scaled radial shockwave radius (area scales roughly linearly with impulse)
    const baseRadius = this.getBaseRadius(registry);
    const maxRadius = this.getMaxRadius(registry);
    const radiusScale = this.getRadiusScale(registry);
    const charColliderOffset = Math.max(0, (attacker.colliderRadius || 0.35) - 0.35);
    const rawRadius = baseRadius + charColliderOffset + radiusScale * Math.sqrt(totalImpulse) * 0.45;
    const effectiveRadius = Math.max(baseRadius, Math.min(maxRadius, rawRadius));

    const originX = attacker.position.x;
    const originY = attacker.position.y;
    const originZ = attacker.position.z;

    this.lastSlamTime = now;
    this.lastVisualSlamTime = now;
    this.lastVisualSlamPos = { x: originX, y: originY, z: originZ };
    this.lastVisualSlamRadius = effectiveRadius;
    this.lastVisualSlamIntensity = Math.max(0.35, Math.min(1.6, totalImpulse / 14.0));

    // 4. Ground-level radial target discovery (passes through walls, checks elevation proximity)
    const groundTolZ = this.getGroundHeightTolerance(registry);
    const outwardScale = this.getOutwardKnockbackScale(registry);
    const upwardScale = this.getUpwardLaunchScale(registry);
    const damageMult = this.getDamageMultiplier(registry);
    const attackerId = getCanonicalEntityId(attacker);

    const hitTargets: GameObject[] = [];

    for (const target of potentialTargets) {
      if (!target || target === attacker) continue;
      if ((target as any).isDead || (target as any).isDying) continue;
      if (attacker.heldObject === target) continue;
      if (target.isHeld && target.heldBy === attacker) continue;

      // Ground-level shockwave elevation gate: targets jumping high or perched on higher walls avoid it
      const targetZ = target.position.z ?? 0;
      if (Math.abs(targetZ - originZ) > groundTolZ) continue;

      const targetRadius = target.colliderRadius > 0 ? target.colliderRadius : 0.3;
      const dx = target.position.x - originX;
      const dy = target.position.y - originY;
      const dist2D = Math.hypot(dx, dy);
      const edgeDist = Math.max(0, dist2D - targetRadius);

      if (edgeDist > effectiveRadius) continue;

      hitTargets.push(target);

      // Smooth radial falloff: 1.0 at center -> ~0.18 at outer perimeter
      const normalizedDist = Math.max(0, Math.min(1, edgeDist / Math.max(0.05, effectiveRadius)));
      const proximity = Math.max(0.18, Math.pow(1.0 - normalizedDist, 1.15));

      // Outward radial direction (fallback to attacker facing if perfectly overlapping)
      let uX = Math.cos(attacker.facingAngle ?? 0);
      let uY = Math.sin(attacker.facingAngle ?? 0);
      if (dist2D > 0.001) {
        uX = dx / dist2D;
        uY = dy / dist2D;
      }

      const targetMass = Math.max(0.2, target.mass);

      // Break holds/grapples if slamming a character carrying or grappling the attacker
      if (attacker.heldBy === target || (target as any).heldObject === attacker) {
        (target as Character).unhold?.();
        attacker.isHeld = false;
        attacker.heldBy = null;
        attacker.wakeUp();
      }
      if ((target as any).grappledTarget === attacker || (attacker as any).grappledBy === target) {
        if (typeof (target as any).releaseGrapple === "function") (target as any).releaseGrapple();
        if (typeof (attacker as any).releaseGrapple === "function") (attacker as any).releaseGrapple();
      }

      // Outward horizontal knockback
      const outwardImpulse = totalImpulse * outwardScale * proximity;
      const outwardDv = Math.min(26.0, outwardImpulse / targetMass);
      target.velocity.x = (target.velocity.x ?? 0) + uX * outwardDv;
      target.velocity.y = (target.velocity.y ?? 0) + uY * outwardDv;

      // Upward vertical pop
      const upwardImpulse = totalImpulse * upwardScale * proximity;
      const upwardDv = Math.min(11.0, upwardImpulse / targetMass);
      if (upwardDv > 0.15) {
        target.verticalVelocity = Math.max(0, target.verticalVelocity ?? 0) + upwardDv;
        target.standingWall = null;
      }

      if (typeof (target as any).wakeUp === "function") {
        (target as any).wakeUp();
      }

      target.lastCollisionTime = now;
      target.lastContactNormal = { x: -uX, y: -uY };
      recordHostileImpulse(target, attackerId, now);

      // Proximity-scaled trauma shock dispatched through DamageSolverModule (consistent with MeleeModule)
      const damageRefMass = target.isCharacter ? 1.2 : Math.min(1.5, targetMass);
      const traumaImpulse = totalImpulse * damageMult * proximity;
      const traumaDv = traumaImpulse / damageRefMass;
      const shock = traumaDv * 60;

      const damageDealt = target.dispatchImpact({
        absorbedShock: shock,
        impactSpeed: traumaDv,
        otherEntity: attacker,
        normalX: -uX,
        normalY: -uY,
        bypassCooldown: true,
        source: "melee",
      });

      if (damageDealt <= 0.001 && target.healthModule && target.healthModule.enabled) {
        if (!target.damageSolverModule || !target.damageSolverModule.enabled) {
          const fallbackDamage = Math.max(4.0, traumaDv * 2.0);
          target.healthModule.takeDamage(fallbackDamage, target.properties, {
            id: "collision_damage",
            name: "💢",
            type: "instant",
            amount: fallbackDamage,
            color: "#f87171",
            isHeal: false,
            attackerId,
          });
        }
      }

      target.applyKnockbackWindow(350);
    }

    return {
      hitTargets,
      originX,
      originY,
      originZ,
      effectiveRadius,
      totalForce,
      punchForce,
      momentumForce,
      impactSpeed: clampedImpactSpeed,
      energySpentJoules,
    };
  }
}
