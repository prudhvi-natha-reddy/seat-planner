import crypto from "node:crypto";
import argon2 from "argon2";
import jwt from "jsonwebtoken";
import { AppError } from "../../lib/errors.js";
import { User } from "./user.model.js";
import { RefreshToken } from "./refreshToken.model.js";
import { isDemoEmail } from "../../lib/demoGuard.js";

const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const invalid = () => new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");

// Hashed once at startup. Verifying against it when the email is unknown keeps login timing
// the same for existing and non-existing accounts (prevents user enumeration).
const DUMMY_HASH = await argon2.hash("not-a-real-password");

export function createAuthService(env) {
  // Demo accounts (published password) never work in production: see lib/demoGuard.js.
  const demoBlocked = (email) => env.NODE_ENV === "production" && isDemoEmail(email);
  const signAccess = (user) =>
    jwt.sign({ role: user.role }, env.JWT_ACCESS_SECRET, {
      subject: String(user._id),
      expiresIn: `${env.ACCESS_TOKEN_TTL_MIN}m`,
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
    return {
      user: publicUser(user),
      accessToken: signAccess(user),
      refreshToken: await issueRefresh(user._id),
    };
  }

  return {
    async register({ email, password, name }) {
      // Public registration can only ever create buyers; elevated roles are granted out-of-band.
      if (demoBlocked(email)) {
        throw new AppError(400, "EMAIL_NOT_ALLOWED", "This email address cannot be used");
      }
      try {
        const user = await User.create({
          email,
          name,
          role: "buyer",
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
    async refresh(rawToken) {
      if (!rawToken) throw new AppError(401, "UNAUTHENTICATED", "No refresh token");
      const hash = sha256(rawToken);
      // Atomic claim: only one concurrent caller can flip revokedAt from null.
      const claimed = await RefreshToken.findOneAndUpdate(
        { tokenHash: hash, revokedAt: null, expiresAt: { $gt: new Date() } },
        { $set: { revokedAt: new Date() } },
      );
      if (!claimed) {
        // Either unknown/expired, or an already-rotated token was replayed (likely stolen).
        const known = await RefreshToken.findOne({ tokenHash: hash });
        if (known)
          await RefreshToken.updateMany({ familyId: known.familyId }, { revokedAt: new Date() });
        throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
      }
      const user = await User.findById(claimed.userId);
      if (!user) throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
      if (demoBlocked(user.email)) {
        await RefreshToken.updateMany({ familyId: claimed.familyId }, { revokedAt: new Date() });
        throw new AppError(401, "UNAUTHENTICATED", "Invalid refresh token");
      }
      return {
        user: publicUser(user),
        accessToken: signAccess(user),
        refreshToken: await issueRefresh(user._id, claimed.familyId),
      };
    },

    async logout(rawToken) {
      if (!rawToken) return;
      const t = await RefreshToken.findOne({ tokenHash: sha256(rawToken) });
      if (t) await RefreshToken.updateMany({ familyId: t.familyId }, { revokedAt: new Date() });
    },

    async getUser(id) {
      const user = await User.findById(id);
      if (!user) throw new AppError(401, "UNAUTHENTICATED", "User no longer exists");
      return publicUser(user);
    },
  };
}
