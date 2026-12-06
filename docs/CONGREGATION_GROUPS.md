# Congregation groups

A **group** is a congregation leader and everyone in their reporting line, with a name the
temple president chooses (for example "Kukatpally Sanga" or "Youth"). Groups let the president
see Sadhana statistics group by group.

## Who can do what

- **Temple president** (and platform administrators): create, rename and remove groups, choose
  or change a group's leader, and place one person in a group by hand. Menu: **Temple > Groups**.
- Everyone else sees which group they are in (My profile) but cannot change groups.

## How people join a group

1. **Automatically.** Everyone who reports to the group's leader, directly or indirectly, is in
   the group, and so is the leader. New devotees who report to them join straight away, and when
   someone's reporting leader changes, their group follows.
2. **Groups inside groups.** If a leader further down the line leads a group of their own, their
   part of the line belongs to that group instead.
3. **By hand.** On the Groups page (or the **Group** button on the Hierarchy page) the president
   can place one person in any group. That person stays there when reporting lines change, until
   the president sets them back to **Automatic**.

A leader can lead only one group, and group names are unique within a temple. Removing a group
does not remove anyone: its members go back to their leader's group, or to no group.

## Statistics by group

The Groups page shows, for each group and for "Not in a group" and the whole temple: members,
active in the last 30 days, submitted today, monthly submission, average score and the change
from last month, chanting target, rounds, Mangala Arati, SB class, reading and hearing, and how
many asked for guidance. Select a group to see its members and each devotee's Sadhana this month.
All figures are calculated from individual submitted records, never as averages of averages.

## Live database

Databases set up before 6 Dec 2026 need `supabase/updates/2026-12-06-congregation-groups.sql`
pasted into the Supabase SQL Editor once (safe to run more than once).
