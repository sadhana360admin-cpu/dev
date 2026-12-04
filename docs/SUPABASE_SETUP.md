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

## 3. Send sign-in codes instead of links

SadhanaSetu signs people in with a 6-digit code sent by email. Supabase's emails contain a link
by default, so two email templates need the code added.

1. Open **Authentication** in the left menu, then the email templates page (called
   **Emails** or **Email Templates**, depending on your dashboard version).
2. Open the **Confirm sign up** template. This one is sent the first time someone signs in.
   Replace the **Subject** and **Body** with:

   - Subject: `Your SadhanaSetu sign-in code`
   - Body:

     ```html
     <h2>Hare Krishna!</h2>
     <p>Your SadhanaSetu sign-in code is:</p>
     <p style="font-size:28px;font-weight:bold;letter-spacing:4px">{{ .Token }}</p>
     <p>Enter it on the sign-in page. It expires in one hour. If you did not try to sign in, you can ignore this email.</p>
     ```

3. Click **Save**.
4. Do the same for the **Magic link** template (it may be called **Magic link or OTP**; it is sent
   on every later sign-in), with the same subject and body, and **Save**.

## 4. Try it

1. Open the app and enter the email you used in step 2.
2. Tick the privacy box and click **Email me a sign-in code**.
3. Enter the code from the email. You arrive on the **Administration** page.
4. Under **Add a temple**, create your temple and enter the temple president's name and email.
   The president can then sign in with that email and invite leaders and devotees.

If you also want to be a temple president, use a different email for the president, because
each account has one role.

## Good to know

- **Email limit.** Supabase's built-in email service sends only about **2 emails per hour**
  for the whole project. That is fine for testing with a few people. Before inviting the
  congregation, we will connect a proper email service (custom SMTP) as part of the
  deployment step.
- **Passwords are optional.** After signing in with a code, anyone can set a password under
  **My profile**, and then sign in with email and password.
- **Sign-in by mobile number** (SMS codes) comes later with MSG91.
- **Who sees what** is enforced by the database itself (row-level security), not only by the
  app's screens. A devotee can only ever read their own records; leaders see the people who
  report to them; temple presidents see their temple; administrators see no individual
  Sadhana records.
