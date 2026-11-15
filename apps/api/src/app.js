import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import mongoose from "mongoose";
import { createAuthService } from "./modules/auth/auth.service.js";
import { createAuthRouter } from "./modules/auth/auth.routes.js";
import { createEventsRouter } from "./modules/events/events.routes.js";
import { createOrdersRouter } from "./modules/orders/orders.routes.js";
import { csrfProtection } from "./middleware/csrf.js";
import { errorHandler, notFound } from "./middleware/errorHandler.js";

/**
 * Built from injected dependencies (not imported singletons) so tests can pass an in-memory Mongo
 * and a fake Redis, and so server.js is the only file with side effects.
 * @param {{ env: object, redis: { ping: () => Promise<string> } }} deps
 */
export function createApp({ env, redis }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: env.CORS_ORIGIN.split(","), credentials: true }));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Liveness: process is up. Readiness: dependencies reachable (used by load balancer / Compose).
  app.get("/healthz", (_req, res) => res.json({ status: "ok" }));
  app.get("/readyz", async (_req, res) => {
    const checks = { mongo: mongoose.connection.readyState === 1, redis: false };
    try {
      checks.redis = (await redis.ping()) === "PONG";
    } catch {
      /* stays false */
    }
    const ready = checks.mongo && checks.redis;
    res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable", checks });
  });

  const api = express.Router();
  api.use(csrfProtection(["/auth/login", "/auth/register"]));
  api.use(createAuthRouter({ env, authService: createAuthService(env) }));
  api.use(createEventsRouter({ env }));
  api.use(createOrdersRouter({ env }));
  app.use("/api/v1", api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
