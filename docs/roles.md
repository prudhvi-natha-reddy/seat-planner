# Roles and permissions

Current as of Upgrade U2 (2026-12-10). Decisions D1 to D7 and D12 were approved on 2026-12-09 (U1)
and D8 to D11 on 2026-12-10 (U2); see `docs/decisions.md`.

## Built

### Three global roles

| Role        | How an account gets it                                                    | What it can do                                                                                                                          |
| ----------- | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `user`      | Public sign-up (always), or an admin's role change                        | Browse; hold seats, pay, own orders and tickets; apply to organize. With a gate assignment: scan tickets for that event.                |
| `organizer` | An approved organizer application, or an admin's role change              | Run **own** events: create, edit, tiers, seat map, publish, analytics; choose who works the gate (staff list). Cannot buy tickets (D7). |
| `admin`     | An admin's role change (never self), or `create-user` for the first admin | Applications, roles, support actions on any order, audit log, platform stats. Cannot buy tickets or act as an organizer (no bypass).    |

Shared definition: `ROLES` in `packages/shared/src/index.js`.

### Gate access is an assignment, not a role

- An organizer adds a `user` account to one of their events' staff lists by email
  (`POST /events/:id/staff`). Organizer and admin accounts cannot be added; unknown emails and
  those accounts get the same 404 (D1). Adding a user needs no invitation; the form therefore
  shows the organizer that an email has a user account (D3, accepted; SR-16 and SR-29).
- An assignment is **active** while the event is not `cancelled` (D2).
- Gate routes (`POST /scan`, `GET /me/scans`) need a `user` account with at least one active
  assignment. Both the role and the assignments are read from the database on every request, so a
  removed assignment or a promotion ends gate access at once. Without one: 403, and no scan-log
  row (D5).
- Which event a scan is for is decided inside the scan transaction: staff of another event, or of
  a cancelled event, get the logged result `WRONG_EVENT / NOT_ASSIGNED` (D2, D5).
- `GET /me/scans` lists the user's own scans for events they are still assigned to (D5).
- `GET /me/assignments` lists the events a user can work the gate for (empty when none).
- `GET /me` returns `user.gate.events`, the number of such events, so the web app shows its gate
  pages only when there is at least one. The API never relies on it.
- Leaving the `user` role removes all of the account's assignments in the same transaction, and
  the audit record counts them: an admin's role change, or an approved organizer application (D4).

### Route permissions

| Routes                                                    | Anonymous | `user`      | `user` with a gate    | `organizer`        | `admin`                           |
| --------------------------------------------------------- | --------- | ----------- | --------------------- | ------------------ | --------------------------------- |
| Browse events, event detail, seat map                     | yes       | yes         | yes                   | yes (+ own drafts) | yes                               |
| Hold, release, checkout, pay (own orders)                 |           | yes         | yes                   |                    |                                   |
| Own orders, tickets, QR codes                             |           | yes         | yes                   | owner only         | owner only                        |
| Apply to organize                                         |           | yes         | yes                   |                    |                                   |
| `GET /me/assignments`                                     |           | yes (empty) | yes                   |                    |                                   |
| `POST /scan`, `GET /me/scans`                             |           |             | yes (assigned events) |                    |                                   |
| Event editor, staff list, publish, analytics (own events) |           |             |                       | yes                |                                   |
| Dashboard summary, `GET /me/organizer/summary` (U2)       |           |             |                       | yes (own events)   |                                   |
| `/admin/*`                                                |           |             |                       |                    | yes (role read from the database) |

Enforced by `apps/api/test/routeAccess.test.js`: every route is classified, every excluded caller
gets 403, and every listed caller gets past authorization. `/admin/*` includes the read-only events
list, `GET /admin/events` (U2, D10).

### Navigation (U2)

What each reader sees (`apps/web/src/navigation/navConfig.js`). A link appears only for a page that
exists and admits that reader: the web app guards each linked route with the same entry
(`apps/web/test/navigation.test.js`). The API checks every request regardless.

| Reader             | Main links                                      | Account menu     |
| ------------------ | ----------------------------------------------- | ---------------- |
| Anonymous          | Shows                                           | Log in, Sign up  |
| `user`             | Shows, My tickets, Organize                     | Profile, Log out |
| `user` with a gate | Shows, My tickets, Organize, My gates           | Profile, Log out |
| `organizer`        | Shows, Dashboard, My events, Analytics          | Profile, Log out |
| `admin`            | Shows, Admin (support desk, with an Events tab) | Profile, Log out |

An account with a pre-U1 role (not migrated) sees only Shows and Profile. Profile is read-only:
name, email, role, gate assignments (user accounts), organizer application (user and organizer
accounts), and Log out.

### Legacy role names

Before U1 the roles were `buyer`, `organizer`, `staff`, `admin`. `buyer` and `staff` both became
`user` (migration: `docs/migrations.md`).

- An access token issued before the migration (at most 15 minutes old) still says `buyer` or
  `staff`; the API reads either as `user`. Any other unknown name gets no access.
- Audit rows written before U1 keep the old names; the admin audit view shows them as, for
  example, "staff (now user)".
- In production the API refuses to start while any account still has `buyer` or `staff`; in
  development it starts and logs a warning naming the migration.

### Known limits

- A role change reaches non-admin routes at the next token refresh, up to 15 minutes (SR-19,
  accepted). Gate and admin routes are not affected: they read the role from the database.
- There is no permission finer than these roles and the per-event assignment (no read-only
  support role, no organizer team members).

## Planned (not built)

- A scan time window around the event, and event cancellation itself (U7). Today nothing sets an
  event to `cancelled`, so the D2 rule only takes effect once cancellation exists.
