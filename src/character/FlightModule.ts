import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

export interface FlightModuleOptions {
  maxPower?: number;
  maxHorizontalSpeed?: number;
  maxAscentSpeed?: number;
  maxSinkSpeed?: number;
  maxFlightAltitude?: number;
  groundAnchorRange?: number;
  stability?: number;
  minEnergy?: number;
  consumesEnergy?: boolean;
  allowPartialPower?: boolean;
  enabled?: boolean;
  // Self-Throw / Telekinetic Dash options (part of FlightModule)
  dashEnabled?: boolean;
  dashHorizontalSpeed?: number;
  dashUpwardSpeed?: number;
  dashMaxPower?: number;
  dashCooldownSec?: number;
  dashMinEnergy?: number;
  dashConsumesEnergy?: boolean;
  dashAllowPartialPower?: boolean;
  dashRequireGroundAnchor?: boolean;
  dashRequireGroundOrActiveFlight?: boolean;
}

/**
 * FlightModule ("Telekinetic & Aerodynamic Flight")
 *
 * Allows a character to levitate, hover against gravity, ascend/descend, and fly horizontally
 * by pushing against the ground within `groundAnchorRange`.
 *
 * Uses a unified paid Newton's 3rd Law momentum-exchange model:
 * Every acceleration/thrust force `||F||` applied to the character pushes back against the
 * ground anchor and consumes metabolic power `P = (0.5 * g * ||F||) / efficiency`, capped
 * at `maxPowerProp` and gated by stamina and caloric energy reserves.
 */
export class FlightModule {
  public id = "flight";
  public name = "Flight & Hover";
  public enabled = true;

  /** Maximum metabolic power capacity (Watts) for active flight thrust and hovering */
  public maxPowerProp: DynamicProperty;

  /** Maximum horizontal flight speed (u/s) */
  public maxHorizontalSpeedProp: DynamicProperty;

  /** Maximum upward ascent speed (u/s) */
  public maxAscentSpeedProp: DynamicProperty;

  /** Maximum downward controlled sink speed (u/s) */
  public maxSinkSpeedProp: DynamicProperty;

  /** Maximum target flight altitude (u) */
  public maxFlightAltitudeProp: DynamicProperty;

  /** Maximum height above a supporting surface within which ground-anchored momentum transfer is active (u) */
  public groundAnchorRangeProp: DynamicProperty;

  /**
   * Telekinetic flight stability [0.0, 1.0]:
   * 1.0 = rock-solid hover and trajectory lock.
   * < 1.0 = introduces smooth multi-frequency harmonic oscillation proportional to (1 - stability).
   */
  public stabilityProp: DynamicProperty;

  /** Emergency-stop minimum energy reserve (Joules). At or below this level, flight shuts off to preserve remaining energy. */
  public minEnergyProp: DynamicProperty;

  /** Whether active momentum creation and hovering consume energy from EnergyPool */
  public consumesEnergy: boolean = true;

  /**
   * When true, the character will still attempt to fly using whatever partial power is available
   * (scaling created acceleration by sqrt(P_granted / P_demanded)) even if they cannot afford the full desired velocity.
   */
  public allowPartialPower: boolean = true;

  // --- Self-Throw / Telekinetic Dash properties ---
  /** Enable/disable the Self-Throw dash ability inside FlightModule */
  public dashEnabled: boolean = true;
  /** Horizontal launch speed when self-throwing forward (u/s) */
  public dashHorizontalSpeedProp: DynamicProperty;
  /** Upward launch velocity when self-throwing (u/s) */
  public dashUpwardSpeedProp: DynamicProperty;
  /** Maximum burst metabolic energy budget (Joules) for a self-throw */
  public dashMaxPowerProp: DynamicProperty;
  /** Minimum cooldown between self-throws (seconds) */
  public dashCooldownSecProp: DynamicProperty;
  /** Independent emergency-stop minimum energy reserve (Joules) for self-throw dash */
  public dashMinEnergyProp: DynamicProperty;
  /** Whether self-throw dash consumes energy/stamina */
  public dashConsumesEnergy: boolean = true;
  /** Allow scaled weaker self-throw when remaining energy/stamina is below full burst cost */
  public dashAllowPartialPower: boolean = true;
  /** Require being within groundAnchorRange of a supporting surface to push off for a self-throw */
  public dashRequireGroundAnchor: boolean = true;
  /** Require either being on the ground OR having active flight enabled within groundAnchorRange to dash */
  public dashRequireGroundOrActiveFlight: boolean = false;

  /** Runtime dash aim & ballistic state */
  public isAimingDash: boolean = false;
  public isDashCancelZone: boolean = false;
  public dashAimAngle: number = 0;
  public dashAimDirX: number = 1;
  public dashAimDirY: number = 0;
  public dashAimMagnitude: number = 1.0;
  public lastDashTime: number = 0;
  public isDashBallistic: boolean = false;

  /** Visual burst telemetry (replicated to remote clients) */
  public lastVisualDashTime: number = 0;
  public lastVisualDashPos: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  public lastVisualDashDir: { x: number; y: number } = { x: 1, y: 0 };
  public lastVisualDashSpeed: number = 18.0;

  /** Internal harmonic phase accumulator for stability wobble */
  public oscillationPhase: number = 0;

  /** Tracks previous tick's stability wave velocity and offset so Stage 1/2 power cost stays constant while oscillating */
  public appliedWaveVx: number = 0;
  public appliedWaveVy: number = 0;
  public appliedWaveVz: number = 0;
  public appliedWaveOffsetZ: number = 0;

  /** True while powered flight hover/lift is actively sustaining the character in the air */
  public isActivelyFlying: boolean = false;

  constructor(options?: FlightModuleOptions) {
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 3000.0);
    this.maxHorizontalSpeedProp = new DynamicProperty(options?.maxHorizontalSpeed ?? 7.5);
    this.maxAscentSpeedProp = new DynamicProperty(options?.maxAscentSpeed ?? 5.0);
    this.maxSinkSpeedProp = new DynamicProperty(options?.maxSinkSpeed ?? 5.0);
    this.maxFlightAltitudeProp = new DynamicProperty(options?.maxFlightAltitude ?? 4.5);
    this.groundAnchorRangeProp = new DynamicProperty(options?.groundAnchorRange ?? 5.0);
    this.stabilityProp = new DynamicProperty(options?.stability ?? 0.85);
    this.minEnergyProp = new DynamicProperty(Math.max(0, options?.minEnergy ?? 0));

    this.consumesEnergy = options?.consumesEnergy ?? true;
    this.allowPartialPower = options?.allowPartialPower ?? true;
    if (options?.enabled !== undefined) this.enabled = options.enabled;

    this.dashEnabled = options?.dashEnabled ?? true;
    this.dashHorizontalSpeedProp = new DynamicProperty(options?.dashHorizontalSpeed ?? 18.0);
    this.dashUpwardSpeedProp = new DynamicProperty(options?.dashUpwardSpeed ?? 17.0);
    this.dashMaxPowerProp = new DynamicProperty(options?.dashMaxPower ?? 2500.0);
    this.dashCooldownSecProp = new DynamicProperty(Math.max(0, options?.dashCooldownSec ?? 0.45));
    this.dashMinEnergyProp = new DynamicProperty(Math.max(0, options?.dashMinEnergy ?? 0));
    this.dashConsumesEnergy = options?.dashConsumesEnergy ?? true;
    this.dashAllowPartialPower = options?.dashAllowPartialPower ?? true;
    this.dashRequireGroundAnchor = options?.dashRequireGroundAnchor ?? true;
    this.dashRequireGroundOrActiveFlight = options?.dashRequireGroundOrActiveFlight ?? false;
  }

  public registerProperties(registry: ObjectPropertiesRegistry): void {
    registry.add("flightMaxPower", this.maxPowerProp.literalValue);
    registry.add("flightMaxHorizontalSpeed", this.maxHorizontalSpeedProp.literalValue);
    registry.add("flightMaxAscentSpeed", this.maxAscentSpeedProp.literalValue);
    registry.add("flightMaxSinkSpeed", this.maxSinkSpeedProp.literalValue);
    registry.add("flightMaxAltitude", this.maxFlightAltitudeProp.literalValue);
    registry.add("flightGroundAnchorRange", this.groundAnchorRangeProp.literalValue);
    registry.add("flightStability", this.stabilityProp.literalValue);
    registry.add("flightMinEnergy", this.minEnergyProp.literalValue);
    registry.add("flightDashHorizontalSpeed", this.dashHorizontalSpeedProp.literalValue);
    registry.add("flightDashUpwardSpeed", this.dashUpwardSpeedProp.literalValue);
    registry.add("flightDashMaxPower", this.dashMaxPowerProp.literalValue);
    registry.add("flightDashCooldownSec", this.dashCooldownSecProp.literalValue);
    registry.add("flightDashMinEnergy", this.dashMinEnergyProp.literalValue);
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

  public get maxHorizontalSpeed(): number {
    return this.maxHorizontalSpeedProp.literalValue;
  }
  public set maxHorizontalSpeed(val: number) {
    this.maxHorizontalSpeedProp.literalValue = val;
  }
  public getMaxHorizontalSpeed(registry?: ObjectPropertiesRegistry): number {
    return this.maxHorizontalSpeedProp.get(registry);
  }

  public get maxAscentSpeed(): number {
    return this.maxAscentSpeedProp.literalValue;
  }
  public set maxAscentSpeed(val: number) {
    this.maxAscentSpeedProp.literalValue = val;
  }
  public getMaxAscentSpeed(registry?: ObjectPropertiesRegistry): number {
    return this.maxAscentSpeedProp.get(registry);
  }

  public get maxSinkSpeed(): number {
    return this.maxSinkSpeedProp.literalValue;
  }
  public set maxSinkSpeed(val: number) {
    this.maxSinkSpeedProp.literalValue = val;
  }
  public getMaxSinkSpeed(registry?: ObjectPropertiesRegistry): number {
    return this.maxSinkSpeedProp.get(registry);
  }

  public get maxFlightAltitude(): number {
    return this.maxFlightAltitudeProp.literalValue;
  }
  public set maxFlightAltitude(val: number) {
    this.maxFlightAltitudeProp.literalValue = val;
  }
  public getMaxFlightAltitude(registry?: ObjectPropertiesRegistry): number {
    return this.maxFlightAltitudeProp.get(registry);
  }

  public get groundAnchorRange(): number {
    return this.groundAnchorRangeProp.literalValue;
  }
  public set groundAnchorRange(val: number) {
    this.groundAnchorRangeProp.literalValue = val;
  }
  public getGroundAnchorRange(registry?: ObjectPropertiesRegistry): number {
    return this.groundAnchorRangeProp.get(registry);
  }

  public get stability(): number {
    return this.stabilityProp.literalValue;
  }
  public set stability(val: number) {
    this.stabilityProp.literalValue = Math.max(0, Math.min(1, val));
  }
  public getStability(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, Math.min(1, this.stabilityProp.get(registry)));
  }

  public get minEnergy(): number {
    return this.minEnergyProp.literalValue;
  }
  public set minEnergy(val: number) {
    this.minEnergyProp.literalValue = Math.max(0, val);
  }
  public getMinEnergy(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.minEnergyProp.get(registry));
  }

  public get dashHorizontalSpeed(): number {
    return this.dashHorizontalSpeedProp.literalValue;
  }
  public set dashHorizontalSpeed(val: number) {
    this.dashHorizontalSpeedProp.literalValue = Math.max(0, val);
  }
  public getDashHorizontalSpeed(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.dashHorizontalSpeedProp.get(registry));
  }

  public get dashUpwardSpeed(): number {
    return this.dashUpwardSpeedProp.literalValue;
  }
  public set dashUpwardSpeed(val: number) {
    this.dashUpwardSpeedProp.literalValue = Math.max(0, val);
  }
  public getDashUpwardSpeed(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.dashUpwardSpeedProp.get(registry));
  }

  public get dashMaxPower(): number {
    return this.dashMaxPowerProp.literalValue;
  }
  public set dashMaxPower(val: number) {
    this.dashMaxPowerProp.literalValue = Math.max(0, val);
  }
  public getDashMaxPower(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.dashMaxPowerProp.get(registry));
  }

  public get dashCooldownSec(): number {
    return this.dashCooldownSecProp.literalValue;
  }
  public set dashCooldownSec(val: number) {
    this.dashCooldownSecProp.literalValue = Math.max(0, val);
  }
  public getDashCooldownSec(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.dashCooldownSecProp.get(registry));
  }

  public get dashMinEnergy(): number {
    return this.dashMinEnergyProp.literalValue;
  }
  public set dashMinEnergy(val: number) {
    this.dashMinEnergyProp.literalValue = Math.max(0, val);
  }
  public getDashMinEnergy(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.dashMinEnergyProp.get(registry));
  }
}
