import { Character } from "../../character/Character.js";
import type { GameObject } from "../../engine/GameObject.js";
import type { DynamicProperty } from "../../engine/properties/DynamicProperty.js";
import type { SerializedCharacterConfig } from "../../config/WorldConfig.js";

/**
 * Isolated utility for resolving DynamicProperty sockets to canonical WorldConfig
 * property paths and constructing single-property player delta payloads.
 * Adding or renaming a module property path happens strictly in this file.
 */
export class PlayerDeltaBuilder {
  public static setNestedProperty(target: any, path: string, value: any): void {
    const parts = path.split(".");
    let curr = target;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!curr[parts[i]] || typeof curr[parts[i]] !== "object") {
        curr[parts[i]] = {};
      }
      curr = curr[parts[i]];
    }
    curr[parts[parts.length - 1]] = value;
  }

  public static resolvePropertyPath(owner: GameObject, prop: DynamicProperty, label?: string): string {
    const isChar = owner instanceof Character || (owner as any).isCharacter;
    if (isChar) {
      const char = owner as Character;
      if (char.walkingModule) {
        if (prop === char.walkingModule.maxWalkForceProp) return "walkingModule.maxWalkForce";
        if (prop === char.walkingModule.maxWalkSpeedProp) return "walkingModule.maxWalkSpeed";
        if (prop === char.walkingModule.maxSprintSpeedProp) return "walkingModule.sprintSpeed";
        if (prop === char.walkingModule.maxWalkPowerProp || prop === char.walkingModule.walkPowerCapacityProp) return "walkingModule.maxWalkPower";
        if (prop === char.walkingModule.maxSprintPowerProp || prop === char.walkingModule.sprintPowerCapacityProp) return "walkingModule.maxSprintPower";
        if (prop === char.walkingModule.airFrictionProp) return "walkingModule.airFriction";
      }
      if (char.jumpModule) {
        if (prop === char.jumpModule.jumpStrengthProp) return "jumpModule.jumpImpulse";
        if (prop === char.jumpModule.maxInitialSpeedProp) return "jumpModule.maxInitialSpeed";
      }
      if (char.jumpPowerCapacityProp && prop === char.jumpPowerCapacityProp) {
        return "jumpModule.jumpPowerCapacity";
      }
      if (char.throwModule) {
        if (prop === char.throwModule.maxPowerProp) return "throwModule.throwPowerCapacity";
        if (prop === char.throwModule.maxThrowSpeedProp) return "throwModule.maxThrowSpeed";
        if (prop === char.throwModule.maxThrowHeightProp) return "throwModule.maxThrowHeight";
      }
      if (char.pickupModule) {
        if (prop === char.pickupModule.pickupReachProp) return "pickupModule.pickupReach";
        if (prop === char.pickupModule.maxPowerProp) return "pickupModule.maxPower";
      }
      if (char.grappleModule) {
        if (prop === char.grappleModule.grappleReachProp) return "grappleModule.grappleReach";
        if (prop === char.grappleModule.shoveImpulseProp) return "grappleModule.shoveImpulse";
        if (prop === char.grappleModule.breakoutDistanceRatioProp) return "grappleModule.breakoutDistanceRatio";
        if (prop === char.grappleModule.maxPowerProp) return "grappleModule.maxPower";
      }
      if (char.climbingModule) {
        if (prop === char.climbingModule.maxClimbSpeedProp) return "climbingModule.climbSpeed";
        if (prop === char.climbingModule.maxPowerProp) return "climbingModule.maxPower";
        if (prop === char.climbingModule.maxAdhesionProp) return "climbingModule.maxAdhesion";
      }
      if (char.laserModule) {
        if (prop === char.laserModule.damageRateProp) return "laserModule.damageRate";
        if (prop === char.laserModule.thicknessProp) return "laserModule.thickness";
        if (prop === char.laserModule.maxPowerProp) return "laserModule.maxPower";
        if (prop === char.laserModule.kickbackMultiplierProp) return "laserModule.kickbackMultiplier";
      }
      if (char.meleeModule) {
        if (prop === char.meleeModule.maxForceProp) return "meleeModule.impactForce";
        if (prop === char.meleeModule.maxPowerProp) return "meleeModule.maxPower";
        if (prop === char.meleeModule.punchFrequencyProp) return "meleeModule.punchFrequency";
        if (prop === char.meleeModule.reachProp) return "meleeModule.reach";
        if (prop === char.meleeModule.widthProp) return "meleeModule.width";
      }
      if (char.telepunchModule) {
        if (prop === char.telepunchModule.startOffsetProp) return "telepunchModule.startOffset";
        if (prop === char.telepunchModule.maxRangeProp) return "telepunchModule.maxRange";
        if (prop === char.telepunchModule.waveSpeedProp) return "telepunchModule.waveSpeed";
        if (prop === char.telepunchModule.arcAngleDegProp) return "telepunchModule.arcAngleDeg";
        if (prop === char.telepunchModule.impactForceProp) return "telepunchModule.impactForce";
        if (prop === char.telepunchModule.maxPowerProp) return "telepunchModule.maxPower";
        if (prop === char.telepunchModule.frequencyProp) return "telepunchModule.frequency";
        if (prop === char.telepunchModule.damageMultiplierProp) return "telepunchModule.damageMultiplier";
        if (prop === char.telepunchModule.kickbackMultiplierProp) return "telepunchModule.kickbackMultiplier";
      }
      if (char.slamModule) {
        if (prop === char.slamModule.maxForceProp) return "slamModule.maxForce";
        if (prop === char.slamModule.maxPowerProp) return "slamModule.maxPower";
        if (prop === char.slamModule.momentumScaleProp) return "slamModule.momentumScale";
        if (prop === char.slamModule.baseRadiusProp) return "slamModule.baseRadius";
        if (prop === char.slamModule.maxRadiusProp) return "slamModule.maxRadius";
        if (prop === char.slamModule.radiusScaleProp) return "slamModule.radiusScale";
        if (prop === char.slamModule.outwardKnockbackScaleProp) return "slamModule.outwardKnockbackScale";
        if (prop === char.slamModule.upwardLaunchScaleProp) return "slamModule.upwardLaunchScale";
        if (prop === char.slamModule.damageMultiplierProp) return "slamModule.damageMultiplier";
        if (prop === char.slamModule.minTriggerHeightProp) return "slamModule.minTriggerHeight";
        if (prop === char.slamModule.groundHeightToleranceProp) return "slamModule.groundHeightTolerance";
        if (prop === char.slamModule.cooldownSecProp) return "slamModule.cooldownSec";
      }
      if (char.healthModule) {
        if (prop === char.healthModule.maxHpProp) return "healthModule.maxHp";
        if (prop === char.healthModule.currentHpProp) return "healthModule.currentHp";
        if (prop === char.healthModule.maxHealRateProp) return "healthModule.naturalHealRate";
        if (prop === char.healthModule.maxPowerProp) return "healthModule.maxPower";
        if (prop === char.healthModule.joulesPerHpProp) return "healthModule.joulesPerHp";
      }
      if (char.energyPool) {
        if (prop === char.energyPool.currentEnergyProp) return "energyPool.currentEnergy";
        if (prop === char.energyPool.maxEnergyProp) return "energyPool.energyPoolCapacity";
        if (prop === char.energyPool.currentStaminaProp) return "energyPool.currentStamina";
        if (prop === char.energyPool.maxStaminaProp) return "energyPool.staminaCapacity";
        if (prop === char.energyPool.staminaRegenRateProp) return "energyPool.staminaRegenRate";
        if (prop === char.energyPool.muscleEfficiencyProp) return "energyPool.muscleEfficiency";
      }
      if (char.wallEdgeAssistModule) {
        if (prop === char.wallEdgeAssistModule.hangDistanceProp) return "wallEdgeAssistModule.hangDistance";
      }
      if (char.rollMovementModule) {
        if (prop === char.rollMovementModule.baseAccelerationProp) return "rollMovementModule.baseAcceleration";
        if (prop === char.rollMovementModule.sprintAccelerationProp) return "rollMovementModule.sprintAcceleration";
        if (prop === char.rollMovementModule.maxRollSpeedProp) return "rollMovementModule.maxRollSpeed";
        if (prop === char.rollMovementModule.maxSprintSpeedProp) return "rollMovementModule.maxSprintSpeed";
        if (prop === char.rollMovementModule.brakeDecelerationProp) return "rollMovementModule.brakeDeceleration";
        if (prop === char.rollMovementModule.freeRollResistanceProp) return "rollMovementModule.freeRollResistance";
        if (prop === char.rollMovementModule.brakeRollResistanceProp) return "rollMovementModule.brakeRollResistance";
        if (prop === char.rollMovementModule.rollBounceProp) return "rollMovementModule.rollBounce";
        if (prop === char.rollMovementModule.brakeBounceProp) return "rollMovementModule.brakeBounce";
        if (prop === char.rollMovementModule.antiDriftResistanceProp) return "rollMovementModule.antiDriftResistance";
        if (prop === char.rollMovementModule.maxRollPowerProp) return "rollMovementModule.rollPowerCapacity";
        if (prop === char.rollMovementModule.maxSprintPowerProp) return "rollMovementModule.sprintPowerCapacity";
        if (prop === char.rollMovementModule.maxBrakePowerProp) return "rollMovementModule.brakePowerCapacity";
      }
      if (char.vomitModule) {
        if (prop === char.vomitModule.energyPerGlobProp) return "vomitModule.energyPerGlob";
        if (prop === char.vomitModule.maxBallEnergyProp) return "vomitModule.maxBallEnergy";
        if (prop === char.vomitModule.maxBallRadiusProp) return "vomitModule.maxBallRadius";
        if (prop === char.vomitModule.maxLaunchEnergyProp) return "vomitModule.maxLaunchEnergy";
        if (prop === char.vomitModule.minRemainingEnergyFloorProp) return "vomitModule.minRemainingEnergyFloor";
        if (prop === char.vomitModule.launchSpeedProp) return "vomitModule.launchSpeed";
        if (prop === char.vomitModule.launchVerticalSpeedProp) return "vomitModule.launchVerticalSpeed";
        if (prop === char.vomitModule.cooldownSecondsProp) return "vomitModule.cooldownSeconds";
        if (prop === char.vomitModule.recoilMultiplierProp) return "vomitModule.recoilMultiplier";
      }
      if (char.flightModule) {
        if (prop === char.flightModule.maxPowerProp) return "flightModule.maxPower";
        if (prop === char.flightModule.maxHorizontalSpeedProp) return "flightModule.maxHorizontalSpeed";
        if (prop === char.flightModule.maxAscentSpeedProp) return "flightModule.maxAscentSpeed";
        if (prop === char.flightModule.maxSinkSpeedProp) return "flightModule.maxSinkSpeed";
        if (prop === char.flightModule.maxFlightAltitudeProp) return "flightModule.maxFlightAltitude";
        if (prop === char.flightModule.groundAnchorRangeProp) return "flightModule.groundAnchorRange";
        if (prop === char.flightModule.stabilityProp) return "flightModule.stability";
        if (prop === char.flightModule.minEnergyProp) return "flightModule.minEnergy";
        if (prop === char.flightModule.dashHorizontalSpeedProp) return "flightModule.dashHorizontalSpeed";
        if (prop === char.flightModule.dashUpwardSpeedProp) return "flightModule.dashUpwardSpeed";
        if (prop === char.flightModule.dashMaxPowerProp) return "flightModule.dashMaxPower";
        if (prop === char.flightModule.dashCooldownSecProp) return "flightModule.dashCooldownSec";
        if (prop === char.flightModule.dashMinEnergyProp) return "flightModule.dashMinEnergy";
      }
      if (char.telekinesisModule) {
        if (prop === char.telekinesisModule.maxPowerProp) return "telekinesisModule.maxPower";
        if (prop === char.telekinesisModule.telekinesisReachProp) return "telekinesisModule.telekinesisReach";
        if (prop === char.telekinesisModule.maxMoveSpeedProp) return "telekinesisModule.maxMoveSpeed";
        if (prop === char.telekinesisModule.holdHoverHeightProp) return "telekinesisModule.holdHoverHeight";
        if (prop === char.telekinesisModule.groundAnchorRangeProp) return "telekinesisModule.groundAnchorRange";
        if (prop === char.telekinesisModule.stabilityProp) return "telekinesisModule.stability";
        if (prop === char.telekinesisModule.minEnergyProp) return "telekinesisModule.minEnergy";
      }
      if (char.colliderModule && prop === char.colliderModule.radiusProp) return "colliderRadius";
      if (char.rigidbodyModule && prop === char.rigidbodyModule.massProp) return "mass";
    }

    if (owner.rigidbodyModule && prop === owner.rigidbodyModule.massProp) return "mass";
    if (owner.colliderModule && prop === owner.colliderModule.radiusProp) return "colliderRadius";
    if (owner.frictionModule) {
      if (prop === owner.frictionModule.staticFrictionProp) return "friction";
      if (prop === owner.frictionModule.dynamicFrictionProp) return "dynamicFriction";
    }
    if (owner.bounceModule && prop === owner.bounceModule.bounceModProp) return "restitution";
    if (owner.rollModule) {
      if (prop === owner.rollModule.rollResistanceProp) return "rollResistance";
      if (prop === owner.rollModule.bumpinessProp) return "bumpiness";
    }
    if (owner.consumableModule) {
      for (const ef of owner.consumableModule.effects) {
        if (prop === ef.totalAmountProp) return `consumableModule.effects.${ef.type}.totalAmount`;
        if (prop === ef.remainingAmountProp) return `consumableModule.effects.${ef.type}.remainingAmount`;
        if (prop === ef.rateProp) return `consumableModule.effects.${ef.type}.rate`;
      }
    }
    if ((owner as any).consumeModule) {
      if (prop === (owner as any).consumeModule.consumptionSpeedMultiplierProp) return "consumeModule.consumptionSpeedMultiplier";
    }
    if (owner.gunModule) {
      if (prop === owner.gunModule.fireRateProp) return "gunModule.fireRate";
      if (prop === owner.gunModule.damagePerBulletProp) return "gunModule.damagePerBullet";
      if (prop === owner.gunModule.bulletSpeedProp) return "gunModule.bulletSpeed";
      if (prop === owner.gunModule.firingSecondsProp) return "gunModule.firingSeconds";
      if (prop === owner.gunModule.cooldownTimeProp) return "gunModule.cooldownTime";
      if (prop === owner.gunModule.cooldownDelayProp) return "gunModule.cooldownDelay";
      if (prop === owner.gunModule.bulletMassProp) return "gunModule.bulletMass";
      if (prop === owner.gunModule.turnSpeedProp) return "gunModule.turnSpeed";
      if (prop === owner.gunModule.aimToleranceProp) return "gunModule.aimTolerance";
    }
    if (owner.damageAuraModule) {
      if (prop === owner.damageAuraModule.damageRadiusProp) return "damageAuraModule.damageRadius";
      if (prop === owner.damageAuraModule.damageRateProp) return "damageAuraModule.damageRate";
    }
    if (owner.damageSolverModule) {
      if (prop === owner.damageSolverModule.impactSusceptibilityProp) return "damageSolverModule.impactSusceptibility";
      if (prop === owner.damageSolverModule.piercingMultiplierProp) return "damageSolverModule.piercingMultiplier";
      if (prop === owner.damageSolverModule.damageThresholdHpProp) return "damageSolverModule.minShockThreshold";
      if (prop === owner.damageSolverModule.selfImpactWeightProp) return "damageSolverModule.selfImpactWeight";
    }

    if (prop.referenceKey && prop.referenceKey.trim().length > 0) {
      return prop.referenceKey.trim();
    }

    if (label) {
      const l = label.trim().toLowerCase();
      if (l.includes("walk force")) return "walkingModule.maxWalkForce";
      if (l.includes("walk speed")) return "walkingModule.maxWalkSpeed";
      if (l.includes("sprint speed")) return "walkingModule.sprintSpeed";
      if (l.includes("walk power")) return "walkingModule.maxWalkPower";
      if (l.includes("sprint power")) return "walkingModule.maxSprintPower";
      if (l.includes("air control") || l.includes("walk in air")) return "walkingModule.walkInAir";
      if (l.includes("air fric")) return "walkingModule.airFriction";
      if (l.includes("can sprint")) return "walkingModule.canSprint";
      if (l.includes("jump impulse") || l.includes("jump strength")) return "jumpModule.jumpImpulse";
      if (l.includes("takeoff speed")) return "jumpModule.maxInitialSpeed";
      if (l.includes("jump power")) return "jumpModule.jumpPowerCapacity";
      if (l.includes("throw speed") || l.includes("throw force")) return "throwModule.maxThrowSpeed";
      if (l.includes("throw height")) return "throwModule.maxThrowHeight";
      if (l.includes("throw power") || l.includes("throw wattage")) return "throwModule.throwPowerCapacity";
      if (l.includes("pickup reach")) return "pickupModule.pickupReach";
      if (l.includes("pickup power")) return "pickupModule.maxPower";
      if (l.includes("climb speed")) return "climbingModule.climbSpeed";
      if (l.includes("climb power")) return "climbingModule.maxPower";
      if (l.includes("sideways climb") || l.includes("horizontal climb")) return "climbingModule.horizontalClimbMultiplier";
      if (l.includes("adhesion")) return "climbingModule.wallAdhesionRange";
      if (l.includes("laser max power") || l.includes("power rating")) return "laserModule.maxPower";
      if (l.includes("beam range") || l.includes("laser range")) return "laserModule.maxRange";
      if (l.includes("beam damage") || l.includes("laser damage")) return "laserModule.damageRate";
      if (l.includes("beam width") || l.includes("beam thickness") || l.includes("laser thickness")) return "laserModule.thickness";
      if (l.includes("laser kickback")) return "laserModule.kickbackMultiplier";
      if (l.includes("ground punch force")) return "slamModule.maxForce";
      if (l.includes("max slam power")) return "slamModule.maxPower";
      if (l.includes("momentum contribution")) return "slamModule.momentumScale";
      if (l.includes("base radius")) return "slamModule.baseRadius";
      if (l.includes("max radius")) return "slamModule.maxRadius";
      if (l.includes("radius impact scaling")) return "slamModule.radiusScale";
      if (l.includes("outward knockback scale")) return "slamModule.outwardKnockbackScale";
      if (l.includes("upward pop scale")) return "slamModule.upwardLaunchScale";
      if (l.includes("min fall height to arm")) return "slamModule.minTriggerHeight";
      if (l.includes("shockwave height tolerance")) return "slamModule.groundHeightTolerance";
      if (l.includes("punch force") || l.includes("attack force")) return "meleeModule.impactForce";
      if (l.includes("attack power") || l.includes("punch power") || l.includes("melee max power")) return "meleeModule.maxPower";
      if (l.includes("punch freq") || l.includes("attack freq")) return "meleeModule.punchFrequency";
      if (l.includes("punch reach") || l.includes("attack reach")) return "meleeModule.reach";
      if (l.includes("attack width") || l.includes("punch width")) return "meleeModule.width";
      if (l.includes("focal start offset")) return "telepunchModule.startOffset";
      if (l.includes("max wave reach")) return "telepunchModule.maxRange";
      if (l.includes("wave speed")) return "telepunchModule.waveSpeed";
      if (l.includes("radiating arc angle")) return "telepunchModule.arcAngleDeg";
      if (l.includes("outward wave force")) return "telepunchModule.impactForce";
      if (l.includes("max wave power")) return "telepunchModule.maxPower";
      if (l.includes("wave frequency")) return "telepunchModule.frequency";
      if (l.includes("damage shock multiplier")) return "telepunchModule.damageMultiplier";
      if (l.includes("kickback multiplier")) return "telepunchModule.kickbackMultiplier";
      if (l.includes("current hp") || l.includes("current health")) return "healthModule.currentHp";
      if (l.includes("max hp") || l.includes("max health")) return "healthModule.maxHp";
      if (l.includes("heal rate") || l.includes("natural heal")) return "healthModule.naturalHealRate";
      if (l.includes("health power") || l.includes("heal power")) return "healthModule.maxPower";
      if (l.includes("energy cost per hp") || l.includes("joules/hp") || l.includes("joule per hp") || l.includes("hp per joule")) return "healthModule.joulesPerHp";
      if (l.includes("current stamina")) return "energyPool.currentStamina";
      if (l.includes("stamina cap")) return "energyPool.staminaCapacity";
      if (l.includes("stamina regen")) return "energyPool.staminaRegenRate";
      if (l.includes("current energy")) return "energyPool.currentEnergy";
      if (l.includes("energy capacity") || l.includes("calorie")) return "energyPool.energyPoolCapacity";
      if (l.includes("max power out")) return "energyPool.maxPowerOutput";
      if (l.includes("muscle") || l.includes("metabolic eff")) return "energyPool.muscleEfficiency";
      if (l.includes("edge assist") || l.includes("hang radius")) return "wallEdgeAssistModule.hangDistance";
      if (l.includes("min / base barf ball energy")) return "vomitModule.energyPerGlob";
      if (l.includes("max barf ball energy")) return "vomitModule.maxBallEnergy";
      if (l.includes("max barf ball radius")) return "vomitModule.maxBallRadius";
      if (l.includes("max launch velocity energy")) return "vomitModule.maxLaunchEnergy";
      if (l.includes("min remaining energy floor")) return "vomitModule.minRemainingEnergyFloor";
      if (l.includes("recoil multiplier")) return "vomitModule.recoilMultiplier";
      if (l.includes("cooldown (s)") && isChar && (owner as Character).vomitModule && !(owner as Character).slamModule) {
        return "vomitModule.cooldownSeconds";
      }
      if (l.includes("mass")) return "mass";
      if (l.includes("strength")) return "strength";
      if (l.includes("collider radius")) return "colliderRadius";
      if (l.includes("friction")) return "friction";
      if (l.includes("bounciness") || l.includes("restitution")) return "restitution";
      if (l.includes("roll resist")) return "rollResistance";
    }

    return label || "prop";
  }

  public static buildSinglePropertyPlayerDelta(propKey: string, value: any): SerializedCharacterConfig {
    const norm = (propKey || "").trim();
    let canonical = norm;
    const aliasMap: Record<string, string> = {
      walkInAir: "walkingModule.walkInAir",
      "Air Control (Walk in Air)": "walkingModule.walkInAir",
      canSprint: "walkingModule.canSprint",
      "Can Sprint": "walkingModule.canSprint",
      "Can Sprint (Shift / Gamepad)": "walkingModule.canSprint",
      walkConsumesEnergy: "walkingModule.walkConsumesEnergy",
      "Walk Consumes Energy": "walkingModule.walkConsumesEnergy",
      walkAllowPartialPower: "walkingModule.walkAllowPartialPower",
      sprintConsumesEnergy: "walkingModule.sprintConsumesEnergy",
      "Sprint Consumes Energy": "walkingModule.sprintConsumesEnergy",
      sprintAllowPartialPower: "walkingModule.sprintAllowPartialPower",
      maxWalkForce: "walkingModule.maxWalkForce",
      walkForce: "walkingModule.maxWalkForce",
      "Max Walk Force (N)": "walkingModule.maxWalkForce",
      maxWalkSpeed: "walkingModule.maxWalkSpeed",
      walkSpeed: "walkingModule.maxWalkSpeed",
      "Max Walk Speed (u/s)": "walkingModule.maxWalkSpeed",
      sprintSpeed: "walkingModule.sprintSpeed",
      maxSprintSpeed: "walkingModule.sprintSpeed",
      "Max Sprint Speed (u/s)": "walkingModule.sprintSpeed",
      walkPowerCapacity: "walkingModule.maxWalkPower",
      maxWalkPower: "walkingModule.maxWalkPower",
      "Max Walk Power (Watts)": "walkingModule.maxWalkPower",
      sprintPowerCapacity: "walkingModule.maxSprintPower",
      maxSprintPower: "walkingModule.maxSprintPower",
      "Max Sprint Power (Watts)": "walkingModule.maxSprintPower",
      airFriction: "walkingModule.airFriction",
      jumpImpulse: "jumpModule.jumpImpulse",
      jumpStrength: "jumpModule.jumpImpulse",
      "Jump Impulse (N·s)": "jumpModule.jumpImpulse",
      "Jump Strength (N·s)": "jumpModule.jumpImpulse",
      maxInitialSpeed: "jumpModule.maxInitialSpeed",
      "Max Takeoff Speed (u/s)": "jumpModule.maxInitialSpeed",
      jumpPowerCapacity: "jumpModule.jumpPowerCapacity",
      maxJumpPower: "jumpModule.jumpPowerCapacity",
      "Max Jump Power (Watts)": "jumpModule.jumpPowerCapacity",
      jumpConsumesEnergy: "jumpModule.jumpConsumesEnergy",
      jumpAllowPartialPower: "jumpModule.jumpAllowPartialPower",
      jumpRequireNonPositiveVelocity: "jumpModule.jumpRequireNonPositiveVelocity",
      throwForce: "throwModule.maxThrowSpeed",
      maxThrowSpeed: "throwModule.maxThrowSpeed",
      "Max Throw Speed (u/s)": "throwModule.maxThrowSpeed",
      maxThrowHeight: "throwModule.maxThrowHeight",
      "Max Throw Height (u)": "throwModule.maxThrowHeight",
      throwPowerCapacity: "throwModule.throwPowerCapacity",
      maxPower: "throwModule.throwPowerCapacity",
      maxThrowPower: "throwModule.throwPowerCapacity",
      throwWattage: "throwModule.throwPowerCapacity",
      "Max Throw Power (Watts)": "throwModule.throwPowerCapacity",
      throwConsumesEnergy: "throwModule.consumesEnergy",
      pickupReach: "pickupModule.pickupReach",
      "Pickup Reach (3D) (u)": "pickupModule.pickupReach",
      maxPickupPower: "pickupModule.maxPower",
      pickupPowerCapacity: "pickupModule.maxPower",
      "Max Pickup Power (Watts)": "pickupModule.maxPower",
      pickupConsumesEnergy: "pickupModule.consumesEnergy",
      pickupAllowPartialPower: "pickupModule.allowPartialPower",
      climbSpeed: "climbingModule.climbSpeed",
      "Max Climb Speed (u/s)": "climbingModule.climbSpeed",
      climbPowerCapacity: "climbingModule.maxPower",
      maxClimbPower: "climbingModule.maxPower",
      "Max Climb Power (Watts)": "climbingModule.maxPower",
      climbConsumesEnergy: "climbingModule.consumesEnergy",
      climbAllowPartialPower: "climbingModule.allowPartialPower",
      horizontalClimbMultiplier: "climbingModule.horizontalClimbMultiplier",
      wallAdhesionRange: "climbingModule.wallAdhesionRange",
      maxHp: "healthModule.maxHp",
      "Max Health (HP)": "healthModule.maxHp",
      naturalHealRate: "healthModule.naturalHealRate",
      "Natural Heal Rate (HP/s)": "healthModule.naturalHealRate",
      healthMaxPower: "healthModule.maxPower",
      healthConsumesEnergy: "healthModule.consumesEnergy",
      healthAllowPartialPower: "healthModule.allowPartialPower",
      joulesPerHp: "healthModule.joulesPerHp",
      "Energy Cost per HP (Joules/HP)": "healthModule.joulesPerHp",
      hpPerJoule: "healthModule.joulesPerHp",
      "Healing Efficiency (HP/Joule)": "healthModule.joulesPerHp",
      laserMaxPower: "laserModule.maxPower",
      laserPowerCapacity: "laserModule.maxPower",
      laserMaxRange: "laserModule.maxRange",
      laserDamageRate: "laserModule.damageRate",
      laserThickness: "laserModule.thickness",
      laserKickbackMultiplier: "laserModule.kickbackMultiplier",
      "Laser Kickback Multiplier (×)": "laserModule.kickbackMultiplier",
      laserConsumesEnergy: "laserModule.consumesEnergy",
      laserAllowPartialPower: "laserModule.allowPartialPower",
      meleeImpactForce: "meleeModule.impactForce",
      meleeMaxPower: "meleeModule.maxPower",
      meleePunchFrequency: "meleeModule.punchFrequency",
      meleeReach: "meleeModule.reach",
      meleeWidth: "meleeModule.width",
      meleeConsumesEnergy: "meleeModule.consumesEnergy",
      telepunchStartOffset: "telepunchModule.startOffset",
      telepunchMaxRange: "telepunchModule.maxRange",
      telepunchWaveSpeed: "telepunchModule.waveSpeed",
      telepunchArcAngleDeg: "telepunchModule.arcAngleDeg",
      telepunchImpactForce: "telepunchModule.impactForce",
      telepunchMaxPower: "telepunchModule.maxPower",
      telepunchFrequency: "telepunchModule.frequency",
      telepunchDamageMultiplier: "telepunchModule.damageMultiplier",
      telepunchKickbackMultiplier: "telepunchModule.kickbackMultiplier",
      telepunchConsumesEnergy: "telepunchModule.consumesEnergy",
      slamMaxForce: "slamModule.maxForce",
      slamMaxPower: "slamModule.maxPower",
      slamMomentumScale: "slamModule.momentumScale",
      slamBaseRadius: "slamModule.baseRadius",
      slamMaxRadius: "slamModule.maxRadius",
      slamRadiusScale: "slamModule.radiusScale",
      slamOutwardKnockbackScale: "slamModule.outwardKnockbackScale",
      slamUpwardLaunchScale: "slamModule.upwardLaunchScale",
      slamDamageMultiplier: "slamModule.damageMultiplier",
      slamMinTriggerHeight: "slamModule.minTriggerHeight",
      slamGroundHeightTolerance: "slamModule.groundHeightTolerance",
      slamCooldownSec: "slamModule.cooldownSec",
      slamConsumesEnergy: "slamModule.consumesEnergy",
      slamAllowPartialPower: "slamModule.allowPartialPower",
      consumptionSpeedMultiplier: "consumeModule.consumptionSpeedMultiplier",
      "Consumption Speed Multiplier (x)": "consumeModule.consumptionSpeedMultiplier",
      "Consumption Speed Multiplier": "consumeModule.consumptionSpeedMultiplier",
      meleeAllowPartialPower: "meleeModule.allowPartialPower",
      currentHp: "healthModule.currentHp",
      "Current Health (HP)": "healthModule.currentHp",
      currentStamina: "energyPool.currentStamina",
      "Current Stamina (Joules)": "energyPool.currentStamina",
      "Current Stamina (J)": "energyPool.currentStamina",
      staminaCapacity: "energyPool.staminaCapacity",
      "Stamina Capacity (J)": "energyPool.staminaCapacity",
      staminaRegenRate: "energyPool.staminaRegenRate",
      "Stamina Regen Rate (W)": "energyPool.staminaRegenRate",
      regenStaminaWhileUsingEnergy: "energyPool.regenStaminaWhileUsingEnergy",
      recoveryThresholdRatio: "energyPool.recoveryThresholdRatio",
      lowEnergyWarningEnabled: "energyPool.lowEnergyWarningEnabled",
      lowEnergyWarningPercent: "energyPool.lowEnergyWarningPercent",
      currentEnergy: "energyPool.currentEnergy",
      "Current Energy (J)": "energyPool.currentEnergy",
      energyPoolCapacity: "energyPool.energyPoolCapacity",
      "Energy Pool (Calorie) Capacity (J)": "energyPool.energyPoolCapacity",
      maxPowerOutput: "energyPool.maxPowerOutput",
      muscleEfficiency: "energyPool.muscleEfficiency",
      "Muscle Metabolic Efficiency (Ratio)": "energyPool.muscleEfficiency",
      assistRadius: "wallEdgeAssistModule.hangDistance",
      hangDistance: "wallEdgeAssistModule.hangDistance",
      "Edge Assist Radius (u)": "wallEdgeAssistModule.hangDistance",
      "rollMovementModule.rollConsumesEnergy": "rollMovementModule.consumesEnergy",
      "rollMovementModule.rollAllowPartialPower": "rollMovementModule.allowPartialPower",
      vomitEnergyPerGlob: "vomitModule.energyPerGlob",
      "Min / Base Barf Ball Energy (J)": "vomitModule.energyPerGlob",
      vomitMaxBallEnergy: "vomitModule.maxBallEnergy",
      "Max Barf Ball Energy Cap (J)": "vomitModule.maxBallEnergy",
      vomitMaxBallRadius: "vomitModule.maxBallRadius",
      "Max Barf Ball Radius (u)": "vomitModule.maxBallRadius",
      vomitMaxLaunchEnergy: "vomitModule.maxLaunchEnergy",
      "Max Launch Velocity Energy Cap (J)": "vomitModule.maxLaunchEnergy",
      vomitLaunchConsumesEnergy: "vomitModule.launchConsumesEnergy",
      vomitMinRemainingEnergyFloor: "vomitModule.minRemainingEnergyFloor",
      "Min Remaining Energy Floor (J)": "vomitModule.minRemainingEnergyFloor",
      vomitLaunchSpeed: "vomitModule.launchSpeed",
      vomitLaunchVerticalSpeed: "vomitModule.launchVerticalSpeed",
      vomitCooldownSeconds: "vomitModule.cooldownSeconds",
      "Cooldown (s)": "vomitModule.cooldownSeconds",
      vomitRecoilMultiplier: "vomitModule.recoilMultiplier",
      "Recoil Multiplier (×)": "vomitModule.recoilMultiplier",
    };

    if (aliasMap[norm]) {
      canonical = aliasMap[norm];
    }

    const res: any = {};
    if (canonical.includes(".")) {
      PlayerDeltaBuilder.setNestedProperty(res, canonical, value);
    } else {
      res[canonical] = value;
    }
    return res;
  }
}

