# Event Ticketing & Seat Planner

Real-time MERN ticketing platform: exactly one buyer wins each seat. (Full README in Phase 10.)

## Quick start without Docker

Payments use **Razorpay test mode** and are required: the API will not start without the keys.

1. In the Razorpay Dashboard, switch to **Test Mode** → Account & Settings → API Keys → Generate Test
   Key.
2. `cp .env.example .env`, then set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, a random
   `RAZORPAY_WEBHOOK_SECRET` and a random `TICKET_QR_SECRET` (the file shows how to generate them).
   Never commit `.env`.

```bash
pnpm install
pnpm razorpay:check   # proves the keys work against Razorpay's test API (no money moves)
pnpm dev:api:memory   # API on :4000, in-memory MongoDB replica set, demo event, background workers
pnpm dev:web          # Vite on :5173, proxies /api and /socket.io (live updates) to the API
```

Open http://localhost:5173, sign up, open the demo event, pick seats and hold them. The order
page shows a 5-minute countdown. Press **Pay**: in Razorpay's test checkout choose **Netbanking**, any
bank, then **Success** on the test bank page (or **Failure** to see a declined payment). Your tickets
appear under **My tickets** with their QR codes, and the email is saved as an `.eml` file in
`apps/api/tmp/mail/` (open it with any mail app).

Open the same event in a second browser (or a private window): seats held, sold or released in one
show up in the other within a second.
Demo logins (password `demo-password-123` for all three): organizer `organizer@demo.test`, gate staff
`staff@demo.test` (a `user` account the organizer added to the demo event's staff list), admin
`admin@demo.test`.

There are three roles: `user`, `organizer` and `admin`. Gate access is not a role: an organizer adds
user accounts to their own events' staff lists. See `docs/roles.md`. A database created before
2026-12-09 has the old roles (`buyer`, `staff`) and needs the one-off migration in
`docs/migrations.md` (the API refuses to start in production until it has run).

### Try the gate, analytics and the support desk

Every signed-in account has **Profile** (read-only details, gate access, organizer application)
and **Log out** in the account menu at the top right (in the menu on phones).

- **Gate:** log in as `staff@demo.test`, open **My gates** → **Open scanner**. (**My gates** appears
  for user accounts on at least one event's staff list.) On a phone the camera
  reads the ticket's QR code (cameras need HTTPS or localhost; over plain HTTP on a LAN use manual
  entry: read the code with any QR reader app and paste the text). First scan: valid; again: already
  used.
- **Organizer:** log in as `organizer@demo.test`: the **Dashboard** sums up your events (status
  counts, what is coming up, tickets sold, paid revenue); **My events** lists and edits them;
  **Analytics** → pick an event for its sales by day and per tier.
- **Support desk:** log in as `admin@demo.test`, **Admin**: see every event under **Events**
  (read-only, with organizer and sales), approve organizer applications (users
  apply under **Organize**), change roles (user, organizer, admin; making a user an organizer or admin
  removes them from every event's staff list), find any order
  by id, email or Razorpay id, release a stuck hold, refund a whole order, retry a failed refund.
  Every action needs a written reason and appears in the audit log.

### Razorpay webhooks (optional locally)

Payments are confirmed by the server-verified Checkout callback, with a reconcile job as a safety
net, so everything works without webhooks. To receive them too, expose the API with a tunnel (for
example `cloudflared tunnel --url http://localhost:4000`) and add
`https://<tunnel-host>/api/v1/webhooks/razorpay` under Dashboard → Webhooks, with the same secret as
`RAZORPAY_WEBHOOK_SECRET` and the events `payment.captured`, `order.paid`, `refund.processed`,
`refund.failed`.

## Run with Docker

```bash
cp .env.example .env        # then set JWT_ACCESS_SECRET and the Razorpay keys
docker compose -f infra/docker-compose.yml --env-file .env up --build
pnpm --filter @ticketing/api seed
pnpm dev:web
```

Public sign-up only makes buyers; an admin promotes accounts from the support desk. To create the
first admin of a fresh database:

```bash
node apps/api/src/scripts/create-user.js admin@example.com a-long-password "Ada" admin
```

## Test / lint

The standard regression run before calling a phase done: `pnpm lint`, `pnpm test`, then, with the
app running, `pnpm e2e:realtime`, `pnpm e2e:purchase`, `pnpm e2e:gate` and `pnpm e2e:admin` (the last
three use Razorpay's real test mode).

```bash
pnpm test           # Vitest + Supertest + in-memory MongoDB replica set; Razorpay's API is mocked
pnpm lint
pnpm screenshots    # with the app running: phone + laptop screenshots in e2e/screenshots/
pnpm e2e:realtime   # with the app running: two browsers, measures how fast holds reach the other one
pnpm e2e:purchase   # with the app running: a full purchase through Razorpay's real test checkout
pnpm e2e:gate       # with the app running: buy a ticket, then scan it on a phone-sized scanner page
pnpm e2e:admin      # with the app running: applications, roles and a support refund, end to end
```

Security and performance checks (Phase 9):

```bash
pnpm preview:web    # builds the web app and serves it on :4173 with the production security headers
BASE_URL=http://localhost:4173 E2E_REQUIRE_CSP=1 pnpm e2e:purchase   # (and e2e:gate, e2e:admin,
                    # e2e:realtime) the browser runs under the enforced Content-Security-Policy
pnpm --filter @ticketing/api query-audit   # plans every query the test suite runs; lists any
                    # collection scan or in-memory sort
pnpm --filter @ticketing/api query-bench   # before/after numbers for the query and index work
```

The production bundle check (no demo accounts, no server secrets, no source maps) runs in
`pnpm test`. Findings and the final configuration: `docs/security-review.md`.
