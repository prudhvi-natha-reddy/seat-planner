import { Router } from "express";
import {
  adminUsersQuerySchema,
  adminApplicationsQuerySchema,
  adminOrdersQuerySchema,
  adminAuditQuerySchema,
  adminEventsQuerySchema,
  roleChangeSchema,
  adminActionSchema,
  adminRefundRetrySchema,
} from "@ticketing/shared";
import { authenticate } from "../../middleware/auth.js";
import { requireAdmin } from "../../middleware/requireAdmin.js";
import { validate } from "../../middleware/validate.js";
import { listApplications, decideApplication } from "../applications/applications.service.js";
import { listUsers, changeRole } from "./users.service.js";
import {
  searchOrders,
  orderDetail,
  adminReleaseHold,
  adminRefundOrder,
  adminRetryRefund,
} from "./orders.service.js";
import { platformStats, listAudit, listEvents } from "./adminViews.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

/**
 * /api/v1/admin/*: support powers, separate from buyer and organizer routes. Every route checks the
 * account is an admin right now (requireAdmin reads the database), and every action that changes
 * something takes a written reason and writes one audit record in its own transaction.
 */
export function createAdminRouter({ env }) {
  const router = Router();
  router.use("/admin", authenticate(env.JWT_ACCESS_SECRET), requireAdmin);

  router.get(
    "/admin/stats",
    wrap(async (_req, res) => res.json({ stats: await platformStats() })),
  );

  router.get(
    "/admin/users",
    wrap(async (req, res) => res.json(await listUsers(adminUsersQuerySchema.parse(req.query)))),
  );
  router.patch(
    "/admin/users/:id/role",
    validate(roleChangeSchema),
    wrap(async (req, res) => res.json(await changeRole(req.admin, req.params.id, req.body))),
  );

  router.get(
    "/admin/applications",
    wrap(async (req, res) =>
      res.json(await listApplications(adminApplicationsQuerySchema.parse(req.query))),
    ),
  );
  for (const [path, approve] of [
    ["approve", true],
    ["reject", false],
  ]) {
    router.post(
      `/admin/applications/:id/${path}`,
      validate(adminActionSchema),
      wrap(async (req, res) =>
        res.json({
          application: await decideApplication(req.admin, req.params.id, {
            approve,
            reason: req.body.reason,
          }),
        }),
      ),
    );
  }

  router.get(
    "/admin/orders",
    wrap(async (req, res) => res.json(await searchOrders(adminOrdersQuerySchema.parse(req.query)))),
  );
  router.get(
    "/admin/orders/:id",
    wrap(async (req, res) => res.json(await orderDetail(req.params.id))),
  );
  router.post(
    "/admin/orders/:id/release",
    validate(adminActionSchema),
    wrap(async (req, res) =>
      res.json({ order: await adminReleaseHold(req.admin, req.params.id, req.body) }),
    ),
  );
  router.post(
    "/admin/orders/:id/refund",
    validate(adminActionSchema),
    wrap(async (req, res) =>
      res.json({ order: await adminRefundOrder(req.admin, req.params.id, req.body) }),
    ),
  );
  router.post(
    "/admin/orders/:id/refund/retry",
    validate(adminRefundRetrySchema),
    wrap(async (req, res) =>
      res.json({ order: await adminRetryRefund(req.admin, req.params.id, req.body) }),
    ),
  );

  // Upgrade U2 (D10): read-only. Moderation waits for the event-lifecycle policies.
  router.get(
    "/admin/events",
    wrap(async (req, res) => res.json(await listEvents(adminEventsQuerySchema.parse(req.query)))),
  );

  router.get(
    "/admin/audit",
    wrap(async (req, res) => res.json(await listAudit(adminAuditQuerySchema.parse(req.query)))),
  );

  return router;
}
