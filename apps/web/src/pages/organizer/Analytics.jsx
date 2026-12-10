import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useEventAnalytics } from "../../api/organizer.js";
import { Empty, ErrorBox, Skeleton, StatusBadge } from "../../components/ui.jsx";
import { formatCents } from "../../lib/money.js";
import { dayLabel, fillDays, niceScale, percentLabel } from "../../lib/analytics.js";

// Validated with the dataviz palette checker on the paper surface (#fbf7ef): band, chroma, contrast
// pass; sold/held CVD separation is in the 6-8 floor band, so "held" also carries a hatch texture
// (the same hatching as held seats on the seat map) and every number is in a table too.
const SOLD = "#1f7a4d";
const HELD = "#b07a06";
const TRACK = "var(--color-paper-dark)";

function Stat({ label, value, note }) {
  return (
    <div className="card p-4">
      <p className="label-caps">{label}</p>
      <p className="mt-1 font-mono text-3xl font-bold">{value}</p>
      {note && <p className="mt-1 text-xs text-ink-muted">{note}</p>}
    </div>
  );
}

/** Revenue per IST day: thin bars from a zero baseline, hover/focus tooltip, table alternative. */
function SalesChart({ days }) {
  const [active, setActive] = useState(null);
  // Drawn at the container's real width, so 11 px text stays 11 px on a phone (a fixed viewBox
  // scaled down to fit would shrink every label with it).
  const box = useRef(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const ro = new ResizeObserver(([entry]) =>
      setW(Math.max(280, Math.round(entry.contentRect.width))),
    );
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const H = 220;
  const pad = { top: 12, right: 8, bottom: 28, left: 64 };
  const { max, ticks } = niceScale(Math.max(...days.map((d) => d.revenueCents)));
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  const slot = innerW / days.length;
  const barW = Math.max(2, Math.min(28, slot - 2)); // 2 px of surface between neighbours
  const y = (v) => pad.top + innerH - (v / max) * innerH;
  const labelEvery = Math.ceil(days.length / Math.max(2, Math.floor(innerW / 64)));
  const shown = active === null ? null : days[active];

  return (
    <div ref={box} className="relative">
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        className="block"
        role="img"
        aria-label="Revenue per day"
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.left}
              x2={W - pad.right}
              y1={y(t)}
              y2={y(t)}
              stroke="var(--color-line)"
              strokeWidth={1}
            />
            <text
              x={pad.left - 8}
              y={y(t) + 4}
              textAnchor="end"
              className="fill-ink-muted font-mono text-[11px]"
            >
              {formatCents(t)}
            </text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = pad.left + i * slot + (slot - barW) / 2;
          const h = Math.max(0, pad.top + innerH - y(d.revenueCents));
          const r = Math.min(4, barW / 2, h);
          return (
            <g key={d.date}>
              {/* Rounded data end, square on the baseline. */}
              {h > 0 && (
                <path
                  d={`M${x},${pad.top + innerH} V${pad.top + innerH - h + r} Q${x},${pad.top + innerH - h} ${x + r},${pad.top + innerH - h} H${x + barW - r} Q${x + barW},${pad.top + innerH - h} ${x + barW},${pad.top + innerH - h + r} V${pad.top + innerH} Z`}
                  fill={SOLD}
                  opacity={active === null || active === i ? 1 : 0.45}
                />
              )}
              {/* Hit target: the whole column, bigger than the bar. */}
              <rect
                x={pad.left + i * slot}
                y={pad.top}
                width={slot}
                height={innerH}
                fill="transparent"
                tabIndex={0}
                aria-label={`${dayLabel(d.date)}: ${formatCents(d.revenueCents)}, ${d.tickets} tickets`}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              />
              {i % labelEvery === 0 && (
                <text
                  x={pad.left + i * slot + slot / 2}
                  y={H - 8}
                  textAnchor="middle"
                  className="fill-ink-muted font-mono text-[11px]"
                >
                  {dayLabel(d.date)}
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={pad.left}
          x2={W - pad.right}
          y1={pad.top + innerH}
          y2={pad.top + innerH}
          stroke="var(--color-ink)"
          strokeWidth={1}
        />
      </svg>
      {shown && (
        <div
          role="status"
          className="pointer-events-none absolute top-2 right-2 rounded-lg border-2 border-ink bg-paper-light px-3 py-2 text-sm shadow-print-sm"
        >
          <p className="font-bold">{dayLabel(shown.date)}</p>
          <p className="font-mono">{formatCents(shown.revenueCents)}</p>
          <p className="text-ink-soft">
            {shown.tickets} ticket{shown.tickets === 1 ? "" : "s"} · {shown.orders} order
            {shown.orders === 1 ? "" : "s"}
          </p>
        </div>
      )}
    </div>
  );
}

function Legend() {
  const item = (swatch, label) => (
    <span className="flex items-center gap-1.5">
      {swatch}
      {label}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-4 text-sm text-ink-soft">
      {item(<span className="h-3 w-3 rounded-sm" style={{ background: SOLD }} />, "Sold")}
      {item(
        <span className="h-3 w-3 rounded-sm hatch-held" style={{ backgroundColor: HELD }} />,
        "On hold now",
      )}
      {item(
        <span className="h-3 w-3 rounded-sm border border-ink/30" style={{ background: TRACK }} />,
        "Available",
      )}
    </div>
  );
}

/** Sold / held / available as one bar per section, 2 px gaps between the parts. */
function OccupancyBar({ s }) {
  const parts = [
    { key: "sold", n: s.sold, style: { background: SOLD } },
    { key: "held", n: s.held, style: { backgroundColor: HELD }, className: "hatch-held" },
    { key: "available", n: s.available, style: { background: TRACK } },
  ].filter((p) => p.n > 0);
  return (
    <div className="flex h-4 w-full gap-[2px] overflow-hidden rounded" aria-hidden="true">
      {parts.map((p) => (
        <div
          key={p.key}
          className={p.className}
          style={{ ...p.style, flexGrow: p.n, flexBasis: 0 }}
        />
      ))}
    </div>
  );
}

export function Analytics() {
  const { id } = useParams();
  const { data, isPending, error } = useEventAnalytics(id);
  const [showTable, setShowTable] = useState(false);
  if (isPending) return <Skeleton className="h-96" />;
  if (error) return <ErrorBox error={error} />;
  const { event, totals, sections } = data;
  const days = fillDays(data.salesByDay);

  return (
    <div>
      <Link to="/organizer/events" className="text-sm font-bold underline">
        ← Your events
      </Link>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <p className="label-caps">Sales & analytics</p>
        <StatusBadge status={event.status} />
      </div>
      <h1 className="headline mt-1 text-5xl sm:text-6xl">{event.title}</h1>
      <p className="mt-2 max-w-2xl text-sm text-ink-soft">
        Money counts only payments that were captured and kept: refunded orders are left out. Days
        are India time (IST).
      </p>

      <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat
          label="Revenue"
          value={formatCents(totals.revenueCents)}
          note={`${totals.orders} paid orders`}
        />
        <Stat label="Tickets sold" value={totals.ticketsSold.toLocaleString("en-IN")} />
        <Stat
          label="Occupancy"
          value={percentLabel(totals.sold, totals.seats)}
          note={`${totals.sold.toLocaleString("en-IN")} of ${totals.seats.toLocaleString("en-IN")} seats`}
        />
        <Stat
          label="On hold now"
          value={totals.held.toLocaleString("en-IN")}
          note="Seats in someone's basket"
        />
      </div>

      <section className="card mt-8 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-xl font-bold">Revenue per day</h2>
          {days.length > 0 && (
            <button className="btn btn-ghost btn-sm" onClick={() => setShowTable((v) => !v)}>
              {showTable ? "Show chart" : "Show as table"}
            </button>
          )}
        </div>
        {days.length === 0 ? (
          <div className="mt-4">
            <Empty title="No sales yet">Paid orders show up here, by day.</Empty>
          </div>
        ) : showTable ? (
          <table className="mt-4 w-full text-sm">
            <thead>
              <tr className="text-left text-ink-muted">
                <th className="py-1 font-semibold">Day</th>
                <th className="py-1 text-right font-semibold">Orders</th>
                <th className="py-1 text-right font-semibold">Tickets</th>
                <th className="py-1 text-right font-semibold">Revenue</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {days.map((d) => (
                <tr key={d.date} className="border-t border-ink/10">
                  <td className="py-1">{dayLabel(d.date)}</td>
                  <td className="py-1 text-right">{d.orders}</td>
                  <td className="py-1 text-right">{d.tickets}</td>
                  <td className="py-1 text-right">{formatCents(d.revenueCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="mt-4">
            <SalesChart days={days} />
          </div>
        )}
      </section>

      <section className="card mt-8 p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-xl font-bold">By price tier</h2>
          <Legend />
        </div>
        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="text-left text-ink-muted">
              <th className="py-1 font-semibold">Tier</th>
              <th className="hidden py-1 font-semibold sm:table-cell">Seats</th>
              <th className="py-1 text-right font-semibold">Sold</th>
              <th className="py-1 text-right font-semibold">Held</th>
              <th className="py-1 text-right font-semibold">Revenue</th>
            </tr>
          </thead>
          <tbody>
            {sections.map((s) => (
              <tr key={s.sectionId} className="border-t border-ink/10 align-top">
                <td className="py-2 pr-3">
                  <span className="flex items-center gap-2 font-semibold">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full border border-ink/40"
                      style={{ background: s.color }}
                    />
                    {s.name}
                  </span>
                  <span className="mt-2 block sm:hidden">
                    <OccupancyBar s={s} />
                  </span>
                </td>
                <td className="hidden w-1/3 py-2 pr-3 sm:table-cell">
                  <OccupancyBar s={s} />
                  <span className="mt-1 block font-mono text-xs text-ink-muted">
                    {percentLabel(s.sold, s.seats)} sold · {s.available} available of {s.seats}
                  </span>
                </td>
                <td className="py-2 text-right font-mono">{s.sold}</td>
                <td className="py-2 text-right font-mono">{s.held}</td>
                <td className="py-2 text-right font-mono">{formatCents(s.revenueCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
