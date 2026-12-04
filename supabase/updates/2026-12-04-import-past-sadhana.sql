-- SadhanaSetu database update, 4 Dec 2026: temple presidents can import past Sadhana from Excel.
-- For a database set up before this date. Paste the whole file into the Supabase SQL Editor and click Run.
-- Safe to run more than once.
begin;

-- Imported past days are exempt from the temple's back-fill window.
create or replace function guard_sadhana() returns trigger language plpgsql as $$
declare tz text; back smallint; today date;
begin
  if tg_op = 'DELETE' then
    if old.status = 'submitted' then raise exception 'Submitted Sadhana records cannot be deleted'; end if;
    return old;
  end if;
  if tg_op = 'UPDATE' and old.status = 'submitted'
     and current_setting('sadhana.correction', true) is distinct from 'on' then
    raise exception 'Submitted Sadhana records are locked';
  end if;
  select time_zone, backfill_days into tz, back from temples where id = new.temple_id;
  today := (now() at time zone tz)::date;
  if new.sadhana_date > today then raise exception 'Future dates cannot be recorded'; end if;
  -- Past days imported by a temple president (import_sadhana) are exempt from the back-fill window.
  if tg_op = 'INSERT' and new.sadhana_date < today - back
     and current_setting('sadhana.import', true) is distinct from 'on' then
    raise exception 'This temple allows entries for the previous % day(s) only', back;
  end if;
  return new;
end $$;

-- Past Sadhana imported by a temple president for someone who has not signed in yet.
-- The days move into their record (as submitted days) the moment they first sign in.
create table if not exists pending_imports (
  invite_id     uuid not null references invites(id) on delete cascade,
  sadhana_date  date not null,
  entry         jsonb not null,                -- one day in the app's shape (wake, mangala, sb, bed, lastRound, r, acts)
  imported_by   uuid references users(id),
  imported_at   timestamptz not null default now(),
  primary key (invite_id, sadhana_date)
);
alter table pending_imports enable row level security;
drop policy if exists pending_imports_read on pending_imports;
create policy pending_imports_read on pending_imports for select using (
  exists (select 1 from invites i where i.id = invite_id and has_role('temple_president', i.temple_id)));
-- All writes go through import_sadhana() and the claim trigger below.

-- ============================================================================
-- App API: importing past Sadhana (e.g. from a paper chart typed into Excel)
-- ============================================================================

-- Write one past day as a submitted record, scored by the server. Returns false when the
-- devotee already has a record for that date (existing records are never overwritten).
create or replace function _import_one(p_devotee uuid, p_temple uuid, p_e jsonb, p_by uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  d_date date := (p_e ->> 'date')::date;
  r jsonb := coalesce(p_e -> 'r', '[0,0,0,0]'::jsonb);
  sid uuid; rv uuid; tz text; s daily_sadhana_scores;
begin
  if exists (select 1 from daily_sadhana where devotee_id = p_devotee and sadhana_date = d_date) then return false; end if;
  select time_zone into tz from temples where id = p_temple;
  -- The temple's scoring rules for that date, or its first rules when the date is older than all of them.
  rv := coalesce(rule_version_for(p_temple, d_date),
                 (select v.id from scoring_rule_versions v join sadhana_scoring_rules x on x.id = v.rule_id
                   where x.temple_id = p_temple order by v.effective_from limit 1));
  if rv is null then raise exception 'This temple has no scoring rules yet.'; end if;
  perform set_config('sadhana.import', 'on', true);
  insert into daily_sadhana(devotee_id, temple_id, sadhana_date, wake_time, mangala_arati, sb_class, bed_time, last_round_time, created_by, updated_by)
    values (p_devotee, p_temple, d_date, nullif(p_e ->> 'wake', '')::time, coalesce((p_e ->> 'mangala')::boolean, false),
            coalesce((p_e ->> 'sb')::boolean, false), nullif(p_e ->> 'bed', '')::time, nullif(p_e ->> 'lastRound', '')::time, p_by, p_by)
    returning id into sid;
  perform set_config('sadhana.import', 'off', true);
  insert into chanting_details(sadhana_id, rounds_before_10, rounds_10_to_18, rounds_18_to_21, rounds_after_21)
    values (sid, least(192, greatest(0, coalesce((r ->> 0)::int, 0))), least(192, greatest(0, coalesce((r ->> 1)::int, 0))),
                 least(192, greatest(0, coalesce((r ->> 2)::int, 0))), least(192, greatest(0, coalesce((r ->> 3)::int, 0))));
  insert into reading_hearing_details(sadhana_id, activity, title, minutes, notes)
    select sid, lower(coalesce(a ->> 'type', 'reading'))::activity_type, coalesce(nullif(btrim(a ->> 'name'), ''), initcap(coalesce(a ->> 'type', 'reading'))),
           least(1440, greatest(0, coalesce((a ->> 'min')::numeric, 0)))::smallint, nullif(a ->> 'notes', '')
    from jsonb_array_elements(coalesce(p_e -> 'acts', '[]'::jsonb)) a;
  s := compute_score(sid, rv);
  insert into daily_sadhana_scores select s.*;
  -- Stamped 9 PM on the day itself, so imported days are not shown as late.
  update daily_sadhana set status = 'submitted', submitted_at = (d_date + time '21:00') at time zone tz, submitted_by = p_by where id = sid;
  return true;
end $$;

-- A temple president imports past days for a devotee of their temple (p_target = the devotee's
-- user id), or for someone invited who has not signed in yet (p_target = the invitation's id).
-- Returns {imported, skipped (dates that already had a record), waiting (days kept for an invitation)},
-- or a refusal message.
create or replace function import_sadhana(p_target uuid, p_entries jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); t uuid; inv invites; e jsonb; n int := 0; skipped text[] := '{}';
  d_first date; d_last date; today date;
begin
  if me is null then raise exception 'Not signed in'; end if;
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) = 0 then raise exception 'There are no days to import.'; end if;
  if jsonb_array_length(p_entries) > 400 then raise exception 'Please import at most 400 days at a time.'; end if;
  if exists (select 1 from jsonb_array_elements(p_entries) x where (x ->> 'date') !~ '^\d{4}-\d{2}-\d{2}$') then
    raise exception 'Every day needs a date.';
  end if;
  if (select count(distinct x ->> 'date') from jsonb_array_elements(p_entries) x) <> jsonb_array_length(p_entries) then
    raise exception 'The same date appears twice in this import.';
  end if;
  select min((x ->> 'date')::date), max((x ->> 'date')::date) into d_first, d_last from jsonb_array_elements(p_entries) x;

  if exists (select 1 from users where id = p_target) then
    t := _temple_of(p_target);
  else
    select * into inv from invites where id = p_target;
    if not found or inv.claimed_at is not null or inv.status = 'declined' or inv.temple_id is null then
      raise exception 'Choose a devotee of your temple, or someone invited who has not signed in yet.';
    end if;
    t := inv.temple_id;
  end if;
  if t is null or not has_role('temple_president', t) then
    return to_jsonb(_deny('sadhana.import', p_target::text, 'Only the temple president can import past Sadhana for this devotee.', t));
  end if;
  select (now() at time zone time_zone)::date into today from temples where id = t;
  if d_last > today then raise exception 'Future dates cannot be imported (%).', d_last; end if;

  if inv.id is null then
    for e in select x from jsonb_array_elements(p_entries) x order by x ->> 'date' loop
      if _import_one(p_target, t, e, me) then n := n + 1; else skipped := skipped || (e ->> 'date'); end if;
    end loop;
    if n > 0 then
      update devotee_profiles set tracking_start = least(tracking_start, d_first) where user_id = p_target;
      perform _notify(p_target, 'imported', format('%s added %s day(s) of your past Sadhana (%s to %s).', coalesce(_name(me), 'Your temple president'), n, d_first, d_last), 'calendar');
    end if;
    perform _audit('sadhana.import', p_target::text, format('Imported %s past day(s), %s to %s; %s already recorded', n, d_first, d_last, cardinality(skipped)), t);
    return jsonb_build_object('imported', n, 'skipped', to_jsonb(skipped), 'waiting', 0);
  end if;

  insert into pending_imports(invite_id, sadhana_date, entry, imported_by)
    select inv.id, (x ->> 'date')::date, x, me from jsonb_array_elements(p_entries) x
    on conflict (invite_id, sadhana_date) do update set entry = excluded.entry, imported_by = excluded.imported_by, imported_at = now();
  perform _audit('sadhana.import', coalesce(inv.email::text, inv.mobile), format('Kept %s past day(s), %s to %s, for %s until they first sign in', jsonb_array_length(p_entries), d_first, d_last, inv.full_name), t);
  return jsonb_build_object('imported', 0, 'skipped', '[]'::jsonb, 'waiting', jsonb_array_length(p_entries));
end $$;

-- When an invitation is claimed (first sign-in), the days kept for it become submitted records.
create or replace function apply_pending_imports() returns trigger
language plpgsql security definer set search_path = public as $$
declare x pending_imports; n int := 0; d_first date;
begin
  if new.temple_id is null then return new; end if;
  for x in select * from pending_imports where invite_id = new.id order by sadhana_date loop
    if _import_one(new.claimed_by, new.temple_id, x.entry, x.imported_by) then n := n + 1; end if;
  end loop;
  if n > 0 then
    select min(sadhana_date) into d_first from pending_imports where invite_id = new.id;
    update devotee_profiles set tracking_start = least(tracking_start, d_first) where user_id = new.claimed_by;
    perform _notify(new.claimed_by, 'imported', format('%s day(s) of your past Sadhana were added from your temple''s records.', n), 'calendar');
  end if;
  delete from pending_imports where invite_id = new.id;
  return new;
end $$;
drop trigger if exists trg_apply_pending_imports on invites;
create trigger trg_apply_pending_imports after update of claimed_at on invites
  for each row when (old.claimed_at is null and new.claimed_at is not null and new.claimed_by is not null)
  execute function apply_pending_imports();


revoke execute on function _import_one(uuid, uuid, jsonb, uuid), apply_pending_imports() from public, anon, authenticated;
grant select, insert, update, delete on pending_imports to authenticated;
grant execute on function import_sadhana(uuid, jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';
