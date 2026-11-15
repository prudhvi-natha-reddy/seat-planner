import React from "react";

const R = 11; // seat radius in grid units (seat spacing is 30)

/** Colour AND shape per status, so colour-blind users can still read the map. */
const STYLE = {
  available: { fill: "#e5e7eb", stroke: "#6b7280", label: "available" },
  selected: { fill: "#2563eb", stroke: "#1e3a8a", label: "selected" },
  held: { fill: "#fbbf24", stroke: "#b45309", label: "held by someone else" },
  sold: { fill: "#9ca3af", stroke: "#4b5563", label: "sold" },
  rejected: { fill: "#fecaca", stroke: "#dc2626", label: "just taken" },
};

/**
 * One SVG element per seat. React.memo + primitive props means a 2,000-seat map re-renders only the
 * seats whose status actually changed, not all 2,000 on every socket update.
 */
export const Seat = React.memo(function Seat({
  id,
  x,
  y,
  rowLabel,
  seatNumber,
  status,
  color,
  onToggle,
}) {
  const s = STYLE[status] ?? STYLE.available;
  const interactive = status === "available" || status === "selected" || status === "rejected";
  const fill = status === "available" && color ? color : s.fill;
  const name = `Row ${rowLabel} seat ${seatNumber}, ${s.label}`;

  return (
    <g
      transform={`translate(${x}, ${y})`}
      role={interactive ? "button" : "img"}
      aria-label={name}
      aria-pressed={interactive ? status === "selected" : undefined}
      tabIndex={interactive ? 0 : -1}
      onClick={interactive ? () => onToggle(id) : undefined}
      onKeyDown={
        interactive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onToggle(id);
              }
            }
          : undefined
      }
      style={{ cursor: interactive ? "pointer" : "not-allowed", outline: "none" }}
      className="seat"
    >
      <title>{name}</title>
      {status === "held" ? (
        // held: diamond
        <rect
          x={-R}
          y={-R}
          width={2 * R}
          height={2 * R}
          transform="rotate(45)"
          fill={fill}
          stroke={s.stroke}
          strokeWidth={2}
        />
      ) : (
        <circle
          r={R}
          fill={fill}
          stroke={s.stroke}
          strokeWidth={2}
          fillOpacity={status === "available" ? 0.45 : 1}
        />
      )}
      {status === "selected" && (
        // tick
        <path
          d="M-5 0 L-1.5 3.5 L5 -4"
          fill="none"
          stroke="#fff"
          strokeWidth={2.5}
          strokeLinecap="round"
        />
      )}
      {status === "sold" && (
        // cross
        <path d="M-5 -5 L5 5 M5 -5 L-5 5" stroke="#fff" strokeWidth={2.5} strokeLinecap="round" />
      )}
      {status === "rejected" && (
        <path d="M0 -5 V2 M0 4.5 V5" stroke="#dc2626" strokeWidth={2.5} strokeLinecap="round" />
      )}
    </g>
  );
});
