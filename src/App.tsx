import { useEffect, useState } from 'react';
import { FeltBackground, type FeltTheme } from './ui/canvas/FeltBackground';
import { ParticleCanvas } from './ui/canvas/ParticleCanvas';
import { StartScreen } from './ui/components/StartScreen';
import { GameTable } from './ui/components/GameTable';
import { useGameController } from './ui/state/useGameController';
import { juiceBus } from './ui/state/juiceBus';

export function App() {
  const controller = useGameController();
  const [isShaking, setIsShaking] = useState(false);

  useEffect(() => {
    let timer: number | null = null;
    const unsub = juiceBus.subscribe((event) => {
      if (event.type === 'shake') {
        setIsShaking(true);
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          setIsShaking(false);
          timer = null;
        }, 240);
      }
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const feltTheme: FeltTheme = !controller.view
    ? 'neutral'
    : controller.view.phase === 'frisch_passing'
      ? 'frisch'
      : controller.view.gameMode === 'up'
        ? 'up'
        : controller.view.gameMode === 'down'
          ? 'down'
          : 'neutral';

  return (
    <div className={`app-shell ${isShaking ? 'screen-shake' : ''}`} dir="rtl">
      <FeltBackground theme={feltTheme} />
      <ParticleCanvas />
      {controller.crtEnabled && (
        <div className="crt-overlay" data-testid="crt-overlay" aria-hidden="true" />
      )}

      <div className="app-content">
        {!controller.view ? (
          <StartScreen
            onStart={controller.startGame}
            aiDifficulty={controller.aiDifficulty}
            onChangeAiDifficulty={controller.setAiDifficulty}
          />
        ) : (
          <GameTable
            view={controller.view}
            resolvingTrick={controller.resolvingTrick}
            trickResolutionPhase={controller.trickResolutionPhase}
            dealSeq={controller.dealSeq}
            aiDifficulty={controller.aiDifficulty}
            fourColorDeck={controller.fourColorDeck}
            crtEnabled={controller.crtEnabled}
            soundEnabled={controller.soundEnabled}
            isFastMode={controller.isFastMode}
            bannerText={controller.bannerText}
            onDispatchAction={controller.dispatchHumanAction}
            onContinueAfterTrick={controller.continueAfterTrick}
            onAdvanceRound={controller.advanceRound}
            onNewGame={controller.newGame}
            onPlayAgain={controller.playAgain}
            onToggleFourColor={controller.toggleFourColor}
            onToggleCrt={controller.toggleCrt}
            onToggleSound={controller.toggleSound}
            onToggleSpeed={controller.toggleFastMode}
          />
        )}
      </div>
    </div>
  );
}

export default App;
