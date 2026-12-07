-- SadhanaSetu database update, 7 Dec 2026: temple coordinators.
-- The temple president can appoint any active member of the temple as a temple coordinator, and
-- remove them at any time. Coordinators share the president's admin work: approving sign-ups and
-- invitations, activating or deactivating devotees, PINs, bulk onboarding, moving devotees and leaders,
-- groups, announcements, reports and importing past Sadhana. Temple settings, scoring rules and
-- appointing coordinators stay with the president, and a coordinator cannot deactivate, move or reset
-- the PIN of the president. Every coordinator action is marked in the president's audit log.
-- For a database set up before this date. Paste the whole file into the Supabase SQL Editor and click Run.
-- Safe to run more than once.
begin;

alter table audit_logs add column if not exists as_coordinator boolean not null default false;

create table if not exists temple_coordinators (
  temple_id   uuid not null references temples(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  granted_by  uuid references users(id),
  granted_at  timestamptz not null default now(),
  primary key (temple_id, user_id)
);
alter table temple_coordinators enable row level security;
grant select, insert, update, delete on temple_coordinators to authenticated;
revoke all on temple_coordinators from anon;

-- Is the signed-in person an active temple coordinator of temple t (and still a member of it)?
create or replace function is_coordinator(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select t is not null and exists (
    select 1 from temple_coordinators c join users u on u.id = c.user_id join devotee_profiles p on p.user_id = c.user_id
     where c.user_id = auth.uid() and c.temple_id = t and u.is_active and u.approval = 'approved' and p.temple_id = t);
$$;

-- The temple president or one of the temple's coordinators: the people who run the temple's admin work.
create or replace function can_manage_temple(t uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select t is not null and (has_role('temple_president', t) or is_coordinator(t));
$$;

-- The single rule used by every Sadhana policy.
create or replace function can_view_devotee(target uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select
    target = auth.uid()
    or (
      exists (select 1 from users where id = auth.uid() and is_active)
      and (select temple_id from devotee_profiles where user_id = target) = my_temple()
      and (
        exists (select 1 from temples t where t.id = my_temple() and t.president_id = auth.uid())
        or is_coordinator(my_temple())
        or reports_to(target, auth.uid())
      )
    )
    or exists (select 1 from support_access_grants g
               where g.admin_id = auth.uid() and g.devotee_id = target and g.expires_at > now())
$$;

-- Announcements: every member of the temple reads them. Only the temple's president, coordinators,
-- senior leaders and leaders may post; the author, the president or a coordinator may edit or remove one.
create or replace function can_announce(p_temple uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_temple is not null and (has_role('temple_president', p_temple) or is_coordinator(p_temple) or has_role('senior_leader', p_temple) or has_role('leader', p_temple));
$$;

create or replace function _audit(p_action text, p_target text, p_detail text, p_temple uuid default null, p_outcome text default 'ok') returns void
language sql security definer set search_path = public as $$
  -- Actions by a temple coordinator are marked, so the president can see who did what on their behalf.
  insert into audit_logs(actor_id, temple_id, action, target, outcome, detail, as_coordinator)
  select auth.uid(), x.t, p_action, p_target, p_outcome, to_jsonb(p_detail),
         coalesce(is_coordinator(x.t) and not has_role('temple_president', x.t) and not has_role('platform_admin'), false)
    from (select coalesce(p_temple, my_temple()) as t) x;
$$;

-- The temple's admin work: a platform administrator, the temple president or a temple coordinator.
create or replace function _is_temple_admin(p_temple uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select has_role('platform_admin') or can_manage_temple(p_temple);
$$;

-- President-only work (temple settings, scoring rules, appointing coordinators): the temple
-- president or a platform administrator, never a coordinator.
create or replace function _is_temple_head(p_temple uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select has_role('platform_admin') or (p_temple is not null and has_role('temple_president', p_temple));
$$;

-- A coordinator may not deactivate, reset the PIN of, or move the temple president, nor
-- deactivate or reset the PIN of another coordinator (p_with_coordinators).
create or replace function _shielded(p_user uuid, p_temple uuid, p_with_coordinators boolean default true) returns boolean
language sql stable security definer set search_path = public as $$
  select not _is_temple_head(p_temple) and (
    exists (select 1 from temples where id = p_temple and president_id = p_user)
    or (p_with_coordinators and exists (select 1 from temple_coordinators where temple_id = p_temple and user_id = p_user)));
$$;

-- Policies that now include coordinators.
drop policy if exists coordinators_read on temple_coordinators;
create policy coordinators_read on temple_coordinators for select using (temple_id = my_temple() or has_role('platform_admin'));
drop policy if exists invites_read on invites;
create policy invites_read on invites for select using (
  created_by = auth.uid() or has_role('platform_admin') or can_manage_temple(temple_id));
drop policy if exists pending_imports_read on pending_imports;
create policy pending_imports_read on pending_imports for select using (
  exists (select 1 from invites i where i.id = invite_id and can_manage_temple(i.temple_id)));
drop policy if exists announcements_edit on announcements;
create policy announcements_edit   on announcements for update
  using ((author_id = auth.uid() and can_announce(temple_id)) or can_manage_temple(temple_id))
  with check (temple_id = my_temple() and ((author_id = auth.uid() and can_announce(temple_id)) or can_manage_temple(temple_id)));
drop policy if exists announcements_remove on announcements;
create policy announcements_remove on announcements for delete
  using ((author_id = auth.uid() and can_announce(temple_id)) or can_manage_temple(temple_id));

-- Everything the signed-in person may see, in the app's shape. Runs with the caller's rights,
-- so row-level security decides what is included.
create or replace function app_snapshot() returns jsonb
language sql stable set search_path = public as $$
  with today as (select (now() at time zone 'Asia/Kolkata')::date as d)
  select jsonb_build_object(
    'version', 4,
    'seededOn', (select d from today),
    'me', auth.uid(),
    'temples', coalesce((select jsonb_agg(jsonb_build_object(
        'id', t.id, 'name', t.name, 'city', coalesce(t.city, ''), 'tz', t.time_zone, 'presidentId', t.president_id,
        'backfillDays', t.backfill_days, 'green', t.green_threshold, 'amber', t.amber_threshold, 'reminder', _hm(t.reminder_time),
        'active', t.is_active, 'created', t.created_at::date) order by t.name) from temples t), '[]'::jsonb),
    'users', coalesce((select jsonb_agg(jsonb_build_object(
        'id', u.id, 'devoteeId', p.devotee_code, 'name', p.full_name, 'isInitiated', coalesce(p.is_initiated, false),
        'initiatedName', p.initiated_name, 'deekshaGuru', p.deeksha_guru,
        'email', coalesce(u.email::text, ''), 'mobile', coalesce(u.mobile, ''), 'templeId', p.temple_id, 'leaderId', h.leader_id,
        'role', case
            when exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'platform_admin') then 'admin'
            when exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'temple_president') then 'president'
            when exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'senior_leader') then 'senior'
            when exists (select 1 from user_roles r where r.user_id = u.id and r.role = 'leader') then 'leader'
            else 'devotee' end,
        'groupId', p.group_id, 'groupPinned', coalesce(p.group_pinned, false), 'joined', p.joined_on, 'startDate', p.tracking_start,
        'targets', jsonb_build_object('rounds', coalesce(tg.rounds, 16), 'readMin', coalesce(tg.read_minutes, 120)),
        'active', u.is_active, 'archetype', 'live', 'hue', abs(hashtext(u.id::text)) % 360,
        'approval', u.approval, 'requestedTempleId', p.requested_temple_id, 'initiationAnswered', coalesce(p.initiation_answered, true),
        'gender', p.gender, 'birthDate', p.birth_date, 'locality', p.locality, 'occupation', p.occupation,
        'prefs', jsonb_build_object('reminder', coalesce(_hm(p.reminder_time), '20:30'), 'weekly', coalesce(p.weekly_summary, true),
                                    'monthly', coalesce(p.monthly_summary, true), 'lang', coalesce(p.preferred_lang, 'en'))))
      from users u
      left join devotee_profiles p on p.user_id = u.id
      left join devotee_hierarchy h on h.devotee_id = u.id and h.valid_to is null
      left join lateral (select rounds, read_minutes from sadhana_targets x where x.devotee_id = u.id order by valid_from desc limit 1) tg on true), '[]'::jsonb),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'templeId', g.temple_id, 'name', g.name, 'leaderId', g.leader_id) order by g.name) from congregation_groups g), '[]'::jsonb),
    'rules', coalesce((select jsonb_agg(jsonb_build_object(
        'id', v.id, 'templeId', r.temple_id, 'effectiveFrom', v.effective_from, 'mangala', v.mangala_points, 'sb', v.sb_points,
        'w1', v.pts_before_10, 'w2', v.pts_10_to_18, 'w3', v.pts_18_to_21, 'w4', v.pts_after_21, 'scoreAfter9', v.score_after_21,
        'chantMax', v.chant_max, 'readMax', v.read_max, 'chantTarget', v.chant_target_rounds, 'readTarget', v.read_target_minutes,
        'bonusPerRound', v.bonus_per_extra_round, 'bonusMax', v.bonus_max, 'createdBy', coalesce(v.created_by::text, ''), 'createdAt', _ts(v.created_at)))
      from scoring_rule_versions v join sadhana_scoring_rules r on r.id = v.rule_id), '[]'::jsonb),
    'entries', coalesce((select jsonb_object_agg(d.devotee_id::text || '|' || d.sadhana_date::text, _entry_json(d.id))
      from daily_sadhana d where d.sadhana_date >= (select d from today) - 400), '{}'::jsonb),
    'feedback', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'from', f.from_user, 'to', f.to_user, 'at', _ts(f.created_at), 'text', f.body, 'kind', f.kind) order by f.created_at)
      from leader_feedback f), '[]'::jsonb),
    'announcements', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'templeId', a.temple_id, 'author', a.author_id, 'title', a.title, 'text', a.body,
        'important', a.important, 'at', _ts(a.created_at), 'edited', case when a.updated_at > a.created_at + interval '1 minute' then _ts(a.updated_at) end)
        order by a.important desc, a.created_at desc) from (select * from announcements order by created_at desc limit 100) a), '[]'::jsonb),
    'notifs', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'uid', n.user_id, 'at', _ts(n.created_at), 'kind', n.kind, 'text', n.body, 'read', n.read_at is not null, 'link', n.link) order by n.created_at desc)
      from (select * from notifications order by created_at desc limit 200) n), '[]'::jsonb),
    'corrections', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'uid', c.devotee_id, 'date', d.sadhana_date, 'at', _ts(c.created_at), 'reason', c.reason,
        'proposed', c.proposed, 'status', c.status, 'reviewer', c.reviewer_id, 'reviewedAt', _ts(c.reviewed_at), 'note', c.review_note) order by c.created_at desc)
      from correction_requests c join daily_sadhana d on d.id = c.sadhana_id), '[]'::jsonb),
    'audit', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'at', _ts(a.at), 'actor', coalesce(a.actor_id::text, ''), 'action', a.action,
        'target', coalesce(a.target, ''), 'outcome', a.outcome, 'detail', coalesce(a.detail #>> '{}', ''), 'coord', a.as_coordinator) order by a.at desc)
      from (select * from audit_logs order by at desc limit 400) a), '[]'::jsonb),
    'hier', coalesce((select jsonb_agg(jsonb_build_object('uid', x.devotee_id, 'from', x.prev_leader, 'to', x.leader_id, 'at', _ts(x.valid_from), 'by', coalesce(x.created_by::text, '')) order by x.valid_from desc)
      from (select h.*, lag(h.leader_id) over (partition by h.devotee_id order by h.valid_from) as prev_leader,
                   row_number() over (partition by h.devotee_id order by h.valid_from) as n
            from devotee_hierarchy h) x where x.n > 1), '[]'::jsonb),
    'invites', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.full_name, 'email', coalesce(i.email::text, ''), 'mobile', coalesce(i.mobile, ''),
        'isInitiated', i.is_initiated, 'initiatedName', i.initiated_name, 'deekshaGuru', i.deeksha_guru,
        'templeId', i.temple_id, 'leaderId', i.leader_id, 'at', _ts(i.created_at), 'by', i.created_by, 'status', i.status,
        'role', i.role, 'claimed', i.claimed_at is not null) order by i.created_at desc) from invites i), '[]'::jsonb),
    'grants', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'adminId', g.admin_id, 'uid', g.devotee_id, 'reason', g.reason,
        'at', _ts(g.created_at), 'until', _ts(g.expires_at), 'approvedBy', g.approved_by)) from support_access_grants g), '[]'::jsonb),
    'signups', _signup_requests(),
    'coordinators', coalesce((select jsonb_agg(jsonb_build_object('templeId', c.temple_id, 'uid', c.user_id, 'by', c.granted_by, 'at', _ts(c.granted_at)) order by c.granted_at)
      from temple_coordinators c), '[]'::jsonb)
  );
$$;

-- Approve or reject a correction. Approval keeps the old version and rescores with the ORIGINAL rule version.
create or replace function review_correction(p_request uuid, p_approve boolean, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare c correction_requests; d daily_sadhana; old_rule uuid; s daily_sadhana_scores; pr jsonb;
begin
  select * into c from correction_requests where id = p_request and status = 'pending' for update;
  if not found then raise exception 'Request not found or already reviewed'; end if;
  select * into d from daily_sadhana where id = c.sadhana_id for update;
  if auth.uid() = d.devotee_id or not (coalesce(_leader_of(d.devotee_id) = auth.uid(), false) or can_manage_temple(d.temple_id)) then
    return _deny('correction.review', p_request::text, 'Only the reporting leader, temple president or a temple coordinator can review this request.', d.temple_id);
  end if;
  if p_approve then
    pr := c.proposed;
    insert into daily_sadhana_versions(sadhana_id, version, snapshot, replaced_by, reason)
      values (d.id, d.version, _entry_json(d.id, false) - 'history', auth.uid(), c.reason);
    select rule_version_id into old_rule from daily_sadhana_scores where sadhana_id = d.id and version = d.version;
    perform set_config('sadhana.correction', 'on', true);
    update daily_sadhana set
      mangala_arati   = case when pr ? 'mangala' then (pr ->> 'mangala')::boolean else mangala_arati end,
      sb_class        = case when pr ? 'sb' then (pr ->> 'sb')::boolean else sb_class end,
      wake_time       = case when pr ? 'wake' then nullif(pr ->> 'wake', '')::time else wake_time end,
      bed_time        = case when pr ? 'bed' then nullif(pr ->> 'bed', '')::time else bed_time end,
      last_round_time = case when pr ? 'lastRound' then nullif(pr ->> 'lastRound', '')::time else last_round_time end,
      version         = version + 1
    where id = d.id;
    if pr ? 'r' then
      update chanting_details set rounds_before_10 = (pr -> 'r' ->> 0)::int, rounds_10_to_18 = (pr -> 'r' ->> 1)::int,
             rounds_18_to_21 = (pr -> 'r' ->> 2)::int, rounds_after_21 = (pr -> 'r' ->> 3)::int where sadhana_id = d.id;
    end if;
    if pr ? 'acts' then
      delete from reading_hearing_details where sadhana_id = d.id;
      insert into reading_hearing_details(sadhana_id, activity, title, minutes, notes)
        select d.id, lower(a ->> 'type')::activity_type, coalesce(nullif(btrim(a ->> 'name'), ''), initcap(a ->> 'type')),
               least(1440, greatest(0, coalesce((a ->> 'min')::numeric, 0)))::smallint, nullif(a ->> 'notes', '')
        from jsonb_array_elements(pr -> 'acts') a;
    end if;
    perform set_config('sadhana.correction', 'off', true);
    s := compute_score(d.id, old_rule);
    insert into daily_sadhana_scores select s.*;
  end if;
  update correction_requests set status = case when p_approve then 'approved'::correction_state else 'rejected'::correction_state end,
         reviewer_id = auth.uid(), reviewed_at = now(), review_note = p_note where id = c.id;
  perform _notify(d.devotee_id, 'correction', format('Your correction request for %s was %s.', d.sadhana_date, case when p_approve then 'approved' else 'not approved' end), 'calendar');
  perform _audit(case when p_approve then 'correction.approve' else 'correction.reject' end, d.devotee_id::text || '|' || d.sadhana_date,
                 coalesce(nullif(p_note, ''), case when p_approve then 'Approved; original preserved as previous version' else 'Rejected' end), d.temple_id);
  return null;
end $$;

-- ============================================================================
-- App API: people and hierarchy
-- ============================================================================
create or replace function create_invite(p_invite jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); lead uuid := (p_invite ->> 'leaderId')::uuid; t uuid; pres boolean; init boolean := coalesce((p_invite ->> 'isInitiated')::boolean, false);
begin
  t := _temple_of(lead);
  if t is null then raise exception 'Choose a reporting leader in a temple.'; end if;
  pres := can_manage_temple(t);
  if not (pres or lead = me or coalesce(can_view_devotee(lead) and t = my_temple(), false)) then
    return _deny('invite.create', coalesce(p_invite ->> 'email', p_invite ->> 'mobile'), 'You can only invite into your own hierarchy.');
  end if;
  insert into invites(temple_id, leader_id, role, full_name, email, mobile, is_initiated, initiated_name, deeksha_guru, status, created_by, reviewed_by, reviewed_at)
    values (t, lead, 'devotee', btrim(p_invite ->> 'name'), nullif(lower(btrim(p_invite ->> 'email')), ''), nullif(btrim(p_invite ->> 'mobile'), ''),
            init, case when init then nullif(btrim(p_invite ->> 'initiatedName'), '') end, case when init then nullif(btrim(p_invite ->> 'deekshaGuru'), '') end,
            case when pres then 'approved' else 'pending' end, me, case when pres then me end, case when pres then now() end);
  if not pres then
    perform _notify(president_id, 'assignment', format('%s invited %s. Please review it under Devotee management.', _name(me), btrim(p_invite ->> 'name')), 'people')
      from temples where id = t and president_id is not null;
  end if;
  perform _audit('invite.create', coalesce(p_invite ->> 'email', p_invite ->> 'mobile'), format('Invite for %s', p_invite ->> 'name'), t);
  return null;
exception
  when unique_violation then raise exception 'There is already an open invitation for that email.';
  when check_violation then raise exception 'Please give an email or mobile number, and for an initiated devotee both the initiated name and Guru Maharaj.';
end $$;

create or replace function reassign_leader(p_devotee uuid, p_leader uuid) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := _temple_of(p_devotee); lt uuid := _temple_of(p_leader); cur uuid;
begin
  if not _is_temple_admin(t) then
    return _deny('hierarchy.reassign', p_devotee::text, 'Only the temple president or a platform administrator can do this.', t);
  end if;
  if _shielded(p_devotee, t, false) then
    return _deny('hierarchy.reassign', p_devotee::text, 'A temple coordinator cannot move the temple president.', t);
  end if;
  if p_leader = p_devotee or reports_to(p_leader, p_devotee) then
    raise exception 'Circular reporting: % already reports (directly or indirectly) to %.', _name(p_leader), _name(p_devotee);
  end if;
  if lt is distinct from t then raise exception 'Cross-temple reporting is not allowed without explicit authorization.'; end if;
  cur := _leader_of(p_devotee);
  if cur is not distinct from p_leader then return null; end if;
  update devotee_hierarchy set valid_to = now() where devotee_id = p_devotee and valid_to is null;
  insert into devotee_hierarchy(devotee_id, leader_id, temple_id, created_by) values (p_devotee, p_leader, t, auth.uid());
  perform _regroup(t);
  if not exists (select 1 from user_roles where user_id = p_leader and role in ('leader', 'senior_leader', 'temple_president')) then
    insert into user_roles(user_id, role, temple_id, granted_by) values (p_leader, 'leader', t, auth.uid());
  end if;
  perform _notify(p_leader, 'assignment', format('%s now reports to you.', _name(p_devotee)), 'congregation');
  perform _audit('hierarchy.reassign', p_devotee::text, format('New leader: %s', _name(p_leader)), t);
  return null;
end $$;

create or replace function set_user_active(p_user uuid, p_active boolean) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := _temple_of(p_user);
begin
  if not _is_temple_admin(t) or p_user = auth.uid() then
    return _deny('user.activate', p_user::text, 'Only the temple president or a platform administrator can do this.', t);
  end if;
  if _shielded(p_user, t) then
    return _deny('user.activate', p_user::text, 'A temple coordinator cannot deactivate the temple president or another coordinator.', t);
  end if;
  update users set is_active = p_active where id = p_user;
  perform _audit(case when p_active then 'user.activate' else 'user.deactivate' end, p_user::text, _name(p_user), t);
  return null;
end $$;

-- ============================================================================
-- App API: temples and scoring rules
-- ============================================================================
create or replace function add_rule_version(p_rule jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := (p_rule ->> 'templeId')::uuid; rid uuid; eff date := (p_rule ->> 'effectiveFrom')::date;
begin
  if not _is_temple_head(t) then
    return _deny('scoring_rule.create', t::text, 'Only the temple president or a platform administrator can do this.', t);
  end if;
  select id into rid from sadhana_scoring_rules where temple_id = t;
  if rid is null then insert into sadhana_scoring_rules(temple_id, created_by) values (t, auth.uid()) returning id into rid; end if;
  if exists (select 1 from scoring_rule_versions where rule_id = rid and effective_from = eff) then
    raise exception 'A rule version already starts on %. Choose another date.', eff;
  end if;
  insert into scoring_rule_versions(rule_id, effective_from, mangala_points, sb_points, pts_before_10, pts_10_to_18, pts_18_to_21, pts_after_21,
      score_after_21, chant_max, read_max, chant_target_rounds, read_target_minutes, bonus_per_extra_round, bonus_max, created_by)
    values (rid, eff, (p_rule ->> 'mangala')::numeric, (p_rule ->> 'sb')::numeric, (p_rule ->> 'w1')::numeric, (p_rule ->> 'w2')::numeric,
      (p_rule ->> 'w3')::numeric, (p_rule ->> 'w4')::numeric, (p_rule ->> 'scoreAfter9')::boolean, (p_rule ->> 'chantMax')::numeric,
      (p_rule ->> 'readMax')::numeric, (p_rule ->> 'chantTarget')::int, (p_rule ->> 'readTarget')::int, (p_rule ->> 'bonusPerRound')::numeric,
      (p_rule ->> 'bonusMax')::numeric, auth.uid());
  perform _audit('scoring_rule.create', t::text, format('Effective %s', eff), t);
  return null;
exception
  when check_violation then raise exception 'Activity maximums must add up to 100.';
end $$;

create or replace function update_temple(p_id uuid, p_patch jsonb) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not _is_temple_head(p_id) then
    return _deny('temple.update', p_id::text, 'Only the temple president or a platform administrator can do this.', p_id);
  end if;
  if p_patch ? 'active' and not has_role('platform_admin') then raise exception 'Only a platform administrator can activate or deactivate a temple.'; end if;
  update temples set
    name            = coalesce(nullif(btrim(p_patch ->> 'name'), ''), name),
    city            = case when p_patch ? 'city' then p_patch ->> 'city' else city end,
    backfill_days   = coalesce((p_patch ->> 'backfillDays')::smallint, backfill_days),
    green_threshold = coalesce((p_patch ->> 'green')::numeric, green_threshold),
    amber_threshold = coalesce((p_patch ->> 'amber')::numeric, amber_threshold),
    reminder_time   = coalesce(nullif(p_patch ->> 'reminder', '')::time, reminder_time),
    is_active       = coalesce((p_patch ->> 'active')::boolean, is_active)
  where id = p_id;
  perform _audit('temple.update', p_id::text, (select string_agg(k, ', ') from jsonb_object_keys(p_patch) k), p_id);
  return null;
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
  if t is null or not can_manage_temple(t) then
    return to_jsonb(_deny('sadhana.import', p_target::text, 'Only the temple president or a temple coordinator can import past Sadhana for this devotee.', t));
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

-- A temple president (for their temple) or a platform administrator sets someone's PIN. The
-- person is asked to choose their own PIN the next time they sign in.
create or replace function set_member_pin(p_user uuid, p_pin text) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := _temple_of(p_user); problem text := _pin_problem(p_pin);
begin
  if p_user = auth.uid() then return set_my_pin(p_pin); end if;
  if not _is_temple_admin(t) or exists (select 1 from user_roles where user_id = p_user and role = 'platform_admin') then
    return _deny('pin.reset', p_user::text, 'Only the temple president or a platform administrator can do this.', t);
  end if;
  if _shielded(p_user, t) then
    return _deny('pin.reset', p_user::text, 'A temple coordinator cannot set the PIN of the temple president or another coordinator.', t);
  end if;
  if problem is not null then return problem; end if;
  if (select norm_mobile(mobile) from users where id = p_user) is null then
    return 'This member has no valid mobile number on file, so they cannot sign in with a PIN.';
  end if;
  perform _set_pin(p_user, p_pin, true);
  perform _audit('pin.reset', p_user::text, format('Set a new sign-in PIN for %s', _name(p_user)), t);
  return null;
end $$;

-- ============================================================================
-- App API: temple announcements
-- ============================================================================
-- Post a new announcement (p_id null) or edit one (p_id given). The checks here match the
-- row-level security policies, which also guard the table itself.
create or replace function save_announcement(p_id uuid, p_title text, p_body text, p_important boolean) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); t uuid := my_temple(); new_id uuid; n int;
begin
  if length(btrim(coalesce(p_title, ''))) = 0 then raise exception 'Please give the announcement a title.'; end if;
  if length(btrim(coalesce(p_body, ''))) = 0 then raise exception 'Please write the announcement.'; end if;
  if p_id is null then
    if not coalesce(can_announce(t), false) then
      return _deny('announcement.post', coalesce(t::text, ''), 'Only the temple president, coordinators, senior leaders and leaders can post announcements.');
    end if;
    insert into announcements(temple_id, author_id, title, body, important)
      values (t, me, btrim(p_title), btrim(p_body), coalesce(p_important, false)) returning id into new_id;
    perform _announce_notify(new_id);
    perform _audit('announcement.post', new_id::text, btrim(p_title), t);
  else
    update announcements a set title = btrim(p_title), body = btrim(p_body), important = coalesce(p_important, false)
     where a.id = p_id and a.temple_id = t and ((a.author_id = me and can_announce(t)) or can_manage_temple(t));
    get diagnostics n = row_count;
    if n = 0 then return _deny('announcement.edit', p_id::text, 'You can only edit your own announcements.'); end if;
    perform _audit('announcement.edit', p_id::text, btrim(p_title), t);
  end if;
  return null;
end $$;

create or replace function delete_announcement(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); t uuid := my_temple(); n int;
begin
  delete from announcements a
   where a.id = p_id and a.temple_id = t and ((a.author_id = me and can_announce(t)) or can_manage_temple(t));
  get diagnostics n = row_count;
  if n = 0 then return _deny('announcement.delete', p_id::text, 'You can only remove your own announcements.'); end if;
  perform _audit('announcement.delete', p_id::text, 'Removed');
  return null;
end $$;

-- Approval (and whether an account is active) changes only through the app's functions
-- (review_signup, set_user_active), never by someone editing their own row directly.
create or replace function guard_account_status() returns trigger language plpgsql as $$
begin
  if current_user in ('authenticated', 'anon') then
    if TG_TABLE_NAME = 'users' then
      if (new.approval, new.approval_note, new.reviewed_by, new.reviewed_at, new.is_active)
         is distinct from (old.approval, old.approval_note, old.reviewed_by, old.reviewed_at, old.is_active) then
        raise exception 'Account status can only be changed by the temple president.';
      end if;
    elsif (new.requested_temple_id, new.temple_id) is distinct from (old.requested_temple_id, old.temple_id) then
      raise exception 'Temple membership can only be changed by the temple president.';
    elsif (new.group_id, new.group_pinned) is distinct from (old.group_id, old.group_pinned) and not can_manage_temple(old.temple_id) then
      raise exception 'Congregation groups can only be changed by the temple president.';
    end if;
  end if;
  return new;
end $$;

-- ============================================================================
-- Temple coordinators (7 Dec 2026)
-- ============================================================================
-- The temple president appoints (p_on true) or removes (p_on false) a temple coordinator: any
-- active member of the temple. Coordinators share the president's admin work (see
-- _is_temple_admin and can_manage_temple); every action they take is marked in the audit log.
-- Only the president (or a platform administrator) can do this. Returns null, or why not.
create or replace function set_coordinator(p_user uuid, p_on boolean) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := _temple_of(p_user); tname text; n int;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if t is null or not _is_temple_head(t) then
    return _deny('coordinator.set', p_user::text, 'Only the temple president can appoint or remove temple coordinators.', t);
  end if;
  select name into tname from temples where id = t;
  if p_on then
    if exists (select 1 from temples where id = t and president_id = p_user) then
      return 'The temple president already has every coordinator power.';
    end if;
    if not exists (select 1 from users where id = p_user and is_active and approval = 'approved') then
      return 'Only an active, approved member of this temple can be a temple coordinator.';
    end if;
    insert into temple_coordinators(temple_id, user_id, granted_by) values (t, p_user, auth.uid()) on conflict do nothing;
    get diagnostics n = row_count;
    if n = 0 then return null; end if;
    perform _notify(p_user, 'assignment', format('%s made you a temple coordinator of %s. You can now help with approvals, devotee management, groups, announcements and reports.', coalesce(_name(auth.uid()), 'The temple president'), tname), 'president');
    perform _audit('coordinator.appoint', p_user::text, format('Made %s a temple coordinator', _name(p_user)), t);
  else
    delete from temple_coordinators where temple_id = t and user_id = p_user;
    get diagnostics n = row_count;
    if n = 0 then return null; end if;
    perform _notify(p_user, 'assignment', format('You are no longer a temple coordinator of %s.', tname), 'home');
    perform _audit('coordinator.remove', p_user::text, format('%s is no longer a temple coordinator', _name(p_user)), t);
  end if;
  return null;
end $$;

revoke execute on function is_coordinator(uuid), can_manage_temple(uuid), _is_temple_head(uuid), _shielded(uuid, uuid, boolean), set_coordinator(uuid, boolean) from public, anon;
revoke execute on function _is_temple_head(uuid), _shielded(uuid, uuid, boolean) from authenticated;
grant execute on function set_coordinator(uuid, boolean), is_coordinator(uuid), can_manage_temple(uuid) to authenticated;

commit;

-- Ask the Supabase API to pick up the new functions straight away.
notify pgrst, 'reload schema';
