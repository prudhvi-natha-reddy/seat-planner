import { Link, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useOrder, useSeats, useReleaseHold, keys } from "../api/hooks.js";
import { useCountdown } from "../components/useCountdown.js";
import { formatCountdown } from "../lib/clock.js";
import { Skeleton, ErrorBox } from "../components/ui.jsx";
import { formatCents } from "../lib/money.js";

const Card = ({ children }) => (
  <div className="mx-auto max-w-md space-y-4 rounded-lg border border-gray-200 bg-white p-6">
    {children}
  </div>
);

export function OrderPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const { data, isPending, error } = useOrder(id);
  const order = data?.order;
  const release = useReleaseHold(id, order?.eventId);
  // Seat labels come from the event's snapshot (usually already cached from the event page).
  const seatsQ = useSeats(order?.eventId);

  const msLeft = useCountdown(
    order?.status === "PENDING" ? order.holdExpiresAt : null,
    data?.clockOffsetMs ?? 0,
    () => order && qc.invalidateQueries({ queryKey: keys.seats(order.eventId) }),
  );

  if (error) return <ErrorBox error={error} />;
  if (isPending) return <Skeleton className="mx-auto h-48 max-w-md" />;

  // The server flips PENDING -> EXPIRED a few seconds after the deadline; the buyer should not see
  // a frozen 0:00 in the meantime.
  const status = order.status === "PENDING" && msLeft === 0 ? "EXPIRED" : order.status;
  const labels = new Map(
    (seatsQ.data?.seats ?? []).map((s) => [s.seatId, `Row ${s.rowLabel} seat ${s.seatNumber}`]),
  );
  const backToEvent = (
    <Link to={`/events/${order.eventId}`} className="btn-sm inline-block">
      Back to event
    </Link>
  );

  const items = (
    <ul className="divide-y divide-gray-100 text-sm">
      {order.items.map((it) => (
        <li key={it.seatId} className="flex justify-between py-1">
          <span>{labels.get(it.seatId) ?? "Seat"}</span>
          <span>{formatCents(it.priceCents)}</span>
        </li>
      ))}
      <li className="flex justify-between py-2 font-semibold">
        <span>Total</span>
        <span>{formatCents(order.totalCents)}</span>
      </li>
    </ul>
  );

  if (status === "PENDING") {
    const urgent = msLeft < 60_000;
    return (
      <Card>
        <h1 className="text-xl font-semibold">Your seats are on hold</h1>
        <div
          role="timer"
          aria-label="Time left to complete your purchase"
          className={`text-center text-4xl font-bold tabular-nums ${urgent ? "text-red-600" : "text-gray-900"}`}
        >
          {formatCountdown(msLeft)}
        </div>
        <p className="text-center text-sm text-gray-500">
          Seats are released automatically when the timer runs out.
        </p>
        {items}
        <p className="rounded bg-blue-50 p-3 text-sm text-blue-800">
          Payment is not wired up yet (coming in a later phase).
        </p>
        {release.error && <ErrorBox error={release.error} />}
        <div className="flex items-center justify-between">
          {backToEvent}
          <button className="btn-sm" disabled={release.isPending} onClick={() => release.mutate()}>
            {release.isPending ? "Releasing…" : "Release seats"}
          </button>
        </div>
      </Card>
    );
  }

  const messages = {
    EXPIRED: ["Your hold expired", "The seats went back on sale. You can pick seats again."],
    CANCELLED: ["Seats released", "You gave these seats back. You can pick seats again."],
  };
  const [title, body] = messages[status] ?? [`Order ${status}`, ""];
  return (
    <Card>
      <h1 className="text-xl font-semibold">{title}</h1>
      {body && <p className="text-sm text-gray-600">{body}</p>}
      {items}
      {backToEvent}
    </Card>
  );
}
