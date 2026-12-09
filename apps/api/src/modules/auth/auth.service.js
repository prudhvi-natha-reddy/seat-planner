import crypto from "node:crypto";
import mongoose from "mongoose";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import { AppError } from "../../lib/errors.js";
import { User } from "./user.model.js";
import { RefreshToken } from "./refreshToken.model.js";
import { isDemoEmail } from "../../lib/demoGuard.js";
import { emitConnectionsRevoked } from "../../lib/seatEvents.js";
import { ACCESS_TOKEN_ALGORITHM, isSessionOpen } from "../../middleware/auth.js";

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const invalid = () => new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");

// Hashed once at startup. Verifying against it when the email is unknown keeps login timing
// the same for existing and non-existing accounts (prevents user enumeration).
const DUMMY_HASH = await argon2.hash("not-a-real-password");

/**
 * Ends a whole session (every token of the family) and closes the user's live-update connections.
 * Rotation only sets `revokedAt` on one token; ending also sets `endedAt` on all of them.
 */
async function endSession(familyId, userId, reason) {
  const now = new Date();
  await RefreshToken.updateMany({ familyId }, { $set: { revokedAt: now, endedAt: now } });
  emitConnectionsRevoked(userId, reason);
}

/**
 * Who a live-update connection belongs to, from its verified access token, checked against the
 * database: the session must still be open (not logged out, not ended), and the role is the one the
 * account has now, not the one in the token. Null means "connect anonymously". Tokens issued before
 * sessions were named (no `sid`) are treated as expired, so the browser refreshes and gets one.
 * @param {{ id: string, sid: string | null }} claims
 * @returns {Promise<{ id: string, role: string } | null>}
 */
export async function liveSessionUser(claims) {
  if (!claims?.sid || !mongoose.isValidObjectId(claims.id)) return null;
  const [user, open] = await Promise.all([
    User.findById(claims.id, { role: 1 }).lean(),
    isSessionOpen(claims), // the same check every authenticated HTTP request makes
  ]);
  return user && open ? { id: String(user._id), role: user.role } : null;
}

export function createAuthService(env) {
  // Demo accounts (published password) never work in production: see lib/demoGuard.js.
  const demoBlocked = (email) => env.NODE_ENV === "production" && isDemoEmail(email);
  // `sid` names the session (refresh-token family), so a live-update connection can check that the
  // session behind its token is still open.
  const signAccess = (user, sid) =>
    jwt.sign({ role: user.role, sid }, env.JWT_ACCESS_SECRET, {
      subject: String(user._id),
      expiresIn: `${env.ACCESS_TOKEN_TTL_MIN}m`,
      algorithm: ACCESS_TOKEN_ALGORITHM,
    });

  async function issueRefresh(userId, familyId = crypto.randomUUID()) {
    const raw = crypto.randomBytes(48).toString("hex");
    await RefreshToken.create({
      userId,
      familyId,
      tokenHash: sha256(raw),
      expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
    });
    return raw;
  }

  const publicUser = (u) => ({ id: String(u._id), email: u.email, name: u.name, role: u.role });

  async function startSession(user) {
    const sid = crypto.randomUUID();
    return {
      user: publicUser(user),
      accessToken: signAccess(user, sid),
      refreshToken: await issueRefresh(user._id, sid),
    };
  }

  return {
    async register({ email, password, name }) {
      // Public registration only ever creates `user` accounts; elevated roles are granted
      // out-of-band (an approved organizer application, or an admin).
      if (demoBlocked(email)) {
        throw new AppError(400, "EMAIL_NOT_ALLOWED", "This email address cannot be used");
      }
      try {
        const user = await User.create({
          email,
          name,
          role: "user",
          passwordHash: await argon2.hash(password),
        });
        return startSession(user);
      } catch (err) {
        if (err.code === 11000) throw new AppError(409, "EMAIL_TAKEN", "Email already registered");
        throw err;
      }
    },

    async login({ email, password }) {
      const user = await User.findOne({ email });
      const ok = await argon2.verify(user?.passwordHash ?? DUMMY_HASH, password);
      // Same answer and timing as a wrong password: nothing tells the caller the account exists.
      if (!user || !ok || demoBlocked(email) || demoBlocked(user.email)) throw invalid();
      return startSession(user);
    },

    /** Rotation: each refresh token works exactly once. */
    /**
     * @param {string | undefined} rawToken
     * @param {{ beforeRotate?: (s: { sessionId: string, userId: string }) => void }} [opts]
     *   Called for a token we know, before anything changes; it may throw (rate limits per session
     *   and per account), and then the token is still unused.
     */
    async refresh(rawToken, { beforeRotate } = {}) {
      if (!rawToken) throw new AppError(401, "UNAUTHENTICATED", "No refresh token");
      const hash = sha256(rawToken);
      const known = await RefreshToken.findOne(
        { tokenHash: hash },
        { familyId: 1, userId: 1 },
      ).lean();
      if (known) beforeRotate?.({ sessionId: known.familyId, userId: String(known.userId) });
      // Atomic claim: only one concurrent caller can flip revokedAt from null.
      const claimed = await RefreshToken.findOneAndUpdate(
        { tokenHash: hash, revokedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { revokedAt: new Date() } },
      );
      if (!claimed) {
        // Either unknown/expired, or an already-rotated token was replayed (likely stolen).
        if (known) await endSession(known.familyId, known.userId, "session-ended");
        throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
      }
      const user = await User.findById(claimed.userId);
      if (!user) throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
      if (demoBlocked(user.email)) {
        await endSession(claimed.familyId, user._id, "session-ended");
        throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
      }
      return {
        user: publicUser(user),
        accessToken: signAccess(user, claimed.familyId),
        refreshToken: await issueRefresh(user._id, claimed.familyId),
      };
    },

    /**
     * Ends the session named by the refresh cookie or, if that is missing, by the access token's
     * `sid` (only that user's own session). Either way every live-update connection of the user is
     * closed; their other devices reconnect at once with their own, still valid, sessions.
     * @param {string | undefined} rawToken refresh token
     * @param {{ id: string, sid: string | null } | null} claims verified access token, if any
     */
    async logout(rawToken, claims = null) {
      const t = rawToken ? await RefreshToken.findOne({ tokenHash: sha256(rawToken) }) : null;
      if (t) return endSession(t.familyId, t.userId, "logout");
      if (claims?.sid && mongoose.isValidObjectId(claims.id)) {
        const own = await RefreshToken.exists({ familyId: claims.sid, userId: claims.id });
        if (own) await endSession(claims.sid, claims.id, "logout");
      }
    },

    async getUser(id) {
      const user = await User.findById(id);
      if (!user) throw new AppError(401, "UNAUTHENTICATED", "User no longer exists");
      return publicUser(user);
    },
  };
}
