# Project spec: FS008 Event Ticketing & Seat Planner (MERN)

You are helping me build a portfolio project for software engineering placements. I know the MERN stack well. I am new to Redis, BullMQ, Docker and CI/CD. I must be able to explain every design decision in an interview, so explain the reasoning behind non-obvious code as you write it.

## How we work

- Build in the phases below, **one phase at a time**. At the end of each phase: run the tests, show me what was built, list anything I should understand or try by hand, then **stop and wait for my go-ahead**.
- Before writing code for a phase, give me a short plan (files to create or change, approach) and wait for my OK.
- Keep `main` runnable at all times. Make small commits with clear messages after each working step.
- Write tests alongside features, not at the end. The concurrency tests in Phase 4 are the most important tests in the project.
- Never commit secrets. Every config value comes from environment variables, documented in `.env.example`.
- Prefer simple, readable code over clever code. No unnecessary libraries.
- If something in this spec is wrong or risky, tell me before you build it.

## What we are building

A real-time ticketing platform. Organizers publish events with seat maps. Users pick exact seats, hold them for 5 minutes, pay in test mode, and receive QR tickets. Users an organizer has assigned to an event scan its tickets at the gate. _(Changed and agreed 2026-12-09, U1: three roles; gate access is a per-event assignment, D1)_ The core engineering problem: **many users trying to book the same seat at the same moment, and exactly one of them wins. Zero double bookings, ever.**

### MVP features

- **Organizer:** create and edit events, define sections (price tiers), generate a seat map from rows and columns per section, publish, view analytics (sales over time, occupancy, revenue per tier).
- **Buyer:** browse events, view a live seat map, select up to 6 seats, hold them for 5 minutes with a visible countdown, pay with Razorpay test mode, see QR tickets on a "My tickets" page and by email.
- **Real time:** everyone viewing an event sees seats change between available, held and sold within a second.
- **Gate staff** (a user assigned to the event): a phone-friendly scanner page that validates each ticket exactly once. _(Changed and agreed 2026-12-09, U1: D1, D2)_

### Stretch (only after the MVP is deployed)

Waitlist, drag-and-drop seat editor, refunds UI, ticket transfer, dynamic pricing, Cloudflare Turnstile on the hold button, Google sign-in (planned future enhancement, postponed from Phase 9 on 2026-11-21: Google and email/password sign-up and login, secure explicit linking to existing accounts, roles preserved, new Google accounts are buyers; the Phase 9 draft design is kept in `docs/decisions.md`).

## Tech stack

| Layer                 | Choice                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Language              | JavaScript everywhere (ES modules, Node 20). No TypeScript; use JSDoc comments where a type helps readability                                           |
| Frontend              | React + Vite, React Router, TanStack Query (server state), Zustand (selected seats), Tailwind CSS                                                       |
| Seat map              | Plain SVG, one element per seat, `React.memo` per seat                                                                                                  |
| API                   | Node 20 + Express, Zod validation, Socket.io                                                                                                            |
| Database              | MongoDB 7 with Mongoose. **Must run as a replica set** (needed for transactions). Locally: single-node replica set in Docker. Production: MongoDB Atlas |
| Cache, locks, pub/sub | Redis via `ioredis`                                                                                                                                     |
| Background jobs       | BullMQ                                                                                                                                                  |
| Realtime scaling      | `@socket.io/redis-adapter`                                                                                                                              |
| Payments              | Razorpay, the only provider: Orders API + hosted Checkout + signed webhooks. Test mode in development; the API refuses to start without credentials |
| Tickets               | `qrcode` library, payload signed with HMAC-SHA256                                                                                                       |
| Scanner               | `html5-qrcode`                                                                                                                                          |
| Email                 | Nodemailer; `.eml` files in development (`MAIL_TRANSPORT=file`), any SMTP (Ethereal, Mailtrap, a real provider) via `SMTP_URL` _(Changed 2026-11-21; wording pending your review, not yet agreed.)_ |
| Auth                  | JWT access + rotating refresh tokens in httpOnly cookies, argon2 password hashing, roles: user, organizer, admin; gate access is a per-event assignment, not a role _(Changed and agreed 2026-12-09, U1: D1)_                                |
| Tests                 | Vitest, Supertest, `mongodb-memory-server` (`MongoMemoryReplSet`), a real Redis from Docker, Playwright, k6                                             |
| Logging and metrics   | pino, `prom-client`, Sentry                                                                                                                             |
| DevOps                | Docker, Docker Compose, GitHub Actions, Caddy                                                                                                           |

## Repository layout (pnpm workspaces monorepo)

```text
ticketing/
  apps/
    web/                 React + Vite app
      src/pages/  src/components/seatmap/  src/store/  src/api/  src/socket/
    api/                 Express API + Socket.io
      src/modules/       auth, events, seats, holds, orders, payments, tickets, scan, analytics
                         (each module: routes, controller, service, model)
      src/lib/           db.js, redis.js, hmac.js, lua/hold.lua, idempotency.js, logger.js
      src/middleware/    auth, requireRole, rateLimit, validate, errorHandler
      src/realtime/      socket server, broadcaster (batches updates)
      src/scripts/       seed.js (creates a 2,000-seat demo event)
    worker/              BullMQ workers: hold-expiry, email, ticket-generation
  packages/
    shared/              Zod schemas and constants shared by web, api, worker
  infra/                 Dockerfiles, Caddyfile, docker-compose.yml, docker-compose.prod.yml
  load-tests/            k6: hold-race.js, flash-sale.js, ws-fanout.js
  e2e/                   Playwright tests
  docs/                  architecture.md, decisions.md, load-test-results.md
  .github/workflows/     ci.yml, deploy.yml
  .env.example  README.md
```

Keep business rules in services so they can be tested without HTTP.

## Data model (Mongoose)

Store money as integer paise (`priceCents`), never floats. Use timestamps on every schema.

| Collection      | Fields                                                                                                                  | Indexes and notes                                                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`         | email, passwordHash, name, role                                                                                         | unique `email`                                                                                                                                                            |
| `roleMigrations` | _id (the user's id), from, to, at | `_id`. One record per account the U1 migration changed (`buyer` or `staff` to `user`), written in the same transaction as the change; used by the rollback. No audit-log rows. _(Changed and agreed 2026-12-09, U1: D6)_ |
| `events`        | organizerId, title, description, venue, startsAt, salesOpenAt, salesCloseAt, status (`draft`, `published`, `cancelled`), maxTicketsPerBuyer (default 6, range 1-20, validated in the web form and the API; agreed 2026-11-21) | `{ status, startsAt, _id }`; `{ organizerId, createdAt, _id }`; `{ organizerId, startsAt, _id }`. _(Changed and agreed 2026-11-22, Phase 9: `_id` appended only where a list sorts by it, so the lists are read in index order, not sorted in memory.)_ _(Changed and agreed 2026-12-10, U2: `{ organizerId, startsAt, _id }` added for the organizer Dashboard's upcoming list; P12.)_                                                                                                                                                    |
| `sections`      | eventId, name, priceCents, color                                                                                        | `{ eventId }`                                                                                                                                                             |
| `seats`         | eventId, sectionId, rowLabel, seatNumber, x, y                                                                          | unique `{ eventId, rowLabel, seatNumber }` (its `eventId` prefix serves `{ eventId }`); `{ eventId, y, x }`. _(Changed and agreed 2026-11-22, Phase 9: `{ eventId, y, x }` added, so the seat map is read in seat order instead of sorting up to 5,000 seats per page view.)_                                                                                                                 |
| `orders` | userId, eventId, items: [{ seatId, priceCents }], totalCents, status, holdExpiresAt, idempotencyKey, providerOrderId, payment { providerPaymentId, amountCents, method, capturedAt }, refund { reason (`SEATS_TAKEN`, `AMOUNT_MISMATCH`, `EVENT_UNAVAILABLE`, `PURCHASE_LIMIT`, `SUPPORT`), status (`PENDING` → `PROCESSING` → `SUCCEEDED`, or `FAILED`; Phase 8), providerPaymentId, providerRefundId, amountCents, requestedAt, processedAt }, extraPayments: [{ providerPaymentId, settledPaymentId, amountCents, currency, method, capturedAt, detectedAt, refund { reason (`DUPLICATE_PAYMENT`), status (as above), providerRefundId, amountCents, requestedAt, processedAt } }] | status: `PENDING`, `PAYMENT_IN_PROGRESS`, `PAID`, `EXPIRED`, `CANCELLED`, `REFUNDED`. Unique partial `{ userId, idempotencyKey }`; unique partial `providerOrderId`; `{ eventId, status }`; `{ userId, createdAt, _id }`; `refund.providerPaymentId`; `{ createdAt, _id }`; `{ status, createdAt, _id }`; `{ refund.status, createdAt, _id }` (partial, `$exists`); `payment.providerPaymentId` (partial, `$exists`); `{ status, holdExpiresAt }`. _(Changed and agreed 2026-11-22, Phase 9: `_id` appended to the list indexes; status and payment-id indexes added for the support desk; every lookup on a `$type: "string"` partial index states `$type: "string"` in its query, which MongoDB needs to use it (checked by a test).)_ _(Changed and agreed 2026-11-22, MS-7 F1; built in Phase 9 step 6: `extraPayments` records each extra payment of the order (the buyer paid twice) and its refund, linked to the payment the order kept (`settledPaymentId`), in the settlement's transaction, once per payment (the settle update's guard within an order; unique partial index `extraPayments.providerPaymentId` across orders), and never queued for a refund again; refund states as for the order's own refund; partial index `{ extraPayments.refund.status, createdAt, _id }` for support's refund filter. Support can search, filter and retry them: the refund retry takes an optional `paymentId`.)_ |
| `tickets`       | orderId, eventId, seatId, userId, status (`VALID`, `USED`, `CANCELLED`), isLive, usedAt                                 | **Unique partial index** `{ eventId, seatId }` with `partialFilterExpression: { isLive: true }`. Set `isLive: false` on cancel or refund                                  |
| `webhookEvents` | providerEventId, event, providerOrderId, providerPaymentId, providerRefundId, amountCents, outcome, processedAt | unique `providerEventId`; `providerPaymentId`; `providerOrderId`; `processedAt`. _(Changed and agreed 2026-11-22, Phase 9: `providerOrderId` added for support's order page.)_ **Kept 90 days**, then deleted by an hourly purge that first records the event id in `processedWebhooks`. _(Retention agreed 2026-11-22; `processedAt` index added for the purge.)_ A summary only: the raw payload carries the buyer's contact and card details, which we do not keep. _(Changed and agreed 2026-11-21.)_ |
| `processedWebhooks` | _id (the Razorpay event id), createdAt | `_id`. Kept **permanently**, so a Razorpay retry of an event older than its 90-day summary is never processed as new. Holds no payment or personal data. Written in the same transaction as the summary and the payment's effects; `_id` is the unique key, so a redelivery is refused even after its summary is deleted. _(Added and agreed 2026-11-22, implementing the agreed retention (MS-5).)_ |
| `outboxJobs` | type (`refund`, `email`, `reconcile`), payload, dedupeKey, status (`PENDING`, `DONE`, `FAILED`), attempts, nextAttemptAt, lastError | `{ status, nextAttemptAt }`; unique partial `dedupeKey`; `payload.orderId` (partial, `$exists`); TTL `doneAt` partial on `DONE` (90 days). _(Changed and agreed 2026-11-22, Phase 9: `payload.orderId` added for support's order page.)_ **`DONE` jobs are deleted 90 days after they finish; `FAILED` jobs are kept until resolved.** Stored errors have email addresses redacted. _(Retention agreed 2026-11-22.)_ Written in the same transaction as the decision it carries out |
| `scanLogs` | eventId, staffId, ticketId (null for unreadable or forged codes), result, reason, scannedAt | `{ ticketId }`, `{ staffId, scannedAt, _id }`, `{ eventId, scannedAt }`. _(Changed and agreed 2026-11-22, Phase 9: `_id` appended where the staff member's scan list sorts by it.)_ Written in the same transaction as the scan decision. _(Changed, Phase 8.)_ |
| `auditLogs` | actorId, action, targetType, targetId, reason, details, at | `{ at, _id }`, `{ targetType, targetId, at, _id }`, `{ actorId, at, _id }`, `{ action, at, _id }`. _(Changed and agreed 2026-11-22, Phase 9: `_id` appended.)_ Append-only through the app (updates and deletes throw); written in the same transaction as the admin action it records. _(Added, Phase 8.)_ |
| `purchaseCounts` | eventId, userId, tickets | unique `{ eventId, userId }`. The purchase-limit ledger: live tickets per buyer per event, changed only inside the transactions that issue or cancel tickets, conditionally, so concurrent issuers conflict instead of both passing. _(Added, Phase 8.)_ |
| `organizerApplications` | userId, organization, message, status (`PENDING`, `APPROVED`, `REJECTED`), reviewedBy, reviewedAt, decisionReason | unique partial `{ userId }` where `PENDING` (one pending application per user); `{ userId, createdAt }`; `{ status, createdAt, _id }`; `{ createdAt, _id }`. _(Changed and agreed 2026-11-22, Phase 9: `_id` appended where the admin lists sort by it; `{ createdAt, _id }` added for the unfiltered list.)_ _(Added, Phase 8.)_ |
| `roleGuards` | _id (`admin-role`), version | One document, written by every transaction that grants or removes the admin role, so concurrent changes conflict and the platform can never be left without an admin. _(Added, Phase 8.)_ |
| `deploymentMarkers` | _id (`production`), firstStartedAt, lastStartedAt | Written by the API at every production start. The demo seed refuses any database that carries it, whatever `NODE_ENV` says. _(Added, Phase 9.)_ |
| `passwordResets` | userId, tokenHash, expiresAt, usedAt | `userId`; unique `tokenHash`; TTL `expiresAt`. One pending reset per account (a newer request replaces it); the raw token is made when the email is sent and never stored. _(Agreed 2026-11-22 for SR-28 R4's recovery path; to be built in Phase 9 step 8.)_ |
| `trustedDevices` | userId, tokenHash, familyId, expiresAt, revokedAt | unique `tokenHash`; `{ userId, createdAt }`; `familyId`; TTL `expiresAt`. At most 10 per account; 30 days from issue, never extended. A rate-limit signal for password login only, never a credential. _(Agreed 2026-11-22 for SR-28 R5; to be built in Phase 9 step 9.)_ |

Item prices are copied into the order at hold time, so later price edits do not affect open orders. Totals are always computed on the server.

## Booking and concurrency design (the core of the project)

A seat is protected by three layers. Each one covers a failure of the layer before it.

1. **Redis hold (fast path).** `POST /events/:id/holds` sends all selected seats in one request. A Lua script runs atomically:
   - for every seat, fail if `hold:{eventId}:{seatId}` exists or the seat is in the set `sold:{eventId}`;
   - if any seat fails, set nothing and return the conflicting seat ids;
   - otherwise `SET` every hold key to the order id with `EX 300`.
2. **MongoDB order (durable record).** The same request creates an order with status `PENDING` and `holdExpiresAt`, and schedules a BullMQ delayed job for the expiry time. The job: if the order is still `PENDING`, mark it `EXPIRED`, delete each hold key **only if it still contains this order id** (compare-and-delete in Lua), and broadcast the release.
3. **Unique partial index (final guard).** After a verified payment, create the tickets and set the order to `PAID` inside one Mongoose transaction (`session.withTransaction`). The unique index on live tickets makes a second sale of the same seat impossible even if Redis lost its data. After commit, add the seats to `sold:{eventId}`. On startup or cache loss, rebuild `sold:{eventId}` from live tickets.

### Rules for the hard cases

- **Checkout opened near expiry:** set the order to `PAYMENT_IN_PROGRESS` and extend the hold once, to the end of the payment window (`PAYMENT_WINDOW_SECONDS`, 10 minutes). The expiry job treats that deadline like any other. _(Changed and agreed 2026-11-21: skipping such orders forever would let an abandoned checkout keep its seats indefinitely.)_
- **Payment succeeds after the order expired (or was released):** re-acquire the seats the way a new hold would (hold documents, so the unique index arbitrates; Lua script once Redis lands) and issue tickets. If any is taken, refund through the Razorpay API and mark the order `REFUNDED` with the reason. Show the buyer why. _(Changed and agreed 2026-11-21: released orders included.)_
- **Webhook delivered twice or concurrently:** insert into `webhookEvents` inside the same transaction that applies the payment. A duplicate-key error (code 11000) means it was already handled: return 200 and stop. _(Changed and agreed 2026-11-21: in the same transaction, so a delivery whose processing failed leaves no record and Razorpay's retry is applied.)_
- **Client retries a hold request:** the `Idempotency-Key` header returns the original order.
- **Redis loses data mid-sale:** two buyers may both pay; the unique index rejects the second ticket transaction and the refund path runs. This must be covered by a test.
- **One active hold per user per event**, maximum 6 seats per order.
- **Purchase limit per buyer per event** (`maxTicketsPerBuyer`): live tickets plus the current hold. Checked when seats are held (409 `PURCHASE_LIMIT` with what is left) and again when tickets are issued, through the `purchaseCounts` ledger; a payment that would exceed it (a late payment, or two orders settling at once) is refunded with reason `PURCHASE_LIMIT`. _(Added and agreed, Phase 8.)_
- Only a **server-verified payment** marks an order `PAID`. Two confirmations are accepted:
  1. a Razorpay **webhook** whose HMAC-SHA256 signature over the raw body (webhook secret) is valid;
  2. the **Checkout callback**: its signature (HMAC of `order_id|payment_id` with the key secret) is verified on the server, then the server fetches the payment from Razorpay and confirms its status is `captured`. (If automatic capture is off in the Razorpay dashboard, an `authorized` payment is captured through the API first; Razorpay's `captured` answer is still required.)

  Never an unsigned "success" from the browser. **Strictly idempotent across both:** every confirmation (callback, webhooks, reconcile) settles in one transaction that re-reads the order, so an order gets at most one set of tickets whichever arrives first, and a second, different payment for an already settled order is refunded, never ticketed. The unique index on live tickets backs this up in the database. _(Changed and agreed 2026-11-21: verified callbacks count too, so local development works without a webhook tunnel.)_
- **Confirmation lost** (tab closed after paying, and no webhook): opening checkout queues a reconcile job for after the payment window. It asks Razorpay for the order's payments and settles any captured one exactly as a webhook would. _(Added and agreed 2026-11-21.)_
- **Refunds and emails** go through a **transactional outbox**: the job is written in the same transaction as the decision, a worker retries it with backoff, and a refund is checked against Razorpay before being created, so it never happens twice. _(Added and agreed 2026-11-21.)_

## API (`/api/v1`, Zod-validated, errors as `{ error: { code, message } }`)

| Area      | Endpoint                                                                         | Role              | Purpose                                                                                                 |
| --------- | -------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------- |
| Auth      | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`; `GET /me` | public / any      | Session Sign-up creates `user` accounts. `GET /me` adds `gate.events`, the number of events the account can work the gate for _(Changed and agreed 2026-12-09, U1: P1)_ |
| Browse    | `GET /events?q=&page=`                                                           | public            | Published events, paginated                                                                             |
| Browse    | `GET /events/:id`                                                                | public            | Detail with sections and prices                                                                         |
| Browse    | `GET /events/:id/seats`                                                          | public            | Snapshot of every seat with status available / held / sold                                              |
| Organizer | `POST /events`, `PATCH /events/:id`                                              | organizer (owner) | Create, edit                                                                                            |
| Organizer | `POST /events/:id/seat-map`                                                      | organizer (owner) | Generate seats from `{ sections: [{ sectionId, rows, seatsPerRow }] }`                                  |
| Organizer | `POST /events/:id/publish`                                                       | organizer (owner) | Open sales                                                                                              |
| Organizer | `GET /events/:id/analytics`                                                      | organizer (owner) | Totals, sales by IST day, and per section: seats, sold, held, available, revenue. Money = PAID orders only (captured and kept), at the prices paid _(Detailed, Phase 8)_ |
| Organizer | `GET /me/organizer/summary`                                                      | organizer         | Dashboard: the caller's own events by status, the upcoming ones with their sales, and tickets sold and paid revenue across all of them, by the analytics money rule _(Added and agreed 2026-12-10, U2: D9)_ _(Details agreed 2026-12-10: P9, upcoming includes drafts, excludes cancelled and started events, the next 5.)_ |
| Booking   | `POST /events/:id/holds`                                                         | user              | `{ seatIds }` + `Idempotency-Key`. 201 with order and `holdExpiresAt`, or 409 with conflicting seat ids |
| Booking   | `DELETE /orders/:id/hold`                                                        | user (owner)      | Release                                                                                                 |
| Booking   | `POST /orders/:id/checkout`                                                      | user (owner)      | Create Razorpay order, extend the hold once, return checkout payload                                    |
| Booking   | `POST /orders/:id/payment`                                                       | user (owner)      | Checkout callback: verify signature, fetch payment from Razorpay, issue tickets (or refund)             |
| Booking   | `GET /orders/:id`                                                                | user (owner)      | Status (polled after payment)                                                                           |
| Payments  | `POST /webhooks/razorpay`                                                        | provider          | Verify signature on the raw body, idempotent                                                            |
| Tickets   | `GET /me/tickets`, `GET /tickets/:id/qr`                                         | user (owner)      | Own tickets only                                                                                        |
| Gate      | `POST /scan`                                                                     | user with an active assignment to the event | `{ eventId, payload }` → `VALID`, `ALREADY_USED`, `INVALID`, `WRONG_EVENT` (+ `reason`), all HTTP 200. Rate-limited per staff member _(Changed, Phase 8: `eventId` added)_ No active assignment at all: 403, nothing logged; staff of another (or a cancelled) event: logged `WRONG_EVENT / NOT_ASSIGNED`. _(Changed and agreed 2026-12-09, U1: D2, D5)_ |
| Gate      | `GET /me/scans?eventId=&page=&limit=`                                            | user with an active assignment | Own scan history, newest first, for events the user is still assigned to _(Added, Phase 8)_ _(Changed and agreed 2026-12-09, U1: D5)_ |
| Gate      | `GET /me/assignments`, `GET/POST /events/:id/staff`, `DELETE /events/:id/staff/:staffId` | user / organizer (owner) | Events the user can work the gate for (active assignments; an empty list when none) _(Changed and agreed 2026-12-09, U1: open to every user account, P4)_; the organizer's staff list for their event: only `user` accounts can be added, and unknown, organizer and admin emails get the same 404 _(Changed and agreed 2026-12-09, U1: D1, D3)_ |
| Account   | `POST /me/organizer-application`, `GET /me/organizer-application`              | user / any        | Apply to organize (one pending at a time); read your latest application _(Added, Phase 8)_ _(Changed and agreed 2026-12-09, U1: D7)_ |
| Admin     | `GET /admin/stats`, `GET /admin/audit?action=&actorId=&targetType=&targetId=&from=&to=&page=` | admin (re-checked in the database) | Platform numbers; the append-only audit log, filtered and paged _(Added, Phase 8)_ |
| Admin     | `GET /admin/events?status=&page=&limit=`                                         | admin (re-checked in the database) | Read-only list of every event, all statuses, latest date first, with its organizer and paid sales (orders, tickets, revenue). No moderation actions _(Added and agreed 2026-12-10, U2: D10)_ _(Details agreed 2026-12-10: P11, latest date first, status filter, paging, no search.)_ |
| Admin     | `GET /admin/users?q=&role=&page=`, `PATCH /admin/users/:id/role` `{ role, reason }` | admin             | Search accounts; change a role (not your own; never the last admin; an account leaving `user` loses its gate assignments, counted in the audit record) _(Added, Phase 8)_ _(Changed and agreed 2026-12-09, U1: D4)_ |
| Admin     | `GET /admin/applications?q=&status=&page=`, `POST /admin/applications/:id/approve` or `/reject` `{ reason }` | admin | Decide organizer applications _(Added, Phase 8)_ Approval needs the applicant to still be a `user` (else 409 `NOT_A_USER`) and removes their gate assignments _(Changed and agreed 2026-12-09, U1: D4, D12)_ |
| Admin     | `GET /admin/orders?q=&status=&refundStatus=&eventId=&page=`, `GET /admin/orders/:id` | admin             | Find an order by id, buyer email or name, Razorpay order or payment id; full detail (tickets, webhook summaries, outbox jobs, audit) _(Added, Phase 8)_ |
| Admin     | `POST /admin/orders/:id/release`, `/refund`, `/refund/retry` `{ reason }`         | admin             | Release a stuck hold; whole-order refund through the outbox (refused once a ticket was scanned); retry a failed refund _(Added, Phase 8)_ |
| Ops       | `GET /healthz`, `GET /readyz`, `GET /metrics`                                    | internal          | Liveness, readiness (Mongo + Redis), Prometheus metrics                                                 |

### WebSocket (Socket.io)

- Client → server: `event:join`, `event:leave` with `{ eventId }`. One room per event.
- Server → room: `seats:update` with `{ eventId, changes: [{ seatId, status }] }`, batched every 50–100 ms.
- Server → owner only: `hold:expired` with `{ orderId }`.
- Other users only ever see "held", never who holds a seat.
- Resync: the `event:join` acknowledgement carries the current held/sold seats, read after the socket joined the room, so nothing falls between subscribing and reading. Clients rejoin on every reconnect, so this is also the reconnect resync (a small status list, not the full seat layout).

## Frontend

- **Pages:** Home/event list, Event detail with seat map, Login, Register, Checkout (countdown + pay), Order confirmation, My tickets, Apply to organize, Profile, Organizer: Dashboard, My events, Create/edit event, Seat-map generator, Analytics (an event picker, then the per-event page); Staff: Scanner (camera + manual entry, recent scans); Admin: Support desk (applications, users and roles, events, orders with support actions, audit log, platform stats). _(Changed and agreed 2026-12-10, U2: Profile, D8; Dashboard and the Analytics picker, D9; admin Events, D10.)_ _(Changed and agreed 2026-12-10, U2: P8, admins get Profile too; P10, `/organizer` is the Dashboard and My events moved to `/organizer/events`.)_
- **Navigation:** one navbar for desktop and mobile, built from the account's role (and gate assignments): only pages that exist are linked, and each link's page admits its reader. The current page is marked (`aria-current`). Signed-in accounts have an account menu with Profile and Log out. _(Changed and agreed 2026-12-10, U2: D11.)_ The cached data of the previous account is dropped on login, sign-up and logout. _(Changed and agreed 2026-12-10, U2: audit L4, P7.)_
- **Seat map:** SVG from seat `x`, `y`. Statuses: available, selected, held, sold, distinguished by colour **and** pattern or icon. Seat statuses in a normalized `Map<seatId, status>` so a socket update changes only the named seats. Zoom/pan with a `viewBox` transform. Keyboard selectable.
- **Behaviour:** countdown from server `holdExpiresAt` corrected by a server-time offset; on 409, highlight and deselect the taken seats and keep the rest; disable pay while a request is in flight; loading skeletons, empty states and clear errors everywhere.

## Security

- argon2 hashes; httpOnly, Secure, SameSite cookies; CSRF protection on state-changing routes; rotating refresh tokens.
- Razorpay credentials only from environment variables; the API refuses to start without them, and refuses live keys outside `NODE_ENV=production`. Amounts always come from the server's order, never the browser. _(Live-key refusal added and agreed 2026-11-21.)_
- Ownership and role checks on every route (no IDOR).
- QR payload = ticket id + HMAC-SHA256 signature with a server secret, validated only on the server (the scanner sends the raw text). Scan = check the staff assignment and the signature, then, in one transaction, a conditional update `{ _id, status: VALID } → USED` and the `scanLogs` row; simultaneous scans conflict and retry, so exactly one is `VALID`. Log every scan.
- Redis sliding-window rate limits on login, holds and checkout, per user and per IP.
- Login, sign-up and account recovery (SR-28). _(Final R1 to R7 design agreed 2026-11-22, with implementation conditions (`docs/decisions.md`); being built in Phase 9 steps 7 to 9; automatic sign-in after a password reset agreed.)_ Per IP: 60 requests and 20 failures a minute. Per account and IP: 5 free failures, then restrictions of 1 minute doubling to 15 at most. Per account across IPs: the same from 20 failures, never a lockout (time-limited restrictions on new password logins only, cleared by a successful login or a password reset). Trusted devices: a signal that moves the account-wide restriction to 50 failures, never a bypass. Sign-up: 20 a minute and 200 an hour per IP, 5 an hour per email. Password reset by an emailed single-use link (30 minutes). Every failure and every restriction answers the same for real and made-up accounts.
- A role changed by an admin reaches the person's session at once: the web client treats a 403 `FORBIDDEN` as a possibly stale role, refreshes the session once (the refresh re-reads the role from the database) and replays the request; a genuine 403 stays a 403. Exactly one refresh per request, never a loop; every `FORBIDDEN` is raised before anything changes (role middleware, or inside a transaction that aborts), so the replay cannot repeat an action. Admin routes re-check the role in the database on every request. _(Agreed 2026-11-21.)_
- Sessions: every authenticated request and every live-update handshake checks that the session is still open (an ended session stops working at once); ending a session, an admin role change and an approved organizer application close all of the user's live connections. _(Agreed 2026-11-22.)_
- Content-Security-Policy with only the external origins Razorpay Checkout needs; inline styles only on the order page, never inline scripts; Razorpay's tracking blocked; Razorpay's risk-detection script blocked too, never a `*.razorpay.com` wildcard, reconsidered only after live-mode testing and Razorpay's confirmation of its necessity, data collection and exact CSP requirements (SR-21). HSTS only on HTTPS answers in production. The exact headers are listed and tested (`docs/security-review.md`). _(Agreed 2026-11-22.)_
- Retention: finished background jobs and webhook summaries are deleted after 90 days; failed jobs are kept until resolved; webhook event ids are kept permanently so an old retry is never processed as new; financial records (orders with their payments and refunds, and the audit log) are retained with no automatic deletion, and a formal retention period based on the applicable legal and accounting requirements must be set before production operation; no unnecessary personal or payment data is stored. _(Agreed 2026-11-22.)_
- `helmet`, CORS allowlist, Zod on every input, no raw user input in queries (guard against NoSQL operator injection, for example strip keys starting with `$`).

## Testing

- **Unit:** seat generator, totals, HMAC sign/verify.
- **Integration (Supertest + MongoMemoryReplSet + real Redis):**
  - 100 parallel hold requests for the same seat → exactly 1 success, 99 conflicts.
  - Hold expires → seat available again and broadcast sent.
  - Same webhook sent 5 times concurrently → one set of tickets.
  - Payment after expiry with seats taken → refund path.
  - Redis flushed mid-flow → second ticket rejected by the unique index.
  - Double scan → `VALID` then `ALREADY_USED`.
  - User A cannot read user B's order or tickets.
  - Phase 8: 10 simultaneous scans of one ticket → exactly one `VALID`; scan and log atomic; unassigned staff and other-event tickets → `WRONG_EVENT`; two orders of one buyer settling at once cannot pass the purchase limit; two admins demoting each other never leave zero admins; a support refund racing a gate scan resolves one way only; every admin action writes exactly one audit record and a failed one writes none; analytics totals match an independent count.
- **Payments:** the Razorpay client runs against a mock of Razorpay's HTTP API in tests (no fake provider in the app). `pnpm razorpay:check` and `pnpm e2e:purchase` use the real test-mode API. _(Added and agreed 2026-11-21.)_
- **E2E (Playwright):** two browser contexts race for one seat; full purchase with test payment; Phase 8: `pnpm e2e:gate` (buy, then scan on a phone-sized scanner: valid, already used, invalid) and `pnpm e2e:admin` (apply and approve, promote to staff, support refund, audit log). _(Agreed 2026-11-21: part of the standard regression run below.)_
- **Standard regression run** before a phase is called done: `pnpm lint`, `pnpm test`, then with the app running `pnpm e2e:realtime`, `pnpm e2e:purchase`, `pnpm e2e:gate` and `pnpm e2e:admin` (the last three use Razorpay's real test mode). _(Agreed 2026-11-21.)_ _(Agreed 2026-11-22: `pnpm e2e:recovery` (forgot password, the email, reset, signed in; a restricted account recovered) joins this run when it is built, in Phase 9 step 8.)_
- **Load (k6):** 5,000 virtual users holding random seats among 2,000 on one event (assert zero double holds and zero double tickets); flash-sale ramp recording p50/p95/p99 latency and error rate; WebSocket fan-out latency. Also run the naive Phase 3 version (git tag `naive-booking`) with the same script for a before/after comparison. Save results with machine details in `docs/load-test-results.md`. Never invent numbers.

## Deployment

- Multi-stage Dockerfiles (non-root) for `api`, `worker`, `web`.
- `docker-compose.yml` (dev): Mongo as single-node replica set with an init/healthcheck, Redis, api, worker, web.
- `docker-compose.prod.yml`: one VPS running Caddy (automatic HTTPS, serves the built frontend, load-balances **two api instances**), worker, Redis; MongoDB Atlas for the database.
- GitHub Actions: on pull requests run lint, unit and integration tests; on merge to `main` build images, push to GitHub Container Registry, SSH to the server and `docker compose pull && docker compose up -d`.
- Seed one public demo event so a recruiter can try the app in 30 seconds; reset it on a schedule.

## Phases (stop after each one)

1. **Foundations:** monorepo, ESLint/Prettier, Docker Compose (Mongo replica set + Redis), Express skeleton with health routes, auth with roles, shared Zod package, CI running lint + tests. _Done when:_ `docker compose up` works, login works per role, CI is green.
2. **Events and seats:** organizer CRUD, sections, seat-map generator, publish, public list/detail/seat snapshot, seed script with a 2,000-seat event. _Done when:_ a published event returns all seats from `GET /events/:id/seats`.
3. **Seat map UI + naive booking:** SVG seat map, selection, totals, simple order creation with no concurrency protection. Tag it `naive-booking`. _Done when:_ a buyer can create a PENDING order from the UI.
> **Revised order (agreed 2026-11-20).** Redis and Docker are deferred to the end. Correctness comes
> from MongoDB constraints first; Redis is added last as a measured speed layer. Phases 1-3 are done.
> See `docs/decisions.md` ("Revised roadmap") for the reasoning and the known gaps until Redis lands.

> **Roles (agreed 2026-11-20; changed and agreed 2026-12-09, Upgrade U1: three roles, D1 to D7 and D12).** Details: `docs/roles.md`.
>
> | Role | Responsibilities |
> | --- | --- |
> | User | Public sign-up. Browse, hold, release, pay; own orders and tickets only; apply to organize. An organizer can add a user to their event's staff list: while the event is not cancelled, that user can scan its tickets and see their own scans for it. Gate access is this per-event assignment, not a role. |
> | Organizer | Granted by an admin (via an approved application). Runs **own** events: create/edit, tiers, seat map, publish, analytics; adds user accounts to their events' staff lists. Does not buy tickets. |
> | Admin | Approves organizers, manages roles (only admins grant admin), support actions on any order, platform stats. Does not buy tickets. All actions audit-logged. |
>
> Before U1 the roles were buyer, organizer, staff and admin; `buyer` and `staff` became `user` (`docs/migrations.md`). Leaving the `user` role removes the account's gate assignments (D4). _(Changed and agreed 2026-12-09, U1: P2, the API refuses to start in production while accounts have a pre-U1 role and warns in development; P3, an access token issued before the migration that says `buyer` or `staff` reads as `user`; P5, gate routes read the role and the assignments from the database on every request; P6, gate staff land on the home page after logging in, like every user.)_

4. **Holds and concurrency (MongoDB):** `seatHolds` collection with a unique `{ eventId, seatId }` index, all-or-nothing multi-seat hold in one transaction, expiry by `expiresAt` + in-process sweeper (TTL index as backstop), idempotency keys, one-hold-per-user rule, release endpoint, unique partial index on live tickets, in-memory rate limits (per instance, documented gap), countdown on the order page, all concurrency integration tests. _Done when:_ the 100-parallel-holds test passes (exactly 1 winner) and expired holds free themselves.
5. **Organizer UI + event staff:** My events, create/edit event, sections, seat-map generator, publish. Organizers assign and remove staff for **their own** events (`eventStaff` assignments); staff see only their assigned events. _Done when:_ an organizer can build and publish an event and assign staff to it entirely from the UI.
6. **Real time (single instance):** Socket.io rooms, batched broadcasts, reconnect resync, private `hold:expired`. _Done when:_ two browsers see each other's holds in under a second.
7. **Payments and tickets:** Razorpay test checkout, webhook signature + idempotency, PAID transaction, expiry-vs-payment rules with refunds, HMAC QR tickets, email, My tickets. _Done when:_ duplicate webhooks create one set of tickets and late payments re-acquire or refund.
   > **Agreed 2026-11-21:** Razorpay is mandatory and the only payment provider (no fake provider, no fallback); test mode for development; missing credentials fail at startup.
   >
   > **Also agreed 2026-11-21, after the build:**
   >
   > - Payment confirmation by a verified webhook **or** a verified Checkout callback (signature checked on the server, payment fetched from Razorpay and confirmed `captured`), strictly idempotent so the two can never issue duplicate tickets.
   > - Four spec changes: (1) a 10-minute payment window instead of skipping expiry; (2) the webhook event saved atomically within the payment transaction; (3) only a summary of each webhook stored, never the full payload; (4) a transactional outbox for refunds and emails.
   > - The reconcile job for lost confirmations.
   >
   > Reasons in `docs/decisions.md`.
8. **Gate, analytics, anti-fraud, admin:** scanner page + scan log (staff can scan only events they are assigned to; other events give `WRONG_EVENT`), organizer analytics, purchase caps. Admin page: approve "apply to organize" requests, manage roles (only admins grant admin), support actions on any order (view, cancel/refund, release a stuck hold). Admins no longer buy tickets (support powers instead of the blanket bypass). Every role change and support action is written to an `auditLogs` collection. _Done when:_ double scan gives `ALREADY_USED`, an unassigned staff member gets `WRONG_EVENT`, analytics totals match the data, and every admin action appears in the audit log.
   > **Built and approved 2026-11-21** in the nine agreed steps (one commit each). Six further decisions made while building were agreed on 2026-11-21 with clarifications: one stale-role refresh per forbidden response, never repeating an action; tickets per buyer 1-20, default 6, validated in the form and the API; QR codes never shown as readable text, manual entry by pasting from an external QR reader, validation always on the server; 120 scans per minute per staff member, counting unsuccessful scans as well as successful ones; rejected applicants may reapply and approved applications stay readable; `e2e:gate` and `e2e:admin` in the standard regression run. Details in `docs/decisions.md`.
   > **Phase 8 decisions (agreed 2026-11-21).** Proposed as 12 plan decisions, approved with clarifications, then approved as this final list of 17:
   >
   > 1. **No admin bypass.** Removed from `requireRole`, order ownership, event ownership and the web page guard. Admins cannot hold seats, pay, or edit events; admin operations live only under `/api/v1/admin/*`, separate from buyer and organizer routes.
   > 2. **Admin authorization is re-checked in the database on every admin request** (a demoted admin loses access at once). Other role changes take effect at the next token refresh (at most `ACCESS_TOKEN_TTL_MIN`, 15 minutes).
   > 3. **Staff are existing registered accounts promoted by an admin.** Admins never create accounts or handle passwords. `create-user` stays only to bootstrap the first admin. _(Superseded 2026-12-09 by Upgrade U1: gate staff are `user` accounts added by the organizer, D1; leaving `user` removes assignments, D4; approval needs a `user` account, D12.)_
   > 4. **`POST /scan` takes `{ eventId, payload }`.** `WRONG_EVENT` when the ticket is for another event or the staff member is not assigned to the event.
   > 5. **QR validation happens entirely on the backend.** The scanner (camera or manual entry) sends the raw QR text; signature check, ticket lookup and the decision are all server-side. Results: `VALID` (section, row, seat; no buyer name), `ALREADY_USED` (with when), `INVALID` (bad or edited code, unknown or cancelled ticket, with a reason), `WRONG_EVENT`.
   > 6. **Scanning is atomic and safe under simultaneous requests.** Marking the ticket used (a conditional update on `status: VALID`) and writing its `scanLogs` row happen in one transaction; simultaneous scans of one ticket give exactly one `VALID`. `scanLogs` gains `eventId` and `reason`; `ticketId` is empty for unreadable codes. Scans are rate-limited per staff member.
   > 7. **Manual-entry fallback** on the scanner page for devices without a usable camera.
   > 8. **Purchase limit per buyer per event** (`maxTicketsPerBuyer`, set by the organizer, default 6), counting live tickets plus the current hold. Enforced at hold time and again at payment settlement. Settlement updates a per-buyer-per-event counter document conditionally inside the settle transaction, so concurrent settlements conflict and retry instead of both passing; a payment over the limit is refunded (reason `PURCHASE_LIMIT`). The existing Razorpay settle flow is kept; only this check is added to it.
   > 9. **Support refunds: whole orders only, with a mandatory written reason**, refused if any ticket was already scanned. Tickets cancelled, seats back on sale (broadcast), buyer emailed, reason `SUPPORT`. The refund runs through the existing transactional outbox.
   > 10. **No duplicate refunds.** One refund job per payment (`dedupeKey`), the worker checks Razorpay's refunds for the payment before creating one, and an order can move to `REFUNDED` only once. A failed refund can be retried by an admin, which re-queues the same job. Duplicate-payment refunds are linked to their order so support can see them.
   > 11. **Refund states: `PENDING` → `PROCESSING` → `SUCCEEDED`, or `FAILED`.** `PENDING`: decided and queued, not yet at Razorpay. `PROCESSING`: Razorpay accepted it and is still processing. `SUCCEEDED`: Razorpay reports it processed. `FAILED`: Razorpay reports it failed, or the job ran out of retries. States only move forward, except an admin retry (`FAILED` → `PENDING`). Replaces Phase 7's `REQUESTED` / `PROCESSED`.
   > 12. **Never zero admins, even under concurrency.** Admins cannot change their own role. Every transaction that grants or removes the admin role first writes one shared guard document, then counts the admins left and aborts if none would remain. Two simultaneous demotions both write the guard, so one conflicts, retries, sees the other's committed change and is refused (closes the write-skew race).
   > 13. **Other role rules.** Demoting staff removes their event assignments in the same transaction; an organizer application can be approved only while the applicant is still a buyer (one pending application per user). _(Superseded 2026-12-09 by Upgrade U1: gate staff are `user` accounts added by the organizer, D1; leaving `user` removes assignments, D4; approval needs a `user` account, D12.)_
   > 14. **Append-only audit log.** `auditLogs` rows hold actor, action, target (type and id), reason, timestamp and details (for example the role before and after). Written in the same transaction as the action, so an action and its record exist together or not at all. The application has no update or delete path for them.
   > 15. **Admin pages have search, filters and pagination**: users (email or name, role), applications (status), orders (order id, buyer email, Razorpay order or payment id, event, status, refund state), audit log (action, actor, target, date range). Server-side, bounded page sizes.
   > 16. **Analytics use retained captured money only:** paid orders' captured payments, minus refunded orders; sales by day in IST from capture time; revenue from prices paid; occupancy per section (sold and held over total). Plain SVG charts, no chart library.
   > 17. **Platform stats** on the admin home: users by role, orders by status, revenue (same rule as 16).
   >
   > **Build rules:** the nine-step order from the plan, one commit per step, all relevant tests run after each step, no new dependencies except `html5-qrcode` (named in the tech stack), no Phase 7 behaviour broken, this spec and `docs/decisions.md` updated as each step lands. **Tests** cover authorization (every admin route refuses non-admins and demoted admins; admins refused on buyer and organizer routes), concurrency (simultaneous scans, concurrent settlements against the purchase limit, concurrent last-admin demotions, refund racing a scan) and failure (an aborted action leaves no audit row; a failed refund retries without refunding twice).
9. **Hardening pass:** security, performance and memory review (indexes, `.lean()`, projections, bounded inputs, no leaked timers/listeners/sockets on shutdown, graceful shutdown). _Done when:_ review findings are fixed and covered by tests.
   > **Built 2026-11-22** in the five agreed steps (one commit each); steps 1 to 4 approved; step 5 approved on 2026-11-22 subject to four decisions. Three are closed: Razorpay's risk-detection script stays blocked; financial records are retained until a formal period is set; the `processedWebhooks` design. One is open: shared-IP login and sign-up limits, with additions proposed for approval. Checking them found one more gap: refunds of duplicate payments must be recorded on the order (MS-7). Decided 2026-11-22: MS-7 F1 approved; SR-28 R1, R2, R3, R6 and R7 approved, R4 approved with modifications (no permanent lockout, a recovery path), R5 replaced by a trusted-device signal. The final design, all nine spec changes and build steps 6 to 10 were agreed on 2026-11-22 with implementation conditions (`docs/decisions.md`). Step 6 (duplicate-payment records) is built; steps 7 to 10 follow, one at a time. Nine further decisions (CSP, Razorpay tracking, rate limits, sessions, security headers, demo hint, `_id` in indexes, new indexes, partial indexes) and the record-retention policy were agreed on 2026-11-22 with clarifications. Details in `docs/decisions.md`; every finding in `docs/security-review.md`.
   >
   > **Phase 9 decisions (agreed 2026-11-21, with clarifications).** Authentication stays email + password, unchanged (Google sign-in postponed to Stretch). No fake payment provider, no Razorpay fallback; all Phase 7 and 8 behaviour preserved.
   >
   > 1. **Demo accounts never in production.** Three safeguards: the demo seed refuses to run against production; the API refuses to start in production while any demo account exists; login, refresh and sign-up refuse demo emails in production. Not only `NODE_ENV`: a database that has run in production carries a marker the seed refuses, and a remote (non-local) database needs an explicit opt-in. Demo emails are matched normalized and case-insensitively. Demo credentials are never shown in production (UI or logs).
   > 2. **Recruiter demo (built in Phase 10).** No shared recruiter, admin or gate-staff credentials. Production seeds only the demo event, owned by an organizer provisioned privately (documented procedure); no organizer is ever created with a public or default password. Recruiters sign up as buyers; gate and admin pages are shown with screenshots.
   > 3. **Live-update connections follow the session.** Logout and role changes close all of the affected user's open connections (every tab and device); reconnecting uses the current session and permissions. A per-IP cap on simultaneous connections.
   > 4. **Webhook rate limit per IP**, generous enough for realistic Razorpay retry bursts (not a guarantee that a retry can never be limited: a limited delivery is retried by Razorpay, and reconcile remains the safety net). Signature verification, payment verification, idempotency and duplicate-event handling unchanged.
   > 5. **Content Security Policy** with the minimum external allowlist Razorpay Checkout needs, documented directive by directive, tested with the complete checkout flow under the policy; Phase 10's reverse proxy must serve the same policy.
   > 6. **Security review log** (`docs/security-review.md`): every finding has severity, affected area, evidence, remediation and a regression test, and is marked fixed, accepted risk or unresolved.
   >
   > **Tests:** query-plan tests check that an index is used, without depending on one exact plan shape; the 1,000-connection and shutdown tests release their resources even when an assertion fails; no existing test is weakened or removed. **Build:** five steps, one commit each, the standard regression run after each.
10. **Redis, Docker and ship:** Redis Lua hold fast path in front of the Mongo guarantee, BullMQ expiry, `@socket.io/redis-adapter`, shared Redis rate limits, `sold` set, two api instances, Docker Compose verified, CI green, k6 tests (including the `naive-booking` comparison), metrics, Sentry, production deploy with HTTPS, full README. _Done when:_ the public URL works, two api instances share holds/rate limits/sockets, and a stranger can run the project from the README.

Start with Phase 1: give me your plan for it, then wait for my OK.
