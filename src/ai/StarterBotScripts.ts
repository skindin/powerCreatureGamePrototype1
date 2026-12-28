import type { BotScriptDescriptor } from "./BotScriptTypes.js";

export const STARTER_BOT_SCRIPTS: readonly BotScriptDescriptor[] = Object.freeze([
  Object.freeze({
    id: "wander",
    name: "Patrol / Wander",
    description: "Picks a heading every ~1.5s and steers away from arena borders and nearby walls.",
    isBuiltIn: true,
    source: `// Patrol / Wander — steers away from walls and arena edges.
const pos = obs.self.position;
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

  const walls = obs.environment && obs.environment.nearbyWalls;
  if (walls) {
    for (let i = 0; i < walls.length; i++) {
      const w = walls[i];
      const cx = Math.max(w.x, Math.min(pos.x, w.x + w.width));
      const cy = Math.max(w.y, Math.min(pos.y, w.y + w.height));
      const dx = pos.x - cx;
      const dy = pos.y - cy;
      const d = Math.hypot(dx, dy);
      if (d > 0.001 && d < 1.8) {
        const push = (1.8 - d) / 1.8;
        dirX += (dx / d) * push * 2.0;
        dirY += (dy / d) * push * 2.0;
      }
    }
  }
}

const len = Math.hypot(dirX, dirY);
if (len > 0.001) {
  dirX /= len;
  dirY /= len;
  memory.heading = Math.atan2(dirY, dirX);
  controls.move(dirX * 0.65, dirY * 0.65);
  controls.aim(dirX, dirY);
} else {
  controls.stop();
}
`,
  }),
  Object.freeze({
    id: "chaser",
    name: "Chaser (Pursuit & Melee)",
    description: "Pursues the nearest visible enemy character, sprints to close distance, and punches in range.",
    isBuiltIn: true,
    source: `// Chaser — hunts the nearest visible enemy character and punches in melee range.
const pos = obs.self.position;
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
  controls.stop();
  return;
}

const dx = target.position.x - pos.x;
const dy = target.position.y - pos.y;
const dist = Math.hypot(dx, dy);

controls.aimAt(target.position.x, target.position.y);

if (dist > 0.9) {
  controls.move(dx / dist, dy / dist);
  controls.setSprint(dist > 2.2);
} else {
  controls.setSprint(false);
  controls.stop();
}

if (dist <= 1.45) {
  controls.melee();
}
`,
  }),
  Object.freeze({
    id: "scavenger",
    name: "Scavenger (Grab, Eat & Throw)",
    description: "Picks up items, eats food when low on energy/health, or throws held objects at visible enemies.",
    isBuiltIn: true,
    source: `// Scavenger — grabs items, eats when low on vitals, or throws at visible enemies.
const pos = obs.self.position;
const entities = obs.entities || [];
const held = obs.self.heldItem;

let enemy = null;
for (let i = 0; i < entities.length; i++) {
  const e = entities[i];
  if (e.kind === "character" && e.relation !== "ally") {
    if (!enemy || e.distance < enemy.distance) {
      enemy = e;
    }
  }
}

if (held && pos) {
  const energyLow =
    obs.self.energy &&
    obs.self.energy.max > 0 &&
    obs.self.energy.current / obs.self.energy.max < 0.85;
  const healthLow =
    obs.self.health &&
    obs.self.health.max > 0 &&
    obs.self.health.current / obs.self.health.max < 0.85;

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

memory.throwChargeStart = null;
if (!pos) {
  controls.stop();
  return;
}

let item = null;
for (let i = 0; i < entities.length; i++) {
  const e = entities[i];
  if (e.isHeld) { continue; }
  if (e.kind === "consumable" || e.kind === "object" || e.kind === "weapon") {
    if (!item || e.distance < item.distance) {
      item = e;
    }
  }
}

if (!item) {
  controls.stop();
  return;
}

const dx = item.position.x - pos.x;
const dy = item.position.y - pos.y;
const dist = Math.hypot(dx, dy);

controls.aimAt(item.position.x, item.position.y);
if (dist > 0.85) {
  controls.move(dx / dist, dy / dist);
} else {
  controls.stop();
}

if (dist <= 1.4) {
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
