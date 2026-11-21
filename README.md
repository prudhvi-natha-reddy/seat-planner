# Event Ticketing & Seat Planner

Real-time MERN ticketing platform: exactly one buyer wins each seat. (Full README in Phase 8.)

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

Open http://localhost:5173, register a buyer, open the demo event, pick seats and hold them. The order
page shows a 5-minute countdown. Press **Pay**: in Razorpay's test checkout choose **Netbanking**, any
bank, then **Success** on the test bank page (or **Failure** to see a declined payment). Your tickets
appear under **My tickets** with their QR codes, and the email is saved as an `.eml` file in
`apps/api/tmp/mail/` (open it with any mail app).

Open the same event in a second browser (or a private window): seats held, sold or released in one
show up in the other within a second.
Demo organizer login: `organizer@demo.test` / `demo-password-123`.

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

Create a non-buyer account (public sign-up only makes buyers):

```bash
node apps/api/src/scripts/create-user.js org@example.com password123 "Olive" organizer
```

## Test / lint

```bash
pnpm test           # Vitest + Supertest + in-memory MongoDB replica set; Razorpay's API is mocked
pnpm lint
pnpm screenshots    # with the app running: phone + laptop screenshots in e2e/screenshots/
pnpm e2e:realtime   # with the app running: two browsers, measures how fast holds reach the other one
pnpm e2e:purchase   # with the app running: a full purchase through Razorpay's real test checkout
```
