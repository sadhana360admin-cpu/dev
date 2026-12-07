# Temple coordinators

A temple president is often busy with temple management. They can choose devotees or leaders
of their own temple as **temple coordinators** to share the day-to-day admin work.

## For the president

**Configuration → Temple coordinators** → *Appoint coordinator*, pick anyone active in the temple.
You can appoint several and remove any of them at any time; they are told either way. The same
page shows what coordinators did, and the **Audit log** has a *Coordinators* filter.

## What a coordinator can do (for their own temple only)

- Approve or turn down sign-up requests and invitations; invite devotees (approved at once)
- Bulk upload from Excel and set sign-in PINs
- Move devotees and leaders; activate or deactivate accounts
- Create and change groups, and place people in groups
- Post, edit and remove announcements
- Temple dashboard, hierarchy, chanting report, reports and exports
- Import past Sadhana and review correction requests

Coordinators see the whole temple's Sadhana, like the president. Reflections stay private to the
devotee and their own leader, as before.

## What stays with the president

Temple settings, scoring rules, appointing or removing coordinators and the audit log. A
coordinator cannot deactivate, move or reset the PIN of the president, and cannot deactivate or
reset the PIN of another coordinator.

## How it is enforced

The database decides, not the screen. `temple_coordinators` holds the appointments (written only
by `set_coordinator()`); `can_manage_temple()` and `_is_temple_admin()` let coordinators through
the app functions, `_is_temple_head()` keeps president-only work president-only, and `_shielded()`
protects the president. Coordinators get no extra direct table access, so everything they change
goes through logged functions, and `_audit()` marks those rows `as_coordinator`. A coordinator
whose account is deactivated, or who leaves the temple, has no powers.

## Live database

After merging, paste `supabase/updates/2026-12-07-temple-coordinators.sql` into the Supabase SQL
Editor and click Run (safe to run twice).
