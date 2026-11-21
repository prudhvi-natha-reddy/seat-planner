# Security review log (Phase 9)

Every finding has a severity, the affected area, the evidence, the remediation and a regression
test, and a status: **fixed**, **accepted risk** (with the reason) or **unresolved** (with the plan).
Severity: critical (direct compromise), high (likely abuse with real impact), medium (needs
conditions or has limited impact), low (defence in depth).

| ID    | Severity | Area                                        | Status                 |
| ----- | -------- | ------------------------------------------- | ---------------------- |
| SR-1  | High     | Demo seed (`seed.js`)                       | Fixed (Phase 9 step 1) |
| SR-2  | Medium   | Web: event editor, staff step               | Fixed (Phase 9 step 1) |
| SR-3  | Medium   | Auth: sign-up, login, refresh in production | Fixed (Phase 9 step 1) |
| SR-4  | Low      | `create-user` script                        | Fixed (Phase 9 step 1) |
| SR-5  | High     | Live updates: logout, role changes          | Fixed (Phase 9 step 2) |
| SR-6  | Medium   | Live updates: connections per IP            | Fixed (Phase 9 step 2) |
| SR-7  | Medium   | Razorpay webhook: no rate limit             | Fixed (Phase 9 step 2) |
| SR-8  | Medium   | Web app: no Content-Security-Policy         | Fixed (Phase 9 step 2) |
| SR-9  | Medium   | Web build: demo hint keyed on `NODE_ENV`    | Fixed (Phase 9 step 2) |
| SR-10 | Low      | API: body-parser errors answered 500        | Fixed (Phase 9 step 2) |
| SR-11 | Low      | Auth: JWT algorithm not pinned              | Fixed (Phase 9 step 2) |
| SR-12 | Low      | API: cacheable responses, page-style CSP    | Fixed (Phase 9 step 2) |
| SR-13 | Low      | Auth: `/auth/refresh` not rate limited      | Fixed (Phase 9 step 2) |
| SR-14 | Low      | Auth: logout without the refresh cookie     | Fixed (Phase 9 step 2) |
| SR-15 | Low      | API: CORS origin list not trimmed           | Fixed (Phase 9 step 2) |
| SR-16 | Low      | Auth: sign-up reveals registered emails     | Accepted risk          |
| SR-17 | Low      | CSP: `style-src 'unsafe-inline'`            | Accepted risk          |
| SR-18 | Low      | Cookies: no `__Host-` prefix                | Accepted risk          |
| SR-19 | Low      | HTTP: role change waits for token refresh   | Accepted risk (agreed) |
| SR-20 | Medium   | Limits and revocation are per process       | Unresolved (Phase 10)  |

## SR-1: the demo seed could create known-password admin accounts in production

- **Severity:** High. **Area:** `apps/api/src/scripts/seed.js`.
- **Evidence:** `seedDemoEvent()` created `admin@demo.test`, `organizer@demo.test` and
  `staff@demo.test` with the password `demo-password-123`, which the README publishes, against
  whatever `MONGO_URI` it was given. Nothing checked `NODE_ENV` or the database. Run against
  production by mistake, anyone could log in as an admin.
- **Remediation:** `assertDemoSeedAllowed()` runs before anything is written and refuses on
  `NODE_ENV=production`, on the production marker (written at every production start), or on a
  non-local database without `ALLOW_DEMO_SEED_REMOTE=yes`.
- **Regression tests:** `demoGuard.test.js`: "refuses with NODE_ENV=production and writes nothing",
  "refuses a database that has run in production, even with NODE_ENV unset", "the rules".

## SR-2: the web app showed a demo login to every organizer, in production too

- **Severity:** Medium. **Area:** `apps/web/src/pages/organizer/steps/StaffStep.jsx`.
- **Evidence:** the staff field's hint said "use the demo account staff@demo.test" in every build.
- **Remediation:** the hint names the demo account only in development builds
  (`import.meta.env.DEV`); Vite removes the text from production bundles.
- **Regression test:** a production build is searched for `demo.test` and `demo-password`: 0
  files (Phase 9 step 1). Automated in step 2: `apps/web/test/productionBuild.test.js` (see SR-9).

## SR-3: nothing stopped demo accounts working in production

- **Severity:** Medium (needs a demo account to exist there). **Area:** `auth.service.js`,
  `server.js`.
- **Evidence:** login, refresh and sign-up accepted `@demo.test` addresses in every environment, and
  the API started normally with demo accounts in its database.
- **Remediation:** in production, login answers as for a wrong password, refresh revokes the session
  family, sign-up answers `EMAIL_NOT_ALLOWED`; `productionStartupChecks()` refuses to start while
  any demo account exists (case-insensitive).
- **Regression tests:** `demoGuard.test.js` safeguards 2 and 3 (mutation-checked for refresh).

## SR-4: `create-user` accepted any password for elevated accounts

- **Severity:** Low (an operator tool). **Area:** `apps/api/src/scripts/create-user.js`.
- **Evidence:** it created organizer, staff and admin accounts with any password, including the
  public demo one.
- **Remediation:** `newAccountProblem()`: elevated accounts need 12+ characters and never the demo
  password; demo addresses are refused against production.
- **Regression test:** `demoGuard.test.js`, "create-user never makes an elevated account...".

## Step 2: review scope and method

Every HTTP route (buyer, organizer, staff, admin, auth, payment, webhook, health), the Socket.io
handshake and messages, request parsing, error answers, cookies and response headers were read, and
each rule was then proved by a test that fails when the rule is removed. Each safeguard below was
checked by mutation: the code was changed to remove it, the named test failed, and the code was
restored (26 mutations, all caught after one test was added for a case the first run missed;
listed in `docs/decisions.md`, Phase 9 step 2).

**Reviewed, no finding:**

- **Role authorization and ownership.** All 47 routes are listed in `test/routeAccess.test.js` with
  who may call them; the test fails if a route exists that the table does not classify. Every
  protected route answers 401 to anonymous callers; every role-limited route answers 403 to each of
  the other roles, admins included (96 checks, no admin bypass); every route that takes another
  organizer's event, tier or staff entry, or another buyer's order or ticket, answers 404 and changes
  nothing. Admin routes re-check the role in the database (`requireAdmin`, Phase 8).
- **Input validation.** Zod on every body and query (unknown keys stripped, strings bounded, enums
  closed); ids checked with `isValidObjectId` before queries; search text regex-escaped; the webhook
  event id pattern-checked; socket messages capped at 4 KB and `eventId` at 64 characters.
- **Request size.** JSON 100 KB, webhook 256 KB raw, socket messages 4 KB; Node's 16 KB header
  limit; `qs` parameter and array limits (Express defaults).
- **Error leakage.** Unexpected errors answer `{ code: "INTERNAL", message: "Something went wrong" }`
  with nothing else (tested with an error whose message holds a host and a secret); validation
  errors return only the field messages.
- **Payments.** Webhook signature over the raw body, then the event id, then the idempotent
  transaction (Phase 7); the Checkout callback's signature and Razorpay's own `captured` status; all
  unchanged and still covered by `payments.test.js`.

## SR-5: live-update connections outlived logout and role changes

- **Severity:** High. **Area:** `modules/realtime/realtime.js`, `auth.service.js`,
  `users.service.js`, `applications.service.js`.
- **Evidence:** identity was read from the access token once, at the handshake. After a logout (on
  any device) or a role change, open sockets stayed in the user's private room until they happened
  to reconnect, and a copied access token kept connecting as the user until it expired (up to 15
  minutes) even after logout. Documented as a known gap in Phase 6.
- **Remediation:**
  - Access tokens name their session (`sid`, the refresh-token family). The handshake verifies the
    token (HS256 only), then checks the database: the session must still be open (`endedAt` unset on
    some unexpired token of the family) and the role is the account's current one, not the token's.
    Otherwise the socket connects anonymously and is told `auth:expired`.
  - Logout, a replayed refresh token (stolen-token detection) and a demo session in production end
    the whole session (`endedAt` on every token of the family) and close every connection the user
    has, on every device. An admin role change and an approved organizer application close them too,
    after the transaction commits.
  - Rotation sets only `revokedAt` on the old token, so a socket connecting during the instant between
    a refresh's two writes is not mistaken for a logged-out one.
  - A revocation that commits while a handshake is still reading the database is caught: each
    in-flight check carries a generation number per user; the connection handler closes a socket
    whose check went stale.
  - The web client reconnects after the server closes it (Socket.io does not by itself), after a
    250-1000 ms random pause; the new handshake decides who it is. Other devices come back as
    themselves; the logged-out one comes back anonymous.
- **Regression tests:** `test/liveSessions.test.js`: logout closes all tabs on all devices (4 sockets,
  2 sessions) and leaves other users alone; the other device reconnects as itself and the logged-out
  one anonymously (no private messages); a client that reconnects after a server close is itself
  again; a role change and an approval close every connection and the old token reconnects with the
  new role; a rejection closes nothing; a replayed refresh token ends the session; a rotation does
  not, including the instant between its two writes; a logout during a handshake leaves no socket in the user's room; a token without `sid` is
  anonymous. `apps/web/test/socket.test.js`: the client reconnects after a server close, only while a
  page uses the socket, and leaves other disconnects to Socket.io.

## SR-6: no limit on simultaneous connections per IP

- **Severity:** Medium (memory and file descriptors). **Area:** `realtime.js`.
- **Evidence:** any client could open connections until the process ran out of memory or descriptors.
  Known gap since Phase 6.
- **Remediation:** `SOCKET_MAX_CONNECTIONS_PER_IP` (default 50) checked in `allowRequest` on a
  connection's first request; counted per transport connection (one per tab), released on close. The
  IP is computed by Express's own `req.ip` logic with the same `TRUST_PROXY` setting
  (`lib/clientIp.js`), so `X-Forwarded-For` counts only behind a trusted proxy. The check and the
  count run in the same tick, so simultaneous handshakes cannot overshoot.
- **Regression tests:** `liveSessions.test.js`, "per-IP cap": over the cap is refused (WebSocket and
  polling), a closed connection frees its place, nothing is left in the table afterwards; 8
  simultaneous handshakes against a cap of 3 give exactly 3; a fake `X-Forwarded-For` does not
  escape the cap without a trusted proxy and is counted per forwarded IP with one.

## SR-7: the Razorpay webhook was not rate limited

- **Severity:** Medium. **Area:** `app.js`, webhook route.
- **Evidence:** anyone could post unlimited bodies to `/api/v1/webhooks/razorpay`; each costs an HMAC
  over up to 256 KB. Known gap since Phase 7.
- **Remediation:** `RATE_LIMIT_WEBHOOK_PER_IP` (default 600 per minute) per source IP, applied
  before the body is read and before the signature check, so a flood costs almost nothing. A limited
  delivery gets 429 with `Retry-After`; Razorpay retries it later, and reconcile remains the safety
  net. This does not promise that a legitimate retry can never be limited (agreed decision 4).
  Signature verification, payment verification, idempotency and duplicate handling are unchanged.
- **Regression tests:** `test/security.test.js`: a realistic burst under the default limit (30
  payments in one minute, three events each, every event delivered twice: 180 simultaneous
  deliveries) is all 200, each order is PAID with its 2 tickets, 90 event records, 30 tickets emails,
  no refund; over a limit of 3, forged deliveries are still refused by the signature check, the next
  genuine one is 429 and records nothing, another IP is unaffected, and Razorpay's retry a window
  later is applied once (then `DUPLICATE`).

## SR-8: the web app had no Content-Security-Policy

- **Severity:** Medium (defence in depth against script injection). **Area:** `apps/web`.
- **Evidence:** no CSP or other security headers on the web app's pages.
- **Remediation:** one definition, `apps/web/securityHeaders.js`, served by `vite preview` for the
  production build (`pnpm preview:web`); Phase 10's reverse proxy must serve the same values. Vite no
  longer inlines fonts as `data:` URIs, so `font-src` stays `'self'`. The dev server has no CSP (React
  hot reload needs inline scripts). The directives, each verified by running the complete checkout
  under the enforced policy:

  | Directive         | Value                                  | Why                                                                                                                               |
  | ----------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
  | `default-src`     | `'self'`                               | Anything not listed below: our origin only                                                                                        |
  | `script-src`      | `'self' https://checkout.razorpay.com` | Our bundle; Razorpay's `checkout.js`, loaded when the buyer presses Pay. No inline, no eval                                       |
  | `style-src`       | `'self' 'unsafe-inline'`               | Our CSS; `checkout.js` injects a `<style>` element and style attributes (SR-17)                                                   |
  | `img-src`         | `'self' data:`                         | Our images and QR codes (same origin); the `data:` favicon                                                                        |
  | `font-src`        | `'self'`                               | Bundled fonts                                                                                                                     |
  | `connect-src`     | `'self'`                               | API and Socket.io (same origin). Razorpay's telemetry (`lumberjack.razorpay.com`) is blocked on purpose: payment works without it |
  | `frame-src`       | `https://api.razorpay.com`             | The Checkout iframe                                                                                                               |
  | `object-src`      | `'none'`                               | No plugins                                                                                                                        |
  | `base-uri`        | `'none'`                               | No `<base>` hijacking of relative URLs                                                                                            |
  | `form-action`     | `'self'`                               | Forms post only to us (Checkout's bank step runs in Razorpay's own window)                                                        |
  | `frame-ancestors` | `'none'`                               | Nobody may frame the app (clickjacking)                                                                                           |

  Also: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `Permissions-Policy: camera=(self), microphone=(), geolocation=()` (the scanner needs the camera).
  HSTS belongs to the TLS terminator (Phase 10's Caddy).

- **Evidence the policy is enough:** against the production build with the policy enforced and
  `E2E_REQUIRE_CSP=1` (every page must carry the header; any violation on our pages fails the run):
  `e2e/purchase.mjs` (Razorpay test Checkout, Netbanking success, tickets, email, a failed payment,
  release), `e2e/gate.mjs` (scanner), `e2e/admin.mjs`, `e2e/realtime.mjs` all pass. The strict first
  attempt without `'unsafe-inline'` styles failed: the Checkout iframe never became visible.
- **Regression tests:** `apps/web/test/productionBuild.test.js`: exactly the two Razorpay origins,
  each only in its directive; no `'unsafe-inline'`/`'unsafe-eval'` for scripts, no wildcard,
  `frame-ancestors`/`object-src`/`base-uri` `'none'`; the built bundle has no inline script, inline
  handler or inlined font; the preview server sends every header on every route.

## SR-9: the demo hint depended on NODE_ENV, and the bundle check was manual

- **Severity:** Medium. **Area:** `StaffStep.jsx`, web build.
- **Evidence:** step 1 kept the demo staff address out of production with `import.meta.env.DEV`,
  which Vite derives from `NODE_ENV`. Building with `NODE_ENV=test` (as the automated check first did,
  and as a CI job might) put `staff@demo.test` in the bundle. The search was done by hand.
- **Remediation:** the hint is keyed on `import.meta.env.MODE === "development"` (only the dev
  server); every `vite build` is production mode whatever `NODE_ENV` says. Production builds have no
  source maps (they would publish the original source, dev-only text included).
- **Regression test:** `productionBuild.test.js` builds the real bundle on every `pnpm test` (with
  `NODE_ENV=test`, the harder case) and fails on `demo.test`, `demo-password`, any server secret from
  the developer's `.env` (secrets, passwords, URIs), or any source map.

## SR-10: body-parser errors were answered with a logged 500

- **Severity:** Low. **Area:** `middleware/errorHandler.js`.
- **Evidence:** malformed JSON or a body over the limit fell through to the generic handler: 500,
  logged as an unhandled error. For the webhook, a 5xx makes Razorpay retry an oversized body for
  a day.
- **Remediation:** body-parser error types map to a fixed 4xx: `INVALID_JSON` (400),
  `PAYLOAD_TOO_LARGE` (413) and `BAD_REQUEST`; the parser's own message is not echoed.
- **Regression tests:** `security.test.js`, "request bodies".

## SR-11: the access-token algorithm was not pinned

- **Severity:** Low (jsonwebtoken 9 already refuses `none`). **Area:** `middleware/auth.js`.
- **Evidence:** `jwt.verify` accepted HS384 and HS512 tokens made with the same secret.
- **Remediation:** sign and verify with HS256 only.
- **Regression test:** `security.test.js`, "only HS256 is accepted".

## SR-12: API responses could be cached and carried a page-style CSP

- **Severity:** Low. **Area:** `app.js`.
- **Evidence:** no `Cache-Control` on personal JSON (orders, tickets, `/me`); helmet's default CSP is
  written for HTML pages.
- **Remediation:** `Cache-Control: no-store` on every `/api` answer unless a route sets its own (the
  QR code keeps `private, no-store`); API CSP `default-src 'none'; frame-ancestors 'none'`.
- **Regression test:** `security.test.js`, "security headers".

## SR-13: `/auth/refresh` was not rate limited

- **Severity:** Low (each call is a database write). **Area:** `auth.routes.js`.
- **Remediation:** `RATE_LIMIT_REFRESH_PER_IP` (default 60 per minute), its own budget so busy tabs
  cannot use up the login budget.
- **Regression test:** `security.test.js`, "session refresh has its own per-IP budget".

## SR-14: logout without the refresh cookie left the session open

- **Severity:** Low. **Area:** `auth.service.js`.
- **Evidence:** logout used only the refresh cookie; without it, nothing was revoked.
- **Remediation:** it falls back to the verified access token's `sid`, and only when that session
  belongs to the token's own user.
- **Regression tests:** `security.test.js`, "logout with only the access token ends that session",
  "logout cannot end someone else's session by naming its id".

## SR-15: the HTTP CORS origin list was not trimmed

- **Severity:** Low. **Area:** `app.js`.
- **Evidence:** `CORS_ORIGIN="a, b"` allowed `a` and `" b"` for HTTP while the socket check trimmed.
- **Remediation:** trimmed like the socket check. **Regression test:** `security.test.js`, "CORS".

## SR-16 (accepted risk): sign-up reveals that an email is registered

- **Severity:** Low. `POST /auth/register` answers 409 `EMAIL_TAKEN`. Login does not enumerate.
- **Why accepted:** telling people their address already has an account is the expected sign-up
  behaviour; the route is rate limited per IP (`RATE_LIMIT_AUTH_PER_IP`). Revisit if email
  verification is added.

## SR-17 (accepted risk): `style-src 'unsafe-inline'`

- **Severity:** Low. **Why accepted:** required by Razorpay Checkout (SR-8 evidence); a hash would break
  whenever Razorpay changes its CSS and `checkout.js` does not take a nonce. Injected CSS cannot run
  script; scripts stay strict.

## SR-18 (accepted risk): cookies without the `__Host-` prefix

- **Severity:** Low. **Why accepted:** the refresh cookie is path-scoped to `/api/v1/auth`, which
  `__Host-` forbids, and development runs over plain HTTP. The app and API share one origin; cookies
  are httpOnly (session), Secure in production and SameSite=Lax (tested).

## SR-19 (accepted risk, agreed in Phase 8): HTTP role changes wait for the next token refresh

- **Severity:** Low. Non-admin HTTP routes trust the role in the access token for up to
  `ACCESS_TOKEN_TTL_MIN` (Phase 8 decision 2); admin routes re-check the database every request, and
  live-update connections now re-check at every handshake (SR-5).

## SR-20 (unresolved, Phase 10): limits, caps and revocation live in one process

- **Severity:** Medium once there are two API instances; none with one.
- **Evidence:** rate limits, the per-IP connection count and the handshake generation table are in
  memory; the revocation event travels on the in-process bus.
- **Plan (Phase 10):** Redis-backed limiters and connection counts; the Socket.io Redis adapter, so
  `disconnectSockets` reaches every instance; the revocation event published through Redis so every
  instance bumps its in-flight generations.

## Step 3: performance review

**Method.** Every query the API sent during the whole test suite (11,717 queries, 140 distinct
shapes) was recorded through Mongoose's debug hook, tagged with the line of `src/` that issued it,
and planned by MongoDB against a database with the app's indexes (`pnpm --filter @ticketing/api
query-audit`). A query was flagged when its winning plan contains a `COLLSCAN` (reads the whole
collection) or a `SORT` stage (sorts in memory). The first run flagged 28 shapes with a collection
scan and 18 with an in-memory sort; after the fixes, only the accepted ones below remain. Numbers
below are from `pnpm --filter @ticketing/api query-bench` (production-like volumes in an in-memory
MongoDB 7.0.24; AMD Ryzen 5 5600H, 12 threads, 15 GB, Windows 11; median of 25 runs).

**Severity for performance findings:** high (cost grows with all data ever written, on a path every
buyer or payment takes), medium (grows with data on a common path), low (admin pages or bounded
growth).

| ID   | Severity | Area                                           | Status        |
| ---- | -------- | ---------------------------------------------- | ------------- |
| PF-1 | High     | Payments: Razorpay-id and outbox lookups       | Fixed         |
| PF-2 | Medium   | Paginated lists sorted in memory               | Fixed         |
| PF-3 | Low      | Public seat map sorted in memory               | Fixed         |
| PF-4 | Low      | Support desk: order page and payment-id search | Fixed         |
| PF-5 | Low      | Platform stats and unfiltered page counts      | Fixed         |
| PF-6 | Low      | Free-text search                               | Accepted risk |
| PF-7 | Low      | Small in-memory sorts                          | Accepted risk |

### PF-1: payment lookups read the whole orders and outbox collections

- **Severity:** High. **Area:** `payments.service.js` (webhook, Checkout callback, reconcile, refund
  webhooks), `outbox.js` (every enqueue), `admin/orders.service.js`.
- **Evidence:** the indexes on `providerOrderId`, `refund.providerPaymentId` and `dedupeKey` are
  partial on `{ $type: "string" }`. MongoDB uses a partial index only when the query provably falls
  inside its filter, and `{ providerOrderId: "order_x" }` does not count, so every lookup scanned
  the collection. The outbox upsert runs inside the payment transactions, so each scan also held a
  transaction open. With 50,000 orders: 50,000 documents read, 59.9 ms per webhook lookup; 50,000
  jobs: 53.2 ms per enqueue.
- **Remediation:** `onStringIndex(value)` (`lib/db.js`) writes the lookup as
  `{ $eq: value, $type: "string" }`, which MongoDB matches to the index: 1 document read, 1.5 ms.
  The indexes themselves are unchanged: changing a unique index's filter means dropping it, and for
  that moment nothing would stop duplicates.
- **Regression test:** `test/queryPlans.test.js` (no query scans a collection; the hot paths are
  among those checked). Mutation-checked for each of the four call paths.

### PF-2: paginated lists were sorted in memory

- **Severity:** Medium. **Area:** public event list, organizer's events, staff scan history, admin
  users, orders, applications and audit log.
- **Evidence:** lists sort by `{ field, _id }` (a stable page order), but the indexes ended at
  `field`, so MongoDB read every matching document and sorted them for each page. Admin orders
  filtered by status had no status-and-date index at all. Measured: public event list (1,500
  published events) 1,500 documents and 7.6 ms per page; admin PAID orders (25,000) 25,001 documents
  and 114.6 ms per page.
- **Remediation:** `_id` appended to those indexes, plus `{ status, createdAt, _id }` on orders and
  `{ createdAt, _id }` on applications; the refund-state index uses an `$exists` filter so it can be
  used. Now 20 documents and 1.5-1.8 ms per page. The replaced indexes are dropped at start-up
  (`SUPERSEDED_INDEXES`, all non-unique, only after their replacements are built).
- **Regression tests:** `queryPlans.test.js` (no in-memory sort; superseded indexes dropped).

### PF-3: the public seat map sorted up to 5,000 seats on every page view

- **Severity:** Low. **Area:** `seats.service.js` `getSeatSnapshot`.
- **Evidence:** sorted by `{ y, x }` in memory; 72.3 ms for 5,000 seats.
- **Remediation:** index `{ eventId, y, x }` (seats are written once): no sort, 54.7 ms. Most of the
  remaining time is reading the 5,000 seats themselves.
- **Regression test:** `queryPlans.test.js`.

### PF-4: support's order page and payment-id search read whole collections

- **Severity:** Low (admin, but `webhookevents` and `outboxjobs` grow with every order).
- **Remediation:** indexes `webhookevents.providerOrderId`, `outboxjobs.payload.orderId` and
  `orders.payment.providerPaymentId`; reconcile and refund jobs found by their dedupe keys (the unique
  index) instead of payload fields.
- **Regression test:** `queryPlans.test.js`.

### PF-5: platform stats and the unfiltered page count read whole collections

- **Severity:** Low. **Area:** `adminViews.service.js`, `lib/paginate.js`.
- **Remediation:** users, events and orders are counted per known value from an index (no document
  read) instead of a `$group` over every document; live tickets are counted from the live-ticket
  index; an unfiltered list's total uses the collection's own count (O(1)).
- **Regression test:** `queryPlans.test.js`; the admin stats test still checks the numbers.

### PF-6 (accepted risk): free-text search

- **Severity:** Low. Support's search by name, email or organization is a case-insensitive
  substring match, which no B-tree index can answer, so it reads the users or applications
  collection. **Why accepted:** admin-only, one page at a time, user lookups capped at 200. The
  public event search (`?q=`) reads only published events through the status index and filters
  them. A text index is the upgrade if either grows.

### PF-7 (accepted risk): small in-memory sorts

- **Severity:** Low. One event's price tiers, one event's staff (at most 50), one staff member's
  assigned events, one order's webhooks and outbox jobs, and the support search by a Razorpay order
  or payment id (one order, plus any duplicate-payment refunds linked to it). Each set is small by
  construction; `queryPlans.test.js` allows exactly these and no others.
