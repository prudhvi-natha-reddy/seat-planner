import { Router } from "express";
import { holdCreateSchema, idempotencyKeySchema } from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { eventsService } from "../events/events.service.js";
import { acquireHold } from "./holds.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createHoldsRouter({ env, limiters }) {
  const router = Router();

  router.post(
    "/events/:id/holds",
    authenticate(env.JWT_ACCESS_SECRET),
    requireRole("buyer"),
    // Before validation, so malformed floods are counted too.
    rateLimit(limiters.holdsPerUser, (req) => req.user.id),
    rateLimit(limiters.holdsPerIp, (req) => req.ip),
    validate(holdCreateSchema),
    wrap(async (req, res) => {
      const rawKey = req.get("Idempotency-Key");
      const idempotencyKey = rawKey === undefined ? undefined : idempotencyKeySchema.parse(rawKey);
      const event = await eventsService.getVisibleEvent(req.params.id, req.user);
      const { order, replayed } = await acquireHold({
        user: req.user,
        event,
        seatIds: req.body.seatIds,
        idempotencyKey,
      });
      if (replayed) res.set("Idempotent-Replayed", "true");
      // serverNow lets the browser correct its clock for an accurate countdown.
      res.status(201).json({ order, serverNow: new Date().toISOString() });
    }),
  );

  return router;
}
