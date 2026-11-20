import { useLayoutEffect, useState } from "react";
import { useHoverSeat } from "./hoverStore.js";

const TONE = {
  Available: "text-mustard",
  Selected: "text-mustard",
  "On hold": "text-paper-dark",
  Sold: "text-paper-dark",
  "Just taken": "text-tomato",
};

/**
 * Floating label for the hovered / focused / tapped seat. Positioned from the seat element's real
 * on-screen box, so it is right at any zoom level. Flips below the seat near the top edge.
 */
export function SeatTooltip({ containerRef, svgRef, describe }) {
  const seatId = useHoverSeat((s) => s.seatId);
  const [pos, setPos] = useState(null);

  useLayoutEffect(() => {
    const el = seatId && svgRef.current?.querySelector(`[data-seat-id="${seatId}"]`);
    const box = containerRef.current?.getBoundingClientRect();
    if (!el || !box) {
      setPos(null);
      return;
    }
    const r = el.getBoundingClientRect();
    // Keep the whole tooltip (about 220 px wide) inside the map near the left and right edges.
    const left = Math.min(Math.max(r.left - box.left + r.width / 2, 120), box.width - 120);
    const above = r.top - box.top > 96;
    setPos({ left, top: above ? r.top - box.top - 6 : r.bottom - box.top + 6, above });
  }, [seatId, containerRef, svgRef]);

  const info = seatId && describe(seatId);
  if (!info || !pos) return null;
  return (
    <div
      className={`pointer-events-none absolute z-20 -translate-x-1/2 ${pos.above ? "-translate-y-full" : ""}`}
      style={{ left: pos.left, top: pos.top }}
    >
      <div className="animate-pop rounded-xl border-2 border-ink bg-ink px-3.5 py-2 text-paper shadow-print-sm">
        <p className="font-mono text-[0.65rem] font-semibold tracking-[0.16em] uppercase">
          <span className={TONE[info.status] ?? "text-mustard"}>{info.status}</span>
          {info.section && <span className="text-paper-dark"> · {info.section}</span>}
        </p>
        <p className="font-bold whitespace-nowrap">
          Row {info.row} · Seat {info.number}
          {info.price && (
            <span className="ml-2 font-mono font-semibold text-mustard">{info.price}</span>
          )}
        </p>
      </div>
    </div>
  );
}
