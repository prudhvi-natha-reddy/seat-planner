# Security review log (Phase 9)

Every finding has a severity, the affected area, the evidence, the remediation and a regression
test, and a status: **fixed**, **accepted risk** (with the reason) or **unresolved** (with the plan).
Severity: critical (direct compromise), high (likely abuse with real impact), medium (needs
conditions or has limited impact), low (defence in depth).

| ID   | Severity | Area                                        | Status                 |
| ---- | -------- | ------------------------------------------- | ---------------------- |
| SR-1 | High     | Demo seed (`seed.js`)                       | Fixed (Phase 9 step 1) |
| SR-2 | Medium   | Web: event editor, staff step               | Fixed (Phase 9 step 1) |
| SR-3 | Medium   | Auth: sign-up, login, refresh in production | Fixed (Phase 9 step 1) |
| SR-4 | Low      | `create-user` script                        | Fixed (Phase 9 step 1) |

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
  files (Phase 9 step 1). To be automated with the other build checks in step 2.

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
