import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { createAuthService } from "./modules/auth/auth.service.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createEventsRouter } from "./modules/events/events.routes.js";
import { createOrdersRouter } from "./modules/orders/orders.routes.js";
import { createHoldsRouter } from "./modules/holds/holds.routes.js";
import { createStaffRouter } from "./modules/staff/staff.routes.js";
import { razorpayFromEnv } from "./modules/payments/razorpay.js";
import { createPaymentsService } from "./modules/payments/payments.service.js";
import { createPaymentsRouter, createWebhookHandler } from "./modules/payments/payments.routes.js";
import { createTicketsRouter } from "./modules/tickets/tickets.routes.js";
import { createScanRouter } from "./modules/scan/scan.routes.js";
import { createApplicationsRouter } from "./modules/applications/applications.routes.js";
import { createAdminRouter } from "./modules/admin/admin.routes.js";
import { createRateLimiter } from "./lib/rateLimiter.js";
import { csrfProtection } from "./middleware/csrf.js";
import { rateLimit } from "./middleware/rateLimit.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";

/**
 * Built from injected dependencies (not imported singletons) so tests can pass an in-memory Mongo,
 * a fake Redis and a Razorpay client whose HTTP calls are mocked, and so server.js is the only file
 * with side effects.
 * @param {{ env: object, redis?: { ping: () => Promise<string> } | null,
 *           razorpay?: ReturnType<typeof razorpayFromEnv>,
 *           payments?: ReturnType<typeof createPaymentsService> }} deps
 */
export function createApp({
  env,
  redis = null,
  razorpay = razorpayFromEnv(env),
  payments = createPaymentsService({ razorpay, env }),
}) {
  const app = express();
  app.disable("x-powered-by");
  // req.ip comes from X-Forwarded-For only when a trusted proxy is configured; otherwise anyone could
  // send a fake X-Forwarded-For and dodge per-IP rate limits.
  app.set("trust proxy", env.TRUST_PROXY);

  // One limiter per dimension; each has its own bounded memory (see lib/rateLimiter.js).
  const minute = 60_000;
  const limiters = {
    authPerIp: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_AUTH_PER_IP }),
    loginPerEmail: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_LOGIN_PER_EMAIL }),
    holdsPerUser: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_HOLDS_PER_USER }),
    holdsPerIp: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_HOLDS_PER_IP }),
    checkoutPerUser: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_CHECKOUT_PER_USER }),
    scansPerStaff: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_SCANS_PER_STAFF }),
    refreshFailuresPerIp: createRateLimiter({
      windowMs: minute,
      max: env.RATE_LIMIT_REFRESH_PER_IP,
    }),
    refreshPerSession: createRateLimiter({
      windowMs: minute,
      max: env.RATE_LIMIT_REFRESH_PER_SESSION,
    }),
    refreshPerAccount: createRateLimiter({
      windowMs: minute,
      max: env.RATE_LIMIT_REFRESH_PER_ACCOUNT,
    }),
    webhookPerIp: createRateLimiter({ windowMs: minute, max: env.RATE_LIMIT_WEBHOOK_PER_IP }),
  };
  // The API only ever returns JSON (and one SVG, the QR code), never a page: a policy that allows
  // nothing means a response opened directly in a browser cannot run or load anything, or be framed.
  // The web app's own policy is in apps/web/securityHeaders.js. The full header list, with each
  // header's purpose and test, is in docs/security-review.md ("Security headers").
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      },
      strictTransportSecurity: false, // sent below, only where it is true
      // Same answer as frame-ancestors 'none', for browsers that only know this header.
      xFrameOptions: { action: "deny" },
    }),
  );
  // HSTS ("only ever use HTTPS for this site") only on HTTPS answers in production. req.secure is
  // true for a direct TLS connection, or behind a trusted proxy (TRUST_PROXY) that says
  // X-Forwarded-Proto: https. Sent over plain HTTP, or from a development machine, it would be
  // either ignored or wrong.
  if (env.NODE_ENV === "production") {
    app.use((req, res, next) => {
      if (req.secure) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
      next();
    });
  }
  // API answers are per user (orders, tickets, sessions): no browser or proxy may store them.
  // A route can still choose its own Cache-Control.
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(cors({ origin: env.CORS_ORIGIN.split(",").map((o) => o.trim()), credentials: true }));
  // Before express.json: the webhook signature covers the raw bytes, so this route must not be parsed.
  // Rate-limited per IP BEFORE reading the body or checking the signature, so a flood costs almost
  // nothing. Generous (RATE_LIMIT_WEBHOOK_PER_IP): a limited delivery gets 429 and Razorpay retries it
  // later; reconcile is the safety net. Signature check and idempotency are unchanged (handleWebhook).
  app.post(
    "/api/v1/webhooks/razorpay",
    rateLimit(limiters.webhookPerIp, (req) => req.ip),
    express.raw({ type: () => true, limit: "256kb" }),
    createWebhookHandler({ payments }),
  );
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Liveness: process is up. Readiness: dependencies reachable (used by load balancer / Compose).
  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/readyz", async (_req, res) => {
    const checks = { mongo: mongoose.connection.readyState === 1 };
    if (redis) {
      checks.redis = false;
      try {
        checks.redis = (await redis.ping()) === "PONG";
      } catch {
        /* stays false */
      }
    }
    const ready = Object.values(checks).every(Boolean);
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable", checks });
  });

  const api = express.Router();
  api.use(csrfProtection(["/auth/login", "/auth/register"]));
  api.use(createAuthRouter({ env, authService: createAuthService(env), limiters }));
  api.use(createEventsRouter({ env }));
  api.use(createHoldsRouter({ env, limiters }));
  api.use(createStaffRouter({ env }));
  api.use(createOrdersRouter({ env }));
  api.use(createPaymentsRouter({ env, payments, limiters }));
  api.use(createTicketsRouter({ env }));
  api.use(createScanRouter({ env, limiters }));
  api.use(createApplicationsRouter({ env }));
  api.use(createAdminRouter({ env }));
  app.use("/api/v1", api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
