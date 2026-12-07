// Guided tutorial: a coach card that walks a new player through one full loop
// (brief, build, threat estimate, watch, recap, unlocks). Steps advance on Next,
// or by themselves when the player does the thing the step asks for.

export interface TutorialView {
  phase: 'build' | 'watch';
  screen: 'none' | 'recap' | 'shop' | 'final';
  tool: string;
  trapCount: number;
  threatRun: boolean;
  overBudget: boolean;
}

interface Step {
  title: string;
  text: string | ((v: TutorialView) => string);
  /** CSS selector of the element to point at. */
  target?: string;
  /** If set, the step advances by itself once this is true; otherwise it shows Next. */
  until?: (v: TutorialView, start: TutorialView) => boolean;
}

const STEPS: Step[] = [
  {
    title: 'Welcome, Architect',
    text: 'The Abyssal Broadcasting Syndicate has hired you to build a dungeon floor for its show. Adventurers will try to survive it while the audience watches. You never fight: you build, then you watch. This tour takes about two minutes and one episode.',
  },
  {
    title: "Tonight's contestants",
    text: 'This is the brief. Each adventurer has a class and two personality traits. Traits drive what they do: Greedy ones detour for loot, Cowardly ones run early, Loyal ones stay with their friends. Hover a trait to read it.',
    target: '#left .card.adv',
  },
  {
    title: 'The sponsor',
    text: 'Each episode has a sponsor objective. Meeting it pays extra Essence and ratings, so it is worth building toward.',
    target: '#left .sponsor',
  },
  {
    title: 'Your floor',
    text: 'Episode 1 starts with a starter floor. E is the entrance, X is the exit and M is the boss, The Gutter Monarch. Small letters are mobs, symbols like ^ and ! are traps, and boxes are loot. Hover anything on the map to see what it is.',
    target: '#stage',
  },
  {
    title: 'Pick a trap',
    text: 'Let\'s add something. Click Floor Spikes in the tool palette.',
    target: 'button[data-tool="trap:spikes"]',
    until: (v) => v.tool === 'trap:spikes',
  },
  {
    title: 'Place it',
    text: 'Now click an empty floor tile on the map to place the spikes. Corridors are good spots, because everyone has to walk through them. Right-click removes things, and dragging with Dig room digs new rooms.',
    target: '#stage',
    until: (v, s) => v.trapCount > s.trapCount,
  },
  {
    title: 'Budget and validity',
    text: (v) =>
      'Everything costs Build Points (BP), and the budget grows each episode. The floor must also connect the entrance, boss and exit, or you can\'t start.' +
      (v.overBudget ? ' You are over budget now: right-click something on the map to remove it.' : ''),
    target: '#right .budget',
  },
  {
    title: 'Check the threat',
    text: 'Click Estimate threat. It runs 12 test episodes against tonight\'s party. The show wants about half the party dead: kill everyone and it\'s boring, kill no one and it\'s worse.',
    target: '#btn-threat',
    until: (v) => v.threatRun,
  },
  {
    title: 'Roll the cameras',
    text: (v) => (v.overBudget ? 'You are over budget. Right-click something on the map to remove it, then click Start episode.' : 'Happy with it? Click Start episode.'),
    target: '#btn-start',
    until: (v) => v.phase === 'watch',
  },
  {
    title: 'Watch the show',
    text: 'From here on it\'s out of your hands. Use these controls to pause, change speed from 1x to 8x, or drag the timeline to rewind. Space also pauses.',
    target: '#right .row',
  },
  {
    title: 'The audience',
    text: 'The meter shows how excited the audience is. Ratings come from drama: close calls, betrayals, combo kills and long boss fights. Long quiet stretches cost you ratings.',
    target: '.meter',
  },
  {
    title: 'The party',
    text: 'Follow each adventurer\'s health here. The broadcast log on the right says what they do and why. Let the episode play out, or click End to skip.',
    target: '#left',
    until: (v) => v.screen === 'recap',
  },
  {
    title: 'The recap',
    text: 'Every rating point is listed with what earned it. Essence comes from deaths, loot nobody took and the sponsor, minus upkeep for your mobs and traps. Click Continue.',
    target: '#overlay',
    until: (v) => v.screen === 'shop' || v.screen === 'final',
  },
  {
    title: 'Between episodes',
    text: 'Spend Essence to unlock new mobs, traps and artifacts. Survivors come back next time a level higher, with a nickname and a fear of whatever killed their friends. Click Build episode 2 when you\'re ready.',
    target: '#overlay',
    until: (v) => v.phase === 'build' && v.screen === 'none',
  },
  {
    title: "You're on your own",
    text: 'Five episodes make a season. Reach the ratings target in the top bar to renew your contract. Parties get stronger each episode, so keep building. You can replay this tour from the Tutorial button at the top.',
    target: '#tutorial-btn',
  },
];

const DONE_KEY = 'dm-tutorial-done';

export class Tutorial {
  private step = -1;
  private start!: TutorialView;
  private card: HTMLDivElement;
  private timer = 0;
  private lastHtml = '';

  constructor(private view: () => TutorialView) {
    this.card = document.createElement('div');
    this.card.id = 'tutorial';
    this.card.hidden = true;
    document.body.appendChild(this.card);
    window.addEventListener('resize', () => this.place());
  }

  /** Start on first visit only. */
  autoStart(): void {
    let done = false;
    try { done = localStorage.getItem(DONE_KEY) === '1'; } catch { /* storage may be off */ }
    if (!done) this.begin();
  }

  begin(): void {
    this.go(0);
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.poll(), 200);
  }

  get active(): boolean {
    return this.step >= 0;
  }

  stop(): void {
    this.step = -1;
    clearInterval(this.timer);
    this.card.hidden = true;
    document.querySelectorAll('.tut-target').forEach((e) => e.classList.remove('tut-target'));
    try { localStorage.setItem(DONE_KEY, '1'); } catch { /* storage may be off */ }
  }

  private go(n: number): void {
    if (n >= STEPS.length) return this.stop();
    this.step = n;
    this.start = this.view();
    this.render();
  }

  private poll(): void {
    if (this.step < 0) return;
    const s = STEPS[this.step];
    const v = this.view();
    if (s.until?.(v, this.start)) return this.go(this.step + 1);
    // Panels re-render often; re-apply the highlight and refresh live text.
    this.render();
  }

  private render(): void {
    const s = STEPS[this.step];
    const v = this.view();
    const text = typeof s.text === 'function' ? s.text(v) : s.text;
    const last = this.step === STEPS.length - 1;
    const html = `
      <div class="tut-head"><span class="tut-count">${this.step + 1} / ${STEPS.length}</span><b>${s.title}</b></div>
      <p>${text}</p>
      <div class="tut-actions">
        <button class="tut-skip" type="button">${last ? 'Close' : 'Skip tutorial'}</button>
        ${s.until ? '<span class="tut-wait">Waiting for you…</span>' : `<button class="tut-next primary" type="button">${last ? 'Done' : 'Next'}</button>`}
      </div>`;
    if (this.lastHtml !== html) {
      this.lastHtml = html;
      this.card.innerHTML = html;
      this.card.querySelector('.tut-skip')!.addEventListener('click', () => this.stop());
      this.card.querySelector('.tut-next')?.addEventListener('click', () => this.go(this.step + 1));
    }
    this.card.hidden = false;
    document.querySelectorAll('.tut-target').forEach((e) => e.classList.remove('tut-target'));
    const target = s.target ? document.querySelector(s.target) : null;
    target?.classList.add('tut-target');
    this.place(target);
  }

  private place(target?: Element | null): void {
    if (this.card.hidden) return;
    const s = STEPS[this.step];
    target ??= s?.target ? document.querySelector(s.target) : null;
    const cw = this.card.offsetWidth;
    const ch = this.card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let x = (vw - cw) / 2;
    let y = (vh - ch) / 2;
    if (target) {
      const r = target.getBoundingClientRect();
      const big = r.width > 400 && r.height > 400;
      if (big) {
        // Big targets (the map, the recap): sit at their bottom edge, inside.
        x = r.left + (r.width - cw) / 2;
        y = r.bottom - ch - 12;
      } else if (r.right + 12 + cw < vw) {
        x = r.right + 12;
        y = r.top;
      } else if (r.left - 12 - cw > 0) {
        x = r.left - 12 - cw;
        y = r.top;
      } else {
        x = r.left;
        y = r.bottom + 12;
      }
    }
    x = Math.max(8, Math.min(vw - cw - 8, x));
    y = Math.max(8, Math.min(vh - ch - 8, y));
    this.card.style.left = `${x}px`;
    this.card.style.top = `${y}px`;
  }
}
