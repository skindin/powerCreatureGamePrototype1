import { GameObject, type Vector2D } from "../../engine/GameObject.js";
import { ConsumableModule } from "../../engine/ConsumableModule.js";
import { RollModule } from "../../engine/RollModule.js";
import { ThrowModule } from "../ThrowModule.js";
import { BallisticTrajectorySolver } from "../BallisticTrajectorySolver.js";
import type { PrefabManager } from "../../engine/prefab/PrefabManager.js";
import type { Character, AnticipatedModifier, AutoBarfPreviewSpec } from "../Character.js";
import type { Arena } from "../../engine/Arena.js";
import type { VomitControlBlock } from "../../input/schema/ControlSchemaTypes.js";

const BARF_BALL_PREFAB_ID = "prefab_barf_ball";

/**
 * Isolated capability slice for Projectile Vomit ("Throw Up").
 * Supports staging & trajectory preview via BallisticTrajectorySolver,
 * deducts stored food energy from the character's EnergyPool, shrinks the character
 * immediately, spawns a physical consumable freebody glob on the ballistic arc,
 * and applies conservation-of-momentum recoil.
 */
export class VomitCapability {
  private static _globCounter = 1;
  private static _defaultPrefabManager: PrefabManager | null = null;

  public static registerDefaultPrefabManager(pm: PrefabManager): void {
    this._defaultPrefabManager = pm;
  }

  public static canVomit(char: Character): boolean {
    const mod = char.vomitModule;
    return Boolean(mod && mod.enabled && char.energyPool && char.energyPool.enabled && !char.isDying);
  }

  public static isVomitBall(char: Character, obj: GameObject | null | undefined): boolean {
    if (!obj || obj.isCharacter || !obj.consumableModule) return false;
    if (obj.prefabId === BARF_BALL_PREFAB_ID) return true;
    const tag = (char.vomitModule?.consumableTag || "vomit").trim().toLowerCase();
    return (obj.consumableModule.tag || "").trim().toLowerCase() === tag;
  }

  private static createBarfBallFromPrefab(opts: {
    globId: string;
    spawnX: number;
    spawnY: number;
    spawnZ: number;
    vx?: number;
    vy?: number;
    vz?: number;
    globMass: number;
    globRadius: number;
    totalEnergyCap: number;
    initialEnergy: number;
    maxRadiusAtCap: number;
    maxMassAtCap?: number;
    minScaleFloor?: number;
    fallbackColor?: string;
    fallbackTag?: string;
    fallbackConsumeRateWatts?: number;
    fallbackBumpiness?: number;
    overrideColor?: string;
    overrideTag?: string;
    overrideConsumeRateWatts?: number;
    arena?: Arena;
  }): GameObject {
    const pm = ((opts.arena as any)?.prefabManager as PrefabManager | undefined) || this._defaultPrefabManager;
    const prefab = pm?.get(BARF_BALL_PREFAB_ID);
    const bumpSeed = this.deterministicSeedFromId(opts.globId);
    const minScale = opts.minScaleFloor ?? 0.25;

    if (prefab) {
      const glob = prefab.instantiate({ x: opts.spawnX, y: opts.spawnY, z: opts.spawnZ });
      glob.id = opts.globId;
      glob.name = `Barf Ball (${Math.round(opts.initialEnergy)}J)`;
      glob.position.x = opts.spawnX;
      glob.position.y = opts.spawnY;
      glob.position.z = opts.spawnZ;
      glob.velocity.x = opts.vx ?? 0;
      glob.velocity.y = opts.vy ?? 0;
      if (glob.rigidbodyModule) {
        glob.rigidbodyModule.hasVerticalVelocity = true;
      }
      glob.verticalVelocity = opts.vz ?? 0;
      glob.mass = opts.globMass;
      if (glob.rigidbodyModule) {
        glob.rigidbodyModule.massProp.set(opts.globMass, glob.properties);
      }
      glob.colliderRadius = opts.globRadius;
      if (glob.colliderModule) {
        glob.colliderModule.radiusProp.set(opts.globRadius, glob.properties);
      }
      if (opts.overrideColor) {
        glob.color = opts.overrideColor;
      }
      if (glob.rollModule) {
        glob.rollModule.seed = bumpSeed;
      }
      const barfRate = opts.overrideConsumeRateWatts || opts.fallbackConsumeRateWatts || 900;
      if (!glob.consumableModule) {
        glob.consumableModule = new ConsumableModule({
          tag: opts.fallbackTag || "vomit",
          effects: [
            {
              type: "energy",
              enabled: true,
              totalAmount: opts.totalEnergyCap,
              remainingAmount: opts.initialEnergy,
              rate: barfRate,
            },
          ],
          minScaleFloor: minScale,
          minRadiusFloor: 0.12,
          enabled: true,
        });
      } else {
        glob.consumableModule.enabled = true;
        glob.consumableModule.isConsumed = false;
        glob.consumableModule.removeEffect("stamina");
        glob.consumableModule.removeEffect("health");
        glob.consumableModule.setEnergyEffect(
          opts.totalEnergyCap,
          opts.initialEnergy,
          opts.overrideConsumeRateWatts !== undefined && opts.overrideConsumeRateWatts > 0
            ? opts.overrideConsumeRateWatts
            : undefined,
          glob.properties
        );
      }
      glob.consumableModule.initialColliderRadius = opts.maxRadiusAtCap;
      if (opts.maxMassAtCap !== undefined) {
        glob.consumableModule.initialMass = opts.maxMassAtCap;
      }
      if (opts.overrideTag) {
        glob.consumableModule.tag = opts.overrideTag;
      }
      glob.overriddenProperties.add("name");
      glob.overriddenProperties.add("mass");
      glob.overriddenProperties.add("colliderRadius");
      glob.overriddenProperties.add("consumable_totalEnergy");
      glob.isRuntimeSpawned = true;
      return glob;
    }

    const bumpiness = Math.max(0, Math.min(1.0, opts.fallbackBumpiness ?? 0.65));
    const glob = new GameObject({
      id: opts.globId,
      name: `Barf Ball (${Math.round(opts.initialEnergy)}J)`,
      position: { x: opts.spawnX, y: opts.spawnY, z: opts.spawnZ },
      velocity: { x: opts.vx ?? 0, y: opts.vy ?? 0 },
      verticalVelocity: opts.vz ?? 0,
      hasVerticalVelocity: true,
      mass: opts.globMass,
      staticGroundFrictionMod: 0.42,
      dynamicGroundFrictionMod: 0.42,
      bounceMod: 0.25,
      rollModule: new RollModule({
        rollResistance: 0.25,
        enabled: true,
        bumpyRollEnabled: bumpiness > 0.01,
        bumpiness,
        seed: bumpSeed,
      }),
      hasGravity: true,
      hasVerticalPosition: true,
      colliderRadius: opts.globRadius,
      color: opts.overrideColor || opts.fallbackColor || "#65a30d",
    });
    glob.isRuntimeSpawned = true;
    if (glob.bounceModule) {
      glob.bounceModule.verticalBounce = true;
    }
    glob.consumableModule = new ConsumableModule({
      tag: opts.overrideTag || opts.fallbackTag || "vomit",
      effects: [
        {
          type: "energy",
          enabled: true,
          totalAmount: opts.totalEnergyCap,
          remainingAmount: opts.initialEnergy,
          rate: opts.overrideConsumeRateWatts || opts.fallbackConsumeRateWatts || 900,
        },
      ],
      minScaleFloor: minScale,
      minRadiusFloor: 0.12,
      enabled: true,
    });
    glob.consumableModule.initialColliderRadius = opts.maxRadiusAtCap;
    if (opts.maxMassAtCap !== undefined) {
      glob.consumableModule.initialMass = opts.maxMassAtCap;
    }
    return glob;
  }

  public static canDepositIntoMouth(char: Character): boolean {
    if (!this.canVomit(char) || char.isHeld) return false;
    const activeBall = char.heldObject || char.grappledTarget;
    return !activeBall || this.isVomitBall(char, activeBall);
  }

  public static computeGlobPhysicalSize(
    char: Character,
    totalEnergy: number
  ): { globRadius: number; globMass: number } {
    const mod = char.vomitModule;
    const pool = char.energyPool;
    const growthMod = char.energyGrowthModule;
    const safeEnergy = Math.max(10, totalEnergy);
    let globMass = Math.max(0.15, Math.min(8.5, safeEnergy / 2200));

    if (growthMod && growthMod.enabled && pool) {
      const maxEnergy = Math.max(100, pool.getMaxEnergy(char.properties));
      const baseM = growthMod.baseValues["mass"] ?? char.baseMass;
      const spanM = Math.max(0.1, growthMod.maxScaleMultiplier - growthMod.minScaleMultiplier);
      const deltaVolumeMult = (safeEnergy / maxEnergy) * spanM;
      if (growthMod.scaleMass) {
        globMass = Math.max(0.12, baseM * deltaVolumeMult);
      }
    }

    // Physical & visual radius scales volumetrically (cube root of fill ratio) up to VomitModule.maxBallRadius,
    // allowing max size to be tuned independently of maxBallEnergy.
    const maxBallCap = mod ? mod.getMaxBallEnergy(char.properties) : 4000;
    const maxBallRadius = mod ? mod.getMaxBallRadius(char.properties) : 0.55;
    const fillRatio = Math.max(0.01, Math.min(1.0, safeEnergy / Math.max(50, maxBallCap)));
    const minRadiusFloor = Math.min(maxBallRadius, 0.14);
    const globRadius = Math.max(minRadiusFloor, maxBallRadius * Math.cbrt(fillRatio));

    return { globRadius, globMass };
  }

  public static isAutoBarfBall(char: Character, obj: GameObject | null | undefined): boolean {
    return Boolean(obj && ((obj as any)._createdByAutoBarf || (obj.id && obj.id === (char as any)._lastAutoBarfGlobId)));
  }

  public static resolveAutoBarfTargetEnergy(
    char: Character,
    activeBarfObj: GameObject | null,
    isRisingEdge: boolean,
    nowMs: number
  ): number {
    const maxCap = char.vomitModule ? char.vomitModule.getMaxBallEnergy(char.properties) : 8000;
    const defaultE = char.vomitModule ? char.vomitModule.energyPerGlobProp.get(char.properties) : 1200;

    if (isRisingEdge) {
      const priorNormalBallId = (char as any)._normalDepositNewBallId as string | null | undefined;
      const priorNormalStartMs = Number((char as any)._normalDepositNewBallStartMs ?? -1e9);
      const savedBeforeNormal = (char as any)._autoBarfTargetEnergyBeforeNormalDeposit;
      if (
        activeBarfObj?.consumableModule &&
        priorNormalBallId &&
        activeBarfObj.id === priorNormalBallId &&
        nowMs - priorNormalStartMs <= 180 &&
        typeof savedBeforeNormal === "number" &&
        Number.isFinite(savedBeforeNormal)
      ) {
        char.autoBarfTargetEnergy = Math.max(80, Math.min(maxCap, savedBeforeNormal));
        (activeBarfObj as any)._createdByAutoBarf = true;
        (char as any)._lastAutoBarfGlobId = activeBarfObj.id;
      } else if (
        activeBarfObj?.consumableModule &&
        (!this.isAutoBarfBall(char, activeBarfObj) ||
          char.autoBarfTargetEnergy === null ||
          !Number.isFinite(char.autoBarfTargetEnergy))
      ) {
        const heldRem = activeBarfObj.consumableModule.getRemainingEnergy(activeBarfObj.properties);
        char.autoBarfTargetEnergy = Math.max(80, Math.min(maxCap, heldRem));
      } else if (char.autoBarfTargetEnergy === null || !Number.isFinite(char.autoBarfTargetEnergy)) {
        char.autoBarfTargetEnergy = Math.max(80, Math.min(maxCap, defaultE || 1200));
      }
    }

    return Math.max(80, Math.min(maxCap, char.autoBarfTargetEnergy ?? defaultE ?? 1200));
  }

  public static getAutoBarfPreviewSpec(char: Character, arena: Arena): AutoBarfPreviewSpec | null {
    if (!this.canDepositIntoMouth(char)) return null;
    const mod = char.vomitModule;
    const pool = char.energyPool;
    if (!mod || !pool) return null;

    const curEnergy = pool.getCurrentEnergy(char.properties);
    const minFloor = mod.getMinRemainingEnergyFloor(char.properties);
    const availEnergy = pool.infiniteEnergy ? Infinity : Math.max(0, curEnergy - minFloor);
    if (!pool.infiniteEnergy && availEnergy <= 0.05) return null;

    const maxCap = mod.getMaxBallEnergy(char.properties);
    const defaultE = mod.energyPerGlobProp.get(char.properties) || 1200;
    const rawTarget = (char.autoBarfTargetEnergy !== null && Number.isFinite(char.autoBarfTargetEnergy))
      ? char.autoBarfTargetEnergy
      : defaultE;
    const desiredEnergy = Math.max(80, Math.min(maxCap, rawTarget));
    const targetEnergy = pool.infiniteEnergy
      ? desiredEnergy
      : Math.max(10, Math.min(desiredEnergy, availEnergy));

    const { globRadius, globMass } = this.computeGlobPhysicalSize(char, targetEnergy);

    const pm = ((arena as any)?.prefabManager as PrefabManager | undefined) || this._defaultPrefabManager;
    const prefab = pm?.get(BARF_BALL_PREFAB_ID);
    const arch = prefab?.archetype;

    const hasGravity = arch ? Boolean(arch.hasGravity) : true;
    const hasVerticalVelocity = arch ? Boolean(arch.hasVerticalVelocity) : true;
    const hasVerticalPosition = arch ? Boolean(arch.hasVerticalPosition) : true;
    const visualShape: "circle" | "box" = (arch?.visualShape as "circle" | "box") || "circle";
    const restitution = arch?.bounceModule?.enabled ? arch.bounceModule.getBounceMod(arch.properties) : 0.25;
    const verticalBounce = arch?.bounceModule?.enabled ? Boolean(arch.bounceModule.verticalBounce) : true;
    const g = Math.max(1, arena.gravity || 30.0);
    let groundDecel = g * 0.25;
    if (arch?.rollModule && arch.rollModule.enabled) {
      const rr = Math.max(0.02, arch.rollModule.rollResistance ?? 0.25);
      groundDecel = g * rr;
    } else if (arch?.frictionModule && arch.frictionModule.enabled) {
      const mu = Math.max(
        0.05,
        arch.frictionModule.getDynamicFrictionMod(arch.properties) ||
        arch.frictionModule.getStaticFrictionMod(arch.properties) ||
        0.42
      );
      groundDecel = g * mu;
    }

    return {
      targetEnergy,
      globRadius,
      globMass,
      hasGravity,
      hasVerticalVelocity,
      hasVerticalPosition,
      visualShape,
      restitution,
      verticalBounce,
      groundDecel,
    };
  }

  /**
   * Hold-to-deposit Throw Up: creates a throw-up ball directly in the character's mouth
   * if empty-handed, or deposits additional caloric energy (growing size & mass) into
   * an already-held throw-up ball so the character can throw it normally afterward.
   */
  public static depositIntoMouth(
    char: Character,
    dt: number,
    rateWatts: number,
    objects?: GameObject[],
    arena?: Arena,
    targetCapEnergy?: number | null
  ): GameObject | null {
    if (!this.canDepositIntoMouth(char) || dt <= 0) return null;
    const mod = char.vomitModule;
    const pool = char.energyPool;
    if (!mod || !pool) return null;

    // Stop eating (including toggle-to-eat) whenever the player is depositing energy into a barf ball
    (char as any)._isConsumeToggledOn = false;
    (char as any)._toggledConsumeItemId = null;
    char.isUsingItem = false;

    const curEnergy = pool.getCurrentEnergy(char.properties);
    const minFloor = mod.getMinRemainingEnergyFloor(char.properties);
    const availableEnergy = pool.infiniteEnergy ? Infinity : Math.max(0, curEnergy - minFloor);
    const maxBallCap = mod.getMaxBallEnergy(char.properties);
    const effectiveMaxCap = (typeof targetCapEnergy === "number" && Number.isFinite(targetCapEnergy) && targetCapEnergy > 0)
      ? Math.min(maxBallCap, Math.max(80, targetCapEnergy))
      : maxBallCap;
    const effectiveRate = Math.max(100, Number.isFinite(rateWatts) && rateWatts > 0 ? rateWatts : 3500);
    const stepJoules = effectiveRate * dt;
    const hasTargetCap = typeof targetCapEnergy === "number" && Number.isFinite(targetCapEnergy) && targetCapEnergy > 0;
    const isAutoBarfDeposit = Boolean((char as any)._isAutoBarfActive) || hasTargetCap;
    const isReplayTick = Boolean((char as any)._isReplayTick);
    const isAutoFillDrop = Boolean((char as any)._isVomitAutoFillDropActive);

    // Case 1: Empty-handed -> create a new barf ball directly in the character's mouth
    if (!char.heldObject && !char.grappledTarget) {
      if (!pool.infiniteEnergy && availableEnergy <= 0.01) {
        pool.notifyInsufficientEnergy({
          abilityId: "vomit",
          demandedAmount: 1,
          isBurst: false,
          unit: "W/s",
          registry: char.properties,
        });
        return null;
      }

      const initialEnergy = pool.infiniteEnergy
        ? Math.min(effectiveMaxCap, Math.max(80, stepJoules))
        : Math.min(effectiveMaxCap, availableEnergy, Math.max(80, stepJoules));
      if (initialEnergy <= 0.001) return null;

      if (!pool.infiniteEnergy) {
        const remainingAfter = Math.max(0, curEnergy - initialEnergy);
        pool.currentEnergyProp.set(remainingAfter < 0.01 && minFloor <= 0 ? 0 : remainingAfter, char.properties);
      }
      pool.recordContinuousConsumption("vomit", initialEnergy / Math.max(dt, 1 / 120));

      const { globRadius, globMass } = this.computeGlobPhysicalSize(char, initialEnergy);
      const dirX = Math.cos(char.facingAngle || 0);
      const dirY = Math.sin(char.facingAngle || 0);
      const mouthDist = (char.colliderRadius || 0.4) + globRadius;
      const spawnX = char.position.x + dirX * mouthDist;
      const spawnY = char.position.y + dirY * mouthDist;
      const spawnZ = Math.max(0, (char.position.z || 0) + (char.colliderRadius || 0.4) * 0.35);

      const safeOwner = (char.playerId || char.id || "local").replace(/[^a-zA-Z0-9_-]/g, "");
      const globId = `vomit_glob_${safeOwner}_${Date.now()}_${VomitCapability._globCounter++}`;
      const { globRadius: maxRadiusAtCap, globMass: maxMassAtCap } = this.computeGlobPhysicalSize(char, maxBallCap);
      const glob = this.createBarfBallFromPrefab({
        globId,
        spawnX,
        spawnY,
        spawnZ,
        globMass,
        globRadius,
        totalEnergyCap: maxBallCap,
        initialEnergy,
        maxRadiusAtCap,
        maxMassAtCap,
        minScaleFloor: 0.25,
        fallbackColor: mod.globColor,
        fallbackTag: mod.consumableTag,
        fallbackConsumeRateWatts: mod.consumeRateWatts || 900,
        fallbackBumpiness: mod.globBumpiness,
        arena,
      });
      (glob as any)._localCreatedAtMs = Date.now();
      (glob as any)._lastLocalDepositMs = performance.now();
      (char as any)._lastDepositTime = performance.now();

      // Register in scene object lists
      const worldObjects = (arena as any)?.worldObjects as GameObject[] | undefined;
      if (Array.isArray(worldObjects) && !worldObjects.includes(glob)) {
        worldObjects.push(glob);
      }
      if (Array.isArray(objects) && !objects.includes(glob)) {
        objects.push(glob);
      }
      const arenaEntities = (arena as any)?.entities as GameObject[] | undefined;
      if (Array.isArray(arenaEntities) && !arenaEntities.includes(glob)) {
        arenaEntities.push(glob);
      }
      const winObjects = (typeof window !== "undefined" ? (window as any).gameObjects : undefined) as GameObject[] | undefined;
      if (Array.isArray(winObjects) && !winObjects.includes(glob)) {
        winObjects.push(glob);
      }
      char.onSpawnWorldObject?.(glob);

      // Place directly in the character's mouth as a normal held object
      glob.isHeld = true;
      glob.heldBy = char;
      glob.isInFlight = false;
      glob.lastThrower = null;
      glob.originalThrower = null;
      glob.velocity.x = 0;
      glob.velocity.y = 0;
      glob.verticalVelocity = 0;
      glob.wakeUp();
      char.heldObject = glob;
      (char as any)._heldAttachedAtMs = performance.now();
      char.hasDiedAwaitingNewPickup = false;
      (glob as any)._createdByAutoBarf = isAutoBarfDeposit;
      if (isAutoBarfDeposit) {
        (char as any)._lastAutoBarfGlobId = glob.id;
      } else if (!isReplayTick) {
        (char as any)._autoBarfTargetEnergyBeforeNormalDeposit = char.autoBarfTargetEnergy;
        (char as any)._normalDepositNewBallStartMs = performance.now();
        (char as any)._normalDepositNewBallId = glob.id;
        if (!isAutoFillDrop || char.autoBarfTargetEnergy === null || !Number.isFinite(char.autoBarfTargetEnergy)) {
          char.autoBarfTargetEnergy = Math.min(maxBallCap, Math.max(80, initialEnergy));
        }
      }
      char.onBarfBallCreated?.(glob, initialEnergy, effectiveRate);

      return glob;
    }

    // Case 2: Already holding OR dragging (grappling) a throw-up ball -> deposit more energy & grow size/mass up to effectiveMaxCap
    const glob = char.heldObject || char.grappledTarget;
    const cons = glob?.consumableModule;
    if (!glob || !cons) return glob ?? null;

    const curBallEnergy = Math.max(0, cons.getRemainingEnergy(glob.properties));
    const effectiveCap = Math.max(maxBallCap, curBallEnergy);
    cons.setEnergyEffect(effectiveCap, curBallEnergy, undefined, glob.properties);
    if (isAutoBarfDeposit) {
      (glob as any)._createdByAutoBarf = true;
      (char as any)._lastAutoBarfGlobId = glob.id;
    } else {
      (glob as any)._createdByAutoBarf = false;
      if ((char as any)._lastAutoBarfGlobId === glob.id) {
        (char as any)._lastAutoBarfGlobId = null;
      }
      if (!isReplayTick) {
        if (!isAutoFillDrop || curBallEnergy >= (char.autoBarfTargetEnergy ?? 0)) {
          char.autoBarfTargetEnergy = Math.min(maxBallCap, Math.max(80, curBallEnergy));
        }
      }
    }
    const headroom = Math.max(0, effectiveMaxCap - curBallEnergy);
    if (headroom <= 0.001) {
      return glob;
    }

    if (!pool.infiniteEnergy && availableEnergy <= 0.0001) {
      pool.notifyInsufficientEnergy({
        abilityId: "vomit",
        demandedAmount: effectiveRate,
        isBurst: false,
        unit: "W/s",
        registry: char.properties,
      });
      return glob;
    }

    let depositJ = Math.min(headroom, stepJoules, availableEnergy);
    if (!pool.infiniteEnergy && availableEnergy - depositJ < 0.01 && availableEnergy <= headroom) {
      depositJ = availableEnergy;
    }
    if (depositJ <= 0.0001) return glob;

    if (!pool.infiniteEnergy) {
      const remainingAfter = Math.max(0, curEnergy - depositJ);
      pool.currentEnergyProp.set(remainingAfter < 0.001 ? 0 : remainingAfter, char.properties);
    }
    pool.recordContinuousConsumption("vomit", depositJ / Math.max(dt, 1 / 120));

    const rawNewBallEnergy = curBallEnergy + depositJ;
    const newBallEnergy = effectiveMaxCap - rawNewBallEnergy <= 0.05 ? effectiveMaxCap : rawNewBallEnergy;
    const effectiveTotalEnergy = Math.max(maxBallCap, newBallEnergy);
    cons.setEnergyEffect(effectiveTotalEnergy, newBallEnergy, undefined, glob.properties);
    cons.isConsumed = false;
    if (!isAutoBarfDeposit && !isReplayTick) {
      if (!isAutoFillDrop || newBallEnergy >= (char.autoBarfTargetEnergy ?? 0)) {
        char.autoBarfTargetEnergy = Math.min(maxBallCap, Math.max(80, newBallEnergy));
      }
    }

    const { globRadius, globMass } = this.computeGlobPhysicalSize(char, newBallEnergy);
    const { globRadius: maxRadiusAtCap, globMass: maxMassAtCap } = this.computeGlobPhysicalSize(char, effectiveTotalEnergy);
    glob.colliderRadius = globRadius;
    if (glob.colliderModule) {
      glob.colliderModule.radiusProp.set(globRadius, glob.properties);
    }
    cons.initialColliderRadius = maxRadiusAtCap;
    cons.initialMass = maxMassAtCap;

    glob.mass = globMass;
    if (glob.rigidbodyModule) {
      glob.rigidbodyModule.massProp.set(globMass, glob.properties);
    }
    glob.name = `Barf Ball (${Math.round(newBallEnergy)}J)`;
    (glob as any)._lastLocalDepositMs = performance.now();
    (char as any)._lastDepositTime = performance.now();
    glob.wakeUp();

    return glob;
  }

  /**
   * Authoritative server-side creation of a mouth-deposited barf ball using the client's
   * optimistic `globId`. Returns the created (or existing) ball if valid, or `null` if the
   * character lacks sufficient energy, is exhausted, cannot deposit, or already holds another item.
   */
  public static createAuthoritativeDepositGlob(
    char: Character,
    globId: string,
    requestedInitialEnergy: number,
    objects: GameObject[],
    arena: Arena,
    rateWatts?: number,
    targetCapEnergy?: number | null
  ): GameObject | null {
    if (!globId || !this.canDepositIntoMouth(char)) return null;
    const mod = char.vomitModule;
    const pool = char.energyPool;
    if (!mod || !pool) return null;

    const armDeposit = () => {
      char.isVomitDepositing = true;
      (char as any)._serverVomitDepositActive = true;
      (char as any)._vomitDepositStarvedTicks = 0;
      (char as any)._serverEatingActive = false;
      char.isUsingItem = false;
      if (typeof rateWatts === "number" && Number.isFinite(rateWatts) && rateWatts > 0) {
        char.vomitDepositRateWatts = Math.max(100, Math.min(20000, rateWatts));
      }
      char.vomitDepositTargetCapEnergy =
        typeof targetCapEnergy === "number" && Number.isFinite(targetCapEnergy) && targetCapEnergy > 0
          ? targetCapEnergy
          : null;
    };

    // Idempotent check: if this exact globId already exists on the server, attach if unheld and return it
    const existing = objects.find((o) => o.id === globId);
    if (existing) {
      if (!existing.isHeld && !(existing as any).grappledBy && !char.heldObject && !char.grappledTarget) {
        existing.isHeld = true;
        existing.heldBy = char;
        char.heldObject = existing;
        (char as any)._lastServerPickupTime = performance.now();
        (char as any)._serverPickupConfirmedByClient = false;
      }
      if (char.heldObject === existing || char.grappledTarget === existing) {
        armDeposit();
      }
      return existing;
    }

    // Must be empty-handed to create a NEW barf ball
    if (char.heldObject || char.grappledTarget) {
      return null;
    }

    const curEnergy = pool.getCurrentEnergy(char.properties);
    const minFloor = mod.getMinRemainingEnergyFloor(char.properties);
    const availableEnergy = pool.infiniteEnergy ? Infinity : Math.max(0, curEnergy - minFloor);
    const maxBallCap = mod.getMaxBallEnergy(char.properties);

    if (!pool.infiniteEnergy && availableEnergy <= 0.01) {
      pool.notifyInsufficientEnergy({
        abilityId: "vomit",
        demandedAmount: 1,
        isBurst: false,
        unit: "W/s",
        registry: char.properties,
      });
      return null;
    }

    const clampedInitial = Math.max(80, Math.min(maxBallCap, Number.isFinite(requestedInitialEnergy) ? requestedInitialEnergy : 80));
    const initialEnergy = pool.infiniteEnergy ? clampedInitial : Math.min(clampedInitial, availableEnergy);
    if (initialEnergy <= 0.001) return null;

    if (!pool.infiniteEnergy) {
      const remainingAfter = Math.max(0, curEnergy - initialEnergy);
      pool.currentEnergyProp.set(remainingAfter < 0.01 && minFloor <= 0 ? 0 : remainingAfter, char.properties);
    }
    pool.recordContinuousConsumption("vomit", initialEnergy / (1 / 60));

    const { globRadius, globMass } = this.computeGlobPhysicalSize(char, initialEnergy);
    const dirX = Math.cos(char.facingAngle || 0);
    const dirY = Math.sin(char.facingAngle || 0);
    const mouthDist = (char.colliderRadius || 0.4) + globRadius;
    const spawnX = char.position.x + dirX * mouthDist;
    const spawnY = char.position.y + dirY * mouthDist;
    const spawnZ = Math.max(0, (char.position.z || 0) + (char.colliderRadius || 0.4) * 0.35);

    const { globRadius: maxRadiusAtCap, globMass: maxMassAtCap } = this.computeGlobPhysicalSize(char, maxBallCap);
    const glob = this.createBarfBallFromPrefab({
      globId,
      spawnX,
      spawnY,
      spawnZ,
      globMass,
      globRadius,
      totalEnergyCap: maxBallCap,
      initialEnergy,
      maxRadiusAtCap,
      maxMassAtCap,
      minScaleFloor: 0.25,
      fallbackColor: mod.globColor,
      fallbackTag: mod.consumableTag,
      fallbackConsumeRateWatts: mod.consumeRateWatts || 900,
      fallbackBumpiness: mod.globBumpiness,
      arena,
    });

    if (!objects.includes(glob)) {
      objects.push(glob);
    }
    const arenaEntities = (arena as any)?.entities as GameObject[] | undefined;
    if (Array.isArray(arenaEntities) && !arenaEntities.includes(glob)) {
      arenaEntities.push(glob);
    }

    glob.isHeld = true;
    glob.heldBy = char;
    glob.isInFlight = false;
    glob.lastThrower = null;
    glob.originalThrower = null;
    glob.velocity.x = 0;
    glob.velocity.y = 0;
    glob.verticalVelocity = 0;
    glob.wakeUp();
    char.heldObject = glob;
    char.hasDiedAwaitingNewPickup = false;
    (char as any)._lastServerPickupTime = performance.now();
    (char as any)._serverPickupConfirmedByClient = false;
    armDeposit();

    return glob;
  }

  /**
   * Reconciles server-side barf ball energy, physical mass/radius, and player EnergyPool
   * against a client-reported energy level (handling both undershoot on rapid throw/shove
   * and bounded overshoot when the client stops depositing).
   */
  public static reconcileServerBarfBallEnergy(
    char: Character,
    glob: GameObject,
    targetEnergyJoules: number,
    _arena?: Arena
  ): void {
    const mod = char.vomitModule;
    const pool = char.energyPool;
    const cons = glob.consumableModule;
    if (!mod || !pool || !cons || !Number.isFinite(targetEnergyJoules)) return;

    const maxBallCap = mod.getMaxBallEnergy(char.properties);
    const curBallEnergy = Math.max(0, cons.getRemainingEnergy(glob.properties));
    const clampedTarget = Math.max(80, Math.min(maxBallCap, targetEnergyJoules));

    const applyBallState = (newBallEnergy: number): void => {
      const effectiveTotalEnergy = Math.max(maxBallCap, newBallEnergy);
      cons.setEnergyEffect(effectiveTotalEnergy, newBallEnergy, undefined, glob.properties);
      cons.isConsumed = false;
      const { globRadius, globMass } = this.computeGlobPhysicalSize(char, newBallEnergy);
      const { globRadius: maxRadiusAtCap, globMass: maxMassAtCap } = this.computeGlobPhysicalSize(char, effectiveTotalEnergy);
      glob.colliderRadius = globRadius;
      if (glob.colliderModule) {
        glob.colliderModule.radiusProp.set(globRadius, glob.properties);
      }
      cons.initialColliderRadius = maxRadiusAtCap;
      cons.initialMass = maxMassAtCap;
      glob.mass = globMass;
      if (glob.rigidbodyModule) {
        glob.rigidbodyModule.massProp.set(globMass, glob.properties);
      }
      glob.name = `Barf Ball (${Math.round(newBallEnergy)}J)`;
      glob.wakeUp();
    };

    if (clampedTarget > curBallEnergy + 0.05) {
      // Undershoot: server is behind client deposit — deduct the missing energy and grow the ball
      const curEnergy = pool.getCurrentEnergy(char.properties);
      const minFloor = mod.getMinRemainingEnergyFloor(char.properties);
      const avail = pool.infiniteEnergy ? Infinity : Math.max(0, curEnergy - minFloor);
      const delta = Math.min(clampedTarget - curBallEnergy, avail);
      if (delta <= 0.001) return;

      if (!pool.infiniteEnergy) {
        const remainingAfter = Math.max(0, curEnergy - delta);
        pool.currentEnergyProp.set(remainingAfter < 0.001 ? 0 : remainingAfter, char.properties);
      }
      pool.recordContinuousConsumption("vomit", delta * 60);
      applyBallState(curBallEnergy + delta);
    } else if (curBallEnergy > clampedTarget + 0.05) {
      // Overshoot: server deposited slightly past client stop — perform bounded rollback & refund
      const maxRollback = Math.max(250, (char.vomitDepositRateWatts || 3500) * 1.2);
      const overshoot = Math.min(curBallEnergy - clampedTarget, maxRollback);
      if (overshoot <= 0.001) return;

      if (!pool.infiniteEnergy) {
        const curEnergy = pool.getCurrentEnergy(char.properties);
        const maxEnergy = pool.getMaxEnergy(char.properties);
        pool.currentEnergyProp.set(Math.min(maxEnergy, curEnergy + overshoot), char.properties);
      }
      applyBallState(Math.max(80, curBallEnergy - overshoot));
    }
  }

  private static deterministicSeedFromId(id: string): number {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return (h % 99999) + 1;
  }

  /**
   * Computes the remaining energy budget available for vomit ball size/mass
   * AFTER reserving energy for the throw launch force first.
   */
  public static getMaxBallEnergyBudget(char: Character): {
    availableEnergy: number;
    reservedLaunchEnergy: number;
    minBallEnergy: number;
    maxBallEnergyBudget: number;
  } {
    const mod = char.vomitModule;
    const pool = char.energyPool;
    if (!mod || !pool) {
      return { availableEnergy: 0, reservedLaunchEnergy: 0, minBallEnergy: 50, maxBallEnergyBudget: 50 };
    }
    const curEnergy = pool.getCurrentEnergy(char.properties);
    const minFloor = mod.getMinRemainingEnergyFloor(char.properties);
    const availableEnergy = Math.max(0, curEnergy - minFloor);
    const baseBallEnergy = mod.getEnergyPerGlob(char.properties);
    const maxBallCap = Math.max(baseBallEnergy, mod.getMaxBallEnergy(char.properties));

    if (!pool.infiniteEnergy && availableEnergy <= 0.01) {
      return {
        availableEnergy,
        reservedLaunchEnergy: 0,
        minBallEnergy: 0,
        maxBallEnergyBudget: 0,
      };
    }

    // Reserve launch/throw force energy FIRST (leaving at least minViableBallEnergy to form a glob)
    const maxLaunchCap = mod.getMaxLaunchEnergy(char.properties);
    const curStamina = pool.getCurrentStamina(char.properties);
    const minViableBallEnergy = pool.infiniteEnergy ? 50 : Math.min(1, availableEnergy);
    const maxPoolForLaunch = pool.infiniteEnergy ? maxLaunchCap : Math.max(0, availableEnergy - minViableBallEnergy);
    const reservedLaunchEnergy = !mod.launchConsumesEnergy
      ? maxLaunchCap
      : pool.infiniteEnergy
        ? maxLaunchCap
        : (pool.isExhausted ? 0 : Math.max(0, Math.min(maxLaunchCap, curStamina, maxPoolForLaunch)));

    // Ball size/mass receives strictly whatever pool energy remains after prioritizing throw force
    const remainingForBall = pool.infiniteEnergy
      ? maxBallCap
      : mod.launchConsumesEnergy
        ? Math.max(0, availableEnergy - reservedLaunchEnergy)
        : availableEnergy;
    const maxBallEnergyBudget = Math.min(maxBallCap, remainingForBall);
    const minBallEnergy = Math.min(baseBallEnergy, maxBallEnergyBudget);

    return {
      availableEnergy,
      reservedLaunchEnergy,
      minBallEnergy,
      maxBallEnergyBudget,
    };
  }

  public static computeProspectiveGlobStats(char: Character): {
    availableEnergy: number;
    requestedEnergy: number;
    expelledEnergy: number;
    affordableLaunchEnergy: number;
    globRadius: number;
    globMass: number;
    launchSpeed: number;
  } | null {
    const mod = char.vomitModule;
    const pool = char.energyPool;
    if (!mod || !mod.enabled || !pool || !pool.enabled) return null;

    const {
      availableEnergy,
      reservedLaunchEnergy: affordableLaunchEnergy,
      minBallEnergy,
      maxBallEnergyBudget,
    } = this.getMaxBallEnergyBudget(char);

    // Simultaneous size/mass charge interpolates strictly within the post-launch-priority ball budget
    const sizeCharge = Math.max(0, Math.min(1, Number((char as any).vomitSizeChargeProgress) || 0));
    const isSizeCharging = Boolean((char as any).isChargingVomitSize) || sizeCharge > 0.001;
    const requestedEnergy = isSizeCharging
      ? minBallEnergy + (maxBallEnergyBudget - minBallEnergy) * sizeCharge
      : minBallEnergy;

    const expelledEnergy = pool.infiniteEnergy
      ? Math.max(0.1, Math.min(requestedEnergy, maxBallEnergyBudget))
      : (maxBallEnergyBudget > 0.01
        ? Math.max(0.01, Math.min(requestedEnergy, maxBallEnergyBudget))
        : 0);

    const { globRadius, globMass } = this.computeGlobPhysicalSize(char, expelledEnergy);

    const muscleEff = Math.max(0.05, pool.getMuscleEfficiency(char.properties));
    const maxKineticJ = affordableLaunchEnergy * muscleEff;
    // E_k = 0.5 * m * v^2 => v = sqrt(2 * E_k / m)
    const energyDerivedSpeed = maxKineticJ > 0.01
      ? Math.sqrt((2 * maxKineticJ) / Math.max(0.1, globMass))
      : 0;
    const launchSpeed =
      mod.launchConsumesEnergy && !pool.infiniteEnergy && (pool.isExhausted || affordableLaunchEnergy <= 0.01)
        ? 0
        : Math.max(2.0, energyDerivedSpeed);

    return {
      availableEnergy,
      requestedEnergy,
      expelledEnergy,
      affordableLaunchEnergy,
      globRadius,
      globMass,
      launchSpeed,
    };
  }

  public static getAnticipatedModifier(char: Character): AnticipatedModifier | null {
    if (!char.isVomitAiming || !this.canVomit(char) || !char.activeTrajectory) {
      return null;
    }
    const stats = this.computeProspectiveGlobStats(char);
    if (!stats || (!char.energyPool?.infiniteEnergy && stats.availableEnergy <= 0.01)) return null;

    let launchMetabolicJ = 0;
    const lv = char.activeTrajectory.launchVel;
    if (lv && char.energyPool && char.vomitModule?.launchConsumesEnergy !== false) {
      const eff = Math.max(0.05, char.energyPool.getMuscleEfficiency(char.properties));
      const vSq = lv.vx * lv.vx + lv.vy * lv.vy + lv.vz * lv.vz;
      launchMetabolicJ = Math.min(stats.affordableLaunchEnergy, (0.5 * stats.globMass * vSq) / eff);
    }

    const totalAnticipatedJ = char.energyPool?.infiniteEnergy
      ? (stats.expelledEnergy + launchMetabolicJ)
      : Math.min(stats.availableEnergy, stats.expelledEnergy + launchMetabolicJ);

    return {
      id: "anticipated_vomit",
      abilityId: "vomit",
      name: "🤮",
      color: "#65a30d",
      amount: Math.round(totalAnticipatedJ),
      isBurst: true,
      isPositive: false,
      order: 950,
    };
  }

  public static updateTrajectoryPreview(
    char: Character,
    arena: Arena,
    aimTargetPos: Vector2D | null
  ): void {
    if (!char.isVomitAiming || !this.canVomit(char)) {
      return;
    }

    const kbmVomitBlock = char.controlSchema?.keyboardMouse?.blocks?.find(
      (b) => b.type === "vomit" && b.enabled
    ) as VomitControlBlock | undefined;
    const gpVomitBlock = char.controlSchema?.gamepad?.blocks?.find(
      (b) => b.type === "vomit" && b.enabled
    ) as VomitControlBlock | undefined;
    const isGamepadControlled = Boolean((char as any)._lastControlDevice === "gamepad");
    const vomitBlock = isGamepadControlled ? (gpVomitBlock || kbmVomitBlock) : (kbmVomitBlock || gpVomitBlock);
    const useHorizontalDirection = vomitBlock?.arcStrategy === "horizontalDirection";
    const useShortestFastestArc = vomitBlock?.arcStrategy === "shortestFastest";

    if (!aimTargetPos && !useHorizontalDirection) {
      return;
    }

    const stats = this.computeProspectiveGlobStats(char);
    if (!stats || (!char.energyPool?.infiniteEnergy && (stats.availableEnergy <= 0.01 || stats.expelledEnergy <= 0.01))) {
      char.activeTrajectory = null;
      (char as any).vomitPreviewGlobPos = null;
      (char as any).vomitPreviewGlobRadius = 0;
      return;
    }

    const preservedFacing = char.facingAngle;
    const hoverScale = arena.visualAltitudeScale ?? 0.5;
    const aimDx = aimTargetPos ? (aimTargetPos.x - char.position.x) : Math.cos(char.facingAngle);
    const aimDy = aimTargetPos ? (aimTargetPos.y - (char.position.y - (char.position.z ?? 0) * hoverScale)) : Math.sin(char.facingAngle);
    const distToAim = aimTargetPos ? Math.hypot(aimDx, aimDy) : 1.0;

    if (!useHorizontalDirection && vomitBlock?.enableProximityCancel) {
      const cancelRadius = vomitBlock.cancelRadius ?? Math.max(1.0, (char.colliderRadius ?? 0.35) + stats.globRadius + 0.3);
      if (distToAim < cancelRadius) {
        char.activeTrajectory = null;
        (char as any).isVomitCancelZone = true;
        if (char.isSteeringCursor) char.facingAngle = preservedFacing;
        return;
      }
    }
    (char as any).isVomitCancelZone = false;

    const directHorizAngle = useHorizontalDirection && typeof (char as any)._vomitHorizontalAimAngle === "number"
      ? ((char as any)._vomitHorizontalAimAngle as number)
      : null;

    if (directHorizAngle !== null) {
      char.facingAngle = directHorizAngle;
    } else if (aimTargetPos && distToAim > 0.05) {
      char.facingAngle = Math.atan2(aimDy, aimDx);
    }

    const dirX = Math.cos(char.facingAngle);
    const dirY = Math.sin(char.facingAngle);
    const spawnDist = char.colliderRadius + stats.globRadius + 0.06;
    let startX = char.position.x + dirX * spawnDist;
    let startY = char.position.y + dirY * spawnDist;
    const startZ = Math.max(0, (char.position.z || 0) + char.colliderRadius * 0.45);

    if (char.position.z < arena.wallHeight) {
      const clamped = ThrowModule.clampStartOutsideWalls(
        startX,
        startY,
        stats.globRadius,
        arena,
        char.position.z,
        char.position.x,
        char.position.y
      );
      startX = clamped.x;
      startY = clamped.y;
    }

    (char as any).vomitPreviewGlobPos = { x: startX, y: startY, z: startZ };
    (char as any).vomitPreviewGlobRadius = stats.globRadius;

    const baseParams = {
      startX,
      startY,
      startZ,
      colliderRadius: stats.globRadius,
      maxSpeed: stats.launchSpeed,
      hasGravity: true,
      hasVerticalVelocity: true,
      visualShape: "circle" as const,
      hasUserSetArcRatio: char.hasUserSetArcRatio,
      savedArcRatio: char.savedArcRatio,
    };

    if (useHorizontalDirection) {
      // Perfectly horizontal direction-only launch (vz = 0, ignores 2D target distance)
      char.throwChargingTowards = undefined;
      char.hasUserSetArcRatio = false;
      char.activeTrajectory = BallisticTrajectorySolver.simulateHorizontalTrajectoryForParams(
        baseParams,
        char.facingAngle,
        arena
      );
      if (char.activeTrajectory) {
        (char as any).lastVomitTrajectory = char.activeTrajectory;
      }
      if (char.isSteeringCursor) {
        char.facingAngle = preservedFacing;
      }
      return;
    }

    if (!aimTargetPos) return;
    const targetPos = aimTargetPos;
    const solveAutoWallClear = () =>
      useShortestFastestArc
        ? BallisticTrajectorySolver.findFlattestWallClearForParams(
          { ...baseParams, hasUserSetArcRatio: false },
          targetPos.x,
          targetPos.y,
          arena,
          arena.visualAltitudeScale
        )
        : BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
          { ...baseParams, hasUserSetArcRatio: false },
          targetPos.x,
          targetPos.y,
          arena,
          arena.visualAltitudeScale
        );

    if (useShortestFastestArc) {
      // Shortest / hardest unobstructed arc affordable with current barf mass & remaining launch energy
      char.throwChargingTowards = undefined;
      const res = solveAutoWallClear();
      char.activeTrajectory = res.trajectory;
      char.savedArcRatio = res.bestRatio ?? res.savedArcRatio;
      char.hasUserSetArcRatio = false;
    } else if ((char as any).isChargingVomit) {
      const clearRes = solveAutoWallClear();
      const startRatio = clearRes.bestRatio ?? clearRes.savedArcRatio ?? 0.5;
      const flattestBlocked = Boolean(clearRes.trajectory?.flattestPoints?.some((pt) => pt.collidesWall));

      const now = performance.now();
      if (!(char as any).vomitChargeStartTime) {
        (char as any).vomitChargeStartTime = now;
      }
      const start = (char as any).vomitChargeStartTime as number;
      const holdMs = Math.max(0, now - start);
      const chargeProgress = Math.min(1.0, holdMs / 700);
      (char as any).vomitChargeProgress = chargeProgress;

      const targetRatio = flattestBlocked ? 1.0 : 0.0;
      const chargedRatio = startRatio + (targetRatio - startRatio) * chargeProgress;
      char.throwChargingTowards = flattestBlocked ? "steepest" : "flattest";
      char.hasUserSetArcRatio = true;
      char.savedArcRatio = chargedRatio;

      char.activeTrajectory = chargeProgress > 0.001
        ? BallisticTrajectorySolver.calculateTrajectoryFromParams(
          { ...baseParams, hasUserSetArcRatio: true, savedArcRatio: chargedRatio },
          aimTargetPos.x,
          aimTargetPos.y,
          arena,
          arena.visualAltitudeScale
        )
        : clearRes.trajectory;

      if (char.activeTrajectory) {
        (char.activeTrajectory as any).chargingTowards = char.throwChargingTowards;
        if (clearRes.trajectory) {
          (char.activeTrajectory as any).optimalTrajectoryPoints = clearRes.trajectory.points;
          (char.activeTrajectory as any).flattestBlocked = flattestBlocked;
        }
      }
    } else if ((char as any).isTriggerPullVomiting) {
      const clearRes = BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
        { ...baseParams, hasUserSetArcRatio: false },
        aimTargetPos.x,
        aimTargetPos.y,
        arena,
        arena.visualAltitudeScale
      );
      const startRatio = clearRes.bestRatio ?? clearRes.savedArcRatio ?? 0.5;
      const flattestBlocked = Boolean(clearRes.trajectory?.flattestPoints?.some((pt) => pt.collidesWall));
      const targetRatio = flattestBlocked ? 1.0 : 0.0;
      const f = (char as any).triggerVomitPower ?? 0;
      const pulledRatio = startRatio + (targetRatio - startRatio) * f;

      char.throwChargingTowards = flattestBlocked ? "steepest" : "flattest";
      char.hasUserSetArcRatio = true;
      char.savedArcRatio = pulledRatio;

      char.activeTrajectory = f > 0.001
        ? BallisticTrajectorySolver.calculateTrajectoryFromParams(
          { ...baseParams, hasUserSetArcRatio: true, savedArcRatio: pulledRatio },
          aimTargetPos.x,
          aimTargetPos.y,
          arena,
          arena.visualAltitudeScale
        )
        : clearRes.trajectory;

      if (char.activeTrajectory) {
        (char.activeTrajectory as any).chargingTowards = char.throwChargingTowards;
        (char.activeTrajectory as any).isTriggerPull = true;
        if (clearRes.trajectory) {
          (char.activeTrajectory as any).optimalTrajectoryPoints = clearRes.trajectory.points;
          (char.activeTrajectory as any).flattestBlocked = flattestBlocked;
        }
      }
    } else if ((char as any).isHoldingVomitRelease || (char as any).isAimingVomitWallClear) {
      char.hasUserSetArcRatio = false;
      char.throwChargingTowards = undefined;
      const res = BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
        { ...baseParams, hasUserSetArcRatio: false },
        aimTargetPos.x,
        aimTargetPos.y,
        arena,
        arena.visualAltitudeScale
      );
      char.activeTrajectory = res.trajectory;
      char.savedArcRatio = res.bestRatio ?? res.savedArcRatio;
    } else {
      char.throwChargingTowards = undefined;
      if (char.hasUserSetArcRatio) {
        char.activeTrajectory = BallisticTrajectorySolver.calculateTrajectoryFromParams(
          baseParams,
          aimTargetPos.x,
          aimTargetPos.y,
          arena,
          arena.visualAltitudeScale
        );
      } else {
        const res = BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
          { ...baseParams, hasUserSetArcRatio: false },
          aimTargetPos.x,
          aimTargetPos.y,
          arena,
          arena.visualAltitudeScale
        );
        char.activeTrajectory = res.trajectory;
      }
    }

    if (char.activeTrajectory) {
      (char as any).lastVomitTrajectory = char.activeTrajectory;
    }

    if (char.isSteeringCursor) {
      char.facingAngle = preservedFacing;
    }
  }

  public static executeVomit(
    char: Character,
    objects?: GameObject[],
    arena?: Arena,
    aimAngleOverride?: number
  ): GameObject | null {
    const clearVomitSizeChargeState = () => {
      (char as any).isChargingVomitSize = false;
      (char as any).vomitSizeChargeStartTime = null;
      (char as any).vomitSizeChargeProgress = 0;
      (char as any).vomitPreviewGlobPos = null;
      (char as any).vomitPreviewGlobRadius = 0;
    };

    const mod = char.vomitModule;
    if (!mod || !mod.enabled || !char.energyPool || !char.energyPool.enabled) {
      clearVomitSizeChargeState();
      return null;
    }

    const now = performance.now();
    const cooldownMs = mod.getCooldownSeconds(char.properties) * 1000;
    if (now - mod.lastVomitTimestamp < cooldownMs) {
      clearVomitSizeChargeState();
      return null;
    }

    const pool = char.energyPool;
    const curEnergy = pool.getCurrentEnergy(char.properties);
    const minFloor = mod.getMinRemainingEnergyFloor(char.properties);
    const availableEnergy = curEnergy - minFloor;
    const requestedEnergy = mod.getEnergyPerGlob(char.properties);

    if (
      mod.launchConsumesEnergy &&
      !pool.infiniteEnergy &&
      (pool.isExhausted || pool.getCurrentStamina(char.properties) <= 0.5)
    ) {
      clearVomitSizeChargeState();
      pool.notifyInsufficientEnergy({
        abilityId: "vomit_launch",
        demandedAmount: mod.getMaxLaunchEnergy(char.properties),
        isBurst: true,
        unit: "J",
        registry: char.properties,
      });
      return null;
    }

    if (!pool.infiniteEnergy && availableEnergy <= 0.01) {
      clearVomitSizeChargeState();
      pool.notifyInsufficientEnergy({
        abilityId: "vomit",
        demandedAmount: requestedEnergy,
        isBurst: true,
        unit: "J",
        registry: char.properties,
      });
      return null;
    }

    const stats = this.computeProspectiveGlobStats(char);
    const expelledEnergy = stats
      ? (pool.infiniteEnergy ? stats.expelledEnergy : Math.min(stats.expelledEnergy, availableEnergy))
      : Math.min(requestedEnergy, availableEnergy);
    mod.lastVomitTimestamp = now;

    // Reset simultaneous size charge state now that we captured the charged barf stats
    clearVomitSizeChargeState();

    // 1. Deduct stored food energy directly from EnergyPool
    const rawNewEnergy = Math.max(0, curEnergy - expelledEnergy);
    const newEnergy = rawNewEnergy < 0.01 && minFloor <= 0 ? 0 : rawNewEnergy;
    pool.currentEnergyProp.set(newEnergy, char.properties);

    // Register visual burst modifier on EnergyPool HUD
    pool.recordInstantConsumption("vomit", expelledEnergy);

    const globRadius = stats?.globRadius ?? 0.24;
    const globMass = stats?.globMass ?? Math.max(0.15, Math.min(8.5, expelledEnergy / 2200));

    // 2. Determine launch direction and ballistic trajectory velocity
    const directExecHorizAngle = typeof (char as any)._vomitHorizontalAimAngle === "number"
      ? ((char as any)._vomitHorizontalAimAngle as number)
      : null;
    let angle = aimAngleOverride ?? directExecHorizAngle ?? char.facingAngle ?? 0;
    if (aimAngleOverride === undefined && directExecHorizAngle === null && char.aimTarget) {
      const dx = char.aimTarget.x - char.position.x;
      const dy = char.aimTarget.y - char.position.y;
      if (Math.hypot(dx, dy) > 0.05) {
        angle = Math.atan2(dy, dx);
      }
    }
    char.facingAngle = angle;

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const spawnDist = char.colliderRadius + globRadius + 0.06;
    let spawnX = char.position.x + dirX * spawnDist;
    let spawnY = char.position.y + dirY * spawnDist;
    let spawnZ = Math.max(0, (char.position.z || 0) + char.colliderRadius * 0.45);

    const launchSpeed = mod.getLaunchSpeed(char.properties);
    const defaultVz = mod.getLaunchVerticalSpeed(char.properties);

    let vx = dirX * launchSpeed + char.velocity.x * 0.35;
    let vy = dirY * launchSpeed + char.velocity.y * 0.35;
    let vz = defaultVz;

    // If staged with trajectory preview, use the exact solved ballistic launch velocity and origin!
    const kbmVomitBlk = char.controlSchema?.keyboardMouse?.blocks?.find((b) => b.type === "vomit" && b.enabled) as VomitControlBlock | undefined;
    const gpVomitBlk = char.controlSchema?.gamepad?.blocks?.find((b) => b.type === "vomit" && b.enabled) as VomitControlBlock | undefined;
    const touchVomitBlk = char.controlSchema?.touch?.blocks?.find((b) => b.type === "vomit" && b.enabled) as VomitControlBlock | undefined;
    const activeVomitBlk = (char as any)._lastControlDevice === "touch"
      ? (touchVomitBlk || kbmVomitBlk)
      : (char as any)._lastControlDevice === "gamepad"
        ? (gpVomitBlk || kbmVomitBlk)
        : (kbmVomitBlk || gpVomitBlk);
    const useHorizontalDirection = activeVomitBlk?.arcStrategy === "horizontalDirection";
    const useShortestFastest = activeVomitBlk?.arcStrategy === "shortestFastest";

    const stagedTraj = char.activeTrajectory || (char as any).lastVomitTrajectory;
    if (stagedTraj && stagedTraj.launchVel && stagedTraj.launchPos) {
      spawnX = stagedTraj.launchPos.x;
      spawnY = stagedTraj.launchPos.y;
      spawnZ = stagedTraj.launchPos.z;
      vx = stagedTraj.launchVel.vx;
      vy = stagedTraj.launchVel.vy;
      vz = useHorizontalDirection ? 0 : stagedTraj.launchVel.vz;
    } else if (useHorizontalDirection) {
      if (arena && char.position.z < arena.wallHeight) {
        const clamped = ThrowModule.clampStartOutsideWalls(
          spawnX,
          spawnY,
          globRadius,
          arena,
          char.position.z,
          char.position.x,
          char.position.y
        );
        spawnX = clamped.x;
        spawnY = clamped.y;
      }
      const hSpeed = stats?.launchSpeed ?? launchSpeed;
      vx = dirX * hSpeed;
      vy = dirY * hSpeed;
      vz = 0;
    } else if (arena && char.aimTarget) {
      if (char.position.z < arena.wallHeight) {
        const clamped = ThrowModule.clampStartOutsideWalls(
          spawnX,
          spawnY,
          globRadius,
          arena,
          char.position.z,
          char.position.x,
          char.position.y
        );
        spawnX = clamped.x;
        spawnY = clamped.y;
      }
      const solveParams = {
        startX: spawnX,
        startY: spawnY,
        startZ: spawnZ,
        colliderRadius: globRadius,
        maxSpeed: stats?.launchSpeed ?? launchSpeed,
        hasGravity: true,
        hasVerticalVelocity: true,
        visualShape: "circle" as const,
        hasUserSetArcRatio: useShortestFastest ? false : char.hasUserSetArcRatio,
        savedArcRatio: char.savedArcRatio,
      };
      const solved = useShortestFastest
        ? BallisticTrajectorySolver.findFlattestWallClearForParams(
          solveParams,
          char.aimTarget.x,
          char.aimTarget.y,
          arena,
          arena.visualAltitudeScale
        )
        : BallisticTrajectorySolver.findLowestEnergyWallClearForParams(
          solveParams,
          char.aimTarget.x,
          char.aimTarget.y,
          arena,
          arena.visualAltitudeScale
        );
      if (solved.trajectory?.launchVel) {
        vx = solved.trajectory.launchVel.vx;
        vy = solved.trajectory.launchVel.vy;
        vz = solved.trajectory.launchVel.vz;
      }
    }

    // Deduct metabolic energy put into the barf ball's initial launch velocity (capped by maxLaunchEnergy & stamina)
    const launchSpeedSq = vx * vx + vy * vy + vz * vz;
    if (mod.launchConsumesEnergy && launchSpeedSq > 0.01 && !pool.infiniteEnergy) {
      const eff = Math.max(0.05, pool.getMuscleEfficiency(char.properties));
      const desiredLaunchMetabolicJ = (0.5 * globMass * launchSpeedSq) / eff;
      const launchBudget = stats?.affordableLaunchEnergy ?? mod.getMaxLaunchEnergy(char.properties);
      const spentLaunchJ = Math.min(desiredLaunchMetabolicJ, launchBudget);
      if (spentLaunchJ > 0.1) {
        pool.requestInstantBurst({
          abilityId: "vomit_launch",
          demandedJoules: spentLaunchJ,
          allowPartialPower: true,
          registry: char.properties,
        });
      }
    }

    // Clean up staged trajectory state after launch
    (char as any).lastVomitTrajectory = null;
    char.activeTrajectory = null;

    // 3. Create physical rock-hard bumpy green freebody barf ball from prefab with ConsumableModule so it can be re-eaten
    const globId = `vomit_glob_${Date.now()}_${VomitCapability._globCounter++}`;
    const glob = this.createBarfBallFromPrefab({
      globId,
      spawnX,
      spawnY,
      spawnZ,
      vx,
      vy,
      vz,
      globMass,
      globRadius,
      totalEnergyCap: Math.max(0.01, expelledEnergy),
      initialEnergy: expelledEnergy,
      maxRadiusAtCap: globRadius,
      maxMassAtCap: globMass,
      minScaleFloor: 0.4,
      fallbackColor: mod.globColor,
      fallbackTag: mod.consumableTag,
      fallbackConsumeRateWatts: mod.consumeRateWatts || 1000,
      fallbackBumpiness: mod.globBumpiness,
      arena,
    });
    (glob as any)._localCreatedAtMs = Date.now();

    // Prevent self-collision on the initial launch frames (matches ThrowModule flight handoff)
    glob.lastThrower = char;
    glob.originalThrower = char;
    glob.isInFlight = true;
    glob.wakeUp();
    (glob as any).thrownByCharacter = char;
    (glob as any).throwGraceTimer = 0.18;

    // Impart rolling angular velocity along the launch direction
    if (glob.hasFriction && glob.rollModule && glob.rollModule.enabled) {
      const R = globRadius > 0 ? globRadius : 0.22;
      glob.rollModule.angularVelocity.y = vx / R;
      glob.rollModule.angularVelocity.x = -vy / R;
    }

    // 4. Add glob to scene object arrays (ensure mutable worldObjects array receives the glob)
    const worldObjects = (arena as any)?.worldObjects as GameObject[] | undefined;
    if (Array.isArray(worldObjects) && !worldObjects.includes(glob)) {
      worldObjects.push(glob);
    }
    if (Array.isArray(objects) && !objects.includes(glob)) {
      objects.push(glob);
    }
    const arenaEntities = (arena as any)?.entities as GameObject[] | undefined;
    if (Array.isArray(arenaEntities) && !arenaEntities.includes(glob)) {
      arenaEntities.push(glob);
    }
    const winObjects = (typeof window !== "undefined" ? (window as any).gameObjects : undefined) as GameObject[] | undefined;
    if (Array.isArray(winObjects) && !winObjects.includes(glob)) {
      winObjects.push(glob);
    }
    char.onSpawnWorldObject?.(glob);

    // 5. Apply physical recoil (kickback) impulse to the character using true horizontal momentum
    const recoilMult = mod.getRecoilMultiplier(char.properties);
    if (recoilMult > 0) {
      const charMass = Math.max(0.25, char.mass);
      const horizSpeed = Math.hypot(vx, vy);
      const recoilDirX = horizSpeed > 0.001 ? vx / horizSpeed : dirX;
      const recoilDirY = horizSpeed > 0.001 ? vy / horizSpeed : dirY;
      const recoilDeltaV = (globMass * horizSpeed * recoilMult) / charMass;

      char.velocity.x -= recoilDirX * recoilDeltaV;
      char.velocity.y -= recoilDirY * recoilDeltaV;

      if (char.isAboveGround) {
        const recoilRatio = (globMass * recoilMult) / charMass;
        const deltaVz = vz - char.verticalVelocity;
        char.verticalVelocity -= deltaVz * recoilRatio * 0.5;
      }

      if (char.walkingModule) {
        char.walkingModule.isBrakingPlanned = false;
        char.walkingModule.wasMovingLastTick = false;
      }
      (char as any)._lastThrowRecoilTime = performance.now();
    }

    return glob;
  }

  public static spawnAuthoritativeGlob(
    char: Character,
    params: {
      globId: string;
      spawnX: number;
      spawnY: number;
      spawnZ: number;
      vx: number;
      vy: number;
      vz: number;
      expelledEnergy: number;
      globRadius: number;
      globMass: number;
      color?: string;
      tag?: string;
      consumeRateWatts?: number;
    },
    objects?: GameObject[],
    arena?: Arena
  ): GameObject {
    const mod = char.vomitModule;
    if (char.energyPool && char.energyPool.enabled) {
      const pool = char.energyPool;
      const curEnergy = pool.getCurrentEnergy(char.properties);
      const newEnergy = Math.max(0, curEnergy - params.expelledEnergy);
      pool.currentEnergyProp.set(newEnergy, char.properties);
      pool.recordInstantConsumption("vomit", params.expelledEnergy);

      const launchSpeedSq = params.vx * params.vx + params.vy * params.vy + params.vz * params.vz;
      if (mod?.launchConsumesEnergy !== false && launchSpeedSq > 0.01 && !pool.infiniteEnergy) {
        const eff = Math.max(0.05, pool.getMuscleEfficiency(char.properties));
        const desiredLaunchMetabolicJ = (0.5 * params.globMass * launchSpeedSq) / eff;
        const launchBudget = mod ? mod.getMaxLaunchEnergy(char.properties) : desiredLaunchMetabolicJ;
        const spentLaunchJ = Math.min(desiredLaunchMetabolicJ, launchBudget);
        if (spentLaunchJ > 0.1) {
          pool.requestInstantBurst({
            abilityId: "vomit_launch",
            demandedJoules: spentLaunchJ,
            allowPartialPower: true,
            registry: char.properties,
          });
        }
      }
    }

    const glob = this.createBarfBallFromPrefab({
      globId: params.globId,
      spawnX: params.spawnX,
      spawnY: params.spawnY,
      spawnZ: params.spawnZ,
      vx: params.vx,
      vy: params.vy,
      vz: params.vz,
      globMass: params.globMass,
      globRadius: params.globRadius,
      totalEnergyCap: params.expelledEnergy,
      initialEnergy: params.expelledEnergy,
      maxRadiusAtCap: params.globRadius,
      maxMassAtCap: params.globMass,
      minScaleFloor: 0.4,
      fallbackColor: mod?.globColor,
      fallbackTag: mod?.consumableTag,
      fallbackConsumeRateWatts: mod?.consumeRateWatts || 1000,
      fallbackBumpiness: mod?.globBumpiness,
      overrideColor: params.color,
      overrideTag: params.tag,
      overrideConsumeRateWatts: params.consumeRateWatts,
      arena,
    });
    (glob as any)._localCreatedAtMs = Date.now();

    glob.lastThrower = char;
    glob.originalThrower = char;
    glob.isInFlight = true;
    glob.wakeUp();
    (glob as any).thrownByCharacter = char;
    (glob as any).throwGraceTimer = 0.18;

    if (glob.hasFriction && glob.rollModule && glob.rollModule.enabled) {
      const R = params.globRadius > 0 ? params.globRadius : 0.22;
      glob.rollModule.angularVelocity.y = params.vx / R;
      glob.rollModule.angularVelocity.x = -params.vy / R;
    }

    if (Array.isArray(objects) && !objects.includes(glob)) {
      objects.push(glob);
    }
    const arenaEntities = (arena as any)?.entities as GameObject[] | undefined;
    if (Array.isArray(arenaEntities) && !arenaEntities.includes(glob)) {
      arenaEntities.push(glob);
    }
    char.onSpawnWorldObject?.(glob);

    if (mod) {
      const recoilMult = mod.getRecoilMultiplier(char.properties);
      if (recoilMult > 0) {
        const horizSpeed = Math.hypot(params.vx, params.vy);
        const dirX = horizSpeed > 0.001 ? params.vx / horizSpeed : Math.cos(char.facingAngle ?? 0);
        const dirY = horizSpeed > 0.001 ? params.vy / horizSpeed : Math.sin(char.facingAngle ?? 0);
        const charMass = Math.max(0.25, char.mass);
        const recoilDeltaV = (params.globMass * horizSpeed * recoilMult) / charMass;

        char.velocity.x -= dirX * recoilDeltaV;
        char.velocity.y -= dirY * recoilDeltaV;
        if (char.isAboveGround) {
          const recoilRatio = (params.globMass * recoilMult) / charMass;
          const deltaVz = params.vz - char.verticalVelocity;
          char.verticalVelocity -= deltaVz * recoilRatio * 0.5;
        }
        (char as any)._lastThrowRecoilTime = performance.now();
      }
    }

    return glob;
  }
}
