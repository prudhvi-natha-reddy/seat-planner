# Event Ticketing & Seat Planner

Real-time MERN ticketing platform: exactly one buyer wins each seat. (Full README in Phase 8.)

## Run locally

```bash
cp .env.example .env        # then set JWT_ACCESS_SECRET
pnpm install
docker compose -f infra/docker-compose.yml --env-file .env up --build
curl localhost:4000/readyz
```

Create a non-buyer account (public sign-up only makes buyers):

```bash
node apps/api/src/scripts/create-user.js org@example.com password123 "Olive" organizer
```

## Test / lint

```bash
pnpm test   # Vitest + Supertest + in-memory MongoDB replica set
pnpm lint
```
