# Data migrations

Migrations are scripts run by hand. The API never runs them. Each one has a read-only dry run,
is safe to run twice, and records what it changed so it can be undone.

## U1: three roles (built 2026-12-09)

`buyer` and `staff` become `user`. Organizers and admins are not touched. Gate assignments
(`eventstaffs`), orders, tickets, scan logs, organizer applications and audit rows are not
changed: a gate staff member keeps every assignment they had.

Each changed account gets one record in `rolemigrations`: `_id` (the user's id), `from`, `to`,
`at`. It is written in the same transaction as the role change and is what the rollback uses. The
audit log is not written to (D6).

Code: `apps/api/src/modules/auth/roleMigration.js`; command: `apps/api/src/scripts/migrate-roles.js`;
tests: `apps/api/test/roleMigration.test.js`.

### Procedure

From `apps/api`, with `MONGO_URI` set (for example through the repository's `.env`):

1. **Stop the API** (every instance).
2. **Back up the database:**
   `mongodump --uri "$MONGO_URI" --out backup-before-u1`
3. **Dry run** (the default; it only reads: no index is built or dropped, no collection created):
   `node --env-file-if-exists=../../.env src/scripts/migrate-roles.js --dry-run`
   It prints the accounts per role, how many `buyer` and `staff` accounts would change, staff
   with and without assignments, the number of assignments, pending applications, and records
   already written. Check the numbers before going on.
4. **Apply:**
   `node --env-file-if-exists=../../.env src/scripts/migrate-roles.js --apply`
   It works in batches of 500, one transaction per account (the role change and its record
   together). It writes only `users` and `rolemigrations`: it builds and drops no index (the API
   does that when it starts). Running it again, or two runs at once, changes each account once. An account whose
   role an admin changed meanwhile is left alone. It prints the state before and after.
5. **Verify:** run the dry run again: `willChange` must be `{ "buyer": 0, "staff": 0 }`.
6. **Start the new API.** In production it refuses to start while any `buyer` or `staff`
   account is left; in development it logs a warning.

Access tokens issued before the migration keep working for their remaining 15 minutes (the API
reads `buyer` and `staff` in a token as `user`). Refresh tokens carry no role, so nobody is logged
out.

### Rollback

1. Stop the API and deploy the code from before U1 (tag `upgrade-baseline`).
2. From the U1 code (the script is not in the old code), run
   `node --env-file-if-exists=../../.env src/scripts/migrate-roles.js --rollback`
   - each recorded account still at `user` gets its old role back, and its record is deleted;
   - accounts whose role changed since (for example promoted to organizer) are left as they are,
     with their record, and listed under `changedSince`;
   - accounts created after the migration (role `user`, no record) become `buyer`;
   - gate assignments held by an account that is not `staff` afterwards are listed under
     `assignmentsHeldByNonStaff`: the old code only lets `staff` accounts scan, so decide for each
     one (promote the account to staff, or remove the assignment).
3. Start the old API.

Nothing is deleted by either direction except `rolemigrations` records of restored accounts.
After a rollback, `--apply` migrates the restored accounts again.

### Data compatibility

| Data             | During and after U1                                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| `users.role`     | `user`, `organizer` or `admin`. Mongoose refuses `buyer` and `staff` on save; reads still work. |
| `eventstaffs`    | Unchanged. Only `user` accounts can be added from U1 on (D1).                                   |
| `auditlogs`      | Unchanged and append-only; old rows keep `buyer` and `staff` in their details.                  |
| `rolemigrations` | New. One record per migrated account.                                                           |
| Access tokens    | Old names read as `user` for their remaining life.                                              |
| Error code       | `NOT_A_BUYER` (approving an application) became `NOT_A_USER` (D12).                             |

## U3: event search fields (planned, not built)

Planned in `Seat-Planner-UPGRADE-PLAN-2026-12-09.md`, section 4.2. Not approved yet (decisions
D13 to D20).
