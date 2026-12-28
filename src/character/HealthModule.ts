import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import type { Character } from "./Character.js";
import type { Arena } from "../engine/Arena.js";

export interface HealthModifierSource {
  id: string;
  name: string;
  color?: string;
  type?: "continuous" | "instant";
  rate?: number;
  amount?: number;
  isHeal?: boolean;
  fromServer?: boolean;
  attackerId?: string | null;
  /** Optional tick grace period before expiring a continuous modifier (e.g. for 20Hz network updates). */
  graceTicks?: number;
}

export interface ActiveHealthModifier {
  id: string;
  name: string;
  color: string;
  type: "continuous" | "instant";
  isHeal: boolean;
  order: number;
  rateOrAmount: number;
  duration?: number;
  graceTicks?: number;
  lastReportedTick: number;
}

export interface HealthModuleOptions {
  baseMaxHp?: number;
  maxHp?: number;
  currentHp?: number;
  baseMaxHealRate?: number;
  maxHealRate?: number;
  joulesPerHp?: number;
  hpPerJoule?: number;
  consumesEnergy?: boolean;
  enabled?: boolean;
}

export class HealthModule {
  public id = "health";
  public name = "Health & Vitality";
  public enabled = true;

  /**
   * When true (on remote player ghosts and online combat dummies), HP changes are
   * driven strictly by authoritative server snapshots so local predicted impacts or
   * local regen ticks never fight with trailing server snapshots and cause health bar jitter.
   */
  public isServerAuthoritativeOnly = false;

  /** Timestamp (performance.now()) when this entity last took damage locally */
  public lastDamageTime = 0;

  /** Canonical ID of the last non-self attacker and timestamp of last damaging hit */
  public lastAttackerId: string | null = null;
  public lastAttackerTimeMs: number = 0;
  /** Canonical ID of the attacker whose blow reduced HP to <= 0 (null for self/environmental-without-attacker deaths) */
  public lethalAttackerId: string | null = null;

  /** Active health modifiers (continuous DOT/HOT and instant bursts) */
  private _activeModifiers: Map<string, ActiveHealthModifier> = new Map();
  private _nextModifierOrder: number = 1;
  private _currentTick: number = 0;

  /** Baseline max health value */
  public baseMaxHp: number;
  /** Effective maximum health (can be modified by buffs/debuffs) */
  public maxHpProp: DynamicProperty;
  /** Current live HP */
  public currentHpProp: DynamicProperty;

  /** Baseline max heal rate (HP / second) */
  public baseMaxHealRate: number;
  /** Effective max heal rate (HP / second) */
  public maxHealRateProp: DynamicProperty;

  /** Biological healing metabolic cost: how many Joules of energy each 1 HP costs */
  public joulesPerHpProp: DynamicProperty;

  /** Alias for backwards compatibility */
  public get hpPerJouleProp(): DynamicProperty {
    return this.joulesPerHpProp;
  }
  public set hpPerJouleProp(prop: DynamicProperty) {
    this.joulesPerHpProp = prop;
  }

  /** Toggle indicating whether healing draws energy from EnergyPool */
  public consumesEnergy: boolean = false;
  /** Whether healing is allowed to run when pool power cannot provide 100% full wattage */
  public allowPartialPower: boolean = true;

  // Behavior-driven maximum healing power capacity (Watts)
  public maxPowerProp: DynamicProperty;

  /** Optional callback invoked when entity dies and respawns */
  public onDeathRespawn?: (entity: Character, respawnPos: { x: number; y: number; z: number }) => void;

  constructor(options?: HealthModuleOptions & { maxPower?: number; allowPartialPower?: boolean }) {
    this.baseMaxHp = options?.baseMaxHp ?? 100.0;
    const initialMaxHp = options?.maxHp ?? this.baseMaxHp;
    this.maxHpProp = new DynamicProperty(initialMaxHp);
    this.currentHpProp = new DynamicProperty(options?.currentHp ?? initialMaxHp);

    this.baseMaxHealRate = options?.baseMaxHealRate ?? 5.0;
    this.maxHealRateProp = new DynamicProperty(options?.maxHealRate ?? this.baseMaxHealRate);

    // Default 25 Joules per 1 HP (at 5 HP/s = 125 W)
    let initialJoulesPerHp = 25.0;
    if (options?.joulesPerHp !== undefined) {
      initialJoulesPerHp = options.joulesPerHp;
    } else if (options?.hpPerJoule !== undefined) {
      initialJoulesPerHp = options.hpPerJoule < 1.0 ? 1.0 / Math.max(0.0001, options.hpPerJoule) : options.hpPerJoule;
    }
    this.joulesPerHpProp = new DynamicProperty(initialJoulesPerHp);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 300.0);

    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;
    if (options?.enabled !== undefined) this.enabled = options.enabled;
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

  public get maxHp(): number {
    return this.maxHpProp.literalValue;
  }

  public set maxHp(val: number) {
    this.maxHpProp.literalValue = Math.max(1, val);
  }

  public get currentHp(): number {
    return this.currentHpProp.literalValue;
  }

  public set currentHp(val: number) {
    this.currentHpProp.literalValue = Math.max(0, Math.min(this.maxHp, val));
  }

  public get maxHealRate(): number {
    return this.maxHealRateProp.literalValue;
  }

  public set maxHealRate(val: number) {
    this.maxHealRateProp.literalValue = Math.max(0, val);
  }

  public get joulesPerHp(): number {
    return this.joulesPerHpProp.literalValue;
  }

  public set joulesPerHp(val: number) {
    this.joulesPerHpProp.literalValue = Math.max(0.0001, val);
  }

  public getJoulesPerHp(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.0001, this.joulesPerHpProp.get(registry));
  }

  public get hpPerJoule(): number {
    return this.joulesPerHpProp.literalValue;
  }

  public set hpPerJoule(val: number) {
    this.joulesPerHpProp.literalValue = Math.max(0.0001, val);
  }

  public getHpPerJoule(registry?: ObjectPropertiesRegistry): number {
    return this.getJoulesPerHp(registry);
  }

  public getMaxHp(registry?: ObjectPropertiesRegistry): number {
    return this.maxHpProp.get(registry);
  }

  public getCurrentHp(registry?: ObjectPropertiesRegistry): number {
    return this.currentHpProp.get(registry);
  }

  public getMaxHealRate(registry?: ObjectPropertiesRegistry): number {
    return this.maxHealRateProp.get(registry);
  }

  public getActiveModifiers(_registry?: ObjectPropertiesRegistry): ActiveHealthModifier[] {
    return Array.from(this._activeModifiers.values());
  }

  public hasActiveContinuousModifier(isHeal: boolean, excludeIds?: string[]): boolean {
    for (const mod of this._activeModifiers.values()) {
      if (mod.type === "continuous" && mod.isHeal === isHeal && mod.rateOrAmount > 0.001) {
        if (!excludeIds || !excludeIds.includes(mod.id)) {
          return true;
        }
      }
    }
    return false;
  }

  public getActiveContinuousModifierRate(isHeal: boolean, excludeIds?: string[]): number {
    let total = 0;
    for (const mod of this._activeModifiers.values()) {
      if (mod.type === "continuous" && mod.isHeal === isHeal && mod.rateOrAmount > 0.001) {
        if (!excludeIds || !excludeIds.includes(mod.id)) {
          total += mod.rateOrAmount;
        }
      }
    }
    return total;
  }

  public registerContinuousModifier(source: HealthModifierSource): void {
    const existing = this._activeModifiers.get(source.id);
    if (!existing) {
      this._activeModifiers.set(source.id, {
        id: source.id,
        name: source.name,
        color: source.color ?? (source.isHeal ? "#22c55e" : "#ef4444"),
        type: "continuous",
        isHeal: source.isHeal ?? false,
        order: this._nextModifierOrder++,
        rateOrAmount: source.rate ?? 0,
        graceTicks: source.graceTicks ?? 0,
        lastReportedTick: this._currentTick,
      });
    } else {
      existing.rateOrAmount = source.rate ?? existing.rateOrAmount;
      existing.lastReportedTick = this._currentTick;
      if (source.graceTicks !== undefined) existing.graceTicks = source.graceTicks;
      if (source.name) existing.name = source.name;
      if (source.color) existing.color = source.color;
    }
  }

  public registerInstantModifier(source: HealthModifierSource, amount: number): void {
    const existing = this._activeModifiers.get(source.id);
    if (!existing) {
      this._activeModifiers.set(source.id, {
        id: source.id,
        name: source.name,
        color: source.color ?? (source.isHeal ? "#22c55e" : "#f87171"),
        type: "instant",
        isHeal: source.isHeal ?? false,
        order: this._nextModifierOrder++,
        rateOrAmount: amount,
        duration: 0.75,
        lastReportedTick: this._currentTick,
      });
    } else {
      existing.rateOrAmount = amount;
      existing.duration = 0.75;
      existing.lastReportedTick = this._currentTick;
    }
  }

  public takeDamage(amount: number, registry?: ObjectPropertiesRegistry, source?: HealthModifierSource): void {
    if (!this.enabled || amount <= 0) return;
    if (this.isServerAuthoritativeOnly && !source?.fromServer) return;

    this.lastDamageTime = performance.now();
    const cur = this.getCurrentHp(registry);
    const updated = Math.max(0, cur - amount);
    if (source?.attackerId) {
      this.lastAttackerId = source.attackerId;
      this.lastAttackerTimeMs = this.lastDamageTime;
    }
    if (cur > 0.0001 && updated <= 0.0001) {
      this.lethalAttackerId = source?.attackerId ?? null;
    }
    this.currentHpProp.set(updated, registry);

    // Register modifier for live HUD feedback
    if (source && source.type === "continuous") {
      this.registerContinuousModifier({
        id: source.id,
        name: source.name,
        color: source.color ?? "#a855f7",
        type: "continuous",
        isHeal: false,
        rate: source.rate ?? amount * 60,
        graceTicks: source.graceTicks,
      });
    } else {
      this.registerInstantModifier({
        id: source?.id ?? "collision_damage",
        name: source?.name ?? "💢",
        color: source?.color ?? "#f87171",
        type: "instant",
        isHeal: false,
      }, source?.amount ?? amount);
    }
  }

  public heal(amount: number, registry?: ObjectPropertiesRegistry, source?: HealthModifierSource): void {
    if (!this.enabled || amount <= 0) return;
    if (this.isServerAuthoritativeOnly && !source?.fromServer) return;

    const cur = this.getCurrentHp(registry);
    const max = this.getMaxHp(registry);
    const updated = Math.min(max, cur + amount);
    this.currentHpProp.set(updated, registry);

    // Register modifier for live HUD feedback
    if (source && source.type === "continuous") {
      this.registerContinuousModifier({
        id: source.id,
        name: source.name,
        color: source.color ?? "#22c55e",
        type: "continuous",
        isHeal: true,
        rate: source.rate ?? amount * 60,
        graceTicks: source.graceTicks,
      });
    } else {
      this.registerInstantModifier({
        id: source?.id ?? "heal",
        name: source?.name ?? "❤️‍🩹",
        color: source?.color ?? "#22c55e",
        type: "instant",
        isHeal: true,
      }, source?.amount ?? amount);
    }
  }

  /**
   * Clears attacker attribution tracking state (called on reset/respawn).
   */
  public clearAttackerState(): void {
    this.lastAttackerId = null;
    this.lastAttackerTimeMs = 0;
    this.lethalAttackerId = null;
  }

  /**
   * Resets health state back to full health and clears active modifiers.
   */
  public reset(registry?: ObjectPropertiesRegistry): void {
    const max = this.getMaxHp(registry);
    this.currentHpProp.set(max, registry);
    this._activeModifiers.clear();
    this.clearAttackerState();
  }

  /**
   * Continuous per-frame health tick:
   * Heals current HP up to maxHp at maxHealRate * dt.
   * If HP drops to 0 or below, triggers character death and respawn.
   */
  public update(dt: number, character: Character, arena?: Arena): void {
    if (!this.enabled || (character as any).isDying) return;

    const isOnline = (character as any)._isInOnlineMode === true;
    const isServerEntity = (character as any).isServerEntity === true;
    const isLocalAiBot = character.controllerType === "ai" && character.role === "local_ai";
    if (isLocalAiBot) {
      this.isServerAuthoritativeOnly = false;
    } else if ((isOnline || (character as any).isRemotePlayer) && !isServerEntity) {
      this.isServerAuthoritativeOnly = true;
    } else if (!isOnline && !(character as any).isRemotePlayer) {
      this.isServerAuthoritativeOnly = false;
    }

    const registry = character.properties;
    const current = this.getCurrentHp(registry);
    const max = this.getMaxHp(registry);

    // Passive regeneration if wounded and alive:
    // Run metabolic demand + HUD modifier prediction for local characters in both local and online modes,
    // while keeping actual HP mutation guarded by !isServerAuthoritativeOnly so online HP stays server-authoritative.
    let activeHealRate = 0;
    const isRemote = Boolean((character as any).isRemotePlayer);
    const isDummyChar = Boolean((character as any).isDummy) || (character as any).role === "dummy";
    const shouldPredictPassiveHeal = !this.isServerAuthoritativeOnly || (!isRemote && !isDummyChar);
    if (shouldPredictPassiveHeal) {
      if (current > 0 && current < max - 0.001) {
        const healRate = this.getMaxHealRate(registry);
        if (healRate > 0) {
          let effectiveHealRate = healRate;
          // Bio-regeneration power limit: Power = healRate * (Joules / HP)
          const joulesPerHp = this.getJoulesPerHp(registry);
          const rawPowerWatts = healRate * Math.max(0.0001, joulesPerHp);
          const maxPower = this.maxPowerProp.get(registry);
          let powerWatts = rawPowerWatts;
          if (powerWatts > maxPower) {
            if (!this.allowPartialPower) {
              effectiveHealRate = 0;
              powerWatts = 0;
            } else {
              powerWatts = maxPower;
            }
          }
          if (powerWatts > 0) {
            if (this.consumesEnergy && character.energyPool && character.energyPool.enabled) {
              const granted = character.energyPool.requestPower(powerWatts, dt, registry, false, "health_regen", this.allowPartialPower);
              effectiveHealRate = granted <= 0 ? 0 : healRate * Math.min(1.0, granted / rawPowerWatts);
            } else {
              effectiveHealRate = healRate * Math.min(1.0, powerWatts / rawPowerWatts);
            }
          }
          if (effectiveHealRate > 0) {
            activeHealRate = effectiveHealRate;
            if (!this.isServerAuthoritativeOnly) {
              const nextHp = Math.min(max, current + effectiveHealRate * dt);
              if (nextHp >= max - 0.001) {
                this.currentHpProp.set(max, registry);
              } else {
                this.currentHpProp.set(nextHp, registry);
              }
            }
          }
        }
      } else if (!this.isServerAuthoritativeOnly && current >= max - 0.001 && current !== max) {
        this.currentHpProp.set(max, registry);
      }

      if (activeHealRate > 0.001) {
        this.registerContinuousModifier({
          id: "passive_heal",
          name: "❤️‍🩹",
          color: "#22c55e",
          type: "continuous",
          isHeal: true,
          rate: activeHealRate,
        });
      } else {
        this._activeModifiers.delete("passive_heal");
      }
    }

    // Clean up expired continuous and instant modifiers
    for (const [id, mod] of this._activeModifiers.entries()) {
      if (mod.type === "continuous") {
        const allowedAge = mod.graceTicks ?? 0;
        if (this._currentTick - mod.lastReportedTick > allowedAge) {
          this._activeModifiers.delete(id);
        }
      } else if (mod.type === "instant") {
        if (mod.duration !== undefined) {
          mod.duration -= dt;
          if (mod.duration <= 0) {
            this._activeModifiers.delete(id);
          }
        }
      }
    }

    this._currentTick++;

    // Check death condition
    if (this.getCurrentHp(registry) <= 0.0001) {
      // In online multiplayer mode, death/respawn is authoritative: the server picks the respawn location
      // and broadcasts DeathRespawnEvent so the character does not glitch between different positions.
      if (isOnline && !isServerEntity) {
        // Drop carried objects at death location immediately before respawn!
        if (typeof (character as any).releaseAllGrabs === "function") {
          (character as any).releaseAllGrabs(arena);
        }
        (character as any).isAwaitingRespawn = true;
        (character as any).hasDiedAwaitingNewPickup = true;
      } else if (!isOnline) {
        this.dieAndRespawn(character, arena);
      }
    }
  }

  /**
   * Authoritative clearing spawn points (West, East, Southwest, Southeast).
   * Open clearings safely away from arena cover walls.
   */
  public static readonly DEFAULT_QUARRY_RESPAWN_SPAWNS: ReadonlyArray<{ x: number; y: number; z: number }> = [
    { x: 7.5, y: 7.5, z: 0 },   // Slot 1 (Northwest quadrant)
    { x: 22.5, y: 7.5, z: 0 },  // Slot 2 (Northeast quadrant)
    { x: 7.5, y: 22.5, z: 0 },  // Slot 3 (Southwest quadrant)
    { x: 22.5, y: 22.5, z: 0 }, // Slot 4 (Southeast quadrant)
    { x: 15.0, y: 7.0, z: 0 },  // Slot 5 (North midfield clearing)
    { x: 15.0, y: 23.0, z: 0 }, // Slot 6 (South midfield clearing)
    { x: 7.0, y: 15.0, z: 0 },  // Slot 7 (West midfield clearing)
    { x: 23.0, y: 15.0, z: 0 }, // Slot 8 (East midfield clearing)
  ];

  public static RESPAWN_SPAWNS: ReadonlyArray<{ x: number; y: number; z: number }> =
    HealthModule.DEFAULT_QUARRY_RESPAWN_SPAWNS;

  public static setActiveRespawnSpawns(spawns: ReadonlyArray<{ x: number; y: number; z?: number }>): void {
    if (!Array.isArray(spawns) || spawns.length === 0) return;
    HealthModule.RESPAWN_SPAWNS = spawns.map((sp) => ({
      x: sp.x,
      y: sp.y,
      z: sp.z ?? 0,
    }));
  }

  /**
   * Deterministically or randomly selects an open clearing spawn location.
   * Can exclude a near position (e.g. death location) and filter out locations currently occupied by other entities.
   */
  public static getRandomSpawnPosition(options?: {
    excludeNearPos?: { x: number; y: number };
    minDistance?: number;
    existingEntities?: Array<{ position: { x: number; y: number } }>;
    fallbackSlotIndex?: number;
  }): { x: number; y: number; z: number } {
    const minD = options?.minDistance ?? 5.0;
    const candidates = HealthModule.RESPAWN_SPAWNS.filter((sp) => {
      if (options?.excludeNearPos) {
        const d = Math.hypot(sp.x - options.excludeNearPos.x, sp.y - options.excludeNearPos.y);
        if (d < minD) return false;
      }
      if (options?.existingEntities && options.existingEntities.length > 0) {
        for (const ent of options.existingEntities) {
          if (!ent || !ent.position) continue;
          const distToEntity = Math.hypot(sp.x - ent.position.x, sp.y - ent.position.y);
          if (distToEntity < 2.5) return false;
        }
      }
      return true;
    });

    if (candidates.length > 0) {
      return candidates[Math.floor(Math.random() * candidates.length)];
    }

    // Fallback: If all open clearings are occupied, exclude just the near position if possible
    if (options?.excludeNearPos) {
      const relaxed = HealthModule.RESPAWN_SPAWNS.filter((sp) => {
        return Math.hypot(sp.x - options.excludeNearPos!.x, sp.y - options.excludeNearPos!.y) >= minD;
      });
      if (relaxed.length > 0) {
        return relaxed[Math.floor(Math.random() * relaxed.length)];
      }
    }

    if (options?.fallbackSlotIndex !== undefined) {
      return HealthModule.RESPAWN_SPAWNS[options.fallbackSlotIndex % HealthModule.RESPAWN_SPAWNS.length];
    }

    return HealthModule.RESPAWN_SPAWNS[Math.floor(Math.random() * HealthModule.RESPAWN_SPAWNS.length)];
  }

  /**
   * Resets character state on death:
   * Delegates directly to character.dieAndRespawn to restore HP, energy pool, and energy buses.
   */
  public dieAndRespawn(character: Character, arena?: Arena, explicitPos?: { x: number; y: number; z?: number }): void {
    character.dieAndRespawn(arena, explicitPos);
  }
}
