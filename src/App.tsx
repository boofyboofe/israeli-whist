import { useEffect, useMemo, useState } from 'react';
import { FeltBackground, type FeltTheme } from './ui/canvas/FeltBackground';
import { ParticleCanvas } from './ui/canvas/ParticleCanvas';
import { StartScreen } from './ui/components/StartScreen';
import { GameTable } from './ui/components/GameTable';
import { MultiplayerLobby } from './ui/components/MultiplayerLobby';
import { useGameController } from './ui/state/useGameController';
import { useMultiplayerController } from './ui/state/useMultiplayerController';
import { parseUrlParams } from './ui/state/constants';
import { juiceBus } from './ui/state/juiceBus';

export function App() {
  const urlParams = useMemo(() => parseUrlParams(), []);
  const controller = useGameController();
  const mp = useMultiplayerController(controller.isFastMode);
  const [screenMode, setScreenMode] = useState<'single' | 'multiplayer'>(() =>
    urlParams.room ? 'multiplayer' : 'single',
  );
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

  const activeView = screenMode === 'multiplayer' ? mp.snapshot.view : controller.view;

  const feltTheme: FeltTheme = !activeView
    ? 'neutral'
    : activeView.phase === 'frisch_passing'
      ? 'frisch'
      : activeView.gameMode === 'up'
        ? 'up'
        : activeView.gameMode === 'down'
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
        {screenMode === 'multiplayer' ? (
          !mp.snapshot.view ? (
            <MultiplayerLobby
              mp={mp}
              initialRoomCode={urlParams.room}
              onBackToSingle={() => setScreenMode('single')}
            />
          ) : (
            <GameTable
              view={mp.snapshot.view}
              resolvingTrick={mp.snapshot.resolvingTrick}
              trickResolutionPhase="idle"
              dealSeq={mp.dealSeq}
              aiDifficulty={mp.snapshot.lobby?.aiDifficulty ?? controller.aiDifficulty}
              fourColorDeck={controller.fourColorDeck}
              crtEnabled={controller.crtEnabled}
              soundEnabled={controller.soundEnabled}
              isFastMode={controller.isFastMode}
              bannerText={mp.bannerText ?? controller.bannerText}
              seatNames={mp.seatNames}
              seatBadges={mp.seatBadges}
              onReplaceWithBot={mp.snapshot.isHost ? mp.replaceWithBot : undefined}
              roomBadge={mp.roomBadge}
              turnTimer={mp.snapshot.turnTimer}
              roundReadyState={mp.roundReadyState}
              isMultiplayerGuest={!mp.snapshot.isHost}
              onDispatchAction={mp.dispatchAction}
              onAdvanceRound={mp.advanceRound}
              onNewGame={() => {
                mp.leaveRoom();
                setScreenMode('single');
              }}
              onPlayAgain={mp.playAgain}
              onToggleFourColor={controller.toggleFourColor}
              onToggleCrt={controller.toggleCrt}
              onToggleSound={controller.toggleSound}
              onToggleSpeed={controller.toggleFastMode}
            />
          )
        ) : !controller.view ? (
          <StartScreen
            onStart={controller.startGame}
            aiDifficulty={controller.aiDifficulty}
            onChangeAiDifficulty={controller.setAiDifficulty}
            onOpenMultiplayer={() => setScreenMode('multiplayer')}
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
