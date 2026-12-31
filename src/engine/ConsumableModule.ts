import { DynamicProperty } from "./properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "./properties/DynamicProperty.js";
import type { GameObject } from "./GameObject.js";
import type { Character } from "../character/Character.js";
import type { Arena } from "./Arena.js";

export type ConsumableEffectType = "energy" | "health" | "stamina";

export interface ConsumableEffectMetadata {
  type: ConsumableEffectType;
  label: string;
  icon: string;
  unit: string;
  rateUnit: string;
  color: string;
  gradient: string;
  defaultTotal: number;
  defaultRate: number;
  amountStep: number;
  rateStep: number;
  description: string;
}

export const CONSUMABLE_EFFECT_CATALOG: readonly ConsumableEffectMetadata[] = [
  {
    type: "energy",
    label: "Energy",
    icon: "⚡",
    unit: "J",
    rateUnit: "W (J/s)",
    color: "#eab308",
    gradient: "linear-gradient(90deg, #ca8a04, #eab308)",
    defaultTotal: 4000,
    defaultRate: 800,
    amountStep: 100,
    rateStep: 25,
    description: "Restores caloric energy to the consumer's Energy Pool.",
  },
  {
    type: "health",
    label: "Health (HP)",
    icon: "❤️",
    unit: "HP",
    rateUnit: "HP/s",
    color: "#22c55e",
    gradient: "linear-gradient(90deg, #16a34a, #22c55e)",
    defaultTotal: 40,
    defaultRate: 10,
    amountStep: 5,
    rateStep: 1,
    description: "Restores hit points to the consumer's Health Module.",
  },
  {
    type: "stamina",
    label: "Stamina",
    icon: "💨",
    unit: "J",
    rateUnit: "J/s",
    color: "#38bdf8",
    gradient: "linear-gradient(90deg, #0284c7, #38bdf8)",
    defaultTotal: 10000,
    defaultRate: 2500,
    amountStep: 100,
    rateStep: 50,
    description: "Regenerates burst stamina and helps recover from exhaustion.",
  },
];

export function getConsumableEffectMeta(type: ConsumableEffectType): ConsumableEffectMetadata {
  return CONSUMABLE_EFFECT_CATALOG.find((m) => m.type === type) ?? CONSUMABLE_EFFECT_CATALOG[0];
}

export interface ConsumableEffectOptions {
  type: ConsumableEffectType;
  enabled?: boolean;
  totalAmount?: number;
  remainingAmount?: number;
  rate?: number;
}

export interface SerializedConsumableEffect {
  type: ConsumableEffectType;
  enabled: boolean;
  totalAmount: number;
  remainingAmount: number;
  rate: number;
}

/**
 * Modular consumable effect submodule attached to a ConsumableModule.
 * Each submodule represents one independent resource restored when consumed
 * (e.g. caloric energy, health/HP, or stamina).
 */
export class ConsumableEffectSubmodule {
  public readonly type: ConsumableEffectType;
  public enabled: boolean = true;
  public totalAmountProp: DynamicProperty;
  public remainingAmountProp: DynamicProperty;
  public rateProp: DynamicProperty;

  constructor(options: ConsumableEffectOptions) {
    const meta = getConsumableEffectMeta(options.type);
    this.type = options.type;
    this.enabled = options.enabled ?? true;
    const total = Math.max(0.1, options.totalAmount ?? meta.defaultTotal);
    const remaining = options.remainingAmount !== undefined
      ? Math.max(0, Math.min(total, options.remainingAmount))
      : total;
    const rate = Math.max(0.01, options.rate ?? meta.defaultRate);

    this.totalAmountProp = new DynamicProperty(total);
    this.remainingAmountProp = new DynamicProperty(remaining);
    this.rateProp = new DynamicProperty(rate);
  }

  public getTotalAmount(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.1, this.totalAmountProp.get(registry));
  }

  public getRemainingAmount(registry?: ObjectPropertiesRegistry, unlimited: boolean = false): number {
    if (unlimited) {
      return this.getTotalAmount(registry);
    }
    return Math.max(0, this.remainingAmountProp.get(registry));
  }

  public getRate(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.rateProp.get(registry));
  }

  public getRatio(registry?: ObjectPropertiesRegistry, unlimited: boolean = false): number {
    if (unlimited) return 1.0;
    const total = this.getTotalAmount(registry);
    const remaining = this.getRemainingAmount(registry, false);
    if (remaining <= 0.001) return 0;
    return Math.max(0, Math.min(1.0, remaining / total));
  }

  public clone(registry?: ObjectPropertiesRegistry, resetRemaining: boolean = false): ConsumableEffectSubmodule {
    const total = this.getTotalAmount(registry);
    const remaining = resetRemaining ? total : this.getRemainingAmount(registry, false);
    return new ConsumableEffectSubmodule({
      type: this.type,
      enabled: this.enabled,
      totalAmount: total,
      remainingAmount: remaining,
      rate: this.getRate(registry),
    });
  }

  public serialize(registry?: ObjectPropertiesRegistry): SerializedConsumableEffect {
    return {
      type: this.type,
      enabled: this.enabled,
      totalAmount: this.getTotalAmount(registry),
      remainingAmount: this.getRemainingAmount(registry, false),
      rate: this.getRate(registry),
    };
  }
}

export interface ConsumableModuleOptions {
  tag?: string;
  effects?: Array<ConsumableEffectOptions | ConsumableEffectSubmodule>;
  // Optional legacy fields for backwards-compatible deserialization/migration
  totalEnergyJoules?: number;
  remainingEnergyJoules?: number;
  consumeRateWatts?: number;
  eatRateWatts?: number; // legacy alias
  healRate?: number;
  minScaleFloor?: number;
  minRadiusFloor?: number;
  enabled?: boolean;
  unlimited?: boolean;
}

/**
 * ConsumableModule grants consumable properties to any physical freebody object.
 * Objects carry a tag (e.g. "food", "potion", "battery") and a modular list of
 * `ConsumableEffectSubmodule` entries (energy, health, stamina).
 * Characters with a matching tag in their ConsumeModule can consume the object,
 * transferring each attached effect into the consumer and shrinking the object
 * until all enabled effects are completely consumed.
 */
export class ConsumableModule {
  public id = "consumable";
  public name = "Consumable";
  public enabled = true;
  /** Primary item ability of any consumable object is to be consumed */
  public readonly primaryAbilityType: string = "consume";

  /** Category/type tag of this consumable (e.g. "food", "potion", "battery") */
  public tag: string = "food";

  /** Modular effect submodules attached to this consumable */
  public effects: ConsumableEffectSubmodule[] = [];

  /** Minimum visual scale floor (e.g. 0.40 = 40% of original size) to keep partially eaten items visible */
  public minScaleFloor: number = 0.40;

  /** Minimum absolute physical collider radius (units) */
  public minRadiusFloor: number = 0.15;

  /** Track initial unscaled radius of the parent object */
  public initialColliderRadius: number = 0.26;

  /** Track initial unscaled mass of the parent object */
  public initialMass: number = 0;

  /** Flag indicating whether the item has been completely consumed */
  public isConsumed: boolean = false;

  /** If true, this consumable has infinite resources, never depletes, never shrinks, and cannot be destroyed */
  public unlimited: boolean = false;

  /** Normalized payload scale used when syncing consumables with no energy submodule */
  private static readonly NORMALIZED_PAYLOAD_TOTAL = 1000.0;

  constructor(options?: ConsumableModuleOptions) {
    this.tag = (options?.tag ?? "food").trim().toLowerCase() || "food";

    if (options?.effects !== undefined) {
      for (const ef of options.effects) {
        if (ef instanceof ConsumableEffectSubmodule) {
          this.addEffect(ef.serialize());
        } else {
          this.addEffect(ef);
        }
      }
    } else if (options) {
      const hasLegacyEnergy =
        options.totalEnergyJoules !== undefined ||
        options.remainingEnergyJoules !== undefined ||
        options.consumeRateWatts !== undefined ||
        options.eatRateWatts !== undefined;
      const legacyTotalEnergy = options.totalEnergyJoules ?? 4000.0;
      const legacyRate = options.consumeRateWatts ?? options.eatRateWatts ?? 800.0;

      if (hasLegacyEnergy) {
        this.addEffect({
          type: "energy",
          enabled: true,
          totalAmount: legacyTotalEnergy,
          remainingAmount: options.remainingEnergyJoules ?? legacyTotalEnergy,
          rate: legacyRate,
        });
      }

      if (options.healRate !== undefined && options.healRate > 0) {
        const duration = legacyRate > 0 ? Math.max(0.5, legacyTotalEnergy / legacyRate) : 5.0;
        const totalHeal = Math.max(1.0, options.healRate * duration);
        this.addEffect({
          type: "health",
          enabled: true,
          totalAmount: totalHeal,
          remainingAmount: totalHeal,
          rate: options.healRate,
        });
      }
    }

    if (options?.minScaleFloor !== undefined) this.minScaleFloor = Math.max(0.2, options.minScaleFloor);
    if (options?.minRadiusFloor !== undefined) this.minRadiusFloor = Math.max(0.08, options.minRadiusFloor);
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.unlimited !== undefined) this.unlimited = options.unlimited;
  }

  // --- Submodule Management ---

  public getEffect(type: ConsumableEffectType): ConsumableEffectSubmodule | undefined {
    return this.effects.find((ef) => ef.type === type);
  }

  public hasEffect(type: ConsumableEffectType): boolean {
    return this.effects.some((ef) => ef.type === type);
  }

  public addEffect(options: ConsumableEffectOptions): ConsumableEffectSubmodule {
    const existing = this.getEffect(options.type);
    if (existing) {
      if (options.enabled !== undefined) existing.enabled = options.enabled;
      if (options.totalAmount !== undefined) existing.totalAmountProp.set(Math.max(0.1, options.totalAmount));
      if (options.remainingAmount !== undefined) {
        const total = existing.totalAmountProp.literalValue;
        existing.remainingAmountProp.set(Math.max(0, Math.min(total, options.remainingAmount)));
      }
      if (options.rate !== undefined) existing.rateProp.set(Math.max(0.01, options.rate));
      return existing;
    }
    const created = new ConsumableEffectSubmodule(options);
    this.effects.push(created);
    return created;
  }

  public removeEffect(type: ConsumableEffectType): boolean {
    const idx = this.effects.findIndex((ef) => ef.type === type);
    if (idx === -1) return false;
    this.effects.splice(idx, 1);
    return true;
  }

  public setEffectEnabled(type: ConsumableEffectType, enabled: boolean): boolean {
    const ef = this.getEffect(type);
    if (!ef) return false;
    ef.enabled = enabled;
    return true;
  }

  public getEnabledEffects(): ConsumableEffectSubmodule[] {
    return this.effects.filter((ef) => ef.enabled);
  }

  public cloneEffects(
    registry?: ObjectPropertiesRegistry,
    resetRemaining: boolean = false
  ): ConsumableEffectSubmodule[] {
    return this.effects.map((ef) => ef.clone(registry, resetRemaining));
  }

  public serializeEffects(registry?: ObjectPropertiesRegistry): SerializedConsumableEffect[] {
    return this.effects.map((ef) => ef.serialize(registry));
  }

  public applySerializedEffects(
    serialized: SerializedConsumableEffect[],
    registry?: ObjectPropertiesRegistry,
    resetRemaining: boolean = false
  ): void {
    const nextTypes = new Set<ConsumableEffectType>(serialized.map((s) => s.type));
    this.effects = this.effects.filter((ef) => nextTypes.has(ef.type));

    for (const s of serialized) {
      const existing = this.getEffect(s.type);
      const total = Math.max(0.1, s.totalAmount);
      const remaining = resetRemaining ? total : Math.max(0, Math.min(total, s.remainingAmount));
      const rate = Math.max(0.01, s.rate);
      if (existing) {
        existing.enabled = Boolean(s.enabled);
        existing.totalAmountProp.set(total, registry);
        existing.remainingAmountProp.set(remaining, registry);
        existing.rateProp.set(rate, registry);
      } else {
        this.effects.push(
          new ConsumableEffectSubmodule({
            type: s.type,
            enabled: Boolean(s.enabled),
            totalAmount: total,
            remainingAmount: remaining,
            rate,
          })
        );
      }
    }
  }

  /**
   * Ensures an energy submodule exists and updates its total/remaining/rate values.
   * Used by VomitCapability for dynamically sized energy-only barf balls.
   */
  public setEnergyEffect(
    total: number,
    remaining: number,
    rate?: number,
    registry?: ObjectPropertiesRegistry
  ): ConsumableEffectSubmodule {
    const safeTotal = Math.max(1.0, total);
    const safeRemaining = Math.max(0, Math.min(safeTotal, remaining));
    let ef = this.getEffect("energy");
    if (!ef) {
      ef = this.addEffect({
        type: "energy",
        enabled: true,
        totalAmount: safeTotal,
        remainingAmount: safeRemaining,
        rate: rate ?? 900.0,
      });
    } else {
      ef.enabled = true;
      ef.totalAmountProp.set(safeTotal, registry);
      ef.remainingAmountProp.set(safeRemaining, registry);
      if (rate !== undefined && rate > 0) {
        ef.rateProp.set(Math.max(1.0, rate), registry);
      }
    }
    return ef;
  }

  // --- Ratio, Scale & Depletion ---

  public getRemainingRatio(registry?: ObjectPropertiesRegistry): number {
    if (this.unlimited) return 1.0;
    const active = this.getEnabledEffects();
    if (active.length === 0) return 1.0;
    let sum = 0;
    for (const ef of active) {
      sum += ef.getRatio(registry, false);
    }
    return Math.max(0, Math.min(1.0, sum / active.length));
  }

  public isAllEffectsDepleted(registry?: ObjectPropertiesRegistry): boolean {
    if (this.unlimited) return false;
    const active = this.getEnabledEffects();
    if (active.length === 0) return false;
    return active.every((ef) => ef.getRemainingAmount(registry, false) <= 0.001);
  }

  /**
   * Calculates the current volumetric scale factor based on remaining effect ratio.
   * Uses cube-root volumetric scaling with a configurable minimum scale floor,
   * ensuring that even low-resource crumbs remain easily visible and grabbable.
   */
  public getScale(registry?: ObjectPropertiesRegistry): number {
    if (this.unlimited) return 1.0;
    const active = this.getEnabledEffects();
    if (active.length === 0) return 1.0;
    const ratio = this.getRemainingRatio(registry);
    if (ratio <= 0.0001) return 0;
    const volumetricScale = Math.cbrt(ratio);
    return Math.max(this.minScaleFloor, volumetricScale);
  }

  // --- Backwards-Compatible Payload Adapters (for Tier 2 network files & legacy callers) ---

  private createCompatProp(
    getter: (reg?: ObjectPropertiesRegistry) => number,
    setter: (val: number, reg?: ObjectPropertiesRegistry) => void
  ): DynamicProperty {
    const prop = new DynamicProperty(getter());
    prop.get = (registry?: ObjectPropertiesRegistry | null) => getter(registry ?? undefined);
    prop.set = (value: number, registry?: ObjectPropertiesRegistry | null) => {
      setter(value, registry ?? undefined);
      prop.notify();
    };
    Object.defineProperty(prop, "literalValue", {
      get: () => getter(),
      set: (val: number) => setter(val),
      enumerable: true,
      configurable: true,
    });
    return prop;
  }

  public get totalEnergyJoulesProp(): DynamicProperty {
    return this.createCompatProp(
      (reg) => this.getTotalEnergy(reg),
      (val, reg) => this.setTotalPayload(val, reg)
    );
  }

  public get remainingEnergyJoulesProp(): DynamicProperty {
    return this.createCompatProp(
      (reg) => this.getRemainingEnergy(reg),
      (val, reg) => this.setRemainingPayload(val, reg)
    );
  }

  public get totalEnergyJoules(): number {
    return this.getTotalEnergy();
  }

  public set totalEnergyJoules(val: number) {
    this.setTotalPayload(val);
  }

  public get remainingEnergyJoules(): number {
    return this.getRemainingEnergy();
  }

  public set remainingEnergyJoules(val: number) {
    this.setRemainingPayload(val);
  }

  public get consumeRateWatts(): number {
    return this.getConsumeRate();
  }

  public set consumeRateWatts(val: number) {
    const ef = this.getEffect("energy");
    if (ef) ef.rateProp.set(Math.max(10.0, val));
  }

  public get eatRateWatts(): number {
    return this.getConsumeRate();
  }

  public set eatRateWatts(val: number) {
    this.consumeRateWatts = val;
  }

  public get healRate(): number {
    return this.getHealRate();
  }

  public set healRate(val: number) {
    if (val > 0) {
      this.addEffect({ type: "health", enabled: true, rate: val });
    } else {
      const ef = this.getEffect("health");
      if (ef) ef.enabled = false;
    }
  }

  public getTotalEnergy(registry?: ObjectPropertiesRegistry): number {
    const energyEf = this.getEffect("energy");
    if (energyEf && energyEf.enabled) {
      return Math.max(1.0, energyEf.getTotalAmount(registry));
    }
    if (this.getEnabledEffects().length > 0) {
      return ConsumableModule.NORMALIZED_PAYLOAD_TOTAL;
    }
    return 0;
  }

  public getRemainingEnergy(registry?: ObjectPropertiesRegistry): number {
    if (this.unlimited) {
      return this.getTotalEnergy(registry);
    }
    const energyEf = this.getEffect("energy");
    if (energyEf && energyEf.enabled) {
      const rem = energyEf.getRemainingAmount(registry, false);
      if (rem > 0.001) {
        return rem;
      }
      if (!this.isAllEffectsDepleted(registry)) {
        return Math.max(1.0, this.getTotalEnergy(registry) * this.getRemainingRatio(registry));
      }
      return 0;
    }
    if (this.getEnabledEffects().length > 0) {
      const ratio = this.getRemainingRatio(registry);
      return ratio <= 0.0001 ? 0 : ConsumableModule.NORMALIZED_PAYLOAD_TOTAL * ratio;
    }
    return 0;
  }

  public getConsumeRate(registry?: ObjectPropertiesRegistry): number {
    const energyEf = this.getEffect("energy");
    if (energyEf && energyEf.enabled) {
      return energyEf.getRate(registry);
    }
    return 0;
  }

  public getEatRate(registry?: ObjectPropertiesRegistry): number {
    return this.getConsumeRate(registry);
  }

  public getHealRate(registry?: ObjectPropertiesRegistry): number {
    const healthEf = this.getEffect("health");
    if (healthEf && healthEf.enabled) {
      return healthEf.getRate(registry);
    }
    return 0;
  }

  public getStaminaRate(registry?: ObjectPropertiesRegistry): number {
    const staminaEf = this.getEffect("stamina");
    if (staminaEf && staminaEf.enabled) {
      return staminaEf.getRate(registry);
    }
    return 0;
  }

  public setTotalPayload(total: number, registry?: ObjectPropertiesRegistry): void {
    const energyEf = this.getEffect("energy");
    if (energyEf) {
      energyEf.totalAmountProp.set(Math.max(1.0, total), registry);
    }
  }

  public setRemainingPayload(remaining: number, registry?: ObjectPropertiesRegistry): void {
    if (this.unlimited) return;
    const clampedRemaining = Math.max(0, remaining);
    const active = this.getEnabledEffects();
    if (active.length === 0) return;

    const energyEf = this.getEffect("energy");
    if (energyEf && energyEf.enabled) {
      const prevEnergyRem = energyEf.getRemainingAmount(registry, false);
      const totalEnergy = energyEf.getTotalAmount(registry);
      const newEnergyRem = Math.min(totalEnergy, clampedRemaining);
      const energyRate = energyEf.getRate(registry);

      if (clampedRemaining <= 0.001) {
        for (const ef of active) {
          ef.remainingAmountProp.set(0, registry);
        }
        return;
      }

      energyEf.remainingAmountProp.set(newEnergyRem, registry);

      // Keep companion effects (health / stamina) proportionally synchronized
      if (newEnergyRem < prevEnergyRem) {
        const energyDelta = prevEnergyRem - newEnergyRem;
        const secondsConsumed = energyRate > 0.001 ? energyDelta / energyRate : 0;
        const targetRatio = totalEnergy > 0.001 ? newEnergyRem / totalEnergy : 0;
        for (const ef of active) {
          if (ef.type === "energy") continue;
          const efTotal = ef.getTotalAmount(registry);
          const efRem = ef.getRemainingAmount(registry, false);
          const efRate = ef.getRate(registry);
          const bySeconds = secondsConsumed > 0 ? Math.max(0, efRem - efRate * secondsConsumed) : efRem;
          const byRatio = Math.max(0, Math.min(efTotal, efTotal * targetRatio));
          ef.remainingAmountProp.set(secondsConsumed > 0 ? Math.min(efRem, bySeconds) : byRatio, registry);
        }
      } else if (newEnergyRem > prevEnergyRem) {
        const targetRatio = totalEnergy > 0.001 ? newEnergyRem / totalEnergy : 0;
        for (const ef of active) {
          if (ef.type === "energy") continue;
          const efTotal = ef.getTotalAmount(registry);
          ef.remainingAmountProp.set(Math.max(0, Math.min(efTotal, efTotal * targetRatio)), registry);
        }
      }
      return;
    }

    const ratio = Math.max(0, Math.min(1.0, clampedRemaining / ConsumableModule.NORMALIZED_PAYLOAD_TOTAL));
    for (const ef of active) {
      const total = ef.getTotalAmount(registry);
      ef.remainingAmountProp.set(total * ratio, registry);
    }
  }

  /**
   * Authoritative server helper: applies resource delta across all enabled submodules
   * when a client snapshot reports a lower remaining payload.
   */
  public applyServerSyncDelta(
    clientRemaining: number,
    consumer: Character | null | undefined,
    consumableObj: GameObject,
    registry?: ObjectPropertiesRegistry
  ): void {
    if (this.unlimited) return;
    const curServerRemaining = this.getRemainingEnergy(registry);
    if (clientRemaining >= curServerRemaining) return;

    const active = this.getEnabledEffects();
    if (active.length === 0) return;

    const prevRatio = this.getRemainingRatio(registry);
    const totalPayload = this.getTotalEnergy(registry);
    const nextRatio = totalPayload > 0.001 ? Math.max(0, Math.min(1.0, clientRemaining / totalPayload)) : 0;
    const energyEf = this.getEffect("energy");
    const energyRate = energyEf && energyEf.enabled ? energyEf.getRate(registry) : 0;
    const energyDelta = energyEf && energyEf.enabled
      ? Math.max(0, energyEf.getRemainingAmount(registry, false) - Math.min(energyEf.getTotalAmount(registry), clientRemaining))
      : 0;
    const secondsConsumed = energyRate > 0.001 ? energyDelta / energyRate : 0;

    for (const ef of active) {
      const efTotal = ef.getTotalAmount(registry);
      const efPrev = ef.getRemainingAmount(registry, false);
      let efNext = efPrev;
      if (ef.type === "energy") {
        efNext = Math.max(0, Math.min(efTotal, clientRemaining));
      } else if (secondsConsumed > 0) {
        efNext = Math.max(0, efPrev - ef.getRate(registry) * secondsConsumed);
      } else if (prevRatio > 0.0001) {
        efNext = Math.max(0, Math.min(efTotal, efTotal * nextRatio));
      }
      const delta = Math.max(0, efPrev - efNext);
      ef.remainingAmountProp.set(efNext, registry);
      if (delta > 0 && consumer) {
        this.applyEffectTransferToConsumer(ef, delta, ef.getRate(registry), consumer);
      }
    }

    this.updateObjectScale(consumableObj, registry);
  }

  /**
   * Authoritative server helper: rolls back bounded overshoot across all enabled submodules
   * when a client reports stopping consumption with a higher remaining payload than the server.
   */
  public reconcileServerOvershoot(
    clientRemaining: number,
    consumer: Character | null | undefined,
    consumableObj: GameObject,
    registry?: ObjectPropertiesRegistry,
    maxRollbackJoules?: number
  ): number {
    if (this.unlimited) return 0;
    const curServerRemaining = this.getRemainingEnergy(registry);
    const totalPayload = this.getTotalEnergy(registry);
    const targetRemaining = Math.min(totalPayload, Math.max(0, clientRemaining));
    if (targetRemaining <= curServerRemaining + 0.05) return 0;

    const rawOvershoot = targetRemaining - curServerRemaining;
    const overshoot =
      maxRollbackJoules !== undefined
        ? Math.min(rawOvershoot, Math.max(0, maxRollbackJoules))
        : rawOvershoot;
    if (overshoot <= 0.01) return 0;

    const active = this.getEnabledEffects();
    if (active.length === 0) return 0;

    const energyEf = this.getEffect("energy");
    const energyRate = energyEf && energyEf.enabled ? energyEf.getRate(registry) : 0;
    const secondsOvershot = energyRate > 0.001 ? overshoot / energyRate : 0;

    for (const ef of active) {
      const efTotal = ef.getTotalAmount(registry);
      const efPrev = ef.getRemainingAmount(registry, false);
      let efNext = efPrev;
      if (ef.type === "energy") {
        efNext = Math.min(efTotal, efPrev + overshoot);
      } else if (secondsOvershot > 0) {
        efNext = Math.min(efTotal, efPrev + ef.getRate(registry) * secondsOvershot);
      } else {
        efNext = Math.min(efTotal, efTotal * (targetRemaining / Math.max(1, totalPayload)));
      }
      const refunded = Math.max(0, efNext - efPrev);
      ef.remainingAmountProp.set(efNext, registry);

      if (refunded > 0 && consumer) {
        if (ef.type === "energy") {
          if (consumer.energyPool && consumer.energyPool.enabled && !consumer.energyPool.infiniteEnergy) {
            const cur = consumer.energyPool.getCurrentEnergy(consumer.properties);
            consumer.energyPool.currentEnergyProp.set(Math.max(0, cur - refunded), consumer.properties);
          }
        } else if (ef.type === "stamina") {
          if (consumer.energyPool && consumer.energyPool.enabled) {
            const cur = consumer.energyPool.getCurrentStamina(consumer.properties);
            consumer.energyPool.setCurrentStamina(Math.max(0, cur - refunded), consumer.properties);
          }
        } else if (ef.type === "health") {
          if (consumer.healthModule && consumer.healthModule.enabled) {
            const curHp = consumer.healthModule.getCurrentHp(consumer.properties);
            if (curHp > 1) {
              consumer.healthModule.currentHpProp.set(Math.max(1, curHp - refunded), consumer.properties);
            }
          }
        }
      }
    }

    this.isConsumed = false;
    this.updateObjectScale(consumableObj, registry);
    return overshoot;
  }

  /**
   * Authoritative server helper: applies all remaining resource amounts from every enabled
   * submodule to the consumer and zeroes remaining amounts.
   */
  public settleRemainingEffects(
    consumer: Character | null | undefined,
    _consumableObj: GameObject,
    registry?: ObjectPropertiesRegistry
  ): void {
    if (this.unlimited) return;
    for (const ef of this.getEnabledEffects()) {
      const rem = ef.getRemainingAmount(registry, false);
      if (rem > 0.001 && consumer) {
        this.applyEffectTransferToConsumer(ef, rem, ef.getRate(registry), consumer);
      }
      ef.remainingAmountProp.set(0, registry);
    }
  }

  private applyEffectTransferToConsumer(
    ef: ConsumableEffectSubmodule,
    transferAmount: number,
    ratePerSec: number,
    consumer: Character
  ): void {
    if (transferAmount <= 0) return;

    if (ef.type === "energy") {
      if (consumer.energyPool && consumer.energyPool.enabled) {
        const curEnergy = consumer.energyPool.getCurrentEnergy(consumer.properties);
        const maxEnergy = consumer.energyPool.getMaxEnergy(consumer.properties);
        const updatedEnergy = Math.min(maxEnergy, curEnergy + transferAmount);
        consumer.energyPool.currentEnergyProp.set(updatedEnergy, consumer.properties);
      }
      return;
    }

    if (ef.type === "health") {
      if (ratePerSec > 0 && consumer.healthModule && consumer.healthModule.enabled) {
        const color = this.unlimited ? "#ec4899" : "#22c55e";
        const healIcon = (this.tag === "medpack" || this.tag === "medical") ? "🩹" : "🍎";
        if (consumer.healthModule.isServerAuthoritativeOnly) {
          if (!(consumer as any).isRemotePlayer) {
            consumer.healthModule.registerContinuousModifier({
              id: "consumable_nutrition",
              name: healIcon,
              type: "continuous",
              rate: ratePerSec,
              color,
              isHeal: true,
            });
          }
        } else {
          consumer.healthModule.heal(transferAmount, consumer.properties, {
            id: "consumable_nutrition",
            name: healIcon,
            type: "continuous",
            rate: ratePerSec,
            color,
            isHeal: true,
          });
        }
      }
      return;
    }

    if (ef.type === "stamina") {
      if (consumer.energyPool && consumer.energyPool.enabled) {
        const curStamina = consumer.energyPool.getCurrentStamina(consumer.properties);
        consumer.energyPool.setCurrentStamina(curStamina + transferAmount, consumer.properties);
      }
    }
  }

  private updateObjectScale(consumableObj: GameObject, registry?: ObjectPropertiesRegistry): void {
    if (!this.initialColliderRadius || this.initialColliderRadius <= 0) {
      this.initialColliderRadius = consumableObj.colliderRadius > 0 ? consumableObj.colliderRadius : 0.26;
    }
    if (!this.initialMass || this.initialMass <= 0) {
      this.initialMass = consumableObj.mass > 0 ? consumableObj.mass : 1.0;
    }
    const currentScale = this.getScale(registry);
    const targetRadius = Math.max(this.minRadiusFloor, this.initialColliderRadius * currentScale);
    consumableObj.colliderRadius = targetRadius;
    if (consumableObj.colliderModule) {
      consumableObj.colliderModule.radius = targetRadius;
    }
    const targetMass = Math.max(0.05, this.initialMass * (currentScale ** 3));
    consumableObj.mass = targetMass;
    if (consumableObj.rigidbodyModule) {
      consumableObj.rigidbodyModule.mass = targetMass;
    }
  }

  /**
   * Continuous consume action executed when a character consumes this held object.
   * Iterates over all enabled effect submodules (energy, health, stamina),
   * transfers each resource into the consumer, updates physical size, and
   * disposes of the object when all enabled effects are 100% depleted.
   */
  public consume(
    dt: number,
    consumer: Character,
    consumableObj: GameObject,
    objects?: GameObject[],
    arena?: Arena,
    speedMultiplier?: number
  ): { watts: number; joules: number; isDepleted: boolean } {
    const activeEffects = this.getEnabledEffects();
    if (!this.enabled || dt <= 0 || this.isConsumed || activeEffects.length === 0) {
      return { watts: 0, joules: 0, isDepleted: this.isConsumed };
    }

    const mult = Math.max(
      0.01,
      speedMultiplier !== undefined
        ? speedMultiplier
        : (consumer.consumeModule ? consumer.consumeModule.getConsumptionSpeedMultiplier(consumer.properties) : 1.0)
    );
    const registry = consumableObj.properties;

    if (!this.unlimited && this.isAllEffectsDepleted(registry)) {
      this.finishConsumption(consumer, consumableObj, objects, arena);
      return { watts: 0, joules: 0, isDepleted: true };
    }

    let energyWatts = 0;
    let energyJoules = 0;
    let didTransferAny = false;

    for (const ef of activeEffects) {
      const ratePerSec = ef.getRate(registry) * mult;
      const demand = ratePerSec * dt;
      const remaining = ef.getRemainingAmount(registry, this.unlimited);
      const transfer = this.unlimited ? demand : Math.min(remaining, demand);

      if (transfer <= 0) continue;

      if (!this.unlimited) {
        const newRemaining = Math.max(0, remaining - transfer);
        ef.remainingAmountProp.set(newRemaining, registry);
        didTransferAny = true;
      }

      this.applyEffectTransferToConsumer(ef, transfer, ratePerSec, consumer);

      if (ef.type === "energy") {
        energyWatts = ratePerSec;
        energyJoules = transfer;
      }
    }

    if (this.unlimited) {
      return {
        watts: energyWatts,
        joules: energyJoules,
        isDepleted: false,
      };
    }

    if (didTransferAny && !(consumableObj as any).isServerEntity) {
      (consumableObj as any)._lastLocalConsumeMs = performance.now();
    }

    this.updateObjectScale(consumableObj, registry);

    const isDepleted = this.isAllEffectsDepleted(registry);
    if (isDepleted) {
      this.finishConsumption(consumer, consumableObj, objects, arena);
    }

    return {
      watts: energyWatts,
      joules: energyJoules,
      isDepleted,
    };
  }

  // Legacy eat alias
  public eat(
    dt: number,
    consumer: Character,
    consumableObj: GameObject,
    arena?: Arena,
    objects?: GameObject[],
    speedMultiplier?: number
  ): { watts: number; joules: number; isDepleted: boolean } {
    return this.consume(dt, consumer, consumableObj, objects, arena, speedMultiplier);
  }

  /**
   * Finalizes the consumption when all enabled effects are drained.
   * Drops the object from the character's hands and removes it from the world.
   */
  public finishConsumption(
    consumer: Character,
    consumableObj: GameObject,
    objects?: GameObject[],
    _arena?: Arena
  ): void {
    if (this.unlimited) {
      console.warn(`🍎 [Consumable] finishConsumption blocked on unlimited consumable ${consumableObj.id}`);
      return;
    }

    console.log(`🍎 [Consumable] finishConsumption called for ${consumableObj.id} heldBy=${consumableObj.heldBy?.name || consumer.name}`);
    this.isConsumed = true;
    for (const ef of this.effects) {
      ef.remainingAmountProp.set(0, consumableObj.properties);
    }

    // Notify online session or consumer that this consumable was depleted and should be deleted across network
    if (typeof (consumer as any)._onConsumableConsumed === "function") {
      try { (consumer as any)._onConsumableConsumed(consumableObj.id); } catch (_) {}
    }
    if (typeof (consumableObj as any)._onConsumed === "function") {
      try { (consumableObj as any)._onConsumed(consumableObj.id); } catch (_) {}
    }

    // Detach from character's hands, grapple leash, or telekinetic tether
    if (consumer.heldObject === consumableObj) {
      consumer.heldObject = null;
    }
    if (consumer.grappledTarget === consumableObj) {
      consumer.releaseGrapple();
    }
    if (consumer.telekineticTarget === consumableObj) {
      consumer.telekineticTarget = null;
    }
    consumableObj.isHeld = false;
    consumableObj.heldBy = null;
    (consumableObj as any).grappledBy = null;
    (consumableObj as any).telekinesedBy = null;

    // CLIENTS SHOULD NEVER PREEMPTIVELY DELETE OBJECTS IN MULTIPLAYER!
    // In online mode, the authoritative server dictates object deletions via objectDeletionEvents.
    const isOnline = Boolean(
      (consumer as any)._isInOnlineMode ||
      (typeof window !== "undefined" && ((window as any)._isOnlineModeActive || (window as any).onlineSessionManager?.isConnected))
    );
    if (isOnline) {
      return;
    }

    // Singleplayer / local cleanup only:
    if (objects && Array.isArray(objects)) {
      const idx = objects.indexOf(consumableObj);
      if (idx !== -1) {
        objects.splice(idx, 1);
      }
    }
    if (_arena && Array.isArray((_arena as any).entities)) {
      const aIdx = (_arena as any).entities.indexOf(consumableObj);
      if (aIdx !== -1) {
        (_arena as any).entities.splice(aIdx, 1);
      }
    }
  }
}

// Aliases for backwards compatibility with any existing imports
export const FoodModule = ConsumableModule;
export type FoodModuleOptions = ConsumableModuleOptions;
