import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { createRazorpay, RazorpayError } from "../src/modules/payments/razorpay.js";
import { RZP } from "./razorpayMock.js";

/** A fetch that records the request and answers with `status` + `body`. */
function recordingFetch(status, body) {
  const seen = [];
  const fetch = async (url, init) => {
    seen.push({ url, ...init, json: init.body ? JSON.parse(init.body) : undefined });
    return new Response(JSON.stringify(body), { status });
  };
  return { fetch, seen };
}
const client = (fetch) => createRazorpay({ ...RZP, fetch });
const hmac = (secret, msg) => crypto.createHmac("sha256", secret).update(msg).digest("hex");

describe("Razorpay client (HTTP)", () => {
  it("creates an order: POST /v1/orders, Basic auth, integer paise, INR", async () => {
    const { fetch, seen } = recordingFetch(200, {
      id: "order_abc",
      amount: 300000,
      currency: "INR",
    });
    const order = await client(fetch).createOrder({
      amountCents: 300000,
      receipt: "665f1c2e9b1e8a0012345678",
      notes: { orderId: "665f1c2e9b1e8a0012345678" },
    });
    expect(order.id).toBe("order_abc");
    const [req] = seen;
    expect(req.url).toBe("https://api.razorpay.com/v1/orders");
    expect(req.method).toBe("POST");
    const basic = Buffer.from(`${RZP.keyId}:${RZP.keySecret}`).toString("base64");
    expect(req.headers.Authorization).toBe(`Basic ${basic}`);
    expect(req.json).toEqual({
      amount: 300000,
      currency: "INR",
      receipt: "665f1c2e9b1e8a0012345678",
      notes: { orderId: "665f1c2e9b1e8a0012345678" },
    });
  });

  it("turns Razorpay's error body into a RazorpayError with its code and description", async () => {
    const { fetch } = recordingFetch(400, {
      error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" },
    });
    await expect(client(fetch).fetchPayment("pay_x")).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST_ERROR",
      description: "The id provided does not exist",
    });
  });

  it("reports network failures and timeouts as NETWORK_ERROR", async () => {
    const down = client(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(down.fetchPayment("pay_x")).rejects.toMatchObject({ code: "NETWORK_ERROR" });

    const slow = createRazorpay({
      ...RZP,
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) =>
          init.signal.addEventListener("abort", () => reject(init.signal.reason)),
        ),
    });
    const err = await slow.fetchPayment("pay_x").catch((e) => e);
    expect(err).toBeInstanceOf(RazorpayError);
    expect(err.code).toBe("NETWORK_ERROR");
  });

  it("escapes ids in URLs", async () => {
    const { fetch, seen } = recordingFetch(200, {});
    await client(fetch).fetchPayment("pay_1/../orders");
    expect(seen[0].url).toBe("https://api.razorpay.com/v1/payments/pay_1%2F..%2Forders");
  });
});

describe("Razorpay signatures", () => {
  const rz = client(async () => new Response("{}"));

  it("accepts the Checkout signature: HMAC-SHA256(order_id|payment_id, key secret)", () => {
    const signature = hmac(RZP.keySecret, "order_A|pay_B");
    expect(rz.verifyPaymentSignature({ orderId: "order_A", paymentId: "pay_B", signature })).toBe(
      true,
    );
  });

  it("rejects a signature for other ids, another secret, or garbage", () => {
    const good = hmac(RZP.keySecret, "order_A|pay_B");
    const check = (orderId, paymentId, signature) =>
      rz.verifyPaymentSignature({ orderId, paymentId, signature });
    expect(check("order_A", "pay_C", good)).toBe(false); // swapped payment id
    expect(check("order_A", "pay_B", hmac("other-secret", "order_A|pay_B"))).toBe(false);
    expect(check("order_A", "pay_B", good.slice(0, 63))).toBe(false); // wrong length
    expect(check("order_A", "pay_B", "z".repeat(64))).toBe(false); // not hex
    expect(check("order_A", "pay_B", undefined)).toBe(false);
  });

  it("verifies webhooks over the exact raw body", () => {
    const body = Buffer.from('{"event":"payment.captured","payload":{}}');
    const signature = hmac(RZP.webhookSecret, body);
    expect(rz.verifyWebhookSignature(body, signature)).toBe(true);
    // Same JSON, different bytes (whitespace): a re-serialised body would not verify.
    const reformatted = Buffer.from('{"event": "payment.captured", "payload": {}}');
    expect(rz.verifyWebhookSignature(reformatted, signature)).toBe(false);
    expect(rz.verifyWebhookSignature(body, hmac(RZP.keySecret, body))).toBe(false); // key secret
  });
});
