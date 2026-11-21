import { Router } from "express";
import { paymentVerifySchema } from "@ticketing/shared";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validate } from "../../middleware/validate.js";
import { ordersService } from "../orders/orders.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
const now = () => new Date().toISOString();

/** Checkout for the order's owner (buyer). Ownership is checked by getOwnedOrder (404 otherwise). */
export function createPaymentsRouter({ env, payments, limiters }) {
  const router = Router();
  const auth = authenticate(env.JWT_ACCESS_SECRET);
  // Each call costs a Razorpay API round trip, so a user may not hammer them.
  const perUser = rateLimit(limiters.checkoutPerUser, (req) => req.user.id);

  router.post(
    "/orders/:id/checkout",
    auth,
    requireRole("buyer"),
    perUser,
    wrap(async (req, res) => {
      const order = await ordersService.getOwnedOrder(req.params.id, req.user);
      const { order: opened, checkout } = await payments.startCheckout(order);
      res.json({ order: opened, checkout, serverNow: now() });
    }),
  );

  // Razorpay Checkout's success handler posts its signed result here.
  router.post(
    "/orders/:id/payment",
    auth,
    requireRole("buyer"),
    perUser,
    validate(paymentVerifySchema),
    wrap(async (req, res) => {
      const order = await ordersService.getOwnedOrder(req.params.id, req.user);
      const { outcome, order: settled } = await payments.verifyCheckout(order, req.body);
      res.json({ order: settled, outcome, serverNow: now() });
    }),
  );

  return router;
}

/**
 * POST /api/v1/webhooks/razorpay, mounted in app.js BEFORE the JSON parser with express.raw: the
 * signature is over the exact bytes Razorpay sent, and re-serialised JSON would not match. No CSRF or
 * login: Razorpay sends no cookies, and the HMAC signature is the authentication.
 */
export const createWebhookHandler =
  ({ payments }) =>
  (req, res, next) =>
    payments
      .handleWebhook({
        rawBody: req.body,
        signature: req.get("x-razorpay-signature"),
        eventId: req.get("x-razorpay-event-id"),
      })
      .then(({ outcome }) => res.json({ ok: true, outcome }))
      .catch(next);
