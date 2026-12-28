import { useState, type CSSProperties, type MouseEvent } from 'react';
import { motion } from 'motion/react';
import type { Card, Suit } from '../../engine';
import { formatRank, getSuitColor, SUIT_SYMBOLS } from '../state/constants';
import { soundEngine } from '../audio/soundEngine';

interface PlayingCardProps {
  card: Card;
  fourColorDeck: boolean;
  isPlayable?: boolean;
  isDimmed?: boolean;
  isSelected?: boolean;
  isTrump?: boolean;
  isTrickCard?: boolean;
  index?: number;
  total?: number;
  onClick?: (card: Card) => void;
}

interface PipPoint {
  x: number;
  y: number;
  inverted?: boolean;
}

const PIP_LAYOUTS: Record<number, readonly PipPoint[]> = {
  2: [
    { x: 50, y: 30 },
    { x: 50, y: 112, inverted: true },
  ],
  3: [
    { x: 50, y: 28 },
    { x: 50, y: 71 },
    { x: 50, y: 114, inverted: true },
  ],
  4: [
    { x: 35, y: 30 },
    { x: 65, y: 30 },
    { x: 35, y: 112, inverted: true },
    { x: 65, y: 112, inverted: true },
  ],
  5: [
    { x: 35, y: 30 },
    { x: 65, y: 30 },
    { x: 50, y: 71 },
    { x: 35, y: 112, inverted: true },
    { x: 65, y: 112, inverted: true },
  ],
  6: [
    { x: 35, y: 30 },
    { x: 65, y: 30 },
    { x: 35, y: 71 },
    { x: 65, y: 71 },
    { x: 35, y: 112, inverted: true },
    { x: 65, y: 112, inverted: true },
  ],
  7: [
    { x: 35, y: 30 },
    { x: 65, y: 30 },
    { x: 50, y: 50 },
    { x: 35, y: 71 },
    { x: 65, y: 71 },
    { x: 35, y: 112, inverted: true },
    { x: 65, y: 112, inverted: true },
  ],
  8: [
    { x: 35, y: 30 },
    { x: 65, y: 30 },
    { x: 50, y: 50 },
    { x: 35, y: 71 },
    { x: 65, y: 71 },
    { x: 50, y: 92, inverted: true },
    { x: 35, y: 112, inverted: true },
    { x: 65, y: 112, inverted: true },
  ],
  9: [
    { x: 35, y: 28 },
    { x: 65, y: 28 },
    { x: 35, y: 56 },
    { x: 65, y: 56 },
    { x: 50, y: 71 },
    { x: 35, y: 86, inverted: true },
    { x: 65, y: 86, inverted: true },
    { x: 35, y: 114, inverted: true },
    { x: 65, y: 114, inverted: true },
  ],
  10: [
    { x: 35, y: 28 },
    { x: 65, y: 28 },
    { x: 50, y: 42 },
    { x: 35, y: 56 },
    { x: 65, y: 56 },
    { x: 35, y: 86, inverted: true },
    { x: 65, y: 86, inverted: true },
    { x: 50, y: 100, inverted: true },
    { x: 35, y: 114, inverted: true },
    { x: 65, y: 114, inverted: true },
  ],
};

function SuitIconPath({ suit, fill }: { suit: Suit; fill: string }) {
  switch (suit) {
    case 'spades':
      return (
        <path
          d="M50 26 C50 26 28 48 28 60 C28 69 36 74 43 70 C45 69 47 67 48 65 L44 80 L56 80 L52 65 C53 67 55 69 57 70 C64 74 72 69 72 60 C72 48 50 26 50 26 Z"
          fill={fill}
        />
      );
    case 'hearts':
      return (
        <path
          d="M50 78 C50 78 26 60 26 44 C26 34 34 28 42 28 C46 28 49 31 50 35 C51 31 54 28 58 28 C66 28 74 34 74 44 C74 60 50 78 50 78 Z"
          fill={fill}
        />
      );
    case 'diamonds':
      return <polygon points="50,24 73,53 50,82 27,53" fill={fill} />;
    case 'clubs':
      return (
        <g fill={fill}>
          <circle cx="50" cy="39" r="13" />
          <circle cx="36" cy="56" r="13" />
          <circle cx="64" cy="56" r="13" />
          <polygon points="46,56 54,56 57,80 43,80" />
        </g>
      );
  }
}

function SuitPip({
  suit,
  fill,
  x,
  y,
  scale,
  inverted = false,
}: {
  suit: Suit;
  fill: string;
  x: number;
  y: number;
  scale: number;
  inverted?: boolean;
}) {
  const rotatePart = inverted ? ' rotate(180)' : '';
  return (
    <g transform={`translate(${x} ${y})${rotatePart} scale(${scale}) translate(-50 -53)`}>
      <SuitIconPath suit={suit} fill={fill} />
    </g>
  );
}

function FaceCardEmblem({ rank }: { rank: Card['rank'] }) {
  if (rank === 13) {
    // King Crown
    return (
      <path
        d="M32 42 L36 28 L44 37 L50 25 L56 37 L64 28 L68 42 Z"
        fill="#f5b82e"
        stroke="#171c22"
        strokeWidth="2"
      />
    );
  }
  if (rank === 12) {
    // Queen Tiara
    return (
      <path
        d="M34 42 L39 30 L50 36 L61 30 L66 42 Z"
        fill="#9b5de5"
        stroke="#171c22"
        strokeWidth="2"
      />
    );
  }
  if (rank === 11) {
    // Jack Shield Accent
    return (
      <polygon
        points="50,25 64,33 60,44 40,44 36,33"
        fill="#009dff"
        stroke="#171c22"
        strokeWidth="2"
      />
    );
  }
  return null;
}

function CardArtwork({ card, color, rankLabel }: { card: Card; color: string; rankLabel: string }) {
  const pips = PIP_LAYOUTS[card.rank];
  const isAce = card.rank === 14;
  const isCourt = card.rank >= 11 && card.rank <= 13;

  return (
    <svg
      className="playing-card-svg"
      viewBox="0 0 100 142"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      {/* Inner linen border */}
      <rect
        x="5"
        y="5"
        width="90"
        height="132"
        rx="6"
        fill="#fdfbf7"
        stroke="#e6dfd1"
        strokeWidth="2"
      />

      {/* Top-left rank + vector suit pip */}
      <text
        x="14"
        y="22"
        textAnchor="middle"
        fill={color}
        fontSize="17"
        fontWeight="900"
        fontFamily="Rubik, sans-serif"
        direction="ltr"
      >
        {rankLabel}
      </text>
      <SuitPip suit={card.suit} fill={color} x={14} y={35} scale={0.22} />

      {/* Center artwork: Classic pips (2-10), ornate Ace, or framed court card (J/Q/K) */}
      {pips && (
        <g data-card-pips={card.rank}>
          {pips.map((pt, i) => (
            <SuitPip
              key={i}
              suit={card.suit}
              fill={color}
              x={pt.x}
              y={pt.y}
              scale={card.rank >= 9 ? 0.29 : 0.33}
              inverted={pt.inverted}
            />
          ))}
        </g>
      )}

      {isAce && (
        <g>
          <circle
            cx="50"
            cy="71"
            r="27"
            fill="none"
            stroke={color}
            strokeWidth="2.2"
            strokeDasharray="4 3"
            opacity="0.38"
          />
          <circle
            cx="50"
            cy="71"
            r="21"
            fill={color}
            opacity="0.06"
          />
          <SuitPip suit={card.suit} fill={color} x={50} y={71} scale={0.95} />
        </g>
      )}

      {isCourt && (
        <g>
          <rect
            x="25"
            y="22"
            width="50"
            height="98"
            rx="4"
            fill={color}
            fillOpacity="0.06"
            stroke={color}
            strokeOpacity="0.35"
            strokeWidth="1.6"
          />
          <FaceCardEmblem rank={card.rank} />
          <SuitPip suit={card.suit} fill={color} x={50} y={71} scale={0.58} />
          <g transform="rotate(180 50 71)">
            <FaceCardEmblem rank={card.rank} />
          </g>
        </g>
      )}

      {/* Bottom-right mirrored index */}
      <g transform="rotate(180 50 71)">
        <text
          x="14"
          y="22"
          textAnchor="middle"
          fill={color}
          fontSize="17"
          fontWeight="900"
          fontFamily="Rubik, sans-serif"
          direction="ltr"
        >
          {rankLabel}
        </text>
        <SuitPip suit={card.suit} fill={color} x={14} y={35} scale={0.22} />
      </g>
    </svg>
  );
}

interface HoverState {
  active: boolean;
  rx: number;
  ry: number;
  tx: number;
  ty: number;
  sheenX: number;
  sheenY: number;
}

const IDLE_HOVER: HoverState = {
  active: false,
  rx: 0,
  ry: 0,
  tx: 0,
  ty: 0,
  sheenX: 50,
  sheenY: 50,
};

export function PlayingCard({
  card,
  fourColorDeck,
  isPlayable = false,
  isDimmed = false,
  isSelected = false,
  isTrump = false,
  isTrickCard = false,
  index = 0,
  total = 1,
  onClick,
}: PlayingCardProps) {
  const [hover, setHover] = useState<HoverState>(IDLE_HOVER);
  const color = getSuitColor(card.suit, fourColorDeck);
  const rankLabel = formatRank(card.rank);
  const suitSymbol = SUIT_SYMBOLS[card.suit];

  const centerOffset = total > 1 ? index - (total - 1) / 2 : 0;
  const fanRot = isTrickCard ? 0 : centerOffset * 1.1;

  const handleMouseMove = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    // Reverse parallax: edge closest to cursor lifts toward the viewer & pulls magnetically toward pointer
    setHover({
      active: true,
      rx: ny * 24,
      ry: -nx * 26,
      tx: nx * 10,
      ty: -18 + ny * 8,
      sheenX: (nx + 0.5) * 100,
      sheenY: (ny + 0.5) * 100,
    });
  };

  const handleMouseEnter = () => {
    if (isPlayable && !isTrickCard) {
      soundEngine.playHoverTick();
    }
  };

  const handleMouseLeave = () => {
    setHover(IDLE_HOVER);
  };

  const disabled = !isTrickCard && !isPlayable;

  const buttonClassNames = [
    'playing-card',
    isTrickCard ? 'playing-card--trick' : '',
    isPlayable && !isTrickCard ? 'playing-card--playable' : '',
    isSelected ? 'playing-card--selected' : '',
    isTrump && !isTrickCard ? 'playing-card--trump' : '',
    isDimmed && !isTrickCard ? 'playing-card--dimmed' : '',
    disabled ? 'playing-card--illegal' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const faceStyle = {
    '--idle-rot': `${fanRot.toFixed(2)}deg`,
    '--idle-delay': `${(index * 0.14).toFixed(2)}s`,
    '--sheen-x': `${hover.sheenX.toFixed(1)}%`,
    '--sheen-y': `${hover.sheenY.toFixed(1)}%`,
  } as CSSProperties;

  const tiltLayerStyle: CSSProperties = hover.active
    ? {
        transform: `perspective(500px) translate3d(${hover.tx.toFixed(1)}px, ${hover.ty.toFixed(1)}px, 16px) rotateX(${hover.rx.toFixed(1)}deg) rotateY(${hover.ry.toFixed(1)}deg) scale(1.10)`,
      }
    : {};

  const cardFace = (
    <motion.div
      className="playing-card-face"
      style={faceStyle}
      initial={
        isTrickCard
          ? { scale: 0.92, opacity: 0.85 }
          : { y: 12, opacity: 0.0 }
      }
      animate={
        isTrickCard
          ? { scale: [1.14, 0.94, 1], opacity: 1 }
          : { y: 0, opacity: 1 }
      }
      transition={{
        type: 'spring',
        stiffness: 420,
        damping: 24,
      }}
    >
      <CardArtwork card={card} color={color} rankLabel={rankLabel} />
      {!isTrickCard && <span className="playing-card-sheen" aria-hidden="true" />}
      {isTrump && !isTrickCard && (
        <span className="trump-pip-star" title="שליט">
          ★
        </span>
      )}
    </motion.div>
  );

  const buttonEl = (
    <button
      type="button"
      data-testid={`card-${card.id}`}
      data-card-suit={card.suit}
      data-card-rank={card.rank}
      data-playable={isPlayable ? 'true' : 'false'}
      disabled={disabled}
      aria-disabled={disabled}
      aria-pressed={isSelected || undefined}
      aria-label={`${rankLabel}${suitSymbol}`}
      className={buttonClassNames}
      onClick={() => {
        if (!disabled && onClick) {
          onClick(card);
        }
      }}
    >
      {isTrickCard ? (
        cardFace
      ) : (
        <div
          className={`playing-card-tilt-layer ${hover.active ? 'playing-card-tilt-layer--active' : ''}`}
          style={tiltLayerStyle}
        >
          {cardFace}
        </div>
      )}
    </button>
  );

  if (isTrickCard) {
    return buttonEl;
  }

  return (
    <div
      className={`playing-card-hover-zone ${isDimmed ? 'playing-card-hover-zone--dimmed' : ''}`}
      onMouseMove={handleMouseMove}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {buttonEl}
    </div>
  );
}
