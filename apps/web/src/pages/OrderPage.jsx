import { Link, useParams } from "react-router-dom";
import { useOrder } from "../api/hooks.js";
import { Skeleton, ErrorBox } from "../components/ui.jsx";
import { formatCents } from "../lib/money.js";

/** Phase 3: shows the PENDING order. Countdown (Phase 5) and payment (Phase 6) are added later. */
export function OrderPage() {
  const { id } = useParams();
  const { data, isPending, error } = useOrder(id);
  if (error) return <ErrorBox error={error} />;
  if (isPending) return <Skeleton className="h-40 max-w-md" />;
  const { order } = data;
  return (
    <div className="mx-auto max-w-md rounded-lg border border-gray-200 bg-white p-6">
      <h1 className="text-xl font-semibold">Order {order.status}</h1>
      <p className="mt-1 text-sm text-gray-600">
        {order.items.length} seat{order.items.length === 1 ? "" : "s"} · total{" "}
        {formatCents(order.totalCents)}
      </p>
      <p className="mt-1 text-sm text-gray-600">
        Hold expires at {new Date(order.holdExpiresAt).toLocaleTimeString()}
      </p>
      <p className="mt-4 rounded bg-blue-50 p-3 text-sm text-blue-800">
        Payment is not wired up yet (coming in a later phase).
      </p>
      <Link to={`/events/${order.eventId}`} className="btn-sm mt-4 inline-block">
        Back to event
      </Link>
    </div>
  );
}
