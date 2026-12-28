import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';

// ============================================================================
// Pure Opaque-Box Domain Types & RULES.md Oracle (Zero src/ imports)
// ============================================================================

export type Suit = 'spades' | 'hearts' | 'diamonds' | 'clubs';
export type Trump = Suit | 'NT';
export type Seat = 0 | 1 | 2 | 3;
export type GameMode = 'up' | 'down';

export interface ParsedCard {
  readonly id: string;
  readonly testId: string;
  readonly suit: Suit;
  readonly rank: number;
}

export interface E2EGameSettings {
  suitHierarchyEnabled: boolean;
  frischEscalatingMin: boolean;
  gameEndMode: 'rounds' | 'score';
  targetRounds: number;
  targetScore: number;
}

export type HumanPrompt =
  | 'start_screen'
  | 'bidding_opening'
  | 'frisch_passing'
  | 'bidding_contract'
  | 'trick_play'
  | 'round_summary'
  | 'game_over';

export type BidPolicy = 'pass_then_lowest' | 'zero_if_legal' | 'high_up';
export type CardPolicy = 'first' | 'lowest' | 'highest';

export interface RoundHooks {
  readonly bidPolicy?: BidPolicy;
  readonly cardPolicy?: CardPolicy;
  readonly onOpeningBid?: (wp: WhistPage) => Promise<boolean | void>;
  readonly onContractBid?: (wp: WhistPage) => Promise<boolean | void>;
  readonly onFrisch?: (wp: WhistPage) => Promise<boolean | void>;
  readonly onTrickPlay?: (wp: WhistPage, trickNumber: number) => Promise<boolean | void>;
}

export interface RoundResult {
  readonly terminal: 'round_summary' | 'game_over';
  readonly trump: Trump | null;
  readonly gameMode: GameMode | null;
  readonly bids: readonly [number, number, number, number];
  readonly tricksWon: readonly [number, number, number, number];
  readonly scoresBefore: readonly [number, number, number, number];
  readonly scoresAfter: readonly [number, number, number, number];
  readonly deltas: readonly [number, number, number, number];
}

export interface ErrorCollector {
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly failedRequests: string[];
  assertZeroErrors(): void;
}

export const ALL_SUITS: readonly Suit[] = ['clubs', 'diamonds', 'hearts', 'spades'];
export const ALL_TRUMPS: readonly Trump[] = ['clubs', 'diamonds', 'hearts', 'spades', 'NT'];
export const ALL_SEATS: readonly Seat[] = [0, 1, 2, 3];

export const SUIT_RANK: Record<Suit, number> = {
  clubs: 0,
  diamonds: 1,
  hearts: 2,
  spades: 3,
};

/**
 * Independent reference oracle for RULES.md §5 exact contract scoring.
 */
export function expectedPlayerScore(bid: number, tricksWon: number, mode: GameMode): number {
  if (bid === 0) {
    if (tricksWon === 0) {
      return mode === 'down' ? 50 : 25;
    }
    return -50 + 10 * (tricksWon - 1);
  }
  if (tricksWon === bid) {
    return bid * bid + 10;
  }
  return -10 * Math.abs(tricksWon - bid);
}

/**
 * Parses a canonical card data-testid such as "card-spades-14" or "card-clubs-2".
 */
export function parseCardTestId(testId: string): ParsedCard | null {
  const match = /^card-(spades|hearts|diamonds|clubs)-(1[0-4]|[2-9])$/.exec(testId.trim());
  if (!match) return null;
  const suit = match[1] as Suit;
  const rank = Number(match[2]);
  return {
    id: `${suit}-${rank}`,
    testId: `card-${suit}-${rank}`,
    suit,
    rank,
  };
}

/**
 * Deduces leadSuit on Seat 0's trick turn from occupied opponent trick slots.
 * Play is strictly clockwise: 0 -> 1 -> 2 -> 3 -> 0.
 *  - 0 opponent cards on table -> Seat 0 leads (leadSuit = null)
 *  - 1 opponent card on table  -> Seat 3 led
 *  - 2 opponent cards on table -> Seat 2 led
 *  - 3 opponent cards on table -> Seat 1 led
 */
export function deduceLeadSuit(trickCards: Record<Seat, ParsedCard | null>): Suit | null {
  const opponentSeats: readonly Seat[] = [1, 2, 3];
  const occupiedCount = opponentSeats.filter((s) => trickCards[s] !== null).length;
  if (occupiedCount === 0) return null;
  if (occupiedCount === 1) return trickCards[3]?.suit ?? null;
  if (occupiedCount === 2) return trickCards[2]?.suit ?? null;
  return trickCards[1]?.suit ?? null;
}

/**
 * Computes strictly legal and illegal cards in Seat 0's hand per RULES.md §4.
 */
export function computeLegalHandCards(
  hand: readonly ParsedCard[],
  leadSuit: Suit | null,
): { legal: ParsedCard[]; illegal: ParsedCard[] } {
  if (leadSuit === null) {
    return { legal: [...hand], illegal: [] };
  }
  const matching = hand.filter((c) => c.suit === leadSuit);
  if (matching.length === 0) {
    return { legal: [...hand], illegal: [] };
  }
  return {
    legal: matching,
    illegal: hand.filter((c) => c.suit !== leadSuit),
  };
}

/**
 * Normalizes Unicode minus (U+2212), directional marks, and thousands commas
 * before extracting a signed integer (including spaced or RTL trailing minus).
 */
export function parseSignedInt(raw: string): number | null {
  const cleaned = raw
    .replace(/\u2212/g, '-')
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/(?<=\d),(?=\d)/g, '')
    .trim();
  const match = /(?:-\s*\d+|\d+\s*-(?!\d)|\d+)/.exec(cleaned);
  if (!match) return null;
  const token = match[0].replace(/\s+/g, '');
  const normalized = token.endsWith('-') ? `-${token.slice(0, -1)}` : token;
  const parsed = Number.parseInt(normalized, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Parses hud-trump text across symbols, Hebrew singular/plural labels, and English labels.
 * Uses strict word / Hebrew-letter boundaries so unrelated words ("Contract", "שלב ההכרזה") never match.
 */
export function parseTrumpText(raw: string): Trump | null {
  const normalized = raw.trim();
  if (!normalized) return null;
  if (/(?<![A-Za-z])NT(?![A-Za-z])|\bno\s*trump\b|(?<![\u0590-\u05ff])ללא\s*שליט(?![\u0590-\u05ff])/i.test(normalized)) {
    return 'NT';
  }
  if (/♠|\bspades?\b|(?<![\u0590-\u05ff])(?:עלה|עלים)(?![\u0590-\u05ff])/i.test(normalized)) {
    return 'spades';
  }
  if (/♥|\bhearts?\b|(?<![\u0590-\u05ff])(?:לב|לבבות)(?![\u0590-\u05ff])/i.test(normalized)) {
    return 'hearts';
  }
  if (/♦|\bdiamonds?\b|(?<![\u0590-\u05ff])(?:יהלום|יהלומים)(?![\u0590-\u05ff])/i.test(normalized)) {
    return 'diamonds';
  }
  if (/♣|\bclubs?\b|(?<![\u0590-\u05ff])(?:תלתן|תלתנים)(?![\u0590-\u05ff])/i.test(normalized)) {
    return 'clubs';
  }
  return null;
}

/**
 * Parses hud-game-mode text across English and Hebrew labels.
 */
export function parseGameModeText(raw: string): GameMode | null {
  const normalized = raw.trim();
  if (!normalized) return null;
  if (/\bup\b|\bover\b|מעל|עולה|אובר|למעלה/i.test(normalized)) return 'up';
  if (/\bdown\b|\bunder\b|מתחת|יורד|אנדר|למטה/i.test(normalized)) return 'down';
  return null;
}

// ============================================================================
// Error Collector & Responsive Layout Helpers
// ============================================================================

export function attachErrorCollectors(page: Page): ErrorCollector {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message || String(err));
  });

  page.on('requestfailed', (req) => {
    const failureText = req.failure()?.errorText ?? 'unknown';
    failedRequests.push(`${req.method()} ${req.url()} (${failureText})`);
  });

  return {
    consoleErrors,
    pageErrors,
    failedRequests,
    assertZeroErrors(): void {
      expect(consoleErrors, `Unexpected console errors: ${consoleErrors.join('; ')}`).toEqual([]);
      expect(pageErrors, `Unexpected page errors: ${pageErrors.join('; ')}`).toEqual([]);
      expect(failedRequests, `Unexpected failed requests: ${failedRequests.join('; ')}`).toEqual([]);
    },
  };
}

export async function assertNoHorizontalOverflow(page: Page, maxWidth?: number): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  const limit = maxWidth ?? metrics.innerWidth;
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > limit=${limit}`,
  ).toBeLessThanOrEqual(limit + 1);
}

export async function assertNoBoundingBoxOverlap(
  a: Locator,
  b: Locator,
  labelA = 'element A',
  labelB = 'element B',
): Promise<void> {
  const boxA = await a.boundingBox();
  const boxB = await b.boundingBox();
  expect(boxA, `${labelA} should have a visible bounding box`).not.toBeNull();
  expect(boxB, `${labelB} should have a visible bounding box`).not.toBeNull();
  if (!boxA || !boxB) return;

  const horizontalOverlap = Math.min(boxA.x + boxA.width, boxB.x + boxB.width) - Math.max(boxA.x, boxB.x);
  const verticalOverlap = Math.min(boxA.y + boxA.height, boxB.y + boxB.height) - Math.max(boxA.y, boxB.y);
  const overlaps = horizontalOverlap > 2 && verticalOverlap > 2;

  expect(
    overlaps,
    `Unexpected bounding-box overlap between ${labelA} (${JSON.stringify(boxA)}) and ${labelB} (${JSON.stringify(boxB)})`,
  ).toBe(false);
}

export async function assertVisibleWithinViewport(
  locator: Locator,
  viewportWidth: number,
  label = 'element',
): Promise<void> {
  await expect(locator, `${label} should be visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} should have a bounding box`).not.toBeNull();
  if (box) {
    expect(box.x, `${label} left edge (${box.x}) < 0`).toBeGreaterThanOrEqual(-1);
    expect(
      box.x + box.width,
      `${label} right edge (${box.x + box.width}) > viewportWidth (${viewportWidth})`,
    ).toBeLessThanOrEqual(viewportWidth + 1);
  }
}

// ============================================================================
// WhistPage — 100% Opaque-Box Page Object Model
// ============================================================================

export class WhistPage {
  readonly page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  byTestId(testId: string): Locator {
    return this.page.getByTestId(testId);
  }

  // --------------------------------------------------------------------------
  // Navigation & Start-Screen Configuration
  // --------------------------------------------------------------------------

  async goto(opts?: { seed?: number; fast?: boolean }): Promise<void> {
    const params = new URLSearchParams();
    if (opts?.seed !== undefined) {
      params.set('seed', String(opts.seed));
    }
    if (opts?.fast !== false) {
      params.set('fast', '1');
    }
    const qs = params.toString();
    const url = qs ? `/?${qs}` : '/';
    await this.page.goto(url, { waitUntil: 'domcontentloaded' });
    await expect(this.byTestId('start-screen')).toBeVisible();
  }

  async getToggleState(testId: string): Promise<boolean> {
    const control = this.byTestId(testId);
    await expect(control).toBeVisible();

    const tagName = await control.evaluate((el) => el.tagName.toUpperCase());
    if (tagName === 'INPUT') {
      return control.isChecked();
    }

    const nestedCheckbox = control.locator('input[type="checkbox"]').first();
    if ((await nestedCheckbox.count()) > 0) {
      return nestedCheckbox.isChecked();
    }

    const ariaChecked = await control.getAttribute('aria-checked');
    if (ariaChecked !== null) return ariaChecked === 'true';

    const ariaPressed = await control.getAttribute('aria-pressed');
    if (ariaPressed !== null) return ariaPressed === 'true';

    const dataState = await control.getAttribute('data-state');
    if (dataState !== null) {
      return dataState === 'checked' || dataState === 'on' || dataState === 'true';
    }

    const dataChecked = await control.getAttribute('data-checked');
    if (dataChecked !== null) return dataChecked === 'true';

    throw new Error(`Unable to determine boolean toggle state for data-testid="${testId}"`);
  }

  async setToggle(testId: string, desired: boolean): Promise<void> {
    const current = await this.getToggleState(testId);
    if (current === desired) return;

    const control = this.byTestId(testId);
    const tagName = await control.evaluate((el) => el.tagName.toUpperCase());
    if (tagName === 'INPUT') {
      await control.setChecked(desired);
    } else {
      await control.click();
    }

    await expect
      .poll(() => this.getToggleState(testId), {
        message: `Expected toggle "${testId}" to become ${String(desired)}`,
      })
      .toBe(desired);
  }

  async resolveNumericInput(testId: string): Promise<Locator> {
    const wrapper = this.byTestId(testId);
    await expect(wrapper).toBeVisible();
    const tagName = await wrapper.evaluate((el) => el.tagName.toUpperCase());
    if (tagName === 'INPUT') {
      return wrapper;
    }
    const nestedInput = wrapper.locator('input').first();
    await expect(nestedInput).toBeVisible();
    return nestedInput;
  }

  async getNumericSettingValue(testId: string): Promise<string> {
    const input = await this.resolveNumericInput(testId);
    return input.inputValue();
  }

  async setNumericSetting(testId: string, value: number | string): Promise<void> {
    const input = await this.resolveNumericInput(testId);
    await input.fill(String(value));
  }

  async selectEndMode(mode: 'rounds' | 'score'): Promise<void> {
    const btn = this.byTestId(
      mode === 'rounds' ? 'setting-end-mode-rounds' : 'setting-end-mode-score',
    );
    await expect(btn).toBeVisible();
    await btn.click();
  }

  async configureSettings(settings: Partial<E2EGameSettings>): Promise<void> {
    if (settings.suitHierarchyEnabled !== undefined) {
      await this.setToggle('setting-suit-hierarchy', settings.suitHierarchyEnabled);
    }
    if (settings.frischEscalatingMin !== undefined) {
      await this.setToggle('setting-frisch-escalating', settings.frischEscalatingMin);
    }
    if (settings.gameEndMode !== undefined) {
      await this.selectEndMode(settings.gameEndMode);
    }
    if (settings.targetRounds !== undefined) {
      if (settings.gameEndMode === undefined) {
        await this.selectEndMode('rounds');
      }
      await this.setNumericSetting('setting-target-rounds', settings.targetRounds);
    }
    if (settings.targetScore !== undefined) {
      if (settings.gameEndMode === undefined) {
        await this.selectEndMode('score');
      }
      await this.setNumericSetting('setting-target-score', settings.targetScore);
    }
  }

  async startGame(): Promise<void> {
    const startBtn = this.byTestId('start-game-btn');
    await expect(startBtn).toBeVisible();
    await expect(startBtn).toBeEnabled();
    await startBtn.click();
    await expect(this.byTestId('start-screen')).toBeHidden();
    await expect(this.byTestId('top-hud')).toBeVisible();
    await expect(this.byTestId('player-hand')).toBeVisible();
  }

  async startNewGame(opts?: {
    seed?: number;
    fast?: boolean;
    settings?: Partial<E2EGameSettings>;
  }): Promise<void> {
    await this.goto({ seed: opts?.seed, fast: opts?.fast ?? true });
    if (opts?.settings) {
      await this.configureSettings(opts.settings);
    }
    await this.startGame();
  }

  // --------------------------------------------------------------------------
  // Actionability & Card State Inspection
  // --------------------------------------------------------------------------

  async isControlActionable(locator: Locator): Promise<boolean> {
    if ((await locator.count()) === 0) return false;
    const first = locator.first();
    if (!(await first.isVisible())) return false;
    if (!(await first.isEnabled())) return false;

    const ariaDisabled = await first.getAttribute('aria-disabled');
    if (ariaDisabled === 'true') return false;

    const dataDisabled = await first.getAttribute('data-disabled');
    if (dataDisabled === 'true') return false;

    const dataLegal = await first.getAttribute('data-legal');
    if (dataLegal === 'false') return false;

    return true;
  }

  /**
   * Returns true if a control is either absent/hidden OR disabled/blocked.
   * Used for forbidden bid assertions where M3 may either disable or omit illegal buttons.
   */
  async isControlBlockedOrAbsent(locator: Locator): Promise<boolean> {
    return !(await this.isControlActionable(locator));
  }

  async isCardPlayable(cardLocator: Locator): Promise<boolean> {
    if (!(await this.isControlActionable(cardLocator))) return false;
    const pointerEvents = await cardLocator
      .first()
      .evaluate((el) => window.getComputedStyle(el).pointerEvents)
      .catch(() => 'none');
    return pointerEvents !== 'none';
  }

  async getHandCards(): Promise<ParsedCard[]> {
    const cards = this.page.locator('[data-testid="player-hand"] [data-testid^="card-"]');
    const testIds = await cards.evaluateAll((els) =>
      els
        .map((el) => el.getAttribute('data-testid'))
        .filter((id): id is string => typeof id === 'string'),
    );
    const result: ParsedCard[] = [];
    for (const testId of testIds) {
      const parsed = parseCardTestId(testId);
      if (parsed) {
        result.push(parsed);
      }
    }
    return result;
  }

  async getHandCardIds(): Promise<string[]> {
    const cards = await this.getHandCards();
    return cards.map((c) => c.id);
  }

  async getPlayableCards(): Promise<ParsedCard[]> {
    const cards = this.page.locator('[data-testid="player-hand"] [data-testid^="card-"]');
    const playableTestIds = await cards.evaluateAll((els) => {
      const ids: string[] = [];
      for (const el of els) {
        const htmlEl = el as HTMLElement;
        const style = window.getComputedStyle(htmlEl);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = htmlEl.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if ((htmlEl as HTMLButtonElement).disabled === true) continue;
        if (htmlEl.hasAttribute('disabled')) continue;
        if (htmlEl.getAttribute('aria-disabled') === 'true') continue;
        if (htmlEl.getAttribute('data-disabled') === 'true') continue;
        if (htmlEl.getAttribute('data-legal') === 'false') continue;
        if (style.pointerEvents === 'none') continue;
        const testId = htmlEl.getAttribute('data-testid');
        if (testId) ids.push(testId);
      }
      return ids;
    });
    const playable: ParsedCard[] = [];
    for (const testId of playableTestIds) {
      const parsed = parseCardTestId(testId);
      if (parsed) playable.push(parsed);
    }
    return playable;
  }

  async getTrickCards(): Promise<Record<Seat, ParsedCard | null>> {
    const result: Record<Seat, ParsedCard | null> = { 0: null, 1: null, 2: null, 3: null };
    for (const seat of ALL_SEATS) {
      const cardLoc = this.page
        .locator(`[data-testid="trick-slot-${seat}"] [data-testid^="card-"]`)
        .first();
      if ((await cardLoc.count()) > 0 && (await cardLoc.isVisible())) {
        const testId = await cardLoc.getAttribute('data-testid');
        if (testId) {
          result[seat] = parseCardTestId(testId);
        }
      }
    }
    return result;
  }

  // --------------------------------------------------------------------------
  // Seat & HUD Readers
  // --------------------------------------------------------------------------

  async getSeatBid(seat: Seat): Promise<number | null> {
    const loc = this.byTestId(`seat-bid-${seat}`);
    if ((await loc.count()) === 0 || !(await loc.isVisible())) return null;
    const text = (await loc.textContent()) ?? '';
    return parseSignedInt(text);
  }

  async getAllSeatBids(): Promise<[number | null, number | null, number | null, number | null]> {
    const [b0, b1, b2, b3] = await Promise.all([
      this.getSeatBid(0),
      this.getSeatBid(1),
      this.getSeatBid(2),
      this.getSeatBid(3),
    ]);
    return [b0, b1, b2, b3];
  }

  async getSeatTricks(seat: Seat): Promise<number> {
    const text = (await this.byTestId(`seat-tricks-${seat}`).textContent()) ?? '';
    return parseSignedInt(text) ?? 0;
  }

  async getAllSeatTricks(): Promise<[number, number, number, number]> {
    const [t0, t1, t2, t3] = await Promise.all([
      this.getSeatTricks(0),
      this.getSeatTricks(1),
      this.getSeatTricks(2),
      this.getSeatTricks(3),
    ]);
    return [t0, t1, t2, t3];
  }

  async getSeatScore(seat: Seat): Promise<number> {
    const text = (await this.byTestId(`seat-score-${seat}`).textContent()) ?? '';
    return parseSignedInt(text) ?? 0;
  }

  async getAllSeatScores(): Promise<[number, number, number, number]> {
    const [s0, s1, s2, s3] = await Promise.all([
      this.getSeatScore(0),
      this.getSeatScore(1),
      this.getSeatScore(2),
      this.getSeatScore(3),
    ]);
    return [s0, s1, s2, s3];
  }

  async getHudRoundText(): Promise<string> {
    return ((await this.byTestId('hud-round').textContent()) ?? '').trim();
  }

  async getHudRoundNumber(): Promise<number | null> {
    const text = await this.getHudRoundText();
    return parseSignedInt(text);
  }

  async getHudTrump(): Promise<Trump | null> {
    const loc = this.byTestId('hud-trump');
    if ((await loc.count()) === 0 || !(await loc.isVisible())) return null;
    const text = (await loc.textContent()) ?? '';
    return parseTrumpText(text);
  }

  async getHudGameMode(): Promise<GameMode | null> {
    const loc = this.byTestId('hud-game-mode');
    if ((await loc.count()) === 0 || !(await loc.isVisible())) return null;
    const text = (await loc.textContent()) ?? '';
    return parseGameModeText(text);
  }

  async getHudFrischText(): Promise<string> {
    const loc = this.byTestId('hud-frisch');
    if ((await loc.count()) === 0 || !(await loc.isVisible())) return '';
    return ((await loc.textContent()) ?? '').trim();
  }

  async isRuleOf13NoticeVisible(): Promise<boolean> {
    const loc = this.byTestId('rule-of-13-notice');
    return (await loc.count()) > 0 && (await loc.isVisible());
  }

  // --------------------------------------------------------------------------
  // Primary State-Machine Synchronizer (Zero waitForTimeout)
  // --------------------------------------------------------------------------

  async detectHumanPrompt(): Promise<HumanPrompt | null> {
    return this.page.evaluate((): HumanPrompt | null => {
      const isVisibleEl = (el: Element | null): boolean => {
        if (!el) return false;
        const htmlEl = el as HTMLElement;
        const style = window.getComputedStyle(htmlEl);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
        const rect = htmlEl.getBoundingClientRect();
        return rect.width > 0 || rect.height > 0;
      };

      const isActionableEl = (el: Element | null): boolean => {
        if (!isVisibleEl(el)) return false;
        const htmlEl = el as HTMLElement;
        if ((htmlEl as HTMLButtonElement).disabled === true) return false;
        if (htmlEl.hasAttribute('disabled')) return false;
        if (htmlEl.getAttribute('aria-disabled') === 'true') return false;
        if (htmlEl.getAttribute('data-disabled') === 'true') return false;
        if (htmlEl.getAttribute('data-legal') === 'false') return false;
        return true;
      };

      const byId = (id: string) => document.querySelector(`[data-testid="${id}"]`);

      if (isVisibleEl(byId('game-over-modal'))) return 'game_over';
      if (isVisibleEl(byId('round-summary-modal'))) return 'round_summary';
      if (isVisibleEl(byId('start-screen'))) return 'start_screen';
      if (isVisibleEl(byId('frisch-overlay'))) return 'frisch_passing';

      const biddingPanel = byId('bidding-panel');
      if (isVisibleEl(biddingPanel)) {
        if (isActionableEl(byId('btn-pass'))) return 'bidding_opening';
        const trumpBtns = document.querySelectorAll('[data-testid^="bid-trump-"]');
        for (const el of trumpBtns) {
          if (isVisibleEl(el)) return 'bidding_contract';
        }
        const numBtns = document.querySelectorAll('[data-testid^="bid-num-"]');
        for (const el of numBtns) {
          if (isVisibleEl(el)) return 'bidding_contract';
        }
        return null;
      }

      if (isVisibleEl(byId('scoreboard-modal')) || isVisibleEl(byId('rules-modal'))) {
        return null;
      }

      const handCards = document.querySelectorAll('[data-testid="player-hand"] [data-testid^="card-"]');
      for (const el of handCards) {
        if (!isActionableEl(el)) continue;
        const style = window.getComputedStyle(el as HTMLElement);
        if (style.pointerEvents === 'none') continue;
        const testId = el.getAttribute('data-testid');
        if (testId && /^card-(spades|hearts|diamonds|clubs)-(1[0-4]|[2-9])$/.test(testId)) {
          return 'trick_play';
        }
      }

      return null;
    });
  }

  async waitForHumanAction(timeoutMs = 25_000): Promise<HumanPrompt> {
    let detected: HumanPrompt | null = null;
    await expect
      .poll(
        async () => {
          detected = await this.detectHumanPrompt();
          return detected;
        },
        {
          timeout: timeoutMs,
          intervals: [40, 80, 120, 200],
          message: 'Timed out waiting for a human-actionable phase or terminal modal',
        },
      )
      .not.toBeNull();
    return detected!;
  }

  // --------------------------------------------------------------------------
  // Bidding Actions & Introspection
  // --------------------------------------------------------------------------

  async passOpeningBid(): Promise<void> {
    const passBtn = this.byTestId('btn-pass');
    await expect(passBtn).toBeVisible();
    await expect(passBtn).toBeEnabled();
    await passBtn.click();
    await expect
      .poll(
        async () =>
          !(await this.byTestId('bidding-panel').isVisible()) ||
          !(await this.isControlActionable(passBtn)) ||
          (await this.byTestId('frisch-overlay').isVisible()),
        {
          timeout: 10_000,
          intervals: [25, 50, 100],
          message: 'Expected passOpeningBid to exit opening prompt',
        },
      )
      .toBe(true);
  }

  async selectBidTrump(trump: Trump): Promise<void> {
    const trumpBtn = this.byTestId(`bid-trump-${trump}`);
    await expect(trumpBtn).toBeVisible();
    await expect(trumpBtn).toBeEnabled();
    const pressed = await trumpBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await trumpBtn.click();
    }
    await expect(trumpBtn).toHaveAttribute('aria-pressed', 'true');
  }

  async isBidPairActionable(tricks: number, trump: Trump): Promise<boolean> {
    const trumpBtn = this.byTestId(`bid-trump-${trump}`);
    if (!(await this.isControlActionable(trumpBtn))) {
      return false;
    }
    await this.selectBidTrump(trump);
    const numBtn = this.byTestId(`bid-num-${tricks}`);
    return await this.isControlActionable(numBtn);
  }

  private async selectNumberAndConfirm(tricks: number): Promise<void> {
    const numBtn = this.byTestId(`bid-num-${tricks}`);
    await expect(numBtn).toBeVisible();
    await expect(numBtn).toBeEnabled();
    const pressed = await numBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await numBtn.click();
    }
    const confirmBtn = this.byTestId('btn-confirm-bid');
    await expect(confirmBtn).toBeVisible();
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();
  }

  async openBid(tricks: number, trump: Trump): Promise<void> {
    await this.selectBidTrump(trump);
    await this.selectNumberAndConfirm(tricks);
    const confirmBtn = this.byTestId('btn-confirm-bid');
    await expect
      .poll(
        async () =>
          !(await this.byTestId('bidding-panel').isVisible()) ||
          !(await this.isControlActionable(confirmBtn)),
        {
          timeout: 10_000,
          intervals: [25, 50, 100],
          message: `Expected openBid(${tricks}, ${trump}) to take effect`,
        },
      )
      .toBe(true);
  }

  async ensureKeepTrumpTab(): Promise<void> {
    const hudTrump = await this.getHudTrump();
    if (hudTrump !== null) {
      const trumpBtn = this.byTestId(`bid-trump-${hudTrump}`);
      if ((await trumpBtn.count()) > 0 && (await trumpBtn.isVisible())) {
        const pressed = await trumpBtn.getAttribute('aria-pressed');
        if (pressed !== 'true' && (await this.isControlActionable(trumpBtn))) {
          await trumpBtn.click();
        }
      }
    }
  }

  async ensureChangeTrumpTab(): Promise<void> {
    // Unified two-step BiddingPanel has no separate tabs.
  }

  async keepTrumpBid(tricks: number): Promise<void> {
    const trumpBefore = await this.getHudTrump();
    await this.ensureKeepTrumpTab();
    await this.selectNumberAndConfirm(tricks);
    const confirmBtn = this.byTestId('btn-confirm-bid');
    await expect
      .poll(
        async () => {
          if (!(await this.byTestId('bidding-panel').isVisible())) return true;
          if (!(await this.isControlActionable(confirmBtn))) return true;
          const trumpNow = await this.getHudTrump();
          if (trumpBefore !== null && trumpNow !== null && trumpNow !== trumpBefore) {
            return true;
          }
          return false;
        },
        {
          timeout: 10_000,
          intervals: [25, 50, 100],
          message: `Expected keepTrumpBid(${tricks}) to exit bidding turn`,
        },
      )
      .toBe(true);
  }

  async changeTrumpBid(tricks: number, trump: Trump): Promise<void> {
    await this.selectBidTrump(trump);
    await this.selectNumberAndConfirm(tricks);
    const confirmBtn = this.byTestId('btn-confirm-bid');
    await expect
      .poll(
        async () =>
          !(await this.byTestId('bidding-panel').isVisible()) ||
          !(await this.isControlActionable(confirmBtn)),
        {
          timeout: 10_000,
          intervals: [25, 50, 100],
          message: `Expected changeTrumpBid(${tricks}, ${trump}) to exit bidding turn`,
        },
      )
      .toBe(true);
  }

  private async getEnabledNumbersForSelectedTrump(): Promise<number[]> {
    return this.page.evaluate((): number[] => {
      const enabled: number[] = [];
      for (let n = 0; n <= 13; n++) {
        const el = document.querySelector(`[data-testid="bid-num-${n}"]`) as HTMLElement | null;
        if (!el) continue;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if ((el as HTMLButtonElement).disabled === true) continue;
        if (el.hasAttribute('disabled')) continue;
        if (el.getAttribute('aria-disabled') === 'true') continue;
        if (el.getAttribute('data-disabled') === 'true') continue;
        if (el.getAttribute('data-legal') === 'false') continue;
        enabled.push(n);
      }
      return enabled;
    });
  }

  async getEnabledOpenBids(): Promise<Array<{ tricks: number; trump: Trump }>> {
    const result: Array<{ tricks: number; trump: Trump }> = [];
    const trumps: Trump[] = ['clubs', 'diamonds', 'hearts', 'spades', 'NT'];
    for (const trump of trumps) {
      const trumpBtn = this.byTestId(`bid-trump-${trump}`);
      if (!(await this.isControlActionable(trumpBtn))) continue;
      await this.selectBidTrump(trump);
      const nums = await this.getEnabledNumbersForSelectedTrump();
      for (const n of nums) {
        result.push({ tricks: n, trump });
      }
    }
    return result;
  }

  async getEnabledKeepBids(): Promise<number[]> {
    await this.ensureKeepTrumpTab();
    return this.getEnabledNumbersForSelectedTrump();
  }

  async getEnabledChangeBids(): Promise<Array<{ tricks: number; trump: Trump }>> {
    const hudTrump = await this.getHudTrump();
    const result: Array<{ tricks: number; trump: Trump }> = [];
    const trumps: Trump[] = ['clubs', 'diamonds', 'hearts', 'spades', 'NT'];
    for (const trump of trumps) {
      if (trump === hudTrump) continue;
      const trumpBtn = this.byTestId(`bid-trump-${trump}`);
      if (!(await this.isControlActionable(trumpBtn))) continue;
      await this.selectBidTrump(trump);
      const nums = await this.getEnabledNumbersForSelectedTrump();
      for (const n of nums) {
        result.push({ tricks: n, trump });
      }
    }
    return result;
  }

  // --------------------------------------------------------------------------
  // Frisch Passing Actions
  // --------------------------------------------------------------------------

  async selectFrischCard(cardId: string): Promise<void> {
    const card = this.page.locator(`[data-testid="player-hand"] [data-testid="card-${cardId}"]`);
    await expect(card).toBeVisible();
    await card.click();
  }

  async confirmFrischPass(): Promise<void> {
    const confirmBtn = this.byTestId('btn-confirm-frisch');
    await expect(confirmBtn).toBeVisible();
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();
    await expect(this.byTestId('frisch-overlay')).toBeHidden();
  }

  async completeFrischPass(
    cardIds?: readonly [string, string, string],
  ): Promise<[string, string, string]> {
    await expect(this.byTestId('frisch-overlay')).toBeVisible();
    let chosen: [string, string, string];
    if (cardIds) {
      chosen = [cardIds[0], cardIds[1], cardIds[2]];
    } else {
      const hand = await this.getHandCards();
      expect(hand.length).toBe(13);
      const sorted = [...hand].sort((a, b) => a.rank - b.rank || SUIT_RANK[a.suit] - SUIT_RANK[b.suit]);
      chosen = [sorted[0].id, sorted[1].id, sorted[2].id];
    }
    for (const id of chosen) {
      await this.selectFrischCard(id);
    }
    await this.confirmFrischPass();
    return chosen;
  }

  // --------------------------------------------------------------------------
  // Trick Play Actions
  // --------------------------------------------------------------------------

  async playCard(cardId: string): Promise<void> {
    const handCard = this.page.locator(
      `[data-testid="player-hand"] [data-testid="card-${cardId}"]`,
    );
    await expect(handCard).toBeVisible();
    await handCard.click();
    await expect(handCard).toBeHidden();
  }

  async playLegalCard(policy: CardPolicy = 'lowest'): Promise<ParsedCard> {
    const playable = await this.getPlayableCards();
    expect(playable.length, 'Expected at least one playable card in Seat 0 hand').toBeGreaterThan(0);

    let chosen: ParsedCard;
    if (policy === 'first') {
      chosen = playable[0];
    } else if (policy === 'lowest') {
      chosen = [...playable].sort(
        (a, b) => a.rank - b.rank || SUIT_RANK[a.suit] - SUIT_RANK[b.suit],
      )[0];
    } else {
      chosen = [...playable].sort(
        (a, b) => b.rank - a.rank || SUIT_RANK[b.suit] - SUIT_RANK[a.suit],
      )[0];
    }

    await this.playCard(chosen.id);
    return chosen;
  }

  // --------------------------------------------------------------------------
  // Modals & HUD Toggles
  // --------------------------------------------------------------------------

  async closeModal(modalTestId: string, openerTestId: string): Promise<void> {
    const modal = this.byTestId(modalTestId);
    if (!(await modal.isVisible())) return;

    await this.page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden', timeout: 1200 }).catch(() => {});
    if (!(await modal.isVisible())) return;

    const closeBtn = modal
      .locator('button')
      .filter({ hasText: /סגור|close|^[×✕x]$/i })
      .or(modal.locator('button[aria-label*="close" i], button[aria-label*="סגור"]'))
      .first();
    if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
      await closeBtn.click();
      await modal.waitFor({ state: 'hidden', timeout: 1200 }).catch(() => {});
    }
    if (!(await modal.isVisible())) return;

    const opener = this.byTestId(openerTestId);
    if ((await opener.count()) > 0 && (await opener.isVisible())) {
      await opener.click();
    }
    await expect(modal).toBeHidden();
  }

  async openScoreboard(): Promise<void> {
    await this.byTestId('btn-scoreboard').click();
    await expect(this.byTestId('scoreboard-modal')).toBeVisible();
  }

  async closeScoreboard(): Promise<void> {
    await this.closeModal('scoreboard-modal', 'btn-scoreboard');
  }

  async openRules(): Promise<void> {
    await this.byTestId('btn-rules').click();
    await expect(this.byTestId('rules-modal')).toBeVisible();
  }

  async closeRules(): Promise<void> {
    await this.closeModal('rules-modal', 'btn-rules');
  }

  async toggleHudButton(testId: string): Promise<void> {
    const btn = this.byTestId(testId);
    await expect(btn).toBeVisible();
    await expect(btn).toBeEnabled();
    await btn.click();
  }

  async clickNewGame(): Promise<void> {
    this.page.once('dialog', (dialog) => {
      void dialog.accept();
    });
    const btn = this.byTestId('btn-new-game');
    await expect(btn).toBeVisible();
    await btn.click();
    // If UI shows an inline confirmation dialog instead of window.confirm, handle gracefully
    const startVisible = await this.byTestId('start-screen').isVisible();
    if (!startVisible) {
      const confirmBtn = this.page
        .locator('button')
        .filter({ hasText: /אישור|כן|התחל|confirm|yes/i })
        .first();
      if ((await confirmBtn.count()) > 0 && (await confirmBtn.isVisible())) {
        await confirmBtn.click();
      }
    }
    await expect(this.byTestId('start-screen')).toBeVisible();
  }

  async advanceNextRound(): Promise<HumanPrompt> {
    const nextBtn = this.byTestId('btn-next-round');
    await expect(nextBtn).toBeVisible();
    await expect(nextBtn).toBeEnabled();
    await nextBtn.click();
    await expect(this.byTestId('round-summary-modal')).toBeHidden();
    return this.waitForHumanAction();
  }

  async clickPlayAgain(): Promise<void> {
    const btn = this.byTestId('btn-play-again');
    await expect(btn).toBeVisible();
    await expect(btn).toBeEnabled();
    await btn.click();
    await expect(this.byTestId('game-over-modal')).toBeHidden();
  }

  // --------------------------------------------------------------------------
  // High-Level Round & Full-Game Drivers
  // --------------------------------------------------------------------------

  private async chooseDefaultKeepBid(policy: BidPolicy): Promise<number> {
    const enabled = await this.getEnabledKeepBids();
    expect(enabled.length, 'Expected at least one legal keepTrump bid').toBeGreaterThan(0);

    if (policy === 'zero_if_legal') {
      if (enabled.includes(0)) return 0;
      return enabled[0];
    }

    if (policy === 'high_up') {
      const otherBids = await this.getAllSeatBids();
      const otherSum =
        (otherBids[1] ?? 0) + (otherBids[2] ?? 0) + (otherBids[3] ?? 0);
      const target = Math.min(13, Math.max(8, 14 - otherSum));
      // Prefer highest legal bid >= target, otherwise highest legal bid
      const candidates = enabled.filter((n) => n >= target);
      if (candidates.length > 0) return candidates[candidates.length - 1];
      return enabled[enabled.length - 1];
    }

    // 'pass_then_lowest': pick lowest positive legal bid (1 or 2) to stay predictable, else enabled[0]
    return enabled[0];
  }

  async playThroughCurrentRound(hooks?: RoundHooks): Promise<RoundResult> {
    const bidPolicy: BidPolicy = hooks?.bidPolicy ?? 'pass_then_lowest';
    const cardPolicy: CardPolicy = hooks?.cardPolicy ?? 'lowest';
    const scoresBefore = await this.getAllSeatScores();

    let lastTrump: Trump | null = null;
    let lastGameMode: GameMode | null = null;
    let lastBids: [number, number, number, number] = [0, 0, 0, 0];
    let tricksPlayedByHuman = 0;

    for (let step = 0; step < 80; step++) {
      const prompt = await this.waitForHumanAction();

      if (prompt === 'round_summary' || prompt === 'game_over') {
        const actionBtn = this.byTestId(
          prompt === 'round_summary' ? 'btn-next-round' : 'btn-play-again',
        );
        await actionBtn.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => {});

        // Wait for sequential score-tally animation to settle across consecutive reads
        let prevScores: [number, number, number, number] | null = null;
        let stableReads = 0;
        let scoresAfter: [number, number, number, number] = [0, 0, 0, 0];
        await expect
          .poll(
            async () => {
              const current = await this.getAllSeatScores();
              if (
                prevScores !== null &&
                current[0] === prevScores[0] &&
                current[1] === prevScores[1] &&
                current[2] === prevScores[2] &&
                current[3] === prevScores[3]
              ) {
                stableReads++;
              } else {
                stableReads = 0;
              }
              prevScores = current;
              scoresAfter = current;
              return stableReads;
            },
            {
              timeout: 5_000,
              intervals: [100, 120, 150],
              message: 'Timed out waiting for cumulative scores to settle after round end',
            },
          )
          .toBeGreaterThanOrEqual(2);

        const tricksWon = await this.getAllSeatTricks();
        const finalBidsRaw = await this.getAllSeatBids();
        const finalBids: [number, number, number, number] = [
          finalBidsRaw[0] ?? lastBids[0],
          finalBidsRaw[1] ?? lastBids[1],
          finalBidsRaw[2] ?? lastBids[2],
          finalBidsRaw[3] ?? lastBids[3],
        ];
        const hudTrump = (await this.getHudTrump()) ?? lastTrump;
        const hudMode =
          (await this.getHudGameMode()) ??
          lastGameMode ??
          (finalBids[0] + finalBids[1] + finalBids[2] + finalBids[3] > 13 ? 'up' : 'down');

        const deltas: [number, number, number, number] = [
          scoresAfter[0] - scoresBefore[0],
          scoresAfter[1] - scoresBefore[1],
          scoresAfter[2] - scoresBefore[2],
          scoresAfter[3] - scoresBefore[3],
        ];

        return {
          terminal: prompt,
          trump: hudTrump,
          gameMode: hudMode,
          bids: finalBids,
          tricksWon,
          scoresBefore,
          scoresAfter,
          deltas,
        };
      }

      if (prompt === 'frisch_passing') {
        const handled = hooks?.onFrisch ? await hooks.onFrisch(this) : false;
        if (!handled) {
          await this.completeFrischPass();
        }
        continue;
      }

      if (prompt === 'bidding_opening') {
        const handled = hooks?.onOpeningBid ? await hooks.onOpeningBid(this) : false;
        if (!handled) {
          await this.passOpeningBid();
        }
        continue;
      }

      if (prompt === 'bidding_contract') {
        const handled = hooks?.onContractBid ? await hooks.onContractBid(this) : false;
        if (!handled) {
          const bid = await this.chooseDefaultKeepBid(bidPolicy);
          await this.keepTrumpBid(bid);
        }
        continue;
      }

      if (prompt === 'trick_play') {
        if (tricksPlayedByHuman === 0) {
          lastTrump = await this.getHudTrump();
          lastGameMode = await this.getHudGameMode();
          const b = await this.getAllSeatBids();
          if (b[0] !== null && b[1] !== null && b[2] !== null && b[3] !== null) {
            lastBids = [b[0], b[1], b[2], b[3]];
          }
        }
        tricksPlayedByHuman++;
        const handled = hooks?.onTrickPlay
          ? await hooks.onTrickPlay(this, tricksPlayedByHuman)
          : false;
        if (!handled) {
          await this.playLegalCard(cardPolicy);
        }
        continue;
      }

      throw new Error(`Unexpected prompt "${prompt}" while driving round`);
    }

    throw new Error('Exceeded maximum steps (80) while playing through current round');
  }

  async playFullGame(opts?: {
    maxRounds?: number;
    hooks?: RoundHooks;
  }): Promise<RoundResult[]> {
    const maxRounds = opts?.maxRounds ?? 15;
    const results: RoundResult[] = [];

    for (let r = 0; r < maxRounds; r++) {
      const res = await this.playThroughCurrentRound(opts?.hooks);
      results.push(res);
      if (res.terminal === 'game_over') {
        return results;
      }
      const nextPrompt = await this.advanceNextRound();
      if (nextPrompt === 'game_over') {
        return results;
      }
    }

    throw new Error(`Game did not reach game_over within ${maxRounds} rounds`);
  }

  // --------------------------------------------------------------------------
  // Bounded Deterministic State Seekers (Never skip; throw on failure)
  // --------------------------------------------------------------------------

  async seekOpeningBidTurn(opts?: {
    startSeed?: number;
    maxAttempts?: number;
    settings?: Partial<E2EGameSettings>;
  }): Promise<{ seed: number }> {
    const startSeed = opts?.startSeed ?? 1;
    const maxAttempts = opts?.maxAttempts ?? 20;

    for (let i = 0; i < maxAttempts; i++) {
      const seed = startSeed + i;
      await this.startNewGame({ seed, fast: true, settings: opts?.settings });
      const prompt = await this.waitForHumanAction();
      if (prompt === 'bidding_opening') {
        return { seed };
      }
    }

    throw new Error(
      `seekOpeningBidTurn: no seed in [${startSeed}..${startSeed + maxAttempts - 1}] produced bidding_opening for Seat 0`,
    );
  }

  async seekContractBidTurn(opts?: {
    startSeed?: number;
    maxAttempts?: number;
    settings?: Partial<E2EGameSettings>;
  }): Promise<{
    seed: number;
    currentTrump: Trump;
    currentHighBid: number;
    bids: [number | null, number | null, number | null, number | null];
  }> {
    const startSeed = opts?.startSeed ?? 1;
    const maxAttempts = opts?.maxAttempts ?? 25;

    for (let i = 0; i < maxAttempts; i++) {
      const seed = startSeed + i;
      await this.startNewGame({ seed, fast: true, settings: opts?.settings });

      for (let sub = 0; sub < 4; sub++) {
        const prompt = await this.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await this.passOpeningBid();
          continue;
        }
        if (prompt === 'bidding_contract') {
          const currentTrump = await this.getHudTrump();
          const bids = await this.getAllSeatBids();
          const numericBids = bids.filter((b): b is number => b !== null);
          if (currentTrump !== null && numericBids.length > 0) {
            return {
              seed,
              currentTrump,
              currentHighBid: Math.max(...numericBids),
              bids,
            };
          }
        }
        break;
      }
    }

    throw new Error(
      `seekContractBidTurn: no seed in [${startSeed}..${startSeed + maxAttempts - 1}] produced bidding_contract for Seat 0`,
    );
  }

  async seekFourthBidderRuleOf13(opts?: {
    startSeed?: number;
    maxAttempts?: number;
    settings?: Partial<E2EGameSettings>;
    requireForbiddenInRange?: boolean;
  }): Promise<{
    seed: number;
    currentTrump: Trump;
    currentHighBid: number;
    otherBids: [number, number, number];
    forbidden: number;
  }> {
    const startSeed = opts?.startSeed ?? 1;
    const maxAttempts = opts?.maxAttempts ?? 35;
    const requireInRange = opts?.requireForbiddenInRange ?? true;

    for (let i = 0; i < maxAttempts; i++) {
      const seed = startSeed + i;
      await this.startNewGame({ seed, fast: true, settings: opts?.settings });

      for (let sub = 0; sub < 5; sub++) {
        const prompt = await this.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await this.passOpeningBid();
          continue;
        }
        if (prompt === 'frisch_passing') {
          await this.completeFrischPass();
          continue;
        }
        if (prompt === 'bidding_contract') {
          const bids = await this.getAllSeatBids();
          const currentTrump = await this.getHudTrump();
          if (
            currentTrump !== null &&
            bids[1] !== null &&
            bids[2] !== null &&
            bids[3] !== null
          ) {
            const otherBids: [number, number, number] = [bids[1], bids[2], bids[3]];
            const sum = otherBids[0] + otherBids[1] + otherBids[2];
            const forbidden = 13 - sum;
            const inRange = forbidden >= 0 && forbidden <= 13;
            if (!requireInRange || inRange) {
              return {
                seed,
                currentTrump,
                currentHighBid: Math.max(otherBids[0], otherBids[1], otherBids[2]),
                otherBids,
                forbidden,
              };
            }
          }
        }
        break;
      }
    }

    throw new Error(
      `seekFourthBidderRuleOf13: no seed in [${startSeed}..${startSeed + maxAttempts - 1}] reached 4th-bidder state (requireForbiddenInRange=${String(requireInRange)})`,
    );
  }

  async seekNonSpadesContractTurn(opts?: {
    startSeed?: number;
    maxAttempts?: number;
    settings?: Partial<E2EGameSettings>;
  }): Promise<{ seed: number; currentTrump: Suit; currentHighBid: number }> {
    const startSeed = opts?.startSeed ?? 1;
    const maxAttempts = opts?.maxAttempts ?? 30;

    for (let i = 0; i < maxAttempts; i++) {
      const seed = startSeed + i;
      await this.startNewGame({ seed, fast: true, settings: opts?.settings });

      for (let sub = 0; sub < 4; sub++) {
        const prompt = await this.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await this.passOpeningBid();
          continue;
        }
        if (prompt === 'bidding_contract') {
          const currentTrump = await this.getHudTrump();
          const bids = await this.getAllSeatBids();
          const numericBids = bids.filter((b): b is number => b !== null);
          if (
            currentTrump !== null &&
            currentTrump !== 'NT' &&
            currentTrump !== 'spades' &&
            numericBids.length > 0
          ) {
            return {
              seed,
              currentTrump,
              currentHighBid: Math.max(...numericBids),
            };
          }
        }
        break;
      }
    }

    throw new Error(
      `seekNonSpadesContractTurn: no seed in [${startSeed}..${startSeed + maxAttempts - 1}] produced a clubs/diamonds/hearts contract turn`,
    );
  }

  async seekFrischState(opts?: {
    startSeed?: number;
    maxAttempts?: number;
    settings?: Partial<E2EGameSettings>;
  }): Promise<{ seed: number }> {
    const startSeed = opts?.startSeed ?? 1;
    const maxAttempts = opts?.maxAttempts ?? 40;

    for (let i = 0; i < maxAttempts; i++) {
      const seed = startSeed + i;
      await this.startNewGame({ seed, fast: true, settings: opts?.settings });

      for (let sub = 0; sub < 3; sub++) {
        const prompt = await this.waitForHumanAction();
        if (prompt === 'bidding_opening') {
          await this.passOpeningBid();
          continue;
        }
        if (prompt === 'frisch_passing') {
          return { seed };
        }
        break;
      }
    }

    throw new Error(
      `seekFrischState: no seed in [${startSeed}..${startSeed + maxAttempts - 1}] triggered Frisch passing`,
    );
  }
}
