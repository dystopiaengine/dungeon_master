// Run one episode headless and print the event log as text.
// Usage: npm run sim -- [seed] [episode]
import { starterFloor } from '../src/sim/floor';
import { generateParty } from '../src/sim/party';
import { runSim } from '../src/sim/sim';
import { scoreRun } from '../src/sim/scoring';
import { describeEvent } from '../src/sim/narrate';

const seed = Number(process.argv[2] ?? 1);
const episode = Number(process.argv[3] ?? 1);
const floor = starterFloor();
const party = generateParty(seed, episode);
const result = runSim({ floor, party, seed });
const names: Record<string, string> = {};
for (const e of result.events) if (e.type === 'spawn') names[e.id] = e.name;

console.log(`Seed ${seed}, episode ${episode}. Party:`);
for (const p of party) console.log(`  ${p.name} (${p.cls} L${p.level}; ${p.traits.join(', ')})`);
for (const e of result.events) {
  const line = describeEvent(e, names);
  if (line) console.log(`[${(e.t / 10).toFixed(1).padStart(6)}s] ${line}`);
}
const ratings = scoreRun(result, Object.fromEntries(party.map((p) => [p.id, p.name])));
console.log('\nOutcomes:');
for (const o of result.outcomes) console.log(`  ${o.name}: ${o.result}${o.cause ? ` (${o.cause})` : ''} at ${(o.tick / 10).toFixed(1)}s`);
console.log('\nRatings:');
for (const i of ratings.items) console.log(`  ${i.points > 0 ? '+' : ''}${i.points}  ${i.label}`);
console.log(`  = ${ratings.total}`);
