// Typed access to the content data in src/content/*.json.
// Balancing should only need edits to the JSON files.
import mobsJson from '../content/mobs.json';
import bossJson from '../content/boss.json';
import trapsJson from '../content/traps.json';
import lootJson from '../content/loot.json';
import classesJson from '../content/classes.json';
import traitsJson from '../content/traits.json';
import modsJson from '../content/mods.json';

export type Behavior = 'guard' | 'patrol' | 'ambush';

export interface MobDef {
  id: string; name: string; glyph: string; color: string; role: string;
  hp: number; atk: number; def: number; dmg: [number, number]; armor: number; range: number;
  attackCooldown: number; moveCooldown: number; vision: number; behavior: Behavior;
  cost: number; upkeep: number; unlockCost: number; tags: string[]; flavor: string;
  /** Each plain mob's special move. Numbers are guesses, tune with the balance harness. */
  trick?: MobTrick;
  trickText?: string;
}

export type MobTrick =
  | { kind: 'kite'; every: number }
  | { kind: 'heavyBlow'; every: number; stun: number; knockback: number }
  | { kind: 'reassemble'; hpFraction: number; delay: number }
  | { kind: 'swarm'; radius: number; atkPerAlly: number; maxBonus: number };

export interface BossDef extends MobDef {
  phase2: {
    atHpFraction: number; atkBonus: number; dmgBonus: number;
    summon: string; summonCount: number; slamEvery: number; slamDmg: [number, number];
    slamStunChance: number; slamStunTicks: number;
  };
}

export type TrapEffect = 'none' | 'poison' | 'stun' | 'gas' | 'alarm';

export interface TrapDef {
  id: string; name: string; glyph: string; color: string; dmg: [number, number];
  detectDC: number; rearmTicks: number; effect: TrapEffect; radius: number; small: boolean;
  cost: number; upkeep: number; unlockCost: number; flavor: string;
}

export interface ItemMods {
  atk?: number; dmg?: number; armor?: number; maxHp?: number; speed?: number;
  vision?: number; perception?: number; morale?: number; drain?: number;
}

export interface LootDef {
  id: string; name: string; kind: 'chest' | 'artifact'; glyph: string; color: string;
  cost: number; value: number; lure: number; mods: ItemMods; cursed: boolean;
  random?: boolean; grantsTrait?: string; unlockCost: number; flavor: string;
}

export interface ClassDef {
  id: string; name: string; glyph: string; color: string;
  hp: number; mana: number; atk: number; def: number; dmg: [number, number]; armor: number; range: number;
  attackCooldown: number; moveCooldown: number; perception: number; vision: number;
  ability: 'taunt' | 'disarm' | 'firebolt' | 'heal'; flavor: string;
}

export interface TraitDef {
  id: string; name: string; loot: number; flee: number; boss: number; search: number;
  regroup: number; detect: number; flavor: string;
}

export interface ModDef { id: string; name: string; code: number; color: string; cost: number; flavor: string }

export const MOBS = mobsJson as MobDef[];
export const BOSS = bossJson as unknown as BossDef;
export const TRAPS = trapsJson as TrapDef[];
export const LOOT = lootJson as LootDef[];
export const CLASSES = classesJson as ClassDef[];
export const TRAITS = traitsJson as TraitDef[];
export const MODS = modsJson as ModDef[];

function index<T extends { id: string }>(list: T[]): Record<string, T> {
  return Object.fromEntries(list.map((d) => [d.id, d]));
}

export const MOB_BY_ID: Record<string, MobDef> = { ...index(MOBS), [BOSS.id]: BOSS };
export const TRAP_BY_ID = index(TRAPS);
export const LOOT_BY_ID = index(LOOT);
export const CLASS_BY_ID = index(CLASSES);
export const TRAIT_BY_ID = index(TRAITS);

/** Artifacts a loot box can roll (non-cursed and cursed alike). */
export const LOOTBOX_POOL = LOOT.filter((l) => l.kind === 'artifact').map((l) => l.id);
