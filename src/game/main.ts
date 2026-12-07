// Browser entry: wires the season state, the builder tools, playback and the HTML panels.
import Phaser from 'phaser';
import {
  BOSS, CLASS_BY_ID, LOOT, LOOT_BY_ID, MOB_BY_ID, MOBS, MODS, TRAIT_BY_ID, TRAP_BY_ID, TRAPS,
  type Behavior,
} from '../sim/content';
import {
  budgetFor, CONTRACT_TARGET, EPISODES, isSeasonOver, newSeason, playEpisode, sponsorOf, unlock,
  type EpisodeReport, type Season,
} from '../sim/campaign';
import {
  emptyFloor, FLOOR, floorCost, idx, inBounds, isFloor, nextId, occupant, removeAt, starterFloor,
  TILE_COST, upkeepCost, validateFloor, WALL,
} from '../sim/floor';
import { displayName, type AdventurerSpec } from '../sim/party';
import { hashSeed } from '../sim/rng';
import { scoreRun } from '../sim/scoring';
import { runSim, TICKS_PER_SECOND } from '../sim/sim';
import { MOB_GROWTH } from '../sim/tuning';
import { MapScene, TILE } from './MapScene';
import { Replay } from './replay';
import { Tutorial } from './tutorial';

// ---------------------------------------------------------------------------
// State

type Phase = 'build' | 'watch';
let season: Season = newSeason(Math.floor(Math.random() * 1e9));
let phase: Phase = 'build';
let tool = 'dig';
let behavior: Behavior | 'default' = 'default';
let dragStart: { x: number; y: number } | null = null;
let replay: Replay | null = null;
let report: EpisodeReport | null = null;
let playing = false;
let speed = 1;
let tick = 0;
let threat: string | null = null;
let screen: 'none' | 'recap' | 'shop' | 'final' = 'none';

const $ = (id: string) => document.getElementById(id)!;
const left = $('left');
const right = $('right');
const overlay = $('overlay');
const tooltip = $('tooltip');

const scene = new MapScene();
new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  width: 32 * TILE,
  height: 32 * TILE,
  backgroundColor: '#0d0b12',
  scene: [scene],
  banner: false,
});
scene.floor = season.floor;
scene.getTick = () => tick;

// ---------------------------------------------------------------------------
// Tools

interface ToolDef { id: string; label: string; glyph: string; color: string; cost?: number; unlockCost?: number; locked?: boolean; info: string; rect?: boolean }

function toolDefs(): { group: string; tools: ToolDef[] }[] {
  const locked = (id: string) => !season.unlocked.includes(id);
  return [
    { group: 'Layout', tools: [
      { id: 'dig', label: 'Dig room', glyph: '▢', color: '#c9b8e0', rect: true, info: `Drag to dig a room or corridor. ${TILE_COST} BP per tile.` },
      { id: 'wall', label: 'Fill wall', glyph: '■', color: '#6f6280', rect: true, info: 'Drag to fill tiles back in. Removes anything on them.' },
      { id: 'entrance', label: 'Entrance', glyph: 'E', color: '#5dff8f', info: 'Where the party enters, and where they retreat to.' },
      { id: 'exit', label: 'Exit', glyph: 'X', color: '#ffd700', info: 'The way out. Escaping here is a full clear.' },
      { id: 'boss', label: BOSS.name, glyph: BOSS.glyph, color: BOSS.color, cost: BOSS.cost, info: `${BOSS.flavor} ${BOSS.hp} HP, 2 phases: at half health it summons goblins and starts slamming.` },
      { id: 'erase', label: 'Remove item', glyph: '⌫', color: '#ff8080', info: 'Click to remove a mob, trap, loot or marker. Right-click does this with any tool.' },
    ] },
    { group: 'Room modifiers', tools: [
      ...MODS.map((m) => ({ id: `mod:${m.id}`, label: m.name, glyph: '░', color: m.id === 'dark' ? '#777' : m.color, rect: true, info: `${m.flavor} ${m.cost} BP per tile.` })),
      { id: 'mod:none', label: 'Clear mod', glyph: '·', color: '#aaa', rect: true, info: 'Drag to remove room modifiers.' },
    ] },
    { group: 'Mobs', tools: MOBS.map((m) => ({
      id: `mob:${m.id}`, label: m.name, glyph: m.glyph, color: m.color, cost: m.cost, unlockCost: m.unlockCost, locked: locked(m.id),
      info: `${m.flavor}<br><span class="muted">${m.role}, ${m.hp} HP, ${m.dmg[0]}-${m.dmg[1]} dmg, range ${m.range}, default ${m.behavior}. Upkeep ${m.upkeep}.</span>${m.trickText ? `<br><b>${m.trickText}</b>` : ''}`,
    })) },
    { group: 'Traps', tools: TRAPS.map((t) => ({
      id: `trap:${t.id}`, label: t.name, glyph: t.glyph, color: t.color, cost: t.cost, unlockCost: t.unlockCost, locked: locked(t.id),
      info: `${t.flavor}<br><span class="muted">${t.dmg[1] ? `${t.dmg[0]}-${t.dmg[1]} dmg, ` : ''}detect DC ${t.detectDC}, rearms in ${t.rearmTicks / 10}s. Upkeep ${t.upkeep}.</span>`,
    })) },
    { group: 'Loot and artifacts', tools: LOOT.map((l) => ({
      id: `loot:${l.id}`, label: l.name, glyph: l.glyph, color: l.color, cost: l.cost, unlockCost: l.unlockCost, locked: locked(l.id),
      info: `${l.flavor}<br><span class="muted">Lure ${l.lure}. Worth ${Math.round(l.value / 2)} Essence if nobody takes it.${modsText(l.mods)}</span>`,
    })) },
  ];
}

function modsText(m: object): string {
  const parts = Object.entries(m as Record<string, number>).filter(([, v]) => v).map(([k, v]) => `${k} ${v > 0 ? '+' : ''}${v}`);
  return parts.length ? ` Wearer: ${parts.join(', ')}.` : '';
}

function findTool(id: string): ToolDef | undefined {
  for (const g of toolDefs()) for (const t of g.tools) if (t.id === id) return t;
  return undefined;
}

// ---------------------------------------------------------------------------
// Map input

scene.handlers = {
  down(x, y, rightClick) {
    if (phase !== 'build' || !inBounds(season.floor, x, y)) return;
    if (rightClick) { removeAt(season.floor, x, y); changed(); return; }
    const t = findTool(tool);
    if (t?.rect) { dragStart = { x, y }; updateDrag(x, y); return; }
    applyPointTool(x, y);
  },
  move(x, y) {
    if (dragStart) updateDrag(x, y);
    showTooltip(x, y);
  },
  up(x, y) {
    if (!dragStart) return;
    const x0 = Math.max(0, Math.min(dragStart.x, x));
    const y0 = Math.max(0, Math.min(dragStart.y, y));
    const x1 = Math.min(season.floor.width - 1, Math.max(dragStart.x, x));
    const y1 = Math.min(season.floor.height - 1, Math.max(dragStart.y, y));
    dragStart = null;
    scene.dragRect = null;
    applyRectTool(x0, y0, x1, y1);
  },
  leave() {
    tooltip.hidden = true;
  },
};

function updateDrag(x: number, y: number): void {
  if (!dragStart) return;
  const color = tool === 'wall' ? 0xff6b6b : tool.startsWith('mod:') ? 0x6fa8ff : 0xffd166;
  scene.dragRect = { x0: dragStart.x, y0: dragStart.y, x1: x, y1: y, color };
}

function applyRectTool(x0: number, y0: number, x1: number, y1: number): void {
  const f = season.floor;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = idx(f, x, y);
      if (tool === 'dig') f.tiles[i] = FLOOR;
      else if (tool === 'wall') { f.tiles[i] = WALL; f.mods[i] = 0; removeAt(f, x, y); }
      else if (tool.startsWith('mod:') && f.tiles[i] === FLOOR) {
        const id = tool.slice(4);
        f.mods[i] = id === 'none' ? 0 : MODS.find((m) => m.id === id)?.code ?? 0;
      }
    }
  }
  changed();
}

function applyPointTool(x: number, y: number): void {
  const f = season.floor;
  if (tool === 'erase') { removeAt(f, x, y); return changed(); }
  if (!isFloor(f, x, y)) return flash('Dig a room there first.');
  const occ = occupant(f, x, y);
  const [kind, id] = tool.includes(':') ? tool.split(':') : [tool, ''];
  if (kind === 'entrance' || kind === 'exit' || kind === 'boss') {
    if (occ && occ !== kind) removeAt(f, x, y);
    f[kind] = { x, y };
    return changed();
  }
  if (occ) return flash('That tile is taken. Right-click to clear it.');
  if (!season.unlocked.includes(id)) return flash('Locked. Unlock it with Essence between episodes.');
  if (kind === 'mob') {
    const def = MOB_BY_ID[id];
    f.mobs.push({ id: nextId(f, 'm'), type: id, x, y, behavior: behavior === 'default' ? def.behavior : behavior });
  } else if (kind === 'trap') {
    f.traps.push({ id: nextId(f, 't'), type: id, x, y });
  } else if (kind === 'loot') {
    f.loot.push({ id: nextId(f, 'l'), type: id, x, y });
  }
  changed();
}

function changed(): void {
  scene.floorDirty = true;
  threat = null;
  renderBuildRight();
  renderStats();
}

let flashTimer = 0;
function flash(msg: string): void {
  const el = document.getElementById('flash');
  if (el) {
    el.textContent = msg;
    el.style.opacity = '1';
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => (el.style.opacity = '0'), 1800);
  }
}

function showTooltip(x: number, y: number): void {
  const f = season.floor;
  if (!inBounds(f, x, y)) { tooltip.hidden = true; return; }
  let html = '';
  if (phase === 'watch' && replay) {
    for (const e of replay.entities.values()) {
      if (e.x === x && e.y === y && e.alive && !e.left) {
        html = `<b>${e.name}</b><br>${e.hp}/${e.maxHp} HP`;
        if (e.side === 'adv') {
          const spec = season.history.at(-1)?.party.find((p) => p.id === e.id) ?? report?.party.find((p) => p.id === e.id);
          if (spec) html += `<br>${CLASS_BY_ID[spec.cls].name}, ${spec.traits.map((t) => TRAIT_BY_ID[t].name).join(', ')}`;
        }
      }
    }
  }
  if (!html) {
    const m = f.mobs.find((p) => p.x === x && p.y === y);
    const t = f.traps.find((p) => p.x === x && p.y === y);
    const l = f.loot.find((p) => p.x === x && p.y === y);
    if (m) html = `<b>${MOB_BY_ID[m.type].name}</b> (${m.behavior})`;
    else if (t) html = `<b>${TRAP_BY_ID[t.type].name}</b><br>${TRAP_BY_ID[t.type].flavor}`;
    else if (l) html = `<b>${LOOT_BY_ID[l.type].name}</b><br>${LOOT_BY_ID[l.type].flavor}`;
    else if (f.boss && f.boss.x === x && f.boss.y === y) html = `<b>${BOSS.name}</b><br>${BOSS.flavor}`;
    else if (f.entrance && f.entrance.x === x && f.entrance.y === y) html = '<b>Entrance</b>';
    else if (f.exit && f.exit.x === x && f.exit.y === y) html = '<b>Exit</b>';
    const mod = f.mods[idx(f, x, y)];
    if (mod && f.tiles[idx(f, x, y)] === FLOOR) html += `${html ? '<br>' : ''}<span class="muted">${MODS.find((d) => d.code === mod)?.name} tile</span>`;
  }
  if (!html) { tooltip.hidden = true; return; }
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  tooltip.style.left = `${Math.min(x * TILE + 24, 640 - 250)}px`;
  tooltip.style.top = `${Math.min(y * TILE + 8, 600)}px`;
}

// ---------------------------------------------------------------------------
// Panels

function renderStats(): void {
  const cost = floorCost(season.floor).total;
  const ep = phase === 'watch' && report ? report.episode : Math.min(season.episode, EPISODES);
  $('stats').innerHTML = `
    <span class="stat">Episode <b>${ep}</b> / ${EPISODES}</span>
    <span class="stat">Season ratings <b>${season.ratingsTotal}</b> / ${CONTRACT_TARGET}</span>
    <span class="stat">Essence <b>${season.essence}</b></span>
    ${phase === 'build' ? `<span class="stat">BP <b>${cost}</b> / ${budgetFor(season.episode)}</span>` : ''}`;
}

function advCard(a: AdventurerSpec, live?: { hp: number; maxHp: number; status: string; items: number; effects?: string[] }): string {
  const cls = CLASS_BY_ID[a.cls];
  const hpPct = live ? Math.max(0, (100 * live.hp) / live.maxHp) : 100;
  const status = live?.status ?? '';
  return `<div class="card adv ${status === 'died' ? 'dead' : ''}">
    <div class="token" style="background:${cls.color}">${cls.glyph}</div>
    <div>
      <div><b>${displayName(a)}</b> <span class="muted small">L${a.level} ${cls.name}</span>
        ${status ? `<span class="status ${status}">${status.toUpperCase()}</span>` : ''}
        ${(live?.effects ?? []).map((s) => `<span class="status effect">${s.toUpperCase()}</span>`).join('')}</div>
      <div class="traits">${a.traits.map((t) => `<span title="${TRAIT_BY_ID[t].flavor}">${TRAIT_BY_ID[t].name}</span>`).join('')}
        ${a.survived ? `<span title="Survived ${a.survived} episode(s)">★ returning</span>` : ''}
        ${a.fears.length ? `<span title="Fears ${a.fears.map((f) => MOB_BY_ID[f]?.name ?? f).join(', ')}">scarred</span>` : ''}
        ${a.gear.length ? `<span title="${a.gear.map((g) => LOOT_BY_ID[g]?.name).join(', ')}">${a.gear.length} artifact(s)</span>` : ''}
        ${live?.items ? `<span>+${live.items} loot</span>` : ''}</div>
      ${live ? `<div class="hpbar"><div style="width:${hpPct}%;background:${hpPct > 50 ? 'var(--good)' : hpPct > 25 ? 'var(--drama)' : 'var(--bad)'}"></div></div>
      <div class="small muted">${live.hp}/${live.maxHp} HP</div>` : ''}
    </div></div>`;
}

function renderBuildLeft(): void {
  const sponsor = sponsorOf(season);
  left.innerHTML = `
    <h2>Episode ${season.episode} brief</h2>
    <div class="small muted">The Syndicate announces tonight's contestants:</div>
    ${season.episode > 1 ? `<div class="small muted">Monsters are level ${season.episode}: +${Math.round(100 * MOB_GROWTH.hpPerEpisode * (season.episode - 1))}% HP, +${MOB_GROWTH.atkPerEpisode * (season.episode - 1)} to hit.</div>` : ''}
    <div style="margin-top:6px">${season.party.map((a) => advCard(a)).join('')}</div>
    <div class="card sponsor"><b>Sponsor objective</b><br>${sponsor.text}<br><span class="muted small">+25 Essence and +5 ratings if met.</span></div>
    <h2>Build tools</h2>
    <div class="row small" style="margin-bottom:6px">Mob behavior:
      <select id="behavior">
        ${['default', 'guard', 'patrol', 'ambush'].map((b) => `<option value="${b}" ${b === behavior ? 'selected' : ''}>${b}</option>`).join('')}
      </select>
    </div>
    ${toolDefs().map((g) => `
      <div class="small muted" style="margin:8px 0 4px">${g.group}</div>
      <div class="palette">${g.tools.map((t) => `
        <button data-tool="${t.id}" class="${t.id === tool ? 'active' : ''} ${t.locked ? 'locked' : ''}" title="${t.label}">
          <span class="g" style="color:${t.color}">${t.glyph}</span>${t.label.length > 15 ? t.label.slice(0, 14) + '…' : t.label}
          <span class="c">${t.locked ? `🔒${t.unlockCost}` : t.cost !== undefined ? t.cost : ''}</span>
        </button>`).join('')}</div>`).join('')}`;
  left.querySelectorAll<HTMLButtonElement>('button[data-tool]').forEach((b) =>
    b.addEventListener('click', () => {
      tool = b.dataset.tool!;
      renderBuildLeft();
      renderBuildRight();
    }),
  );
  ($('behavior') as HTMLSelectElement).addEventListener('change', (e) => {
    behavior = (e.target as HTMLSelectElement).value as Behavior | 'default';
  });
}

function renderBuildRight(): void {
  if (phase !== 'build') return;
  const budget = budgetFor(season.episode);
  const c = floorCost(season.floor);
  const v = validateFloor(season.floor, budget);
  const t = findTool(tool);
  const pct = Math.min(100, (100 * c.total) / budget);
  right.innerHTML = `
    <h2>Selected tool</h2>
    <div class="card"><b>${t?.label ?? tool}</b>${t?.cost !== undefined ? ` <span class="muted">${t.cost} BP</span>` : ''}<br><span class="small">${t?.info ?? ''}</span></div>
    <div id="flash" class="small" style="color:var(--drama);min-height:18px;transition:opacity .4s;opacity:0"></div>
    <h2>Budget</h2>
    <div class="budget ${c.total > budget ? 'over' : ''}"><div style="width:${pct}%"></div></div>
    <div class="small">${c.total} of ${budget} BP · layout ${c.tiles + c.mods}, mobs ${c.mobs + c.boss}, traps ${c.traps}, loot ${c.loot}</div>
    <div class="small muted">Upkeep after the episode: ${upkeepCost(season.floor)} Essence</div>
    <h2>Validity</h2>
    ${v.ok ? '<div class="ok">✓ Floor is valid.</div>' : `<ul class="problems">${v.problems.map((p) => `<li>${p}</li>`).join('')}</ul>`}
    <h2>Threat estimate</h2>
    <div class="small muted">Runs 12 test episodes against tonight's party with different dice.</div>
    <div id="threat" class="card small">${threat ?? 'Not run yet.'}</div>
    <div class="row"><button id="btn-threat" ${v.ok ? '' : 'disabled'}>Estimate threat</button></div>
    <h2>Floor</h2>
    <div class="row"><button id="btn-starter">Reset to starter floor</button><button id="btn-clear">Clear everything</button></div>
    <div style="margin-top:18px"><button id="btn-start" class="primary" style="width:100%;padding:10px" ${v.ok ? '' : 'disabled'}>▶ Start episode ${season.episode}</button></div>
    <p class="small muted">Drag to dig. Click to place. Right-click removes. Space toggles play while watching.</p>`;
  $('btn-threat').addEventListener('click', estimateThreat);
  $('btn-starter').addEventListener('click', () => { season.floor = starterFloor(); scene.floor = season.floor; changed(); });
  $('btn-clear').addEventListener('click', () => { season.floor = emptyFloor(); scene.floor = season.floor; changed(); });
  $('btn-start').addEventListener('click', startEpisode);
}

function estimateThreat(): void {
  $('threat').textContent = 'Running…';
  setTimeout(() => {
    const runs = 12;
    let deaths = 0;
    let advs = 0;
    let boss = 0;
    let rating = 0;
    for (let i = 0; i < runs; i++) {
      const r = runSim({ floor: season.floor, party: season.party, seed: hashSeed('threat', season.seed, season.episode, i), episode: season.episode });
      deaths += r.outcomes.filter((o) => o.result === 'died').length;
      advs += season.party.length;
      if (r.bossKilled) boss++;
      rating += scoreRun(r, Object.fromEntries(season.party.map((p) => [p.id, p.name]))).total;
    }
    const k = deaths / advs;
    const label = k < 0.2 ? 'Pushover' : k < 0.35 ? 'Too soft' : k < 0.65 ? 'Good show' : k < 0.85 ? 'Deadly' : 'Massacre';
    threat = `<b>${label}</b>: about ${Math.round(100 * k)}% of the party dies. Boss killed in ${Math.round((100 * boss) / runs)}% of runs. Expected ratings ≈ ${Math.round(rating / runs)}.<br><span class="muted">The show wants about half the party dead.</span>`;
    $('threat').innerHTML = threat;
  }, 20);
}

// ---------------------------------------------------------------------------
// Episode playback

function startEpisode(): void {
  const v = validateFloor(season.floor, budgetFor(season.episode));
  if (!v.ok) return;
  report = playEpisode(season);
  replay = new Replay(report.result.events, report.floor, report.ratings.items);
  phase = 'watch';
  tick = 0;
  playing = true;
  scene.mode = 'watch';
  scene.replay = replay;
  scene.floor = report.floor;
  scene.floorDirty = true;
  overlay.hidden = true;
  renderWatchRight();
  renderWatchLeft();
  renderStats();
  // During the replay, show the season total from before this episode.
  $('stats').querySelector('.stat:nth-child(2) b')!.textContent = String(season.ratingsTotal - report.ratings.total);
}

function renderWatchRight(): void {
  right.innerHTML = `
    <h2>Playback</h2>
    <div class="row">
      <button id="btn-play">${playing ? '❚❚ Pause' : '▶ Play'}</button>
      ${[1, 2, 4, 8].map((s) => `<button data-speed="${s}" class="${s === speed ? 'active' : ''}">${s}×</button>`).join('')}
      <button id="btn-skip">⏭ End</button>
    </div>
    <input id="timeline" class="timeline" type="range" min="0" max="${replay!.endTick}" value="0" />
    <div id="clock" class="small muted"></div>
    <h2>Audience</h2>
    <div class="meter"><div id="hype" style="width:15%"></div></div>
    <div class="small" style="margin-top:4px">Episode ratings: <b id="ep-ratings">0</b> · plan: <span id="plan"></span></div>
    <h2>Broadcast log</h2>
    <div id="log" class="log"></div>`;
  $('btn-play').addEventListener('click', togglePlay);
  $('btn-skip').addEventListener('click', () => { tick = replay!.endTick; });
  right.querySelectorAll<HTMLButtonElement>('button[data-speed]').forEach((b) =>
    b.addEventListener('click', () => {
      speed = Number(b.dataset.speed);
      right.querySelectorAll('button[data-speed]').forEach((x) => x.classList.toggle('active', x === b));
    }),
  );
  $('timeline').addEventListener('input', (e) => {
    tick = Number((e.target as HTMLInputElement).value);
  });
}

function togglePlay(): void {
  if (phase !== 'watch' || !replay) return;
  if (replay.done) { tick = 0; }
  playing = !playing;
  $('btn-play').textContent = playing ? '❚❚ Pause' : '▶ Play';
}

let lastLogLen = -1;
let lastLeftRender = 0;
function updateWatchPanels(): void {
  if (!replay) return;
  ($('timeline') as HTMLInputElement).value = String(Math.floor(tick));
  $('clock').textContent = `${(tick / TICKS_PER_SECOND).toFixed(1)}s / ${(replay.endTick / TICKS_PER_SECOND).toFixed(1)}s`;
  $('hype').style.width = `${replay.hypeAt(tick)}%`;
  $('ep-ratings').textContent = String(replay.ratingsAt(tick));
  $('plan').textContent = replay.plan;
  if (replay.log.length !== lastLogLen) {
    lastLogLen = replay.log.length;
    $('log').innerHTML = replay.log.slice(-120).map((l) =>
      `<div class="l ${l.tone}"><span class="t">${(l.t / 10).toFixed(1)}</span>${escapeHtml(l.text)}</div>`).join('');
  }
  const now = performance.now();
  if (now - lastLeftRender > 150) { lastLeftRender = now; renderWatchLeft(); }
}

function renderWatchLeft(): void {
  if (!replay || !report) return;
  left.innerHTML = `<h2>The party</h2>${report.party.map((a) => {
    const e = replay!.entities.get(a.id);
    const status = !e ? '' : !e.alive ? 'died' : e.left ?? '';
    const effects = e && e.alive && !e.left ? [e.stunned && 'stunned', e.frightened && 'frightened'].filter((x): x is string => !!x) : [];
    return advCard(a, e ? { hp: e.hp, maxHp: e.maxHp, status, items: e.items, effects } : undefined);
  }).join('')}
  <div class="card sponsor small"><b>Sponsor:</b> ${report.sponsor.text}</div>
  <h2>Legend</h2>
  <div class="small muted">White ring: adventurer. Faded token: hidden ambusher. Dim trap: not yet found by the party. ✕: a corpse. ✦: stunned. !: frightened. Faded bones: a skeleton about to reassemble.</div>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

// ---------------------------------------------------------------------------
// Recap, unlock shop, season end

function showRecap(): void {
  if (!report) return;
  const r = report;
  const outcomeText = (o: (typeof r.result.outcomes)[number]) =>
    o.result === 'died' ? `died to ${replay?.names[o.cause ?? ''] ?? o.cause}` : o.result === 'escaped' ? 'escaped through the exit' : o.result === 'retreated' ? 'retreated out the entrance' : 'dragged out at the time limit';
  const highlights = r.ratings.items;
  overlay.innerHTML = `
    <h1>Episode ${r.episode} recap</h1>
    <div class="muted">${r.result.bossKilled ? 'The Monarch fell on camera.' : 'The Monarch survives to scream another day.'} Episode length ${(r.result.ticks / 10).toFixed(0)}s.</div>
    <table class="recap"><tr><th>Adventurer</th><th>Outcome</th><th>Kills</th><th>Loot</th></tr>
      ${r.result.outcomes.map((o) => `<tr><td>${o.name}</td><td class="status ${o.result}">${outcomeText(o)}</td><td>${o.kills}</td><td>${o.items.map((i) => LOOT_BY_ID[i]?.name ?? i).join(', ') || '-'}</td></tr>`).join('')}
    </table>
    <div class="row" style="gap:30px;align-items:flex-start">
      <div style="flex:1">
        <h2>Ratings</h2>
        <table class="recap">${highlights.map((h) => `<tr><td>${(h.t / 10).toFixed(0)}s</td><td>${escapeHtml(h.label)}</td><td class="pts ${h.points >= 0 ? 'pos' : 'neg'}">${h.points > 0 ? '+' : ''}${h.points}</td></tr>`).join('')}
        <tr><th></th><th>Episode total</th><th>${r.ratings.total}</th></tr></table>
      </div>
      <div style="width:220px">
        <h2>Essence</h2>
        <table class="recap">
          <tr><td>Deaths</td><td>+${r.essence.deaths}</td></tr>
          <tr><td>Unclaimed loot</td><td>+${r.essence.unclaimedLoot}</td></tr>
          <tr><td>Sponsor ${r.sponsorMet ? '✓' : '✗'}</td><td>+${r.essence.sponsor}</td></tr>
          <tr><td>Upkeep</td><td>-${r.upkeep}</td></tr>
          <tr><th>Balance</th><th>${season.essence}</th></tr>
        </table>
      </div>
    </div>
    <div class="row"><button id="btn-rewatch">↺ Watch again</button><button id="btn-continue" class="primary">Continue</button></div>`;
  overlay.hidden = false;
  screen = 'recap';
  renderStats();
  $('btn-rewatch').addEventListener('click', () => { overlay.hidden = true; screen = 'none'; tick = 0; playing = true; renderWatchRight(); });
  $('btn-continue').addEventListener('click', () => (isSeasonOver(season) ? showFinal() : showShop()));
}

function showShop(): void {
  const lockedDefs = [...MOBS, ...TRAPS, ...LOOT].filter((d) => !season.unlocked.includes(d.id));
  const survivors = season.roster;
  screen = 'shop';
  overlay.innerHTML = `
    <h1>Between episodes</h1>
    <div class="muted">Spend Essence on new toys. Your floor carries over to the next episode, and the budget grows to ${budgetFor(season.episode)} BP.</div>
    <h2>Unlocks · Essence: <b style="color:var(--gold)">${season.essence}</b></h2>
    ${lockedDefs.length ? lockedDefs.map((d) => `<div class="card row" style="justify-content:space-between">
      <div><b>${d.name}</b> <span class="muted small">${d.flavor}</span></div>
      <button data-unlock="${d.id}" ${season.essence >= d.unlockCost ? '' : 'disabled'}>Unlock ${d.unlockCost}</button></div>`).join('') : '<div class="muted">Everything is unlocked.</div>'}
    <h2>Coming back</h2>
    ${survivors.length ? survivors.slice(0, 5).map((a) => advCard(a)).join('') : '<div class="muted">Nobody survived to return. Fresh faces next time.</div>'}
    <div class="row" style="margin-top:12px"><button id="btn-next" class="primary">Build episode ${season.episode}</button></div>`;
  overlay.querySelectorAll<HTMLButtonElement>('button[data-unlock]').forEach((b) =>
    b.addEventListener('click', () => { unlock(season, b.dataset.unlock!); renderStats(); showShop(); }),
  );
  $('btn-next').addEventListener('click', backToBuild);
}

function showFinal(): void {
  const renewed = season.ratingsTotal >= CONTRACT_TARGET;
  screen = 'final';
  overlay.innerHTML = `
    <h1>Season over</h1>
    <div class="big">${season.ratingsTotal} <span class="muted" style="font-size:14px">ratings of ${CONTRACT_TARGET} needed</span></div>
    <p>${renewed ? 'The Syndicate renews your contract. The audience demands a deeper floor. (Next floors are not in this prototype.)' : 'Contract cancelled. The Syndicate thanks you for your service and has already hired your replacement.'}</p>
    <table class="recap"><tr><th>Episode</th><th>Party</th><th>Deaths</th><th>Ratings</th><th>Sponsor</th></tr>
      ${season.history.map((h) => `<tr><td>${h.episode}</td><td>${h.party.length}</td><td>${h.result.outcomes.filter((o) => o.result === 'died').length}</td><td>${h.ratings.total}</td><td>${h.sponsorMet ? '✓' : '✗'}</td></tr>`).join('')}
    </table>
    <button id="btn-new" class="primary">New season</button>`;
  $('btn-new').addEventListener('click', () => {
    season = newSeason(Math.floor(Math.random() * 1e9));
    backToBuild();
  });
}

function backToBuild(): void {
  phase = 'build';
  playing = false;
  replay = null;
  report = null;
  threat = null;
  scene.mode = 'build';
  scene.replay = null;
  scene.floor = season.floor;
  scene.floorDirty = true;
  overlay.hidden = true;
  screen = 'none';
  renderBuildLeft();
  renderBuildRight();
  renderStats();
}

// ---------------------------------------------------------------------------
// Main loop

let last = performance.now();
let recapShown = false;
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (phase === 'watch' && replay) {
    if (playing) tick = Math.min(replay.endTick, tick + dt * TICKS_PER_SECOND * speed);
    replay.seek(tick);
    updateWatchPanels();
    if (replay.done && playing) {
      playing = false;
      $('btn-play').textContent = '▶ Play';
      if (!recapShown) { recapShown = true; setTimeout(showRecap, 600); }
    }
    if (!replay.done) recapShown = false;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && phase === 'watch') { e.preventDefault(); togglePlay(); }
});

backToBuild();

const tutorial = new Tutorial(() => ({
  phase,
  screen,
  tool,
  trapCount: season.floor.traps.length,
  threatRun: threat !== null,
  overBudget: floorCost(season.floor).total > budgetFor(season.episode),
}));
const tutBtn = document.createElement('button');
tutBtn.id = 'tutorial-btn';
tutBtn.textContent = 'Tutorial';
tutBtn.addEventListener('click', () => tutorial.begin());
$('stats').before(tutBtn);
tutorial.autoStart();
