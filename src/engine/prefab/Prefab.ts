import { GameObject, Vector3D } from "../GameObject.js";
import { ConsumableModule, type ConsumableEffectType } from "../ConsumableModule.js";
import { RollModule } from "../RollModule.js";
import { GunModule } from "../GunModule.js";
import { Arena } from "../Arena.js";
import { Character } from "../../character/Character.js";
import { ControlSchema } from "../../input/schema/ControlSchemaTypes.js";
import { applyCharacterConfig, serializeCharacter } from "../../config/WorldConfig.js";
import { PlayerDeltaBuilder } from "../../ui/devpanel/PlayerDeltaBuilder.js";
import { EntityModuleLifecycle } from "../../ui/devpanel/EntityModuleLifecycle.js";

export interface PrefabOptions {
  id: string;
  name: string;
  icon?: string;
  archetype: GameObject;
  controlSchema?: ControlSchema;
}

/**
 * Prefab
 * 
 * In-memory scene template defining an entity archetype.
 * Instantiating a prefab creates a live GameObject instance linked to this prefab.
 * When prefab properties are edited, changes dynamically propagate to all live instances
 * that have not explicitly overridden that property.
 */
export class Prefab {
  public id: string;
  public name: string;
  public icon: string;
  public archetype: GameObject;
  public controlSchema?: ControlSchema;

  constructor(options: PrefabOptions) {
    this.id = options.id;
    this.name = options.name;
    this.icon = options.icon ?? "📦";
    this.archetype = options.archetype;
    this.controlSchema = options.controlSchema;
  }

  /**
   * Instantiates a new live GameObject from this prefab.
   */
  public instantiate(pos?: Partial<Vector3D>, arena?: Arena): GameObject {
    const GameObjectClass = this.archetype.constructor as any;

    let cloneConsumable: ConsumableModule | null = null;
    if (this.archetype.consumableModule) {
      const src = this.archetype.consumableModule;
      cloneConsumable = new ConsumableModule({
        enabled: src.enabled,
        tag: src.tag,
        effects: src.cloneEffects(this.archetype.properties, true),
        minScaleFloor: src.minScaleFloor,
        minRadiusFloor: src.minRadiusFloor,
        unlimited: src.unlimited,
      });
      cloneConsumable.initialColliderRadius = src.initialColliderRadius;
    }

    let cloneRoll: RollModule | null = null;
    if (this.archetype.rollModule) {
      const src = this.archetype.rollModule;
      cloneRoll = new RollModule({
        enabled: src.enabled,
        rollResistance: src.rollResistanceProp.get(this.archetype.properties),
        bumpyRollEnabled: src.bumpyRollEnabled,
        bumpiness: src.bumpinessProp.get(this.archetype.properties),
        seed: src.seed,
      });
    }

    let cloneGun: GunModule | null = null;
    if (this.archetype.gunModule) {
      const src = this.archetype.gunModule;
      cloneGun = new GunModule({
        enabled: src.enabled,
        fireRate: src.fireRateProp.get(this.archetype.properties),
        damagePerBullet: src.damagePerBulletProp.get(this.archetype.properties),
        bulletSpeed: src.bulletSpeedProp.get(this.archetype.properties),
        firingSeconds: src.firingSecondsProp.get(this.archetype.properties),
        cooldownTime: src.cooldownTimeProp.get(this.archetype.properties),
        cooldownDelay: src.cooldownDelayProp.get(this.archetype.properties),
        bulletMass: src.bulletMassProp.get(this.archetype.properties),
        gunLength: src.gunLength,
        gunWidth: src.gunWidth,
        bulletColor: src.bulletColor,
      });
    }

    const spawnPos: Vector3D = {
      x: pos?.x ?? this.archetype.position.x,
      y: pos?.y ?? this.archetype.position.y,
      z: pos?.z ?? this.archetype.position.z,
    };

    const instance: GameObject = new GameObjectClass({
      name: this.archetype.name,
      position: spawnPos,
      color: this.archetype.color,
      visualShape: this.archetype.visualShape,
      mass: this.archetype.mass,
      colliderRadius: this.archetype.consumableModule
        ? (this.archetype.consumableModule.initialColliderRadius || this.archetype.colliderRadius)
        : this.archetype.colliderRadius,
      bounceMod: this.archetype.bounceMod,
      hasGravity: this.archetype.hasGravity,
      hasVerticalPosition: this.archetype.hasVerticalPosition,
      consumableModule: cloneConsumable,
      rollModule: cloneRoll,
      gunModule: cloneGun,
    });

    instance.prefabId = this.id;
    instance.overriddenProperties = new Set<string>();
    EntityModuleLifecycle.syncAllModules(this.archetype, instance);

    if (this.archetype instanceof Character && instance instanceof Character) {
      const srcChar = this.archetype as Character;
      const targetChar = instance as Character;

      const charConfig = serializeCharacter(srcChar);
      applyCharacterConfig(targetChar, charConfig);
      targetChar.prefabId = this.id;
      targetChar.position.x = spawnPos.x;
      targetChar.position.y = spawnPos.y;
      targetChar.position.z = spawnPos.z;

      const schemaToApply = this.controlSchema || srcChar.controlSchema;
      if (schemaToApply) {
        targetChar.controlSchema = JSON.parse(JSON.stringify(schemaToApply));
      }
    }

    if (arena && typeof (arena as any).syncEntitiesWithWalls === "function") {
      (arena as any).syncEntitiesWithWalls([instance]);
    }

    return instance;
  }

  /**
   * Updates a property on the prefab archetype and cascades the change to all
   * live instances that have not overridden this property.
   */
  public setProperty(propKey: string, value: any, liveObjects: GameObject[]): void {
    // 1. Update archetype
    this.applyPropertyToEntity(this.archetype, propKey, value);

    // 2. Cascade to non-overridden live instances
    for (const obj of liveObjects) {
      if (obj.prefabId === this.id) {
        if (!obj.overriddenProperties.has(propKey)) {
          this.applyPropertyToEntity(obj, propKey, value);
        }
      }
    }
  }

  private applyPropertyToEntity(ent: GameObject, propKey: string, value: any): void {
    if (ent instanceof Character) {
      const charDelta = PlayerDeltaBuilder.buildSinglePropertyPlayerDelta(propKey, value);
      if (charDelta) {
        applyCharacterConfig(ent, charDelta);
      }
    }

    switch (propKey) {
      case "name":
        ent.name = String(value);
        break;
      case "color":
        ent.color = String(value);
        break;
      case "visualShape":
        ent.visualShape = value === "box" ? "box" : "circle";
        break;
      case "mass":
        ent.mass = Number(value);
        if (ent.rigidbodyModule) {
          ent.rigidbodyModule.massProp.literalValue = Number(value);
          ent.rigidbodyModule.massProp.set(Number(value), ent.properties);
        }
        break;
      case "colliderRadius":
        ent.colliderRadius = Number(value);
        if (ent.colliderModule) {
          ent.colliderModule.radius = Number(value);
          if (ent.colliderModule.radiusProp) {
            ent.colliderModule.radiusProp.literalValue = Number(value);
            ent.colliderModule.radiusProp.set(Number(value), ent.properties);
          }
        }
        if (ent.consumableModule) ent.consumableModule.initialColliderRadius = Number(value);
        break;
      case "friction":
        if (ent.frictionModule) {
          ent.frictionModule.staticFrictionProp.literalValue = Number(value);
          ent.frictionModule.staticFrictionProp.set(Number(value), ent.properties);
        }
        break;
      case "dynamicFriction":
        if (ent.frictionModule) {
          ent.frictionModule.dynamicFrictionProp.literalValue = Number(value);
          ent.frictionModule.dynamicFrictionProp.set(Number(value), ent.properties);
        }
        break;
      case "restitution":
      case "bounceMod":
        ent.bounceMod = Number(value);
        if (ent.bounceModule) {
          ent.bounceModule.bounceModProp.literalValue = Number(value);
          ent.bounceModule.bounceModProp.set(Number(value), ent.properties);
        }
        break;
      case "rollResistance":
        if (ent.rollModule) {
          ent.rollModule.rollResistanceProp.literalValue = Number(value);
          ent.rollModule.rollResistanceProp.set(Number(value), ent.properties);
        }
        break;
      case "bumpiness":
        if (ent.rollModule) {
          ent.rollModule.bumpinessProp.literalValue = Number(value);
          ent.rollModule.bumpinessProp.set(Number(value), ent.properties);
        }
        break;
      case "consumable_effects":
      case "consumableModule.effects":
        if (ent.consumableModule && Array.isArray(value)) {
          ent.consumableModule.applySerializedEffects(value, ent.properties, false);
        }
        break;
      case "consumable_totalEnergy":
      case "consumableModule.totalEnergyJoules":
        if (ent.consumableModule) {
          const ef = ent.consumableModule.getEffect("energy");
          if (ef) {
            const nextTotal = Math.max(0.1, Number(value));
            ef.totalAmountProp.literalValue = nextTotal;
            ef.totalAmountProp.set(nextTotal, ent.properties);
            if (ef.remainingAmountProp.literalValue > nextTotal) {
              ef.remainingAmountProp.literalValue = nextTotal;
              ef.remainingAmountProp.set(nextTotal, ent.properties);
            }
          }
        }
        break;
      case "consumable_consumeRate":
      case "consumableModule.consumeRateWatts":
        if (ent.consumableModule) {
          const ef = ent.consumableModule.getEffect("energy");
          if (ef) {
            const nextRate = Math.max(0.01, Number(value));
            ef.rateProp.literalValue = nextRate;
            ef.rateProp.set(nextRate, ent.properties);
          }
        }
        break;
      case "consumable_healRate":
      case "consumableModule.healRate":
        if (ent.consumableModule) {
          const nextRate = Number(value);
          if (nextRate > 0) {
            const ef = ent.consumableModule.addEffect({ type: "health", enabled: true, rate: nextRate });
            ef.rateProp.literalValue = nextRate;
            ef.rateProp.set(nextRate, ent.properties);
          } else {
            const ef = ent.consumableModule.getEffect("health");
            if (ef) ef.enabled = false;
          }
        }
        break;
      case "consumable_tag":
      case "consumableModule.tag":
        if (ent.consumableModule) {
          ent.consumableModule.tag = String(value);
        }
        break;
      case "consumable_unlimited":
      case "consumableModule.unlimited":
        if (ent.consumableModule) {
          ent.consumableModule.unlimited = Boolean(value);
        }
        break;
      case "gun_fireRate":
      case "gunModule.fireRate":
        if (ent.gunModule) {
          ent.gunModule.fireRateProp.literalValue = Number(value);
          ent.gunModule.fireRateProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_damagePerBullet":
      case "gunModule.damagePerBullet":
        if (ent.gunModule) {
          ent.gunModule.damagePerBulletProp.literalValue = Number(value);
          ent.gunModule.damagePerBulletProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_bulletSpeed":
      case "gunModule.bulletSpeed":
        if (ent.gunModule) {
          ent.gunModule.bulletSpeedProp.literalValue = Number(value);
          ent.gunModule.bulletSpeedProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_firingSeconds":
      case "gunModule.firingSeconds":
        if (ent.gunModule) {
          ent.gunModule.firingSecondsProp.literalValue = Number(value);
          ent.gunModule.firingSecondsProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_cooldownTime":
      case "gunModule.cooldownTime":
        if (ent.gunModule) {
          ent.gunModule.cooldownTimeProp.literalValue = Number(value);
          ent.gunModule.cooldownTimeProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_cooldownDelay":
      case "gunModule.cooldownDelay":
        if (ent.gunModule) {
          ent.gunModule.cooldownDelayProp.literalValue = Number(value);
          ent.gunModule.cooldownDelayProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_bulletMass":
      case "gunModule.bulletMass":
        if (ent.gunModule) {
          ent.gunModule.bulletMassProp.literalValue = Number(value);
          ent.gunModule.bulletMassProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_turnSpeed":
      case "gunModule.turnSpeed":
        if (ent.gunModule) {
          ent.gunModule.turnSpeedProp.literalValue = Number(value);
          ent.gunModule.turnSpeedProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_aimTolerance":
      case "gunModule.aimTolerance":
        if (ent.gunModule) {
          ent.gunModule.aimToleranceProp.literalValue = Number(value);
          ent.gunModule.aimToleranceProp.set(Number(value), ent.properties);
        }
        break;
      case "gun_gunLength":
      case "gunModule.gunLength":
        if (ent.gunModule) ent.gunModule.gunLength = Number(value);
        break;
      case "gun_gunWidth":
      case "gunModule.gunWidth":
        if (ent.gunModule) ent.gunModule.gunWidth = Number(value);
        break;
      case "gun_bulletColor":
      case "gunModule.bulletColor":
        if (ent.gunModule) ent.gunModule.bulletColor = String(value);
        break;
      default: {
        const effMatch = propKey.match(/^(?:consumableModule\.effects\.(energy|health|stamina)\.(totalAmount|remainingAmount|rate|enabled)|consumable_effect_(energy|health|stamina)_(total|remaining|rate|enabled))$/);
        if (effMatch && ent.consumableModule) {
          const effType = (effMatch[1] || effMatch[3]) as ConsumableEffectType;
          const field = effMatch[2] || effMatch[4];
          const ef = ent.consumableModule.getEffect(effType);
          if (ef) {
            if (field === "totalAmount" || field === "total") {
              const nextTotal = Math.max(0.1, Number(value));
              ef.totalAmountProp.literalValue = nextTotal;
              ef.totalAmountProp.set(nextTotal, ent.properties);
              if (ef.remainingAmountProp.literalValue > nextTotal) {
                ef.remainingAmountProp.literalValue = nextTotal;
                ef.remainingAmountProp.set(nextTotal, ent.properties);
              }
            } else if (field === "remainingAmount" || field === "remaining") {
              const nextRem = Math.max(0, Math.min(ef.getTotalAmount(ent.properties), Number(value)));
              ef.remainingAmountProp.literalValue = nextRem;
              ef.remainingAmountProp.set(nextRem, ent.properties);
            } else if (field === "rate") {
              const nextRate = Math.max(0.01, Number(value));
              ef.rateProp.literalValue = nextRate;
              ef.rateProp.set(nextRate, ent.properties);
            } else if (field === "enabled") {
              ef.enabled = Boolean(value);
            }
          }
          break;
        }
        if (ent.properties && ent.properties.has(propKey)) {
          ent.properties.set(propKey, Number(value));
        }
        break;
      }
    }
  }
}
