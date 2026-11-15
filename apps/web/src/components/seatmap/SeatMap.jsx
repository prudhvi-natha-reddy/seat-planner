import { useMemo, useRef, useState, useCallback } from "react";
import { Seat } from "./Seat.jsx";
import { displayStatus } from "./seatStatus.js";

const PAD = 30;

/**
 * Plain SVG seat map. Zoom/pan is a viewBox transform: we never move the seat elements, only the
 * camera, so React does not re-render seats while the user pans.
 * @param {{ seats: any[], statusMap: Map<string,string>, selected: Set<string>, rejected: Set<string>,
 *           sectionColor: (id: string) => string, onToggle: (id: string) => void }} props
 */
export function SeatMap({ seats, statusMap, selected, rejected, sectionColor, onToggle }) {
  const bounds = useMemo(() => {
    let maxX = 0,
      maxY = 0;
    for (const s of seats) {
      if (s.x > maxX) maxX = s.x;
      if (s.y > maxY) maxY = s.y;
    }
    return { w: maxX + 2 * PAD, h: maxY + 2 * PAD };
  }, [seats]);

  const [view, setView] = useState(null); // null = fit whole map
  const vb = useMemo(() => view ?? { x: -PAD, y: -PAD, w: bounds.w, h: bounds.h }, [view, bounds]);
  const svgRef = useRef(null);
  const drag = useRef(null);

  const onWheel = useCallback(
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 0.9 : 1.1;
      const rect = svgRef.current.getBoundingClientRect();
      // zoom around the cursor
      const px = vb.x + ((e.clientX - rect.left) / rect.width) * vb.w;
      const py = vb.y + ((e.clientY - rect.top) / rect.height) * vb.h;
      const w = Math.min(Math.max(vb.w * factor, 120), bounds.w * 3);
      const h = (w / vb.w) * vb.h;
      setView({ x: px - (px - vb.x) * (w / vb.w), y: py - (py - vb.y) * (h / vb.h), w, h });
    },
    [vb, bounds],
  );

  const onPointerDown = (e) => {
    drag.current = { x: e.clientX, y: e.clientY, vb, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    if (!drag.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const dx = ((e.clientX - drag.current.x) / rect.width) * drag.current.vb.w;
    const dy = ((e.clientY - drag.current.y) / rect.height) * drag.current.vb.h;
    if (Math.abs(dx) + Math.abs(dy) > 2) drag.current.moved = true;
    if (drag.current.moved)
      setView({ ...drag.current.vb, x: drag.current.vb.x - dx, y: drag.current.vb.y - dy });
  };
  const onPointerUp = () => (drag.current = null);
  // A drag must not count as a click on the seat under the cursor.
  const toggleUnlessDragged = useCallback(
    (id) => {
      if (!drag.current?.moved) onToggle(id);
    },
    [onToggle],
  );

  return (
    <div className="relative rounded-lg border border-gray-200 bg-white">
      <div className="absolute right-2 top-2 z-10 flex gap-1">
        <button
          type="button"
          className="btn-sm"
          onClick={() => setView(null)}
          aria-label="Reset zoom"
        >
          Fit
        </button>
      </div>
      <svg
        ref={svgRef}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        className="h-[70vh] w-full touch-none select-none"
        role="group"
        aria-label="Seat map. Use Tab to move between seats, Enter or Space to select."
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      >
        {seats.map((s) => (
          <Seat
            key={s.seatId}
            id={s.seatId}
            x={s.x}
            y={s.y}
            rowLabel={s.rowLabel}
            seatNumber={s.seatNumber}
            color={sectionColor(s.sectionId)}
            status={
              rejected.has(s.seatId)
                ? "rejected"
                : displayStatus(statusMap.get(s.seatId), selected.has(s.seatId))
            }
            onToggle={toggleUnlessDragged}
          />
        ))}
      </svg>
      <Legend />
    </div>
  );
}

function Legend() {
  const items = [
    ["available", "Available", "circle"],
    ["selected", "Selected", "tick"],
    ["held", "Held", "diamond"],
    ["sold", "Sold", "cross"],
  ];
  return (
    <ul className="flex flex-wrap gap-4 border-t border-gray-200 px-3 py-2 text-xs text-gray-600">
      {items.map(([k, label]) => (
        <li key={k} className="flex items-center gap-1">
          <svg width="18" height="18" viewBox="-12 -12 24 24">
            <Seat id={k} x={0} y={0} rowLabel="" seatNumber="" status={k} onToggle={() => {}} />
          </svg>
          {label}
        </li>
      ))}
    </ul>
  );
}
