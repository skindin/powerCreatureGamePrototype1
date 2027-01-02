import type { Character } from "../../character/Character.js";
import type { Arena } from "../Arena.js";
import type { Bullet } from "../bullet/BulletManager.js";
import type { GameObject } from "../GameObject.js";
import type { CanvasViewport } from "../../ui/InputManager.js";
import { radarSettingsStore, type RadarSettings } from "../../ui/RadarSettings.js";
import {
  RadarTracker,
  type RemoteCharacterOverrides,
  type TrackedRadarEntry,
} from "../radar/RadarTracker.js";

const EMOJI_FONT = "'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif";

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/**
 * Polynomial smooth minimum (Inigo Quilez) so the compass ring smoothly warps/flattens
 * against viewport edges instead of snapping harshly to a box corner.
 */
function smoothMin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function parseHexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b };
  }
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b };
  }
  return null;
}

function colorWithAlpha(color: string, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  const rgb = parseHexToRgb(color);
  if (rgb) return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${a.toFixed(3)})`;
  return color;
}

export class RadarPass {
  private tracker = new RadarTracker();

  public render(
    ctx: CanvasRenderingContext2D,
    arena: Arena,
    viewer: Character,
    characters: Character[],
    objects: GameObject[],
    vp: CanvasViewport,
    bullets: Bullet[],
    hoverAltitudeScale: number,
    isSplitScreen: boolean,
    remoteOverrides?: RemoteCharacterOverrides
  ): void {
    const playerKey = isSplitScreen ? viewer.playerId || viewer.id : "primary";
    const mode = radarSettingsStore.getModeForPlayer(playerKey);
    if (mode === "off") return;

    const settings = radarSettingsStore.getSettings();
    const nowMs = performance.now();

    const viewerOverride = remoteOverrides?.get(viewer.id);
    const viewerX = viewerOverride ? viewerOverride.x : viewer.position.x;
    const viewerY = viewerOverride ? viewerOverride.y : viewer.position.y;
    const viewerZ = viewerOverride ? viewerOverride.z : viewer.position.z;
    const viewerFacing = viewerOverride?.facingAngle ?? viewer.facingAngle ?? 0;

    const entries = this.tracker.update(
      viewer,
      characters,
      objects,
      bullets,
      arena,
      settings,
      nowMs,
      remoteOverrides
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();

    if (mode === "compass") {
      this.renderCompass(
        ctx,
        viewerX,
        viewerY,
        viewerZ,
        viewerFacing,
        entries,
        vp,
        settings,
        hoverAltitudeScale,
        nowMs
      );
    } else if (mode === "map") {
      this.renderMinimap(
        ctx,
        arena,
        viewer,
        viewerX,
        viewerY,
        viewerZ,
        viewerFacing,
        entries,
        vp,
        settings,
        nowMs
      );
    }

    ctx.restore();
  }

  private renderCompass(
    ctx: CanvasRenderingContext2D,
    viewerX: number,
    viewerY: number,
    viewerZ: number,
    viewerFacing: number,
    entries: TrackedRadarEntry[],
    vp: CanvasViewport,
    settings: RadarSettings,
    hoverAltitudeScale: number,
    nowMs: number
  ): void {
    const margin = Math.min(
      settings.compassEdgeMarginPx,
      Math.max(8, Math.min(vp.width, vp.height) * 0.22)
    );
    const minX = vp.x + margin;
    const maxX = Math.max(minX + 1, vp.x + vp.width - margin);
    const minY = vp.y + margin;
    const maxY = Math.max(minY + 1, vp.y + vp.height - margin);

    const charScreenX = vp.offsetX + viewerX * vp.scale;
    const charScreenY = vp.offsetY + (viewerY - viewerZ * hoverAltitudeScale) * vp.scale;

    const ox = clamp(charScreenX, minX, maxX);
    const oy = clamp(charScreenY, minY, maxY);
    const maxAllowedR = Math.min(vp.width, vp.height) * 0.45;
    const R = Math.max(36, Math.min(settings.compassRadiusPx, maxAllowedR));
    const warpK = 22;

    const getCompassPoint = (angle: number): { x: number; y: number; r: number } => {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      let tEdge = Infinity;
      if (ca > 1e-5) tEdge = Math.min(tEdge, (maxX - ox) / ca);
      else if (ca < -1e-5) tEdge = Math.min(tEdge, (minX - ox) / ca);
      if (sa > 1e-5) tEdge = Math.min(tEdge, (maxY - oy) / sa);
      else if (sa < -1e-5) tEdge = Math.min(tEdge, (minY - oy) / sa);
      if (!Number.isFinite(tEdge) || tEdge < 0) tEdge = 0;

      const r = Math.max(0, smoothMin(R, tEdge, warpK));
      return {
        x: clamp(ox + ca * r, minX, maxX),
        y: clamp(oy + sa * r, minY, maxY),
        r,
      };
    };

    const baseOpacity = settings.compassOpacity;

    // 1. Subtle warped ring outline & cardinal ticks
    if (settings.compassShowRingOutline) {
      ctx.save();
      ctx.beginPath();
      const segments = 96;
      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const pt = getCompassPoint(a);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      ctx.strokeStyle = `rgba(148, 163, 184, ${(0.24 * baseOpacity).toFixed(3)})`;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // Faint cardinal ticks (N / E / S / W)
      const cardinals = [
        { a: -Math.PI / 2, label: "N" },
        { a: 0, label: "E" },
        { a: Math.PI / 2, label: "S" },
        { a: Math.PI, label: "W" },
      ];
      ctx.font = "bold 9px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const card of cardinals) {
        const pt = getCompassPoint(card.a);
        const ca = Math.cos(card.a);
        const sa = Math.sin(card.a);
        ctx.beginPath();
        ctx.moveTo(pt.x - ca * 4, pt.y - sa * 4);
        ctx.lineTo(pt.x + ca * 4, pt.y + sa * 4);
        ctx.strokeStyle = `rgba(226, 232, 240, ${(0.35 * baseOpacity).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = `rgba(203, 213, 225, ${(0.45 * baseOpacity).toFixed(3)})`;
        ctx.fillText(card.label, pt.x - ca * 11, pt.y - sa * 11);
      }

      // Subtle facing direction tick on compass ring
      if (settings.showFacingDirection) {
        const fPt = getCompassPoint(viewerFacing);
        const ca = Math.cos(viewerFacing);
        const sa = Math.sin(viewerFacing);
        ctx.beginPath();
        ctx.moveTo(fPt.x + ca * 7, fPt.y + sa * 7);
        ctx.lineTo(fPt.x - sa * 4.5, fPt.y + ca * 4.5);
        ctx.lineTo(fPt.x + sa * 4.5, fPt.y - ca * 4.5);
        ctx.closePath();
        ctx.fillStyle = `rgba(56, 189, 248, ${(0.72 * baseOpacity).toFixed(3)})`;
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Render pips (items first, characters on top)
    const ordered = [...entries].sort((a, b) => {
      const aRank = a.category === "character" ? 2 : a.category === "bullet" ? 0 : 1;
      const bRank = b.category === "character" ? 2 : b.category === "bullet" ? 0 : 1;
      return aRank - bRank;
    });

    for (const entry of ordered) {
      let alpha = baseOpacity;
      let isLostSight = false;

      if (entry.currentlyVisible) {
        if (!settings.showOnScreenTargetsOnCompass) {
          const tScreenX = vp.offsetX + entry.lastSeenX * vp.scale;
          const tScreenY = vp.offsetY + (entry.lastSeenY - entry.lastSeenZ * hoverAltitudeScale) * vp.scale;
          const onScreen =
            tScreenX >= vp.x + 6 &&
            tScreenX <= vp.x + vp.width - 6 &&
            tScreenY >= vp.y + 6 &&
            tScreenY <= vp.y + vp.height - 6;
          if (onScreen) continue;
        }
      } else {
        if (entry.lostSightAtMs === null) continue;
        const fadeSec =
          entry.category === "character"
            ? settings.lostSightCharactersFadeSec
            : settings.lostSightItemsFadeSec;
        const fadeMs = fadeSec * 1000;
        if (fadeMs <= 0) continue;
        const elapsed = nowMs - entry.lostSightAtMs;
        if (elapsed >= fadeMs) continue;
        const fadeAlpha = clamp(1 - elapsed / fadeMs, 0, 1);
        const flash = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsed * 0.026));
        alpha = baseOpacity * fadeAlpha * flash;
        isLostSight = true;
      }

      if (alpha <= 0.02) continue;

      const dx = entry.lastSeenX - viewerX;
      const dy = entry.lastSeenY - viewerY;
      const dist = Math.hypot(dx, dy);
      const angle = dist > 1e-4 ? Math.atan2(dy, dx) : viewerFacing;
      const pt = getCompassPoint(angle);

      const scaleFactor = settings.showDistanceScale
        ? clamp(1.18 - dist * 0.028, 0.72, 1.18)
        : 1.0;
      const isChar = entry.category === "character";
      const isBullet = entry.category === "bullet";
      const pipRadius = (isBullet ? 4.5 : isChar ? 12.5 : 10) * scaleFactor;
      const pipColor = settings.showColor ? entry.color : "#cbd5e1";

      ctx.save();
      ctx.globalAlpha = alpha;

      // Outward chevron arrow for characters/items
      if (!isBullet) {
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const tipDist = pipRadius + 5;
        const baseDist = pipRadius - 1;
        ctx.beginPath();
        ctx.moveTo(pt.x + ca * tipDist, pt.y + sa * tipDist);
        ctx.lineTo(pt.x + ca * baseDist - sa * 4, pt.y + sa * baseDist + ca * 4);
        ctx.lineTo(pt.x + ca * baseDist + sa * 4, pt.y + sa * baseDist - ca * 4);
        ctx.closePath();
        ctx.fillStyle = isLostSight ? "#f8fafc" : pipColor;
        ctx.fill();
      }

      // Main pip badge
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pipRadius, 0, Math.PI * 2);
      ctx.fillStyle = isBullet ? pipColor : "rgba(15, 23, 42, 0.86)";
      ctx.fill();
      if (!isBullet) {
        ctx.lineWidth = isLostSight ? 2 : isChar ? 2.2 : 1.6;
        ctx.strokeStyle = isLostSight ? "#f8fafc" : pipColor;
        ctx.stroke();
      }

      // Optional HP arc for characters
      if (isChar && settings.showHealthRing && entry.hpRatio !== null) {
        const hpColor =
          entry.hpRatio > 0.5 ? "#22c55e" : entry.hpRatio > 0.25 ? "#f59e0b" : "#ef4444";
        ctx.beginPath();
        ctx.arc(
          pt.x,
          pt.y,
          pipRadius + 2.8,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * entry.hpRatio
        );
        ctx.strokeStyle = hpColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // Emoji or inner colored dot
      if (!isBullet) {
        if (settings.showEmoji) {
          ctx.font = `${Math.round(pipRadius * 1.15)}px ${EMOJI_FONT}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(entry.emoji, pt.x, pt.y + 0.5);
        } else {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, pipRadius * 0.48, 0, Math.PI * 2);
          ctx.fillStyle = pipColor;
          ctx.fill();
        }
      }

      // Elevation indicator (▲ above / ▼ below)
      if (!isBullet && settings.showElevationIndicator) {
        const dz = entry.lastSeenZ - viewerZ;
        if (Math.abs(dz) > 0.65) {
          ctx.font = "bold 8px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = dz > 0 ? "#7dd3fc" : "#fdba74";
          ctx.fillText(dz > 0 ? "▲" : "▼", pt.x, pt.y + (dz > 0 ? -pipRadius - 6 : pipRadius + 6));
        }
      }

      // Optional distance text & character name
      if (!isBullet && (settings.showDistanceText || (isChar && settings.showCharacterNames))) {
        const labelParts: string[] = [];
        if (isChar && settings.showCharacterNames && entry.name) labelParts.push(entry.name);
        if (settings.showDistanceText) labelParts.push(`${Math.round(dist)}m`);
        const label = labelParts.join(" ");
        if (label) {
          const offsetY =
            settings.showElevationIndicator && entry.lastSeenZ - viewerZ < -0.65
              ? pipRadius + 15
              : pipRadius + 9;
          ctx.font = "bold 9px monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillStyle = "rgba(9, 13, 22, 0.85)";
          const w = ctx.measureText(label).width + 6;
          ctx.fillRect(pt.x - w * 0.5, pt.y + offsetY - 1, w, 11);
          ctx.fillStyle = "#f1f5f9";
          ctx.fillText(label, pt.x, pt.y + offsetY);
        }
      }

      ctx.restore();
    }
  }

  private renderMinimap(
    ctx: CanvasRenderingContext2D,
    arena: Arena,
    _viewer: Character,
    viewerX: number,
    viewerY: number,
    viewerZ: number,
    viewerFacing: number,
    entries: TrackedRadarEntry[],
    vp: CanvasViewport,
    settings: RadarSettings,
    nowMs: number
  ): void {
    const arenaW = Math.max(1, arena.width);
    const arenaH = Math.max(1, arena.height);
    const availW = vp.width * settings.mapScale;
    const availH = vp.height * settings.mapScale;
    const mapPxPerUnit = Math.min(availW / arenaW, availH / arenaH);
    const mapW = arenaW * mapPxPerUnit;
    const mapH = arenaH * mapPxPerUnit;
    const mapX = vp.x + (vp.width - mapW) * 0.5;
    const mapY = vp.y + (vp.height - mapH) * 0.5;

    const toMapX = (wx: number) => mapX + wx * mapPxPerUnit;
    const toMapY = (wy: number) => mapY + wy * mapPxPerUnit;

    ctx.save();
    ctx.globalAlpha = settings.mapOpacity;

    // 1. Translucent map backdrop & subtle border
    ctx.fillStyle = "rgba(9, 13, 22, 0.52)";
    ctx.beginPath();
    ctx.roundRect(mapX, mapY, mapW, mapH, 10);
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Clip contents inside minimap frame
    ctx.beginPath();
    ctx.roundRect(mapX, mapY, mapW, mapH, 10);
    ctx.clip();

    // Subtle tile grid
    const ts = arena.tileSize || 1;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let c = 1; c < arena.cols; c++) {
      const gx = toMapX(c * ts);
      ctx.moveTo(gx, mapY);
      ctx.lineTo(gx, mapY + mapH);
    }
    for (let r = 1; r < arena.rows; r++) {
      const gy = toMapY(r * ts);
      ctx.moveTo(mapX, gy);
      ctx.lineTo(mapX + mapW, gy);
    }
    ctx.stroke();

    // Walls
    if (settings.mapShowWalls) {
      const maxWh = Math.max(0.5, arena.wallHeight || 1);
      for (const wall of arena.walls) {
        const wx = toMapX(wall.x);
        const wy = toMapY(wall.y);
        const ww = wall.width * mapPxPerUnit;
        const wh = wall.height * mapPxPerUnit;
        const heightRatio = settings.mapShowWallHeights
          ? clamp(wall.wallHeight / (maxWh * 1.4), 0.35, 1)
          : 0.65;
        ctx.fillStyle = `rgba(100, 116, 139, ${(0.28 + heightRatio * 0.48).toFixed(3)})`;
        ctx.fillRect(wx, wy, ww, wh);
        ctx.strokeStyle = `rgba(226, 232, 240, ${(0.25 + heightRatio * 0.35).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.strokeRect(wx, wy, ww, wh);
      }
    }

    // 2. Lost-sight expanding airbrush uncertainty clouds (drawn beneath live markers)
    const expandSec = settings.mapLostSightExpandSec;
    if (expandSec > 0) {
      for (const entry of entries) {
        if (entry.currentlyVisible || entry.lostSightAtMs === null) continue;
        if (entry.category !== "character" && !settings.mapLostSightAffectsItems) continue;
        const elapsedSec = (nowMs - entry.lostSightAtMs) / 1000;
        if (elapsedSec < 0 || elapsedSec >= expandSec) continue;

        const progress = elapsedSec / expandSec;
        const cloudAlpha = Math.pow(1 - progress, 1.35) * 0.72;
        const worldRadius =
          Math.max(entry.colliderRadius, 0.35) + elapsedSec * settings.mapLostSightExpandSpeed;
        const pxRadius = Math.max(8, worldRadius * mapPxPerUnit);
        const mx = toMapX(entry.lastSeenX);
        const my = toMapY(entry.lastSeenY);
        const tint = settings.showColor ? entry.color : "#94a3b8";

        const grad = ctx.createRadialGradient(mx, my, 0, mx, my, pxRadius);
        grad.addColorStop(0.0, colorWithAlpha(tint, cloudAlpha * 0.9));
        grad.addColorStop(0.38, colorWithAlpha(tint, cloudAlpha * 0.48));
        grad.addColorStop(0.72, colorWithAlpha(tint, cloudAlpha * 0.16));
        grad.addColorStop(1.0, colorWithAlpha(tint, 0));

        ctx.save();
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(mx, my, pxRadius, 0, Math.PI * 2);
        ctx.fill();

        // Faint ghost icon near center fading out slightly faster than the cloud
        const ghostAlpha = Math.pow(1 - progress, 1.8) * 0.7;
        if (settings.showEmoji && entry.category !== "bullet" && ghostAlpha > 0.05) {
          ctx.globalAlpha = settings.mapOpacity * ghostAlpha;
          ctx.font = `${entry.category === "character" ? 13 : 11}px ${EMOJI_FONT}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(entry.emoji, mx, my + 0.5);
        }
        ctx.restore();
      }
    }

    // 3. Range circle when range-limited
    const vx = toMapX(viewerX);
    const vy = toMapY(viewerY);
    if (settings.visionMode !== "seeEverything" && settings.maxRange > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(vx, vy, settings.maxRange * mapPxPerUnit, 0, Math.PI * 2);
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(56, 189, 248, 0.45)";
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Live visible tracked markers
    const ordered = [...entries].filter((e) => e.currentlyVisible).sort((a, b) => {
      const aRank = a.category === "character" ? 2 : a.category === "bullet" ? 0 : 1;
      const bRank = b.category === "character" ? 2 : b.category === "bullet" ? 0 : 1;
      return aRank - bRank;
    });

    for (const entry of ordered) {
      const mx = toMapX(entry.lastSeenX);
      const my = toMapY(entry.lastSeenY);
      const isChar = entry.category === "character";
      const isBullet = entry.category === "bullet";
      const markerR = isBullet ? 3 : isChar ? 10 : 8;
      const pipColor = settings.showColor ? entry.color : "#cbd5e1";

      ctx.save();
      if (isChar && settings.showFacingDirection && entry.facingAngle !== null) {
        const fa = entry.facingAngle;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.arc(mx, my, markerR + 10, fa - 0.35, fa + 0.35);
        ctx.closePath();
        ctx.fillStyle = colorWithAlpha(pipColor, 0.35);
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(mx, my, markerR, 0, Math.PI * 2);
      ctx.fillStyle = isBullet ? pipColor : "rgba(15, 23, 42, 0.9)";
      ctx.fill();
      if (!isBullet) {
        ctx.lineWidth = isChar ? 2 : 1.5;
        ctx.strokeStyle = pipColor;
        ctx.stroke();
      }

      if (isChar && settings.showHealthRing && entry.hpRatio !== null) {
        const hpColor =
          entry.hpRatio > 0.5 ? "#22c55e" : entry.hpRatio > 0.25 ? "#f59e0b" : "#ef4444";
        ctx.beginPath();
        ctx.arc(mx, my, markerR + 2.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * entry.hpRatio);
        ctx.strokeStyle = hpColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      if (!isBullet) {
        if (settings.showEmoji) {
          ctx.font = `${Math.round(markerR * 1.15)}px ${EMOJI_FONT}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(entry.emoji, mx, my + 0.5);
        } else {
          ctx.beginPath();
          ctx.arc(mx, my, markerR * 0.5, 0, Math.PI * 2);
          ctx.fillStyle = pipColor;
          ctx.fill();
        }
      }

      if (!isBullet && settings.showElevationIndicator) {
        const dz = entry.lastSeenZ - viewerZ;
        if (Math.abs(dz) > 0.65) {
          ctx.font = "bold 8px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = dz > 0 ? "#7dd3fc" : "#fdba74";
          ctx.fillText(dz > 0 ? "▲" : "▼", mx, my - markerR - 5);
        }
      }

      if (!isBullet && (settings.showDistanceText || (isChar && settings.showCharacterNames))) {
        const parts: string[] = [];
        if (isChar && settings.showCharacterNames && entry.name) parts.push(entry.name);
        if (settings.showDistanceText) {
          const dist = Math.hypot(entry.lastSeenX - viewerX, entry.lastSeenY - viewerY);
          parts.push(`${Math.round(dist)}m`);
        }
        const label = parts.join(" ");
        if (label) {
          ctx.font = "bold 9px monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillStyle = "#f1f5f9";
          ctx.fillText(label, mx, my + markerR + 3);
        }
      }

      ctx.restore();
    }

    // 5. Viewer self marker (always crisp on top)
    if (settings.showFacingDirection) {
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.arc(vx, vy, 26, viewerFacing - 0.38, viewerFacing + 0.38);
      ctx.closePath();
      ctx.fillStyle = "rgba(56, 189, 248, 0.32)";
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(vx, vy, 7.5, 0, Math.PI * 2);
    ctx.fillStyle = "#38bdf8";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    ctx.restore();
  }
}
