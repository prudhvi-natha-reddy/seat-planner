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

## Phase 6: real time (single instance)

Measured with `e2e/realtime.mjs` (two real browsers, local): a hold shows up in the other browser in
about 300 ms and a release in about 230 ms, end to end (HTTP request, transaction, 100 ms batch window,
render). The spec's bar is 1 s.

- **The services did not change.** Since Phase 4 they emit seat changes on an in-process bus only after
  the transaction commits. `modules/realtime` subscribes to that bus and forwards to Socket.io rooms:
  `event:<id>` (everyone viewing the map) and `user:<id>` (private, for `hold:expired`).
- **Batched broadcasts.** Changes are collected per event and sent every `REALTIME_BATCH_MS` (100 ms)
  as one message, newest status per seat. Without it, a sweeper pass that expires 100 orders sends 100
  messages to every viewer. A single timer is armed by the first change and cleared by the flush, so an
  idle server runs no timers, and the buffer never holds more than one window.
- **Messages are absolute states** ("seat X is held"), never deltas. Applying one twice is harmless,
  which is what makes the resync and the replay below safe.
- **Subscribe first, then read.** The join reply carries the current held/sold seats, read after the
  socket joined the room: a change committed after the read is broadcast to the room, one before it is
  in the read, so nothing falls in between. This is also the reconnect resync: a reconnected client
  rejoins and gets a small status list instead of downloading the 2,000-seat layout again. (Planned
  first as "refetch the snapshot on connect"; that doubled the seat download on every page load.)
- **The snapshot race in the browser.** A live update can arrive while a seats request is in flight;
  the older response would then overwrite it. While a request is in flight, live entries are also
  journalled and replayed on top of the response (`lib/liveSeats.js`). The journal exists only while
  a request is in flight.
- **Layout and status are cached separately.** Live updates replace a `Map` of statuses and keep the
  seat array's identity, so the map's layout work is never redone and only the changed `<Seat>`s
  re-render. A no-op update returns the same map and renders nothing.
- **Security:**
  - Cross-site WebSocket hijacking: CORS does not cover WebSockets, so the handshake checks `Origin`
    against `CORS_ORIGIN` itself. A missing Origin is allowed (non-browser clients have no victim's
    cookies to borrow).
  - Identity comes only from the access token at the handshake; clients cannot ask to join `user:`
    rooms. An expired token connects anonymously and gets `auth:expired`; the browser refreshes once
    (at most once a minute, so it cannot loop) and reconnects as itself.
  - Joining an event room uses the same visibility rule as `GET /events/:id/seats`, one room per
    socket, joins rate-limited per socket (each costs a DB read), messages capped at 4 KB (default 1 MB).
  - A slow join overtaken by a newer one is cancelled (sequence number), so a socket never ends up in
    a room it no longer wants.
- **Shutdown order matters:** `io.close()` disconnects sockets and then closes the HTTP server.
  `server.close()` alone would wait forever on open WebSockets and every deploy would hit the 10 s
  force-exit.
- **One socket per tab**, opened only while a live page is mounted, closed 5 s after the last one
  unmounts (so event -> order page does not reconnect). Login/logout re-run the handshake.
- **Seats taken from under you are announced:** a selected seat that someone else holds is removed
  with the "Someone beat you to it" notice (it used to vanish silently), and un-flagged if it comes
  back on sale.

### Known gaps

- **Expired holds look held for up to `HOLD_SWEEP_INTERVAL_MS` (5 s).** The seat is free at
  `expiresAt` (holds and the snapshot already say so); viewers are told when the sweeper runs.
- **Auth is checked at the handshake only.** After a logout on another device, an open socket stays
  in the user's room until it reconnects. The only private message is `hold:expired` with an order id.
  _(Resolved in Phase 9 step 2: connections follow the session, SR-5.)_
- **Single instance.** Rooms live in one process. Phase 10 adds the Socket.io Redis adapter, so
  `io.to(room).emit()` reaches sockets on every instance; nothing else changes.
- **Connections per IP are not limited** in the app (Phase 9 / reverse proxy). _(Resolved in Phase 9
  step 2: `SOCKET_MAX_CONNECTIONS_PER_IP`, SR-6.)_

## Phase 7: payments and tickets (Razorpay)

Verified end to end against Razorpay's real test mode (`pnpm e2e:purchase`): pay through Checkout
(Netbanking, "Success" on the mock bank page), tickets issued, a second browser sees the seats turn
sold, QR codes on My tickets, the tickets email written; a declined payment leaves the order payable.

- **Razorpay is the only provider, and it is required.** No fake provider and no fallback. The API
  refuses to start without `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`, with
  a message saying where to get them, and refuses `rzp_live_` keys unless `NODE_ENV=production` (a dev
  machine must never be able to charge a real card). Scripts that only touch the database (seed,
  create-user) need only `MONGO_URI`.
- **No SDK.** Six endpoints over `fetch` (orders, payment, capture, order payments, refund, refunds),
  with a timeout and one error type. `fetch` is injectable, which is how tests work: the real client
  runs against a mock of Razorpay's HTTP API (`test/razorpayMock.js`, documented response shapes).
  `pnpm razorpay:check` exercises the same client against the real test API.
- **Who may mark an order PAID** (spec changed, agreed 2026-11-21): only the server, after Razorpay
  vouched for the payment, by either
  - a webhook with a valid HMAC-SHA256 of the raw body (webhook secret), or
  - the Checkout callback: its signature is an HMAC of `order_id|payment_id` with the key secret,
    which the browser never sees, so it cannot be forged. The server then fetches the payment from
    Razorpay (server to server) for its real status and amount, and goes on only if it is
    `captured` (`created`, `failed` and `refunded` get a 402; an `authorized` one, with automatic
    capture off, is captured through the API first).
    The spec said "webhook only". That would make local development impossible without a public
    tunnel, and the signed callback is just as trustworthy. An unsigned "it worked" is never enough.
- **One idempotent `settle` for every confirmation.** Callback, webhook, `order.paid` and the
  reconcile job all end in the same transaction: read the order; if it is already settled by this
  payment, do nothing; if by a different payment, refund this one (never a second set of tickets);
  otherwise either issue tickets (delete the holds, insert tickets, order `PAID`, queue the email) or
  decide a refund. Tested: five copies of one webhook at once; the callback with both webhook events
  at once; callback first and webhooks later, and the reverse; a second payment for a paid order
  (refunded once, however many confirmations it gets); two payments for one order confirmed all at
  once (one set of tickets, the other payment refunded).
- **Webhook event saved in the payment transaction** (spec changed, agreed 2026-11-21). The
  `webhookEvents` row is written atomically with the payment's effects, in the same transaction. If
  processing fails, the row rolls back too and Razorpay's retry is applied; inserted "first" in its
  own write, a failure after it would make the retry look like a duplicate and the payment would be
  lost.
- **Webhook summary only** (spec changed, agreed 2026-11-21). A `webhookEvents` row keeps what
  support needs: the event id and type, Razorpay's order, payment and refund ids, the amount, what we
  did (`outcome`) and when. Never the payload, which carries the buyer's email, phone, UPI id and
  card details. The schema has no field for it (Mongoose drops unknown fields), the outbox jobs a
  payment queues hold only ids and amounts, and no log line includes a request body. Tested for
  every kind of delivery we record (applied, duplicate, ignored, unknown order, refund event): rows
  hold only those fields, and none of the payload's personal data reaches webhook rows, orders or
  outbox jobs. Checked by mutation: storing the raw payload, or copying the buyer's email into a
  job, makes the test fail.
- **Raw body for webhooks.** The route is mounted before `express.json()` with `express.raw()`: the
  signature covers the exact bytes, and re-serialised JSON would not match. Missing or bad
  signature → 400; unknown orders and events we do not act on → 200 (acknowledged, recorded); a
  database error → 500, so Razorpay retries.
- **Payment window** (spec changed, agreed 2026-11-21). Opening checkout moves the order to
  `PAYMENT_IN_PROGRESS` and extends the hold once to `PAYMENT_WINDOW_SECONDS` (10 minutes). The
  sweeper expires it at that deadline like any other. The spec's "skip orders in that status" would
  let an abandoned checkout keep its seats forever. Opening checkout again returns the same Razorpay
  order and does not extend again; a double click that creates two Razorpay orders saves only one
  (the other is never shown). When the hold ends, the page closes Razorpay's window.
- **Late payments** (after expiry or release) re-acquire the seats by inserting hold documents, the
  same way a new hold does. That way the unique index decides, and a buyer who holds one of those
  seats right now keeps it while the late payer is refunded. If a unique index refuses a seat
  mid-transaction (a hold or a live ticket), the transaction aborts and a second one decides the
  refund. The "hold layer missed a sale" case (the spec's "Redis loses data") is tested: the live
  ticket index forces the refund.
- **Transactional outbox for refunds and emails** (spec changed, agreed 2026-11-21). A refund
  cannot be part of a MongoDB transaction, and calling Razorpay right after commit is lost if the
  process dies in between. So the transaction that decides it also writes an `outboxJobs` row, and a
  worker carries it out:
  - claims are an atomic `findOneAndUpdate` with a 60 s lease, so a crashed worker's job comes back;
  - failures retry with exponential backoff (about 5 hours), then `FAILED` (a failed refund shows on
    the order for a human, Phase 8 admin);
  - `dedupeKey` jobs (one refund per payment, one email per order) are upserts, not inserts: inside a
    transaction a duplicate-key error would abort the caller's whole transaction;
  - delivery is at least once, so refunds are checked first: the worker lists the payment's refunds
    at Razorpay and reuses the one tagged with this job's id. An email may rarely arrive twice.
- **Reconcile: the safety net for lost confirmations** (added, agreed 2026-11-21). If the buyer
  closes the tab right after paying and no webhook arrives (none configured yet, or failing), the
  money would sit at Razorpay with the order merely expired. Opening checkout therefore queues a
  `reconcile` job for the end of the window plus 15 minutes. It asks Razorpay for the order's
  payments and settles any captured one (tickets, or a refund). It retries while a bank payment is
  still in progress, and costs nothing for orders that settled normally.
- **QR tickets.** Payload `<ticketId>.<base64url HMAC-SHA256>` with `TICKET_QR_SECRET`: the id is
  readable, but it cannot be invented or edited. Served as SVG by `GET /tickets/:id/qr`, owner only
  (404 for anyone else, even admins: a QR code is a credential) and `Cache-Control: no-store`. The QR
  payload never appears in JSON. Phase 8's scanner verifies it and marks the ticket used atomically.
- **Email.** The job holds only ids; the message is built from the database at send time. QR codes
  are inline PNG attachments (`cid:`), so they show without loading anything remote. Organizer text
  is HTML-escaped and the subject is forced onto one line (no header injection). In development,
  `MAIL_TRANSPORT=file` writes real `.eml` files to `apps/api/tmp/mail`; `smtp` sends through
  `SMTP_URL`.
- **Frontend.** Razorpay's script loads only when the buyer presses Pay. Amount and order id come from
  the server. The signed result goes to `POST /orders/:id/payment`. If that request is lost, the
  webhook (or reconcile) settles the order and the page hears `order:updated` on the buyer's private
  socket room. My tickets groups tickets per show, upcoming first.

### Known gaps

- **Webhooks need a public URL.** Locally, until a tunnel is set up, the verified callback and the
  reconcile job cover everything; the webhook path is covered by tests with signed payloads.
- **₹0 orders cannot be paid** (Razorpay's minimum is ₹1): checkout answers 422. Free tickets would
  need their own no-payment path.
- **Automatic capture is assumed** (Razorpay's default). With it off, payments are captured when
  confirmed or reconciled, but a lone `payment.authorized` webhook is ignored.
- **The outbox, reconcile and expiry run in-process** (one instance). They are already safe to run in
  several processes (atomic claims, conditional updates); Phase 10 moves them to BullMQ.
- **A Content-Security-Policy** for the web app must allow `checkout.razorpay.com` and
  `api.razorpay.com` (frames) when one is added (Phase 9/10). _(Resolved in Phase 9 step 2: those two
  origins only, plus inline styles; SR-8.)_
- **The webhook route is not rate limited.** The signature check is cheap; per-IP limits come with
  the reverse proxy (Phase 9/10). _(Resolved in Phase 9 step 2: in the app, SR-7.)_

## Phase 8: gate, analytics, anti-fraud, admin

The 17 agreed decisions are listed under Phase 8 in `PROJECT_SPEC.md`. This section records how each
step implemented them.

### Step 1: no admin bypass, admin-only middleware, audit log

- **The bypass is gone in all four places**: `requireRole`, `getOwnedOrder`, event ownership and the
  web `RequireRole` guard. It used to let an admin hold seats, release, check out and confirm
  payment for any buyer's order, and edit, publish or staff any organizer's event. Tested: admins
  now get 403 on buyer and organizer routes, and 404 on buyers' orders and organizers' drafts.
- **`requireAdmin` re-reads the account on every request** instead of trusting the role in the access
  token. A demoted or deleted admin loses access immediately rather than when the token expires
  (up to 15 minutes). One indexed read per admin request is negligible.
- **Audit records are written inside the action's transaction.** `recordAudit(session, ...)` refuses
  to run without an active transaction, so an action and its record commit together or not at all.
  Each record holds actor, action, target, a required reason, details (for example the role before
  and after) and a timestamp. Tested: an action that aborts after logging leaves no record.
- **Append-only through the application.** The model's hooks make every Mongoose update, replace and
  delete throw (`updateOne`, `findOneAndUpdate`, `deleteMany`, `doc.save()` on an existing row,
  `bulkWrite`, and so on, 13 paths tested), and no route updates or deletes audit rows. Direct
  database access could still change them; restricting that is a database-role concern (Phase 10).

### Step 2: the gate (`POST /scan`, scan log, history)

- **The server decides everything.** The scanner sends the raw QR text with the gate's `eventId`;
  signature check, ticket lookup and the decision all happen in the API, so a modified scanner page
  cannot admit anyone. Check order: staff assignment (`WRONG_EVENT` / `NOT_ASSIGNED`), signature
  (`INVALID` / `BAD_CODE`), ticket exists (`UNKNOWN_TICKET`), same event (`WRONG_EVENT` /
  `OTHER_EVENT`), cancelled (`INVALID` / `CANCELLED`), used (`ALREADY_USED`, with when), else `VALID`.
  All are HTTP 200: they are answers for the gate, not request errors.
- **Exactly one `VALID`, two ways.** The decision runs in a transaction whose decisive write is a
  conditional update `{ _id, status: VALID } → USED`. Simultaneous scans write the same document,
  so one commits and the others get a write conflict, re-run, and see `USED`; the condition alone
  would also stop a second `USED`. Tested with 10 simultaneous scans from two staff members. Checked
  by mutation: with the `USED` check and the condition both removed, all 10 came back `VALID`.
- **Atomic with its log.** The `scanLogs` row is written in the same transaction, so a ticket is
  never `USED` without the scan that used it. Tested: if the log insert fails, the ticket stays
  `VALID` and a rescan works.
- **What the gate sees.** `VALID` and `ALREADY_USED` show section, row and seat; no buyer name,
  email or id. `WRONG_EVENT` and `INVALID` show nothing about the ticket. Unreadable or forged codes
  are logged with no ticket id (only a genuinely signed id is ever stored).
- **History and limits.** `GET /me/scans` lists a staff member's own scans, newest first, paginated
  (bounded page size; one extra row tells whether there is a next page, without a count query).
  `RATE_LIMIT_SCANS_PER_STAFF` (120/minute) bounds a runaway scanner; it is per instance until
  Phase 10.

### Step 3: organizer analytics

- **Only money that was captured and kept.** Every figure comes from orders in status `PAID`. A
  `REFUNDED` order is excluded completely (its money went back), and a refunded duplicate payment
  never becomes an order's payment, so it cannot appear either. Revenue uses the prices copied into
  the order at hold time, so editing a tier's price later never rewrites past sales.
- **Days are IST calendar days** (`ANALYTICS_TIMEZONE = Asia/Kolkata`), bucketed by MongoDB's
  `$dateToString` with a time zone, from the payment's capture time. A sale at 00:01 IST counts on
  that day, not the previous UTC day (tested).
- **Occupancy counts seats, not money:** sold = live tickets, held = unexpired holds, available =
  the rest, per section, joined to sections through the seat (`$lookup`).
- **Computed in MongoDB** with aggregation pipelines over indexed fields (`{ eventId, status }` on
  orders, the seat `_id`), bounded by the 5,000-seats-per-event cap. No cache: it is an organizer
  page, not a hot path.
- **Tested against the data**: a hand-checked scenario (refunded, expired and held orders, an old
  price, a sale just after midnight IST) and a randomised one compared with an independent count;
  the three views of the money (totals, by day, by section) always add up to the same total. Owner
  only: other organizers get 404, other roles (admins included) 403.

### Step 4: purchase limit per buyer per event

- **The setting.** `maxTicketsPerBuyer` on each event, 1-20, default 6, editable by the organizer at
  any time (it applies to new purchases). It counts live tickets across all of the buyer's orders,
  plus the hold being made. The per-order cap of 6 still applies on top.
- **Checked twice.** At hold time, inside the hold transaction (409 `PURCHASE_LIMIT` with `limit`,
  `owned` and `remaining`), which is race-free because a buyer can have only one active hold per
  event. And again where tickets are issued, inside the Phase 7 settle transaction, because a late
  payment for an expired order can arrive after the buyer bought other seats. Over the limit there,
  the payment is refunded (reason `PURCHASE_LIMIT`) through the existing refund path and outbox, and
  any seats it re-acquired are let go. The settle flow is otherwise unchanged.
- **Why a counter document (`purchaseCounts`).** Two transactions that each count the buyer's
  tickets can both see "0 of 4" and both add 3: under snapshot isolation neither writes anything the
  other reads, so MongoDB sees no conflict (write skew). Every ticket-issuing transaction instead
  updates one counter document per buyer and event, with a conditional increment. Two issuers now
  write the same document: one commits, the other conflicts, re-runs and sees the new count.
  Missing counters are created on first use from the live tickets that already exist.
- **Tested**, including two orders of one buyer settling at the same moment while both also race to
  create the counter: one is `PAID`, the other refunded, every time (10 runs of 3 rounds). Checked
  by mutation: a count-then-check version with no shared document issued 6 tickets against a limit
  of 4 in 3 of 3 runs. A first mutant that still wrote the counter unconditionally did not fail,
  which showed that the shared write, not the condition, is what serializes the transactions.

### Step 5: admin API (applications, roles, support actions, audit, stats)

- **Refund states** are now `PENDING` → `PROCESSING` → `SUCCEEDED`, or `FAILED` (replacing Phase 7's
  `REQUESTED` / `PROCESSED`). `PENDING`: decided and queued in the outbox. `PROCESSING`: Razorpay
  accepted it and is still working (its refund came back `pending`). `SUCCEEDED`: Razorpay reports it
  processed. `FAILED`: Razorpay reports it failed, or the outbox gave up. Every update is conditional
  on the states it may come from, so a late `refund.failed` never undoes a success. The only way
  back is an admin retry (`FAILED` → `PENDING`). Phase 7 tests were updated to the new names and a
  test for `PROCESSING` was added.
- **Whole-order support refund** (`SUPPORT`), in one transaction: tickets cancelled (conditional on
  `VALID`), the buyer's purchase count reduced, the order `REFUNDED` with refund `PENDING`, the
  Razorpay refund and the email queued in the existing outbox, and the audit record. Refused if any
  ticket was scanned. A gate scan racing it writes the same ticket documents, so one wins: either
  the scan is `VALID` and the refund refused, or the refund lands and the scan says `INVALID` /
  `CANCELLED` (tested over 6 rounds). Seats go back on sale and viewers are told after commit.
- **No duplicate refunds**, three ways: an order can move `PAID` → `REFUNDED` only once (two admins
  at once: one 200, one 409, tested); there is one refund job per payment (`dedupeKey`); and the
  worker checks Razorpay's refunds for the payment before creating one. A retry re-queues the same
  job, so a refund Razorpay already took is reused, not repeated (tested).
- **Never zero admins.** Every transaction that grants or removes admin first writes one shared
  `roleGuards` document, then checks that the acting admin is still an admin and that at least one
  admin remains. Two admins demoting each other write different user documents, so without the
  guard both would pass their checks and commit (write skew). With it, one conflicts and re-runs,
  and is refused. Tested over 5 rounds; checked by mutation: without the guard write, both
  demotions succeeded in 3 of 3 runs. Admins cannot change their own role.
- **Staff are existing accounts promoted here**; admins never create accounts or handle passwords.
  Demoting staff removes their event assignments in the same transaction. An organizer application
  is approved only while the applicant is still a buyer, otherwise the whole decision rolls back.
- **Search, filters and pagination** on users (email or name, role), applications (organization or
  applicant, status), orders (order id, buyer email or name, Razorpay order or payment id, including
  extra payments refunded as duplicates, status, refund state, event) and the audit log (action,
  actor, target, date range). Page size at most 50, with a total for the pager. Search text is
  regex-escaped. New indexes support the default sorts and the refund-state filter.
- **Every admin action writes exactly one audit record** (tests count them after each action, and
  check that refused or failed actions write none). Duplicate-payment refund jobs now carry their
  order id, so they appear on the admin order page.
- **Seed**: `admin@demo.test` (demo password) so the admin pages can be tried.

### Step 6: the scanner page (web)

- **The browser only reads.** `/staff/events/:id/scan` sends whatever text the camera (or the manual
  box) found to `POST /scan` and shows the server's verdict: a large green "Valid: let them in" with
  the seat, red "Already used" (with the time, IST) or "Not a valid ticket", amber "Wrong event".
  The verdict is an `aria-live` region and the phone vibrates (short buzz for valid, triple for
  anything else), so staff can keep their eyes on the queue.
- **`html5-qrcode` 2.3.8** (pinned) is the only new dependency, as the spec names it. It sits behind
  one component (`QrScanner.jsx`) and is imported on demand, so it lives in its own chunk: the
  scanner page is 6.7 kB and the library (375 kB) downloads only when a scanner opens; buyers
  never load it. It has had no release since April 2023, which the wrapper keeps swappable.
- **Repeat reads.** The library reports the same code on every video frame. A small filter lets a
  code through once, ignores the same text for 3 seconds, and never delays a different code; a scan
  already in flight blocks the next one.
- **Manual entry** for when the camera cannot start (refused permission, no camera, or plain HTTP
  on a phone): staff read the code with any QR reader app and paste the text. Tickets deliberately
  do not print the code as text (it is a credential, Phase 7), so manual entry is a camera
  fallback, not a fix for a damaged screen.
- **End to end** (`pnpm e2e:gate`, real Razorpay test mode): buy a ticket, log in as the demo staff
  account on a phone-sized screen, open the scanner (no camera in headless Chromium, so the fallback
  shows), enter the code: VALID with the seat; again: ALREADY_USED; an edited code: INVALID; recent
  scans lists all three. The script signs the ticket id with the dev `TICKET_QR_SECRET` itself,
  which is exactly what the QR image contains.

### Step 7: analytics page and the purchase-limit setting (web)

- **`/organizer/events/:id/analytics`**, linked from each published event on "Your events": revenue,
  tickets sold, occupancy and seats on hold as headline figures; revenue per IST day as a
  single-series bar chart (quiet days filled with zeros, since a gap is information; hover or
  keyboard focus shows the day's revenue, tickets and orders; "Show as table" swaps in the same
  numbers); and a per-tier table with a sold / held / available bar for each tier.
- **No chart library.** The bars are a few lines of SVG. The chart is drawn at its container's real
  width (`ResizeObserver`), so 11 px labels stay 11 px on a phone; a fixed `viewBox` scaled down to
  390 px had shrunk them to about 5 px (caught in a phone screenshot).
- **Colours were validated, not eyeballed** (the dataviz palette checker, on the paper surface):
  sold `#1f7a4d`, held `#b07a06`, available as the neutral track. Lightness, chroma, contrast and
  normal-vision separation pass; colour-blind separation of sold/held is 7.8, in the band that is
  allowed only with a second encoding, so "held" also carries the seat map's diagonal hatching, and
  every number is also in a table.
- **Small shares are not rounded away**: 2 of 2,000 seats shows "<1%", not "0%", and 1,999 of
  2,000 shows ">99%", not "100%".
- **"Tickets per buyer"** (1-20, default 6) is a stepper on the event's details step, validated in
  the form with the same bounds as the API. A buyer whose hold is refused for the limit is told how
  many more they can hold; organizer, staff and admin accounts trying to hold seats are told only
  buyer accounts can book.

### Step 8: admin page and "Apply to organize" (web)

- **`/admin`, "Support desk"**, with five tabs: Overview (platform numbers, pending applications,
  failed refunds), Applications, Users, Orders and Audit log. Search, filters and the page number
  live in the URL, so back, refresh and shared links land on the same view; the previous page stays
  on screen while the next loads. `/admin/orders/:id` shows everything support needs (payment,
  refund and its Razorpay id, tickets, webhook summaries, background jobs, audit trail) and only the
  actions that apply to the order's state: release a hold; refund the whole order (hidden, with an
  explanation, once a ticket was scanned); retry a failed refund.
- **Every action opens a reason form first** (`ReasonAction`): nothing is sent until a reason of at
  least 3 characters is written and the action confirmed, and the warning says what will happen
  ("the seats go back on sale", "removed from every event's staff list").
- **"Apply to organize"** (`/apply`, "Organize" in a buyer's menu): one form, then the status of the
  application, the admin's reason if it was rejected, and a way to apply again.
- **A changed role reaches the session without logging out.** The access token carries the role for
  up to 15 minutes, while `/me` reads it from the database, so right after a promotion the page
  already showed "organizer" but organizer API calls got 403 (found by the end-to-end check). The API
  client now treats a 403 `FORBIDDEN` as possibly stale: it refreshes the session once (which
  re-reads the role) and replays the request; a genuine 403 is still a 403 after that one refresh
  (unit-tested, no loop). The apply page's "Go to your organizer account" refreshes first.
- **Navigation by role**: admins see "Admin" and no buyer pages; buyers see "My tickets" and
  "Organize".
- **End to end** (`pnpm e2e:admin`, real Razorpay test mode): a buyer applies, the demo admin
  approves with a reason, the buyer switches to their organizer account; the admin makes another
  account staff; a third buyer pays and the admin finds the order by email and refunds the whole
  order (Razorpay answered "pending", so the refund showed as `PROCESSING`, the new state working
  against the real API); the buyer's order page explains the refund; the audit log shows all three
  actions with their reasons; the admin cannot open buyer pages.

### Phase 8 "done when": status

| Done when                                     | Shown by                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Double scan gives `ALREADY_USED`              | `scan.test.js` (sequential and 10 simultaneous scans); `pnpm e2e:gate` in a real browser                      |
| An unassigned staff member gets `WRONG_EVENT` | `scan.test.js` (also a ticket for another event, even for staff on both events)                               |
| Analytics totals match the data               | `analytics.test.js` (hand-checked scenario and a randomised one against an independent count)                 |
| Every admin action appears in the audit log   | `admin.test.js` counts the records after every action (and none for refused or failed ones); `pnpm e2e:admin` |

### Six further decisions (agreed 2026-11-21)

Made while building Phase 8, beyond the 17 agreed decisions; approved on 2026-11-21, with the
clarifications recorded under each one.

1. **Stale-role refresh in the web client.** A 403 `FORBIDDEN` makes the client refresh the session
   once and replay the request, so a role changed by an admin takes effect at once instead of up to
   15 minutes later. Found by the end-to-end check: a newly approved organizer saw the organizer
   pages but got 403 from them. A genuine 403 is still a 403 after the one refresh.
   _Agreed, clarified:_ exactly one refresh per forbidden response, never a loop (unit-tested), and
   a retry must never repeat an action. Verified: every 403 `FORBIDDEN` is raised either by the role
   middleware, before any handler runs, or inside the role-change transaction, which then aborts,
   so a refused request has changed nothing and its replay cannot do anything twice.
2. **Range of "tickets per buyer": 1 to 20** (default 6, as agreed). The decisions fixed the default
   but not the range. _Agreed, clarified:_ validated in both the web form and the API (Zod schema and
   Mongoose model), default 6.
3. **Manual entry means pasting text from a QR reader app.** Tickets do not print their code as text
   (it is a credential: anyone who types it gets in, so Phase 7 kept it out of JSON and off the
   page), so manual entry helps when this page's camera cannot start, not when a buyer's screen is
   damaged. The alternative would be printing the code under each QR image. _Agreed, clarified:_ QR
   credentials stay hidden as readable text; manual entry through an external QR reader is the
   fallback; the server validates every code, whichever way it was entered.
4. **Scan rate limit default: 120 per minute per staff member** (`RATE_LIMIT_SCANS_PER_STAFF`). The
   decisions said scans are rate-limited but not how much; a busy gate does about one every 2-3
   seconds. _Agreed, clarified:_ the limit counts unsuccessful scans as well as successful ones, so
   forged codes cannot be tried freely. Verified: the limiter runs before the scan is decided (and
   before input validation); a test uses up the limit with forged codes and then gets 429 for a
   genuine ticket.
5. **Applications:** a rejected applicant may apply again, and an account can read its own latest
   application after approval (it is an organizer by then). _Agreed._ Tested both: reapplying after
   a rejection (still one pending application at a time), and an approved organizer reading theirs.
6. **Two new end-to-end scripts** in the testing section: `pnpm e2e:gate` and `pnpm e2e:admin`, both
   against Razorpay's real test mode like `pnpm e2e:purchase`. _Agreed, clarified:_ both are part of
   the standard regression run (spec, Testing; README).

### Known gaps after Phase 8

- **Phone cameras need HTTPS** (localhost is exempt): testing the scanner on a phone over the LAN
  needs a tunnel or manual entry. Production (Phase 10) is HTTPS.
- **`html5-qrcode` has had no release since April 2023.** It is isolated in one component.
- **No offline scanning:** the gate needs a connection; a scan is a server decision by design.
- **Audit records are append-only through the application only**; direct database access could
  still change them (database roles, Phase 10).
- **A refund Razorpay reports as failed after the outbox finished** stays `FAILED` until an admin
  retries it; nobody is notified beyond the Overview's "failed refunds" count (alerts: Phase 10
  metrics).
- **Rate limits** (scans, holds, checkout, login) are per instance until Redis (Phase 10).

**Phase 8 approved on 2026-11-21.**

## Phase 9: agreed requirements (2026-11-21, before planning)

- **Authentication stays email + password.** Google sign-in (sign-up and login, secure linking,
  roles preserved, new Google accounts as buyers) was agreed on 2026-11-21 and **postponed the same
  day**: it is a planned future enhancement, not a Phase 9 requirement. Phase 9 makes no OAuth
  changes, no account linking and no user-model changes; the existing email/password sign-up and
  login and the JWT + rotating refresh-token architecture stay as they are.
- **Google sign-in draft, kept for when it is picked up** (not approved, not built): server-side
  OpenID Connect authorization-code flow with PKCE, state and nonce, ending in the same session
  cookies; ID token verified against Google's keys with the existing JWT library (no new
  dependency); callback through the web app's own origin; no automatic linking to an existing
  email (email/password sign-up does not prove ownership, so auto-linking would allow
  pre-account hijacking), linking only while logged in, unlink only if a password exists;
  optional in development, required in production once enabled.
- **Demo accounts never in production.** Today nothing prevents it: `seed.js` creates
  `admin@demo.test` and the other demo accounts, with the password published in the README,
  against whatever database it is pointed at. The Phase 9 plan fixes this. It also conflicts with
  the Deployment section's public demo event for recruiters, which must then work without demo
  logins (proposal in the plan).

## Phase 9: decisions (agreed 2026-11-21) and plan

The six decisions are listed under Phase 9 in `PROJECT_SPEC.md`. Clarifications given with the
approval, which the build must meet:

1. **Demo accounts:** keep all three production safeguards; do not rely only on `NODE_ENV` (a
   missing or wrong `NODE_ENV` must not let the demo seed reach a production database); match demo
   emails normalized and case-insensitively; never expose demo credentials in production.
2. **Recruiter demo:** no shared recruiter, admin or gate-staff credentials; document how the
   production demo organizer is provisioned privately; never create an organizer with a public or
   default password; built in Phase 10.
3. **Live updates:** logout and role changes invalidate all of the user's existing connections;
   tests cover several simultaneous connections and several devices; reconnection uses the
   current session and permissions.
4. **Webhook limit:** generous per-IP limit for realistic retry bursts, without claiming a
   legitimate retry can never be limited; idempotency, duplicate handling, signature and payment
   verification unchanged; tests for a realistic burst and for rejection.
5. **CSP:** minimum Razorpay allowlist; complete checkout flow tested under the policy; directives
   and domains documented; Phase 10's proxy keeps the same policy.
6. **Review log:** severity, area, evidence, remediation, regression test; fixed vs accepted risk
   vs unresolved.
7. **Tests:** query-plan tests not tied to one plan shape; connection and shutdown tests clean up
   even when an assertion fails; no existing coverage weakened or removed.

**Build order** (one commit each, standard regression run after each): (1) demo accounts;
(2) security review fixes, live-update session rules, webhook limit, CSP; (3) performance;
(4) memory and shutdown; (5) docs and the review log.

### Step 1: demo accounts never in production

- **Three safeguards, each enough on its own** (`lib/demoGuard.js`):
  1. **The demo seed refuses production**, and not only by `NODE_ENV`. It refuses when
     `NODE_ENV=production`; when the database carries the production marker (written by the API at
     every production start, so a database that has ever run in production stays refused even if
     `NODE_ENV` is later missing or wrong); and when the database is not on this machine or the
     Compose `mongo` service, unless `ALLOW_DEMO_SEED_REMOTE=yes` is set for that run (the opt-in
     never overrides the marker). It checks before writing anything.
  2. **The API refuses to start in production** while any demo account exists, naming them and
     saying how to remove them. It marks the database first.
  3. **Sign-up, login and refresh refuse demo emails in production.** Login answers exactly like a
     wrong password (same code, and the password hash is still checked, so the timing matches);
     refresh also revokes the session family; sign-up answers `EMAIL_NOT_ALLOWED` (otherwise
     someone could register `x@demo.test` and stop the next production start).
- **Matching is normalized and case-insensitive:** Unicode NFKC, trimmed, lower case, the domain
  `demo.test` and its subdomains, with or without a trailing dot; look-alikes such as
  `demo.test@gmail.com` or `x@demo.testing.com` are not matched. The database check uses the same
  rule as a case-insensitive pattern, so a hand-inserted `Admin@Demo.TEST` is found.
- **Demo credentials are never shown in production.** The event editor's staff step named the demo
  staff account to every organizer (finding SR-2); it is now development-only, and a production
  build contains neither the demo domain nor the demo password (checked by searching the bundle).
  The seed prints the logins only when it runs, which it cannot do against production.
- **No elevated account with a public or weak password.** `create-user` refuses the published demo
  password and anything under 12 characters for organizer, staff and admin accounts, and refuses
  demo addresses against production (by `NODE_ENV` or the marker). This is also how the Phase 10
  demo organizer will be provisioned privately.
- **Development is unchanged:** the demo accounts still seed and log in locally (tested).
- **Tested** (`demoGuard.test.js`, 11 tests): the matching rules; the seed refused by
  `NODE_ENV`, by the marker with `NODE_ENV` unset or `development`, and for a remote database;
  start-up refused with a hand-inserted mixed-case demo account; production login, sign-up and
  refresh refused while real accounts work; the `create-user` rules. Checked by mutation: without
  the refresh guard, a demo session refreshed in production (200).

### Step 2: security review fixes, live-update sessions, webhook limit, CSP

Findings SR-5 to SR-20 are in `docs/security-review.md` (severity, evidence, remediation, test,
status). How the agreed decisions were built:

- **Live updates follow the session (decision 3).** Access tokens carry `sid`, the refresh-token
  family, i.e. the session. The Socket.io handshake checks the token, then the database: session still
  open, role as held now. Logout, a replayed refresh token and a demo session in production end the
  whole session (`endedAt` on all its refresh tokens; a rotation sets only `revokedAt` on the old one)
  and close all the user's connections on every device; so do an admin role change and an approved
  organizer application, after commit. The server closes them with a disconnect packet, which works
  across instances with Phase 10's Redis adapter; Socket.io does not reconnect after that by itself,
  so the web client does (250-1000 ms random pause) and the new handshake decides afresh. A revocation
  landing while a handshake is mid-check is caught by a per-user generation number. Tokens issued
  before this step have no `sid`: their sockets connect anonymously and the browser refreshes once,
  so after deploy each open tab reconnects as itself within a refresh. HTTP routes are unchanged (the
  Phase 8 rule: a role change reaches HTTP at the next refresh).
- **Per-IP connection cap:** `SOCKET_MAX_CONNECTIONS_PER_IP` (default 50), counted per transport
  connection, IP worked out by Express's own `TRUST_PROXY` logic (`lib/clientIp.js`).
- **Webhook limit (decision 4):** `RATE_LIMIT_WEBHOOK_PER_IP` (default 600 per minute), before the body
  is read and before the signature check; 429 with `Retry-After`. Sized for a flash sale: 600 is
  200 payments a minute at three events each from one Razorpay IP, before any retries. The test burst
  is 180 simultaneous deliveries. Verification, idempotency and duplicate handling unchanged.
- **CSP (decision 5):** `apps/web/securityHeaders.js` is the one definition; `vite preview` serves
  it for the production build and Phase 10's proxy must serve the same. External origins:
  `checkout.razorpay.com` (script) and `api.razorpay.com` (frame) only. Inline styles had to be
  allowed for Checkout (its iframe stays hidden otherwise); Razorpay's telemetry beacon is blocked and
  payment works without it. Directive table in SR-8. The four browser runs pass against the
  production build with the policy enforced:
  `pnpm preview:web`, then `BASE_URL=http://localhost:4173 E2E_REQUIRE_CSP=1 node e2e/purchase.mjs`
  (and `gate`, `admin`, `realtime`). The preview proxies `/api` and `/socket.io` to `VITE_API_URL`,
  and `CORS_ORIGIN` must include `http://localhost:4173` for its socket handshake.
- **Production bundle check, automated:** `apps/web/test/productionBuild.test.js` builds the bundle on
  every `pnpm test` and fails on demo addresses, the demo password, server secrets from `.env`,
  source maps, inline scripts or inlined fonts. It caught SR-9 on its first run.
- **Other fixes:** body-parser errors are 4xx (SR-10), HS256 only (SR-11), `no-store` and a
  deny-everything CSP on API answers (SR-12), refresh rate limit `RATE_LIMIT_REFRESH_PER_IP`
  (default 60, SR-13), logout by access token's session (SR-14), CORS list trimmed (SR-15).
- **Route review:** `test/routeAccess.test.js` lists all 47 routes and who may call them; it fails
  when a new route is not classified, and checks 401 anonymous, 403 for every excluded role (96
  checks) and 404 across owners.
- **Tests added:** `routeAccess.test.js` (5), `security.test.js` (13), `liveSessions.test.js` (15),
  web `socket.test.js` (3), `productionBuild.test.js` (8). The test helper `userWithAuth` now opens a
  real session (refresh-token family) so its tokens carry `sid` like the API's own; no existing test
  was changed or removed.
- **Mutation check:** each safeguard was removed in turn, its test file run, and the code restored.
  All 26 were caught: webhook rate limit; HS256 pin; body-parser 4xx mapping; API `no-store`; API
  CSP; refresh rate limit; Secure cookies in production; logout limited to the caller's own session;
  logout, role change and approval each closing connections; the handshake's database session check;
  the handshake race guard; the per-IP cap; the cap trusting `X-Forwarded-For` only behind a proxy;
  rotation not counting as an ended session; the scan route's role check; order ownership; event
  ownership; the demo hint being dev-only; no source maps; fonts not inlined; the preview serving the
  headers; `connect-src` kept minimal; `script-src` kept strict; the web client reconnecting after a
  server close. The first run missed the rotation case (the test only looked after a refresh had
  finished); a test for the in-between state was added and now catches it.

### Step 3: performance

Findings PF-1 to PF-7 (severity, measurements, remediation, tests) are in `docs/security-review.md`.

- **How queries were reviewed:** by measurement, not by reading 156 call sites. `pnpm --filter
@ticketing/api query-audit` runs the whole suite with Mongoose's debug hook recording every query
  (tagged with the `src/` line that sent it; the tests' own queries are left out), then asks MongoDB
  to plan each distinct shape and lists collection scans and in-memory sorts.
  `pnpm --filter @ticketing/api query-bench` measures the fixed queries before and after on
  production-like volumes. Both are tools, not part of `pnpm test`.
- **Query-plan test (clarification 7):** `test/queryPlans.test.js` drives every flow through the real
  routes and services (browse, sign-in, hold, Checkout callback, webhook and its duplicate, sweeper,
  reconcile, scan, organizer pages, the admin desk, refund and refund webhook, the outbox) and
  requires every query to read through an index and none to sort in memory, except the accepted
  ones (PF-6, PF-7), which it names. It walks the whole winning plan and asks only whether a
  `COLLSCAN` or a `SORT` stage appears, so it does not depend on one plan shape (FETCH over IXSCAN,
  EXPRESS_IXSCAN, IDHACK, OR, SUBPLAN and SBE plans all pass). A new query without an index fails it.
- **Partial indexes:** a `{ $type: "string" }` partial index is used only by a query that repeats
  the condition, so lookups say `onStringIndex(value)` (`lib/db.js`). Measured in MongoDB 7.0:
  `{ k: "x" }` scans, `{ k: { $eq: "x", $type: "string" } }` uses the index, and so does `{ k: "x" }`
  on an index partial on `{ $gt: "" }` or `{ $exists: true }`. The unique indexes keep their filter
  (changing it means dropping a uniqueness guarantee for a moment); new non-unique partial indexes
  use `$exists`, which plain equalities match.
- **Index changes:** `_id` appended to the list indexes; new `{ eventId, y, x }` on seats,
  `{ status, createdAt, _id }` on orders, `{ createdAt, _id }` on applications, and three support
  indexes (webhook events by order, outbox jobs by order, orders by payment). The replaced indexes are
  dropped at start-up (`SUPERSEDED_INDEXES` in `lib/db.js`; only non-unique ones, after the new ones
  exist; a concurrent drop by another instance is ignored), so existing databases do not keep
  paying for both. Orders now carry 12 indexes; each order is written a handful of times and an
  update touches only the indexes on the fields it changes.
- **Other:** platform stats count per known value from indexes instead of `$group` over every
  document; live tickets are counted from the live-ticket index (by hint: the query names no indexed
  field); an unfiltered list's total is the collection's own count.
- **Not changed, on purpose:** `getVisibleEvent` and the auth lookups return Mongoose documents
  (one document each, microseconds); `.lean()` would drop schema defaults, and events created before
  Phase 8 rely on the default `maxTicketsPerBuyer`. Every multi-document read already used
  `.lean()` and a projection, and every list is bounded (pages of at most 50, 6 seats per order,
  5,000 seats per event, 50 staff per event, user lookups for search capped at 200).
- **The 1,000-connection test** is in step 4 (memory and shutdown), with the shutdown tests.
- **Tests added:** `queryPlans.test.js` (5). 19 fixes mutation-checked (each undone in turn; the
  test failed every time).

### Step 4: memory and shutdown

Findings MS-1 to MS-5 are in `docs/security-review.md`.

- **One start-up and shutdown:** `src/lifecycle.js` `startApi({ env, razorpay?, mailer? })`. Both
  `server.js` and `dev-memory.js` start through it (dev now also connects Redis when `REDIS_URL` is
  set, like production). `stop()` is idempotent, runs every step even if one fails, and returns the
  failures; the order (workers, then Socket.io and HTTP, then the database, mailer and Redis) means
  no in-flight request loses its database.
- **No readiness flag during the drain:** `server.close()` refuses new connections at once and
  closes idle keep-alive ones, so a proxy fails over to another instance immediately; a "draining"
  `/readyz` would only matter with a delay before closing, which nothing needs yet. Phase 10's Caddy
  retries another upstream on a refused connection.
- **Request timers:** Razorpay calls use an `AbortController` timer cleared when the answer is in,
  not `AbortSignal.timeout()`, which lives for the full 10 s.
- **Per-connection state** is released on disconnect, including the join budget (`forget`).
- **Login limiter keys** are a hash of the email (same budget, half the memory at the cap).
- **Tests:** `lifecycle.test.js` (3) and `liveScale.test.js` (1,000 connections). Timer leaks are
  found with `async_hooks` (every `Timeout` whose creation stack passes through `src/` must be gone
  after `stop()`); TCP servers and sockets with `process.getActiveResourcesInfo()`; heap with forced
  garbage collection. 14 cleanups mutation-checked; the first run missed "a second stop() starts a
  second shutdown", so the test now calls `stop()` again during the drain and requires the same
  promise.
- **Open:** MS-5 (retention of finished outbox jobs and webhook records) waits for your decision.

### Phase 9: nine decisions and retention, agreed 2026-11-22 with clarifications

Step 4 was approved on 2026-11-22. The nine decisions proposed in steps 2 and 3 were approved the same
day, subject to these clarifications, and how each was met:

1. **CSP:** inline styles only where Razorpay needs them; never `'unsafe-inline'` for scripts. Built:
   `style-src 'self'` everywhere, `'unsafe-inline'` styles only in documents loaded at `/orders/:id`
   (the only page that opens Checkout); scripts strict on every page (SR-26).
2. **Razorpay tracking stays blocked; requests needed for checkout and payment are kept.** Built:
   telemetry blocked; checkout and payment verified end to end under the policy. Found on
   2026-11-22: a risk-detection script now requested on some loads, blocked, not needed in test mode;
   left for your decision (SR-21).
3. **Rate limits as proposed, plus per-session or per-account protection for refresh; account for
   shared IPs.** Built: refresh failures 60/min per IP (successes do not count), 10/min per session,
   30/min per account; live connections 50 anonymous per IP, 20 per account, 1,000 per IP in all;
   webhooks 600/min per IP (SR-23, SR-24).
4. **Every authenticated request verifies the session is still active; revoked sessions lose their
   live connections.** Built: `isSessionOpen` on every authenticated request and every handshake;
   every ending of a session closes the user's connections (SR-22).
5. **Security headers documented (exact headers, purpose, tests); HSTS only in HTTPS production.**
   Built: the reference table in `docs/security-review.md`, enforced exactly by a test; HSTS only on
   HTTPS answers in production (SR-25).
6. **Demo hint development-only, never in production builds.** Built: `MODE === "development"`, the
   bundle check on every test run, and `vite build` refuses any other mode (SR-27).
7. **`_id` appended only where needed for deterministic pagination or sorting.** Built: two step-3
   suffixes removed; a test requires a `{ field, _id }`-sorted query through every remaining one
   (PF-8).
8. **New indexes: verify real query-plan gains and weigh write and storage cost.** Built: measured
   (below and PF-1 to PF-4); all kept.
9. **Partial indexes: query predicates must match the index conditions.** Built: a test requires every
   partial index to be read by the queries it is for; it found the hold replay, now fixed (PF-8).

**MS-5, record retention (decided):** completed background jobs deleted after 90 days; failed jobs
kept until resolved; webhook summaries deleted after 90 days; compact webhook event-id records kept
permanently so an old retry is never processed as new; financial payment and refund records under a
separately defined policy; no unnecessary personal or payment data kept. Built as described under
step 5.

Also preserved, as asked: Razorpay payment verification, webhook signature validation, idempotency,
and all Phase 7 and Phase 8 behaviour (their tests unchanged and passing).

### Step 5: the clarifications, retention, docs and the review log

- **Sessions (clarification 4):** the session check moved into `middleware/auth.js`
  (`isSessionOpen`) and runs on every authenticated and optionally-authenticated request; the
  live-update handshake uses the same function. The refresh-token index became
  `{ familyId, endedAt }` (the old `{ familyId }` is dropped at start-up): measured with a week of
  rotations (670 tokens in a family), an open session 1.3 ms and an ended one 1.1 ms (3.1 ms and 670
  documents fetched without `endedAt`).
- **Refresh limits (clarification 3):** the refresh service looks the token up before rotating it and
  calls `beforeRotate({ sessionId, userId })`, where the route applies the per-session and per-account
  limits; a refusal (429, `Retry-After`) leaves the token unused. The per-IP budget counts failures
  only: `peek()` before the work, `hit()` after a 401.
- **Live connections and shared IPs:** classification at the handshake from the token signature
  (synchronous, no database), so the count happens in the same tick as the check (no overshoot).
- **CSP narrowing (clarification 1):** a page's policy is fixed when the document loads, so the order
  page is always its own document: the hold redirect and the "go to your hold" link are full page
  loads, and the order page reloads itself if reached by a client-side route change
  (`lib/checkoutDocument.js`, using the navigation timing entry for the document's own URL). The
  preview server picks the policy by path (a Vite plugin); Phase 10's Caddy must use the same rule.
- **Index review (clarifications 7 to 9):** the query-plan test now reads the index name from each
  plan and checks the two rules; write and storage cost measured with `query-bench`: for 50,000
  orders the index set takes 15.7 MB against 10.5 MB before step 3 (about 105 bytes per order),
  inserts 1,645 ms against 1,608 ms (2%), status updates within noise; each support index costs
  0.7 to 1.4 MB per 50,000 documents and turns a 157-173 ms collection scan into a 1 ms lookup.
- **Retention (MS-5):** `ttl_done_jobs` (TTL, partial on `DONE`) for outbox jobs; `processedwebhooks`
  for permanent event ids (written in the settlement transaction); an hourly purge of webhook
  summaries older than 90 days that records ids before deleting (`lib/retention.js`); stored job
  errors redacted. Orders and the audit log are untouched.
- **Timings vary with the machine's load:** the 1,000-connection test connected in 1.5 s on
  2026-11-21 and 3.5-3.8 s on 2026-11-22, the committed step 4 code included (measured both ways), so
  the change is the machine's, not the code's. The test asserts structure, not speed.
- **Tests added in step 5:** `security.test.js` +11 (sessions, refresh budgets, exact headers,
  HSTS), `liveSessions.test.js` +5 (shared IPs), `retention.test.js` (9), `queryPlans.test.js` +4
  (index design), web `checkoutDocument.test.js` (3) and `productionBuild.test.js` +2. Two existing
  tests were adjusted to the agreed rules, with their assertions kept or made exact: `roles.test.js`
  (a database-free unit test of the role rule) now injects an "open" session check; the header test's
  HSTS assertion is now "absent outside production HTTPS", with a new test for where it is present.
- **Mutation check:** 27 safeguards from this step removed in turn, all caught.

### Step 5 review: four decisions (2026-11-22)

Step 5 (`7adcfe6`) was approved on 2026-11-22, subject to closing four decisions. Where each stands:

1. **SR-21, Razorpay's risk-detection script: keep it blocked.** `*.razorpay.com` is not allowed.
   The reasons are documented, and it is reconsidered only after live-mode testing and Razorpay's
   confirmation of why it is needed, what data it collects and exactly what CSP it needs.
   **Recorded:** SR-21 in `docs/security-review.md` (reasons, the accepted risk, both conditions),
   the spec's Security section, and the comments in `securityHeaders.js` and `e2e/csp.mjs`. No
   policy change was needed: the script was already blocked, and `productionBuild.test.js` already
   requires exactly the two Checkout origins and no wildcard.
2. **Financial records retained.** Orders, payments, refunds and the financial audit log are kept,
   with no automatic deletion. A formal retention period must be set before production operation,
   based on the applicable legal and accounting requirements. The 90-day policy for completed
   background jobs and webhook summaries stays. **Recorded** in the spec (Security) and MS-5.
   **Tested:** automatic deletion (TTL indexes) exists only on sessions, holds and `DONE` jobs (new
   test, mutation-checked). **Found while checking:** MS-7 (below).
3. **Shared-IP login and sign-up limits.** Assessed below. Avoiding any weakening of brute-force
   protection needs additions to the proposal, so, as you asked, they are explained here first.
   Nothing has changed.
4. **`processedWebhooks` design approved.** The event id is unique, it is stored atomically with
   the payment's processing, and duplicate protection survives the summary's deletion. It was built
   this way in step 5, and **4 new tests** in `retention.test.js` now prove each point (listed under
   MS-5 in the review log). Two mutations were caught. The spec entry is marked agreed.

#### Proposed for approval: shared-IP login and sign-up limits (SR-28)

> **Decided 2026-11-22:** R1, R2, R3, R6 and R7 approved as proposed below; R4 approved with
> modifications; R5 rejected as proposed. The revised R4 and R5 are in "SR-28 and MS-7: decisions
> and the revised plan", at the end of this file.

**Can it be done without weakening brute-force protection?** Yes, but not by raising the per-IP
limit to 60 on its own. What each attack gets with today's limits, with the proposal as written,
and with the additions below:

| Attack or use                                             | Today                  | 60 per IP + per-email failures only | With R1 to R7                         |
| --------------------------------------------------------- | ---------------------- | ----------------------------------- | ------------------------------------- |
| One account guessed from one IP                           | 10 a minute (14,400/d) | depends on the per-email numbers    | 5, then 1-15 min blocks: about 100/d  |
| One account guessed from many IPs                         | 10 a minute (14,400/d) | depends on the per-email numbers    | 20, then the same blocks: about 120/d |
| One password tried on many accounts from one IP           | 20 a minute            | 60 a minute                         | 20 failures a minute (as today)       |
| Registered emails found through sign-up from one IP       | 20 a minute            | 60 a minute                         | 20 a minute (as today)                |
| Accounts created from one IP                              | 20/min, 1,200 an hour  | 60/min, 3,600 an hour               | 20/min, 200 an hour                   |
| Keeping someone else's account locked                     | 10 attempts a minute   | depends on the per-email numbers    | about 4 an hour; not their own device |
| 60 people behind one IP signing in within the same minute | 20 get in, 40 wait     | all get in                          | all, while fewer than 20 mistype      |

The proposal, numbered so each item can be approved, changed or dropped:

1. **R1. Per IP: 60 login and sign-up requests a minute** (`RATE_LIMIT_AUTH_PER_IP` 20 → 60), as
   you proposed.
2. **R2. Per IP: 20 failures a minute** (new). A failure is a wrong email or password at login, or
   a sign-up refused because the email is taken. Checked before the work, counted after the failure
   (like refresh failures, SR-23). Why: password spraying and sign-up enumeration from one IP stay
   at exactly today's ceiling, while a shared IP keeps its 60 a minute as long as fewer than 20 of
   those requests fail.
3. **R3. Per account and IP: progressive blocks on failures** (new; replaces
   `RATE_LIMIT_LOGIN_PER_EMAIL`, which counts successes too and never escalates). 5 failures are
   free, then a 1-minute block. Each failure after a block doubles it: 2, 4, 8, then 15 minutes at
   most. A successful login from that IP clears it; 24 hours without a failure forgets it.
4. **R4. Per account, all IPs: the same blocks after 20 failures** (new). This bounds guessing one
   account from many IPs at about 120 a day, against 14,400 today. Cleared by a successful login;
   forgotten after 24 hours without a failure.
5. **R5. Known devices (recommended).** A browser that has logged in to the account before carries
   a signed, httpOnly cookie for that account (path `/api/v1/auth`, key derived from
   `JWT_ACCESS_SECRET`, no new secret). R4 does not block it, and its R3 counter is per device
   instead of per IP. Without R5, anyone can keep an account blocked for up to 15 minutes at a time
   with about 4 failed attempts an hour (today it takes 10 a minute). With it, the owner's usual
   browser still gets in during an attack.
6. **R6. Sign-up.** Per IP, 20 a minute and 200 an hour (new): mass sign-up from one IP stays at
   today's rate per minute and drops to a sixth per hour. A class of 60 signing up together waits up
   to about two minutes. Per email, 5 an hour (new; a person needs one or two). Both count inside
   R1's 60, and a taken email also counts towards R2.
7. **R7. Answers stay generic.** A wrong email, a wrong password, an unknown account and a demo
   account in production all stay one 401 `INVALID_CREDENTIALS`. Every block is the same 429
   `RATE_LIMITED` with `Retry-After`, whichever limit fired and whether or not the account exists:
   failures are counted the same way for addresses with no account. A blocked attempt is refused
   before the password check and is not counted as a failure, so retrying during a block neither
   extends it nor reveals anything. "Progressive delays" means blocks, not slowed answers: holding
   requests open would let an attacker tie up connections.

**Memory:** the R3 and R4 counters are kept under hashed keys and bounded at 100,000 keys each, as
MS-4 does (about 25 MB each at the cap). A flood of new keys could evict a block early; R1 bounds how
fast one IP can add keys, and Phase 10's Redis (SR-20) removes the cap.

**Tests, with a fake clock, each mutation-checked:**

- 60 people behind one IP log in within a minute, 10 of them after one typo, and all get in.
- An attacker behind that IP guessing one account is blocked after 5 failures, and the blocks grow
  1, 2, 4, 8, 15 minutes. The other 60 on that IP, and the owner from elsewhere, still get in.
- The same account guessed from 25 IPs is blocked for every unknown device after 20 failures. The
  owner's known browser still gets in (R5).
- Spraying from one IP stops at 20 failures a minute.
- A successful login clears the counter.
- A blocked attempt with the right password is refused and does not extend the block.
- Status, body and `Retry-After` are the same for real and made-up accounts.
- The sign-up limits work per IP (minute and hour) and per email, and a taken email counts towards
  R2.
- Memory stays bounded at the key cap.

#### Proposed for approval: duplicate-payment refunds recorded on the order (MS-7)

> **Decided 2026-11-22:** F1 approved, F2 rejected. The F1 design is in "SR-28 and MS-7: decisions
> and the revised plan", at the end of this file.

- **F1 (recommended).** Orders gain `extraPayments: [{ providerPaymentId, amountCents, method,
capturedAt, refund: { reason: "DUPLICATE_PAYMENT", status, providerRefundId, requestedAt,
processedAt } }]`.
  - It is written in the same `settle` transaction that queues the refund, once per payment id.
  - The refund job and the refund webhooks update it with the same forward-only states as the
    order's own refund (`PENDING` → `PROCESSING` → `SUCCEEDED`, or `FAILED`).
  - A partial index on `extraPayments.providerPaymentId` serves the refund webhooks.
  - Support's order page reads it from the order.
  - It is kept with the order, so decision 2 covers it.
  - Spec change: the `orders` model and one index.
- **F2 (alternative).** Keep `DONE` refund jobs (the TTL would then apply only to email and
  reconcile jobs) and store the refund id and state on the job. This is smaller, but it turns the
  work queue into a financial record and changes the agreed 90-day policy for completed jobs.
- **Tests for F1:**
  - A duplicate payment's refund is on the order from the moment it is decided, and its state
    follows the job and the webhooks.
  - After the job and the summaries are deleted, the order still shows both the payment and the
    refund.
  - No second refund is made.
  - The order's own payment, status and tickets are unchanged.

### SR-28 and MS-7: decisions and the revised plan (2026-11-22)

**Decided on 2026-11-22:**

- **SR-28.** R1, R2, R3, R6 and R7 approved as proposed. R4 approved with modifications: keep
  account-wide protection after 20 failures across IPs; never lock or disable an account
  permanently; progressive restrictions on further attempts, with a reasonable maximum; a reliable
  password-reset and account-recovery path, so legitimate users can recover access; attackers must
  not be able to cause indefinite lockouts. R5 rejected as proposed: a known-device cookie must not
  bypass account-wide limits entirely. It may be a trusted-device signal that reduces friction or
  influences risk evaluation, but must never bypass authentication, session revocation or
  server-side controls. Trust must be established through a secure authenticated process, and a
  copied or stolen cookie must not become a permanent bypass. Tests must cover password spraying,
  distributed guessing, account-lockout abuse, shared-IP users, trusted-device misuse and account
  recovery.
- **MS-7.** F1 approved, F2 rejected. Extra payments and their refunds are recorded on the order,
  keeping Razorpay payment and refund ids, amounts, states and timestamps, and the link between the
  original payment, the duplicate and its refund. Refund processing stays idempotent, and duplicate
  webhooks and retried jobs cannot cause a duplicate refund. No unnecessary personal data or payment
  credentials are stored.
- **Workflow.** Specs updated and the plan presented before any code. Building starts once the final
  R1 to R7 design is approved: one commit per step, the full regression run after each, all Phase
  7 and Phase 8 payment, refund, session and audit behaviour preserved. Phase 9 ends with these
  changes; no Phase 10 work.

**Status: the designs below await approval. Nothing is built.**

#### Final R1 to R7 design (for approval)

R1, R2, R3, R6 and R7 are as approved. R4 and R5 are revised.

1. **R1. Per IP: 60 requests a minute** across login, sign-up and the two password-reset routes
   (`RATE_LIMIT_AUTH_PER_IP` 20 → 60).
2. **R2. Per IP: 20 failures a minute.** A failure is a wrong email or password, a sign-up with an
   email that is already taken, or an invalid password-reset link.
3. **R3. Per account and IP: progressive restrictions.** 5 failures are free, then a 1-minute
   restriction, doubling with each further failure (2, 4, 8, then 15 minutes at most). A successful
   login from that IP clears it, and 24 hours without a failure resets it. Replaces
   `RATE_LIMIT_LOGIN_PER_EMAIL`.
4. **R4. Per account, all IPs: progressive restrictions, never a lockout.**
   - One failure count per account, from every source. From 20 failures, password logins from
     browsers not trusted for the account are restricted, 1 minute doubling to 15 minutes at most.
     From 50 failures, trusted browsers (R5) are restricted too, on the same steps.
   - Never permanent: nothing is stored on the account, no one has to unlock it, and each
     restriction ends after at most 15 minutes. The count is cleared by a successful login or a
     completed password reset, and is reset after 24 hours without a failure.
   - Only new password logins are restricted. Existing sessions (refresh tokens, 7 days), logout and
     password reset are not.
   - **Recovery: password reset by email** (new).
     - `POST /auth/password/forgot { email }` always answers 202 with the same message ("if an
       account uses this address, we have emailed a link"). It is limited to 3 an hour per email
       (this also bounds email bombing) and 30 an hour per IP, within R1. Login restrictions do not
       apply to it.
     - For a real account (not a demo account in production), a `passwordResets` record and an
       email job are written in one transaction. The email job makes the token when it sends: 32
       random bytes, of which only the SHA-256 hash is stored, valid for 30 minutes, single use. A
       newer request replaces an older one. The raw token is never stored: not in the record, not
       in the job.
     - The link is `WEB_URL/reset-password#token=…`. In the fragment, the token is never sent to a
       server, never logged and never in a Referer header. The page posts it in the request body.
     - `POST /auth/password/reset { token, password }` uses the token atomically (once). Then:
       - one transaction sets the new password (the same rules as sign-up) and ends every session
         of the account;
       - after the commit: every live connection of the account is closed, its trusted devices are
         revoked, its R3 and R4 counts are cleared, and a "your password was changed" email is
         queued;
       - this browser is signed in with a new session and a new trusted device.
     - An invalid, expired or used link gets one generic 400 and counts towards R2.
     - Web: a "Forgot your password?" link on the login form, and pages `/forgot-password` and
       `/reset-password`, both under the strict CSP.
   - Admins still never set passwords (Phase 8 decision 3). Recovery needs access to the account's
     email, so an address mistyped at sign-up cannot recover (there is no email verification;
     limitation).
5. **R5. Trusted devices: a signal, never a bypass.**
   - **Trust is established only by a successful authentication:** a password login that passed
     every limit and the password check, a sign-up, or a completed password reset.
   - **The cookie:** httpOnly, Secure in production, SameSite=Strict, path `/api/v1/auth`, holding
     a random 256-bit token. The server stores only its SHA-256 hash, with the user, the session it
     was issued with, `expiresAt` (30 days from issue, never extended) and `revokedAt`. At most 10
     per account: the oldest is revoked first. Expired records are deleted by a TTL index.
   - **What it changes, only on a password login to that same account:** R3 is counted per trusted
     device instead of per IP, so other people's failures behind a shared IP do not restrict the
     owner's browser. R4 restricts it from 50 failures instead of 20.
   - **What it never changes:**
     - the password check;
     - R1 and R2 (the per-IP limits still count it);
     - R4's 50-failure ceiling, which applies to every device;
     - sessions (it cannot create, extend or restore one);
     - session revocation, CSRF, role checks or any other server-side check.

     Nothing but password login reads it.

   - **A copied or stolen cookie expires on its own:**
     - each successful login from the browser replaces it, so a copy stops working at the owner's
       next login;
     - it is revoked when the session it was issued with is ended as stolen (a replayed refresh
       token) and at a password reset (all of the account's trusted devices);
     - it expires after 30 days whatever happens.

     Until then it gives at most the trusted allowance: 5 guesses per device, then restrictions,
     within the account's 50.

   - Logout does not revoke it: it records "this browser has signed in before", not a session.
6. **R6. Sign-up:** per IP 20 a minute and 200 an hour; per email 5 an hour; within R1. A taken email
   counts towards R2.
7. **R7. Answers stay generic.**
   - One 401 `INVALID_CREDENTIALS` for every failed login, and one 429 `RATE_LIMITED` with
     `Retry-After` for every restriction, the same for real and made-up accounts. Counts are kept
     per hashed email whether or not an account exists.
   - The forgot-password answer is always the same.
   - A restricted attempt is refused before the password check and is not counted.
   - Restrictions refuse; they never slow answers down.

**Counted before the password is checked.** R2, R3 and R4 count an attempt as a failure in the same
synchronous step as their check, before the password check, and a success then takes it back. So
100 guesses sent at the same moment cannot all slip past a budget of 5 while the first ones are
still being checked. (Per instance until Phase 10's Redis does the same atomically, SR-20.)

**How this stops brute force:**

| Attack                                         | Bound                                                                                          |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| One account from one IP                        | R3: 5, then 1 to 15 minute restrictions: about 100 guesses a day (today 14,400)                |
| One account from many IPs                      | R4: 20 across all IPs, then restrictions: about 120 a day (today 14,400)                       |
| One account with a stolen trusted cookie       | R4's 50 applies to it too: about 150 a day at most, and only until the cookie stops working    |
| One password tried on many accounts (spraying) | R2: 20 failures a minute per IP (today's ceiling)                                              |
| Spraying from many IPs                         | Not stopped by per-IP limits, as today (limitation; the defence is password strength)          |
| Guessing a reset link                          | 256-bit tokens, 30 minutes, single use; failures count towards R2                              |
| Finding registered emails via login or reset   | Not possible: identical answers. Sign-up still shows it (SR-16, accepted), at R2's 20 a minute |

**How this stops attacker-induced lockouts:**

1. **No lockout state.** Restrictions are temporary (15 minutes at most each), apply only to new
   password logins, and are forgotten after 24 hours without a failure. An attacker cannot touch the
   owner's existing sessions.
2. **Hammering does not help.** Restricted attempts are refused and not counted. After the 20th
   failure an attacker adds at most one counted failure per restriction, so keeping untrusted
   logins restricted takes about 4 attempts an hour, and getting from 20 to 50 (where trusted
   browsers are restricted too) takes about 7 hours of continuous effort.
3. **The owner's own browser keeps working** through the untrusted restriction (R5).
4. **Recovery always works.** Password reset is never restricted by failed logins. Completing it
   clears the counts, ends any other session, revokes old trusted devices and signs the owner in on
   a newly trusted browser. The attacker then has to start again from zero, and the owner's browser
   is trusted. At worst, an attacker can make the owner use the reset email. They can never keep
   the owner out.

**Settings:**

| Setting                              | Default |
| ------------------------------------ | ------- |
| `RATE_LIMIT_AUTH_PER_IP`             | 60      |
| `RATE_LIMIT_AUTH_FAILURES_PER_IP`    | 20      |
| `LOGIN_FREE_FAILURES_PER_ACCOUNT_IP` | 5       |
| `LOGIN_FREE_FAILURES_PER_ACCOUNT`    | 20      |
| `LOGIN_FREE_FAILURES_TRUSTED`        | 50      |
| `LOGIN_RESTRICTION_FIRST_SEC`        | 60      |
| `LOGIN_RESTRICTION_MAX_SEC`          | 900     |
| `LOGIN_FAILURES_FORGET_HOURS`        | 24      |
| `RATE_LIMIT_SIGNUP_PER_IP`           | 20      |
| `RATE_LIMIT_SIGNUP_PER_IP_HOURLY`    | 200     |
| `RATE_LIMIT_SIGNUP_PER_EMAIL_HOURLY` | 5       |
| `RATE_LIMIT_RESET_PER_EMAIL_HOURLY`  | 3       |
| `RATE_LIMIT_RESET_PER_IP_HOURLY`     | 30      |
| `PASSWORD_RESET_TTL_MIN`             | 30      |
| `TRUSTED_DEVICE_TTL_DAYS`            | 30      |
| `TRUSTED_DEVICES_PER_ACCOUNT`        | 10      |

`RATE_LIMIT_LOGIN_PER_EMAIL` is removed (replaced by R3).

**Tests (fake clock; each safeguard mutation-checked):**

- **Password spraying:** one IP trying one password on 100 accounts is refused after 20 failures in
  a minute, and its other requests count towards R1. From 30 IPs, each IP gets at most 20 (the
  documented limitation, stated by the test).
- **Distributed guessing:** one account from 25 IPs: untrusted logins are restricted after 20
  failures with the 1/2/4/8/15-minute steps, and no more than one counted guess per restriction.
  100 simultaneous guesses against a fresh account: at most 5 per IP and 20 in all are checked.
- **Account-lockout abuse:** an attacker driving the account past 20:
  - the owner's existing session keeps working;
  - the owner's trusted browser still logs in;
  - restrictions never exceed 15 minutes and end on their own;
  - hammering during a restriction does not extend it;
  - after 50, trusted browsers are restricted too, but password reset still works and signs the
    owner in;
  - counts are forgotten after 24 hours;
  - no account field changes.
- **Shared-IP users:** 60 people behind one IP log in within a minute, 10 of them after one typo,
  and all get in. An attacker behind that IP guessing one account is restricted while the others,
  and the owner elsewhere, are not.
- **Trusted-device misuse:**
  - the cookie never logs in without the password, never refreshes or creates a session, and is
    not accepted for another account;
  - a forged or random value counts as untrusted, with the same answers;
  - a copy stops working after the owner's next login, after a password reset, after the session
    it came with is ended as stolen, and after 30 days;
  - trusted browsers still count towards R1 and R2 and are restricted at 50;
  - the eleventh device revokes the oldest;
  - it is issued only on a successful login, sign-up or reset, never on a failed attempt.
- **Account recovery:**
  - the same answer for real and made-up addresses, and an email only for real ones;
  - no raw token in the database or the job;
  - the link uses the fragment;
  - single use, 30-minute expiry, a newer request replaces an older one;
  - an invalid link counts towards R2;
  - 3 an hour per email and 30 an hour per IP;
  - reset during an R4 restriction works, clears the counts, ends the old sessions and closes their
    live connections, revokes trusted devices, signs in and sends the "password changed" email;
  - no email for a demo account in production.
- **Generic answers (R7):** status, body and headers are the same for real and made-up accounts,
  for every restriction and for forgot-password.
- **Unchanged:** the existing auth, session, refresh, demo-guard and security tests pass unmodified.
  The TTL test's agreed list gains the two new collections (spec change 7 below).

#### MS-7, F1 design (approved; details for review)

- **On the order:** `extraPayments`, one entry per extra payment, written once:

  ```text
  { providerPaymentId, settledPaymentId, amountCents, currency, method, capturedAt, detectedAt,
    refund: { reason: "DUPLICATE_PAYMENT", status, providerRefundId, amountCents,
              requestedAt, processedAt } }
  ```

  - `settledPaymentId` is the payment the order kept (or refunded), so the original payment, the
    duplicate and its refund are linked on one record, under the order's Razorpay order id.
  - `method` is Razorpay's method name (`upi`, `card` and so on), as `order.payment` already
    stores. No card, VPA, bank, email or phone details.

- **Written** in the same `settle` transaction that decides the refund. The push is guarded by the
  payment id, so a second webhook, the callback or reconcile cannot add it twice. An extra payment
  already recorded is never queued for a refund again, even after its job has been deleted. The
  outcome (`DUPLICATE_PAYMENT_REFUNDED`) and the PAID order's own payment, status and tickets are
  unchanged.
- **Refund states** as for the order's own refund: `PENDING` → `PROCESSING` → `SUCCEEDED`, or
  `FAILED`, forward only.
  - The refund job stores Razorpay's refund id and state on the entry. Its existing check of
    Razorpay's refunds for the payment, before creating one, stays.
  - `refund.processed` and `refund.failed` update the entry and are recorded as `REFUND_PROCESSED`
    or `REFUND_FAILED` (today `UNKNOWN_ORDER`). This happens in the webhook's transaction, as
    before.
  - A job that runs out of retries marks the entry `FAILED`.
- **Support:**
  - The order page shows extra payments from the order.
  - Searching by a duplicate payment id finds the order through the new index, no longer through
    the refund job, which is deleted after 90 days.
  - The refund-state filter and the failed-refund count include extra payments.
  - **New:** a failed extra-payment refund can be retried (`POST /admin/orders/:id/refund/retry`
    takes an optional `paymentId`). It re-queues the same job (the same dedupe key), with one audit
    record, exactly like the order's own refund. Today such a refund cannot be retried at all.
- **Indexes (orders):** partial `extraPayments.providerPaymentId` (`$exists`), for refund jobs,
  webhooks and support search; partial `{ extraPayments.refund.status, createdAt, _id }`, for the
  filter and the count. Both are multikey and present only on orders that were paid twice.
- **Not changed:** analytics (revenue counts the order's own payment, never an extra one); the
  buyer's emails; the order's own refund.
- **No backfill:** nothing has run in production. In development databases, older duplicates stay
  visible through their jobs until those age out.
- **Tests:**
  - one entry and one refund for an extra payment confirmed by 2 webhooks, the callback and
    reconcile, at the same time;
  - the states follow the job and both webhooks, forward only;
  - after the jobs and summaries are deleted, the order still shows the payment, the refund and its
    id, and a replayed callback queues nothing and refunds nothing;
  - an admin retry of a failed refund makes exactly one refund and writes one audit record;
  - the order's own payment, status, tickets and analytics are unchanged;
  - no personal fields are stored;
  - the query-plan test covers the new lookups.

#### Spec changes for approval

1. `orders.extraPayments` and two partial indexes (F1, as above).
2. The support retry accepts an extra payment (`paymentId`).
3. Login and sign-up limits R1 to R7 (settings above) in the Security section.
4. New routes `POST /auth/password/forgot` and `POST /auth/password/reset` (public, CSRF-exempt
   like login); new web pages `/forgot-password` and `/reset-password`.
5. New collection `passwordResets` (userId, tokenHash, expiresAt, usedAt; TTL on `expiresAt`).
6. New collection `trustedDevices` (userId, tokenHash, familyId, expiresAt, revokedAt; TTL on
   `expiresAt`).
7. Two TTL indexes added to the agreed list (sessions, holds, `DONE` jobs): neither collection holds
   financial records.
8. Two new email kinds: password reset and "password changed".
9. A fifth browser run, `pnpm e2e:recovery` (forgot, the email, reset, signed in; a restricted
   account recovered), added to the standard regression run.

#### Build plan (one commit each, the full regression run after each)

- **Step 6. Duplicate-payment records (MS-7, F1):** model, settle, refund job, webhooks, support
  view, search, filter and retry, indexes, tests.
- **Step 7. Login and sign-up limits (R1 to R4, R6, R7):** the progressive-restriction counter
  (bounded, least-recently-used eviction), route wiring, settings, tests (spraying, distributed
  guessing, shared IP, lockout abuse without the recovery parts).
- **Step 8. Account recovery (R4's recovery path):** routes, `passwordResets`, email job, web pages,
  `e2e:recovery`, the recovery and lockout-recovery tests.
- **Step 9. Trusted devices (R5):** `trustedDevices`, issue, replace and revoke, the login lanes, the
  misuse tests.
- **Step 10. Docs and final report:** review log final status, spec marked built, Phase 9
  completion report.

### Final design approved, with implementation conditions (2026-11-22)

Approved on 2026-11-22: the final R1 to R7 design, all nine spec changes, and automatic sign-in after
a successful password reset. Steps 6 to 10 go ahead one at a time (step 6 first), one commit each,
with the full regression run and the relevant mutation checks after each step. Approved Phase 7 and
Phase 8 behaviour is preserved, unrelated functionality is not changed, no secrets are committed,
and nothing of Phase 10 is started. The conditions, as given, and where each is met:

1. **Atomic rate-limit counters (step 7; trusted devices in step 9).**
   - Count attempts atomically before password verification, so concurrent requests cannot exceed
     the intended limits.
   - Define precisely which successful logins clear R3 and R4; a successful trusted-device login
     clears the appropriate account-wide count.
   - Concurrency tests for simultaneous authentication attempts.

   **Definition, to be built:**
   - R3 (per account and IP; per account and device for a trusted browser) is cleared only by a
     successful password login to that account from that same IP, or that same trusted browser.
   - R4 (per account) is cleared by any successful password login to the account, from any IP or
     trusted browser, and by a completed password reset.
   - Nothing else clears either count: not sign-up, refresh, logout, a forgot-password request, or a
     successful login to another account from the same IP.
   - R1 and R2 are per-IP windows that a success does not clear. A success takes back only its own
     provisional R2 failure.

2. **Trusted-device lifecycle (step 9).**
   - 30-day fixed expiry, at most 10 devices per account.
   - Rotation is per device: a successful login from a trusted browser replaces only the token that
     browser presented, and every other device's token is untouched. A login from an untrusted
     browser adds a device, and the eleventh revokes the oldest.
   - Each credential is bound to the account and to the session it was issued with, and is revoked
     when that session is ended as stolen.
   - Expiry (and revocation) is checked in the application's own lookup. The TTL index only cleans
     up.
   - Never bypasses password verification, R1, R2, R4's trusted-device threshold or session
     revocation.
3. **Password recovery (step 8).**
   - Cryptographically random, single-use tokens; only their hashes are stored; expiry checked
     explicitly in the application.
   - The token is consumed atomically with the password update: one transaction consumes it,
     changes the password, ends every session and revokes every trusted device. The new session is
     created only after that commit, then the "password changed" email is sent.
   - Tokens stay out of logs, analytics, query parameters and Referer headers: they are read from
     the URL fragment and submitted in a POST body.
   - Forgot-password answers are generic, with 3 an hour per email enforced.
   - Email delivery is protected from reset-request abuse.
   - Automatic sign-in after a reset: approved.
4. **Duplicate-payment records (step 6, built):**
   - F1 with `orders.extraPayments`, recorded transactionally.
   - No duplicate payment ids across orders or within one order, without relying only on a unique
     multikey index inside an array.
   - A recorded extra payment is never queued for a refund again.
   - Idempotent across webhook deliveries and refund retries.
   - Support search, filtering and retry.
   - Analytics and the original order's refund unchanged.
5. **Testing:**
   - concurrent rate-limit tests;
   - password spraying, distributed guessing and shared-IP users;
   - trusted-device theft, expiry, rotation and revocation;
   - password-reset replay, expiry, enumeration resistance and session revocation;
   - duplicate-payment refund retries and webhook duplication;
   - `pnpm e2e:recovery` in the standard regression run (step 8).

### Step 6: duplicate-payment records (MS-7, F1)

- **Recorded on the order, in the settlement's transaction.** When a settled (PAID or REFUNDED)
  order gets another captured payment, `settle` pushes an `extraPayments` entry:
  - the Razorpay payment id, `settledPaymentId` (the payment the order kept), the amount,
    currency, method name, `capturedAt` and `detectedAt`;
  - its refund: `DUPLICATE_PAYMENT`, state, Razorpay refund id, amount, `requestedAt`,
    `processedAt`.

  The refund job is queued in the same transaction. The order's own payment, status, refund and
  tickets are not touched, and the outcome stays `DUPLICATE_PAYMENT_REFUNDED`.

- **One entry per payment, within an order and across orders:**
  - Within an order, the push's filter is `"extraPayments.providerPaymentId": { $ne: id }`. A
    unique multikey index cannot do this: its constraint is between documents, and a test shows it
    accepting a repeat inside one order. Concurrent settlements of one payment write-conflict, and
    the retry finds the entry.
  - Across orders: a unique partial index, `uniq_extra_payment`.
- **Never queued twice.** The refund job is queued only when the push actually added the entry.
  After the job and the summaries are deleted (90 days), a replayed callback or a new webhook for
  the payment queues nothing. The worker's check of Razorpay's refunds stays as the last guard.
- **Refund states** follow the job (Razorpay's refund id; `PROCESSING` or `SUCCEEDED`), the
  `refund.processed` and `refund.failed` webhooks (now recorded as `REFUND_PROCESSED` or
  `REFUND_FAILED`, no longer `UNKNOWN_ORDER`), and the out-of-retries hook (`FAILED`), forward only,
  as for an order's own refund. The webhook update is in the webhook's transaction.
- **Support:**
  - Search by an extra payment's id reads the new index. The old route through the refund job stays
    for duplicates recorded before this step.
  - The refund-state filter and the failed-refund count include extra payments. The two `$or`
    clauses of a payment-id search with a refund state are combined with `$and`.
  - List items carry `extraRefunds` only when an order has extra payments, so other items are
    unchanged.
  - The order page shows the extra payments.
  - `POST /admin/orders/:id/refund/retry` takes an optional `paymentId` to retry a failed extra
    refund. It re-queues the same job (or one with the same dedupe key if the job is gone) and
    writes one audit record (`extraPayment: true`). A retry is refused (409) unless the refund is
    `FAILED`, and the state change is guarded, so two admins at once give one retry and one 409. A
    payment that is not on the order gets 404. Without `paymentId` the order's own refund rule is
    unchanged.
- **Unchanged:** analytics and platform revenue (the order's own payment only); buyer emails; the
  order's own refund; every existing test, unmodified.
- **Test infrastructure:** the Razorpay mock counted failed refunds towards the amount already
  refunded, which Razorpay does not do, so a retry after a failed refund was refused. It now
  matches Razorpay.
- **Tests:** `extraPayments.test.js` (15):
  - two webhooks, a repeated delivery and the callback at once; five simultaneous settlements;
  - the multikey limitation; cross-order uniqueness and the index definition;
  - every refund state, including a late failure that cannot undo a success and the
    out-of-retries hook;
  - the record and replays after jobs and summaries are deleted;
  - search, filter, count and the order page;
  - retry: once, twice at once, after the job is gone, the wrong payment, the own-refund rule;
  - analytics and revenue unchanged.

  Also `queryPlans.test.js` (the flow now includes an extra payment, its failed refund, support's
  search, filter, count and retry, plus a check that the new indexes are read), and the web audit
  wording.

- **Mutation check:** 13 safeguards removed in turn, all caught:
  - the `$ne` guard; queuing only when newly recorded; the record itself;
  - the webhook update; its forward-only rule;
  - the job's update; the out-of-retries hook;
  - search; filter; count;
  - retry by `paymentId`; the retry's state checks;
  - the index's uniqueness.
- **No backfill:** nothing has run in production. In development databases, duplicates recorded
  before this step stay findable through their jobs until those age out.

## Upgrade U0: baseline and protection (2026-12-09)

The upgrade (three roles, navigation, event search, public pages, PDF tickets, booking pages) is
labelled U0 to U8 here, so it does not clash with Phases 1 to 10 above. The audit
(`Seat-Planner-AUDIT-2026-12-09.md`) and the plan (`Seat-Planner-UPGRADE-PLAN-2026-12-09.md`) are
kept outside the repository. **Approved on 2026-12-09: U0 only.** U1 onwards and decisions D1 to
D33 in the plan are not approved. Phase 9 steps 7 to 10 are still approved and not built.

- **Baseline, before any upgrade change** (commit `f758454`, Node 22, Windows): `pnpm lint`
  passes; `pnpm test` gives 449 passing tests, 0 failures: API 34 files and 362 tests, web 13 files
  and 87 tests. E2E scripts were not run. This is the regression baseline for every later phase.
- **Tag:** local tag `upgrade-baseline` at `f758454` (not pushed). Created only because no tag of
  that name existed.
- **Invariants test** (`apps/api/test/invariants.test.js`, 21 tests). It pins, in one place, what
  the upgrade must not weaken. It reads the indexes back from MongoDB after the startup index sync,
  not from the schemas:
  - definitions, key and options and partial filter, of `uniq_hold_per_seat`,
    `uniq_live_ticket_per_seat`, `uniq_user_idempotency_key`, `uniq_active_hold_per_user_event`,
    `uniq_provider_order`, `uniq_extra_payment`, `uniq_provider_event`, `uniq_outbox_dedupe`,
    `uniq_purchase_count`, the seats' unique `{eventId, rowLabel, seatNumber}` and
    `uniq_staff_per_event`;
  - `processedwebhooks`: unique by `_id`, no TTL index (kept forever);
  - enforcement by the database: a second hold on a seat, a second live ticket (a cancelled one does
    not block resale), a second active order per user and event, a repeated idempotency key;
  - the audit log's append-only guards, every update, replace, delete, bulk and save path;
  - the QR payload format: a known answer computed with `openssl`, independently of `lib/hmac.js`;
    the QR endpoint and the ticket email use the same signing; an issued payload still verifies.
- **Mutation check:** three safeguards changed in turn, all caught, each source file restored from
  `HEAD`: the QR message prefix (`ticket:`), the live-ticket index's partial filter, and the audit
  log's `deleteMany` guard.
- **After U0:** `pnpm lint` passes; `pnpm test` gives 470 passing tests, 0 failures: API 35 files
  and 383 tests (362 + 21), web 13 files and 87 tests.
- **Unchanged:** no application code, dependency, data or migration. The only changes are the
  new test file and this entry.

## Upgrade U1: three roles and event-specific gate access

### Approved 2026-12-09: D1 to D7 and D12, as recommended

Approved by number, as recommended in the plan. No other decision (D8 to D11, D13 to D33) is
approved.

- **D1.** Only accounts with role `user` can hold a gate assignment. Organizers and admins cannot
  be assigned.
- **D2.** An assignment is active when the `eventstaffs` record exists and the event is not
  `cancelled`.
- **D3.** Any `user` account can be assigned by email, without an invitation. An organizer can
  then learn that an email has a user account (sign-up already reveals this, SR-16). Accepted and
  recorded in `docs/security-review.md`.
- **D4.** Leaving the `user` role removes the account's gate assignments in the same transaction,
  counted in the audit record: an admin's promotion to organizer or admin, and an approved
  organizer application. This replaces "staff demotion removes assignments".
- **D5.** `POST /scan` and `GET /me/scans` need an active assignment: a user with none gets 403
  `FORBIDDEN` and no scan-log row. A user assigned to a different event still gets the logged
  `WRONG_EVENT / NOT_ASSIGNED` from the check inside the scan transaction. `GET /me/scans` returns
  the user's own scans for events they are still assigned to.
- **D6.** The migration records each change in a new `rolemigrations` collection (`_id` = user
  id, `from`, `to`, `at`), used for rollback. No audit-log rows. Existing audit rows stay as they
  are; the admin view labels legacy role names.
- **D7.** Seat holds, checkout, payment and "Apply to organize" require role `user`. Organizers
  still cannot buy.
- **D12.** Error code `NOT_A_BUYER` becomes `NOT_A_USER`. Other error codes keep their names.

### U1 build (2026-12-09)

Built in three commits, the full lint and test run after each, plus mutation checks of every new
safeguard. No migration was run on any real database. The e2e scripts were updated but not run
(decision D33, whether to run them, is still open).

- **Step 1: three roles and gate access.**
  - Shared: `ROLES = ["user", "organizer", "admin"]`, `LEGACY_ROLE_MAP`, `normalizeRole`.
  - Sign-up creates `user`. Seat holds, checkout, payment and "Apply to organize" need `user` (D7).
  - Gate: `requireGateAccess` on `POST /scan` and `GET /me/scans` (D5). The rate limit runs before
    it, so a flood costs no database reads. Inside the scan transaction an assignment counts only
    while the event is not cancelled (D2). The scan decision itself (conditional `VALID → USED`
    and the log row in one transaction) is unchanged.
  - Staff list: only `user` accounts, same 404 otherwise (D1, D3). Role change and application
    approval delete the account's assignments in their transaction and count them in the audit
    record (D4). `NOT_A_USER` (D12).
  - Web: route guards (`RequireGate` for the gate pages), the "My gates" link only for users with
    a gate, "Make organizer" warnings, legacy role names labelled in the audit view (D6). The
    navigation design is unchanged (U2).
- **Step 2: the migration and the start-up check** (D6). `rolemigrations`, `migrate-roles.js`
  (`--dry-run` by default, `--apply`, `--rollback`), `docs/migrations.md`.
- **Step 3: docs and e2e.** `docs/roles.md`, `docs/migrations.md`, SR-29 (D3) in
  `docs/security-review.md`, the spec, the README; `e2e/gate.mjs`, `e2e/admin.mjs` and
  `e2e/screenshots.mjs` follow the new roles.

#### Proposed for approval: choices made while building U1 (P1 to P6)

None of these is covered by D1 to D7 or D12. Each is built, tested and marked "pending approval" in
the spec.

- **P1. `GET /me` adds `gate: { events: n }`**, the number of events the account can work the gate
  for, so the web app knows whether to show its gate pages. Login and sign-up responses are
  unchanged; the web app reads `/me` once more after them.
- **P2. Start-up check.** In production the API refuses to start while any account has `buyer` or
  `staff`; in development it starts and logs a warning naming the migration.
- **P3. Legacy names in access tokens.** A token issued before the migration (at most 15 minutes
  old) that says `buyer` or `staff` reads as `user`. Unknown names match nothing.
- **P4. `GET /me/assignments` is open to every `user` account** and returns an empty list when
  there is no assignment (before U1 it was staff-only). Organizers and admins get 403.
- **P5. Gate routes read the role from the database**, not from the token, as admin routes
  already do. Found while building D4: an organizer adding a user at the same moment as that user's
  promotion could leave an assignment on an organizer account, usable for up to 15 minutes. With
  the role read on every gate request, such a leftover assignment gives no access.
- **P6. Where gate staff land after logging in.** Before U1, `staff` accounts landed on My gates.
  Gate staff are now `user` accounts and land on the home page like every user, with "My gates" in
  the navigation. Landing pages are part of the U2 navigation design (D8 to D11).

#### Tests

- **Rewritten, not removed** (the approved decisions change what they assert): `organizer.test.js`
  (staff-list emails, D1), `admin.test.js` (role change and approval remove assignments, D4;
  `NOT_A_USER`, D12; three-role validation), `scan.test.js` (unassigned users, D5),
  `routeAccess.test.js` and `roles.test.js` (the matrix), `liveSessions.test.js` (role change closes
  sockets), `seed.test.js` (the demo gate account). About 150 other lines only rename `buyer` and
  `staff` fixtures to `user`. `adminFoundation.test.js` keeps its `{ from: "buyer", to: "staff" }`
  audit data on purpose (legacy data in an append-only log).
- **Route matrix:** 90 "excluded caller gets 403" checks (96 before: `user` and a user with a gate
  share the user routes), plus a new check in the other direction: every caller a route lists
  gets past authorization.
- **New:** event-specific gate access (6, in `scan.test.js`), the migration (11,
  `roleMigration.test.js`), the start-up check (2, `lifecycle.test.js`), legacy token names
  (`roles.test.js`), D4 for approvals (`admin.test.js`), legacy audit labels and the role-change
  warning (web).
- **Mutation checks:** 13 safeguards removed in turn, all caught, each file restored:
  - gate middleware: the database role check; removed from `/scan`;
  - D2: the cancelled-event filter, in the helper and inside the scan transaction;
  - D5: the scan-history filter;
  - D1: the role filter of the staff-list form;
  - D4: assignment removal on role change and on approval;
  - legacy token mapping;
  - migration: the conditional update on the old role; the record; the rollback's
    "changed since" guard; the production start-up refusal.

### P1 to P6 approved (2026-12-09); migration script fix

Approved by number on 2026-12-09: P1 to P6, as proposed above. Marked "changed and agreed" in the
spec. With the approval, the go-ahead to run the U1 migration's dry run only (not `--apply`) against
the development database.

**Fix found before that run.** The committed script connected through `connectDb`, the API's
start-up connection, which builds every index, creates missing collections and drops the indexes
in `SUPERSEDED_INDEXES`. The "read-only" dry run would therefore have written to the database, and
`--apply` failed outright on a database without an `orders` collection (the script registers only
the models it uses, so the index sync met a collection that did not exist). Now every mode connects
without that sync and with Mongoose's automatic index building and collection creation off; `--apply`
and `--rollback` create `rolemigrations` first and write only `users` and `rolemigrations`. The API
still builds its indexes when it starts.

- **Test:** `migrateRolesScript.test.js` (3) runs the real command in a separate process against a
  database shaped like a pre-U1 one (legacy roles, a superseded index, no `rolemigrations`) and
  compares every collection, index and document before and after: unchanged by the dry run (with
  and without `--dry-run`) and by a refused argument; only `users` and `rolemigrations` by
  `--apply`, and nothing more by a second `--apply`.
- **Mutation check:** the dry run creating `rolemigrations`, Mongoose's automatic creation and
  indexing switched back on, and the API's index sync on connect: each caught.

## Upgrade U2: role-based navigation (2026-12-10)

### Approved 2026-12-10: D8 to D11

Approved by number on 2026-12-10, after the U1 review (a fresh database with no legacy accounts;
the role migration is not applied and need not be):

- **D8. Profile** (read-only): name, email, role, gate assignments, organizer application status,
  and log out.
- **D9. Organizer Dashboard**: event status counts, upcoming events, tickets sold and paid revenue.
  My Events and the per-event analytics are kept as they are.
- **D10. Admin Events**: a read-only list of every event, all statuses, with its organizer and
  sales counts. No moderation actions (they wait for the event-lifecycle policies).
- **D11. No placeholder links**: a navigation item appears only once its page exists.

D32 (component-test libraries) is not approved, so no rendering tests and no new dependencies: the
navigation logic is pure functions, tested in the existing style.

### U2 build (2026-12-10)

- **API, two read routes.**
  - `GET /me/organizer/summary` (organizer): `eventsByStatus` (every status, zeros included),
    `totalEvents`, `upcoming` (the next 5 events not started and not cancelled, drafts included,
    soonest first, each with its own paid sales) and `sales` (paid orders, tickets sold, revenue)
    over the caller's own events only. Money follows the per-event analytics rule through one
    shared helper, `paidSalesByEvent` (orders in status PAID; refunded orders excluded), so the
    Dashboard total equals the sum of the events' analytics (tested).
  - `GET /admin/events?status=&page=&limit=` (admin, role re-read from the database as on every
    admin route): every event, latest date first, with organizer name and email (null if the
    account is gone) and paid sales.
  - One new index, `events { organizerId: 1, startsAt: 1, _id: 1 }`, for the Dashboard's upcoming
    list. Built by the API at its next start like every other index; no data is changed.
  - Query plans: every new query reads an index, with no collection scan and no in-memory sort.
    The admin list's "every status" is an `$in` over the statuses, which MongoDB answers by merging
    the `{ status, startsAt, _id }` ranges in date order (`SORT_MERGE`).
- **Web.**
  - `navigation/navConfig.js` (pure): `PAGES`, the one list of pages the navigation links to, each
    with its access rule; `navFor(me)` for anonymous, user, user with a gate, organizer and admin;
    `isActive` for `aria-current="page"`. `App.jsx` guards those routes with the same entries.
  - The existing navbar (`Layout.jsx`) is extended, not replaced: its items come from `navFor`;
    on desktop the account button opens a menu with Profile and Log out; the mobile menu lists
    everything.
  - New pages: Profile (`/profile`), organizer Dashboard (`/organizer`), Analytics picker
    (`/organizer/analytics`, opens the existing per-event page); My events moved to
    `/organizer/events`; an Events tab on the admin support desk.
  - Navigation per audience: anonymous: Shows, Log in, Sign up. User: Shows, My tickets, Organize
    (+ My gates with a gate). Organizer: Shows, Dashboard, My events, Analytics. Admin: Shows,
    Admin. Every signed-in account: Profile and Log out in the account menu.
- **e2e scripts** (not run; D33 is still open): `admin.mjs` expects the Dashboard heading after an
  applicant becomes an organizer; `screenshots.mjs` notes that organizers land on the Dashboard.

#### Choices made while building U2 (P7 to P13): agreed 2026-12-10

None of these was settled by D8 to D11. Each was built and tested, then proposed, and all seven
were approved by number on 2026-12-10.

- **P7. Query cache cleared on login, sign-up and logout** (audit L4, listed under U2 in the plan;
  agreed 2026-12-10). Everything cached except `/me` is dropped when the account changes, so the
  next account on the same browser never sees the previous one's tickets, profile, organizer or
  admin data. Public data is fetched again when needed.
- **P8. Admins get Profile too** (agreed 2026-12-10). D8 names user and organizer navigation. Log
  out now lives in the account menu for every signed-in account, next to Profile; an admin's
  Profile shows name, email and role only (no gate or application section).
- **P9. Dashboard details** (agreed 2026-12-10). "Upcoming" includes drafts (so unfinished setup
  shows) and excludes cancelled and started events; it shows the next 5. Status counts list every
  status, zeros included.
- **P10. Organizer URLs** (agreed 2026-12-10). `/organizer` is now the Dashboard (organizers still
  land there after logging in); My events moved from `/organizer` to `/organizer/events`; the
  Analytics picker is `/organizer/analytics`. Per-event pages keep their URLs. "Your events" back
  links point to `/organizer/events`.
- **P11. Admin Events list details** (agreed 2026-12-10). Latest event date first; a status filter
  (All, draft, published, cancelled) and paging; no search; published titles link to the public
  event page.
- **P12. The new index** `events { organizerId, startsAt, _id }` (above; agreed 2026-12-10).
  Without it the upcoming list still avoids an in-memory sort, but reads every organizer's
  upcoming events to find one organizer's.
- **P13. A U1 leftover in the admin Users tab** (agreed 2026-12-10). Its notice still said to "make
  them staff"; it now says gate staff are not a role and organizers add `user` accounts to their
  events. Text only.

#### Tests

- **New:** `dashboard.test.js` (9, API): the summary equals the sum of each event's existing
  analytics and never includes another organizer's events; upcoming rules, order and cap; an
  organizer with no events; the admin list (every status and organizer, order, sales checked
  against analytics, status filter, paging without gaps or repeats, a deleted organizer, a refused
  status, nothing written); access (organizers only; admins only, with a just-demoted admin
  refused at once). Web: `navigation.test.js` (27: the items for every audience; every item opens
  for its audience; every item has exactly one route in `App.jsx`, guarded by that page's own
  access entry; who may open what; `aria-current` for 20 locations), `accountCache.test.js` (3,
  with TanStack Query's real client), `profile.test.js` (4), `admin.test.js` (+1, the sales line).
- **Extended:** `routeAccess.test.js` classifies both routes (96 "excluded caller gets 403" checks,
  90 before); `queryPlans.test.js` runs both through the planner and names the Dashboard's index.
- **Totals:** 542 tests (418 API, 124 web), from 497 (408 API, 89 web). None removed. Lint clean.
- **Mutation checks:** 12 safeguards broken in turn, all caught, each file restored and compared
  byte for byte:
  - API: sales counting non-PAID orders; the summary not limited to the organizer; cancelled
    events in "upcoming"; the admin list limited to published; the new index removed; the summary
    route open to every role;
  - web: gate pages for every user; the My tickets route guarded by another page's rule; the cache
    keeping the previous account's data; per-event analytics marking My events as current;
    Analytics dropped from the organizer navigation; Profile offering organizers a way to apply.

### U2 browser check and follow-up (2026-12-10)

P7 to P13 were approved, and U2 was committed (`d16db70`), on 2026-12-10. Before that, the five
flows were checked in a real browser (Chromium through Playwright, a throwaway script outside the
repo) against the in-memory API (`pnpm dev:api:memory`; no real database, `.env` unchanged):
a user's Profile, gate assignment, scanner link and log out; an organizer's Dashboard, My events,
Analytics picker and Profile; an admin's Events and Users tabs and Profile; the navbar at desktop
and phone width for every audience; and switching accounts in one tab without a reload.

- **Results:** no console or page errors; each role sees only its own items, and the pages it
  cannot open are refused. Switching from a gate user to a new account showed none of the first
  account's data. With the pre-P7 code put back for the check, the new account's Profile showed the
  first account's gate event and its scanner link; P7 removes that.
- **Bug found and fixed:** a link to the page already open (an organizer tapping Dashboard on the
  Dashboard) left the mobile menu open, because only a pathname change closed it; the desktop
  account menu did the same for Profile on Profile. `navigation/menu.js` `closeOnLinkClick` now
  closes either menu on any click on one of its links; Escape, a click outside and navigation still
  close them as before.
- **Tests:** `navigation.test.js` +5 (the handler closes on a link, not elsewhere, and ignores a
  non-element; both menus in `Layout.jsx` use it). Web 129 tests, from 124. Mutation checks: the
  handler never closing, and either menu not wired to it: each caught.
- **Repository:** `.vscode/settings.json` (editor settings, committed in `d16db70`) is no longer
  tracked and `.vscode/` is ignored; the file stays on disk.
