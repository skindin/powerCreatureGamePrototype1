import { DynamicProperty, type ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

type PropertyMap = ObjectPropertiesRegistry;

export interface VomitModuleConfig {
  enabled?: boolean;
  /** Minimum / uncharged caloric energy (Joules) expelled per barf ball */
  energyPerGlob?: number;
  /** Maximum caloric energy cap (Joules) that can be packed into a single emitted barf ball */
  maxBallEnergy?: number;
  /** Maximum physical & visual collider radius (tiles/units) reached at maxBallEnergy (independent of energy amount) */
  maxBallRadius?: number;
  /** Maximum metabolic energy cap (Joules) put into the barf ball's initial launch velocity force */
  maxLaunchEnergy?: number;
  /** Whether launching the barf ball consumes metabolic launch energy (caloric ball mass still comes from pool) */
  launchConsumesEnergy?: boolean;
  minRemainingEnergyFloor?: number;
  launchSpeed?: number;
  launchVerticalSpeed?: number;
  cooldownSeconds?: number;
  recoilMultiplier?: number;
  globColor?: string;
  globBumpiness?: number;
  consumableTag?: string;
  consumeRateWatts?: number;
}

/**
 * VomitModule configures Projectile Vomit: expelling a chunk of stored caloric energy
 * from the character's EnergyPool as a physical ballistic consumable glob.
 * Because stored energy drops immediately, any attached EnergyGrowthModule shrinks
 * the character and reduces its mass by the exact mass transferred into the glob.
 */
export class VomitModule {
  public enabled: boolean;

  /** Base / minimum caloric energy (Joules) expelled per vomit glob (default: 1200 J). */
  public energyPerGlobProp: DynamicProperty;

  /** Maximum caloric energy cap (Joules) that can be packed into a single barf ball (default: 4000 J). */
  public maxBallEnergyProp: DynamicProperty;

  /** Maximum physical & visual radius (u) reached when the barf ball is full (default: 0.55 u). */
  public maxBallRadiusProp: DynamicProperty;

  /** Maximum metabolic energy cap (Joules) put into barf ball initial launch velocity (default: 2000 J). */
  public maxLaunchEnergyProp: DynamicProperty;

  /** Whether launching the barf ball consumes metabolic burst energy from stamina/pool (default: true). */
  public launchConsumesEnergy: boolean;

  /** Minimum remaining energy floor (Joules) below which the character cannot vomit (default: 500 J). */
  public minRemainingEnergyFloorProp: DynamicProperty;

  /** Fallback / baseline horizontal launch speed (u/s) when energy budget is unlimited (default: 11.0 u/s). */
  public launchSpeedProp: DynamicProperty;

  /** Vertical takeoff speed (u/s) fallback when untargeted (default: 4.5 u/s). */
  public launchVerticalSpeedProp: DynamicProperty;

  /** Minimum cooldown time (seconds) between vomit globs (default: 0.35 s). */
  public cooldownSecondsProp: DynamicProperty;

  /** Multiplier on physical conservation-of-momentum recoil applied to the character (default: 1.0). */
  public recoilMultiplierProp: DynamicProperty;

  /** Visual color of the spawned vomit glob (throw-up green blob). */
  public globColor: string;

  /** Surface rock-style bumpiness for spawned barf balls (0 = smooth, ~0.24 = bumpy rock blob). */
  public globBumpiness: number;

  /** Consumable tag assigned to the spawned glob ("vomit" = rock hardness + no apple stem, still edible). */
  public consumableTag: string;

  /** Rate (Watts) at which the spawned glob can be re-consumed. */
  public consumeRateWatts: number;

  /** Runtime cooldown timer (seconds remaining). */
  public cooldownTimer: number = 0;

  /** Timestamp (performance.now) of the last vomit execution. */
  public lastVomitTimestamp: number = 0;

  constructor(config?: VomitModuleConfig) {
    this.enabled = config?.enabled ?? true;
    const baseGlobEnergy = config?.energyPerGlob ?? 1200;
    this.energyPerGlobProp = new DynamicProperty(baseGlobEnergy);
    this.maxBallEnergyProp = new DynamicProperty(config?.maxBallEnergy ?? Math.max(4000, baseGlobEnergy));
    this.maxBallRadiusProp = new DynamicProperty(config?.maxBallRadius ?? 0.55);
    this.maxLaunchEnergyProp = new DynamicProperty(config?.maxLaunchEnergy ?? 2000);
    this.launchConsumesEnergy = config?.launchConsumesEnergy ?? true;
    this.minRemainingEnergyFloorProp = new DynamicProperty(config?.minRemainingEnergyFloor ?? 500);
    this.launchSpeedProp = new DynamicProperty(config?.launchSpeed ?? 11.0);
    this.launchVerticalSpeedProp = new DynamicProperty(config?.launchVerticalSpeed ?? 4.5);
    this.cooldownSecondsProp = new DynamicProperty(config?.cooldownSeconds ?? 0.35);
    this.recoilMultiplierProp = new DynamicProperty(config?.recoilMultiplier ?? 1.0);
    this.globColor = config?.globColor ?? "#65a30d";
    this.globBumpiness = config?.globBumpiness ?? 0.65;
    this.consumableTag = config?.consumableTag ?? "vomit";
    this.consumeRateWatts = config?.consumeRateWatts ?? 900;
  }

  public getEnergyPerGlob(props?: PropertyMap): number {
    return Math.max(50, this.energyPerGlobProp.get(props));
  }

  public getMaxBallEnergy(props?: PropertyMap): number {
    return Math.max(50, this.maxBallEnergyProp.get(props));
  }

  public getMaxBallRadius(props?: PropertyMap): number {
    return Math.max(0.14, this.maxBallRadiusProp.get(props));
  }

  public getMaxLaunchEnergy(props?: PropertyMap): number {
    return Math.max(50, this.maxLaunchEnergyProp.get(props));
  }

  public getMinRemainingEnergyFloor(props?: PropertyMap): number {
    return Math.max(0, this.minRemainingEnergyFloorProp.get(props));
  }

  public getLaunchSpeed(props?: PropertyMap): number {
    return Math.max(0.5, this.launchSpeedProp.get(props));
  }

  public getLaunchVerticalSpeed(props?: PropertyMap): number {
    return Math.max(0, this.launchVerticalSpeedProp.get(props));
  }

  public getCooldownSeconds(props?: PropertyMap): number {
    return Math.max(0.05, this.cooldownSecondsProp.get(props));
  }

  public getRecoilMultiplier(props?: PropertyMap): number {
    return Math.max(0, this.recoilMultiplierProp.get(props));
  }

  public applyConfig(config: Partial<VomitModuleConfig>, props?: PropertyMap): void {
    if (config.enabled !== undefined) this.enabled = config.enabled;
    if (config.energyPerGlob !== undefined) this.energyPerGlobProp.set(config.energyPerGlob, props);
    if (config.maxBallEnergy !== undefined) this.maxBallEnergyProp.set(config.maxBallEnergy, props);
    if (config.maxBallRadius !== undefined) this.maxBallRadiusProp.set(config.maxBallRadius, props);
    if (config.maxLaunchEnergy !== undefined) this.maxLaunchEnergyProp.set(config.maxLaunchEnergy, props);
    if (config.launchConsumesEnergy !== undefined) this.launchConsumesEnergy = config.launchConsumesEnergy;
    if (config.minRemainingEnergyFloor !== undefined) {
      this.minRemainingEnergyFloorProp.set(config.minRemainingEnergyFloor, props);
    }
    if (config.launchSpeed !== undefined) this.launchSpeedProp.set(config.launchSpeed, props);
    if (config.launchVerticalSpeed !== undefined) this.launchVerticalSpeedProp.set(config.launchVerticalSpeed, props);
    if (config.cooldownSeconds !== undefined) this.cooldownSecondsProp.set(config.cooldownSeconds, props);
    if (config.recoilMultiplier !== undefined) this.recoilMultiplierProp.set(config.recoilMultiplier, props);
    if (config.globColor !== undefined) this.globColor = config.globColor;
    if (config.globBumpiness !== undefined) this.globBumpiness = config.globBumpiness;
    if (config.consumableTag !== undefined) this.consumableTag = config.consumableTag;
    if (config.consumeRateWatts !== undefined) this.consumeRateWatts = config.consumeRateWatts;
  }

  public toConfig(props?: PropertyMap): VomitModuleConfig {
    return {
      enabled: this.enabled,
      energyPerGlob: this.getEnergyPerGlob(props),
      maxBallEnergy: this.getMaxBallEnergy(props),
      maxBallRadius: this.getMaxBallRadius(props),
      maxLaunchEnergy: this.getMaxLaunchEnergy(props),
      launchConsumesEnergy: this.launchConsumesEnergy,
      minRemainingEnergyFloor: this.getMinRemainingEnergyFloor(props),
      launchSpeed: this.getLaunchSpeed(props),
      launchVerticalSpeed: this.getLaunchVerticalSpeed(props),
      cooldownSeconds: this.getCooldownSeconds(props),
      recoilMultiplier: this.getRecoilMultiplier(props),
      globColor: this.globColor,
      globBumpiness: this.globBumpiness,
      consumableTag: this.consumableTag,
      consumeRateWatts: this.consumeRateWatts,
    };
  }
}
