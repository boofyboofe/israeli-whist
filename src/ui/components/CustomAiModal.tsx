import { useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_AI_MODEL_ID,
  listAiModels,
  type AiDifficultySelection,
  type CustomAiDepth,
} from '../../ai';

interface CustomAiModalProps {
  selection: AiDifficultySelection;
  onSelectModel: (modelId: string) => void;
  onChangeCustomField: <K extends keyof CustomAiDepth>(
    key: K,
    value: CustomAiDepth[K],
  ) => void;
  onClose: () => void;
}

type ModalTab = 'models' | 'sliders';

export function CustomAiModal({
  selection,
  onSelectModel,
  onChangeCustomField,
  onClose,
}: CustomAiModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>('models');
  const models = useMemo(() => [...listAiModels()].reverse(), []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="בחירת מודל AI"
      onClick={onClose}
    >
      <div
        className="balatro-panel modal-card custom-ai-modal"
        data-testid="custom-ai-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 className="modal-title">🤖 בחירת מודל AI</h2>
          <button
            type="button"
            className="balatro-btn balatro-btn--sm"
            onClick={onClose}
            aria-label="סגור בחירת מודל"
          >
            ✕
          </button>
        </div>

        <div className="custom-ai-tabs" role="tablist" aria-label="אפשרויות התאמה אישית">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'models'}
            data-testid="custom-tab-models"
            className={`balatro-btn balatro-btn--sm custom-ai-tab ${
              activeTab === 'models' ? 'balatro-btn--gold' : ''
            }`}
            onClick={() => setActiveTab('models')}
          >
            כל המודלים ({models.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'sliders'}
            data-testid="custom-tab-sliders"
            className={`balatro-btn balatro-btn--sm custom-ai-tab ${
              activeTab === 'sliders' ? 'balatro-btn--gold' : ''
            }`}
            onClick={() => setActiveTab('sliders')}
          >
            כוונון ידני
          </button>
        </div>

        {activeTab === 'models' ? (
          <div className="custom-model-list" role="tabpanel" aria-label="רשימת מודלי AI">
            {models.map((model) => {
              const isSelected =
                selection.preset === 'custom' && selection.customModelId === model.id;
              const isDefault = model.id === DEFAULT_AI_MODEL_ID;
              return (
                <button
                  key={model.id}
                  type="button"
                  data-testid={`custom-model-option-${model.id}`}
                  aria-pressed={isSelected}
                  className={`custom-model-item ${
                    isSelected ? 'custom-model-item--active' : ''
                  }`}
                  onClick={() => {
                    onSelectModel(model.id);
                    onClose();
                  }}
                >
                  <div className="custom-model-header">
                    <span className="custom-model-name">{model.name}</span>
                    <div className="custom-model-badges">
                      {isDefault && (
                        <span className="custom-model-default-badge">ברירת מחדל</span>
                      )}
                      <span className="custom-model-id ltr-num mono-num">
                        {model.id}
                      </span>
                    </div>
                  </div>
                  <span className="custom-model-desc">{model.description}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="custom-sliders-tabpanel" role="tabpanel" aria-label="כוונון ידני">
            <div className="custom-depth-panel" data-testid="custom-depth-panel">
              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-worlds">עולמות מדומיינים</label>
                  <span className="ltr-num mono-num">{selection.custom.worlds}</span>
                </div>
                <input
                  id="slider-worlds"
                  type="range"
                  min={1}
                  max={64}
                  step={1}
                  data-testid="custom-slider-worlds"
                  value={selection.custom.worlds}
                  onChange={(e) => onChangeCustomField('worlds', Number(e.target.value))}
                />
              </div>

              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-endgame">עומק סיום (לקיחות)</label>
                  <span className="ltr-num mono-num">
                    {selection.custom.endgameDepth}
                  </span>
                </div>
                <input
                  id="slider-endgame"
                  type="range"
                  min={3}
                  max={7}
                  step={1}
                  data-testid="custom-slider-endgame"
                  value={selection.custom.endgameDepth}
                  onChange={(e) =>
                    onChangeCustomField('endgameDepth', Number(e.target.value))
                  }
                />
              </div>

              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-nodes">צמתים לעולם</label>
                  <span className="ltr-num mono-num">
                    {selection.custom.searchNodes.toLocaleString('en-US')}
                  </span>
                </div>
                <input
                  id="slider-nodes"
                  type="range"
                  min={5000}
                  max={45000}
                  step={2500}
                  data-testid="custom-slider-nodes"
                  value={selection.custom.searchNodes}
                  onChange={(e) =>
                    onChangeCustomField('searchNodes', Number(e.target.value))
                  }
                />
              </div>

              <div className="depth-slider-row">
                <div className="depth-slider-header">
                  <label htmlFor="slider-bidding">סימולציות הכרזה</label>
                  <span className="ltr-num mono-num">
                    {selection.custom.biddingRollouts}
                  </span>
                </div>
                <input
                  id="slider-bidding"
                  type="range"
                  min={0}
                  max={24}
                  step={2}
                  data-testid="custom-slider-bidding"
                  value={selection.custom.biddingRollouts}
                  onChange={(e) =>
                    onChangeCustomField('biddingRollouts', Number(e.target.value))
                  }
                />
              </div>
            </div>

            <button
              type="button"
              data-testid="custom-modal-confirm"
              className="balatro-btn balatro-btn--gold custom-modal-confirm-btn"
              onClick={onClose}
            >
              אישור
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
