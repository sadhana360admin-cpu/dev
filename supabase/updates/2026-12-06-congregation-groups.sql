-- SadhanaSetu database update, 6 Dec 2026: congregation groups.
-- The temple president can create groups, name them and choose each group's leader. Everyone in
-- that leader's reporting line joins the group automatically; the president can also place one
-- person in a group by hand. Only the temple president (or a platform administrator) can change groups.
-- For a database set up before this date. Paste the whole file into the Supabase SQL Editor and click Run.
-- Safe to run more than once.
begin;

alter table devotee_profiles add column if not exists group_pinned boolean not null default false;
-- A leader leads at most one group, so everyone in their reporting line has one clear group.
create unique index if not exists congregation_groups_one_per_leader on congregation_groups (leader_id) where leader_id is not null;

-- ============================================================================
-- Congregation groups: the temple president names groups and picks each group's leader
-- ============================================================================
-- Everyone in a group leader's reporting line belongs to that group automatically, unless a
-- leader further down leads a group of their own (their line then belongs to that group).
-- The president can also place one person in a group by hand ("pinned"); automatic changes
-- leave that person where they were put until the president sets them back to automatic.

-- The group a person belongs to automatically: the nearest group leader at or above them.
create or replace function _group_for(p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  with recursive up(uid, depth) as (
    select p_user, 0
    union all
    select h.leader_id, up.depth + 1 from up join devotee_hierarchy h on h.devotee_id = up.uid and h.valid_to is null
     where h.leader_id is not null and up.depth < 100
  )
  select g.id from up join congregation_groups g on g.leader_id = up.uid
   where g.temple_id = _temple_of(p_user) order by up.depth limit 1;
$$;

-- Bring every automatically placed member of a temple into their group.
create or replace function _regroup(p_temple uuid) returns void
language sql security definer set search_path = public as $$
  update devotee_profiles p set group_id = x.g
    from (select user_id, _group_for(user_id) as g from devotee_profiles where temple_id = p_temple and not group_pinned) x
   where p.user_id = x.user_id and p.group_id is distinct from x.g;
$$;

-- Create a group (p_id null) or rename it / change its leader. Returns null, or why it was refused.
create or replace function save_group(p_id uuid, p_temple uuid, p_name text, p_leader uuid) returns text
language plpgsql security definer set search_path = public as $$
declare g congregation_groups; t uuid; nm text := btrim(coalesce(p_name, '')); other text;
begin
  if p_id is not null then
    select * into g from congregation_groups where id = p_id;
    if not found then return 'This group no longer exists.'; end if;
    t := g.temple_id;
  else
    t := p_temple;
  end if;
  if t is null or not _is_temple_admin(t) then
    return _deny('group.save', coalesce(p_id::text, nm), 'Only the temple president or a platform administrator can do this.', t);
  end if;
  if nm = '' then return 'Please give the group a name.'; end if;
  if length(nm) > 60 then return 'Please keep the group name to 60 characters or fewer.'; end if;
  if exists (select 1 from congregation_groups where temple_id = t and lower(name) = lower(nm) and id is distinct from p_id) then
    return format('There is already a group called "%s".', nm);
  end if;
  if p_leader is null then return 'Please choose the group''s leader.'; end if;
  if _temple_of(p_leader) is distinct from t or not exists (select 1 from users where id = p_leader and is_active and approval = 'approved') then
    return 'The group leader must be an active member of this temple.';
  end if;
  select name into other from congregation_groups where leader_id = p_leader and id is distinct from p_id;
  if other is not null then return format('%s already leads %s. A leader can lead only one group.', _name(p_leader), other); end if;

  if p_id is null then
    insert into congregation_groups(temple_id, name, leader_id, created_by, updated_by) values (t, nm, p_leader, auth.uid(), auth.uid()) returning * into g;
    perform _audit('group.create', g.id::text, format('Created group %s, led by %s', nm, _name(p_leader)), t);
  else
    update congregation_groups set name = nm, leader_id = p_leader, updated_by = auth.uid(), updated_at = now() where id = p_id;
    perform _audit('group.update', p_id::text, format('Group %s, led by %s', nm, _name(p_leader)), t);
  end if;
  perform _regroup(t);
  if g.leader_id is distinct from p_leader or p_id is null then
    if p_leader is distinct from auth.uid() then
      perform _notify(p_leader, 'assignment', format('You are now the leader of the group %s.', nm), 'congregation');
    end if;
  end if;
  return null;
end $$;

-- Remove a group. Its members are placed again automatically (often in no group).
create or replace function delete_group(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare g congregation_groups;
begin
  select * into g from congregation_groups where id = p_id;
  if not found then return null; end if;
  if not _is_temple_admin(g.temple_id) then
    return _deny('group.delete', p_id::text, 'Only the temple president or a platform administrator can do this.', g.temple_id);
  end if;
  update devotee_profiles set group_id = null, group_pinned = false where group_id = p_id;
  delete from congregation_groups where id = p_id;
  perform _regroup(g.temple_id);
  perform _audit('group.delete', p_id::text, format('Removed group %s', g.name), g.temple_id);
  return null;
end $$;

-- Place one person in a group by hand, or (p_group null) let them follow their leader's group again.
create or replace function set_member_group(p_user uuid, p_group uuid) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := _temple_of(p_user); gname text;
begin
  if t is null or not _is_temple_admin(t) then
    return _deny('group.member', p_user::text, 'Only the temple president or a platform administrator can do this.', t);
  end if;
  if p_group is null then
    update devotee_profiles set group_pinned = false, group_id = _group_for(p_user) where user_id = p_user;
    perform _audit('group.member', p_user::text, format('%s now follows their leader''s group', _name(p_user)), t);
    return null;
  end if;
  select name into gname from congregation_groups where id = p_group and temple_id = t;
  if gname is null then return 'Please choose a group from this temple.'; end if;
  update devotee_profiles set group_id = p_group, group_pinned = true where user_id = p_user;
  perform _audit('group.member', p_user::text, format('%s placed in %s', _name(p_user), gname), t);
  return null;
end $$;

revoke execute on function _group_for(uuid), _regroup(uuid) from public, anon, authenticated;
revoke execute on function save_group(uuid, uuid, text, uuid), delete_group(uuid), set_member_group(uuid, uuid) from public, anon;
grant execute on function save_group(uuid, uuid, text, uuid), delete_group(uuid), set_member_group(uuid, uuid) to authenticated;

-- A reporting change, or an approved sign-up, now places people in their leader's group.
create or replace function reassign_leader(p_devotee uuid, p_leader uuid) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid := _temple_of(p_devotee); lt uuid := _temple_of(p_leader); cur uuid;
begin
  if not _is_temple_admin(t) then
    return _deny('hierarchy.reassign', p_devotee::text, 'Only the temple president or a platform administrator can do this.', t);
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

create or replace function review_signup(p_user uuid, p_approve boolean, p_leader uuid default null, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare u users; p devotee_profiles; t uuid; tname text;
begin
  select * into u from users where id = p_user for update;
  select * into p from devotee_profiles where user_id = p_user;
  if not found or u.approval <> 'pending' or p.requested_temple_id is null then raise exception 'This request was already reviewed.'; end if;
  t := p.requested_temple_id;
  if not _is_temple_admin(t) then
    return _deny('signup.review', p_user::text, 'Only the temple president or a platform administrator can do this.', t);
  end if;
  select name into tname from temples where id = t;
  if not p_approve then
    update users set approval = 'rejected', approval_note = nullif(btrim(coalesce(p_note, '')), ''), reviewed_by = auth.uid(), reviewed_at = now() where id = p_user;
    perform _audit('signup.reject', p_user::text, format('Turned down %s', p.full_name), t);
    return null;
  end if;
  if p_leader is null then return 'Please choose who this devotee will report to.'; end if;
  if _temple_of(p_leader) is distinct from t or not exists (select 1 from users where id = p_leader and is_active and approval = 'approved') then
    return 'The reporting leader must be an active member of this temple.';
  end if;

  update users set approval = 'approved', approval_note = null, reviewed_by = auth.uid(), reviewed_at = now() where id = p_user;
  update devotee_profiles set temple_id = t, requested_temple_id = null,
         joined_on = (now() at time zone 'Asia/Kolkata')::date, tracking_start = (now() at time zone 'Asia/Kolkata')::date
   where user_id = p_user;
  insert into user_roles(user_id, role, temple_id, granted_by) values (p_user, 'devotee', t, auth.uid()) on conflict do nothing;
  insert into devotee_hierarchy(devotee_id, leader_id, temple_id, created_by) values (p_user, p_leader, t, auth.uid());
  perform _regroup(t);
  insert into sadhana_targets(devotee_id, created_by) values (p_user, auth.uid()) on conflict do nothing;
  if not exists (select 1 from user_roles where user_id = p_leader and role in ('leader', 'senior_leader', 'temple_president')) then
    insert into user_roles(user_id, role, temple_id, granted_by) values (p_leader, 'leader', t, auth.uid());
  end if;
  perform _notify(p_user, 'assignment', format('Welcome to %s! Your request was approved. Your congregation leader is %s.', tname, _name(p_leader)), 'home');
  if p_leader <> auth.uid() then perform _notify(p_leader, 'assignment', format('%s joined and reports to you.', p.full_name), 'congregation'); end if;
  perform _audit('signup.approve', p_user::text, format('Approved %s; reports to %s', p.full_name, _name(p_leader)), t);
  return null;
end $$;

-- Only the temple president may change someone's group, even writing to the table directly.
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
    elsif (new.group_id, new.group_pinned) is distinct from (old.group_id, old.group_pinned) and not has_role('temple_president', old.temple_id) then
      raise exception 'Congregation groups can only be changed by the temple president.';
    end if;
  end if;
  return new;
end $$;

-- The app's data now says who was placed in a group by hand.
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
        'target', coalesce(a.target, ''), 'outcome', a.outcome, 'detail', coalesce(a.detail #>> '{}', '')) order by a.at desc)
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
    'signups', _signup_requests()
  );
$$;

-- Anyone already under a group leader joins that group.
do $$ begin perform _regroup(id) from temples; end $$;

commit;

notify pgrst, 'reload schema';
