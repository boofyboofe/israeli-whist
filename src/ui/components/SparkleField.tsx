import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';

interface SparkleFieldProps {
  count?: number;
  rich?: boolean;
}

interface SparkleParticle {
  id: number;
  x: number;
  y: number;
  size: number;
  color: string;
  glyph: string;
  duration: number;
  delay: number;
}

const SPARKLE_COLORS = ['#ffe26a', '#fff6d1', '#4bc292'];
const SPARKLE_COLORS_RICH = ['#ffe26a', '#fff6d1', '#4bc292', '#f5b82e', '#c9a6ff'];

function createSparkle(id: number, rich: boolean, withInitialDelay = false): SparkleParticle {
  const palette = rich ? SPARKLE_COLORS_RICH : SPARKLE_COLORS;
  const glyph = rich && Math.random() < 0.35 ? '★' : '✦';
  const duration = 1.15 + Math.random() * 1.15;
  const delay = withInitialDelay ? Math.random() * 1.2 : 0.05 + Math.random() * 0.4;
  return {
    id,
    x: 4 + Math.random() * 92,
    y: 4 + Math.random() * 92,
    size: 0.72 + Math.random() * (rich ? 0.65 : 0.4),
    color: palette[Math.floor(Math.random() * palette.length)],
    glyph,
    duration,
    delay,
  };
}

export function SparkleField({ count = 10, rich = false }: SparkleFieldProps) {
  const nextIdRef = useRef<number>(count);
  const [sparkles, setSparkles] = useState<SparkleParticle[]>(() =>
    Array.from({ length: count }, (_, i) => createSparkle(i, rich, true)),
  );

  useEffect(() => {
    setSparkles(Array.from({ length: count }, (_, i) => createSparkle(i, rich, true)));
    nextIdRef.current = count;
  }, [count, rich]);

  const handleSparkleEnd = useCallback(
    (finishedId: number) => {
      setSparkles((prev) =>
        prev.map((s) =>
          s.id === finishedId ? createSparkle(nextIdRef.current++, rich, false) : s,
        ),
      );
    },
    [rich],
  );

  return (
    <div className="sparkle-field" aria-hidden="true">
      {sparkles.map((s) => (
        <span
          key={s.id}
          className="sparkle-particle"
          onAnimationEnd={() => handleSparkleEnd(s.id)}
          style={
            {
              left: `${s.x.toFixed(1)}%`,
              top: `${s.y.toFixed(1)}%`,
              fontSize: `${s.size.toFixed(2)}rem`,
              color: s.color,
              '--spark-duration': `${s.duration.toFixed(2)}s`,
              '--spark-delay': `${s.delay.toFixed(2)}s`,
            } as CSSProperties
          }
        >
          {s.glyph}
        </span>
      ))}
    </div>
  );
}
