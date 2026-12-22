import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import type { Arena } from "../engine/Arena.js";
import { GameObject } from "../engine/GameObject.js";
import type { Character } from "./Character.js";

export interface TelepunchModuleOptions {
  enabled?: boolean;
  startOffset?: number;
  maxRange?: number;
  waveSpeed?: number;
  arcAngleDeg?: number;
  impactForce?: number;
  maxPower?: number;
  frequency?: number;
  damageMultiplier?: number;
  kickbackMultiplier?: number;
  verticalLayerSpan?: number;
  requireEmptyHanded?: boolean;
  deflectBullets?: boolean;
  consumesEnergy?: boolean;
  allowPartialPower?: boolean;
}

export interface ActiveTelepunchWave {
  id: string;
  createdAtMs: number;
  casterX: number;
  casterY: number;
  casterZ: number;
  originX: number;
  originY: number;
  originZ: number;
  dirX: number;
  dirY: number;
  maxTravelDist: number;
  currentDist: number;
  waveSpeed: number;
  arcAngleDeg: number;
  arcHalfRad: number;
  effectiveForce: number;
  damageMultiplier: number;
  layerHeight: number;
  verticalLayerSpan: number;
  verticalTolerance: number;
  originLayer: number;
  minLayer: number;
  maxLayer: number;
  ageSec: number;
  activeDurationSec: number;
  fadeTailSec: number;
  totalDurationSec: number;
  deflectBullets: boolean;
  durationMs: number;
  visualDurationMs: number;
  isVisualOnly: boolean;
  hitEntityIds: Set<string>;
  deflectedBulletIds: Set<string>;
  seed: number;
}

export interface TelepunchWaveMotionSample {
  activeDurationSec: number;
  fadeTailSec: number;
  totalDurationSec: number;
  physicsDist: number;
  visualDist: number;
  travelT: number;
  tailT: number;
}

/**
 * TelepunchModule ("Psychokinetic Radiating Wave")
 *
 * Emits a traveling psychokinetic wave originating a short distance in front of
 * the caster and radiating outward across 3 vertical layers (below, current, above).
 * Deflects bullets and knocks back entities cleanly without acting as a physical punch.
 */
export class TelepunchModule {
  public id = "telepunch";
  public name = "Telepunch (Psychokinetic Wave)";
  public enabled = true;

  /** Focal origin distance (u) in front of the caster where the wave originates */
  public startOffsetProp: DynamicProperty;
  /** Maximum reach (u) from the caster center */
  public maxRangeProp: DynamicProperty;
  /** Outward radial wave propagation speed (u/s) */
  public waveSpeedProp: DynamicProperty;
  /** Directional fan angular spread (degrees) */
  public arcAngleDegProp: DynamicProperty;
  /** Outward telekinetic force delivered by the wave (Newtons) */
  public impactForceProp: DynamicProperty;
  /** Metabolic burst power cap (Watts) */
  public maxPowerProp: DynamicProperty;
  /** Maximum fire frequency (Hz) */
  public frequencyProp: DynamicProperty;
  /** Shock damage scale relative to a standard physical punch */
  public damageMultiplierProp: DynamicProperty;
  /** Recoil kickback multiplier applied to the caster opposite the wave direction (0 = none, 1 = full impulse) */
  public kickbackMultiplierProp: DynamicProperty;

  /** Layer reach above & below caster elevation (1 = current + 1 above + 1 below = 3 layers) */
  public verticalLayerSpan: number = 1;
  /** When enabled, Telepunch cannot fire while holding, grappling, or telekinesing a target */
  public requireEmptyHanded: boolean = true;
  /** When enabled, active bullets intersected by the radiating wave are deflected outward */
  public deflectBullets: boolean = true;
  /** Whether Telepunch consumes energy from EnergyPool */
  public consumesEnergy: boolean = true;
  /** Allow firing at reduced force when energy/stamina is partially constrained */
  public allowPartialPower: boolean = true;

  public activeWaves: ActiveTelepunchWave[] = [];
  public lastFireTime: number = -9999;
  public lastVisualTime: number = -9999;
  public lastVisualDir: { x: number; y: number } = { x: 1, y: 0 };
  public lastVisualOrigin: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  public lastVisualCasterPos: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };
  private _waveSeq: number = 0;

  constructor(options?: TelepunchModuleOptions) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.verticalLayerSpan !== undefined) {
      this.verticalLayerSpan = Math.max(0, Math.min(4, Math.round(options.verticalLayerSpan)));
    }
    if (options?.requireEmptyHanded !== undefined) this.requireEmptyHanded = options.requireEmptyHanded;
    if (options?.deflectBullets !== undefined) this.deflectBullets = options.deflectBullets;
    if (options?.consumesEnergy !== undefined) this.consumesEnergy = options.consumesEnergy;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;

    this.startOffsetProp = new DynamicProperty(options?.startOffset ?? 0.75);
    this.maxRangeProp = new DynamicProperty(options?.maxRange ?? 3.2);
    this.waveSpeedProp = new DynamicProperty(options?.waveSpeed ?? 13.0);
    this.arcAngleDegProp = new DynamicProperty(options?.arcAngleDeg ?? 125.0);
    this.impactForceProp = new DynamicProperty(options?.impactForce ?? 240.0);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 900.0);
    this.frequencyProp = new DynamicProperty(options?.frequency ?? 2.0);
    this.damageMultiplierProp = new DynamicProperty(options?.damageMultiplier ?? 0.45);
    this.kickbackMultiplierProp = new DynamicProperty(options?.kickbackMultiplier ?? 0.45);
  }

  public registerProperties(registry: ObjectPropertiesRegistry): void {
    registry.add("telepunchStartOffset", this.startOffsetProp.literalValue);
    registry.add("telepunchMaxRange", this.maxRangeProp.literalValue);
    registry.add("telepunchWaveSpeed", this.waveSpeedProp.literalValue);
    registry.add("telepunchArcAngleDeg", this.arcAngleDegProp.literalValue);
    registry.add("telepunchImpactForce", this.impactForceProp.literalValue);
    registry.add("telepunchMaxPower", this.maxPowerProp.literalValue);
    registry.add("telepunchFrequency", this.frequencyProp.literalValue);
    registry.add("telepunchDamageMultiplier", this.damageMultiplierProp.literalValue);
    registry.add("telepunchKickbackMultiplier", this.kickbackMultiplierProp.literalValue);
  }

  public getStartOffset(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, Math.min(3.0, this.startOffsetProp.get(registry)));
  }

  public getMaxRange(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.5, this.maxRangeProp.get(registry));
  }

  public getWaveSpeed(registry?: ObjectPropertiesRegistry): number {
    return Math.max(1.0, this.waveSpeedProp.get(registry));
  }

  public getArcAngleDeg(registry?: ObjectPropertiesRegistry): number {
    return Math.max(15, Math.min(360, this.arcAngleDegProp.get(registry)));
  }

  public getImpactForce(registry?: ObjectPropertiesRegistry): number {
    return Math.max(1.0, this.impactForceProp.get(registry));
  }

  public getMaxPower(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, this.maxPowerProp.get(registry));
  }

  public getFrequency(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.1, this.frequencyProp.get(registry));
  }

  public getDamageMultiplier(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, Math.min(3.0, this.damageMultiplierProp.get(registry)));
  }

  public getKickbackMultiplier(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, Math.min(3.0, this.kickbackMultiplierProp.get(registry)));
  }

  /**
   * Smoothly evaluates ease-out radial wave kinematics: brisk launch decelerating smoothly
   * toward maxTravelDist without an abrupt clamp, followed by a gentle fading drift tail.
   */
  public static evaluateWaveMotion(
    ageSec: number,
    maxTravelDist: number,
    waveSpeed: number
  ): TelepunchWaveMotionSample {
    const safeMaxDist = Math.max(0.01, maxTravelDist);
    const nominalSec = safeMaxDist / Math.max(1.0, waveSpeed);
    const activeDurationSec = Math.max(0.14, nominalSec * 1.45);
    const fadeTailSec = Math.max(0.45, nominalSec * 0.85);
    const totalDurationSec = activeDurationSec + fadeTailSec;

    const clampedAge = Math.max(0, ageSec);
    const travelT = Math.max(0, Math.min(1, clampedAge / activeDurationSec));
    const eased = 1 - Math.pow(1 - travelT, 2.4);
    const physicsDist = safeMaxDist * eased;

    const tailT =
      clampedAge <= activeDurationSec
        ? 0
        : Math.max(0, Math.min(1, (clampedAge - activeDurationSec) / fadeTailSec));
    const driftEase = 1 - Math.pow(1 - tailT, 2);
    const visualDist = physicsDist + safeMaxDist * 0.08 * driftEase;

    return {
      activeDurationSec,
      fadeTailSec,
      totalDurationSec,
      physicsDist,
      visualDist,
      travelT,
      tailT,
    };
  }

  public isBlockedByHeldItem(char: Character): boolean {
    return Boolean(
      this.requireEmptyHanded &&
        (char.heldObject || char.grappledTarget || char.telekineticTarget)
    );
  }

  public canFireNow(now: number, registry?: ObjectPropertiesRegistry): boolean {
    const cooldownMs = (1.0 / this.getFrequency(registry)) * 1000.0;
    return now - this.lastFireTime >= cooldownMs;
  }

  /**
   * Emits a directional radiating Telepunch wave starting at `startOffset` in front of the caster.
   */
  public fire(
    caster: Character,
    dirX: number,
    dirY: number,
    arena: Arena,
    now: number = performance.now(),
    options?: {
      isVisualOnly?: boolean;
      bypassCooldown?: boolean;
      originOverride?: { x: number; y: number; z: number };
    }
  ): ActiveTelepunchWave | null {
    if (!this.enabled) return null;
    const isVisualOnly = Boolean(options?.isVisualOnly);
    if (!isVisualOnly && this.isBlockedByHeldItem(caster)) return null;
    if (!isVisualOnly && !options?.bypassCooldown && !this.canFireNow(now, caster.properties)) {
      return null;
    }

    const reg = caster.properties;
    const freq = this.getFrequency(reg);
    const maxPower = this.getMaxPower(reg);
    const impactForce = this.getImpactForce(reg);
    const startOffset = this.getStartOffset(reg);
    const maxRange = Math.max(startOffset + 0.35, this.getMaxRange(reg));
    const waveSpeed = this.getWaveSpeed(reg);
    const arcAngleDeg = this.getArcAngleDeg(reg);
    const damageMultiplier = this.getDamageMultiplier(reg);

    // Direction normalization (fallback to caster facingAngle)
    const dirMag = Math.hypot(dirX, dirY);
    let uX = 1;
    let uY = 0;
    if (dirMag > 0.001) {
      uX = dirX / dirMag;
      uY = dirY / dirMag;
    } else {
      const facing = caster.facingAngle ?? 0;
      uX = Math.cos(facing);
      uY = Math.sin(facing);
    }

    // Burst metabolic energy check & payment
    const muscleEff = Math.max(0.01, caster.energyPool ? caster.energyPool.getMuscleEfficiency(reg) : (reg?.get("muscleEfficiency") ?? 0.25));
    const burstMechanicalWork = Math.max(5.0, (0.5 * maxPower) / freq);
    const rawDemandedJoules = burstMechanicalWork / muscleEff;
    const demandedJoules = Math.min(rawDemandedJoules, Math.max(0, maxPower));
    const capRatio = demandedJoules > 0 ? Math.min(1.0, demandedJoules / Math.max(1.0, burstMechanicalWork)) : 1.0;

    let effectiveForce = impactForce * Math.max(0.25, capRatio);
    const pool = caster.energyPool;
    if (!isVisualOnly && this.consumesEnergy && pool && pool.enabled) {
      if (pool.isExhausted) {
        pool.notifyInsufficientEnergy({
          abilityId: "telepunch",
          demandedAmount: demandedJoules,
          isBurst: true,
          registry: reg,
        });
        return null;
      }

      const burstRes = pool.requestInstantBurst({
        abilityId: "telepunch",
        demandedJoules,
        allowPartialPower: this.allowPartialPower,
        registry: reg,
      });
      if (!burstRes.granted || burstRes.fraction <= 0.001) {
        return null;
      }
      effectiveForce = impactForce * burstRes.fraction * Math.max(0.25, capRatio);
    }

    const originX = options?.originOverride?.x ?? caster.position.x + uX * startOffset;
    const originY = options?.originOverride?.y ?? caster.position.y + uY * startOffset;
    const originZ = options?.originOverride?.z ?? caster.position.z;

    const maxTravelDist = Math.max(0.35, maxRange - startOffset);
    const layerHeight = Math.max(0.01, arena?.wallHeight ?? 1.0);
    const originLayer =
      options?.originOverride?.z !== undefined
        ? Math.floor(Math.max(0, options.originOverride.z) / layerHeight) + 1
        : GameObject.getEntityLayer(caster, layerHeight);
    const minLayer = Math.max(1, originLayer - this.verticalLayerSpan);
    const maxLayer = originLayer + this.verticalLayerSpan;
    const verticalTolerance = (this.verticalLayerSpan + 0.5) * layerHeight;
    const motion0 = TelepunchModule.evaluateWaveMotion(0, maxTravelDist, waveSpeed);
    const durationMs = motion0.activeDurationSec * 1000.0;
    const visualDurationMs = motion0.totalDurationSec * 1000.0;

    const wave: ActiveTelepunchWave = {
      id: `tpw-${++this._waveSeq}-${Math.round(now)}`,
      createdAtMs: now,
      casterX: caster.position.x,
      casterY: caster.position.y,
      casterZ: caster.position.z,
      originX,
      originY,
      originZ,
      dirX: uX,
      dirY: uY,
      maxTravelDist,
      currentDist: 0,
      waveSpeed,
      arcAngleDeg,
      arcHalfRad: (arcAngleDeg * 0.5) * (Math.PI / 180),
      effectiveForce,
      damageMultiplier,
      layerHeight,
      verticalLayerSpan: this.verticalLayerSpan,
      verticalTolerance,
      originLayer,
      minLayer,
      maxLayer,
      ageSec: 0,
      activeDurationSec: motion0.activeDurationSec,
      fadeTailSec: motion0.fadeTailSec,
      totalDurationSec: motion0.totalDurationSec,
      deflectBullets: this.deflectBullets,
      durationMs,
      visualDurationMs,
      isVisualOnly,
      hitEntityIds: new Set<string>(),
      deflectedBulletIds: new Set<string>(),
      seed: ((this._waveSeq * 37 + Math.round(originX * 13 + originY * 29)) % 997) / 997,
    };

    if (!isVisualOnly) {
      this.lastFireTime = now;
      // Apply physical kickback recoil impulse opposite the wave launch direction
      const kickbackMult = this.getKickbackMultiplier(reg);
      if (kickbackMult > 0.001 && !caster.isImmovable) {
        const contactDt = 0.05;
        const recoilImpulse = effectiveForce * contactDt * kickbackMult;
        const casterMass = Math.max(0.2, caster.mass);
        const recoilDv = recoilImpulse / casterMass;
        caster.velocity.x -= uX * recoilDv;
        caster.velocity.y -= uY * recoilDv;
        if (typeof (caster as any).wakeUp === "function") {
          (caster as any).wakeUp();
        }
      }
    }
    this.lastVisualTime = now;
    this.lastVisualDir = { x: uX, y: uY };
    this.lastVisualOrigin = { x: originX, y: originY, z: originZ };
    this.lastVisualCasterPos = { x: caster.position.x, y: caster.position.y, z: caster.position.z };

    this.activeWaves.push(wave);
    return wave;
  }

  public toConfig(registry?: ObjectPropertiesRegistry): TelepunchModuleOptions {
    return {
      enabled: this.enabled,
      startOffset: this.startOffsetProp.get(registry),
      maxRange: this.maxRangeProp.get(registry),
      waveSpeed: this.waveSpeedProp.get(registry),
      arcAngleDeg: this.arcAngleDegProp.get(registry),
      impactForce: this.impactForceProp.get(registry),
      maxPower: this.maxPowerProp.get(registry),
      frequency: this.frequencyProp.get(registry),
      damageMultiplier: this.damageMultiplierProp.get(registry),
      kickbackMultiplier: this.kickbackMultiplierProp.get(registry),
      verticalLayerSpan: this.verticalLayerSpan,
      requireEmptyHanded: this.requireEmptyHanded,
      deflectBullets: this.deflectBullets,
      consumesEnergy: this.consumesEnergy,
      allowPartialPower: this.allowPartialPower,
    };
  }
}
