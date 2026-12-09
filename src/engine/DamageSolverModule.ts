import { DynamicProperty } from "./properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "./properties/DynamicProperty.js";
import type { GameObject } from "./GameObject.js";
import type { HealthModule } from "../character/HealthModule.js";
import { recordHostileImpulse, resolveImpactAttackerId } from "./KillAttribution.js";

export interface ImpactEvent {
  /**
   * Absorbed deceleration shock (u/sÂ²).
   * Already factors in bounciness cushioning: shockAcceleration * (1 - bounce).
   */
  absorbedShock: number;
  /** Normal velocity or relative speed (u/s) */
  impactSpeed: number;
  /** The entity or obstacle collided with, or null for walls/boundaries */
  otherEntity: GameObject | null;
  /** Contact normal x */
  normalX: number;
  /** Contact normal y */
  normalY: number;
  /** Optional override to bypass the 60ms collision cooldown (used for direct melee strikes) */
  bypassCooldown?: boolean;
  /** Impact origin category for fine-grained damage tuning ("wall" | "entity" | "melee" | "telepunch") */
  source?: "wall" | "entity" | "melee" | "telepunch";
}

export interface DamageSolverModuleOptions {
  impactSusceptibility?: number;
  wallImpactMultiplier?: number;
  meleeMultiplier?: number;
  piercingMultiplier?: number;
  /** Flat HP threshold absorbed/subtracted before health damage occurs */
  damageThresholdHp?: number;
  /** Backwards compatibility alias for damageThresholdHp */
  minShockThreshold?: number;
  /**
   * Sensitivity factor (0.0 to 1.0) for how much self-directed closing speed causes self-damage.
   * 0.0 = Arcade mode: voluntary velocity does not cause self-damage against walls or stationary objects.
   * 1.0 = Full realism: self-velocity deals full shock recoil to self.
   */
  selfImpactWeight?: number;
  /**
   * Outgoing threat factor (0.0 to 1.0) for how much voluntary closing speed inflicts impact damage on OTHER entities.
   * 0.0 = Harmless bump (normal walking). 1.0 = Full ramming attack (e.g. Speed Ball crashing into targets without self-damage).
   */
  ramImpactWeight?: number;
  enabled?: boolean;
}

/**
 * DamageSolverModule
 *
 * Serves as the defensive articulation / armor layer for any entity with a HealthModule.
 * Receives physical impact shock events, converts absorbed shock to base HP damage via the
 * world collision damage scale and entity impact susceptibility %, and subtracts the
 * flat damageThresholdHp (armor/tolerance buffer) before taking damage, clamped at 0.
 * Also calculates piercing damage from ballistic bullet projectiles via piercingMultiplier.
 */
export class DamageSolverModule {
  public id = "damageSolver";
  public name = "Damage Solver & Armor";
  public enabled = true;

  /**
   * Multiplier / susceptibility percentage for blunt physical impacts.
   * 1.0 = 100% normal damage, 0.0 = completely immune, 0.5 = 50% armored resistance.
   */
  public impactSusceptibilityProp: DynamicProperty;

  /**
   * Additional multiplier for blunt impacts against walls & arena boundaries (otherEntity === null).
   * 1.0 = normal wall damage, 0.0 = immune to wall impacts, 0.5 = half wall damage.
   */
  public wallImpactMultiplierProp: DynamicProperty;

  /**
   * Additional multiplier for direct melee punch impacts (source === "melee").
   * 1.0 = normal punch damage, 2.0 = double punch damage, 0.5 = half punch damage.
   */
  public meleeMultiplierProp: DynamicProperty;

  /**
   * Multiplier for piercing damage (ballistic bullets, projectiles).
   * 1.0 = 100% normal damage, 0.0 = immune, 0.5 = 50% armored resistance, 1.5 = 150% vulnerability.
   */
  public piercingMultiplierProp: DynamicProperty;

  /**
   * Flat amount of HP subtracted from the incoming scaled impact damage before health is lost.
   * Clamps the final HP deduction at 0 (e.g., a threshold of 5.0 HP absorbs the first 5 HP of any impact).
   */
  public damageThresholdHpProp: DynamicProperty;

  /**
   * Multiplier [0.0, 1.0] for voluntary locomotion self-damage (walking/rolling into walls or entities).
   * 0.0 = arcade self-damage immunity.
   * 1.0 = full Newtonian self-damage recoil.
   * Note: Active threats (airborne projectiles, bodies under knockback) always use 1.0.
   */
  public selfImpactWeightProp: DynamicProperty;

  /**
   * Multiplier [0.0, 1.0] for outgoing ramming threat inflicted on OTHER entities during voluntary locomotion.
   * 0.0 = harmless voluntary bump (default for walking creatures).
   * 1.0 = full ramming attack damage dealt to targets on collision (independent of selfImpactWeight).
   */
  public ramImpactWeightProp: DynamicProperty;

  /** Cooldown timer to prevent multi-substep collision spam in a single frame */
  private lastImpactTime: number = 0;
  private readonly impactCooldownMs: number = 60; // 60ms ~ 3-4 frames

  constructor(options?: DamageSolverModuleOptions) {
    this.impactSusceptibilityProp = new DynamicProperty(options?.impactSusceptibility ?? 1.0);
    this.wallImpactMultiplierProp = new DynamicProperty(options?.wallImpactMultiplier ?? 1.0);
    this.meleeMultiplierProp = new DynamicProperty(options?.meleeMultiplier ?? 1.0);
    this.piercingMultiplierProp = new DynamicProperty(options?.piercingMultiplier ?? 1.0);
    const initialThresh = options?.damageThresholdHp ?? options?.minShockThreshold ?? 5.0;
    this.damageThresholdHpProp = new DynamicProperty(initialThresh);
    this.selfImpactWeightProp = new DynamicProperty(options?.selfImpactWeight ?? 0.0);
    this.ramImpactWeightProp = new DynamicProperty(options?.ramImpactWeight ?? 0.0);
    if (options?.enabled !== undefined) this.enabled = options.enabled;
  }

  /** Clears recent-impact cooldown (called on respawn / prefab switch). */
  public resetCooldown(): void {
    this.lastImpactTime = 0;
  }

  public get minShockThresholdProp(): DynamicProperty {
    return this.damageThresholdHpProp;
  }

  public getImpactSusceptibility(registry?: ObjectPropertiesRegistry): number {
    return this.impactSusceptibilityProp.get(registry);
  }

  public getWallImpactMultiplier(registry?: ObjectPropertiesRegistry): number {
    return this.wallImpactMultiplierProp.get(registry);
  }

  public getMeleeMultiplier(registry?: ObjectPropertiesRegistry): number {
    return this.meleeMultiplierProp.get(registry);
  }

  public getPiercingMultiplier(registry?: ObjectPropertiesRegistry): number {
    return this.piercingMultiplierProp.get(registry);
  }

  public getDamageThresholdHp(registry?: ObjectPropertiesRegistry): number {
    return this.damageThresholdHpProp.get(registry);
  }

  public getSelfImpactWeight(registry?: ObjectPropertiesRegistry): number {
    return this.selfImpactWeightProp.get(registry);
  }

  public getRamImpactWeight(registry?: ObjectPropertiesRegistry): number {
    return this.ramImpactWeightProp.get(registry);
  }

  /** Backwards compatibility alias for getDamageThresholdHp */
  public getMinShockThreshold(registry?: ObjectPropertiesRegistry): number {
    return this.getDamageThresholdHp(registry);
  }

  /**
   * Evaluates an incoming physical impact shock event against thresholds
   * and deducts damage from the entity's HealthModule.
   *
   * Formula:
   *   baseDamage = absorbedShock * worldCollisionDamageScale * susceptibility
   *   finalDamage = max(0, baseDamage - damageThresholdHp)
   */
  public handleImpact(
    event: ImpactEvent,
    entity: GameObject,
    healthModule: HealthModule,
    worldCollisionDamageScale: number
  ): number {
    if (!this.enabled || !healthModule || !healthModule.enabled) return 0;

    const now = performance.now();
    if (!event.bypassCooldown && now - this.lastImpactTime < this.impactCooldownMs) {
      return 0;
    }

    const registry = entity.properties;
    const isWallImpact = event.source === "wall" || event.otherEntity === null;
    const isMeleeImpact = event.source === "melee";

    let effectiveMultiplier: number;
    if (isMeleeImpact) {
      // Melee multiplier acts independently of impactSusceptibility (just like piercingMultiplier)
      effectiveMultiplier = Math.max(0, this.getMeleeMultiplier(registry));
    } else {
      const susceptibility = this.getImpactSusceptibility(registry);
      if (susceptibility <= 0) return 0;
      const wallMult = isWallImpact ? Math.max(0, this.getWallImpactMultiplier(registry)) : 1.0;
      effectiveMultiplier = susceptibility * wallMult;
    }
    if (effectiveMultiplier <= 0) return 0;

    // 1. Convert physical shock directly into base raw HP damage
    const baseDamage = event.absorbedShock * worldCollisionDamageScale * effectiveMultiplier;
    if (baseDamage <= 0.0001) return 0;

    // 2. Subtract flat HP threshold buffer (clamped at 0)
    const thresholdHp = this.getDamageThresholdHp(registry);
    const finalDamage = Math.max(0, baseDamage - thresholdHp);

    if (finalDamage > 0.001) {
      this.lastImpactTime = now;
      const attackerId = resolveImpactAttackerId(entity, event.otherEntity, now);
      if (attackerId) {
        recordHostileImpulse(entity, attackerId, now);
      }
      healthModule.takeDamage(finalDamage, registry, {
        id: "collision_damage",
        name: "💢",
        type: "instant",
        amount: finalDamage,
        color: "#f87171",
        isHeal: false,
        attackerId,
      });
      return finalDamage;
    }

    return 0;
  }

  /**
   * Evaluates incoming piercing damage against the piercing multiplier and applies it to the HealthModule.
   *
   * Formula:
   *   finalDamage = rawDamage * piercingMultiplier
   */
  public handlePiercingDamage(
    rawDamage: number,
    entity: GameObject,
    healthModule: HealthModule,
    attackerId?: string | null
  ): number {
    if (!this.enabled || !healthModule || !healthModule.enabled || rawDamage <= 0) return 0;

    const registry = entity.properties;
    const multiplier = Math.max(0, this.getPiercingMultiplier(registry));
    const finalDamage = rawDamage * multiplier;

    if (finalDamage > 0.001) {
      healthModule.takeDamage(finalDamage, registry, {
        id: "piercing_damage",
        name: "📌",
        type: "instant",
        amount: finalDamage,
        color: "#f59e0b",
        isHeal: false,
        attackerId,
      });
      return finalDamage;
    }

    return 0;
  }
}
