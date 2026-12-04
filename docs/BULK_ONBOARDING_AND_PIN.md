# Bulk onboarding and mobile + PIN sign-in

## What it does

- **Bulk onboarding** (menu: *Bulk onboarding*). A platform administrator can set up a whole new
  temple from one Excel file: the temple's details, its president, leaders and devotees, and who
  reports to whom. A temple president can add more people to their own temple the same way.
  Accounts are ready straight away; nobody needs an invitation email.
- **Sign in with mobile number + PIN** (testing phase). The sign-in screen opens on
  *Mobile + PIN*. Email sign-in is still there under the *Email* tab.

## The Excel template

Download it from the Bulk onboarding page. It has three sheets:

| Sheet | What goes in it |
| --- | --- |
| Instructions | How to fill it in, with fictional example rows |
| Temple | Only when creating a new temple: name (required), city, previous-day entries allowed, reminder time |
| Devotees | One row per person |

Devotees sheet columns. **Required:** Full name, Mobile number, Role. Everything else is optional.

| Column | Notes |
| --- | --- |
| Full name (legal) * | |
| Mobile number * | 10-digit Indian number. `+91`, a leading `0` and spaces are fine. |
| Role * | President, Senior leader, Leader or Devotee. A new temple needs exactly one President. |
| Reports to (leader's mobile) | The leader's mobile number: someone in the sheet or already in the temple. Empty = reports to the temple president. |
| Email | Lets the person also sign in by email. |
| Initiated (Yes/No) | For Yes, also fill in the next two columns. |
| Initiated name | |
| Guru Maharaj (Deeksha Guru) | |
| Starting PIN (6 digits) | Empty = the app makes one up (if the box on the page is ticked). |

Every row is checked before anything is saved: missing or invalid fields, duplicate numbers,
unknown leaders, circles in "Reports to", easy PINs, and numbers registered in another temple.
Nothing is saved unless every row is fine. People whose mobile number is already registered in
the temple are skipped, so the same file can be uploaded again after adding rows.

After the import, **download the sign-in PINs** sheet straight away: PINs are stored scrambled
and can't be shown again. Give each person only their own PIN.

## How PIN sign-in works and how it is protected

- PINs are 6 digits. Obvious ones (123456, 111111 and the like) are refused.
- PINs are stored only as bcrypt hashes in a table that nobody can read through the app's API.
- 5 wrong PINs lock that mobile number for 15 minutes. Wrong PINs are recorded in the audit log.
- A PIN set by the president or an administrator must be replaced by the person's own PIN the
  first time they sign in, so whoever set it can no longer open that person's records.
- Members can change their PIN, or add a mobile number and PIN to an email account, under
  *My profile → Mobile sign-in PIN*.
- A president (for their temple) or an administrator can give someone a new PIN with
  **Set PIN** on *Devotee management* or *Administration → Accounts*. This is audited.
- Behind the scenes a correct PIN gives the account a random one-time password, the app signs in
  with it at once, and the account's own password (if any) is put back. Supabase Auth still
  issues and checks every session, so row-level security works exactly as before.

**Before going live with other temples**, replace the PIN with an SMS one-time code (MSG91).
Only the sign-in screen and `pin_login()` change; accounts, mobile numbers and onboarding stay.

## Setting it up (once)

1. Merge the pull request. Vercel redeploys the app by itself.
2. In Supabase, open **SQL Editor → New query**.
3. Open [`supabase/updates/2026-12-04-bulk-onboarding-pin-login.sql`](../supabase/updates/2026-12-04-bulk-onboarding-pin-login.sql)
   on GitHub, click **Copy raw file**, paste it into the editor and click **Run**.
   You should see **Success. No rows returned**.
4. To sign in yourself with a mobile number: sign in by email as usual, open **My profile →
   Mobile sign-in PIN**, enter your mobile number and a PIN, and click **Save PIN**.
