import type { Character } from "../Character.js";
import type { Arena } from "../../engine/Arena.js";
import { GameObject } from "../../engine/GameObject.js";
import type { BulletManager } from "../../engine/bullet/BulletManager.js";
import { TelepunchModule, type ActiveTelepunchWave } from "../TelepunchModule.js";
import { getCanonicalEntityId, recordHostileImpulse } from "../../engine/KillAttribution.js";

/**
 * Isolated 1-to-1 capability slice for Telepunch (Psychokinetic Radiating Wave).
 * Fires waves originating in front of the caster, advances them outward over time,
 * resolves 3-layer vertical hits (below, current, above) + bullet deflections, and emits telemetry callbacks.
 */
export class TelepunchCapability {
  public static execute(
    char: Character,
    aimDir: { x: number; y: number } | undefined,
    arena: Arena,
    now: number = performance.now(),
    options?: { bypassCooldown?: boolean; isVisualOnly?: boolean }
  ): ActiveTelepunchWave | null {
    const mod = char.telepunchModule;
    if (!mod || !mod.enabled) return null;
    if (!options?.isVisualOnly && mod.isBlockedByHeldItem(char)) return null;

    const dx = aimDir ? aimDir.x : Math.cos(char.facingAngle ?? 0);
    const dy = aimDir ? aimDir.y : Math.sin(char.facingAngle ?? 0);
    const wave = mod.fire(char, dx, dy, arena, now, {
      bypassCooldown: options?.bypassCooldown,
      isVisualOnly: options?.isVisualOnly,
    });
    if (wave && !options?.isVisualOnly) {
      char.onTelepunchExecuted?.(wave);
    }
    return wave;
  }

  public static actuate(
    char: Character,
    dt: number,
    entities: GameObject[],
    arena: Arena,
    bulletManager: BulletManager | null = null,
    now: number = performance.now()
  ): void {
    const mod = char.telepunchModule;
    if (!mod) return;

    if (char.isTelepunchRequested) {
      char.isTelepunchRequested = false;
      if (mod.enabled && !mod.isBlockedByHeldItem(char)) {
        const dir = char.telepunchAimDir ?? {
          x: Math.cos(char.facingAngle ?? 0),
          y: Math.sin(char.facingAngle ?? 0),
        };
        this.execute(char, dir, arena, now);
      }
    }

    if (mod.activeWaves.length === 0) return;

    const attackerId = getCanonicalEntityId(char) || char.id || "";
    const remaining: ActiveTelepunchWave[] = [];

    const stepDt = Math.max(0, Math.min(0.1, dt));

    for (const wave of mod.activeWaves) {
      wave.ageSec += stepDt;
      if (wave.ageSec >= wave.totalDurationSec) {
        continue;
      }

      const motion = TelepunchModule.evaluateWaveMotion(wave.ageSec, wave.maxTravelDist, wave.waveSpeed);
      wave.currentDist = motion.physicsDist;

      if (!wave.isVisualOnly && wave.ageSec <= wave.activeDurationSec + stepDt * 1.5) {
        // 1. Discrete 3-Layer Cylindrical Entity Sweep (minLayer .. maxLayer)
        for (const entity of entities) {
          if (!entity || entity === char) continue;
          if (entity.isImmovable || (entity as any).isDead || (entity as any).isDying) continue;
          if (char.heldObject === entity) continue;

          const eid = entity.id || (entity as any).playerId || "";
          if (!eid || wave.hitEntityIds.has(eid)) continue;

          const targetLayer = GameObject.getEntityLayer(entity, wave.layerHeight);
          if (targetLayer < wave.minLayer || targetLayer > wave.maxLayer) continue;

          const dx = entity.position.x - wave.originX;
          const dy = entity.position.y - wave.originY;
          const dist = Math.hypot(dx, dy);
          const r = entity.colliderRadius > 0 ? entity.colliderRadius : 0.35;

          if (dist - r > wave.currentDist) continue;
          const forwardDot = dx * wave.dirX + dy * wave.dirY;
          if (dist > r + 0.05) {
            if (forwardDot < -r) continue;
            if (wave.arcHalfRad < Math.PI - 0.01) {
              const cosAng = Math.max(-1, Math.min(1, forwardDot / dist));
              const ang = Math.acos(cosAng);
              const angularAllowance = Math.asin(Math.min(1, r / Math.max(dist, 0.25)));
              if (ang > wave.arcHalfRad + angularAllowance) continue;
            }
          }

          // Arena wall occlusion: only block same-layer ground hits separated by a wall taller than both entities
          if (wave.originLayer === 1 && targetLayer === 1 && arena && arena.walls.length > 0 && dist > 0.1) {
            const topClearZ = Math.max(wave.originZ, entity.position.z) + 0.05;
            let blockedByTallWall = false;
            const samples = 4;
            for (let s = 1; s <= samples; s++) {
              const frac = s / (samples + 1);
              const sx = wave.originX + dx * frac;
              const sy = wave.originY + dy * frac;
              for (const wall of arena.walls) {
                if (wall.wallHeight > topClearZ && arena.testWallOverlap(sx, sy, 0.05, wall)) {
                  blockedByTallWall = true;
                  break;
                }
              }
              if (blockedByTallWall) break;
            }
            if (blockedByTallWall) continue;
          }

          wave.hitEntityIds.add(eid);

          // Outward unit vector = normalized blend of wave.dir + forward radial vector (never pull backward at focal zone)
          let pX = wave.dirX;
          let pY = wave.dirY;
          const forwardDotFromOrigin = dx * wave.dirX + dy * wave.dirY;
          if (forwardDotFromOrigin > 0.05 && dist > 0.05) {
            const bx = 0.45 * wave.dirX + 0.55 * (dx / dist);
            const by = 0.45 * wave.dirY + 0.55 * (dy / dist);
            const bMag = Math.hypot(bx, by);
            if (bMag > 0.001) {
              pX = bx / bMag;
              pY = by / bMag;
            }
          } else {
            const cDx = entity.position.x - wave.casterX;
            const cDy = entity.position.y - wave.casterY;
            const cDist = Math.hypot(cDx, cDy);
            if (cDist > 0.05 && cDx * wave.dirX + cDy * wave.dirY > 0.05) {
              const bx = 0.55 * wave.dirX + 0.45 * (cDx / cDist);
              const by = 0.55 * wave.dirY + 0.45 * (cDy / cDist);
              const bMag = Math.hypot(bx, by);
              if (bMag > 0.001) {
                pX = bx / bMag;
                pY = by / bMag;
              }
            }
          }

          // Break hold/grapple if caster is being restrained by target
          if (char.heldBy === entity || (entity as any).heldObject === char) {
            (entity as Character).unhold?.();
            char.isHeld = false;
            char.heldBy = null;
            char.wakeUp();
            char.applyKnockbackWindow(300);
          }
          if ((entity as any).grappledTarget === char || (char as any).grappledBy === entity) {
            (entity as any).releaseGrapple?.();
            (char as any).releaseGrapple?.();
            char.wakeUp();
            char.applyKnockbackWindow(300);
          }

          // Apply 35% inward reversal reflection + outward wave impulse
          const vx = entity.velocity.x ?? 0;
          const vy = entity.velocity.y ?? 0;
          const inwardSpeed = Math.max(0, -(vx * pX + vy * pY));
          const reflectDeltaV = inwardSpeed * 1.35;
          const targetMass = Math.max(0.25, entity.mass || 1.0);
          const impulse = wave.effectiveForce * 0.06;
          const forceDeltaV = Math.min(14.0, impulse / targetMass);
          const totalDeltaV = forceDeltaV + reflectDeltaV;

          entity.velocity.x = vx + pX * totalDeltaV;
          entity.velocity.y = vy + pY * totalDeltaV;

          if (typeof (entity as any).wakeUp === "function") {
            (entity as any).wakeUp();
          } else {
            entity.isSleeping = false;
          }
          entity.lastCollisionTime = now;
          entity.lastContactNormal = { x: -pX, y: -pY };
          recordHostileImpulse(entity, attackerId, now);

          if ((entity as any).isCharacter && typeof (entity as Character).applyKnockbackWindow === "function") {
            (entity as Character).applyKnockbackWindow(180);
          }

          // Moderate shock damage (authoritative offline / server only)
          const isOnlineClient = Boolean((char as any)._isInOnlineMode) || Boolean((entity as any).isOnlineClient);
          if (!isOnlineClient && wave.damageMultiplier > 0.001) {
            const traumaDv = (impulse / (entity.isCharacter ? 1.2 : Math.min(1.5, targetMass))) * wave.damageMultiplier;
            const shock = traumaDv * 60 * 0.85;
            const dealt = entity.dispatchImpact({
              absorbedShock: shock,
              impactSpeed: traumaDv,
              otherEntity: char,
              normalX: -pX,
              normalY: -pY,
              bypassCooldown: true,
            });
            if (dealt <= 0.001 && entity.healthModule && entity.healthModule.enabled) {
              if (!entity.damageSolverModule || !entity.damageSolverModule.enabled) {
                const fallbackDmg = Math.max(4.0, forceDeltaV * 2.0) * wave.damageMultiplier;
                entity.healthModule.takeDamage(fallbackDmg, entity.properties, {
                  id: "telepunch_shock",
                  name: "🔮",
                  type: "instant",
                  amount: fallbackDmg,
                  color: "#c084fc",
                  isHeal: false,
                  attackerId,
                });
              }
            }
          }

          // Capped subtle recoil onto caster (<= 1.5 u/s) if not anchored by flight/climb
          const casterAnchored = char.isClimbing || Boolean(char.flightModule?.enabled && char.flightModule.isActivelyFlying);
          if (!casterAnchored) {
            const casterMass = Math.max(0.25, char.mass || 1.0);
            const recoilDv = Math.min(1.5, (impulse * 0.25) / casterMass);
            char.velocity.x -= pX * recoilDv;
            char.velocity.y -= pY * recoilDv;
          }
        }

        // 2. 3-Layer Cylindrical Bullet Deflection Sweep
        if (wave.deflectBullets && bulletManager) {
          bulletManager.deflectBulletsInArc(
            char,
            { x: wave.dirX, y: wave.dirY },
            wave.currentDist + 0.25,
            wave.arcAngleDeg,
            {
              originX: wave.originX,
              originY: wave.originY,
              originZ: wave.originZ,
              verticalTolerance: wave.verticalTolerance,
              minLayer: wave.minLayer,
              maxLayer: wave.maxLayer,
              layerHeight: wave.layerHeight,
              alreadyDeflectedIds: wave.deflectedBulletIds,
            }
          );
        }
      }

      remaining.push(wave);
    }

    mod.activeWaves = remaining;
  }
}
