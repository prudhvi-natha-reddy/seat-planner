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

## Phase 2

- **Row labels continue across sections** (A-J in section 1, K-T in section 2). The spec's unique index
  `{ eventId, rowLabel, seatNumber }` would otherwise reject two sections that both start at row "A".
- **No separate `{ eventId }` seat index.** The unique index starts with `eventId`, so it already serves
  "all seats of an event"; a second index would only cost write speed.
- **Non-owners get 404, not 403**, on owner-only routes so event ids cannot be probed (IDOR). Drafts are
  invisible to the public for the same reason.
- **Seat-map generation is one transaction** (delete old seats + insert new), so a failure never leaves a
  half-built map. It is refused after publish because seats may be referenced by orders and tickets.
- **Caps** (5,000 seats/event, 100x100 per section, page size 50) bound the work one request can trigger.
- **Search input is regex-escaped** so user text is only ever a literal substring.
- **Added `POST /events/:id/sections`** (missing from the spec; the seat-map endpoint needs section ids).
- **CSRF only applies to requests that carry session cookies.** Bearer-header clients cannot be forged
  cross-site, so they skip the check.
- **`loadSeatStatuses` in `seats.service.js`** is the single place Redis holds (Phase 4) and sold seats
  (Phase 6) will be merged into the snapshot.

## Phase 3

- **The naive hold is a deliberate bug.** `createNaiveHold` reads "is the seat taken?" and then writes the
  order as two separate steps with no lock. A test fires 20 parallel requests for one seat and records
  how many win (14/20 in the first run). This commit is tagged `naive-booking` so the k6 before/after
  comparison in Phase 8 has a baseline. Phase 4 replaces it with the Redis Lua script + unique index.
- **Prices are copied into the order** at hold time and the total is computed on the server from those
  copies. The frontend total is display-only. A test edits the section price after the hold and checks
  the order is unchanged.
- **Vite proxies `/api` to the API** in development so the browser sees one origin: cookies are
  first-party, CSRF works, and no CORS config is needed locally.
- **One silent refresh per burst of 401s.** `client.js` deduplicates concurrent refresh calls because the
  refresh token rotates: if five parallel requests each tried to refresh, four would replay a used token
  and trip the theft detection from Phase 1.
- **Seat status lives in `Map<seatId, status>`** and each `<Seat>` is `React.memo` with primitive props.
  A Phase 5 socket update touching three seats re-renders three elements, not 2,000.
- **Zoom/pan is a `viewBox` change**, not a transform on the seats, so panning never re-renders seats.
- **Statuses use shape as well as colour** (circle / tick / diamond / cross) for colour-blind users, and
  every seat is keyboard focusable with an `aria-label` naming row, number and status.
- **`dev:memory` script** runs the API on `mongodb-memory-server` so the UI can be tried without Docker.
  It stubs Redis, so it only serves Phases 1-3.
