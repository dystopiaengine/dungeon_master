# Dungeon Master (prototype)

You design a deadly, televised dungeon floor, then watch AI adventurers try to survive it while
a bored cosmic audience votes with its attention. Inspired by the spirit of Dungeon Crawler Carl;
all names, characters and lore here are original.

This is the first playable prototype of the [design plan](https://claude.ai/artifact/6vrxfB3MAjyEuzdYVnQuDG).

## Run it

```bash
npm install
npm run dev        # open the printed localhost URL
```

Other commands:

```bash
npm test           # vitest: determinism, validation, scoring, a full season
npm run typecheck
npm run build      # static build in dist/
npm run sim -- 7 2         # print one episode's log (seed 7, episode 2)
npm run balance -- 500 3   # 500 runs of episode 3: death rates, causes, ratings
```

## How to play

A guided tutorial starts on your first visit and walks through one full episode. Replay it any time
from the **Tutorial** button in the top bar.

1. **Brief.** Read tonight's party (class, level, traits) and the sponsor objective.
2. **Build.** Episode 1 starts with a starter floor. Drag to dig rooms, click to place mobs, traps,
   loot and the boss; right-click removes. Stay within the Build Point budget. *Estimate threat*
   runs 12 test episodes against the party. The floor must connect entrance, boss and exit.
3. **Watch.** The party runs the floor. Play at 1x to 8x, scrub the timeline, read the broadcast log.
4. **Recap.** Ratings (the score) come from drama, not kills; Essence pays for unlocks.
5. **Between episodes.** Unlock new mobs, traps and artifacts. Survivors come back a level higher,
   with a nickname, their loot, and a fear of whatever killed their friends.

Five episodes make a season. Hit the ratings target to renew the contract.

## Layout

```
src/content/*.json   all mobs, boss, traps, loot/artifacts, classes, traits, room mods (balance here)
src/sim/             headless, deterministic, seeded simulation (runs in Node and the browser)
  sim.ts             tick loop (10 ticks/s), utility-AI adventurers, mob behaviors, combat, traps
  floor.ts           floor layout, cost, validation, starter floor
  party.ts           party generation and returning survivors
  scoring.ts         ratings and Essence from the event log (separate from the sim)
  campaign.ts        the 5-episode season: budget, sponsors, unlocks, roster
  narrate.ts         event log -> announcer lines
src/game/            browser front end (Phaser 4 for the map, plain HTML panels)
  replay.ts          rebuilds view state at any tick from the event log (live view = replay)
  MapScene.ts        draws the grid, builder overlay and replay with placeholder art
  main.ts            UI wiring: tools, playback, recap, unlock shop
tools/               CLI log viewer and balance harness
```

## What's in the prototype

- 32x32 grid, free-form room digging, 2 room modifiers (dark, flooded)
- 6 mobs (guard / patrol / ambush), a 2-phase boss that summons and slams
- 5 traps (spikes, darts, pit, gas, alarm) with detection, disarming and synergies:
  alarm pulls nearby mobs; fire (imp or arcanist firebolt) ignites gas clouds
- 10 loot items: 3 chest tiers incl. loot box, 7 artifacts, 2 cursed
- 4 classes, 6 personality traits, utility-AI decisions, party plan (explore / boss / exit / retreat),
  betrayals (abandoning allies for loot or fleeing), barks, shared fog-of-war knowledge
- Ratings events from the plan, audience meter, sponsor objectives, Essence, upkeep, unlocks,
  returning survivors, 5-episode season

## Not in yet (or simplified)

- Doors (locked, secret, one-way) and fixed room shapes: rooms are dug freely instead
- Only 2 of the 4 room modifiers (no cursed or safe rooms)
- Producer interventions, multiple floors, meta-progression, sound, save slots (no saving at all yet)
- Combat has no line-of-sight blocking by bodies, no positional tactics beyond range
- Art is placeholder shapes and letters

All numbers (costs, HP, rating weights, budget, contract target) are guesses. Tune them in
`src/content/*.json`, `src/sim/scoring.ts` and `src/sim/campaign.ts`, using `npm run balance`.
