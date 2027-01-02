import type { Arena } from "../Arena.js";
import type { Vector3D } from "../GameObject.js";

/**
 * Pure local 3D line-of-sight checks against the Arena's height-extruded tile grid.
 * Uses a fast 2D DDA grid traversal (Amanatides & Woo) checking the ray's minimum Z
 * across each visited wall tile against that tile's physical wallHeight.
 */
export class LineOfSight3D {
  /**
   * Returns true if the 3D line segment from (x0, y0, z0) to (x1, y1, z1)
   * does not intersect any wall volume (z < wallHeight) inside `arena`.
   */
  public static isSegmentClear3D(
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    arena: Arena
  ): boolean {
    const ts = arena.tileSize || 1;
    const cols = arena.cols;
    const rows = arena.rows;
    if (cols <= 0 || rows <= 0) return true;

    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;

    let c = Math.floor(x0 / ts);
    let r = Math.floor(y0 / ts);
    const endC = Math.floor(x1 / ts);
    const endR = Math.floor(y1 / ts);

    const tileGrid = arena.tileGrid;
    const getWallHeightAtCell = (cc: number, rr: number): number => {
      if (cc < 0 || cc >= cols || rr < 0 || rr >= rows) return 0;
      const row = tileGrid[rr];
      if (!row || row[cc] === 0) return 0;
      const w = arena.getWallAt((cc + 0.5) * ts, (rr + 0.5) * ts);
      return w ? w.wallHeight : arena.wallHeight;
    };

    // Fast path when both endpoints sit in the same grid cell
    if (c === endC && r === endR) {
      const wh = getWallHeightAtCell(c, r);
      if (wh <= 0) return true;
      return Math.min(z0, z1) >= wh - 1e-3;
    }

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;

    const invAbsDx = Math.abs(dx) > 1e-8 ? 1 / Math.abs(dx) : Infinity;
    const invAbsDy = Math.abs(dy) > 1e-8 ? 1 / Math.abs(dy) : Infinity;

    const tDeltaX = stepX !== 0 ? ts * invAbsDx : Infinity;
    const tDeltaY = stepY !== 0 ? ts * invAbsDy : Infinity;

    let tMaxX = Infinity;
    if (stepX > 0) {
      tMaxX = ((c + 1) * ts - x0) * invAbsDx;
    } else if (stepX < 0) {
      tMaxX = (x0 - c * ts) * invAbsDx;
    }

    let tMaxY = Infinity;
    if (stepY > 0) {
      tMaxY = ((r + 1) * ts - y0) * invAbsDy;
    } else if (stepY < 0) {
      tMaxY = (y0 - r * ts) * invAbsDy;
    }

    let tEnter = 0;
    const maxSteps = cols + rows + 4;

    for (let step = 0; step < maxSteps; step++) {
      const tNext = Math.min(tMaxX, tMaxY);
      const tExit = Math.min(1, tNext);

      const wh = getWallHeightAtCell(c, r);
      if (wh > 0) {
        const tA = Math.max(0, tEnter);
        const tB = Math.max(tA, tExit);
        const isGrazingEndpoint = tB - tA <= 1e-4 && tA >= 1 - 1e-4;
        if (!isGrazingEndpoint) {
          const zA = z0 + tA * dz;
          const zB = z0 + tB * dz;
          if (Math.min(zA, zB) < wh - 1e-3) {
            return false;
          }
        }
      }

      if (tNext >= 1 || (c === endC && r === endR)) {
        break;
      }

      if (tMaxX < tMaxY) {
        tEnter = tMaxX;
        tMaxX += tDeltaX;
        c += stepX;
      } else {
        tEnter = tMaxY;
        tMaxY += tDeltaY;
        r += stepY;
      }
    }

    return true;
  }

  /**
   * Returns true if a 3D ray from the viewer's center reaches the target's center
   * OR (when `useColliderSamples` is true) any sampled extreme on the target's collider.
   */
  public static canSeeObject3D(
    viewerPos: Vector3D,
    viewerRadius: number,
    targetPos: Vector3D,
    targetRadius: number,
    arena: Arena,
    useColliderSamples: boolean = true
  ): boolean {
    const vR = Math.max(0.1, viewerRadius);
    const tR = Math.max(0.05, targetRadius);

    const vx = viewerPos.x;
    const vy = viewerPos.y;
    const vz = viewerPos.z + vR;

    const tx = targetPos.x;
    const ty = targetPos.y;
    const tzBase = targetPos.z;
    const tzMid = tzBase + tR;

    // 1. Center-to-center fast path
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx, ty, tzMid, arena)) {
      return true;
    }

    if (!useColliderSamples) {
      return false;
    }

    const r = tR * 0.94;
    const dx = tx - vx;
    const dy = ty - vy;
    const dist = Math.hypot(dx, dy);
    const ux = dist > 1e-5 ? dx / dist : 1;
    const uy = dist > 1e-5 ? dy / dist : 0;
    const px = -uy;
    const py = ux;

    const tzTop = tzBase + tR * 1.94;
    const tzShoulder = tzBase + tR * 1.85;
    const tzBottom = tzBase + tR * 0.08;

    // 2. Top center (peeking over low walls)
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx, ty, tzTop, arena)) return true;

    // 3. Left & right silhouette edges (mid & upper)
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx + px * r, ty + py * r, tzMid, arena)) return true;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx - px * r, ty - py * r, tzMid, arena)) return true;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx + px * r, ty + py * r, tzShoulder, arena)) return true;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx - px * r, ty - py * r, tzShoulder, arena)) return true;

    // 4. Near face (mid & upper)
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx - ux * r, ty - uy * r, tzMid, arena)) return true;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx - ux * r, ty - uy * r, tzShoulder, arena)) return true;

    // 5. 45-degree front-left & front-right edges (large colliders peeking around wall corners)
    const invSqrt2 = Math.SQRT1_2;
    const fLx = (-ux + px) * invSqrt2 * r;
    const fLy = (-uy + py) * invSqrt2 * r;
    const fRx = (-ux - px) * invSqrt2 * r;
    const fRy = (-uy - py) * invSqrt2 * r;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx + fLx, ty + fLy, tzMid, arena)) return true;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx + fRx, ty + fRy, tzMid, arena)) return true;

    // 6. Bottom center (visible underneath gap/overhang if elevated)
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx, ty, tzBottom, arena)) return true;

    return false;
  }

  /**
   * Fast 2-ray check (center + top) used for predictive lookahead on fast-moving entities.
   */
  public static canSeeObjectFast3D(
    viewerPos: Vector3D,
    viewerRadius: number,
    targetPos: Vector3D,
    targetRadius: number,
    arena: Arena
  ): boolean {
    const vR = Math.max(0.1, viewerRadius);
    const tR = Math.max(0.05, targetRadius);
    const vx = viewerPos.x;
    const vy = viewerPos.y;
    const vz = viewerPos.z + vR;
    const tx = targetPos.x;
    const ty = targetPos.y;
    const tzMid = targetPos.z + tR;
    if (LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx, ty, tzMid, arena)) return true;
    const tzTop = targetPos.z + tR * 1.94;
    return LineOfSight3D.isSegmentClear3D(vx, vy, vz, tx, ty, tzTop, arena);
  }
}
