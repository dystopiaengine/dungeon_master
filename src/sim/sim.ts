// The headless, deterministic, tick-based simulation.
// Input: a floor layout, a party and a seed. Output: an event log.
// 10 ticks = 1 second of game time. Nothing here touches the DOM, so it runs in Node too.
import {
  BOSS, CLASS_BY_ID, LOOT_BY_ID, LOOTBOX_POOL, MOB_BY_ID, TRAIT_BY_ID, TRAP_BY_ID,
  type BossDef, type ClassDef, type ItemMods, type MobDef, type TraitDef, type TrapDef, type Behavior,
} from './content';
import { ADV_GROWTH, FRIGHT, MOB_GROWTH, MORALE_RECOVERY, SCOUT, TRAIT_CLAMP } from './tuning';
import { FLOOR, idx, type FloorLayout, type Vec } from './floor';
import { dijkstra, lineOfSight, pathTo } from './pathing';
import { displayName, type AdventurerSpec } from './party';
import { Rng } from './rng';

export const TICKS_PER_SECOND = 10;
export const DEFAULT_MAX_TICKS = 3000; // 5 minutes of game time

export type PartyPlan = 'explore' | 'boss' | 'exit' | 'retreat';
export type LeaveHow = 'escaped' | 'retreated' | 'timeout';

export type SimEvent =
  | { t: number; type: 'spawn'; id: string; side: 'adv' | 'mob'; def: string; name: string; x: number; y: number; hp: number; maxHp: number; hidden?: boolean; boss?: boolean }
  | { t: number; type: 'move'; id: string; x: number; y: number; dur: number }
  | { t: number; type: 'attack'; id: string; target: string; hit: boolean; crit?: boolean; ranged: boolean; spell?: string }
  | { t: number; type: 'hp'; id: string; hp: number; delta: number; source: string }
  | { t: number; type: 'death'; id: string; cause: string; killer?: string }
  | { t: number; type: 'trap'; trap: string; trapType: string; by: string; x: number; y: number }
  | { t: number; type: 'trapSpotted'; trap: string; by: string }
  | { t: number; type: 'trapDisarmed'; trap: string; by: string }
  | { t: number; type: 'trapRearmed'; trap: string }
  | { t: number; type: 'gas'; x: number; y: number; radius: number; until: number }
  | { t: number; type: 'explosion'; x: number; y: number; by: string; radius: number }
  | { t: number; type: 'alert'; id: string; x: number; y: number }
  | { t: number; type: 'reveal'; id: string; by?: string }
  | { t: number; type: 'loot'; id: string; loot: string; item: string }
  | { t: number; type: 'leave'; id: string; how: LeaveHow }
  | { t: number; type: 'say'; id: string; text: string }
  | { t: number; type: 'abandon'; id: string; reason: 'loot' | 'flee'; allies: string[] }
  | { t: number; type: 'plan'; plan: PartyPlan; reason: string }
  | { t: number; type: 'phase'; id: string; phase: number }
  | { t: number; type: 'heal'; id: string; target: string; amount: number }
  | { t: number; type: 'search'; id: string }
  | { t: number; type: 'taunt'; id: string }
  | { t: number; type: 'status'; id: string; status: StatusKind; on: boolean }
  | { t: number; type: 'trick'; id: string; trick: 'kite' | 'heavyBlow' | 'collapse' | 'reassemble' | 'swarm'; target?: string }
  | { t: number; type: 'end'; reason: string };

export type StatusKind = 'stunned' | 'frightened' | 'collapsed';

export interface Outcome {
  id: string;
  name: string;
  cls: string;
  result: 'died' | 'escaped' | 'retreated' | 'timeout';
  cause?: string;
  killerType?: string;
  tick: number;
  items: string[];
  minHpPct: number;
  kills: number;
}

export interface SimResult {
  seed: number;
  ticks: number;
  events: SimEvent[];
  outcomes: Outcome[];
  bossKilled: boolean;
  lootLeft: string[]; // floor loot placement ids nobody took
}

export interface SimInput {
  floor: FloorLayout;
  party: AdventurerSpec[];
  seed: number;
  maxTicks?: number;
  /** 1-based episode. Mobs and the boss grow stronger each episode after the first. */
  episode?: number;
}

// ---------------------------------------------------------------------------
// Runtime state

interface Entity {
  id: string;
  side: 'adv' | 'mob';
  name: string;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  atk: number;
  defense: number;
  dmg: [number, number];
  dmgBonus: number;
  armor: number;
  range: number;
  attackCd: number;
  moveCd: number;
  vision: number;
  cooldown: number;
  alive: boolean;
  poison: number;
  burning: number;
  stun: number;
  stunned: boolean; // a 'stunned' status event is open
  lastHitBy: string | null;
  lastMoveTick: number;
}

export interface Weights { loot: number; flee: number; boss: number; search: number; regroup: number; detect: number }

interface Adv extends Entity {
  side: 'adv';
  spec: AdventurerSpec;
  cls: ClassDef;
  traits: TraitDef[];
  w: Weights;
  mana: number;
  maxMana: number;
  morale: number;
  perception: number;
  inside: boolean;
  abilityCd: number;
  items: string[];
  minHpPct: number;
  restTicks: number;
  stepsSinceSearch: number;
  lastAbandonTick: number;
  lastCombatTick: number;
  drain: number;
  speed: number;
  kills: number;
  fearsSeen: Set<string>;
  lowBarked: boolean;
  frightened: boolean;
}

interface Mob extends Entity {
  side: 'mob';
  def: MobDef;
  homeX: number;
  homeY: number;
  behavior: Behavior;
  hidden: boolean;
  alerted: boolean;
  investigate: Vec | null;
  patrolTarget: number | null;
  lastSeenTick: number;
  isBoss: boolean;
  phase: number;
  slamCd: number;
  trickCd: number;
  collapsed: boolean;
  reassembled: boolean;
  swarmAnnounced: boolean;
}

interface TrapState { id: string; def: TrapDef; x: number; y: number; armed: boolean; rearmAt: number; known: boolean; disarmed: boolean }
interface LootState { id: string; type: string; x: number; y: number; taken: boolean; known: boolean }
interface GasCloud { x: number; y: number; radius: number; until: number }

const BARKS: Record<string, string[]> = {
  spotTrap: ['Trap. Step where I step.', 'Pressure plate. Nobody touch anything.', 'Oh, that is definitely a trap.'],
  seeBoss: ['Is that... the boss?', 'Big one. Big, big one.', 'That thing has a crown. Bad sign.'],
  lowHp: ['I need a minute!', 'This is fine. This is fine.', 'Somebody patch me up!'],
  loot: ['Mine!', 'Shiny!', 'Finders keepers.'],
  allyDied: ['No!', 'They were two days from retirement!', 'We go on. For them.'],
  flee: ['Nope. I am out.', 'Tactical retreat!', 'Tell my fans I said goodbye!'],
  abandonLoot: ['Cover me, I see treasure!', 'Be right back!', 'You guys got this, right?'],
  fear: ['Not one of those again...', 'That is what got them last time.'],
  hurtByTrap: ['Ow! Who builds this stuff?!', 'My foot!', 'Rude!'],
  victory: ['Down goes the Monarch!', 'Ratings THAT, you cosmic vultures!'],
  frightened: ['I want my mom.', 'Why did I sign the waiver?!', 'Nope nope nope nope.'],
  disarm: ['Clipped the wire. You are welcome.', 'Spring removed. Nobody clap.', 'One less way to die.'],
  ambush: ['Eyes up! Something on the ceiling!', 'I see you up there.'],
};

export function runSim(input: SimInput): SimResult {
  return new Simulation(input).run();
}

class Simulation {
  private readonly f: FloorLayout;
  private readonly rng: Rng;
  private readonly maxTicks: number;
  private t = 0;
  private events: SimEvent[] = [];
  private advs: Adv[] = [];
  private mobs: Mob[] = [];
  private traps: TrapState[] = [];
  private loot: LootState[] = [];
  private gas: GasCloud[] = [];
  private known: Uint8Array; // party's shared fog-of-war knowledge
  private plan: PartyPlan = 'explore';
  private bossKilled = false;
  private bossSeen = false;
  private summonCount = 0;
  private lastProgress = 0;
  private outcomes: Outcome[] = [];
  private tauntTargets = new Map<string, { id: string; until: number }>();

  constructor(input: SimInput) {
    this.f = input.floor;
    this.rng = new Rng(input.seed);
    this.maxTicks = input.maxTicks ?? DEFAULT_MAX_TICKS;
    this.episode = Math.max(1, input.episode ?? 1);
    this.known = new Uint8Array(this.f.width * this.f.height);
    this.seed = input.seed;
    this.setup(input.party);
  }
  private readonly seed: number;
  private readonly episode: number;

  // ----- setup -------------------------------------------------------------

  private setup(party: AdventurerSpec[]): void {
    const f = this.f;
    if (!f.entrance) throw new Error('floor has no entrance');
    for (const p of f.traps) {
      const def = TRAP_BY_ID[p.type];
      if (def) this.traps.push({ id: p.id, def, x: p.x, y: p.y, armed: true, rearmAt: 0, known: false, disarmed: false });
    }
    for (const p of f.loot) this.loot.push({ id: p.id, type: p.type, x: p.x, y: p.y, taken: false, known: false });
    for (const p of f.mobs) {
      const def = MOB_BY_ID[p.type];
      if (def) this.addMob(p.id, def, p.x, p.y, p.behavior, false);
    }
    if (f.boss) this.addMob('boss', BOSS, f.boss.x, f.boss.y, 'guard', true);

    // Adventurers enter in a short line on and around the entrance.
    const spots = this.spawnSpots(f.entrance, party.length);
    party.forEach((spec, i) => {
      const a = this.makeAdv(spec, spots[i]);
      this.advs.push(a);
      this.emit({ type: 'spawn', id: a.id, side: 'adv', def: a.cls.id, name: a.name, x: a.x, y: a.y, hp: a.hp, maxHp: a.maxHp });
    });
    for (const a of this.advs) this.see(a);
    this.emit({ type: 'plan', plan: 'explore', reason: 'The party enters the floor.' });
  }

  private addMob(id: string, def: MobDef, x: number, y: number, behavior: Behavior, isBoss: boolean): Mob {
    const { hp, atk } = mobStats(def, this.episode);
    const m: Mob = {
      id, side: 'mob', name: def.name, x, y, hp, maxHp: hp, atk, defense: def.def,
      dmg: def.dmg, dmgBonus: 0, armor: def.armor, range: def.range, attackCd: def.attackCooldown,
      moveCd: def.moveCooldown, vision: def.vision, cooldown: this.rng.int(0, 5), alive: true,
      poison: 0, burning: 0, stun: 0, stunned: false, lastHitBy: null, lastMoveTick: -99,
      def, homeX: x, homeY: y, behavior, hidden: behavior === 'ambush', alerted: false, investigate: null,
      patrolTarget: null, lastSeenTick: -9999, isBoss, phase: 1, slamCd: 0,
      trickCd: 0, collapsed: false, reassembled: false, swarmAnnounced: false,
    };
    this.mobs.push(m);
    this.emit({ type: 'spawn', id, side: 'mob', def: def.id, name: def.name, x, y, hp: m.hp, maxHp: m.maxHp, hidden: m.hidden, boss: isBoss || undefined });
    return m;
  }

  private spawnSpots(start: Vec, n: number): Vec[] {
    const map = dijkstra(this.f.width, this.f.height, idx(this.f, start.x, start.y), (i) => (this.f.tiles[i] === FLOOR ? 1 : Infinity), 6);
    const order: number[] = [];
    map.dist.forEach((d, i) => { if (isFinite(d)) order.push(i); });
    order.sort((a, b) => map.dist[a] - map.dist[b] || a - b);
    const out: Vec[] = [];
    for (let k = 0; k < n; k++) {
      const i = order[Math.min(k, order.length - 1)];
      out.push({ x: i % this.f.width, y: Math.floor(i / this.f.width) });
    }
    return out;
  }

  private makeAdv(spec: AdventurerSpec, pos: Vec): Adv {
    const cls = CLASS_BY_ID[spec.cls];
    const traits = spec.traits.map((t) => TRAIT_BY_ID[t]).filter(Boolean);
    const lvl = spec.level;
    const gear = spec.gear.map((g) => LOOT_BY_ID[g]?.mods ?? {});
    const sum = (k: keyof ItemMods) => gear.reduce((s, m) => s + (m[k] ?? 0), 0);
    const up = lvl - 1;
    const maxHp = Math.round(cls.hp * (1 + ADV_GROWTH.hpPerLevel * up)) + sum('maxHp');
    const a: Adv = {
      id: spec.id, side: 'adv', name: displayName(spec), x: pos.x, y: pos.y, hp: maxHp, maxHp,
      atk: cls.atk + Math.floor(up / ADV_GROWTH.atkEvery) + sum('atk'), defense: cls.def + Math.floor(up / ADV_GROWTH.defEvery), dmg: cls.dmg,
      dmgBonus: Math.floor(up / ADV_GROWTH.dmgEvery) + sum('dmg'), armor: cls.armor + sum('armor'), range: cls.range,
      attackCd: cls.attackCooldown, moveCd: cls.moveCooldown, vision: cls.vision + sum('vision'),
      cooldown: 0, alive: true, poison: 0, burning: 0, stun: 0, stunned: false, lastHitBy: null, lastMoveTick: -99,
      spec, cls, traits, w: combineWeights(traits), mana: cls.mana, maxMana: cls.mana,
      morale: clamp(70 + sum('morale'), 0, 100), perception: cls.perception + sum('perception'), inside: true,
      abilityCd: 0, items: [], minHpPct: 1, restTicks: 0, stepsSinceSearch: 0, lastAbandonTick: -9999,
      lastCombatTick: -9999, drain: sum('drain'), speed: sum('speed'), kills: 0, fearsSeen: new Set(), lowBarked: false,
      frightened: false,
    };
    return a;
  }

  // ----- main loop ---------------------------------------------------------

  run(): SimResult {
    let endReason = '';
    while (this.t < this.maxTicks) {
      this.t++;
      this.tickEffects();
      if (this.t % 10 === 0) this.updatePlan();
      for (const a of this.advs) {
        if (!a.alive || !a.inside) continue;
        if (a.cooldown > 0) { a.cooldown--; continue; }
        if (a.stun > 0) continue;
        this.decideAdv(a);
      }
      for (const m of this.mobs) {
        if (!m.alive) continue;
        if (m.cooldown > 0) { m.cooldown--; continue; }
        if (m.stun > 0) continue;
        this.decideMob(m);
      }
      if (!this.advs.some((a) => a.alive && a.inside)) {
        endReason = this.advs.every((a) => !a.alive) ? 'wipe' : 'everyone left';
        break;
      }
    }
    if (!endReason) {
      endReason = 'timeout';
      for (const a of this.advs) {
        if (a.alive && a.inside) this.leave(a, 'timeout');
      }
    }
    this.emit({ type: 'end', reason: endReason });
    return {
      seed: this.seed,
      ticks: this.t,
      events: this.events,
      outcomes: this.outcomes,
      bossKilled: this.bossKilled,
      lootLeft: this.loot.filter((l) => !l.taken).map((l) => l.id),
    };
  }

  private emit(e: DistributiveOmit<SimEvent, 't'>): void {
    this.events.push({ t: this.t, ...e } as SimEvent);
  }

  private say(a: Entity, key: string): void {
    const lines = BARKS[key];
    if (lines) this.emit({ type: 'say', id: a.id, text: this.rng.pick(lines) });
  }

  // ----- effects over time -------------------------------------------------

  private tickEffects(): void {
    const t = this.t;
    for (const trap of this.traps) {
      if (!trap.armed && !trap.disarmed && trap.rearmAt > 0 && t >= trap.rearmAt) {
        trap.armed = true;
        this.emit({ type: 'trapRearmed', trap: trap.id });
      }
    }
    this.gas = this.gas.filter((g) => g.until > t);
    const living = [...this.advs.filter((a) => a.alive && a.inside), ...this.mobs.filter((m) => m.alive)];
    for (const e of living) {
      if (e.stun > 0) e.stun--;
      if (e.stun === 0 && e.stunned) {
        e.stunned = false;
        this.emit({ type: 'status', id: e.id, status: 'stunned', on: false });
      }
      if (e.side === 'mob' && (e as Mob).collapsed && e.stun === 0) this.reassemble(e as Mob);
      if (t % 10 !== 0) continue;
      if (e.poison > 0) { e.poison = Math.max(0, e.poison - 10); this.damage(e, 1, 'poison', e.lastHitBy); }
      if (e.alive && e.burning > 0) { e.burning = Math.max(0, e.burning - 10); this.damage(e, 2, 'burning', e.lastHitBy); }
      if (e.alive && e.side === 'adv' && this.inGas(e.x, e.y)) this.damage(e, 2, 'gas', null);
      if (e.alive && e.side === 'adv') {
        const a = e as Adv;
        if (a.drain && t % 30 === 0) this.damage(a, a.drain, 'Ring of Regret', null);
        if (a.maxMana && t % 20 === 0) a.mana = Math.min(a.maxMana, a.mana + 1);
        if (a.abilityCd > 0) a.abilityCd = Math.max(0, a.abilityCd - 10);
        const r = MORALE_RECOVERY;
        if (t - a.lastCombatTick > r.calmTicks && t % r.every === 0 && a.morale < r.cap) a.morale++;
        this.updateFright(a);
      }
      if (e.side === 'mob') {
        const m = e as Mob;
        if (m.slamCd > 0) m.slamCd = Math.max(0, m.slamCd - 10);
        if (m.trickCd > 0) m.trickCd = Math.max(0, m.trickCd - 10);
      }
    }
  }

  private inGas(x: number, y: number): GasCloud | undefined {
    return this.gas.find((g) => Math.max(Math.abs(g.x - x), Math.abs(g.y - y)) <= g.radius);
  }

  private setStun(e: Entity, ticks: number): void {
    e.stun = Math.max(e.stun, ticks);
    if (!e.stunned) {
      e.stunned = true;
      this.emit({ type: 'status', id: e.id, status: 'stunned', on: true });
    }
  }

  /** Frightened when morale drops low; it clears once morale recovers. */
  private updateFright(a: Adv): void {
    if (!a.frightened && a.morale < FRIGHT.on) {
      a.frightened = true;
      this.emit({ type: 'status', id: a.id, status: 'frightened', on: true });
      this.say(a, 'frightened');
    } else if (a.frightened && a.morale > FRIGHT.off) {
      a.frightened = false;
      this.emit({ type: 'status', id: a.id, status: 'frightened', on: false });
    }
  }

  /** A collapsed skeleton pulls itself back together. */
  private reassemble(m: Mob): void {
    const tr = m.def.trick;
    m.collapsed = false;
    m.hp = Math.max(1, Math.round(m.maxHp * (tr?.kind === 'reassemble' ? tr.hpFraction : 0.4)));
    m.poison = 0;
    m.burning = 0;
    this.emit({ type: 'status', id: m.id, status: 'collapsed', on: false });
    this.emit({ type: 'trick', id: m.id, trick: 'reassemble' });
    this.emit({ type: 'hp', id: m.id, hp: m.hp, delta: m.hp, source: 'reassemble' });
    m.cooldown = m.attackCd;
  }

  // ----- party plan --------------------------------------------------------

  private updatePlan(): void {
    const inside = this.advs.filter((a) => a.alive && a.inside);
    if (!inside.length) return;
    const dead = this.advs.filter((a) => !a.alive).length;
    const avgHp = inside.reduce((s, a) => s + a.hp / a.maxHp, 0) / inside.length;
    const setPlan = (p: PartyPlan, reason: string) => {
      if (this.plan === p) return;
      this.plan = p;
      this.emit({ type: 'plan', plan: p, reason });
    };
    if (this.plan === 'retreat') return;
    // Anti-stall: a party that finds nothing new for 40s gives up.
    if (this.t - this.lastProgress > 400) return setPlan('retreat', 'The party is lost and bored. Back to the entrance.');
    if (this.bossKilled) return setPlan('exit', 'The boss is down. Head for the exit.');
    if (this.plan !== 'exit' && (avgHp < 0.35 || dead >= Math.ceil(this.advs.length / 2))) {
      return setPlan('retreat', dead ? 'Too many losses. Fall back to the entrance.' : 'Everyone is hurt. Fall back.');
    }
    if (this.plan === 'exit') return;
    const frontier = this.hasFrontier();
    if (this.bossSeen && avgHp > 0.55 && (this.plan === 'boss' || !frontier || this.t > 900)) {
      return setPlan('boss', 'Time to fight the boss.');
    }
    if (!frontier) {
      setPlan(this.bossSeen ? 'boss' : 'exit', 'Nothing left to explore.');
    }
  }

  private hasFrontier(): boolean {
    for (let i = 0; i < this.known.length; i++) if (this.isFrontier(i)) return true;
    return false;
  }

  private isFrontier(i: number): boolean {
    const f = this.f;
    if (!this.known[i] || f.tiles[i] !== FLOOR) return false;
    const x = i % f.width;
    const y = (i - x) / f.width;
    return (
      (x > 0 && !this.known[i - 1]) || (x < f.width - 1 && !this.known[i + 1]) ||
      (y > 0 && !this.known[i - f.width]) || (y < f.height - 1 && !this.known[i + f.width])
    );
  }

  // ----- perception --------------------------------------------------------

  private seeThrough = (i: number) => this.f.tiles[i] === FLOOR;

  private visionOf(a: Adv): number {
    return this.f.mods[idx(this.f, a.x, a.y)] === 1 ? 2 : a.vision;
  }

  private canSee(a: Entity, x: number, y: number, range: number): boolean {
    const dx = x - a.x;
    const dy = y - a.y;
    if (dx * dx + dy * dy > range * range + 1) return false;
    if (a.side === 'adv' && this.f.mods[idx(this.f, x, y)] === 1 && Math.max(Math.abs(dx), Math.abs(dy)) > 2) return false;
    return lineOfSight(this.f.width, a.x, a.y, x, y, this.seeThrough);
  }

  /** Reveal tiles, traps, loot and mobs around an adventurer. */
  private see(a: Adv): void {
    const f = this.f;
    const r = this.visionOf(a);
    for (let y = Math.max(0, a.y - r); y <= Math.min(f.height - 1, a.y + r); y++) {
      for (let x = Math.max(0, a.x - r); x <= Math.min(f.width - 1, a.x + r); x++) {
        const i = idx(f, x, y);
        if (this.known[i]) continue;
        if (this.canSee(a, x, y, r)) { this.known[i] = 1; this.lastProgress = this.t; }
      }
    }
    for (const l of this.loot) if (!l.known && this.known[idx(f, l.x, l.y)]) l.known = true;
    if (!this.bossSeen) {
      const boss = this.mobs.find((m) => m.isBoss && m.alive);
      if (boss && this.canSee(a, boss.x, boss.y, r)) {
        this.bossSeen = true;
        this.say(a, 'seeBoss');
      }
    }
    // Passive trap detection for nearby hidden traps.
    for (const trap of this.traps) {
      if (trap.known || !trap.armed) continue;
      const d = Math.max(Math.abs(trap.x - a.x), Math.abs(trap.y - a.y));
      if (d > 2 || !this.canSee(a, trap.x, trap.y, r)) continue;
      const p = detectChance(a.perception, trap.def.detectDC) * a.w.detect;
      if (this.rng.chance(p)) this.spotTrap(trap, a);
    }
    // Scouts can spot ambushers before they drop.
    if (a.cls.ability === 'disarm') {
      for (const m of this.mobs) {
        if (!m.alive || !m.hidden || chebyshev(m, a) > SCOUT.ambushRange || !this.canSee(a, m.x, m.y, r)) continue;
        if (!this.rng.chance(detectChance(a.perception, SCOUT.ambushDC) * a.w.detect)) continue;
        m.hidden = false;
        m.alerted = true;
        m.lastSeenTick = this.t;
        this.emit({ type: 'reveal', id: m.id, by: a.id });
        this.say(a, 'ambush');
      }
    }
  }

  /** Try to disarm a known trap. A fumble sets it off on the one trying. */
  private tryDisarm(a: Adv, trap: TrapState): void {
    const scout = a.cls.ability === 'disarm';
    a.cooldown = 12;
    if (this.rng.chance(scout ? SCOUT.disarmChance : 0.35)) {
      trap.armed = false;
      trap.disarmed = true;
      this.emit({ type: 'trapDisarmed', trap: trap.id, by: a.id });
      if (scout) {
        a.morale = clamp(a.morale + SCOUT.disarmMorale, 0, 100);
        if (this.rng.chance(0.5)) this.say(a, 'disarm');
      }
    } else {
      this.triggerTrap(trap, a);
    }
  }

  private spotTrap(trap: TrapState, a: Adv): void {
    trap.known = true;
    this.emit({ type: 'trapSpotted', trap: trap.id, by: a.id });
    if (this.rng.chance(0.5)) this.say(a, 'spotTrap');
  }

  private visibleHostiles(a: Adv): Mob[] {
    const r = this.visionOf(a);
    return this.mobs.filter((m) => m.alive && !m.hidden && !m.collapsed && this.canSee(a, m.x, m.y, r));
  }

  // ----- movement ----------------------------------------------------------

  private occupiedBy(x: number, y: number, except?: Entity): Entity | undefined {
    for (const a of this.advs) if (a !== except && a.alive && a.inside && a.x === x && a.y === y) return a;
    for (const m of this.mobs) if (m !== except && m.alive && m.x === x && m.y === y) return m;
    return undefined;
  }

  private advCostFn(a: Adv): (i: number) => number {
    const reckless = a.traits.some((t) => t.id === 'reckless');
    const occ = new Set<number>();
    for (const e of [...this.advs, ...this.mobs]) if (e !== a && e.alive && (e.side === 'mob' || (e as Adv).inside)) occ.add(idx(this.f, e.x, e.y));
    const trapTiles = new Set(this.traps.filter((t) => t.known && t.armed).map((t) => idx(this.f, t.x, t.y)));
    return (i) => {
      if (this.f.tiles[i] !== FLOOR || !this.known[i]) return Infinity;
      let c = this.f.mods[i] === 2 ? 2 : 1;
      if (occ.has(i)) c += 6;
      if (trapTiles.has(i)) c += reckless ? 2 : 25;
      if (this.inGas(i % this.f.width, Math.floor(i / this.f.width))) c += 8;
      return c;
    };
  }

  private mobCostFn(m: Mob): (i: number) => number {
    const occ = new Set<number>();
    for (const e of this.mobs) if (e !== m && e.alive) occ.add(idx(this.f, e.x, e.y));
    return (i) => (this.f.tiles[i] !== FLOOR ? Infinity : occ.has(i) ? 8 : 1);
  }

  /** Take one step along a path. Returns false if blocked. */
  private step(e: Entity, next: number): boolean {
    const x = next % this.f.width;
    const y = Math.floor(next / this.f.width);
    const blocker = this.occupiedBy(x, y, e);
    // Allies squeeze past each other, but only past someone standing still,
    // so a crowd at a corridor mouth can't shuffle in place forever.
    if (blocker && (blocker.side !== e.side || this.t - blocker.lastMoveTick < 8)) {
      e.cooldown = 2;
      return false;
    }
    if (blocker) {
      blocker.x = e.x;
      blocker.y = e.y;
      blocker.cooldown = Math.max(blocker.cooldown, blocker.moveCd);
      blocker.lastMoveTick = this.t;
      this.emit({ type: 'move', id: blocker.id, x: blocker.x, y: blocker.y, dur: blocker.moveCd });
    }
    const a = e.side === 'adv' ? (e as Adv) : null;
    // A known, armed trap on the next tile: the scout disarms it, others try to hop over.
    if (a) {
      const trap = this.traps.find((t) => t.x === x && t.y === y && t.armed && t.known);
      if (trap && !a.traits.some((t) => t.id === 'reckless')) {
        this.tryDisarm(a, trap);
        return true;
      }
    }
    const flooded = this.f.mods[next] === 2;
    const base = Math.max(2, e.moveCd - (a ? a.speed : 0));
    const dur = flooded ? base * 2 : base;
    e.x = x;
    e.y = y;
    e.lastMoveTick = this.t;
    e.cooldown = dur - 1;
    this.emit({ type: 'move', id: e.id, x, y, dur });
    if (a) this.onAdvEnter(a);
    return true;
  }

  private onAdvEnter(a: Adv): void {
    a.stepsSinceSearch++;
    const trap = this.traps.find((t) => t.x === a.x && t.y === a.y && t.armed);
    if (trap) {
      this.triggerTrap(trap, a);
      if (!a.alive) return;
    }
    const l = this.loot.find((l) => !l.taken && l.x === a.x && l.y === a.y);
    if (l) this.pickUp(a, l);
    this.see(a);
    // Ambushers spring when someone walks close.
    for (const m of this.mobs) {
      if (m.alive && m.hidden && Math.max(Math.abs(m.x - a.x), Math.abs(m.y - a.y)) <= 1) {
        m.hidden = false;
        m.alerted = true;
        m.lastSeenTick = this.t;
        this.emit({ type: 'reveal', id: m.id });
        this.attack(m, a, { bonusAtk: 4, dmgMult: 1.5 });
        m.cooldown = m.attackCd;
        if (!a.alive) return;
      }
    }
    const atExit = this.f.exit && a.x === this.f.exit.x && a.y === this.f.exit.y;
    const atEntrance = this.f.entrance && a.x === this.f.entrance.x && a.y === this.f.entrance.y;
    const fleeing = this.wantsToFlee(a) > 0;
    if (atExit && (this.plan === 'exit' || this.plan === 'retreat' || fleeing)) this.leave(a, 'escaped');
    else if (atEntrance && (this.plan === 'retreat' || fleeing)) this.leave(a, 'retreated');
  }

  private leave(a: Adv, how: LeaveHow): void {
    a.inside = false;
    this.emit({ type: 'leave', id: a.id, how });
    this.outcomes.push({
      id: a.id, name: a.name, cls: a.cls.id,
      result: how === 'escaped' ? 'escaped' : how === 'retreated' ? 'retreated' : 'timeout',
      tick: this.t, items: [...a.items], minHpPct: a.minHpPct, kills: a.kills,
    });
  }

  // ----- traps and loot ----------------------------------------------------

  private triggerTrap(trap: TrapState, a: Adv): void {
    const d = trap.def;
    trap.armed = false;
    trap.known = true;
    trap.rearmAt = this.t + d.rearmTicks;
    this.emit({ type: 'trap', trap: trap.id, trapType: d.id, by: a.id, x: trap.x, y: trap.y });
    a.morale = clamp(a.morale - 8, 0, 100);
    if (d.dmg[1] > 0) {
      let dmg = this.rng.int(d.dmg[0], d.dmg[1]);
      if (d.small && a.cls.ability === 'taunt') dmg = Math.ceil(dmg / 2); // bruisers shrug off small traps
      this.damage(a, dmg, d.name, `trap:${trap.id}`);
      if (a.alive && this.rng.chance(0.5)) this.say(a, 'hurtByTrap');
    }
    if (!a.alive) return;
    if (d.effect === 'poison') a.poison = Math.max(a.poison, 50);
    if (d.effect === 'stun') this.setStun(a, 30);
    if (d.effect === 'gas') {
      const until = this.t + (this.f.mods[idx(this.f, trap.x, trap.y)] === 2 ? 140 : 70);
      this.gas.push({ x: trap.x, y: trap.y, radius: d.radius, until });
      this.emit({ type: 'gas', x: trap.x, y: trap.y, radius: d.radius, until });
    }
    if (d.effect === 'alarm') {
      for (const m of this.mobs) {
        if (!m.alive || m.isBoss) continue;
        if (Math.abs(m.x - trap.x) + Math.abs(m.y - trap.y) <= d.radius) {
          m.investigate = { x: trap.x, y: trap.y };
          m.alerted = true;
          if (m.hidden) { m.hidden = false; this.emit({ type: 'reveal', id: m.id }); }
          this.emit({ type: 'alert', id: m.id, x: trap.x, y: trap.y });
        }
      }
    }
  }

  private pickUp(a: Adv, l: LootState): void {
    const def = LOOT_BY_ID[l.type];
    if (!def) return;
    l.taken = true;
    let item = def.id;
    if (def.random) item = this.rng.pick(LOOTBOX_POOL);
    const got = LOOT_BY_ID[item];
    a.items.push(item);
    this.applyMods(a, got.mods);
    if (got.grantsTrait && !a.traits.some((t) => t.id === got.grantsTrait)) {
      a.traits.push(TRAIT_BY_ID[got.grantsTrait]);
      a.w = combineWeights(a.traits);
    }
    a.morale = clamp(a.morale + 10, 0, 100);
    this.emit({ type: 'loot', id: a.id, loot: l.id, item });
    if (this.rng.chance(0.4)) this.say(a, 'loot');
  }

  private applyMods(a: Adv, m: ItemMods): void {
    a.atk += m.atk ?? 0;
    a.dmgBonus += m.dmg ?? 0;
    a.armor += m.armor ?? 0;
    if (m.maxHp) { a.maxHp += m.maxHp; a.hp += m.maxHp; this.emit({ type: 'hp', id: a.id, hp: a.hp, delta: m.maxHp, source: 'item' }); }
    a.speed += m.speed ?? 0;
    a.vision += m.vision ?? 0;
    a.perception += m.perception ?? 0;
    a.morale = clamp(a.morale + (m.morale ?? 0), 0, 100);
    a.drain += m.drain ?? 0;
  }

  // ----- combat ------------------------------------------------------------

  /** Returns whether the attack hit. */
  private attack(att: Entity, target: Entity, opts: { bonusAtk?: number; dmgMult?: number; spell?: string; dmg?: [number, number] } = {}): boolean {
    const ranged = chebyshev(att, target) > 1;
    const roll = this.rng.int(1, 20);
    let bonus = opts.bonusAtk ?? 0;
    if (att.side === 'adv' && (att as Adv).frightened) bonus -= FRIGHT.atkPenalty;
    if (att.side === 'mob') bonus += this.swarmBonus(att as Mob);
    const hit = roll === 20 || (roll !== 1 && roll + att.atk + bonus >= 10 + target.defense);
    const crit = roll === 20;
    this.lastProgress = this.t;
    this.emit({ type: 'attack', id: att.id, target: target.id, hit, crit: crit || undefined, ranged, spell: opts.spell });
    if (att.side === 'adv') (att as Adv).lastCombatTick = this.t;
    if (target.side === 'adv') (target as Adv).lastCombatTick = this.t;
    if (target.side === 'mob') {
      const m = target as Mob;
      m.alerted = true;
      m.lastSeenTick = this.t;
    }
    if (!hit) return false;
    const [lo, hi] = opts.dmg ?? att.dmg;
    let dmg = this.rng.int(lo, hi) + att.dmgBonus - target.armor;
    dmg = Math.max(1, Math.round(dmg * (opts.dmgMult ?? 1)));
    if (crit) dmg *= 2;
    const fire = opts.spell === 'firebolt' || (att.side === 'mob' && (att as Mob).def.tags.includes('fire'));
    // Fire into a gas cloud: boom. The signature synergy.
    const cloud = fire ? (this.inGas(target.x, target.y) ?? this.inGas(att.x, att.y)) : undefined;
    this.damage(target, dmg, att.id, att.id);
    if (target.alive && att.side === 'mob' && (att as Mob).def.tags.includes('poison')) target.poison = Math.max(target.poison, 40);
    if (target.alive && fire && this.rng.chance(0.35)) target.burning = Math.max(target.burning, 30);
    if (cloud) this.explode(cloud, att);
    return true;
  }

  /** Goblin grunts hit more often in a pack. */
  private swarmBonus(m: Mob): number {
    const tr = m.def.trick;
    if (tr?.kind !== 'swarm') return 0;
    const pack = this.mobs.filter((o) => o !== m && o.alive && !o.collapsed && o.def.id === m.def.id && chebyshev(o, m) <= tr.radius).length;
    const bonus = Math.min(tr.maxBonus, pack * tr.atkPerAlly);
    if (bonus >= 2 && !m.swarmAnnounced) {
      m.swarmAnnounced = true;
      this.emit({ type: 'trick', id: m.id, trick: 'swarm' });
    }
    return bonus;
  }

  private explode(cloud: GasCloud, by: Entity): void {
    this.gas = this.gas.filter((g) => g !== cloud);
    const r = cloud.radius + 1;
    this.emit({ type: 'explosion', x: cloud.x, y: cloud.y, by: by.id, radius: r });
    const victims = [...this.advs.filter((a) => a.alive && a.inside), ...this.mobs.filter((m) => m.alive)].filter(
      (e) => Math.max(Math.abs(e.x - cloud.x), Math.abs(e.y - cloud.y)) <= r,
    );
    for (const v of victims) {
      this.damage(v, this.rng.int(10, 16), 'explosion', `explosion:${by.id}`);
      if (v.alive) v.burning = Math.max(v.burning, 30);
    }
  }

  /** Apply damage. `source` is a readable cause; `credit` is who gets the kill. */
  private damage(e: Entity, amount: number, source: string, credit: string | null): void {
    if (!e.alive) return;
    if (e.side === 'mob' && (e as Mob).collapsed) return; // a pile of bones can't be hurt
    e.hp = Math.max(0, e.hp - amount);
    if (credit) e.lastHitBy = credit;
    this.emit({ type: 'hp', id: e.id, hp: e.hp, delta: -amount, source });
    if (e.side === 'adv') {
      const a = e as Adv;
      a.minHpPct = Math.min(a.minHpPct, a.hp / a.maxHp);
      if (amount >= a.maxHp * 0.25) a.morale = clamp(a.morale - 6, 0, 100);
      if (a.hp > 0 && a.hp / a.maxHp < 0.3 && !a.lowBarked) { a.lowBarked = true; this.say(a, 'lowHp'); }
    }
    if (e.hp > 0) {
      if (e.side === 'mob') this.checkBossPhase(e as Mob);
      return;
    }
    if (e.side === 'mob') {
      const m = e as Mob;
      const tr = m.def.trick;
      if (tr?.kind === 'reassemble' && !m.reassembled) {
        // Falls apart, then pulls itself back together once.
        m.reassembled = true;
        m.collapsed = true;
        m.stun = tr.delay;
        this.emit({ type: 'trick', id: m.id, trick: 'collapse' });
        this.emit({ type: 'status', id: m.id, status: 'collapsed', on: true });
        return;
      }
    }
    e.alive = false;
    const killer = credit ?? e.lastHitBy ?? undefined;
    this.emit({ type: 'death', id: e.id, cause: source, killer });
    if (e.side === 'adv') {
      const a = e as Adv;
      const killerMob = killer ? this.mobs.find((m) => m.id === killer) : undefined;
      this.outcomes.push({
        id: a.id, name: a.name, cls: a.cls.id, result: 'died', cause: source, killerType: killerMob?.def.id,
        tick: this.t, items: [...a.items], minHpPct: 0, kills: a.kills,
      });
      for (const o of this.advs) {
        if (o.alive && o.inside) {
          o.morale = clamp(o.morale - (o.traits.some((t) => t.id === 'loyal') ? 10 : 20), 0, 100);
        }
      }
      const witness = this.advs.find((o) => o.alive && o.inside);
      if (witness && this.rng.chance(0.6)) this.say(witness, 'allyDied');
    } else {
      const m = e as Mob;
      const k = killer ? this.advs.find((a) => a.id === killer) : undefined;
      if (k) { k.kills++; k.morale = clamp(k.morale + 8, 0, 100); }
      if (m.isBoss) {
        this.bossKilled = true;
        const cheer = this.advs.find((a) => a.alive && a.inside);
        if (cheer) this.say(cheer, 'victory');
      }
    }
  }

  private checkBossPhase(m: Mob): void {
    if (!m.isBoss || m.phase !== 1) return;
    const p2 = (m.def as BossDef).phase2;
    if (m.hp / m.maxHp > p2.atHpFraction) return;
    m.phase = 2;
    m.atk += p2.atkBonus;
    m.dmgBonus += p2.dmgBonus;
    this.emit({ type: 'phase', id: m.id, phase: 2 });
    this.emit({ type: 'say', id: m.id, text: 'ENOUGH! Minions, to your Monarch!' });
    const def = MOB_BY_ID[p2.summon];
    let made = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      if (made >= p2.summonCount) break;
      const x = m.x + dx;
      const y = m.y + dy;
      if (this.f.tiles[idx(this.f, x, y)] !== FLOOR || this.occupiedBy(x, y)) continue;
      const s = this.addMob(`summon${++this.summonCount}`, def, x, y, 'guard', false);
      s.alerted = true;
      s.lastSeenTick = this.t;
      made++;
    }
  }

  // ----- adventurer AI (utility scoring) -----------------------------------

  /** Flee urgency, 0 when the adventurer is fine. */
  private wantsToFlee(a: Adv): number {
    const hpPct = a.hp / a.maxHp;
    const threshold = 0.3 * a.w.flee;
    let score = 0;
    if (hpPct < threshold) score = 80;
    else if (a.morale < 15) score = 70;
    else if (a.cls.ability === 'firebolt' && a.mana < 8 && hpPct < 0.6) score = 60;
    if (score && a.traits.some((t) => t.id === 'loyal') && hpPct > 0.12 && this.alliesInCombat(a).length) score *= 0.5;
    return score;
  }

  private alliesInCombat(a: Adv): Adv[] {
    return this.advs.filter(
      (o) => o !== a && o.alive && o.inside && chebyshev(o, a) <= 6 && this.t - o.lastCombatTick < 30,
    );
  }

  private decideAdv(a: Adv): void {
    const hostiles = this.visibleHostiles(a);
    for (const h of hostiles) {
      if (a.spec.fears.includes(h.def.id) && !a.fearsSeen.has(h.def.id)) {
        a.fearsSeen.add(h.def.id);
        a.morale = clamp(a.morale - 15, 0, 100);
        this.say(a, 'fear');
      }
    }
    // Medics panic when alone.
    if (a.cls.ability === 'heal' && !this.advs.some((o) => o !== a && o.alive && o.inside && chebyshev(o, a) <= 4)) {
      a.morale = clamp(a.morale - 1, 0, 100);
    }
    const hpPct = a.hp / a.maxHp;
    const dmap = dijkstra(this.f.width, this.f.height, idx(this.f, a.x, a.y), this.advCostFn(a), 80);
    const options: { score: number; act: () => void }[] = [];

    // Flee
    const flee = this.wantsToFlee(a);
    if (flee) {
      options.push({ score: flee, act: () => {
        const allies = this.alliesInCombat(a).map((o) => o.id);
        const adjacentEnemy = hostiles.some((h) => chebyshev(h, a) <= 1);
        if (allies.length && !adjacentEnemy && this.t - a.lastAbandonTick > 100) {
          a.lastAbandonTick = this.t;
          this.emit({ type: 'abandon', id: a.id, reason: 'flee', allies });
          this.say(a, 'flee');
        } else if (this.t - a.lastAbandonTick > 100) {
          a.lastAbandonTick = this.t;
          this.say(a, 'flee');
        }
        this.goToExitOrEntrance(a, dmap, true);
      } });
    }

    // Fight
    if (hostiles.length) {
      const target = this.pickTarget(a, hostiles);
      const d = chebyshev(a, target);
      const inRange = d <= a.range && (d <= 1 || this.canSee(a, target.x, target.y, a.range));
      if (a.cls.ability === 'taunt' && a.abilityCd === 0 && hostiles.filter((h) => chebyshev(h, a) <= 4).length >= 2) {
        options.push({ score: 58, act: () => {
          a.abilityCd = 80;
          this.emit({ type: 'taunt', id: a.id });
          for (const h of hostiles) if (chebyshev(h, a) <= 4) { h.alerted = true; this.tauntTargets.set(h.id, { id: a.id, until: this.t + 50 }); }
          a.cooldown = 5;
        } });
      }
      if (inRange) {
        options.push({ score: 50 + (a.cls.ability === 'taunt' ? 5 : 0), act: () => {
          if (a.cls.ability === 'firebolt' && a.abilityCd === 0 && a.mana >= 10) {
            a.mana -= 10;
            a.abilityCd = 40;
            this.attack(a, target, { spell: 'firebolt', dmg: [9, 15], bonusAtk: 2 });
          } else {
            this.attack(a, target);
          }
          a.cooldown = a.attackCd;
        } });
      } else {
        const bossW = target.isBoss ? a.w.boss : 1;
        options.push({ score: 40 * Math.min(1.5, bossW) * (a.cls.ability === 'heal' ? 0.6 : 1) * (a.frightened ? 0.5 : 1), act: () => {
          if (!this.moveToward(a, dmap, idx(this.f, target.x, target.y), true)) a.cooldown = 3;
        } });
      }
    }

    // Frightened: hang back behind allies, or run if nobody is around.
    if (a.frightened && hostiles.length) {
      const allies = this.advs.filter((o) => o !== a && o.alive && o.inside && !o.frightened && chebyshev(o, a) <= 6);
      if (!allies.length) {
        options.push({ score: 65, act: () => this.goToExitOrEntrance(a, dmap, true) });
      } else {
        options.push({ score: 48, act: () => { if (!this.hangBack(a, hostiles, allies)) a.cooldown = 5; } });
      }
    }

    // Heal
    if (a.cls.ability === 'heal' && a.mana >= 8 && a.abilityCd === 0) {
      const hurt = this.advs
        .filter((o) => o.alive && o.inside && o.hp / o.maxHp < 0.6 && chebyshev(o, a) <= 4)
        .sort((p, q) => p.hp / p.maxHp - q.hp / q.maxHp)[0];
      if (hurt) {
        options.push({ score: 55 + (1 - hurt.hp / hurt.maxHp) * 40, act: () => {
          const amount = Math.min(hurt.maxHp - hurt.hp, this.rng.int(8, 12) + a.spec.level);
          a.mana -= 8;
          a.abilityCd = 25;
          hurt.hp += amount;
          hurt.poison = 0;
          this.emit({ type: 'heal', id: a.id, target: hurt.id, amount });
          this.emit({ type: 'hp', id: hurt.id, hp: hurt.hp, delta: amount, source: a.id });
          a.cooldown = 8;
        } });
      }
    }

    // Loot
    const inFight = hostiles.length > 0;
    let bestLoot: { l: LootState; score: number } | null = null;
    for (const l of this.loot) {
      if (l.taken || !l.known) continue;
      const d = dmap.dist[idx(this.f, l.x, l.y)];
      if (!isFinite(d)) continue;
      const def = LOOT_BY_ID[l.type];
      const s = (40 * def.lure * a.w.loot) / (1 + d / 6) * (inFight ? 0.35 : 1);
      if (!bestLoot || s > bestLoot.score) bestLoot = { l, score: s };
    }
    if (bestLoot && this.plan !== 'retreat') {
      const { l, score } = bestLoot;
      options.push({ score, act: () => {
        const allies = this.alliesInCombat(a).map((o) => o.id);
        if (inFight && allies.length && this.t - a.lastAbandonTick > 100) {
          a.lastAbandonTick = this.t;
          this.emit({ type: 'abandon', id: a.id, reason: 'loot', allies });
          this.say(a, 'abandonLoot');
        }
        if (!this.moveToward(a, dmap, idx(this.f, l.x, l.y), false)) a.cooldown = 3;
      } });
    }

    if (!inFight) {
      // Scouts go out of their way to disarm known traps nearby.
      if (a.cls.ability === 'disarm' && this.plan !== 'retreat') {
        let bestTrap: TrapState | null = null;
        let bestD = Infinity;
        for (const trap of this.traps) {
          if (!trap.known || !trap.armed || chebyshev(trap, a) > SCOUT.disarmRange) continue;
          const ti = idx(this.f, trap.x, trap.y);
          let d = chebyshev(trap, a) <= 1 ? 0 : Infinity;
          if (d) {
            for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) d = Math.min(d, dmap.dist[ti + dx + dy * this.f.width] ?? Infinity);
          }
          if (d < bestD) { bestD = d; bestTrap = trap; }
        }
        if (bestTrap && isFinite(bestD)) {
          const trap = bestTrap;
          options.push({ score: SCOUT.disarmScore, act: () => {
            if (chebyshev(trap, a) <= 1) this.tryDisarm(a, trap);
            else if (!this.moveToward(a, dmap, idx(this.f, trap.x, trap.y), true)) a.cooldown = 3;
          } });
        }
      }
      // Rest
      if (hpPct < 0.5 && a.restTicks < 300 && this.t - a.lastCombatTick > 40 && this.plan !== 'retreat') {
        const medicNear = this.advs.some((o) => o !== a && o.alive && o.inside && o.cls.ability === 'heal' && chebyshev(o, a) <= 5);
        options.push({ score: medicNear ? 34 : 26, act: () => {
          a.restTicks += 10;
          a.cooldown = 10;
          const gain = medicNear ? 2 : 1;
          a.hp = Math.min(a.maxHp, a.hp + gain);
          this.emit({ type: 'hp', id: a.id, hp: a.hp, delta: gain, source: 'rest' });
        } });
      }
      // Search
      const searchEvery = a.cls.ability === 'disarm' ? 6 : 10;
      if (a.w.search > 0 && a.stepsSinceSearch * a.w.search >= searchEvery * (a.cls.ability === 'disarm' ? 1 : 1.5)) {
        options.push({ score: 24 * a.w.search, act: () => {
          a.stepsSinceSearch = 0;
          a.cooldown = 12;
          this.emit({ type: 'search', id: a.id });
          for (const trap of this.traps) {
            if (trap.known || Math.max(Math.abs(trap.x - a.x), Math.abs(trap.y - a.y)) > 3) continue;
            if (this.rng.chance(Math.min(0.95, detectChance(a.perception, trap.def.detectDC) * 3))) this.spotTrap(trap, a);
          }
        } });
      }
      // Regroup
      const others = this.advs.filter((o) => o !== a && o.alive && o.inside);
      if (others.length) {
        const nearest = others.reduce((p, q) => (chebyshev(p, a) <= chebyshev(q, a) ? p : q));
        const d = chebyshev(nearest, a);
        if (d > 5) {
          const scoutMult = a.cls.ability === 'disarm' ? 0.3 : 1;
          options.push({ score: (10 + (d - 5) * 4) * a.w.regroup * scoutMult, act: () => {
            if (!this.moveToward(a, dmap, idx(this.f, nearest.x, nearest.y), true)) a.cooldown = 3;
          } });
        }
      }
    }

    // Follow the party plan
    options.push({ score: this.planScore(a), act: () => this.followPlan(a, dmap) });

    let best = options[0];
    for (const o of options) if (o.score > best.score) best = o;
    best.act();
    if (a.cooldown <= 0) a.cooldown = 2;
  }

  /** Step to a tile next to an ally that is farther from the nearest enemy. */
  private hangBack(a: Adv, hostiles: Mob[], allies: Adv[]): boolean {
    const danger = (x: number, y: number) => Math.min(...hostiles.map((h) => chebyshev(h, { x, y })));
    const now = danger(a.x, a.y);
    let best = -1;
    let bestScore = now;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = a.x + dx;
      const y = a.y + dy;
      if (x < 0 || y < 0 || x >= this.f.width || y >= this.f.height) continue;
      const i = idx(this.f, x, y);
      if (this.f.tiles[i] !== FLOOR || !this.known[i] || this.occupiedBy(x, y, a)) continue;
      if (!allies.some((o) => chebyshev(o, { x, y }) <= 3)) continue;
      const d = danger(x, y);
      if (d > bestScore) { bestScore = d; best = i; }
    }
    if (best < 0) return false;
    return this.step(a, best);
  }

  private planScore(a: Adv): number {
    switch (this.plan) {
      case 'explore': return 20;
      case 'boss': return 22 * a.w.boss;
      case 'exit': return 35;
      case 'retreat': return 45;
    }
  }

  private followPlan(a: Adv, dmap: ReturnType<typeof dijkstra>): void {
    const f = this.f;
    const boss = this.mobs.find((m) => m.isBoss && m.alive);
    if (this.plan === 'retreat') return this.goToExitOrEntrance(a, dmap, true);
    if (this.plan === 'exit' && f.exit && this.known[idx(f, f.exit.x, f.exit.y)]) {
      if (this.moveToward(a, dmap, idx(f, f.exit.x, f.exit.y), false)) return;
    }
    if (this.plan === 'boss' && boss && this.bossSeen) {
      if (this.moveToward(a, dmap, idx(f, boss.x, boss.y), true)) return;
    }
    // Glory-hounds wander toward a seen boss even while the party explores.
    if (boss && this.bossSeen && a.w.boss > 2 && a.hp / a.maxHp > 0.6 && this.rng.chance(0.3)) {
      if (this.moveToward(a, dmap, idx(f, boss.x, boss.y), true)) return;
    }
    // Explore: nearest frontier tile, with a small per-adventurer spread so they don't stack.
    let bestI = -1;
    let bestD = Infinity;
    const bias = hashStr(a.id) % 7;
    for (let i = 0; i < this.known.length; i++) {
      if (!this.isFrontier(i)) continue;
      const d = dmap.dist[i] + ((i + bias) % 7) * 0.3;
      if (d < bestD) { bestD = d; bestI = i; }
    }
    if (bestI >= 0 && bestI !== idx(f, a.x, a.y)) {
      if (this.moveToward(a, dmap, bestI, false)) return;
    }
    if (this.plan === 'exit' || bestI < 0) return this.goToExitOrEntrance(a, dmap, false);
    a.cooldown = 4;
  }

  private goToExitOrEntrance(a: Adv, dmap: ReturnType<typeof dijkstra>, fleeing: boolean): void {
    const f = this.f;
    const targets: Vec[] = [];
    if (f.exit && this.known[idx(f, f.exit.x, f.exit.y)]) targets.push(f.exit);
    if (f.entrance) targets.push(f.entrance);
    targets.sort((p, q) => dmap.dist[idx(f, p.x, p.y)] - dmap.dist[idx(f, q.x, q.y)]);
    for (const tgt of targets) {
      const ti = idx(f, tgt.x, tgt.y);
      if (ti === idx(f, a.x, a.y)) {
        this.leave(a, tgt === f.exit ? 'escaped' : 'retreated');
        return;
      }
      if (this.moveToward(a, dmap, ti, false)) return;
    }
    // Nowhere to go (blocked): if fleeing, fight back next time.
    a.cooldown = fleeing ? 3 : 5;
  }

  private moveToward(e: Entity, dmap: ReturnType<typeof dijkstra>, target: number, stopAdjacent: boolean): boolean {
    let goal = target;
    if (stopAdjacent) {
      // Aim for the reachable tile next to the target with the lowest distance.
      const tx = target % this.f.width;
      const ty = Math.floor(target / this.f.width);
      let best = Infinity;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = tx + dx;
        const y = ty + dy;
        if (x < 0 || y < 0 || x >= this.f.width || y >= this.f.height) continue;
        const i = idx(this.f, x, y);
        if (dmap.dist[i] < best) { best = dmap.dist[i]; goal = i; }
      }
      if (!isFinite(best)) return false;
      if (goal === idx(this.f, e.x, e.y)) return false;
    }
    const path = pathTo(dmap, goal);
    if (!path || !path.length) return false;
    return this.step(e, path[0]);
  }

  private pickTarget(a: Adv, hostiles: Mob[]): Mob {
    if (a.cls.ability === 'firebolt') {
      // Arcanists focus the weakest target they can see.
      return hostiles.reduce((p, q) => (q.hp < p.hp || (q.hp === p.hp && chebyshev(q, a) < chebyshev(p, a)) ? q : p));
    }
    return hostiles.reduce((p, q) => (chebyshev(q, a) < chebyshev(p, a) ? q : p));
  }

  // ----- mob AI ------------------------------------------------------------

  /** Step to a free neighbouring tile that is farther from every adjacent adventurer. */
  private kiteStep(m: Mob): boolean {
    const near = this.advs.filter((a) => a.alive && a.inside && chebyshev(a, m) <= 3);
    const closest = (x: number, y: number) => Math.min(...near.map((a) => chebyshev(a, { x, y })));
    const now = closest(m.x, m.y);
    let best: number | null = null;
    let bestD = now;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = m.x + dx;
      const y = m.y + dy;
      if (x < 0 || y < 0 || x >= this.f.width || y >= this.f.height) continue;
      const i = idx(this.f, x, y);
      if (this.f.tiles[i] !== FLOOR || this.occupiedBy(x, y, m)) continue;
      if (chebyshev({ x, y }, { x: m.homeX, y: m.homeY }) > 8) continue;
      const d = closest(x, y);
      if (d > bestD) { bestD = d; best = i; }
    }
    if (best === null) return false;
    this.emit({ type: 'trick', id: m.id, trick: 'kite' });
    return this.step(m, best);
  }

  /** Shove an adventurer one or more tiles straight away from the attacker, if there's room. */
  private knockBack(att: Entity, target: Entity, tiles: number): void {
    const dx = Math.sign(target.x - att.x);
    const dy = Math.sign(target.y - att.y);
    for (let k = 0; k < tiles && target.alive; k++) {
      const x = target.x + dx;
      const y = target.y + dy;
      if (x < 0 || y < 0 || x >= this.f.width || y >= this.f.height) return;
      if (this.f.tiles[idx(this.f, x, y)] !== FLOOR || this.occupiedBy(x, y, target)) return;
      target.x = x;
      target.y = y;
      target.lastMoveTick = this.t;
      this.emit({ type: 'move', id: target.id, x, y, dur: 3 });
      if (target.side === 'adv' && (target as Adv).inside) this.onAdvEnter(target as Adv);
    }
  }

  private decideMob(m: Mob): void {
    if (m.hidden) { m.cooldown = 5; return; }
    const targets = this.advs.filter((a) => a.alive && a.inside && this.canSee(m, a.x, a.y, m.vision));
    let target: Adv | undefined;
    const taunt = this.tauntTargets.get(m.id);
    if (taunt && taunt.until > this.t) target = targets.find((a) => a.id === taunt.id);
    if (!target && targets.length) target = targets.reduce((p, q) => (chebyshev(q, m) < chebyshev(p, m) ? q : p));

    if (target) {
      m.alerted = true;
      m.lastSeenTick = this.t;
      m.investigate = null;
      const d = chebyshev(m, target);
      // Boss slam in phase 2 hits everyone adjacent.
      if (m.isBoss && m.phase === 2 && m.slamCd === 0) {
        const adj = this.advs.filter((a) => a.alive && a.inside && chebyshev(a, m) <= 1);
        if (adj.length >= 1) {
          const p2 = (m.def as BossDef).phase2;
          m.slamCd = p2.slamEvery;
          for (const a of adj) {
            if (this.attack(m, a, { spell: 'slam', dmg: p2.slamDmg, bonusAtk: 2 }) && a.alive && this.rng.chance(p2.slamStunChance)) {
              this.setStun(a, p2.slamStunTicks);
            }
          }
          m.cooldown = m.attackCd;
          return;
        }
      }
      const tr = m.def.trick;
      // Archers step back out of melee instead of trading blows.
      if (tr?.kind === 'kite' && d <= 1 && m.trickCd === 0 && this.kiteStep(m)) {
        m.trickCd = tr.every;
        return;
      }
      if (d <= m.range && (d <= 1 || this.canSee(m, target.x, target.y, m.range))) {
        if (tr?.kind === 'heavyBlow' && d <= 1 && m.trickCd === 0) {
          m.trickCd = tr.every;
          this.emit({ type: 'trick', id: m.id, trick: 'heavyBlow', target: target.id });
          if (this.attack(m, target, { spell: 'heavyBlow' }) && target.alive) {
            this.knockBack(m, target, tr.knockback);
            if (target.alive) this.setStun(target, tr.stun);
          }
        } else {
          this.attack(m, target);
        }
        m.cooldown = m.attackCd;
        return;
      }
      const dmap = dijkstra(this.f.width, this.f.height, idx(this.f, m.x, m.y), this.mobCostFn(m), 60);
      // Leash: guards and the boss won't chase far from their post.
      const leash = m.isBoss ? 5 : m.behavior === 'guard' ? 8 : 14;
      if (chebyshev(target, { x: m.homeX, y: m.homeY }) > leash) {
        if (!this.moveToward(m, dmap, idx(this.f, m.homeX, m.homeY), false)) m.cooldown = 5;
        return;
      }
      if (!this.moveToward(m, dmap, idx(this.f, target.x, target.y), true)) m.cooldown = 3;
      return;
    }
    if (m.investigate) {
      const ti = idx(this.f, m.investigate.x, m.investigate.y);
      const dmap = dijkstra(this.f.width, this.f.height, idx(this.f, m.x, m.y), this.mobCostFn(m), 60);
      if (chebyshev(m, m.investigate) <= 1 || !this.moveToward(m, dmap, ti, true)) {
        m.investigate = null;
        m.cooldown = 5;
      }
      return;
    }
    if (m.behavior === 'patrol' && !m.isBoss) {
      const here = idx(this.f, m.x, m.y);
      if (m.patrolTarget === null || m.patrolTarget === here) {
        const options: number[] = [];
        for (let y = m.homeY - 5; y <= m.homeY + 5; y++) {
          for (let x = m.homeX - 5; x <= m.homeX + 5; x++) {
            if (x >= 0 && y >= 0 && x < this.f.width && y < this.f.height && this.f.tiles[idx(this.f, x, y)] === FLOOR) options.push(idx(this.f, x, y));
          }
        }
        m.patrolTarget = options.length ? this.rng.pick(options) : null;
        m.cooldown = this.rng.int(5, 20);
        return;
      }
      const dmap = dijkstra(this.f.width, this.f.height, here, this.mobCostFn(m), 30);
      if (!this.moveToward(m, dmap, m.patrolTarget, false)) {
        m.patrolTarget = null;
        m.cooldown = 5;
      } else {
        m.cooldown += 2; // patrols stroll
      }
      return;
    }
    // Guards drift home after losing their target.
    if ((m.x !== m.homeX || m.y !== m.homeY) && this.t - m.lastSeenTick > 30) {
      const dmap = dijkstra(this.f.width, this.f.height, idx(this.f, m.x, m.y), this.mobCostFn(m), 60);
      if (this.moveToward(m, dmap, idx(this.f, m.homeX, m.homeY), false)) return;
    }
    m.cooldown = 5;
  }
}

// ---------------------------------------------------------------------------
// helpers

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function chebyshev(a: Vec, b: Vec): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/** Chance to notice a hidden trap on one look (guess, tune via balance harness). */
export function detectChance(perception: number, dc: number): number {
  const r = perception / (perception + dc);
  return Math.min(0.9, r * r);
}

/**
 * Combine trait weights additively (1 + the sum of each trait's offset from 1) and clamp,
 * so two traits that push the same way can't stack into something useless.
 */
export function combineWeights(traits: TraitDef[]): Weights {
  const keys = ['loot', 'flee', 'boss', 'search', 'regroup', 'detect'] as const;
  const w = {} as Weights;
  for (const k of keys) {
    const v = 1 + traits.reduce((s, t) => s + (t[k] - 1), 0);
    const [lo, hi] = k === 'flee' ? TRAIT_CLAMP.flee : k === 'search' ? TRAIT_CLAMP.search : TRAIT_CLAMP.other;
    w[k] = clamp(v, lo, hi);
  }
  return w;
}

/** A mob's HP and attack after episode scaling. */
export function mobStats(def: MobDef, episode: number): { hp: number; atk: number } {
  const up = Math.max(0, episode - 1);
  return { hp: Math.round(def.hp * (1 + MOB_GROWTH.hpPerEpisode * up)), atk: def.atk + MOB_GROWTH.atkPerEpisode * up };
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}
