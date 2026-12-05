import { DynamicProperty } from "../engine/properties/DynamicProperty.js";
import type { ObjectPropertiesRegistry } from "../engine/properties/DynamicProperty.js";
import type { Character } from "./Character.js";
import type { Arena } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import { getCanonicalEntityId, recordHostileImpulse } from "../engine/KillAttribution.js";
import { BulletManager } from "../engine/bullet/BulletManager.js";

export type MeleeAttackStyle = "punch" | "pulse_wave";

export interface MeleeModuleOptions {
  maxForce?: number;
  punchFrequency?: number;
  reach?: number;
  width?: number;
  energyBusId?: string;
  allowPartialPower?: boolean;
  enabled?: boolean;
  attackStyle?: MeleeAttackStyle;
  pulseArcDeg?: number;
  damageMultiplier?: number;
  requireEmptyHanded?: boolean;
  deflectBullets?: boolean;
}

export interface MeleeHitResult {
  hitTargets: GameObject[];
  actualForce: number;
  energySpentJoules: number;
  recoilVx: number;
  recoilVy: number;
  deflectedBulletCount?: number;
}

export interface MeleeExecuteOptions {
  bypassCooldown?: boolean;
  extraReach?: number;
  extraWidth?: number;
  forcedTargetIds?: Set<string>;
  bulletManager?: BulletManager | null;
}

/**
 * MeleeModule
 *
 * Implements a high-energy physics-based burst melee attack.
 * - Triggered via X key (Keyboard) or X button (Gamepad) in character facing direction.
 * - Creates an oriented rectangle of effect (reach x width) aligned along character's facing direction.
 * - Energy cost is calculated from the mechanical work needed to accelerate and deliver the attack force:
 *   Work = Force * reach / muscleEfficiency.
 * - Draws burst energy directly from the main energy bus (bus_main).
 * - Applies Newton's third law mutual momentum exchange (knockback and attacker recoil) taking into account
 *   entity masses, while ground friction decelerates both bodies post-impact.
 * - Converts force into deceleration shock (F / mass) dispatched to the target's DamageSolverModule,
 *   scaling damage by the target's impact susceptibility multiplier.
 */
export class MeleeModule {
  public id = "melee_attack";
  public name = "Melee Attack";
  public enabled = true;

  /** Maximum peak force (Newtons) delivered by a full punch */
  public maxForceProp: DynamicProperty;
  /** Punches per second (Hz) */
  public punchFrequencyProp: DynamicProperty;
  /** Forward length of the rectangular attack zone (world units / meters) */
  public reachProp: DynamicProperty;
  /** Perpendicular width of the rectangular attack zone (world units / meters) */
  public widthProp: DynamicProperty;

  // Behavior-driven maximum melee power capacity (Watts)
  public maxPowerProp: DynamicProperty;

  /** Attack shape / behavior mode: "punch" (narrow OBB) or "pulse_wave" (wide directional force-field arc) */
  public attackStyle: MeleeAttackStyle = "punch";
  /** Full angular span (degrees) of the directional pulse wave arc */
  public pulseArcDegProp: DynamicProperty;
  /** Multiplier on blunt impact shock damage (1.0 = full punch trauma, <1.0 = moderate shock) */
  public damageMultiplierProp: DynamicProperty;
  /** When enabled, the melee/pulse ability is unavailable while holding, grappling, or telekinesing an entity */
  public requireEmptyHanded: boolean = false;
  /** When enabled, active bullets inside the attack volume are deflected outward */
  public deflectBullets: boolean = false;

  /** Whether to allow punches at partial force when pool cannot grant 100% burst energy */
  public allowPartialPower: boolean = true;

  /** Time of last punch execution (performance.now ms) */
  public lastPunchTime: number = 0;
  /** Visual indicator state: timestamp of recent punch for rendering strike effect */
  public lastVisualPunchTime: number = 0;
  public lastVisualPunchDir: { x: number; y: number } = { x: 1, y: 0 };
  public lastVisualPunchReach: number = 1.2;
  public lastVisualPunchWidth: number = 0.8;
  public lastVisualAttackStyle: MeleeAttackStyle = "punch";
  public lastVisualPulseArcDeg: number = 135.0;

  constructor(options?: MeleeModuleOptions & { maxPower?: number }) {
    if (options?.enabled !== undefined) this.enabled = options.enabled;
    if (options?.allowPartialPower !== undefined) this.allowPartialPower = options.allowPartialPower;
    if (options?.attackStyle !== undefined) this.attackStyle = options.attackStyle;
    if (options?.requireEmptyHanded !== undefined) this.requireEmptyHanded = options.requireEmptyHanded;
    if (options?.deflectBullets !== undefined) this.deflectBullets = options.deflectBullets;

    this.maxForceProp = new DynamicProperty(options?.maxForce ?? 350.0);
    this.punchFrequencyProp = new DynamicProperty(options?.punchFrequency ?? 4.0);
    this.reachProp = new DynamicProperty(options?.reach ?? 1.2);
    this.widthProp = new DynamicProperty(options?.width ?? 0.8);
    this.maxPowerProp = new DynamicProperty(options?.maxPower ?? 2000.0);
    this.pulseArcDegProp = new DynamicProperty(options?.pulseArcDeg ?? 135.0);
    this.damageMultiplierProp = new DynamicProperty(options?.damageMultiplier ?? 1.0);
    this.lastVisualAttackStyle = this.attackStyle;
    this.lastVisualPulseArcDeg = this.pulseArcDegProp.literalValue;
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

  public get maxForce(): number {
    return this.maxForceProp.literalValue;
  }
  public set maxForce(val: number) {
    this.maxForceProp.literalValue = val;
  }

  public get punchFrequency(): number {
    return this.punchFrequencyProp.literalValue;
  }
  public set punchFrequency(val: number) {
    this.punchFrequencyProp.literalValue = val;
  }

  public get reach(): number {
    return this.reachProp.literalValue;
  }
  public set reach(val: number) {
    this.reachProp.literalValue = val;
  }

  public get width(): number {
    return this.widthProp.literalValue;
  }
  public set width(val: number) {
    this.widthProp.literalValue = val;
  }

  public getMaxForce(registry?: ObjectPropertiesRegistry): number {
    return Math.max(1.0, this.maxForceProp.get(registry));
  }

  public getPunchFrequency(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.1, this.punchFrequencyProp.get(registry));
  }

  public getReach(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.1, this.reachProp.get(registry));
  }

  public getWidth(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0.1, this.widthProp.get(registry));
  }

  public get pulseArcDeg(): number {
    return this.pulseArcDegProp.literalValue;
  }
  public set pulseArcDeg(val: number) {
    this.pulseArcDegProp.literalValue = Math.max(20, Math.min(360, val));
  }
  public getPulseArcDeg(registry?: ObjectPropertiesRegistry): number {
    return Math.max(20, Math.min(360, this.pulseArcDegProp.get(registry)));
  }

  public get damageMultiplier(): number {
    return this.damageMultiplierProp.literalValue;
  }
  public set damageMultiplier(val: number) {
    this.damageMultiplierProp.literalValue = Math.max(0, Math.min(3, val));
  }
  public getDamageMultiplier(registry?: ObjectPropertiesRegistry): number {
    return Math.max(0, Math.min(3, this.damageMultiplierProp.get(registry)));
  }

  public isBlockedByHeldItem(attacker: Character): boolean {
    return Boolean(
      this.requireEmptyHanded &&
      (attacker.heldObject || attacker.grappledTarget || attacker.telekineticTarget)
    );
  }

  /**
   * Checks whether the cooldown interval between punches has elapsed.
   */
  public canPunchNow(now: number, registry?: ObjectPropertiesRegistry): boolean {
    const freq = this.getPunchFrequency(registry);
    const cooldownMs = (1.0 / freq) * 1000.0;
    return (now - this.lastPunchTime) >= cooldownMs;
  }

  /**
   * Executes a melee strike from the attacker along the given normalized direction vector.
   */
  public executePunch(
    attacker: Character,
    dirX: number,
    dirY: number,
    potentialTargets: GameObject[],
    _arena: Arena,
    now: number = performance.now(),
    options?: MeleeExecuteOptions
  ): MeleeHitResult | null {
    if (!this.enabled) return null;
    if (this.isBlockedByHeldItem(attacker)) return null;
    if (!options?.bypassCooldown && !this.canPunchNow(now, attacker.properties)) return null;

    const registry = attacker.properties;
    const maxForce = this.getMaxForce(registry);
    const reach = this.getReach(registry);
    const width = this.getWidth(registry);

    // Normalize attack direction
    const dirMag = Math.hypot(dirX, dirY);
    let uX = 1;
    let uY = 0;
    if (dirMag > 0.001) {
      uX = dirX / dirMag;
      uY = dirY / dirMag;
    } else {
      const facing = attacker.facingAngle ?? 0;
      uX = Math.cos(facing);
      uY = Math.sin(facing);
    }

    // 1. Calculate Burst Energy Cost from physical work
    // Use a normalized 1.2m reference stroke for work calculation so scaling hitbox reach with size
    // does not artificially penalize delivered punch force.
    const muscleEff = registry?.get("muscleEfficiency") ?? 0.25;
    const referenceStroke = 1.2;
    const mechanicalWorkJoules = maxForce * referenceStroke;
    const rawDemandedJoules = mechanicalWorkJoules / Math.max(0.01, muscleEff);
    const maxPower = this.maxPowerProp.get(registry);
    // Demanded burst Joules is budgeted up to the ability's maxPower capacity:
    const demandedJoules = Math.min(rawDemandedJoules, Math.max(0, maxPower));

    const pool = attacker.energyPool;
    let actualForce = maxForce;
    let energySpent = 0;

    if (pool) {
      if (pool.isExhausted) {
        pool.notifyInsufficientEnergy({
          abilityId: "melee",
          demandedAmount: demandedJoules,
          isBurst: true,
          registry,
        });
        return null; // Denied when exhausted
      }

      const burstRes = pool.requestInstantBurst({
        abilityId: "melee",
        demandedJoules,
        allowPartialPower: this.allowPartialPower,
        registry,
      });

      if (!burstRes.granted || burstRes.fraction <= 0.001) {
        return null;
      }
      const powerCapRatio = Math.min(1.0, demandedJoules / Math.max(1.0, mechanicalWorkJoules));
      actualForce = maxForce * burstRes.fraction * powerCapRatio;
      energySpent = burstRes.grantedJoules;
    }

    this.lastPunchTime = now;
    this.lastVisualPunchTime = now;
    this.lastVisualPunchDir = { x: uX, y: uY };
    this.lastVisualPunchReach = reach;
    this.lastVisualPunchWidth = width;
    this.lastVisualAttackStyle = this.attackStyle;
    this.lastVisualPulseArcDeg = this.getPulseArcDeg(registry);

    const isPulseWave = this.attackStyle === "pulse_wave";
    const pulseArcDeg = this.getPulseArcDeg(registry);
    const halfArcRad = (pulseArcDeg * 0.5) * (Math.PI / 180);
    const cosHalfArc = Math.cos(halfArcRad);
    const effectiveRadius = reach + (options?.extraReach ?? 0);

    // 2. Identify all candidate targets inside the attack volume (OBB for punch, directional sector arc for pulse_wave)
    const perpX = -uY;
    const perpY = uX;
    const startX = attacker.position.x;
    const startY = attacker.position.y;
    const halfWidth = width * 0.5;

    const hitTargets: GameObject[] = [];

    for (const obj of potentialTargets) {
      if (obj === attacker) continue;
      if ((obj as any).isDead || (obj as any).isDying) continue;
      // If object is being held by this attacker, don't punch it
      if (attacker.heldObject === obj) continue;

      const objRadius = obj.colliderRadius > 0 ? obj.colliderRadius : 0.3;
      const dx = obj.position.x - startX;
      const dy = obj.position.y - startY;
      const dist = Math.hypot(dx, dy);

      // Project onto forward direction (longitudinal distance)
      const forwardProj = dx * uX + dy * uY;
      // Project onto perpendicular direction (lateral distance)
      const lateralProj = dx * perpX + dy * perpY;

      const effectiveReach = reach + (options?.extraReach ?? 0);
      const effectiveHalfWidth = halfWidth + (options?.extraWidth ?? 0) * 0.5;
      const tIds = options?.forcedTargetIds;
      const isForcedTarget = Boolean(
        tIds &&
        (tIds.has(obj.id) ||
          ((obj as any).playerId && tIds.has((obj as any).playerId)) ||
          ((obj as any).serverCharId && tIds.has((obj as any).serverCharId)))
      );

      let isInHorizRange = false;
      if (isPulseWave) {
        const angularAllowance = Math.min(0.35, objRadius / Math.max(0.25, dist));
        const inPulseArc =
          dist <= (effectiveRadius + objRadius) &&
          (halfArcRad >= Math.PI - 0.01 ||
            dist <= (attacker.colliderRadius || 0.36) + objRadius * 0.6 ||
            (dist > 0.0001 && (dx * uX + dy * uY) / dist >= cosHalfArc - angularAllowance));
        const inPulseLagComp = isForcedTarget && dist <= (reach + objRadius + 1.4);
        isInHorizRange = inPulseArc || inPulseLagComp;
      } else {
        const inStandardObb =
          forwardProj >= -objRadius * 0.75 &&
          forwardProj <= (effectiveReach + objRadius) &&
          Math.abs(lateralProj) <= (effectiveHalfWidth + objRadius);
        const inLagCompRange =
          isForcedTarget &&
          dist <= (reach + objRadius + 1.4) &&
          forwardProj >= -objRadius - 0.5 &&
          Math.abs(lateralProj) <= (halfWidth + objRadius + 0.9);
        isInHorizRange = inStandardObb || inLagCompRange;
      }

      // Check within longitudinal/arc range and vertical altitude overlap
      if (isInHorizRange) {
        const attackerZ = attacker.position.z;
        const targetZ = obj.position.z;
        const attackerHeight = (attacker as any).height ?? (attacker.colliderRadius * 2);
        const targetHeight = (obj as any).height ?? (obj.colliderRadius * 2);
        const defaultZTol = isPulseWave ? 0.45 : 0.3;
        const zTol = isForcedTarget ? (isPulseWave ? 0.65 : 0.5) : defaultZTol;
        const attackerMinZ = attackerZ - zTol;
        const attackerMaxZ = attackerZ + attackerHeight + zTol;
        const targetMinZ = targetZ;
        const targetMaxZ = targetZ + targetHeight;
        if (targetMaxZ >= attackerMinZ && targetMinZ <= attackerMaxZ) {
          hitTargets.push(obj);
        }
      }
    }

    // 3. Physical Impulse & Knockback Exchange
    // Contact impulse duration dt (stroke contact time): approx 0.05 seconds
    const contactDt = 0.05;
    const totalImpulse = actualForce * contactDt;
    const damageMult = this.getDamageMultiplier(registry);

    // Recoil on attacker (Newton's 3rd law applied when striking targets)
    let recoilVx = 0;
    let recoilVy = 0;

    if (hitTargets.length > 0) {
      const charTargetCount = hitTargets.filter((t) => t.isCharacter).length;
      const attackerMass = Math.max(0.2, attacker.mass);

      for (const target of hitTargets) {
        const impulsePerTarget = target.isCharacter
          ? totalImpulse / Math.max(1, charTargetCount)
          : (isPulseWave
            ? totalImpulse / Math.sqrt(Math.max(1, hitTargets.length))
            : totalImpulse / hitTargets.length);
        const targetMass = Math.max(0.2, target.mass);

        let pX = uX;
        let pY = uY;
        if (isPulseWave) {
          const tdx = target.position.x - startX;
          const tdy = target.position.y - startY;
          const tDist = Math.hypot(tdx, tdy);
          if (tDist > 0.05) {
            const blendX = 0.7 * (tdx / tDist) + 0.3 * uX;
            const blendY = 0.7 * (tdy / tDist) + 0.3 * uY;
            const bMag = Math.hypot(blendX, blendY);
            if (bMag > 0.001) {
              pX = blendX / bMag;
              pY = blendY / bMag;
            }
          }
        }

        // If attacker is punching the character carrying them, break the hold immediately
        if (attacker.heldBy === target || (target as any).heldObject === attacker) {
          (target as Character).unhold?.();
          attacker.isHeld = false;
          attacker.heldBy = null;
          attacker.wakeUp();
          attacker.applyKnockbackWindow(350);
        }
        if ((target as any).grappledTarget === attacker || (attacker as any).grappledBy === target) {
          if (typeof (target as any).releaseGrapple === "function") (target as any).releaseGrapple();
          if (typeof (attacker as any).releaseGrapple === "function") (attacker as any).releaseGrapple();
          attacker.wakeUp();
          attacker.applyKnockbackWindow(350);
        }

        // Target knockback: Delta v = J / mass
        const targetDv = impulsePerTarget / targetMass;

        // Arrest any opposing inward velocity along the push direction (and reflect 35% outward for pulse_wave)
        const currentInwardVel = target.velocity.x * pX + target.velocity.y * pY;
        if (currentInwardVel < 0) {
          const cancelFactor = isPulseWave ? 1.35 : 1.0;
          target.velocity.x -= pX * currentInwardVel * cancelFactor;
          target.velocity.y -= pY * currentInwardVel * cancelFactor;
        }

        if (target.rigidbodyModule && target.rigidbodyModule.enabled) {
          target.velocity.x += pX * targetDv;
          target.velocity.y += pY * targetDv;
        } else {
          // If entity has simple velocity property
          target.velocity.x = (target.velocity.x ?? 0) + pX * targetDv;
          target.velocity.y = (target.velocity.y ?? 0) + pY * targetDv;
        }

        // Wake up sleeping bodies (freebodies/props)
        if (typeof (target as any).wakeUp === "function") {
          (target as any).wakeUp();
        }

        // Mark collision timestamp and contact normal so server & reconciliation preserve impulse
        target.lastCollisionTime = now;
        target.lastContactNormal = { x: -pX, y: -pY };
        const attackerId = getCanonicalEntityId(attacker);
        recordHostileImpulse(target, attackerId, now);

        // Apply HP damage via target's DamageSolverModule scaled by damageMultiplier
        if (damageMult > 0.001) {
          const targetBounce = target.hasBounce && target.bounceMod !== null ? target.bounceMod : (target.isCharacter ? 0.2 : 0);
          const absFrac = Math.max(0.1, 1.0 - Math.min(1.0, targetBounce * targetBounce));
          const damageRefMass = target.isCharacter ? 1.2 : Math.min(1.5, targetMass);
          const traumaDv = (impulsePerTarget / damageRefMass) * damageMult;
          const shock = traumaDv * 60 * absFrac;

          const damageDealt = target.dispatchImpact({
            absorbedShock: shock,
            impactSpeed: traumaDv,
            otherEntity: attacker,
            normalX: -pX,
            normalY: -pY,
            bypassCooldown: true,
          });

          // Ensure collision attack damage is registered even if target lacks damageSolverModule
          if (damageDealt <= 0.001 && target.healthModule && target.healthModule.enabled) {
            if (!target.damageSolverModule || !target.damageSolverModule.enabled) {
              const fallbackDamage = Math.max(5.0, targetDv * 2.0) * damageMult;
              target.healthModule.takeDamage(fallbackDamage, target.properties, {
                id: "collision_damage",
                name: "💢",
                type: "instant",
                amount: fallbackDamage,
                color: "#f87171",
                isHeal: false,
                attackerId,
              });
            }
          }
        }

        // Set knockback momentum window (350ms ensures clean knockback travel before voluntary locomotion resumes)
        target.applyKnockbackWindow(350);

        // Accumulate recoil impulse on attacker
        const recoilDv = impulsePerTarget / attackerMass;
        recoilVx -= pX * recoilDv;
        recoilVy -= pY * recoilDv;
      }

      if (isPulseWave) {
        const recoilMag = Math.hypot(recoilVx, recoilVy);
        const maxPulseRecoil = 0.45 * (totalImpulse / attackerMass);
        if (recoilMag > maxPulseRecoil && recoilMag > 0.001) {
          const scale = maxPulseRecoil / recoilMag;
          recoilVx *= scale;
          recoilVy *= scale;
        }
      }

      // Apply attacker recoil momentum
      if (attacker.rigidbodyModule && attacker.rigidbodyModule.enabled) {
        attacker.velocity.x += recoilVx;
        attacker.velocity.y += recoilVy;
      } else {
        attacker.velocity.x += recoilVx;
        attacker.velocity.y += recoilVy;
      }
    }

    // 4. Optional active bullet deflection across the directional cone
    let deflectedBulletCount = 0;
    if (this.deflectBullets) {
      const bm = options?.bulletManager ?? BulletManager.getInstance();
      const attackerZ = attacker.position.z;
      const attackerHeight = (attacker as any).height ?? (attacker.colliderRadius * 2);
      const bulletHalfArcRad = isPulseWave
        ? halfArcRad
        : Math.atan2(width * 0.5, Math.max(0.2, reach));
      deflectedBulletCount = bm.deflectBulletsInArc(
        attacker,
        uX,
        uY,
        effectiveRadius,
        bulletHalfArcRad,
        attackerZ - 0.35,
        attackerZ + attackerHeight + 0.45
      );
    }

    return {
      hitTargets,
      actualForce,
      energySpentJoules: energySpent,
      recoilVx,
      recoilVy,
      deflectedBulletCount,
    };
  }
}
