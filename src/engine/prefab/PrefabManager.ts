import { GameObject } from "../GameObject.js";
import { ConsumableModule } from "../ConsumableModule.js";
import { RollModule } from "../RollModule.js";
import { GunModule } from "../GunModule.js";
import { Prefab } from "./Prefab.js";
import { Arena } from "../Arena.js";
import { Character } from "../../character/Character.js";
import { VomitCapability } from "../../character/capabilities/VomitCapability.js";
import {
  SerializedPrefabConfig,
  SerializedCharacterConfig,
  deserializeGameObject,
  serializePrefab,
  applyCharacterConfig,
} from "../../config/WorldConfig.js";
import {
  DefaultControlSchema,
  SkyKestrelControlSchema,
  SpeedBallControlSchema,
  HunterControlSchema,
  GamepadHybridSchema,
} from "../../input/schema/presets/DefaultControlSchemas.js";

export const BARF_BALL_PREFAB_ID = "prefab_barf_ball";

export const DEFAULT_CHARACTER_ICONS: Record<string, string> = {
  prefab_player: "☢️",
  prefab_speed_ball: "🛞",
  prefab_grower_character: "💪",
  prefab_flyer_character: "🪄",
};

const LEGACY_CHARACTER_ICONS: Record<string, Set<string>> = {
  prefab_player: new Set(["🐐"]),
  prefab_speed_ball: new Set(["⚡"]),
  prefab_grower_character: new Set(["🧬", "🦖"]),
  prefab_flyer_character: new Set(["🦅"]),
};

/**
 * Resolves the display emoji icon for a character based on its prefab or active capability modules.
 */
export function resolveCharacterIcon(char: Character, pm?: PrefabManager): string {
  if (char.prefabId) {
    const prefab = pm?.get(char.prefabId);
    if (prefab?.icon && !LEGACY_CHARACTER_ICONS[char.prefabId]?.has(prefab.icon)) {
      return prefab.icon;
    }
    if (DEFAULT_CHARACTER_ICONS[char.prefabId]) {
      return DEFAULT_CHARACTER_ICONS[char.prefabId];
    }
    if (prefab?.icon) {
      return prefab.icon;
    }
  }
  if (char.rollMovementModule?.enabled) return DEFAULT_CHARACTER_ICONS.prefab_speed_ball;
  if (char.energyGrowthModule?.enabled) return DEFAULT_CHARACTER_ICONS.prefab_grower_character;
  if (char.flightModule?.enabled || char.telekinesisModule?.enabled) {
    return DEFAULT_CHARACTER_ICONS.prefab_flyer_character;
  }
  return DEFAULT_CHARACTER_ICONS.prefab_player;
}

export class PrefabManager {
  private prefabs: Map<string, Prefab> = new Map();
  private onPrefabChangedCallbacks: Set<() => void> = new Set();

  constructor() {
    this.initDefaultPrefabs();
  }

  private initDefaultPrefabs(): void {
    // 🍏 Default "Apple" food prefab matching original green apple stats
    const appleArchetype = new GameObject({
      id: "archetype_apple",
      name: "Apple",
      position: { x: 0, y: 0, z: 0 },
      color: "#22c55e",
      visualShape: "circle",
      mass: 0.35,
      colliderRadius: 0.25,
      bounceMod: 0.2,
      hasGravity: true,
      hasVerticalPosition: true,
      consumableModule: new ConsumableModule({
        tag: "food",
        effects: [
          { type: "energy", totalAmount: 4000, remainingAmount: 4000, rate: 800 },
          { type: "stamina", totalAmount: 5000, remainingAmount: 5000, rate: 1000 },
        ],
        minScaleFloor: 0.35,
        minRadiusFloor: 0.12,
      }),
    });

    const applePrefab = new Prefab({
      id: "prefab_apple",
      name: "Apple",
      icon: "🍏",
      archetype: appleArchetype,
    });

    this.prefabs.set(applePrefab.id, applePrefab);

    // 💖 King of the Hill "Super Apple" prefab: unlimited hot pink apple yielding 2,000 J/sec
    const superAppleArchetype = new GameObject({
      id: "archetype_super_apple",
      name: "Super Apple",
      position: { x: 0, y: 0, z: 0 },
      color: "#ff1493",
      visualShape: "circle",
      mass: 0.45,
      colliderRadius: 0.30,
      bounceMod: 0.2,
      hasGravity: true,
      hasVerticalPosition: true,
      consumableModule: new ConsumableModule({
        tag: "food",
        unlimited: true,
        effects: [
          { type: "energy", totalAmount: 10000, remainingAmount: 10000, rate: 2000 },
          { type: "stamina", totalAmount: 10000, remainingAmount: 10000, rate: 2500 },
        ],
        minScaleFloor: 1.0,
        minRadiusFloor: 0.30,
      }),
    });

    const superApplePrefab = new Prefab({
      id: "prefab_super_apple",
      name: "Super Apple",
      icon: "💖",
      archetype: superAppleArchetype,
    });

    this.prefabs.set(superApplePrefab.id, superApplePrefab);

    // 🩹 Default "Medpack" HP-only consumable prefab (white box with red cross)
    const medpackArchetype = new GameObject({
      id: "archetype_medpack",
      name: "Medpack",
      position: { x: 0, y: 0, z: 0 },
      color: "#ffffff",
      visualShape: "box",
      mass: 0.45,
      colliderRadius: 0.26,
      bounceMod: 0.15,
      hasGravity: true,
      hasVerticalPosition: true,
      consumableModule: new ConsumableModule({
        tag: "medpack",
        effects: [
          { type: "health", totalAmount: 100, remainingAmount: 100, rate: 25 },
        ],
        minScaleFloor: 0.40,
        minRadiusFloor: 0.13,
      }),
    });

    const medpackPrefab = new Prefab({
      id: "prefab_medpack",
      name: "Medpack",
      icon: "🩹",
      archetype: medpackArchetype,
    });

    this.prefabs.set(medpackPrefab.id, medpackPrefab);

    // 🤮 Default "Barf Ball" consumable projectile prefab (dynamically sized/energized when vomited)
    const barfBallArchetype = new GameObject({
      id: "archetype_barf_ball",
      name: "Barf Ball",
      position: { x: 0, y: 0, z: 0 },
      color: "#65a30d",
      visualShape: "circle",
      mass: 0.55,
      colliderRadius: 0.25,
      staticGroundFrictionMod: 0.42,
      dynamicGroundFrictionMod: 0.42,
      bounceMod: 0.25,
      hasVerticalVelocity: true,
      hasGravity: true,
      hasVerticalPosition: true,
      rollModule: new RollModule({
        rollResistance: 0.25,
        enabled: true,
        bumpyRollEnabled: true,
        bumpiness: 0.65,
      }),
      consumableModule: new ConsumableModule({
        tag: "vomit",
        effects: [
          { type: "energy", totalAmount: 4000, remainingAmount: 4000, rate: 900 },
        ],
        minScaleFloor: 0.25,
        minRadiusFloor: 0.12,
        enabled: true,
      }),
    });
    if (barfBallArchetype.bounceModule) {
      barfBallArchetype.bounceModule.verticalBounce = true;
    }
    if (barfBallArchetype.consumableModule) {
      barfBallArchetype.consumableModule.initialColliderRadius = 0.25;
    }

    const barfBallPrefab = new Prefab({
      id: BARF_BALL_PREFAB_ID,
      name: "Barf Ball",
      icon: "🤮",
      archetype: barfBallArchetype,
    });

    this.prefabs.set(barfBallPrefab.id, barfBallPrefab);

    // 🪨 Default "Stone" prefab: dense, rigid rock with low bounce that inflicts high impact damage when thrown
    const stoneArchetype = new GameObject({
      id: "archetype_stone",
      name: "Stone",
      position: { x: 0, y: 0, z: 0 },
      color: "#78716c",
      visualShape: "circle",
      mass: 0.85,
      colliderRadius: 0.22,
      bounceMod: 0.15,
      hasGravity: true,
      hasVerticalPosition: true,
      rollModule: new RollModule({
        rollResistance: 0.45,
        bumpyRollEnabled: true,
        bumpiness: 0.28,
      }),
    });

    const stonePrefab = new Prefab({
      id: "prefab_stone",
      name: "Stone",
      icon: "🪨",
      archetype: stoneArchetype,
    });

    this.prefabs.set(stonePrefab.id, stonePrefab);

    // 🔫 "Tactical Pistol" Gun prefab: punchy semi-auto sidearm
    const pistolArchetype = new GameObject({
      id: "archetype_pistol",
      name: "Tactical Pistol",
      position: { x: 0, y: 0, z: 0 },
      color: "#475569",
      visualShape: "box",
      mass: 0.65,
      colliderRadius: 0.22,
      bounceMod: 0.15,
      hasGravity: true,
      hasVerticalPosition: true,
      gunModule: new GunModule({
        fireRate: 4.0,
        damagePerBullet: 25.0,
        bulletSpeed: 32.0,
        firingSeconds: 2.0,
        cooldownTime: 1.2,
        bulletMass: 0.08,
        gunLength: 0.55,
        gunWidth: 0.22,
        bulletColor: "#f59e0b",
      }),
    });

    const pistolPrefab = new Prefab({
      id: "prefab_pistol",
      name: "Tactical Pistol",
      icon: "🔫",
      archetype: pistolArchetype,
    });
    this.prefabs.set(pistolPrefab.id, pistolPrefab);

    // ⚡ "Rapid Blaster" Gun prefab: high fire rate automatic blaster
    const blasterArchetype = new GameObject({
      id: "archetype_blaster",
      name: "Rapid Blaster",
      position: { x: 0, y: 0, z: 0 },
      color: "#0284c7",
      visualShape: "box",
      mass: 0.55,
      colliderRadius: 0.22,
      bounceMod: 0.15,
      hasGravity: true,
      hasVerticalPosition: true,
      gunModule: new GunModule({
        fireRate: 10.0,
        damagePerBullet: 12.0,
        bulletSpeed: 50.0,
        firingSeconds: 3.0,
        cooldownTime: 1.8,
        cooldownDelay: 0.4,
        bulletMass: 0.04,
        turnSpeed: 22,
        aimTolerance: 0.15,
        gunLength: 0.60,
        gunWidth: 0.24,
        bulletColor: "#38bdf8",
      }),
    });

    const blasterPrefab = new Prefab({
      id: "prefab_blaster",
      name: "Rapid Blaster",
      icon: "⚡",
      archetype: blasterArchetype,
    });
    this.prefabs.set(blasterPrefab.id, blasterPrefab);

    // 🐐 Default "Laser Goat" character prefab
    const playerArchetype = new Character({
      id: "archetype_player",
      name: "Laser Goat",
      color: "#f59e0b",
      colliderRadius: 0.42,
      mass: 1.35,
      strength: 1.0,
    });
    applyCharacterConfig(playerArchetype, {
      id: "archetype_player",
      name: "Laser Goat",
      prefabId: "prefab_player",
      color: "#f59e0b",
      mass: 1.35,
      colliderRadius: 0.42,
      bounceMod: 0.15,
      verticalBounce: false,
      bounceModule: { enabled: true, bounceMod: 0.15, verticalBounce: false },
      hasHealth: true,
      healthModule: {
        enabled: true,
        maxHp: 115,
        currentHp: 115,
        naturalHealRate: 2.5,
        joulesPerHp: 70,
        hpPerJoule: 70,
        maxPower: 400,
        consumesEnergy: true,
        allowPartialPower: true,
      },
      hasDamageSolverModule: true,
      damageSolverModule: {
        enabled: true,
        impactSusceptibility: 0.9,
        piercingMultiplier: 0.95,
        minShockThreshold: 4,
        selfImpactWeight: 0,
      },
      hasEnergyPool: true,
      energyPool: {
        enabled: true,
        staminaCapacity: 9000,
        currentStamina: 9000,
        staminaRegenRate: 1200,
        regenStaminaWhileUsingEnergy: true,
        energyPoolCapacity: 22000,
        currentEnergy: 22000,
        muscleEfficiency: 0.25,
        infiniteEnergy: false,
        debugAutoRefillOnEmpty: false,
        lowEnergyWarningEnabled: true,
        lowEnergyWarningPercent: 10,
      },
      hasLaser: true,
      laserModule: {
        enabled: true,
        maxRange: 15,
        damageRate: 45,
        thickness: 0.42,
        maxPower: 2500,
        allowPartialPower: true,
      },
      hasClimbing: true,
      climbingModule: {
        enabled: true,
        climbSpeed: 4.8,
        maxAdhesion: 28,
        maxPower: 750,
        horizontalClimb: true,
        consumesEnergy: true,
        allowPartialPower: true,
      },
      hasWalking: true,
      walkingModule: {
        enabled: true,
        maxWalkForce: 40,
        maxWalkSpeed: 5.8,
        sprintSpeed: 9.2,
        maxWalkPower: 320,
        maxSprintPower: 650,
        canSprint: true,
        walkInAir: true,
        walkConsumesEnergy: false,
        walkAllowPartialPower: false,
        sprintConsumesEnergy: true,
        sprintAllowPartialPower: true,
        airFriction: 1,
      },
      hasJump: true,
      jumpModule: {
        enabled: true,
        jumpImpulse: 21,
        maxInitialSpeed: 10.5,
        jumpPowerCapacity: 1100,
        jumpConsumesEnergy: true,
        jumpAllowPartialPower: false,
        jumpRequireNonPositiveVelocity: true,
      },
      hasMelee: true,
      meleeModule: {
        enabled: true,
        impactForce: 95,
        maxPower: 450,
        punchFrequency: 2.2,
        reach: 1.1,
        width: 0.75,
        consumesEnergy: false,
        allowPartialPower: true,
      },
      hasThrow: true,
      throwModule: {
        enabled: true,
        throwForce: 28,
        throwPowerCapacity: 750,
        maxPower: 750,
        maxThrowSpeed: 28,
        maxThrowHeight: 5,
        consumesEnergy: true,
      },
      hasGrapple: true,
      grappleModule: {
        enabled: true,
        grappleReach: 1.25,
        shoveImpulse: 14,
        breakoutDistanceRatio: 1.4,
        maxPower: 700,
        consumesEnergy: true,
        allowPartialPower: false,
      },
      hasConsume: true,
      consumeModule: {
        enabled: true,
        consumptionSpeedMultiplier: 2,
        acceptedTags: ["food"],
      },
    });
    if (playerArchetype.energyPool) {
      playerArchetype.energyPool.baseMaxEnergyProp.set(22000, playerArchetype.properties);
      playerArchetype.energyPool.baseMaxStaminaProp.set(9000, playerArchetype.properties);
    }

    const playerPrefab = new Prefab({
      id: "prefab_player",
      name: "Laser Goat",
      icon: "☢️",
      archetype: playerArchetype,
    });

    playerArchetype.prefabId = "prefab_player";
    playerArchetype.controlSchema = JSON.parse(JSON.stringify(DefaultControlSchema));
    playerPrefab.controlSchema = JSON.parse(JSON.stringify(DefaultControlSchema));
    this.prefabs.set(playerPrefab.id, playerPrefab);

    // ⚡ Default "Speed Ball" character prefab
    const speedBallArchetype = new Character({
      id: "archetype_speed_ball",
      name: "Speed Ball",
      color: "#38bdf8",
      colliderRadius: 0.44,
      mass: 2.2,
      strength: 1.0,
    });
    applyCharacterConfig(speedBallArchetype, {
      id: "archetype_speed_ball",
      name: "Speed Ball",
      prefabId: "prefab_speed_ball",
      color: "#38bdf8",
      mass: 2.2,
      colliderRadius: 0.44,
      bounceMod: 0.85,
      verticalBounce: true,
      bounceModule: { enabled: true, bounceMod: 0.85, verticalBounce: true },
      hasHealth: true,
      healthModule: {
        enabled: true,
        maxHp: 120,
        currentHp: 120,
        naturalHealRate: 2.0,
        joulesPerHp: 75,
        hpPerJoule: 75,
        maxPower: 400,
        consumesEnergy: true,
        allowPartialPower: true,
      },
      hasDamageSolverModule: true,
      damageSolverModule: {
        enabled: true,
        impactSusceptibility: 0.75,
        piercingMultiplier: 1.15,
        minShockThreshold: 7,
        selfImpactWeight: 0,
      },
      hasEnergyPool: true,
      energyPool: {
        enabled: true,
        staminaCapacity: 14000,
        currentStamina: 14000,
        staminaRegenRate: 1350,
        regenStaminaWhileUsingEnergy: true,
        energyPoolCapacity: 24000,
        currentEnergy: 24000,
        muscleEfficiency: 0.25,
        infiniteEnergy: false,
        debugAutoRefillOnEmpty: false,
        lowEnergyWarningEnabled: true,
        lowEnergyWarningPercent: 10,
      },
      hasRollModule: true,
      rollModule: {
        enabled: true,
        rollResistance: 0.06,
        bumpyRollEnabled: false,
        bumpiness: 0,
      },
      hasRollMovement: true,
      rollMovementModule: {
        enabled: true,
        baseAcceleration: 24,
        sprintAcceleration: 48,
        maxRollSpeed: 18,
        maxSprintSpeed: 28,
        enforceMaxRollSpeed: true,
        enforceMaxSprintSpeed: true,
        brakeDeceleration: 60,
        freeRollResistance: 0.06,
        brakeRollResistance: 30,
        rollBounce: 0.85,
        brakeBounce: 0.2,
        antiDriftResistance: 11,
        rollPowerCapacity: 700,
        sprintPowerCapacity: 1700,
        brakePowerCapacity: 400,
        consumesEnergy: true,
        allowPartialPower: true,
        sprintConsumesEnergy: true,
        sprintAllowPartialPower: true,
        brakeConsumesEnergy: false,
        brakeAllowPartialPower: true,
      },
      hasLocomotionStance: true,
      locomotionStanceModule: {
        enabled: true,
        activeMode: "roll",
        supportedModes: ["roll", "walk"],
        canWalkWhileRolling: false,
        autoWalkWhenOutOfRollEnergy: false,
      },
      hasWalking: true,
      walkingModule: {
        enabled: true,
        maxWalkForce: 30,
        maxWalkSpeed: 3.0,
        sprintSpeed: 8.06,
        canSprint: false,
        walkInAir: true,
        walkConsumesEnergy: false,
        walkAllowPartialPower: false,
        sprintConsumesEnergy: true,
        sprintAllowPartialPower: true,
        maxWalkPower: 300,
        maxSprintPower: 500,
        airFriction: 1,
      },
      hasJump: true,
      jumpModule: {
        enabled: true,
        jumpImpulse: 22,
        maxInitialSpeed: 11.0,
        jumpPowerCapacity: 1100,
        jumpConsumesEnergy: true,
        jumpAllowPartialPower: false,
        jumpRequireNonPositiveVelocity: true,
      },
      hasMelee: true,
      meleeModule: {
        enabled: true,
        impactForce: 75,
        maxPower: 350,
        punchFrequency: 2.0,
        reach: 1.0,
        width: 0.7,
        consumesEnergy: false,
        allowPartialPower: true,
      },
      hasThrow: true,
      throwModule: {
        enabled: true,
        throwForce: 24,
        throwPowerCapacity: 650,
        maxPower: 650,
        maxThrowSpeed: 24,
        maxThrowHeight: 5,
        consumesEnergy: true,
      },
      hasPickup: true,
      pickupModule: {
        enabled: true,
        pickupReach: 1.3,
        maxPower: 250,
        maxGrabRelativeVelocity: 45,
        enforceMaxGrabRelativeVelocity: true,
        consumesEnergy: false,
        allowPartialPower: false,
      },
      hasGrapple: true,
      grappleModule: {
        enabled: true,
        grappleReach: 1.2,
        shoveImpulse: 14,
        breakoutDistanceRatio: 1.4,
        maxPower: 650,
        maxGrabRelativeVelocity: 45,
        enforceMaxGrabRelativeVelocity: true,
        consumesEnergy: true,
        allowPartialPower: false,
      },
      hasConsume: true,
      consumeModule: {
        enabled: true,
        consumptionSpeedMultiplier: 2,
        acceptedTags: ["food"],
      },
      hasLaser: false,
      hasClimbing: false,
    });
    if (speedBallArchetype.energyPool) {
      speedBallArchetype.energyPool.baseMaxEnergyProp.set(24000, speedBallArchetype.properties);
      speedBallArchetype.energyPool.baseMaxStaminaProp.set(14000, speedBallArchetype.properties);
    }

    speedBallArchetype.prefabId = "prefab_speed_ball";
    speedBallArchetype.controlSchema = JSON.parse(JSON.stringify(SpeedBallControlSchema));

    const speedBallPrefab = new Prefab({
      id: "prefab_speed_ball",
      name: "Speed Ball",
      icon: "🛞",
      archetype: speedBallArchetype,
      controlSchema: JSON.parse(JSON.stringify(SpeedBallControlSchema)),
    });
    this.prefabs.set(speedBallPrefab.id, speedBallPrefab);

    // Default "Hunter" character prefab (Mouse-Facing Drive + Left-Hand Staging)
    const hunterArchetype = new Character({
      id: "archetype_hunter",
      name: "Hunter",
      color: "#06b6d4",
      colliderRadius: 0.44,
      mass: 1.1,
      strength: 1.2,
    });
    hunterArchetype.controlSchema = JSON.parse(JSON.stringify(HunterControlSchema));

    const hunterPrefab = new Prefab({
      id: "prefab_hunter",
      name: "Hunter",
      icon: "🏹",
      archetype: hunterArchetype,
      controlSchema: JSON.parse(JSON.stringify(HunterControlSchema)),
    });
    this.prefabs.set(hunterPrefab.id, hunterPrefab);

    // Default "Fighter" character prefab (Gamepad Hybrid - Reticle Steer)
    const fighterArchetype = new Character({
      id: "archetype_fighter",
      name: "Fighter",
      color: "#f43f5e",
      colliderRadius: 0.48,
      mass: 1.4,
      strength: 1.5,
    });
    fighterArchetype.controlSchema = JSON.parse(JSON.stringify(GamepadHybridSchema));

    const fighterPrefab = new Prefab({
      id: "prefab_fighter",
      name: "Fighter",
      icon: "🥊",
      archetype: fighterArchetype,
      controlSchema: JSON.parse(JSON.stringify(GamepadHybridSchema)),
    });
    this.prefabs.set(fighterPrefab.id, fighterPrefab);

    // 🧬 Default "Bulker" character prefab (Scale With Energy + Projectile Vomit + Heavy Brawler, no laser/climbing)
    const growerArchetype = new Character({
      id: "archetype_grower_character",
      name: "Bulker",
      color: "#10b981",
      colliderRadius: 0.44,
      mass: 1.4,
    });
    applyCharacterConfig(growerArchetype, {
      id: "archetype_grower_character",
      name: "Bulker",
      prefabId: "prefab_grower_character",
      color: "#10b981",
      mass: 1.4,
      colliderRadius: 0.44,
      bounceMod: 0.2,
      verticalBounce: false,
      bounceModule: { enabled: true, bounceMod: 0.2, verticalBounce: false },
      hasLaser: false,
      hasClimbing: false,
      hasHealth: true,
      healthModule: {
        enabled: true,
        maxHp: 115,
        currentHp: 115,
        naturalHealRate: 3.0,
        joulesPerHp: 60,
        hpPerJoule: 60,
        maxPower: 500,
        consumesEnergy: true,
        allowPartialPower: true,
      },
      hasDamageSolverModule: true,
      damageSolverModule: {
        enabled: true,
        impactSusceptibility: 0.85,
        piercingMultiplier: 0.9,
        minShockThreshold: 5,
        selfImpactWeight: 0,
      },
      hasEnergyPool: true,
      energyPool: {
        enabled: true,
        staminaCapacity: 11000,
        currentStamina: 11000,
        staminaRegenRate: 1100,
        regenStaminaWhileUsingEnergy: true,
        energyPoolCapacity: 42000,
        currentEnergy: 12133,
        muscleEfficiency: 0.25,
        infiniteEnergy: false,
        debugAutoRefillOnEmpty: false,
        lowEnergyWarningEnabled: true,
        lowEnergyWarningPercent: 10,
      },
      hasWalking: true,
      walkingModule: {
        enabled: true,
        maxWalkForce: 42,
        maxWalkSpeed: 5.0,
        sprintSpeed: 7.8,
        canSprint: true,
        walkInAir: true,
        walkConsumesEnergy: false,
        walkAllowPartialPower: false,
        sprintConsumesEnergy: true,
        sprintAllowPartialPower: true,
        maxWalkPower: 350,
        maxSprintPower: 650,
        airFriction: 1,
      },
      hasJump: true,
      jumpModule: {
        enabled: true,
        jumpImpulse: 22,
        maxInitialSpeed: 9.8,
        jumpPowerCapacity: 1200,
        jumpConsumesEnergy: true,
        jumpAllowPartialPower: false,
        jumpRequireNonPositiveVelocity: true,
      },
      hasMelee: true,
      meleeModule: {
        enabled: true,
        impactForce: 135,
        maxPower: 750,
        punchFrequency: 2.4,
        reach: 1.25,
        width: 0.9,
        consumesEnergy: false,
        allowPartialPower: true,
      },
      hasGrapple: true,
      grappleModule: {
        enabled: true,
        grappleReach: 1.35,
        shoveImpulse: 20,
        breakoutDistanceRatio: 1.45,
        maxPower: 1100,
        consumesEnergy: true,
        allowPartialPower: false,
      },
      hasPickup: true,
      pickupModule: {
        enabled: true,
        pickupReach: 1.35,
        maxPower: 300,
        consumesEnergy: false,
        allowPartialPower: false,
      },
      hasThrow: true,
      throwModule: {
        enabled: true,
        throwForce: 36,
        throwPowerCapacity: 1100,
        maxPower: 1100,
        maxThrowSpeed: 36,
        maxThrowHeight: 5,
        consumesEnergy: true,
      },
      hasConsume: true,
      consumeModule: {
        enabled: true,
        consumptionSpeedMultiplier: 3.0,
        acceptedTags: ["food"],
      },
      hasVomit: true,
      vomitModule: {
        enabled: true,
        energyPerGlob: 2200,
        minRemainingEnergyFloor: 0,
        launchSpeed: 15,
        launchVerticalSpeed: 5.0,
        cooldownSeconds: 0.3,
        recoilMultiplier: 1.35,
        globColor: "#84cc16",
        consumableTag: "food",
        consumeRateWatts: 1800,
      },
      hasSlam: true,
      slamModule: {
        enabled: true,
        maxForce: 125,
        maxPower: 750,
        momentumScale: 0.28,
        baseRadius: 1.2,
        maxRadius: 4.5,
        radiusScale: 0.85,
        outwardKnockbackScale: 0.85,
        upwardLaunchScale: 0.38,
        damageMultiplier: 1.0,
        minTriggerHeight: 0.18,
        groundHeightTolerance: 0.9,
        cooldownSec: 0.45,
        allowPartialPower: true,
      },
      hasEnergyGrowth: true,
      energyGrowthModule: {
        enabled: true,
        minScaleMultiplier: 0.5,
        maxScaleMultiplier: 2.75,
        startingScaleMultiplier: 1.15,
        scaleMass: true,
        scaleCollider: true,
        scaleSprite: true,
        autoScaleReachWithCollider: true,
        baseValues: {
          mass: 1.4,
          colliderRadius: 0.44,
          pickupReach: 1.35,
          grappleReach: 1.35,
          "grapple.shoveImpulse": 20,
          "walk.maxWalkForce": 42,
          "walk.maxWalkSpeed": 5.0,
          "walk.maxSprintSpeed": 7.8,
          "walk.maxWalkPower": 350,
          "walk.maxSprintPower": 650,
          "jump.jumpStrength": 22,
          "jump.maxPower": 1200,
          "throw.maxPower": 1100,
          "throw.maxThrowSpeed": 36,
          "melee.maxForce": 135,
          "melee.maxPower": 750,
          "melee.reach": 1.25,
          "melee.width": 0.9,
          "slam.maxForce": 125,
          "slam.maxPower": 750,
          "health.maxHealth": 115,
          "stamina.maxStamina": 11000,
          "stamina.regenRate": 1100,
          "vomit.energyPerGlob": 2200,
          "vomit.launchSpeed": 15,
        },
        scaledProperties: [
          { propertyKey: "walk.maxWalkForce", key: "walk.maxWalkForce", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "walk.maxWalkPower", key: "walk.maxWalkPower", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "walk.maxSprintPower", key: "walk.maxSprintPower", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "jump.jumpStrength", key: "jump.jumpStrength", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "jump.maxPower", key: "jump.maxPower", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "throw.maxPower", key: "throw.maxPower", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "grapple.shoveImpulse", key: "grapple.shoveImpulse", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "melee.maxForce", key: "melee.maxForce", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "melee.maxPower", key: "melee.maxPower", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "melee.reach", key: "melee.reach", enabled: true, curveMode: "cbrt", curve: "cbrt", rateMultiplier: 1, customExponent: 1 },
          { propertyKey: "melee.width", key: "melee.width", enabled: true, curveMode: "cbrt", curve: "cbrt", rateMultiplier: 1, customExponent: 1 },
          { propertyKey: "slam.maxForce", key: "slam.maxForce", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "slam.maxPower", key: "slam.maxPower", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "health.maxHealth", key: "health.maxHealth", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "stamina.maxStamina", key: "stamina.maxStamina", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "stamina.regenRate", key: "stamina.regenRate", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
          { propertyKey: "vomit.energyPerGlob", key: "vomit.energyPerGlob", enabled: true, curveMode: "cross_section", curve: "cross_section", rateMultiplier: 1, customExponent: 0.67 },
        ],
      },
    });
    if (growerArchetype.energyPool) {
      growerArchetype.energyPool.baseMaxEnergyProp.set(42000, growerArchetype.properties);
      growerArchetype.energyPool.baseMaxStaminaProp.set(11000, growerArchetype.properties);
    }
    growerArchetype.prefabId = "prefab_grower_character";

    const growerSchema = JSON.parse(JSON.stringify(DefaultControlSchema));
    if (growerSchema.keyboardMouse?.blocks) {
      growerSchema.keyboardMouse.blocks = growerSchema.keyboardMouse.blocks.filter(
        (b: any) => b.type !== "vomit" && b.type !== "stageScroller"
      );
      growerSchema.keyboardMouse.blocks.push({
        type: "stageScroller",
        id: "block-stage-scroller",
        name: "Stage Scroller",
        enabled: true,
        inheritFromPrefabId: "prefab_player",
      });
      growerSchema.keyboardMouse.blocks.push({
        id: "block-vomit",
        type: "vomit",
        name: "Throw Up / Vomit",
        enabled: true,
        mode: "holdAndRelease",
        depositTrigger: {
          code: "MouseLeft",
          requireCleanPress: false,
          inputMode: "staged",
          stageIndex: 3,
          stageCode: "Digit3",
          stageMode: "switch",
          stageLabel: "Throw Up",
        },
        autoBarfTrigger: {
          code: "MouseLeft",
          requireCleanPress: false,
          inputMode: "staged",
          stageIndex: 4,
          stageCode: "KeyX",
          stageMode: "toggle",
          stageLabel: "Auto Barf",
          stageInScrollWheel: false,
        },
        autoDropAtFullSizeOnDropHold: true,
        chargeTrigger: {
          code: "MouseLeft",
          requireCleanPress: true,
          inputMode: "staged",
          stageIndex: 3,
          stageCode: "Digit3",
          stageMode: "switch",
          stageLabel: "Throw Up",
        },
        aimTrigger: { code: null, requireCleanPress: false },
        fireTrigger: {
          code: "MouseLeft",
          requireCleanPress: true,
          inputMode: "staged",
          stageIndex: 3,
          stageCode: "Digit3",
          stageMode: "switch",
          stageLabel: "Throw Up",
        },
        quickTrigger: {
          code: "MouseLeft",
          requireCleanPress: true,
          inputMode: "staged",
          stageIndex: 3,
          stageCode: "Digit3",
          stageMode: "switch",
          stageLabel: "Throw Up",
        },
        cancelTrigger: { code: "MouseRight", requireCleanPress: true },
        arcModulation: { source: "mouseDeltaY", autoCursorLock: true, sensitivity: 0.005 },
        enableProximityCancel: true,
        cancelRadius: 1.5,
      });
      growerSchema.keyboardMouse.blocks = growerSchema.keyboardMouse.blocks.filter(
        (b: any) => b.type !== "slam"
      );
      growerSchema.keyboardMouse.blocks.push({
        id: "block-slam",
        type: "slam",
        name: "Ground Slam",
        enabled: true,
        slamTrigger: {
          code: "MouseLeft",
          requireCleanPress: false,
          inputMode: "staged",
          stageIndex: 2,
          stageCode: "Digit2",
          stageMode: "switch",
          stageLabel: "Punch / Slam",
        },
      });
    }
    if (growerSchema.gamepad?.blocks) {
      growerSchema.gamepad.blocks = growerSchema.gamepad.blocks.filter(
        (b: any) => b.type !== "vomit" && b.type !== "slam"
      );
      growerSchema.gamepad.blocks.push({
        id: "block-vomit-gp",
        type: "vomit",
        name: "Throw Up / Vomit",
        enabled: true,
        mode: "holdAndRelease",
        autoDropAtFullSizeOnDropHold: true,
        chargeTrigger: { code: "GamepadRT", gateButtons: ["GamepadLT"], requireCleanPress: true },
        aimTrigger: { code: "GamepadLT", requireCleanPress: false },
        fireTrigger: { code: "GamepadRT", requireCleanPress: true },
        quickTrigger: { code: "GamepadRT", gateButtons: ["GamepadLT"], requireCleanPress: true },
        cancelTrigger: { code: null, requireCleanPress: true },
        triggerMargin: 0.15,
        arcModulation: { source: "none", autoCursorLock: false, sensitivity: 0.005 },
        enableProximityCancel: true,
        cancelRadius: 1.5,
      });
      growerSchema.gamepad.blocks.push({
        id: "block-slam-gp",
        type: "slam",
        name: "Ground Slam",
        enabled: true,
        slamTrigger: { code: "GamepadX", requireCleanPress: false },
      });
    }
    growerArchetype.controlSchema = growerSchema;

    const growerPrefab = new Prefab({
      id: "prefab_grower_character",
      name: "Bulker",
      icon: "💪",
      archetype: growerArchetype,
      controlSchema: JSON.parse(JSON.stringify(growerSchema)),
    });
    this.prefabs.set(growerPrefab.id, growerPrefab);

    // 🦅 Default "Telepath Hummingbird" Flying Telekinetic Bird prefab
    const flyerArchetype = new Character({
      id: "archetype_flyer_character",
      name: "Telepath Hummingbird",
      color: "#a855f7",
      colliderRadius: 0.36,
      mass: 0.65,
      strength: 1.0,
    });
    applyCharacterConfig(flyerArchetype, {
      id: "archetype_flyer_character",
      name: "Telepath Hummingbird",
      prefabId: "prefab_flyer_character",
      color: "#a855f7",
      mass: 0.65,
      colliderRadius: 0.36,
      bounceMod: 0.15,
      verticalBounce: true,
      bounceModule: { enabled: true, bounceMod: 0.15, verticalBounce: true },
      hasJump: false,
      hasPickup: false,
      hasGrapple: false,
      hasClimbing: false,
      hasLaser: false,
      hasWalking: true,
      walkingModule: {
        enabled: false,
        maxWalkForce: 35,
        maxWalkSpeed: 4.5,
        sprintSpeed: 8.06,
        canSprint: true,
        walkInAir: false,
        walkConsumesEnergy: true,
        walkAllowPartialPower: false,
        sprintConsumesEnergy: true,
        sprintAllowPartialPower: true,
        maxWalkPower: 300,
        maxSprintPower: 500,
        airFriction: 1,
      },
      hasMelee: true,
      meleeModule: {
        enabled: false,
        impactForce: 350,
        maxPower: 2000,
        punchFrequency: 4,
        reach: 1.2,
        width: 0.8,
        consumesEnergy: false,
        allowPartialPower: true,
      },
      hasTelepunch: true,
      telepunchModule: {
        enabled: true,
        startOffset: 0.75,
        maxRange: 3.2,
        waveSpeed: 13.0,
        arcAngleDeg: 125,
        impactForce: 240,
        maxPower: 900,
        frequency: 2.0,
        damageMultiplier: 0.45,
        verticalLayerSpan: 1,
        requireEmptyHanded: true,
        deflectBullets: true,
        allowPartialPower: true,
      },
      hasHealth: true,
      healthModule: {
        enabled: true,
        maxHp: 85,
        currentHp: 85,
        naturalHealRate: 2.0,
        joulesPerHp: 75,
        hpPerJoule: 75,
        maxPower: 350,
        consumesEnergy: true,
        allowPartialPower: true,
      },
      hasDamageSolverModule: true,
      damageSolverModule: {
        enabled: true,
        impactSusceptibility: 1.05,
        piercingMultiplier: 1.05,
        minShockThreshold: 3,
        selfImpactWeight: 0,
      },
      hasEnergyPool: true,
      energyPool: {
        enabled: true,
        staminaCapacity: 18000,
        currentStamina: 18000,
        staminaRegenRate: 1800,
        regenStaminaWhileUsingEnergy: true,
        energyPoolCapacity: 48000,
        currentEnergy: 48000,
        muscleEfficiency: 0.25,
        infiniteEnergy: false,
        debugAutoRefillOnEmpty: false,
        lowEnergyWarningEnabled: true,
        lowEnergyWarningPercent: 25,
      },
      hasFlight: true,
      flightModule: {
        enabled: true,
        maxPower: 2800,
        maxHorizontalSpeed: 9.5,
        maxAscentSpeed: 6.2,
        maxSinkSpeed: 6.5,
        maxFlightAltitude: 5.5,
        groundAnchorRange: 5.5,
        stability: 0.92,
        minEnergy: 6000,
        consumesEnergy: true,
        allowPartialPower: true,
        dashEnabled: true,
        dashHorizontalSpeed: 18,
        dashUpwardSpeed: 17,
        dashMaxPower: 2500,
        dashCooldownSec: 0.45,
        dashMinEnergy: 0,
        dashConsumesEnergy: true,
        dashAllowPartialPower: true,
        dashRequireGroundAnchor: true,
      },
      hasTelekinesis: true,
      telekinesisModule: {
        enabled: true,
        maxPower: 2800,
        telekinesisReach: 7.5,
        maxMoveSpeed: 13.5,
        holdHoverHeight: 0.65,
        groundAnchorRange: 5.5,
        stability: 0.9,
        minEnergy: 6000,
        consumesEnergy: true,
        allowPartialPower: true,
      },
      hasThrow: true,
      throwModule: {
        enabled: true,
        throwForce: 38,
        throwPowerCapacity: 1100,
        maxPower: 1100,
        maxThrowSpeed: 38,
        maxThrowHeight: 5,
        consumesEnergy: true,
      },
      hasConsume: true,
      consumeModule: {
        enabled: true,
        consumptionSpeedMultiplier: 1.5,
        acceptedTags: ["food"],
      },
      hasZeroEnergyDeath: true,
      zeroEnergyDeathModule: {
        enabled: true,
      },
    });
    if (flyerArchetype.energyPool) {
      flyerArchetype.energyPool.baseMaxEnergyProp.set(48000, flyerArchetype.properties);
      flyerArchetype.energyPool.baseMaxStaminaProp.set(18000, flyerArchetype.properties);
    }
    flyerArchetype.prefabId = "prefab_flyer_character";

    const flyerSchema = JSON.parse(JSON.stringify(SkyKestrelControlSchema));
    flyerArchetype.controlSchema = flyerSchema;

    const flyerPrefab = new Prefab({
      id: "prefab_flyer_character",
      name: "Telepath Hummingbird",
      icon: "🪄",
      archetype: flyerArchetype,
      controlSchema: JSON.parse(JSON.stringify(flyerSchema)),
    });
    this.prefabs.set(flyerPrefab.id, flyerPrefab);
  }

  public getAll(): Prefab[] {
    return Array.from(this.prefabs.values());
  }

  public get(id: string): Prefab | undefined {
    return this.prefabs.get(id);
  }

  /**
   * Loads or updates prefab definitions from serialized world configuration.
   */
  public loadFromConfig(configs: SerializedPrefabConfig[]): void {
    if (!configs || !Array.isArray(configs)) return;
    this.prefabs.clear();
    this.initDefaultPrefabs();
    for (const cfg of configs) {
      if (!cfg || !cfg.id || !cfg.archetype) continue;
      const arc = cfg.archetype as any;
      const isCharacterConfig =
        cfg.id === "prefab_player" ||
        cfg.id === "prefab_speed_ball" ||
        cfg.id === "prefab_hunter" ||
        cfg.id === "prefab_fighter" ||
        cfg.id === "prefab_grower_character" ||
        cfg.id === "prefab_flyer_character" ||
        Boolean(arc.walkingModule || arc.jumpModule || arc.rollMovementModule || arc.energyGrowthModule || arc.vomitModule || arc.zeroEnergyDeathModule || arc.flightModule || arc.telekinesisModule || arc.isCharacter);

      let archetype: GameObject;
      if (isCharacterConfig) {
        const char = new Character({
          id: arc.id || `archetype_${cfg.id}`,
          name: arc.name || cfg.name,
          color: arc.color || "#f59e0b",
          colliderRadius: arc.colliderRadius ?? 0.44,
          mass: arc.mass ?? 1.2,
          strength: arc.strength ?? 1.0,
        });
        char.prefabId = cfg.id;
        applyCharacterConfig(char, arc as SerializedCharacterConfig);
        archetype = char;
      } else {
        archetype = deserializeGameObject(cfg.archetype as any);
      }

      const schemaToUse = cfg.controlSchema || (archetype instanceof Character ? archetype.controlSchema : undefined);

      const migratedIcon =
        cfg.icon && !LEGACY_CHARACTER_ICONS[cfg.id]?.has(cfg.icon)
          ? cfg.icon
          : (DEFAULT_CHARACTER_ICONS[cfg.id] || cfg.icon);

      const prefab = new Prefab({
        id: cfg.id,
        name: cfg.name,
        icon: migratedIcon,
        archetype,
        controlSchema: schemaToUse,
      });
      this.prefabs.set(cfg.id, prefab);
    }
    this.notifyChanged();
  }

  public exportAll(): SerializedPrefabConfig[] {
    return Array.from(this.prefabs.values()).map(serializePrefab);
  }

  /**
   * Creates a new Prefab from an existing scene GameObject.
   * Links the source entity to the new prefab as its first instance.
   */
  public createFromEntity(entity: GameObject, name?: string): Prefab {
    const id = `prefab_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const prefabName = name || entity.name || "Custom Prefab";
    const icon = entity.gunModule ? "🔫" : (entity.consumableModule ? "🍎" : (entity.visualShape === "box" ? "📦" : "⚪"));

    // Clone the archetype
    const GameObjectClass = entity.constructor as any;
    let cloneConsumable: ConsumableModule | null = null;
    if (entity.consumableModule) {
      const src = entity.consumableModule;
      cloneConsumable = new ConsumableModule({
        enabled: src.enabled,
        tag: src.tag,
        effects: src.cloneEffects(entity.properties, true),
        minScaleFloor: src.minScaleFloor,
        minRadiusFloor: src.minRadiusFloor,
        unlimited: src.unlimited,
      });
      cloneConsumable.initialColliderRadius = src.initialColliderRadius;
    }

    let cloneRoll: RollModule | null = null;
    if (entity.rollModule) {
      const src = entity.rollModule;
      cloneRoll = new RollModule({
        enabled: src.enabled,
        rollResistance: src.rollResistance,
        bumpyRollEnabled: src.bumpyRollEnabled,
        bumpiness: src.bumpiness,
        seed: src.seed,
      });
    }

    let cloneGun: GunModule | null = null;
    if (entity.gunModule) {
      const src = entity.gunModule;
      cloneGun = new GunModule({
        enabled: src.enabled,
        fireRate: src.fireRateProp.literalValue,
        damagePerBullet: src.damagePerBulletProp.literalValue,
        bulletSpeed: src.bulletSpeedProp.literalValue,
        firingSeconds: src.firingSecondsProp.literalValue,
        cooldownTime: src.cooldownTimeProp.literalValue,
        bulletMass: src.bulletMassProp.literalValue,
        gunLength: src.gunLength,
        gunWidth: src.gunWidth,
        bulletColor: src.bulletColor,
      });
    }

    const archetype = new GameObjectClass({
      name: prefabName,
      position: { x: 0, y: 0, z: 0 },
      color: entity.color,
      visualShape: entity.visualShape,
      mass: entity.mass,
      colliderRadius: entity.consumableModule
        ? (entity.consumableModule.initialColliderRadius || entity.colliderRadius)
        : entity.colliderRadius,
      bounceMod: entity.bounceMod,
      hasGravity: entity.hasGravity,
      hasVerticalPosition: entity.hasVerticalPosition,
      consumableModule: cloneConsumable,
      rollModule: cloneRoll,
      gunModule: cloneGun,
    });

    const prefab = new Prefab({
      id,
      name: prefabName,
      icon,
      archetype,
      controlSchema: (entity instanceof Character && (entity as Character).controlSchema) ? JSON.parse(JSON.stringify((entity as Character).controlSchema)) : undefined,
    });

    this.prefabs.set(id, prefab);

    // Link source entity to this new prefab
    entity.prefabId = id;
    entity.overriddenProperties.clear();

    this.notifyChanged();
    return prefab;
  }

  /**
   * Instantiates a prefab into the scene.
   */
  public spawn(prefabId: string, pos?: Partial<{ x: number; y: number; z: number }>, arena?: Arena, objects?: GameObject[]): GameObject | null {
    const prefab = this.prefabs.get(prefabId);
    if (!prefab) return null;
    const instance = prefab.instantiate(pos as any, arena);
    if (objects && !objects.includes(instance)) {
      objects.push(instance);
    }
    return instance;
  }

  /**
   * Deletes a prefab without deleting live instances.
   * Any live instances simply have their prefabId cleared.
   */
  public delete(prefabId: string, liveObjects?: GameObject[]): boolean {
    if (!this.prefabs.has(prefabId)) return false;
    this.prefabs.delete(prefabId);

    if (liveObjects) {
      for (const obj of liveObjects) {
        if (obj.prefabId === prefabId) {
          obj.prefabId = null;
          obj.overriddenProperties.clear();
        }
      }
    }

    this.notifyChanged();
    return true;
  }

  public onPrefabsChanged(cb: () => void): () => void {
    this.onPrefabChangedCallbacks.add(cb);
    return () => this.onPrefabChangedCallbacks.delete(cb);
  }

  private notifyChanged(): void {
    for (const cb of this.onPrefabChangedCallbacks) {
      cb();
    }
  }
}

export const prefabManager = new PrefabManager();
VomitCapability.registerDefaultPrefabManager(prefabManager);
