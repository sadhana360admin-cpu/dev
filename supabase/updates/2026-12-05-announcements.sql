-- SadhanaSetu database update, 5 Dec 2026: temple announcements.
-- The temple president, senior leaders and leaders can post important updates or guidance that
-- every member of their temple sees. Everyone else can only read them.
-- For a database set up before this date. Paste the whole file into the Supabase SQL Editor and click Run.
-- Safe to run more than once.
begin;

-- Announcements: important updates or guidance a temple's leaders share with every member.
create table if not exists announcements (
  id          uuid primary key default gen_random_uuid(),
  temple_id   uuid not null references temples(id) on delete cascade,
  author_id   uuid not null references users(id),
  title       text not null check (length(btrim(title)) between 1 and 140),
  body        text not null check (length(btrim(body)) between 1 and 4000),
  important   boolean not null default false,   -- shown first and on everyone's home page
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references users(id)
);
create index if not exists announcements_temple_created_idx on announcements (temple_id, created_at desc);
drop trigger if exists trg_announcements_updated on announcements;
create trigger trg_announcements_updated before update on announcements for each row execute function set_updated();

alter table announcements enable row level security;

-- Announcements: every member of the temple reads them. Only the temple's president, senior
-- leaders and leaders may post; the author or the president may edit or remove one.
create or replace function can_announce(p_temple uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_temple is not null and (has_role('temple_president', p_temple) or has_role('senior_leader', p_temple) or has_role('leader', p_temple));
$$;
drop policy if exists announcements_read on announcements;
drop policy if exists announcements_post on announcements;
drop policy if exists announcements_edit on announcements;
drop policy if exists announcements_remove on announcements;
create policy announcements_read   on announcements for select using (temple_id = my_temple() and exists (select 1 from users where id = auth.uid() and is_active));
create policy announcements_post   on announcements for insert with check (author_id = auth.uid() and temple_id = my_temple() and can_announce(temple_id));
create policy announcements_edit   on announcements for update
  using ((author_id = auth.uid() and can_announce(temple_id)) or has_role('temple_president', temple_id))
  with check (temple_id = my_temple() and ((author_id = auth.uid() and can_announce(temple_id)) or has_role('temple_president', temple_id)));
create policy announcements_remove on announcements for delete
  using ((author_id = auth.uid() and can_announce(temple_id)) or has_role('temple_president', temple_id));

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
      return _deny('announcement.post', coalesce(t::text, ''), 'Only the temple president, senior leaders and leaders can post announcements.');
    end if;
    insert into announcements(temple_id, author_id, title, body, important)
      values (t, me, btrim(p_title), btrim(p_body), coalesce(p_important, false)) returning id into new_id;
    perform _announce_notify(new_id);
    perform _audit('announcement.post', new_id::text, btrim(p_title), t);
  else
    update announcements a set title = btrim(p_title), body = btrim(p_body), important = coalesce(p_important, false)
     where a.id = p_id and a.temple_id = t and ((a.author_id = me and can_announce(t)) or has_role('temple_president', t));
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
   where a.id = p_id and a.temple_id = t and ((a.author_id = me and can_announce(t)) or has_role('temple_president', t));
  get diagnostics n = row_count;
  if n = 0 then return _deny('announcement.delete', p_id::text, 'You can only remove your own announcements.'); end if;
  perform _audit('announcement.delete', p_id::text, 'Removed');
  return null;
end $$;

-- Tell every active member of the temple (except the author) about a new announcement.
create or replace function _announce_notify(p_id uuid) returns void
language sql security definer set search_path = public as $$
  insert into notifications(user_id, kind, body, link)
  select p.user_id, 'announcement',
         format('%s%s: %s', case when a.important then 'Important announcement from ' else 'New announcement from ' end, _name(a.author_id), a.title),
         'announcements'
    from announcements a
    join devotee_profiles p on p.temple_id = a.temple_id
    join users u on u.id = p.user_id and u.is_active
   where a.id = p_id and p.user_id <> a.author_id;
$$;

-- The app's data now includes the temple's announcements.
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
        'groupId', p.group_id, 'joined', p.joined_on, 'startDate', p.tracking_start,
        'targets', jsonb_build_object('rounds', coalesce(tg.rounds, 16), 'readMin', coalesce(tg.read_minutes, 120)),
        'active', u.is_active, 'archetype', 'live', 'hue', abs(hashtext(u.id::text)) % 360,
        'prefs', jsonb_build_object('reminder', coalesce(_hm(p.reminder_time), '20:30'), 'weekly', coalesce(p.weekly_summary, true),
                                    'monthly', coalesce(p.monthly_summary, true), 'lang', coalesce(p.preferred_lang, 'en'))))
      from users u
      left join devotee_profiles p on p.user_id = u.id
      left join devotee_hierarchy h on h.devotee_id = u.id and h.valid_to is null
      left join lateral (select rounds, read_minutes from sadhana_targets x where x.devotee_id = u.id order by valid_from desc limit 1) tg on true), '[]'::jsonb),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'templeId', g.temple_id, 'name', g.name, 'leaderId', g.leader_id)) from congregation_groups g), '[]'::jsonb),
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
        'at', _ts(g.created_at), 'until', _ts(g.expires_at), 'approvedBy', g.approved_by)) from support_access_grants g), '[]'::jsonb)
  );
$$;

revoke execute on function _announce_notify(uuid) from public, anon, authenticated;
revoke execute on function can_announce(uuid), save_announcement(uuid, text, text, boolean), delete_announcement(uuid) from public, anon;
revoke all on announcements from anon;
grant select, insert, update, delete on announcements to authenticated;
grant execute on function can_announce(uuid), save_announcement(uuid, text, text, boolean), delete_announcement(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';
