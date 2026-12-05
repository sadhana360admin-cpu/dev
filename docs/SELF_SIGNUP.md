# Devotee self sign-up and profile completion

## What devotees see

1. On the sign-in page, **New devotee? Create an account** opens a short form: full name, mobile
   number, a 6-digit PIN (typed twice) and their temple, chosen from a list. The page link
   `…/#signup` opens the form directly, so it can be shared on WhatsApp.
2. They are signed in straight away. Until the temple president approves them they see only
   **My profile**: every other menu item is greyed out with a lock, and a banner says the request is
   waiting. The database enforces the same thing (see below), not just the screen.
3. Every time they open the app with an unfinished profile, a reminder shows how complete it is
   (for example "29% complete"), lists what is missing, and offers **Complete my profile** or
   **Skip for now**. This applies to every member, not only new sign-ups.

Profile completion counts: legal name, mobile, whether they are initiated (and, if so, initiated
name and Guru Maharaj), gender, date of birth, area or locality, and occupation. Devotees edit
these themselves under **My profile > Edit my details**.

## What the temple president sees

- A notification, and a number on **Devotee management**, when someone asks to join.
- A **Sign-up requests** card on Devotee management. **Approve…** asks who the devotee reports to
  (the president is preselected); **Reject** turns the request down (optional reason). A rejected
  person can't sign in, but may sign up again later as a fresh request.
- Platform administrators can review requests for any temple through the same database function.

## How it works

- `self_signup()` (callable before sign-in) creates the account at once with `users.approval =
  'pending'`, no temple, no role and no reporting leader; the chosen temple is kept in
  `devotee_profiles.requested_temple_id`. Because every temple rule is based on the temple and
  roles, a pending person can read nothing but their own profile and can't enter Sadhana.
- `review_signup()` approves (joins the temple, devotee role, chosen leader, default targets) or
  rejects. `update_my_profile()` saves the person's own details.
- A trigger stops anyone changing approval, active status or temple membership by editing their
  own row directly.
- Simple flood protection: at most 60 new pending sign-ups per hour across the platform and 300
  waiting per temple.

## Moving to SMS codes (MSG91)

Sign-up and approval don't depend on the PIN. When sign-in moves to SMS codes, the form drops the
two PIN boxes and verifies the mobile with a code instead, and `signInWithPin()` in `src/live.tsx`
is replaced. The pending/approval flow stays the same.

Database update: `supabase/updates/2026-12-05-self-signup.sql`.
