# Security review log (Phase 9)

Every finding has a severity, the affected area, the evidence, the remediation and a regression
test, and a status: **fixed**, **accepted risk** (with the reason) or **unresolved** (with the plan).
Severity: critical (direct compromise), high (likely abuse with real impact), medium (needs
conditions or has limited impact), low (defence in depth). Performance (PF) and memory (MS)
findings use the same scale for their impact.

## Final status (end of Phase 9, 2026-11-22)

The nine decisions proposed in steps 2 and 3 were agreed on 2026-11-22 with clarifications, built in
step 5 (below). Step 5 was approved on 2026-11-22 subject to four further decisions ("After step 5",
below): three are closed, one (SR-28) is a proposal awaiting approval, and checking them found one
new gap (MS-7). The final configuration (headers, CSP, rate limits, session revocation, indexes,
retention) is in "Reference" at the end.

| ID    | Severity | Finding                                                     | Final status                      |
| ----- | -------- | ----------------------------------------------------------- | --------------------------------- |
| SR-1  | High     | Demo seed could create known-password admins in production  | Fixed (step 1)                    |
| SR-2  | Medium   | Demo login shown to every organizer                         | Fixed (step 1; SR-9, SR-27)       |
| SR-3  | Medium   | Demo accounts usable in production                          | Fixed (step 1)                    |
| SR-4  | Low      | `create-user` accepted weak passwords for elevated accounts | Fixed (step 1)                    |
| SR-5  | High     | Live connections outlived logout and role changes           | Fixed (step 2; HTTP too: SR-22)   |
| SR-6  | Medium   | No per-IP connection cap                                    | Fixed (step 2; shared IPs: SR-24) |
| SR-7  | Medium   | Webhook not rate limited                                    | Fixed (step 2)                    |
| SR-8  | Medium   | No Content-Security-Policy                                  | Fixed (step 2; narrowed: SR-26)   |
| SR-9  | Medium   | Demo hint depended on `NODE_ENV`; bundle check manual       | Fixed (step 2)                    |
| SR-10 | Low      | Body-parser errors answered 500                             | Fixed (step 2)                    |
| SR-11 | Low      | JWT algorithm not pinned                                    | Fixed (step 2)                    |
| SR-12 | Low      | API answers cacheable; page-style CSP                       | Fixed (step 2)                    |
| SR-13 | Low      | `/auth/refresh` not rate limited                            | Fixed (step 2; shared IPs: SR-23) |
| SR-14 | Low      | Logout without the refresh cookie left the session open     | Fixed (step 2)                    |
| SR-15 | Low      | CORS origin list not trimmed                                | Fixed (step 2)                    |
| SR-16 | Low      | Sign-up reveals registered emails                           | Accepted risk                     |
| SR-17 | Low      | `style-src 'unsafe-inline'` on every page                   | Superseded by SR-26 (fixed)       |
| SR-18 | Low      | Cookies without the `__Host-` prefix                        | Accepted risk                     |
| SR-19 | Low      | HTTP role changes wait for the next token refresh           | Accepted risk (agreed in Phase 8) |
| SR-20 | Medium   | Limits, caps and revocation live in one process             | Unresolved: Phase 10 (Redis)      |
| SR-21 | Low      | Razorpay's risk-detection script blocked by the CSP         | Accepted risk (2026-11-22)        |
| SR-22 | Medium   | Access tokens outlived their ended session (HTTP)           | Fixed (step 5)                    |
| SR-23 | Low      | Refresh budget shared behind one IP                         | Fixed (step 5)                    |
| SR-24 | Low      | Live-connection cap shared behind one IP                    | Fixed (step 5)                    |
| SR-25 | Low      | HSTS over plain HTTP; `X-Frame-Options` disagreed with CSP  | Fixed (step 5)                    |
| SR-26 | Low      | Inline styles allowed on every page                         | Fixed (step 5): order page only   |
| SR-27 | Low      | A development-mode build kept the demo hint                 | Fixed (step 5)                    |
| SR-28 | Low      | Login and sign-up budget shared behind one IP               | Unresolved: agreed, steps 7 to 9  |
| SR-29 | Low      | Staff-list form shows that an email has a user account (U1) | Accepted risk (D3, 2026-12-09)    |
| PF-1  | High     | Payment lookups read whole collections                      | Fixed (step 3)                    |
| PF-2  | Medium   | Paginated lists sorted in memory                            | Fixed (step 3; revised: PF-8)     |
| PF-3  | Low      | Seat map sorted in memory                                   | Fixed (step 3)                    |
| PF-4  | Low      | Support desk read whole collections                         | Fixed (step 3)                    |
| PF-5  | Low      | Stats and page counts read whole collections                | Fixed (step 3)                    |
| PF-6  | Low      | Free-text search                                            | Accepted risk                     |
| PF-7  | Low      | Small in-memory sorts                                       | Accepted risk                     |
| PF-8  | Low      | A partial index unused by its query; two needless `_id`     | Fixed (step 5)                    |
| MS-1  | Medium   | Shutdown untested; one failure ended it half-way            | Fixed (step 4)                    |
| MS-2  | Low      | Razorpay calls left 10-second timers                        | Fixed (step 4)                    |
| MS-3  | Low      | Disconnected sockets' join budgets kept                     | Fixed (step 4)                    |
| MS-4  | Low      | Login limiter memory under a flood                          | Fixed (step 4)                    |
| MS-5  | Low      | Records with no retention period                            | Fixed (step 5), as decided        |
| MS-6  | Low      | Stored job errors could hold an email address               | Fixed (step 5)                    |
| MS-7  | Medium   | Duplicate-payment refunds kept only in 90-day records       | Fixed (step 6)                    |

Being built: SR-28 (the agreed R1 to R7 design, with password reset as the recovery path), in steps 7
to 9 (`docs/decisions.md`). MS-7 was fixed in step 6. Open for Phase 10: SR-20. Before production
operation: a formal retention period for financial records (MS-5), and SR-21 reconsidered after
live-mode testing.

## Steps 1 and 2: findings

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
| SR-17 | Low      | CSP: `style-src 'unsafe-inline'`            | Superseded by SR-26    |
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

  | Directive         | Value                                                    | Why                                                                                                                               |
  | ----------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
  | `default-src`     | `'self'`                                                 | Anything not listed below: our origin only                                                                                        |
  | `script-src`      | `'self' https://checkout.razorpay.com`                   | Our bundle; Razorpay's `checkout.js`, loaded when the buyer presses Pay. No inline, no eval                                       |
  | `style-src`       | `'self'` (order pages: `'self' 'unsafe-inline'`, step 5) | Our CSS; on the order page also the `<style>` element and style attributes `checkout.js` injects (SR-26)                          |
  | `img-src`         | `'self' data:`                                           | Our images and QR codes (same origin); the `data:` favicon                                                                        |
  | `font-src`        | `'self'`                                                 | Bundled fonts                                                                                                                     |
  | `connect-src`     | `'self'`                                                 | API and Socket.io (same origin). Razorpay's telemetry (`lumberjack.razorpay.com`) is blocked on purpose: payment works without it |
  | `frame-src`       | `https://api.razorpay.com`                               | The Checkout iframe                                                                                                               |
  | `object-src`      | `'none'`                                                 | No plugins                                                                                                                        |
  | `base-uri`        | `'none'`                                                 | No `<base>` hijacking of relative URLs                                                                                            |
  | `form-action`     | `'self'`                                                 | Forms post only to us (Checkout's bank step runs in Razorpay's own window)                                                        |
  | `frame-ancestors` | `'none'`                                                 | Nobody may frame the app (clickjacking)                                                                                           |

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

## SR-17 (superseded by SR-26 in step 5): `style-src 'unsafe-inline'`

- **Step 5:** narrowed to documents loaded at the order page; every other page is `style-src 'self'`
  (SR-26). The reasoning below still holds for the order page.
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

## Step 4: memory and shutdown review

**Method.** Everything the API keeps in memory or keeps running was listed and checked: module and
closure state (`Map`s, `Set`s, arrays), timers, event listeners, sockets and servers, the database
and mail connections, in the API and the web client. Two tests then prove the result end to end,
and each cleanup was removed in turn to check a test fails without it (14 mutations, all caught after
one test was strengthened).

| ID   | Severity | Area                                             | Status         |
| ---- | -------- | ------------------------------------------------ | -------------- |
| MS-1 | Medium   | Shutdown sequence (`server.js`, `dev-memory.js`) | Fixed          |
| MS-2 | Low      | Razorpay client: request timers                  | Fixed          |
| MS-3 | Low      | Live updates: join budget per socket             | Fixed          |
| MS-4 | Low      | Login limiter: memory under a flood              | Fixed          |
| MS-5 | Low      | Stored records with no retention period          | Fixed (step 5) |

**Reviewed, no finding:**

- **Background work** (`intervalTask.js`): one unref'd interval per worker, runs never overlap,
  `stop()` clears the interval and waits for the run in hand.
- **Seat batcher:** no interval; one unref'd timeout armed by the first change and cleared by the
  flush; the buffer is emptied on every flush and dropped on close.
- **Per-connection state** (`realtime.js`): per-IP counts and in-flight handshake entries are
  deleted when they reach zero; rooms are deleted by Socket.io when empty; per-socket closures go
  with the socket. Proved at 1,000 connections (below).
- **Rate limiters:** at most 100,000 keys each, stale keys pruned on the request path, no timers.
- **Web client:** every socket and DOM listener and the countdown interval are removed on unmount;
  the seat journal holds entries only while a seats request is in flight; one socket per tab, closed
  5 s after the last live page.
- **HTTP server:** Node 22 defaults (60 s header and 300 s request timeouts, idle keep-alive
  connections closed by `server.close()`).

**The two tests:**

- `test/lifecycle.test.js` starts the real process start-up (`lifecycle.js`, as `server.js` does)
  and calls `stop()` while an HTTP checkout and an outbox reconcile job are both waiting on
  Razorpay. Both finish (the checkout answers 200, the job is `DONE`); all three Socket.io clients
  are disconnected; new connections are refused; the database is disconnected; the bus has its
  original listeners; no timer created by `src/` is still alive (tracked with `async_hooks`); no
  TCP server or socket is left over; a second `stop()` during the drain joins the first. Also: a
  failing step does not skip the later ones; a refused production start-up releases the database.
- `test/liveScale.test.js` opens 1,000 simultaneous connections (100 of them signed in: 10 users x
  10 sessions), all joined to one event. One hold reaches all 1,000; a revocation closes exactly that
  user's 10; when everyone leaves, every per-connection structure on the server is empty
  (engine clients, sockets, rooms, per-IP entries, handshakes in flight, join budgets, pending
  batches), and the heap returns to within 25% of its starting point. Measured over four runs (this
  machine; clients and server in one process, so the heap counts both): connected in 1.5-1.6 s,
  fan-out to all 1,000 in 210-230 ms, about 28-29 KB per connection, 2.0-3.4 MB of 27-28 MB still
  held after all left (garbage-collected twice before each reading).

Both release every client, server and database connection in `afterEach`, also when an assertion
fails (agreed clarification 7).

## MS-1: graceful shutdown was untested, and one failure ended it half-way

- **Severity:** Medium. **Area:** `server.js`, `scripts/dev-memory.js`.
- **Evidence:** the start-up and shutdown sequence was top-level code, copied in two entry points,
  and no test ran it. Each shutdown step was awaited in a row inside a signal handler, so if one
  threw (a mail pool already closed, a database error), the rejection was unhandled: Node ended the
  process at once and the later steps (database, mailer, Redis) never ran. A second `stop()` would
  also have run every step again, concurrently with the first.
- **Remediation:** `src/lifecycle.js` `startApi()` is the one start-up and shutdown, used by both
  entry points. `stop()` runs each step in order whatever happens to the others, logs and returns
  the failures (`server.js` exits 1 if there were any), and returns the same promise to every
  caller. Order: workers finish the job in hand, then Socket.io and HTTP (in-flight requests
  finish), then the database, mailer and Redis.
- **Regression tests:** `lifecycle.test.js` (all three tests).
- **Not tested here:** the signal handlers themselves (`SIGTERM` cannot be delivered to a child
  process on Windows). They only call `stop()` and exit; Phase 10's Linux CI can send a real SIGTERM
  to the container.

## MS-2: every Razorpay call left a 10-second timer behind

- **Severity:** Low. **Area:** `modules/payments/razorpay.js`.
- **Evidence:** `AbortSignal.timeout(10 s)` keeps its timer until it fires, even when Razorpay answered
  in 200 ms, so every call, and the shutdown, carried a live timer for 10 s.
- **Remediation:** an `AbortController` with its own timer, cleared once the answer (body included)
  is in. Timeouts still end the call (tested in `razorpay.test.js`).
- **Regression test:** `lifecycle.test.js` (no timer created by `src/` survives `stop()`).

## MS-3: a disconnected socket's join budget stayed in memory

- **Severity:** Low. **Area:** `realtime.js`.
- **Evidence:** the per-socket join limiter is keyed by the socket id, which never comes back, but the
  key stayed until the limiter's next prune (up to two minutes of churn).
- **Remediation:** `forget(socket.id)` on disconnect (new `rateLimiter.forget`).
- **Regression test:** `liveScale.test.js` (join budgets back to 0).

## MS-4: the login limiter could hold 43 MB under a flood of made-up addresses

- **Severity:** Low (bounded). **Area:** `auth.routes.js`.
- **Evidence:** keyed by the email itself; filled to its 100,000-key cap with 254-character
  addresses it held 42.9 MB (measured).
- **Remediation:** keyed by a 22-character hash of the address: the same budget per account, 22.3 MB
  at the cap (measured).
- **Regression test:** `rateLimit.test.js` and `auth.test.js` (the per-email limit still applies).

## MS-5 (decided 2026-11-22, built in step 5): records with no retention period

- **Severity:** Low (disk, not memory). Refresh tokens and holds expire through TTL indexes. Finished
  outbox jobs (about three per order), webhook-event records (several per payment) and scan logs
  are kept forever; the audit log is append-only by design and stays.
- **Proposal, not built:** TTL indexes deleting `DONE` outbox jobs and webhook-event records 90 days
  after they finish, keeping `FAILED` jobs until a person deals with them. This changes what support
  can see about old orders, so it is yours to decide.
- **Decided (2026-11-22) and built:** see "MS-5: retention, as decided" under step 5.

## Step 5: the agreed clarifications (2026-11-22)

The nine decisions proposed in steps 2 and 3 were agreed on 2026-11-22 with clarifications, and the
retention question (MS-5) was decided. Building the clarifications produced the findings below;
each is mutation-checked like the others (27 safeguards removed in turn, all caught).

| ID    | Severity | Area                                                  | Status                     |
| ----- | -------- | ----------------------------------------------------- | -------------------------- |
| SR-21 | Low      | CSP: Razorpay's risk-detection script                 | Accepted risk (2026-11-22) |
| SR-22 | Medium   | HTTP: access tokens outlived their ended session      | Fixed                      |
| SR-23 | Low      | Refresh limit shared by everyone behind one IP        | Fixed                      |
| SR-24 | Low      | Live-connection cap shared by everyone behind one IP  | Fixed                      |
| SR-25 | Low      | Headers: HSTS over plain HTTP; X-Frame-Options        | Fixed                      |
| SR-26 | Low      | CSP: inline styles allowed on every page              | Fixed (was SR-17)          |
| SR-27 | Low      | Web build: a non-production mode kept the demo hint   | Fixed                      |
| PF-8  | Low      | Indexes: one unused partial index, two needless `_id` | Fixed                      |
| MS-6  | Low      | Outbox: stored errors could hold an email address     | Fixed                      |

### SR-21 (accepted risk, decided 2026-11-22): Razorpay's risk-detection script stays blocked

- **Severity:** Low. **Area:** web CSP (`apps/web/securityHeaders.js`), order page.
- **Evidence:** on 2026-11-22 `checkout.js` requested
  `https://cdn.razorpay.com/static/cx/razorpay-risk-detection/bundle.js` on one of two checkout
  loads (it was not requested on 2026-11-21; Checkout's URL carries a `traffic_env` parameter, so
  Razorpay appears to be rolling it out to part of its traffic). `script-src` does not allow
  `cdn.razorpay.com`, so it was blocked. The complete test-mode flow (pay, tickets, email, a declined
  payment, release) passed with it blocked, so it is not required for checkout or payment there.
- **Why it was a decision:** a risk-detection script plausibly feeds Razorpay's fraud scoring,
  which only live mode exercises; blocking it could mean more declined or challenged live payments.
  Razorpay publishes no CSP list (searched; only third-party advice, which allows all of
  `*.razorpay.com`). Allowing it adds an external origin to `script-src` on the order page only.
- **Decision (2026-11-22):** keep it blocked for now. `cdn.razorpay.com` is not allowed, and neither
  is `*.razorpay.com`.
- **Why it stays blocked:**
  - It is not needed for what we can test: the complete test-mode checkout passed with it blocked.
  - Allowing it would let a third-party script run on the page where buyers pay. Razorpay documents
    neither what it collects nor which origins and directives it needs, so we could not state what
    we were allowing. The only published advice is the `*.razorpay.com` wildcard, which would let
    every Razorpay host run scripts on that page.
  - Agreed decision 5 allows only the minimum Razorpay needs. Its necessity is not established.
- **Risk accepted:** in live mode Razorpay's fraud checks may get less signal from the buyer's
  browser, which could mean more declined or challenged payments.
- **Reconsider only after both:** (1) live-mode testing, with decline and challenge rates seen while
  it is blocked; (2) written confirmation from Razorpay of why it is needed, what data it collects,
  and the exact CSP (origins and directives) it requires. If it is then allowed: only the confirmed
  origin, in `script-src`, on the order page only.
- **Enforced by:** `apps/web/test/productionBuild.test.js` (exactly the two Checkout origins, no
  wildcard); `e2e/csp.mjs` reports the block as expected and fails on any other block.

### SR-22: an access token kept working for up to 15 minutes after its session ended

- **Severity:** Medium. **Area:** `middleware/auth.js`.
- **Evidence:** step 2 ended sessions on logout, a replayed refresh token and a demo session in
  production, and closed their live connections, but HTTP routes still trusted any unexpired token.
- **Remediation:** `authenticate` (and `optionalAuthenticate`) check, on every request, that the
  token's session is still open (`isSessionOpen`: an unexpired refresh token of that family, for that
  user, with no `endedAt`); otherwise 401 "This session has ended" (or anonymous on public routes).
  Tokens without a session id are refused. Live connections use the same check. A rotation is not an
  ending. Role changes still reach HTTP at the next refresh (Phase 8 decision 2, unchanged); admin
  routes still re-read the role every request.
- **Cost:** one indexed read per authenticated request: 1.3 ms for an open session, 1.1 ms for an
  ended one (index `{ familyId, endedAt }`; without `endedAt` an ended session fetched all 670 tokens
  of a week-old family, 3.1 ms).
- **Regression tests:** `security.test.js`, "every authenticated request checks that its session is
  still open" (5 tests); `queryPlans.test.js` (the session check reads `{ familyId, endedAt }`).

### SR-23: the refresh budget was shared by everyone behind one IP

- **Severity:** Low. **Area:** `auth.routes.js`.
- **Evidence:** 60 refreshes per minute per IP counted every refresh, so an office or campus NAT
  shared one budget.
- **Remediation:** per IP, only FAILED refreshes count (no, unknown, expired or replayed token:
  checked before any work, counted after the failure); real sessions are limited per session (10 a
  minute) and per account (30 a minute, all devices), checked before the token rotates, so a refused
  refresh leaves the session exactly as it was.
- **Regression tests:** `security.test.js`, "refresh budgets" (4 tests).

### SR-24: the live-connection cap was shared by everyone behind one IP

- **Severity:** Low. **Area:** `realtime.js`.
- **Remediation:** anonymous connections count against the IP (50, as agreed); signed-in ones
  (valid token signature) against their account (20); everything from one IP against a ceiling
  (1,000), so accounts cannot be used to get around the cap without limit.
- **Regression tests:** `liveSessions.test.js`, "shared IP addresses" (5 tests); `liveScale.test.js`.

### SR-25: HSTS on plain-HTTP answers; X-Frame-Options disagreed with the CSP

- **Severity:** Low. **Area:** `app.js`.
- **Remediation:** `Strict-Transport-Security: max-age=31536000; includeSubDomains` only in
  production and only on HTTPS answers (`req.secure`, which trusts `X-Forwarded-Proto` only behind
  `TRUST_PROXY`); `X-Frame-Options: DENY`, matching `frame-ancestors 'none'`.
- **Regression tests:** `security.test.js`, "security headers" (the exact header set) and "HSTS
  only on HTTPS answers in production".

### SR-26 (was SR-17): inline styles were allowed on every page

- **Remediation:** `style-src 'self'` everywhere; `'unsafe-inline'` for styles only in documents
  loaded at `/orders/:id`, the one page that opens Razorpay Checkout. Because a page's policy is fixed
  when the document loads, the order page is always a full page load (the hold redirect and the
  "go to your hold" link), and reloads itself if it is ever reached by a client-side route change.
  Scripts never get `'unsafe-inline'` or `'unsafe-eval'`, on any page.
- **Regression tests:** `productionBuild.test.js` (both policies, the path rule, the preview server's
  header per path); `checkoutDocument.test.js`; the four browser runs under the policy.

### SR-27: a development-mode build would have kept the demo hint

- **Evidence:** the hint is development-only (`MODE === "development"`), so `vite build --mode
development` would ship it.
- **Remediation:** `vite build` refuses any mode but production.
- **Regression test:** `productionBuild.test.js`, "a development-mode build ... is refused".

### PF-8: one partial index unused by its query; two `_id` suffixes not needed

- **Evidence:** the new test "every partial index is used by the queries it is for" found the hold
  replay (`{ userId, idempotencyKey }`) not using its unique partial index (it read the user's whole
  order history through another index). The test "`_id` ends an index only where a list sorts by it"
  found two step-3 suffixes with no such list: applications by user (the latest application is read
  sorted by date only) and scans by event (no list).
- **Remediation:** the replay states the index's condition (`onStringIndex`); the two indexes are back
  to `{ userId, createdAt }` and `{ eventId, scannedAt }`, their step-3 versions dropped at start-up.
- **Regression tests:** `queryPlans.test.js`, "index design".

### MS-6: a failed job's stored error could contain the recipient's email address

- **Remediation:** email addresses in a job's `lastError` are replaced by `<email>` before it is
  stored (a failed job is kept until someone resolves it).
- **Regression test:** `retention.test.js`.

### MS-5: retention, as decided

- **Finished outbox jobs:** a TTL index (`ttl_done_jobs`: `doneAt` + 90 days, partial on
  `status: "DONE"`) lets MongoDB delete them. `FAILED` and `PENDING` jobs never match, so a failed job
  stays until someone resolves it (an admin retry makes it `PENDING`, then `DONE`, then it ages out).
- **Webhook summaries:** deleted 90 days after processing by an hourly purge
  (`lib/retention.js`, `RETENTION_INTERVAL_MS`), stopped in order at shutdown.
- **Deduplication kept forever:** every processed event id is also written to `processedwebhooks`
  (`{ _id: event id, createdAt }`, nothing else) in the same transaction as the summary and the
  payment's effects. A redelivery is a duplicate if either exists; the unique `_id` inside the
  transaction is the guarantee, the lookups are a cheap early exit. The purge records each summary's
  event id first and deletes the summary only after, so summaries written before this step are
  covered without a migration, and a failure in between leaves the summary for the next run.
  Design approved 2026-11-22; what the approval asked for is tested in `retention.test.js`: the
  event id is the unique key (the database refuses a second record; no TTL); the record is atomic
  with the payment (a delivery failing before or after the record is written keeps neither the
  record nor any effect, and Razorpay's retry applies it once); after the summary is deleted, five
  simultaneous redeliveries that get past the early check are all `DUPLICATE` and change nothing.
  Mutation-checked: writing the record outside the transaction, or not writing it, fails these tests.
- **Refunds after a job is purged:** the outbox dedupe key was a second guard against a second
  refund job; after 90 days the primary guards remain: an order moves to `REFUNDED` once, and the
  worker checks Razorpay's refunds for the payment before creating one (Phase 8 decision 10).
- **Financial records (decided 2026-11-22):** orders, with their payment and refund records, and the
  audit log are retained. Nothing deletes them automatically. A formal retention period must be set
  before production operation, based on the applicable legal and accounting requirements; until then
  they are kept. Tested: `retention.test.js`, "TTL indexes exist only where agreed" (sessions, holds
  and `DONE` outbox jobs; mutation-checked with a TTL index added to orders) and "orders and the
  audit log are not touched". Checking this decision found one gap: refunds of duplicate payments
  are recorded only in records with a 90-day life (MS-7).
- **Personal and payment data kept:** summaries and compact records hold no personal data (no
  name, email, phone or card); job payloads hold only ids, amounts and reasons; stored errors are
  redacted (MS-6).
- **Regression tests:** `retention.test.js` (9 tests, including a real deletion by MongoDB's TTL
  monitor; 14 after the step 5 review, below).

## After step 5: the four review decisions (2026-11-22)

Step 5 (`7adcfe6`) was approved on 2026-11-22 subject to four decisions; details in
`docs/decisions.md`, "Step 5 review".

| #   | Decision                                     | Status                                                  |
| --- | -------------------------------------------- | ------------------------------------------------------- |
| 1   | Risk-detection script stays blocked (SR-21)  | Recorded; already enforced by the policy and its tests  |
| 2   | Financial records retained, no auto-deletion | Recorded and tested; found MS-7                         |
| 3   | Shared-IP login and sign-up limits (SR-28)   | Decided in part; final design for approval; not built   |
| 4   | `processedWebhooks` design approved          | Verified; 4 tests added (unique, atomic, after a purge) |

### SR-28 (unresolved, proposal for approval): the login and sign-up budget is shared behind one IP

- **Severity:** Low (availability for real users; no compromise). **Area:** `auth.routes.js`.
- **Evidence:** every login and sign-up request from one IP counts against 20 a minute
  (`RATE_LIMIT_AUTH_PER_IP`, agreed in Phase 3), so a class or an office behind one NAT signing in
  at the same minute gets 429s after 20. The per-account limit (10 a minute) counts every attempt,
  successful or not, and never escalates: one account can take 14,400 guesses a day.
- **Assessment:** raising the per-IP limit to 60 on its own triples what one IP can do against
  every account: password spraying (one common password tried on many accounts) and finding
  registered emails through sign-up (SR-16's mitigation is this limit) go from 20 to 60 a minute,
  and mass sign-ups from 1,200 to 3,600 an hour. The other parts of the proposal (per-account
  failures, progressive blocks) make guessing one account much harder but do nothing against
  spraying. So 60 can be used without weakening anything, but only with the additions proposed in
  `docs/decisions.md`: a per-IP failure budget that keeps today's 20 a minute, a per-account limit
  across IPs, and separate sign-up caps. Progressive blocks make it cheaper to keep someone else's
  account locked (today: 10 attempts a minute; then: about 4 an hour), which a known-device
  exemption removes.
- **Decided 2026-11-22:** R1, R2, R3, R6 and R7 approved; R4 approved with modifications (no
  permanent lockout, a bounded maximum, a reliable recovery path, no attacker-induced indefinite
  lockouts); R5 rejected as a bypass, to be replaced by a trusted-device signal that never bypasses
  account-wide limits, authentication, session revocation or server-side controls.
- **Status:** the final R1 to R7 design (with password reset as R4's recovery path) was agreed on
  2026-11-22 with implementation conditions (`docs/decisions.md`, "Final design approved, with
  implementation conditions"). Being built in steps 7 to 9.
- **Also found while designing:** there is no password reset today, so a user who forgets their
  password cannot recover the account at all. R4's recovery path adds it.

### MS-7 (fixed in step 6): refunds of duplicate payments were kept only in records deleted after 90 days

- **Severity:** Medium (financial records lost, against decision 2; no money at risk). **Area:**
  `payments.service.js` `settle`, `outbox.handlers.js` `refund`, `applyRefundWebhook`.
- **Evidence:** when an order is paid twice, the second payment is refunded, but the order is not
  changed: it keeps the payment that settled it. The extra payment and its refund are recorded in
  only two places: the refund job (deleted 90 days after it finishes, `ttl_done_jobs`) and the
  webhook summaries (deleted after 90 days). The refund's id and final state appear only in the
  summary of its `refund.processed` webhook, recorded as `UNKNOWN_ORDER` because no order's own
  refund matches it. So, 90 days after a duplicate-payment refund, our database no longer shows
  that the money was taken or returned (Razorpay still has it). Before step 5 the job and the
  summaries were kept forever, so the step 5 retention made this a loss.
- **Impact now:** none in practice: nothing has run in production, and the first deletion would
  come 90 days after such a refund finishes. Duplicate refunds stay impossible (the worker checks
  Razorpay's refunds for the payment before creating one).
- **Proposal:** record extra payments and their refunds on the order (`docs/decisions.md`, "Step 5
  review", MS-7). Not built until approved: it changes the orders model in the spec.
- **Decided 2026-11-22:** F1 approved, F2 rejected. The field-level design is in
  `docs/decisions.md`, "SR-28 and MS-7: decisions and the revised plan" (build step 6).
- **Two more consequences found while designing F1:**
  - Support finds an order by a duplicate payment's id only through its refund job, which is
    deleted after 90 days.
  - A failed duplicate-payment refund cannot be retried from the support desk at all, because the
    retry handles only the order's own refund.

  F1 covers both: a search index on the extra payments, and a retry that accepts an extra payment.

- **Remediation (step 6):** each extra payment and its refund are recorded on the order
  (`extraPayments`), in the settlement's transaction:
  - Razorpay payment and refund ids, amounts, states and times, linked to the payment the order
    kept.
  - One entry per payment: the settle update's `$ne` guard within an order (a unique multikey index
    does not cover that), and a unique partial index across orders.
  - A recorded payment is never queued for a refund again. Refund states are forward only, as for
    the order's own refund.
  - Support search, filter, count and retry cover extra payments.

  Analytics and the order's own refund are unchanged.

- **Regression tests:** `extraPayments.test.js` (15), the `queryPlans.test.js` flow and index
  check; 13 mutations, all caught (`docs/decisions.md`, step 6).

## Reference: the final configuration (Phase 9, 2026-11-22)

### Security headers

**API** (`apps/api/src/app.js`, every answer; tested exactly by `security.test.js`, "security
headers", which fails if any header is added, removed or changed):

| Header                              | Value                                       | Purpose                                                                  |
| ----------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------ |
| `Content-Security-Policy`           | `default-src 'none';frame-ancestors 'none'` | An API answer opened in a browser can load, run or be framed by nothing  |
| `Cross-Origin-Opener-Policy`        | `same-origin`                               | No other site's window keeps a handle on ours                            |
| `Cross-Origin-Resource-Policy`      | `same-origin`                               | Other sites cannot embed our responses (QR codes included)               |
| `Origin-Agent-Cluster`              | `?1`                                        | Our pages get their own browser process group                            |
| `Referrer-Policy`                   | `no-referrer`                               | API URLs (order and ticket ids) never leak in a Referer header           |
| `X-Content-Type-Options`            | `nosniff`                                   | JSON and SVG are never re-interpreted as HTML or script                  |
| `X-DNS-Prefetch-Control`            | `off`                                       | No speculative DNS lookups                                               |
| `X-Download-Options`                | `noopen`                                    | Old IE: downloads are never opened in our context                        |
| `X-Frame-Options`                   | `DENY`                                      | No framing, for browsers that ignore `frame-ancestors`                   |
| `X-Permitted-Cross-Domain-Policies` | `none`                                      | No Flash/PDF cross-domain policy files                                   |
| `X-XSS-Protection`                  | `0`                                         | Turns off the old, exploitable XSS auditor                               |
| `Cache-Control`                     | `no-store` (QR code: `private, no-store`)   | Per-user answers are never stored by a browser or proxy                  |
| `Strict-Transport-Security`         | `max-age=31536000; includeSubDomains`       | Production HTTPS answers only (`security.test.js`, "HSTS only on HTTPS") |

No `X-Powered-By` (tested).

**Web app** (`apps/web/securityHeaders.js`, served by `vite preview` and, in Phase 10, by Caddy with
the same path rule; tested by `productionBuild.test.js` against the preview server):

| Header                      | Value                                                | Purpose                                    |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------ |
| `Content-Security-Policy`   | the policy below (order pages: the checkout variant) | What the page may load and run             |
| `X-Content-Type-Options`    | `nosniff`                                            | No content sniffing                        |
| `Referrer-Policy`           | `strict-origin-when-cross-origin`                    | Other sites see our origin, never the path |
| `Permissions-Policy`        | `camera=(self), microphone=(), geolocation=()`       | Camera for the gate scanner only           |
| `Strict-Transport-Security` | from the TLS terminator in production (Phase 10)     | Not sent by the preview (tested)           |

### Content-Security-Policy (web)

Every page:

```text
default-src 'self'; script-src 'self' https://checkout.razorpay.com; style-src 'self';
img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src https://api.razorpay.com;
object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

Documents loaded at `/orders/:id` (the only page that opens Razorpay Checkout): the same, except
`style-src 'self' 'unsafe-inline'` (SR-26).

External origins allowed: `https://checkout.razorpay.com` (scripts) and `https://api.razorpay.com`
(the Checkout iframe). Blocked on purpose and reported by the browser runs:
`https://lumberjack.razorpay.com` (telemetry) and `https://cdn.razorpay.com/.../razorpay-risk-detection/`
(SR-21: kept blocked, decided 2026-11-22; no `*.razorpay.com` wildcard). Verified: purchase,
realtime, gate and admin runs against the production build with the policy enforced on every page.

### Rate limits and keying

All in-process sliding-window limiters (one per API instance until Phase 10's Redis). The client IP
is Express's `req.ip`: `X-Forwarded-For` counts only behind a trusted proxy (`TRUST_PROXY`), so it
cannot be forged to dodge a per-IP limit.

| What                         | Limit (default, per minute unless noted) | Key                                        | Setting                                 |
| ---------------------------- | ---------------------------------------- | ------------------------------------------ | --------------------------------------- |
| Login + sign-up              | 20                                       | IP                                         | `RATE_LIMIT_AUTH_PER_IP`                |
| Login                        | 10                                       | account (22-character hash of the email)   | `RATE_LIMIT_LOGIN_PER_EMAIL`            |
| Failed session refreshes     | 60                                       | IP (failures only; successes do not count) | `RATE_LIMIT_REFRESH_PER_IP`             |
| Session refreshes            | 10                                       | session (refresh-token family)             | `RATE_LIMIT_REFRESH_PER_SESSION`        |
| Session refreshes            | 30                                       | account                                    | `RATE_LIMIT_REFRESH_PER_ACCOUNT`        |
| Seat holds                   | 20 / 300                                 | user / IP                                  | `RATE_LIMIT_HOLDS_PER_USER` / `_PER_IP` |
| Checkout and payment confirm | 10                                       | user                                       | `RATE_LIMIT_CHECKOUT_PER_USER`          |
| Gate scans                   | 120                                      | staff member                               | `RATE_LIMIT_SCANS_PER_STAFF`            |
| Razorpay webhooks            | 600                                      | source IP, before the body and signature   | `RATE_LIMIT_WEBHOOK_PER_IP`             |
| Live-update room joins       | 30                                       | socket                                     | `RATE_LIMIT_SOCKET_JOINS`               |
| Live connections, anonymous  | 50 open at once                          | IP                                         | `SOCKET_MAX_CONNECTIONS_PER_IP`         |
| Live connections, signed in  | 20 open at once                          | account                                    | `SOCKET_MAX_CONNECTIONS_PER_ACCOUNT`    |
| Live connections, all        | 1,000 open at once                       | IP                                         | `SOCKET_MAX_CONNECTIONS_PER_IP_TOTAL`   |

Shared IPs: refreshes and live connections of signed-in people are keyed by session and account,
not IP. Still keyed by IP alone: login and sign-up (20 a minute, agreed in Phase 3) and holds (300 a
minute); a class or office signing in at the same minute behind one NAT could hit the first (SR-28:
a change is proposed for approval; the table above is what runs today).

### Session revocation

- A session is a refresh-token family; the access token carries its id (`sid`).
- **Ended** (logout, a replayed refresh token, a demo account in production): `endedAt` is set on
  every token of the family; **rotated** (a normal refresh): only `revokedAt` on the old token.
- **Every authenticated HTTP request** checks the session is open (`isSessionOpen`, one indexed
  read); an ended session gets 401 at once, not when its token expires. Public routes treat it as
  anonymous.
- **Live connections:** the handshake makes the same check and reads the current role; ending a
  session, an admin role change and an approved organizer application close all the user's
  connections on every device, after the change commits; clients reconnect and the new handshake
  decides. A revocation landing during a handshake is caught (generation check).
- Admin routes also re-read the role on every request; other routes take a role change at the next
  refresh (Phase 8).

### Indexes (final) and query-plan results

| Collection              | Indexes (beyond `_id`)                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                 | unique `email`; `{ role, createdAt, _id }`; `{ createdAt, _id }`                                                                                                                                                                                                                                                                                                                              |
| `refreshtokens`         | unique `tokenHash`; `{ familyId, endedAt }`; TTL `expiresAt`                                                                                                                                                                                                                                                                                                                                  |
| `events`                | `{ status, startsAt, _id }`; `{ organizerId, createdAt, _id }`                                                                                                                                                                                                                                                                                                                                |
| `sections`              | `{ eventId }`                                                                                                                                                                                                                                                                                                                                                                                 |
| `seats`                 | unique `{ eventId, rowLabel, seatNumber }`; `{ eventId, y, x }`                                                                                                                                                                                                                                                                                                                               |
| `seatholds`             | unique `{ eventId, seatId }`; `{ orderId }`; TTL `expiresAt`                                                                                                                                                                                                                                                                                                                                  |
| `tickets`               | unique partial `{ eventId, seatId }` (live); `{ userId, createdAt }`; `{ orderId }`                                                                                                                                                                                                                                                                                                           |
| `orders`                | unique partial `providerOrderId`; partial `refund.providerPaymentId`; unique partial `{ userId, idempotencyKey }`; unique partial `{ userId, eventId }` (active hold); `{ eventId, status }`; `{ userId, createdAt, _id }`; `{ createdAt, _id }`; partial `{ refund.status, createdAt, _id }`; partial `payment.providerPaymentId`; `{ status, createdAt, _id }`; `{ status, holdExpiresAt }` |
| `purchasecounts`        | unique `{ eventId, userId }`                                                                                                                                                                                                                                                                                                                                                                  |
| `eventstaffs`           | unique `{ eventId, staffId }`; `{ staffId, createdAt }`                                                                                                                                                                                                                                                                                                                                       |
| `outboxjobs`            | `{ status, nextAttemptAt }`; partial `payload.orderId`; unique partial `dedupeKey`; TTL partial `doneAt` (DONE, 90 days)                                                                                                                                                                                                                                                                      |
| `webhookevents`         | unique `providerEventId`; `providerPaymentId`; `providerOrderId`; `processedAt`                                                                                                                                                                                                                                                                                                               |
| `processedwebhooks`     | `_id` (the event id: unique, never expires) only                                                                                                                                                                                                                                                                                                                                              |
| `scanlogs`              | `{ ticketId }`; `{ staffId, scannedAt, _id }`; `{ eventId, scannedAt }`                                                                                                                                                                                                                                                                                                                       |
| `auditlogs`             | `{ at, _id }`; `{ targetType, targetId, at, _id }`; `{ actorId, at, _id }`; `{ action, at, _id }`                                                                                                                                                                                                                                                                                             |
| `organizerapplications` | unique partial `{ userId }` (pending); `{ userId, createdAt }`; `{ status, createdAt, _id }`; `{ createdAt, _id }`                                                                                                                                                                                                                                                                            |

**Final query audit** (`pnpm --filter @ticketing/api query-audit`, 2026-11-22): 17,352 queries in 143
distinct shapes across the whole test suite. Collection scans: only the accepted free-text search
(PF-6, 2 shapes) and the development seed script (2 shapes; the server never runs it). In-memory
sorts: only the bounded sets (PF-7, 5 shapes).

Every `_id` suffix is used by a list that sorts by `{ field, _id }`, and every partial index (except
the two pure uniqueness constraints and the TTL index) is read by the queries it is for: both are
checked by `queryPlans.test.js`. Measured gains and costs: PF-1 to PF-4 and the step 5 section of
`docs/decisions.md` (orders: 15.7 MB of index per 50,000 orders against 10.5 MB before step 3;
inserts 2% slower).

## Upgrade U1: three roles and gate assignments (2026-12-09)

### SR-29: the staff-list form shows that an email has a user account

- **Severity:** low. **Area:** API, `POST /events/:id/staff` (`staff.service.js`).
- **Finding:** since U1 any `user` account can be added to an event's staff list by email (D1). An
  unknown email, an organizer's and an admin's all get the same 404 (`STAFF_NOT_FOUND`), but a
  user's email is found and added. An organizer can therefore learn that an email has a user
  account. Before U1 the same 404 also covered buyer accounts; only `staff` accounts were found.
- **Status:** accepted risk, approved as decision D3 on 2026-12-09. Public sign-up already reveals
  whether an email is registered (SR-16, accepted), and only approved organizers can use the form,
  on their own events, within the per-account limits of the API. The alternative, an invitation the
  user accepts, is a larger feature and was not chosen.
- **Test:** `organizer.test.js`, "organizer, admin and unknown emails get the same 404; any user
  account can be assigned".

### Checked while building U1 (no finding)

- **Gate access cannot outlive the assignment or the role.** The gate middleware reads the role
  and the assignments from the database on every gate request, not from the access token. A
  removed assignment, a cancelled event, or a promotion to organizer or admin ends gate access on
  the next request, even if an organizer added an assignment at the same moment as a promotion
  removed them (`scan.test.js`, "event-specific gate access").
- **No scan-log rows from accounts without a gate.** Every account can reach `POST /scan` now that
  gate staff are ordinary `user` accounts. One with no active assignment gets 403 before anything is
  written (D5). The rate limit runs first, so a flood costs no database reads.
- **Legacy role names grant nothing new.** A token issued before the migration that says `buyer` or
  `staff` reads as `user`; any other unknown name matches no role (`roles.test.js`).
- **Route matrix.** `routeAccess.test.js` now checks four callers (`user`, a user with a gate,
  `organizer`, `admin`) against every route, in both directions: every excluded caller gets 403,
  and every listed caller gets past authorization.

## Upgrade U2: navigation, Profile, Dashboard, admin Events (2026-12-10)

### Fixed: the previous account's cached data stayed in the browser (audit L4)

- **Severity:** low. **Area:** web, `apps/web/src/api/hooks.js` (`useAuthMutation`).
- **Finding:** logging out, or logging in as someone else in the same tab, left the previous
  account's cached server data (tickets, orders, and from U2 the profile, organizer and admin
  data) in TanStack Query's cache, where the next account's pages could show it briefly.
- **Fix:** `resetForAccount` (`apps/web/src/api/cache.js`) drops every cached query except `/me`
  on login, sign-up and logout, and replaces `/me` in place. Built in U2; agreed 2026-12-10 as P7.
- **Test:** `apps/web/test/accountCache.test.js` (3, TanStack Query's real client); mutation check:
  keeping the cached queries is caught.

### Checked while building U2 (no finding)

- **Both new routes are read-only and classified.** `GET /me/organizer/summary` (organizer) reads
  only the caller's own events: its filters take the organizer id from the session, never from the
  request. `GET /admin/events` (admin) re-reads the role from the database like every admin route.
  `routeAccess.test.js` lists both; `dashboard.test.js` checks another organizer's events never
  count and that an admin demoted a moment ago is refused at once.
- **Navigation is not the security boundary.** Hiding a link, or a page guard in the browser,
  changes only what is shown; the API refuses the request regardless. The navigation and the
  route guards read one access list, so a link never leads to a page that refuses its reader.
- **Query plans:** every new query reads an index (no collection scan, no in-memory sort).
