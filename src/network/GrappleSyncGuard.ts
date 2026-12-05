export interface AuthoritativeGrappleRecord {
  seq: number;
  tick: number;
  action: "connect" | "disconnect";
  targetId: string;
  appliedAtMs: number;
}

/**
 * Prevents trailing or stale periodic GhostSnapshots from re-attaching a grapple tether
 * that was just broken by a priority GrappleStateEvent (or local break command), or
 * prematurely clearing a grapple tether that was just attached by a priority connect event.
 */
export function shouldDeferSnapshotGrapple(
  gameLoop: any,
  grapplerId: string | null | undefined,
  grapplerChar: any,
  snapshotAction: "connect" | "disconnect",
  snapshotSeq?: number
): boolean {
  const now = performance.now();

  if (snapshotAction === "connect" && grapplerChar) {
    const localReleaseMs = grapplerChar._localGrappleReleasedAtMs ?? 0;
    if (localReleaseMs > 0 && now - localReleaseMs < 400) {
      return true;
    }
  }

  const map = gameLoop?._authoritativeGrappleEvents as Map<string, AuthoritativeGrappleRecord> | undefined;
  if (!map || map.size === 0) return false;

  const candidateKeys = [
    grapplerId,
    grapplerChar?.serverCharId,
    grapplerChar?.playerId,
    grapplerChar?.id,
  ];
  let ev: AuthoritativeGrappleRecord | undefined;
  for (const k of candidateKeys) {
    if (k && map.has(k)) {
      ev = map.get(k);
      break;
    }
  }
  if (!ev || ev.action === snapshotAction) return false;

  const seq = snapshotSeq ?? gameLoop?._currentSnapshotSeq ?? 0;
  if (seq > 0 && seq <= ev.tick) {
    return true;
  }
  if (now - ev.appliedAtMs < 250 && (seq === 0 || seq <= ev.tick + 1)) {
    return true;
  }

  return false;
}
