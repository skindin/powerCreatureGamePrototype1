import type { Arena } from "../../engine/Arena.js";
import type { Vector2D } from "../../engine/GameObject.js";
import type { CanvasViewport } from "../../ui/InputManager.js";
import type { Character } from "../../character/Character.js";
import type { RawVectorPreset, RawVectorClampSource } from "./ControlSchemaTypes.js";

/**
 * Resolves the effective max reach/clamp distance for a RawVectorPreset,
 * supporting fixed literal radii as well as dynamic character capability reaches
 * or named entity properties in `char.properties`.
 */
export function resolveRawVectorPresetMaxDistance(
  preset: RawVectorPreset | undefined | null,
  char: Character | null | undefined
): number {
  if (!preset || !(preset.clampMaxDistance || preset.mappingMode === "circle")) {
    return 0;
  }
  const fallback =
    typeof preset.maxDistance === "number" && Number.isFinite(preset.maxDistance) && preset.maxDistance > 0
      ? preset.maxDistance
      : 0;
  const source: RawVectorClampSource = preset.maxDistanceSource ?? "fixed";
  const mult =
    typeof preset.maxDistanceMultiplier === "number" && Number.isFinite(preset.maxDistanceMultiplier) && preset.maxDistanceMultiplier > 0
      ? preset.maxDistanceMultiplier
      : 1.0;

  if (source === "fixed" || !char) {
    return fallback;
  }

  let baseVal = 0;
  switch (source) {
    case "grabReach": {
      const pickupReach = char.pickupModule?.enabled
        ? char.pickupModule.pickupReachProp.get(char.properties)
        : 0;
      const grappleReach = char.grappleModule?.enabled
        ? char.grappleModule.grappleReachProp.get(char.properties)
        : 0;
      const tkReach = char.telekinesisModule?.enabled
        ? char.telekinesisModule.getTelekinesisReach(char.properties)
        : 0;
      baseVal = Math.max(pickupReach, grappleReach, tkReach);
      break;
    }
    case "pickupReach":
      baseVal = char.pickupModule?.enabled
        ? char.pickupModule.pickupReachProp.get(char.properties)
        : 0;
      break;
    case "grappleReach":
      baseVal = char.grappleModule?.enabled
        ? char.grappleModule.grappleReachProp.get(char.properties)
        : 0;
      break;
    case "telekinesisReach":
      baseVal = char.telekinesisModule?.enabled
        ? char.telekinesisModule.getTelekinesisReach(char.properties)
        : 0;
      break;
    case "meleeReach":
      baseVal = char.meleeModule?.enabled
        ? char.meleeModule.reachProp.get(char.properties)
        : 0;
      break;
    case "telepunchRange":
      baseVal = char.telepunchModule?.enabled
        ? char.telepunchModule.maxRangeProp.get(char.properties)
        : 0;
      break;
    case "property": {
      const key = (preset.maxDistancePropertyKey ?? "").trim();
      if (key && char.properties && char.properties.has(key)) {
        baseVal = char.properties.get(key) ?? 0;
      }
      break;
    }
  }

  if (Number.isFinite(baseVal) && baseVal > 0) {
    return Math.max(0.25, baseVal * mult);
  }
  return fallback;
}

export interface RawStickViewportProjection {
  x: number;
  y: number;
  deflected: boolean;
  dirX: number;
  dirY: number;
  deflection: number;
  edgeDist: number;
}

export interface RawStickProjectionOptions {
  marginPx?: number;
  deadzone?: number;
  mappingMode?: "warpedViewport" | "circle";
  maxDistance?: number;   // > 0 clamps reach from origin to min(viewportEdgeDist, maxDistance) so 0..100% stick maps smoothly with no wasted area
  minDistance?: number;   // >= 0 minimum reach when deflected (default 0)
  responseCurve?: number; // exponent (default 1.0)
  originZOffset?: number; // visual altitude Y offset (z * hoverScale) shifting physical arena Y bounds to the elevated plane
}

function getClampedViewportBounds(
  vp: CanvasViewport | null | undefined,
  arena: Arena | null | undefined,
  marginPx: number = 10,
  originZOffset: number = 0
): { minX: number; maxX: number; minY: number; maxY: number } {
  const arenaMargin = marginPx > 0 ? 0.1 : 0;
  let minX = arenaMargin;
  let maxX = Math.max(minX, (arena ? arena.width : 1e6) - arenaMargin);
  let minY = arenaMargin - originZOffset;
  let maxY = Math.max(minY, (arena ? arena.height : 1e6) - arenaMargin - originZOffset);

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
  marginPxOrOptions: number | RawStickProjectionOptions = 10,
  deadzoneArg: number = 0.08
): RawStickViewportProjection {
  const opts: RawStickProjectionOptions = typeof marginPxOrOptions === "object" && marginPxOrOptions !== null
    ? marginPxOrOptions
    : { marginPx: marginPxOrOptions, deadzone: deadzoneArg };
  const marginPx = opts.marginPx ?? 10;
  const deadzone = opts.deadzone ?? deadzoneArg;
  const mappingMode = opts.mappingMode ?? "warpedViewport";
  const maxDistance = opts.maxDistance ?? 0;
  const minDistance = opts.minDistance ?? 0;
  const responseCurve = opts.responseCurve ?? 1.0;

  const bounds = getClampedViewportBounds(vp, arena, marginPx, opts.originZOffset ?? 0);
  const ox = Math.max(bounds.minX, Math.min(bounds.maxX, origin.x));
  const oy = Math.max(bounds.minY, Math.min(bounds.maxY, origin.y));

  if (!stick) {
    return { x: ox, y: oy, deflected: false, dirX: 0, dirY: 0, deflection: 0, edgeDist: 0 };
  }

  const rawMag = Math.hypot(stick.x, stick.y);
  if (rawMag <= deadzone) {
    return { x: ox, y: oy, deflected: false, dirX: 0, dirY: 0, deflection: 0, edgeDist: 0 };
  }

  let r = Math.min(1.0, (rawMag - deadzone) / Math.max(0.01, 1.0 - deadzone));
  const curve = Math.max(0.2, Math.min(4.0, responseCurve));
  if (curve !== 1.0) {
    r = Math.pow(r, curve);
  }
  const ux = stick.x / rawMag;
  const uy = stick.y / rawMag;
  const viewportEdgeDist = rayDistanceToBounds(ox, oy, ux, uy, bounds);
  let effectiveEdgeDist = viewportEdgeDist;
  if (maxDistance > 0) {
    effectiveEdgeDist = Math.min(viewportEdgeDist, maxDistance);
  } else if (mappingMode === "circle") {
    const inscribed = Math.min(
      ox - bounds.minX,
      bounds.maxX - ox,
      oy - bounds.minY,
      bounds.maxY - oy
    );
    if (inscribed > 0.5) {
      effectiveEdgeDist = Math.min(viewportEdgeDist, inscribed);
    }
  }
  const clampedMin = Math.min(effectiveEdgeDist, Math.max(0, minDistance));
  const dist = clampedMin + r * (effectiveEdgeDist - clampedMin);

  return {
    x: ox + ux * dist,
    y: oy + uy * dist,
    deflected: true,
    dirX: ux,
    dirY: uy,
    deflection: r,
    edgeDist: effectiveEdgeDist,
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
