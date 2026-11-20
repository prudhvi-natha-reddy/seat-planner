import React from "react";
import { NAV_KEYS } from "./navigation.js";

export const SEAT_RADIUS = 11;
const HIT_RADIUS = SEAT_RADIUS + 5; // invisible, bigger target for fingers

const LABEL = {
  available: "available",
  selected: "selected",
  held: "on hold for someone else",
  sold: "sold",
  rejected: "just taken by someone else",
};
const SELECTABLE = new Set(["available", "selected"]);

/** One status = one shape + colour (never colour alone). Shared by the map and its legend. */
export function SeatGlyph({ status, color }) {
  const R = SEAT_RADIUS;
  switch (status) {
    case "selected":
      return (
        <>
          <circle r={R + 1} className="fill-ink stroke-ink" strokeWidth={2} />
          <path
            d="M-5 0.5 L-1.5 4 L5.5 -4"
            fill="none"
            className="stroke-mustard animate-pop"
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ transformBox: "fill-box", transformOrigin: "center" }}
          />
        </>
      );
    case "held":
      return (
        <rect
          x={-8}
          y={-8}
          width={16}
          height={16}
          transform="rotate(45)"
          fill="url(#seat-hatch)"
          className="stroke-ink-muted"
          strokeWidth={1.5}
        />
      );
    case "sold":
      return (
        <>
          <circle r={R} className="fill-sold" />
          <path
            d="M-4.5 -4.5 L4.5 4.5 M4.5 -4.5 L-4.5 4.5"
            className="stroke-paper-light"
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        </>
      );
    case "rejected":
      return (
        <>
          <circle
            r={R}
            className="fill-paper-light stroke-tomato"
            strokeWidth={2.5}
            strokeDasharray="4 3"
          />
          <path
            d="M0 -5.5 V1.5 M0 4.8 V5"
            className="stroke-tomato"
            strokeWidth={2.8}
            strokeLinecap="round"
          />
        </>
      );
    default:
      return (
        <circle
          r={R}
          fill={color ?? "#d3c6ae"}
          className="stroke-ink"
          strokeOpacity={0.45}
          strokeWidth={1.5}
        />
      );
  }
}

/**
 * One seat. React.memo + primitive props + stable callbacks mean a 2,000-seat map re-renders only
 * the seats whose status actually changed.
 */
export const Seat = React.memo(function Seat({
  id,
  x,
  y,
  rowLabel,
  seatNumber,
  status,
  color,
  tabbable,
  onActivate,
  onNavigate,
}) {
  const selectable = SELECTABLE.has(status);
  return (
    <g
      data-seat-id={id}
      transform={`translate(${x} ${y})`}
      className={`seat ${selectable ? "cursor-pointer" : "cursor-not-allowed"}`}
      role="button"
      aria-label={`Row ${rowLabel} seat ${seatNumber}, ${LABEL[status] ?? status}`}
      aria-pressed={selectable ? status === "selected" : undefined}
      aria-disabled={selectable ? undefined : true}
      tabIndex={tabbable ? 0 : -1}
      onClick={selectable ? () => onActivate(id, false) : undefined}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (selectable) onActivate(id, true);
        } else if (NAV_KEYS.has(e.key)) {
          e.preventDefault();
          onNavigate(id, e.key);
        }
      }}
    >
      <circle r={HIT_RADIUS} className="seat-hit" />
      <g className="seat-glyph">
        <SeatGlyph status={status} color={color} />
      </g>
    </g>
  );
});
