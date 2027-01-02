import type { Character } from "../../character/Character.js";
import type { Arena } from "../Arena.js";
import type { Bullet } from "../bullet/BulletManager.js";
import type { GameObject } from "../GameObject.js";
import type { CanvasViewport } from "../../ui/InputManager.js";
import { radarSettingsStore, type RadarSettings } from "../../ui/RadarSettings.js";
import { sightSettingsStore } from "../sight/SightSettings.js";
import {
  RadarTracker,
  resolveCharacterColor,
  resolveCharacterEmoji,
  type RadarEntityCategory,
  type RadarVisibilityContext,
  type RemoteCharacterOverrides,
  type TrackedRadarEntry,
} from "../radar/RadarTracker.js";

const EMOJI_FONT = "'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif";

interface RadarLegendItem {
  category: Exclude<RadarEntityCategory, "character">;
  emoji: string;
  color: string;
}

const RADAR_ITEM_STYLES: Record<Exclude<RadarEntityCategory, "character">, { emoji: string; color: string }> = {
  food: { emoji: "🍎", color: "#22c55e" },
  medpack: { emoji: "🩹", color: "#ef4444" },
  gun: { emoji: "🔫", color: "#38bdf8" },
  item: { emoji: "🪨", color: "#cbd5e1" },
  bullet: { emoji: "💥", color: "#facc15" },
};

function getActiveLegendItems(settings: RadarSettings): RadarLegendItem[] {
  const items: RadarLegendItem[] = [];
  if (settings.showFood) items.push({ category: "food", ...RADAR_ITEM_STYLES.food });
  if (settings.showMedpacks) items.push({ category: "medpack", ...RADAR_ITEM_STYLES.medpack });
  if (settings.showGuns) items.push({ category: "gun", ...RADAR_ITEM_STYLES.gun });
  if (settings.showOtherItems) items.push({ category: "item", ...RADAR_ITEM_STYLES.item });
  if (settings.showBullets) items.push({ category: "bullet", ...RADAR_ITEM_STYLES.bullet });
  return items;
}

function getCategoryDotColor(category: RadarEntityCategory, fallback: string): string {
  if (category === "character") return fallback;
  return RADAR_ITEM_STYLES[category].color;
}

function drawLegendDot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  lineWidth = 1.2
): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = "rgba(9, 13, 22, 0.85)";
  ctx.stroke();
}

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

function parseColorToRgb(color: string): { r: number; g: number; b: number } | null {
  const trimmed = color.trim();
  const rgbMatch = trimmed.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[\d.]+)?\s*\)$/i);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { r, g, b };
  }
  const clean = trimmed.replace(/^#/, "");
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

function isLightColor(color: string): boolean {
  const rgb = parseColorToRgb(color);
  if (!rgb) return false;
  return 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b > 185;
}

function colorWithAlpha(color: string, alpha: number): string {
  const a = clamp(alpha, 0, 1);
  const rgb = parseColorToRgb(color);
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
    remoteOverrides?: RemoteCharacterOverrides,
    visibilityContext?: RadarVisibilityContext
  ): void {
    const playerKey = isSplitScreen ? viewer.playerId || viewer.id : "primary";
    const mode = radarSettingsStore.getModeForPlayer(playerKey);
    if (mode === "off") return;

    const settings = radarSettingsStore.getSettings();
    const nowMs = performance.now();

    const viewerOverride =
      remoteOverrides?.get(viewer.playerId) ??
      (viewer.serverCharId ? remoteOverrides?.get(viewer.serverCharId) : undefined) ??
      remoteOverrides?.get(viewer.id);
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
      remoteOverrides,
      visibilityContext
    );

    ctx.save();
    ctx.beginPath();
    ctx.rect(vp.x, vp.y, vp.width, vp.height);
    ctx.clip();

    if (mode === "compass") {
      this.renderCompass(
        ctx,
        viewer,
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
    viewer: Character,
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
    const viewerColor = settings.showColor ? resolveCharacterColor(viewer) : "#cbd5e1";
    const iconScale = settings.compassIconScale;
    const strokeScale = Math.sqrt(iconScale);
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
    const legendItems = getActiveLegendItems(settings);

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
        const tickTip = 7 * strokeScale;
        const tickHalfW = 4.5 * strokeScale;
        ctx.beginPath();
        ctx.moveTo(fPt.x + ca * tickTip, fPt.y + sa * tickTip);
        ctx.lineTo(fPt.x - sa * tickHalfW, fPt.y + ca * tickHalfW);
        ctx.lineTo(fPt.x + sa * tickHalfW, fPt.y - ca * tickHalfW);
        ctx.closePath();
        ctx.fillStyle = colorWithAlpha(viewerColor, 0.85 * baseOpacity);
        ctx.fill();
        ctx.strokeStyle = isLightColor(viewerColor)
          ? `rgba(15, 23, 42, ${(0.82 * baseOpacity).toFixed(3)})`
          : `rgba(255, 255, 255, ${(0.82 * baseOpacity).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Legend inside the compass at the top (drawn before pings so character pings overlap it)
    if (legendItems.length > 0) {
      const topPt = getCompassPoint(-Math.PI / 2);
      const distAbove = oy - topPt.y;
      if (distAbove >= 28) {
        const legScale = clamp(Math.sqrt(iconScale), 0.85, 1.25);
        const emojiPx = Math.round(12 * legScale);
        const dotR = 3.6 * legScale;
        const cellW = Math.round(31 * legScale);
        const rowH = Math.round(18 * legScale);
        const padX = 7;
        const padY = 3;

        let legendY = topPt.y + (settings.compassShowRingOutline ? 20 : 10);
        const dy = Math.max(0, oy - (legendY + rowH * 0.5));
        const chordW = 2 * Math.sqrt(Math.max(0, R * R - dy * dy));
        const maxSingleRowW = Math.max(64, chordW - 14);
        const singleRowW = padX * 2 + legendItems.length * cellW;

        let rows: RadarLegendItem[][];
        if (singleRowW > maxSingleRowW && legendItems.length > 2) {
          const splitIdx = Math.ceil(legendItems.length / 2);
          rows = [legendItems.slice(0, splitIdx), legendItems.slice(splitIdx)];
        } else {
          rows = [legendItems];
        }

        const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
        const pillW = padX * 2 + maxCols * cellW;
        const pillH = padY * 2 + rows.length * rowH;

        const maxLegendY = oy - 18 - pillH;
        if (legendY > maxLegendY) {
          legendY = Math.max(topPt.y + 4, maxLegendY);
        }
        const pillX = clamp(ox - pillW * 0.5, vp.x + 4, vp.x + vp.width - pillW - 4);

        ctx.save();
        ctx.globalAlpha = baseOpacity;
        ctx.fillStyle = "rgba(9, 13, 22, 0.52)";
        ctx.beginPath();
        ctx.roundRect(pillX, legendY, pillW, pillH, 7);
        ctx.fill();
        ctx.strokeStyle = "rgba(148, 163, 184, 0.32)";
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.font = `${emojiPx}px ${EMOJI_FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const row = rows[rIdx];
          const rowW = row.length * cellW;
          const rowStartX = pillX + (pillW - rowW) * 0.5;
          const rowCenterY = legendY + padY + rIdx * rowH + rowH * 0.5;
          for (let cIdx = 0; cIdx < row.length; cIdx++) {
            const item = row[cIdx];
            const cellX = rowStartX + cIdx * cellW;
            ctx.fillText(item.emoji, cellX + cellW * 0.36, rowCenterY + 0.5);
            drawLegendDot(ctx, cellX + cellW * 0.77, rowCenterY, dotR, item.color, 1.2);
          }
        }
        ctx.restore();
      }
    }

    // 3. Render pings (non-character dots first, characters LAST on top)
    const ordered = [...entries].sort((a, b) => {
      const aRank = a.category === "character" ? 2 : a.category === "bullet" ? 0 : 1;
      const bRank = b.category === "character" ? 2 : b.category === "bullet" ? 0 : 1;
      return aRank - bRank;
    });

    for (const entry of ordered) {
      let alpha = baseOpacity;
      let isLostSight = false;
      let lostElapsedMs = 0;

      if (entry.currentlyVisible) {
        const shouldHideOnScreen =
          !settings.showOnScreenTargetsOnCompass ||
          (settings.hideOnScreenObjectsOnCompass && entry.category !== "character");
        if (shouldHideOnScreen) {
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
        const progress = clamp(elapsed / fadeMs, 0, 1);
        const fadeAlpha = Math.pow(1 - progress, 0.9);
        if (entry.category === "character") {
          const flash = 0.25 + 0.75 * (0.5 + 0.5 * Math.cos(elapsed * 0.022));
          alpha = baseOpacity * fadeAlpha * flash;
        } else {
          alpha = baseOpacity * fadeAlpha;
        }
        isLostSight = true;
        lostElapsedMs = elapsed;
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

      ctx.save();
      ctx.globalAlpha = alpha;

      // Non-character objects: small colored dot matching the legend
      if (!isChar) {
        const dotColor = settings.showColor
          ? getCategoryDotColor(entry.category, entry.color)
          : "#cbd5e1";
        const dotRadius = (isBullet ? 3.0 : 4.5) * scaleFactor * clamp(iconScale, 0.65, 2.2);
        drawLegendDot(ctx, pt.x, pt.y, dotRadius, dotColor, 1.2 * strokeScale);
        ctx.restore();
        continue;
      }

      const pipRadius = 12.5 * scaleFactor * iconScale;
      const pipColor = settings.showColor ? entry.color : "#cbd5e1";
      const useLostCharFlashStyle = isLostSight;

      // Subtle expanding ping halo ring for lost-sight characters
      if (useLostCharFlashStyle) {
        const pingPhase = (lostElapsedMs % 550) / 550;
        ctx.save();
        ctx.globalAlpha = alpha * (1 - pingPhase) * 0.75;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pipRadius + (3 + pingPhase * 8) * iconScale, 0, Math.PI * 2);
        ctx.strokeStyle = settings.showColor ? pipColor : "#f8fafc";
        ctx.lineWidth = 1.6 * strokeScale;
        ctx.stroke();
        ctx.restore();
      }

      // Outward chevron arrow for characters
      {
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const tipDist = pipRadius + 5 * iconScale;
        const baseDist = pipRadius - 1 * iconScale;
        const halfW = 4 * iconScale;
        ctx.beginPath();
        ctx.moveTo(pt.x + ca * tipDist, pt.y + sa * tipDist);
        ctx.lineTo(pt.x + ca * baseDist - sa * halfW, pt.y + sa * baseDist + ca * halfW);
        ctx.lineTo(pt.x + ca * baseDist + sa * halfW, pt.y + sa * baseDist - ca * halfW);
        ctx.closePath();
        ctx.fillStyle = pipColor;
        ctx.fill();
        if (useLostCharFlashStyle) {
          ctx.lineWidth = 1 * strokeScale;
          ctx.strokeStyle = "#ffffff";
          ctx.stroke();
        }
      }

      // Main pip badge
      const lightPip = isLightColor(pipColor);
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pipRadius, 0, Math.PI * 2);
      if (settings.showColor) {
        ctx.fillStyle = pipColor;
        ctx.fill();
        ctx.lineWidth = (useLostCharFlashStyle ? 2.2 : 2.0) * strokeScale;
        ctx.strokeStyle = useLostCharFlashStyle
          ? "#ffffff"
          : lightPip
          ? "rgba(15, 23, 42, 0.82)"
          : "#ffffff";
        ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
        ctx.fill();
        ctx.lineWidth = (useLostCharFlashStyle ? 2 : 2.2) * strokeScale;
        ctx.strokeStyle = useLostCharFlashStyle ? "#f8fafc" : pipColor;
        ctx.stroke();
      }

      // Optional HP arc for characters
      if (settings.showHealthRing && entry.hpRatio !== null) {
        const hpColor =
          entry.hpRatio > 0.5 ? "#22c55e" : entry.hpRatio > 0.25 ? "#f59e0b" : "#ef4444";
        ctx.beginPath();
        ctx.arc(
          pt.x,
          pt.y,
          pipRadius + 2.8 * strokeScale,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * entry.hpRatio
        );
        ctx.strokeStyle = hpColor;
        ctx.lineWidth = 2 * strokeScale;
        ctx.stroke();
      }

      // Emoji or inner dot
      if (settings.showEmoji) {
        ctx.font = `${Math.round(pipRadius * 1.15)}px ${EMOJI_FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(entry.emoji, pt.x, pt.y + 0.5);
      } else if (settings.showColor) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pipRadius * 0.28, 0, Math.PI * 2);
        ctx.fillStyle = lightPip ? "rgba(15, 23, 42, 0.55)" : "rgba(255, 255, 255, 0.45)";
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pipRadius * 0.48, 0, Math.PI * 2);
        ctx.fillStyle = pipColor;
        ctx.fill();
      }

      // Elevation indicator (▲ above / ▼ below)
      if (settings.showElevationIndicator) {
        const dz = entry.lastSeenZ - viewerZ;
        if (Math.abs(dz) > 0.65) {
          ctx.font = `bold ${Math.round(8 * clamp(iconScale, 0.85, 1.6))}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = dz > 0 ? "#7dd3fc" : "#fdba74";
          ctx.fillText(
            dz > 0 ? "▲" : "▼",
            pt.x,
            pt.y + (dz > 0 ? -pipRadius - 6 * strokeScale : pipRadius + 6 * strokeScale)
          );
        }
      }

      // Optional distance text & character name
      if (settings.showDistanceText || settings.showCharacterNames) {
        const labelParts: string[] = [];
        if (settings.showCharacterNames && entry.name) labelParts.push(entry.name);
        if (settings.showDistanceText) labelParts.push(`${Math.round(dist)}m`);
        const label = labelParts.join(" ");
        if (label) {
          const offsetY =
            settings.showElevationIndicator && entry.lastSeenZ - viewerZ < -0.65
              ? pipRadius + 15 * strokeScale
              : pipRadius + 9 * strokeScale;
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
    viewer: Character,
    viewerX: number,
    viewerY: number,
    viewerZ: number,
    viewerFacing: number,
    entries: TrackedRadarEntry[],
    vp: CanvasViewport,
    settings: RadarSettings,
    nowMs: number
  ): void {
    const viewerColor = settings.showColor ? resolveCharacterColor(viewer) : "#cbd5e1";
    const iconScale = settings.mapIconScale;
    const strokeScale = Math.sqrt(iconScale);
    const arenaW = Math.max(1, arena.width);
    const arenaH = Math.max(1, arena.height);
    const availW = vp.width * settings.mapScale;
    const availH = vp.height * settings.mapScale;
    const mapPxPerUnit = Math.min(availW / arenaW, availH / arenaH);
    const mapW = arenaW * mapPxPerUnit;
    const mapH = arenaH * mapPxPerUnit;

    const legendItems = getActiveLegendItems(settings);
    const legScale = clamp(Math.sqrt(iconScale), 0.85, 1.3);
    const legendGap = 8;
    const legendPadX = 7;
    const legendPadY = 6;
    const legendEmojiPx = Math.round(13 * legScale);
    const legendDotR = 4.0 * legScale;
    let legendRowH = Math.round(21 * legScale);
    if (legendItems.length > 0 && legendPadY * 2 + legendItems.length * legendRowH > mapH - 8) {
      legendRowH = Math.max(13, Math.floor((mapH - 8 - legendPadY * 2) / legendItems.length));
    }
    const legendW = Math.round(42 * legScale);
    const legendH = legendPadY * 2 + legendItems.length * legendRowH;

    let mapX = vp.x + (vp.width - mapW) * 0.5;
    if (legendItems.length > 0 && mapX + mapW + legendGap + legendW > vp.x + vp.width - 6) {
      mapX = Math.max(vp.x + 6, vp.x + vp.width - 6 - legendW - legendGap - mapW);
    }
    const mapY = vp.y + (vp.height - mapH) * 0.5;

    const toMapX = (wx: number) => mapX + wx * mapPxPerUnit;
    const toMapY = (wy: number) => mapY + wy * mapPxPerUnit;

    const ts = arena.tileSize || 1;
    const cols = arena.cols;
    const rows = arena.rows;
    const colX: number[] = [];
    for (let c = 0; c <= cols; c++) {
      colX.push(Math.round(mapX + c * ts * mapPxPerUnit));
    }
    const rowY: number[] = [];
    for (let r = 0; r <= rows; r++) {
      rowY.push(Math.round(mapY + r * ts * mapPxPerUnit));
    }
    const frameX = colX[0] ?? Math.round(mapX);
    const frameY = rowY[0] ?? Math.round(mapY);
    const frameW = (colX[cols] ?? Math.round(mapX + mapW)) - frameX;
    const frameH = (rowY[rows] ?? Math.round(mapY + mapH)) - frameY;

    ctx.save();
    ctx.globalAlpha = settings.mapOpacity;

    // 1. Translucent map backdrop & subtle border
    ctx.fillStyle = "rgba(9, 13, 22, 0.52)";
    ctx.beginPath();
    ctx.roundRect(frameX, frameY, frameW, frameH, 10);
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Clip contents inside minimap frame (nested save so legend can draw outside right border)
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(frameX, frameY, frameW, frameH, 10);
    ctx.clip();

    // Subtle tile grid only between adjacent open-floor cells so lines never bleed through walls
    ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let c = 1; c < cols; c++) {
      const gx = colX[c];
      for (let r = 0; r < rows; r++) {
        if (!arena.hasWall(c - 1, r) && !arena.hasWall(c, r)) {
          ctx.moveTo(gx, rowY[r]);
          ctx.lineTo(gx, rowY[r + 1]);
        }
      }
    }
    for (let r = 1; r < rows; r++) {
      const gy = rowY[r];
      for (let c = 0; c < cols; c++) {
        if (!arena.hasWall(c, r - 1) && !arena.hasWall(c, r)) {
          ctx.moveTo(colX[c], gy);
          ctx.lineTo(colX[c + 1], gy);
        }
      }
    }
    ctx.stroke();

    // Walls: single unified fill pass (zero overlapping seams) + exterior-only outline pass
    if (settings.mapShowWalls) {
      const maxWh = Math.max(0.5, arena.wallHeight || 1);
      const sampleWallHeight =
        settings.mapShowWallHeights && arena.walls.length > 0
          ? arena.walls[0].wallHeight
          : maxWh;
      const heightRatio = settings.mapShowWallHeights
        ? clamp(sampleWallHeight / (maxWh * 1.4), 0.35, 1)
        : 0.65;

      ctx.fillStyle = `rgba(100, 116, 139, ${(0.28 + heightRatio * 0.48).toFixed(3)})`;
      ctx.beginPath();
      for (let r = 0; r < rows; r++) {
        const y0 = rowY[r];
        const h = rowY[r + 1] - y0;
        for (let c = 0; c < cols; c++) {
          if (!arena.hasWall(c, r)) continue;
          const x0 = colX[c];
          const w = colX[c + 1] - x0;
          ctx.rect(x0, y0, w, h);
        }
      }
      ctx.fill();

      ctx.strokeStyle = `rgba(226, 232, 240, ${(0.25 + heightRatio * 0.35).toFixed(3)})`;
      ctx.lineWidth = 1.25;
      ctx.lineCap = "square";
      ctx.beginPath();
      for (let r = 0; r < rows; r++) {
        const y0 = rowY[r];
        const y1 = rowY[r + 1];
        for (let c = 0; c < cols; c++) {
          if (!arena.hasWall(c, r)) continue;
          const x0 = colX[c];
          const x1 = colX[c + 1];
          if (r > 0 && !arena.hasWall(c, r - 1)) {
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y0);
          }
          if (r < rows - 1 && !arena.hasWall(c, r + 1)) {
            ctx.moveTo(x0, y1);
            ctx.lineTo(x1, y1);
          }
          if (c > 0 && !arena.hasWall(c - 1, r)) {
            ctx.moveTo(x0, y0);
            ctx.lineTo(x0, y1);
          }
          if (c < cols - 1 && !arena.hasWall(c + 1, r)) {
            ctx.moveTo(x1, y0);
            ctx.lineTo(x1, y1);
          }
        }
      }
      ctx.stroke();
    }

    // 2. Lost-sight expanding airbrush uncertainty clouds (non-character items first, then characters)
    const expandSec = settings.mapLostSightExpandSec;
    if (expandSec > 0) {
      const lostEntries = entries
        .filter((e) => !e.currentlyVisible && e.lostSightAtMs !== null)
        .sort((a, b) => (a.category === "character" ? 1 : 0) - (b.category === "character" ? 1 : 0));
      for (const entry of lostEntries) {
        if (entry.category !== "character" && !settings.mapLostSightAffectsItems) continue;
        const elapsedSec = (nowMs - entry.lostSightAtMs!) / 1000;
        if (elapsedSec < 0 || elapsedSec >= expandSec) continue;

        const isChar = entry.category === "character";
        const progress = elapsedSec / expandSec;
        const cloudAlpha = Math.pow(1 - progress, 1.35) * 0.72;
        const worldRadius =
          Math.max(entry.colliderRadius, 0.35) + elapsedSec * settings.mapLostSightExpandSpeed;
        const pxRadius = Math.max(8, worldRadius * mapPxPerUnit);
        const mx = toMapX(entry.lastSeenX);
        const my = toMapY(entry.lastSeenY);
        const tint = settings.showColor
          ? getCategoryDotColor(entry.category, entry.color)
          : "#94a3b8";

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

        const ghostAlpha = Math.pow(1 - progress, 1.8) * 0.7;
        if (isChar) {
          if (settings.showEmoji && ghostAlpha > 0.05) {
            ctx.globalAlpha = settings.mapOpacity * ghostAlpha;
            ctx.font = `${Math.round(13 * iconScale)}px ${EMOJI_FONT}`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(entry.emoji, mx, my + 0.5);
          }
        } else if (ghostAlpha > 0.05) {
          ctx.globalAlpha = settings.mapOpacity * ghostAlpha;
          drawLegendDot(
            ctx,
            mx,
            my,
            (entry.category === "bullet" ? 2.5 : 3.8) * iconScale,
            tint,
            1.1 * strokeScale
          );
        }
        ctx.restore();
      }
    }

    // 3. Range circle when range-limited
    const vx = toMapX(viewerX);
    const vy = toMapY(viewerY);
    const sightSettings = sightSettingsStore.getSettings();
    if (sightSettings.visionMode !== "seeEverything" && sightSettings.maxRange > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(vx, vy, sightSettings.maxRange * mapPxPerUnit, 0, Math.PI * 2);
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = colorWithAlpha(viewerColor, 0.45);
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Live visible markers (non-character dots first, character pings LAST on top)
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

      // Non-character objects: small colored dot matching the legend
      if (!isChar) {
        const dotColor = settings.showColor
          ? getCategoryDotColor(entry.category, entry.color)
          : "#cbd5e1";
        const dotR = (isBullet ? 2.5 : 3.8) * iconScale;
        drawLegendDot(ctx, mx, my, dotR, dotColor, 1.2 * strokeScale);
        continue;
      }

      const markerR = 10 * iconScale;
      const pipColor = settings.showColor ? entry.color : "#cbd5e1";

      ctx.save();
      if (settings.showFacingDirection && entry.facingAngle !== null) {
        const fa = entry.facingAngle;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.arc(mx, my, markerR + 10 * iconScale, fa - 0.35, fa + 0.35);
        ctx.closePath();
        ctx.fillStyle = colorWithAlpha(pipColor, 0.35);
        ctx.fill();
      }

      const lightPip = isLightColor(pipColor);
      ctx.beginPath();
      ctx.arc(mx, my, markerR, 0, Math.PI * 2);
      if (settings.showColor) {
        ctx.fillStyle = pipColor;
        ctx.fill();
        ctx.lineWidth = 2.0 * strokeScale;
        ctx.strokeStyle = lightPip ? "rgba(15, 23, 42, 0.82)" : "#ffffff";
        ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
        ctx.fill();
        ctx.lineWidth = 2 * strokeScale;
        ctx.strokeStyle = pipColor;
        ctx.stroke();
      }

      if (settings.showHealthRing && entry.hpRatio !== null) {
        const hpColor =
          entry.hpRatio > 0.5 ? "#22c55e" : entry.hpRatio > 0.25 ? "#f59e0b" : "#ef4444";
        ctx.beginPath();
        ctx.arc(
          mx,
          my,
          markerR + 2.5 * strokeScale,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * entry.hpRatio
        );
        ctx.strokeStyle = hpColor;
        ctx.lineWidth = 2 * strokeScale;
        ctx.stroke();
      }

      if (settings.showEmoji) {
        ctx.font = `${Math.round(markerR * 1.15)}px ${EMOJI_FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(entry.emoji, mx, my + 0.5);
      } else if (settings.showColor) {
        ctx.beginPath();
        ctx.arc(mx, my, markerR * 0.28, 0, Math.PI * 2);
        ctx.fillStyle = lightPip ? "rgba(15, 23, 42, 0.55)" : "rgba(255, 255, 255, 0.45)";
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(mx, my, markerR * 0.5, 0, Math.PI * 2);
        ctx.fillStyle = pipColor;
        ctx.fill();
      }

      if (settings.showElevationIndicator) {
        const dz = entry.lastSeenZ - viewerZ;
        if (Math.abs(dz) > 0.65) {
          ctx.font = `bold ${Math.round(8 * clamp(iconScale, 0.85, 1.6))}px sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillStyle = dz > 0 ? "#7dd3fc" : "#fdba74";
          ctx.fillText(dz > 0 ? "▲" : "▼", mx, my - markerR - 5 * strokeScale);
        }
      }

      if (settings.showDistanceText || settings.showCharacterNames) {
        const parts: string[] = [];
        if (settings.showCharacterNames && entry.name) parts.push(entry.name);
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

    // 5. Viewer self marker (always crisp on top with modest flashing airbrush halo)
    const selfR = (settings.showEmoji ? 10 : 8.5) * iconScale;
    const pulseWave = 0.5 + 0.5 * Math.sin(nowMs * 0.0055);
    const pulse = Math.pow(pulseWave, 1.25);
    const auraR = selfR + (10 + pulse * 8) * iconScale;
    const coreAlpha = 0.16 + pulse * 0.52;

    const auraGrad = ctx.createRadialGradient(vx, vy, 0, vx, vy, auraR);
    auraGrad.addColorStop(0.0, `rgba(255, 255, 255, ${(coreAlpha * 0.95).toFixed(3)})`);
    auraGrad.addColorStop(0.38, colorWithAlpha(viewerColor, coreAlpha * 0.65));
    auraGrad.addColorStop(0.72, colorWithAlpha(viewerColor, coreAlpha * 0.22));
    auraGrad.addColorStop(1.0, colorWithAlpha(viewerColor, 0));
    ctx.beginPath();
    ctx.arc(vx, vy, auraR, 0, Math.PI * 2);
    ctx.fillStyle = auraGrad;
    ctx.fill();

    if (settings.showFacingDirection) {
      ctx.beginPath();
      ctx.moveTo(vx, vy);
      ctx.arc(vx, vy, 26 * iconScale, viewerFacing - 0.38, viewerFacing + 0.38);
      ctx.closePath();
      ctx.fillStyle = colorWithAlpha(viewerColor, 0.34);
      ctx.fill();
    }

    const viewerContrast = isLightColor(viewerColor) ? "#0f172a" : "#ffffff";
    ctx.beginPath();
    ctx.arc(vx, vy, selfR, 0, Math.PI * 2);
    ctx.fillStyle = viewerColor;
    ctx.fill();
    ctx.lineWidth = 2.4 * strokeScale;
    ctx.strokeStyle = viewerContrast;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(vx, vy, selfR + 2.4 * strokeScale, 0, Math.PI * 2);
    ctx.lineWidth = 1.2 * strokeScale;
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.3 + pulse * 0.5).toFixed(3)})`;
    ctx.stroke();

    if (settings.showEmoji) {
      ctx.font = `${Math.round(selfR * 1.15)}px ${EMOJI_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(resolveCharacterEmoji(viewer), vx, vy + 0.5);
    } else {
      ctx.beginPath();
      ctx.arc(vx, vy, 2.6 * iconScale, 0, Math.PI * 2);
      ctx.fillStyle = viewerContrast;
      ctx.fill();
    }

    // Restore minimap interior clip before drawing legend outside right border
    ctx.restore();

    // 6. Vertical category legend running down the outside of the right border
    if (legendItems.length > 0) {
      const legendX = clamp(frameX + frameW + legendGap, vp.x + 4, vp.x + vp.width - legendW - 4);
      const legendY = clamp(frameY + 4, frameY, Math.max(frameY, frameY + frameH - legendH));

      ctx.save();
      ctx.globalAlpha = clamp(settings.mapOpacity + 0.18, 0.35, 1);
      ctx.fillStyle = "rgba(9, 13, 22, 0.60)";
      ctx.beginPath();
      ctx.roundRect(legendX, legendY, legendW, legendH, 8);
      ctx.fill();
      ctx.strokeStyle = "rgba(148, 163, 184, 0.50)";
      ctx.lineWidth = 1.25;
      ctx.stroke();

      ctx.font = `${legendEmojiPx}px ${EMOJI_FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const emojiX = legendX + legendPadX + (legendW - legendPadX * 2) * 0.32;
      const dotX = legendX + legendPadX + (legendW - legendPadX * 2) * 0.80;
      for (let i = 0; i < legendItems.length; i++) {
        const item = legendItems[i];
        const rowYCenter = legendY + legendPadY + i * legendRowH + legendRowH * 0.5;
        ctx.fillText(item.emoji, emojiX, rowYCenter + 0.5);
        drawLegendDot(ctx, dotX, rowYCenter, legendDotR, item.color, 1.2);
      }
      ctx.restore();
    }

    ctx.restore();
  }
}
