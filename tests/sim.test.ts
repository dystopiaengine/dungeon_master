import { describe, expect, it } from 'vitest';
import { isSeasonOver, newSeason, playEpisode } from '../src/sim/campaign';
import { emptyFloor, FLOOR, floorCost, idx, starterFloor, validateFloor } from '../src/sim/floor';
import { generateParty } from '../src/sim/party';
import { scoreRun } from '../src/sim/scoring';
import { MOB_BY_ID, TRAITS, TRAIT_BY_ID } from '../src/sim/content';
import { combineWeights, mobStats, runSim } from '../src/sim/sim';

describe('simulation', () => {
  it('is deterministic for a given seed', () => {
    const floor = starterFloor();
    const party = generateParty(42, 2);
    const a = runSim({ floor, party, seed: 7 });
    const b = runSim({ floor, party, seed: 7 });
    expect(JSON.stringify(a.events)).toEqual(JSON.stringify(b.events));
  });

  it('gives different stories for different seeds', () => {
    const floor = starterFloor();
    const party = generateParty(42, 2);
    const a = runSim({ floor, party, seed: 1 });
    const b = runSim({ floor, party, seed: 2 });
    expect(JSON.stringify(a.events)).not.toEqual(JSON.stringify(b.events));
  });

  it('gives every adventurer exactly one outcome', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const party = generateParty(seed, 1 + (seed % 5));
      const r = runSim({ floor: starterFloor(), party, seed });
      expect(r.outcomes.map((o) => o.id).sort()).toEqual(party.map((p) => p.id).sort());
      expect(r.events.at(-1)?.type).toBe('end');
    }
  });

  it('never moves anyone into a wall', () => {
    const floor = starterFloor();
    const r = runSim({ floor, party: generateParty(3, 4), seed: 3 });
    for (const e of r.events) {
      if (e.type === 'move') expect(floor.tiles[idx(floor, e.x, e.y)]).toBe(FLOOR);
    }
  });
});

describe('floor validation', () => {
  it('accepts the starter floor within the first budget', () => {
    const f = starterFloor();
    expect(validateFloor(f, 140)).toEqual({ ok: true, problems: [] });
    expect(floorCost(f).total).toBeLessThanOrEqual(140);
  });

  it('rejects an empty floor and a disconnected exit', () => {
    expect(validateFloor(emptyFloor(), 999).ok).toBe(false);
    const f = starterFloor();
    f.exit = { x: 30, y: 2 };
    f.tiles[idx(f, 30, 2)] = FLOOR; // dug, but cut off from the rest
    const v = validateFloor(f, 999);
    expect(v.problems).toContain('No path from the entrance to the exit.');
  });
});

describe('scoring and season', () => {
  it('penalizes a run where nobody dies', () => {
    const f = starterFloor();
    f.mobs = [];
    f.traps = [];
    f.boss = null; // the sim tolerates no boss; validation is the editor's job
    const party = generateParty(5, 5);
    const r = runSim({ floor: f, party, seed: 5 });
    const s = scoreRun(r, {});
    expect(r.outcomes.every((o) => o.result !== 'died')).toBe(true);
    expect(s.items.some((i) => i.key === 'noDeaths')).toBe(true);
  });

  it('plays a full five-episode season', () => {
    const season = newSeason(123);
    while (!isSeasonOver(season)) playEpisode(season);
    expect(season.history).toHaveLength(5);
    expect(Number.isFinite(season.ratingsTotal)).toBe(true);
  });
});

describe('character abilities', () => {
  const runMany = (n: number, episode: number) => {
    const out = [];
    for (let seed = 1; seed <= n; seed++) {
      const party = generateParty(seed * 31, episode);
      out.push({ party, result: runSim({ floor: starterFloor(), party, seed, episode }) });
    }
    return out;
  };

  it('clamps stacked traits so nobody flees above half health', () => {
    for (const a of TRAITS) {
      for (const b of TRAITS) {
        if (a === b) continue;
        const w = combineWeights([a, b]);
        expect(0.3 * w.flee).toBeLessThanOrEqual(0.5);
        for (const v of Object.values(w)) expect(v).toBeLessThanOrEqual(3);
      }
    }
    const scaredy = combineWeights([TRAIT_BY_ID.cowardly, TRAIT_BY_ID.paranoid]);
    expect(scaredy.flee).toBeGreaterThan(1);
  });

  it('makes mobs and the boss stronger in later episodes', () => {
    const party = generateParty(9, 3);
    const hpOf = (episode: number) => {
      const r = runSim({ floor: starterFloor(), party, seed: 9, episode, maxTicks: 1 });
      return Object.fromEntries(r.events.filter((e) => e.type === 'spawn' && e.side === 'mob').map((e) => [e.type === 'spawn' ? e.id : '', e.type === 'spawn' ? e.maxHp : 0]));
    };
    const ep1 = hpOf(1);
    const ep4 = hpOf(4);
    expect(ep4.boss).toBeGreaterThan(ep1.boss);
    expect(ep4.m4).toBeGreaterThan(ep1.m4);
    expect(mobStats(MOB_BY_ID.grunt, 1)).toEqual({ hp: MOB_BY_ID.grunt.hp, atk: MOB_BY_ID.grunt.atk });
  });

  it('is still deterministic with episode scaling', () => {
    const party = generateParty(77, 4);
    const a = runSim({ floor: starterFloor(), party, seed: 3, episode: 4 });
    const b = runSim({ floor: starterFloor(), party, seed: 3, episode: 4 });
    expect(JSON.stringify(a.events)).toEqual(JSON.stringify(b.events));
  });

  it('produces frightened and stunned statuses', () => {
    const runs = runMany(60, 3);
    const statuses = runs.flatMap((r) => r.result.events.filter((e) => e.type === 'status'));
    expect(statuses.some((e) => e.type === 'status' && e.status === 'frightened' && e.on)).toBe(true);
    expect(statuses.some((e) => e.type === 'status' && e.status === 'stunned' && e.on)).toBe(true);
  });

  it('lets skeletons reassemble once and scouts disarm traps on purpose', () => {
    const runs = runMany(60, 1);
    const events = runs.flatMap((r) => r.result.events);
    expect(events.some((e) => e.type === 'trick' && e.trick === 'reassemble')).toBe(true);
    for (const { result } of runs) {
      const n = result.events.filter((e) => e.type === 'trick' && e.trick === 'collapse' && e.id === 'm4').length;
      expect(n).toBeLessThanOrEqual(1);
    }
    const scoutDisarms = runs.flatMap(({ party, result }) =>
      result.events.filter((e) => e.type === 'trapDisarmed' && party.find((p) => p.id === e.by)?.cls === 'scout'));
    expect(scoutDisarms.length).toBeGreaterThan(10);
  });
});
