import { Router } from "express";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { ordersService } from "./orders.service.js";
import { releaseHold } from "../holds/holds.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createOrdersRouter({ env }) {
  const router = Router();
  const auth = authenticate(env.JWT_ACCESS_SECRET);

  router.get(
    "/orders/:id",
    auth,
    wrap(async (req, res) => {
      const order = await ordersService.getOwnedOrder(req.params.id, req.user);
      res.json({ order, serverNow: new Date().toISOString() });
    }),
  );

  router.delete(
    "/orders/:id/hold",
    auth,
    requireRole("buyer"),
    wrap(async (req, res) => {
      const order = await ordersService.getOwnedOrder(req.params.id, req.user);
      res.json({ order: await releaseHold(order), serverNow: new Date().toISOString() });
    }),
  );

  return router;
}
