import type { Arena } from "../../engine/Arena.js";
import type { Vector2D } from "../../engine/GameObject.js";
import type { CanvasViewport } from "../../ui/InputManager.js";

export interface RawStickViewportProjection {
  x: number;
  y: number;
  deflected: boolean;
  dirX: number;
  dirY: number;
  deflection: number;
  edgeDist: number;
}

function getClampedViewportBounds(
  vp: CanvasViewport | null | undefined,
  arena: Arena | null | undefined,
  marginPx: number = 10
): { minX: number; maxX: number; minY: number; maxY: number } {
  const arenaMargin = marginPx > 0 ? 0.1 : 0;
  let minX = arenaMargin;
  let maxX = Math.max(minX, (arena ? arena.width : 1e6) - arenaMargin);
  let minY = arenaMargin;
  let maxY = Math.max(minY, (arena ? arena.height : 1e6) - arenaMargin);

  if (vp && vp.scale > 0.0001 && vp.width > 0 && vp.height > 0) {
    const insetX = Math.min(marginPx, vp.width * 0.25) / vp.scale;
    const insetY = Math.min(marginPx, vp.height * 0.25) / vp.scale;
    const viewMinX = (vp.x - vp.offsetX) / vp.scale + insetX;
    const viewMaxX = (vp.x + vp.width - vp.offsetX) / vp.scale - insetX;
    const viewMinY = (vp.y - vp.offsetY) / vp.scale + insetY;
    const viewMaxY = (vp.y + vp.height - vp.offsetY) / vp.scale - insetY;

    minX = Math.max(minX, viewMinX);
    maxX = Math.min(maxX, viewMaxX);
    minY = Math.max(minY, viewMinY);
    maxY = Math.min(maxY, viewMaxY);
  }

  if (minX > maxX) {
    const midX = (minX + maxX) * 0.5;
    minX = midX;
    maxX = midX;
  }
  if (minY > maxY) {
    const midY = (minY + maxY) * 0.5;
    minY = midY;
    maxY = midY;
  }

  return { minX, maxX, minY, maxY };
}

function rayDistanceToBounds(
  ox: number,
  oy: number,
  ux: number,
  uy: number,
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
): number {
  const tx = ux > 1e-6
    ? (bounds.maxX - ox) / ux
    : (ux < -1e-6 ? (bounds.minX - ox) / ux : Infinity);
  const ty = uy > 1e-6
    ? (bounds.maxY - oy) / uy
    : (uy < -1e-6 ? (bounds.minY - oy) / uy : Infinity);
  const minT = Math.min(tx, ty);
  if (!Number.isFinite(minT)) return 12.0;
  return Math.max(0, minT);
}

/**
 * Warps the circular joystick input domain directly onto the rectangular visible viewport
 * centered at `origin`, so 100% stick deflection in any angle reaches the screen edge/corner.
 */
export function projectStickToViewportEdge(
  origin: Vector2D,
  stick: Vector2D | null | undefined,
  vp: CanvasViewport | null | undefined,
  arena: Arena | null | undefined,
  marginPx: number = 10,
  deadzone: number = 0.08
): RawStickViewportProjection {
  const bounds = getClampedViewportBounds(vp, arena, marginPx);
  const ox = Math.max(bounds.minX, Math.min(bounds.maxX, origin.x));
  const oy = Math.max(bounds.minY, Math.min(bounds.maxY, origin.y));

  if (!stick) {
    return { x: ox, y: oy, deflected: false, dirX: 0, dirY: 0, deflection: 0, edgeDist: 0 };
  }

  const rawMag = Math.hypot(stick.x, stick.y);
  if (rawMag <= deadzone) {
    return { x: ox, y: oy, deflected: false, dirX: 0, dirY: 0, deflection: 0, edgeDist: 0 };
  }

  const r = Math.min(1.0, (rawMag - deadzone) / Math.max(0.01, 1.0 - deadzone));
  const ux = stick.x / rawMag;
  const uy = stick.y / rawMag;
  const edgeDist = rayDistanceToBounds(ox, oy, ux, uy, bounds);

  return {
    x: ox + ux * (r * edgeDist),
    y: oy + uy * (r * edgeDist),
    deflected: true,
    dirX: ux,
    dirY: uy,
    deflection: r,
    edgeDist,
  };
}

/**
 * Projects a normalized angle onto `fraction` (0..1) of the distance from `origin` to the rectangular viewport boundary.
 */
export function projectDirectionToViewport(
  origin: Vector2D,
  angle: number,
  fraction: number,
  vp: CanvasViewport | null | undefined,
  arena: Arena | null | undefined,
  marginPx: number = 10
): { x: number; y: number; edgeDist: number } {
  const bounds = getClampedViewportBounds(vp, arena, marginPx);
  const ox = Math.max(bounds.minX, Math.min(bounds.maxX, origin.x));
  const oy = Math.max(bounds.minY, Math.min(bounds.maxY, origin.y));
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  const edgeDist = rayDistanceToBounds(ox, oy, ux, uy, bounds);
  const clampedFrac = Math.max(0, Math.min(1.0, fraction));
  return {
    x: ox + ux * (clampedFrac * edgeDist),
    y: oy + uy * (clampedFrac * edgeDist),
    edgeDist,
  };
}
