# Mahamantra guide, lifetime rounds and the chanting report

## The mahamantra page
Menu: **My Sadhana > The mahamantra** (also for administrators, and for people whose sign-up is still
waiting for approval). It shows the mantra, the japa mala (108 beads plus the head, or Krishna, bead,
which is not crossed), what one round is (108 mantras, 1,728 holy names), the 16-round vow, and a
small calculator from rounds to mahamantras.

## Rounds chanted to date
**My progress** (and a leader's view of a devotee) shows *Rounds chanted to date*: every round on
every submitted day, imported past Sadhana included, and the same number in mahamantras
(rounds × 108). Drafts are not counted. The total comes from the database function
`lifetime_chanting(p_user)`, because the app only loads the last 400 days of records.

## Chanting report (temple president)
Menu: **Temple > Chanting report**.

- **Initiated devotees** are grouped by Guru Maharaj (Deeksha Guru). Spelling differences in case
  and spacing are ignored.
- **Not initiated** devotees are grouped by rounds a day: 16 or more, 12 to 15, 8 to 11, 4 to 7,
  2 or 3, 1, 0, and "no Sadhana submitted in the last 30 days".
- **Rounds a day** = the average number of rounds on the days the devotee submitted Sadhana in the
  last 30 days (today included), rounded to the nearest whole round. Days with nothing submitted
  are left out, not counted as zero.
- Only active, approved members of the temple are included (the president too).
- Export to PDF or Excel from the top of the page.

## Live database
Run `supabase/updates/2026-12-06-lifetime-chanting.sql` once in the Supabase SQL Editor after
merging. Until then, *Rounds chanted to date* cannot load; everything else works without it.
