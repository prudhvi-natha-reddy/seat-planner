# Event Ticketing & Seat Planner

Real-time MERN ticketing platform: exactly one buyer wins each seat. (Full README in Phase 8.)

## Quick start without Docker

```bash
pnpm install
pnpm dev:api:memory   # API on :4000, in-memory MongoDB replica set, demo event seeded, hold sweeper
pnpm dev:web          # Vite on :5173, proxies /api and /socket.io (live updates) to the API
```

Open http://localhost:5173, register a buyer, open the demo event, pick seats, hold them. The order
page shows a 5-minute countdown and a release button; expired holds free their seats automatically.
Open the same event in a second browser (or a private window): seats held or released in one show up
in the other within a second.
Demo organizer login: `organizer@demo.test` / `demo-password-123`.

## Run with Docker

```bash
cp .env.example .env        # then set JWT_ACCESS_SECRET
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
pnpm test   # Vitest + Supertest + in-memory MongoDB replica set
pnpm lint
pnpm screenshots   # with the app running: phone + laptop screenshots in e2e/screenshots/
pnpm e2e:realtime  # with the app running: two browsers, measures how fast holds reach the other one
```
