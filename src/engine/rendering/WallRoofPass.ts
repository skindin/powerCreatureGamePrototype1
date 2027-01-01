import type { Arena } from "../Arena.js";
import type { GameObject } from "../GameObject.js";
import type { ViewSettings } from "../Renderer.js";

interface TileBounds {
  minCol: number;
  maxCol: number;
  minRow: number;
  maxRow: number;
}

/**
 * Computes visible tile bounds in arena coordinates using the current canvas transform.
 * Falls back to full arena bounds if getTransform() or canvas dimensions are unavailable.
 */
function getVisibleTileBounds(
  ctx: CanvasRenderingContext2D,
  arena: Arena,
  ppu: number,
  marginTiles = 2
): TileBounds {
  const full: TileBounds = {
    minCol: 0,
    maxCol: Math.max(0, arena.cols - 1),
    minRow: 0,
    maxRow: Math.max(0, arena.rows - 1),
  };
  if (arena.cols <= 0 || arena.rows <= 0 || ppu <= 0) return full;
  const canvas = ctx.canvas;
  if (!canvas || canvas.width <= 0 || canvas.height <= 0) return full;
  if (typeof ctx.getTransform !== "function") return full;

  try {
    const m = ctx.getTransform();
    const det = m.a * m.d - m.b * m.c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return full;
    const inv = m.inverse();
    const p1x = inv.a * 0 + inv.c * 0 + inv.e;
    const p1y = inv.b * 0 + inv.d * 0 + inv.f;
    const p2x = inv.a * canvas.width + inv.c * 0 + inv.e;
    const p2y = inv.b * canvas.width + inv.d * 0 + inv.f;
    const p3x = inv.a * 0 + inv.c * canvas.height + inv.e;
    const p3y = inv.b * 0 + inv.d * canvas.height + inv.f;
    const p4x = inv.a * canvas.width + inv.c * canvas.height + inv.e;
    const p4y = inv.b * canvas.width + inv.d * canvas.height + inv.f;

    const minX = Math.min(p1x, p2x, p3x, p4x) / ppu;
    const maxX = Math.max(p1x, p2x, p3x, p4x) / ppu;
    const minY = Math.min(p1y, p2y, p3y, p4y) / ppu;
    const maxY = Math.max(p1y, p2y, p3y, p4y) / ppu;
    const tileSize = arena.tileSize || 1;

    return {
      minCol: Math.max(0, Math.floor(minX / tileSize) - marginTiles),
      maxCol: Math.min(arena.cols - 1, Math.floor(maxX / tileSize) + marginTiles),
      minRow: Math.max(0, Math.floor(minY / tileSize) - marginTiles),
      maxRow: Math.min(arena.rows - 1, Math.floor(maxY / tileSize) + marginTiles),
    };
  } catch {
    return full;
  }
}

export class WallRoofPass {
  /**
   * Draws the arena floor background and visible 1-unit grid tiles in a single batched stroke.
   */
  public static drawFloorGrid(ctx: CanvasRenderingContext2D, arena: Arena, ppu: number): void {
    ctx.fillStyle = "#0f172a"; // Deep solid floor
    ctx.fillRect(0, 0, arena.width * ppu, arena.height * ppu);

    const bounds = getVisibleTileBounds(ctx, arena, ppu, 1);
    const startX = Math.max(1, bounds.minCol);
    const endX = Math.min(arena.width - 1, bounds.maxCol + 1);
    const startY = Math.max(1, bounds.minRow);
    const endY = Math.min(arena.height - 1, bounds.maxRow + 1);
    const visMinY = Math.max(0, bounds.minRow * arena.tileSize * ppu);
    const visMaxY = Math.min(arena.height * ppu, (bounds.maxRow + 1) * arena.tileSize * ppu);
    const visMinX = Math.max(0, bounds.minCol * arena.tileSize * ppu);
    const visMaxX = Math.min(arena.width * ppu, (bounds.maxCol + 1) * arena.tileSize * ppu);

    ctx.strokeStyle = "rgba(148, 163, 184, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= endX; x++) {
      const sx = x * ppu;
      ctx.moveTo(sx, visMinY);
      ctx.lineTo(sx, visMaxY);
    }
    for (let y = startY; y <= endY; y++) {
      const sy = y * ppu;
      ctx.moveTo(visMinX, sy);
      ctx.lineTo(visMaxX, sy);
    }
    ctx.stroke();

    // Arena border
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, arena.width * ppu - 3, arena.height * ppu - 3);
  }

  /**
   * Wall Bases: In Hover / Both mode with visualAltitudeScale > 0:
   * Bottom square (front face) is rendered in an intermediate shade at ground level.
   * Culled directly from arena.tileGrid in top-to-bottom order for smooth 100×100 rendering.
   */
  public static drawWallBases(
    ctx: CanvasRenderingContext2D,
    arena: Arena,
    ppu: number,
    viewSettings: ViewSettings
  ): void {
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;
    if (hoverScale <= 0) return; // In flat mode, walls are drawn in drawWallTops

    const tileSize = arena.tileSize || 1;
    const wallW = tileSize * ppu;
    const wallH = tileSize * ppu;
    const bounds = getVisibleTileBounds(ctx, arena, ppu, 2);

    ctx.save();
    ctx.fillStyle = "#1e293b";
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let r = bounds.minRow; r <= bounds.maxRow; r++) {
      const row = arena.tileGrid[r];
      if (!row) continue;
      const baseY = r * tileSize * ppu;
      for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
        if (row[c] !== 1) continue;
        const baseX = c * tileSize * ppu;
        ctx.rect(baseX, baseY, wallW, wallH);
      }
    }
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Top of Wall Squares: Renders OVER ground entities.
   * Features dynamic transparency when any entity is occluded beneath the roof.
   * Culled directly from arena.tileGrid in top-to-bottom order for smooth 100×100 rendering.
   */
  public static drawWallTops(
    ctx: CanvasRenderingContext2D,
    arena: Arena,
    ppu: number,
    entities: GameObject[],
    viewSettings: ViewSettings,
    getEffectiveObjectPosition: (obj: GameObject) => { x: number; y: number; z: number },
    aimTargets?: { x: number; y: number; z?: number }[]
  ): void {
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const hoverScale = useHover ? viewSettings.visualAltitudeScale : 0;
    const tileSize = arena.tileSize || 1;
    const wallW = tileSize * ppu;
    const wallH = tileSize * ppu;
    const bounds = getVisibleTileBounds(ctx, arena, ppu, 3);

    if (hoverScale <= 0) {
      ctx.fillStyle = "#1e293b";
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let r = bounds.minRow; r <= bounds.maxRow; r++) {
        const row = arena.tileGrid[r];
        if (!row) continue;
        const baseY = r * tileSize * ppu;
        for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
          if (row[c] !== 1) continue;
          const baseX = c * tileSize * ppu;
          ctx.rect(baseX, baseY, wallW, wallH);
        }
      }
      ctx.fill();
      ctx.stroke();
      return;
    }

    // Pre-filter ground entities inside visible tile bounds once per frame
    const roofOffsetWorld = arena.wallHeight * hoverScale;
    const visMinX = bounds.minCol * tileSize - 2;
    const visMaxX = (bounds.maxCol + 1) * tileSize + 2;
    const visMinY = bounds.minRow * tileSize - 2;
    const visMaxY = (bounds.maxRow + 1) * tileSize + 2;
    const groundOcclusionEntities: Array<{ x: number; y: number; r: number }> = [];
    for (const obj of entities) {
      const eff = getEffectiveObjectPosition(obj);
      if (eff.z >= arena.wallHeight - 0.05) continue;
      if (eff.x < visMinX || eff.x > visMaxX || eff.y < visMinY || eff.y > visMaxY) continue;
      const objR = obj.hasCollider ? obj.colliderRadius : (obj.colliderModule?.radius ?? 0.35);
      groundOcclusionEntities.push({ x: eff.x, y: eff.y, r: objR });
    }

    const groundAimTargets =
      aimTargets && aimTargets.length > 0
        ? aimTargets.filter((t) => (t.z ?? 0) < arena.wallHeight - 0.05)
        : [];

    const maxRowWithRoof = Math.min(arena.rows - 1, bounds.maxRow + Math.ceil(roofOffsetWorld / tileSize) + 1);
    const coveredRoofs: Array<{ x: number; y: number }> = [];
    ctx.save();
    ctx.fillStyle = "#334155";
    ctx.strokeStyle = "#64748b";
    ctx.lineWidth = 1.8;
    ctx.beginPath();

    for (let r = bounds.minRow; r <= maxRowWithRoof; r++) {
      const row = arena.tileGrid[r];
      if (!row) continue;
      const wallY = r * tileSize;
      const topSquareY = wallY - roofOffsetWorld;
      const topY = topSquareY * ppu;
      for (let c = bounds.minCol; c <= bounds.maxCol; c++) {
        if (row[c] !== 1) continue;
        const wallX = c * tileSize;
        const baseX = wallX * ppu;

        // Walls should only be able to become transparent if the tile right above them is not a wall
        const tileAboveIsWall = arena.hasWall(c, r - 1);
        let isAnyCovered = false;
        if (!tileAboveIsWall) {
          for (let i = 0; i < groundOcclusionEntities.length; i++) {
            const g = groundOcclusionEntities[i];
            if (g.x + g.r <= wallX || g.x - g.r >= wallX + tileSize) continue;
            if (g.y + g.r > wallY + 0.05) continue;
            if (g.y + g.r >= topSquareY - 0.05) {
              isAnyCovered = true;
              break;
            }
          }

          if (!isAnyCovered && groundAimTargets.length > 0) {
            for (let i = 0; i < groundAimTargets.length; i++) {
              const target = groundAimTargets[i];
              if (target.x < wallX - 0.15 || target.x > wallX + tileSize + 0.15) continue;
              if (target.y > wallY + 0.05) continue;
              if (target.y >= topSquareY - 0.15) {
                isAnyCovered = true;
                break;
              }
            }
          }
        }

        if (isAnyCovered) {
          coveredRoofs.push({ x: baseX, y: topY });
        } else {
          ctx.rect(baseX, topY, wallW, wallH);
        }
      }
    }
    ctx.globalAlpha = 1.0;
    ctx.fill();
    ctx.stroke();

    if (coveredRoofs.length > 0) {
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      for (let i = 0; i < coveredRoofs.length; i++) {
        ctx.rect(coveredRoofs[i].x, coveredRoofs[i].y, wallW, wallH);
      }
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Wall Editor Grid Cell Hover Indicator.
   */
  public static drawWallEditorHover(
    ctx: CanvasRenderingContext2D,
    arena: Arena,
    tile: { col: number; row: number },
    ppu: number
  ): void {
    if (tile.col < 0 || tile.col >= arena.cols || tile.row < 0 || tile.row >= arena.rows) return;
    const x = tile.col * arena.tileSize * ppu;
    const y = tile.row * arena.tileSize * ppu;
    const size = arena.tileSize * ppu;
    const hasWall = arena.hasWall(tile.col, tile.row);

    ctx.save();
    if (hasWall) {
      ctx.fillStyle = "rgba(239, 68, 68, 0.35)";
      ctx.strokeStyle = "#ef4444";
      ctx.lineWidth = 2.5;
      ctx.fillRect(x, y, size, size);
      ctx.strokeRect(x, y, size, size);

      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.fillStyle = "#fca5a5";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("✕ Erase", x + size / 2, y + size / 2);
    } else {
      ctx.fillStyle = "rgba(56, 189, 248, 0.3)";
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.5;
      ctx.fillRect(x, y, size, size);
      ctx.strokeRect(x, y, size, size);

      ctx.font = "bold 12px system-ui, sans-serif";
      ctx.fillStyle = "#7dd3fc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("+ Draw", x + size / 2, y + size / 2);
    }
    ctx.restore();
  }
}
