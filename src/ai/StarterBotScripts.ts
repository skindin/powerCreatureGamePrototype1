import type { BotScriptDescriptor } from "./BotScriptTypes.js";

export const STARTER_BOT_SCRIPTS: readonly BotScriptDescriptor[] = Object.freeze([
  Object.freeze({
    id: "wander",
    name: "Patrol / Wander",
    description: "Picks a heading every ~1.5s, steers away from arena edges, and jumps/climbs over blocking walls.",
    isBuiltIn: true,
    source: `// Patrol / Wander — steers away from arena edges and hops/climbs over blocking walls.
const pos = obs.self.position;
const vel = obs.self.velocity;
const t = obs.timeMs;

if (memory.heading === undefined || t >= (memory.nextTurnAt || 0)) {
  memory.heading = Math.random() * Math.PI * 2;
  memory.nextTurnAt = t + 1200 + Math.random() * 1200;
}

let dirX = Math.cos(memory.heading);
let dirY = Math.sin(memory.heading);

if (pos) {
  const bounds = obs.environment && obs.environment.arenaBounds;
  if (bounds) {
    const margin = 1.6;
    if (pos.x < margin) { dirX += 1.5; }
    if (pos.x > bounds.width - margin) { dirX -= 1.5; }
    if (pos.y < margin) { dirY += 1.5; }
    if (pos.y > bounds.height - margin) { dirY -= 1.5; }
  }
}

const len = Math.hypot(dirX, dirY);
if (len > 0.001) {
  dirX /= len;
  dirY /= len;
  memory.heading = Math.atan2(dirY, dirX);
  controls.move(dirX * 0.65, dirY * 0.65);
  controls.aim(dirX, dirY);

  let shouldClimb = Boolean(obs.self.climbing);
  let shouldJump = false;
  const walls = (obs.environment && obs.environment.nearbyWalls) || [];
  const speed = vel ? Math.hypot(vel.x, vel.y) : 0;
  const selfR = obs.self.radius || 0.44;
  if (pos) {
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      if (w.wallHeight <= pos.z + 0.15) { continue; }
      const p1x = pos.x + dirX * 0.65;
      const p1y = pos.y + dirY * 0.65;
      const p2x = pos.x + dirX * 1.2;
      const p2y = pos.y + dirY * 1.2;
      const hit1 = p1x >= w.x && p1x <= w.x + w.width && p1y >= w.y && p1y <= w.y + w.height;
      const hit2 = p2x >= w.x && p2x <= w.x + w.width && p2y >= w.y && p2y <= w.y + w.height;
      const cx = Math.max(w.x, Math.min(pos.x, w.x + w.width));
      const cy = Math.max(w.y, Math.min(pos.y, w.y + w.height));
      const d = Math.hypot(pos.x - cx, pos.y - cy);
      if (hit1 || hit2 || (d <= selfR + 0.45 && speed < 1.8)) {
        shouldClimb = true;
        if (obs.self.grounded) { shouldJump = true; }
        break;
      }
    }
  }
  controls.setClimb(shouldClimb);
  if (shouldJump) { controls.jump(); }
} else {
  controls.setClimb(false);
  controls.stop();
}
`,
  }),
  Object.freeze({
    id: "chaser",
    name: "Chaser (Pursuit & Melee)",
    description: "Pursues the nearest visible enemy, jumps/climbs onto walls to reach higher targets, and punches in range.",
    isBuiltIn: true,
    source: `// Chaser — hunts the nearest visible enemy, climbs/jumps onto walls, and punches in range.
const pos = obs.self.position;
const vel = obs.self.velocity;
const entities = obs.entities || [];
const goalTargetId = obs.goal && obs.goal.targetEntityId;

let target = null;
for (let i = 0; i < entities.length; i++) {
  const e = entities[i];
  if (e.kind !== "character") { continue; }
  if (goalTargetId && e.id === goalTargetId) {
    target = e;
    break;
  }
  if (e.relation === "ally") { continue; }
  if (!target || e.distance < target.distance) {
    target = e;
  }
}

if (!target || !pos) {
  controls.setSprint(false);
  controls.setClimb(false);
  controls.stop();
  return;
}

const dx = target.position.x - pos.x;
const dy = target.position.y - pos.y;
const dz = (target.position.z || 0) - (pos.z || 0);
const dist = Math.hypot(dx, dy);
const dirX = dist > 0.001 ? dx / dist : Math.cos(obs.self.facingAngle || 0);
const dirY = dist > 0.001 ? dy / dist : Math.sin(obs.self.facingAngle || 0);

controls.aimAt(target.position.x, target.position.y);

if (dist > 0.9 || dz > 0.35) {
  controls.move(dirX, dirY);
  controls.setSprint(dist > 2.2);
} else {
  controls.setSprint(false);
  controls.stop();
}

// Vertical navigation: jump/climb over walls blocking the path or up to reach higher targets
let shouldClimb = Boolean(obs.self.climbing);
let shouldJump = false;
const walls = (obs.environment && obs.environment.nearbyWalls) || [];
const selfR = obs.self.radius || 0.44;
const speed = vel ? Math.hypot(vel.x, vel.y) : 0;

if (dz > 0.35 && dist <= 2.6) {
  shouldClimb = true;
  if (obs.self.grounded) { shouldJump = true; }
}

if (!shouldJump && dist > 0.5) {
  const probes = [0.45, 0.95, 1.45];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.wallHeight <= (pos.z || 0) + 0.15) { continue; }
    let blocked = false;
    for (let p = 0; p < probes.length; p++) {
      if (probes[p] >= dist) { continue; }
      const px = pos.x + dirX * probes[p];
      const py = pos.y + dirY * probes[p];
      if (px >= w.x && px <= w.x + w.width && py >= w.y && py <= w.y + w.height) {
        blocked = true;
        break;
      }
    }
    if (!blocked && speed < 1.8) {
      const cx = Math.max(w.x, Math.min(pos.x, w.x + w.width));
      const cy = Math.max(w.y, Math.min(pos.y, w.y + w.height));
      const wallDist = Math.hypot(pos.x - cx, pos.y - cy);
      if (wallDist <= selfR + 0.45) {
        const dot = (cx - pos.x) * dirX + (cy - pos.y) * dirY;
        if (dot > 0) { blocked = true; }
      }
    }
    if (blocked) {
      shouldClimb = true;
      if (obs.self.grounded) { shouldJump = true; }
      break;
    }
  }
}

controls.setClimb(shouldClimb);
if (shouldJump) {
  controls.jump();
}

if (dist <= 1.45 && Math.abs(dz) <= 1.1) {
  controls.melee();
}
`,
  }),
  Object.freeze({
    id: "scavenger",
    name: "Scavenger (Grab, Eat, Throw & Shove)",
    description: "Grabs items (even on walls), eats when hungry, throws held items, or drags and shoves heavy grappled objects.",
    isBuiltIn: true,
    source: `// Scavenger — grabs items, eats when low on vitals, throws held items, and shoves heavy grappled objects.
const pos = obs.self.position;
const vel = obs.self.velocity;
const entities = obs.entities || [];
const held = obs.self.heldItem;
const grappled = obs.self.grappledItem;

let enemy = null;
for (let i = 0; i < entities.length; i++) {
  const e = entities[i];
  if (e.kind === "character" && e.relation !== "ally") {
    if (!enemy || e.distance < enemy.distance) {
      enemy = e;
    }
  }
}

const energyLow =
  obs.self.energy &&
  obs.self.energy.max > 0 &&
  obs.self.energy.current / obs.self.energy.max < 0.85;
const healthLow =
  obs.self.health &&
  obs.self.health.max > 0 &&
  obs.self.health.current / obs.self.health.max < 0.85;

// 1. Holding a light object overhead
if (held && pos) {
  memory.shoveChargeStart = null;
  memory.grappleIdleStart = null;
  controls.setClimb(false);

  if (held.edible && (energyLow || healthLow)) {
    controls.stop();
    controls.consume(true);
    memory.throwChargeStart = null;
    return;
  }

  controls.consume(false);

  if (enemy) {
    controls.aimAt(enemy.position.x, enemy.position.y);
    if (memory.throwChargeStart === null || memory.throwChargeStart === undefined) {
      memory.throwChargeStart = obs.timeMs;
    }
    if (obs.timeMs - memory.throwChargeStart >= 200) {
      controls.releaseThrow(0.25);
      memory.throwChargeStart = null;
    } else {
      controls.chargeThrow(0.25);
    }
    return;
  }

  memory.throwChargeStart = null;
  controls.stop();
  return;
}

// 2. Grappling a heavy object (or enemy) — eat, drag into range & shove, or drop if useless
if (grappled && pos) {
  memory.throwChargeStart = null;
  controls.setClimb(false);

  if (grappled.edible && (energyLow || healthLow)) {
    controls.stop();
    controls.consume(true);
    memory.shoveChargeStart = null;
    memory.grappleIdleStart = null;
    return;
  }

  controls.consume(false);

  if (grappled.kind === "character") {
    const gPos = grappled.position || pos;
    let aimX = gPos.x + (gPos.x - pos.x);
    let aimY = gPos.y + (gPos.y - pos.y);
    const walls = (obs.environment && obs.environment.nearbyWalls) || [];
    let bestWallDist = Infinity;
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const wx = w.x + w.width * 0.5;
      const wy = w.y + w.height * 0.5;
      const wd = Math.hypot(wx - gPos.x, wy - gPos.y);
      if (wd < bestWallDist) {
        bestWallDist = wd;
        aimX = wx;
        aimY = wy;
      }
    }
    controls.stop();
    controls.aimAt(aimX, aimY);
    if (memory.shoveChargeStart === null || memory.shoveChargeStart === undefined) {
      memory.shoveChargeStart = obs.timeMs;
    }
    if (obs.timeMs - memory.shoveChargeStart >= 350) {
      controls.releaseThrow(0.9);
      memory.shoveChargeStart = null;
    } else {
      controls.chargeThrow(0.9);
    }
    return;
  }

  if (enemy) {
    memory.grappleIdleStart = null;
    controls.aimAt(enemy.position.x, enemy.position.y);
    if (enemy.distance > 5.5) {
      const dx = enemy.position.x - pos.x;
      const dy = enemy.position.y - pos.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.001) {
        controls.move(dx / d, dy / d);
      }
      memory.shoveChargeStart = null;
    } else {
      controls.stop();
      if (memory.shoveChargeStart === null || memory.shoveChargeStart === undefined) {
        memory.shoveChargeStart = obs.timeMs;
      }
      if (obs.timeMs - memory.shoveChargeStart >= 400) {
        controls.releaseThrow(0.9);
        memory.shoveChargeStart = null;
      } else {
        controls.chargeThrow(0.9);
      }
    }
    return;
  }

  memory.shoveChargeStart = null;
  controls.stop();
  if (memory.grappleIdleStart === null || memory.grappleIdleStart === undefined) {
    memory.grappleIdleStart = obs.timeMs;
  }
  if (obs.timeMs - memory.grappleIdleStart >= 1200) {
    controls.drop();
    memory.ignoreItemId = grappled.id;
    memory.ignoreUntil = obs.timeMs + 2500;
    memory.grappleIdleStart = null;
  }
  return;
}

// 3. Empty-handed: seek nearest unheld item (jumping/climbing onto walls if needed)
memory.throwChargeStart = null;
memory.shoveChargeStart = null;
memory.grappleIdleStart = null;
if (!pos) {
  controls.setClimb(false);
  controls.stop();
  return;
}

let item = null;
for (let i = 0; i < entities.length; i++) {
  const e = entities[i];
  if (e.isHeld) { continue; }
  if (memory.ignoreItemId && e.id === memory.ignoreItemId && obs.timeMs < (memory.ignoreUntil || 0)) {
    continue;
  }
  if (e.kind === "consumable" || e.kind === "object" || e.kind === "weapon") {
    if (!item || e.distance < item.distance) {
      item = e;
    }
  }
}

if (!item) {
  controls.setClimb(false);
  controls.stop();
  return;
}

const dx = item.position.x - pos.x;
const dy = item.position.y - pos.y;
const dz = (item.position.z || 0) - (pos.z || 0);
const dist = Math.hypot(dx, dy);
const dirX = dist > 0.001 ? dx / dist : Math.cos(obs.self.facingAngle || 0);
const dirY = dist > 0.001 ? dy / dist : Math.sin(obs.self.facingAngle || 0);

controls.aimAt(item.position.x, item.position.y);
if (dist > 0.85 || dz > 0.35) {
  controls.move(dirX, dirY);
} else {
  controls.stop();
}

let shouldClimb = Boolean(obs.self.climbing);
let shouldJump = false;
const walls = (obs.environment && obs.environment.nearbyWalls) || [];
const selfR = obs.self.radius || 0.44;
const speed = vel ? Math.hypot(vel.x, vel.y) : 0;

if (dz > 0.35 && dist <= 2.4) {
  shouldClimb = true;
  if (obs.self.grounded) { shouldJump = true; }
}

if (!shouldJump && dist > 0.5) {
  const probes = [0.45, 0.95, 1.45];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.wallHeight <= (pos.z || 0) + 0.15) { continue; }
    let blocked = false;
    for (let p = 0; p < probes.length; p++) {
      if (probes[p] >= dist) { continue; }
      const px = pos.x + dirX * probes[p];
      const py = pos.y + dirY * probes[p];
      if (px >= w.x && px <= w.x + w.width && py >= w.y && py <= w.y + w.height) {
        blocked = true;
        break;
      }
    }
    if (!blocked && speed < 1.8) {
      const cx = Math.max(w.x, Math.min(pos.x, w.x + w.width));
      const cy = Math.max(w.y, Math.min(pos.y, w.y + w.height));
      if (Math.hypot(pos.x - cx, pos.y - cy) <= selfR + 0.45) {
        if ((cx - pos.x) * dirX + (cy - pos.y) * dirY > 0) { blocked = true; }
      }
    }
    if (blocked) {
      shouldClimb = true;
      if (obs.self.grounded) { shouldJump = true; }
      break;
    }
  }
}

controls.setClimb(shouldClimb);
if (shouldJump) { controls.jump(); }

if (dist <= 1.4 && Math.abs(dz) <= 1.2) {
  controls.pickup();
}
`,
  }),
  Object.freeze({
    id: "laser_turret",
    name: "Laser Turret (Track & Fire)",
    description: "Stands still, aims at the nearest visible enemy, and fires the laser while in sight.",
    isBuiltIn: true,
    source: `// Laser Turret — great for testing FOV cone, line-of-sight, aim noise, and turn-rate cap.
controls.stop();

const entities = obs.entities || [];
let target = null;
for (let i = 0; i < entities.length; i++) {
  const e = entities[i];
  if (e.kind !== "character" || e.relation === "ally") { continue; }
  if (!target || e.distance < target.distance) {
    target = e;
  }
}

if (!target) {
  controls.setLaser(false, false);
  return;
}

controls.aimAt(target.position.x, target.position.y);
controls.setLaser(true, true, 0.8);
`,
  }),
]);
