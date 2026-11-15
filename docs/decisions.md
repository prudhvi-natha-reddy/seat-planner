# Design decisions

## Phase 1

- **Refresh token rotation with family revocation.** Each refresh token is single-use and stored hashed.
  Replaying a rotated token means it was copied, so the whole family is revoked. The claim step is one
  atomic `findOneAndUpdate`, so two concurrent refreshes cannot both succeed.
- **CSRF via double-submit cookie** on top of `SameSite=Lax`. Login/register are exempt (no session yet).
- **Public sign-up creates buyers only.** Elevated roles come from a script, so no one self-registers as admin.
- **`createApp(deps)` takes injected dependencies** so tests use in-memory Mongo and a fake Redis.
- **Constant-time login:** an unknown email still runs an argon2 verify against a dummy hash.
- **`priceCents` holds the currency's minor unit** (paise for INR), always an integer.
- **Node 22** instead of 20 (Node 20 is end-of-life).
