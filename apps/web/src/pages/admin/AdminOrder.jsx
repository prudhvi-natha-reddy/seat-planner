import { Link, useParams } from "react-router-dom";
import { useAdminOrder, useOrderAction } from "../../api/admin.js";
import { ReasonAction } from "../../components/ReasonAction.jsx";
import { ErrorBox, Notice, Skeleton } from "../../components/ui.jsx";
import { formatCents } from "../../lib/money.js";
import { seatLabel } from "../../lib/tickets.js";
import { ACTION_LABELS, REFUND_STATE_LABELS, describeAudit } from "../../lib/admin.js";

const when = (d) =>
  d
    ? new Date(d).toLocaleString("en-IN", {
        timeZone: "Asia/Kolkata",
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "-";

function Section({ title, children }) {
  return (
    <section className="card p-4">
      <h2 className="text-lg font-bold">{title}</h2>
      <div className="mt-2 text-sm">{children}</div>
    </section>
  );
}

const Row = ({ label, children }) => (
  <div className="flex flex-wrap justify-between gap-2 border-t border-ink/10 py-1 first:border-t-0">
    <span className="text-ink-muted">{label}</span>
    <span className="font-mono break-all">{children}</span>
  </div>
);

/** Everything support needs about one order, and the actions that apply to its state. */
export function AdminOrder() {
  const { id } = useParams();
  const { data, isPending, error } = useAdminOrder(id);
  const act = useOrderAction(id);
  if (isPending) return <Skeleton className="h-96" />;
  if (error) return <ErrorBox error={error} />;
  const { order, buyer, event, tickets, webhooks, jobs, audit } = data;
  const holding = order.status === "PENDING" || order.status === "PAYMENT_IN_PROGRESS";
  const scanned = tickets.some((t) => t.status === "USED");
  const extraPayments = order.extraPayments ?? [];

  return (
    <div className="space-y-5">
      <Link to="/admin?tab=orders" className="text-sm font-bold underline">
        ← Orders
      </Link>
      <div>
        <p className="label-caps">Order #{order._id.slice(-6).toUpperCase()}</p>
        <h1 className="headline mt-1 text-5xl">{event?.title ?? "Event"}</h1>
        <p className="mt-1 text-ink-soft">
          {buyer ? `${buyer.name} · ${buyer.email}` : "Deleted account"} ·{" "}
          {formatCents(order.totalCents)} · <b>{order.status}</b>
          {order.refund && <> · {REFUND_STATE_LABELS[order.refund.status]}</>}
        </p>
      </div>

      <div className="flex flex-wrap gap-3">
        {holding && (
          <ReasonAction
            label="Release the hold"
            warning="The seats go back on sale at once. If the buyer pays afterwards, the late-payment rules apply."
            onSubmit={(reason) => act.mutateAsync({ action: "release", reason })}
          />
        )}
        {order.status === "PAID" &&
          (scanned ? (
            <Notice tone="warning">
              A ticket was already scanned at the gate, so this order cannot be refunded here.
            </Notice>
          ) : (
            <ReasonAction
              label="Refund the whole order"
              warning={`All ${tickets.length} tickets are cancelled, the seats go back on sale, and ${formatCents(order.payment.amountCents)} is refunded through Razorpay. This cannot be undone.`}
              onSubmit={(reason) => act.mutateAsync({ action: "refund", reason })}
            />
          ))}
        {order.refund?.status === "FAILED" && (
          <ReasonAction
            label="Retry the refund"
            tone="primary"
            warning="Razorpay is asked again. If it already made this refund, that one is reused: never two."
            onSubmit={(reason) => act.mutateAsync({ action: "refund/retry", reason })}
          />
        )}
        {extraPayments
          .filter((p) => p.refund.status === "FAILED")
          .map((p) => (
            <ReasonAction
              key={p.providerPaymentId}
              label={`Retry the refund of ${p.providerPaymentId}`}
              tone="primary"
              warning={`The extra payment of ${formatCents(p.amountCents)} is refunded through Razorpay. If Razorpay already made this refund, that one is reused: never two.`}
              onSubmit={(reason) =>
                act.mutateAsync({
                  action: "refund/retry",
                  reason,
                  paymentId: p.providerPaymentId,
                })
              }
            />
          ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Order">
          <Row label="Created">{when(order.createdAt)}</Row>
          <Row label="Hold until">{when(order.holdExpiresAt)}</Row>
          <Row label="Razorpay order">{order.providerOrderId ?? "-"}</Row>
          <Row label="Payment">
            {order.payment
              ? `${order.payment.providerPaymentId} · ${formatCents(order.payment.amountCents)} · ${order.payment.method ?? ""}`
              : "-"}
          </Row>
          {order.refund && (
            <>
              <Row label="Refund">
                {order.refund.reason} · {REFUND_STATE_LABELS[order.refund.status]}
              </Row>
              <Row label="Razorpay refund">{order.refund.providerRefundId ?? "-"}</Row>
            </>
          )}
        </Section>

        {extraPayments.length > 0 && (
          <Section title={`Extra payments (${extraPayments.length})`}>
            <p className="text-ink-muted">
              The buyer paid more than once. The order kept {extraPayments[0].settledPaymentId};
              each extra payment is refunded in full.
            </p>
            {extraPayments.map((p) => (
              <div key={p.providerPaymentId} className="border-t border-ink/10 pt-1">
                <Row label="Payment">
                  {p.providerPaymentId} · {formatCents(p.amountCents)} · {p.method ?? ""}
                </Row>
                <Row label="Recorded">{when(p.detectedAt)}</Row>
                <Row label="Refund">
                  {p.refund.reason} · {REFUND_STATE_LABELS[p.refund.status]}
                </Row>
                <Row label="Razorpay refund">{p.refund.providerRefundId ?? "-"}</Row>
                {p.refund.processedAt && <Row label="Refunded">{when(p.refund.processedAt)}</Row>}
              </div>
            ))}
          </Section>
        )}

        <Section title={`Tickets (${tickets.length})`}>
          {tickets.length === 0 && <p className="text-ink-muted">No tickets were issued.</p>}
          {tickets.map((t) => (
            <Row key={t._id} label={`${t.section?.name ?? ""} ${seatLabel(t)}`}>
              {t.status}
              {t.usedAt ? ` · ${when(t.usedAt)}` : ""}
            </Row>
          ))}
        </Section>

        <Section title="Webhooks received">
          {webhooks.length === 0 && (
            <p className="text-ink-muted">
              None (confirmed by the callback or reconcile, or not paid).
            </p>
          )}
          {webhooks.map((w) => (
            <Row key={w._id} label={`${w.event} · ${when(w.processedAt)}`}>
              {w.outcome}
            </Row>
          ))}
        </Section>

        <Section title="Background jobs">
          {jobs.length === 0 && <p className="text-ink-muted">None.</p>}
          {jobs.map((j) => (
            <Row
              key={j._id}
              label={`${j.type}${j.kind ? ` (${j.kind})` : ""}${j.paymentId ? ` · ${j.paymentId}` : ""}`}
            >
              {j.status} · {j.attempts} attempt{j.attempts === 1 ? "" : "s"}
              {j.lastError ? ` · ${j.lastError}` : ""}
            </Row>
          ))}
        </Section>
      </div>

      <Section title="Audit trail">
        {audit.length === 0 && <p className="text-ink-muted">No admin has acted on this order.</p>}
        {audit.map((a) => (
          <div key={a._id} className="border-t border-ink/10 py-2 first:border-t-0">
            <p>
              <b>{ACTION_LABELS[a.action]}</b> · {when(a.at)} · {a.actor?.name ?? "Deleted account"}
            </p>
            <p className="text-ink-soft">
              {describeAudit(a)} · “{a.reason}”
            </p>
          </div>
        ))}
      </Section>
    </div>
  );
}
