# Setting up the SadhanaSetu database (Supabase)

This takes about 10 minutes and is done once. You need to be signed in to
[supabase.com](https://supabase.com/dashboard) and open the **sadhanasetu** project.

You do **not** need to share your secret key or database password with anyone. The app
only uses the public "publishable" key, which is already built in.

## 1. Create the database

1. In the left menu, open **SQL Editor**, then click **New query**.
2. Open [`supabase/schema.sql`](../supabase/schema.sql) on GitHub, click the **Copy raw file**
   button (two overlapping squares, top right of the file), and paste everything into the editor.
3. Click **Run** (bottom right).
4. You should see **Success. No rows returned**. If you see a red error instead, copy the
   message and send it to Claude. Nothing is half-created: the file runs as a single step.

Run this file only once. Running it a second time will show "already exists" errors.

## 2. Make yourself the first administrator

1. In the **SQL Editor**, click **New query** again.
2. Paste this line, putting in your own name and the email you will sign in with:

   ```sql
   select bootstrap_admin('Your Name', 'you@example.com');
   ```

3. Click **Run**. You should see a line starting with "Done."

This only works once. Every other account is created by invitation from inside the app.

## Putting the app online (Vercel)

The repository includes `vercel.json`, so Vercel needs almost no settings.

1. Sign in at vercel.com, click **Add New...** then **Project**.
2. Next to **sadhana360admin-cpu/dev**, click **Import**. (If it isn't listed, click
   **Adjust GitHub App Permissions** and allow the `dev` repository.)
3. Set **Project Name** to `sadhanasetu`. **Framework Preset** should say **Vite**.
4. Open **Environment Variables** and add (optional, the same values are built in):
   - `VITE_SUPABASE_URL` = `https://tfzyalleffglrftwmahy.supabase.co`
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_fUHnNDkAOO-_DOvzSjra6w_adn08KKs`
5. Click **Deploy**. After a minute or two the app's address appears (for example
   `https://sadhanasetu.vercel.app`). Every merge to `main` redeploys automatically.

Then do section 3 below with that address.

## 3. Tell Supabase where the app lives

Supabase's sign-in email contains a link. When someone taps it, Supabase sends them back to
the app's web address, so it needs to know that address. You do this once the app is online
(the deployment step gives it an address such as `https://sadhanasetu.vercel.app`, and later
your own domain).

1. Open **Authentication** in the left menu, then **URL Configuration**.
2. Set **Site URL** to the app's address, for example `https://sadhanasetu.vercel.app`.
3. Under **Redirect URLs**, click **Add URL** and add the same address followed by `/**`,
   for example `https://sadhanasetu.vercel.app/**`. Add your own domain the same way when you have it.
4. Click **Save**.

You don't need to change the email templates. New free projects can't edit them until a
custom email service is connected (see "Good to know" below), and the app works with
Supabase's default emails.

## 4. Try it

1. Open the app and enter the email you used in step 2.
2. Tick the privacy box and click **Email me a sign-in link**.
3. Open the email from Supabase and tap the link. The app opens and you are signed in, on the
   **Administration** page. (Open it on the device where you want to use the app.)
4. Under **Add a temple**, create your temple and enter the temple president's name and email.
   The president can then sign in with that email and invite leaders and devotees.

If you also want to be a temple president, use a different email for the president, because
each account has one role.

## Good to know

- **Email limit.** Supabase's built-in email service sends only about **2 emails per hour**
  for the whole project, and its emails can't be customised. That is fine for testing with a
  few people. Before inviting the congregation, we will connect a proper email service
  (custom SMTP, for example Resend with your own domain). Then the emails can carry the
  SadhanaSetu name and a 6-digit code as well as the link; the app already accepts codes.
- **Passwords are optional.** After signing in with a code, anyone can set a password under
  **My profile**, and then sign in with email and password.
- **Sign-in by mobile number** (SMS codes) comes later with MSG91.
- **Who sees what** is enforced by the database itself (row-level security), not only by the
  app's screens. A devotee can only ever read their own records; leaders see the people who
  report to them; temple presidents see their temple; administrators see no individual
  Sadhana records.
