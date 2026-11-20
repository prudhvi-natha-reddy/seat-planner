import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Seat, SeatGlyph, SEAT_RADIUS } from "./Seat.jsx";
import { SeatTooltip } from "./SeatTooltip.jsx";
import { useViewport } from "./useViewport.js";
import { useLatest } from "./useLatest.js";
import { buildGrid, neighborOf } from "./navigation.js";
import { boundsOf, panBy, zoomAt } from "./viewport.js";
import { displayStatus } from "./seatStatus.js";
import { setHoverSeat } from "./hoverStore.js";
import { IconFit, IconMinus, IconPlus } from "../icons.jsx";
import { formatCents } from "../../lib/money.js";

const MIN_TAP_PX = 30; // on touch, a seat's hit area smaller than this zooms in instead of selecting
const STAGE_GAP = 72;
const STAGE_H = 34;
const ROW_LABEL_GAP = 30;
const DRAG_THRESHOLD_PX = 6;
const STATUS_TEXT = {
  available: "Available",
  selected: "Selected",
  held: "On hold",
  sold: "Sold",
  rejected: "Just taken",
};

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const seatIdOf = (target) =>
  target?.closest?.("[data-seat-id]")?.getAttribute("data-seat-id") ?? null;

function Legend() {
  const items = [
    ["available", "Available"],
    ["selected", "Yours"],
    ["held", "On hold"],
    ["sold", "Sold"],
  ];
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t-2 border-ink bg-paper-light px-4 py-3">
      <ul className="flex flex-wrap gap-x-5 gap-y-2" aria-label="Seat legend">
        {items.map(([status, label]) => (
          <li key={status} className="flex items-center gap-2 text-sm font-semibold">
            <svg width="22" height="22" viewBox="-14 -14 28 28" aria-hidden="true">
              <SeatGlyph status={status} color="#d3c6ae" />
            </svg>
            {label}
          </li>
        ))}
      </ul>
      <p className="label-caps hidden md:block">
        Drag to move · Ctrl + scroll to zoom · arrows to browse
      </p>
    </div>
  );
}

/**
 * Interactive SVG seat map.
 *  - Pan by dragging, pinch to zoom on touch, Ctrl/⌘ + wheel (and trackpad pinch) on laptops.
 *  - On touch, tapping a seat that is too small to hit reliably zooms in first.
 *  - Keyboard: one Tab stop, arrow keys move between seats, Enter/Space selects.
 *  - Price-tier focus dims other sections and flies the camera to the chosen one.
 */
export function SeatMap({
  seats,
  sections,
  statusMap,
  selected,
  rejected,
  focusSectionId,
  onToggle,
  readOnly = false, // preview mode (organizer editor): browse and zoom, but nothing is selectable
}) {
  const svgRef = useRef(null);
  const containerRef = useRef(null);

  const sectionById = useMemo(() => new Map(sections.map((s) => [s._id, s])), [sections]);
  const seatById = useMemo(() => new Map(seats.map((s) => [s.seatId, s])), [seats]);
  const grid = useMemo(() => buildGrid(seats), [seats]);
  const groups = useMemo(() => {
    const bySection = new Map();
    for (const s of seats) {
      if (!bySection.has(s.sectionId)) bySection.set(s.sectionId, []);
      bySection.get(s.sectionId).push(s);
    }
    return [...bySection.entries()].map(([sectionId, list]) => ({
      sectionId,
      seats: list,
      box: boundsOf(list, SEAT_RADIUS),
    }));
  }, [seats]);

  const sb = useMemo(() => boundsOf(seats, SEAT_RADIUS), [seats]);
  // Primitive dependencies: a refetch with the same geometry must not reset the user's zoom.
  const content = useMemo(
    () => ({
      x: sb.x - ROW_LABEL_GAP - 12,
      y: sb.y - STAGE_GAP - 8,
      w: sb.w + ROW_LABEL_GAP + 12,
      h: sb.h + STAGE_GAP + 8,
    }),
    [sb.x, sb.y, sb.w, sb.h],
  );
  const stage = { x: sb.x + sb.w * 0.12, y: sb.y - STAGE_GAP, w: sb.w * 0.76 };
  const rowLabels = useMemo(
    () =>
      grid.rows.map((row) => ({
        label: row[0].rowLabel,
        x: row[0].x - ROW_LABEL_GAP,
        y: row[0].y,
      })),
    [grid],
  );

  const viewport = useViewport(svgRef, content);

  // Roving tabindex: exactly one seat is in the Tab order.
  const [activeId, setActiveId] = useState(null);
  const tabbableId = activeId && seatById.has(activeId) ? activeId : grid.first;

  // Short on-map hints ("Pinch to zoom", "Hold Ctrl to zoom").
  const [hint, setHint] = useState(null);
  const hintText = useRef(null);
  const hintTimer = useRef(0);
  const showHint = useCallback((text, ms = 2200) => {
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => {
      hintText.current = null;
      setHint(null);
    }, ms);
    if (hintText.current === text) return; // already showing: just extend it, no re-render
    hintText.current = text;
    setHint(text);
  }, []);
  useEffect(() => {
    if (window.matchMedia?.("(pointer: coarse)").matches) {
      showHint(readOnly ? "Pinch to zoom" : "Pinch to zoom · tap to pick", 3500);
    }
    return () => {
      clearTimeout(hintTimer.current);
      setHoverSeat(null);
    };
  }, [showHint, readOnly]);

  // Handlers below read fresh data through this ref, so they never change identity and the
  // memoised seats are not re-rendered when the parent re-renders.
  const latest = useLatest({ seatById, grid, viewport, onToggle, groups, readOnly });

  // ---- Pointer gestures (pan, pinch) ----
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const moved = useRef(false); // did the current press turn into a drag or pinch?
  const pointerType = useRef("mouse");

  const startGesture = () => {
    const pts = [...pointers.current.values()];
    const rect = svgRef.current.getBoundingClientRect();
    const base = { box: viewport.box(), rect, limits: viewport.limits() };
    if (pts.length === 1) gesture.current = { type: "pan", start: pts[0], ...base };
    else if (pts.length >= 2) {
      gesture.current = {
        type: "pinch",
        dist: distance(pts[0], pts[1]) || 1,
        mid: midpoint(pts[0], pts[1]),
        ...base,
      };
      moved.current = true;
      setHoverSeat(null);
    }
  };

  const onPointerDown = (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    viewport.cancel();
    pointerType.current = e.pointerType;
    if (pointers.current.size === 0) moved.current = false;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size >= 2) {
      for (const id of pointers.current.keys()) {
        try {
          svgRef.current.setPointerCapture(id);
        } catch {
          /* pointer already gone */
        }
      }
    }
    startGesture();
  };

  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    const unitsPerPx = g.box.w / g.rect.width;

    if (g.type === "pan") {
      const dx = e.clientX - g.start.x;
      const dy = e.clientY - g.start.y;
      if (!moved.current) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return; // still a tap
        moved.current = true;
        // Capture only once it is really a drag: capturing on press would retarget the click
        // away from the seat that was tapped.
        try {
          svgRef.current.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        setHoverSeat(null);
      }
      viewport.apply(panBy(g.box, dx * unitsPerPx, dy * unitsPerPx));
      return;
    }

    const [a, b] = [...pointers.current.values()];
    const factor = g.dist / (distance(a, b) || 1);
    const wx = g.box.x + (g.mid.x - g.rect.left) * unitsPerPx;
    const wy = g.box.y + (g.mid.y - g.rect.top) * unitsPerPx;
    const zoomed = zoomAt(g.box, factor, wx, wy, g.limits);
    const m = midpoint(a, b);
    const s2 = zoomed.w / g.rect.width;
    viewport.apply(panBy(zoomed, (m.x - g.mid.x) * s2, (m.y - g.mid.y) * s2));
  };

  const onPointerEnd = (e) => {
    if (!pointers.current.delete(e.pointerId)) return;
    if (pointers.current.size > 0)
      startGesture(); // pinch -> pan with the remaining finger
    else gesture.current = null;
  };

  // Wheel: Ctrl/⌘ + wheel (and trackpad pinch, which browsers report as ctrl+wheel) zooms; a plain
  // wheel keeps scrolling the page, so the map never traps laptop users. A native listener is needed
  // because React registers wheel handlers as passive, and passive handlers cannot preventDefault().
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const onWheel = (e) => {
      if (!(e.ctrlKey || e.metaKey)) {
        showHint("Hold Ctrl (⌘ on Mac) and scroll to zoom");
        return;
      }
      e.preventDefault();
      const vp = latest.current.viewport;
      vp.cancel();
      const rect = svg.getBoundingClientRect();
      const b = vp.box();
      const upp = b.w / rect.width;
      const wx = b.x + (e.clientX - rect.left) * upp;
      const wy = b.y + (e.clientY - rect.top) * upp;
      vp.apply(zoomAt(b, Math.exp(e.deltaY * 0.0022), wx, wy, vp.limits()));
      setHoverSeat(null);
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [latest, showHint]);

  // ---- Seat activation and keyboard navigation (stable identities) ----
  const onActivate = useCallback(
    (id, viaKeyboard) => {
      if (!viaKeyboard && moved.current) return; // that "click" was the end of a drag/pinch
      const {
        seatById: seatsNow,
        viewport: vp,
        onToggle: toggle,
        readOnly: preview,
      } = latest.current;
      setActiveId(id);
      if (!viaKeyboard && pointerType.current === "touch") {
        const el = svgRef.current?.querySelector(`[data-seat-id="${id}"]`);
        const px = el?.getBoundingClientRect().width ?? 0;
        if (px && px < MIN_TAP_PX) {
          const s = seatsNow.get(id);
          vp.zoomAround(s.x, s.y, (MIN_TAP_PX * 1.6) / px);
          showHint("Zoomed in · now tap your seat");
          return;
        }
        setHoverSeat(id);
      }
      if (!preview) toggle(id);
    },
    [latest, showHint],
  );

  const onNavigate = useCallback(
    (id, key) => {
      const { grid: g, seatById: seatsNow, viewport: vp } = latest.current;
      const next = neighborOf(g, id, key);
      if (!next) return;
      setActiveId(next);
      svgRef.current?.querySelector(`[data-seat-id="${next}"]`)?.focus({ preventScroll: true });
      const s = seatsNow.get(next);
      vp.ensureVisible(s.x, s.y);
    },
    [latest],
  );

  // Fly to a focused price tier; back to the whole map when the focus is cleared.
  const prevFocus = useRef(focusSectionId);
  useEffect(() => {
    const { groups: gs, viewport: vp } = latest.current;
    if (focusSectionId) {
      const g = gs.find((x) => x.sectionId === focusSectionId);
      // Include the row labels (left) and the section title (above) in the framed area.
      if (g) {
        vp.zoomToBox({
          x: g.box.x - ROW_LABEL_GAP - 14,
          y: g.box.y - 30,
          w: g.box.w + ROW_LABEL_GAP + 14,
          h: g.box.h + 30,
        });
      }
    } else if (prevFocus.current) {
      vp.fit();
    }
    prevFocus.current = focusSectionId;
  }, [focusSectionId, latest]);

  // Re-created every render on purpose: the tooltip must describe the CURRENT status.
  const describe = (id) => {
    const s = seatById.get(id);
    if (!s) return null;
    const sec = sectionById.get(s.sectionId);
    const status = rejected.has(id)
      ? "rejected"
      : displayStatus(statusMap.get(id), selected.has(id));
    return {
      row: s.rowLabel,
      number: s.seatNumber,
      section: sec?.name ?? "",
      price: sec ? formatCents(sec.priceCents) : "",
      status: STATUS_TEXT[status] ?? status,
    };
  };

  return (
    <div className="card overflow-hidden shadow-print">
      <div ref={containerRef} className="relative">
        <svg
          ref={svgRef}
          className="block h-[58svh] min-h-[340px] w-full touch-none bg-paper-light select-none lg:h-[calc(100svh-17rem)] lg:min-h-[480px]"
          role="group"
          aria-label="Seat map"
          aria-describedby="seatmap-help"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onPointerOver={(e) => {
            if (e.pointerType === "touch" || (pointers.current.size > 0 && moved.current)) return;
            setHoverSeat(seatIdOf(e.target));
          }}
          onPointerLeave={(e) => e.pointerType !== "touch" && setHoverSeat(null)}
          onFocus={(e) => {
            const id = seatIdOf(e.target);
            if (id) setHoverSeat(id);
          }}
          onBlur={(e) => {
            if (!svgRef.current?.contains(e.relatedTarget)) setHoverSeat(null);
          }}
        >
          <defs>
            <pattern
              id="seat-hatch"
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <rect width="6" height="6" className="fill-paper-dark" />
              <line x1="0" y1="0" x2="0" y2="6" className="stroke-ink-muted" strokeWidth="2.4" />
            </pattern>
          </defs>

          <g aria-hidden="true">
            <rect
              x={stage.x}
              y={stage.y}
              width={stage.w}
              height={STAGE_H}
              rx={STAGE_H / 2}
              className="fill-ink"
            />
            <text
              x={stage.x + stage.w / 2}
              y={stage.y + STAGE_H / 2 + 5}
              textAnchor="middle"
              className="fill-paper"
              fontFamily="var(--font-mono)"
              fontSize="14"
              fontWeight="700"
              letterSpacing="8"
            >
              STAGE
            </text>
          </g>

          <g
            aria-hidden="true"
            className="fill-ink-muted"
            fontFamily="var(--font-mono)"
            fontSize="11"
            fontWeight="600"
          >
            {rowLabels.map((r) => (
              <text key={r.label} x={r.x} y={r.y + 4} textAnchor="end">
                {r.label}
              </text>
            ))}
          </g>

          {groups.map((g) => {
            const sec = sectionById.get(g.sectionId);
            const dim = focusSectionId && focusSectionId !== g.sectionId;
            return (
              <g key={g.sectionId} className="seat-section" opacity={dim ? 0.18 : 1}>
                {sec && (
                  <text
                    x={g.box.x}
                    y={g.box.y - 10}
                    aria-hidden="true"
                    className="fill-ink"
                    fontFamily="var(--font-mono)"
                    fontSize="13"
                    fontWeight="700"
                    letterSpacing="1.5"
                  >
                    {`${sec.name.toUpperCase()} · ${formatCents(sec.priceCents)}`}
                  </text>
                )}
                {g.seats.map((s) => (
                  <Seat
                    key={s.seatId}
                    id={s.seatId}
                    x={s.x}
                    y={s.y}
                    rowLabel={s.rowLabel}
                    seatNumber={s.seatNumber}
                    color={sec?.color}
                    status={
                      rejected.has(s.seatId)
                        ? "rejected"
                        : displayStatus(statusMap.get(s.seatId), selected.has(s.seatId))
                    }
                    tabbable={s.seatId === tabbableId}
                    onActivate={onActivate}
                    onNavigate={onNavigate}
                  />
                ))}
              </g>
            );
          })}
        </svg>

        <SeatTooltip containerRef={containerRef} svgRef={svgRef} describe={describe} />

        {hint && (
          <div
            role="status"
            // Phones: top-left, clear of the zoom buttons (top-right). Laptops: centred.
            className="pointer-events-none absolute top-3 left-3 max-w-[calc(100%-5rem)] animate-fade truncate rounded-full border-2 border-ink bg-ink px-4 py-1.5 text-sm font-semibold text-paper lg:left-1/2 lg:max-w-[90%] lg:-translate-x-1/2"
          >
            {hint}
          </div>
        )}

        {/* Top-right on phones and tablets (the floating selection bar covers the bottom). */}
        <div className="absolute top-3 right-3 flex flex-col gap-2 lg:top-auto lg:bottom-3">
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            aria-label="Zoom in"
            onClick={() => viewport.zoomBy(0.66)}
          >
            <IconPlus />
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            aria-label="Zoom out"
            onClick={() => viewport.zoomBy(1.5)}
          >
            <IconMinus />
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            aria-label="Show the whole map"
            onClick={() => viewport.fit()}
          >
            <IconFit />
          </button>
        </div>
      </div>
      <Legend />
      <p id="seatmap-help" className="sr-only">
        Press Tab to reach the seats, use the arrow keys to move between seats, and press Enter or
        Space to select one.
      </p>
    </div>
  );
}
