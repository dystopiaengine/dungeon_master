// The season: 5 episodes on one floor, with budget, Essence, unlocks, sponsor objectives
// and returning survivors. Pure data and functions so the UI and the balance harness share it.
import { BOSS, LOOT, MOBS, TRAPS } from './content';
import { cloneFloor, floorCost, starterFloor, upkeepCost, type FloorLayout } from './floor';
import { generateParty, promoteSurvivor, type AdventurerSpec } from './party';
import { hashSeed, Rng } from './rng';
import { essenceFor, scoreRun, type EssenceBreakdown, type Ratings } from './scoring';
import { runSim, type SimResult } from './sim';

export const EPISODES = 5;
/** Total ratings needed over the season to renew the contract (guess). */
export const CONTRACT_TARGET = 50;

export function budgetFor(episode: number): number {
  return 140 + 20 * (episode - 1);
}

export interface SponsorObjective {
  id: string;
  text: string;
  check: (r: SimResult, ratings: Ratings) => boolean;
}

export const SPONSORS: SponsorObjective[] = [
  { id: 'betrayal', text: 'GrudgeCo wants at least one betrayal.', check: (_r, rt) => rt.items.some((i) => i.key === 'betrayal') },
  { id: 'trapKill', text: 'Spike & Sons want a death by trap or explosion.', check: (r) => r.outcomes.some((o) => o.result === 'died' && !o.killerType && o.cause !== 'poison' && o.cause !== 'burning') },
  { id: 'survivor', text: 'Hope Daily wants at least one adventurer to escape through the exit.', check: (r) => r.outcomes.some((o) => o.result === 'escaped') },
  { id: 'bossKill', text: 'Crown Insurance wants the boss to die on camera.', check: (r) => r.bossKilled },
  { id: 'closeCall', text: 'Nailbiter Network wants a survivor under 10% health.', check: (_r, rt) => rt.items.some((i) => i.key === 'closeCall') },
  { id: 'twoDeaths', text: 'The Syndicate wants at least two deaths.', check: (r) => r.outcomes.filter((o) => o.result === 'died').length >= 2 },
];

export interface EpisodeReport {
  episode: number;
  seed: number;
  party: AdventurerSpec[];
  floor: FloorLayout;
  result: SimResult;
  ratings: Ratings;
  sponsor: SponsorObjective;
  sponsorMet: boolean;
  essence: EssenceBreakdown;
  upkeep: number;
}

export interface Season {
  seed: number;
  episode: number; // 1-based, the episode being built next
  floor: FloorLayout;
  roster: AdventurerSpec[]; // survivors waiting to come back
  essence: number;
  ratingsTotal: number;
  unlocked: string[];
  history: EpisodeReport[];
  party: AdventurerSpec[]; // incoming party for the current episode
  sponsorId: string;
}

export function startingUnlocks(): string[] {
  return [...MOBS, ...TRAPS, ...LOOT].filter((d) => d.unlockCost === 0).map((d) => d.id).concat(BOSS.id);
}

export function newSeason(seed: number): Season {
  const s: Season = {
    seed, episode: 1, floor: starterFloor(), roster: [], essence: 0, ratingsTotal: 0,
    unlocked: startingUnlocks(), history: [], party: [], sponsorId: '',
  };
  prepareEpisode(s);
  return s;
}

export function prepareEpisode(s: Season): void {
  s.party = generateParty(hashSeed(s.seed, 'party', s.episode), s.episode, s.roster);
  const rng = new Rng(hashSeed(s.seed, 'sponsor', s.episode));
  s.sponsorId = rng.pick(SPONSORS).id;
}

export function sponsorOf(s: Season): SponsorObjective {
  return SPONSORS.find((o) => o.id === s.sponsorId) ?? SPONSORS[0];
}

/** Run the current episode and fold its results into the season. */
export function playEpisode(s: Season): EpisodeReport {
  const seed = hashSeed(s.seed, 'run', s.episode);
  const floor = cloneFloor(s.floor);
  const result = runSim({ floor, party: s.party, seed, episode: s.episode });
  const names: Record<string, string> = {};
  for (const e of result.events) if (e.type === 'spawn') names[e.id] = e.name;
  const ratings = scoreRun(result, names);
  const sponsor = sponsorOf(s);
  const sponsorMet = sponsor.check(result, ratings);
  if (sponsorMet) ratings.items.push({ t: result.ticks, key: 'sponsor', label: 'Sponsor objective met', points: 5 });
  ratings.total = ratings.items.reduce((sum, i) => sum + i.points, 0);
  const levels = Object.fromEntries(s.party.map((p) => [p.id, p.level]));
  const essence = essenceFor(result, floor, levels, sponsorMet);
  const upkeep = upkeepCost(floor);
  const report: EpisodeReport = { episode: s.episode, seed, party: s.party, floor, result, ratings, sponsor, sponsorMet, essence, upkeep };

  // Survivors come back stronger, and remember what killed their friends.
  const killers = result.outcomes.filter((o) => o.result === 'died' && o.killerType).map((o) => o.killerType!);
  const rng = new Rng(hashSeed(s.seed, 'roster', s.episode));
  const survivors = result.outcomes
    .filter((o) => o.result !== 'died')
    .map((o) => {
      const spec = s.party.find((p) => p.id === o.id)!;
      const keptGear = o.items.filter((i) => LOOT.find((l) => l.id === i)?.kind === 'artifact');
      return promoteSurvivor(spec, rng, killers, keptGear, o.kills);
    });
  s.roster = [...survivors, ...s.roster.filter((r) => !s.party.some((p) => p.id === r.id))];
  s.essence = Math.max(0, s.essence + essence.total - upkeep);
  s.ratingsTotal += ratings.total;
  s.history.push(report);
  s.episode++;
  if (s.episode <= EPISODES) prepareEpisode(s);
  return report;
}

export function isSeasonOver(s: Season): boolean {
  return s.episode > EPISODES;
}

export function unlock(s: Season, id: string): boolean {
  const def = [...MOBS, ...TRAPS, ...LOOT].find((d) => d.id === id);
  if (!def || s.unlocked.includes(id) || s.essence < def.unlockCost) return false;
  s.essence -= def.unlockCost;
  s.unlocked.push(id);
  return true;
}

export function costSummary(s: Season) {
  return { ...floorCost(s.floor), budget: budgetFor(s.episode) };
}
