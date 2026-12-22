import type { Character } from "./Character.js";
import type { DynamicProperty } from "../engine/properties/DynamicProperty.js";

export type GrowthCurveMode = "cbrt" | "cross_section" | "linear" | "custom";

export interface ScaledPropertyRule {
  /** Unique property key, e.g. "walk.maxWalkPower", "jump.jumpStrength", "health.maxHealth" */
  propertyKey: string;
  key?: string;
  /** Whether this property scaling rule is active */
  enabled: boolean;
  /** Preset curve rate: cbrt (M^(1/3) radius/stride), cross_section (M^(2/3) muscle area), linear (M^1 volume), or custom */
  curveMode: GrowthCurveMode;
  curve?: GrowthCurveMode;
  /** Multiplier on how strongly the scale delta from 1.0x applies (default 1.0) */
  rateMultiplier: number;
  /** Used when curveMode === "custom" */
  customExponent?: number;
}

export interface DiscoverableScalableProperty {
  key: string;
  label: string;
  category: string;
  moduleLabel?: string;
  unit: string;
  defaultCurve: GrowthCurveMode;
  getCurrentValue: (char: Character) => number;
  applyValue: (char: Character, val: number) => void;
}

export interface EnergyGrowthModuleOptions {
  enabled?: boolean;
  minScaleMultiplier?: number;
  maxScaleMultiplier?: number;
  startingScaleMultiplier?: number;
  scaleMass?: boolean;
  scaleCollider?: boolean;
  scaleSprite?: boolean;
  autoScaleReachWithCollider?: boolean;
  baseValues?: Record<string, number>;
  scaledProperties?: Array<Partial<ScaledPropertyRule> & { propertyKey?: string; key?: string }>;
}

export type EnergyGrowthConfig = EnergyGrowthModuleOptions;

/**
 * EnergyGrowthModule (Scale With Energy)
 * Scales character Mass (linear with volume multiplier M), Collider Radius (cbrt(M)),
 * and Sprite Radius (cbrt(M)) between minScaleMultiplier (at 0 energy) and
 * maxScaleMultiplier (at max energy), starting at startingScaleMultiplier (where M = 1.0
 * equals the 1.0x base stats configured on each module card).
 * Also connects to any property on any attached module and scales its 1.0x base value.
 */
export class EnergyGrowthModule {
  public id = "energyGrowth";
  public name = "Scale With Energy";
  public enabled: boolean = true;

  /** Volume/Mass multiplier when the character has 0 energy (e.g. 0.5x) */
  public minScaleMultiplier: number = 0.5;
  /** Volume/Mass multiplier when the character is at 100% Max Energy (e.g. 2.0x) */
  public maxScaleMultiplier: number = 2.0;
  /** Starting Volume/Mass multiplier on spawn/reset (e.g. 1.0x) */
  public startingScaleMultiplier: number = 1.0;

  // Built-in automatic body scaling toggles
  public scaleMass: boolean = true;
  public scaleCollider: boolean = true;
  public scaleSprite: boolean = true;
  public autoScaleReachWithCollider: boolean = true;

  // Stored 1.0x baseline values for mass, colliderRadius, pickupReach, and connected module properties
  public baseValues: Record<string, number> = {};
  // Tracks the last value written by EnergyGrowthCapability so manual DevPanel edits update baseValues cleanly
  public lastAppliedValues: Record<string, number> = {};
  public hasInitializedStartingEnergy: boolean = false;
  /**
   * Deprecated load-gate fields kept for compatibility; scaling is anchored at 1.0x
   * (unscaled module card base values), while startingScaleMultiplier controls spawn/reset energy.
   */
  public isAwaitingFirstEnergyChange: boolean = false;
  public loadedEnergyJoules: number | null = null;

  // Live computed telemetry for UI and rendering
  public currentEnergyFraction: number = 0.333;
  public currentVolumeMultiplier: number = 1.0;
  public currentRadiusMultiplier: number = 1.0;
  public currentCrossSectionMultiplier: number = 1.0;
  public currentComputedSpriteRadius: number = 0.44;

  public get currentMassScale(): number {
    return this.currentVolumeMultiplier;
  }

  public get currentRadiusScale(): number {
    return this.currentRadiusMultiplier;
  }

  // User-configured list of module properties to scale with energy
  public scaledProperties: ScaledPropertyRule[] = [];

  constructor(options?: EnergyGrowthModuleOptions) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.minScaleMultiplier !== undefined) {
      this.minScaleMultiplier = Math.max(0.05, options.minScaleMultiplier);
    }
    if (options?.maxScaleMultiplier !== undefined) {
      this.maxScaleMultiplier = Math.max(this.minScaleMultiplier + 0.05, options.maxScaleMultiplier);
    }
    if (options?.startingScaleMultiplier !== undefined) {
      this.startingScaleMultiplier = Math.max(
        this.minScaleMultiplier,
        Math.min(this.maxScaleMultiplier, options.startingScaleMultiplier)
      );
    }
    if (options?.scaleMass !== undefined) this.scaleMass = options.scaleMass;
    if (options?.scaleCollider !== undefined) this.scaleCollider = options.scaleCollider;
    if (options?.scaleSprite !== undefined) this.scaleSprite = options.scaleSprite;
    if (options?.autoScaleReachWithCollider !== undefined) {
      this.autoScaleReachWithCollider = options.autoScaleReachWithCollider;
    }
    if (options?.baseValues && typeof options.baseValues === "object") {
      this.baseValues = { ...options.baseValues };
    }

    if (Array.isArray(options?.scaledProperties)) {
      this.scaledProperties = options.scaledProperties
        .filter((r) => r && (r.propertyKey || r.key) && (r.propertyKey || r.key) !== "strength")
        .map((r) => {
          const k = (r.propertyKey || r.key)!;
          const cm = r.curveMode ?? r.curve ?? "cross_section";
          return {
            propertyKey: k,
            key: k,
            enabled: r.enabled !== false,
            curveMode: cm,
            curve: cm,
            rateMultiplier: Number.isFinite(r.rateMultiplier) ? Number(r.rateMultiplier) : 1.0,
            customExponent: r.customExponent ?? 0.67,
          };
        });
    } else {
      this.scaledProperties = [
        {
          propertyKey: "walk.maxWalkPower",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "walk.maxSprintPower",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "jump.jumpStrength",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "jump.maxPower",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "throw.maxPower",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "health.maxHealth",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "stamina.maxStamina",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
        {
          propertyKey: "stamina.regenRate",
          enabled: true,
          curveMode: "cross_section",
          rateMultiplier: 1.0,
        },
      ];
    }
  }

  /**
   * Returns the normalized energy fraction [0..1] that corresponds to startingScaleMultiplier.
   */
  public getStartingEnergyFraction(): number {
    const span = this.maxScaleMultiplier - this.minScaleMultiplier;
    if (span <= 0.0001) return 1.0;
    const clampedStart = Math.max(
      this.minScaleMultiplier,
      Math.min(this.maxScaleMultiplier, this.startingScaleMultiplier)
    );
    return Math.max(0, Math.min(1, (clampedStart - this.minScaleMultiplier) / span));
  }

  /**
   * Syncs the character's EnergyPool currentEnergy to match startingScaleMultiplier.
   */
  public applyStartingScaleToEnergyPool(char: Character): void {
    if (!char.energyPool) return;
    const maxEnergy = Math.max(1, char.energyPool.getMaxEnergy(char.properties));
    const targetEnergy = maxEnergy * this.getStartingEnergyFraction();
    char.energyPool.currentEnergyProp.set(targetEnergy, char.properties);
    this.hasInitializedStartingEnergy = true;
  }

  /**
   * Computes the Mass/Volume scale multiplier in [minScaleMultiplier .. maxScaleMultiplier]
   * anchored at 1.0x = unscaled module card base values (while startingScaleMultiplier controls
   * spawn/reset energy). `relVolumeMult`, `relRadiusMult`, and `relCrossSectionMult` are all
   * derived directly from `volumeMult` so 1.0x always matches the base stats.
   */
  public getScaleMultipliers(char: Character): {
    tEnergy: number;
    volumeMult: number;
    startM: number;
    relVolumeMult: number;
    relRadiusMult: number;
    relCrossSectionMult: number;
  } {
    const pool = char.energyPool;
    const curEnergy = pool && pool.enabled ? Math.max(0, pool.getCurrentEnergy(char.properties)) : 0;
    const maxEnergy = pool && pool.enabled ? Math.max(1, pool.getMaxEnergy(char.properties)) : 10000;
    const tEnergy = Math.max(0, Math.min(1, curEnergy / maxEnergy));
    const minM = Math.max(0.05, this.minScaleMultiplier);
    const maxM = Math.max(minM + 0.01, this.maxScaleMultiplier);
    const startM = Math.max(minM, Math.min(maxM, this.startingScaleMultiplier));
    const volumeMult = Math.max(0.05, minM + tEnergy * (maxM - minM));
    const relVolumeMult = volumeMult;
    return {
      tEnergy,
      volumeMult,
      startM,
      relVolumeMult,
      relRadiusMult: Math.cbrt(volumeMult),
      relCrossSectionMult: Math.pow(volumeMult, 2 / 3),
    };
  }

  /**
   * Temporarily restores unscaled starting-scale baseValues onto `char` while executing `fn`,
   * then immediately restores the exact live scaled values so serialization never bakes runtime growth.
   */
  public withUnscaledBaseValues<T>(char: Character, fn: () => T): T {
    if (!this.enabled || Object.keys(this.baseValues).length === 0) {
      return fn();
    }

    const savedMass = char.baseMass;
    const savedRigidMass = char.rigidbodyModule ? char.rigidbodyModule.massProp.get(char.properties) : undefined;
    const savedRadius = char.colliderRadius;
    const savedColliderRadius = char.colliderModule ? char.colliderModule.radiusProp.get(char.properties) : undefined;
    const savedVisualRadius = char.visualSpriteRadius;
    const savedPickupReach = char.pickupModule ? char.pickupModule.pickupReachProp.get(char.properties) : undefined;
    const savedGrappleReach = char.grappleModule ? char.grappleModule.grappleReachProp.get(char.properties) : undefined;
    const savedLastApplied = { ...this.lastAppliedValues };

    const available = EnergyGrowthModule.getAvailableProperties(char);
    const propMap = new Map(available.map((item) => [item.key, item]));
    const savedScaledVals = new Map<string, number>();
    for (const rule of this.scaledProperties) {
      const propKey = rule.propertyKey || rule.key || "";
      const target = propMap.get(propKey);
      if (target && this.baseValues[propKey] !== undefined && Number.isFinite(this.baseValues[propKey])) {
        savedScaledVals.set(propKey, target.getCurrentValue(char));
      }
    }

    try {
      this.restoreBaseValues(char);
      return fn();
    } finally {
      char.mass = savedMass;
      if (char.rigidbodyModule && savedRigidMass !== undefined) {
        char.rigidbodyModule.massProp.set(savedRigidMass, char.properties);
      }
      char.colliderRadius = savedRadius;
      if (char.colliderModule && savedColliderRadius !== undefined) {
        char.colliderModule.radius = savedRadius;
        char.colliderModule.radiusProp.set(savedColliderRadius, char.properties);
      }
      if (savedVisualRadius !== undefined) {
        char.visualSpriteRadius = savedVisualRadius;
      } else {
        delete char.visualSpriteRadius;
      }
      if (char.pickupModule && savedPickupReach !== undefined) {
        char.pickupModule.pickupReachProp.set(savedPickupReach, char.properties);
      }
      if (char.grappleModule && savedGrappleReach !== undefined) {
        char.grappleModule.grappleReachProp.set(savedGrappleReach, char.properties);
      }
      for (const [propKey, val] of savedScaledVals.entries()) {
        propMap.get(propKey)?.applyValue(char, val);
      }
      this.lastAppliedValues = savedLastApplied;
    }
  }

  /**
   * Computes the property multiplier for a given Mass/Volume scale M anchored at 1.0x base stats.
   * At M = 1.0 (unscaled module card values), this always returns 1.0.
   */
  public evaluatePropertyMultiplier(
    volumeMultiplier: number,
    mode: GrowthCurveMode,
    rateMultiplier = 1.0,
    customExp?: number
  ): number {
    const m = Math.max(0.01, volumeMultiplier);
    let rawFactor = 1.0;
    switch (mode) {
      case "linear":
        rawFactor = m;
        break;
      case "cbrt":
        rawFactor = Math.cbrt(m);
        break;
      case "cross_section":
        rawFactor = Math.pow(m, 2 / 3);
        break;
      case "custom": {
        const exp = Math.max(0.05, customExp ?? 0.67);
        rawFactor = Math.pow(m, exp);
        break;
      }
    }
    const rate = Number.isFinite(rateMultiplier) ? rateMultiplier : 1.0;
    return Math.max(0.05, 1.0 + (rawFactor - 1.0) * rate);
  }

  /**
   * Maps a canonical DevPanel/WorldConfig property path (e.g. "energyPool.staminaRegenRate")
   * to the matching EnergyGrowthModule `baseValues` key (e.g. "stamina.regenRate").
   */
  public static resolveGrowthKeyFromCanonicalPath(canonicalPath: string): string | null {
    switch (canonicalPath) {
      case "mass":
      case "rigidbodyModule.mass":
        return "mass";
      case "colliderRadius":
      case "colliderModule.radius":
        return "colliderRadius";
      case "energyPool.staminaCapacity":
        return "stamina.maxStamina";
      case "energyPool.staminaRegenRate":
        return "stamina.regenRate";
      case "healthModule.maxHp":
        return "health.maxHealth";
      case "healthModule.naturalHealRate":
        return "health.regenRate";
      case "healthModule.maxPower":
        return "health.maxPower";
      case "walkingModule.maxWalkForce":
        return "walk.maxWalkForce";
      case "walkingModule.maxWalkSpeed":
        return "walk.maxWalkSpeed";
      case "walkingModule.sprintSpeed":
        return "walk.maxSprintSpeed";
      case "walkingModule.maxWalkPower":
        return "walk.maxWalkPower";
      case "walkingModule.maxSprintPower":
        return "walk.maxSprintPower";
      case "jumpModule.jumpImpulse":
        return "jump.jumpStrength";
      case "jumpModule.maxInitialSpeed":
        return "jump.maxInitialSpeed";
      case "jumpModule.jumpPowerCapacity":
        return "jump.maxPower";
      case "climbingModule.climbSpeed":
        return "climb.maxClimbSpeed";
      case "climbingModule.maxAdhesion":
        return "climb.maxAdhesion";
      case "climbingModule.maxPower":
        return "climb.maxPower";
      case "rollMovementModule.baseAcceleration":
        return "roll.baseAcceleration";
      case "rollMovementModule.sprintAcceleration":
        return "roll.sprintAcceleration";
      case "rollMovementModule.rollPowerCapacity":
        return "roll.maxPower";
      case "rollMovementModule.sprintPowerCapacity":
        return "roll.maxSprintPower";
      case "pickupModule.pickupReach":
        return "pickup.pickupReach";
      case "pickupModule.maxPower":
        return "pickup.maxPower";
      case "grappleModule.grappleReach":
        return "grapple.grappleReach";
      case "grappleModule.shoveImpulse":
        return "grapple.shoveImpulse";
      case "grappleModule.maxPower":
        return "grapple.maxPower";
      case "throwModule.maxThrowSpeed":
        return "throw.maxThrowSpeed";
      case "throwModule.throwPowerCapacity":
        return "throw.maxPower";
      case "consumeModule.consumptionSpeedMultiplier":
        return "consume.speedMult";
      case "laserModule.maxPower":
        return "laser.maxPower";
      case "laserModule.damageRate":
        return "laser.damageRate";
      case "laserModule.maxDamageRate":
        return "laser.maxDamageRate";
      case "laserModule.thickness":
        return "laser.thickness";
      case "meleeModule.impactForce":
        return "melee.maxForce";
      case "meleeModule.maxPower":
        return "melee.maxPower";
      case "meleeModule.reach":
        return "melee.reach";
      case "meleeModule.width":
        return "melee.width";
      case "slamModule.maxForce":
        return "slam.maxForce";
      case "slamModule.maxPower":
        return "slam.maxPower";
      case "slamModule.baseRadius":
        return "slam.baseRadius";
      case "vomitModule.energyPerGlob":
        return "vomit.energyPerGlob";
      case "vomitModule.launchSpeed":
        return "vomit.launchSpeed";
      default:
        return null;
    }
  }

  /**
   * Maps a raw caloric energy amount (Joules) into the configured [minScaleMultiplier .. maxScaleMultiplier] range.
   */
  public computeScaleMultiplierForEnergy(char: Character, energyJoules: number): number {
    const pool = char.energyPool;
    const maxEnergy = pool && pool.enabled ? Math.max(1, pool.getMaxEnergy(char.properties)) : 10000;
    const tEnergy = Math.max(0, Math.min(1, energyJoules / maxEnergy));
    const minM = Math.max(0.05, this.minScaleMultiplier);
    const maxM = Math.max(minM + 0.01, this.maxScaleMultiplier);
    return minM + tEnergy * (maxM - minM);
  }

  /**
   * Restores all 1.0x unscaled baseValues back onto the live Character and clears scaled tracking state.
   */
  public restoreBaseValues(char: Character): void {
    if (this.baseValues["mass"] !== undefined && Number.isFinite(this.baseValues["mass"])) {
      char.mass = this.baseValues["mass"];
      if (char.rigidbodyModule) {
        char.rigidbodyModule.massProp.set(this.baseValues["mass"], char.properties);
      }
    }
    if (this.baseValues["colliderRadius"] !== undefined && Number.isFinite(this.baseValues["colliderRadius"])) {
      char.colliderRadius = this.baseValues["colliderRadius"];
      if (char.colliderModule) {
        char.colliderModule.radius = this.baseValues["colliderRadius"];
        char.colliderModule.radiusProp.set(this.baseValues["colliderRadius"], char.properties);
      }
    }
    if (
      char.pickupModule &&
      this.baseValues["pickupReach"] !== undefined &&
      Number.isFinite(this.baseValues["pickupReach"])
    ) {
      char.pickupModule.pickupReachProp.set(this.baseValues["pickupReach"], char.properties);
    }
    if (
      char.grappleModule &&
      this.baseValues["grappleReach"] !== undefined &&
      Number.isFinite(this.baseValues["grappleReach"])
    ) {
      char.grappleModule.grappleReachProp.set(this.baseValues["grappleReach"], char.properties);
    }

    const available = EnergyGrowthModule.getAvailableProperties(char);
    const propMap = new Map(available.map((item) => [item.key, item]));
    for (const rule of this.scaledProperties) {
      const propKey = rule.propertyKey || rule.key || "";
      const baseVal = this.baseValues[propKey];
      if (baseVal !== undefined && Number.isFinite(baseVal)) {
        propMap.get(propKey)?.applyValue(char, baseVal);
      }
    }

    this.lastAppliedValues = {};
    if (char.visualSpriteRadius !== undefined) {
      delete char.visualSpriteRadius;
    }
  }

  /**
   * Copies ONLY configuration settings from another EnergyGrowthModule (preserving runtime baseValues/tracking state).
   */
  public copyConfigFrom(src: EnergyGrowthModule): void {
    this.enabled = src.enabled;
    this.minScaleMultiplier = src.minScaleMultiplier;
    this.maxScaleMultiplier = src.maxScaleMultiplier;
    this.startingScaleMultiplier = src.startingScaleMultiplier;
    this.scaleMass = src.scaleMass;
    this.scaleCollider = src.scaleCollider;
    this.scaleSprite = src.scaleSprite;
    this.autoScaleReachWithCollider = src.autoScaleReachWithCollider;
    this.scaledProperties = src.scaledProperties.map((r) => ({ ...r }));
  }

  /**
   * Returns all `baseValues` keys governed by a DevPanel module card identifier.
   */
  public static getGrowthKeysForModuleType(moduleType: string): string[] {
    switch (moduleType) {
      case "rigidbody":
        return ["mass"];
      case "collider":
        return ["colliderRadius"];
      case "energyPool":
        return ["stamina.maxStamina", "stamina.regenRate"];
      case "health":
        return ["health.maxHealth", "health.regenRate", "health.maxPower"];
      case "walking":
        return ["walk.maxWalkSpeed", "walk.maxWalkForce", "walk.maxWalkPower", "walk.maxSprintSpeed", "walk.maxSprintPower"];
      case "jump":
        return ["jump.jumpStrength", "jump.maxInitialSpeed", "jump.maxPower"];
      case "climbing":
        return ["climb.maxClimbSpeed", "climb.maxAdhesion", "climb.maxPower"];
      case "rollMovement":
        return ["roll.baseAcceleration", "roll.sprintAcceleration", "roll.maxPower", "roll.maxSprintPower"];
      case "pickup":
        return ["pickup.pickupReach", "pickup.maxPower", "pickupReach"];
      case "grapple":
        return ["grapple.grappleReach", "grapple.shoveImpulse", "grapple.maxPower", "grappleReach"];
      case "throw":
        return ["throw.maxThrowSpeed", "throw.maxPower"];
      case "consume":
        return ["consume.speedMult"];
      case "laser":
        return ["laser.maxPower", "laser.damageRate", "laser.maxDamageRate", "laser.thickness"];
      case "melee":
        return ["melee.maxForce", "melee.maxPower", "melee.reach", "melee.width"];
      case "slam":
        return ["slam.maxForce", "slam.maxPower", "slam.baseRadius"];
      case "vomit":
        return ["vomit.energyPerGlob", "vomit.launchSpeed"];
      default:
        return [];
    }
  }

  /**
   * Converts a live (possibly scaled) property value edited at runtime back to its 1.0x base value.
   */
  public computeBaseValueForLiveEdit(char: Character, growthKey: string, liveValue: number): number {
    if (!this.enabled) return liveValue;

    const hasAppliedMass = this.lastAppliedValues["mass"] !== undefined;
    const hasAppliedRadius = this.lastAppliedValues["colliderRadius"] !== undefined;
    const hasAppliedPickupReach =
      this.lastAppliedValues["pickup.pickupReach"] !== undefined ||
      this.lastAppliedValues["pickupReach"] !== undefined;
    const hasAppliedGrappleReach =
      this.lastAppliedValues["grapple.grappleReach"] !== undefined ||
      this.lastAppliedValues["grappleReach"] !== undefined;
    const hasAppliedKey =
      growthKey === "mass"
        ? hasAppliedMass
        : growthKey === "colliderRadius"
          ? hasAppliedRadius
          : growthKey === "pickup.pickupReach" || growthKey === "pickupReach"
            ? hasAppliedPickupReach
            : growthKey === "grapple.grappleReach" || growthKey === "grappleReach"
              ? hasAppliedGrappleReach
              : this.lastAppliedValues[growthKey] !== undefined;

    if (!hasAppliedKey) {
      return liveValue;
    }

    const { relVolumeMult, relRadiusMult } = this.getScaleMultipliers(char);

    if (growthKey === "mass" && this.scaleMass) {
      return Math.max(0.1, liveValue / Math.max(0.05, relVolumeMult));
    }
    if (growthKey === "colliderRadius" && this.scaleCollider) {
      return Math.max(0.08, liveValue / Math.max(0.05, relRadiusMult));
    }

    const activeRule = this.scaledProperties.find(
      (r) => r.enabled && (r.propertyKey || r.key) === growthKey
    );
    if (activeRule) {
      const propMult = this.evaluatePropertyMultiplier(
        relVolumeMult,
        activeRule.curveMode || activeRule.curve || "cross_section",
        activeRule.rateMultiplier ?? 1.0,
        activeRule.customExponent ?? 1.0
      );
      return Math.max(0.01, liveValue / Math.max(0.05, propMult));
    }

    if (
      (growthKey === "pickup.pickupReach" || growthKey === "pickupReach" ||
        growthKey === "grapple.grappleReach" || growthKey === "grappleReach") &&
      this.scaleCollider &&
      this.autoScaleReachWithCollider
    ) {
      const baseRadius = this.baseValues["colliderRadius"] ?? (char.colliderRadius / Math.max(0.05, relRadiusMult));
      const radiusDelta = Math.max(0.08, baseRadius * relRadiusMult) - baseRadius;
      return Math.max(0.15, liveValue - radiusDelta);
    }

    return liveValue;
  }

  /**
   * Synchronizes a saved property edit into EnergyGrowthModule.baseValues on the live instance
   * and any sibling instances so future growth ticks & page refreshes preserve the saved value.
   * Archetype itself stores the 1.0x unscaled value directly on its module property (no baseValues stored).
   * Returns the canonical 1.0x value that should be written onto the unscaled prefab archetype.
   */
  public static syncSavedPropertyToGrowthBase(
    liveChar: Character,
    archetype: Character,
    canonicalPath: string,
    liveValue: number,
    allLiveInstances?: Character[]
  ): number {
    const growthKey = EnergyGrowthModule.resolveGrowthKeyFromCanonicalPath(canonicalPath);
    if (!growthKey) return liveValue;

    const liveEg = liveChar.energyGrowthModule;
    const baseVal = liveChar !== archetype && liveEg && liveEg.enabled
      ? liveEg.computeBaseValueForLiveEdit(liveChar, growthKey, liveValue)
      : liveValue;

    const applyToLiveModule = (eg: EnergyGrowthModule | null | undefined) => {
      if (!eg) return;
      eg.baseValues[growthKey] = baseVal;
      delete eg.lastAppliedValues[growthKey];
      if (growthKey === "pickup.pickupReach") {
        eg.baseValues["pickupReach"] = baseVal;
        delete eg.lastAppliedValues["pickupReach"];
      } else if (growthKey === "grapple.grappleReach") {
        eg.baseValues["grappleReach"] = baseVal;
        delete eg.lastAppliedValues["grappleReach"];
      }
    };

    const cleanArchetypeModule = (eg: EnergyGrowthModule | null | undefined) => {
      if (!eg) return;
      delete eg.baseValues[growthKey];
      delete eg.lastAppliedValues[growthKey];
      if (growthKey === "pickup.pickupReach") {
        delete eg.baseValues["pickupReach"];
        delete eg.lastAppliedValues["pickupReach"];
      } else if (growthKey === "grapple.grappleReach") {
        delete eg.baseValues["grappleReach"];
        delete eg.lastAppliedValues["grappleReach"];
      }
    };

    if (liveChar !== archetype) {
      applyToLiveModule(liveChar.energyGrowthModule);
    }
    cleanArchetypeModule(archetype.energyGrowthModule);

    if (allLiveInstances) {
      for (const inst of allLiveInstances) {
        if (inst !== liveChar && inst !== archetype) {
          applyToLiveModule(inst.energyGrowthModule);
        }
      }
    }
    return baseVal;
  }

  /**
   * Propagates an already-unscaled 1.0x archetype property edit to live instances' runtime baseValues
   * without erroneously dividing by a live character's energy multiplier.
   */
  public static syncUnscaledArchetypePropertyToLiveInstances(
    archetype: Character,
    canonicalPath: string,
    unscaledBaseVal: number,
    allLiveInstances?: Character[]
  ): void {
    const growthKey = EnergyGrowthModule.resolveGrowthKeyFromCanonicalPath(canonicalPath);
    if (!growthKey) return;

    const cleanEg = archetype.energyGrowthModule;
    if (cleanEg) {
      delete cleanEg.baseValues[growthKey];
      delete cleanEg.lastAppliedValues[growthKey];
      if (growthKey === "pickup.pickupReach") {
        delete cleanEg.baseValues["pickupReach"];
        delete cleanEg.lastAppliedValues["pickupReach"];
      } else if (growthKey === "grapple.grappleReach") {
        delete cleanEg.baseValues["grappleReach"];
        delete cleanEg.lastAppliedValues["grappleReach"];
      }
    }

    if (allLiveInstances) {
      for (const inst of allLiveInstances) {
        if (inst === archetype) continue;
        const eg = inst.energyGrowthModule;
        if (!eg) continue;
        eg.baseValues[growthKey] = unscaledBaseVal;
        delete eg.lastAppliedValues[growthKey];
        if (growthKey === "pickup.pickupReach") {
          eg.baseValues["pickupReach"] = unscaledBaseVal;
          delete eg.lastAppliedValues["pickupReach"];
        } else if (growthKey === "grapple.grappleReach") {
          eg.baseValues["grappleReach"] = unscaledBaseVal;
          delete eg.lastAppliedValues["grappleReach"];
        }
      }
    }
  }

  public toConfig(): EnergyGrowthModuleOptions {
    return this.toJSON();
  }

  public toJSON(): EnergyGrowthModuleOptions {
    return {
      enabled: this.enabled,
      minScaleMultiplier: this.minScaleMultiplier,
      maxScaleMultiplier: this.maxScaleMultiplier,
      startingScaleMultiplier: this.startingScaleMultiplier,
      scaleMass: this.scaleMass,
      scaleCollider: this.scaleCollider,
      scaleSprite: this.scaleSprite,
      autoScaleReachWithCollider: this.autoScaleReachWithCollider,
      scaledProperties: this.scaledProperties.map((r) => ({ ...r })),
    };
  }

  /**
   * Returns all discoverable scalable properties from modules currently attached to the character.
   */
  public static getAvailableProperties(char: Character): DiscoverableScalableProperty[] {
    const list: DiscoverableScalableProperty[] = [];

    const bindProp = (
      key: string,
      label: string,
      category: string,
      unit: string,
      defaultCurve: GrowthCurveMode,
      getProp: (c: Character) => DynamicProperty | null | undefined,
      minClamp = 0.01
    ): DiscoverableScalableProperty => ({
      key,
      label,
      category,
      moduleLabel: category,
      unit,
      defaultCurve,
      getCurrentValue: (c) => {
        const p = getProp(c);
        return p ? p.get(c.properties) : 0;
      },
      applyValue: (c, val) => {
        const p = getProp(c);
        if (p) {
          p.set(Math.max(minClamp, val), c.properties);
        }
      },
    });

    // Energy Pool & Stamina
    if (char.energyPool) {
      list.push(
        {
          key: "stamina.maxStamina",
          label: "Stamina (Max & Current)",
          category: "Stamina",
          moduleLabel: "Stamina",
          unit: "J",
          defaultCurve: "cross_section",
          getCurrentValue: (c) => (c.energyPool ? c.energyPool.maxStaminaProp.get(c.properties) : 5000),
          applyValue: (c, val) => {
            if (!c.energyPool) return;
            const oldMax = Math.max(1, c.energyPool.maxStaminaProp.get(c.properties));
            const oldCur = c.energyPool.currentStaminaProp.get(c.properties);
            const ratio = Math.max(0, Math.min(1, oldCur / oldMax));
            const newMax = Math.max(50, val);
            c.energyPool.maxStaminaProp.set(newMax, c.properties);
            c.energyPool.currentStaminaProp.set(newMax * ratio, c.properties);
          },
        },
        bindProp(
          "stamina.regenRate",
          "Stamina Regen Rate",
          "Stamina",
          "W",
          "cross_section",
          (c) => c.energyPool?.staminaRegenRateProp,
          10
        )
      );
    }

    // Health Module (scales both Max Health and Current Health proportionally!)
    if (char.healthModule) {
      list.push(
        {
          key: "health.maxHealth",
          label: "Health (Max & Current HP)",
          category: "Health",
          moduleLabel: "Health",
          unit: "HP",
          defaultCurve: "cross_section",
          getCurrentValue: (c) => (c.healthModule ? c.healthModule.getMaxHp(c.properties) : 100),
          applyValue: (c, val) => {
            if (!c.healthModule) return;
            const oldMax = Math.max(1, c.healthModule.getMaxHp(c.properties));
            const oldCur = c.healthModule.getCurrentHp(c.properties);
            const ratio = Math.max(0, Math.min(1, oldCur / oldMax));
            const newMax = Math.max(1, val);
            c.healthModule.maxHpProp.set(newMax, c.properties);
            c.healthModule.currentHpProp.set(newMax * ratio, c.properties);
          },
        },
        bindProp(
          "health.regenRate",
          "Passive Health Regen Rate",
          "Health",
          "HP/s",
          "cross_section",
          (c) => c.healthModule?.maxHealRateProp,
          0
        ),
        bindProp(
          "health.maxPower",
          "Health Regen Max Power",
          "Health",
          "W",
          "cross_section",
          (c) => c.healthModule?.maxPowerProp,
          10
        )
      );
    }

    // Walking & Sprinting
    if (char.walkingModule) {
      list.push(
        bindProp(
          "walk.maxWalkSpeed",
          "Max Walk Speed",
          "Locomotion",
          "m/s",
          "cbrt",
          (c) => c.walkingModule?.maxWalkSpeedProp,
          0.2
        ),
        bindProp(
          "walk.maxWalkForce",
          "Max Walk Force (Accel)",
          "Locomotion",
          "N",
          "cross_section",
          (c) => c.walkingModule?.maxWalkForceProp,
          0.5
        ),
        bindProp(
          "walk.maxWalkPower",
          "Max Walk Power",
          "Locomotion",
          "W",
          "cross_section",
          (c) => c.walkingModule?.maxWalkPowerProp,
          10
        ),
        bindProp(
          "walk.maxSprintSpeed",
          "Max Sprint Speed",
          "Locomotion",
          "m/s",
          "cbrt",
          (c) => c.walkingModule?.maxSprintSpeedProp,
          0.5
        ),
        bindProp(
          "walk.maxSprintPower",
          "Max Sprint Power",
          "Locomotion",
          "W",
          "cross_section",
          (c) => c.walkingModule?.maxSprintPowerProp,
          10
        )
      );
    }

    // Jumping
    if (char.jumpModule) {
      list.push(
        bindProp(
          "jump.jumpStrength",
          "Jump Impulse Strength",
          "Jump",
          "N·s",
          "cross_section",
          (c) => c.jumpModule?.jumpStrengthProp,
          0.5
        ),
        bindProp(
          "jump.maxInitialSpeed",
          "Max Jump Takeoff Speed",
          "Jump",
          "m/s",
          "cbrt",
          (c) => c.jumpModule?.maxInitialSpeedProp,
          0.5
        ),
        bindProp(
          "jump.maxPower",
          "Jump Max Power",
          "Jump",
          "J",
          "cross_section",
          (c) => c.jumpMaxPowerProp,
          10
        )
      );
    }

    // Climbing
    if (char.climbingModule) {
      list.push(
        bindProp(
          "climb.maxClimbSpeed",
          "Max Climb Speed",
          "Climbing",
          "m/s",
          "cbrt",
          (c) => c.climbingModule?.maxClimbSpeedProp,
          0.2
        ),
        bindProp(
          "climb.maxAdhesion",
          "Max Climb Adhesion Force",
          "Climbing",
          "N",
          "cross_section",
          (c) => c.climbingModule?.maxAdhesionProp,
          5
        ),
        bindProp(
          "climb.maxPower",
          "Climb Max Power",
          "Climbing",
          "W",
          "cross_section",
          (c) => c.climbingModule?.maxPowerProp,
          10
        )
      );
    }

    // Roll Movement
    if (char.rollMovementModule) {
      list.push(
        bindProp(
          "roll.baseAcceleration",
          "Roll Base Acceleration",
          "Roll",
          "u/s²",
          "cross_section",
          (c) => c.rollMovementModule?.baseAccelerationProp,
          1
        ),
        bindProp(
          "roll.sprintAcceleration",
          "Roll Sprint Acceleration",
          "Roll",
          "u/s²",
          "cross_section",
          (c) => c.rollMovementModule?.sprintAccelerationProp,
          1
        ),
        bindProp(
          "roll.maxPower",
          "Roll Max Power",
          "Roll",
          "W",
          "cross_section",
          (c) => c.rollMovementModule?.maxRollPowerProp,
          10
        ),
        bindProp(
          "roll.maxSprintPower",
          "Roll Sprint Max Power",
          "Roll",
          "W",
          "cross_section",
          (c) => c.rollMovementModule?.maxSprintPowerProp,
          10
        )
      );
    }

    // Pickup
    if (char.pickupModule) {
      list.push(
        bindProp(
          "pickup.pickupReach",
          "Pickup Grab Reach",
          "Interaction",
          "m",
          "cbrt",
          (c) => c.pickupModule?.pickupReachProp,
          0.15
        ),
        bindProp(
          "pickup.maxPower",
          "Pickup Max Power",
          "Interaction",
          "W",
          "cross_section",
          (c) => c.pickupModule?.maxPowerProp,
          5
        )
      );
    }

    // Grapple
    if (char.grappleModule) {
      list.push(
        bindProp(
          "grapple.grappleReach",
          "Grapple Reach",
          "Interaction",
          "m",
          "cbrt",
          (c) => c.grappleModule?.grappleReachProp,
          0.15
        ),
        bindProp(
          "grapple.shoveImpulse",
          "Shove Impulse",
          "Interaction",
          "N·s",
          "cross_section",
          (c) => c.grappleModule?.shoveImpulseProp,
          1
        ),
        bindProp(
          "grapple.maxPower",
          "Grapple Max Power",
          "Interaction",
          "W",
          "cross_section",
          (c) => c.grappleModule?.maxPowerProp,
          5
        )
      );
    }

    // Throw
    if (char.throwModule) {
      list.push(
        bindProp(
          "throw.maxThrowSpeed",
          "Max Throw Speed",
          "Interaction",
          "m/s",
          "cbrt",
          (c) => c.throwModule?.maxThrowSpeedProp,
          1
        ),
        bindProp(
          "throw.maxPower",
          "Throw Max Power",
          "Interaction",
          "J",
          "cross_section",
          (c) => c.throwModule?.maxPowerProp,
          10
        )
      );
    }

    // Consume (Eating Speed)
    if (char.consumeModule) {
      list.push(
        bindProp(
          "consume.speedMult",
          "Eat Speed Multiplier",
          "Interaction",
          "x",
          "cross_section",
          (c) => c.consumeModule?.consumptionSpeedMultiplierProp,
          0.1
        )
      );
    }

    // Laser
    if (char.laserModule) {
      list.push(
        bindProp(
          "laser.maxPower",
          "Laser Max Power",
          "Combat",
          "W",
          "cross_section",
          (c) => c.laserModule?.maxPowerProp,
          10
        ),
        bindProp(
          "laser.damageRate",
          "Laser Damage Rate",
          "Combat",
          "HP/s",
          "cross_section",
          (c) => c.laserModule?.damageRateProp,
          1
        ),
        bindProp(
          "laser.maxDamageRate",
          "Laser Max Damage Rate",
          "Combat",
          "HP/s",
          "cross_section",
          (c) => c.laserModule?.maxDamageRateProp,
          1
        ),
        bindProp(
          "laser.thickness",
          "Laser Beam Thickness",
          "Combat",
          "m",
          "cbrt",
          (c) => c.laserModule?.thicknessProp,
          0.02
        )
      );
    }

    // Melee
    if (char.meleeModule) {
      list.push(
        bindProp(
          "melee.maxForce",
          "Melee Max Force",
          "Combat",
          "N",
          "cross_section",
          (c) => c.meleeModule?.maxForceProp,
          10
        ),
        bindProp(
          "melee.maxPower",
          "Melee Max Power",
          "Combat",
          "J",
          "cross_section",
          (c) => c.meleeModule?.maxPowerProp,
          10
        ),
        bindProp(
          "melee.reach",
          "Melee Reach",
          "Combat",
          "m",
          "cbrt",
          (c) => c.meleeModule?.reachProp,
          0.2
        ),
        bindProp(
          "melee.width",
          "Melee Width",
          "Combat",
          "m",
          "cbrt",
          (c) => c.meleeModule?.widthProp,
          0.2
        )
      );
    }

    // Ground Slam
    if (char.slamModule) {
      list.push(
        bindProp(
          "slam.maxForce",
          "Slam Ground Punch Force",
          "Combat",
          "N",
          "cross_section",
          (c) => c.slamModule?.maxForceProp,
          10
        ),
        bindProp(
          "slam.maxPower",
          "Slam Max Power",
          "Combat",
          "W",
          "cross_section",
          (c) => c.slamModule?.maxPowerProp,
          25
        ),
        bindProp(
          "slam.baseRadius",
          "Slam Base Radius",
          "Combat",
          "m",
          "cbrt",
          (c) => c.slamModule?.baseRadiusProp,
          0.25
        )
      );
    }

    // Vomit Module
    if (char.vomitModule) {
      list.push(
        bindProp(
          "vomit.energyPerGlob",
          "Vomit Glob Energy",
          "Combat",
          "J",
          "cross_section",
          (c) => c.vomitModule?.energyPerGlobProp,
          50
        ),
        bindProp(
          "vomit.launchSpeed",
          "Vomit Launch Speed",
          "Combat",
          "m/s",
          "cbrt",
          (c) => c.vomitModule?.launchSpeedProp,
          1.0
        )
      );
    }

    return list;
  }
}
