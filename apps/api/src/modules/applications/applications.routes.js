import { Router } from "express";
import { applicationCreateSchema } from "@ticketing/shared";
import { authenticate } from "../../middleware/auth.js";
import { requireRole } from "../../middleware/requireRole.js";
import { validate } from "../../middleware/validate.js";
import { apply, myApplication } from "./applications.service.js";

const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

/** "Apply to organize", for `user` accounts (D7). Admins decide through /admin/applications. */
export function createApplicationsRouter({ env }) {
  const router = Router();
  const user = [authenticate(env.JWT_ACCESS_SECRET), requireRole("user")];
  router.post(
    "/me/organizer-application",
    ...user,
    validate(applicationCreateSchema),
    wrap(async (req, res) =>
      res.status(201).json({ application: await apply(req.user, req.body) }),
    ),
  );
  // Any signed-in account may read its own latest application (after approval it is an organizer).
  router.get(
    "/me/organizer-application",
    authenticate(env.JWT_ACCESS_SECRET),
    wrap(async (req, res) => res.json({ application: await myApplication(req.user) })),
  );
  return router;
}
