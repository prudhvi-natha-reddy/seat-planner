import mongoose from "mongoose";

/**
 * We store only a SHA-256 hash of each refresh token, so a database leak does not leak usable sessions.
 * `familyId` groups every token descended from one login (one session); reuse of a rotated token
 * revokes the family.
 *
 * Two kinds of revocation: `revokedAt` alone is set when a token is rotated (its session goes on with
 * the next token); `endedAt` is set on every token of the family when the whole session ends (logout,
 * a replayed token, a demo account in production). Live-update connections check `endedAt`, not
 * `revokedAt`, so a socket that connects during the instant between a rotation's two writes is not
 * mistaken for a logged-out one.
 */
const refreshTokenSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    familyId: { type: String, required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
// MongoDB deletes expired docs automatically.
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = mongoose.model("RefreshToken", refreshTokenSchema);
