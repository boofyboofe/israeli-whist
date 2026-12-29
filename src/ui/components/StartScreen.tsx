import { useState, type FormEvent } from 'react';
import { DEFAULT_SETTINGS, type GameSettings } from '../../engine';
import {
  AI_DIFFICULTY_META,
  DEFAULT_AI_DIFFICULTY,
  type AiDifficultyPreset,
  type AiDifficultySelection,
  type CustomAiDepth,
} from '../../ai';

interface StartScreenProps {
  onStart: (settings: GameSettings) => void;
  aiDifficulty?: AiDifficultySelection;
  onChangeAiDifficulty?: (selection: AiDifficultySelection) => void;
}

function parsePositiveInt(raw: string): number | null {
  if (raw.trim() === '') return null;
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

const HERO_CARDS = [
  { symbol: '♠', color: '#1c222e', rot: '-16deg', tx: '6px', ty: '8px', delay: '0s' },
  { symbol: '♥', color: '#e63946', rot: '-5deg', tx: '2px', ty: '1px', delay: '0.2s' },
  { symbol: '♦', color: '#0077cc', rot: '5deg', tx: '-2px', ty: '1px', delay: '0.4s' },
  { symbol: '♣', color: '#15803d', rot: '16deg', tx: '-6px', ty: '8px', delay: '0.6s' },
] as const;

export function StartScreen({
  onStart,
  aiDifficulty,
  onChangeAiDifficulty,
}: StartScreenProps) {
  const [suitHierarchyEnabled, setSuitHierarchyEnabled] = useState<boolean>(
    DEFAULT_SETTINGS.suitHierarchyEnabled,
  );
  const [frischEscalatingMin, setFrischEscalatingMin] = useState<boolean>(
    DEFAULT_SETTINGS.frischEscalatingMin,
  );
  const [gameEndMode, setGameEndMode] = useState<'rounds' | 'score'>(
    DEFAULT_SETTINGS.gameEndMode,
  );
  const [targetRoundsRaw, setTargetRoundsRaw] = useState<string>(
    String(DEFAULT_SETTINGS.targetRounds),
  );
  const [targetScoreRaw, setTargetScoreRaw] = useState<string>(
    String(DEFAULT_SETTINGS.targetScore),
  );
  const [localDifficulty, setLocalDifficulty] = useState<AiDifficultySelection>(
    DEFAULT_AI_DIFFICULTY,
  );

  const effectiveDifficulty = aiDifficulty ?? localDifficulty;
  const updateDifficulty = (next: AiDifficultySelection) => {
    if (onChangeAiDifficulty) {
      onChangeAiDifficulty(next);
    } else {
      setLocalDifficulty(next);
    }
  };
  const setPreset = (preset: AiDifficultyPreset) => {
    updateDifficulty({ ...effectiveDifficulty, preset });
  };
  const setCustomField = <K extends keyof CustomAiDepth>(
    key: K,
    value: CustomAiDepth[K],
  ) => {
    updateDifficulty({
      preset: 'custom',
      custom: { ...effectiveDifficulty.custom, [key]: value },
    });
  };

  const activeMeta =
    AI_DIFFICULTY_META.find((m) => m.id === effectiveDifficulty.preset) ??
    AI_DIFFICULTY_META[3];

  const parsedRounds = parsePositiveInt(targetRoundsRaw);
  const parsedScore = parsePositiveInt(targetScoreRaw);

  let validationError: string | null = null;
  if (gameEndMode === 'rounds' && parsedRounds === null) {
    validationError = 'מספר הסיבובים חייב להיות מספר שלם חיובי (1 ומעלה).';
  } else if (gameEndMode === 'score' && parsedScore === null) {
    validationError = 'ניקוד היעד חייב להיות מספר שלם חיובי (1 ומעלה).';
  }

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (validationError !== null) return;

    onStart({
      suitHierarchyEnabled,
      frischEscalatingMin,
      gameEndMode,
      targetRounds: parsedRounds ?? DEFAULT_SETTINGS.targetRounds,
      targetScore: parsedScore ?? DEFAULT_SETTINGS.targetScore,
    });
  };

  return (
    <section className="start-screen" data-testid="start-screen">
      <div className="start-hero">
        <div className="start-card-fan" aria-hidden="true">
          {HERO_CARDS.map((card) => (
            <div
              key={card.symbol}
              className="start-mini-card"
              style={{
                color: card.color,
                ['--fan-rot' as string]: card.rot,
                ['--fan-tx' as string]: card.tx,
                ['--fan-ty' as string]: card.ty,
                ['--fan-delay' as string]: card.delay,
              }}
            >
              <span className="start-mini-card-pip">{card.symbol}</span>
            </div>
          ))}
        </div>
        <h1 className="start-logo">ויסט ישראלי</h1>
      </div>

      <form className="balatro-panel start-card" onSubmit={handleSubmit} noValidate>
        <div className="start-section">
          <div className="start-section-header">
            <span className="start-section-title">רמת קושי</span>
            <span className="start-section-hint" data-testid="difficulty-description">
              {activeMeta.description}
            </span>
          </div>
          <div
            className="difficulty-grid"
            role="radiogroup"
            aria-label="רמת קושי של המחשב"
          >
            {AI_DIFFICULTY_META.map((meta) => {
              const isActive = effectiveDifficulty.preset === meta.id;
              const activeCls = isActive
                ? meta.badgeColor === 'gold'
                  ? 'balatro-btn--gold'
                  : meta.badgeColor === 'emerald'
                    ? 'balatro-btn--emerald'
                    : meta.badgeColor === 'blue'
                      ? 'balatro-btn--blue'
                      : meta.badgeColor === 'purple'
                        ? 'balatro-btn--purple'
                        : 'balatro-btn--crimson'
                : '';
              return (
                <button
                  key={meta.id}
                  type="button"
                  role="radio"
                  aria-checked={isActive}
                  data-testid={`difficulty-preset-${meta.id}`}
                  className={`balatro-btn difficulty-btn ${activeCls} ${isActive ? 'difficulty-btn--active' : ''}`}
                  onClick={() => setPreset(meta.id)}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>

          {effectiveDifficulty.preset === 'custom' && (
            <div
              className="custom-depth-panel"
              data-testid="custom-depth-panel"
            >
              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-worlds">עולמות מדומיינים</label>
                  <span className="ltr-num mono-num">
                    {effectiveDifficulty.custom.worlds}
                  </span>
                </div>
                <input
                  id="slider-worlds"
                  type="range"
                  min={1}
                  max={32}
                  step={1}
                  data-testid="custom-slider-worlds"
                  value={effectiveDifficulty.custom.worlds}
                  onChange={(e) => setCustomField('worlds', Number(e.target.value))}
                />
              </div>

              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-endgame">עומק סיום (לקיחות)</label>
                  <span className="ltr-num mono-num">
                    {effectiveDifficulty.custom.endgameDepth}
                  </span>
                </div>
                <input
                  id="slider-endgame"
                  type="range"
                  min={3}
                  max={7}
                  step={1}
                  data-testid="custom-slider-endgame"
                  value={effectiveDifficulty.custom.endgameDepth}
                  onChange={(e) =>
                    setCustomField('endgameDepth', Number(e.target.value))
                  }
                />
              </div>

              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-nodes">צמתים לעולם</label>
                  <span className="ltr-num mono-num">
                    {effectiveDifficulty.custom.searchNodes.toLocaleString('en-US')}
                  </span>
                </div>
                <input
                  id="slider-nodes"
                  type="range"
                  min={5000}
                  max={45000}
                  step={2500}
                  data-testid="custom-slider-nodes"
                  value={effectiveDifficulty.custom.searchNodes}
                  onChange={(e) =>
                    setCustomField('searchNodes', Number(e.target.value))
                  }
                />
              </div>

              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-bidding">סימולציות הכרזה</label>
                  <span className="ltr-num mono-num">
                    {effectiveDifficulty.custom.biddingRollouts}
                  </span>
                </div>
                <input
                  id="slider-bidding"
                  type="range"
                  min={0}
                  max={24}
                  step={2}
                  data-testid="custom-slider-bidding"
                  value={effectiveDifficulty.custom.biddingRollouts}
                  onChange={(e) =>
                    setCustomField('biddingRollouts', Number(e.target.value))
                  }
                />
              </div>
            </div>
          )}
        </div>

        <div className="start-options-grid">
          <div className="start-subpanel">
            <span className="start-section-title">אורך משחק</span>
            <div className="end-mode-toggle" role="radiogroup" aria-label="תנאי סיום המשחק">
              <label
                className={`end-mode-option ${gameEndMode === 'rounds' ? 'end-mode-option--active' : ''}`}
              >
                <input
                  type="radio"
                  name="gameEndMode"
                  value="rounds"
                  className="start-radio"
                  data-testid="setting-end-mode-rounds"
                  checked={gameEndMode === 'rounds'}
                  onChange={() => setGameEndMode('rounds')}
                />
                <span>סיבובים</span>
              </label>

              <label
                className={`end-mode-option ${gameEndMode === 'score' ? 'end-mode-option--active' : ''}`}
              >
                <input
                  type="radio"
                  name="gameEndMode"
                  value="score"
                  className="start-radio"
                  data-testid="setting-end-mode-score"
                  checked={gameEndMode === 'score'}
                  onChange={() => setGameEndMode('score')}
                />
                <span>ניקוד יעד</span>
              </label>
            </div>

            {gameEndMode === 'rounds' ? (
              <div className="start-target-row">
                <div className="number-controls">
                  {[5, 10, 13].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`balatro-btn balatro-btn--sm start-preset-btn ${
                        parsedRounds === preset ? 'balatro-btn--gold' : ''
                      }`}
                      onClick={() => setTargetRoundsRaw(String(preset))}
                    >
                      <span className="ltr-num">{preset}</span>
                    </button>
                  ))}
                </div>
                <input
                  id="target-rounds-input"
                  aria-label="מספר סיבובים"
                  type="number"
                  min={1}
                  step={1}
                  data-testid="setting-target-rounds"
                  className="balatro-input start-target-input ltr-num"
                  value={targetRoundsRaw}
                  onChange={(e) => setTargetRoundsRaw(e.target.value)}
                />
              </div>
            ) : (
              <div className="start-target-row">
                <div className="number-controls">
                  {[100, 200, 300].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`balatro-btn balatro-btn--sm start-preset-btn ${
                        parsedScore === preset ? 'balatro-btn--gold' : ''
                      }`}
                      onClick={() => setTargetScoreRaw(String(preset))}
                    >
                      <span className="ltr-num">{preset}</span>
                    </button>
                  ))}
                </div>
                <input
                  id="target-score-input"
                  aria-label="ניקוד יעד"
                  type="number"
                  min={1}
                  step={1}
                  data-testid="setting-target-score"
                  className="balatro-input start-target-input ltr-num"
                  value={targetScoreRaw}
                  onChange={(e) => setTargetScoreRaw(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="start-subpanel">
            <span className="start-section-title">חוקי שולחן</span>

            <label
              className="start-toggle-row"
              title="כשמופעל: NT > ♠ > ♥ > ♦ > ♣ באותו מספר. (NT תמיד גובר על צורה)"
            >
              <div className="setting-info">
                <span className="start-toggle-title">דירוג צורות במכרז</span>
                <span className="start-toggle-hint ltr-num">
                  NT &gt; ♠ &gt; ♥ &gt; ♦ &gt; ♣
                </span>
              </div>
              <input
                type="checkbox"
                data-testid="setting-suit-hierarchy"
                className="balatro-switch"
                checked={suitHierarchyEnabled}
                onChange={(e) => setSuitHierarchyEnabled(e.target.checked)}
              />
            </label>

            <label
              className="start-toggle-row"
              title="כשמופעל: המינימום עולה בכל פריש (5 → 6 → 7 → 8)."
            >
              <div className="setting-info">
                <span className="start-toggle-title">העלאת מינימום בפריש</span>
                <span className="start-toggle-hint ltr-num">5 → 6 → 7 → 8</span>
              </div>
              <input
                type="checkbox"
                data-testid="setting-frisch-escalating"
                className="balatro-switch"
                checked={frischEscalatingMin}
                onChange={(e) => setFrischEscalatingMin(e.target.checked)}
              />
            </label>
          </div>
        </div>

        {validationError && (
          <div className="validation-error" role="alert" data-testid="settings-error">
            {validationError}
          </div>
        )}

        <button
          type="submit"
          data-testid="start-game-btn"
          className="balatro-btn balatro-btn--gold start-cta-btn"
          disabled={validationError !== null}
        >
          התחל משחק
        </button>
      </form>
    </section>
  );
}
