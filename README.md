# SadhanaSetu

SadhanaSetu is a daily Sadhana tracker for temple congregations. Devotees record their
morning programme, chanting, and reading or hearing in about a minute. Congregation leaders
and temple presidents see progress, give guidance and approve corrections.

It is an installable web app (PWA): on a phone, open it in the browser and choose
**Add to Home Screen** / **Install app**.

## Status

This is step 1 of the production build. The app runs entirely in the browser on
**fictional demo data** (stored in the browser's local storage), so it needs no accounts
or servers yet. Use the demo accounts on the sign-in page to try each role.

| Step | What | Status |
| --- | --- | --- |
| 1 | Scaffold the app (React + TypeScript + Vite PWA) and port the prototype | this PR |
| 2 | Supabase sign-in and row-level security | next |
| 3 | Devotee self-registration with temple manager / president approval | |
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
| `src/api.ts` | **The data layer.** Every read and write goes through here, and it enforces the same access rules as the database policies. Step 2 replaces its demo storage with Supabase. |
| `src/seed.ts` | Fictional demo temples, devotees and 90 days of Sadhana |
| `src/core.ts` | Data types, date helpers and the scoring engine |
| `src/stats.ts` | Summaries, streaks and insights |
| `src/entry.tsx` | Daily Sadhana entry and submission |
| `src/personal.tsx` | Devotee home, progress, calendar, history and insights |
| `src/leader.tsx` | Congregation leader views, guidance and corrections |
| `src/temple.tsx` | Temple president and administrator views |
| `src/misc.tsx` | Reports (PDF and Excel export), notifications, profile and sign-in |
| `src/ui.tsx`, `src/charts.tsx` | Shared components and charts |
| `supabase/schema.sql` | Production database schema with row-level security, for step 2 |
| `public/` | App icons; `npm run icons` regenerates the PNGs from `icon.svg` |

## Devotee details

Each devotee has an original (legal) name and a yes/no **initiated** flag. Initiated devotees
also have an **initiated name** and their **Guru Maharaj (Deeksha Guru)**; the database
requires both when a devotee is marked initiated. The invite form already asks for these, and
the self-registration form in step 3 will ask the same questions.
