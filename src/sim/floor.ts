// Floor layout: the thing the player builds. Pure data plus validation, cost and helpers.
import { BOSS, LOOT_BY_ID, MOB_BY_ID, MODS, TRAP_BY_ID, type Behavior } from './content';
import { dijkstra } from './pathing';

export interface Vec { x: number; y: number }
export interface Placement { id: string; type: string; x: number; y: number }
export interface MobPlacement extends Placement { behavior: Behavior }

export const WALL = 0;
export const FLOOR = 1;

export interface FloorLayout {
  width: number;
  height: number;
  /** Row-major, WALL or FLOOR. */
  tiles: number[];
  /** Row-major room modifier code: 0 none, 1 dark, 2 flooded. */
  mods: number[];
  entrance: Vec | null;
  exit: Vec | null;
  boss: Vec | null;
  mobs: MobPlacement[];
  traps: Placement[];
  loot: Placement[];
}

/** Build Points per dug floor tile (guess). */
export const TILE_COST = 0.1;

export function emptyFloor(width = 32, height = 32): FloorLayout {
  return {
    width, height,
    tiles: new Array(width * height).fill(WALL),
    mods: new Array(width * height).fill(0),
    entrance: null, exit: null, boss: null,
    mobs: [], traps: [], loot: [],
  };
}

export function cloneFloor(f: FloorLayout): FloorLayout {
  return JSON.parse(JSON.stringify(f)) as FloorLayout;
}

export const idx = (f: { width: number }, x: number, y: number): number => y * f.width + x;
export const inBounds = (f: FloorLayout, x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x < f.width && y < f.height;
export const isFloor = (f: FloorLayout, x: number, y: number): boolean =>
  inBounds(f, x, y) && f.tiles[idx(f, x, y)] === FLOOR;

export interface CostBreakdown { tiles: number; mods: number; mobs: number; traps: number; loot: number; boss: number; total: number }

export function floorCost(f: FloorLayout): CostBreakdown {
  const floorTiles = f.tiles.filter((t) => t === FLOOR).length;
  const tiles = Math.ceil(floorTiles * TILE_COST);
  let modCost = 0;
  for (let i = 0; i < f.mods.length; i++) {
    if (f.mods[i] && f.tiles[i] === FLOOR) modCost += MODS.find((m) => m.code === f.mods[i])?.cost ?? 0;
  }
  const mods = Math.ceil(modCost);
  const mobs = f.mobs.reduce((s, m) => s + (MOB_BY_ID[m.type]?.cost ?? 0), 0);
  const traps = f.traps.reduce((s, t) => s + (TRAP_BY_ID[t.type]?.cost ?? 0), 0);
  const loot = f.loot.reduce((s, l) => s + (LOOT_BY_ID[l.type]?.cost ?? 0), 0);
  const boss = f.boss ? BOSS.cost : 0;
  return { tiles, mods, mobs, traps, loot, boss, total: tiles + mods + mobs + traps + loot + boss };
}

export function upkeepCost(f: FloorLayout): number {
  return (
    f.mobs.reduce((s, m) => s + (MOB_BY_ID[m.type]?.upkeep ?? 0), 0) +
    f.traps.reduce((s, t) => s + (TRAP_BY_ID[t.type]?.upkeep ?? 0), 0)
  );
}

/** What occupies tile (x, y), if anything. */
export function occupant(f: FloorLayout, x: number, y: number): string | null {
  const at = (v: Vec | null) => v && v.x === x && v.y === y;
  if (at(f.entrance)) return 'entrance';
  if (at(f.exit)) return 'exit';
  if (at(f.boss)) return 'boss';
  if (f.mobs.some((m) => m.x === x && m.y === y)) return 'mob';
  if (f.traps.some((m) => m.x === x && m.y === y)) return 'trap';
  if (f.loot.some((m) => m.x === x && m.y === y)) return 'loot';
  return null;
}

export function removeAt(f: FloorLayout, x: number, y: number): void {
  const not = (p: Vec) => !(p.x === x && p.y === y);
  f.mobs = f.mobs.filter(not);
  f.traps = f.traps.filter(not);
  f.loot = f.loot.filter(not);
  if (f.entrance && !not(f.entrance)) f.entrance = null;
  if (f.exit && !not(f.exit)) f.exit = null;
  if (f.boss && !not(f.boss)) f.boss = null;
}

export function nextId(f: FloorLayout, prefix: string): string {
  const used = new Set([...f.mobs, ...f.traps, ...f.loot].map((p) => p.id));
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

export interface Validation { ok: boolean; problems: string[] }

export function validateFloor(f: FloorLayout, budget: number): Validation {
  const problems: string[] = [];
  if (!f.entrance) problems.push('Place an entrance.');
  if (!f.exit) problems.push('Place an exit.');
  if (!f.boss) problems.push('Place the boss lair.');
  const things: Vec[] = [
    ...(f.entrance ? [f.entrance] : []), ...(f.exit ? [f.exit] : []), ...(f.boss ? [f.boss] : []),
    ...f.mobs, ...f.traps, ...f.loot,
  ];
  if (things.some((p) => !isFloor(f, p.x, p.y))) problems.push('Something is placed inside a wall.');
  if (f.entrance) {
    const map = dijkstra(f.width, f.height, idx(f, f.entrance.x, f.entrance.y), (i) =>
      f.tiles[i] === FLOOR ? 1 : Infinity,
    );
    if (f.exit && !isFinite(map.dist[idx(f, f.exit.x, f.exit.y)]))
      problems.push('No path from the entrance to the exit.');
    if (f.boss && !isFinite(map.dist[idx(f, f.boss.x, f.boss.y)]))
      problems.push('The boss lair is not reachable from the entrance.');
  }
  const cost = floorCost(f).total;
  if (cost > budget) problems.push(`Over budget: ${cost} of ${budget} BP.`);
  return { ok: problems.length === 0, problems };
}

/** Starter floor so the first episode is playable without building from scratch. */
export function starterFloor(): FloorLayout {
  const f = emptyFloor();
  const dig = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) f.tiles[idx(f, x, y)] = FLOOR;
  };
  dig(1, 13, 5, 19); // entry hall
  dig(6, 16, 10, 16); // corridor
  dig(11, 12, 17, 20); // goblin hall
  dig(14, 7, 14, 11); // north corridor
  dig(10, 2, 18, 6); // treasure room
  dig(18, 16, 21, 16); // east corridor
  dig(22, 12, 29, 20); // boss lair
  dig(26, 21, 26, 24); // south corridor
  dig(22, 25, 29, 29); // exit hall
  for (let y = 2; y <= 6; y++) for (let x = 10; x <= 13; x++) f.mods[idx(f, x, y)] = 1; // dark corner
  f.entrance = { x: 2, y: 16 };
  f.exit = { x: 28, y: 28 };
  f.boss = { x: 27, y: 16 };
  f.mobs = [
    { id: 'm1', type: 'grunt', x: 14, y: 14, behavior: 'patrol' },
    { id: 'm2', type: 'grunt', x: 15, y: 18, behavior: 'patrol' },
    { id: 'm3', type: 'spider', x: 11, y: 3, behavior: 'ambush' },
    { id: 'm4', type: 'skeleton', x: 24, y: 15, behavior: 'guard' },
    { id: 'm5', type: 'archer', x: 25, y: 28, behavior: 'guard' },
  ];
  f.traps = [
    { id: 't1', type: 'alarm', x: 9, y: 16 },
    { id: 't2', type: 'spikes', x: 20, y: 16 },
    { id: 't3', type: 'darts', x: 14, y: 8 },
  ];
  f.loot = [
    { id: 'l1', type: 'chest1', x: 16, y: 13 },
    { id: 'l2', type: 'chest2', x: 12, y: 5 },
    { id: 'l3', type: 'crown', x: 17, y: 3 },
  ];
  return f;
}
