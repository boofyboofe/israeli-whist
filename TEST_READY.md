# E2E Test Suite Ready (`TEST_READY.md`) — Israeli Whist (ויסט ישראלי)

- **Status**: `READY` (Verified via 4 iterations & 5/5 Strict AND Gate PASS: 2 Reviewers `APPROVE`, 2 Challengers `PASS`, Forensic Auditor `CLEAN`)
- **Command**: `npm run test:e2e`
- **Discovery Check**: `npx playwright test --list` -> `Total: 38 tests in 4 files` (exit code `0`)
- **Typecheck**: `npm run typecheck` (`./node_modules/.bin/tsc --noEmit`) -> exit code `0` (strict mode, zero errors)
- **Architecture & Traceability**: `/home/antigravity/TEST_INFRA.md`

---

## Suite Summary (4-Tier Opaque-Box Playwright E2E)

| Tier | File | Tests | Focus |
|---|---|---:|---|
| Helper | `/home/antigravity/tests/e2e/helpers/whistPage.ts` | — | 100% opaque-box `WhistPage` POM, independent `RULES.md §5` scoring oracle, clockwise `leadSuit` deduction, RTL/Hebrew/Unicode parsers, bounded deterministic state seekers, responsive overflow/overlap helpers, console/page error collectors |
| Tier 1 | `/home/antigravity/tests/e2e/tier1-features.spec.ts` | 15 | Core feature coverage (`T1-01`..`T1-15`): RTL Hebrew + Balatro `<canvas>`, all 5 optional settings & defaults, 13-card deal & HUD, opening pass/bid, Frisch blind 3-card swap, unified `keepTrump`/`changeTrump`, Rule of 13, Up/Down mode, 13-trick play, exact round scoring, Game Over + Play Again, Scoreboard & Rules modals, HUD toggles |
| Tier 2 | `/home/antigravity/tests/e2e/tier2-boundaries.spec.ts` | 11 | Boundary & corner cases (`T2-01`..`T2-11`): invalid/min target inputs, 52-card conservation (post-Frisch), `suitHierarchyEnabled=false` same-level suit block + `NT` override, `NT < 7` floor, Frisch selection boundaries, `keepTrump > currentHighBid` keeps declarer, Rule of 13 boundary (incl. `sum > 13` no-block), follow-suit illegal card block & void freedom, 0-bid success (`+50`/`+25`) & failure (`-50+10*(k-1)`), mobile (`390x844`) & tablet (`768x1024`) zero-overlap/zero-overflow checks |
| Tier 3 | `/home/antigravity/tests/e2e/tier3-interactions.spec.ts` | 7 | Pairwise cross-feature interactions (`T3-01`..`T3-07`): `suitHierarchyEnabled=true × changeTrump`, `frischEscalatingMin (true vs false) × Frisch` same-seed replay (reset-safe under Inv #4), `Rule of 13 × changeTrump`, `gameEndMode="score" × targetScore`, `keepTrump × Up/Down`, `Up/Down × 0-bid scoring`, HUD toggles & modals × mid-round state persistence |
| Tier 4 | `/home/antigravity/tests/e2e/tier4-scenarios.spec.ts` | 5 | Complete playable sessions (`T4-01`..`T4-05`): full 1-round game, full 2-round game with cumulative scores & scoreboard history, full score-mode game, bit-for-bit deterministic replay on identical `?seed=777&fast=1`, zero console/page/network errors across full session |
| **Total** | `tests/e2e/**` | **38** | **0 `src/` imports · 0 `waitForTimeout` · 0 `test.skip`/`test.fixme` · 100% frozen `PROJECT.md §3` `data-testid` contract** |

---

## Feature Checklist (`ORIGINAL_REQUEST.md`, `RULES.md`, `PROJECT.md § Feature Inventory`)

- [x] **#1–#5 Optional Game Settings**: `suitHierarchyEnabled` (default `false`), `frischEscalatingMin` (default `true`), `gameEndMode` (`"rounds"`/`"score"`), `targetRounds` (default `10`), `targetScore` (default `200`), invalid input rejection.
- [x] **#6–#7 Table & Deal**: 4-player table, 13 unique cards dealt to Seat 0, 52-card conservation, clockwise dealer rotation.
- [x] **#8–#10 Opening Bidding & Frisch**: `Pass`, `openBid` (min `5` suit / `7` NT), Frisch 3-card blind left pass with hidden incoming cards until confirmation, `frischEscalatingMin` true (`6`) vs false (`5`).
- [x] **#12–#15 Unified Bidding, Rule of 13, Up/Down**: `keepTrump` (0..13, raises high bid without changing declarer), `changeTrump` (legal overcall resets all other bids & updates declarer), `NT` superiority even when `suitHierarchyEnabled=false`, Rule of 13 ONLY on 4th bidder's `keepTrump` (never on `changeTrump` or `sum > 13`), Up vs Down badge.
- [x] **#16–#18 Trick Play**: Declarer leads Trick 1, clockwise play, mandatory follow-suit (illegal off-suit cards blocked), void freedom, 13 tricks summing to 13.
- [x] **#19–#20 Exact Scoring & Game End**: Independent `RULES.md §5` oracle verified on every completed round (`n^2+10`, `-10*|k-n|`, 0-bid `+50` Down / `+25` Up, 0-bid fail `-50+10*(k-1)`), both `"rounds"` and `"score"` game endings, tiebreaker-safe full game completion, `Play Again` reset.
- [x] **#21 Zero-Randomness Rational AI**: Verified bit-for-bit deterministic replay with identical `?seed=777&fast=1` across fresh browser contexts.
- [x] **#22 Balatro-Inspired Juicy Responsive UI**: Felt/particle `<canvas>`, RTL `dir="rtl"`, numeric formatting, 4-color / CRT / sound / speed toggles, Scoreboard & Rules modals, mobile (`390x844`) & tablet (`768x1024`) zero-overlap/zero-overflow checks, zero console/page/request errors.

*(Note: Ultra-rare probabilistic states — 3rd-Frisch round cancel (#11) and exact multi-way 1st-place tiebreaker (#20 tiebreaker branch) — are documented in `TEST_INFRA.md` for M1 unit tests and M4 Tier 5 white-box adversarial coverage so opaque-box E2E remains 100% deterministic and non-flaky.)*
