import { Router } from "express";
import { holdCreateSchema } from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { eventsService } from "../events/events.service.js";
import { ordersService } from "./orders.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createOrdersRouter({ env }) {
  const router = Router();
  const buyer = [authenticate(env.JWT_ACCESS_SECRET), requireRole("buyer")];

  router.post(
    "/events/:id/holds",
    ...buyer,
    validate(holdCreateSchema),
    wrap(async (req, res) => {
      const event = await eventsService.getVisibleEvent(req.params.id, req.user);
      const order = await ordersService.createNaiveHold({
        user: req.user,
        event,
        seatIds: req.body.seatIds,
      });
      res.status(201).json({ order });
    }),
  );

  router.get(
    "/orders/:id",
    authenticate(env.JWT_ACCESS_SECRET),
    wrap(async (req, res) => {
      res.json({ order: await ordersService.getOwnedOrder(req.params.id, req.user) });
    }),
  );

  return router;
}
