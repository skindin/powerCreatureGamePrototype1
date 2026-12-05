export interface PrefabNameLookup {
  getAll(): Array<{ name?: string; archetype?: { name?: string } }>;
}

const RESERVED_OR_ARCHETYPE_PATTERNS: RegExp[] = [
  /^Player(\s+\d+)?$/i,
  /^Controller\s+#\d+$/i,
  /^Server\s+(Character|Player(\s+\d+)?)$/i,
  /^(Laser Goat|Speed Ball|Bulker|Telepath Hummingbird|Hunter|Fighter|Sky Kestrel|Default Player)$/i,
  /Xbox|XInput|DualShock|DualSense|PlayStation|Wireless Controller|Gamepad|Joystick|STANDARD GAMEPAD|Vendor:|Product:/i,
];

/**
 * Returns true if the given name is empty, a default Player/Controller/Server placeholder,
 * a gamepad hardware string, or a creature prefab/archetype name.
 */
export function isReservedOrArchetypeName(
  rawName?: string | null,
  prefabManager?: PrefabNameLookup | null
): boolean {
  if (!rawName) return true;
  const trimmed = rawName.trim();
  if (!trimmed) return true;

  for (const pattern of RESERVED_OR_ARCHETYPE_PATTERNS) {
    if (pattern.test(trimmed)) return true;
  }

  if (prefabManager) {
    const lower = trimmed.toLowerCase();
    for (const pf of prefabManager.getAll()) {
      if (pf.name && pf.name.trim().toLowerCase() === lower) return true;
      if (pf.archetype?.name && pf.archetype.name.trim().toLowerCase() === lower) return true;
    }
  }

  return false;
}

/**
 * Resolves a player's display name: preserves custom entered usernames while forcing
 * reserved placeholders and creature archetype names back to "Player N".
 */
export function resolvePlayerDisplayName(
  rawName?: string | null,
  playerNumber?: number | null,
  prefabManager?: PrefabNameLookup | null
): string {
  const num = playerNumber && playerNumber > 0 ? playerNumber : 1;
  if (!isReservedOrArchetypeName(rawName, prefabManager)) {
    return rawName!.trim();
  }
  return `Player ${num}`;
}
