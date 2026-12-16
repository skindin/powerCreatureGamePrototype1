import { Arena } from "../Arena.js";
import { Vector2D } from "../GameObject.js";
import { Character } from "../../character/Character.js";
import { TrajectoryCalculation, TrajectoryPoint } from "../../character/ThrowModule.js";
import { ViewSettings, type ActiveAimCursor } from "../Renderer.js";
import { VomitCapability } from "../../character/capabilities/VomitCapability.js";

/**
 * TrajectoryRenderer
 *
 * Dedicated rendering pass for ballistic throw trajectories, landing footprint previews,
 * wall impact collision markers, auto-lock target brackets, sightlines, and precision aim reticles.
 */
export class TrajectoryRenderer {
  private ctx: CanvasRenderingContext2D;

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  /**
   * Resolves maximum launch speed for trajectory calculations across both
   * physical object throws and projectile vomit (Throw Up).
   */
  public static getMaxLaunchSpeed(char: Character, traj?: TrajectoryCalculation): number {
    if (traj && (traj as any).maxSpeed) {
      return (traj as any).maxSpeed;
    }
    if (char.heldObject && char.throwModule) {
      return char.throwModule.calculateMaxLaunchSpeed(char, char.heldObject);
    }
    if (char.vomitModule && char.vomitModule.enabled) {
      const stats = VomitCapability.computeProspectiveGlobStats(char);
      if (stats) return stats.launchSpeed;
      return char.vomitModule.getLaunchSpeed(char.properties);
    }
    if (char.throwModule) {
      return char.throwModule.calculateMaxLaunchSpeed(char, null);
    }
    return 28.0;
  }

  /**
   * Computes the parametric arc ratio [0.0, 1.0] corresponding to the most energy-efficient
   * ballistic throw trajectory (minimum kinetic work / launch speed required to reach the target).
   */
  public static computeOptimalRatio(char: Character, arena: Arena, traj: TrajectoryCalculation): number {
    if (!traj.launchPos || !traj.landPoint) return 0.0;
    const startX = traj.launchPos.x;
    const startY = traj.launchPos.y;
    const startZ = traj.launchPos.z;
    const targetX = traj.lockedTargetPos ? traj.lockedTargetPos.x : (char.aimTarget ? char.aimTarget.x : traj.landPoint.x);
    const targetY = traj.lockedTargetPos ? traj.lockedTargetPos.y : (char.aimTarget ? char.aimTarget.y : traj.landPoint.y);
    const targetZ = traj.targetSurfaceHeight ?? (traj.landPoint.z ?? 0);

    const dist = Math.hypot(targetX - startX, targetY - startY);
    if (dist < 0.01) return 0.0;

    const deltaZ = targetZ - startZ;
    const g = arena.gravity || 9.81;

    const maxSpeed = TrajectoryRenderer.getMaxLaunchSpeed(char, traj);
    const aCoeff = 0.25 * g * g;
    const bCoeffMax = -(maxSpeed * maxSpeed - g * deltaZ);
    const cCoeff = dist * dist + deltaZ * deltaZ;
    const discMax = bCoeffMax * bCoeffMax - 4 * aCoeff * cCoeff;
    if (discMax < 0) return 0.0;

    const uLow = (-bCoeffMax - Math.sqrt(discMax)) / (2 * aCoeff);
    const uHigh = (-bCoeffMax + Math.sqrt(discMax)) / (2 * aCoeff);
    const tMin = uLow > 0 ? Math.sqrt(uLow) : dist / maxSpeed;
    const tMax = uHigh > 0 ? Math.sqrt(uHigh) : tMin;

    if (tMax - tMin <= 0.001) return 0.0;

    // The flight time T_opt that minimizes launch speed (and kinetic work E = 0.5 * m * v^2)
    // for ballistic motion to target (dist, deltaZ) under gravity g:
    //   T_opt = sqrt( 2 * sqrt(dist^2 + deltaZ^2) / g )
    const dist3D = Math.sqrt(dist * dist + deltaZ * deltaZ);
    const tOpt = Math.sqrt((2 * dist3D) / g);

    const optRatio = (tOpt - tMin) / (tMax - tMin);
    return Math.max(0.0, Math.min(1.0, optRatio));
  }

  /**
   * Calculates the vertical midpoint rail:
   * 1. Evaluates horizontal midpoint purely as the average 2D position (average 2D X and average 2D Y value)
   *    between the object held position and the intended target destination (immune to wall collisions).
   * 2. Decoupled from intermediate wall collisions or interrupted points arrays so it never sticks out.
   * 3. Calculates the parabolic peak altitudes for flattest and steepest arcs to define the vertical line.
   */
  public static calculateMidpointRail(
    char: Character,
    arena: Arena,
    traj: TrajectoryCalculation,
    ppu: number,
    hoverScale: number
  ): {
    midScreenX: number;
    lowScreenY: number;
    highScreenY: number;
    lineDy: number;
    lineLen: number;
    optRatio: number;
    effScreenY: number;
  } | null {
    if (!traj.launchPos || !traj.landPoint) return null;

    const startX = traj.launchPos.x;
    const startY = traj.launchPos.y;
    const startZ = traj.launchPos.z;
    const targetX = traj.lockedTargetPos ? traj.lockedTargetPos.x : (char.aimTarget ? char.aimTarget.x : traj.landPoint.x);
    const targetY = traj.lockedTargetPos ? traj.lockedTargetPos.y : (char.aimTarget ? char.aimTarget.y : traj.landPoint.y);
    const targetZ = traj.targetSurfaceHeight ?? (traj.landPoint.z ?? 0);

    const dist = Math.hypot(targetX - startX, targetY - startY);
    if (dist < 0.01) return null;

    const deltaZ = targetZ - startZ;
    const g = arena.gravity || 9.81;
    const maxSpeed = TrajectoryRenderer.getMaxLaunchSpeed(char, traj);

    const aCoeff = 0.25 * g * g;
    const bCoeffMax = -(maxSpeed * maxSpeed - g * deltaZ);
    const cCoeff = dist * dist + deltaZ * deltaZ;
    const discMax = bCoeffMax * bCoeffMax - 4 * aCoeff * cCoeff;

    let tMin = 0.1;
    let tMax = 1.0;
    if (discMax >= 0) {
      const uLow = (-bCoeffMax - Math.sqrt(discMax)) / (2 * aCoeff);
      const uHigh = (-bCoeffMax + Math.sqrt(discMax)) / (2 * aCoeff);
      tMin = uLow > 0 ? Math.sqrt(uLow) : dist / maxSpeed;
      tMax = uHigh > 0 ? Math.sqrt(uHigh) : tMin;
    } else {
      tMin = 0.5;
      tMax = 0.5;
    }
    const dist3D = Math.sqrt(dist * dist + deltaZ * deltaZ);
    const tOpt = Math.sqrt((2 * dist3D) / g);
    const optRatio = (tMax - tMin > 0.001) ? Math.max(0.0, Math.min(1.0, (tOpt - tMin) / (tMax - tMin))) : 0.0;

    // Midpoint in 2D space: average 2D position (average X and average Y) between object held position and intended trajectory target position
    const midX = (startX + targetX) * 0.5;
    const midY = (startY + targetY) * 0.5;
    const midZBase = (startZ + targetZ) * 0.5;

    // Physical altitude at the horizontal midpoint for flattest and steepest arcs
    const zLow = midZBase + (1 / 8) * g * tMin * tMin;
    const zHigh = midZBase + (1 / 8) * g * tMax * tMax;

    const midScreenX = midX * ppu;
    const lowScreenY = (midY - zLow * hoverScale) * ppu;
    const highScreenY = (midY - zHigh * hoverScale) * ppu;

    const lineDy = highScreenY - lowScreenY; // negative (upward on screen)
    const lineLen = Math.abs(lineDy);
    const effScreenY = lowScreenY + optRatio * lineDy;

    return { midScreenX, lowScreenY, highScreenY, lineDy, lineLen, optRatio, effScreenY };
  }

  /**
   * Trajectory Line:
   * Rendered as a dotted colored line where every fixed 3D distance interval (including vertical distance)
   * renders a dot. Dots get bigger as altitude increases, and become transparent once within Layer 2.
   */
  public drawTrajectory(
    traj: TrajectoryCalculation,
    ppu: number,
    arena: Arena,
    viewSettings: ViewSettings,
    aimTarget?: Vector2D | null,
    character?: Character | null
  ): void {
    const ctx = this.ctx;
    const points = traj.points;
    if (points.length < 2) return;

    ctx.save();

    // Subtle drop shadow so dots stand out clearly on all backgrounds
    ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
    ctx.shadowBlur = 3;

    // Fixed 3D distance interval between dots in world units (~19px at 50ppu)
    const base3DSpacing = 0.38;
    const baseRadius = Math.max(2.2, 0.048 * ppu);
    const layer2Threshold = arena.wallHeight - 0.05;

    const playerHex = character?.playerColor || character?.color || "#ffffff";
    let rgb = { r: 255, g: 255, b: 255 };
    if (playerHex.startsWith("#")) {
      const hex = playerHex.slice(1);
      if (hex.length === 6) {
        rgb = {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
        };
      } else if (hex.length === 3) {
        rgb = {
          r: parseInt(hex[0] + hex[0], 16),
          g: parseInt(hex[1] + hex[1], 16),
          b: parseInt(hex[2] + hex[2], 16),
        };
      }
    }
    const colorOpaque = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.95)`;
    const colorTransparent = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.38)`;
    const colorGhostOpaque = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.42)`;
    const colorGhostTransparent = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.20)`;

    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const useBigger = viewSettings.verticalVisuals === "bigger" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;

    // Direction-only horizontal vomit preview:
    // Hide the parabolic arc & shrinking landing contact point; show a clean dotted sightline
    // extending until it first hits a wall, an object/character, or the world boundary,
    // plus a stationary growing ball size indicator in front of the character.
    if ((traj as any).isHorizontalDirectionOnly) {
      const dirAngle = typeof (traj as any).dirAngle === "number"
        ? (traj as any).dirAngle
        : (character?.facingAngle ?? 0);
      const dirX = Math.cos(dirAngle);
      const dirY = Math.sin(dirAngle);
      const originX = character ? character.position.x : (traj.launchPos?.x ?? points[0].x);
      const originY = character ? character.position.y : (traj.launchPos?.y ?? points[0].y);
      const startZ = traj.launchPos?.z ?? (character ? Math.max(0, (character.position.z || 0) + (character.colliderRadius ?? 0.35) * 0.45) : 0);
      const charR = character?.colliderRadius ?? 0.35;
      const globR = traj.colliderRadius ?? 0.24;

      const lineStartDist = charR + 0.12;

      // 1. Ray vs World Boundary [0, arena.width] x [0, arena.height]
      let hitDist = Infinity;
      if (dirX > 1e-6) hitDist = Math.min(hitDist, (arena.width - originX) / dirX);
      else if (dirX < -1e-6) hitDist = Math.min(hitDist, (0 - originX) / dirX);
      if (dirY > 1e-6) hitDist = Math.min(hitDist, (arena.height - originY) / dirY);
      else if (dirY < -1e-6) hitDist = Math.min(hitDist, (0 - originY) / dirY);
      if (!Number.isFinite(hitDist) || hitDist < lineStartDist) {
        hitDist = Math.max(lineStartDist, Math.hypot(arena.width, arena.height));
      }

      // 2. Ray vs Walls (only walls tall enough to block at startZ)
      const rayAabb = (minX: number, minY: number, maxX: number, maxY: number): number | null => {
        let tmin = -Infinity;
        let tmax = Infinity;
        if (Math.abs(dirX) > 1e-8) {
          const tx1 = (minX - originX) / dirX;
          const tx2 = (maxX - originX) / dirX;
          tmin = Math.max(tmin, Math.min(tx1, tx2));
          tmax = Math.min(tmax, Math.max(tx1, tx2));
        } else if (originX < minX || originX > maxX) {
          return null;
        }
        if (Math.abs(dirY) > 1e-8) {
          const ty1 = (minY - originY) / dirY;
          const ty2 = (maxY - originY) / dirY;
          tmin = Math.max(tmin, Math.min(ty1, ty2));
          tmax = Math.min(tmax, Math.max(ty1, ty2));
        } else if (originY < minY || originY > maxY) {
          return null;
        }
        if (tmax < 0 || tmin > tmax) return null;
        return tmin >= 0 ? tmin : (tmax >= 0 ? 0 : null);
      };

      for (const wall of arena.walls) {
        if (startZ >= wall.wallHeight - 0.02) continue;
        const t = rayAabb(wall.x, wall.y, wall.x + wall.width, wall.y + wall.height);
        if (t !== null && t >= 0 && t < hitDist) {
          hitDist = t;
        }
      }

      // 3. Ray vs Objects & Characters in the horizontal plane
      const seenEntities = new Set<any>();
      const entityLists: any[][] = [];
      if (Array.isArray(arena.entities)) entityLists.push(arena.entities);
      const worldObjs = (arena as any).worldObjects;
      if (Array.isArray(worldObjs)) entityLists.push(worldObjs);
      const winObjs = typeof window !== "undefined" ? (window as any).gameObjects : undefined;
      if (Array.isArray(winObjs)) entityLists.push(winObjs);

      for (const list of entityLists) {
        for (const ent of list) {
          if (!ent || seenEntities.has(ent)) continue;
          seenEntities.add(ent);
          if (ent === character) continue;
          if (character && (ent === character.heldObject || ent === character.grappledTarget)) continue;
          if ((ent as any).isDying || (ent as any).isHeld) continue;
          const entR = Number(ent.colliderRadius ?? 0);
          if (entR <= 0.01 || !ent.position) continue;

          const entZ = Number(ent.position.z ?? 0);
          const entHeight = Math.max(0.7, entR * 2.2);
          if (startZ < entZ - globR || startZ > entZ + entHeight + globR) continue;

          const ocX = originX - ent.position.x;
          const ocY = originY - ent.position.y;
          const bDot = ocX * dirX + ocY * dirY;
          const cVal = ocX * ocX + ocY * ocY - entR * entR;
          const disc = bDot * bDot - cVal;
          if (disc < 0) continue;
          const sqrtDisc = Math.sqrt(disc);
          const t1 = -bDot - sqrtDisc;
          const t2 = -bDot + sqrtDisc;
          const tHit = t1 >= lineStartDist * 0.5 ? t1 : (t2 >= lineStartDist * 0.5 ? t2 : -1);
          if (tHit >= 0 && tHit < hitDist) {
            hitDist = tHit;
          }
        }
      }

      hitDist = Math.max(lineStartDist, hitDist);

      // Draw crisp dotted sightline from character all the way to the first wall, object, or boundary hit
      const dotSpacing = Math.max(base3DSpacing, 16 / Math.max(1, ppu));
      const dotRadius = baseRadius;
      const isLayer2 = startZ >= layer2Threshold;
      ctx.fillStyle = isLayer2 ? colorTransparent : colorOpaque;

      for (let d = lineStartDist + dotSpacing * 0.5; d <= hitDist - dotSpacing * 0.25; d += dotSpacing) {
        const px = (originX + dirX * d) * ppu;
        const py = (originY + dirY * d - startZ * hoverScale) * ppu;
        ctx.beginPath();
        ctx.arc(px, py, dotRadius, 0, Math.PI * 2);
        ctx.fill();
      }
      // Crisp terminating dot right at the contact point
      if (hitDist > lineStartDist + 0.05) {
        const ex = (originX + dirX * hitDist) * ppu;
        const ey = (originY + dirY * hitDist - startZ * hoverScale) * ppu;
        ctx.beginPath();
        ctx.arc(ex, ey, dotRadius * 1.15, 0, Math.PI * 2);
        ctx.fill();
      }

      // Stationary growing barf ball size indicator anchored in front of the character
      const ghostDist = charR + 1.05;
      const gx = (originX + dirX * ghostDist) * ppu;
      const gy = (originY + dirY * ghostDist - startZ * hoverScale) * ppu;
      const ghostRadiusPx = globR * ppu;

      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(132, 204, 22, 0.24)";
      ctx.strokeStyle = "#84cc16";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(gx, gy, ghostRadiusPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Center pinpoint inside growing size ring
      ctx.fillStyle = "#a3e635";
      ctx.beginPath();
      ctx.arc(gx, gy, Math.min(3.5, Math.max(2.0, ghostRadiusPx * 0.16)), 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      return;
    }

    // Helper to draw a dotted arc path
    const drawDottedArc = (arcPoints: TrajectoryPoint[], opColor: string, transColor: string, isGhost: boolean = false) => {
      let lastX = arcPoints[0].x;
      let lastY = arcPoints[0].y;
      let lastRadius = baseRadius;
      let dist3DSinceLast = 0;
      let isFirstDot = true;
      const dotScale = isGhost ? 0.75 : 1.0;

      for (let i = 0; i < arcPoints.length - 1; i++) {
        const p1 = arcPoints[i];
        const p2 = arcPoints[i + 1];
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dz = p2.z - p1.z;
        const segLen = Math.hypot(dx, dy, dz);
        if (segLen <= 0.0001) continue;

        const subSteps = Math.max(1, Math.ceil(segLen / 0.02));
        const subDx = dx / subSteps;
        const subDy = dy / subSteps;
        const subDz = dz / subSteps;
        const subLen = segLen / subSteps;

        for (let s = 1; s <= subSteps; s++) {
          const curX = p1.x + subDx * s;
          const curY = p1.y + subDy * s;
          const curZ = p1.z + subDz * s;

          dist3DSinceLast += subLen;

          const altRatio = Math.max(0, curZ) / Math.max(0.1, arena.wallHeight);
          const radius = (useBigger ? (baseRadius * (1.0 + altRatio * 0.75)) : baseRadius) * dotScale;
          const screenX = curX * ppu;
          const screenY = (curY - curZ * hoverScale) * ppu;

          if (isFirstDot) {
            if (dist3DSinceLast >= base3DSpacing * 0.5) {
              const isLayer2 = curZ >= layer2Threshold;
              ctx.fillStyle = isLayer2 ? transColor : opColor;
              ctx.beginPath();
              ctx.arc(screenX, screenY, radius, 0, Math.PI * 2);
              ctx.fill();

              lastX = screenX;
              lastY = screenY;
              lastRadius = radius;
              dist3DSinceLast = 0;
              isFirstDot = false;
            }
            continue;
          }

          const dist2DPx = Math.hypot(screenX - lastX, screenY - lastY);
          const min2DSpacingPx = Math.max(18, lastRadius + radius + 7);

          if (dist3DSinceLast >= base3DSpacing && dist2DPx >= min2DSpacingPx) {
            const landZ = traj.landPoint.z ?? (traj.isLandingOnWallTop ? arena.wallHeight : 0);
            const targetScreenY = (traj.landPoint.y - landZ * hoverScale) * ppu;
            const distToLandPx = Math.hypot(screenX - traj.landPoint.x * ppu, screenY - targetScreenY);
            const landRadiusPx = (traj.colliderRadius ?? 0.35) * ppu;
            if (distToLandPx > landRadiusPx * 0.8) {
              const isLayer2 = curZ >= layer2Threshold;
              ctx.fillStyle = isLayer2 ? transColor : opColor;
              ctx.beginPath();
              ctx.arc(screenX, screenY, radius, 0, Math.PI * 2);
              ctx.fill();

              lastX = screenX;
              lastY = screenY;
              lastRadius = radius;
              dist3DSinceLast = 0;
            }
          }
        }
      }
    };

    // Power Throw / Shove preview: full 3D dotted path continuing past ground touch until wall, boundary, or entity hit
    if ((traj as any).isPowerThrow) {
      if ((traj as any).insufficientEnergy) {
        ctx.restore();
        return;
      }
      const chargeProg = Math.max(0, Math.min(1, Number((traj as any).powerThrowChargeProgress ?? 1)));
      const opPowerColor = chargeProg >= 0.98
        ? "rgba(239, 68, 68, 0.95)"
        : (chargeProg >= 0.5 ? "rgba(249, 115, 22, 0.92)" : "rgba(245, 158, 11, 0.9)");
      const transPowerColor = chargeProg >= 0.98
        ? "rgba(239, 68, 68, 0.55)"
        : "rgba(249, 115, 22, 0.55)";

      drawDottedArc(points, opPowerColor, transPowerColor, false);

      // Subtle touchdown ring if the object hits the ground before its final hit/rest point
      const gt = (traj as any).groundTouchPoint as { x: number; y: number; z: number } | null | undefined;
      if (gt && traj.landPoint && Math.hypot(gt.x - traj.landPoint.x, gt.y - traj.landPoint.y) > 0.35) {
        const gtx = gt.x * ppu;
        const gty = (gt.y - (gt.z ?? 0) * hoverScale) * ppu;
        ctx.save();
        ctx.strokeStyle = "rgba(248, 250, 252, 0.45)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(gtx, gty, Math.max(4, (traj.colliderRadius ?? 0.25) * ppu * 0.65), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      // Final contact / stop indicator
      if (traj.landPoint) {
        const lx = traj.landPoint.x * ppu;
        const ly = (traj.landPoint.y - (traj.landPoint.z ?? 0) * hoverScale) * ppu;
        const hitType = (traj as any).powerThrowHitType as string | undefined;
        const rPx = Math.max(5, (traj.colliderRadius ?? 0.25) * ppu * 0.85);
        ctx.save();
        ctx.strokeStyle = hitType === "entity" ? "#facc15" : opPowerColor;
        ctx.fillStyle = hitType === "entity" ? "rgba(250, 204, 21, 0.25)" : "rgba(249, 115, 22, 0.2)";
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(lx, ly, rPx, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (hitType === "wall" || hitType === "boundary") {
          const xr = Math.min(7, rPx * 0.55);
          ctx.beginPath();
          ctx.moveTo(lx - xr, ly - xr);
          ctx.lineTo(lx + xr, ly + xr);
          ctx.moveTo(lx + xr, ly - xr);
          ctx.lineTo(lx - xr, ly + xr);
          ctx.stroke();
        } else {
          ctx.fillStyle = hitType === "entity" ? "#facc15" : opPowerColor;
          ctx.beginPath();
          ctx.arc(lx, ly, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      ctx.restore();
      return;
    }

    // Render ghost preview arcs for the flattest and steepest reachable curves when locked or user has adjusted arc ratio
    // When aiming wall clear or static hold-and-release, do not draw min and max curves: only the active arc and straight sightline
    const isWallClearAim = Boolean(
      character?.isAimingWallClear ||
      character?.isHoldingThrowRelease ||
      (character as any)?.isAimingVomitWallClear ||
      (character as any)?.isHoldingVomitRelease
    );
    const isTriggerPull = Boolean(
      character?.isTriggerPullThrowing ||
      (character as any)?.isTriggerPullVomiting ||
      (traj as any)?.isTriggerPull
    );
    const isCharging = Boolean(
      character?.isChargingThrow ||
      character?.isChargingShove ||
      (character as any)?.isChargingVomit
    );
    const hasUserSetArc = Boolean(
      character?.hasUserSetArcRatio ||
      character?.throwModule?.hasUserSetArcRatio ||
      traj.lockedTargetPos ||
      isTriggerPull ||
      isCharging
    );
    const isLockHeld = hasUserSetArc && !isWallClearAim;
    let isSnapped = false;
    if (isLockHeld) {
      const chargingTowards = character?.throwChargingTowards || (traj as any)?.chargingTowards;

      if (isTriggerPull) {
        // Trigger setting for throw / vomit:
        // - max traj should only show when there's a wall in the way
        // - min traj should only show when there isn't
        // - faded traj with the trajectory of the most efficient trajectory should show
        const hasWallInWay = Boolean(
          (traj as any)?.flattestBlocked ||
          traj.isBlockedByWall ||
          traj.flattestPoints?.some((pt) => pt.collidesWall)
        );

        if (hasWallInWay && traj.steepestPoints && traj.steepestPoints.length >= 2) {
          drawDottedArc(traj.steepestPoints, colorGhostOpaque, colorGhostTransparent, true);
        }
        if (!hasWallInWay && traj.flattestPoints && traj.flattestPoints.length >= 2) {
          drawDottedArc(traj.flattestPoints, colorGhostOpaque, colorGhostTransparent, true);
        }

        const optPoints = (traj as any)?.optimalTrajectoryPoints;
        if (optPoints && optPoints.length >= 2) {
          const alreadyDrawn = hasWallInWay ? (optPoints === traj.steepestPoints) : (optPoints === traj.flattestPoints);
          if (!alreadyDrawn) {
            drawDottedArc(optPoints, colorGhostOpaque, colorGhostTransparent, true);
          }
        }
      } else {
        // Standard arc modulation / charging:
        // When charging towards flattest arc -> strictly show ONLY flattest arc (never show steepest)
        // When charging towards highest arc -> strictly show ONLY steepest arc (never show flattest)
        const showFlattest = isCharging
          ? chargingTowards === "flattest"
          : (chargingTowards === "flattest" || !chargingTowards);
        const showSteepest = isCharging
          ? chargingTowards === "steepest"
          : (chargingTowards === "steepest");

        if (showFlattest && traj.flattestPoints && traj.flattestPoints.length >= 2) {
          drawDottedArc(traj.flattestPoints, colorGhostOpaque, colorGhostTransparent, true);
        }
        if (showSteepest && traj.steepestPoints && traj.steepestPoints.length >= 2) {
          drawDottedArc(traj.steepestPoints, colorGhostOpaque, colorGhostTransparent, true);
        }
      }

      // Trajectory Modulation Guide Rail:
      // Dotted vertical rail at the 2D average position with optimal detent notch (green dot) and clamped slider pip (white dot).
      // Strictly hidden when using analog trigger pull, charging over time, aiming wall clear, or projectile vomit
      const isVomitAim = Boolean(
        character?.isVomitAiming ||
        (character as any)?.isChargingVomit ||
        (character as any)?.isHoldingVomitRelease
      );
      const rail = (character && !isWallClearAim && !isTriggerPull && !isCharging && !isVomitAim)
        ? TrajectoryRenderer.calculateMidpointRail(character, arena, traj, ppu, hoverScale)
        : null;
      if (rail) {
        const { midScreenX, lowScreenY, highScreenY, lineDy, lineLen, effScreenY } = rail;

        ctx.save();

        // 1. Dotted vertical rail from highest peak to lowest peak
        ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
        ctx.lineWidth = 1.8;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(midScreenX, highScreenY);
        ctx.lineTo(midScreenX, lowScreenY);
        ctx.stroke();

        // Highest and lowest peak markers: subtle end-cap ticks
        ctx.setLineDash([]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
        ctx.lineWidth = 1.6;
        const cap = 4;
        ctx.beginPath();
        ctx.moveTo(midScreenX - cap, highScreenY);
        ctx.lineTo(midScreenX + cap, highScreenY);
        ctx.moveTo(midScreenX - cap, lowScreenY);
        ctx.lineTo(midScreenX + cap, lowScreenY);
        ctx.stroke();

        // 2. Optimal Detent Point (least energy trajectory pip on the rail) and active slider pip
        if (lineLen > 2) {
          const curRatio = character?.savedArcRatio ?? character?.throwModule?.savedArcRatio ?? (traj as any)?.savedArcRatio ?? 0.0;
          ctx.setLineDash([]);

          // Visual marker pip left behind at the most energy-efficient trajectory point (green dot)
          ctx.beginPath();
          ctx.arc(midScreenX, effScreenY, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = "#22c55e";
          ctx.shadowColor = "#22c55e";
          ctx.shadowBlur = 6;
          ctx.fill();
          ctx.shadowBlur = 0;

          // Active slider pip at user's current trajectory height (smoothly slides without snapping) (white dot)
          const projX = midScreenX;
          const projY = lowScreenY + curRatio * lineDy;

          ctx.beginPath();
          ctx.arc(projX, projY, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = "#ffffff";
          ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
          ctx.shadowBlur = 4;
          ctx.fill();
          ctx.shadowBlur = 0;
        }

        ctx.restore();
      }
    }

    // Render active trajectory arc
    drawDottedArc(points, colorOpaque, colorTransparent, false);

    // Direct ground sightline from the object's ground position to the target's ground position:
    // Dots share the exact same sizing and layer transparency as the corresponding points along the arc.
    if (traj.launchPos && traj.landPoint && !(traj as any).isGroundShove) {
      const startX = traj.launchPos.x;
      const startY = traj.launchPos.y;
      const endX = traj.landPoint.x;
      const endY = traj.landPoint.y;

      const lineDx = endX - startX;
      const lineDy = endY - startY;
      const lineDist2D = Math.hypot(lineDx, lineDy);

      if (lineDist2D > 0.3) {
        const straightDotSpacing = base3DSpacing * 1.05;
        const totalStraightDots = Math.floor(lineDist2D / straightDotSpacing);

        for (let d = 1; d <= totalStraightDots; d++) {
          const frac = d / (totalStraightDots + 1);
          const ptX = startX + lineDx * frac;
          const ptY = startY + lineDy * frac;

          const ptScreenX = ptX * ppu;
          const ptScreenY = ptY * ppu;

          // Sample corresponding arc flight altitude at this fraction
          const flightT = frac * (traj.flightTime ?? 1.0);
          const arcZ = traj.launchVel
            ? Math.max(0, traj.launchPos.z + traj.launchVel.vz * flightT - 0.5 * arena.gravity * flightT * flightT)
            : 0;

          // Transparent where above Layer 1, opaque within Layer 1
          const isLayer2 = arcZ >= layer2Threshold;
          ctx.fillStyle = isLayer2 ? colorTransparent : colorOpaque;

          // Dots match the exact same size as the arc line
          const altRatio = Math.max(0, arcZ) / Math.max(0.1, arena.wallHeight);
          const straightRadius = useBigger ? (baseRadius * (1.0 + altRatio * 0.75)) : baseRadius;

          ctx.beginPath();
          ctx.arc(ptScreenX, ptScreenY, straightRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    ctx.shadowBlur = 0;

    // Impact or Landing Marker:
    // Matches the exact collider footprint size of the held object so the player can visualize if it will fit!
    const finalPt = points[points.length - 1];
    const targetRadius = (traj.colliderRadius ?? 0.35) * ppu;

    const drawColliderFootprint = (x: number, y: number) => {
      ctx.beginPath();
      if (traj.visualShape === "box") {
        const sz = targetRadius * 2;
        const cr = Math.max(3, targetRadius * 0.16);
        if (ctx.roundRect) {
          ctx.roundRect(x - targetRadius, y - targetRadius, sz, sz, cr);
        } else {
          ctx.rect(x - targetRadius, y - targetRadius, sz, sz);
        }
      } else {
        ctx.arc(x, y, targetRadius, 0, Math.PI * 2);
      }
    };

    let finalHitX = traj.landPoint.x * ppu;
    let finalGroundY = traj.landPoint.y * ppu;

    if (traj.isBlockedByWall) {
      // Wall Collision: Show exact collider footprint at collision point in dashed red, with a central red X
      const impX = finalPt.x * ppu;
      const impY = (finalPt.y - finalPt.z * hoverScale) * ppu;
      const groundImpY = finalPt.y * ppu;
      finalHitX = impX;
      finalGroundY = groundImpY;

      // If elevated hit above ground, draw vertical altitude connector line from ground up to hit
      if (hoverScale > 0 && finalPt.z > 0.05) {
        ctx.save();
        ctx.strokeStyle = "rgba(239, 68, 68, 0.5)";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(impX, groundImpY);
        ctx.lineTo(impX, impY);
        ctx.stroke();
        ctx.restore();
      }

      ctx.save();
      ctx.strokeStyle = "#ef4444";
      ctx.fillStyle = "rgba(239, 68, 68, 0.25)";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([4, 3]);
      drawColliderFootprint(impX, impY);
      ctx.fill();
      ctx.stroke();

      // Red Impact X at center
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2.5;
      ctx.setLineDash([]);
      const sz = Math.min(8, targetRadius * 0.55);
      ctx.beginPath();
      ctx.moveTo(impX - sz, impY - sz);
      ctx.lineTo(impX + sz, impY + sz);
      ctx.moveTo(impX + sz, impY - sz);
      ctx.lineTo(impX - sz, impY + sz);
      ctx.stroke();
      ctx.restore();
    } else if (traj.isLandingOnWallTop) {
      // Landing Target on Wall Top (Layer 2: semi-transparent, exact collider footprint size)
      const landX = traj.landPoint.x * ppu;
      const landZ = traj.landPoint.z ?? arena.wallHeight;
      const landY = (traj.landPoint.y - landZ * hoverScale) * ppu;
      const groundLandY = traj.landPoint.y * ppu;
      finalHitX = landX;
      finalGroundY = landY;

      // Vertical altitude connector from ground up to elevated wall top
      if (hoverScale > 0) {
        ctx.save();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.5)";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(landX, groundLandY);
        ctx.lineTo(landX, landY);
        ctx.stroke();
        ctx.restore();
      }

      // 1. Mask footprint fill to top of wall squares (unless landing on an airborne entity or outside walls)
      if (traj.targetObject || landZ > arena.wallHeight + 0.05 || (!arena.walls.some((w) => traj.landPoint.x >= w.x && traj.landPoint.x <= w.x + w.width && traj.landPoint.y >= w.y && traj.landPoint.y <= w.y + w.height))) {
        ctx.fillStyle = "rgba(56, 189, 248, 0.25)";
        ctx.beginPath();
        drawColliderFootprint(landX, landY);
        ctx.fill();
      } else {
        ctx.save();
        ctx.beginPath();
        for (const wall of arena.walls) {
          const baseX = wall.x * ppu;
          const topY = (wall.y - wall.wallHeight * hoverScale) * ppu;
          ctx.rect(baseX, topY, wall.width * ppu, wall.height * ppu);
        }
        ctx.clip();

        ctx.fillStyle = "rgba(56, 189, 248, 0.25)";
        ctx.beginPath();
        drawColliderFootprint(landX, landY);
        ctx.fill();
        ctx.restore(); // restores clip
      }

      // 2. Unmasked outline and central pinpoint
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([]);
      ctx.beginPath();
      drawColliderFootprint(landX, landY);
      ctx.stroke();

      // Central pinpoint dot
      ctx.beginPath();
      ctx.arc(landX, landY, Math.min(4, targetRadius * 0.22), 0, Math.PI * 2);
      ctx.fillStyle = "rgba(56, 189, 248, 0.95)";
      ctx.fill();
      ctx.restore();
    } else {
      // Landing Target on Ground (Layer 1: exact collider footprint size)
      const landX = traj.landPoint.x * ppu;
      const landY = traj.landPoint.y * ppu;
      finalHitX = landX;
      finalGroundY = landY;

      // Do not draw landing footprint if it overlaps the thrower character (e.g. held position or proximity cancel zone)
      const distToChar = character
        ? Math.hypot(traj.landPoint.x - character.position.x, traj.landPoint.y - character.position.y)
        : Infinity;
      const minDrawDist = (traj as any).isGroundShove
        ? 0.05
        : (character
          ? (character.colliderRadius ?? 0.35) + (traj.colliderRadius ?? 0.26) + 0.15
          : 0);

      if (distToChar >= minDrawDist) {
        ctx.save();
        ctx.strokeStyle = "#22c55e";
        ctx.fillStyle = "rgba(34, 197, 94, 0.25)";
        ctx.lineWidth = 2.2;
        ctx.setLineDash([]);
        drawColliderFootprint(landX, landY);
        ctx.fill();
        ctx.stroke();

        // Central pinpoint dot
        ctx.beginPath();
        ctx.arc(landX, landY, Math.min(4, targetRadius * 0.22), 0, Math.PI * 2);
        ctx.fillStyle = "#22c55e";
        ctx.fill();
        ctx.restore();
      }
    }

    // Aim Cursor & Target Reticle:
    // ALWAYS render a target reticle exactly where the player's cursor is on the screen!
    if (aimTarget) {
      const cursorX = aimTarget.x * ppu;
      const cursorY = aimTarget.y * ppu;

      const isLocked = Boolean(traj.lockedTargetPos);



      // If cursor is beyond the clamped throw distance, draw a subtle dashed sightline from landing target to cursor
      const distToCursor = Math.hypot(cursorX - finalHitX, cursorY - finalGroundY) / ppu;
      const isCursorAtChar = character ? (Math.hypot(cursorX - character.position.x * ppu, cursorY - (character.position.y - (character.position.z >= arena.wallHeight - 0.05 ? arena.wallHeight * (arena.visualAltitudeScale ?? 0.5) : 0)) * ppu) / ppu < 0.6) : false;
      if (distToCursor > 0.25 && !isLocked && !isCursorAtChar) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(finalHitX, finalGroundY);
        ctx.lineTo(cursorX, cursorY);
        ctx.strokeStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.45)`;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([3, 4]);
        ctx.stroke();
        ctx.restore();
      }

      // ALWAYS draw the player's aim reticle at the exact cursor position!
      const reticleColor = (isLocked && isSnapped) ? "#22c55e" : playerHex;
      const isRawMode = Boolean(character && (character as any).effectiveAimInputMode === "rawVector");
      if (isRawMode && character) {
        const originEnt = (
          character.telekineticTarget &&
          character.isTelekineticObjectControl &&
          !character.heldObject &&
          !character.grappledTarget
        ) ? character.telekineticTarget : character;
        const hoverScale = (viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both")
          ? viewSettings.visualAltitudeScale : 0;
        const originScreenX = originEnt.position.x * ppu;
        const originScreenY = (originEnt.position.y - (originEnt.position.z ?? 0) * hoverScale) * ppu;
        const originPad = Math.max(14, (originEnt.colliderRadius || 0.35) * ppu + 6);
        this.drawAimReticle(cursorX, cursorY, reticleColor, isLocked, "rawVector", originScreenX, originScreenY, originPad);
      } else {
        this.drawAimReticle(cursorX, cursorY, reticleColor, isLocked, "cursor");
      }
    }

    ctx.restore();
  }

  /**
   * Draws a precision aim reticle / crosshair at the cursor position
   */
  public drawAimReticle(
    screenX: number,
    screenY: number,
    color = "#ffffff",
    isLocked = false,
    aimMode: "cursor" | "rawVector" = "cursor",
    originScreenX?: number,
    originScreenY?: number,
    originPaddingPx: number = 18
  ): void {
    const ctx = this.ctx;
    ctx.save();

    if (aimMode === "rawVector") {
      const hasOrigin = originScreenX !== undefined && originScreenY !== undefined;
      const dx = hasOrigin ? (screenX - originScreenX!) : 1;
      const dy = hasOrigin ? (screenY - originScreenY!) : 0;
      const dist = hasOrigin ? Math.hypot(dx, dy) : 0;
      const angle = dist > 1 ? Math.atan2(dy, dx) : 0;

      // Faint dotted tether from character / telekinetic origin to cursor
      if (hasOrigin && dist > originPaddingPx + 14) {
        const ux = dx / dist;
        const uy = dy / dist;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(originScreenX! + ux * originPaddingPx, originScreenY! + uy * originPaddingPx);
        ctx.lineTo(screenX - ux * 12, screenY - uy * 12);
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = 1.6;
        ctx.lineCap = "round";
        ctx.setLineDash([2, 5]);
        ctx.stroke();
        ctx.restore();
      }

      ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
      ctx.shadowBlur = 4;

      if (color === "#ef4444") {
        // Cancel deadzone diamond with red X
        const r = 8;
        ctx.beginPath();
        ctx.moveTo(screenX, screenY - r);
        ctx.lineTo(screenX + r, screenY);
        ctx.lineTo(screenX, screenY + r);
        ctx.lineTo(screenX - r, screenY);
        ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(screenX - 4.5, screenY - 4.5);
        ctx.lineTo(screenX + 4.5, screenY + 4.5);
        ctx.moveTo(screenX + 4.5, screenY - 4.5);
        ctx.lineTo(screenX - 4.5, screenY + 4.5);
        ctx.lineWidth = 2.0;
        ctx.stroke();
      } else {
        // Directional rotated diamond + outward vector chevron
        ctx.save();
        ctx.translate(screenX, screenY);
        ctx.rotate(angle);

        const r = isLocked ? 7.5 : 6;
        ctx.beginPath();
        ctx.moveTo(r, 0);
        ctx.lineTo(0, r);
        ctx.lineTo(-r, 0);
        ctx.lineTo(0, -r);
        ctx.closePath();
        ctx.strokeStyle = color;
        ctx.lineWidth = isLocked ? 2.2 : 1.7;
        ctx.stroke();

        // Outward directional chevron arrowhead
        const chevBack = isLocked ? 5 : 4.5;
        const chevTip = isLocked ? 12 : 10.5;
        const chevSpread = isLocked ? 5 : 4.5;
        ctx.beginPath();
        ctx.moveTo(chevBack, -chevSpread);
        ctx.lineTo(chevTip, 0);
        ctx.lineTo(chevBack, chevSpread);
        ctx.strokeStyle = color;
        ctx.lineWidth = isLocked ? 2.4 : 1.9;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();

        // Center pip
        ctx.beginPath();
        ctx.arc(0, 0, isLocked ? 2.3 : 1.9, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.restore();
      }

      if (isLocked) {
        const bsz = 14;
        const blen = 5;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(screenX - bsz + blen, screenY - bsz);
        ctx.lineTo(screenX - bsz, screenY - bsz);
        ctx.lineTo(screenX - bsz, screenY - bsz + blen);
        ctx.moveTo(screenX + bsz - blen, screenY - bsz);
        ctx.lineTo(screenX + bsz, screenY - bsz);
        ctx.lineTo(screenX + bsz, screenY - bsz + blen);
        ctx.moveTo(screenX - bsz + blen, screenY + bsz);
        ctx.lineTo(screenX - bsz, screenY + bsz);
        ctx.lineTo(screenX - bsz, screenY + bsz - blen);
        ctx.moveTo(screenX + bsz - blen, screenY + bsz);
        ctx.lineTo(screenX + bsz, screenY + bsz);
        ctx.lineTo(screenX + bsz, screenY + bsz - blen);
        ctx.stroke();
      }

      ctx.restore();
      return;
    }

    ctx.shadowColor = "rgba(0, 0, 0, 0.85)";
    ctx.shadowBlur = 4;

    // Reticle circle
    const reticleRadius = isLocked ? 10 : 8;
    ctx.beginPath();
    ctx.arc(screenX, screenY, reticleRadius, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = isLocked ? 2.4 : 1.8;
    ctx.stroke();

    // Cancel icon inside circle when in throw cancel deadzone
    if (color === "#ef4444") {
      ctx.beginPath();
      ctx.moveTo(screenX - 5, screenY - 5);
      ctx.lineTo(screenX + 5, screenY + 5);
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2.0;
      ctx.stroke();
    }

    // 4 Crosshair ticks extending outward
    const tickInner = reticleRadius + 2;
    const tickOuter = tickInner + (isLocked ? 6 : 5);
    ctx.beginPath();
    // Top
    ctx.moveTo(screenX, screenY - tickInner);
    ctx.lineTo(screenX, screenY - tickOuter);
    // Bottom
    ctx.moveTo(screenX, screenY + tickInner);
    ctx.lineTo(screenX, screenY + tickOuter);
    // Left
    ctx.moveTo(screenX - tickInner, screenY);
    ctx.lineTo(screenX - tickOuter, screenY);
    // Right
    ctx.moveTo(screenX + tickInner, screenY);
    ctx.lineTo(screenX + tickOuter, screenY);
    ctx.strokeStyle = color;
    ctx.lineWidth = isLocked ? 2.4 : 1.8;
    ctx.stroke();

    // Corner lock brackets if auto-locked
    if (isLocked) {
      const bsz = 14;
      const blen = 5;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      // Top-Left
      ctx.moveTo(screenX - bsz + blen, screenY - bsz);
      ctx.lineTo(screenX - bsz, screenY - bsz);
      ctx.lineTo(screenX - bsz, screenY - bsz + blen);
      // Top-Right
      ctx.moveTo(screenX + bsz - blen, screenY - bsz);
      ctx.lineTo(screenX + bsz, screenY - bsz);
      ctx.lineTo(screenX + bsz, screenY - bsz + blen);
      // Bottom-Left
      ctx.moveTo(screenX - bsz + blen, screenY + bsz);
      ctx.lineTo(screenX - bsz, screenY + bsz);
      ctx.lineTo(screenX - bsz, screenY + bsz - blen);
      // Bottom-Right
      ctx.moveTo(screenX + bsz - blen, screenY + bsz);
      ctx.lineTo(screenX + bsz, screenY + bsz);
      ctx.lineTo(screenX + bsz, screenY + bsz - blen);
      ctx.stroke();
    }

    // Center pinpoint dot
    ctx.beginPath();
    ctx.arc(screenX, screenY, isLocked ? 2.5 : 2.0, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();

    ctx.restore();
  }

  /**
   * Draws an offset threshold circle around the cursor while pushing the joystick:
   * center is offset by the joystick's opposite value, and radius scales with the boost threshold.
   */
  public drawCursorBoostCircle(
    screenX: number,
    screenY: number,
    stickX: number,
    stickY: number,
    threshold: number,
    isBoosted: boolean,
    color = "#ffffff"
  ): void {
    const ctx = this.ctx;
    const scalePx = 44;
    const centerX = screenX - stickX * scalePx;
    const centerY = screenY - stickY * scalePx;
    const radiusPx = Math.max(6, threshold * scalePx);

    ctx.save();

    // Subtle tether from offset neutral origin to current cursor
    ctx.beginPath();
    ctx.moveTo(centerX, centerY);
    ctx.lineTo(screenX, screenY);
    ctx.strokeStyle = isBoosted ? "rgba(56, 189, 248, 0.45)" : "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Small neutral-origin dot at the offset circle center
    ctx.beginPath();
    ctx.arc(centerX, centerY, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = isBoosted ? "rgba(56, 189, 248, 0.75)" : "rgba(255, 255, 255, 0.35)";
    ctx.fill();

    // Offset threshold circle
    ctx.beginPath();
    ctx.arc(centerX, centerY, radiusPx, 0, Math.PI * 2);
    if (isBoosted) {
      ctx.shadowColor = "rgba(56, 189, 248, 0.7)";
      ctx.shadowBlur = 8;
      ctx.strokeStyle = "#38bdf8";
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 2.2;
    } else {
      ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
      ctx.shadowBlur = 3;
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.48;
      ctx.lineWidth = 1.6;
    }
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Draws a ballistic bullet trajectory preview arc from the gun's hypothetical firing position
   * to its predicted ground, wall, or entity impact point.
   */
  public drawGunTrajectory(
    traj: TrajectoryCalculation,
    ppu: number,
    viewSettings: ViewSettings,
    color = "#f59e0b"
  ): void {
    if (!traj.points || traj.points.length < 2) return;

    const ctx = this.ctx;
    const hoverScale =
      viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both"
        ? viewSettings.visualAltitudeScale
        : 0;

    const pts = traj.points;
    const p0 = pts[0];
    const endPt = pts[pts.length - 1];
    const impactColor = traj.isBlockedByWall ? "#ef4444" : color;

    ctx.save();

    // 1. Subtle ground-plane shadow line under the bullet arc
    if (hoverScale > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p0.x * ppu, p0.y * ppu);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x * ppu, pts[i].y * ppu);
      }
      ctx.strokeStyle = "rgba(15, 23, 42, 0.7)";
      ctx.globalAlpha = 0.25;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([3, 4]);
      ctx.stroke();
      ctx.restore();
    }

    // 2. Main elevated 3D bullet trajectory arc (crisp dark backing + foreground stroke, zero shadowBlur)
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(p0.x * ppu, (p0.y - p0.z * hoverScale) * ppu);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i].x * ppu, (pts[i].y - pts[i].z * hoverScale) * ppu);
    }
    ctx.lineCap = "round";
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
    ctx.lineWidth = 3.2;
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 1.9;
    ctx.stroke();
    ctx.restore();

    // 3. Hypothetical muzzle origin ring
    const startX = p0.x * ppu;
    const startY = (p0.y - p0.z * hoverScale) * ppu;
    ctx.save();
    ctx.beginPath();
    ctx.arc(startX, startY, 3.2, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // 4. Vertical drop line if impact occurs above ground (e.g., wall face/roof or entity)
    const endX = endPt.x * ppu;
    const endGroundY = endPt.y * ppu;
    const endScreenY = (endPt.y - endPt.z * hoverScale) * ppu;
    if (hoverScale > 0 && endPt.z > 0.05) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(endX, endScreenY);
      ctx.lineTo(endX, endGroundY);
      ctx.strokeStyle = impactColor;
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([2, 2]);
      ctx.stroke();
      ctx.restore();
    }

    // 5. Predicted impact marker
    ctx.save();
    ctx.beginPath();
    ctx.arc(endX, endScreenY, 4.5, 0, Math.PI * 2);
    ctx.strokeStyle = impactColor;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(endX, endScreenY, 2.0, 0, Math.PI * 2);
    ctx.fillStyle = impactColor;
    ctx.globalAlpha = 0.9;
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  /**
   * Draws the max-magnitude circular boundary around the character for Mouse Stick mode
   * (plus a compact prompt pill when pointer lock is not yet active).
   */
  public drawMouseStickOverlay(
    centerX: number,
    centerY: number,
    radiusPx: number,
    state: NonNullable<ActiveAimCursor["mouseStickVisual"]>
  ): void {
    const ctx = this.ctx;
    ctx.save();

    ctx.beginPath();
    ctx.arc(centerX, centerY, radiusPx, 0, Math.PI * 2);
    ctx.setLineDash([2, 6]);
    ctx.lineCap = "round";
    ctx.lineWidth = 1.3;
    if (state.isAimMode) {
      ctx.strokeStyle = "rgba(245, 158, 11, 0.42)";
    } else if (state.isWalkHeld) {
      ctx.strokeStyle = "rgba(52, 211, 153, 0.34)";
    } else {
      ctx.strokeStyle = "rgba(56, 189, 248, 0.24)";
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // Pointer-lock prompt pill below circle when unlocked
    if (!state.isPointerLocked) {
      const label = "Click arena to lock mouse";
      ctx.font = "600 10px Inter, system-ui, sans-serif";
      const textW = ctx.measureText(label).width;
      const pillW = textW + 14;
      const pillH = 18;
      const pillX = centerX - pillW / 2;
      const pillY = centerY + radiusPx + 8;

      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 6);
      ctx.fillStyle = "rgba(15, 23, 42, 0.84)";
      ctx.fill();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#e2e8f0";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, centerX, pillY + pillH / 2 + 0.5);
    }

    ctx.restore();
  }

  /**
   * Draws either the MOVE cursor (character-to-cursor steering leash + glowing circular orb)
   * or the AIM cursor (floating precision crosshair + active lock-on corner brackets),
   * with no text labels.
   */
  public drawMouseStickCursor(
    screenX: number,
    screenY: number,
    kind: "move" | "aim",
    isActive: boolean,
    color: string,
    originScreenX?: number,
    originScreenY?: number,
    originPadPx: number = 18,
    isWalkHeld: boolean = false
  ): void {
    const ctx = this.ctx;
    ctx.save();

    if (kind === "move") {
      // Character-to-cursor steering leash
      if (originScreenX !== undefined && originScreenY !== undefined) {
        const dx = screenX - originScreenX;
        const dy = screenY - originScreenY;
        const dist = Math.hypot(dx, dy);
        if (dist > originPadPx + 8) {
          const ux = dx / dist;
          const uy = dy / dist;
          const sx = originScreenX + ux * originPadPx;
          const sy = originScreenY + uy * originPadPx;
          const ex = screenX - ux * 8;
          const ey = screenY - uy * 8;

          ctx.save();
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(ex, ey);
          ctx.lineCap = "round";
          if (isActive) {
            const grad = ctx.createLinearGradient(sx, sy, ex, ey);
            grad.addColorStop(0, "rgba(255, 255, 255, 0.08)");
            grad.addColorStop(1, color);
            ctx.strokeStyle = grad;
            ctx.globalAlpha = isWalkHeld ? 0.85 : 0.48;
            ctx.lineWidth = isWalkHeld ? 2.2 : 1.4;
          } else {
            ctx.setLineDash([3, 5]);
            ctx.strokeStyle = color;
            ctx.globalAlpha = isWalkHeld ? 0.32 : 0.18;
            ctx.lineWidth = 1.2;
          }
          ctx.stroke();
          ctx.restore();
        }
      }

      ctx.globalAlpha = isActive ? 1.0 : 0.42;
      if (isActive) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(screenX, screenY, 12.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.14;
        ctx.fill();
        ctx.globalAlpha = 0.9;
        ctx.shadowColor = color;
        ctx.shadowBlur = 10;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      ctx.shadowColor = isActive ? color : "rgba(0, 0, 0, 0.8)";
      ctx.shadowBlur = isActive ? 6 : 2;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;

      ctx.beginPath();
      ctx.arc(screenX, screenY, isActive ? 6.5 : 5.2, 0, Math.PI * 2);
      ctx.lineWidth = isActive ? 2.2 : 1.3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(screenX, screenY, isActive ? 2.6 : 1.8, 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Floating precision crosshair + active lock-on corner brackets (no tether line)
      ctx.globalAlpha = isActive ? 1.0 : 0.42;
      ctx.shadowColor = isActive ? color : "rgba(0, 0, 0, 0.8)";
      ctx.shadowBlur = isActive ? 9 : 2;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const tIn = 3.5;
      const tOut = isActive ? 10.5 : 8.0;
      ctx.beginPath();
      ctx.moveTo(screenX, screenY - tIn);
      ctx.lineTo(screenX, screenY - tOut);
      ctx.moveTo(screenX, screenY + tIn);
      ctx.lineTo(screenX, screenY + tOut);
      ctx.moveTo(screenX - tIn, screenY);
      ctx.lineTo(screenX - tOut, screenY);
      ctx.moveTo(screenX + tIn, screenY);
      ctx.lineTo(screenX + tOut, screenY);
      ctx.lineWidth = isActive ? 2.1 : 1.3;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(screenX, screenY, 1.7, 0, Math.PI * 2);
      ctx.fill();

      if (isActive) {
        const b = 12;
        const arm = 4.5;
        ctx.beginPath();
        // Top-left
        ctx.moveTo(screenX - b, screenY - b + arm);
        ctx.lineTo(screenX - b, screenY - b);
        ctx.lineTo(screenX - b + arm, screenY - b);
        // Top-right
        ctx.moveTo(screenX + b - arm, screenY - b);
        ctx.lineTo(screenX + b, screenY - b);
        ctx.lineTo(screenX + b, screenY - b + arm);
        // Bottom-right
        ctx.moveTo(screenX + b, screenY + b - arm);
        ctx.lineTo(screenX + b, screenY + b);
        ctx.lineTo(screenX + b - arm, screenY + b);
        // Bottom-left
        ctx.moveTo(screenX - b + arm, screenY + b);
        ctx.lineTo(screenX - b, screenY + b);
        ctx.lineTo(screenX - b, screenY + b - arm);
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}
