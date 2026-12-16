import type { Character } from "../character/Character.js";
import type { BlockDeviceChannel } from "../input/schema/ControlBlockInheritance.js";
import {
  buildDynamicControlLegend,
  computeLegendSignature,
  getControlSchemaRevision,
  subscribeControlSchemaRevision,
  type ControlLegendItem,
} from "../input/schema/ControlLegendBuilder.js";
import { getPlayerViewportRect, type PlayerViewportRect } from "./ViewportLayout.js";

export interface ControlMapLiveTarget {
  character: Character;
  device: BlockDeviceChannel;
  playerNumber?: number;
  playerColor?: string;
  gamepadSlotIndex?: number | null;
}

export interface ControlMapOpenOptions {
  playerId: string;
  character: Character;
  device: BlockDeviceChannel;
  playerNumber: number;
  playerColor?: string;
  gamepadSlotIndex?: number | null;
  resolveLiveTarget?: () => ControlMapLiveTarget | null;
}

interface BindingEntry {
  action: string;
  chordPrefix?: string;
  subLabel?: string;
  stagePrefix?: string;
  isStageSelector?: boolean;
  stageActive?: boolean;
  triggerHint?: string;
  color: string;
  bg: string;
  blockType: string;
}

interface ActiveControlMap {
  options: ControlMapOpenOptions;
  rootEl: HTMLElement;
  bodyEl: HTMLElement;
  headerTitleEl: HTMLElement;
  headerPlayerPillEl: HTMLElement;
  headerDeviceEl: HTMLElement;
  headerHintEl: HTMLElement;
  lastRect: PlayerViewportRect | null;
  lastSig: string;
  openedAt: number;
  targetGamepadIndex: number | null;
  awaitingCancelRelease: boolean;
  prevCancelPressed: boolean;
}

function escapeSvg(str: string): string {
  return (str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getCategoryStyle(blockType: string): { color: string; bg: string } {
  switch (blockType) {
    case "walkSprint":
    case "locomotion":
    case "rollMovement":
    case "flight":
    case "locomotionStance":
    case "jump":
      return { color: "#34d399", bg: "rgba(16, 185, 129, 0.20)" };
    case "laser":
    case "melee":
    case "telepunch":
    case "slam":
    case "vomit":
      return { color: "#fbbf24", bg: "rgba(245, 158, 11, 0.22)" };
    case "telekinesis":
    case "grapple":
      return { color: "#c084fc", bg: "rgba(168, 85, 247, 0.22)" };
    case "throw":
    case "itemInteraction":
      return { color: "#38bdf8", bg: "rgba(56, 189, 248, 0.20)" };
    case "facing":
    case "cursor":
      return { color: "#7dd3fc", bg: "rgba(14, 165, 233, 0.20)" };
    default:
      return { color: "#60a5fa", bg: "rgba(59, 130, 246, 0.18)" };
  }
}

function dedupeActionTexts(entries: BindingEntry[]): string[] {
  const out: string[] = [];
  const seenFlat = new Set<string>();
  const stagedGroups = new Map<string, { prefix: string; actions: string[]; seenActions: Set<string>; outIdx: number }>();

  for (const e of entries) {
    if (e.stagePrefix && !e.isStageSelector) {
      const chordPart = e.chordPrefix ? `${e.chordPrefix}+ ` : e.subLabel ? `${e.subLabel} ` : "";
      const prefix = `${e.stagePrefix}→ ${chordPart}`;
      const gKey = `${e.stagePrefix.toLowerCase()}|${chordPart.toLowerCase()}`;
      let grp = stagedGroups.get(gKey);
      if (!grp) {
        grp = { prefix, actions: [], seenActions: new Set<string>(), outIdx: out.length };
        stagedGroups.set(gKey, grp);
        out.push("");
      }
      const actKey = e.action.trim().toLowerCase();
      if (!grp.seenActions.has(actKey)) {
        grp.seenActions.add(actKey);
        grp.actions.push(e.action.trim());
      }
      out[grp.outIdx] = `${grp.prefix}${grp.actions.join(" / ")}`;
      continue;
    }

    const prefix = e.chordPrefix ? `${e.chordPrefix}+ ` : e.subLabel ? `${e.subLabel} ` : "";
    const text = `${prefix}${e.action}`.trim();
    const key = text.toLowerCase();
    if (seenFlat.has(key)) continue;
    seenFlat.add(key);
    out.push(text);
  }
  return out.filter(Boolean);
}

/**
 * Word-wraps a list of action labels to fit cleanly inside a box/keycap width.
 */
function wrapActionLines(texts: string[], maxCharsPerLine: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const raw of texts) {
    if (lines.length >= maxLines) break;
    if (raw.length <= maxCharsPerLine) {
      lines.push(raw);
      continue;
    }
    const words = raw.split(/\s+/);
    let cur = "";
    for (const w of words) {
      const candidate = cur ? `${cur} ${w}` : w;
      if (candidate.length <= maxCharsPerLine) {
        cur = candidate;
      } else {
        if (cur) {
          lines.push(cur);
          if (lines.length >= maxLines) break;
        }
        cur = w.length > maxCharsPerLine ? w.slice(0, maxCharsPerLine - 1) + "…" : w;
      }
    }
    if (cur && lines.length < maxLines) {
      lines.push(cur);
    }
  }
  return lines.slice(0, maxLines);
}

// ============================================================================
// GAMEPAD GRAPHICAL SVG BUILDER (Zero-Crossing Layout)
// ============================================================================

function resolveGamepadAnchor(token: string): { anchorId: string; subLabel?: string } {
  const t = token.trim();
  if (t === "LT" || t.startsWith("LT ")) return { anchorId: "LT", subLabel: t === "LT" ? undefined : t.slice(3) };
  if (t === "RT" || t.startsWith("RT ")) return { anchorId: "RT", subLabel: t === "RT" ? undefined : t.slice(3) };
  if (t === "LB") return { anchorId: "LB" };
  if (t === "RB") return { anchorId: "RB" };
  if (t === "A" || t === "B" || t === "X" || t === "Y") return { anchorId: t };
  if (t === "L3") return { anchorId: "L-Stick", subLabel: "L3:" };
  if (t === "R3") return { anchorId: "R-Stick", subLabel: "R3:" };
  if (t.startsWith("L-Stick")) {
    const rest = t.slice("L-Stick".length).trim();
    return { anchorId: "L-Stick", subLabel: rest || undefined };
  }
  if (t.startsWith("R-Stick")) {
    const rest = t.slice("R-Stick".length).trim();
    return { anchorId: "R-Stick", subLabel: rest || undefined };
  }
  if (t === "D-Pad") return { anchorId: "D-Pad" };
  if (t === "D-Up") return { anchorId: "D-Pad", subLabel: "↑" };
  if (t === "D-Down") return { anchorId: "D-Pad", subLabel: "↓" };
  if (t === "D-Left") return { anchorId: "D-Pad", subLabel: "←" };
  if (t === "D-Right") return { anchorId: "D-Pad", subLabel: "→" };
  if (t === "Back") return { anchorId: "Back" };
  if (t === "Start") return { anchorId: "Start" };
  return { anchorId: t };
}

function buildGamepadSvg(items: ControlLegendItem[]): string {
  const bindings = new Map<string, BindingEntry[]>();
  const addBinding = (anchorId: string, entry: BindingEntry) => {
    const arr = bindings.get(anchorId) || [];
    arr.push(entry);
    bindings.set(anchorId, arr);
  };

  for (const item of items) {
    if (!item.keys.length) continue;
    const style = getCategoryStyle(item.blockType);

    // Handle directional moveKeyCodes when not collapsed to "D-Pad"
    if (item.moveKeyCodes && item.keys[0] !== "D-Pad") {
      const dirs: Array<{ code?: string; glyph: string; isVerbHolder?: boolean }> = [
        { code: item.moveKeyCodes.up, glyph: "↑" },
        { code: item.moveKeyCodes.left, glyph: "←" },
        { code: item.moveKeyCodes.down, glyph: "↓", isVerbHolder: true },
        { code: item.moveKeyCodes.right, glyph: "→" },
      ];
      let verbPlaced = false;
      for (const d of dirs) {
        if (!d.code) continue;
        const { anchorId, subLabel } = resolveGamepadAnchor(d.code);
        const label = d.isVerbHolder || (!item.moveKeyCodes.down && !verbPlaced) ? item.action : d.glyph;
        if (label === item.action) verbPlaced = true;
        addBinding(anchorId, {
          action: label,
          subLabel: subLabel ? `${subLabel} ${d.glyph}` : (label === d.glyph ? undefined : d.glyph),
          color: style.color,
          bg: style.bg,
          blockType: item.blockType,
        });
      }
      continue;
    }

    const primaryTok = item.keys[item.keys.length - 1];
    const chordTokens = item.keys.slice(0, -1);
    const { anchorId, subLabel } = resolveGamepadAnchor(primaryTok);

    addBinding(anchorId, {
      action: item.action,
      chordPrefix: chordTokens.length > 0 ? chordTokens.join("+") : undefined,
      subLabel,
      stagePrefix: item.stageKey,
      color: style.color,
      bg: style.bg,
      blockType: item.blockType,
    });

    if (item.stageKey) {
      const stageAnchor = resolveGamepadAnchor(item.stageKey);
      addBinding(stageAnchor.anchorId, {
        action: item.stageLabel || item.action,
        subLabel: stageAnchor.subLabel,
        isStageSelector: true,
        stageActive: Boolean(item.stageActive),
        triggerHint: item.keys.join("+"),
        color: item.stageActive ? "#38bdf8" : style.color,
        bg: item.stageActive ? "rgba(14, 116, 144, 0.35)" : style.bg,
        blockType: item.blockType,
      });
    }

    for (const cTok of chordTokens) {
      const cAnchor = resolveGamepadAnchor(cTok);
      if (cAnchor.anchorId !== anchorId) {
        addBinding(cAnchor.anchorId, {
          action: item.action,
          subLabel: `${cAnchor.subLabel ? `${cAnchor.subLabel} ` : ""}+${primaryTok}:`,
          color: style.color,
          bg: style.bg,
          blockType: item.blockType,
        });
      }
    }
  }

  // Always show center system buttons (preserving any user-bound actions on Back/Start)
  const userBackEntries = bindings.get("Back") || [];
  const userStartEntries = bindings.get("Start") || [];
  bindings.set("Back", [
    {
      action: "Control Map",
      color: "#38bdf8",
      bg: "rgba(56, 189, 248, 0.22)",
      blockType: "system",
    },
    ...userBackEntries,
  ]);
  bindings.set("Start", [
    {
      action: "Quick Menu",
      color: "#94a3b8",
      bg: "rgba(148, 163, 184, 0.18)",
      blockType: "system",
    },
    ...userStartEntries,
  ]);

  const isBound = (id: string): boolean => (bindings.get(id)?.length ?? 0) > 0;
  const hasStageActive = (id: string): boolean =>
    Boolean(bindings.get(id)?.some((e) => e.stageActive));
  const activeColor = (id: string, fallback = "#475569"): string => {
    if (hasStageActive(id)) return "#38bdf8";
    return bindings.get(id)?.[0]?.color || fallback;
  };

  const faceColors: Record<"A" | "B" | "X" | "Y", string> = {
    A: "#22c55e",
    B: "#ef4444",
    X: "#3b82f6",
    Y: "#f59e0b",
  };

  const faceStyle = (btn: "A" | "B" | "X" | "Y") => {
    const active = isBound(btn);
    if (!active) return { fill: "#182235", stroke: "#475569", text: "#64748b", width: 2 };
    if (hasStageActive(btn)) return { fill: "rgba(56, 189, 248, 0.32)", stroke: "#38bdf8", text: "#f8fafc", width: 2.8 };
    const c = faceColors[btn];
    return { fill: `${c}33`, stroke: c, text: "#f8fafc", width: 2 };
  };

  interface PreparedSideBox {
    boxX: number;
    idealCenterY: number;
    boxY: number;
    boxW: number;
    boxH: number;
    title: string;
    lines: string[];
    accent: string;
    isActiveStage: boolean;
    anchorX: number;
    anchorY: number;
    side: "left" | "right";
    isFaceCard?: boolean;
    faceButtons?: Array<"Y" | "B" | "X" | "A">;
  }

  const makeSideBox = (
    boxX: number,
    idealCenterY: number,
    boxW: number,
    title: string,
    entries: BindingEntry[],
    anchorX: number,
    anchorY: number,
    side: "left" | "right"
  ): PreparedSideBox => {
    const isActiveStage = entries.some((e) => e.stageActive);
    const accent = isActiveStage ? "#38bdf8" : (entries[0]?.color || "#38bdf8");
    const lines = wrapActionLines(dedupeActionTexts(entries), 23, 5);
    const boxH = 26 + Math.max(1, lines.length) * 15;
    return {
      boxX,
      idealCenterY,
      boxY: Math.round(idealCenterY - boxH / 2),
      boxW,
      boxH,
      title,
      lines,
      accent,
      isActiveStage,
      anchorX,
      anchorY,
      side,
    };
  };

  const leftBoxes: PreparedSideBox[] = [];
  if (isBound("LT")) {
    leftBoxes.push(makeSideBox(14, 72, 228, "LT TRIGGER", bindings.get("LT")!, 354, 96, "left"));
  }
  if (isBound("LB")) {
    leftBoxes.push(makeSideBox(14, 152, 228, "LB BUMPER", bindings.get("LB")!, 332, 144, "left"));
  }
  if (isBound("L-Stick")) {
    leftBoxes.push(makeSideBox(14, 240, 228, "LEFT STICK", bindings.get("L-Stick")!, 344, 226, "left"));
  }
  if (isBound("D-Pad")) {
    leftBoxes.push(makeSideBox(14, 336, 228, "D-PAD", bindings.get("D-Pad")!, 388, 298, "left"));
  }

  const rightBoxes: PreparedSideBox[] = [];
  if (isBound("RT")) {
    rightBoxes.push(makeSideBox(698, 72, 228, "RT TRIGGER", bindings.get("RT")!, 586, 96, "right"));
  }
  if (isBound("RB")) {
    rightBoxes.push(makeSideBox(698, 146, 228, "RB BUMPER", bindings.get("RB")!, 608, 144, "right"));
  }

  const activeFaceButtons = (["Y", "B", "X", "A"] as const).filter((btn) => isBound(btn));
  if (activeFaceButtons.length > 0) {
    let totalFaceRowsH = 0;
    for (const btn of activeFaceButtons) {
      const wrapped = wrapActionLines(dedupeActionTexts(bindings.get(btn)!), 22, 2);
      totalFaceRowsH += Math.max(1, wrapped.length) * 16 + 7;
    }
    const boxH = 26 + totalFaceRowsH;
    rightBoxes.push({
      boxX: 698,
      idealCenterY: 242,
      boxY: Math.round(242 - boxH / 2),
      boxW: 228,
      boxH,
      title: "FACE BUTTONS",
      lines: [],
      accent: activeFaceButtons.some((b) => hasStageActive(b)) ? "#38bdf8" : "#64748b",
      isActiveStage: activeFaceButtons.some((b) => hasStageActive(b)),
      anchorX: 628,
      anchorY: 220,
      side: "right",
      isFaceCard: true,
      faceButtons: [...activeFaceButtons],
    });
  }

  if (isBound("R-Stick")) {
    rightBoxes.push(makeSideBox(698, 356, 228, "RIGHT STICK", bindings.get("R-Stick")!, 556, 298, "right"));
  }

  // Prevent vertical overlap on each side
  const resolveSideOverlap = (boxes: PreparedSideBox[]): number => {
    let minTop = 12;
    let maxBottom = 0;
    for (const b of boxes) {
      let y = Math.round(b.idealCenterY - b.boxH / 2);
      if (y < minTop) y = minTop;
      b.boxY = y;
      minTop = y + b.boxH + 10;
      if (y + b.boxH > maxBottom) maxBottom = y + b.boxH;
    }
    return maxBottom;
  };

  const leftBottom = resolveSideOverlap(leftBoxes);
  const rightBottom = resolveSideOverlap(rightBoxes);

  const renderPreparedSideBox = (b: PreparedSideBox): string => {
    const startX = b.side === "left" ? b.boxX + b.boxW : b.boxX;
    const midX = b.side === "left" ? startX + 26 : startX - 26;
    const centerY = Math.round(b.boxY + b.boxH / 2);

    if (b.isFaceCard && b.faceButtons) {
      let curY = b.boxY + 26;
      const rowsSvg = b.faceButtons
        .map((btn) => {
          const c = hasStageActive(btn) ? "#38bdf8" : faceColors[btn];
          const wrapped = wrapActionLines(dedupeActionTexts(bindings.get(btn)!), 22, 2);
          const rowStartY = curY;
          const linesHtml = wrapped
            .map(
              (ln, li) =>
                `<text x="${b.boxX + 36}" y="${rowStartY + 11 + li * 15}" fill="#f1f5f9" font-size="11.5" font-weight="600" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
            )
            .join("");
          curY += Math.max(1, wrapped.length) * 16 + 7;
          return `
            <circle cx="${b.boxX + 20}" cy="${rowStartY + 7}" r="8.5" fill="${c}33" stroke="${c}" stroke-width="${hasStageActive(btn) ? 2.2 : 1.6}" />
            <text x="${b.boxX + 20}" y="${rowStartY + 11}" text-anchor="middle" fill="#f8fafc" font-size="10" font-weight="800" font-family="system-ui,sans-serif">${btn}</text>
            ${linesHtml}
          `;
        })
        .join("");

      return `
        <g>
          <polyline points="${b.boxX},${centerY} 662,${centerY} ${b.anchorX},${b.anchorY}"
            fill="none" stroke="${b.isActiveStage ? "#38bdf8" : "#94a3b8"}" stroke-width="1.8" stroke-opacity="0.8" stroke-linecap="round" stroke-linejoin="round" />
          <circle cx="${b.anchorX}" cy="${b.anchorY}" r="3.6" fill="#e2e8f0" stroke="#0b1120" stroke-width="1.4" />
          <rect x="${b.boxX}" y="${b.boxY}" width="${b.boxW}" height="${b.boxH}" rx="9"
            fill="rgba(15, 23, 42, 0.94)" stroke="${b.accent}" stroke-width="${b.isActiveStage ? 2 : 1.5}" />
          <text x="${b.boxX + 12}" y="${b.boxY + 16}" fill="#cbd5e1" font-size="10.5" font-weight="800" letter-spacing="0.5" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(b.title)}</text>
          ${rowsSvg}
        </g>
      `;
    }

    const textSvg = b.lines
      .map(
        (ln, i) =>
          `<text x="${b.boxX + 12}" y="${b.boxY + 35 + i * 15}" fill="#f1f5f9" font-size="11.5" font-weight="600" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
      )
      .join("");

    return `
      <g>
        <polyline points="${startX},${centerY} ${midX},${centerY} ${b.anchorX},${b.anchorY}"
          fill="none" stroke="${b.accent}" stroke-width="2" stroke-opacity="0.85" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${b.anchorX}" cy="${b.anchorY}" r="3.8" fill="${b.accent}" stroke="#0b1120" stroke-width="1.5" />
        <rect x="${b.boxX}" y="${b.boxY}" width="${b.boxW}" height="${b.boxH}" rx="9"
          fill="${b.isActiveStage ? "rgba(14, 116, 144, 0.35)" : "rgba(15, 23, 42, 0.94)"}" stroke="${b.accent}" stroke-width="${b.isActiveStage ? 2.2 : 1.5}" />
        <rect x="${b.boxX}" y="${b.boxY}" width="5" height="${b.boxH}" rx="2.5" fill="${b.accent}" />
        <text x="${b.boxX + 12}" y="${b.boxY + 17}" fill="${b.accent}" font-size="11" font-weight="800" letter-spacing="0.5" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(b.title)}${b.isActiveStage ? " ●" : ""}</text>
        ${textSvg}
      </g>
    `;
  };

  const leftParts = leftBoxes.map(renderPreparedSideBox);
  const rightParts = rightBoxes.map(renderPreparedSideBox);

  // Top-center View & Menu pills (including user-bound actions if any)
  const backLines = wrapActionLines(dedupeActionTexts(bindings.get("Back")!), 18, 2);
  const startLines = wrapActionLines(dedupeActionTexts(bindings.get("Start")!), 18, 2);
  const backH = 26 + backLines.length * 14;
  const startH = 26 + startLines.length * 14;

  const topCenterSvg = `
    <g>
      <line x1="444" y1="${18 + backH}" x2="444" y2="206" stroke="#38bdf8" stroke-width="1.6" stroke-dasharray="3 3" stroke-opacity="0.7" />
      <circle cx="444" cy="206" r="3.2" fill="#38bdf8" />
      <rect x="332" y="18" width="132" height="${backH}" rx="8" fill="rgba(15, 23, 42, 0.94)" stroke="#38bdf8" stroke-width="1.4" />
      <text x="398" y="33" text-anchor="middle" fill="#38bdf8" font-size="10" font-weight="800" font-family="system-ui,sans-serif">⧉ VIEW (LEFT)</text>
      ${backLines.map((ln, i) => `<text x="398" y="${48 + i * 14}" text-anchor="middle" fill="#f1f5f9" font-size="11" font-weight="600" font-family="system-ui,sans-serif">${escapeSvg(ln)}</text>`).join("")}

      <line x1="496" y1="${18 + startH}" x2="496" y2="206" stroke="#94a3b8" stroke-width="1.6" stroke-dasharray="3 3" stroke-opacity="0.7" />
      <circle cx="496" cy="206" r="3.2" fill="#94a3b8" />
      <rect x="476" y="18" width="132" height="${startH}" rx="8" fill="rgba(15, 23, 42, 0.94)" stroke="#94a3b8" stroke-width="1.4" />
      <text x="542" y="33" text-anchor="middle" fill="#cbd5e1" font-size="10" font-weight="800" font-family="system-ui,sans-serif">☰ MENU (RIGHT)</text>
      ${startLines.map((ln, i) => `<text x="542" y="${48 + i * 14}" text-anchor="middle" fill="#f1f5f9" font-size="11" font-weight="600" font-family="system-ui,sans-serif">${escapeSvg(ln)}</text>`).join("")}
    </g>
  `;

  const aStyle = faceStyle("A");
  const bStyle = faceStyle("B");
  const xStyle = faceStyle("X");
  const yStyle = faceStyle("Y");
  const svgH = Math.max(436, leftBottom + 14, rightBottom + 14);

  return `
    <svg class="cm-svg" viewBox="0 0 940 ${svgH}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Controller Control Map">
      <defs>
        <linearGradient id="cmPadBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1e293b" />
          <stop offset="100%" stop-color="#0f172a" />
        </linearGradient>
        <filter id="cmPadShadow" x="-15%" y="-15%" width="130%" height="130%">
          <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#000000" flood-opacity="0.55" />
        </filter>
      </defs>

      <!-- Triggers (LT / RT) -->
      <path d="M 326 128 L 340 86 Q 346 76 358 76 L 386 76 Q 396 76 398 88 L 404 128 Z"
        fill="${hasStageActive("LT") ? "rgba(56,189,248,0.34)" : isBound("LT") ? "rgba(56,189,248,0.18)" : "#131c2e"}" stroke="${activeColor("LT")}" stroke-width="${hasStageActive("LT") ? 2.6 : isBound("LT") ? 2.2 : 1.4}" />
      <text x="366" y="108" text-anchor="middle" fill="${isBound("LT") ? "#f8fafc" : "#64748b"}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">LT</text>

      <path d="M 536 128 L 542 88 Q 544 76 554 76 L 582 76 Q 594 76 600 86 L 614 128 Z"
        fill="${hasStageActive("RT") ? "rgba(56,189,248,0.34)" : isBound("RT") ? "rgba(56,189,248,0.18)" : "#131c2e"}" stroke="${activeColor("RT")}" stroke-width="${hasStageActive("RT") ? 2.6 : isBound("RT") ? 2.2 : 1.4}" />
      <text x="574" y="108" text-anchor="middle" fill="${isBound("RT") ? "#f8fafc" : "#64748b"}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">RT</text>

      <!-- Bumpers (LB / RB) -->
      <path d="M 310 156 Q 320 130 352 128 L 406 128 Q 416 128 416 140 L 416 154 L 312 162 Z"
        fill="${hasStageActive("LB") ? "rgba(56,189,248,0.34)" : isBound("LB") ? "rgba(168,85,247,0.22)" : "#182235"}" stroke="${activeColor("LB")}" stroke-width="${hasStageActive("LB") ? 2.6 : isBound("LB") ? 2.2 : 1.4}" />
      <text x="364" y="146" text-anchor="middle" fill="${isBound("LB") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">LB</text>

      <path d="M 524 154 L 524 140 Q 524 128 534 128 L 588 128 Q 620 130 630 156 L 628 162 L 524 154 Z"
        fill="${hasStageActive("RB") ? "rgba(56,189,248,0.34)" : isBound("RB") ? "rgba(168,85,247,0.22)" : "#182235"}" stroke="${activeColor("RB")}" stroke-width="${hasStageActive("RB") ? 2.6 : isBound("RB") ? 2.2 : 1.4}" />
      <text x="576" y="146" text-anchor="middle" fill="${isBound("RB") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">RB</text>

      <!-- Main Gamepad Body -->
      <path d="M 326 156
               Q 362 148 416 156
               L 524 156
               Q 578 148 614 156
               Q 652 168 664 222
               L 682 350
               Q 686 392 654 408
               Q 624 422 598 394
               L 562 346
               Q 546 328 520 328
               L 420 328
               Q 394 328 378 346
               L 342 394
               Q 316 422 286 408
               Q 254 392 258 350
               L 276 222
               Q 288 168 326 156 Z"
        fill="url(#cmPadBody)" stroke="#475569" stroke-width="2.2" filter="url(#cmPadShadow)" />

      <!-- Center Emblem -->
      <circle cx="470" cy="184" r="13" fill="#0f172a" stroke="#334155" stroke-width="1.5" />
      <circle cx="470" cy="184" r="5" fill="#38bdf8" fill-opacity="0.4" />

      <!-- Center Buttons: View (Left) & Menu (Right) -->
      <circle cx="444" cy="218" r="11" fill="rgba(56, 189, 248, 0.25)" stroke="#38bdf8" stroke-width="2" />
      <text x="444" y="222" text-anchor="middle" fill="#e0f2fe" font-size="10" font-weight="800" font-family="system-ui,sans-serif">⧉</text>

      <circle cx="496" cy="218" r="11" fill="rgba(148, 163, 184, 0.22)" stroke="#94a3b8" stroke-width="1.8" />
      <text x="496" y="222" text-anchor="middle" fill="#f1f5f9" font-size="10" font-weight="800" font-family="system-ui,sans-serif">☰</text>

      <!-- Left Analog Stick -->
      <circle cx="368" cy="226" r="30" fill="#0b1120" stroke="${activeColor("L-Stick")}" stroke-width="${isBound("L-Stick") ? 2.5 : 1.5}" />
      <circle cx="368" cy="226" r="19" fill="${isBound("L-Stick") ? "rgba(52,211,153,0.18)" : "#1e293b"}" stroke="${activeColor("L-Stick")}" stroke-width="1.6" />
      <text x="368" y="230" text-anchor="middle" fill="${isBound("L-Stick") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">L</text>

      <!-- D-Pad -->
      <path d="M 398 272 L 414 272 L 414 290 L 432 290 L 432 306 L 414 306 L 414 324 L 398 324 L 398 306 L 380 306 L 380 290 L 398 290 Z"
        fill="${hasStageActive("D-Pad") ? "rgba(56,189,248,0.34)" : isBound("D-Pad") ? "rgba(56,189,248,0.18)" : "#131c2e"}" stroke="${activeColor("D-Pad")}" stroke-width="${hasStageActive("D-Pad") ? 2.6 : isBound("D-Pad") ? 2.2 : 1.4}" stroke-linejoin="round" />

      <!-- Right Analog Stick -->
      <circle cx="534" cy="298" r="28" fill="#0b1120" stroke="${activeColor("R-Stick")}" stroke-width="${isBound("R-Stick") ? 2.5 : 1.5}" />
      <circle cx="534" cy="298" r="17" fill="${isBound("R-Stick") ? "rgba(56,189,248,0.18)" : "#1e293b"}" stroke="${activeColor("R-Stick")}" stroke-width="1.6" />
      <text x="534" y="302" text-anchor="middle" fill="${isBound("R-Stick") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">R</text>

      <!-- Face Buttons -->
      <circle cx="582" cy="192" r="14.5" fill="${yStyle.fill}" stroke="${yStyle.stroke}" stroke-width="${yStyle.width}" />
      <text x="582" y="197" text-anchor="middle" fill="${yStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">Y</text>

      <circle cx="554" cy="220" r="14.5" fill="${xStyle.fill}" stroke="${xStyle.stroke}" stroke-width="${xStyle.width}" />
      <text x="554" y="225" text-anchor="middle" fill="${xStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">X</text>

      <circle cx="610" cy="220" r="14.5" fill="${bStyle.fill}" stroke="${bStyle.stroke}" stroke-width="${bStyle.width}" />
      <text x="610" y="225" text-anchor="middle" fill="${bStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">B</text>

      <circle cx="582" cy="248" r="14.5" fill="${aStyle.fill}" stroke="${aStyle.stroke}" stroke-width="${aStyle.width}" />
      <text x="582" y="253" text-anchor="middle" fill="${aStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">A</text>

      ${topCenterSvg}
      ${leftParts.join("")}
      ${rightParts.join("")}
    </svg>
  `;
}

// ============================================================================
// KEYBOARD & MOUSE GRAPHICAL SVG BUILDER (On-Keycap Labels, Zero Spaghetti!)
// ============================================================================

interface KeycapDef {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const LEFT_CLUSTER_KEYS = new Set([
  "ESC", "1", "2", "3", "4", "5", "6",
  "TAB", "Q", "W", "E", "R", "T",
  "CAPS", "A", "S", "D", "F", "G",
  "SHIFT", "Z", "X", "C", "V", "B",
  "CTRL", "ALT", "SPACE",
  "WASD",
]);

function buildLeftGamingKeypad(): KeycapDef[] {
  const keys: KeycapDef[] = [];
  const startX = 28;
  const startY = 38;
  const h = 68;
  const gap = 8;

  const pushRow = (rowIdx: number, items: Array<{ id: string; label?: string; w: number }>) => {
    let curX = startX;
    const y = startY + rowIdx * (h + gap);
    for (const it of items) {
      keys.push({
        id: it.id,
        label: it.label ?? it.id,
        x: Math.round(curX),
        y: Math.round(y),
        w: Math.round(it.w),
        h,
      });
      curX += it.w + gap;
    }
  };

  // Row 0: Esc 1 2 3 4 5 6 (total width = 616px)
  pushRow(0, [
    { id: "Esc", w: 81 },
    { id: "1", w: 81 },
    { id: "2", w: 81 },
    { id: "3", w: 81 },
    { id: "4", w: 81 },
    { id: "5", w: 81 },
    { id: "6", w: 82 },
  ]);

  // Row 1: Tab Q W E R T (total width = 616px)
  pushRow(1, [
    { id: "Tab", w: 121 },
    { id: "Q", w: 91 },
    { id: "W", w: 91 },
    { id: "E", w: 91 },
    { id: "R", w: 91 },
    { id: "T", w: 91 },
  ]);

  // Row 2: Caps A S D F G (total width = 616px)
  pushRow(2, [
    { id: "Caps", w: 136 },
    { id: "A", w: 88 },
    { id: "S", w: 88 },
    { id: "D", w: 88 },
    { id: "F", w: 88 },
    { id: "G", w: 88 },
  ]);

  // Row 3: Shift Z X C V B (total width = 616px)
  pushRow(3, [
    { id: "Shift", w: 156 },
    { id: "Z", w: 84 },
    { id: "X", w: 84 },
    { id: "C", w: 84 },
    { id: "V", w: 84 },
    { id: "B", w: 84 },
  ]);

  // Row 4: Ctrl Alt Space (total width = 616px)
  pushRow(4, [
    { id: "Ctrl", w: 108 },
    { id: "Alt", w: 108 },
    { id: "Space", w: 384 },
  ]);

  return keys;
}

function buildCompactFullKeyboard(): KeycapDef[] {
  const keys: KeycapDef[] = [];
  const startX = 24;
  const startY = 44;
  const u = 44;
  const h = 64;
  const gap = 5;

  const pushRow = (
    rowIdx: number,
    specs: Array<{ id: string; label?: string; units?: number; xOffsetUnits?: number }>
  ) => {
    let curX = startX;
    const y = startY + rowIdx * (h + gap);
    for (const s of specs) {
      if (s.xOffsetUnits) curX += s.xOffsetUnits * (u + gap);
      const units = s.units ?? 1;
      const w = units * u + (units - 1) * gap;
      keys.push({
        id: s.id,
        label: s.label ?? s.id,
        x: Math.round(curX),
        y: Math.round(y),
        w: Math.round(w),
        h,
      });
      curX += w + gap;
    }
  };

  pushRow(0, [
    { id: "Esc" }, { id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }, { id: "5" },
    { id: "6" }, { id: "7" }, { id: "8" }, { id: "9" }, { id: "0" },
    { id: "-" }, { id: "=" }, { id: "Bksp", units: 1.5 },
  ]);
  pushRow(1, [
    { id: "Tab", units: 1.4 }, { id: "Q" }, { id: "W" }, { id: "E" }, { id: "R" }, { id: "T" },
    { id: "Y" }, { id: "U" }, { id: "I" }, { id: "O" }, { id: "P" },
    { id: "[" }, { id: "]" }, { id: "\\", units: 1.1 },
  ]);
  pushRow(2, [
    { id: "Caps", units: 1.65 }, { id: "A" }, { id: "S" }, { id: "D" }, { id: "F" }, { id: "G" },
    { id: "H" }, { id: "J" }, { id: "K" }, { id: "L" },
    { id: ";" }, { id: "'" }, { id: "Enter", units: 1.85 },
  ]);
  pushRow(3, [
    { id: "Shift", units: 2.0 }, { id: "Z" }, { id: "X" }, { id: "C" }, { id: "V" }, { id: "B" },
    { id: "N" }, { id: "M" }, { id: "," }, { id: "." }, { id: "/" },
    { id: "↑", xOffsetUnits: 0.5 },
  ]);
  pushRow(4, [
    { id: "Ctrl", units: 1.35 }, { id: "Alt", units: 1.25 }, { id: "Space", units: 5.5 },
    { id: "←", xOffsetUnits: 3.4 }, { id: "↓" }, { id: "→" },
  ]);

  return keys;
}

const LEFT_KEYPAD = buildLeftGamingKeypad();
const FULL_KEYBOARD = buildCompactFullKeyboard();
const ALL_KNOWN_KEYS = new Set(FULL_KEYBOARD.map((k) => k.id.toUpperCase()));

function normalizeKbmToken(token: string): string {
  const t = token.trim();
  if (t === "WASD") return "WASD";
  if (t === "Arrows") return "ARROWS";
  if (t === "LMB" || t === "RMB" || t === "MMB" || t === "M4" || t === "M5" || t === "Scroll" || t === "Mouse" || t === "Mouse ↕") {
    return t;
  }
  const upper = t.toUpperCase();
  const match = FULL_KEYBOARD.find((k) => k.id.toUpperCase() === upper);
  return match ? match.id : t;
}

function buildKeyboardMouseSvg(items: ControlLegendItem[]): string {
  const keyBindings = new Map<string, BindingEntry[]>();
  const mouseBindings = new Map<string, BindingEntry[]>();
  const extraBindings: Array<{ token: string; entry: BindingEntry }> = [];

  const pushTo = (map: Map<string, BindingEntry[]>, k: string, entry: BindingEntry) => {
    const arr = map.get(k) || [];
    arr.push(entry);
    map.set(k, arr);
  };

  let needsFullBoard = false;
  const routeToken = (norm: string, rawToken: string, entry: BindingEntry) => {
    if (norm === "LMB" || norm === "RMB" || norm === "M4" || norm === "M5") {
      pushTo(mouseBindings, norm, entry);
    } else if (norm === "Scroll" || norm === "MMB") {
      pushTo(mouseBindings, "Scroll", {
        ...entry,
        subLabel: norm === "MMB" ? (entry.subLabel ? `MMB ${entry.subLabel}` : "MMB:") : entry.subLabel,
      });
    } else if (norm === "Mouse" || norm === "Mouse ↕") {
      pushTo(mouseBindings, "Mouse", {
        ...entry,
        subLabel: norm === "Mouse ↕" ? (entry.subLabel ? `↕ ${entry.subLabel}` : "↕") : entry.subLabel,
      });
    } else if (norm === "WASD") {
      pushTo(keyBindings, "WASD", entry);
    } else if (norm === "ARROWS") {
      needsFullBoard = true;
      pushTo(keyBindings, "ARROWS", entry);
    } else if (ALL_KNOWN_KEYS.has(norm.toUpperCase())) {
      if (!LEFT_CLUSTER_KEYS.has(norm.toUpperCase())) {
        needsFullBoard = true;
      }
      pushTo(keyBindings, norm, entry);
    } else {
      extraBindings.push({ token: rawToken, entry });
    }
  };

  for (const item of items) {
    if (!item.keys.length) continue;
    const style = getCategoryStyle(item.blockType);

    // Custom directional movement keys (WASD, ESDF, IJKL, Arrows, or partial custom keys)
    if (item.moveKeyCodes) {
      const mk = item.moveKeyCodes;
      const isStdWasd =
        mk.up === "W" && mk.down === "S" && mk.left === "A" && mk.right === "D" && item.keys[0] === "WASD";
      const isStdArrows =
        mk.up === "↑" && mk.down === "↓" && mk.left === "←" && mk.right === "→" && item.keys[0] === "Arrows";
      if (isStdWasd) {
        pushTo(keyBindings, "WASD", {
          action: item.action,
          color: style.color,
          bg: style.bg,
          blockType: item.blockType,
        });
      } else if (isStdArrows) {
        needsFullBoard = true;
        pushTo(keyBindings, "ARROWS", {
          action: item.action,
          color: style.color,
          bg: style.bg,
          blockType: item.blockType,
        });
      } else {
        const dirs: Array<{ code?: string; glyph: string; isVerbHolder?: boolean }> = [
          { code: mk.up, glyph: "▲" },
          { code: mk.left, glyph: "◀" },
          { code: mk.down, glyph: "▼", isVerbHolder: true },
          { code: mk.right, glyph: "▶" },
        ];
        let verbPlaced = false;
        for (const d of dirs) {
          if (!d.code) continue;
          const normDir = normalizeKbmToken(d.code);
          const useVerb = d.isVerbHolder || (!mk.down && !verbPlaced);
          if (useVerb) verbPlaced = true;
          routeToken(normDir, d.code, {
            action: useVerb ? `${d.glyph} ${item.action}` : d.glyph,
            color: style.color,
            bg: style.bg,
            blockType: item.blockType,
          });
        }
      }
      continue;
    }

    const primaryRaw = item.keys[item.keys.length - 1];
    const chordTokens = item.keys.slice(0, -1);
    const norm = normalizeKbmToken(primaryRaw);

    routeToken(norm, primaryRaw, {
      action: item.action,
      chordPrefix: chordTokens.length > 0 ? chordTokens.join("+") : undefined,
      stagePrefix: item.stageKey,
      color: style.color,
      bg: style.bg,
      blockType: item.blockType,
    });

    if (item.stageKey && !item.stageKeyIsVirtual) {
      const stageNorm = normalizeKbmToken(item.stageKey);
      routeToken(stageNorm, item.stageKey, {
        action: item.stageLabel || item.action,
        isStageSelector: true,
        stageActive: Boolean(item.stageActive),
        triggerHint: item.keys.join("+"),
        color: item.stageActive ? "#38bdf8" : style.color,
        bg: item.stageActive ? "rgba(14, 116, 144, 0.40)" : style.bg,
        blockType: item.blockType,
      });
    }

    for (const cTok of chordTokens) {
      const cNorm = normalizeKbmToken(cTok);
      if (cNorm !== norm) {
        routeToken(cNorm, cTok, {
          action: item.action,
          subLabel: `+${primaryRaw}:`,
          color: style.color,
          bg: style.bg,
          blockType: item.blockType,
        });
      }
    }
  }

  // Always show Tab = Control Map
  pushTo(keyBindings, "Tab", {
    action: "Control Map",
    color: "#38bdf8",
    bg: "rgba(56, 189, 248, 0.20)",
    blockType: "system",
  });

  const keysLayout = needsFullBoard ? FULL_KEYBOARD : LEFT_KEYPAD;
  const kbRight = Math.max(...keysLayout.map((k) => k.x + k.w)) + 14;
  const kbBottom = Math.max(...keysLayout.map((k) => k.y + k.h)) + 14;
  const kbLeft = Math.min(...keysLayout.map((k) => k.x)) - 14;
  const kbTop = Math.min(...keysLayout.map((k) => k.y)) - 14;

  const wasdEntries = keyBindings.get("WASD");
  const arrowsEntries = keyBindings.get("ARROWS");
  const wasdDirArrows: Record<string, string> = { W: "▲", A: "◀", S: "▼", D: "▶" };

  // Render tactile 3D keycaps with labels directly inside each bound keycap!
  const keycapsSvg = keysLayout
    .map((k) => {
      const direct = keyBindings.get(k.id);
      const isWasdKey = Boolean(wasdEntries && (k.id === "W" || k.id === "A" || k.id === "S" || k.id === "D"));
      const isArrowGroup = Boolean(arrowsEntries && (k.id === "↑" || k.id === "↓" || k.id === "←" || k.id === "→"));
      const activeEntries = direct && direct.length > 0 ? direct : isWasdKey ? wasdEntries : isArrowGroup ? arrowsEntries : undefined;
      const isActive = Boolean(activeEntries && activeEntries.length > 0);
      const isStageActiveKey = Boolean(activeEntries?.some((e) => e.stageActive));
      const color = isStageActiveKey ? "#38bdf8" : (isActive ? activeEntries![0].color : "#2d3b52");
      const fill = isStageActiveKey ? "rgba(14, 116, 144, 0.44)" : (isActive ? activeEntries![0].bg : "#11192b");

      // Subtle bottom bevel for tactile keycap feel
      const bevel = `
        <rect x="${k.x}" y="${k.y + 3}" width="${k.w}" height="${k.h}" rx="9" fill="#070c17" />
        <rect x="${k.x}" y="${k.y}" width="${k.w}" height="${k.h}" rx="9"
          fill="${fill}" stroke="${color}" stroke-width="${isStageActiveKey ? 2.6 : isActive ? 2 : 1.15}" />
        <line x1="${k.x + 8}" y1="${k.y + 1.5}" x2="${k.x + k.w - 8}" y2="${k.y + 1.5}"
          stroke="${isActive ? color : "#475569"}" stroke-opacity="${isStageActiveKey ? 0.9 : isActive ? 0.55 : 0.22}" stroke-width="1.2" stroke-linecap="round" />
      `;

      if (!isActive) {
        return `
          <g>
            ${bevel}
            <text x="${k.x + k.w / 2}" y="${k.y + k.h / 2 + 5}" text-anchor="middle"
              fill="#4b5c77" font-size="${k.label.length > 2 ? 12 : 14}" font-weight="600"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(k.label)}</text>
          </g>
        `;
      }

      // WASD cluster keys when no overriding direct binding exists on that key
      if (isWasdKey && (!direct || direct.length === 0)) {
        const moveVerb = dedupeActionTexts(wasdEntries!)[0] || "Move";
        const dirGlyph = wasdDirArrows[k.id] || "";
        const subText = k.id === "S" ? moveVerb : dirGlyph;
        const subColor = k.id === "S" ? "#f8fafc" : color;
        const subSize = k.id === "S" ? (needsFullBoard ? 10 : 12.5) : 11;
        return `
          <g>
            ${bevel}
            <text x="${k.x + k.w / 2}" y="${k.y + 26}" text-anchor="middle"
              fill="#f8fafc" font-size="${needsFullBoard ? 14 : 18}" font-weight="800"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(k.label)}</text>
            <text x="${k.x + k.w / 2}" y="${k.y + k.h - 14}" text-anchor="middle"
              fill="${subColor}" font-size="${subSize}" font-weight="700"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(subText)}</text>
          </g>
        `;
      }

      // Arrow group keys when no overriding direct binding exists
      if (isArrowGroup && (!direct || direct.length === 0)) {
        const moveVerb = dedupeActionTexts(arrowsEntries!)[0] || "Move";
        return `
          <g>
            ${bevel}
            <text x="${k.x + k.w / 2}" y="${k.y + 27}" text-anchor="middle"
              fill="#f8fafc" font-size="16" font-weight="800"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(k.label)}</text>
            ${
              k.id === "↓"
                ? `<text x="${k.x + k.w / 2}" y="${k.y + k.h - 12}" text-anchor="middle" fill="${color}" font-size="9.5" font-weight="700" font-family="system-ui,sans-serif">${escapeSvg(moveVerb)}</text>`
                : ""
            }
          </g>
        `;
      }

      // Combine WASD / Arrow hint with any direct binding on the same key
      const combinedEntries = [...activeEntries!];
      if (direct && direct.length > 0 && isWasdKey && wasdEntries) {
        combinedEntries.push({
          ...wasdEntries[0],
          action: `${wasdDirArrows[k.id] || ""} ${k.id === "S" ? (dedupeActionTexts(wasdEntries)[0] || "Move") : ""}`.trim(),
        });
      }

      const actions = dedupeActionTexts(combinedEntries);
      const stageHint = combinedEntries.find((e) => e.isStageSelector && e.triggerHint)?.triggerHint;

      // Wide keys (Space, Shift, Tab, Ctrl, Alt): crisp inline/centered layout
      if (k.w >= 140) {
        const joined = actions.join("  •  ");
        const fontSize = joined.length > 26 ? 12 : 14;
        return `
          <g>
            ${bevel}
            <text x="${k.x + 12}" y="${k.y + 20}" fill="${color}" font-size="11.5" font-weight="800" letter-spacing="0.6"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(k.label.toUpperCase())}</text>
            ${stageHint ? `<text x="${k.x + k.w - 10}" y="${k.y + 19}" text-anchor="end" fill="#94a3b8" font-size="10" font-weight="700" font-family="system-ui,sans-serif">→${escapeSvg(stageHint)}</text>` : ""}
            <text x="${k.x + k.w / 2}" y="${k.y + k.h / 2 + 11}" text-anchor="middle"
              fill="#f8fafc" font-size="${fontSize}" font-weight="700"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(joined)}</text>
          </g>
        `;
      }

      // Standard & medium bound keycaps: key badge top-left, optional →trigger top-right, crisp wrapped function lines
      const maxChars = Math.max(7, Math.floor((k.w - 10) / 6.7));
      const lines = wrapActionLines(actions, maxChars, 2);
      const actionFontSize = k.w < 54 ? 9.5 : lines.some((l) => l.length > 10) ? 10.5 : 12;
      const lineStep = actionFontSize + 2.5;
      const baseTextY = lines.length === 1 ? k.y + k.h - 17 : k.y + k.h - 24;

      const linesSvg = lines
        .map(
          (ln, li) =>
            `<text x="${k.x + k.w / 2}" y="${Math.round(baseTextY + li * lineStep)}" text-anchor="middle"
              fill="#f8fafc" font-size="${actionFontSize}" font-weight="700"
              font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
        )
        .join("");

      return `
        <g>
          ${bevel}
          <text x="${k.x + 8}" y="${k.y + 18}" fill="${isStageActiveKey ? "#e0f2fe" : color}" font-size="${k.w < 54 ? 10 : 12}" font-weight="800"
            font-family="system-ui,-apple-system,sans-serif">${escapeSvg(k.label)}</text>
          ${stageHint && k.w >= 58 ? `<text x="${k.x + k.w - 6}" y="${k.y + 16}" text-anchor="end" fill="${isStageActiveKey ? "#bae6fd" : "#94a3b8"}" font-size="8.8" font-weight="700" font-family="system-ui,sans-serif">→${escapeSvg(stageHint)}</text>` : ""}
          ${linesSvg}
        </g>
      `;
    })
    .join("");

  // ========================================================================
  // MOUSE DIAGRAM (Dynamic Pill Heights so staged LMB/RMB never clip!)
  // ========================================================================
  const mousePanelX = kbRight + 22;
  const mousePanelW = 308;
  const mouseCx = mousePanelX + mousePanelW / 2;
  const mouseW = 148;
  const mouseH = 216;
  const mouseX = Math.round(mouseCx - mouseW / 2);

  const lmbEntries = mouseBindings.get("LMB") || [];
  const rmbEntries = mouseBindings.get("RMB") || [];
  const scrollEntries = mouseBindings.get("Scroll") || [];
  const moveEntries = mouseBindings.get("Mouse") || [];
  const m4Entries = mouseBindings.get("M4") || [];
  const m5Entries = mouseBindings.get("M5") || [];

  const lmbActive = lmbEntries.length > 0;
  const rmbActive = rmbEntries.length > 0;
  const scrollActive = scrollEntries.length > 0;
  const moveActive = moveEntries.length > 0;
  const m4Active = m4Entries.length > 0;
  const m5Active = m5Entries.length > 0;

  const lmbColor = lmbEntries[0]?.color || "#475569";
  const rmbColor = rmbEntries[0]?.color || "#475569";
  const scrollColor = scrollEntries[0]?.color || "#475569";
  const moveColor = moveEntries[0]?.color || "#475569";
  const m4Color = m4Entries[0]?.color || "#475569";
  const m5Color = m5Entries[0]?.color || "#475569";

  const computePillLayout = (w: number, entries: BindingEntry[], maxLines: number) => {
    if (entries.length === 0) return { lines: [] as string[], h: 0 };
    const lines = wrapActionLines(dedupeActionTexts(entries), Math.floor((w - 16) / 6.6), maxLines);
    const h = 24 + Math.max(1, lines.length) * 14;
    return { lines, h };
  };

  const lmbLayout = computePillLayout(144, lmbEntries, 5);
  const rmbLayout = computePillLayout(144, rmbEntries, 5);
  const maxTopPillH = Math.max(lmbLayout.h, rmbLayout.h);
  const topPillAnchorY = Math.max(84, maxTopPillH + 14);
  const mouseY = Math.max(110, topPillAnchorY + 26);

  const renderMousePillFromLayout = (
    x: number,
    y: number,
    w: number,
    title: string,
    entries: BindingEntry[],
    layout: { lines: string[]; h: number },
    anchorX: number,
    anchorY: number,
    lineFromBottom: boolean
  ): string => {
    if (entries.length === 0 || layout.lines.length === 0) return "";
    const accent = entries[0].color;
    const h = layout.h;
    const boxY = lineFromBottom ? y - h : y;
    const lineStartY = lineFromBottom ? boxY + h : boxY;
    const lineX = Math.max(x + 16, Math.min(x + w - 16, anchorX));

    const textSvg = layout.lines
      .map(
        (ln, i) =>
          `<text x="${x + w / 2}" y="${boxY + 33 + i * 14}" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
      )
      .join("");

    return `
      <g>
        <line x1="${lineX}" y1="${lineStartY}" x2="${anchorX}" y2="${anchorY}"
          stroke="${accent}" stroke-width="2" stroke-opacity="0.85" stroke-linecap="round" />
        <circle cx="${anchorX}" cy="${anchorY}" r="3.6" fill="${accent}" stroke="#0b1120" stroke-width="1.4" />
        <rect x="${x}" y="${boxY}" width="${w}" height="${h}" rx="9"
          fill="rgba(15, 23, 42, 0.95)" stroke="${accent}" stroke-width="1.6" />
        <text x="${x + w / 2}" y="${boxY + 16}" text-anchor="middle" fill="${accent}" font-size="10.5" font-weight="800" letter-spacing="0.5" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(title)}</text>
        ${textSvg}
      </g>
    `;
  };

  const lmbPillSvg = renderMousePillFromLayout(
    mousePanelX + 6,
    topPillAnchorY,
    144,
    "LEFT CLICK",
    lmbEntries,
    lmbLayout,
    mouseX + 36,
    mouseY + 46,
    true
  );
  const rmbPillSvg = renderMousePillFromLayout(
    mousePanelX + mousePanelW - 150,
    topPillAnchorY,
    144,
    "RIGHT CLICK",
    rmbEntries,
    rmbLayout,
    mouseX + mouseW - 36,
    mouseY + 46,
    true
  );

  // Scroll wheel pill centered inside upper palm directly below wheel
  let scrollPillSvg = "";
  if (scrollActive) {
    const lines = wrapActionLines(dedupeActionTexts(scrollEntries), 16, 3);
    const pillW = 126;
    const pillH = 22 + lines.length * 13;
    const pillX = Math.round(mouseCx - pillW / 2);
    const pillY = mouseY + 114;
    scrollPillSvg = `
      <g>
        <line x1="${mouseCx}" y1="${mouseY + 86}" x2="${mouseCx}" y2="${pillY}" stroke="${scrollColor}" stroke-width="1.8" />
        <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="7"
          fill="rgba(11, 17, 32, 0.95)" stroke="${scrollColor}" stroke-width="1.5" />
        <text x="${mouseCx}" y="${pillY + 14}" text-anchor="middle" fill="${scrollColor}" font-size="9.5" font-weight="800" font-family="system-ui,sans-serif">SCROLL / MMB</text>
        ${lines
          .map(
            (ln, i) =>
              `<text x="${mouseCx}" y="${pillY + 28 + i * 13}" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700" font-family="system-ui,sans-serif">${escapeSvg(ln)}</text>`
          )
          .join("")}
      </g>
    `;
  }

  // Side mouse buttons (M4 / M5) rendered cleanly when bound
  let sideButtonsSvg = "";
  const sideY = mouseY + mouseH + 16;
  let moveY = mouseY + mouseH + 22;
  if (m4Active || m5Active) {
    const sideEntries: Array<{ code: string; entries: BindingEntry[]; color: string }> = [];
    if (m5Active) sideEntries.push({ code: "M5", entries: m5Entries, color: m5Color });
    if (m4Active) sideEntries.push({ code: "M4", entries: m4Entries, color: m4Color });
    const pillW = 136;
    const gapSide = 10;
    const totalSideW = sideEntries.length * pillW + (sideEntries.length - 1) * gapSide;
    let curSideX = Math.round(mouseCx - totalSideW / 2);
    let maxSideH = 0;
    sideButtonsSvg = sideEntries
      .map((s) => {
        const lay = computePillLayout(pillW, s.entries, 2);
        if (lay.h > maxSideH) maxSideH = lay.h;
        const anchorY = s.code === "M5" ? mouseY + 112 : mouseY + 146;
        const html = renderMousePillFromLayout(
          curSideX,
          sideY,
          pillW,
          s.code === "M5" ? "SIDE M5 (FWD)" : "SIDE M4 (BACK)",
          s.entries,
          lay,
          mouseX - 3,
          anchorY,
          false
        );
        curSideX += pillW + gapSide;
        return html;
      })
      .join("");
    moveY = sideY + maxSideH + 14;
  }

  // Mouse Move / Drag pill cleanly centered BELOW the mouse
  const moveLayout = computePillLayout(224, moveEntries, 3);
  const movePillSvg = renderMousePillFromLayout(
    Math.round(mouseCx - 112),
    moveY,
    224,
    "MOUSE MOVE",
    moveEntries,
    moveLayout,
    mouseCx,
    mouseY + mouseH - 18,
    false
  );

  const mouseBottom = moveEntries.length > 0 ? moveY + moveLayout.h : (m4Active || m5Active ? moveY : mouseY + mouseH);
  const totalW = mousePanelX + mousePanelW + 18;
  const extraStripH = extraBindings.length > 0 ? 26 : 0;
  const totalH = Math.max(kbBottom + 18, mouseBottom + 18) + extraStripH;
  const panelH = Math.max(kbBottom, mouseBottom + 8) - kbTop;

  const extraStripSvg =
    extraBindings.length > 0
      ? `<text x="${Math.round(totalW / 2)}" y="${totalH - 8}" text-anchor="middle" fill="#94a3b8" font-size="11.5" font-weight="600" font-family="system-ui,sans-serif">${escapeSvg(
          extraBindings.map((b) => `${b.token}: ${b.entry.action}`).join("  •  ")
        )}</text>`
      : "";

  return `
    <svg class="cm-svg" viewBox="0 0 ${totalW} ${totalH}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Keyboard and Mouse Control Map">
      <defs>
        <linearGradient id="cmBoardBg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#172134" />
          <stop offset="100%" stop-color="#0d1424" />
        </linearGradient>
        <linearGradient id="cmMouseBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1e293b" />
          <stop offset="100%" stop-color="#0f172a" />
        </linearGradient>
      </defs>

      <!-- Keyboard Chassis -->
      <rect x="${kbLeft}" y="${kbTop}" width="${kbRight - kbLeft}" height="${kbBottom - kbTop}" rx="16"
        fill="url(#cmBoardBg)" stroke="#334155" stroke-width="2" />

      <!-- Tactile Keycaps with On-Key Function Labels -->
      ${keycapsSvg}

      <!-- Mouse Section Subtle Divider Panel -->
      <rect x="${mousePanelX}" y="${kbTop}" width="${mousePanelW}" height="${panelH}" rx="16"
        fill="rgba(15, 23, 42, 0.45)" stroke="rgba(51, 65, 85, 0.6)" stroke-width="1.4" />

      <!-- Mouse Silhouette -->
      <g>
        <rect x="${mouseX}" y="${mouseY + 4}" width="${mouseW}" height="${mouseH}" rx="72" fill="#060a14" />
        <rect x="${mouseX}" y="${mouseY}" width="${mouseW}" height="${mouseH}" rx="72"
          fill="url(#cmMouseBody)" stroke="${moveActive ? moveColor : "#475569"}" stroke-width="${moveActive ? 2.2 : 1.8}" />

        <!-- Side Mouse Buttons (M5 / M4) -->
        ${m5Active ? `<rect x="${mouseX - 5}" y="${mouseY + 98}" width="7" height="28" rx="3" fill="${m5Entries[0].bg}" stroke="${m5Color}" stroke-width="1.6" />` : ""}
        ${m4Active ? `<rect x="${mouseX - 5}" y="${mouseY + 132}" width="7" height="28" rx="3" fill="${m4Entries[0].bg}" stroke="${m4Color}" stroke-width="1.6" />` : ""}

        <!-- LMB Sector -->
        <path d="M ${mouseCx} ${mouseY} L ${mouseCx} ${mouseY + 94} L ${mouseX} ${mouseY + 94} L ${mouseX} ${mouseY + 72} Q ${mouseX} ${mouseY} ${mouseCx} ${mouseY} Z"
          fill="${lmbActive ? lmbEntries[0].bg : "#121b2d"}" stroke="${lmbColor}" stroke-width="${lmbActive ? 2 : 1.2}" />

        <!-- RMB Sector -->
        <path d="M ${mouseCx} ${mouseY} Q ${mouseX + mouseW} ${mouseY} ${mouseX + mouseW} ${mouseY + 72} L ${mouseX + mouseW} ${mouseY + 94} L ${mouseCx} ${mouseY + 94} Z"
          fill="${rmbActive ? rmbEntries[0].bg : "#121b2d"}" stroke="${rmbColor}" stroke-width="${rmbActive ? 2 : 1.2}" />

        <!-- Scroll Wheel -->
        <rect x="${mouseCx - 10}" y="${mouseY + 28}" width="20" height="52" rx="10"
          fill="${scrollActive ? scrollEntries[0].bg : "#090f1d"}" stroke="${scrollColor}" stroke-width="${scrollActive ? 2.2 : 1.5}" />
        <line x1="${mouseCx}" y1="${mouseY + 38}" x2="${mouseCx}" y2="${mouseY + 70}"
          stroke="${scrollActive ? scrollColor : "#475569"}" stroke-width="2" stroke-dasharray="3 4" stroke-linecap="round" />

        <!-- LMB / RMB badges -->
        <text x="${mouseX + 36}" y="${mouseY + 78}" text-anchor="middle"
          fill="${lmbActive ? "#f8fafc" : "#64748b"}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">LMB</text>
        <text x="${mouseX + mouseW - 36}" y="${mouseY + 78}" text-anchor="middle"
          fill="${rmbActive ? "#f8fafc" : "#64748b"}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">RMB</text>

        <!-- Palm icon when scroll pill isn't occupying palm -->
        ${
          !scrollActive
            ? `<text x="${mouseCx}" y="${mouseY + 162}" text-anchor="middle" fill="${moveActive ? moveColor : "#334155"}" font-size="22" font-weight="700" font-family="system-ui,sans-serif">✥</text>`
            : ""
        }
      </g>

      ${lmbPillSvg}
      ${rmbPillSvg}
      ${scrollPillSvg}
      ${sideButtonsSvg}
      ${movePillSvg}
      ${extraStripSvg}
    </svg>
  `;
}

// ============================================================================
// PER-PLAYER VIEWPORT-SCOPED CONTROL MAP OVERLAY MANAGER
// ============================================================================

export class ControlMapOverlay {
  private static instance: ControlMapOverlay | null = null;
  private activeMaps: Map<string, ActiveControlMap> = new Map();
  private cancelSuppressUntilBySlot: Map<number, number> = new Map();
  private rafId: number | null = null;
  private escListener: ((e: KeyboardEvent) => void) | null = null;

  private constructor() {
    subscribeControlSchemaRevision(() => {
      this.refreshAll();
    });
  }

  public static getInstance(): ControlMapOverlay {
    if (!ControlMapOverlay.instance) {
      ControlMapOverlay.instance = new ControlMapOverlay();
    }
    return ControlMapOverlay.instance;
  }

  public refreshAll(): void {
    for (const entry of Array.from(this.activeMaps.values())) {
      this.renderMapContent(entry, true);
    }
  }

  public isOpen(playerId?: string): boolean {
    if (playerId) return this.activeMaps.has(playerId);
    return this.activeMaps.size > 0;
  }

  public isOpenForGamepad(slotIndex: number): boolean {
    for (const entry of this.activeMaps.values()) {
      if (entry.options.device !== "gamepad") continue;
      if (entry.targetGamepadIndex === null || entry.targetGamepadIndex === slotIndex) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true while B (button 1) on `slotIndex` should be suppressed from gameplay
   * because the controller Control Map is open (or was just dismissed with B).
   */
  public isSuppressingCancelButton(slotIndex: number): boolean {
    for (const entry of this.activeMaps.values()) {
      if (entry.options.device !== "gamepad") continue;
      if (entry.targetGamepadIndex === null || entry.targetGamepadIndex === slotIndex) {
        return true;
      }
    }
    const until = this.cancelSuppressUntilBySlot.get(slotIndex) ?? 0;
    return performance.now() < until;
  }

  private resolveTargetGamepadSlot(options: ControlMapOpenOptions): number | null {
    if (typeof options.gamepadSlotIndex === "number" && options.gamepadSlotIndex >= 0) {
      return options.gamepadSlotIndex;
    }
    const m = /^gamepad-(\d+)$/.exec(options.playerId || "");
    if (m) return parseInt(m[1], 10);
    return null;
  }

  private isGamepadCancelPressed(targetSlot: number | null): boolean {
    if (typeof document !== "undefined" && (document.hidden || !document.hasFocus())) {
      return false;
    }
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") {
      return false;
    }
    const gps = navigator.getGamepads();
    const check = (gp: Gamepad | null | undefined): boolean => {
      if (!gp || !gp.connected) return false;
      const b1 = gp.buttons[1];
      if (!b1) return false;
      return typeof b1 === "object" ? b1.pressed || b1.value > 0.35 : (b1 as unknown as number) > 0.35;
    };
    if (targetSlot !== null) {
      return check(gps[targetSlot]);
    }
    for (let i = 0; i < gps.length; i++) {
      if (check(gps[i])) return true;
    }
    return false;
  }

  public toggle(options: ControlMapOpenOptions): boolean {
    if (this.activeMaps.has(options.playerId)) {
      this.close(options.playerId);
      return false;
    }
    this.open(options);
    return true;
  }

  public open(options: ControlMapOpenOptions): void {
    const existing = this.activeMaps.get(options.playerId);
    if (existing) {
      existing.options = options;
      existing.targetGamepadIndex = options.device === "gamepad" ? this.resolveTargetGamepadSlot(options) : null;
      this.renderMapContent(existing, true);
      this.syncOverlayRect(existing);
      return;
    }

    const wrapper =
      (document.getElementById("canvas-wrapper") ||
        document.querySelector(".canvas-wrapper") ||
        document.body) as HTMLElement;

    const rootEl = document.createElement("div");
    rootEl.className = "control-map-viewport-overlay";
    rootEl.dataset.playerId = options.playerId;

    const accent = options.playerColor || "#38bdf8";
    const dismissHint =
      options.device === "gamepad"
        ? "Press <b>⧉ View</b> or <b>B</b> to close"
        : "Press <b>Tab</b> or <b>Esc</b> to close";
    const deviceLabel = options.device === "gamepad" ? "🎮 Controller" : "⌨️ Keyboard & Mouse";

    rootEl.innerHTML = `
      <div class="cm-card" style="--cm-accent: ${accent};">
        <div class="cm-header">
          <div class="cm-header-left">
            <span class="cm-player-pill" style="border-color: ${accent}; color: ${accent};">P${options.playerNumber}</span>
            <span class="cm-title"></span>
            <span class="cm-device-badge">${deviceLabel}</span>
          </div>
          <div class="cm-header-right">
            <span class="cm-hint">${dismissHint}</span>
            <button type="button" class="cm-close-btn" title="Close Control Map" aria-label="Close Control Map">✕</button>
          </div>
        </div>
        <div class="cm-body"></div>
      </div>
    `;

    const closeBtn = rootEl.querySelector(".cm-close-btn");
    closeBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.close(options.playerId);
    });
    rootEl.addEventListener("click", (e) => {
      if (e.target === rootEl) {
        this.close(options.playerId);
      }
    });

    wrapper.appendChild(rootEl);

    const targetGamepadIndex = options.device === "gamepad" ? this.resolveTargetGamepadSlot(options) : null;
    const initiallyHeldCancel =
      options.device === "gamepad" ? this.isGamepadCancelPressed(targetGamepadIndex) : false;

    const entry: ActiveControlMap = {
      options,
      rootEl,
      bodyEl: rootEl.querySelector(".cm-body") as HTMLElement,
      headerTitleEl: rootEl.querySelector(".cm-title") as HTMLElement,
      headerPlayerPillEl: rootEl.querySelector(".cm-player-pill") as HTMLElement,
      headerDeviceEl: rootEl.querySelector(".cm-device-badge") as HTMLElement,
      headerHintEl: rootEl.querySelector(".cm-hint") as HTMLElement,
      lastRect: null,
      lastSig: "",
      openedAt: performance.now(),
      targetGamepadIndex,
      awaitingCancelRelease: initiallyHeldCancel,
      prevCancelPressed: initiallyHeldCancel,
    };
    this.activeMaps.set(options.playerId, entry);

    this.renderMapContent(entry, true);
    this.syncOverlayRect(entry);
    this.ensureLoopRunning();
  }

  public close(playerId: string): void {
    const entry = this.activeMaps.get(playerId);
    if (!entry) return;
    entry.rootEl.remove();
    this.activeMaps.delete(playerId);
    if (this.activeMaps.size === 0) {
      this.stopLoop();
    }
  }

  public closeAll(): void {
    for (const entry of this.activeMaps.values()) {
      entry.rootEl.remove();
    }
    this.activeMaps.clear();
    this.stopLoop();
  }

  private renderMapContent(entry: ActiveControlMap, force: boolean): void {
    if (entry.options.resolveLiveTarget) {
      const live = entry.options.resolveLiveTarget();
      if (live) {
        entry.options.character = live.character;
        entry.options.device = live.device;
        if (typeof live.playerNumber === "number") {
          entry.options.playerNumber = live.playerNumber;
        }
        if (live.playerColor !== undefined) {
          entry.options.playerColor = live.playerColor;
        }
        if (live.gamepadSlotIndex !== undefined) {
          entry.options.gamepadSlotIndex = live.gamepadSlotIndex;
        }
        entry.targetGamepadIndex =
          entry.options.device === "gamepad" ? this.resolveTargetGamepadSlot(entry.options) : null;
      }
    }

    const { character, device, playerNumber, playerColor } = entry.options;
    const items = buildDynamicControlLegend(character, device);
    const sig =
      computeLegendSignature(items, character.id, device) +
      `|rev=${getControlSchemaRevision()}|${character.name}|${character.prefabId ?? ""}|stance=${character.locomotionMode}|stage=${character.stagedAction || ""}|p=${playerNumber}`;
    if (!force && sig === entry.lastSig) return;
    entry.lastSig = sig;

    const accent = playerColor || "#38bdf8";
    const cardEl = entry.rootEl.querySelector(".cm-card") as HTMLElement | null;
    if (cardEl) {
      cardEl.style.setProperty("--cm-accent", accent);
    }
    entry.headerPlayerPillEl.style.borderColor = accent;
    entry.headerPlayerPillEl.style.color = accent;
    entry.headerPlayerPillEl.textContent = `P${playerNumber}`;
    entry.headerDeviceEl.textContent = device === "gamepad" ? "🎮 Controller" : "⌨️ Keyboard & Mouse";
    entry.headerHintEl.innerHTML =
      device === "gamepad"
        ? "Press <b>⧉ View</b> or <b>B</b> to close"
        : "Press <b>Tab</b> or <b>Esc</b> to close";

    const charLabel = character.name && character.name.trim() ? character.name.trim() : "Creature";
    entry.headerTitleEl.textContent = `${charLabel} Controls`;
    entry.bodyEl.innerHTML =
      device === "gamepad" ? buildGamepadSvg(items) : buildKeyboardMouseSvg(items);
  }

  private syncOverlayRect(entry: ActiveControlMap): void {
    const rect = getPlayerViewportRect(entry.options.playerId, entry.options.playerNumber);
    const prev = entry.lastRect;
    if (
      prev &&
      prev.left === rect.left &&
      prev.top === rect.top &&
      prev.width === rect.width &&
      prev.height === rect.height &&
      prev.mode === rect.mode
    ) {
      return;
    }
    entry.lastRect = rect;
    const s = entry.rootEl.style;
    s.left = `${rect.left}px`;
    s.top = `${rect.top}px`;
    s.width = `${rect.width}px`;
    s.height = `${rect.height}px`;
    entry.rootEl.dataset.density =
      rect.mode === "quad" || rect.height < 360 || rect.width < 460
        ? "compact"
        : rect.mode === "split2" || rect.width < 720
          ? "medium"
          : "full";
  }

  private ensureLoopRunning(): void {
    if (!this.escListener) {
      this.escListener = (e: KeyboardEvent) => {
        if (e.code === "Escape") {
          for (const [pid, entry] of Array.from(this.activeMaps.entries())) {
            if (pid === "keyboard" || entry.options.device === "keyboardMouse") {
              e.preventDefault();
              e.stopPropagation();
              this.close(pid);
            }
          }
        }
      };
      window.addEventListener("keydown", this.escListener, { capture: true });
    }

    if (this.rafId === null) {
      const tick = () => {
        if (this.activeMaps.size === 0) {
          this.rafId = null;
          return;
        }
        const now = performance.now();
        for (const [pid, entry] of Array.from(this.activeMaps.entries())) {
          this.syncOverlayRect(entry);
          this.renderMapContent(entry, false);

          // Controller B (button 1) closes this player's controller Control Map on rising edge
          if (entry.options.device === "gamepad") {
            const cancelDown = this.isGamepadCancelPressed(entry.targetGamepadIndex);
            if (entry.awaitingCancelRelease) {
              if (!cancelDown) entry.awaitingCancelRelease = false;
              entry.prevCancelPressed = cancelDown;
            } else {
              const cleanCancelEdge =
                cancelDown && !entry.prevCancelPressed && now - entry.openedAt >= 150;
              entry.prevCancelPressed = cancelDown;
              if (cleanCancelEdge) {
                const suppressUntil = now + 220;
                if (entry.targetGamepadIndex !== null) {
                  this.cancelSuppressUntilBySlot.set(entry.targetGamepadIndex, suppressUntil);
                } else {
                  for (let s = 0; s < 4; s++) {
                    this.cancelSuppressUntilBySlot.set(s, suppressUntil);
                  }
                }
                this.close(pid);
                continue;
              }
            }
          }
        }
        if (this.activeMaps.size > 0) {
          this.rafId = window.requestAnimationFrame(tick);
        } else {
          this.rafId = null;
        }
      };
      this.rafId = window.requestAnimationFrame(tick);
    }
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.escListener) {
      window.removeEventListener("keydown", this.escListener, { capture: true });
      this.escListener = null;
    }
  }
}
