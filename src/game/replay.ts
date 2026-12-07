// Rebuilds what the viewer sees at any tick from the sim's event log.
// The renderer only ever draws this state, so live view and replays are the same code.
import type { FloorLayout } from '../sim/floor';
import { narrate, type Tone } from '../sim/narrate';
import type { RatingItem } from '../sim/scoring';
import type { SimEvent } from '../sim/sim';

export interface ViewEntity {
  id: string;
  side: 'adv' | 'mob';
  def: string;
  name: string;
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  moveStart: number;
  moveDur: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  hidden: boolean;
  left: string | null;
  boss: boolean;
  phase: number;
  bubble: { text: string; until: number } | null;
  flashUntil: number;
  attackAt: number;
  attackTarget: string | null;
  items: number;
  stunned: boolean;
  frightened: boolean;
  collapsed: boolean;
}

export interface LogLine { t: number; text: string; tone: Tone }
export interface Floater { x: number; y: number; text: string; color: string; t: number }

export class Replay {
  readonly events: SimEvent[];
  readonly endTick: number;
  readonly floor: FloorLayout;
  readonly ratings: RatingItem[];
  tick = 0;
  private cursor = 0;
  entities = new Map<string, ViewEntity>();
  trapKnown = new Set<string>();
  trapFiredAt = new Map<string, number>();
  trapDisarmed = new Set<string>();
  lootTaken = new Set<string>();
  gas: { x: number; y: number; radius: number; until: number }[] = [];
  explosions: { x: number; y: number; radius: number; t: number }[] = [];
  floaters: Floater[] = [];
  log: LogLine[] = [];
  plan = 'explore';
  names: Record<string, string> = {};

  constructor(events: SimEvent[], floor: FloorLayout, ratings: RatingItem[]) {
    this.events = events;
    this.floor = floor;
    this.ratings = ratings;
    this.endTick = events.length ? events[events.length - 1].t : 0;
    for (const e of events) if (e.type === 'spawn') this.names[e.id] = e.name;
    this.reset();
  }

  reset(): void {
    this.tick = 0;
    this.cursor = 0;
    this.entities.clear();
    this.trapKnown.clear();
    this.trapFiredAt.clear();
    this.trapDisarmed.clear();
    this.lootTaken.clear();
    this.gas = [];
    this.explosions = [];
    this.floaters = [];
    this.log = [];
    this.plan = 'explore';
    this.applyUntil(0);
  }

  /** Advance (or rewind) to a tick. Fractional ticks are fine; events apply at whole ticks. */
  seek(tick: number): void {
    if (tick < this.tick) this.reset();
    this.tick = Math.min(tick, this.endTick);
    this.applyUntil(this.tick);
    this.gas = this.gas.filter((g) => g.until > this.tick);
    this.explosions = this.explosions.filter((x) => this.tick - x.t < 8);
    this.floaters = this.floaters.filter((f) => this.tick - f.t < 12);
  }

  get done(): boolean {
    return this.tick >= this.endTick;
  }

  /** Ratings earned so far. */
  ratingsAt(tick: number): number {
    let s = 0;
    for (const r of this.ratings) if (r.t <= tick) s += r.points;
    return s;
  }

  /** Short-term audience excitement, 0..100, decaying over time. */
  hypeAt(tick: number): number {
    let h = 15;
    for (const r of this.ratings) {
      if (r.t > tick) break;
      const age = (tick - r.t) / 10;
      h += r.points * 8 * Math.exp(-age / 12);
    }
    return Math.max(0, Math.min(100, h));
  }

  /** Interpolated position for smooth movement. */
  posOf(e: ViewEntity, tick: number): { x: number; y: number } {
    const k = e.moveDur > 0 ? Math.min(1, Math.max(0, (tick - e.moveStart) / e.moveDur)) : 1;
    return { x: e.fromX + (e.x - e.fromX) * k, y: e.fromY + (e.y - e.fromY) * k };
  }

  private applyUntil(tick: number): void {
    while (this.cursor < this.events.length && this.events[this.cursor].t <= tick) {
      this.apply(this.events[this.cursor]);
      this.cursor++;
    }
  }

  private apply(e: SimEvent): void {
    const line = narrate(e, this.names);
    if (line) this.log.push({ t: e.t, ...line });
    const ent = 'id' in e ? this.entities.get(e.id) : undefined;
    switch (e.type) {
      case 'spawn':
        this.entities.set(e.id, {
          id: e.id, side: e.side, def: e.def, name: e.name, x: e.x, y: e.y, fromX: e.x, fromY: e.y,
          moveStart: e.t, moveDur: 0, hp: e.hp, maxHp: e.maxHp, alive: true, hidden: !!e.hidden,
          left: null, boss: !!e.boss, phase: 1, bubble: null, flashUntil: 0, attackAt: -99, attackTarget: null, items: 0,
          stunned: false, frightened: false, collapsed: false,
        });
        break;
      case 'move':
        if (ent) {
          const p = this.posOf(ent, e.t);
          ent.fromX = p.x;
          ent.fromY = p.y;
          ent.x = e.x;
          ent.y = e.y;
          ent.moveStart = e.t;
          ent.moveDur = e.dur;
        }
        break;
      case 'hp':
        if (ent) {
          ent.hp = e.hp;
          if (e.delta < 0) ent.flashUntil = e.t + 3;
          this.floaters.push({ x: ent.x, y: ent.y, text: e.delta > 0 ? `+${e.delta}` : `${e.delta}`, color: e.delta > 0 ? '#7dff9b' : '#ff6b6b', t: e.t });
        }
        break;
      case 'attack':
        if (ent) { ent.attackAt = e.t; ent.attackTarget = e.target; }
        if (!e.hit) {
          const tgt = this.entities.get(e.target);
          if (tgt) this.floaters.push({ x: tgt.x, y: tgt.y, text: 'miss', color: '#aaaaaa', t: e.t });
        }
        break;
      case 'death':
        if (ent) ent.alive = false;
        break;
      case 'reveal':
        if (ent) ent.hidden = false;
        break;
      case 'status':
        if (ent) ent[e.status] = e.on;
        break;
      case 'leave':
        if (ent) ent.left = e.how;
        break;
      case 'say':
        if (ent) ent.bubble = { text: e.text, until: e.t + 30 };
        break;
      case 'phase':
        if (ent) ent.phase = e.phase;
        break;
      case 'loot':
        this.lootTaken.add(e.loot);
        if (ent) ent.items++;
        break;
      case 'trap':
        this.trapKnown.add(e.trap);
        this.trapFiredAt.set(e.trap, e.t);
        break;
      case 'trapSpotted':
        this.trapKnown.add(e.trap);
        break;
      case 'trapDisarmed':
        this.trapKnown.add(e.trap);
        this.trapDisarmed.add(e.trap);
        break;
      case 'gas':
        this.gas.push({ x: e.x, y: e.y, radius: e.radius, until: e.until });
        break;
      case 'explosion':
        this.gas = this.gas.filter((g) => !(g.x === e.x && g.y === e.y));
        this.explosions.push({ x: e.x, y: e.y, radius: e.radius, t: e.t });
        break;
      case 'plan':
        this.plan = e.plan;
        break;
      default:
        break;
    }
  }
}
