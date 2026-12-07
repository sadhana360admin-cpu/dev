# Tests

Both suites run against a local PostgreSQL 15+ database, through a small stand-in for
Supabase (`tests/backend/mock-supabase.mjs`) that speaks the same Auth and RPC protocol as
the real service. Every sign-in code there is `123456`.

```bash
# once per run: fresh local database from supabase/schema.sql
tests/backend/reset-db.sh
# in another terminal: the local Supabase stand-in on port 54321
npm run mock-supabase

# database API and row-level security (16 checks, plus onboarding and announcements below)
npm run test:backend

# browser test of the whole app in live mode (18 checks)
tests/backend/reset-db.sh
VITE_SUPABASE_URL=http://localhost:54321 VITE_SUPABASE_PUBLISHABLE_KEY=mock npm run dev   # another terminal
npm run test:e2e        # needs Playwright with Chromium installed

# importing past Sadhana from Excel (11 checks), on a freshly reset database
tests/backend/reset-db.sh && npm run test:e2e:import
```

Set `PGUSER`, `PGHOST` etc. if your local PostgreSQL needs them.

## Bulk onboarding and PIN sign-in

`npm run test:backend` also runs `tests/backend/onboarding.test.mjs` (11 checks: Excel rows,
hierarchy, PIN sign-in, lockout, permissions). The browser test needs the mock and dev server as above:

```bash
tests/backend/reset-db.sh
npm run test:e2e:onboard     # 19 checks
```

## Temple announcements

`npm run test:backend` also runs `tests/backend/temple-announcements.test.mjs` (5 checks: who may
post, edit and remove, temple isolation, and row-level security on the table itself). The browser test:

```bash
tests/backend/reset-db.sh
npm run test:e2e:announce    # 9 checks
```

## Self sign-up and approval

`npm run test:backend` also runs `tests/backend/signup.test.mjs` (6 checks: sign-up form rules,
what a pending person can and can't do, the president's approval with a leader, rejection). The
browser test:

```bash
tests/backend/reset-db.sh
npm run test:e2e:signup      # 22 checks
```

## Congregation groups

`npm run test:backend` also runs `tests/backend/groups.test.mjs` (6 checks: automatic membership,
groups inside groups, unique names and one group per leader, placing by hand, permissions and
row-level security, removing a group). The browser test (15 checks), on a freshly reset database:

```bash
tests/backend/reset-db.sh && npm run test:e2e:groups
```

## Mahamantra guide, lifetime rounds and the chanting report

`npm run test:backend` also runs `tests/backend/lifetime-chanting.test.mjs` (4 checks: every
submitted day counts, including imported days older than 400 days; drafts don't; only people who
may already see the devotee get a total). The browser test:

```bash
tests/backend/reset-db.sh
npm run test:e2e:chanting    # 14 checks
```

## Temple coordinators

`npm run test:backend` also runs `tests/backend/temple-coordinators.test.mjs` (6 checks: only the
president appoints; a coordinator's powers across sign-ups, people, PINs, bulk upload, groups,
announcements, invitations and past Sadhana; president-only work and the president stay out of
reach; every coordinator action is marked in the audit log; removal and deactivation take the
powers away at once). The browser test:

```bash
tests/backend/reset-db.sh
npm run test:e2e:coordinators   # 17 checks
```
