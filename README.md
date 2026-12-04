# SadhanaSetu

SadhanaSetu is a daily Sadhana tracker for temple congregations. Devotees record their
morning programme, chanting, and reading or hearing in about a minute. Congregation leaders
and temple presidents see progress, give guidance and approve corrections.

It is an installable web app (PWA): on a phone, open it in the browser and choose
**Add to Home Screen** / **Install app**.

## Status

The app runs on a Supabase database (project **sadhanasetu**, Mumbai region). People sign in
with a code emailed to them, or a password they set, and accounts are created by invitation.
To set up the database, follow **[docs/SUPABASE_SETUP.md](docs/SUPABASE_SETUP.md)**.

The sign-in page also has **Explore the demo**, which runs the app on fictional data kept in
the browser, with demo accounts for each role.

| Step | What | Status |
| --- | --- | --- |
| 1 | Scaffold the app (React + TypeScript + Vite PWA) and port the prototype | done |
| 2 | Supabase sign-in and row-level security | done |
| 3 | Devotee self-registration with temple manager / president approval | next |
| 4 | Testing | |
| 5 | Deploy to Vercel with our own domain | |
| 6 | SMS reminders and codes via MSG91 | later |

## Running it locally

You need Node.js 22 or newer.

```bash
npm install
npm run dev        # start a local server at http://localhost:5173
npm run build      # type-check and build the production files into dist/
npm run preview    # serve the production build at http://localhost:4173
```

## How the code is organised

| Path | What it holds |
| --- | --- |
| `src/main.tsx` | Starts the app |
| `src/app.tsx` | App shell, navigation and routing by role |
| `src/api.ts` | **The data layer.** Every read and write goes through here. In live mode it loads what the signed-in person may see and sends each change to the database; in demo mode it uses the seed data. |
| `src/backend/` | Supabase connection (`remote.ts`) and settings (`config.ts`) |
| `src/live.tsx` | Sign-in, account status and password screens for live mode |
| `src/seed.ts` | Fictional demo temples, devotees and 90 days of Sadhana |
| `src/core.ts` | Data types, date helpers and the scoring engine |
| `src/stats.ts` | Summaries, streaks and insights |
| `src/entry.tsx` | Daily Sadhana entry and submission |
| `src/personal.tsx` | Devotee home, progress, calendar, history and insights |
| `src/leader.tsx` | Congregation leader views, guidance and corrections |
| `src/temple.tsx` | Temple president and administrator views |
| `src/misc.tsx` | Reports (PDF and Excel export), notifications, profile and sign-in |
| `src/ui.tsx`, `src/charts.tsx` | Shared components and charts |
| `supabase/schema.sql` | The whole database: tables, row-level security, and the "App API" functions the app calls |
| `docs/SUPABASE_SETUP.md` | One-time database setup steps |
| `tests/` | Database security tests and a browser test, run against a local copy (see `tests/README.md`) |
| `public/` | App icons; `npm run icons` regenerates the PNGs from `icon.svg` |

## Devotee details

Each devotee has an original (legal) name and a yes/no **initiated** flag. Initiated devotees
also have an **initiated name** and their **Guru Maharaj (Deeksha Guru)**; the database
requires both when a devotee is marked initiated. The invite form already asks for these, and
the self-registration form in step 3 will ask the same questions.
