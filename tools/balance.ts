// Balance harness: run N episodes on a floor and report outcome statistics.
// Usage: npm run balance -- [runs] [episode]
//        npm run balance -- [seasons] season   (plays whole seasons with returning survivors)
import { isSeasonOver, newSeason, playEpisode } from '../src/sim/campaign';
import { starterFloor } from '../src/sim/floor';
import { generateParty, type AdventurerSpec } from '../src/sim/party';
import { runSim, type SimResult } from '../src/sim/sim';
import { scoreRun } from '../src/sim/scoring';

const runs = Number(process.argv[2] ?? 200);
const mode = process.argv[3] ?? '1';

interface ClassStat { n: number; died: number; uses: number; disarms: number; spots: number; status: number }
const classStats = new Map<string, ClassStat>();
const mobKills = new Map<string, number>();
const statusCounts = new Map<string, number>();

function tallyClasses(party: AdventurerSpec[], result: SimResult): void {
  const clsOf = new Map(party.map((p) => [p.id, p.cls]));
  const stat = (id: string) => {
    const cls = clsOf.get(id);
    if (!cls) return undefined;
    if (!classStats.has(cls)) classStats.set(cls, { n: 0, died: 0, uses: 0, disarms: 0, spots: 0, status: 0 });
    return classStats.get(cls)!;
  };
  for (const p of party) stat(p.id)!.n++;
  for (const o of result.outcomes) if (o.result === 'died') stat(o.id)!.died++;
  for (const e of result.events) {
    if (e.type === 'taunt' || e.type === 'heal' || (e.type === 'attack' && e.spell === 'firebolt')) {
      const s = stat(e.id);
      if (s) s.uses++;
    }
    if (e.type === 'trapDisarmed') { const s = stat(e.by); if (s) { s.disarms++; if (clsOf.get(e.by) === 'scout') s.uses++; } }
    if (e.type === 'trapSpotted') { const s = stat(e.by); if (s) s.spots++; }
    if (e.type === 'status' && e.on) {
      statusCounts.set(e.status, (statusCounts.get(e.status) ?? 0) + 1);
      const s = stat(e.id);
      if (s) s.status++;
    }
  }
  for (const o of result.outcomes) if (o.result === 'died') {
    const k = o.killerType ?? 'other';
    mobKills.set(k, (mobKills.get(k) ?? 0) + 1);
  }
}

function printClasses(): void {
  console.log('  per class (deaths, ability uses per run, trap spots per run, statuses per run):');
  for (const [cls, s] of [...classStats.entries()].sort()) {
    console.log(`    ${cls.padEnd(9)} n=${s.n} died ${((100 * s.died) / s.n).toFixed(0)}%  uses ${(s.uses / s.n).toFixed(2)}  spots ${(s.spots / s.n).toFixed(2)}  status ${(s.status / s.n).toFixed(2)}`);
  }
  const total = [...mobKills.values()].reduce((a, b) => a + b, 0) || 1;
  console.log('  killer share:', [...mobKills.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${((100 * n) / total).toFixed(0)}%`).join(', '));
  if (statusCounts.size) console.log('  statuses:', [...statusCounts.entries()].map(([k, n]) => `${k} ${n}`).join(', '));
}

if (mode === 'season') {
  const perEp = Array.from({ length: 5 }, () => ({ n: 0, died: 0, lvl: 0 }));
  for (let seed = 1; seed <= runs; seed++) {
    const s = newSeason(seed * 104729);
    while (!isSeasonOver(s)) {
      const r = playEpisode(s);
      const row = perEp[r.episode - 1];
      row.n += r.party.length;
      row.died += r.result.outcomes.filter((o) => o.result === 'died').length;
      row.lvl += r.party.reduce((a, p) => a + p.level, 0);
      tallyClasses(r.party, r.result);
    }
  }
  console.log(`${runs} seasons on the starter floor (returning survivors)`);
  perEp.forEach((row, i) => console.log(`  ep${i + 1}: died ${((100 * row.died) / row.n).toFixed(1)}%  avg level ${(row.lvl / row.n).toFixed(2)}`));
  printClasses();
} else {
  const episode = Number(mode);
  const floor = starterFloor();
  const tally = { died: 0, escaped: 0, retreated: 0, timeout: 0 };
  const causes = new Map<string, number>();
  const keys = new Map<string, number>();
  let ratings = 0;
  let ticks = 0;
  let bossKills = 0;
  let adventurers = 0;
  const started = Date.now();
  for (let seed = 1; seed <= runs; seed++) {
    const party = generateParty(seed * 7919, episode);
    const result = runSim({ floor, party, seed, episode });
    const names: Record<string, string> = {};
    for (const e of result.events) if (e.type === 'spawn') names[e.id] = e.name;
    const r = scoreRun(result, Object.fromEntries(party.map((p) => [p.id, p.name])));
    ratings += r.total;
    ticks += result.ticks;
    if (result.bossKilled) bossKills++;
    adventurers += party.length;
    for (const o of result.outcomes) {
      tally[o.result]++;
      if (o.result === 'died') {
        const c = names[o.cause ?? ''] ?? o.cause ?? '?';
        causes.set(c, (causes.get(c) ?? 0) + 1);
      }
    }
    for (const i of r.items) keys.set(i.key, (keys.get(i.key) ?? 0) + 1);
    tallyClasses(party, result);
  }
  const pct = (n: number) => `${((100 * n) / adventurers).toFixed(1)}%`;
  console.log(`${runs} runs of episode ${episode} on the starter floor (${Date.now() - started} ms)`);
  console.log(`  died ${pct(tally.died)}, escaped ${pct(tally.escaped)}, retreated ${pct(tally.retreated)}, timeout ${pct(tally.timeout)}`);
  console.log(`  boss killed in ${((100 * bossKills) / runs).toFixed(1)}% of runs`);
  console.log(`  avg ratings ${(ratings / runs).toFixed(1)}, avg length ${(ticks / runs / 10).toFixed(0)}s`);
  console.log('  death causes:', [...causes.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', '));
  console.log('  rating events:', [...keys.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', '));
  printClasses();
}
