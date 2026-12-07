// Phaser scene that draws the floor grid, the builder overlay and the replay.
// Placeholder art: tiles are flat colors, everything else is a colored token with a glyph.
import Phaser from 'phaser';
import { BOSS, CLASS_BY_ID, LOOT_BY_ID, MOB_BY_ID, TRAP_BY_ID } from '../sim/content';
import { FLOOR, idx, type FloorLayout } from '../sim/floor';
import type { Replay } from './replay';

export const TILE = 20;

export interface SceneHandlers {
  down(x: number, y: number, right: boolean): void;
  move(x: number, y: number, dragging: boolean): void;
  up(x: number, y: number): void;
  leave(): void;
}

const hex = (c: string) => Phaser.Display.Color.HexStringToColor(c).color;

export class MapScene extends Phaser.Scene {
  floor: FloorLayout | null = null;
  mode: 'build' | 'watch' = 'build';
  replay: Replay | null = null;
  /** Current (fractional) replay tick, provided by the UI. */
  getTick: () => number = () => 0;
  handlers: SceneHandlers | null = null;
  hover: { x: number; y: number } | null = null;
  dragRect: { x0: number; y0: number; x1: number; y1: number; color: number } | null = null;
  floorDirty = true;

  private tilesG!: Phaser.GameObjects.Graphics;
  private dynG!: Phaser.GameObjects.Graphics;
  private topG!: Phaser.GameObjects.Graphics;
  private texts = new Map<string, Phaser.GameObjects.Text>();
  private usedTexts = new Set<string>();
  private pointerDown = false;

  constructor() {
    super('map');
  }

  create(): void {
    this.tilesG = this.add.graphics().setDepth(0);
    this.dynG = this.add.graphics().setDepth(10);
    this.topG = this.add.graphics().setDepth(30);
    this.input.mouse?.disableContextMenu();
    const tileOf = (p: Phaser.Input.Pointer) => ({ x: Math.floor(p.x / TILE), y: Math.floor(p.y / TILE) });
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      this.pointerDown = true;
      const t = tileOf(p);
      this.handlers?.down(t.x, t.y, p.rightButtonDown());
    });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const t = tileOf(p);
      this.hover = t;
      this.handlers?.move(t.x, t.y, this.pointerDown);
    });
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      this.pointerDown = false;
      const t = tileOf(p);
      this.handlers?.up(t.x, t.y);
    });
    this.input.on('gameout', () => {
      this.hover = null;
      this.handlers?.leave();
    });
  }

  update(): void {
    if (!this.floor) return;
    if (this.floorDirty) {
      this.drawTiles();
      this.floorDirty = false;
    }
    this.usedTexts.clear();
    this.dynG.clear();
    this.topG.clear();
    if (this.mode === 'build' || !this.replay) this.drawBuildContents();
    else this.drawReplay(this.replay, this.getTick());
    this.drawOverlay();
    for (const [k, t] of this.texts) if (!this.usedTexts.has(k)) t.setVisible(false);
  }

  // ----- drawing helpers ---------------------------------------------------

  private text(key: string, x: number, y: number, s: string, opts: { color?: string; size?: number; depth?: number; bg?: string; alpha?: number } = {}): Phaser.GameObjects.Text {
    let t = this.texts.get(key);
    if (!t) {
      t = this.add.text(0, 0, '', { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '12px', color: '#ffffff' });
      t.setOrigin(0.5, 0.5);
      this.texts.set(key, t);
    }
    this.usedTexts.add(key);
    if (t.text !== s) t.setText(s);
    t.setPosition(x, y);
    t.setColor(opts.color ?? '#ffffff');
    t.setFontSize(opts.size ?? 12);
    t.setDepth(opts.depth ?? 20);
    t.setAlpha(opts.alpha ?? 1);
    t.setBackgroundColor(opts.bg ?? '');
    t.setPadding(opts.bg ? 3 : 0, opts.bg ? 1 : 0);
    t.setVisible(true);
    return t;
  }

  private drawTiles(): void {
    const f = this.floor!;
    const g = this.tilesG;
    g.clear();
    g.fillStyle(0x0d0b12, 1);
    g.fillRect(0, 0, f.width * TILE, f.height * TILE);
    for (let y = 0; y < f.height; y++) {
      for (let x = 0; x < f.width; x++) {
        const i = idx(f, x, y);
        if (f.tiles[i] !== FLOOR) {
          // Walls next to floor get a visible face.
          const nearFloor = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
            const nx = x + dx;
            const ny = y + dy;
            return nx >= 0 && ny >= 0 && nx < f.width && ny < f.height && f.tiles[idx(f, nx, ny)] === FLOOR;
          });
          if (nearFloor) {
            g.fillStyle(0x2a2433, 1);
            g.fillRect(x * TILE, y * TILE, TILE, TILE);
          }
          continue;
        }
        g.fillStyle((x + y) % 2 ? 0x4a4152 : 0x453d4d, 1);
        g.fillRect(x * TILE, y * TILE, TILE, TILE);
        if (f.mods[i] === 1) {
          g.fillStyle(0x000000, 0.55);
          g.fillRect(x * TILE, y * TILE, TILE, TILE);
        } else if (f.mods[i] === 2) {
          g.fillStyle(0x2f6fb0, 0.45);
          g.fillRect(x * TILE, y * TILE, TILE, TILE);
        }
      }
    }
    // Grid lines, faint.
    g.lineStyle(1, 0xffffff, 0.04);
    for (let x = 0; x <= f.width; x++) g.lineBetween(x * TILE, 0, x * TILE, f.height * TILE);
    for (let y = 0; y <= f.height; y++) g.lineBetween(0, y * TILE, f.width * TILE, y * TILE);
  }

  private cx(x: number): number { return x * TILE + TILE / 2; }
  private cy(y: number): number { return y * TILE + TILE / 2; }

  private drawMarker(key: string, x: number, y: number, glyph: string, color: string, alpha = 1): void {
    const g = this.dynG;
    g.fillStyle(hex(color), 0.25 * alpha);
    g.fillRect(x * TILE + 1, y * TILE + 1, TILE - 2, TILE - 2);
    this.text(key, this.cx(x), this.cy(y), glyph, { color, size: 14, alpha });
  }

  private drawToken(key: string, px: number, py: number, glyph: string, color: string, opts: { r?: number; alpha?: number; ring?: number } = {}): void {
    const g = this.dynG;
    const r = opts.r ?? 8;
    const a = opts.alpha ?? 1;
    g.fillStyle(0x000000, 0.4 * a);
    g.fillCircle(this.cx(px) + 1, this.cy(py) + 2, r);
    g.fillStyle(hex(color), a);
    g.fillCircle(this.cx(px), this.cy(py), r);
    if (opts.ring !== undefined) {
      g.lineStyle(2, opts.ring, a);
      g.strokeCircle(this.cx(px), this.cy(py), r + 1);
    }
    this.text(key, this.cx(px), this.cy(py), glyph, { color: '#111111', size: 11, depth: 21, alpha: a });
  }

  private drawFixtures(): void {
    const f = this.floor!;
    if (f.entrance) this.drawMarker('entrance', f.entrance.x, f.entrance.y, 'E', '#5dff8f');
    if (f.exit) this.drawMarker('exit', f.exit.x, f.exit.y, 'X', '#ffd700');
  }

  private drawBuildContents(): void {
    const f = this.floor!;
    this.drawFixtures();
    for (const t of f.traps) {
      const d = TRAP_BY_ID[t.type];
      if (d) this.drawMarker(`trap-${t.id}`, t.x, t.y, d.glyph, d.color);
    }
    for (const l of f.loot) {
      const d = LOOT_BY_ID[l.type];
      if (d) this.drawMarker(`loot-${l.id}`, l.x, l.y, d.glyph, d.color);
    }
    for (const m of f.mobs) {
      const d = MOB_BY_ID[m.type];
      if (d) this.drawToken(`mob-${m.id}`, m.x, m.y, d.glyph, d.color, { alpha: m.behavior === 'ambush' ? 0.6 : 1 });
      if (m.behavior !== d?.behavior) this.text(`beh-${m.id}`, this.cx(m.x) + 7, this.cy(m.y) - 8, m.behavior[0].toUpperCase(), { size: 9, color: '#ffffff' });
    }
    if (f.boss) {
      const g = this.dynG;
      g.lineStyle(1, hex(BOSS.color), 0.5);
      g.strokeRect((f.boss.x - 1) * TILE, (f.boss.y - 1) * TILE, TILE * 3, TILE * 3);
      this.drawToken('boss', f.boss.x, f.boss.y, BOSS.glyph, BOSS.color, { r: 9, ring: 0xffffff });
    }
  }

  private drawReplay(r: Replay, tick: number): void {
    const f = this.floor!;
    const g = this.dynG;
    this.drawFixtures();
    // Traps: the viewer sees all of them; ones the party hasn't found are dimmer.
    for (const t of f.traps) {
      const d = TRAP_BY_ID[t.type];
      if (!d) continue;
      const fired = r.trapFiredAt.get(t.id);
      const flash = fired !== undefined && tick - fired < 6;
      if (flash) {
        g.fillStyle(0xff3b3b, 0.6 * (1 - (tick - fired) / 6));
        g.fillRect(t.x * TILE - 4, t.y * TILE - 4, TILE + 8, TILE + 8);
      }
      const alpha = r.trapDisarmed.has(t.id) ? 0.2 : r.trapKnown.has(t.id) ? 1 : 0.45;
      this.drawMarker(`trap-${t.id}`, t.x, t.y, d.glyph, d.color, alpha);
    }
    for (const l of f.loot) {
      if (r.lootTaken.has(l.id)) continue;
      const d = LOOT_BY_ID[l.type];
      if (d) this.drawMarker(`loot-${l.id}`, l.x, l.y, d.glyph, d.color);
    }
    for (const c of r.gas) {
      g.fillStyle(0xb5d94a, 0.28);
      g.fillRect((c.x - c.radius) * TILE, (c.y - c.radius) * TILE, (2 * c.radius + 1) * TILE, (2 * c.radius + 1) * TILE);
    }
    // Corpses first, then the living.
    const ents = [...r.entities.values()];
    for (const e of ents) {
      if (e.alive || e.left) continue;
      this.text(`corpse-${e.id}`, this.cx(e.x), this.cy(e.y), '✕', { color: e.side === 'adv' ? '#ff6b6b' : '#7a6f80', size: 14, depth: 11, alpha: 0.8 });
    }
    for (const e of ents) {
      if (!e.alive || e.left) continue;
      const p = r.posOf(e, tick);
      const color = e.side === 'adv' ? CLASS_BY_ID[e.def]?.color ?? '#fff' : e.boss ? BOSS.color : MOB_BY_ID[e.def]?.color ?? '#f55';
      const glyph = e.side === 'adv' ? CLASS_BY_ID[e.def]?.glyph ?? '@' : e.boss ? BOSS.glyph : MOB_BY_ID[e.def]?.glyph ?? 'm';
      const flashing = tick < e.flashUntil;
      this.drawToken(`ent-${e.id}`, p.x, p.y, glyph, flashing ? '#ffffff' : color, {
        r: e.boss ? (e.phase === 2 ? 10 : 9) : 8,
        alpha: e.hidden ? 0.35 : e.collapsed ? 0.3 : 1,
        ring: e.side === 'adv' ? 0xffffff : e.boss ? 0xff0044 : undefined,
      });
      // Status icons: stunned stars, frightened sweat drop.
      const icons = (e.stunned ? '✦' : '') + (e.frightened ? '!' : '');
      if (icons) {
        this.text(`status-${e.id}`, this.cx(p.x) + 9, this.cy(p.y) - 9, icons, {
          color: e.stunned ? '#ffe066' : '#9fd3ff', size: 10, depth: 30,
        });
      }
      // Attack lines
      if (tick - e.attackAt < 3 && e.attackTarget) {
        const tgt = r.entities.get(e.attackTarget);
        if (tgt) {
          const tp = r.posOf(tgt, tick);
          g.lineStyle(2, e.side === 'adv' ? 0xfff3a0 : 0xff5050, 0.9);
          g.lineBetween(this.cx(p.x), this.cy(p.y), this.cx(tp.x), this.cy(tp.y));
        }
      }
      // HP bar when hurt
      if (e.hp < e.maxHp) {
        const w = TILE - 2;
        const bx = p.x * TILE + 1;
        const by = p.y * TILE - 3;
        this.topG.fillStyle(0x000000, 0.7);
        this.topG.fillRect(bx, by, w, 3);
        const k = Math.max(0, e.hp / e.maxHp);
        this.topG.fillStyle(k > 0.5 ? 0x5dff8f : k > 0.25 ? 0xffc94d : 0xff4d4d, 1);
        this.topG.fillRect(bx, by, w * k, 3);
      }
      if (e.bubble && tick < e.bubble.until) {
        this.text(`bubble-${e.id}`, this.cx(p.x), this.cy(p.y) - 20, e.bubble.text, {
          color: '#111111', bg: '#f4f1e8', size: 11, depth: 40,
        });
      }
    }
    for (const x of r.explosions) {
      const k = (tick - x.t) / 8;
      g.fillStyle(0xffa230, 0.7 * (1 - k));
      g.fillCircle(this.cx(x.x), this.cy(x.y), (x.radius + 0.5) * TILE * (0.6 + k));
    }
    r.floaters.forEach((fl, i) => {
      const k = (tick - fl.t) / 12;
      this.text(`float-${i}`, this.cx(fl.x), this.cy(fl.y) - 10 - k * 14, fl.text, { color: fl.color, size: 11, depth: 35, alpha: 1 - k });
    });
  }

  private drawOverlay(): void {
    const g = this.topG;
    if (this.dragRect) {
      const { x0, y0, x1, y1, color } = this.dragRect;
      const ax = Math.min(x0, x1);
      const ay = Math.min(y0, y1);
      const w = Math.abs(x1 - x0) + 1;
      const h = Math.abs(y1 - y0) + 1;
      g.fillStyle(color, 0.25);
      g.fillRect(ax * TILE, ay * TILE, w * TILE, h * TILE);
      g.lineStyle(2, color, 0.9);
      g.strokeRect(ax * TILE, ay * TILE, w * TILE, h * TILE);
      this.text('drag-size', (ax + w / 2) * TILE, (ay + h / 2) * TILE, `${w}×${h}`, { size: 12, bg: '#000000aa' });
    } else if (this.hover && this.mode === 'build') {
      g.lineStyle(2, 0xffffff, 0.6);
      g.strokeRect(this.hover.x * TILE, this.hover.y * TILE, TILE, TILE);
    }
  }
}
