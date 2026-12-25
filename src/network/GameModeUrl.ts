export type GameModeType = "local" | "boomerang" | "online";

const VALID_GAME_MODES: readonly GameModeType[] = ["online", "local", "boomerang"];
const FALSY_SHORTHAND_VALUES = new Set(["0", "false", "no", "off"]);

/**
 * Parses a game mode from a URL query string.
 * Supports canonical `?mode=online|local|boomerang` and shorthand `?online|?local|?boomerang`.
 */
export function parseGameModeFromSearch(search: string): GameModeType | null {
  const params = new URLSearchParams(search);

  const explicitMode = params.get("mode")?.trim().toLowerCase();
  if (explicitMode && (VALID_GAME_MODES as readonly string[]).includes(explicitMode)) {
    return explicitMode as GameModeType;
  }

  for (const mode of VALID_GAME_MODES) {
    if (!params.has(mode)) continue;
    const rawValue = params.get(mode)?.trim().toLowerCase() ?? "";
    if (!FALSY_SHORTHAND_VALUES.has(rawValue)) {
      return mode;
    }
  }

  return null;
}

/**
 * Returns a copy of `rawUrl` with `?mode=<mode>` set and shorthand mode keys removed.
 * Preserves all other query parameters and any hash fragment.
 */
export function buildUrlWithGameMode(rawUrl: string, mode: GameModeType): string {
  const url = new URL(rawUrl);
  for (const key of VALID_GAME_MODES) {
    url.searchParams.delete(key);
  }
  url.searchParams.set("mode", mode);
  return url.toString();
}

/**
 * Updates the browser address bar to reflect `mode` without reloading or polluting history.
 */
export function syncBrowserUrlGameMode(mode: GameModeType): string {
  const nextUrl = buildUrlWithGameMode(window.location.href, mode);
  if (nextUrl !== window.location.href) {
    try {
      window.history.replaceState(window.history.state, "", nextUrl);
    } catch {
      // Ignore history API errors in restricted environments
    }
  }
  return nextUrl;
}
