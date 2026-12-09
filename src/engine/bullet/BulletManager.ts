import type { Arena } from "../Arena.js";
import type { GameObject } from "../GameObject.js";
import type { Character } from "../../character/Character.js";
import type { GunModule } from "../GunModule.js";
import type { TrajectoryCalculation, TrajectoryPoint } from "../../character/ThrowModule.js";
import type { ViewSettings } from "../Renderer.js";
import { ElevationRaycaster } from "../physics/ElevationRaycaster.js";
import { getCanonicalEntityId, recordHostileImpulse } from "../KillAttribution.js";

export interface BulletTrailPoint {
  x: number;
  y: number;
  z: number;
  alpha: number;
}

export interface LingeringTrail {
  color: string;
  points: BulletTrailPoint[];
}

export interface Bullet {
  id: string;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  damage: number;
  bulletMass: number;
  bulletSpeed: number;
  color: string;
  shooterId: string;
  shooterGunId?: string;
  lifeTime: number;
  maxLifeTime: number;
  trail: BulletTrailPoint[];
  isVisualOnly?: boolean;
}

/**
 * Swept continuous collision detection between a 3D line segment P0 -> P1 and a vertical cylinder.
 * Incorporates projectile thickness (Minkowski sum: targetRadius + bulletRadius).
 * Correctly accounts for physical layer heights (ground layer vs elevated wall top layer).
 * Returns the earliest time of impact (t in [0, 1]), or null if no intersection.
 */
function sweptCircleHit(
  x0: number, y0: number, z0: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number,
  targetRadius: number,
  bulletRadius: number = 0.14,
  targetHeight: number = 0.8,
  wallHeight: number = 1.0
): number | null {
  const R = targetRadius + bulletRadius;
  const fx = x0 - cx;
  const fy = y0 - cy;

  const a = dx * dx + dy * dy;
  if (a < 1e-9) {
    // Static point
    const dSq = fx * fx + fy * fy;
    if (dSq <= R * R) {
      const zMin = cz;
      const zMax = cz + targetHeight;
      if (z0 >= zMin - 0.25 && z0 <= zMax + 0.35) return 0;
    }
    return null;
  }

  // Check closest point on segment to circle center
  const c1 = -fx * dx - fy * dy;
  const tClosest = Math.max(0, Math.min(1, c1 / a));
  const closeX = x0 + tClosest * dx;
  const closeY = y0 + tClosest * dy;
  const distSq = (closeX - cx) ** 2 + (closeY - cy) ** 2;

  if (distSq > R * R) {
    return null; // Ray segment never comes within R of target
  }

  // Calculate earliest entry time
  let tEnter = 0;
  const cCoeff = fx * fx + fy * fy - R * R;
  if (cCoeff > 0) {
    // Start point is outside circle
    const bCoeff = 2 * (fx * dx + fy * dy);
    const disc = bCoeff * bCoeff - 4 * a * cCoeff;
    if (disc < 0) return null;
    tEnter = (-bCoeff - Math.sqrt(disc)) / (2 * a);
    if (tEnter < 0 || tEnter > 1) {
      tEnter = tClosest;
    }
  }

  // Check vertical overlap at tEnter
  const hitZ = z0 + tEnter * dz;
  const isTargetElevated = cz >= wallHeight - 0.05;
  const isBulletElevated = hitZ >= wallHeight - 0.05;

  // If one is on the high wall roof and the other is down on the ground, ensure they don't phantom-collide
  if (isTargetElevated !== isBulletElevated && Math.abs(hitZ - cz) > targetHeight + 0.3) {
    return null;
  }

  const zMin = Math.max(0, cz);
  const zMax = zMin + targetHeight;
  if (hitZ >= zMin - 0.25 && hitZ <= zMax + 0.35) {
    return Math.max(0, Math.min(1, tEnter));
  }

  return null;
}

/**
 * BulletManager
 * 
 * Manages active ballistic bullets, trajectory calculation, continuous overheat cooling,
 * bullet-to-character / bullet-to-object ray-swept collision, damage deduction,
 * shooter recoil kickback, target knockback momentum, and lingering vapor trails.
 */
const bulletRgbCache = new Map<string, { r: number; g: number; b: number }>();

function parseBulletRgb(colorStr: string): { r: number; g: number; b: number } {
  const cached = bulletRgbCache.get(colorStr);
  if (cached) return cached;

  let res = { r: 251, g: 191, b: 36 };
  if (colorStr.startsWith("#")) {
    let hex = colorStr.slice(1);
    if (hex.length === 3) {
      hex = hex.split("").map((c) => c + c).join("");
    }
    const val = parseInt(hex, 16);
    if (!isNaN(val)) {
      res = { r: (val >> 16) & 255, g: (val >> 8) & 255, b: val & 255 };
    }
  } else if (colorStr.startsWith("rgb")) {
    const match = colorStr.match(/\d+/g);
    if (match && match.length >= 3) {
      res = { r: parseInt(match[0], 10), g: parseInt(match[1], 10), b: parseInt(match[2], 10) };
    }
  }
  bulletRgbCache.set(colorStr, res);
  return res;
}

export class BulletManager {
  private static instance: BulletManager | null = null;

  public static getInstance(): BulletManager {
    if (!BulletManager.instance) {
      BulletManager.instance = new BulletManager();
    }
    return BulletManager.instance;
  }

  public bullets: Bullet[] = [];
  public lingeringTrails: LingeringTrail[] = [];
  private nextBulletId: number = 1;

  public clear(): void {
    this.bullets = [];
    this.lingeringTrails = [];
  }

  public spawnReplicatedBullet(
    ev: import("../../network/RelayClient.js").BulletShotEvent,
    isVisualOnly = true
  ): Bullet {
    const existing = this.bullets.find((b) => b.id === ev.bulletId);
    if (existing) return existing;

    const bullet: Bullet = {
      id: ev.bulletId,
      x: ev.x,
      y: ev.y,
      z: ev.z,
      vx: ev.vx,
      vy: ev.vy,
      vz: ev.vz,
      damage: ev.damage,
      bulletMass: ev.bulletMass,
      bulletSpeed: ev.bulletSpeed,
      color: ev.color || "#f59e0b",
      shooterId: ev.shooterId,
      shooterGunId: ev.shooterGunId,
      lifeTime: 0,
      maxLifeTime: 4.0,
      trail: [{ x: ev.x, y: ev.y, z: ev.z, alpha: 1.0 }],
      isVisualOnly,
    };
    this.bullets.push(bullet);
    return bullet;
  }

  /**
   * Computes a unit launch direction (dirX, dirY, angle) that compensates for emitter 2D velocity
   * inheritance (v_bullet = dir * bulletSpeed + emitVel) so bullets travel straight toward aimPos.
   */
  public static calculateCompensatedAimDirection(
    originX: number,
    originY: number,
    aimX: number,
    aimY: number,
    emitVx: number,
    emitVy: number,
    bulletSpeed: number,
    fallbackAngle = 0
  ): { dirX: number; dirY: number; angle: number } {
    const dx = aimX - originX;
    const dy = aimY - originY;
    const dist = Math.hypot(dx, dy);
    const ux = dist > 0.001 ? dx / dist : Math.cos(fallbackAngle);
    const uy = dist > 0.001 ? dy / dist : Math.sin(fallbackAngle);

    const s = Math.max(0.01, bulletSpeed);
    const vParallel = emitVx * ux + emitVy * uy;
    const vPerpX = emitVx - vParallel * ux;
    const vPerpY = emitVy - vParallel * uy;
    const vPerpSq = vPerpX * vPerpX + vPerpY * vPerpY;

    let dirX: number;
    let dirY: number;
    const maxPerpSq = s * s * 0.98;
    const radialMarginSq = Math.max(0, s * s - vPerpSq);
    if (vPerpSq < maxPerpSq && vParallel + Math.sqrt(radialMarginSq) > 0.05) {
      const forwardMuzzle = Math.sqrt(radialMarginSq);
      dirX = (forwardMuzzle * ux - vPerpX) / s;
      dirY = (forwardMuzzle * uy - vPerpY) / s;
    } else if (vPerpSq > 1e-8) {
      const vPerpMag = Math.sqrt(vPerpSq);
      const sinTheta = 0.92;
      const cosTheta = Math.sqrt(1 - sinTheta * sinTheta);
      dirX = cosTheta * ux - sinTheta * (vPerpX / vPerpMag);
      dirY = cosTheta * uy - sinTheta * (vPerpY / vPerpMag);
    } else {
      dirX = ux;
      dirY = uy;
    }

    const len = Math.hypot(dirX, dirY) || 1;
    dirX /= len;
    dirY /= len;
    return { dirX, dirY, angle: Math.atan2(dirY, dirX) };
  }

  /**
   * Computes a 3D unit launch direction (dirX, dirY, dirZ) and world bullet velocity (vx, vy, vz)
   * that aims onto the shooter's / gun's own elevation plane (dz = 0), compensating for gravity
   * and emitter velocity so bullets reach (targetX, targetY) at launch elevation and only drop
   * afterward (or earlier if the cursor is beyond the gun's maximum ballistic range).
   */
  public static computeSamePlaneBulletLaunch(
    originX: number,
    originY: number,
    targetX: number,
    targetY: number,
    emitVx: number,
    emitVy: number,
    emitVz: number,
    bulletSpeed: number,
    gravity: number,
    fallbackAngle = 0
  ): { dirX: number; dirY: number; dirZ: number; vx: number; vy: number; vz: number; angle: number } {
    const s = Math.max(0.01, bulletSpeed);
    const g = Math.max(0, gravity);
    const rawDx = targetX - originX;
    const rawDy = targetY - originY;
    const rawDist = Math.hypot(rawDx, rawDy);

    if (rawDist < 0.05) {
      const dirX = Math.cos(fallbackAngle);
      const dirY = Math.sin(fallbackAngle);
      return {
        dirX,
        dirY,
        dirZ: 0,
        vx: dirX * s + emitVx,
        vy: dirY * s + emitVy,
        vz: emitVz,
        angle: fallbackAngle,
      };
    }

    const dtFixed = 1 / 60;
    const evalMuzzleVel = (t: number, dx: number, dy: number) => {
      const mvx = dx / t - emitVx;
      const mvy = dy / t - emitVy;
      const mvz = 0.5 * g * (t + dtFixed) - emitVz;
      const mag = Math.hypot(mvx, mvy, mvz);
      return { mvx, mvy, mvz, mag };
    };

    const solveForHorizontal = (dx: number, dy: number) => {
      const dist = Math.hypot(dx, dy);
      if (dist < 0.01) return null;

      if (g <= 0.01) {
        const mvx = (dx / dist) * s - emitVx;
        const mvy = (dy / dist) * s - emitVy;
        const mvz = -emitVz;
        return { mvx, mvy, mvz };
      }

      const candidates: number[] = [];
      const tMinScan = Math.max(0.005, dist / (s * 4 + Math.hypot(emitVx, emitVy, emitVz) + 1));
      const tMaxScan = Math.max(1.2, (2 * s + Math.abs(emitVz)) / g + 0.5);
      let tPow = tMinScan;
      while (tPow < tMaxScan) {
        candidates.push(tPow);
        tPow *= 1.18;
      }
      candidates.push(tMaxScan);

      const aCoeff = 0.25 * g * g;
      const bCoeff = -(s * s);
      const cCoeff = dist * dist;
      const disc = bCoeff * bCoeff - 4 * aCoeff * cCoeff;
      if (disc >= 0) {
        const sqrtDisc = Math.sqrt(disc);
        const uLow = (-bCoeff - sqrtDisc) / (2 * aCoeff);
        const uMid = -bCoeff / (2 * aCoeff);
        if (uLow > 0) candidates.push(Math.sqrt(uLow));
        if (uMid > 0) candidates.push(Math.sqrt(uMid));
      } else {
        candidates.push(Math.sqrt(-bCoeff / (2 * aCoeff)));
      }
      candidates.sort((a, b) => a - b);

      let prevT = candidates[0];
      const prevEval = evalMuzzleVel(prevT, dx, dy);
      if (prevEval.mag <= s) {
        return { mvx: prevEval.mvx, mvy: prevEval.mvy, mvz: prevEval.mvz };
      }

      for (let i = 1; i < candidates.length; i++) {
        const curT = candidates[i];
        if (curT - prevT < 1e-6) continue;
        const curEval = evalMuzzleVel(curT, dx, dy);
        if (curEval.mag <= s) {
          let lo = prevT;
          let hi = curT;
          let bestEval = curEval;
          for (let iter = 0; iter < 18; iter++) {
            const mid = 0.5 * (lo + hi);
            const midEval = evalMuzzleVel(mid, dx, dy);
            if (midEval.mag <= s) {
              hi = mid;
              bestEval = midEval;
            } else {
              lo = mid;
            }
          }
          return { mvx: bestEval.mvx, mvy: bestEval.mvy, mvz: bestEval.mvz };
        }
        prevT = curT;
      }
      return null;
    };

    let solved = solveForHorizontal(rawDx, rawDy);

    // Beyond max flat range (gun lacks power to reach cursor at same elevation):
    // fire along max-range arc toward the cursor so gravity drops it naturally past max reach.
    if (!solved && g > 0.01) {
      const maxReach = (s * s) / g;
      if (maxReach > 0.2) {
        const capDist = Math.min(rawDist, maxReach);
        for (const factor of [0.97, 0.92, 0.85, 0.72, 0.55]) {
          const clampedDx = (rawDx / rawDist) * capDist * factor;
          const clampedDy = (rawDy / rawDist) * capDist * factor;
          solved = solveForHorizontal(clampedDx, clampedDy);
          if (solved) break;
        }
      }
      if (!solved) {
        const tPeak = Math.min(2.5, Math.sqrt((2 * rawDist) / g));
        const peakEval = evalMuzzleVel(tPeak, rawDx, rawDy);
        if (peakEval.mag > 1e-6) {
          solved = { mvx: peakEval.mvx, mvy: peakEval.mvy, mvz: peakEval.mvz };
        }
      }
    }

    let dirX: number;
    let dirY: number;
    let dirZ: number;
    if (solved && Math.hypot(solved.mvx, solved.mvy, solved.mvz) > 1e-6) {
      const len = Math.hypot(solved.mvx, solved.mvy, solved.mvz);
      dirX = solved.mvx / len;
      dirY = solved.mvy / len;
      dirZ = solved.mvz / len;
    } else {
      dirX = rawDx / rawDist;
      dirY = rawDy / rawDist;
      dirZ = 0;
    }

    const vx = dirX * s + emitVx;
    const vy = dirY * s + emitVy;
    const vz = dirZ * s + emitVz;
    const horizLen = Math.hypot(dirX, dirY);
    const angle = horizLen > 1e-4 ? Math.atan2(dirY, dirX) : Math.atan2(rawDy, rawDx);
    return { dirX, dirY, dirZ, vx, vy, vz, angle };
  }

  /**
   * Fires a bullet from a character wielding a gun towards aimPos, OR from a remotely
   * held telekinetic gunEntity directly at aimPos (applying recoil to the floating gun).
   */
  public fireBullet(
    char: Character,
    gun: GunModule,
    aimPos: { x: number; y: number },
    arena: Arena,
    gunEntity?: GameObject,
    overrideShot?: { bulletId?: string; x?: number; y?: number; z?: number; vx?: number; vy?: number; vz?: number }
  ): Bullet | null {
    if (!gun.canFire()) return null;

    gun.recordShot();

    const isRemoteGun = Boolean(gunEntity && gunEntity !== char.heldObject);
    const launchPos = isRemoteGun && gunEntity
      ? { x: gunEntity.position.x, y: gunEntity.position.y, z: Math.max(gunEntity.position.z + 0.12, 0.35) }
      : char.calculateHeldObjectPosition(arena);
    if (!isRemoteGun) {
      launchPos.z = Math.max(char.position.z + 0.45, launchPos.z);
    }
    const speed = gunEntity ? gun.getBulletSpeed(gunEntity.properties) : gun.bulletSpeed;

    // Incorporate shooter / floating gun velocity into bullet launch momentum
    const emitter = isRemoteGun && gunEntity ? gunEntity : char;
    const emitVx = emitter.velocity ? emitter.velocity.x : 0;
    const emitVy = emitter.velocity ? emitter.velocity.y : 0;
    const emitVz = emitter.verticalVelocity || 0;

    // Project cursor onto the shooter's / gun's elevation plane
    const hoverScale = arena.visualAltitudeScale ?? 0.5;
    const emitterZ = emitter.position.z ?? 0;
    const planeTargetX = aimPos.x;
    const planeTargetY = aimPos.y + emitterZ * hoverScale;

    let aimOriginX = launchPos.x;
    let aimOriginY = launchPos.y;
    if (!isRemoteGun) {
      const aimDistFromChar = Math.hypot(planeTargetX - char.position.x, planeTargetY - char.position.y);
      const muzzleDistFromChar = Math.hypot(launchPos.x - char.position.x, launchPos.y - char.position.y);
      if (aimDistFromChar < muzzleDistFromChar + 0.25) {
        aimOriginX = char.position.x;
        aimOriginY = char.position.y;
      }
    }

    const { dirX, dirY, dirZ, vx, vy, vz, angle } = BulletManager.computeSamePlaneBulletLaunch(
      aimOriginX,
      aimOriginY,
      planeTargetX,
      planeTargetY,
      emitVx,
      emitVy,
      emitVz,
      speed,
      arena.gravity || 30,
      char.facingAngle
    );

    if (isRemoteGun && gunEntity) {
      (gunEntity as any).facingAngle = angle;
    }

    // Apply recoil kickback impulse on shooter (or on the floating gun entity): I = m_bullet * v
    const bulletMass = gun.bulletMass;
    const recoilImpulse = bulletMass * speed;
    const recoilMass = emitter.hasMass && emitter.mass > 0 ? emitter.mass : 1.0;

    emitter.velocity.x -= (dirX * recoilImpulse) / recoilMass;
    emitter.velocity.y -= (dirY * recoilImpulse) / recoilMass;
    if (emitter.hasVerticalVelocity && ((emitter.position.z ?? 0) > (emitter.supportingSurfaceHeight ?? 0) + 0.02 || dirZ < 0)) {
      emitter.verticalVelocity = (emitter.verticalVelocity || 0) - (dirZ * recoilImpulse) / recoilMass;
    }

    const bx = overrideShot?.x ?? launchPos.x;
    const by = overrideShot?.y ?? launchPos.y;
    const bz = overrideShot?.z ?? launchPos.z;
    const bvx = overrideShot?.vx ?? vx;
    const bvy = overrideShot?.vy ?? vy;
    const bvz = overrideShot?.vz ?? vz;

    const bullet: Bullet = {
      id: overrideShot?.bulletId || `bullet-${this.nextBulletId++}-${performance.now().toFixed(0)}`,
      x: bx,
      y: by,
      z: bz,
      vx: bvx,
      vy: bvy,
      vz: bvz,
      damage: gun.damagePerBullet,
      bulletMass,
      bulletSpeed: Math.hypot(bvx, bvy) || speed,
      color: gun.bulletColor || "#f59e0b",
      shooterId: (char as any).serverCharId || char.playerId || char.id,
      shooterGunId: gunEntity?.id,
      lifeTime: 0,
      maxLifeTime: 4.0,
      trail: [
        { x: bx, y: by, z: bz, alpha: 1.0 },
      ],
    };

    this.bullets.push(bullet);
    return bullet;
  }

  /**
   * Calculates the ballistic trajectory preview arc for an aiming character wielding a gun.
   * Matches the high-speed physics arc followed by actual fired bullets.
   */
  public calculateBulletTrajectory(
    char: Character,
    gun: GunModule,
    aimPos: { x: number; y: number },
    arena: Arena,
    gunEntity?: GameObject
  ): TrajectoryCalculation {
    const isRemoteGun = Boolean(gunEntity && gunEntity !== char.heldObject);
    const emitter = isRemoteGun && gunEntity ? gunEntity : char;
    const emitVx = emitter.velocity ? emitter.velocity.x : 0;
    const emitVy = emitter.velocity ? emitter.velocity.y : 0;
    const emitVz = emitter.verticalVelocity || 0;
    const speedSource = gunEntity ?? char.heldObject;
    const speed = speedSource ? gun.getBulletSpeed(speedSource.properties) : gun.bulletSpeed;

    const hoverScale = arena.visualAltitudeScale ?? 0.5;
    const planeTargetX = aimPos.x;
    const planeTargetY = aimPos.y + (emitter.position.z ?? 0) * hoverScale;

    let launchPos: { x: number; y: number; z: number };
    let hypAngle = char.facingAngle ?? 0;
    if (isRemoteGun && gunEntity) {
      launchPos = {
        x: gunEntity.position.x,
        y: gunEntity.position.y,
        z: Math.max(gunEntity.position.z + 0.12, 0.35),
      };
    } else {
      const aimDxChar = planeTargetX - char.position.x;
      const aimDyChar = planeTargetY - char.position.y;
      if (Math.hypot(aimDxChar, aimDyChar) > 0.05) {
        hypAngle = BulletManager.calculateCompensatedAimDirection(
          char.position.x,
          char.position.y,
          planeTargetX,
          planeTargetY,
          emitVx,
          emitVy,
          speed,
          char.facingAngle ?? 0
        ).angle;
      }
      const savedFacing = char.facingAngle;
      try {
        char.facingAngle = hypAngle;
        launchPos = char.calculateHeldObjectPosition(arena);
      } finally {
        char.facingAngle = savedFacing;
      }
      launchPos.z = Math.max(char.position.z + 0.45, launchPos.z);
    }

    const aimDistFromEmitter = Math.hypot(planeTargetX - emitter.position.x, planeTargetY - emitter.position.y);
    const muzzleDistFromEmitter = Math.hypot(launchPos.x - emitter.position.x, launchPos.y - emitter.position.y);
    const useEmitterOrigin = !isRemoteGun && aimDistFromEmitter < muzzleDistFromEmitter + 0.25;
    const aimOriginX = useEmitterOrigin ? emitter.position.x : launchPos.x;
    const aimOriginY = useEmitterOrigin ? emitter.position.y : launchPos.y;

    const { vx, vy, vz } = BulletManager.computeSamePlaneBulletLaunch(
      aimOriginX,
      aimOriginY,
      planeTargetX,
      planeTargetY,
      emitVx,
      emitVy,
      emitVz,
      speed,
      arena.gravity || 30,
      hypAngle
    );

    const g = arena.gravity || 30;
    const dt = 1 / 60;
    const maxSteps = 240;

    const points: TrajectoryPoint[] = [];
    let curX = launchPos.x;
    let curY = launchPos.y;
    let curZ = launchPos.z;
    let curVz = vz;
    let isBlocked = false;
    let landPoint = { x: curX, y: curY, z: curZ };

    points.push({
      x: curX,
      y: curY,
      z: curZ,
      t: 0,
      couldClearWall: curZ >= arena.wallHeight,
      isOverWall: arena.hasWall(Math.floor(curX), Math.floor(curY)),
      collidesWall: false,
    });

    for (let i = 1; i <= maxSteps; i++) {
      const prevX = curX;
      const prevY = curY;
      const prevZ = curZ;
      const t = i * dt;
      curX += vx * dt;
      curY += vy * dt;
      curVz -= g * dt;
      curZ += curVz * dt;

      const stepDx = curX - prevX;
      const stepDy = curY - prevY;
      const stepDz = curZ - prevZ;

      // Early exit if bullet trajectory already departed outer arena bounds
      if (curX < -3 || curX > arena.width + 3 || curY < -3 || curY > arena.height + 3) {
        break;
      }

      // Conservative AABB pre-filter before calling ray-wall intersection
      const segMinX = Math.min(prevX, curX) - 0.001;
      const segMaxX = Math.max(prevX, curX) + 0.001;
      const segMinY = Math.min(prevY, curY) - 0.001;
      const segMaxY = Math.max(prevY, curY) + 0.001;

      // Continuous swept check against walls (vertical faces & elevated roofs)
      let hitWall = false;
      let hitWallPos: { x: number; y: number; z: number } | null = null;
      for (const w of arena.walls) {
        if (w.x + w.width < segMinX || w.x > segMaxX || w.y + w.height < segMinY || w.y > segMaxY) {
          continue;
        }
        const wallHit = ElevationRaycaster.getRayWallEnterDistance(prevX, prevY, stepDx, stepDy, w);
        if (wallHit && wallHit.enterDist <= 1) {
          const tEnter = Math.max(0, wallHit.enterDist);
          const zAtEnter = prevZ + tEnter * stepDz;
          if (zAtEnter < w.wallHeight) {
            hitWall = true;
            hitWallPos = {
              x: prevX + tEnter * stepDx,
              y: prevY + tEnter * stepDy,
              z: Math.max(0, zAtEnter),
            };
            break;
          } else if (stepDz < -1e-9) {
            const tWallTop = (w.wallHeight - prevZ) / stepDz;
            if (tWallTop >= wallHit.enterDist && tWallTop <= wallHit.exitDist && tWallTop >= 0 && tWallTop <= 1) {
              hitWall = true;
              hitWallPos = {
                x: prevX + tWallTop * stepDx,
                y: prevY + tWallTop * stepDy,
                z: w.wallHeight,
              };
              break;
            }
          }
        }
      }

      const wall = arena.getWallAt(curX, curY);

      if (hitWall || (wall && curZ < wall.wallHeight)) {
        // Intersects wall
        const wPt = hitWallPos ?? { x: curX, y: curY, z: Math.max(0, curZ) };
        points.push({
          x: wPt.x,
          y: wPt.y,
          z: wPt.z,
          t,
          couldClearWall: false,
          isOverWall: true,
          collidesWall: true,
        });
        isBlocked = true;
        landPoint = wPt;
        break;
      }

      // Continuous swept check against entities (characters & objects)
      const testEntities = arena.entities || [];
      let hitEntity = false;
      for (const ent of testEntities) {
        if (ent === char || ent === gunEntity || ent.isHeld) continue;
        const entR = ent.colliderRadius > 0 ? ent.colliderRadius : (ent.isCharacter ? 0.44 : 0.26);
        const tEnt = sweptCircleHit(
          prevX, prevY, prevZ,
          stepDx, stepDy, stepDz,
          ent.position.x, ent.position.y, ent.position.z,
          entR,
          0.14,
          ent.isCharacter ? 1.0 : 0.7,
          arena.wallHeight
        );
        if (tEnt !== null) {
          const hitX = prevX + tEnt * stepDx;
          const hitY = prevY + tEnt * stepDy;
          const hitZ = prevZ + tEnt * stepDz;
          points.push({
            x: hitX,
            y: hitY,
            z: hitZ,
            t: t + tEnt * dt,
            couldClearWall: hitZ >= arena.wallHeight,
            isOverWall: false,
            collidesWall: false,
          });
          landPoint = { x: hitX, y: hitY, z: hitZ };
          hitEntity = true;
          break;
        }
      }
      if (hitEntity) break;

      if (curZ <= 0) {
        // Hits ground plane (interpolate exact sub-step impact point matching BulletManager.update)
        const tGround = Math.abs(stepDz) > 1e-9 ? Math.max(0, Math.min(1, prevZ / (prevZ - curZ))) : 1;
        const hitX = prevX + tGround * stepDx;
        const hitY = prevY + tGround * stepDy;
        points.push({
          x: hitX,
          y: hitY,
          z: 0,
          t: (i - 1) * dt + tGround * dt,
          couldClearWall: false,
          isOverWall: false,
          collidesWall: false,
        });
        landPoint = { x: hitX, y: hitY, z: 0 };
        break;
      }

      points.push({
        x: curX,
        y: curY,
        z: curZ,
        t,
        couldClearWall: curZ >= arena.wallHeight,
        isOverWall: Boolean(wall),
        collidesWall: false,
      });
      landPoint = { x: curX, y: curY, z: curZ };
    }

    return {
      points,
      landPoint,
      isBlockedByWall: isBlocked,
      peakHeight: launchPos.z + (vz > 0 ? (vz * vz) / (2 * g) : 0),
      launchVel: { vx, vy, vz },
      launchPos,
    };
  }

  /**
   * Advances bullet physics, trails, and collision detection.
   * Also updates cooling for all gun modules in the world.
   */
  public update(
    dt: number,
    arena: Arena,
    characters: Character[],
    objects: GameObject[]
  ): void {
    // 1. Update guns overheat cooling
    for (const obj of objects) {
      if (obj.gunModule && obj.gunModule.enabled) {
        const isFiringNow = characters.some(
          (c) => (c.heldObject === obj || c.telekineticTarget === obj) && Boolean((c as any).isFiringWeapon)
        );
        obj.gunModule.update(dt, isFiringNow);
      }
    }

    // 2. Advance lingering trails from previous bullet impacts/deletions
    const remainingLingering: LingeringTrail[] = [];
    for (const lt of this.lingeringTrails) {
      let anyVisible = false;
      for (const p of lt.points) {
        p.alpha = Math.max(0, p.alpha - dt * 3.0);
        if (p.alpha > 0.02) {
          anyVisible = true;
        }
      }
      if (anyVisible && lt.points.length >= 2) {
        remainingLingering.push(lt);
      }
    }
    this.lingeringTrails = remainingLingering;

    // 3. Advance active bullets
    const g = arena.gravity || 30;
    const remainingBullets: Bullet[] = [];

    for (const b of this.bullets) {
      b.lifeTime += dt;
      if (b.lifeTime >= b.maxLifeTime) {
        // Bullet expired from lifetime: keep its trail lingering all the way to its final point
        if (this.lingeringTrails.length >= 40) {
          this.lingeringTrails.shift();
        }
        this.lingeringTrails.push({
          color: b.color || "#f59e0b",
          points: [...b.trail, { x: b.x, y: b.y, z: b.z, alpha: 1.0 }],
        });
        continue;
      }

      // Record trail point at current position before integrating next step
      b.trail.push({ x: b.x, y: b.y, z: b.z, alpha: 1.0 });
      if (b.trail.length > 20) {
        b.trail.shift();
      }
      for (const p of b.trail) {
        p.alpha = Math.max(0, p.alpha - dt * 3.0);
      }

      // Ballistic integration
      b.vz -= g * dt;
      const dx = b.vx * dt;
      const dy = b.vy * dt;
      const dz = b.vz * dt;
      const nextX = b.x + dx;
      const nextY = b.y + dy;
      const nextZ = b.z + dz;

      let earliestHitToi = Infinity;
      let hitType: "ground" | "wall" | "character" | "object" | null = null;
      let hitTarget: Character | GameObject | null = null;

      // 1. Continuous collision with ground plane (z = 0)
      if (b.z <= 0) {
        earliestHitToi = 0;
        hitType = "ground";
      } else if (nextZ <= 0 && Math.abs(dz) > 1e-9) {
        const tGround = Math.max(0, Math.min(1, b.z / (b.z - nextZ)));
        if (tGround < earliestHitToi) {
          earliestHitToi = tGround;
          hitType = "ground";
        }
      }

      // 2. Continuous collision with arena walls
      for (const wall of arena.walls) {
        if (
          b.x >= wall.x &&
          b.x <= wall.x + wall.width &&
          b.y >= wall.y &&
          b.y <= wall.y + wall.height &&
          b.z < wall.wallHeight
        ) {
          if (0 < earliestHitToi) {
            earliestHitToi = 0;
            hitType = "wall";
            hitTarget = null;
          }
          continue;
        }

        const wallHit = ElevationRaycaster.getRayWallEnterDistance(b.x, b.y, dx, dy, wall);
        if (wallHit && wallHit.enterDist <= 1) {
          const tEnter = Math.max(0, wallHit.enterDist);
          const zAtEnter = b.z + tEnter * dz;
          if (zAtEnter < wall.wallHeight) {
            if (tEnter < earliestHitToi) {
              earliestHitToi = tEnter;
              hitType = "wall";
              hitTarget = null;
            }
          } else if (dz < -1e-9) {
            const tWallTop = (wall.wallHeight - b.z) / dz;
            if (tWallTop >= wallHit.enterDist && tWallTop <= wallHit.exitDist && tWallTop >= 0 && tWallTop <= 1) {
              if (tWallTop < earliestHitToi) {
                earliestHitToi = tWallTop;
                hitType = "wall";
                hitTarget = null;
              }
            }
          }
        }
      }

      // 3. Continuous collision with characters
      for (const char of characters) {
        if (char.isDying) continue;
        if (char.id === b.shooterId || char.playerId === b.shooterId || (char as any).serverCharId === b.shooterId) continue;
        if (char.isHeld) continue;

        const charR = char.colliderRadius > 0 ? char.colliderRadius : 0.44;
        const tChar = sweptCircleHit(
          b.x, b.y, b.z,
          dx, dy, dz,
          char.position.x, char.position.y, char.position.z,
          charR,
          0.14,
          1.0,
          arena.wallHeight
        );

        if (tChar !== null && tChar < earliestHitToi) {
          earliestHitToi = tChar;
          hitType = "character";
          hitTarget = char;
        }
      }

      // 4. Continuous collision with dynamic freebody objects
      for (const obj of objects) {
        if (obj.isHeld) continue;
        if (b.shooterGunId && obj.id === b.shooterGunId) continue;
        if (characters.some((c) => c.heldObject === obj || ((c.id === b.shooterId || c.playerId === b.shooterId || (c as any).serverCharId === b.shooterId) && c.telekineticTarget === obj))) continue;

        const objR = obj.colliderRadius > 0 ? obj.colliderRadius : 0.26;
        const tObj = sweptCircleHit(
          b.x, b.y, b.z,
          dx, dy, dz,
          obj.position.x, obj.position.y, obj.position.z,
          objR,
          0.14,
          0.7,
          arena.wallHeight
        );

        if (tObj !== null && tObj < earliestHitToi) {
          earliestHitToi = tObj;
          hitType = "object";
          hitTarget = obj;
        }
      }

      // 5. Resolve earliest collision
      if (hitType !== null) {
        // Record final impact point on trail so the visual streak connects all the way to the deletion point
        const hitX = b.x + earliestHitToi * dx;
        const hitY = b.y + earliestHitToi * dy;
        const hitZ = Math.max(0, b.z + earliestHitToi * dz);

        // Preserve lingering trail connecting all the way to impact point so it lingers and smoothly fades
        const finalTrailPoints: BulletTrailPoint[] = [
          ...b.trail,
          { x: hitX, y: hitY, z: hitZ, alpha: 1.0 },
        ];
        if (this.lingeringTrails.length >= 40) {
          this.lingeringTrails.shift();
        }
        this.lingeringTrails.push({
          color: b.color || "#f59e0b",
          points: finalTrailPoints,
        });

        if (!b.isVisualOnly && hitType === "character" && hitTarget) {
          const char = hitTarget as Character;
          recordHostileImpulse(char, b.shooterId);
          if (char.damageSolverModule && char.damageSolverModule.enabled && char.healthModule && char.healthModule.enabled) {
            char.damageSolverModule.handlePiercingDamage(b.damage, char, char.healthModule, b.shooterId);
          } else if (char.healthModule && char.healthModule.enabled) {
            char.healthModule.takeDamage(b.damage, char.properties, {
              id: "piercing_damage",
              name: "📌",
              type: "instant",
              amount: b.damage,
              color: "#f59e0b",
              isHeal: false,
              attackerId: b.shooterId,
            });
          }

          const speed = Math.hypot(b.vx, b.vy) || b.bulletSpeed || 1;
          const knockbackImpulse = b.bulletMass * speed;
          const targetMass = char.mass > 0 ? char.mass : 1.2;
          const dirX = b.vx / speed;
          const dirY = b.vy / speed;

          char.velocity.x += (dirX * knockbackImpulse) / targetMass;
          char.velocity.y += (dirY * knockbackImpulse) / targetMass;
          char.applyKnockbackWindow(350);
        } else if (!b.isVisualOnly && hitType === "object" && hitTarget) {
          const obj = hitTarget as GameObject;
          recordHostileImpulse(obj, b.shooterId);
          const speed = Math.hypot(b.vx, b.vy) || b.bulletSpeed || 1;
          const knockbackImpulse = b.bulletMass * speed;
          const objMass = obj.mass > 0 ? obj.mass : 1.0;
          const dirX = b.vx / speed;
          const dirY = b.vy / speed;

          if (obj.hasRigidbody && obj.velocity) {
            obj.velocity.x += (dirX * knockbackImpulse) / objMass;
            obj.velocity.y += (dirY * knockbackImpulse) / objMass;
            obj.wakeUp();
          }

          if (obj.damageSolverModule && obj.damageSolverModule.enabled && obj.healthModule && obj.healthModule.enabled) {
            obj.damageSolverModule.handlePiercingDamage(b.damage, obj, obj.healthModule, b.shooterId);
          } else if (obj.healthModule && obj.healthModule.enabled) {
            obj.healthModule.takeDamage(b.damage, obj.properties, {
              id: "piercing_damage",
              name: "📌",
              type: "instant",
              amount: b.damage,
              color: "#f59e0b",
              isHeal: false,
              attackerId: b.shooterId,
            });
          }
        }

        // Bullet consumed on impact
        continue;
      }

      // No collision along the entire swept path: bullet advances freely
      b.x = nextX;
      b.y = nextY;
      b.z = nextZ;
      remainingBullets.push(b);
    }

    this.bullets = remainingBullets;
  }

  /**
   * Intercepts and deflects active bullets within a directional 3D arc outward from an origin.
   * Supports traveling wave origins, 3-layer vertical tolerances, and deduplicated sweep tracking.
   */
  public deflectBulletsInArc(
    attacker: Character,
    dir: { x: number; y: number },
    radius: number,
    arcAngleDeg: number,
    options?: {
      originX?: number;
      originY?: number;
      originZ?: number;
      verticalTolerance?: number;
      minLayer?: number;
      maxLayer?: number;
      layerHeight?: number;
      alreadyDeflectedIds?: Set<string>;
    }
  ): number {
    if (this.bullets.length === 0) return 0;

    const dirMag = Math.hypot(dir.x, dir.y);
    const uX = dirMag > 0.001 ? dir.x / dirMag : 1;
    const uY = dirMag > 0.001 ? dir.y / dirMag : 0;
    const attackerId = getCanonicalEntityId(attacker) || attacker.id || "";
    const halfArcRad = Math.max(5, Math.min(360, arcAngleDeg)) * 0.5 * (Math.PI / 180);
    const cosHalfArc = Math.cos(halfArcRad);
    const originX = options?.originX ?? attacker.position.x;
    const originY = options?.originY ?? attacker.position.y;
    const originZ = options?.originZ ?? attacker.position.z;
    const verticalTol = options?.verticalTolerance ?? 1.1;
    const useLayerBounds = options?.minLayer !== undefined && options?.maxLayer !== undefined;
    const minLayer = options?.minLayer ?? 1;
    const maxLayer = options?.maxLayer ?? 1;
    const safeLayerHeight = Math.max(0.01, options?.layerHeight ?? 1.0);
    const alreadyDeflected = options?.alreadyDeflectedIds;
    const focalTol = 0.45;

    let deflectedCount = 0;
    for (const b of this.bullets) {
      if (alreadyDeflected?.has(b.id)) continue;

      const dx = b.x - originX;
      const dy = b.y - originY;
      const dist = Math.hypot(dx, dy);
      if (dist > radius + 0.35) continue;
      if (useLayerBounds) {
        const bLayer = Math.floor(Math.max(0, b.z) / safeLayerHeight) + 1;
        if (bLayer < minLayer || bLayer > maxLayer) continue;
      } else {
        if (Math.abs(b.z - originZ) > verticalTol) continue;
      }

      const dotDir = dist > 0.0001 ? (dx * uX + dy * uY) / dist : 1;
      const inCone =
        halfArcRad >= Math.PI - 0.01 ||
        dist <= focalTol ||
        dotDir >= cosHalfArc - 0.15;
      if (!inCone) continue;

      if (b.shooterId === attackerId && (b.vx * uX + b.vy * uY) > 0) {
        continue;
      }

      let pX = uX;
      let pY = uY;
      if (dist > 0.05) {
        const bx = 0.55 * (dx / dist) + 0.45 * uX;
        const by = 0.55 * (dy / dist) + 0.45 * uY;
        const bMag = Math.hypot(bx, by);
        if (bMag > 0.001) {
          pX = bx / bMag;
          pY = by / bMag;
        }
      }

      const speed = Math.max(b.bulletSpeed || 12, Math.hypot(b.vx, b.vy));
      b.vx = pX * speed;
      b.vy = pY * speed;
      b.vz = Math.max(b.vz, 1.0);
      b.shooterId = attackerId;
      b.color = "#c084fc";
      b.lifeTime = Math.min(b.lifeTime, b.maxLifeTime * 0.45);
      b.trail.push({ x: b.x, y: b.y, z: b.z, alpha: 1.0 });
      alreadyDeflected?.add(b.id);
      deflectedCount++;
    }

    return deflectedCount;
  }

  /**
   * Renders flying bullet streaks and fading vapor trails all the way to impact/deletion point.
   */
  public render(
    ctx: CanvasRenderingContext2D,
    ppu: number,
    _arena: Arena,
    viewSettings: ViewSettings
  ): void {
    if (this.bullets.length === 0 && this.lingeringTrails.length === 0) return;

    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const drawStreak = (points: BulletTrailPoint[], colorStr: string) => {
      const len = points.length;
      if (len < 2) return;
      const { r, g, b: colB } = parseBulletRgb(colorStr || "#fbbf24");

      let maxAlpha = 0;
      for (let i = 0; i < len; i++) {
        if (points[i].alpha > maxAlpha) maxAlpha = points[i].alpha;
      }
      if (maxAlpha < 0.03) return;

      // 1. Single unblurred soft outer glow pass (replaces per-segment shadowBlur=4)
      ctx.strokeStyle = `rgba(${r}, ${g}, ${colB}, ${(0.18 * maxAlpha).toFixed(2)})`;
      ctx.lineWidth = 5.0;
      ctx.beginPath();
      ctx.moveTo(points[0].x * ppu, (points[0].y - points[0].z * hoverScale) * ppu);
      for (let i = 1; i < len; i++) {
        const pt = points[i];
        ctx.lineTo(pt.x * ppu, (pt.y - pt.z * hoverScale) * ppu);
      }
      ctx.stroke();

      // 2. Crisp tapered inner core segments without per-vertex object allocations
      for (let i = 0; i < len - 1; i++) {
        const p1 = points[i];
        const p2 = points[i + 1];
        const trailAlpha = Math.max(0.01, Math.min(1.0, (p1.alpha + p2.alpha) * 0.5));
        if (trailAlpha < 0.03) continue;

        ctx.strokeStyle = `rgba(${r}, ${g}, ${colB}, ${trailAlpha.toFixed(2)})`;
        ctx.lineWidth = Math.max(1.2, 2.5 * trailAlpha);

        ctx.beginPath();
        ctx.moveTo(p1.x * ppu, (p1.y - p1.z * hoverScale) * ppu);
        ctx.lineTo(p2.x * ppu, (p2.y - p2.z * hoverScale) * ppu);
        ctx.stroke();
      }
    };

    // 1. Draw lingering trails from collided/deleted bullets all the way to impact point
    for (const lt of this.lingeringTrails) {
      drawStreak(lt.points, lt.color);
    }

    // 2. Draw active flying bullet trails all the way to current bullet position
    for (const b of this.bullets) {
      b.trail.push({ x: b.x, y: b.y, z: b.z, alpha: 1.0 });
      drawStreak(b.trail, b.color);
      b.trail.pop();
    }

    ctx.restore();
  }
}
