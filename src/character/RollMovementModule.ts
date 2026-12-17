import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";

export interface RollMovementModuleOptions {
  baseAcceleration?: number;
  sprintAcceleration?: number;
  maxRollSpeed?: number;
  maxSprintSpeed?: number;
  enforceMaxRollSpeed?: boolean;
  enforceMaxSprintSpeed?: boolean;
  brakeDeceleration?: number;
  freeRollResistance?: number;
  brakeRollResistance?: number;
  rollBounce?: number;
  brakeBounce?: number;
  antiDriftResistance?: number;
  maxRollPower?: number;
  maxSprintPower?: number;
  maxBrakePower?: number;
  rollConsumesEnergy?: boolean;
  rollAllowPartialPower?: boolean;
  sprintConsumesEnergy?: boolean;
  sprintAllowPartialPower?: boolean;
  brakeConsumesEnergy?: boolean;
  brakeAllowPartialPower?: boolean;
  enabled?: boolean;
}

/**
 * RollMovementModule: Movement drive capability for rolling creatures (like Speed Ball).
 * Rather than walking with foot friction, the creature exerts rotational torque
 * in the intended movement direction. When input ceases, it continues rolling freely
 * until active braking is applied.
 */
export class RollMovementModule {
  public enabled: boolean = true;

  // Linear acceleration from movement input (u/s²)
  public baseAccelerationProp: DynamicProperty;
  public sprintAccelerationProp: DynamicProperty;

  // Maximum linear rolling speed bounds (u/s)
  public maxRollSpeedProp: DynamicProperty;
  public maxSprintSpeedProp: DynamicProperty;

  // Enforce speed caps (off by default: ball accelerates endlessly with input when off)
  public enforceMaxRollSpeed: boolean = false;
  public enforceMaxSprintSpeed: boolean = false;

  // Active braking deceleration rate (u/s²) opposing current velocity
  public brakeDecelerationProp: DynamicProperty;

  // Free roll resistance when rolling without braking (u/s²)
  public freeRollResistanceProp: DynamicProperty;

  // Braking roll resistance applied to RollModule while holding brake (u/s²)
  public brakeRollResistanceProp: DynamicProperty;

  // Bounciness (0-1) applied to BounceModule while rolling vs. while braking (and auto-braking to walk)
  public rollBounceProp: DynamicProperty;
  public brakeBounceProp: DynamicProperty;

  // Anti-drift deceleration perpendicular to intended movement direction (u/s², consumes 0 energy)
  public antiDriftResistanceProp: DynamicProperty;

  // Maximum continuous power capacity sockets (Watts)
  public maxRollPowerProp: DynamicProperty;
  public maxSprintPowerProp: DynamicProperty;
  public maxBrakePowerProp: DynamicProperty;

  // Energy rationing flags
  public rollConsumesEnergy: boolean = true;
  public rollAllowPartialPower: boolean = true;
  public sprintConsumesEnergy: boolean = true;
  public sprintAllowPartialPower: boolean = true;
  public brakeConsumesEnergy: boolean = false;
  public brakeAllowPartialPower: boolean = true;

  // Live state flags
  public isRolling: boolean = false;
  public isSprinting: boolean = false;
  public isBraking: boolean = false;

  constructor(options?: RollMovementModuleOptions) {
    this.enabled = options?.enabled ?? true;

    this.baseAccelerationProp = new DynamicProperty(options?.baseAcceleration ?? 22.0);
    this.sprintAccelerationProp = new DynamicProperty(options?.sprintAcceleration ?? 45.0);

    this.maxRollSpeedProp = new DynamicProperty(options?.maxRollSpeed ?? 18.0);
    this.maxSprintSpeedProp = new DynamicProperty(options?.maxSprintSpeed ?? 32.0);

    this.enforceMaxRollSpeed = options?.enforceMaxRollSpeed ?? false;
    this.enforceMaxSprintSpeed = options?.enforceMaxSprintSpeed ?? false;

    this.brakeDecelerationProp = new DynamicProperty(options?.brakeDeceleration ?? 55.0);
    this.freeRollResistanceProp = new DynamicProperty(options?.freeRollResistance ?? 0.08);
    this.brakeRollResistanceProp = new DynamicProperty(options?.brakeRollResistance ?? 2.5);
    this.rollBounceProp = new DynamicProperty(options?.rollBounce ?? 0.85);
    this.brakeBounceProp = new DynamicProperty(options?.brakeBounce ?? 0.2);
    this.antiDriftResistanceProp = new DynamicProperty(options?.antiDriftResistance ?? 5.0);

    this.maxRollPowerProp = new DynamicProperty(options?.maxRollPower ?? 800.0);
    this.maxSprintPowerProp = new DynamicProperty(options?.maxSprintPower ?? 1800.0);
    this.maxBrakePowerProp = new DynamicProperty(options?.maxBrakePower ?? 400.0);

    this.rollConsumesEnergy = options?.rollConsumesEnergy ?? true;
    this.rollAllowPartialPower = options?.rollAllowPartialPower ?? true;
    this.sprintConsumesEnergy = options?.sprintConsumesEnergy ?? true;
    this.sprintAllowPartialPower = options?.sprintAllowPartialPower ?? true;
    this.brakeConsumesEnergy = options?.brakeConsumesEnergy ?? false;
    this.brakeAllowPartialPower = options?.brakeAllowPartialPower ?? true;
  }

  public registerProperties(registry: ObjectPropertiesRegistry): void {
    registry.add("rollBaseAcceleration", this.baseAccelerationProp.literalValue);
    registry.add("rollSprintAcceleration", this.sprintAccelerationProp.literalValue);
    registry.add("maxRollSpeed", this.maxRollSpeedProp.literalValue);
    registry.add("maxSprintRollSpeed", this.maxSprintSpeedProp.literalValue);
    registry.add("rollBrakeDeceleration", this.brakeDecelerationProp.literalValue);
    registry.add("freeRollResistance", this.freeRollResistanceProp.literalValue);
    registry.add("brakeRollResistance", this.brakeRollResistanceProp.literalValue);
    registry.add("rollBounce", this.rollBounceProp.literalValue);
    registry.add("brakeBounce", this.brakeBounceProp.literalValue);
    registry.add("antiDriftResistance", this.antiDriftResistanceProp.literalValue);
    registry.add("maxRollPower", this.maxRollPowerProp.literalValue);
    registry.add("maxSprintRollPower", this.maxSprintPowerProp.literalValue);
    registry.add("maxBrakePower", this.maxBrakePowerProp.literalValue);
  }

  public get freeRollResistance(): number {
    return this.freeRollResistanceProp.literalValue;
  }
  public set freeRollResistance(val: number) {
    this.freeRollResistanceProp.literalValue = val;
  }

  public get brakeRollResistance(): number {
    return this.brakeRollResistanceProp.literalValue;
  }
  public set brakeRollResistance(val: number) {
    this.brakeRollResistanceProp.literalValue = val;
  }

  public get rollBounce(): number {
    return this.rollBounceProp.literalValue;
  }
  public set rollBounce(val: number) {
    this.rollBounceProp.literalValue = val;
  }

  public get brakeBounce(): number {
    return this.brakeBounceProp.literalValue;
  }
  public set brakeBounce(val: number) {
    this.brakeBounceProp.literalValue = val;
  }

  public get antiDriftResistance(): number {
    return this.antiDriftResistanceProp.literalValue;
  }
  public set antiDriftResistance(val: number) {
    this.antiDriftResistanceProp.literalValue = val;
  }

  // Getters and Setters
  public get baseAcceleration(): number {
    return this.baseAccelerationProp.literalValue;
  }
  public set baseAcceleration(val: number) {
    this.baseAccelerationProp.literalValue = val;
  }

  public get sprintAcceleration(): number {
    return this.sprintAccelerationProp.literalValue;
  }
  public set sprintAcceleration(val: number) {
    this.sprintAccelerationProp.literalValue = val;
  }

  public get maxRollSpeed(): number {
    return this.maxRollSpeedProp.literalValue;
  }
  public set maxRollSpeed(val: number) {
    this.maxRollSpeedProp.literalValue = val;
  }

  public get maxSprintSpeed(): number {
    return this.maxSprintSpeedProp.literalValue;
  }
  public set maxSprintSpeed(val: number) {
    this.maxSprintSpeedProp.literalValue = val;
  }

  public get brakeDeceleration(): number {
    return this.brakeDecelerationProp.literalValue;
  }
  public set brakeDeceleration(val: number) {
    this.brakeDecelerationProp.literalValue = val;
  }

  public get maxRollPower(): number {
    return this.maxRollPowerProp.literalValue;
  }
  public set maxRollPower(val: number) {
    this.maxRollPowerProp.literalValue = val;
  }

  public get maxSprintPower(): number {
    return this.maxSprintPowerProp.literalValue;
  }
  public set maxSprintPower(val: number) {
    this.maxSprintPowerProp.literalValue = val;
  }

  public get maxBrakePower(): number {
    return this.maxBrakePowerProp.literalValue;
  }
  public set maxBrakePower(val: number) {
    this.maxBrakePowerProp.literalValue = val;
  }
}
