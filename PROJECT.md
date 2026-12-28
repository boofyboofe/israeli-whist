# Project: Israeli Whist (ויסט ישראלי)

> **Single Source of Truth for Game Rules**: `/home/antigravity/RULES.md`
> **Verbatim User Request**: `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`

---

## Architecture

A responsive, Balatro-inspired web application for 4-player Israeli Whist (1 human at Seat 0 / South vs. 3 purely rational, zero-randomness AI opponents at Seats 1–3 / West, North, East).

### Tech Stack (Verified in Environment)
- **Runtime**: Node `v22.23.5`, npm `12.2.2`, preinstalled `/usr/bin/google-chrome` (`v158`, headless-verified with `--no-sandbox`)
- **Build & Language**: Vite 6 + React 19 + TypeScript 5 (`strict: true`)
- **Motion & Visuals**: `motion` (Framer Motion) for spring-physics card animations, WebGL2 swirling felt shader (with automatic Canvas2D fallback), Canvas2D particle layer, procedural Web Audio API SFX, custom CSS tokens (3D bevels, CRT scanlines, RTL + `.ltr-num` isolation)
- **Testing**: Vitest + `@testing-library/react` + `jsdom` (unit/component tests), `@playwright/test` configured with `channel: 'chrome'` and `launchOptions: { args: ['--no-sandbox'] }` (E2E tests)

### Module Boundaries & Data Flow
1. **Core Rules Engine (`src/engine/`)** — 100% pure, immutable, zero-DOM TypeScript. Single source of truth for deck dealing (seeded PRNG), unified bidding state machine, Frisch passing (with hidden incoming cards), trick play, exact scoring, tiebreakers, and sanitized `PlayerView` projection.
2. **Deterministic Rational AI (`src/ai/`)** — 100% pure, zero-randomness, zero-wall-clock-cutoff TypeScript. Consumes ONLY `PlayerView` (never hidden opponent hands) and pure rule/scoring helpers from `src/engine/`. Implements deductive tracking + Sinkhorn/IPF beliefs + 3 canonical worlds, exhaustive 286-subset Frisch passing, EV-maximizing unified bidding, and 4-mode contract-aware trick play (1-trick lookahead + exact node-budgeted MaxN endgame solver for ≤5 tricks).
3. **Balatro-Inspired UI (`src/ui/`, `src/App.tsx`, `src/main.tsx`)** — Reactive frontend subscribing to `GameState` / `PlayerView(0)`, dispatching `GameAction`s to `src/engine/`, pacing AI turns via `src/ai/`, and firing typed juice events (particles, screen shake, procedural SFX, banners, score popups).
4. **E2E Test Suite (`tests/e2e/`)** — Opaque-box, requirement-driven 4-tier Playwright suite verifying the full application as an end user across desktop and mobile viewports.

---

## Feature Inventory

Every feature discovered in Step 0 Survey is assigned to a milestone (zero unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | `suitHierarchyEnabled` setting | Optional toggle for `♠ > ♥ > ♦ > ♣` same-count overcalls (`false` default; `NT` always beats suits) | M1, M3 | `RULES.md` §1, §6 Inv #2–3 |
| 2 | `frischEscalatingMin` setting | Optional toggle for Frisch `minBid` escalation `5→6→7→8` (`true` default; `NT` min `max(7, minBid)`) | M1, M3 | `RULES.md` §1, §3.א |
| 3 | `gameEndMode` setting | Game end mode: `"rounds"` (default) vs `"score"` | M1, M3 | `RULES.md` §1 |
| 4 | `targetRounds` setting | Target completed rounds when `gameEndMode === "rounds"` (default `10`, presets + custom positive int) | M1, M3 | `RULES.md` §1 |
| 5 | `targetScore` setting | Target score when `gameEndMode === "score"` (default `200`, presets + custom positive int) | M1, M3 | `RULES.md` §1 |
| 6 | 4-Player Table & 52-Card Seeded Deal | 1 human (`Seat 0`) + 3 AI (`Seats 1–3`), clockwise `(seat+1)%4`, 13 unique cards each, seeded PRNG | M1 | `RULES.md` §2 |
| 7 | Clockwise Dealer Rotation | Dealer rotates `(dealer+1)%4` each completed round (stays same on 3rd-Frisch void) | M1 | `RULES.md` §2 |
| 8 | Opening Pass (`hasTrump === false`) | Pass before trump is established; 4 consecutive passes trigger Frisch or round cancel | M1 | `RULES.md` §3.א |
| 9 | Opening Bid (`openBid`) | First non-pass sets `currentTrump`, `currentHighBid`, `declarer`, `bids[seat]`, `hasTrump = true` | M1 | `RULES.md` §3.א, Inv #7 |
| 10 | Frisch 3-Card Passing | Simultaneous blind 3-card left pass (`(seat+1)%4`); incoming cards hidden until own commit | M1, M2, M3 | `RULES.md` §3.א, Inv #8 |
| 11 | Frisch Max-3 Cancel & Redeal | 4 passes after 3rd Frisch void round (0 score, `completedRounds` unchanged) & redeal | M1 | `RULES.md` §3.א, Inv #8 |
| 12 | Unified `keepTrump` (`hasTrump === true`) | Declare `0..13` keeping `currentTrump` & `declarer`, updating `currentHighBid = max(currentHighBid, bid)` | M1, M2, M3 | `RULES.md` §3.ב, Inv #1, #5 |
| 13 | Unified `changeTrump` (`hasTrump === true`) | Legal overcall changing trump/NT; resets all other bids to `null`, updates `declarer`, restarts clockwise | M1, M2, M3 | `RULES.md` §3.ב–ג, Inv #1–4, #7 |
| 14 | Rule of 13 Enforcement | Forbids `sum(bids) === 13` ONLY on 4th bidder's `keepTrump` (never on `changeTrump`) | M1, M2, M3 | `RULES.md` §3.ד, Inv #6 |
| 15 | Up (Over) vs Down (Under) Mode | `sum(bids) > 13` → `'up'`, `sum(bids) < 13` → `'down'`; transitions to trick play led by `declarer` | M1, M3 | `RULES.md` §3.ה |
| 16 | Trick Leadership & Clockwise Play | `declarer` leads trick 1; trick winner leads next; 13 tricks per round | M1 | `RULES.md` §4 |
| 17 | Follow Suit & Trumping Rules | Mandatory follow `leadSuit` if held; if void, any card (discard or trump unless `NT`) | M1 | `RULES.md` §4 |
| 18 | Trick Winner Evaluation | Highest trump wins if any played (and not `NT`), else highest `leadSuit` card wins | M1 | `RULES.md` §4 |
| 19 | Exact Contract Scoring Engine | `n^2+10`, `-10*|k-n|`, `0`-bid `+50` Down / `+25` Up, `0`-bid fail `-50+10*(k-1)`, all-fail scored normally | M1 | `RULES.md` §5, Inv #9 |
| 20 | Game End & Tiebreaker Rounds | Check target rounds/score; if 2+ tie for 1st, play tiebreaker round(s) until single strictly highest leader | M1, M3 | `RULES.md` §1 |
| 21 | Zero-Randomness Purely Rational AI | Deterministic Frisch (286-subset), EV unified bidding, 4-mode trick play (including 0-bid bust salvage), Sinkhorn/IPF + 3 canonical worlds, exact MaxN endgame solver | M2 | `ORIGINAL_REQUEST.md` |
| 22 | Balatro-Inspired Juicy Responsive UI | Swirling felt shader + Canvas2D fallback, CRT toggle, custom SVG cards w/ 3D tilt & spring physics, particles, shake, procedural Web Audio SFX, sequential score tally, clear RTL HUD, responsive desktop→mobile | M3 | `ORIGINAL_REQUEST.md` |

---

## Milestones

| # | Name | Scope | Dependencies | Status |
|---|------|-------|--------------|--------|
| M1 | Project Scaffold & Core Rules Engine | Vite/React/TS/Vitest/Playwright scaffold + `src/engine/**` implementing 100% of `RULES.md` (all 9 invariants, 20 edge cases, `PlayerView` isolation) + `tests/engine/**` | none | DONE (Iter 2: 37/37 unit tests + 27k oracle + 80-game fuzz, Auditor CLEAN) |
| M2 | Deterministic Rational AI | `src/ai/**` (zero RNG, zero wall-clock cutoffs: knowledge, Sinkhorn/IPF beliefs, 3 canonical worlds, 286-subset Frisch, EV unified bidding, 1-trick lookahead + exact node-budgeted MaxN endgame solver) + `tests/ai/**` | M1 | DONE (Iter 1: 25/25 AI tests + 62/62 total, 5/5 verifiers, Auditor CLEAN) |
| M3 | Balatro-Inspired Juicy Responsive UI | `src/ui/**`, `src/App.tsx`, `src/main.tsx` (Balatro felt shader, CRT, custom cards, spring animations, particles, Web Audio SFX, clear RTL HUD, all modals/settings, responsive 4 breakpoints) + `tests/ui/**` | M1, M2 | DONE (10/10 UI tests, 72/72 total, typecheck & build exit 0) |
| E2E | E2E Testing Track (Parallel) | `TEST_INFRA.md`, `tests/e2e/**` (Tiers 1–4 opaque-box Playwright tests against `RULES.md` & UI contract), `TEST_READY.md` | none (runs parallel) | DONE (Iter 4: 38 tests across 4 tiers, `TEST_READY.md` published, Auditor CLEAN) |
| M4 | Final Milestone: E2E Pass & Tier 5 Hardening | Phase 1: pass 100% of Tiers 1–4 E2E tests sequentially; Phase 2: Tier 5 white-box adversarial coverage hardening | M3, E2E (`TEST_READY.md`) | DONE (38/38 E2E tests, 72/72 unit tests, typecheck & build exit 0) |

---

## Interface Contracts

### 1. Core Engine Types & Exports (`src/engine/types.ts`, `src/engine/index.ts`)

```ts
export type Suit = 'spades' | 'hearts' | 'diamonds' | 'clubs';
export type Trump = Suit | 'NT';
export type Rank = 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14; // 11=J, 12=Q, 13=K, 14=A
export type Seat = 0 | 1 | 2 | 3; // 0=South (Human), 1=West (AI), 2=North (AI), 3=East (AI) — clockwise
export type GameMode = 'up' | 'down';

export interface Card {
  readonly suit: Suit;
  readonly rank: Rank;
  readonly id: string;       // Canonical e.g. "spades-14", "clubs-2"
  readonly numericId: number; // Canonical 0..51: suitIndex(clubs=0,diamonds=1,hearts=2,spades=3)*13 + (rank-2)
}

export interface GameSettings {
  readonly suitHierarchyEnabled: boolean;    // default: false
  readonly frischEscalatingMin: boolean;     // default: true
  readonly gameEndMode: 'rounds' | 'score';  // default: 'rounds'
  readonly targetRounds: number;             // default: 10
  readonly targetScore: number;              // default: 200
}

export type Phase =
  | 'setup'
  | 'bidding_opening'
  | 'frisch_passing'
  | 'bidding_contract'
  | 'trick_play'
  | 'round_scoring'
  | 'game_over';

export type BidAction =
  | { readonly type: 'pass'; readonly seat: Seat }
  | { readonly type: 'openBid'; readonly seat: Seat; readonly tricks: number; readonly trump: Trump }
  | { readonly type: 'keepTrump'; readonly seat: Seat; readonly tricks: number }
  | { readonly type: 'changeTrump'; readonly seat: Seat; readonly tricks: number; readonly trump: Trump };

export type GameAction =
  | BidAction
  | { readonly type: 'commitFrischPass'; readonly seat: Seat; readonly cards: readonly [Card, Card, Card] }
  | { readonly type: 'playCard'; readonly seat: Seat; readonly card: Card }
  | { readonly type: 'advanceRound' };

export interface BiddingHistoryEntry {
  readonly seat: Seat;
  readonly action: BidAction;
  readonly frischCount: number;
}

export interface TrickPlay {
  readonly seat: Seat;
  readonly card: Card;
}

export interface CompletedTrick {
  readonly index: number; // 0..12
  readonly leader: Seat;
  readonly plays: readonly TrickPlay[];
  readonly winner: Seat;
}

export interface RoundScoreBreakdown {
  readonly roundNumber: number;
  readonly isTiebreaker: boolean;
  readonly trump: Trump;
  readonly declarer: Seat;
  readonly gameMode: GameMode;
  readonly bids: readonly [number, number, number, number];
  readonly tricksWon: readonly [number, number, number, number];
  readonly deltas: readonly [number, number, number, number];
  readonly cumulativeScores: readonly [number, number, number, number];
}

/** Strictly information-isolated view for a single player (Human UI or AI). NEVER exposes opponents' hidden hands or unrevealed incoming Frisch cards. */
export interface PlayerView {
  readonly phase: Phase;
  readonly settings: GameSettings;
  readonly mySeat: Seat;
  readonly myHand: readonly Card[];
  readonly handCounts: readonly [number, number, number, number];
  readonly dealer: Seat;
  readonly currentTurn: Seat;
  readonly roundNumber: number;
  readonly completedRounds: number;
  readonly isTiebreaker: boolean;
  readonly frischCount: number; // 0..3
  readonly minBid: number;      // 5..8
  readonly hasCommittedFrisch: readonly [boolean, boolean, boolean, boolean];
  readonly frischPassedByMe: readonly Card[]; // Legal memory of own 3 cards passed in latest Frisch
  readonly hasTrump: boolean;
  readonly currentTrump: Trump | null;
  readonly currentHighBid: number | null;
  readonly declarer: Seat | null;
  readonly bids: readonly [number | null, number | null, number | null, number | null];
  readonly openingPasses: number;
  readonly biddingHistory: readonly BiddingHistoryEntry[];
  readonly gameMode: GameMode | null;
  readonly trickIndex: number; // 0..12
  readonly currentTrick: readonly TrickPlay[];
  readonly completedTricks: readonly CompletedTrick[];
  readonly tricksWon: readonly [number, number, number, number];
  readonly scores: readonly [number, number, number, number];
  readonly roundHistory: readonly RoundScoreBreakdown[];
  readonly lastRoundBreakdown: RoundScoreBreakdown | null;
  readonly lastRoundCancelled: boolean;
  readonly winnerSeat: Seat | null;
}
```

Required pure exports from `src/engine/index.ts`:
- `DEFAULT_SETTINGS: GameSettings`
- `SUIT_RANK: Record<Suit, number>` (`clubs: 0, diamonds: 1, hearts: 2, spades: 3`)
- `createGame(settings?: Partial<GameSettings>, seed?: number): GameState`
- `applyAction(state: GameState, action: GameAction): GameState` (throws typed `EngineError` on illegal action)
- `getPlayerView(state: GameState, seat: Seat): PlayerView`
- `getLegalBidActions(stateOrView: GameState | PlayerView, seat: Seat): BidAction[]`
- `getForbiddenKeepBid(stateOrView: GameState | PlayerView, seat: Seat): number | null`
- `canChangeTrump(currentHighBid: number, currentTrump: Trump, newBid: number, newTrump: Trump, minBid: number, suitHierarchyEnabled: boolean): boolean`
- `getLegalCards(hand: readonly Card[], leadSuit: Suit | null): Card[]`
- `resolveTrickWinner(plays: readonly TrickPlay[], trump: Trump): Seat`
- `calculatePlayerScore(bid: number, tricksWon: number, gameMode: GameMode): number`

### 2. AI Module Contract (`src/ai/index.ts`)

```ts
export function chooseFrischPass(view: PlayerView): readonly [Card, Card, Card];
export function chooseBid(view: PlayerView): BidAction;
export function chooseCard(view: PlayerView): Card;
export function computeAiAction(view: PlayerView): GameAction;
```
- **Invariant**: 0 calls to `Math.random`, `Date.now`, `performance.now`, or `crypto.getRandomValues` anywhere in `src/ai/**`.
- **Invariant**: Always returns a strictly legal action for `view.mySeat`.

### 3. UI & E2E Opaque-Box Contract (`src/ui/`)

URL Query Parameters (for deterministic E2E & user convenience):
- `?seed=<integer>` — seeds the deck shuffler deterministically.
- `?fast=1` — reduces AI turn pacing delay to `~10–30ms` and shortens non-blocking transition delays for fast play / E2E tests.

Stable `data-testid` attributes on key user-facing elements:
- Start Screen: `start-screen`, `setting-suit-hierarchy`, `setting-frisch-escalating`, `setting-end-mode-rounds`, `setting-end-mode-score`, `setting-target-rounds`, `setting-target-score`, `start-game-btn`
- Top HUD: `top-hud`, `hud-round`, `hud-trump`, `hud-game-mode`, `hud-frisch`, `btn-scoreboard`, `btn-rules`, `btn-toggle-4color`, `btn-toggle-crt`, `btn-toggle-sound`, `btn-speed-toggle`, `btn-new-game`
- Seats (`0..3`): `player-seat-0` .. `player-seat-3`, `seat-bid-0` .. `seat-bid-3`, `seat-tricks-0` .. `seat-tricks-3`, `seat-score-0` .. `seat-score-3`
- Hand & Trick Area: `player-hand`, `card-<card.id>` (e.g. `card-spades-14`), `trick-area`, `trick-slot-0` .. `trick-slot-3`
- Bidding Panel: `bidding-panel`, `btn-pass`, `tab-keep-trump`, `tab-change-trump`, `bid-open-<n>-<trump>`, `bid-keep-<n>`, `bid-change-<n>-<trump>`, `rule-of-13-notice`
- Frisch Overlay: `frisch-overlay`, `btn-confirm-frisch`
- Modals: `round-summary-modal`, `btn-next-round`, `scoreboard-modal`, `rules-modal`, `game-over-modal`, `btn-play-again`

---

## Code Layout & Exclusive File Ownership

```text
/home/antigravity/
├── RULES.md                    # Read-only Single Source of Truth
├── PROJECT.md                  # Owned by Project Orchestrator
├── TEST_INFRA.md               # Owned by E2E Testing Track
├── TEST_READY.md               # Owned by E2E Testing Track
├── package.json                # Owned by M1 (read-only for M2/M3/E2E)
├── tsconfig.json               # Owned by M1
├── vite.config.ts              # Owned by M1
├── vitest.config.ts            # Owned by M1
├── playwright.config.ts        # Owned by M1
├── index.html                  # Owned by M1 (UI fonts/RTL shell)
├── src/
│   ├── engine/                 # Owned by M1
│   ├── ai/                     # Owned by M2
│   ├── ui/                     # Owned by M3
│   ├── App.tsx                 # Owned by M3 (M1 creates minimal mountable entry only if needed for build)
│   └── main.tsx                # Owned by M3
└── tests/
    ├── engine/                 # Owned by M1
    ├── ai/                     # Owned by M2
    ├── ui/                     # Owned by M3
    └── e2e/                    # Owned by E2E Testing Track
```

### Canonical Verification Commands
- Typecheck: `npm run typecheck` (`tsc --noEmit`)
- Unit/Component Tests: `npm test` (`vitest run`)
- Scoped Unit Tests: `npx vitest run tests/engine/`, `npx vitest run tests/ai/`, `npx vitest run tests/ui/`
- Production Build: `npm run build` (`vite build`)
- E2E Tests: `npm run test:e2e` (`npx playwright test`)
