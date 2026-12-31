import type { Arena } from "../Arena.js";
import type { Character } from "../../character/Character.js";
import type { ViewSettings } from "../Renderer.js";

/**
 * Parametric Liang-Barsky segment clipping against a world-space rectangle.
 * Prevents unblocked 150-unit laser beams from stroking thousands of offscreen pixels.
 */
function clipSegmentToRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): { x0: number; y0: number; x1: number; y1: number } | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;

  const p = [-dx, dx, -dy, dy];
  const q = [x0 - minX, maxX - x0, y0 - minY, maxY - y0];

  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  return {
    x0: x0 + t0 * dx,
    y0: y0 + t0 * dy,
    x1: x0 + t1 * dx,
    y1: y0 + t1 * dy,
  };
}

/**
 * LaserRenderer
 * 
 * High-performance visual renderer for the LaserBlastModule:
 * - Crisp targeting guide line adapting to ground/wall elevation with transparency scaled by power.
 * - Multi-layer additive-style energy blast beam with dynamic transparency tied directly to current power.
 * - Zero Canvas 2D shadowBlur passes and viewport/arena-clipped geometry for solid 60 FPS performance.
 */
export class LaserRenderer {
  private ctx: CanvasRenderingContext2D;

  constructor(ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
  }

  /**
   * Main render entry point for a character's laser blast state.
   */
  public drawLaser(
    character: Character,
    ppu: number,
    arena: Arena,
    viewSettings: ViewSettings
  ): void {
    const laser = character.laserModule;
    if (!laser || !laser.enabled) return;
    if (!laser.isAiming && !laser.isFiring) return;
    // Start position pinned directly to live character position
    const startPoint = {
      x: character.position.x,
      y: character.position.y,
      z: character.position.z ?? 0,
    };
    laser.startPoint = startPoint;

    // Keep laser endpoint pinned to live character/cursor position on the shooter's elevation plane
    if ((laser.isAiming || laser.isFiring) && (character.laserAimDir || character.laserAimTarget)) {
      const hoverScale = (viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both")
        ? (arena.visualAltitudeScale ?? 0.5)
        : 0;
      const rayResult = laser.calculateLaserRay(
        character,
        character.laserAimTarget?.x ?? character.position.x,
        character.laserAimTarget?.y ?? character.position.y,
        arena,
        hoverScale,
        character.laserAimDir
      );
      laser.currentEndpoint = rayResult.endpoint;
      laser.hitWall = rayResult.hitWall;
    }

    // End position fallback (adapting to target elevation)
    const endPoint = laser.currentEndpoint ?? (character.laserAimTarget ? {
      x: character.laserAimTarget.x,
      y: character.laserAimTarget.y,
      z: character.position.z ?? 0,
    } : null);

    if (!endPoint) return;

    const ctx = this.ctx;
    const useHover = viewSettings.verticalVisuals === "hover" || viewSettings.verticalVisuals === "both";
    const scale = useHover ? (arena.visualAltitudeScale ?? 0.5) : 0;
    const now = performance.now();

    // Clip drawn ray segment against arena margin [-4, width+4] x [-4, height+4] so unblocked 150u beams never draw offscreen
    const clipped = clipSegmentToRect(
      startPoint.x,
      startPoint.y,
      endPoint.x,
      endPoint.y,
      -4,
      -4,
      arena.width + 4,
      arena.height + 4
    );
    const drawStartX = clipped ? clipped.x0 : startPoint.x;
    const drawStartY = clipped ? clipped.y0 : startPoint.y;
    const drawEndX = clipped ? clipped.x1 : endPoint.x;
    const drawEndY = clipped ? clipped.y1 : endPoint.y;

    // Start position in screen space (character weapon/chest origin)
    const startX = drawStartX * ppu;
    const startY = (drawStartY - startPoint.z * scale) * ppu;

    // End position in screen space (adapting to target elevation)
    const endX = drawEndX * ppu;
    const endY = (drawEndY - endPoint.z * scale) * ppu;

    // Ground footprint position for altitude connector
    const groundEndY = drawEndY * ppu;
    const isElevated = endPoint.z > 0.08;

    const maxDamage = Math.max(1, laser.getMaxDamageRate(character.properties));

    ctx.save();

    if (laser.isFiring) {
      // ==========================================
      // ACTIVE FIRING BEAM (Layered translucent strokes — zero shadowBlur cost)
      // ==========================================
      const thickness = Math.max(0.08, laser.getThickness(character.properties));
      const beamPx = Math.max(3, thickness * ppu);

      // Power transparency ratio: scales alpha directly from faint (low power) to solid/vibrant (max power)
      const currentDmg = laser.actualDamageRate > 0 ? laser.actualDamageRate : laser.getDamageRate(character.properties);
      const powerAlpha = Math.max(0.06, Math.min(1.0, currentDmg / maxDamage));

      // 1. Vertical footprint connector if endpoint is elevated on a wall
      if (isElevated && useHover) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = `rgba(6, 182, 212, ${(0.45 * powerAlpha).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(endX, groundEndY);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        // Ground contact ring
        ctx.beginPath();
        ctx.ellipse(endX, groundEndY, 5, 2.5, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(6, 182, 212, ${(0.55 * powerAlpha).toFixed(3)})`;
        ctx.stroke();
        ctx.restore();
      }

      ctx.lineCap = "round";

      // 2. Soft Wide Halo (replaces shadowBlur = 18 * powerAlpha without Gaussian blur buffer allocation)
      ctx.strokeStyle = `rgba(6, 182, 212, ${(0.14 * powerAlpha).toFixed(3)})`;
      ctx.lineWidth = beamPx * 2.9;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // 3. Outer Bloom
      ctx.strokeStyle = `rgba(6, 182, 212, ${(0.38 * powerAlpha).toFixed(3)})`;
      ctx.lineWidth = beamPx * 1.9;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // 4. Mid Sheath (Vibrant Cyan)
      ctx.strokeStyle = `rgba(34, 211, 238, ${(0.90 * powerAlpha).toFixed(3)})`;
      ctx.lineWidth = beamPx * 1.05;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // 5. White-Hot Energy Core
      ctx.strokeStyle = `rgba(255, 255, 255, ${(0.98 * powerAlpha).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.5, beamPx * 0.36);
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // 6. Animated Plasma Waves along the clipped visible beam (capped at 48 segments)
      const beamLen = Math.hypot(endX - startX, endY - startY);
      const angle = Math.atan2(endY - startY, endX - startX);
      if (beamLen > 10) {
        ctx.save();
        ctx.translate(startX, startY);
        ctx.rotate(angle);
        const waveCount = Math.min(48, Math.max(4, Math.floor(beamLen / 28)));
        ctx.strokeStyle = `rgba(255, 255, 255, ${(0.75 * powerAlpha).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let i = 0; i <= waveCount; i++) {
          const t = (i / waveCount) * beamLen;
          const phase = (i * 0.8) - (now * 0.02);
          const waveOffset = Math.sin(phase) * (beamPx * 0.35);
          if (i === 0) ctx.moveTo(t, waveOffset);
          else ctx.lineTo(t, waveOffset);
        }
        ctx.stroke();
        ctx.restore();
      }

      // 7. Hit Indicators on Pierced Entities (Clean rings without orbs)
      if (laser.hitEntities && laser.hitEntities.length > 0) {
        for (const ent of laser.hitEntities) {
          const entScreenX = ent.position.x * ppu;
          const entScreenY = (ent.position.y - ent.position.z * scale) * ppu;
          ctx.strokeStyle = `rgba(255, 255, 255, ${(0.85 * powerAlpha).toFixed(3)})`;
          ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.arc(entScreenX, entScreenY, 6 + Math.sin(now * 0.03) * 2, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

    } else {
      // ==========================================
      // INSTANT TARGETING GUIDE LINE (AIMING MODE)
      // ==========================================
      const aimAlpha = Math.max(0.12, Math.min(1.0, laser.getDamageRate(character.properties) / maxDamage));

      // 1. Vertical connector line for elevated endpoint
      if (isElevated && useHover) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = `rgba(6, 182, 212, ${(0.55 * aimAlpha).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(endX, groundEndY);
        ctx.lineTo(endX, endY);
        ctx.stroke();

        // Ground footprint ring
        ctx.beginPath();
        ctx.ellipse(endX, groundEndY, 6, 3, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(6, 182, 212, ${(0.7 * aimAlpha).toFixed(3)})`;
        ctx.stroke();
        ctx.restore();
      }

      ctx.lineCap = "round";

      // 2. Layered Outer Aim Glow (replaces shadowBlur = 6 * aimAlpha)
      ctx.strokeStyle = `rgba(6, 182, 212, ${(0.18 * aimAlpha).toFixed(3)})`;
      ctx.lineWidth = 5.5;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      ctx.strokeStyle = `rgba(6, 182, 212, ${(0.42 * aimAlpha).toFixed(3)})`;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // 3. Sharp Crisp Aim Guide Line
      ctx.strokeStyle = `rgba(165, 243, 252, ${(0.90 * aimAlpha).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.lineTo(endX, endY);
      ctx.stroke();

      // 4. Endpoint Aim Reticle (Scales with aimAlpha, no muzzle dot)
      ctx.strokeStyle = `rgba(6, 182, 212, ${(0.85 * aimAlpha).toFixed(3)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(endX, endY, 6.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(endX, endY, 2.0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${(0.95 * aimAlpha).toFixed(3)})`;
      ctx.fill();
    }

    ctx.restore();
  }
}
