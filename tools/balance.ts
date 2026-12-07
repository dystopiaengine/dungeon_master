// Balance harness: run N episodes on a floor and report outcome statistics.
// Usage: npm run balance -- [runs] [episode]
import { starterFloor } from '../src/sim/floor';
import { generateParty } from '../src/sim/party';
import { runSim } from '../src/sim/sim';
import { scoreRun } from '../src/sim/scoring';

const runs = Number(process.argv[2] ?? 200);
const episode = Number(process.argv[3] ?? 1);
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
  const result = runSim({ floor, party, seed });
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
}
const pct = (n: number) => `${((100 * n) / adventurers).toFixed(1)}%`;
console.log(`${runs} runs of episode ${episode} on the starter floor (${Date.now() - started} ms)`);
console.log(`  died ${pct(tally.died)}, escaped ${pct(tally.escaped)}, retreated ${pct(tally.retreated)}, timeout ${pct(tally.timeout)}`);
console.log(`  boss killed in ${((100 * bossKills) / runs).toFixed(1)}% of runs`);
console.log(`  avg ratings ${(ratings / runs).toFixed(1)}, avg length ${(ticks / runs / 10).toFixed(0)}s`);
console.log('  death causes:', [...causes.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', '));
console.log('  rating events:', [...keys.entries()].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(', '));
