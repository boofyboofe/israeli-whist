// Procedural Web Audio API synthesizer — zero external audio dependencies,
// completely safe when AudioContext is unavailable or suspended.

class SoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private getContext(): AudioContext | null {
    if (!this.enabled || typeof window === 'undefined') {
      return null;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }
    try {
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private playTone(
    freq: number,
    durationSec: number,
    type: OscillatorType = 'triangle',
    gainPeak = 0.08,
    endFreq?: number,
    delaySec = 0,
  ): void {
    const ctx = this.getContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime + delaySec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      if (endFreq !== undefined) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + durationSec);
      }

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.02);
    } catch {
      // Ignore audio errors in headless or restricted contexts
    }
  }

  public playHoverTick(): void {
    this.playTone(760, 0.03, 'triangle', 0.03, 920);
  }

  public playCardSnap(): void {
    this.playTone(320, 0.06, 'triangle', 0.08, 120);
    this.playTone(980, 0.03, 'sine', 0.03, 440);
  }

  public playBidClick(): void {
    this.playTone(520, 0.055, 'sine', 0.07, 680);
  }

  public playTrumpCut(): void {
    this.playTone(150, 0.14, 'sawtooth', 0.09, 75);
    this.playTone(660, 0.12, 'triangle', 0.07, 880, 0.02);
  }

  public playTrumpOverride(): void {
    this.playTone(196, 0.18, 'sawtooth', 0.09, 130);
    this.playTone(392, 0.16, 'triangle', 0.08, 587, 0.05);
  }

  public playTrickWin(): void {
    this.playTone(880, 0.09, 'sine', 0.07);
    this.playTone(1318, 0.14, 'sine', 0.08, undefined, 0.06);
  }

  public playFrischWhoosh(): void {
    this.playTone(260, 0.2, 'sine', 0.07, 740);
  }

  public playVictoryFanfare(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((freq, idx) => {
      this.playTone(freq, 0.16, 'triangle', 0.08, undefined, idx * 0.075);
    });
  }

  public playErrorThud(): void {
    this.playTone(140, 0.14, 'sawtooth', 0.08, 70);
  }
}

export const soundEngine = new SoundEngine();
