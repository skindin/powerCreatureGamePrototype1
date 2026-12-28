import type { Character } from "../character/Character.js";
import type { Arena } from "../engine/Arena.js";
import type { GameObject } from "../engine/GameObject.js";
import { ElevationRaycaster } from "../engine/physics/ElevationRaycaster.js";
import {
  sealBotObservation,
  type BotAbilityName,
  type BotEnergySnapshot,
  type BotEntityKind,
  type BotEntityRelation,
  type BotEnvironmentObservation,
  type BotHealthSnapshot,
  type BotHeldItemSnapshot,
  type BotObservation,
  type BotPerceivedEntity,
  type BotSelfObservation,
  type BotWallObservation,
} from "./BotObservation.js";
import type { BotProfile } from "./BotProfile.js";

export interface BotObservationBuildContext {
  self: Character;
  arena: Arena;
  characters: readonly Character[];
  objects: readonly GameObject[];
  profile: BotProfile;
  tick: number;
  dt: number;
  timeMs: number;
  rng?: () => number;
  getTeam?: (char: Character) => string | null;
}

function shortestAngleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function classifyEntity(ent: GameObject): BotEntityKind {
  if (ent.isCharacter) return "character";
  if (ent.gunModule && ent.gunModule.enabled) return "weapon";
  if (ent.consumableModule && ent.consumableModule.enabled) return "consumable";
  return "object";
}

function readHealthSnapshot(ent: GameObject): BotHealthSnapshot | undefined {
  const hm = ent.healthModule;
  if (!hm || !hm.enabled) return undefined;
  return {
    current: hm.currentHpProp.get(ent.properties),
    max: hm.maxHpProp.get(ent.properties),
  };
}

function readEnergySnapshot(char: Character): BotEnergySnapshot | undefined {
  const pool = char.energyPool;
  if (!pool || !pool.enabled) return undefined;
  return {
    current: pool.currentEnergyProp.get(char.properties),
    max: pool.maxEnergyProp.get(char.properties),
    stamina: pool.currentStaminaProp.get(char.properties),
    maxStamina: pool.maxStaminaProp.get(char.properties),
    exhausted: Boolean(pool.isExhausted),
  };
}

function readAvailableAbilities(self: Character, profile: BotProfile): BotAbilityName[] {
  const allowed = profile.skills.inputLimits.allowedActions;
  const abilities: BotAbilityName[] = [];

  if (allowed.move && self.walkingModule?.enabled) abilities.push("walk");
  if (allowed.sprint && self.walkingModule?.enabled) abilities.push("sprint");
  if (allowed.climb && self.climbingModule?.enabled) abilities.push("climb");
  if (allowed.jump && self.jumpModule?.enabled) abilities.push("jump");
  if (allowed.pickup && (self.pickupModule?.enabled || self.grappleModule?.enabled || self.telekinesisModule?.enabled)) {
    abilities.push("pickup");
  }
  if (allowed.drop) abilities.push("drop");
  if (allowed.throw && self.throwModule?.enabled) abilities.push("throw");
  if (allowed.consume && self.consumeModule?.enabled) abilities.push("consume");
  if (allowed.melee && self.meleeModule?.enabled) abilities.push("melee");
  if (allowed.laser && self.laserModule?.enabled) abilities.push("laser");
  if (allowed.useHeldItem) abilities.push("useHeldItem");

  return abilities;
}

function readHeldItem(item: GameObject | null): BotHeldItemSnapshot | null {
  if (!item) return null;
  const edible = Boolean(item.consumableModule && item.consumableModule.enabled);
  return {
    id: item.id,
    name: item.name,
    kind: classifyEntity(item),
    position: {
      x: item.position.x,
      y: item.position.y,
      z: item.position.z ?? 0,
    },
    ...(item.hasMass ? { mass: item.mass } : {}),
    edible,
  };
}

function isLineOfSightBlocked(
  self: Character,
  target: GameObject,
  arena: Arena,
  dx: number,
  dy: number,
  dist: number
): boolean {
  if (dist <= 1e-5) return false;
  const dirX = dx / dist;
  const dirY = dy / dist;
  const observerZ = self.position.z ?? 0;
  const targetZ = target.position.z ?? 0;
  const clearHeight = Math.max(observerZ, targetZ) + 0.1;

  for (let i = 0; i < arena.walls.length; i++) {
    const wall = arena.walls[i];
    if (wall.wallHeight <= clearHeight) continue;
    const hit = ElevationRaycaster.getRayWallEnterDistance(
      self.position.x,
      self.position.y,
      dirX,
      dirY,
      wall
    );
    if (hit && hit.enterDist < dist - 0.05) {
      return true;
    }
  }
  return false;
}

function buildSelfObservation(self: Character, profile: BotProfile): BotSelfObservation {
  const aw = profile.awareness;
  const out: {
    id: string;
    position?: { x: number; y: number; z: number };
    velocity?: { x: number; y: number; z: number };
    facingAngle?: number;
    radius?: number;
    grounded?: boolean;
    climbing?: boolean;
    sprinting?: boolean;
    health?: BotHealthSnapshot;
    energy?: BotEnergySnapshot;
    heldItem?: BotHeldItemSnapshot | null;
    grappledItem?: BotHeldItemSnapshot | null;
    availableAbilities?: BotAbilityName[];
  } = {
    id: self.id,
    facingAngle: self.facingAngle,
    radius: self.colliderRadius,
    grounded: Boolean(self.isRestingOnSurface),
    climbing: Boolean(self.isClimbing),
    sprinting: Boolean(self.isSprinting),
    availableAbilities: readAvailableAbilities(self, profile),
  };

  if (aw.seeSelfPosition) {
    out.position = {
      x: self.position.x,
      y: self.position.y,
      z: self.position.z ?? 0,
    };
  }

  if (aw.seeSelfVelocity) {
    out.velocity = {
      x: self.velocity.x,
      y: self.velocity.y,
      z: self.hasVerticalVelocity ? self.verticalVelocity : 0,
    };
  }

  if (aw.seeSelfVitals) {
    const health = readHealthSnapshot(self);
    if (health) out.health = health;
    const energy = readEnergySnapshot(self);
    if (energy) out.energy = energy;
  }

  if (aw.seeSelfHeldItem) {
    out.heldItem = readHeldItem(self.heldObject);
    out.grappledItem = readHeldItem(self.grappledTarget);
  }

  return out;
}

function buildPerceivedEntities(ctx: BotObservationBuildContext): BotPerceivedEntity[] {
  const { self, arena, characters, objects, profile, rng = Math.random, getTeam } = ctx;
  const aw = profile.awareness;
  if (!aw.enabled || aw.maxPerceivedEntities <= 0) {
    return [];
  }

  const seenIds = new Set<string>();
  const perceived: BotPerceivedEntity[] = [];
  const fullCircle = aw.fieldOfViewRad >= Math.PI * 2 - 1e-4;
  const halfFov = aw.fieldOfViewRad * 0.5;
  const noiseRadius = aw.positionNoiseRadius > 0 ? aw.positionNoiseRadius : 0;

  const consider = (ent: GameObject): void => {
    if (!ent || ent === self) return;
    if (seenIds.has(ent.id)) return;
    if ((ent as { isDying?: boolean }).isDying) return;
    if ((ent as { isAwaitingRespawn?: boolean }).isAwaitingRespawn) return;
    seenIds.add(ent.id);

    const kind = classifyEntity(ent);
    if (kind === "character" && !aw.seeCharacters) return;
    if (kind === "consumable" && !aw.seeConsumables) return;
    if ((kind === "object" || kind === "weapon") && !aw.seeObjects) return;

    const rawDx = ent.position.x - self.position.x;
    const rawDy = ent.position.y - self.position.y;
    const rawDist = Math.hypot(rawDx, rawDy);
    if (rawDist > aw.visionRadius) return;

    const rawBearing = Math.atan2(rawDy, rawDx);
    if (!fullCircle && rawDist > 1e-5) {
      if (Math.abs(shortestAngleDiff(rawBearing, self.facingAngle)) > halfFov) {
        return;
      }
    }

    if (aw.requireLineOfSight && isLineOfSightBlocked(self, ent, arena, rawDx, rawDy, rawDist)) {
      return;
    }

    let perceivedX = ent.position.x;
    let perceivedY = ent.position.y;
    let perceivedDist = rawDist;
    let perceivedBearing = rawBearing;

    if (noiseRadius > 0) {
      const angle = rng() * Math.PI * 2;
      const r = Math.sqrt(rng()) * noiseRadius;
      perceivedX += Math.cos(angle) * r;
      perceivedY += Math.sin(angle) * r;
      const nDx = perceivedX - self.position.x;
      const nDy = perceivedY - self.position.y;
      perceivedDist = Math.hypot(nDx, nDy);
      perceivedBearing = Math.atan2(nDy, nDx);
    }

    let relation: BotEntityRelation = "neutral";
    if (ent.isCharacter) {
      const otherTeam = getTeam ? getTeam(ent as Character) : null;
      if (profile.team !== null && otherTeam !== null && otherTeam === profile.team) {
        relation = "ally";
      } else {
        relation = "enemy";
      }
    }

    const health = aw.seeEntityHealth ? readHealthSnapshot(ent) : undefined;
    const edible = Boolean(ent.consumableModule && ent.consumableModule.enabled);

    const entry: BotPerceivedEntity = {
      id: ent.id,
      kind,
      relation,
      position: {
        x: perceivedX,
        y: perceivedY,
        z: ent.position.z ?? 0,
      },
      ...(aw.seeEntityVelocity
        ? {
            velocity: {
              x: ent.velocity.x,
              y: ent.velocity.y,
              z: ent.hasVerticalVelocity ? ent.verticalVelocity : 0,
            },
          }
        : {}),
      radius: ent.colliderRadius,
      distance: perceivedDist,
      bearing: perceivedBearing,
      ...(health ? { health } : {}),
      isHeld: Boolean(ent.isHeld),
      isInFlight: Boolean(ent.isInFlight),
      ...(kind === "consumable" ? { edible } : {}),
    };

    perceived.push(entry);
  };

  for (let i = 0; i < characters.length; i++) {
    consider(characters[i]);
  }
  for (let i = 0; i < objects.length; i++) {
    consider(objects[i]);
  }

  perceived.sort((a, b) => a.distance - b.distance);
  return perceived.length > aw.maxPerceivedEntities
    ? perceived.slice(0, aw.maxPerceivedEntities)
    : perceived;
}

function buildEnvironmentObservation(
  self: Character,
  arena: Arena,
  profile: BotProfile
): BotEnvironmentObservation | undefined {
  const aw = profile.awareness;
  if (!aw.seeArenaBounds && !aw.seeNearbyWalls) {
    return undefined;
  }

  const nearbyWalls: BotWallObservation[] = [];
  if (aw.seeNearbyWalls && aw.wallSenseRadius > 0) {
    const sx = self.position.x;
    const sy = self.position.y;
    for (let i = 0; i < arena.walls.length; i++) {
      const w = arena.walls[i];
      const nearestX = Math.max(w.x, Math.min(sx, w.x + w.width));
      const nearestY = Math.max(w.y, Math.min(sy, w.y + w.height));
      if (Math.hypot(sx - nearestX, sy - nearestY) <= aw.wallSenseRadius) {
        nearbyWalls.push({
          col: Math.floor(w.x / Math.max(1e-6, w.width)),
          row: Math.floor(w.y / Math.max(1e-6, w.height)),
          x: w.x,
          y: w.y,
          width: w.width,
          height: w.height,
          wallHeight: w.wallHeight,
        });
      }
    }
  }

  return {
    ...(aw.seeArenaBounds
      ? { arenaBounds: { width: arena.width, height: arena.height } }
      : {}),
    ...(aw.seeNearbyWalls ? { nearbyWalls } : {}),
  };
}

/**
 * Translates raw world state into a developer-filtered, plain-data, deep-frozen BotObservation.
 */
export function buildBotObservation(ctx: BotObservationBuildContext): Readonly<BotObservation> {
  const { self, arena, profile, tick, dt, timeMs } = ctx;
  const environment = buildEnvironmentObservation(self, arena, profile);

  const obs: BotObservation = {
    tick,
    dt,
    timeMs,
    self: buildSelfObservation(self, profile),
    entities: buildPerceivedEntities(ctx),
    ...(environment ? { environment } : {}),
    goal: profile.goal,
  };

  return sealBotObservation(obs);
}
