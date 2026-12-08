import type { Character } from "../character/Character.js";
import type { BlockDeviceChannel } from "../input/schema/ControlBlockInheritance.js";
import {
  buildDynamicControlLegend,
  computeLegendSignature,
  type ControlLegendItem,
} from "../input/schema/ControlLegendBuilder.js";
import { getPlayerViewportRect, type PlayerViewportRect } from "./ViewportLayout.js";

export interface ControlMapOpenOptions {
  playerId: string;
  character: Character;
  device: BlockDeviceChannel;
  playerNumber: number;
  playerColor?: string;
}

interface BindingEntry {
  action: string;
  chordPrefix?: string;
  subLabel?: string;
  color: string;
  bg: string;
  blockType: string;
}

interface ActiveControlMap {
  options: ControlMapOpenOptions;
  rootEl: HTMLElement;
  bodyEl: HTMLElement;
  headerTitleEl: HTMLElement;
  lastRect: PlayerViewportRect | null;
  lastSig: string;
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
      return { color: "#34d399", bg: "rgba(16, 185, 129, 0.22)" };
    case "laser":
    case "melee":
    case "telepunch":
    case "vomit":
      return { color: "#fbbf24", bg: "rgba(245, 158, 11, 0.22)" };
    case "telekinesis":
    case "grapple":
      return { color: "#c084fc", bg: "rgba(168, 85, 247, 0.24)" };
    case "throw":
    case "itemInteraction":
      return { color: "#38bdf8", bg: "rgba(56, 189, 248, 0.22)" };
    case "facing":
    case "cursor":
      return { color: "#7dd3fc", bg: "rgba(14, 165, 233, 0.20)" };
    default:
      return { color: "#94a3b8", bg: "rgba(148, 163, 184, 0.16)" };
  }
}

function formatActionLines(entries: BindingEntry[], maxChars = 22): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const e of entries) {
    const prefix = e.chordPrefix ? `${e.chordPrefix}+ ` : e.subLabel ? `${e.subLabel}: ` : "";
    const text = `${prefix}${e.action}`.trim();
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(text.length > maxChars ? text.slice(0, maxChars - 1) + "…" : text);
  }
  return lines;
}

// ============================================================================
// GAMEPAD GRAPHICAL SVG BUILDER
// ============================================================================

interface GamepadAnchorDef {
  id: string;
  label: string;
  side: "left" | "right";
  x: number;
  y: number;
}

const GAMEPAD_ANCHORS: GamepadAnchorDef[] = [
  { id: "LT", label: "LT", side: "left", x: 356, y: 84 },
  { id: "LB", label: "LB", side: "left", x: 344, y: 120 },
  { id: "L-Stick", label: "L-Stick", side: "left", x: 368, y: 204 },
  { id: "D-Pad", label: "D-Pad", side: "left", x: 406, y: 274 },
  { id: "Back", label: "View ⧉", side: "left", x: 444, y: 196 },

  { id: "RT", label: "RT", side: "right", x: 584, y: 84 },
  { id: "RB", label: "RB", side: "right", x: 596, y: 120 },
  { id: "Y", label: "Y", side: "right", x: 582, y: 170 },
  { id: "B", label: "B", side: "right", x: 610, y: 198 },
  { id: "X", label: "X", side: "right", x: 554, y: 198 },
  { id: "A", label: "A", side: "right", x: 582, y: 226 },
  { id: "R-Stick", label: "R-Stick", side: "right", x: 534, y: 274 },
  { id: "Start", label: "Menu ☰", side: "right", x: 496, y: 196 },
];

function resolveGamepadAnchor(token: string): { anchorId: string; subLabel?: string } {
  const t = token.trim();
  if (t === "LT" || t.startsWith("LT ")) return { anchorId: "LT", subLabel: t === "LT" ? undefined : t.slice(3) };
  if (t === "RT" || t.startsWith("RT ")) return { anchorId: "RT", subLabel: t === "RT" ? undefined : t.slice(3) };
  if (t === "LB") return { anchorId: "LB" };
  if (t === "RB") return { anchorId: "RB" };
  if (t === "A" || t === "B" || t === "X" || t === "Y") return { anchorId: t };
  if (t === "L3") return { anchorId: "L-Stick", subLabel: "L3 Click" };
  if (t === "R3") return { anchorId: "R-Stick", subLabel: "R3 Click" };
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
    const primaryTok = item.keys[item.keys.length - 1];
    const chordTokens = item.keys.slice(0, -1);
    const { anchorId, subLabel } = resolveGamepadAnchor(primaryTok);
    const style = getCategoryStyle(item.blockType);
    addBinding(anchorId, {
      action: item.action,
      chordPrefix: chordTokens.length > 0 ? chordTokens.join("+") : undefined,
      subLabel,
      color: style.color,
      bg: style.bg,
      blockType: item.blockType,
    });
  }

  // Always document the two system center buttons
  addBinding("Back", {
    action: "Control Map",
    color: "#38bdf8",
    bg: "rgba(56, 189, 248, 0.22)",
    blockType: "system",
  });
  addBinding("Start", {
    action: "Quick Menu",
    color: "#94a3b8",
    bg: "rgba(148, 163, 184, 0.18)",
    blockType: "system",
  });

  const activeColor = (id: string, fallback = "#475569"): string => {
    const list = bindings.get(id);
    if (!list || list.length === 0) return fallback;
    return list[0].color;
  };
  const isBound = (id: string): boolean => (bindings.get(id)?.length ?? 0) > 0;

  // Prepare side callout lists
  const leftAnchors = GAMEPAD_ANCHORS.filter((a) => a.side === "left" && isBound(a.id));
  const rightAnchors = GAMEPAD_ANCHORS.filter((a) => a.side === "right" && isBound(a.id));

  const renderCalloutColumn = (anchors: GamepadAnchorDef[], side: "left" | "right"): string => {
    if (anchors.length === 0) return "";
    const topY = 22;
    const bottomY = 446;
    const boxW = 222;
    const boxX = side === "left" ? 14 : 940 - 14 - boxW;
    const totalAvail = bottomY - topY;
    const slotStep = totalAvail / Math.max(1, anchors.length);

    return anchors
      .map((anchor, idx) => {
        const entries = bindings.get(anchor.id) || [];
        const lines = formatActionLines(entries, 21).slice(0, 3);
        const accent = entries[0]?.color || "#38bdf8";
        const boxH = Math.min(slotStep - 8, 22 + lines.length * 15);
        const centerY = topY + slotStep * (idx + 0.5);
        const boxY = Math.round(centerY - boxH / 2);

        const lineStartX = side === "left" ? boxX + boxW : boxX;
        const elbowX =
          side === "left"
            ? Math.min(anchor.x - 14, boxX + boxW + 24 + (idx % 2) * 14)
            : Math.max(anchor.x + 14, boxX - 24 - (idx % 2) * 14);

        const textLinesSvg = lines
          .map(
            (ln, li) =>
              `<text x="${boxX + 10}" y="${boxY + 32 + li * 14}" fill="#e2e8f0" font-size="11.5" font-weight="600" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
          )
          .join("");

        return `
          <g class="cm-callout">
            <polyline points="${lineStartX},${Math.round(centerY)} ${elbowX},${Math.round(centerY)} ${anchor.x},${anchor.y}"
              fill="none" stroke="${accent}" stroke-width="1.8" stroke-opacity="0.82" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="${anchor.x}" cy="${anchor.y}" r="3.6" fill="${accent}" stroke="#0b1120" stroke-width="1.4" />
            <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${Math.round(boxH)}" rx="8"
              fill="rgba(15, 23, 42, 0.92)" stroke="${accent}" stroke-width="1.5" />
            <rect x="${boxX}" y="${boxY}" width="5" height="${Math.round(boxH)}" rx="2.5" fill="${accent}" />
            <text x="${boxX + 10}" y="${boxY + 15}" fill="${accent}" font-size="11" font-weight="800" letter-spacing="0.4" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(anchor.label.toUpperCase())}</text>
            ${textLinesSvg}
          </g>
        `;
      })
      .join("");
  };

  // Classic Xbox-inspired face button tints when bound
  const faceTint = (btn: "A" | "B" | "X" | "Y"): { fill: string; stroke: string; text: string } => {
    const active = isBound(btn);
    if (!active) return { fill: "#1e293b", stroke: "#475569", text: "#64748b" };
    const palette: Record<string, string> = {
      A: "#22c55e",
      B: "#ef4444",
      X: "#3b82f6",
      Y: "#f59e0b",
    };
    const c = palette[btn];
    return { fill: `${c}33`, stroke: c, text: "#f8fafc" };
  };

  const aStyle = faceTint("A");
  const bStyle = faceTint("B");
  const xStyle = faceTint("X");
  const yStyle = faceTint("Y");

  const ltColor = activeColor("LT");
  const lbColor = activeColor("LB");
  const rtColor = activeColor("RT");
  const rbColor = activeColor("RB");
  const lsColor = activeColor("L-Stick");
  const rsColor = activeColor("R-Stick");
  const dpadColor = activeColor("D-Pad");

  return `
    <svg class="cm-svg" viewBox="0 0 940 468" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Controller Control Map">
      <defs>
        <linearGradient id="cmPadBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1e293b" />
          <stop offset="100%" stop-color="#0f172a" />
        </linearGradient>
        <filter id="cmGlow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="6" stdDeviation="10" flood-color="#000000" flood-opacity="0.55" />
        </filter>
      </defs>

      <!-- Triggers (LT / RT) -->
      <path d="M 326 106 L 340 66 Q 345 58 358 58 L 386 58 Q 396 58 398 70 L 404 106 Z"
        fill="${isBound("LT") ? "rgba(56,189,248,0.18)" : "#131c2e"}" stroke="${ltColor}" stroke-width="${isBound("LT") ? 2.2 : 1.4}" />
      <text x="366" y="87" text-anchor="middle" fill="${isBound("LT") ? "#f8fafc" : "#64748b"}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">LT</text>

      <path d="M 536 106 L 542 70 Q 544 58 554 58 L 582 58 Q 595 58 600 66 L 614 106 Z"
        fill="${isBound("RT") ? "rgba(56,189,248,0.18)" : "#131c2e"}" stroke="${rtColor}" stroke-width="${isBound("RT") ? 2.2 : 1.4}" />
      <text x="574" y="87" text-anchor="middle" fill="${isBound("RT") ? "#f8fafc" : "#64748b"}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">RT</text>

      <!-- Bumpers (LB / RB) -->
      <path d="M 310 132 Q 320 108 352 106 L 406 106 Q 416 106 416 118 L 416 130 L 312 138 Z"
        fill="${isBound("LB") ? "rgba(168,85,247,0.22)" : "#182235"}" stroke="${lbColor}" stroke-width="${isBound("LB") ? 2.2 : 1.4}" />
      <text x="364" y="124" text-anchor="middle" fill="${isBound("LB") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">LB</text>

      <path d="M 524 130 L 524 118 Q 524 106 534 106 L 588 106 Q 620 108 630 132 L 628 138 L 524 130 Z"
        fill="${isBound("RB") ? "rgba(168,85,247,0.22)" : "#182235"}" stroke="${rbColor}" stroke-width="${isBound("RB") ? 2.2 : 1.4}" />
      <text x="576" y="124" text-anchor="middle" fill="${isBound("RB") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">RB</text>

      <!-- Main Gamepad Chassis -->
      <path d="M 326 132
               Q 362 124 416 132
               L 524 132
               Q 578 124 614 132
               Q 652 144 664 198
               L 682 326
               Q 686 368 654 384
               Q 624 398 598 370
               L 562 322
               Q 546 304 520 304
               L 420 304
               Q 394 304 378 322
               L 342 370
               Q 316 398 286 384
               Q 254 368 258 326
               L 276 198
               Q 288 144 326 132 Z"
        fill="url(#cmPadBody)" stroke="#475569" stroke-width="2.2" filter="url(#cmGlow)" />

      <!-- Center Emblem -->
      <circle cx="470" cy="162" r="14" fill="#0f172a" stroke="#334155" stroke-width="1.6" />
      <circle cx="470" cy="162" r="6" fill="#38bdf8" fill-opacity="0.35" />

      <!-- Center Buttons: View (Back) & Menu (Start) -->
      <circle cx="444" cy="196" r="11" fill="rgba(56, 189, 248, 0.25)" stroke="#38bdf8" stroke-width="2" />
      <text x="444" y="200" text-anchor="middle" fill="#e0f2fe" font-size="10" font-weight="800" font-family="system-ui,sans-serif">⧉</text>

      <circle cx="496" cy="196" r="11" fill="rgba(148, 163, 184, 0.2)" stroke="#94a3b8" stroke-width="1.8" />
      <text x="496" y="200" text-anchor="middle" fill="#f1f5f9" font-size="10" font-weight="800" font-family="system-ui,sans-serif">☰</text>

      <!-- Left Analog Stick -->
      <circle cx="368" cy="204" r="30" fill="#0b1120" stroke="${lsColor}" stroke-width="${isBound("L-Stick") ? 2.5 : 1.5}" />
      <circle cx="368" cy="204" r="19" fill="${isBound("L-Stick") ? "rgba(52,211,153,0.18)" : "#1e293b"}" stroke="${lsColor}" stroke-width="1.6" />
      <text x="368" y="208" text-anchor="middle" fill="${isBound("L-Stick") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">L</text>

      <!-- D-Pad -->
      <path d="M 398 248 L 414 248 L 414 266 L 432 266 L 432 282 L 414 282 L 414 300 L 398 300 L 398 282 L 380 282 L 380 266 L 398 266 Z"
        fill="${isBound("D-Pad") ? "rgba(56,189,248,0.18)" : "#131c2e"}" stroke="${dpadColor}" stroke-width="${isBound("D-Pad") ? 2.2 : 1.4}" stroke-linejoin="round" />

      <!-- Right Analog Stick -->
      <circle cx="534" cy="274" r="28" fill="#0b1120" stroke="${rsColor}" stroke-width="${isBound("R-Stick") ? 2.5 : 1.5}" />
      <circle cx="534" cy="274" r="17" fill="${isBound("R-Stick") ? "rgba(56,189,248,0.18)" : "#1e293b"}" stroke="${rsColor}" stroke-width="1.6" />
      <text x="534" y="278" text-anchor="middle" fill="${isBound("R-Stick") ? "#f8fafc" : "#64748b"}" font-size="11.5" font-weight="800" font-family="system-ui,sans-serif">R</text>

      <!-- Face Buttons (Y, X, B, A) -->
      <circle cx="582" cy="170" r="14" fill="${yStyle.fill}" stroke="${yStyle.stroke}" stroke-width="2" />
      <text x="582" y="175" text-anchor="middle" fill="${yStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">Y</text>

      <circle cx="554" cy="198" r="14" fill="${xStyle.fill}" stroke="${xStyle.stroke}" stroke-width="2" />
      <text x="554" y="203" text-anchor="middle" fill="${xStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">X</text>

      <circle cx="610" cy="198" r="14" fill="${bStyle.fill}" stroke="${bStyle.stroke}" stroke-width="2" />
      <text x="610" y="203" text-anchor="middle" fill="${bStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">B</text>

      <circle cx="582" cy="226" r="14" fill="${aStyle.fill}" stroke="${aStyle.stroke}" stroke-width="2" />
      <text x="582" y="231" text-anchor="middle" fill="${aStyle.text}" font-size="12" font-weight="800" font-family="system-ui,sans-serif">A</text>

      <!-- Callout Cards & Leader Lines -->
      ${renderCalloutColumn(leftAnchors, "left")}
      ${renderCalloutColumn(rightAnchors, "right")}
    </svg>
  `;
}

// ============================================================================
// KEYBOARD & MOUSE GRAPHICAL SVG BUILDER
// ============================================================================

interface KeycapDef {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  band: "top" | "bottom";
}

function createKeyboardLayout(): KeycapDef[] {
  const keys: KeycapDef[] = [];
  const startX = 28;
  const startY = 152;
  const unit = 42;
  const gap = 5;
  const h = 36;

  const addRow = (
    rowIdx: number,
    specs: Array<{ id: string; label?: string; units?: number; xOffsetUnits?: number }>,
    band: "top" | "bottom"
  ) => {
    let curX = startX;
    const y = startY + rowIdx * (h + gap);
    for (const s of specs) {
      if (s.xOffsetUnits) curX += s.xOffsetUnits * (unit + gap);
      const u = s.units ?? 1;
      const w = u * unit + (u - 1) * gap;
      keys.push({
        id: s.id,
        label: s.label ?? s.id,
        x: Math.round(curX),
        y: Math.round(y),
        w: Math.round(w),
        h,
        band,
      });
      curX += w + gap;
    }
  };

  // Row 0 (Numbers)
  addRow(
    0,
    [
      { id: "Esc" },
      { id: "1" },
      { id: "2" },
      { id: "3" },
      { id: "4" },
      { id: "5" },
      { id: "6" },
      { id: "7" },
      { id: "8" },
      { id: "9" },
      { id: "0" },
    ],
    "top"
  );

  // Row 1 (Tab + QWERTY)
  addRow(
    1,
    [
      { id: "Tab", units: 1.4 },
      { id: "Q" },
      { id: "W" },
      { id: "E" },
      { id: "R" },
      { id: "T" },
      { id: "Y" },
      { id: "U" },
      { id: "I" },
      { id: "O" },
      { id: "P" },
    ],
    "top"
  );

  // Row 2 (Caps + ASDF + Enter)
  addRow(
    2,
    [
      { id: "Caps", units: 1.65 },
      { id: "A" },
      { id: "S" },
      { id: "D" },
      { id: "F" },
      { id: "G" },
      { id: "H" },
      { id: "J" },
      { id: "K" },
      { id: "L" },
      { id: "Enter", units: 1.45 },
    ],
    "bottom"
  );

  // Row 3 (Shift + ZXCV + Up)
  addRow(
    3,
    [
      { id: "Shift", units: 2.0 },
      { id: "Z" },
      { id: "X" },
      { id: "C" },
      { id: "V" },
      { id: "B" },
      { id: "N" },
      { id: "M" },
      { id: "↑", xOffsetUnits: 1.1 },
    ],
    "bottom"
  );

  // Row 4 (Ctrl, Alt, Space, Arrows)
  addRow(
    4,
    [
      { id: "Ctrl", units: 1.35 },
      { id: "Alt", units: 1.25 },
      { id: "Space", units: 5.5 },
      { id: "←", xOffsetUnits: 0.1 },
      { id: "↓" },
      { id: "→" },
    ],
    "bottom"
  );

  return keys;
}

const KEYBOARD_KEYS = createKeyboardLayout();
const KEYBOARD_KEY_MAP = new Map<string, KeycapDef>(KEYBOARD_KEYS.map((k) => [k.id.toUpperCase(), k]));

function normalizeKbmToken(token: string): string {
  const t = token.trim();
  if (t === "WASD") return "WASD";
  if (t === "Arrows") return "ARROWS";
  if (t === "LMB" || t === "RMB" || t === "MMB" || t === "Scroll" || t === "Mouse" || t === "Mouse ↕") {
    return t;
  }
  const upper = t.toUpperCase();
  if (KEYBOARD_KEY_MAP.has(upper)) return KEYBOARD_KEY_MAP.get(upper)!.id;
  return t;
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

  for (const item of items) {
    if (!item.keys.length) continue;
    const primaryRaw = item.keys[item.keys.length - 1];
    const chordTokens = item.keys.slice(0, -1);
    const norm = normalizeKbmToken(primaryRaw);
    const style = getCategoryStyle(item.blockType);
    const entry: BindingEntry = {
      action: item.action,
      chordPrefix: chordTokens.length > 0 ? chordTokens.join("+") : undefined,
      color: style.color,
      bg: style.bg,
      blockType: item.blockType,
    };

    if (norm === "LMB" || norm === "RMB") {
      pushTo(mouseBindings, norm, entry);
    } else if (norm === "Scroll" || norm === "MMB") {
      pushTo(mouseBindings, "Scroll", {
        ...entry,
        subLabel: norm === "MMB" ? "MMB" : undefined,
      });
    } else if (norm === "Mouse" || norm === "Mouse ↕") {
      pushTo(mouseBindings, "Mouse", {
        ...entry,
        subLabel: norm === "Mouse ↕" ? "↕ Drag" : undefined,
      });
    } else if (norm === "WASD" || norm === "ARROWS" || KEYBOARD_KEY_MAP.has(norm.toUpperCase())) {
      pushTo(keyBindings, norm, entry);
    } else {
      extraBindings.push({ token: primaryRaw, entry });
    }
  }

  // Always show Tab = Control Map on the keyboard
  pushTo(keyBindings, "Tab", {
    action: "Control Map",
    color: "#38bdf8",
    bg: "rgba(56, 189, 248, 0.22)",
    blockType: "system",
  });

  // Highlighted individual keys (including WASD / ARROWS group highlights)
  const wasdEntries = keyBindings.get("WASD");
  const arrowsEntries = keyBindings.get("ARROWS");

  const getKeyVisual = (k: KeycapDef): { active: boolean; color: string; bg: string } => {
    const direct = keyBindings.get(k.id);
    if (direct && direct.length > 0) {
      return { active: true, color: direct[0].color, bg: direct[0].bg };
    }
    if (wasdEntries && (k.id === "W" || k.id === "A" || k.id === "S" || k.id === "D")) {
      return { active: true, color: wasdEntries[0].color, bg: wasdEntries[0].bg };
    }
    if (arrowsEntries && (k.id === "↑" || k.id === "↓" || k.id === "←" || k.id === "→")) {
      return { active: true, color: arrowsEntries[0].color, bg: arrowsEntries[0].bg };
    }
    return { active: false, color: "#334155", bg: "#131c2e" };
  };

  // Build keyboard keycaps SVG
  const keycapsSvg = KEYBOARD_KEYS.map((k) => {
    const vis = getKeyVisual(k);
    const fontSize = k.label.length > 3 ? 10 : k.label.length > 1 ? 11 : 12.5;
    return `
      <g>
        <rect x="${k.x}" y="${k.y}" width="${k.w}" height="${k.h}" rx="6"
          fill="${vis.bg}" stroke="${vis.color}" stroke-width="${vis.active ? 2 : 1.1}" />
        <text x="${k.x + k.w / 2}" y="${k.y + k.h / 2 + 4.5}" text-anchor="middle"
          fill="${vis.active ? "#f8fafc" : "#64748b"}" font-size="${fontSize}" font-weight="${vis.active ? 800 : 600}"
          font-family="system-ui,-apple-system,sans-serif">${escapeSvg(k.label)}</text>
      </g>
    `;
  }).join("");

  // Build top & bottom keyboard callout groups
  interface KbCallout {
    id: string;
    label: string;
    anchorX: number;
    anchorY: number;
    band: "top" | "bottom";
    entries: BindingEntry[];
  }

  const topCallouts: KbCallout[] = [];
  const bottomCallouts: KbCallout[] = [];

  for (const [id, entries] of keyBindings.entries()) {
    if (entries.length === 0) continue;
    if (id === "WASD") {
      const wKey = KEYBOARD_KEY_MAP.get("W")!;
      topCallouts.push({
        id,
        label: "WASD",
        anchorX: wKey.x + wKey.w / 2,
        anchorY: wKey.y,
        band: "top",
        entries,
      });
    } else if (id === "ARROWS") {
      const downKey = KEYBOARD_KEY_MAP.get("↓")!;
      bottomCallouts.push({
        id,
        label: "Arrows",
        anchorX: downKey.x + downKey.w / 2,
        anchorY: downKey.y + downKey.h,
        band: "bottom",
        entries,
      });
    } else {
      const kd = KEYBOARD_KEY_MAP.get(id.toUpperCase());
      if (!kd) continue;
      const band = kd.band;
      const target = band === "top" ? topCallouts : bottomCallouts;
      target.push({
        id: kd.id,
        label: kd.label,
        anchorX: kd.x + kd.w / 2,
        anchorY: band === "top" ? kd.y : kd.y + kd.h,
        band,
        entries,
      });
    }
  }

  topCallouts.sort((a, b) => a.anchorX - b.anchorX);
  bottomCallouts.sort((a, b) => a.anchorX - b.anchorX);

  const renderHorizontalBand = (callouts: KbCallout[], band: "top" | "bottom"): string => {
    if (callouts.length === 0) return "";
    const minX = 16;
    const maxX = 640;
    const totalW = maxX - minX;
    const gapX = 8;
    const n = callouts.length;
    const boxW = Math.min(138, Math.floor((totalW - gapX * Math.max(0, n - 1)) / n));
    const usedW = boxW * n + gapX * Math.max(0, n - 1);
    const startX = minX + Math.round((totalW - usedW) / 2);

    return callouts
      .map((c, idx) => {
        const lines = formatActionLines(c.entries, boxW < 105 ? 12 : 16).slice(0, 3);
        const accent = c.entries[0]?.color || "#38bdf8";
        const boxH = 22 + lines.length * 14;
        const boxX = startX + idx * (boxW + gapX);
        const boxY = band === "top" ? Math.max(8, 126 - boxH) : 384;
        const boxCenterX = Math.round(boxX + boxW / 2);
        const edgeY = band === "top" ? boxY + boxH : boxY;
        const midY = band === "top" ? edgeY + 12 : edgeY - 12;

        const textSvg = lines
          .map(
            (ln, li) =>
              `<text x="${boxX + 9}" y="${boxY + 31 + li * 13.5}" fill="#e2e8f0" font-size="${boxW < 105 ? 10 : 11}" font-weight="600" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
          )
          .join("");

        return `
          <g class="cm-callout">
            <polyline points="${boxCenterX},${edgeY} ${boxCenterX},${midY} ${Math.round(c.anchorX)},${midY} ${Math.round(c.anchorX)},${Math.round(c.anchorY)}"
              fill="none" stroke="${accent}" stroke-width="1.7" stroke-opacity="0.82" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="${Math.round(c.anchorX)}" cy="${Math.round(c.anchorY)}" r="3.4" fill="${accent}" stroke="#0b1120" stroke-width="1.3" />
            <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="7"
              fill="rgba(15, 23, 42, 0.92)" stroke="${accent}" stroke-width="1.4" />
            <rect x="${boxX}" y="${boxY}" width="4" height="${boxH}" rx="2" fill="${accent}" />
            <text x="${boxX + 9}" y="${boxY + 15}" fill="${accent}" font-size="10.5" font-weight="800" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(c.label.toUpperCase())}</text>
            ${textSvg}
          </g>
        `;
      })
      .join("");
  };

  // Mouse silhouette at x=668..768, y=168..346
  const mouseCx = 718;
  const lmbActive = (mouseBindings.get("LMB")?.length ?? 0) > 0;
  const rmbActive = (mouseBindings.get("RMB")?.length ?? 0) > 0;
  const scrollActive = (mouseBindings.get("Scroll")?.length ?? 0) > 0;
  const moveActive = (mouseBindings.get("Mouse")?.length ?? 0) > 0;

  const lmbColor = mouseBindings.get("LMB")?.[0]?.color || "#475569";
  const rmbColor = mouseBindings.get("RMB")?.[0]?.color || "#475569";
  const scrollColor = mouseBindings.get("Scroll")?.[0]?.color || "#475569";
  const moveColor = mouseBindings.get("Mouse")?.[0]?.color || "#475569";

  const mouseSlots: Array<{ id: string; label: string; anchorX: number; anchorY: number }> = [
    { id: "LMB", label: "Left Click", anchorX: 694, anchorY: 204 },
    { id: "Scroll", label: "Scroll / MMB", anchorX: 718, anchorY: 208 },
    { id: "RMB", label: "Right Click", anchorX: 744, anchorY: 204 },
    { id: "Mouse", label: "Mouse Move", anchorX: 744, anchorY: 298 },
  ].filter((s) => (mouseBindings.get(s.id)?.length ?? 0) > 0);

  const renderMouseCallouts = (): string => {
    if (mouseSlots.length === 0) return "";
    const boxX = 796;
    const boxW = 188;
    const topY = 92;
    const bottomY = 396;
    const step = (bottomY - topY) / Math.max(1, mouseSlots.length);

    return mouseSlots
      .map((s, idx) => {
        const entries = mouseBindings.get(s.id) || [];
        const lines = formatActionLines(entries, 20).slice(0, 3);
        const accent = entries[0]?.color || "#38bdf8";
        const boxH = Math.min(step - 10, 22 + lines.length * 14.5);
        const centerY = topY + step * (idx + 0.5);
        const boxY = Math.round(centerY - boxH / 2);

        let polyPoints = "";
        if (s.id === "LMB") {
          // Route neatly over top of mouse so it never crosses Scroll/RMB
          polyPoints = `${boxX},${Math.round(centerY)} 780,${Math.round(centerY)} 780,152 694,152 ${s.anchorX},${s.anchorY}`;
        } else if (s.id === "Scroll") {
          polyPoints = `${boxX},${Math.round(centerY)} 774,${Math.round(centerY)} 774,160 718,160 ${s.anchorX},${s.anchorY}`;
        } else {
          const elbowX = 776;
          polyPoints = `${boxX},${Math.round(centerY)} ${elbowX},${Math.round(centerY)} ${s.anchorX},${s.anchorY}`;
        }

        const textSvg = lines
          .map(
            (ln, li) =>
              `<text x="${boxX + 10}" y="${boxY + 32 + li * 14}" fill="#e2e8f0" font-size="11.5" font-weight="600" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(ln)}</text>`
          )
          .join("");

        return `
          <g class="cm-callout">
            <polyline points="${polyPoints}"
              fill="none" stroke="${accent}" stroke-width="1.7" stroke-opacity="0.85" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="${s.anchorX}" cy="${s.anchorY}" r="3.5" fill="${accent}" stroke="#0b1120" stroke-width="1.3" />
            <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${Math.round(boxH)}" rx="8"
              fill="rgba(15, 23, 42, 0.92)" stroke="${accent}" stroke-width="1.4" />
            <rect x="${boxX}" y="${boxY}" width="4" height="${Math.round(boxH)}" rx="2" fill="${accent}" />
            <text x="${boxX + 10}" y="${boxY + 15}" fill="${accent}" font-size="10.5" font-weight="800" font-family="system-ui,-apple-system,sans-serif">${escapeSvg(s.label.toUpperCase())}</text>
            ${textSvg}
          </g>
        `;
      })
      .join("");
  };

  // Optional extra bindings strip if a custom schema uses keys outside the 65% board
  const extraStripSvg =
    extraBindings.length > 0
      ? `<text x="718" y="446" text-anchor="middle" fill="#94a3b8" font-size="11" font-family="system-ui,sans-serif">${escapeSvg(
          extraBindings.map((b) => `${b.token}: ${b.entry.action}`).join("  •  ")
        )}</text>`
      : "";

  return `
    <svg class="cm-svg" viewBox="0 0 1000 472" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Keyboard and Mouse Control Map">
      <defs>
        <linearGradient id="cmBoardBg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#182235" />
          <stop offset="100%" stop-color="#0f172a" />
        </linearGradient>
      </defs>

      <!-- Keyboard Chassis -->
      <rect x="18" y="140" width="618" height="232" rx="14"
        fill="url(#cmBoardBg)" stroke="#334155" stroke-width="2" />

      <!-- Keyboard Keys -->
      ${keycapsSvg}

      <!-- Mouse Chassis -->
      <g>
        <!-- Mouse body lower half -->
        <rect x="668" y="170" width="100" height="176" rx="48"
          fill="url(#cmBoardBg)" stroke="${moveActive ? moveColor : "#475569"}" stroke-width="${moveActive ? 2.2 : 1.8}" />
        <!-- LMB sector -->
        <path d="M 718 170 L 718 242 L 668 242 L 668 218 Q 668 170 718 170 Z"
          fill="${lmbActive ? "rgba(56,189,248,0.22)" : "#131c2e"}" stroke="${lmbColor}" stroke-width="${lmbActive ? 2 : 1.2}" />
        <!-- RMB sector -->
        <path d="M 718 170 Q 768 170 768 218 L 768 242 L 718 242 Z"
          fill="${rmbActive ? "rgba(245,158,11,0.22)" : "#131c2e"}" stroke="${rmbColor}" stroke-width="${rmbActive ? 2 : 1.2}" />
        <!-- Scroll Wheel -->
        <rect x="711" y="188" width="14" height="36" rx="7"
          fill="${scrollActive ? "rgba(168,85,247,0.3)" : "#0b1120"}" stroke="${scrollColor}" stroke-width="${scrollActive ? 2 : 1.4}" />
        <!-- Mouse button labels -->
        <text x="692" y="226" text-anchor="middle" fill="${lmbActive ? "#f8fafc" : "#64748b"}" font-size="10.5" font-weight="800" font-family="system-ui,sans-serif">LMB</text>
        <text x="744" y="226" text-anchor="middle" fill="${rmbActive ? "#f8fafc" : "#64748b"}" font-size="10.5" font-weight="800" font-family="system-ui,sans-serif">RMB</text>
        <!-- Mouse movement indicator on palm area -->
        <text x="${mouseCx}" y="302" text-anchor="middle" fill="${moveActive ? moveColor : "#475569"}" font-size="16" font-weight="700" font-family="system-ui,sans-serif">✥</text>
      </g>

      <!-- Callouts & Leader Lines -->
      ${renderHorizontalBand(topCallouts, "top")}
      ${renderHorizontalBand(bottomCallouts, "bottom")}
      ${renderMouseCallouts()}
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
  private rafId: number | null = null;
  private escListener: ((e: KeyboardEvent) => void) | null = null;

  public static getInstance(): ControlMapOverlay {
    if (!ControlMapOverlay.instance) {
      ControlMapOverlay.instance = new ControlMapOverlay();
    }
    return ControlMapOverlay.instance;
  }

  public isOpen(playerId?: string): boolean {
    if (playerId) return this.activeMaps.has(playerId);
    return this.activeMaps.size > 0;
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
        ? "Press <b>⧉ View</b> to close"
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

    const entry: ActiveControlMap = {
      options,
      rootEl,
      bodyEl: rootEl.querySelector(".cm-body") as HTMLElement,
      headerTitleEl: rootEl.querySelector(".cm-title") as HTMLElement,
      lastRect: null,
      lastSig: "",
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
    const { character, device } = entry.options;
    const items = buildDynamicControlLegend(character, device);
    const sig = computeLegendSignature(items, character.id, device) + `|${character.name}|${character.prefabId ?? ""}`;
    if (!force && sig === entry.lastSig) return;
    entry.lastSig = sig;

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
          // Close keyboard player's control map (or any single-player KBM map)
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
        for (const entry of this.activeMaps.values()) {
          this.syncOverlayRect(entry);
          this.renderMapContent(entry, false);
        }
        this.rafId = window.requestAnimationFrame(tick);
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
