// Ratings and Essence, computed from a finished run's event log. Separate from the sim on purpose.
import { LOOT_BY_ID, TRAPS } from './content';
import type { FloorLayout } from './floor';
import type { SimEvent, SimResult } from './sim';

export interface RatingItem {
  t: number;
  key: string;
  label: string;
  points: number;
}

export interface Ratings {
  total: number;
  items: RatingItem[];
}

/** Weights from the design plan (all guesses, tune with the balance harness). */
export const RATING_WEIGHTS = {
  death: 1,
  firstBlood: 2,
  closeCall: 3,
  comeback: 4,
  bossKill: 3,
  longBossFight: 5,
  betrayal: 6,
  trapCombo: 3,
  quickWipe: -5,
  noDeaths: -8,
  dullPer10s: -1,
};

const TRAP_SOURCES = new Set([...TRAPS.map((t) => t.name), 'gas', 'explosion']);

const NOTABLE = new Set<SimEvent['type']>(['attack', 'trap', 'death', 'loot', 'abandon', 'phase', 'explosion', 'reveal', 'heal']);

export function scoreRun(result: SimResult, names: Record<string, string>): Ratings {
  const W = RATING_WEIGHTS;
  const items: RatingItem[] = [];
  const add = (t: number, key: string, label: string, points: number) => items.push({ t, key, label, points });
  const ev = result.events;
  const name = (id: string) => names[id] ?? id;

  // Deaths, first blood, trap combos.
  const lastTrapHit = new Map<string, number>();
  const lastMobHit = new Map<string, number>();
  const advIds = new Set(ev.filter((e) => e.type === 'spawn' && e.side === 'adv').map((e) => (e as { id: string }).id));
  let deaths = 0;
  let betrayals = 0;
  let bossFirstFight = -1;
  let bossDeath = -1;
  for (const e of ev) {
    if (e.type === 'hp' && e.delta < 0 && advIds.has(e.id) && TRAP_SOURCES.has(e.source)) lastTrapHit.set(e.id, e.t);
    if (e.type === 'attack' && e.hit && !advIds.has(e.id) && advIds.has(e.target)) lastMobHit.set(e.target, e.t);
    if (e.type === 'attack' && (e.id === 'boss' || e.target === 'boss') && bossFirstFight < 0) bossFirstFight = e.t;
    if (e.type === 'death' && e.id === 'boss') {
      bossDeath = e.t;
      add(e.t, 'bossKill', 'The Monarch falls!', W.bossKill);
    }
    if (e.type === 'death' && advIds.has(e.id)) {
      deaths++;
      if (deaths === 1) add(e.t, 'firstBlood', `First blood: ${name(e.id)}`, W.firstBlood);
      add(e.t, 'death', `${name(e.id)} died (${e.cause})`, W.death);
      const trapRecent = (lastTrapHit.get(e.id) ?? -999) > e.t - 50;
      const mobRecent = (lastMobHit.get(e.id) ?? -999) > e.t - 50;
      if (e.cause === 'explosion' || (trapRecent && mobRecent)) {
        add(e.t, 'trapCombo', `Combo kill on ${name(e.id)}`, W.trapCombo);
      }
    }
    if (e.type === 'abandon' && betrayals < 3) {
      betrayals++;
      add(e.t, 'betrayal', `${name(e.id)} abandons the party${e.reason === 'loot' ? ' for loot' : ''}!`, W.betrayal);
    }
  }
  if (bossFirstFight >= 0) {
    const end = bossDeath >= 0 ? bossDeath : result.ticks;
    if (end - bossFirstFight >= 600) add(end, 'longBossFight', 'An epic boss fight (60s+)', W.longBossFight);
  }

  // Survivors: close calls and comebacks.
  for (const o of result.outcomes) {
    if (o.result === 'died') continue;
    if (o.minHpPct < 0.1) add(o.tick, 'closeCall', `${o.name} survives on a sliver of health`, W.closeCall);
    if (o.result === 'escaped' && o.minHpPct < 0.25) add(o.tick, 'comeback', `${o.name} limps out the exit`, W.comeback);
  }

  // Pacing.
  const advCount = advIds.size;
  if (deaths === advCount && result.ticks < 1200) add(result.ticks, 'quickWipe', 'Total wipe in under 2 minutes. Boring.', W.quickWipe);
  if (deaths === 0) add(result.ticks, 'noDeaths', 'Nobody died. The audience is asleep.', W.noDeaths);
  let last = 0;
  for (const e of ev) {
    if (!NOTABLE.has(e.type)) continue;
    const gap = e.t - last;
    if (gap >= 100) add(e.t, 'dull', `${Math.floor(gap / 10)}s of nothing happening`, W.dullPer10s * Math.floor(gap / 100));
    last = e.t;
  }
  if (result.ticks - last >= 100) add(result.ticks, 'dull', 'A slow ending', W.dullPer10s * Math.floor((result.ticks - last) / 100));

  items.sort((a, b) => a.t - b.t);
  return { total: items.reduce((s, i) => s + i.points, 0), items };
}

export interface EssenceBreakdown { deaths: number; unclaimedLoot: number; sponsor: number; total: number }

export function essenceFor(result: SimResult, floor: FloorLayout, levels: Record<string, number>, sponsorMet: boolean): EssenceBreakdown {
  const deaths = result.outcomes.filter((o) => o.result === 'died').reduce((s, o) => s + 10 + 2 * (levels[o.id] ?? 1), 0);
  const unclaimedLoot = result.lootLeft.reduce((s, id) => {
    const p = floor.loot.find((l) => l.id === id);
    return s + (p ? Math.round((LOOT_BY_ID[p.type]?.value ?? 0) / 2) : 0);
  }, 0);
  const sponsor = sponsorMet ? 25 : 0;
  return { deaths, unclaimedLoot, sponsor, total: deaths + unclaimedLoot + sponsor };
}
