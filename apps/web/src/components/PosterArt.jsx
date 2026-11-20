import { posterFor, wrapTitle } from "../lib/poster.js";

const W = 400;
const H = 250;

function Shape({ kind, color }) {
  switch (kind) {
    case "rays": {
      const cx = 330;
      const cy = 70;
      const wedges = Array.from({ length: 12 }, (_, i) => {
        const a1 = (i * 30 * Math.PI) / 180;
        const a2 = ((i * 30 + 14) * Math.PI) / 180;
        const r = 420;
        return `M${cx} ${cy} L${cx + r * Math.cos(a1)} ${cy + r * Math.sin(a1)} L${cx + r * Math.cos(a2)} ${cy + r * Math.sin(a2)}Z`;
      });
      return <path d={wedges.join(" ")} fill={color} opacity="0.9" />;
    }
    case "rings":
      return (
        <g fill="none" stroke={color} strokeWidth="16">
          <circle cx="330" cy="80" r="26" />
          <circle cx="330" cy="80" r="62" />
          <circle cx="330" cy="80" r="98" />
        </g>
      );
    case "corner":
      return (
        <g fill={color}>
          <path d={`M${W} 0 V170 A170 170 0 0 1 230 0Z`} />
          <circle cx="210" cy="40" r="14" />
        </g>
      );
    default:
      return <circle cx="320" cy="84" r="84" fill={color} />;
  }
}

/** Typographic poster: decorative (the card around it carries the real title as text). */
export function PosterArt({ title, className = "" }) {
  const { scheme, shape } = posterFor(title);
  const lines = wrapTitle(title);
  const longest = Math.max(...lines.map((l) => l.length));
  // Fit both ways: condensed glyphs are about half an em wide (longest line into ~350 units), and
  // all lines must sit below the "ADMIT ONE" label (about 180 units of height).
  const byWidth = 350 / (longest * 0.52);
  const byHeight = 180 / (lines.length * 0.92);
  const size = Math.floor(Math.min(62, byWidth, byHeight));
  const lineHeight = size * 0.92;
  const firstBaseline = H - 22 - (lines.length - 1) * lineHeight;

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid slice"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <rect width={W} height={H} fill={scheme.bg} />
      <Shape kind={shape} color={scheme.shape} />
      <text
        x="22"
        y="34"
        fill={scheme.sub}
        fontFamily="var(--font-mono)"
        fontSize="12"
        fontWeight="700"
        letterSpacing="2.5"
      >
        ADMIT ONE · ON SALE
      </text>
      <g
        className="headline"
        fill={scheme.text}
        stroke={scheme.bg}
        strokeWidth={size * 0.07}
        paintOrder="stroke"
        strokeLinejoin="round"
      >
        {lines.map((line, i) => (
          <text key={i} x="20" y={firstBaseline + i * lineHeight} fontSize={size}>
            {line}
          </text>
        ))}
      </g>
    </svg>
  );
}
