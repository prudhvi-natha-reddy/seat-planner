import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { MAX_SEATS_PER_ORDER } from "@ticketing/shared";
import { useEvent, useSeats, useCreateHold, useMe } from "../api/hooks.js";
import { useLiveSeats } from "../api/live.js";
import { useSelection } from "../store/selection.js";
import { SeatMap } from "../components/seatmap/SeatMap.jsx";
import { useLatest } from "../components/seatmap/useLatest.js";
import { Skeleton, ErrorBox, Empty, Notice, Perforation } from "../components/ui.jsx";
import { IconArrowLeft, IconChevronUp, IconClose } from "../components/icons.jsx";
import { formatCents } from "../lib/money.js";
import { dateParts } from "../lib/dates.js";
import { keyForSelection } from "../lib/idempotency.js";
import { openOrderPage } from "../lib/checkoutDocument.js";

/** Turns a failed hold into something a buyer can act on. */
function HoldError({ error }) {
  const e = error.body?.error;
  if (error.code === "ACTIVE_HOLD_EXISTS") {
    return (
      <Notice tone="warning" title="You already have a hold here">
        One hold per show at a time.{" "}
        {e?.orderId && (
          <Link to={`/orders/${e.orderId}`} reloadDocument className="font-bold text-ink underline">
            Go to your hold
          </Link>
        )}
      </Notice>
    );
  }
  if (error.code === "PURCHASE_LIMIT") {
    return (
      <Notice tone="warning" title="Ticket limit for this show">
        {error.message}{" "}
        {e?.remaining > 0
          ? `You can hold ${e.remaining} more.`
          : "You have reached it, so no more can be held."}
      </Notice>
    );
  }
  if (error.code === "FORBIDDEN") {
    return (
      <Notice tone="warning" title="Only buyer accounts can book">
        Organizer, staff and admin accounts cannot hold seats. Use a buyer account to buy tickets.
      </Notice>
    );
  }
  if (error.code === "RATE_LIMITED") {
    return (
      <Notice tone="warning" title="Slow down a little">
        Too many attempts. Try again in {e?.retryAfterSeconds ?? 60} seconds.
      </Notice>
    );
  }
  if (error.status === undefined) {
    return (
      <Notice tone="error" title="Network problem">
        Check your connection and press hold again. It is safe: you will not get two holds.
      </Notice>
    );
  }
  return <ErrorBox error={error} />;
}
const NO_SEATS = [];
const NO_STATUS = new Map();

const holdErrorShown = (error) =>
  !!error && !(error.code === "SEATS_UNAVAILABLE" && error.body?.error?.conflictingSeatIds?.length);

/** Shown while the live feed is connected: seats on this page change as other people pick them. */
function LiveBadge() {
  return (
    <span
      className="inline-flex animate-fade items-center gap-1.5 rounded-full border-2 border-ink bg-paper-light px-2.5 py-0.5 font-mono text-[0.7rem] font-semibold tracking-[0.14em] text-ink uppercase"
      title="Seats update here the moment someone holds or releases them"
    >
      <span className="h-2 w-2 animate-urgent rounded-full bg-moss" aria-hidden="true" />
      Live<span className="sr-only"> seat updates</span>
    </span>
  );
}

function EventHeader({ ev, seatCount, tierCount, live }) {
  const d = dateParts(ev.startsAt);
  return (
    <header className="mb-6 grid gap-5 sm:grid-cols-[1fr_auto] sm:items-end">
      <div className="min-w-0">
        <Link to="/" className="label-caps inline-flex items-center gap-1.5 hover:text-ink">
          <IconArrowLeft size={14} /> All shows
        </Link>
        <h1 className="headline mt-3 text-5xl break-words sm:text-7xl">{ev.title}</h1>
        <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-ink-soft">
          <span>
            {ev.venue} · {seatCount.toLocaleString("en-IN")} seats · {tierCount} price tier
            {tierCount === 1 ? "" : "s"}
          </span>
          {live && <LiveBadge />}
        </p>
      </div>
      <time
        dateTime={ev.startsAt}
        className="flex self-start overflow-hidden rounded-xl border-2 border-ink bg-mustard font-mono shadow-print-sm sm:self-end"
      >
        <span className="sr-only">{d.full}</span>
        <span aria-hidden="true" className="px-3 py-1.5 text-center sm:px-4 sm:py-2">
          <span className="block text-3xl leading-none font-bold sm:text-4xl">{d.day}</span>
          <span className="text-xs font-semibold">{d.month}</span>
        </span>
        <span
          aria-hidden="true"
          className="border-l-2 border-dashed border-ink px-3 py-1.5 text-sm font-semibold sm:px-4 sm:py-2"
        >
          <span className="block">{d.weekday}</span>
          <span className="block text-xl font-bold sm:text-2xl">{d.time}</span>
        </span>
      </time>
    </header>
  );
}

function SectionChips({ sections, availability, focusId, onFocus }) {
  return (
    <div
      className="no-scrollbar -mx-4 mb-4 flex gap-2 overflow-x-auto px-4 py-1 sm:mx-0 sm:flex-wrap sm:px-0"
      role="group"
      aria-label="Price tiers: choose one to zoom to it"
    >
      <button className="chip pl-4" aria-pressed={!focusId} onClick={() => onFocus(null)}>
        All seats
      </button>
      {sections.map((s) => (
        <button
          key={s._id}
          className="chip"
          aria-pressed={focusId === s._id}
          onClick={() => onFocus(focusId === s._id ? null : s._id)}
        >
          <span
            className="h-6 w-6 rounded-full border-2 border-ink"
            style={{ background: s.color }}
          />
          {s.name}
          <span className="font-mono text-xs opacity-80">{formatCents(s.priceCents)}</span>
          <span className="rounded-full border border-ink/20 bg-paper px-2 py-0.5 font-mono text-[0.7rem] text-ink">
            {(availability.get(s._id) ?? 0).toLocaleString("en-IN")} left
          </span>
        </button>
      ))}
    </div>
  );
}

function SelectionList({ lines, onRemove }) {
  if (!lines.length) {
    return (
      <p className="text-sm text-ink-soft">
        Tap seats on the map to pick them. Up to {MAX_SEATS_PER_ORDER} per order.
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {lines.map((l) => (
        <li
          key={l.sid}
          className="flex animate-rise items-center gap-3 rounded-xl border-2 border-ink bg-paper py-1.5 pr-1 pl-3"
        >
          <span
            className="h-4 w-4 shrink-0 rounded-full border-2 border-ink"
            style={{ background: l.section?.color }}
          />
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block font-semibold">
              Row {l.seat?.rowLabel} · Seat {l.seat?.seatNumber}
            </span>
            <span className="label-caps">{l.section?.name}</span>
          </span>
          <span className="font-mono text-sm font-semibold">{formatCents(l.priceCents)}</span>
          <button
            className="btn btn-ghost btn-icon"
            aria-label={`Remove row ${l.seat?.rowLabel} seat ${l.seat?.seatNumber}`}
            onClick={() => onRemove(l.sid)}
          >
            <IconClose size={18} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function HoldAction({ me, eventId, count, total, pending, onHold, className = "" }) {
  if (!me) {
    return (
      <Link
        to="/login"
        state={{ from: `/events/${eventId}` }}
        className={`btn btn-primary ${className}`}
      >
        Log in to hold
      </Link>
    );
  }
  if (me.role !== "user") {
    return (
      <p className={`text-sm text-ink-soft ${className}`}>
        Organizer and admin accounts cannot hold seats.
      </p>
    );
  }
  return (
    <button
      className={`btn btn-primary ${className}`}
      disabled={!count || pending}
      onClick={onHold}
    >
      {pending ? "Holding…" : count ? `Hold ${count} · ${formatCents(total)}` : "Pick seats"}
    </button>
  );
}

/** Phones and tablets: a floating bar with the total and the hold button; tap to see the seats. */
function MobileBar({ count, total, notices, list, action }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!count) setOpen(false);
  }, [count]);
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 lg:hidden">
      <div className="mx-auto max-w-3xl px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="card shadow-print-lg">
          {notices && <div className="space-y-2 p-3 pb-0">{notices}</div>}
          {open && (
            <div
              id="mobile-selection"
              className="max-h-[42svh] animate-rise overflow-y-auto border-b-2 border-ink/15 p-3"
            >
              {list}
            </div>
          )}
          <div className="flex items-center gap-3 p-3">
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-default"
              aria-expanded={open}
              aria-controls="mobile-selection"
              onClick={() => setOpen((o) => !o)}
              disabled={!count}
            >
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full border-2 border-ink bg-mustard font-mono text-lg font-bold">
                {count}
              </span>
              <span className="min-w-0">
                <span className="label-caps block">
                  {count
                    ? open
                      ? "Hide seats"
                      : "Your seats"
                    : `Pick up to ${MAX_SEATS_PER_ORDER}`}
                </span>
                <span className="font-mono text-lg font-bold">{formatCents(total)}</span>
              </span>
              {count > 0 && (
                <IconChevronUp
                  className={`ml-auto shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
                />
              )}
            </button>
            {action}
          </div>
        </div>
      </div>
    </div>
  );
}

export function EventDetail() {
  const { id } = useParams();
  const { data: me } = useMe();
  const event = useEvent(id);
  const seatsQ = useSeats(id);
  const live = useLiveSeats(id);
  const hold = useCreateHold(id);
  const { selected, rejected, toggle, setEvent, rejectSeats, pruneUnavailable, clear } =
    useSelection();
  const [focusSection, setFocusSection] = useState(null);
  const [notice, setNotice] = useState(null);
  const [announcement, setAnnouncement] = useState("");
  const noticeTimer = useRef(0);
  /** Idempotency key for the current hold attempt; see lib/idempotency.js. */
  const attemptRef = useRef(null);
  /** Seats this user's own hold request covers: seeing them turn "held" is not a loss. */
  const holdingRef = useRef(new Set());

  useEffect(() => setEvent(id), [id, setEvent]);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  // Layout and status are separate in the cache: a live update changes `statusMap` only, and `seats`
  // keeps its identity, so the map's layout is never recomputed (see lib/liveSeats.js).
  const seats = seatsQ.data?.seats ?? NO_SEATS;
  const statusMap = seatsQ.data?.status ?? NO_STATUS;
  const sections = useMemo(() => event.data?.sections ?? [], [event.data]);
  // Someone else just held or bought a seat this user picked: take it out and say so.
  useEffect(() => {
    const taken = pruneUnavailable((sid) =>
      holdingRef.current.has(sid) ? "available" : statusMap.get(sid),
    );
    if (taken.length) {
      setAnnouncement(
        `${taken.length} of your seats ${taken.length === 1 ? "was" : "were"} just taken by someone else.`,
      );
    }
  }, [statusMap, pruneUnavailable]);

  const sectionsById = useMemo(() => new Map(sections.map((s) => [s._id, s])), [sections]);
  const seatsById = useMemo(() => new Map(seats.map((s) => [s.seatId, s])), [seats]);
  const availability = useMemo(() => {
    const m = new Map();
    for (const s of seats) {
      if (statusMap.get(s.seatId) === "available")
        m.set(s.sectionId, (m.get(s.sectionId) ?? 0) + 1);
    }
    return m;
  }, [seats, statusMap]);

  const flash = useCallback((text) => {
    clearTimeout(noticeTimer.current);
    setNotice(text);
    noticeTimer.current = setTimeout(() => setNotice(null), 3500);
  }, []);

  // Must stay referentially stable: every <Seat> is memoised on its props, and a new function
  // here would re-render all 2,000 of them.
  const latest = useLatest({ seatsById });
  const resetHold = hold.reset;
  const onToggle = useCallback(
    (seatId) => {
      const wasSelected = useSelection.getState().selected.has(seatId);
      const ok = toggle(seatId);
      resetHold();
      if (!ok) {
        flash(`You can pick up to ${MAX_SEATS_PER_ORDER} seats per order.`);
        setAnnouncement(`Limit reached: up to ${MAX_SEATS_PER_ORDER} seats.`);
        return;
      }
      const seat = latest.current.seatsById.get(seatId);
      const name = seat ? `Row ${seat.rowLabel} seat ${seat.seatNumber}` : "Seat";
      setAnnouncement(`${name} ${wasSelected ? "removed" : "selected"}.`);
    },
    [toggle, resetHold, flash, latest],
  );

  // Display-only total; the server recomputes it from section prices.
  const lines = [...selected].map((sid) => {
    const seat = seatsById.get(sid);
    const section = sectionsById.get(seat?.sectionId);
    return { sid, seat, section, priceCents: section?.priceCents ?? 0 };
  });
  const total = lines.reduce((n, l) => n + l.priceCents, 0);

  const onHold = () => {
    const seatIds = [...selected];
    attemptRef.current = keyForSelection(attemptRef.current, seatIds);
    holdingRef.current = new Set(seatIds);
    hold.mutate(
      { seatIds, idempotencyKey: attemptRef.current.key },
      {
        onSuccess: ({ order }) => {
          attemptRef.current = null;
          clear();
          // A full page load: the order page's policy allows Razorpay's inline styles.
          openOrderPage(order._id);
        },
        onError: (err) => {
          holdingRef.current = new Set();
          // A definite answer (4xx) ends this attempt; a network error or 5xx keeps the key, so
          // pressing the button again is a safe retry rather than a second order.
          if (err.status && err.status < 500) attemptRef.current = null;
          const taken = err.body?.error?.conflictingSeatIds;
          if (err.code === "SEATS_UNAVAILABLE" && taken?.length) rejectSeats(taken);
        },
      },
    );
  };

  if (event.error) return <ErrorBox error={event.error} />;
  if (event.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-20 w-3/4" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-[58svh]" />
      </div>
    );
  }
  const ev = event.data.event;

  const showNotices = rejected.size > 0 || !!notice || holdErrorShown(hold.error);
  const notices = showNotices ? (
    <>
      {rejected.size > 0 && (
        <Notice tone="error" title="Someone beat you to it">
          {rejected.size} seat{rejected.size > 1 ? "s were" : " was"} just taken and removed from
          your selection. Your other seats are still yours to hold.
        </Notice>
      )}
      {notice && <Notice tone="warning">{notice}</Notice>}
      {holdErrorShown(hold.error) && <HoldError error={hold.error} />}
    </>
  ) : null;
  const list = <SelectionList lines={lines} onRemove={onToggle} />;
  const actionProps = {
    me,
    eventId: id,
    count: selected.size,
    total,
    pending: hold.isPending,
    onHold,
  };

  return (
    <div className="pb-44 lg:pb-0">
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <EventHeader ev={ev} seatCount={seats.length} tierCount={sections.length} live={live} />
      <SectionChips
        sections={sections}
        availability={availability}
        focusId={focusSection}
        onFocus={setFocusSection}
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {seatsQ.error && <ErrorBox error={seatsQ.error} />}
          {seatsQ.isPending && <Skeleton className="h-[58svh]" />}
          {seatsQ.data && seats.length === 0 && (
            <Empty title="No seats yet">The organiser has not published a seat map.</Empty>
          )}
          {seats.length > 0 && (
            <SeatMap
              seats={seats}
              sections={sections}
              statusMap={statusMap}
              selected={selected}
              rejected={rejected}
              focusSectionId={focusSection}
              onToggle={onToggle}
            />
          )}
        </div>

        <aside className="hidden lg:block" aria-label="Your selection">
          <div className="card sticky top-24 shadow-print">
            <div className="px-5 pt-5 pb-4">
              <p className="label-caps">Your tickets</p>
              <h2 className="headline mt-1 text-4xl">
                {selected.size
                  ? `${selected.size} seat${selected.size === 1 ? "" : "s"}`
                  : "None yet"}
              </h2>
            </div>
            <Perforation />
            <div className="space-y-4 p-5">
              {notices}
              {list}
              {lines.length > 0 && (
                <div className="flex items-baseline justify-between border-t-2 border-ink pt-3">
                  <span className="font-bold">Total</span>
                  <span className="font-mono text-xl font-bold">{formatCents(total)}</span>
                </div>
              )}
              <HoldAction {...actionProps} className="w-full" />
              <p className="text-xs text-ink-muted">
                Once you press hold, the seats are yours for 5 minutes. Nobody else can take them.
              </p>
            </div>
          </div>
        </aside>
      </div>

      <MobileBar
        count={selected.size}
        total={total}
        notices={notices}
        list={list}
        action={<HoldAction {...actionProps} className="shrink-0" />}
      />
    </div>
  );
}
