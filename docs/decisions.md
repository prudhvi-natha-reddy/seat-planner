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

## Revised roadmap (2026-11-20)

Redis and Docker moved to the final phase so features and correctness come first.

- **Correctness no longer depends on Redis.** Seat holds live in a MongoDB `seatHolds` collection with
  a unique `{ eventId, seatId }` index. A multi-seat hold inserts all its documents in one transaction;
  a duplicate-key error aborts it, so a request gets all its seats or none. Because every API instance
  shares the database, this is correct across instances, not just within one process.
- **Expiry does not trust the TTL index for timing.** Mongo's TTL monitor runs about once a minute, so
  a hold counts as expired as soon as `expiresAt` passes (checked in queries). An in-process sweeper
  marks orders `EXPIRED` and removes holds; the TTL index is only a backstop.
- **Redis returns at the end as a fast path**, rejecting most conflicts before they reach MongoDB, with
  MongoDB still the guarantee. The k6 tests will measure what it actually buys.
- **Known gaps until the Redis phase** (written down so they are not forgotten):
  - Rate limits are in memory, so they are per instance. With two instances an attacker gets 2x.
  - The expiry sweeper runs in every API process. That is safe (each expiry is a conditional update,
    so only one process wins) but does duplicate work.
  - Socket.io runs on one instance; broadcasts do not cross instances.

## Phase 4: holds and concurrency (MongoDB)

- **The unique index is the guarantee, not the "is it taken?" check.** Each held seat is a
  `seatHolds` document with a unique `{ eventId, seatId }` index; a multi-seat hold inserts them all
  in one transaction, so a request gets every seat or none. Verified by mutation: with the index made
  non-unique, the 100-parallel test saw **100 of 100** requests win the same seat. The in-transaction
  pre-check could not stop it, because each transaction reads its own snapshot taken before the
  others committed (snapshot isolation). The pre-check stays only to report exact conflicting seats.
- **What happens in a race:** two transactions inserting the same key: one commits, the other gets a
  WriteConflict, which `withTransaction` retries; the retry sees the committed hold and fails with a 409. Because the body can re-run, side effects (event emits) happen only after commit.
- **Holds are separate documents, not a status field on seats.** Seat documents stay immutable (the
  static map), cleanup is a TTL index, and the model mirrors Redis's one-key-per-seat design, so the
  Redis phase maps onto it one-to-one.
- **Expiry needs no job to be correct.** A hold is free the moment `expiresAt` passes; every read and
  the next acquirer check that. The sweeper (every 5 s) only marks orders `EXPIRED`, deletes their
  holds and broadcasts. It deletes by `orderId` (compare-and-delete), so if someone re-held a seat
  after expiry, their hold survives. Two sweepers racing expire each order once (conditional update).
- **One active hold per user per event** is a partial unique index on orders
  (`status in [PENDING, PAYMENT_IN_PROGRESS]`), so even parallel requests from one user cannot get two.
  A user's own expired-but-unswept order is expired inside the next hold's transaction so it never
  blocks them.
- **Idempotency keys** are scoped per user. A replay returns the original order with
  `Idempotent-Replayed: true`; the same key with different seats or event is a 422 (a client bug, not
  a retry). A retry racing its own original loses on a unique index, then finds and returns the
  original. The web client keeps one key per hold attempt and only drops it on a definite answer,
  so retrying after a network error is safe.
- **Bug fixed from Phase 3:** the `{ userId, idempotencyKey }` index was `sparse`. A compound sparse
  index still indexes documents that have any of its fields, and every order has `userId`, so a
  user's second order without a key collided on `{ userId, null }`. Now a partial index on
  `idempotencyKey: { $type: "string" }`, with a regression test.
- **Indexes are built before the server accepts traffic** (`ensureIndexes()` in `connectDb`). If a
  burst arrived while Mongoose was still building the unique index in the background, double holds
  would be possible.
- **Rate limiter: sliding-window counter in memory.** Three numbers per key, pruned on the request
  path (no timers), hard cap on keys. Login/register share a per-IP budget; login also has a
  per-email budget (slows guessing one account from many IPs; trade-off: someone can delay a victim's
  login for up to a minute). Holds: per user and per IP, counted before validation. The per-IP budget
  for holds is generous (300/min) because many real buyers can share one NAT'd IP.
- **`TRUST_PROXY`** defaults to off: trusting `X-Forwarded-For` without a proxy in front would let
  anyone fake their IP and dodge per-IP limits. A test checks that spoofing does not help.
- **Countdown uses server time.** Responses carry `serverNow`; the browser estimates its clock offset
  from the request midpoint, so a wrong device clock cannot show the wrong time left.

### Known gaps (tracked for later phases)

- **Hold squatting:** a bot can re-hold the same seats right after each expiry. Phase 8 (anti-fraud)
  should add a per-user cool-down on recently held seats and purchase caps.
- **Clock skew between API instances:** `expiresAt` is computed from the API server's clock. Small
  skew between instances only shifts expiry by that skew; NTP keeps it negligible.
- **Payment vs expiry (Phase 7):** ticket issuance must check the order still owns valid holds in the
  same transaction that writes tickets; the live-ticket unique index is the last line if anything slips.
- **Rate limits and the sweeper are per process** until Redis (see "Revised roadmap").

## Frontend redesign: "Box Office" (2026-11-20)

- **One small palette, enforced by the build.** Tailwind's default colours are switched off
  (`--color-*: initial`), so only the theme's paper / ink / tomato / mustard / moss / sage exist and a
  stray `bg-blue-600` renders nothing. Text pairs meet WCAG AA (ink on tomato 4.6:1, ink-muted on paper
  4.8:1). Seat statuses use a shape as well as a colour (circle, tick, hatched diamond, cross).
- **Self-hosted variable fonts** (Bricolage Grotesque with a width axis for condensed poster headlines,
  JetBrains Mono for prices and timers): no third-party requests; `font-display: swap`.
- **Seat map camera is imperative.** During drag/pinch the SVG `viewBox` is written straight to the
  DOM instead of React state; otherwise panning would re-render the 2,000-seat map every frame.
- **Gestures:** pinch and drag via Pointer Events; pointer capture starts only once a press has moved
  6 px (capturing on press would retarget the click away from the tapped seat). This also fixed a
  Phase 3 bug where releasing a drag over a seat toggled it.
- **Wheel:** Ctrl/⌘ + wheel (and trackpad pinch) zooms; a plain wheel scrolls the page, so laptop
  users are never trapped. It needs a native `{ passive: false }` listener: React's wheel handlers are
  passive and cannot `preventDefault()`.
- **Touch:** tapping a seat that is too small to hit reliably zooms in first instead of selecting.
- **First view fills the width** with the stage at the top: the demo venue is tall and narrow, so
  fitting all of it into a wide box made seats about 6 px; full width makes them about 3x bigger.
- **Keyboard:** roving tabindex (one Tab stop, arrow keys between seats), not 2,000 Tab stops;
  selections are announced in a polite live region.
- **Anonymous visitors make no failing requests:** without the session's readable `csrf_token`
  cookie the client skips `/me` and the silent refresh (previously two 401s per page load).
- **`e2e/screenshots.mjs`** (Playwright) drives the app on a 390 px phone and a 1440 px laptop,
  saves screenshots, and fails on console errors or horizontal overflow.

## Phase 5: organizer UI and event staff

- **One seat-map generator for preview and save.** `generateSeats` moved to `@ticketing/shared`; the
  editor's live preview runs the exact code the API runs, so what the organizer sees is what is saved.
- **The preview never blocks typing.** It can be thousands of SVG elements, so it renders from a
  `useDeferredValue` copy of the form; it is not drawn at all above the 5,000-seat cap.
- **Deleting a tier deletes its seats in the same transaction** (a seat without a tier has no price),
  and **publish refuses while any tier has no seats** (it would be on sale with "0 left" forever).
- **Staff are assigned by email, but unknown emails and buyer emails get the same 404**, so the form
  cannot be used to discover who has an account. One assignment per person per event (unique index).
- **Role guards in the UI are a convenience, not security.** `RequireRole` decides what to show;
  the API checks role and ownership on every request regardless.
- **Editor state lives in the URL** (`?step=map`): back button, refresh and links land on the same
  step. The map editor is remounted (React `key`) whenever the saved map changes, so it always starts
  from what is stored instead of syncing state in effects.
- **Prices are parsed with integer arithmetic.** `19.99 * 100` is `1998.9999…` in floating point, so
  rupees are split into whole and fractional parts as strings, never multiplied as floats.
- **Seat map first view aims for readable seats (~18 px):** small venues show whole; big tall venues
  open at full width with the stage on top.
- **Bug fixed:** with "reduce motion" on, staggered list items stayed invisible for their animation
  delay (up to ~0.5 s). The reduced-motion rule now zeroes `animation-delay` too.
