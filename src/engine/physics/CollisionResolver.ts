import { Arena, Wall } from "../Arena.js";
import { GameObject } from "../GameObject.js";
import { SweptMath } from "./SweptMath.js";
import { getCanonicalEntityId, recordHostileImpulse, resolveEntityOwnerId } from "../KillAttribution.js";

export type CollisionMode = "dynamic" | "discrete" | "continuous" | "naive";

export interface ContactInfo {
  point: { x: number; y: number };
  normal: { x: number; y: number };
  depth: number;
  timeOfImpact: number; // in seconds (0 to dt)
  type: "discrete_toi" | "continuous_swept" | "naive";
}

export class CollisionResolver {
  /**
   * Returns true when two entities' physical colliders overlap in 3D space
   * (matching the same 2D radius, resting-layer, and vertical volume rules used by `resolveEntityCollisions`).
   */
  public static areEntitiesOverlapping3D(
    a: GameObject,
    b: GameObject,
    arena: Arena
  ): boolean {
    if (!a.hasCollider || !b.hasCollider) return false;

    const minDist = a.colliderRadius + b.colliderRadius;
    const dx = b.position.x - a.position.x;
    const dy = b.position.y - a.position.y;
    if (dx * dx + dy * dy >= minDist * minDist) return false;

    const layerA = GameObject.getEntityLayer(a, arena.wallHeight);
    const layerB = GameObject.getEntityLayer(b, arena.wallHeight);
    if (a.isRestingOnSurface && b.isRestingOnSurface && layerA !== layerB) {
      return false;
    }

    const charHeight = 0.9;
    const zMinA = a.isCharacter ? Math.max(0, a.position.z, a.supportingSurfaceHeight ?? 0) : Math.max(0, a.position.z - a.colliderRadius);
    const zMaxA = a.isCharacter ? zMinA + charHeight : Math.max(zMinA + 0.1, a.position.z + a.colliderRadius);

    const zMinB = b.isCharacter ? Math.max(0, b.position.z, b.supportingSurfaceHeight ?? 0) : Math.max(0, b.position.z - b.colliderRadius);
    const zMaxB = b.isCharacter ? zMinB + charHeight : Math.max(zMinB + 0.1, b.position.z + b.colliderRadius);

    return !(zMaxA < zMinB || zMaxB < zMinA);
  }

  /**
   * Skips collision between a telekinetic caster and their active telekinetic target,
   * plus a clean release grace period while the released object is still overlapping the caster.
   */
  private static shouldSkipTelekineticPair(
    a: GameObject,
    b: GameObject,
    arena: Arena
  ): boolean {
    if (
      (a as any).telekineticTarget === b ||
      (b as any).telekineticTarget === a ||
      (a as any).telekinesedBy === b ||
      (b as any).telekinesedBy === a
    ) {
      return true;
    }

    const aReleaseSkip = (a as any)._tkReleaseNoCollideChar === b;
    const bReleaseSkip = (b as any)._tkReleaseNoCollideChar === a;
    if (aReleaseSkip || bReleaseSkip) {
      if (CollisionResolver.areEntitiesOverlapping3D(a, b, arena)) {
        return true;
      }
      if (aReleaseSkip) (a as any)._tkReleaseNoCollideChar = null;
      if (bReleaseSkip) (b as any)._tkReleaseNoCollideChar = null;
    }

    return false;
  }

  /**
   * Resolves all pairwise freebody-to-freebody collisions across characters and dynamic objects.
   */
  public static resolveEntityCollisions(
    entities: GameObject[],
    arena: Arena,
    dt: number,
    draggedEntity: GameObject | null = null,
    globalMode: CollisionMode = "dynamic"
  ): void {
    const count = entities.length;

    // Update continuous swept status and expire diagnostics older than 1.2s
    const now = performance.now();
    for (let i = 0; i < count; i++) {
      const e = entities[i];
      e.isSweptActive = globalMode === "continuous" || (globalMode !== "naive" && globalMode !== "discrete" && e.getEffectiveCollisionMode(dt) === "continuous");
      if (e.lastCollisionTime > 0 && now - e.lastCollisionTime > 1200) {
        e.lastCollisionType = "none";
      }
    }

    if (globalMode === "naive") {
      this.resolveNaiveIterative(entities, arena, draggedEntity);
      return;
    }

    // Pairwise collision checks
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        const a = entities[i];
        const b = entities[j];

        // Skip if held, dying, or actively dragged in edit mode
        if (a.isHeld || b.isHeld || (a as any).isDying || (b as any).isDying || a === draggedEntity || b === draggedEntity) continue;
        if (!a.hasCollider || !b.hasCollider) continue;

        // Skip collision between a telekinetic caster and their own target (plus overlap-exit grace on release)
        if (this.shouldSkipTelekineticPair(a, b, arena)) continue;

        const aSwapIgnore = ((a as any)._swapIgnoreUntilMs ?? 0) > now &&
          ((a as any)._swapIgnoreTargetId === b.id || (a as any)._swapIgnorePartnerId === b.id || (a as any)._swapIgnoreCharId === b.id);
        const bSwapIgnore = ((b as any)._swapIgnoreUntilMs ?? 0) > now &&
          ((b as any)._swapIgnoreTargetId === a.id || (b as any)._swapIgnorePartnerId === a.id || (b as any)._swapIgnoreCharId === a.id);
        if (aSwapIgnore || bSwapIgnore) continue;

        // Skip self-collision between a thrower and their own departing in-flight projectile
        if ((a.isInFlight && a.lastThrower === b) || (b.isInFlight && b.lastThrower === a)) {
          const sepDx = b.position.x - a.position.x;
          const sepDy = b.position.y - a.position.y;
          const sepRelVx = b.velocity.x - a.velocity.x;
          const sepRelVy = b.velocity.y - a.velocity.y;
          if (sepRelVx * sepDx + sepRelVy * sepDy >= -0.05) {
            continue;
          }
        }

        // Phase 3 Optimization: If both bodies are asleep, they cannot collide with each other
        if (a.isSleeping && b.isSleeping) continue;

        // 3D Altitude Gating & Two-Tier Layer Separation:
        // 1. If BOTH objects are resting on static surfaces (ground vs wall top), they only collide if on the same layer:
        const layerA = GameObject.getEntityLayer(a, arena.wallHeight);
        const layerB = GameObject.getEntityLayer(b, arena.wallHeight);
        if (a.isRestingOnSurface && b.isRestingOnSurface && layerA !== layerB) {
          continue;
        }

        // 2. 3D vertical volume overlap check:
        // A character has physical height spanning from its supporting base up by creature height (~0.9u).
        // A dynamic freebody object (rock, crate) spans [z - r, z + r] or [z, z + 2r].
        const charHeight = 0.9;
        const zMinA = a.isCharacter ? Math.max(0, a.position.z, a.supportingSurfaceHeight ?? 0) : Math.max(0, a.position.z - a.colliderRadius);
        const zMaxA = a.isCharacter ? zMinA + charHeight : Math.max(zMinA + 0.1, a.position.z + a.colliderRadius);

        const zMinB = b.isCharacter ? Math.max(0, b.position.z, b.supportingSurfaceHeight ?? 0) : Math.max(0, b.position.z - b.colliderRadius);
        const zMaxB = b.isCharacter ? zMinB + charHeight : Math.max(zMinB + 0.1, b.position.z + b.colliderRadius);

        // If no vertical overlap in 3D space, entities pass over/under each other cleanly:
        if (zMaxA < zMinB || zMaxB < zMinA) {
          continue;
        }

        // Determine effective collision mode for this pair
        let useContinuous = false;
        if (globalMode === "continuous") {
          useContinuous = true;
        } else if (globalMode === "discrete") {
          useContinuous = false;
        } else {
          // Dynamic mode: continuous supersedes discrete
          const modeA = a.getEffectiveCollisionMode(dt);
          const modeB = b.getEffectiveCollisionMode(dt);
          useContinuous = modeA === "continuous" || modeB === "continuous";
        }

        if (useContinuous) {
          this.resolvePairContinuousSwept(a, b, arena, dt);
        } else {
          this.resolvePairDiscreteTOI(a, b, arena, dt);
        }
      }
    }
  }

  /**
   * Discrete Time-of-Impact (TOI) Rollback:
   * Objects have stepped forward. If overlapping, rolls both bodies back along their travel paths
   * to the exact tangent contact point, applies mass/restitution impulses, then finishes the step.
   */
  public static resolvePairDiscreteTOI(
    a: GameObject,
    b: GameObject,
    _arena: Arena,
    _dt: number
  ): boolean {
    const minDist = a.colliderRadius + b.colliderRadius;
    const dx = b.position.x - a.position.x;
    const dy = b.position.y - a.position.y;
    const distSq = dx * dx + dy * dy;

    if (distSq >= minDist * minDist) {
      return false;
    }

    if (a.isImmovable && b.isImmovable) {
      return false;
    }

    const dist = Math.sqrt(distSq);
    const overlap = minDist - dist;

    // Normal pointing from A to B (if exactly on top of each other, pick a random direction)
    let normX: number;
    let normY: number;
    if (dist > 0.0001) {
      normX = dx / dist;
      normY = dy / dist;
    } else {
      normX = 1;
      normY = 0;
    }

    // Relative velocity (B relative to A)
    const relVx = (b.isImmovable ? 0 : b.velocity.x) - (a.isImmovable ? 0 : a.velocity.x);
    const relVy = (b.isImmovable ? 0 : b.velocity.y) - (a.isImmovable ? 0 : a.velocity.y);
    const velAlongNormal = relVx * normX + relVy * normY;

    // 3D vertical relative velocity (e.g. landing on top of each other or vertical collision)
    const vzA = (!a.isImmovable && a.hasVerticalVelocity) ? a.verticalVelocity : 0;
    const vzB = (!b.isImmovable && b.hasVerticalVelocity) ? b.verticalVelocity : 0;
    const relVz = vzB - vzA;

    // Detect if closing vertically towards each other in 3D space
    const isClosingVertically = (b.position.z >= a.position.z && relVz < -0.05) || (a.position.z >= b.position.z && relVz > 0.05);
    const closingVertSpeed = isClosingVertically ? Math.abs(relVz) : 0;

    // Effective closing impact speed in 3D: full vertical speed when landing on top of each other
    let effectiveImpactSpeed = velAlongNormal < 0 ? Math.abs(velAlongNormal) : 0;
    if (closingVertSpeed > 0.05) {
      effectiveImpactSpeed = Math.hypot(effectiveImpactSpeed, closingVertSpeed);
    }

    // Positional separation based on inverse mass distribution
    const mA = a.hasMass ? a.mass : 0;
    const mB = b.hasMass ? b.mass : 0;
    const invA = a.isImmovable || !a.hasMass ? 0 : 1 / mA;
    const invB = b.isImmovable || !b.hasMass ? 0 : 1 / mB;
    const invSum = invA + invB;

    if (invSum > 0.0001) {
      const fixA = overlap * (invA / invSum);
      const fixB = overlap * (invB / invSum);
      if (!a.isImmovable) {
        a.position.x -= normX * fixA;
        a.position.y -= normY * fixA;
      }
      if (!b.isImmovable) {
        b.position.x += normX * fixB;
        b.position.y += normY * fixB;
      }
    } else {
      // Both massless and neither immovable: 50/50 separation
      if (!a.isImmovable && !b.isImmovable) {
        const fix = overlap * 0.5;
        a.position.x -= normX * fix;
        a.position.y -= normY * fix;
        b.position.x += normX * fix;
        b.position.y += normY * fix;
      } else if (!a.isImmovable) {
        a.position.x -= normX * overlap;
        a.position.y -= normY * overlap;
      } else if (!b.isImmovable) {
        b.position.x += normX * overlap;
        b.position.y += normY * overlap;
      }
    }

    // Combined restitution: Character-on-character contact is purely inelastic (restitution = 0)
    // to prevent artificial elastic bouncing or slingshotting during walking/pushing
    const isCharCharContact = a.isCharacter && b.isCharacter;
    if (isCharCharContact || velAlongNormal < 0 || closingVertSpeed > 0.05) {
      const nowContact = performance.now();
      a.lastCollisionTime = nowContact;
      b.lastCollisionTime = nowContact;
    }
    const bounceA = a.hasBounce && a.bounceMod !== null ? a.bounceMod : 0;
    const bounceB = b.hasBounce && b.bounceMod !== null ? b.bounceMod : 0;
    const restitution = isCharCharContact ? 0 : Math.max(bounceA, bounceB);

    // Determine 3D impact normal Z (pointing from A to B)
    const normZ = closingVertSpeed > 0.001
      ? (b.position.z >= a.position.z ? 1 : -1)
      : 0;

    // Apply physical impulses respecting Massless vs Massive rule, with 3D impact damage calculation
    this.applyImpulseAtContact(
      a,
      b,
      normX,
      normY,
      velAlongNormal,
      restitution,
      "discrete_toi",
      effectiveImpactSpeed,
      normZ
    );

    return true;
  }

  /**
   * Continuous Swept Circle Collision (CCD):
   * Tests swept trajectories of both bodies over dt. If they collide during the tick,
   * advances to exact time of impact, reflects velocities, and steps remainder.
   */
  public static resolvePairContinuousSwept(
    a: GameObject,
    b: GameObject,
    _arena: Arena,
    dt: number
  ): boolean {
    if (a.isImmovable && b.isImmovable) {
      return false;
    }

    // Start positions (at beginning of tick dt)
    const pA0 = {
      x: a.isImmovable ? a.position.x : (a.position.x - a.velocity.x * dt),
      y: a.isImmovable ? a.position.y : (a.position.y - a.velocity.y * dt),
    };
    const pB0 = {
      x: b.isImmovable ? b.position.x : (b.position.x - b.velocity.x * dt),
      y: b.isImmovable ? b.position.y : (b.position.y - b.velocity.y * dt),
    };

    const vA = { x: a.isImmovable ? 0 : a.velocity.x, y: a.isImmovable ? 0 : a.velocity.y };
    const vB = { x: b.isImmovable ? 0 : b.velocity.x, y: b.isImmovable ? 0 : b.velocity.y };

    const sweptHit = SweptMath.sweepCircleVsCircle(
      pA0,
      vA,
      a.colliderRadius,
      pB0,
      vB,
      b.colliderRadius,
      dt
    );

    if (!sweptHit) {
      // If bodies were penetrating at start of frame, fallback to discrete TOI
      const r0x = pB0.x - pA0.x;
      const r0y = pB0.y - pA0.y;
      const minDist = a.colliderRadius + b.colliderRadius;
      if (r0x * r0x + r0y * r0y < minDist * minDist) {
        return this.resolvePairDiscreteTOI(a, b, _arena, dt);
      }
      return false;
    }

    const { tHit, normX, normY, velAlongNormal } = sweptHit;

    // Advance bodies to exact instant of impact tHit
    if (!a.isImmovable) {
      a.position.x = pA0.x + a.velocity.x * tHit;
      a.position.y = pA0.y + a.velocity.y * tHit;
    }
    if (!b.isImmovable) {
      b.position.x = pB0.x + b.velocity.x * tHit;
      b.position.y = pB0.y + b.velocity.y * tHit;
    }

    // Combined restitution: Character-on-character contact is purely inelastic (restitution = 0)
    // to match discrete TOI and prevent artificial elastic bouncing at high swept speeds.
    const isCharCharContact = a.isCharacter && b.isCharacter;
    const bounceA = a.hasBounce && a.bounceMod !== null ? a.bounceMod : 0;
    const bounceB = b.hasBounce && b.bounceMod !== null ? b.bounceMod : 0;
    const restitution = isCharCharContact ? 0 : Math.max(bounceA, bounceB);

    // 3D vertical relative velocity (e.g. landing on top of each other or vertical collision)
    const vzA = (!a.isImmovable && a.hasVerticalVelocity) ? a.verticalVelocity : 0;
    const vzB = (!b.isImmovable && b.hasVerticalVelocity) ? b.verticalVelocity : 0;
    const relVz = vzB - vzA;
    const isClosingVertically = (b.position.z >= a.position.z && relVz < -0.05) || (a.position.z >= b.position.z && relVz > 0.05);
    const closingVertSpeed = isClosingVertically ? Math.abs(relVz) : 0;
    let effectiveImpactSpeed = velAlongNormal < 0 ? Math.abs(velAlongNormal) : 0;
    if (closingVertSpeed > 0.05) {
      effectiveImpactSpeed = Math.hypot(effectiveImpactSpeed, closingVertSpeed);
    }
    const normZ = closingVertSpeed > 0.001 ? (b.position.z >= a.position.z ? 1 : -1) : 0;

    // Apply impulse with 3D impact damage calculation
    this.applyImpulseAtContact(
      a,
      b,
      normX,
      normY,
      velAlongNormal,
      restitution,
      "continuous_swept",
      effectiveImpactSpeed,
      normZ
    );

    // Advance remainder of frame
    const remDt = dt - tHit;
    if (!a.isImmovable) {
      a.position.x += a.velocity.x * remDt;
      a.position.y += a.velocity.y * remDt;
    }
    if (!b.isImmovable) {
      b.position.x += b.velocity.x * remDt;
      b.position.y += b.velocity.y * remDt;
    }

    return true;
  }

  /**
   * Resolves entity collision with an arena wall using discrete rollback or continuous sweep.
   */
  public static resolveEntityWallCollision(
    entity: GameObject,
    wall: Wall,
    _arena: Arena,
    dt: number,
    globalMode: CollisionMode = "dynamic"
  ): boolean {
    if (!entity.hasCollider) return false;

    // Altitude check: if entity altitude is above wall height, pass cleanly over
    if (entity.position.z > wall.wallHeight) return false;

    const r = entity.colliderRadius;
    const mode = globalMode === "naive"
      ? "naive"
      : (globalMode === "continuous"
        ? "continuous"
        : (globalMode === "discrete" ? "discrete" : entity.getEffectiveCollisionMode(dt)));

    const wallHit = SweptMath.testCircleVsWall(
      entity.position.x,
      entity.position.y,
      r,
      entity.velocity.x,
      entity.velocity.y,
      wall.x,
      wall.y,
      wall.width,
      wall.height,
      dt
    );

    if (!wallHit) {
      return false;
    }

    const { tHitFraction: alpha, cx, cy, normX, normY } = wallHit;
    const bRestitution = entity.hasBounce && entity.bounceMod !== null ? entity.bounceMod : (entity.isCharacter ? 0.2 : 0);

    if (mode === "naive") {
      // Legacy push-out
      entity.position.x = cx + normX * r;
      entity.position.y = cy + normY * r;
      const vn = entity.velocity.x * normX + entity.velocity.y * normY;
      if (vn < 0) {
        entity.velocity.x -= (1 + bRestitution) * vn * normX;
        entity.velocity.y -= (1 + bRestitution) * vn * normY;
      }
      entity.lastCollisionType = "naive";
      return true;
    }

    // Place at tangent touch
    entity.position.x = cx + normX * (r + 0.001);
    entity.position.y = cy + normY * (r + 0.001);

    const vn = entity.velocity.x * normX + entity.velocity.y * normY;
    if (vn < 0) {
      entity.velocity.x -= (1 + bRestitution) * vn * normX;
      entity.velocity.y -= (1 + bRestitution) * vn * normY;
    }

    // Advance remainder
    const remDt = (1.0 - alpha) * dt;
    entity.position.x += entity.velocity.x * remDt;
    entity.position.y += entity.velocity.y * remDt;

    const nowWall = performance.now();
    entity.lastCollisionType = mode === "continuous" ? "continuous_swept" : "discrete_toi";
    entity.lastContactPoint = { x: cx, y: cy };
    entity.lastContactNormal = { x: normX, y: normY };
    entity.lastCollisionTime = nowWall;

    if (vn < 0) {
      const impactSpeed = Math.abs(vn);
      // Plasticity fraction: bouncier entity absorbs far less injury (elastic rebound vs plastic damage: 1 - e^2)
      const absFrac = Math.max(0, 1.0 - Math.min(1.0, bRestitution * bRestitution));
      const isThreat = Boolean((entity.isUnderKnockback || entity.isInFlight) && impactSpeed > 2.5);
      const wSelf = isThreat
        ? 1.0
        : (entity.damageSolverModule ? Math.max(0, Math.min(1.0, entity.damageSolverModule.getSelfImpactWeight(entity.properties))) : 0.0);
      // Subtract voluntary self global velocity and add back (wSelf * globalVelocity).
      // Wall has 0 velocity, so voluntary impact speed scales directly by wSelf (thrown/knockback uses 1.0).
      const effectiveSpeed = impactSpeed * wSelf;
      const shock = effectiveSpeed * 60 * absFrac;
      if (shock > 0.01) {
        entity.dispatchImpact({
          absorbedShock: shock,
          impactSpeed: effectiveSpeed,
          otherEntity: null,
          normalX: normX,
          normalY: normY,
        });
      }
    }

    return true;
  }

  /**
   * Computes the effective collision speed ratio [0.0, 1.0] for an entity receiving an impact.
   *
   * Instead of raw relative closing velocity (vSelf + vOther), voluntary self-motion subtracts
   * this entity's global velocity along the normal and adds back (weight * vSelf):
   *   vEff = clamp(wSelfEff * vSelf + vOther, 0, relClosing)
   *
   * Contexts:
   * - If this entity was thrown / under knockback (`isThreatSelf`), motion is involuntary -> wSelfEff = 1.0.
   * - If the other entity was thrown / knocked back (`isThreatOther`) or is another character,
   *   its global velocity hits at full strength while this entity's own voluntary velocity is weighted by `wSelf`.
   *   At wSelf = 0, a head-on collision deals damage as if this entity were stationary and struck by `other`.
   *   At wSelf = 1, full head-on relative collision velocity is used.
   * - If the other entity is a non-thrown ground prop (`!isThreatOther && !otherIsCharacter`),
   *   context mitigates the whole bump by `wSelfEff` (0 damage at wSelf = 0).
   */
  public static calculateEffectiveImpactRatio(
    vSelfNorm: number,
    vOtherNorm: number,
    vSelfZ: number,
    vOtherZ: number,
    isClosingVertically: boolean,
    selfWeight: number,
    isThreatSelf: boolean,
    isThreatOther: boolean,
    otherIsCharacter: boolean
  ): number {
    const relNorm = Math.max(0, vSelfNorm + vOtherNorm);
    const relZ = isClosingVertically ? Math.max(0, vSelfZ + vOtherZ) : 0;
    const totalClosing = Math.hypot(relNorm, relZ);
    if (totalClosing <= 0.0001) return 0.0;

    const wEff = isThreatSelf ? 1.0 : Math.max(0, Math.min(1.0, selfWeight));

    if (!isThreatOther && !otherIsCharacter) {
      // Unthrown resting/sliding ground prop: voluntary bump scales smoothly down to 0 at wEff = 0
      return wEff;
    }

    // Subtract self global velocity and add back (wEff * self global velocity):
    // effective 2D closing = wEff * vSelfNorm + vOtherNorm, clamped to [0, relNorm]
    const effNorm = Math.max(0, Math.min(relNorm, wEff * vSelfNorm + vOtherNorm));
    const effZ = isClosingVertically
      ? Math.max(0, Math.min(relZ, wEff * vSelfZ + vOtherZ))
      : 0;
    const effClosing = Math.hypot(effNorm, effZ);
    return Math.max(0, Math.min(1.0, effClosing / totalClosing));
  }

  /**
   * Applies impulse at contact point respecting the Massless vs Massive rule.
   */
  private static applyImpulseAtContact(
    a: GameObject,
    b: GameObject,
    normX: number,
    normY: number,
    velAlongNormal: number,
    restitution: number,
    collisionType: "discrete_toi" | "continuous_swept",
    customImpactSpeed?: number,
    _normZ: number = 0
  ): void {
    const isClosingIn2D = velAlongNormal < 0;
    const impactSpeed = customImpactSpeed !== undefined ? customImpactSpeed : (isClosingIn2D ? Math.abs(velAlongNormal) : 0);

    // Pre-impulse velocity components along normal (norm points from A toward B)
    const vAn0 = a.isImmovable ? 0 : (a.velocity.x * normX + a.velocity.y * normY);
    const vBn0 = b.isImmovable ? 0 : (b.velocity.x * normX + b.velocity.y * normY);
    const vzA0 = (!a.isImmovable && a.hasVerticalVelocity) ? a.verticalVelocity : 0;
    const vzB0 = (!b.isImmovable && b.hasVerticalVelocity) ? b.verticalVelocity : 0;

    // Only apply impulse if closing towards each other in 2D or 3D
    if (!isClosingIn2D && impactSpeed <= 0.05) return;

    // Wake up any sleeping bodies involved in contact
    a.wakeUp();
    b.wakeUp();

    const isMasslessA = !a.hasMass;
    const isMasslessB = !b.hasMass;

    // Contact metadata
    const now = performance.now();
    const midX = (a.position.x + b.position.x) * 0.5;
    const midY = (a.position.y + b.position.y) * 0.5;
    a.lastContactPoint = { x: midX, y: midY };
    b.lastContactPoint = { x: midX, y: midY };
    a.lastContactNormal = { x: -normX, y: -normY };
    b.lastContactNormal = { x: normX, y: normY };
    a.lastCollisionType = collisionType;
    b.lastCollisionType = collisionType;
    a.lastCollisionTime = now;
    b.lastCollisionTime = now;

    // Case 0: Immovable entity collisions (e.g. Remote character proxy on client)
    if (a.isImmovable && b.isImmovable) return;

    // Compute 2D horizontal velocities if closing along 2D normal
    let normalImpulse = 0;
    const mA = a.hasMass ? a.mass : 0;
    const mB = b.hasMass ? b.mass : 0;
    const invMassA = a.isImmovable || !a.hasMass ? 0 : 1 / mA;
    const invMassB = b.isImmovable || !b.hasMass ? 0 : 1 / mB;
    const invMassSum = invMassA + invMassB;

    if (isClosingIn2D) {
      if (b.isImmovable) {
        if (isMasslessA) {
          const closingSpeed = Math.abs(velAlongNormal);
          a.velocity.x -= normX * closingSpeed * (1 + restitution);
          a.velocity.y -= normY * closingSpeed * (1 + restitution);
        } else {
          normalImpulse = -(1 + restitution) * velAlongNormal / invMassA;
          a.velocity.x -= normalImpulse * invMassA * normX;
          a.velocity.y -= normalImpulse * invMassA * normY;
        }
      } else if (a.isImmovable) {
        if (isMasslessB) {
          const closingSpeed = Math.abs(velAlongNormal);
          b.velocity.x += normX * closingSpeed * (1 + restitution);
          b.velocity.y += normY * closingSpeed * (1 + restitution);
        } else {
          normalImpulse = -(1 + restitution) * velAlongNormal / invMassB;
          b.velocity.x += normalImpulse * invMassB * normX;
          b.velocity.y += normalImpulse * invMassB * normY;
        }
      } else if (isMasslessA && isMasslessB) {
        const impulse = -velAlongNormal * 0.5 * (1 + restitution);
        a.velocity.x -= impulse * normX;
        a.velocity.y -= impulse * normY;
        b.velocity.x += impulse * normX;
        b.velocity.y += impulse * normY;
      } else if (!isMasslessA && isMasslessB) {
        const closingSpeed = Math.abs(velAlongNormal);
        b.velocity.x += normX * closingSpeed * (1 + restitution);
        b.velocity.y += normY * closingSpeed * (1 + restitution);
      } else if (isMasslessA && !isMasslessB) {
        const closingSpeed = Math.abs(velAlongNormal);
        a.velocity.x -= normX * closingSpeed * (1 + restitution);
        a.velocity.y -= normY * closingSpeed * (1 + restitution);
      } else {
        // Both objects are Massive (Standard conservation of momentum impulse)
        normalImpulse = -(1 + restitution) * velAlongNormal / invMassSum;
        a.velocity.x -= normalImpulse * invMassA * normX;
        a.velocity.y -= normalImpulse * invMassA * normY;
        b.velocity.x += normalImpulse * invMassB * normX;
        b.velocity.y += normalImpulse * invMassB * normY;

        // Tangential relative velocity (perpendicular to normal)
        const nowContact = performance.now();
        a.lastCollisionTime = nowContact;
        b.lastCollisionTime = nowContact;
        const isCharCharContact = a.isCharacter && b.isCharacter;
        const tangX = -normY;
        const tangY = normX;
        const relVx = b.velocity.x - a.velocity.x;
        const relVy = b.velocity.y - a.velocity.y;
        const relVt = relVx * tangX + relVy * tangY;

        if (!isCharCharContact && Math.abs(relVt) > 0.001) {
          const muObj = 0.35 * Math.sqrt(a.dynamicGroundFrictionMod * b.dynamicGroundFrictionMod);
          const beta = 0.4; // Sphere rotational inertia factor
          const stickImpulse = Math.abs(relVt) / (invMassSum * (1 + 1 / beta));
          const maxFricImpulse = muObj * Math.abs(normalImpulse);
          const fricImpulse = Math.min(stickImpulse, maxFricImpulse) * Math.sign(relVt);

          a.velocity.x += fricImpulse * invMassA * tangX;
          a.velocity.y += fricImpulse * invMassA * tangY;
          b.velocity.x -= fricImpulse * invMassB * tangX;
          b.velocity.y -= fricImpulse * invMassB * tangY;

          // Rotational coupling if roll module is present
          if (a.rollModule && a.rollModule.enabled && a.colliderRadius > 0) {
            const spinImpulse = fricImpulse / (beta * a.mass * a.colliderRadius);
            a.rollModule.angularVelocity.z += spinImpulse;
            a.rollModule.angularVelocity.z = Math.max(-30, Math.min(30, a.rollModule.angularVelocity.z));
          }

          if (b.rollModule && b.rollModule.enabled && b.colliderRadius > 0) {
            const spinImpulseB = fricImpulse / (beta * b.mass * b.colliderRadius);
            b.rollModule.angularVelocity.z -= spinImpulseB;
            b.rollModule.angularVelocity.z = Math.max(-30, Math.min(30, b.rollModule.angularVelocity.z));
          }
        }
      }
    }

    // Physical Impact Shock Calculation:
    // Change in velocity along normal for each body:
    // deltaVa = effectiveImpactSpeed * invMassA / invMassSum
    // Deceleration shock based on Plastic Energy Dissipation:
    // Injury is caused by plasticity (permanent deformation / tissue trauma), whereas bounce implies elasticity.
    // The bouncier an entity is (higher restitution e), the less plastic damage it sustains: absFrac = (1 - e^2).
    const relSpeed = impactSpeed;
    // Character-on-character collisions are solved inelastically (restitution = 0), so bounciness
    // must NOT cushion character-vs-character shock (fixes high-bounce Speed Balls dealing 0 to each other).
    const isCharCharShock = a.isCharacter && b.isCharacter;
    const bModA = isCharCharShock ? 0 : (a.hasBounce && a.bounceMod !== null ? a.bounceMod : (a.isCharacter ? 0.2 : 0));
    const bModB = isCharCharShock ? 0 : (b.hasBounce && b.bounceMod !== null ? b.bounceMod : (b.isCharacter ? 0.2 : 0));
    const absFracA = Math.max(0, 1.0 - Math.min(1.0, bModA * bModA));
    const absFracB = Math.max(0, 1.0 - Math.min(1.0, bModB * bModB));

    // Compute effective deltaV for A and B based on 3D relative speed and mass ratios.
    // For characters whose mass is dynamically scaled down (e.g. EnergyGrowthModule at small size),
    // use at least their unscaled baseMass for shock partitioning so they don't suffer a double
    // lethality penalty (higher deltaV from tiny mass AND lower maxHp from tiny mass).
    let deltaVa = relSpeed * 0.5;
    let deltaVb = relSpeed * 0.5;
    if (a.isImmovable && !b.isImmovable) {
      deltaVa = 0;
      deltaVb = relSpeed;
    } else if (!a.isImmovable && b.isImmovable) {
      deltaVa = relSpeed;
      deltaVb = 0;
    } else if (!isMasslessA && !isMasslessB && invMassSum > 0.0001) {
      const shockMassA = a.isCharacter ? Math.max(mA, (a as any).baseMass ?? mA) : mA;
      const shockMassB = b.isCharacter ? Math.max(mB, (b as any).baseMass ?? mB) : mB;
      const shockInvA = shockMassA > 0 ? 1 / shockMassA : invMassA;
      const shockInvB = shockMassB > 0 ? 1 / shockMassB : invMassB;
      const shockInvSum = shockInvA + shockInvB;
      deltaVa = shockInvSum > 0.0001 ? relSpeed * (shockInvA / shockInvSum) : relSpeed * 0.5;
      deltaVb = shockInvSum > 0.0001 ? relSpeed * (shockInvB / shockInvSum) : relSpeed * 0.5;
    } else if (isMasslessA && !isMasslessB) {
      deltaVa = relSpeed;
      deltaVb = 0;
    } else if (!isMasslessA && isMasslessB) {
      deltaVa = 0;
      deltaVb = relSpeed;
    }

    // Material Hardness & Cushioning:
    // Soft food/consumables (e.g. apples) deform mushily and do not deliver blunt fracture trauma like stones/rocks.
    const hardnessA = a.consumableModule?.tag === "food" ? 0.20 : 1.0;
    const hardnessB = b.consumableModule?.tag === "food" ? 0.20 : 1.0;

    // Pre-impulse global velocity components along contact normal (positive = moving toward the other entity)
    const vSelfNormA = vAn0;
    const vOtherNormA = -vBn0;
    const vSelfNormB = -vBn0;
    const vOtherNormB = vAn0;

    // Vertical closing components (positive = moving toward the other entity vertically)
    const relVz0 = vzB0 - vzA0;
    let isClosingVert = false;
    let vSelfZA = 0;
    let vOtherZA = 0;
    let vSelfZB = 0;
    let vOtherZB = 0;
    if (b.position.z >= a.position.z && relVz0 < -0.05) {
      // B descending onto A (normal points +Z from A to B)
      isClosingVert = true;
      vSelfZA = vzA0;
      vOtherZA = -vzB0;
      vSelfZB = -vzB0;
      vOtherZB = vzA0;
    } else if (a.position.z >= b.position.z && relVz0 > 0.05) {
      // A descending onto B (normal points -Z from A to B)
      isClosingVert = true;
      vSelfZA = -vzA0;
      vOtherZA = vzB0;
      vSelfZB = vzB0;
      vOtherZB = -vzA0;
    }

    // Context detection:
    // Active threats are:
    // 1. Bodies in flight (thrown/vomited airborne projectiles) or under knockback (punched/hurled bodies)
    // 2. Recently thrown/vomited non-character projectiles still rolling/sliding fast (>= 4.0 u/s own ground speed)
    //    so fast rolling rocks/barf balls still deal impact damage, while gently rolling props (< 4.0 u/s) do not.
    const ROLLING_PROJECTILE_THREAT_MIN_SPEED = 4.0;
    const ownSpeedA = a.isImmovable ? 0 : Math.hypot(a.velocity.x, a.velocity.y);
    const ownSpeedB = b.isImmovable ? 0 : Math.hypot(b.velocity.x, b.velocity.y);
    const isRollingProjectileA = Boolean(
      !a.isCharacter &&
      a.originalThrower &&
      !a.isInFlight &&
      ownSpeedA >= ROLLING_PROJECTILE_THREAT_MIN_SPEED
    );
    const isRollingProjectileB = Boolean(
      !b.isCharacter &&
      b.originalThrower &&
      !b.isInFlight &&
      ownSpeedB >= ROLLING_PROJECTILE_THREAT_MIN_SPEED
    );
    const isThreatA = Boolean((a.isUnderKnockback || a.isInFlight || isRollingProjectileA) && relSpeed > 2.5);
    const isThreatB = Boolean((b.isUnderKnockback || b.isInFlight || isRollingProjectileB) && relSpeed > 2.5);

    const selfWeightA = a.damageSolverModule
      ? Math.max(0, Math.min(1.0, a.damageSolverModule.getSelfImpactWeight(a.properties)))
      : 0.0;
    const selfWeightB = b.damageSolverModule
      ? Math.max(0, Math.min(1.0, b.damageSolverModule.getSelfImpactWeight(b.properties)))
      : 0.0;

    const threatRatioA = CollisionResolver.calculateEffectiveImpactRatio(
      vSelfNormA,
      vOtherNormA,
      vSelfZA,
      vOtherZA,
      isClosingVert,
      selfWeightA,
      isThreatA,
      isThreatB,
      b.isCharacter
    );
    const threatRatioB = CollisionResolver.calculateEffectiveImpactRatio(
      vSelfNormB,
      vOtherNormB,
      vSelfZB,
      vOtherZB,
      isClosingVert,
      selfWeightB,
      isThreatB,
      isThreatA,
      a.isCharacter
    );

    const effectiveDeltaVa = deltaVa * threatRatioA;
    const effectiveDeltaVb = deltaVb * threatRatioB;

    const shockA = Math.abs(effectiveDeltaVa) * 60 * absFracA * hardnessB;
    const shockB = Math.abs(effectiveDeltaVb) * 60 * absFracB * hardnessA;

    if (vOtherNormA > 0.5 || isThreatB || shockA > 10) {
      const ownerB = resolveEntityOwnerId(b, getCanonicalEntityId(a), new Set(), now);
      if (ownerB) {
        recordHostileImpulse(a, ownerB, now);
      }
    }
    if (vOtherNormB > 0.5 || isThreatA || shockB > 10) {
      const ownerA = resolveEntityOwnerId(a, getCanonicalEntityId(b), new Set(), now);
      if (ownerA) {
        recordHostileImpulse(b, ownerA, now);
      }
    }

    if (shockA > 0.01) {
      a.dispatchImpact({
        absorbedShock: shockA,
        impactSpeed: relSpeed * threatRatioA,
        otherEntity: b,
        normalX: -normX,
        normalY: -normY,
      });
      // Knockback window is applied when struck by an active threat or high-impact character collision
      if ((isThreatB || b.isCharacter) && (b.isInFlight || isRollingProjectileB || shockA > 150)) {
        a.applyKnockbackWindow(isThreatB ? 600 : 350);
      }
    }

    if (shockB > 0.01) {
      b.dispatchImpact({
        absorbedShock: shockB,
        impactSpeed: relSpeed * threatRatioB,
        otherEntity: a,
        normalX: normX,
        normalY: normY,
      });
      // Knockback window is applied when struck by an active threat or high-impact character collision
      if ((isThreatA || a.isCharacter) && (a.isInFlight || isRollingProjectileA || shockB > 150)) {
        b.applyKnockbackWindow(isThreatA ? 600 : 350);
      }
    }
  }

  /**
   * Fallback naive iterative separation solver (Legacy baseline comparison).
   */
  private static resolveNaiveIterative(
    entities: GameObject[],
    arena: Arena,
    draggedEntity: GameObject | null
  ): void {
    const iterations = 3;
    const count = entities.length;

    for (let iter = 0; iter < iterations; iter++) {
      for (let i = 0; i < count; i++) {
        for (let j = i + 1; j < count; j++) {
          const a = entities[i];
          const b = entities[j];
          if (a.isHeld || b.isHeld || (a as any).isDying || (b as any).isDying || a === draggedEntity || b === draggedEntity) continue;
          if (!a.hasCollider || !b.hasCollider) continue;
          if (this.shouldSkipTelekineticPair(a, b, arena)) continue;

          const layerA = GameObject.getEntityLayer(a, arena.wallHeight);
          const layerB = GameObject.getEntityLayer(b, arena.wallHeight);
          if (layerA !== layerB) continue;

          const dx = b.position.x - a.position.x;
          const dy = b.position.y - a.position.y;
          const dist2DSq = dx * dx + dy * dy;
          const minDist = a.colliderRadius + b.colliderRadius;

          if (dist2DSq < minDist * minDist) {
            const dist = Math.sqrt(dist2DSq);
            const overlap = minDist - dist;
            let normX: number;
            let normY: number;
            if (dist > 0.0001) {
              normX = dx / dist;
              normY = dy / dist;
            } else {
              normX = 1;
              normY = 0;
            }

            const relVx = (b.isImmovable ? 0 : b.velocity.x) - (a.isImmovable ? 0 : a.velocity.x);
            const relVy = (b.isImmovable ? 0 : b.velocity.y) - (a.isImmovable ? 0 : a.velocity.y);
            const velAlongNormal = relVx * normX + relVy * normY;

            const nowNaive = performance.now();
            a.lastCollisionType = "naive";
            b.lastCollisionType = "naive";
            a.lastCollisionTime = nowNaive;
            b.lastCollisionTime = nowNaive;
            const midX = (a.position.x + b.position.x) * 0.5;
            const midY = (a.position.y + b.position.y) * 0.5;
            a.lastContactPoint = { x: midX, y: midY };
            b.lastContactPoint = { x: midX, y: midY };
            a.lastContactNormal = { x: -normX, y: -normY };
            b.lastContactNormal = { x: normX, y: normY };

            if (a.isImmovable && b.isImmovable) continue;

            if (b.isImmovable) {
              a.position.x -= normX * overlap;
              a.position.y -= normY * overlap;
              if (velAlongNormal < 0) {
                const bounceA = a.hasBounce && a.bounceMod !== null ? a.bounceMod : 0;
                const restitution = bounceA;
                const closingSpeed = Math.abs(velAlongNormal);
                a.velocity.x -= normX * closingSpeed * (1 + restitution);
                a.velocity.y -= normY * closingSpeed * (1 + restitution);
              }
              continue;
            }

            if (a.isImmovable) {
              b.position.x += normX * overlap;
              b.position.y += normY * overlap;
              if (velAlongNormal < 0) {
                const bounceB = b.hasBounce && b.bounceMod !== null ? b.bounceMod : 0;
                const restitution = bounceB;
                const closingSpeed = Math.abs(velAlongNormal);
                b.velocity.x += normX * closingSpeed * (1 + restitution);
                b.velocity.y += normY * closingSpeed * (1 + restitution);
              }
              continue;
            }

            const isMasslessA = !a.hasMass;
            const isMasslessB = !b.hasMass;

            if (isMasslessA && isMasslessB) {
              a.position.x -= normX * overlap * 0.5;
              a.position.y -= normY * overlap * 0.5;
              b.position.x += normX * overlap * 0.5;
              b.position.y += normY * overlap * 0.5;
              if (velAlongNormal < 0) {
                const impulse = -velAlongNormal * 0.5;
                a.velocity.x -= impulse * normX;
                a.velocity.y -= impulse * normY;
                b.velocity.x += impulse * normX;
                b.velocity.y += impulse * normY;
              }
              continue;
            }

            if (!isMasslessA && isMasslessB) {
              b.position.x += normX * overlap;
              b.position.y += normY * overlap;
              if (velAlongNormal < 0) {
                const closingSpeed = Math.abs(velAlongNormal);
                b.velocity.x += normX * closingSpeed;
                b.velocity.y += normY * closingSpeed;
              }
              continue;
            }

            if (isMasslessA && !isMasslessB) {
              a.position.x -= normX * overlap;
              a.position.y -= normY * overlap;
              if (velAlongNormal < 0) {
                const closingSpeed = Math.abs(velAlongNormal);
                a.velocity.x -= normX * closingSpeed;
                a.velocity.y -= normY * closingSpeed;
              }
              continue;
            }

            // Both massive
            const mA = a.mass;
            const mB = b.mass;
            const totalM = mA + mB;
            const ratioA = mB / totalM;
            const ratioB = mA / totalM;

            a.position.x -= normX * overlap * ratioA;
            a.position.y -= normY * overlap * ratioA;
            b.position.x += normX * overlap * ratioB;
            b.position.y += normY * overlap * ratioB;

            if (velAlongNormal < 0) {
              const bounceA = a.hasBounce && a.bounceMod !== null ? a.bounceMod : 0;
              const bounceB = b.hasBounce && b.bounceMod !== null ? b.bounceMod : 0;
              const restitution = Math.max(bounceA, bounceB);
              const impulse = -(1 + restitution) * velAlongNormal / (1 / mA + 1 / mB);
              a.velocity.x -= (impulse / mA) * normX;
              a.velocity.y -= (impulse / mA) * normY;
              b.velocity.x += (impulse / mB) * normX;
              b.velocity.y += (impulse / mB) * normY;
            }
          }
        }
      }
    }
  }
}
