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
      <form className="balatro-panel start-card" onSubmit={handleSubmit} noValidate>
        <div className="start-header">
          <h1 className="start-logo">ויסט ישראלי</h1>
          <p className="start-subtitle">
            4 שחקנים • 3 יריבי מחשב רציונליים • חוקים רשמיים
          </p>
          <div className="start-suits-row" aria-hidden="true">
            <span style={{ color: '#e63946' }}>♥</span>
            <span style={{ color: '#f5b82e' }}>♠</span>
            <span style={{ color: '#009dff' }}>♦</span>
            <span style={{ color: '#4bc292' }}>♣</span>
          </div>
        </div>

        <div className="settings-group">
          <div
            className="setting-row"
            style={{ flexDirection: 'column', alignItems: 'stretch' }}
          >
            <span className="setting-title">רמת קושי של המחשב (AI)</span>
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
            <span className="setting-desc" data-testid="difficulty-description">
              {activeMeta.description}
            </span>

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
                    <label htmlFor="slider-endgame">עומק חיפוש סיום (לקיחות)</label>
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
                    <label htmlFor="slider-nodes">תקציב צמתים לעולם</label>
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

          <label className="setting-row">
            <div className="setting-info">
              <span className="setting-title">דירוג צורות במכרז</span>
              <span className="setting-desc">
                כשמופעל: <span className="ltr-num">NT &gt; ♠ &gt; ♥ &gt; ♦ &gt; ♣</span> באותו מספר. (NT תמיד גובר על צורה)
              </span>
            </div>
            <input
              type="checkbox"
              data-testid="setting-suit-hierarchy"
              className="setting-checkbox"
              checked={suitHierarchyEnabled}
              onChange={(e) => setSuitHierarchyEnabled(e.target.checked)}
            />
          </label>

          <label className="setting-row">
            <div className="setting-info">
              <span className="setting-title">העלאת מינימום בפריש</span>
              <span className="setting-desc">
                כשמופעל: המינימום עולה בכל פריש (<span className="ltr-num">5 → 6 → 7 → 8</span>).
              </span>
            </div>
            <input
              type="checkbox"
              data-testid="setting-frisch-escalating"
              className="setting-checkbox"
              checked={frischEscalatingMin}
              onChange={(e) => setFrischEscalatingMin(e.target.checked)}
            />
          </label>

          <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
            <span className="setting-title">תנאי סיום המשחק</span>
            <div className="end-mode-toggle" role="radiogroup" aria-label="תנאי סיום המשחק">
              <label
                className={`end-mode-option ${gameEndMode === 'rounds' ? 'end-mode-option--active' : ''}`}
              >
                <input
                  type="radio"
                  name="gameEndMode"
                  value="rounds"
                  data-testid="setting-end-mode-rounds"
                  checked={gameEndMode === 'rounds'}
                  onChange={() => setGameEndMode('rounds')}
                />
                לפי מספר סיבובים
              </label>

              <label
                className={`end-mode-option ${gameEndMode === 'score' ? 'end-mode-option--active' : ''}`}
              >
                <input
                  type="radio"
                  name="gameEndMode"
                  value="score"
                  data-testid="setting-end-mode-score"
                  checked={gameEndMode === 'score'}
                  onChange={() => setGameEndMode('score')}
                />
                לפי ניקוד יעד
              </label>
            </div>
          </div>

          {gameEndMode === 'rounds' ? (
            <div className="number-setting-row">
              <label htmlFor="target-rounds-input" className="setting-title">
                מספר סיבובים:
              </label>
              <div className="number-controls">
                {[5, 10, 13].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="balatro-btn balatro-btn--sm"
                    onClick={() => setTargetRoundsRaw(String(preset))}
                  >
                    <span className="ltr-num">{preset}</span>
                  </button>
                ))}
                <input
                  id="target-rounds-input"
                  type="number"
                  min={1}
                  step={1}
                  data-testid="setting-target-rounds"
                  className="balatro-input ltr-num"
                  value={targetRoundsRaw}
                  onChange={(e) => setTargetRoundsRaw(e.target.value)}
                />
              </div>
            </div>
          ) : (
            <div className="number-setting-row">
              <label htmlFor="target-score-input" className="setting-title">
                ניקוד יעד:
              </label>
              <div className="number-controls">
                {[100, 200, 300].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className="balatro-btn balatro-btn--sm"
                    onClick={() => setTargetScoreRaw(String(preset))}
                  >
                    <span className="ltr-num">{preset}</span>
                  </button>
                ))}
                <input
                  id="target-score-input"
                  type="number"
                  min={1}
                  step={1}
                  data-testid="setting-target-score"
                  className="balatro-input ltr-num"
                  value={targetScoreRaw}
                  onChange={(e) => setTargetScoreRaw(e.target.value)}
                />
              </div>
            </div>
          )}
        </div>

        {validationError && (
          <div className="validation-error" role="alert" data-testid="settings-error">
            {validationError}
          </div>
        )}

        <button
          type="submit"
          data-testid="start-game-btn"
          className="balatro-btn balatro-btn--gold balatro-btn--lg"
          disabled={validationError !== null}
        >
          התחל משחק 🃏
        </button>
      </form>
    </section>
  );
}
