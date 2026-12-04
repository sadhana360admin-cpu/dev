# Importing past Sadhana from Excel

Temple presidents can add earlier months (for example paper charts typed into Excel) to a
devotee's record. Imported days count in every report, chart and score, just like days the
devotee entered themselves.

## One-time database update

Do this once, after this change is merged (it adds the import function to the database):

1. Open the Supabase dashboard and your **sadhanasetu** project.
2. Click **SQL Editor** in the left menu, then **New query**.
3. Open `supabase/updates/2026-12-04-import-past-sadhana.sql` on GitHub, click **Raw**, select
   everything (Ctrl+A / Cmd+A) and copy it.
4. Paste it into the SQL Editor and click **Run**. You should see "Success. No rows returned".

## How the sheet should look

One sheet per devotee per month (several sheets in one file are fine):

- a title row naming the month, e.g. `October 2026  •  Devotee: Name`;
- a header row whose first column is **Day**, then any of: Wake-up time, Mangala Arati,
  SB class, Before 10 AM, 10 AM–6 PM, 6–9 PM, After 9 PM, Last round finished,
  Book reading / hearing name, Duration (minutes), To bed, Total score;
- one row per day. Blank days are skipped; a dash means "not done".

The **Download blank chart** button on the import screen gives a sheet in exactly this layout.
Chanting columns can hold marks (48 = 16 rounds before 10 AM) or round counts; the screen
lets you say which. Times without AM/PM are read as morning for wake-up and as evening for
bedtimes from 5 to 11.

## Steps (temple president)

1. Sign in to SadhanaSetu as the temple president.
2. If the devotee is not in the app yet: **Devotee management** > **Invite devotee**, fill in
   their details and send. You don't need to wait for them to sign in.
3. Click **Import past Sadhana** in the left menu (or **Import from Excel** on Devotee management).
4. Click **Choose Excel file** and pick the file.
5. Check the **Devotee** (it is guessed from the name on the sheet) and the **Month**.
6. Look through the days. The app works out each score again with the temple's scoring rules;
   days where the chart's written total is different are shown in red. Untick any day you
   don't want.
7. Tick **I have checked these days** and click **Import**.

**A file with several sheets** (one per devotee) opens in **All sheets at once**: a table lists
every sheet with its matched devotee, month and number of days. Fix anything marked in red (or
untick a sheet), tick **I have checked these sheets** and click **Import**. Choose **One sheet at
a time** instead to check a sheet day by day; after each import, **Next sheet** opens the next one.

Days for someone who has not signed in yet are kept and appear in their record the first time
they sign in. Imported days are saved as submitted, so they can only be changed afterwards
through a correction request. Days that are already recorded are never overwritten, so
importing the same sheet twice is harmless.
