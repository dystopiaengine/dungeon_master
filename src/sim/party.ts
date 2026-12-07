// Party generation and the persistent roster of returning adventurers.
import { CLASSES, TRAITS } from './content';
import { Rng } from './rng';

export interface AdventurerSpec {
  id: string;
  name: string;
  /** Earned by returning survivors. */
  nickname?: string;
  cls: string;
  level: number;
  traits: string[];
  /** How many episodes this adventurer has survived. */
  survived: number;
  /** Mob types that killed their friends. Seeing one costs morale. */
  fears: string[];
  /** Artifacts they carried out alive. They keep them. */
  gear: string[];
  kills: number;
}

const FIRST = [
  'Brakka', 'Lio', 'Missy', 'Odran', 'Pell', 'Quint', 'Rosk', 'Sable', 'Tamsin', 'Ulla',
  'Vex', 'Wendell', 'Yara', 'Zeb', 'Corwin', 'Dot', 'Fennick', 'Gilda', 'Hob', 'Ines',
  'Jory', 'Kesh', 'Marlo', 'Nim', 'Ottilie', 'Prue', 'Rennet', 'Sully', 'Tibb', 'Wyn',
];
const LAST = [
  'Ashgrove', 'Bramblewick', 'Coldwater', 'Duskmantle', 'Emberly', 'Flintlock', 'Grimsby',
  'Hollowell', 'Ironside', 'Juniper', 'Kettleburn', 'Lightfoot', 'Mudge', 'Nettlebed', 'Oddfellow',
  'Puddington', 'Quickly', 'Rustwhistle', 'Stubb', 'Thorne',
];
const NICKNAMES = [
  'the Unkillable', 'Twice-Shy', 'the Returner', 'Lucky', 'Scar-Collector', 'the Stubborn',
  'Who Came Back', 'the Fan Favorite', 'Spike-Proof', 'the Grudge',
];

/** Party size per episode (1-based). Guess, tune with the balance harness. */
export function partySize(episode: number): number {
  return [3, 4, 4, 5, 5][Math.min(episode, 5) - 1];
}

export function recruitLevel(episode: number): number {
  return 1 + Math.floor((episode - 1) / 2);
}

export function displayName(a: AdventurerSpec): string {
  return a.nickname ? `${a.name} "${a.nickname}"` : a.name;
}

/**
 * Build the party for an episode: returning survivors first (up to the party size),
 * then fresh recruits. Deterministic for a given seed.
 */
export function generateParty(seed: number, episode: number, roster: AdventurerSpec[] = []): AdventurerSpec[] {
  const rng = new Rng(seed);
  const size = partySize(episode);
  const party: AdventurerSpec[] = roster.slice(0, size).map((r) => ({ ...r, traits: [...r.traits], fears: [...r.fears], gear: [...r.gear] }));
  const usedNames = new Set(party.map((p) => p.name.split(' ')[0]));
  const usedClasses = party.map((p) => p.cls);
  let n = 0;
  while (party.length < size) {
    n++;
    // Prefer classes the party doesn't have yet, so most parties are mixed.
    const missing = CLASSES.filter((c) => !usedClasses.includes(c.id));
    const cls = missing.length && rng.chance(0.75) ? rng.pick(missing) : rng.pick(CLASSES);
    usedClasses.push(cls.id);
    let first = rng.pick(FIRST);
    while (usedNames.has(first)) first = rng.pick(FIRST);
    usedNames.add(first);
    const t1 = rng.pick(TRAITS);
    let t2 = rng.pick(TRAITS);
    while (t2.id === t1.id) t2 = rng.pick(TRAITS);
    party.push({
      id: `e${episode}r${n}-${first.toLowerCase()}`,
      name: `${first} ${rng.pick(LAST)}`,
      cls: cls.id,
      level: recruitLevel(episode),
      traits: [t1.id, t2.id],
      survived: 0,
      fears: [],
      gear: [],
      kills: 0,
    });
  }
  return party;
}

/** Promote survivors after an episode: level up, nickname, scars. */
export function promoteSurvivor(spec: AdventurerSpec, rng: Rng, newFears: string[], newGear: string[], kills: number): AdventurerSpec {
  const survived = spec.survived + 1;
  return {
    ...spec,
    level: spec.level + 1,
    survived,
    nickname: spec.nickname ?? (survived >= 1 ? rng.pick(NICKNAMES) : undefined),
    fears: [...new Set([...spec.fears, ...newFears])],
    gear: [...spec.gear, ...newGear],
    kills: spec.kills + kills,
  };
}
