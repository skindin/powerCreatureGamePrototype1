/**
 * Shared kill-attribution & hostile-impulse provenance helpers.
 * Used across combat modules, physics impact solvers, and authoritative server
 * death handlers to determine intuitively who caused a player death.
 */

export const HOSTILE_IMPULSE_WINDOW_MS = 4500;
export const RECENT_UNCONTESTED_HOSTILE_MS = 2500;
export const PROJECTILE_OWNER_WINDOW_MS = 6000;

/**
 * Returns true if an entity represents a non-player sparring dummy / static target.
 */
export function isDummyEntity(ent: any): boolean {
  if (!ent) return false;
  return Boolean(
    ent.isDummy ||
      ent.characterModule?.role === "dummy" ||
      ent.role === "dummy" ||
      ent.controllerType === "none" ||
      ent.id === "dummy-1"
  );
}

/**
 * Resolves the canonical network/simulation identifier for a Character or GameObject.
 */
export function getCanonicalEntityId(ent: any): string | null {
  if (!ent) return null;
  if (ent.isCharacter) {
    return ent.playerId || ent.serverCharId || ent.id || null;
  }
  return ent.id || null;
}

/**
 * Records that `attackerId` applied a forceful hostile impulse, grab, shove, throw,
 * or hit to `target` so indirect follow-up crashes (wall/floor splats or ricochets)
 * remain intuitively attributed to `attackerId`.
 */
export function recordHostileImpulse(
  target: any,
  attackerId: string | null | undefined,
  nowMs: number = performance.now()
): void {
  if (!target || !attackerId) return;
  const targetId = getCanonicalEntityId(target);
  if (targetId && targetId === attackerId) return;
  target.lastHostileAttackerId = attackerId;
  target.lastHostileImpulseTimeMs = nowMs;
}

/**
 * Clears transient hostile-impulse provenance on an entity (e.g. on respawn/reset).
 */
export function clearHostileImpulse(target: any): void {
  if (!target) return;
  target.lastHostileAttackerId = null;
  target.lastHostileImpulseTimeMs = 0;
}

/**
 * Resolves the responsible attacking player ID behind an entity (character or freebody).
 * Cycles are guarded with `visited`, and self-attribution is excluded via `excludeEntityId`.
 */
export function resolveEntityOwnerId(
  entity: any,
  excludeEntityId?: string | null,
  visited: Set<any> = new Set<any>(),
  nowMs: number = performance.now()
): string | null {
  if (!entity || visited.has(entity)) return null;
  visited.add(entity);

  if (entity.isCharacter) {
    // If this character is an involuntary projectile hurled by someone else, credit the thrower first.
    if (entity.isInFlight || entity.isUnderKnockback) {
      for (const carrier of [entity.originalThrower, entity.lastThrower]) {
        if (carrier) {
          const cid = resolveEntityOwnerId(carrier, excludeEntityId, visited, nowMs);
          if (cid) return cid;
        }
      }
    }

    if (!isDummyEntity(entity)) {
      const charId = getCanonicalEntityId(entity);
      if (charId && charId !== excludeEntityId) {
        return charId;
      }
    }

    // Fallback for dummies or self-excluded characters: check who is holding/controlling/flinging them.
    for (const ref of [
      entity.heldBy,
      entity.telekinesedBy,
      entity.grappledBy,
      entity.originalThrower,
      entity.lastThrower,
    ]) {
      if (ref) {
        const cid = resolveEntityOwnerId(ref, excludeEntityId, visited, nowMs);
        if (cid) return cid;
      }
    }

    if (
      entity.lastHostileAttackerId &&
      entity.lastHostileAttackerId !== excludeEntityId &&
      nowMs - (entity.lastHostileImpulseTimeMs ?? 0) <= PROJECTILE_OWNER_WINDOW_MS
    ) {
      return entity.lastHostileAttackerId;
    }

    return null;
  }

  // Non-character freebody (rock, crate, food, blaster, aura orb, etc.): check holder/controller/thrower chain.
  for (const ref of [
    entity.heldBy,
    entity.telekinesedBy,
    entity.grappledBy,
    entity.originalThrower,
    entity.lastThrower,
  ]) {
    if (ref) {
      const cid = resolveEntityOwnerId(ref, excludeEntityId, visited, nowMs);
      if (cid) return cid;
    }
  }

  if (
    entity.lastHostileAttackerId &&
    entity.lastHostileAttackerId !== excludeEntityId &&
    nowMs - (entity.lastHostileImpulseTimeMs ?? 0) <= PROJECTILE_OWNER_WINDOW_MS
  ) {
    return entity.lastHostileAttackerId;
  }

  return null;
}

/**
 * Resolves the intuitive attacker ID for an impact event on `victim`.
 * Handles direct entity/projectile collisions as well as wall/ground crashes caused by
 * throws, flings, shoves, punches, rams, or recent hostile knocks.
 */
export function resolveImpactAttackerId(
  victim: any,
  otherEntity: any | null,
  nowMs: number = performance.now()
): string | null {
  if (!victim) return null;
  const victimId = getCanonicalEntityId(victim);

  if (otherEntity) {
    return resolveEntityOwnerId(otherEntity, victimId, new Set<any>(), nowMs);
  }

  // Wall or ground crash: check direct throw/control provenance on the victim first.
  for (const ref of [
    victim.originalThrower,
    victim.lastThrower,
    victim.telekinesedBy,
    victim.grappledBy,
    victim.heldBy,
  ]) {
    if (ref) {
      const cid = resolveEntityOwnerId(ref, victimId, new Set<any>(), nowMs);
      if (cid) return cid;
    }
  }

  // Recent drop from height (e.g. Q-drop while carrying another player airborne)
  if (
    victim.lastHolder &&
    nowMs - (victim.lastDroppedTime ?? 0) <= RECENT_UNCONTESTED_HOSTILE_MS &&
    (victim.position.z > 0.3 || Math.abs(victim.verticalVelocity ?? 0) > 2.0)
  ) {
    const dropperId = resolveEntityOwnerId(victim.lastHolder, victimId, new Set<any>(), nowMs);
    if (dropperId) return dropperId;
  }

  // Fallback to recent hostile impulse window (melee punch, shove, bullet knockback, ram, drop from height).
  const attackerId = victim.lastHostileAttackerId;
  const ageMs = nowMs - (victim.lastHostileImpulseTimeMs ?? 0);
  if (attackerId && attackerId !== victimId && ageMs <= HOSTILE_IMPULSE_WINDOW_MS) {
    if (victim.isUnderKnockback || victim.isInFlight || ageMs <= RECENT_UNCONTESTED_HOSTILE_MS) {
      return attackerId;
    }
  }

  return null;
}
