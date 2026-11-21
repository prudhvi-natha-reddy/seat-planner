// Usage: pnpm razorpay:check   (from the repo root, with your Razorpay TEST keys in .env)
// Talks to the real Razorpay test-mode API with the keys from .env, through the same client the app
// uses: creates a ₹1 order (no payment, no money moves) and checks that Razorpay's error format is
// parsed. Use it to confirm the keys work before trying a purchase. Refuses live keys.
import { loadEnvOrExit } from "../lib/env.js";
import { razorpayFromEnv, RazorpayError } from "../modules/payments/razorpay.js";

const env = loadEnvOrExit({
  // Not used by this check; real values from .env win if present.
  MONGO_URI: "mongodb://unused",
  JWT_ACCESS_SECRET: "unused-by-razorpay-check-unused-by-razorpay-check",
  TICKET_QR_SECRET: "unused-by-razorpay-check-unused-by-razorpay-check",
  ...process.env,
});
if (!env.RAZORPAY_KEY_ID.startsWith("rzp_test_")) {
  console.error("razorpay:check only runs with test keys (rzp_test_...).");
  process.exit(1);
}

const razorpay = razorpayFromEnv(env);
try {
  const order = await razorpay.createOrder({
    amountCents: 100,
    receipt: `check_${Date.now()}`,
    notes: { purpose: "razorpay:check" },
  });
  console.log(`ok   Orders API: created ${order.id} (${order.amount} paise ${order.currency})`);
  const { count } = await razorpay.fetchOrderPayments(order.id);
  console.log(`ok   Order payments API: ${count} payment(s) on it, as expected for a new order`);

  try {
    await razorpay.fetchPayment("pay_doesnotexist000");
    console.error("FAIL expected an error for a payment that does not exist");
    process.exit(1);
  } catch (err) {
    if (!(err instanceof RazorpayError) || err.status !== 400) throw err;
    console.log(`ok   error format: ${err.code} "${err.description}"`);
  }
  console.log("\nYour Razorpay test keys work.");
} catch (err) {
  if (!(err instanceof RazorpayError)) throw err;
  console.error(`FAIL ${err.message}`);
  if (err.status === 401) console.error("The key id or key secret is wrong (or was regenerated).");
  process.exit(1);
}
