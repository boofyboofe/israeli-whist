# E2E Testing Infrastructure (`TEST_INFRA.md`) — Israeli Whist (ויסט ישראלי)

> **Single Source of Truth for Game Rules**: `/home/antigravity/RULES.md`
> **Project Plan & Frozen UI/E2E Contract**: `/home/antigravity/PROJECT.md`
> **Verbatim User Request**: `/home/antigravity/.agents/teamwork/ORIGINAL_REQUEST.md`
> **Canonical E2E Command**: `npm run test:e2e` (`npx playwright test`)

---

## 1. Architecture & Opaque-Box Principles

The E2E test suite (`tests/e2e/**`) tests Israeli Whist strictly as an **end user** interacting with the rendered browser application via Playwright (`@playwright/test` using preinstalled Chrome with `--no-sandbox`).

### Hard Opaque-Box Rules
1. **Zero Internal Imports**: Files under `tests/e2e/**` MUST NEVER import from `src/engine/`, `src/ai/`, or `src/ui/`.
2. **Zero Internal State Peeking**: Tests NEVER access `window.__debug`, React fiber internals, or private storage.
3. **Frozen Public Contract Only**: All selectors use ONLY the frozen `data-testid` attributes and URL query parameters (`?seed=<integer>&fast=1`) defined in `PROJECT.md § Interface Contracts §3`, plus standard DOM/ARIA attributes (`disabled`, `aria-disabled`, `aria-checked`, `aria-pressed`, `dir`, `canvas`, bounding boxes).
4. **Zero PRNG Deck-Order Assumptions**: Tests NEVER hardcode "seed X gives Seat 0 Ace of Spades". Instead, tests inspect visible DOM cards/bids and use bounded deterministic seed seekers for conditional states (e.g., Frisch, 4th-bidder Rule of 13, non-Spades trump overcalls).
5. **Independent Scoring Oracle**: Exact `RULES.md §5` scoring math is implemented independently inside `tests/e2e/helpers/whistPage.ts` and verified against rendered scores on every completed round.
6. **Zero Arbitrary Sleeps**: Synchronization uses Playwright auto-waiting and `expect.poll(...)` state transitions rather than fixed `waitForTimeout()` sleeps.

### Directory Structure (Exclusive E2E Ownership)
```text
tests/e2e/
├── helpers/
│   └── whistPage.ts           # Opaque-box Page Object Model, DOM readers, RULES.md oracle, state seekers, layout & error helpers
├── tier1-features.spec.ts     # Tier 1: Core feature coverage (T1-01 .. T1-15)
├── tier2-boundaries.spec.ts   # Tier 2: Boundary, edge & corner cases + mobile/tablet layout (T2-01 .. T2-11)
├── tier3-interactions.spec.ts # Tier 3: Pairwise cross-feature interactions (T3-01 .. T3-07)
└── tier4-scenarios.spec.ts    # Tier 4: Full playable end-to-end sessions & determinism (T4-01 .. T4-05)
```

---

## 2. Defensive Contract-Handling Patterns

Because the UI (`M3`) is built in parallel against the frozen contract in `PROJECT.md §3`, `WhistPage` handles all valid UI implementations cleanly:

- **Boolean Setting Toggles** (`setting-suit-hierarchy`, `setting-frisch-escalating`): Supports `<input type="checkbox">` (direct or nested), `role="switch"` (`aria-checked`), `aria-pressed`, and `data-state`.
- **End-Mode & Numeric Inputs** (`setting-end-mode-rounds`, `setting-end-mode-score`, `setting-target-rounds`, `setting-target-score`): Selects the mode before resolving the direct or nested `<input>` and uses `fill()`.
- **Unified Bidding Lifecycle** (`bidding-panel`, `btn-pass`, `tab-keep-trump`, `tab-change-trump`, `bid-open-*`, `bid-keep-*`, `bid-change-*`, `rule-of-13-notice`):
  - Handles multi-pass and repeated human bidding turns (whenever an AI executes `changeTrump` and resets prior contracts).
  - Treats forbidden bids (Rule of 13, `NT < 7`, `suitHierarchyEnabled=false` same-level suits) as validly blocked whether disabled (`disabled`/`aria-disabled="true"`) OR omitted from the DOM.
- **Clockwise `leadSuit` Deduction**: Because play is strictly clockwise (`0 → 1 → 2 → 3 → 0`), on Seat 0's turn in `trick_play`, counting occupied slots among `trick-slot-1..3` uniquely identifies the trick leader (`0` → Seat 0 leads, `1` → Seat 3 led, `2` → Seat 2 led, `3` → Seat 1 led) and thus `leadSuit`.
- **RTL & Unicode Parsing**: Normalizes Unicode minus `\u2212` → `-`, strips directional marks `\u200e`/`\u200f`, and parses both Hebrew and English/symbol labels for trump (`♠/♥/♦/♣/NT`, `עלה/לב/יהלום/תלתן/ללא שליט`) and game mode (`Up/Over/מעל/עולה` vs `Down/Under/מתחת/יורד`).
- **Modal Closing & Final-Round Transitions**: Closes `scoreboard-modal` and `rules-modal` via `Escape` with fallback to close button / opener toggle. After Trick 13 of the final round, handles both `round-summary-modal` → `btn-next-round` → `game-over-modal` and direct `game-over-modal`.

---

## 3. 4-Tier Methodology & Coverage Thresholds

| Tier | File | Focus | Test Count | Pass Threshold |
|---|---|---|---|---|
| **Tier 1** | `tier1-features.spec.ts` | Every user-facing feature in `ORIGINAL_REQUEST.md`, `RULES.md`, `PROJECT.md § Feature Inventory` | 15 (`T1-01..T1-15`) | 100% pass |
| **Tier 2** | `tier2-boundaries.spec.ts` | Boundary values, rule invariants, invalid input rejection, follow-suit blocks, 0-bid scoring, mobile (`390x844`) & tablet (`768x1024`) layout | 11 (`T2-01..T2-11`) | 100% pass |
| **Tier 3** | `tier3-interactions.spec.ts` | Pairwise feature combinations (`suitHierarchy × changeTrump`, `frischEscalatingMin × Frisch`, `Rule of 13 × changeTrump`, `score mode × targetScore`, `keepTrump × Up/Down`, `Up/Down × 0-bid`, `HUD toggles × mid-round state`) | 7 (`T3-01..T3-07`) | 100% pass |
| **Tier 4** | `tier4-scenarios.spec.ts` | Full playable sessions (1-round, 2-round, score mode, deterministic replay, zero console/page/network errors) | 5 (`T4-01..T4-05`) | 100% pass |
| **Total** | `tests/e2e/*.spec.ts` | Full opaque-box E2E verification | **38 tests** | **100% pass, 0 skips, 0 console/page errors** |

---

## 4. Feature-to-Test Traceability Matrix

| # | Feature (`PROJECT.md § Feature Inventory`) | `RULES.md` Invariants | Tier 1 | Tier 2 | Tier 3 | Tier 4 |
|---|---|---|---|---|---|---|
| 1 | `suitHierarchyEnabled` setting | Inv #2, #3 | `T1-01`, `T1-02`, `T1-08` | `T2-03` | `T3-01`, `T3-03` | — |
| 2 | `frischEscalatingMin` setting | Inv #7, #8 | `T1-01`, `T1-02`, `T1-06` | `T2-05` | `T3-02` | — |
| 3 | `gameEndMode` setting (`rounds` / `score`) | §1 | `T1-01`, `T1-02`, `T1-13` | `T2-01` | `T3-04` | `T4-01`, `T4-03` |
| 4 | `targetRounds` setting | §1 | `T1-01`, `T1-02`, `T1-13` | `T2-01` | — | `T4-01`, `T4-02` |
| 5 | `targetScore` setting | §1 | `T1-02`, `T1-13` | `T2-01` | `T3-04` | `T4-03` |
| 6 | 4-Player Table & 52-Card Seeded Deal | §2 | `T1-03` | `T2-02` | — | `T4-04` |
| 7 | Clockwise Dealer Rotation | §2 | `T1-12` | — | — | `T4-02` |
| 8 | Opening Pass (`hasTrump === false`) | §3.א | `T1-04`, `T1-05`, `T1-06` | — | `T3-02` | `T4-01` |
| 9 | Opening Bid (`openBid`, min 5 / NT 7) | Inv #7 | `T1-04` | `T2-04` | — | `T4-01` |
| 10 | Frisch 3-Card Passing (blind left pass) | Inv #8 | `T1-06` | `T2-05` | `T3-02` | — |
| 11 | Frisch Max-3 Cancel & Redeal | Inv #8 | *(Covered in M1 unit & M4 Tier 5 — see Note below)* | — | — | — |
| 12 | Unified `keepTrump` (`0..13`, keeps declarer) | Inv #1, #5 | `T1-07` | `T2-06` | `T3-05` | `T4-01` |
| 13 | Unified `changeTrump` (overcall & full bid reset) | Inv #1–#4, #7 | `T1-08` | `T2-03`, `T2-04` | `T3-01`, `T3-03` | `T4-02` |
| 14 | Rule of 13 Enforcement (4th bidder `keepTrump` only) | Inv #6 | `T1-09` | `T2-07` | `T3-03` | `T4-01` |
| 15 | Up (Over) vs Down (Under) Mode | §3.ה | `T1-10` | — | `T3-05`, `T3-06` | `T4-01`, `T4-02` |
| 16 | Trick Leadership & Clockwise Play | §4 | `T1-11` | `T2-06` | `T3-07` | `T4-01`, `T4-02` |
| 17 | Follow Suit & Trumping Rules | §4 | `T1-11` | `T2-08` | — | `T4-01` |
| 18 | Trick Winner Evaluation | §4 | `T1-11` | `T2-08` | — | `T4-01`, `T4-02` |
| 19 | Exact Contract Scoring Engine (incl. 0-bid & all-fail) | Inv #9 | `T1-12` | `T2-09` | `T3-06` | `T4-01`, `T4-02`, `T4-03` |
| 20 | Game End & Tiebreaker Rounds | §1 | `T1-13` | `T2-01` | `T3-04` | `T4-01`, `T4-02`, `T4-03` |
| 21 | Zero-Randomness Purely Rational AI | `ORIGINAL_REQUEST.md` | — | — | — | `T4-04` |
| 22 | Balatro-Inspired Juicy Responsive UI (RTL, canvas, toggles, modals, viewports) | `ORIGINAL_REQUEST.md` | `T1-01`, `T1-14`, `T1-15` | `T2-10`, `T2-11` | `T3-07` | `T4-05` |

> **Opaque-Box Scoping Note**: Ultra-rare probabilistic states that cannot be forced deterministically via the public UI without white-box PRNG/state injection — specifically 3 consecutive all-pass Frisch rounds (Feature #11) and exact multi-way 1st-place tiebreakers (Feature #20 tiebreaker branch) — are exhaustively tested in M1 engine unit tests (`tests/engine/`) and M4 Tier 5 white-box adversarial tests. Opaque-box E2E tests cover 1st-round Frisch passing, blind card hiding, `frischEscalatingMin` true/false comparison, and both `"rounds"` and `"score"` game completion without flaky PRNG assumptions.
