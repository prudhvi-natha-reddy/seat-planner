import crypto from "node:crypto";

/** A failed Razorpay API call. `code` is Razorpay's own (e.g. BAD_REQUEST_ERROR) or NETWORK_ERROR. */
export class RazorpayError extends Error {
  constructor(status, code, description) {
    super(`Razorpay ${status} ${code}: ${description}`);
    this.status = status;
    this.code = code;
    this.description = description;
  }
}

export const CURRENCY = "INR";

/** HMAC-SHA256 hex digest, compared in constant time so the comparison leaks nothing. */
function hmacMatches(secret, message, signature) {
  if (typeof signature !== "string" || !/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = crypto.createHmac("sha256", secret).update(message).digest();
  return crypto.timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

/**
 * Razorpay REST client: plain fetch, no SDK (five endpoints do not justify a dependency).
 * Docs: https://razorpay.com/docs/api/  (amounts are integer paise, like our priceCents)
 *
 * `fetch` is injectable so tests replay recorded-shape Razorpay responses through this same code.
 *
 * @param {{ keyId: string, keySecret: string, webhookSecret: string, fetch?: typeof fetch,
 *           baseUrl?: string, timeoutMs?: number }} config
 */
export function createRazorpay({
  keyId,
  keySecret,
  webhookSecret,
  fetch = globalThis.fetch,
  baseUrl = "https://api.razorpay.com/v1",
  timeoutMs = 10_000,
}) {
  const authorization = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;

  async function call(method, path, body) {
    // Our own timer, cleared as soon as the answer (body included) is in. AbortSignal.timeout()
    // would keep a timer alive for the full timeoutMs after every call, answered or not.
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DOMException(`no answer in ${timeoutMs} ms`, "TimeoutError")),
      timeoutMs,
    );
    let res;
    let json;
    try {
      try {
        res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            Authorization: authorization,
            Accept: "application/json",
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
      } catch (err) {
        throw new RazorpayError(0, "NETWORK_ERROR", err.message);
      }
      json = await res.json().catch(() => null);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      throw new RazorpayError(
        res.status,
        json?.error?.code ?? "UNKNOWN",
        json?.error?.description ?? res.statusText,
      );
    }
    return json;
  }

  return {
    keyId,

    /** POST /orders. `receipt` is our order id (Razorpay limit: 40 characters). */
    createOrder: ({ amountCents, receipt, notes }) =>
      call("POST", "/orders", { amount: amountCents, currency: CURRENCY, receipt, notes }),

    fetchPayment: (paymentId) => call("GET", `/payments/${encodeURIComponent(paymentId)}`),

    /** Every payment attempt on one Razorpay order (used to reconcile lost confirmations). */
    fetchOrderPayments: (orderId) => call("GET", `/orders/${encodeURIComponent(orderId)}/payments`),

    /** Only needed when automatic capture is off in the dashboard (it is on by default). */
    capturePayment: (paymentId, amountCents) =>
      call("POST", `/payments/${encodeURIComponent(paymentId)}/capture`, {
        amount: amountCents,
        currency: CURRENCY,
      }),

    createRefund: (paymentId, { amountCents, notes, receipt }) =>
      call("POST", `/payments/${encodeURIComponent(paymentId)}/refund`, {
        amount: amountCents,
        speed: "normal",
        notes,
        receipt,
      }),

    listRefunds: (paymentId) => call("GET", `/payments/${encodeURIComponent(paymentId)}/refunds`),

    /**
     * The Checkout handler's proof of payment: Razorpay signs "<order_id>|<payment_id>" with our key
     * secret. A browser cannot forge it, because it never sees the secret.
     */
    verifyPaymentSignature: ({ orderId, paymentId, signature }) =>
      hmacMatches(keySecret, `${orderId}|${paymentId}`, signature),

    /** Webhooks: Razorpay signs the exact raw request body with the webhook secret. */
    verifyWebhookSignature: (rawBody, signature) => hmacMatches(webhookSecret, rawBody, signature),
  };
}

export const razorpayFromEnv = (env, overrides = {}) =>
  createRazorpay({
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    ...overrides,
  });
