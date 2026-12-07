// Rule numbers that don't belong to one content entry. All of these are guesses;
// tune them with `npm run balance`.

/** Trait weights combine additively (1 + sum of each trait's offset from 1), then clamp. */
export const TRAIT_CLAMP = {
  flee: [0.4, 1.65], // 0.3 * 1.65 = flee below ~50% HP at most
  search: [0, 3], // Reckless can still switch searching off entirely
  other: [0.3, 3],
} as const;

/** Adventurer growth per level above 1 (guess). */
export const ADV_GROWTH = {
  hpPerLevel: 0.1, // +10% max HP per level
  atkEvery: 2, // +1 atk every 2 levels
  defEvery: 2, // +1 def every 2 levels
  dmgEvery: 3, // +1 dmg every 3 levels
};

/** Mob and boss growth per episode after the first (guess). */
export const MOB_GROWTH = {
  hpPerEpisode: 0.15, // +15% max HP per episode
  atkPerEpisode: 1, // +1 atk per episode
};

/** Frightened: morale below `on` sets it, above `off` clears it (guess). */
export const FRIGHT = { on: 20, off: 35, atkPenalty: 2 };

/** Out of combat for this many ticks, morale drifts back toward `cap` by 1 per `every` ticks (guess). */
export const MORALE_RECOVERY = { calmTicks: 50, every: 30, cap: 60 };

/** Scouts: how far they go out of their way to disarm a known trap, and their odds (guess). */
export const SCOUT = { disarmRange: 4, disarmChance: 0.85, disarmScore: 30, disarmMorale: 5, ambushRange: 2, ambushDC: 10 };
