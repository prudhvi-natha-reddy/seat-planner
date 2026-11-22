import crypto from "node:crypto";
import { createRazorpay } from "../src/modules/payments/razorpay.js";

/** Test credentials (same values as TEST_ENV in helpers.js). Never real keys. */
export const RZP = {
  keyId: "rzp_test_mockKey000000",
  keySecret: "mock-key-secret-for-tests",
  webhookSecret: "mock-webhook-secret-for-tests",
};

const hmacHex = (secret, message) =>
  crypto.createHmac("sha256", secret).update(message).digest("hex");
const rid = (prefix) => `${prefix}_${crypto.randomBytes(7).toString("hex")}`;
const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * Razorpay's REST API mocked in memory: only the endpoints the app calls, answering with the response
 * shapes from Razorpay's API reference. It is passed to the REAL client as its `fetch`, so request
 * building, auth, error parsing and signature checks are all exercised. Test-only: the app itself has
 * no fake provider.
 */
export function createRazorpayMock({ refundStatus: initialRefundStatus = "processed" } = {}) {
  let refundStatus = initialRefundStatus;
  const orders = new Map();
  const payments = new Map();
  const refunds = new Map(); // paymentId -> refund[]
  const calls = [];
  const failures = [];
  const expectedAuth = `Basic ${Buffer.from(`${RZP.keyId}:${RZP.keySecret}`).toString("base64")}`;

  const json = (status, body) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  const error = (status, code, description) =>
    json(status, { error: { code, description, source: "NA", step: "NA", reason: "NA" } });

  async function fetch(url, init) {
    const path = new URL(url).pathname.replace(/^\/v1/, "");
    const method = init.method;
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (init.headers.Authorization !== expectedAuth) {
      return error(401, "BAD_REQUEST_ERROR", "Authentication failed");
    }
    const failure = failures.find((f) => f.method === method && f.path.test(path) && f.times > 0);
    if (failure) {
      failure.times -= 1;
      if (failure.network) throw new TypeError("fetch failed");
      return error(
        failure.status,
        "SERVER_ERROR",
        "We are facing some trouble completing your request",
      );
    }

    let m;
    if (method === "POST" && path === "/orders") {
      const order = {
        id: rid("order"),
        entity: "order",
        amount: body.amount,
        amount_paid: 0,
        amount_due: body.amount,
        currency: body.currency,
        receipt: body.receipt,
        offer_id: null,
        status: "created",
        attempts: 0,
        notes: body.notes ?? {},
        created_at: nowSec(),
      };
      orders.set(order.id, order);
      return json(200, order);
    }
    if (method === "GET" && (m = path.match(/^\/orders\/([^/]+)\/payments$/))) {
      const orderId = decodeURIComponent(m[1]);
      if (!orders.has(orderId))
        return error(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
      const items = [...payments.values()].filter((p) => p.order_id === orderId);
      return json(200, { entity: "collection", count: items.length, items });
    }
    if (method === "GET" && (m = path.match(/^\/payments\/([^/]+)$/))) {
      const payment = payments.get(decodeURIComponent(m[1]));
      return payment
        ? json(200, payment)
        : error(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
    }
    if (method === "POST" && (m = path.match(/^\/payments\/([^/]+)\/capture$/))) {
      const payment = payments.get(decodeURIComponent(m[1]));
      if (!payment) return error(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
      if (payment.status !== "authorized") {
        return error(400, "BAD_REQUEST_ERROR", "This payment has already been captured");
      }
      Object.assign(payment, { status: "captured", captured: true });
      markOrderPaid(payment);
      return json(200, payment);
    }
    if (method === "POST" && (m = path.match(/^\/payments\/([^/]+)\/refund$/))) {
      const payment = payments.get(decodeURIComponent(m[1]));
      if (!payment || payment.status !== "captured") {
        return error(400, "BAD_REQUEST_ERROR", "Payment is not captured");
      }
      const list = refunds.get(payment.id) ?? [];
      // As at Razorpay: a failed refund returned nothing, so it does not count against the payment.
      const refunded = list.filter((r) => r.status !== "failed").reduce((n, r) => n + r.amount, 0);
      if (refunded + body.amount > payment.amount) {
        return error(
          400,
          "BAD_REQUEST_ERROR",
          "The total refund amount is greater than the refund payment amount",
        );
      }
      const refund = {
        id: rid("rfnd"),
        entity: "refund",
        amount: body.amount,
        currency: "INR",
        payment_id: payment.id,
        notes: body.notes ?? {},
        receipt: body.receipt ?? null,
        status: refundStatus,
        speed_requested: body.speed,
        created_at: nowSec(),
      };
      refunds.set(payment.id, [...list, refund]);
      payment.amount_refunded = refunded + body.amount;
      return json(200, refund);
    }
    if (method === "GET" && (m = path.match(/^\/payments\/([^/]+)\/refunds$/))) {
      const items = refunds.get(decodeURIComponent(m[1])) ?? [];
      return json(200, { entity: "collection", count: items.length, items });
    }
    return error(400, "BAD_REQUEST_ERROR", "The requested URL was not found on the server.");
  }

  function markOrderPaid(payment) {
    const order = orders.get(payment.order_id);
    Object.assign(order, { status: "paid", amount_paid: order.amount, amount_due: 0 });
  }

  /** The buyer completes Razorpay's checkout: a payment against the Razorpay order. */
  function pay(orderId, { status = "captured", amount } = {}) {
    const order = orders.get(orderId);
    if (!order) throw new Error(`mock: no Razorpay order ${orderId}`);
    const payment = {
      id: rid("pay"),
      entity: "payment",
      amount: amount ?? order.amount,
      currency: "INR",
      status,
      order_id: orderId,
      method: "upi",
      captured: status === "captured",
      amount_refunded: 0,
      refund_status: null,
      // Personal data Razorpay includes in payloads (we must not store it):
      email: "buyer@example.com",
      contact: "+919000090000",
      vpa: "success@razorpay",
      created_at: nowSec(),
    };
    payments.set(payment.id, payment);
    if (status === "captured") markOrderPaid(payment);
    return payment;
  }

  /** What Checkout's success handler receives: ids plus Razorpay's HMAC of "order_id|payment_id". */
  const checkoutResponse = (payment, secret = RZP.keySecret) => ({
    razorpay_order_id: payment.order_id,
    razorpay_payment_id: payment.id,
    razorpay_signature: hmacHex(secret, `${payment.order_id}|${payment.id}`),
  });

  /** A webhook delivery exactly as Razorpay POSTs it: raw JSON body + signature + event id. */
  function webhook(event, { payment, refund, eventId = rid("evt"), secret = RZP.webhookSecret }) {
    const payload = {};
    if (payment) payload.payment = { entity: payment };
    if (refund) payload.refund = { entity: refund };
    if (event === "order.paid") payload.order = { entity: orders.get(payment.order_id) };
    const body = JSON.stringify({
      entity: "event",
      account_id: "acc_mockAccount01",
      event,
      contains: Object.keys(payload),
      payload,
      created_at: nowSec(),
    });
    return {
      eventId,
      body,
      headers: {
        "Content-Type": "application/json",
        "X-Razorpay-Signature": hmacHex(secret, body),
        "X-Razorpay-Event-Id": eventId,
      },
    };
  }

  return {
    client: createRazorpay({ ...RZP, fetch }),
    fetch,
    calls,
    orders,
    payments,
    refunds,
    pay,
    checkoutResponse,
    webhook,
    /** Make the next `times` matching calls fail with `status` (or a network error). */
    failNext: (method, path, { status = 500, times = 1, network = false } = {}) =>
      failures.push({ method, path, status, times, network }),
    reset: () => {
      calls.length = 0;
      failures.length = 0;
      refundStatus = initialRefundStatus;
    },
    /** What new refunds report: "processed" (instant) or "pending" (Razorpay still working on it). */
    setRefundStatus: (status) => {
      refundStatus = status;
    },
  };
}
