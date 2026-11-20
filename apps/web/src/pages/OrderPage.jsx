import { Link, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useOrder, useSeats, useEvent, useReleaseHold, keys } from "../api/hooks.js";
import { useHoldExpired } from "../api/live.js";
import { useCountdown } from "../components/useCountdown.js";
import { formatCountdown } from "../lib/clock.js";
import { Skeleton, ErrorBox, Notice, Stamp } from "../components/ui.jsx";
import { IconArrowLeft } from "../components/icons.jsx";
import { formatCents } from "../lib/money.js";
import { dateParts } from "../lib/dates.js";

/** The ticket's tear line: horizontal on phones, vertical beside the stub on wider screens. */
function TicketDivider() {
  return (
    <div
      className="relative border-t-2 border-dashed border-ink/35 md:border-t-0 md:border-l-2"
      aria-hidden="true"
    >
      <span className="notch -top-[11px] -left-[13px] [clip-path:inset(0_0_0_50%)] md:-top-[13px] md:-left-[11px] md:[clip-path:inset(50%_0_0_0)]" />
      <span className="notch -top-[11px] -right-[13px] [clip-path:inset(0_50%_0_0)] md:top-auto md:right-auto md:-bottom-[13px] md:-left-[11px] md:[clip-path:inset(0_0_50%_0)]" />
    </div>
  );
}

const COPY = {
  PENDING: ["Seats on hold", "They are yours for a few minutes. Nobody else can take them."],
  EXPIRED: ["Hold expired", "Time ran out, so the seats went back on sale."],
  CANCELLED: ["Seats released", "You gave these seats back. Thanks for keeping it fair."],
};

export function OrderPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { data, isPending, error } = useOrder(id);
  const order = data?.order;
  const release = useReleaseHold(id, order?.eventId);
  const eventQ = useEvent(order?.eventId);
  // Seat labels come from the event's snapshot (usually cached from the seat map already).
  const seatsQ = useSeats(order?.eventId);
  // The server's "your hold expired" push flips the page at once (polling stays as the fallback).
  useHoldExpired(id, order?.status === "PENDING");

  const msLeft = useCountdown(
    order?.status === "PENDING" ? order.holdExpiresAt : null,
    data?.clockOffsetMs ?? 0,
    () => order && qc.invalidateQueries({ queryKey: keys.seats(order.eventId) }),
  );

  if (error) return <ErrorBox error={error} />;
  if (isPending) {
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-16 w-2/3" />
        <Skeleton className="h-80" />
      </div>
    );
  }

  // The server flips PENDING -> EXPIRED a few seconds after the deadline; do not show a frozen 0:00.
  const status = order.status === "PENDING" && msLeft === 0 ? "EXPIRED" : order.status;
  const [title, body] = COPY[status] ?? [`Order ${status.toLowerCase()}`, ""];
  const ev = eventQ.data?.event;
  const d = ev ? dateParts(ev.startsAt) : null;
  const sections = new Map((eventQ.data?.sections ?? []).map((s) => [s._id, s]));
  const seats = new Map((seatsQ.data?.seats ?? []).map((s) => [s.seatId, s]));
  const holdMs = Math.max(1, Date.parse(order.holdExpiresAt) - Date.parse(order.createdAt));
  const fraction = Math.min(1, Math.max(0, msLeft / holdMs));
  const urgent = status === "PENDING" && msLeft < 60_000;

  return (
    <div className="mx-auto max-w-4xl">
      <Link
        to={`/events/${order.eventId}`}
        className="label-caps inline-flex items-center gap-1.5 hover:text-ink"
      >
        <IconArrowLeft size={14} /> Back to the seat map
      </Link>
      <h1 className="headline mt-3 text-5xl sm:text-7xl">{title}</h1>
      <p className="mt-2 text-lg text-ink-soft">{body}</p>

      <article className="card relative mt-8 grid shadow-print-lg md:grid-cols-[minmax(0,1fr)_auto_290px]">
        <section className="p-5 sm:p-7">
          <p className="label-caps">Hold #{order._id.slice(-6).toUpperCase()}</p>
          <h2 className="mt-2 text-2xl leading-tight font-bold">{ev?.title ?? "Your show"}</h2>
          {ev && (
            <p className="mt-1 font-mono text-sm text-ink-soft">
              {ev.venue} · {d.weekday} {d.day} {d.month} · {d.time}
            </p>
          )}
          <ul className="mt-5 divide-y-2 divide-dashed divide-ink/15">
            {order.items.map((it) => {
              const seat = seats.get(it.seatId);
              const section = seat && sections.get(seat.sectionId);
              return (
                <li key={it.seatId} className="flex items-center gap-3 py-2.5">
                  <span
                    className="h-4 w-4 shrink-0 rounded-full border-2 border-ink"
                    style={{ background: section?.color ?? "transparent" }}
                  />
                  <span className="min-w-0 flex-1 font-semibold">
                    {seat ? `Row ${seat.rowLabel} · Seat ${seat.seatNumber}` : "Seat"}
                    {section && <span className="label-caps ml-2">{section.name}</span>}
                  </span>
                  <span className="font-mono font-semibold">{formatCents(it.priceCents)}</span>
                </li>
              );
            })}
          </ul>
          <div className="mt-3 flex items-baseline justify-between border-t-2 border-ink pt-3">
            <span className="text-lg font-bold">Total</span>
            <span className="font-mono text-2xl font-bold">{formatCents(order.totalCents)}</span>
          </div>
        </section>

        <TicketDivider />

        <section className="flex flex-col gap-5 rounded-b-[14px] bg-paper/60 p-5 sm:p-7 md:rounded-r-[14px] md:rounded-bl-none">
          {status === "PENDING" ? (
            <>
              <div>
                <p className="label-caps">Time left</p>
                <p
                  role="timer"
                  aria-label="Time left to complete your purchase"
                  className={`font-mono text-6xl font-bold tabular-nums ${urgent ? "animate-urgent text-tomato" : ""}`}
                >
                  {formatCountdown(msLeft)}
                </p>
                <div className="mt-3 h-4 overflow-hidden rounded-full border-2 border-ink bg-paper-light">
                  <div
                    className={`h-full ${urgent ? "bg-tomato" : "bg-sage"}`}
                    style={{ width: `${fraction * 100}%`, transition: "width 250ms linear" }}
                  />
                </div>
                <p className="mt-2 text-xs text-ink-muted">
                  When the timer runs out, the seats go back on sale automatically.
                </p>
              </div>
              <Notice tone="info" title="Payment is next">
                Checkout arrives in a later phase. For now you can keep or release your seats.
              </Notice>
              {release.error && <ErrorBox error={release.error} />}
              <button
                className="btn btn-secondary mt-auto"
                disabled={release.isPending}
                onClick={() => release.mutate()}
              >
                {release.isPending ? "Releasing…" : "Release seats"}
              </button>
            </>
          ) : (
            <>
              <div>
                <p className="label-caps">What now?</p>
                <p className="mt-2 text-ink-soft">
                  {status === "CANCELLED"
                    ? "These seats are back on sale. Want different ones?"
                    : "These seats went back on sale. Some may still be free."}
                </p>
              </div>
              <Stamp className="my-2 self-center">
                {status === "CANCELLED" ? "RELEASED" : status}
              </Stamp>
              <Link to={`/events/${order.eventId}`} className="btn btn-primary mt-auto">
                Pick seats again
              </Link>
            </>
          )}
        </section>
      </article>
    </div>
  );
}
