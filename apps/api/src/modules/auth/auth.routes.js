import { Router } from "express";
import { registerSchema, loginSchema } from "@ticketing/shared";
import { validate } from "../../middleware/validate.js";
import { authenticate } from "../../middleware/auth.js";
import { CSRF_COOKIE, newCsrfToken } from "../../middleware/csrf.js";

const REFRESH_COOKIE = "refresh_token";
const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);

export function createAuthRouter({ env, authService }) {
  const router = Router();
  const secure = env.NODE_ENV === "production";
  const base = { sameSite: "lax", secure };

  function setSession(res, { accessToken, refreshToken }) {
    res.cookie("access_token", accessToken, {
      ...base,
      httpOnly: true,
      path: "/",
      maxAge: env.ACCESS_TOKEN_TTL_MIN * 60_000,
    });
    // Path-scoped so the long-lived refresh token is only sent to the auth endpoints.
    res.cookie(REFRESH_COOKIE, refreshToken, {
      ...base,
      httpOnly: true,
      path: "/api/v1/auth",
      maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
    });
    res.cookie(CSRF_COOKIE, newCsrfToken(), {
      ...base,
      httpOnly: false,
      path: "/",
      maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
    });
  }

  router.post(
    "/auth/register",
    validate(registerSchema),
    wrap(async (req, res) => {
      const s = await authService.register(req.body);
      setSession(res, s);
      res.status(201).json({ user: s.user });
    }),
  );

  router.post(
    "/auth/login",
    validate(loginSchema),
    wrap(async (req, res) => {
      const s = await authService.login(req.body);
      setSession(res, s);
      res.json({ user: s.user });
    }),
  );

  router.post(
    "/auth/refresh",
    wrap(async (req, res) => {
      const s = await authService.refresh(req.cookies?.[REFRESH_COOKIE]);
      setSession(res, s);
      res.json({ user: s.user });
    }),
  );

  router.post(
    "/auth/logout",
    wrap(async (req, res) => {
      await authService.logout(req.cookies?.[REFRESH_COOKIE]);
      res.clearCookie("access_token", { ...base, path: "/" });
      res.clearCookie(REFRESH_COOKIE, { ...base, path: "/api/v1/auth" });
      res.clearCookie(CSRF_COOKIE, { ...base, path: "/" });
      res.status(204).end();
    }),
  );

  router.get(
    "/me",
    authenticate(env.JWT_ACCESS_SECRET),
    wrap(async (req, res) => {
      res.json({ user: await authService.getUser(req.user.id) });
    }),
  );

  return router;
}
