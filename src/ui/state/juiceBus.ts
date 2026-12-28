export type JuiceEvent =
  | {
      type: 'particles';
      x?: number; // 0..1 normalized viewport
      y?: number; // 0..1 normalized viewport
      color: string;
      count: number;
      spread?: number;
    }
  | {
      type: 'confetti';
      count: number;
    }
  | {
      type: 'popup';
      text: string;
      color: string;
      x?: number;
      y?: number;
    }
  | {
      type: 'shake';
    }
  | {
      type: 'banner';
      text: string;
      durationMs?: number;
    };

type Listener = (event: JuiceEvent) => void;

class JuiceBus {
  private listeners = new Set<Listener>();

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public emit(event: JuiceEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}

export const juiceBus = new JuiceBus();
