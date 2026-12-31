import { Arena } from "../Arena.js";
import { GameObject } from "../GameObject.js";
import { RollModule } from "../RollModule.js";
import { GunModule } from "../GunModule.js";
import {
  quarryPreset,
  QUARRY_APPLE_SPAWN_POINTS,
  QUARRY_GUN_SPAWN_POINTS,
  QUARRY_DUMMY_SPAWN,
  createQuarryStones,
} from "./QuarryMap.js";

export interface MapSpawnPoint {
  x: number;
  y: number;
  z: number;
}

export interface GameMapDefinition {
  id: string;
  name: string;
  shortTitle: string;
  icon: string;
  badge: string;
  description: string;
  accent: string;
  width: number;
  height: number;
  wallHeight: number;
  sizeLabel: string;
  generateGrid: () => number[][];
  playerSpawns: MapSpawnPoint[];
  dummySpawn: MapSpawnPoint;
  appleSpawns: MapSpawnPoint[];
  medpackSpawns?: MapSpawnPoint[];
  gunSpawns: MapSpawnPoint[];
  maxApples: number;
  maxMedpacks: number;
  maxBlasters: number;
  maxPistols: number;
  createInitialObjects: () => GameObject[];
}

export const MAP_STORAGE_KEY = "pcg_selected_map";
export const DEFAULT_MAP_ID = "quarry";

const QUARRY_RESPAWN_SPAWNS: MapSpawnPoint[] = [
  { x: 7.5, y: 7.5, z: 0 },
  { x: 22.5, y: 7.5, z: 0 },
  { x: 7.5, y: 22.5, z: 0 },
  { x: 22.5, y: 22.5, z: 0 },
  { x: 15.0, y: 7.0, z: 0 },
  { x: 15.0, y: 23.0, z: 0 },
  { x: 7.0, y: 15.0, z: 0 },
  { x: 23.0, y: 15.0, z: 0 },
];

function makeGrid(cols: number, rows: number, fill: 0 | 1): number[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => fill));
}

function carveRect(grid: number[][], c0: number, r0: number, c1: number, r1: number, val: 0 | 1): void {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const minR = Math.max(0, Math.min(r0, r1));
  const maxR = Math.min(rows - 1, Math.max(r0, r1));
  const minC = Math.max(0, Math.min(c0, c1));
  const maxC = Math.min(cols - 1, Math.max(c0, c1));
  for (let r = minR; r <= maxR; r++) {
    for (let c = minC; c <= maxC; c++) {
      grid[r][c] = val;
    }
  }
}

function isAreaUniform(grid: number[][], cx: number, cy: number, halfSpan: number, expected: 0 | 1): boolean {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  for (let r = cy - halfSpan; r <= cy + halfSpan; r++) {
    for (let c = cx - halfSpan; c <= cx + halfSpan; c++) {
      if (r < 0 || r >= rows || c < 0 || c >= cols) return false;
      if (grid[r][c] !== expected) return false;
    }
  }
  return true;
}

function makeStone(
  id: string,
  name: string,
  x: number,
  y: number,
  z: number,
  mass: number,
  radius: number,
  color: string,
  bounceMod = 0.15
): GameObject {
  return new GameObject({
    id,
    name,
    prefabId: "prefab_stone",
    position: { x, y, z },
    mass,
    colliderRadius: radius,
    color,
    bounceMod,
    hasGravity: true,
    hasVerticalPosition: true,
    rollModule: new RollModule({ rollResistance: mass >= 1.2 ? 0.50 : 0.45 }),
  });
}

function makeStarterPistol(id: string, x: number, y: number, z: number): GameObject {
  return new GameObject({
    id,
    name: "Tactical Pistol",
    prefabId: "prefab_pistol",
    position: { x, y, z },
    color: "#475569",
    visualShape: "box",
    mass: 0.65,
    colliderRadius: 0.22,
    bounceMod: 0.15,
    hasGravity: true,
    hasVerticalPosition: true,
    gunModule: new GunModule({
      fireRate: 4.0,
      damagePerBullet: 25.0,
      bulletSpeed: 32.0,
      firingSeconds: 2.0,
      cooldownTime: 1.2,
      bulletMass: 0.08,
      gunLength: 0.55,
      gunWidth: 0.22,
      bulletColor: "#f59e0b",
    }),
  });
}

function makeStarterBlaster(id: string, x: number, y: number, z: number): GameObject {
  return new GameObject({
    id,
    name: "Rapid Blaster",
    prefabId: "prefab_blaster",
    position: { x, y, z },
    color: "#0284c7",
    visualShape: "box",
    mass: 0.55,
    colliderRadius: 0.22,
    bounceMod: 0.15,
    hasGravity: true,
    hasVerticalPosition: true,
    gunModule: new GunModule({
      fireRate: 10.0,
      damagePerBullet: 12.0,
      bulletSpeed: 50.0,
      firingSeconds: 3.0,
      cooldownTime: 1.8,
      cooldownDelay: 0.4,
      bulletMass: 0.04,
      turnSpeed: 22,
      aimTolerance: 0.15,
      gunLength: 0.60,
      gunWidth: 0.24,
      bulletColor: "#38bdf8",
    }),
  });
}

/* ============================================================================
 * 1. THE STONE QUARRY (30 × 30) — Classic default arena
 * ========================================================================== */
const QUARRY_MAP: GameMapDefinition = {
  id: "quarry",
  name: "🪨 The Stone Quarry",
  shortTitle: "Stone Quarry",
  icon: "🪨",
  badge: "Classic",
  description: "Elevated corner ramparts and central monoliths ideal for stone throwing and vertical climbing.",
  accent: "#f59e0b",
  width: 30,
  height: 30,
  wallHeight: 1.0,
  sizeLabel: "30×30",
  generateGrid: () => quarryPreset.generate(30, 30),
  playerSpawns: QUARRY_RESPAWN_SPAWNS,
  dummySpawn: { x: QUARRY_DUMMY_SPAWN.x, y: QUARRY_DUMMY_SPAWN.y, z: 0 },
  appleSpawns: QUARRY_APPLE_SPAWN_POINTS.map((p) => ({ x: p.x, y: p.y, z: p.z ?? 0 })),
  gunSpawns: QUARRY_GUN_SPAWN_POINTS.map((p) => ({ x: p.x, y: p.y, z: p.z ?? 0 })),
  maxApples: 5,
  maxMedpacks: 2,
  maxBlasters: 2,
  maxPistols: 1,
  createInitialObjects: () => createQuarryStones(),
};

/* ============================================================================
 * 2. NO MAN'S LAND — TRENCHES (100 × 100)
 * - Solid elevated earthworks (1) carved by crisscrossing 2-tile-wide trenches (0)
 * - 16 scattered 3×3 open trench dugout spaces strictly for player spawns (z = 0)
 * - Loot spawns strictly on top of large wall plateaus (full 3×3 solid wall block, z = 1.0)
 * ========================================================================== */
const TRENCH_DUGOUT_CENTERS: ReadonlyArray<[number, number]> = [
  [10, 12], [32, 10], [66, 10], [89, 12],
  [12, 34], [36, 30], [64, 30], [88, 34],
  [10, 64], [34, 66], [66, 66], [90, 64],
  [14, 88], [38, 90], [62, 90], [86, 88],
];

const TRENCH_PLATEAU_LOOT_CANDIDATES: ReadonlyArray<[number, number]> = [
  // Central No Man's Land mega-plateau
  [50, 50], [46, 46], [54, 46], [46, 54], [54, 54],
  // Mid-ring large plateaus
  [24, 22], [50, 22], [76, 22],
  [22, 50], [78, 50],
  [24, 78], [50, 78], [76, 78],
  // Secondary interior wall shelves
  [26, 38], [74, 38], [26, 62], [74, 62],
  [44, 24], [56, 24], [44, 76], [56, 76],
  [38, 44], [62, 44], [38, 56], [62, 56],
];

function generateTrenchesGrid(): number[][] {
  const cols = 100;
  const rows = 100;
  const grid = makeGrid(cols, rows, 1);

  // Outer perimeter communication trench (2 tiles wide, inside 2-tile rim)
  carveRect(grid, 2, 2, 97, 3, 0);
  carveRect(grid, 2, 96, 97, 97, 0);
  carveRect(grid, 2, 2, 3, 97, 0);
  carveRect(grid, 96, 2, 97, 97, 0);

  // Primary horizontal trench lines (2 tiles wide) separating large No Man's Land plateaus
  carveRect(grid, 2, 10, 97, 11, 0);
  carveRect(grid, 2, 30, 97, 31, 0);
  carveRect(grid, 2, 68, 97, 69, 0);
  carveRect(grid, 2, 88, 97, 89, 0);

  // Staggered lateral sap trenches around the central ridge
  carveRect(grid, 2, 49, 32, 50, 0);
  carveRect(grid, 68, 49, 97, 50, 0);

  // Primary vertical communication trenches (2 tiles wide)
  carveRect(grid, 10, 2, 11, 97, 0);
  carveRect(grid, 32, 2, 33, 97, 0);
  carveRect(grid, 66, 2, 67, 97, 0);
  carveRect(grid, 88, 2, 89, 97, 0);

  // Offset northern & southern saps
  carveRect(grid, 49, 2, 50, 11, 0);
  carveRect(grid, 49, 88, 50, 97, 0);
  carveRect(grid, 49, 30, 50, 38, 0);
  carveRect(grid, 49, 61, 50, 69, 0);

  // Additional flanking zigzag bays for cover inside the trench network
  carveRect(grid, 18, 11, 19, 17, 0);
  carveRect(grid, 80, 11, 81, 17, 0);
  carveRect(grid, 18, 82, 19, 88, 0);
  carveRect(grid, 80, 82, 81, 88, 0);

  // Carve the 16 scattered 3×3 open trench dugout spaces (player spawns)
  for (const [cx, cy] of TRENCH_DUGOUT_CENTERS) {
    carveRect(grid, cx - 1, cy - 1, cx + 1, cy + 1, 0);
  }

  // Carve a central trench dugout for the sparring dummy along the north approach
  carveRect(grid, 48, 35, 50, 37, 0);

  return grid;
}

function buildTrenchesMap(): GameMapDefinition {
  const grid = generateTrenchesGrid();
  const playerSpawns: MapSpawnPoint[] = TRENCH_DUGOUT_CENTERS
    .filter(([cx, cy]) => isAreaUniform(grid, cx, cy, 1, 0))
    .map(([cx, cy]) => ({ x: cx + 0.5, y: cy + 0.5, z: 0 }));

  // Strictly enforce full 3×3 solid elevated wall plateau around every loot spawn
  const validPlateauLoot: MapSpawnPoint[] = TRENCH_PLATEAU_LOOT_CANDIDATES
    .filter(([cx, cy]) => isAreaUniform(grid, cx, cy, 1, 1))
    .map(([cx, cy]) => ({ x: cx + 0.5, y: cy + 0.5, z: 1.0 }));

  const gunSpawns = validPlateauLoot.slice(0, 12);
  const appleSpawns = validPlateauLoot;

  return {
    id: "trenches",
    name: "🪖 No Man's Land",
    shortTitle: "No Man's Land",
    icon: "🪖",
    badge: "Trenches",
    description: "100×100 trench network. Players spawn in 3×3 dugouts; all loot sits atop elevated No Man's Land plateaus.",
    accent: "#84cc16",
    width: 100,
    height: 100,
    wallHeight: 1.0,
    sizeLabel: "100×100",
    generateGrid: generateTrenchesGrid,
    playerSpawns,
    dummySpawn: { x: 49.5, y: 36.5, z: 0 },
    appleSpawns,
    gunSpawns,
    maxApples: 12,
    maxMedpacks: 3,
    maxBlasters: 3,
    maxPistols: 2,
    createInitialObjects: () => {
      const objs: GameObject[] = [];
      // Scatter stones strictly on large elevated plateaus
      validPlateauLoot.forEach((pt, idx) => {
        objs.push(
          makeStone(
            `trench-stone-${idx}`,
            idx % 3 === 0 ? "Heavy Trench Stone" : "Plateau Throwing Stone",
            pt.x + (idx % 2 === 0 ? 0.6 : -0.6),
            pt.y + (idx % 4 < 2 ? 0.5 : -0.5),
            1.0,
            idx % 3 === 0 ? 1.25 : 0.80,
            idx % 3 === 0 ? 0.28 : 0.21,
            idx % 3 === 0 ? "#57534e" : "#78716c"
          )
        );
      });
      // Starter automatic Rapid Blasters & Tactical Pistols on No Man's Land ridge plateaus
      if (gunSpawns[0]) objs.push(makeStarterBlaster("trench-blaster-1", gunSpawns[0].x, gunSpawns[0].y, 1.0));
      if (gunSpawns[1]) objs.push(makeStarterBlaster("trench-blaster-2", gunSpawns[1].x, gunSpawns[1].y, 1.0));
      if (gunSpawns[5]) objs.push(makeStarterPistol("trench-pistol-1", gunSpawns[5].x, gunSpawns[5].y, 1.0));
      if (gunSpawns[6]) objs.push(makeStarterPistol("trench-pistol-2", gunSpawns[6].x, gunSpawns[6].y, 1.0));
      return objs;
    },
  };
}

/* ============================================================================
 * 3. THE CORNUCOPIA — HUNGER GAMES (100 × 100)
 * - Open central clearing with 16 isolated 1×1 wall pillars in a circle (r = 16.5)
 * - Player spawns STRICTLY on top of those 16 1×1 pillars (z = 1.0)
 * - Center Cornucopia (r <= 7.5, z = 0) stays packed with apples, guns, and stones
 * - Additional apples, guns, and stones are scattered across the outer wilderness & corner forts (z = 0)
 * - Rich outer wilderness of ruined wall arcs & corner cover forts
 * ========================================================================== */
function computeCornucopiaPillars(): Array<[number, number]> {
  const cx = 50;
  const cy = 50;
  const radius = 16.5;
  const count = 16;
  const pillars: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2;
    const col = Math.round(cx + Math.cos(angle) * radius - 0.5);
    const row = Math.round(cy + Math.sin(angle) * radius - 0.5);
    pillars.push([col, row]);
  }
  return pillars;
}

const CORNUCOPIA_PILLARS = computeCornucopiaPillars();

function generateHungerGamesGrid(): number[][] {
  const cols = 100;
  const rows = 100;
  const cx = 50;
  const cy = 50;
  const grid = makeGrid(cols, rows, 0);

  // Outer wilderness terrain: ruined wall arcs, boulder ridges, and corner fortresses (r >= 27)
  for (let r = 3; r <= rows - 4; r++) {
    for (let c = 3; c <= cols - 4; c++) {
      const dx = c + 0.5 - cx;
      const dy = r + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      // Broken mid-wilderness ring arcs around r = 29..31
      if (dist >= 29 && dist <= 31.2) {
        const sector = Math.floor(((angle + Math.PI) / (Math.PI * 2)) * 8);
        const within = (((angle + Math.PI) / (Math.PI * 2)) * 8) - sector;
        if (within > 0.22 && within < 0.72) {
          grid[r][c] = 1;
        }
      }

      // Outer wilderness scattered rock clusters around r = 39..42
      if (dist >= 38.5 && dist <= 41.5) {
        const sector = Math.floor(((angle + Math.PI + 0.28) / (Math.PI * 2)) * 12);
        const within = (((angle + Math.PI + 0.28) / (Math.PI * 2)) * 12) - sector;
        if (within > 0.30 && within < 0.62) {
          grid[r][c] = 1;
        }
      }
    }
  }

  // Four corner wilderness watch-forts
  const fortOffsets: Array<[number, number]> = [
    [6, 6], [86, 6], [6, 86], [86, 86],
  ];
  for (const [fc, fr] of fortOffsets) {
    carveRect(grid, fc, fr, fc + 7, fr + 7, 1);
    carveRect(grid, fc + 2, fr + 2, fc + 5, fr + 5, 0);
    // Open courtyard entryways
    carveRect(grid, fc + 3, fr, fc + 4, fr + 1, 0);
    carveRect(grid, fc + 3, fr + 6, fc + 4, fr + 7, 0);
  }

  // Guarantee central Cornucopia clearing (r <= 24) is completely open ground before placing pillars
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dist = Math.hypot(c + 0.5 - cx, r + 0.5 - cy);
      if (dist <= 24.5) {
        grid[r][c] = 0;
      }
    }
  }

  // Place strictly isolated 1×1 wall pillars around the circle (clearing all 8 neighbors to 0)
  for (const [pc, pr] of CORNUCOPIA_PILLARS) {
    carveRect(grid, pc - 1, pr - 1, pc + 1, pr + 1, 0);
    grid[pr][pc] = 1;
  }

  return grid;
}

function buildHungerGamesMap(): GameMapDefinition {
  const cx = 50;
  const cy = 50;
  const grid = generateHungerGamesGrid();

  const playerSpawns: MapSpawnPoint[] = CORNUCOPIA_PILLARS.map(([c, r]) => ({
    x: c + 0.5,
    y: r + 0.5,
    z: 1.0,
  }));

  const isClearGround = (pt: MapSpawnPoint): boolean =>
    isAreaUniform(grid, Math.floor(pt.x), Math.floor(pt.y), 1, 0);

  // Core Cornucopia loot spawns inside the middle circle (radius <= 7.5 around 50,50, ground z = 0)
  const appleSpawns: MapSpawnPoint[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const rad = i % 2 === 0 ? 5.6 : 3.2;
    appleSpawns.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad, z: 0 });
  }

  // Scattered outer wilderness & corner watch-fort apple spawns (validated 3×3 open floor)
  const outerAppleCandidates: MapSpawnPoint[] = [
    // 4 corner watch-fort courtyards
    { x: 9.5, y: 9.5, z: 0 },
    { x: 90.5, y: 9.5, z: 0 },
    { x: 9.5, y: 90.5, z: 0 },
    { x: 90.5, y: 90.5, z: 0 },
    // 8 mid-wilderness clearing ring points (r = 35)
    ...Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * Math.PI * 2;
      return { x: cx + Math.cos(a) * 35, y: cy + Math.sin(a) * 35, z: 0 };
    }),
    // 4 far cardinal wilderness clearings
    { x: 50, y: 5.5, z: 0 },
    { x: 94.5, y: 50, z: 0 },
    { x: 50, y: 94.5, z: 0 },
    { x: 5.5, y: 50, z: 0 },
    // 4 outer flank clearings between forts and cardinal edges
    { x: 26, y: 8.5, z: 0 },
    { x: 74, y: 8.5, z: 0 },
    { x: 74, y: 91.5, z: 0 },
    { x: 26, y: 91.5, z: 0 },
  ];
  appleSpawns.push(...outerAppleCandidates.filter(isClearGround));

  const gunSpawns: MapSpawnPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const rad = 4.2;
    gunSpawns.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad, z: 0 });
  }

  // Scattered outer wilderness & corner watch-fort gun spawns (validated 3×3 open floor)
  const outerGunCandidates: MapSpawnPoint[] = [
    // 4 corner watch-fort courtyards (offset from apple points)
    { x: 10.5, y: 10.5, z: 0 },
    { x: 89.5, y: 10.5, z: 0 },
    { x: 10.5, y: 89.5, z: 0 },
    { x: 89.5, y: 89.5, z: 0 },
    // 4 cardinal mid-wilderness clearings (r = 35)
    { x: 50, y: 15, z: 0 },
    { x: 85, y: 50, z: 0 },
    { x: 50, y: 85, z: 0 },
    { x: 15, y: 50, z: 0 },
  ];
  gunSpawns.push(...outerGunCandidates.filter(isClearGround));

  const outerStoneCandidates: MapSpawnPoint[] = [
    { x: 9.5, y: 10.5, z: 0 },
    { x: 90.5, y: 10.5, z: 0 },
    { x: 9.5, y: 89.5, z: 0 },
    { x: 90.5, y: 89.5, z: 0 },
    ...Array.from({ length: 4 }, (_, i) => {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      return { x: cx + Math.cos(a) * 35, y: cy + Math.sin(a) * 35, z: 0 };
    }),
  ];
  const validOuterStones = outerStoneCandidates.filter(isClearGround);

  return {
    id: "hunger_games",
    name: "🏹 The Cornucopia",
    shortTitle: "The Cornucopia",
    icon: "🏹",
    badge: "Hunger Games",
    description: "100×100 arena. Players spawn on 16 isolated 1×1 pillars around a packed central Cornucopia, with extra loot scattered across the outer wilderness and corner forts.",
    accent: "#f43f5e",
    width: 100,
    height: 100,
    wallHeight: 1.0,
    sizeLabel: "100×100",
    generateGrid: generateHungerGamesGrid,
    playerSpawns,
    dummySpawn: { x: 50, y: 42, z: 0 },
    appleSpawns,
    gunSpawns,
    maxApples: 20,
    maxMedpacks: 5,
    maxBlasters: 6,
    maxPistols: 5,
    createInitialObjects: () => {
      const objs: GameObject[] = [];
      // 3 automatic Rapid Blasters + 3 Tactical Pistols ringed tight around the center Cornucopia
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const gx = cx + Math.cos(a) * 2.8;
        const gy = cy + Math.sin(a) * 2.8;
        if (i % 2 === 0) {
          objs.push(makeStarterBlaster(`hg-blaster-${Math.floor(i / 2) + 1}`, gx, gy, 0));
        } else {
          objs.push(makeStarterPistol(`hg-pistol-${Math.floor(i / 2) + 1}`, gx, gy, 0));
        }
      }
      // 12 throwing stones strictly in the center circle (r <= 7.0)
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const rad = i % 2 === 0 ? 6.4 : 4.8;
        objs.push(
          makeStone(
            `hg-stone-${i + 1}`,
            i % 3 === 0 ? "Heavy Cornucopia Stone" : "Cornucopia Stone",
            cx + Math.cos(a) * rad,
            cy + Math.sin(a) * rad,
            0,
            i % 3 === 0 ? 1.25 : 0.78,
            i % 3 === 0 ? 0.28 : 0.20,
            i % 3 === 0 ? "#57534e" : "#a8a29e"
          )
        );
      }
      // Scattered wilderness throwing stones in corner forts & diagonal clearings
      validOuterStones.forEach((pt, idx) => {
        objs.push(
          makeStone(
            `hg-wild-stone-${idx + 1}`,
            idx % 2 === 0 ? "Heavy Wilderness Stone" : "Wilderness Stone",
            pt.x,
            pt.y,
            0,
            idx % 2 === 0 ? 1.25 : 0.78,
            idx % 2 === 0 ? 0.28 : 0.20,
            idx % 2 === 0 ? "#57534e" : "#a8a29e"
          )
        );
      });
      return objs;
    },
  };
}

/* ============================================================================
 * 4. SKYBRIDGE CITADEL (100 × 100)
 * - Four elevated corner keeps, grand Central High Spire, 2-tile skybridges + bastions
 * - Player spawns at keep gateways (z = 0) and outer parapet ledges (z = 1.0)
 * - Super Apple & guns on the Central High Spire & bridge crossroads; loot on rooftops & courtyards
 * ========================================================================== */
function generateSkybridgeCitadelGrid(): number[][] {
  const cols = 100;
  const rows = 100;
  const grid = makeGrid(cols, rows, 0);

  // Four corner fortress keeps (16×16 elevated platforms with recessed interior courts)
  const keeps: Array<[number, number]> = [
    [10, 10], [74, 10], [10, 74], [74, 74],
  ];
  for (const [kc, kr] of keeps) {
    carveRect(grid, kc, kr, kc + 15, kr + 15, 1);
    carveRect(grid, kc + 4, kr + 4, kc + 11, kr + 11, 0);
  }

  // Grand Central High Spire (14×14 solid plateau centered at 50,50)
  carveRect(grid, 43, 43, 56, 56, 1);

  // Cardinal skybridges (2 tiles wide) linking outer perimeter rings and Central Spire
  carveRect(grid, 26, 17, 73, 18, 1); // North outer skybridge
  carveRect(grid, 26, 81, 73, 82, 1); // South outer skybridge
  carveRect(grid, 17, 26, 18, 73, 1); // West outer skybridge
  carveRect(grid, 81, 26, 82, 73, 1); // East outer skybridge

  // Central cross skybridges linking outer bridges to the Central High Spire
  carveRect(grid, 49, 17, 50, 42, 1); // North bridge
  carveRect(grid, 49, 57, 50, 82, 1); // South bridge
  carveRect(grid, 17, 49, 42, 50, 1); // West bridge
  carveRect(grid, 57, 49, 82, 50, 1); // East bridge

  // Diagonal stepping bastions (5×5 elevated pads) in the four sunken courtyards
  const bastions: Array<[number, number]> = [
    [32, 32], [63, 32], [32, 63], [63, 63],
  ];
  for (const [bc, br] of bastions) {
    carveRect(grid, bc, br, bc + 4, br + 4, 1);
  }

  // Mid-bridge bastion pads (4×4) on cardinal approaches
  carveRect(grid, 48, 28, 51, 31, 1);
  carveRect(grid, 48, 68, 51, 71, 1);
  carveRect(grid, 28, 48, 31, 51, 1);
  carveRect(grid, 68, 48, 71, 51, 1);

  return grid;
}

function buildSkybridgeCitadelMap(): GameMapDefinition {
  const playerSpawns: MapSpawnPoint[] = [
    // Inside the four keep courtyards (z = 0, surrounded by walls)
    { x: 18.0, y: 18.0, z: 0 },
    { x: 82.0, y: 18.0, z: 0 },
    { x: 18.0, y: 82.0, z: 0 },
    { x: 82.0, y: 82.0, z: 0 },
    // Outer open ground flanking gateways (z = 0)
    { x: 5.5, y: 18.0, z: 0 },
    { x: 94.5, y: 18.0, z: 0 },
    { x: 5.5, y: 82.0, z: 0 },
    { x: 94.5, y: 82.0, z: 0 },
    { x: 18.0, y: 5.5, z: 0 },
    { x: 82.0, y: 5.5, z: 0 },
    { x: 18.0, y: 94.5, z: 0 },
    { x: 82.0, y: 94.5, z: 0 },
    // Outer keep corner parapets (z = 1.0)
    { x: 12.0, y: 12.0, z: 1.0 },
    { x: 88.0, y: 12.0, z: 1.0 },
    { x: 12.0, y: 88.0, z: 1.0 },
    { x: 88.0, y: 88.0, z: 1.0 },
  ];

  const gunSpawns: MapSpawnPoint[] = [
    { x: 50.0, y: 30.0, z: 1.0 },
    { x: 50.0, y: 70.0, z: 1.0 },
    { x: 30.0, y: 50.0, z: 1.0 },
    { x: 70.0, y: 50.0, z: 1.0 },
    { x: 47.0, y: 50.0, z: 1.0 },
    { x: 53.0, y: 50.0, z: 1.0 },
  ];

  const appleSpawns: MapSpawnPoint[] = [
    // Diagonal elevated bastions
    { x: 34.5, y: 34.5, z: 1.0 },
    { x: 65.5, y: 34.5, z: 1.0 },
    { x: 34.5, y: 65.5, z: 1.0 },
    { x: 65.5, y: 65.5, z: 1.0 },
    // Keep rooftops
    { x: 24.0, y: 12.0, z: 1.0 },
    { x: 76.0, y: 12.0, z: 1.0 },
    { x: 24.0, y: 88.0, z: 1.0 },
    { x: 76.0, y: 88.0, z: 1.0 },
    // Sunken open courtyard supply drops
    { x: 34.5, y: 24.5, z: 0 },
    { x: 65.5, y: 24.5, z: 0 },
    { x: 34.5, y: 75.5, z: 0 },
    { x: 65.5, y: 75.5, z: 0 },
  ];

  return {
    id: "skybridge_citadel",
    name: "🏰 Skybridge Citadel",
    shortTitle: "Skybridge Citadel",
    icon: "🏰",
    badge: "Vertical",
    description: "100×100 elevated fortress linked by skybridges to a Central High Spire above sunken courtyards.",
    accent: "#38bdf8",
    width: 100,
    height: 100,
    wallHeight: 1.0,
    sizeLabel: "100×100",
    generateGrid: generateSkybridgeCitadelGrid,
    playerSpawns,
    dummySpawn: { x: 50.0, y: 39.5, z: 0 },
    appleSpawns,
    gunSpawns,
    maxApples: 12,
    maxMedpacks: 3,
    maxBlasters: 3,
    maxPistols: 2,
    createInitialObjects: () => {
      const objs: GameObject[] = [
        makeStarterBlaster("citadel-blaster-spire-w", 47.0, 50.0, 1.0),
        makeStarterBlaster("citadel-blaster-spire-e", 53.0, 50.0, 1.0),
        makeStarterPistol("citadel-pistol-n", 50.0, 30.0, 1.0),
        makeStarterPistol("citadel-pistol-s", 50.0, 70.0, 1.0),
      ];
      appleSpawns.forEach((pt, idx) => {
        objs.push(
          makeStone(
            `citadel-stone-${idx + 1}`,
            pt.z >= 1 ? "Citadel Parapet Stone" : "Courtyard Boulder",
            pt.x + 0.7,
            pt.y,
            pt.z,
            pt.z >= 1 ? 0.85 : 1.35,
            pt.z >= 1 ? 0.22 : 0.29,
            pt.z >= 1 ? "#94a3b8" : "#57534e"
          )
        );
      });
      return objs;
    },
  };
}

/* ============================================================================
 * 5. SPIRAL COLOSSEUM (76 × 76)
 * - Concentric broken arena rings around a sunken central gladiatorial pit
 * - Player spawns inside outer rim gladiator gate alcoves (z = 0)
 * - Guns & Super Apple in the central pit; apples & stones on inner ring battlements
 * ========================================================================== */
function generateSpiralColosseumGrid(): number[][] {
  const cols = 76;
  const rows = 76;
  const cx = 38;
  const cy = 38;
  const grid = makeGrid(cols, rows, 0);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dx = c + 0.5 - cx;
      const dy = r + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx);

      // Outer colosseum wall ring (r = 32..34) with 12 gladiator gate openings
      if (dist >= 32 && dist <= 34.5) {
        const mod = ((angle + Math.PI) / (Math.PI * 2)) * 12;
        const frac = mod - Math.floor(mod);
        if (frac > 0.26 && frac < 0.74) {
          grid[r][c] = 1;
        }
      }

      // Middle broken ring (r = 22..24) with 4 cardinal breach gates
      if (dist >= 22 && dist <= 24.2) {
        const mod = ((angle + Math.PI) / (Math.PI * 2)) * 4;
        const frac = mod - Math.floor(mod);
        if (frac > 0.14 && frac < 0.86) {
          grid[r][c] = 1;
        }
      }

      // Inner battlement ring (r = 12..14) with 4 diagonally rotated breach gates
      if (dist >= 12 && dist <= 14.2) {
        const rotated = angle + Math.PI / 4;
        const mod = ((rotated + Math.PI * 2) / (Math.PI * 2)) * 4;
        const frac = mod - Math.floor(mod);
        if (frac > 0.16 && frac < 0.84) {
          grid[r][c] = 1;
        }
      }
    }
  }

  return grid;
}

function buildSpiralColosseumMap(): GameMapDefinition {
  const cx = 38;
  const cy = 38;
  const grid = generateSpiralColosseumGrid();

  // 12 player spawns aligned with the outer rim gladiator gate alcoves (z = 0)
  const playerSpawns: MapSpawnPoint[] = [];
  for (let i = 0; i < 12; i++) {
    const a = -Math.PI + (i / 12) * Math.PI * 2;
    const rad = 28.5;
    const x = cx + Math.cos(a) * rad;
    const y = cy + Math.sin(a) * rad;
    const c = Math.floor(x);
    const r = Math.floor(y);
    if (grid[r]?.[c] === 0) {
      playerSpawns.push({ x, y, z: 0 });
    }
  }

  // Elevated inner ring battlement spawns (verified wall tiles z = 1.0)
  const appleSpawns: MapSpawnPoint[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const x = Math.floor(cx + Math.cos(a) * 13.1) + 0.5;
    const y = Math.floor(cy + Math.sin(a) * 13.1) + 0.5;
    if (grid[Math.floor(y)]?.[Math.floor(x)] === 1) {
      appleSpawns.push({ x, y, z: 1.0 });
    }
  }
  // Plus a few middle-ring elevated battlements
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const x = Math.floor(cx + Math.cos(a) * 23.1) + 0.5;
    const y = Math.floor(cy + Math.sin(a) * 23.1) + 0.5;
    if (grid[Math.floor(y)]?.[Math.floor(x)] === 1) {
      appleSpawns.push({ x, y, z: 1.0 });
    }
  }

  const gunSpawns: MapSpawnPoint[] = [
    { x: cx - 5.5, y: cy, z: 0 },
    { x: cx + 5.5, y: cy, z: 0 },
    { x: cx, y: cy - 5.5, z: 0 },
    { x: cx, y: cy + 5.5, z: 0 },
  ];

  return {
    id: "spiral_colosseum",
    name: "🌀 Spiral Colosseum",
    shortTitle: "Spiral Colosseum",
    icon: "🌀",
    badge: "Rings",
    description: "76×76 concentric arena rings. Spawn in outer gladiator alcoves and fight for the sunken central pit.",
    accent: "#a855f7",
    width: 76,
    height: 76,
    wallHeight: 1.0,
    sizeLabel: "76×76",
    generateGrid: generateSpiralColosseumGrid,
    playerSpawns,
    dummySpawn: { x: cx, y: cy - 7.5, z: 0 },
    appleSpawns,
    gunSpawns,
    maxApples: 10,
    maxMedpacks: 3,
    maxBlasters: 3,
    maxPistols: 2,
    createInitialObjects: () => {
      const objs: GameObject[] = [
        makeStarterBlaster("colo-blaster-n", cx, cy - 5.5, 0),
        makeStarterBlaster("colo-blaster-s", cx, cy + 5.5, 0),
        makeStarterPistol("colo-pistol-w", cx - 5.5, cy, 0),
        makeStarterPistol("colo-pistol-e", cx + 5.5, cy, 0),
      ];
      appleSpawns.forEach((pt, idx) => {
        objs.push(
          makeStone(
            `colo-stone-${idx + 1}`,
            "Battlement Stone",
            pt.x,
            pt.y,
            pt.z,
            idx % 2 === 0 ? 0.85 : 1.15,
            idx % 2 === 0 ? 0.22 : 0.26,
            idx % 2 === 0 ? "#78716c" : "#57534e"
          )
        );
      });
      return objs;
    },
  };
}

export const MAP_DEFINITIONS: GameMapDefinition[] = [
  QUARRY_MAP,
  buildTrenchesMap(),
  buildHungerGamesMap(),
  buildSkybridgeCitadelMap(),
  buildSpiralColosseumMap(),
];

const MAP_LOOKUP = new Map<string, GameMapDefinition>(
  MAP_DEFINITIONS.map((m) => [m.id, m])
);

// Register new presets with Arena.WALL_PRESETS without modifying Tier 1 Arena.ts
for (const def of MAP_DEFINITIONS) {
  if (!Arena.WALL_PRESETS.some((p) => p.id === def.id)) {
    Arena.WALL_PRESETS.push({
      id: def.id,
      name: def.name,
      badge: def.badge,
      description: def.description,
      generate: (cols: number, rows: number) => {
        if (cols === def.width && rows === def.height) {
          return def.generateGrid();
        }
        return def.generateGrid();
      },
    });
  }
}

export function isValidMapId(mapId: unknown): mapId is string {
  return typeof mapId === "string" && MAP_LOOKUP.has(mapId);
}

export function getMapDefinition(mapId?: string | null): GameMapDefinition {
  if (typeof mapId === "string") {
    const found = MAP_LOOKUP.get(mapId);
    if (found) return found;
  }
  return QUARRY_MAP;
}

export function getCachedMapId(): string {
  try {
    const saved = localStorage.getItem(MAP_STORAGE_KEY);
    if (isValidMapId(saved)) {
      return saved;
    }
  } catch { }
  return DEFAULT_MAP_ID;
}

export function setCachedMapId(mapId: string): void {
  if (!isValidMapId(mapId)) return;
  try {
    localStorage.setItem(MAP_STORAGE_KEY, mapId);
  } catch { }
}

const PREVIEW_SVG_CACHE = new Map<string, string>();

/**
 * Generates a lightweight downsampled inline SVG graphic for a map preview card,
 * showing walls in slate, player spawns in cyan, and loot spawns in gold/pink.
 */
export function renderMapPreviewSvg(mapDef: GameMapDefinition): string {
  const cached = PREVIEW_SVG_CACHE.get(mapDef.id);
  if (cached) return cached;

  const grid = mapDef.generateGrid();
  const rows = grid.length;
  const cols = grid[0]?.length ?? 1;
  const targetRes = Math.min(50, Math.max(cols, rows));
  const cellW = 100 / targetRes;
  const cellH = 100 / targetRes;

  const rects: string[] = [];
  for (let sy = 0; sy < targetRes; sy++) {
    const r0 = Math.floor((sy * rows) / targetRes);
    const r1 = Math.max(r0 + 1, Math.floor(((sy + 1) * rows) / targetRes));
    let runStart = -1;
    for (let sx = 0; sx <= targetRes; sx++) {
      let isWall = false;
      if (sx < targetRes) {
        const c0 = Math.floor((sx * cols) / targetRes);
        const c1 = Math.max(c0 + 1, Math.floor(((sx + 1) * cols) / targetRes));
        // Mark preview cell as wall if at least half of sampled tiles are wall (keeps 1×1 pillars visible!)
        let wallCount = 0;
        let total = 0;
        for (let r = r0; r < r1; r++) {
          for (let c = c0; c < c1; c++) {
            total++;
            if (grid[r]?.[c] === 1) wallCount++;
          }
        }
        isWall = total > 0 && wallCount / total >= 0.45;
      }
      if (isWall && runStart === -1) {
        runStart = sx;
      } else if (!isWall && runStart !== -1) {
        const x = (runStart * cellW).toFixed(2);
        const y = (sy * cellH).toFixed(2);
        const w = ((sx - runStart) * cellW + 0.15).toFixed(2);
        const h = (cellH + 0.15).toFixed(2);
        rects.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#475569"/>`);
        runStart = -1;
      }
    }
  }

  // Ensure isolated 1×1 pillars (like Hunger Games) always show brightly even when downsampled
  if (mapDef.id === "hunger_games") {
    for (const [pc, pr] of CORNUCOPIA_PILLARS) {
      const px = (((pc + 0.5) / cols) * 100).toFixed(2);
      const py = (((pr + 0.5) / rows) * 100).toFixed(2);
      rects.push(`<rect x="${Number(px) - 1.2}" y="${Number(py) - 1.2}" width="2.4" height="2.4" fill="#94a3b8"/>`);
    }
  }

  const lootDots = [
    ...mapDef.appleSpawns.map((pt) => {
      const px = ((pt.x / mapDef.width) * 100).toFixed(1);
      const py = ((pt.y / mapDef.height) * 100).toFixed(1);
      return `<circle cx="${px}" cy="${py}" r="1.7" fill="#fbbf24"/>`;
    }),
    ...mapDef.gunSpawns.map((pt) => {
      const px = ((pt.x / mapDef.width) * 100).toFixed(1);
      const py = ((pt.y / mapDef.height) * 100).toFixed(1);
      return `<circle cx="${px}" cy="${py}" r="2.2" fill="#38bdf8"/>`;
    }),
  ].join("");

  const spawnDots = mapDef.playerSpawns
    .map((pt) => {
      const px = ((pt.x / mapDef.width) * 100).toFixed(1);
      const py = ((pt.y / mapDef.height) * 100).toFixed(1);
      return `<circle cx="${px}" cy="${py}" r="2.1" fill="#22d3ee" stroke="#082f49" stroke-width="0.6"/>`;
    })
    .join("");

  const svg = `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:100%;background:#0f172a;border-radius:6px;">${rects.join("")}${lootDots}${spawnDots}</svg>`;
  PREVIEW_SVG_CACHE.set(mapDef.id, svg);
  return svg;
}
