import QRCode from "qrcode";
import { logger } from "../../lib/logger.js";
import { User } from "../auth/user.model.js";
import { Event } from "../events/event.model.js";
import { Order } from "../orders/order.model.js";
import { Ticket } from "../tickets/ticket.model.js";
import { describeTickets, qrPayloadFor } from "../tickets/tickets.service.js";
import { ticketsEmail, refundEmail } from "../tickets/emails.js";
import { PermanentJobError } from "./outbox.js";

/** Updates one extra payment's refund on its order (MS-7), only from the given states. */
const updateExtraRefund = (orderId, paymentId, fromStates, set) =>
  Order.updateOne(
    { _id: orderId, "extraPayments.providerPaymentId": paymentId },
    {
      $set: Object.fromEntries(
        Object.entries(set).map(([k, v]) => [`extraPayments.$[p].refund.${k}`, v]),
      ),
    },
    {
      arrayFilters: [
        {
          "p.providerPaymentId": paymentId,
          ...(fromStates ? { "p.refund.status": { $in: fromStates } } : {}),
        },
      ],
    },
  );

/**
 * What each outbox job type does.
 * @param {{ razorpay: ReturnType<import("../payments/razorpay.js").createRazorpay>,
 *           mailer: import("../../lib/mailer.js").Mailer, env: object,
 *           payments: ReturnType<import("../payments/payments.service.js").createPaymentsService> }} deps
 */
export function createOutboxHandlers({ razorpay, mailer, env, payments }) {
  /**
   * Refund a captured payment in full. Safe to repeat: before creating a refund we ask Razorpay for
   * the payment's refunds and reuse one this job already made (a crash after Razorpay accepted the
   * refund, but before the job was marked DONE, must not refund twice).
   */
  async function refund({ orderId, paymentId, amountCents, reason }, job) {
    const jobId = String(job._id);
    const { items = [] } = await razorpay.listRefunds(paymentId);
    const live = items.filter((r) => r.status !== "failed");
    const refundedAlready = live.reduce((sum, r) => sum + r.amount, 0);
    const created =
      live.find((r) => r.notes?.outboxJobId === jobId) ??
      // Someone refunded it by hand in the dashboard: nothing left to refund.
      (refundedAlready >= amountCents ? live[0] : null) ??
      (await razorpay.createRefund(paymentId, {
        amountCents,
        receipt: `rf_${jobId}`,
        notes: { orderId: String(orderId ?? ""), reason, outboxJobId: jobId },
      }));

    if (!orderId) return;
    if (reason === "DUPLICATE_PAYMENT") {
      // An extra payment's refund: its entry in the order's extraPayments, same forward-only states.
      await updateExtraRefund(orderId, paymentId, null, { providerRefundId: created.id });
      if (created.status === "processed") {
        await updateExtraRefund(orderId, paymentId, ["PENDING", "PROCESSING"], {
          status: "SUCCEEDED",
          processedAt: new Date(),
        });
      } else if (created.status !== "failed") {
        await updateExtraRefund(orderId, paymentId, ["PENDING"], { status: "PROCESSING" });
      }
      return;
    }
    const mine = { _id: orderId, "refund.providerPaymentId": paymentId };
    await Order.updateOne(mine, { $set: { "refund.providerRefundId": created.id } });
    // Only ever moves forward: a refund webhook may already have got here first.
    if (created.status === "processed") {
      await Order.updateOne(
        { ...mine, "refund.status": { $in: ["PENDING", "PROCESSING"] } },
        { $set: { "refund.status": "SUCCEEDED", "refund.processedAt": new Date() } },
      );
    } else if (created.status !== "failed") {
      // Accepted, still in progress at Razorpay; refund.processed / refund.failed will follow.
      await Order.updateOne(
        { ...mine, "refund.status": "PENDING" },
        { $set: { "refund.status": "PROCESSING" } },
      );
    }
  }

  /** Builds the email from the database at send time (the job holds ids, not personal data). */
  async function email({ kind, orderId }) {
    const order = await Order.findById(orderId).lean();
    if (!order) throw new PermanentJobError(`order ${orderId} not found`);
    const [user, event] = await Promise.all([
      User.findById(order.userId, { name: 1, email: 1 }).lean(),
      Event.findById(order.eventId, { title: 1, venue: 1, startsAt: 1 }).lean(),
    ]);
    if (!user || !event) throw new PermanentJobError(`user or event of order ${orderId} not found`);

    let mail;
    if (kind === "tickets") {
      const tickets = await describeTickets(
        await Ticket.find({ orderId, isLive: true }).sort({ _id: 1 }).lean(),
      );
      const qrPngs = new Map(
        await Promise.all(
          tickets.map(async (t) => [
            t._id,
            await QRCode.toBuffer(qrPayloadFor(t._id, env), { margin: 1, width: 280 }),
          ]),
        ),
      );
      mail = ticketsEmail({ user, event, tickets, qrPngs, webUrl: env.WEB_URL });
    } else if (kind === "refund") {
      mail = refundEmail({ user, event, order, webUrl: env.WEB_URL });
    } else {
      throw new PermanentJobError(`unknown email kind "${kind}"`);
    }
    const { file } = await mailer.send(mail);
    logger.info({ orderId: String(orderId), kind, file }, "email sent");
  }

  /** A refund that kept failing is shown as FAILED on the order, for a human to sort out. */
  async function onFailed(job) {
    if (job.type !== "refund" || !job.payload.orderId) return;
    if (job.payload.reason === "DUPLICATE_PAYMENT") {
      await updateExtraRefund(
        job.payload.orderId,
        job.payload.paymentId,
        ["PENDING", "PROCESSING"],
        {
          status: "FAILED",
        },
      );
      return;
    }
    await Order.updateOne(
      {
        _id: job.payload.orderId,
        "refund.providerPaymentId": job.payload.paymentId,
        "refund.status": { $in: ["PENDING", "PROCESSING"] },
      },
      { $set: { "refund.status": "FAILED" } },
    );
  }

  /** After a payment window: settle any payment we never heard about (payments.reconcile). */
  const reconcile = ({ providerOrderId }) => payments.reconcile(providerOrderId);

  return { handlers: { refund, email, reconcile }, onFailed };
}
