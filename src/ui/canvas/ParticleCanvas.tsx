import { useEffect, useRef, useState } from 'react';
import { juiceBus } from '../state/juiceBus';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  rotation: number;
  vRot: number;
  gravity: number;
}

interface FloatingPopup {
  id: number;
  text: string;
  color: string;
  x: number;
  y: number;
}

const CONFETTI_COLORS = ['#f5b82e', '#4bc292', '#fe5f55', '#009dff', '#9b5de5', '#fdfbf7'];

export function ParticleCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const particlesRef = useRef<Particle[]>([]);
  const [popups, setPopups] = useState<FloatingPopup[]>([]);
  const nextPopupIdRef = useRef(1);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const isJsdom =
      typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);

    let ctx: CanvasRenderingContext2D | null = null;
    if (!isJsdom) {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
    }

    const resize = () => {
      if (!canvas) return;
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    resize();
    window.addEventListener('resize', resize);

    const popupTimers = new Set<number>();

    const unsubscribe = juiceBus.subscribe((event) => {
      if (event.type === 'particles') {
        const cx = (event.x ?? 0.5) * window.innerWidth;
        const cy = (event.y ?? 0.5) * window.innerHeight;
        const spread = event.spread ?? 6;
        for (let i = 0; i < event.count; i++) {
          const angle = (Math.PI * 2 * i) / event.count + (i % 3) * 0.25;
          const speed = (0.45 + ((i * 37) % 100) / 100) * spread;
          particlesRef.current.push({
            x: cx,
            y: cy,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed - 1.5,
            size: 5 + (i % 5),
            color: i % 4 === 0 ? '#f5b82e' : event.color,
            alpha: 1,
            life: 0,
            maxLife: 38 + (i % 20),
            rotation: angle,
            vRot: (i % 2 === 0 ? 1 : -1) * 0.14,
            gravity: 0.14,
          });
        }
      } else if (event.type === 'confetti') {
        for (let i = 0; i < event.count; i++) {
          const x = ((i * 97) % 100) * 0.01 * window.innerWidth;
          particlesRef.current.push({
            x,
            y: -12 - (i % 6) * 14,
            vx: ((i % 7) - 3) * 0.85,
            vy: 2.2 + (i % 5) * 0.8,
            size: 7 + (i % 5),
            color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
            alpha: 1,
            life: 0,
            maxLife: 110 + (i % 45),
            rotation: i * 0.5,
            vRot: (i % 2 === 0 ? 1 : -1) * 0.12,
            gravity: 0.06,
          });
        }
      } else if (event.type === 'popup') {
        const id = nextPopupIdRef.current++;
        const x = (event.x ?? 0.5) * 100;
        const y = (event.y ?? 0.45) * 100;
        setPopups((prev) => [...prev.slice(-6), { id, text: event.text, color: event.color, x, y }]);
        const timer = window.setTimeout(() => {
          setPopups((prev) => prev.filter((p) => p.id !== id));
          popupTimers.delete(timer);
        }, 1200);
        popupTimers.add(timer);
      }
    });

    let rafId = 0;
    let disposed = false;
    let hadParticles = false;

    const tick = () => {
      if (disposed) return;
      if (ctx) {
        const list = particlesRef.current;
        if (list.length > 0 || hadParticles) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          hadParticles = list.length > 0;
          for (let i = list.length - 1; i >= 0; i--) {
            const p = list[i];
            p.life += 1;
            if (p.life >= p.maxLife) {
              list.splice(i, 1);
              continue;
            }
            p.vy += p.gravity;
            p.vx *= 0.985;
            p.x += p.vx;
            p.y += p.vy;
            p.rotation += p.vRot;
            p.alpha = 1 - p.life / p.maxLife;

            ctx.save();
            ctx.globalAlpha = p.alpha;
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rotation);
            ctx.fillStyle = p.color;
            ctx.fillRect(-p.size * 0.5, -p.size * 0.5, p.size, p.size * 0.72);
            ctx.restore();
          }
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      disposed = true;
      unsubscribe();
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      for (const t of popupTimers) {
        window.clearTimeout(t);
      }
    };
  }, []);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 'var(--z-particles)',
          pointerEvents: 'none',
        }}
      />
      <div
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 'var(--z-particles)',
          pointerEvents: 'none',
        }}
      >
        {popups.map((popup) => (
          <div
            key={popup.id}
            className="ltr-num mono-num"
            style={{
              position: 'fixed',
              left: `${popup.x}%`,
              top: `${popup.y}%`,
              transform: 'translate(-50%, -50%)',
              color: popup.color,
              fontSize: '1.75rem',
              fontWeight: 900,
              textShadow: '0 3px 0 #0b1014, 0 6px 14px rgba(0,0,0,0.75)',
              animation: 'balatro-shake 220ms ease-out',
            }}
          >
            {popup.text}
          </div>
        ))}
      </div>
    </>
  );
}
