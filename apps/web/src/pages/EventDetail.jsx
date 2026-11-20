import { useCallback, useEffect, useMemo, useRef } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import { useEvent, useSeats, useCreateHold, useMe } from "../api/hooks.js";
import { useSelection } from "../store/selection.js";
import { SeatMap } from "../components/seatmap/SeatMap.jsx";
import { buildStatusMap } from "../components/seatmap/seatStatus.js";
import { Skeleton, ErrorBox, Empty } from "../components/ui.jsx";
import { formatCents } from "../lib/money.js";
import { keyForSelection } from "../lib/idempotency.js";
import { MAX_SEATS_PER_ORDER } from "@ticketing/shared";

/** Turns a failed hold into something a buyer can act on. */
function HoldError({ error }) {
  const e = error.body?.error;
  if (error.code === "ACTIVE_HOLD_EXISTS") {
    return (
      <ErrorBox>
        You already have seats on hold for this event.{" "}
        {e?.orderId && (
          <Link to={`/orders/${e.orderId}`} className="font-medium underline">
            Go to your hold
          </Link>
        )}
      </ErrorBox>
    );
  }
  if (error.code === "RATE_LIMITED") {
    return (
      <ErrorBox>Too many attempts. Try again in {e?.retryAfterSeconds ?? 60} seconds.</ErrorBox>
    );
  }
  // Taken seats with known ids are shown by the "just taken" banner instead.
  if (error.code === "SEATS_UNAVAILABLE" && e?.conflictingSeatIds?.length) return null;
  if (error.status === undefined) {
    return <ErrorBox>Network problem. Check your connection and press the button again.</ErrorBox>;
  }
  return <ErrorBox error={error} />;
}

export function EventDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { data: me } = useMe();
  const event = useEvent(id);
  const seatsQ = useSeats(id);
  const hold = useCreateHold(id);
  const { selected, rejected, toggle, setEvent, rejectSeats, pruneUnavailable, clear } =
    useSelection();
  /** Idempotency key for the current hold attempt; see lib/idempotency.js. */
  const attemptRef = useRef(null);

  useEffect(() => setEvent(id), [id, setEvent]);

  const seats = useMemo(() => seatsQ.data?.seats ?? [], [seatsQ.data]);
  const statusMap = useMemo(() => buildStatusMap(seats), [seats]);
  // If a refetch shows a selected seat is now held/sold, drop it silently.
  useEffect(() => {
    if (seats.length) pruneUnavailable((sid) => statusMap.get(sid));
  }, [statusMap, seats.length, pruneUnavailable]);

  const sectionsById = useMemo(
    () => new Map((event.data?.sections ?? []).map((s) => [s._id, s])),
    [event.data],
  );
  const seatsById = useMemo(() => new Map(seats.map((s) => [s.seatId, s])), [seats]);
  const sectionColor = useCallback((sid) => sectionsById.get(sid)?.color, [sectionsById]);

  // Must stay referentially stable: every <Seat> is memoised on its props, and a new function here
  // would re-render all 2,000 of them.
  const resetHold = hold.reset;
  const onToggle = useCallback(
    (seatId) => {
      toggle(seatId);
      resetHold();
    },
    [toggle, resetHold],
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
    hold.mutate(
      { seatIds, idempotencyKey: attemptRef.current.key },
      {
        onSuccess: ({ order }) => {
          attemptRef.current = null;
          clear();
          nav(`/orders/${order._id}`);
        },
        onError: (err) => {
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
  if (event.isPending)
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-[70vh]" />
      </div>
    );
  const ev = event.data.event;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div>
        <h1 className="text-2xl font-semibold">{ev.title}</h1>
        <p className="mb-4 text-sm text-gray-600">
          {ev.venue} · {new Date(ev.startsAt).toLocaleString()}
        </p>
        {seatsQ.error && <ErrorBox error={seatsQ.error} />}
        {seatsQ.isPending && <Skeleton className="h-[70vh]" />}
        {seatsQ.data && seats.length === 0 && <Empty>This event has no seats yet.</Empty>}
        {seats.length > 0 && (
          <SeatMap
            seats={seats}
            statusMap={statusMap}
            selected={selected}
            rejected={rejected}
            sectionColor={sectionColor}
            onToggle={onToggle}
          />
        )}
      </div>
      <aside className="h-fit space-y-3 rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="font-semibold">Your selection</h2>
        <ul className="space-y-1 text-sm">
          {event.data.sections.map((s) => (
            <li key={s._id} className="flex items-center gap-2 text-gray-600">
              <span className="inline-block h-3 w-3 rounded-full" style={{ background: s.color }} />{" "}
              {s.name} · {formatCents(s.priceCents)}
            </li>
          ))}
        </ul>
        {rejected.size > 0 && (
          <ErrorBox>
            {rejected.size} seat{rejected.size > 1 ? "s were" : " was"} just taken by someone else
            and removed from your selection. Your other seats are still selected.
          </ErrorBox>
        )}
        {lines.length === 0 ? (
          <p className="text-sm text-gray-500">
            Pick up to {MAX_SEATS_PER_ORDER} seats on the map.
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 text-sm">
            {lines.map((l) => (
              <li key={l.sid} className="flex justify-between py-1">
                <span>
                  Row {l.seat?.rowLabel} seat {l.seat?.seatNumber}{" "}
                  <span className="text-gray-500">({l.section?.name})</span>
                </span>
                <span>{formatCents(l.priceCents)}</span>
              </li>
            ))}
            <li className="flex justify-between py-2 font-semibold">
              <span>Total</span>
              <span>{formatCents(total)}</span>
            </li>
          </ul>
        )}
        {hold.error && <HoldError error={hold.error} />}
        {!me ? (
          <Link to="/login" state={{ from: `/events/${id}` }} className="btn block text-center">
            Log in to hold seats
          </Link>
        ) : me.role !== "buyer" ? (
          <p className="text-sm text-gray-500">Only buyer accounts can hold seats.</p>
        ) : (
          <button
            className="btn w-full"
            disabled={selected.size === 0 || hold.isPending}
            onClick={onHold}
          >
            {hold.isPending
              ? "Holding…"
              : `Hold ${selected.size || ""} seat${selected.size === 1 ? "" : "s"} for 5 minutes`}
          </button>
        )}
      </aside>
    </div>
  );
}
