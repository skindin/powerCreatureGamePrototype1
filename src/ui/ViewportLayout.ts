import type { GameLoop } from "../engine/GameLoop.js";

export type ViewportLayoutMode = "single" | "split2" | "quad";

export interface PlayerViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
  mode: ViewportLayoutMode;
  slotIndex: number;
}

let registeredGameLoop: GameLoop | null = null;

/**
 * Registers the active GameLoop so viewport-scoped UI overlays
 * (CharacterSelectModal, ControlMapOverlay) can align to each player's exact split-screen pane.
 */
export function registerViewportLayoutGameLoop(gameLoop: GameLoop): void {
  registeredGameLoop = gameLoop;
}

/**
 * Computes the pixel rectangle inside `.canvas-wrapper` corresponding to `playerId`'s viewport.
 * Matches `Renderer.renderSplitScreen` and `EnergyHud.update` slot assignments 1-to-1:
 * - 1 player (or online mode): full canvas
 * - 2 players: left half (slot 0) / right half (slot 1)
 * - 3-4 players: 2x2 quadrants (0=TL, 1=TR, 2=BL, 3=BR)
 *
 * When a new local player opens CharacterSelectModal while another player is already live,
 * the joining player is scoped to their upcoming split-screen pane so the live player's view
 * remains unobstructed.
 */
export function getPlayerViewportRect(
  playerId?: string | null,
  fallbackPlayerNumber?: number
): PlayerViewportRect {
  const wrapper = (document.getElementById("canvas-wrapper") ||
    document.querySelector(".canvas-wrapper")) as HTMLElement | null;
  const canvas = document.getElementById("game-canvas") as HTMLCanvasElement | null;

  const baseLeft = canvas ? canvas.offsetLeft : 0;
  const baseTop = canvas ? canvas.offsetTop : 0;
  const baseWidth =
    canvas && canvas.offsetWidth > 0
      ? canvas.offsetWidth
      : wrapper && wrapper.clientWidth > 0
        ? wrapper.clientWidth
        : window.innerWidth;
  const baseHeight =
    canvas && canvas.offsetHeight > 0
      ? canvas.offsetHeight
      : wrapper && wrapper.clientHeight > 0
        ? wrapper.clientHeight
        : window.innerHeight;

  const fullRect: PlayerViewportRect = {
    left: baseLeft,
    top: baseTop,
    width: baseWidth,
    height: baseHeight,
    mode: "single",
    slotIndex: 0,
  };

  const gl = registeredGameLoop;
  const pm = gl?.playerManager;
  if (!gl || !pm) {
    return fullRect;
  }

  // Online mode renders a single full-screen viewport for the local client.
  if (pm.isOnlineMode) {
    return fullRect;
  }

  const activeEntries = Array.from(pm.players.values()).sort(
    (a, b) => a.playerNumber - b.playerNumber
  );

  let slotIndex = -1;
  let effectiveCount = activeEntries.length;

  if (playerId) {
    slotIndex = activeEntries.findIndex((p) => p.id === playerId);
    if (slotIndex === -1 && fallbackPlayerNumber && fallbackPlayerNumber >= 1) {
      slotIndex = activeEntries.findIndex((p) => p.playerNumber === fallbackPlayerNumber);
    }
  } else if (fallbackPlayerNumber && fallbackPlayerNumber >= 1) {
    slotIndex = activeEntries.findIndex((p) => p.playerNumber === fallbackPlayerNumber);
  }

  if (slotIndex === -1) {
    // Player is not yet in `pm.players` (e.g., new player joining via CharacterSelectModal).
    if (activeEntries.length === 0) {
      return fullRect;
    }
    const assignedSlot =
      fallbackPlayerNumber && fallbackPlayerNumber >= 1
        ? Math.min(3, Math.max(activeEntries.length, fallbackPlayerNumber - 1))
        : Math.min(3, activeEntries.length);
    slotIndex = assignedSlot;
    effectiveCount = Math.min(4, Math.max(activeEntries.length + 1, slotIndex + 1));
  } else if (!gl.isSplitScreen || effectiveCount <= 1) {
    return fullRect;
  }

  if (effectiveCount <= 1) {
    return fullRect;
  }

  if (effectiveCount === 2) {
    const halfW = baseWidth * 0.5;
    const clampedSlot = slotIndex === 0 ? 0 : 1;
    return {
      left: baseLeft + (clampedSlot === 1 ? halfW : 0),
      top: baseTop,
      width: halfW,
      height: baseHeight,
      mode: "split2",
      slotIndex: clampedSlot,
    };
  }

  // 3-4 players: 2x2 quadrants (0=TL, 1=TR, 2=BL, 3=BR)
  const halfW = baseWidth * 0.5;
  const halfH = baseHeight * 0.5;
  const clampedSlot = Math.max(0, Math.min(3, slotIndex));
  const col = clampedSlot % 2;
  const row = clampedSlot >= 2 ? 1 : 0;
  return {
    left: baseLeft + col * halfW,
    top: baseTop + row * halfH,
    width: halfW,
    height: halfH,
    mode: "quad",
    slotIndex: clampedSlot,
  };
}
