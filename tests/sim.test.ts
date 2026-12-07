import { describe, expect, it } from 'vitest';
import { isSeasonOver, newSeason, playEpisode } from '../src/sim/campaign';
import { emptyFloor, FLOOR, floorCost, idx, starterFloor, validateFloor } from '../src/sim/floor';
import { generateParty } from '../src/sim/party';
import { scoreRun } from '../src/sim/scoring';
import { runSim } from '../src/sim/sim';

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
