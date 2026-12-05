-- SadhanaSetu update: devotees sign themselves up, and the temple president approves them.
--
-- HOW TO APPLY: Supabase > SQL Editor > New query, paste this whole file and press Run.
-- Safe to run more than once. New installs get the same thing from supabase/schema.sql.
-- Needs the earlier updates (PIN sign-in, 2026-12-04, and announcements, 2026-12-05) to have been run first.

begin;

do $$ begin
  if to_regclass('public.login_pins') is null or to_regclass('public.announcements') is null then
    raise exception 'Please run supabase/updates/2026-12-04-bulk-onboarding-pin-login.sql and 2026-12-05-announcements.sql first, then this file again.';
  end if;
end $$;

-- ============================================================================
-- Self sign-up: a devotee asks to join a temple; the temple president approves
-- ============================================================================
-- A sign-up creates a real account straight away (so the person can sign in with their mobile
-- and PIN) but it is "pending": no temple, no role, no reporting leader. Every temple-scoped rule
-- (my_temple(), has_role(), can_view_devotee()) therefore gives a pending person nothing but their
-- own profile. When the president approves, they choose the reporting leader and the person joins
-- the temple. When live sign-in moves to SMS codes, only how the account is signed in to changes.

alter table users add column if not exists approval text not null default 'approved';
alter table users add column if not exists approval_note text;
alter table users add column if not exists reviewed_by uuid references users(id);
alter table users add column if not exists reviewed_at timestamptz;
do $$ begin
  alter table users add constraint users_approval_ck check (approval in ('pending', 'approved', 'rejected'));
exception when duplicate_object then null; end $$;

-- The temple a pending person asked to join (temple_id stays empty until approval).
alter table devotee_profiles add column if not exists requested_temple_id uuid references temples(id);
-- Profile details the person fills in themselves.
alter table devotee_profiles add column if not exists gender text;
alter table devotee_profiles add column if not exists birth_date date;
alter table devotee_profiles add column if not exists locality text;
alter table devotee_profiles add column if not exists occupation text;
-- False until a self-registered person says whether they are initiated (everyone added by the
-- temple was asked already).
alter table devotee_profiles add column if not exists initiation_answered boolean not null default true;
do $$ begin
  alter table devotee_profiles add constraint devotee_profiles_gender_ck check (gender is null or gender in ('male', 'female'));
exception when duplicate_object then null; end $$;
create index if not exists devotee_profiles_requested on devotee_profiles (requested_temple_id) where requested_temple_id is not null;

-- The temple the signed-in person asked to join, if they are waiting for approval.
create or replace function _my_requested_temple() returns uuid
language sql stable security definer set search_path = public as $$
  select requested_temple_id from devotee_profiles where user_id = auth.uid();
$$;
-- A person waiting for approval may read their requested temple's row (to show its name).
drop policy if exists temples_read_requested on temples;
create policy temples_read_requested on temples for select using (id = _my_requested_temple());

-- Sign-up requests waiting for the signed-in temple president (or any, for an administrator).
create or replace function _signup_requests() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', p.full_name, 'mobile', coalesce(u.mobile, ''), 'templeId', p.requested_temple_id,
           'at', _ts(u.created_at)) order by u.created_at), '[]'::jsonb)
  from users u join devotee_profiles p on p.user_id = u.id
  where u.approval = 'pending' and p.requested_temple_id is not null and _is_temple_admin(p.requested_temple_id);
$$;


-- The app's snapshot now also carries profile details, approval status and waiting sign-ups.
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
        'approval', u.approval, 'requestedTempleId', p.requested_temple_id, 'initiationAnswered', coalesce(p.initiation_answered, true),
        'gender', p.gender, 'birthDate', p.birth_date, 'locality', p.locality, 'occupation', p.occupation,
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
        'at', _ts(g.created_at), 'until', _ts(g.expires_at), 'approvedBy', g.approved_by)) from support_access_grants g), '[]'::jsonb),
    'signups', _signup_requests()
  );
$$;

-- PIN sign-in now also refuses people whose sign-up was turned down.
-- Step 1 of a PIN sign-in, callable before signing in. Checks the mobile number and PIN; after
-- 5 wrong PINs the number is locked for 15 minutes. On success it gives the account a random
-- one-time password, which the app uses at once to sign in with Supabase Auth, then calls
-- finish_pin_login() to put the account's own password back.
create or replace function pin_login(p_mobile text, p_pin text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m text := norm_mobile(p_mobile); u users; lp login_pins; au record; tok text;
  wrong constant text := 'That mobile number and PIN don''t match. Please check and try again.';
begin
  if m is null then return jsonb_build_object('ok', false, 'message', 'Please enter a valid 10-digit mobile number.'); end if;
  select * into u from users where norm_mobile(mobile) = m order by created_at limit 1;
  if not found then return jsonb_build_object('ok', false, 'message', wrong); end if;
  select * into lp from login_pins where user_id = u.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'No PIN has been set for this mobile number yet. Please ask your temple president for one.');
  end if;
  if lp.locked_until > now() then
    return jsonb_build_object('ok', false, 'message', format('Too many wrong PINs. Please try again after %s.', to_char(lp.locked_until at time zone 'Asia/Kolkata', 'HH12:MI AM')));
  end if;
  if lp.pin_hash <> extensions.crypt(coalesce(p_pin, ''), lp.pin_hash) then
    update login_pins set failed_count = case when failed_count >= 4 then 0 else failed_count + 1 end,
                          locked_until = case when failed_count >= 4 then now() + interval '15 minutes' end
     where user_id = u.id;
    insert into audit_logs(actor_id, temple_id, action, target, outcome, detail)
      values (null, _temple_of(u.id), 'auth.pin_login', u.id::text, 'denied', to_jsonb('Wrong PIN'::text));
    return jsonb_build_object('ok', false, 'message', wrong);
  end if;
  if not u.is_active then return jsonb_build_object('ok', false, 'message', 'This account is inactive. Please contact your temple office.'); end if;
  if u.approval = 'rejected' then
    return jsonb_build_object('ok', false, 'message', 'Your request to join was not approved. Please contact your temple office, or sign up again.');
  end if;

  select email, encrypted_password into au from auth.users where id = u.id;
  if au.email is null then return jsonb_build_object('ok', false, 'message', 'This account cannot use PIN sign-in yet. Please sign in with your email.'); end if;
  tok := encode(extensions.gen_random_bytes(24), 'hex');
  update login_pins set failed_count = 0, locked_until = null,
    stash_hash = case when stash_pending then stash_hash else au.encrypted_password end, stash_pending = true
   where user_id = u.id;
  update auth.users set encrypted_password = extensions.crypt(tok, extensions.gen_salt('bf', 6)), updated_at = now() where id = u.id;
  return jsonb_build_object('ok', true, 'email', au.email, 'password', tok, 'mustChange', lp.must_change);
end $$;

-- Temples a new devotee can choose from, before signing in: names only.
create or replace function signup_temples() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'city', coalesce(city, '')) order by name), '[]'::jsonb)
  from temples where is_active;
$$;

-- Step 1 of joining, callable before signing in: create a pending account for this mobile number
-- with the chosen PIN. The app then signs in with pin_login(). Returns {ok, message}.
create or replace function self_signup(p_name text, p_mobile text, p_pin text, p_temple uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  nm text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  m text := norm_mobile(p_mobile); problem text := _pin_problem(p_pin);
  tp temples; u users; v_uid uuid; em text; existing uuid;
begin
  if length(nm) < 2 or length(nm) > 120 then return jsonb_build_object('ok', false, 'message', 'Please enter your full name.'); end if;
  if m is null then return jsonb_build_object('ok', false, 'message', 'Please enter a valid 10-digit mobile number.'); end if;
  if problem is not null then return jsonb_build_object('ok', false, 'message', problem); end if;
  select * into tp from temples where id = p_temple and is_active;
  if not found then return jsonb_build_object('ok', false, 'message', 'Please choose your temple from the list.'); end if;
  -- Guard against floods of fake sign-ups from the public page.
  if (select count(*) from users where approval = 'pending' and created_at > now() - interval '1 hour') >= 60
     or (select count(*) from devotee_profiles where requested_temple_id = tp.id) >= 300 then
    return jsonb_build_object('ok', false, 'message', 'Too many sign-up requests are waiting right now. Please try again later or contact your temple office.');
  end if;

  select * into u from users where norm_mobile(mobile) = m order by created_at limit 1 for update;
  if found and u.approval <> 'rejected' then
    return jsonb_build_object('ok', false, 'message', case when u.approval = 'pending'
      then 'You have already asked to join. Please sign in with your mobile number and PIN to see your request.'
      else 'This mobile number is already registered. Please sign in with your mobile number and PIN.' end);
  end if;

  if found then
    -- Turned down before: ask again, as a fresh request.
    v_uid := u.id;
    update users set approval = 'pending', approval_note = null, reviewed_by = null, reviewed_at = null, is_active = true where id = v_uid;
    update devotee_profiles set full_name = nm, requested_temple_id = tp.id where user_id = v_uid;
  else
    em := m || '@mobile.sadhanasetu.app';
    select id into existing from auth.users where lower(email) = em;
    if existing is not null and exists (select 1 from users where id = existing) then
      return jsonb_build_object('ok', false, 'message', 'This mobile number is already registered. Please sign in with your mobile number and PIN.');
    end if;
    v_uid := coalesce(existing, gen_random_uuid());
    if existing is null then
      insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                             confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', em, '', now(),
                '{"provider":"email","providers":["email"]}', '{}', '', '', '', '', now(), now());
      insert into auth.identities(id, user_id, provider_id, provider, identity_data, created_at, updated_at)
        values (gen_random_uuid(), v_uid, v_uid::text, 'email', jsonb_build_object('sub', v_uid::text, 'email', em, 'email_verified', true, 'phone_verified', false), now(), now());
    end if;
    insert into users(id, mobile, approval) values (v_uid, m, 'pending');
    insert into devotee_profiles(user_id, devotee_code, full_name, temple_id, requested_temple_id, initiation_answered)
      values (v_uid, 'SS-' || nextval('devotee_code_seq'), nm, null, tp.id, false);
  end if;
  -- The person chose this PIN themselves, so they are not asked to change it.
  insert into login_pins(user_id, pin_hash, must_change, set_by, updated_at)
  values (v_uid, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)), false, v_uid, now())
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, must_change = false, failed_count = 0, locked_until = null, set_by = excluded.set_by, updated_at = now();

  insert into audit_logs(actor_id, temple_id, action, target, detail) values (v_uid, tp.id, 'signup.request', v_uid::text, to_jsonb(format('%s asked to join', nm)));
  if tp.president_id is not null then
    perform _notify(tp.president_id, 'assignment', format('%s asked to join %s. Please review the request under Devotee management.', nm, tp.name), 'people');
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- The temple president (or a platform administrator) approves a request and chooses the reporting
-- leader, or turns it down. Returns null when done, or a message when refused.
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
         group_id = (select group_id from devotee_profiles where user_id = p_leader),
         joined_on = (now() at time zone 'Asia/Kolkata')::date, tracking_start = (now() at time zone 'Asia/Kolkata')::date
   where user_id = p_user;
  insert into user_roles(user_id, role, temple_id, granted_by) values (p_user, 'devotee', t, auth.uid()) on conflict do nothing;
  insert into devotee_hierarchy(devotee_id, leader_id, temple_id, created_by) values (p_user, p_leader, t, auth.uid());
  insert into sadhana_targets(devotee_id, created_by) values (p_user, auth.uid()) on conflict do nothing;
  if not exists (select 1 from user_roles where user_id = p_leader and role in ('leader', 'senior_leader', 'temple_president')) then
    insert into user_roles(user_id, role, temple_id, granted_by) values (p_leader, 'leader', t, auth.uid());
  end if;
  perform _notify(p_user, 'assignment', format('Welcome to %s! Your request was approved. Your congregation leader is %s.', tname, _name(p_leader)), 'home');
  if p_leader <> auth.uid() then perform _notify(p_leader, 'assignment', format('%s joined and reports to you.', p.full_name), 'congregation'); end if;
  perform _audit('signup.approve', p_user::text, format('Approved %s; reports to %s', p.full_name, _name(p_leader)), t);
  return null;
end $$;

-- The signed-in person updates their own details (also while waiting for approval).
-- p: {name, isInitiated, initiatedName, deekshaGuru, gender, birthDate, locality, occupation}
create or replace function update_my_profile(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); nm text := btrim(coalesce(p ->> 'name', '')); init boolean := coalesce((p ->> 'isInitiated')::boolean, false);
        iname text := nullif(btrim(coalesce(p ->> 'initiatedName', '')), ''); guru text := nullif(btrim(coalesce(p ->> 'deekshaGuru', '')), '');
        g text := nullif(lower(btrim(coalesce(p ->> 'gender', ''))), ''); bd date;
begin
  if me is null or not exists (select 1 from devotee_profiles where user_id = me) then raise exception 'Not signed in'; end if;
  if length(nm) < 2 or length(nm) > 120 then return 'Please enter your original (legal) name.'; end if;
  if init and (iname is null or guru is null) then return 'As an initiated devotee, please give both your initiated name and your Guru Maharaj (Deeksha Guru).'; end if;
  if g is not null and g not in ('male', 'female') then return 'Please choose Male or Female.'; end if;
  begin bd := nullif(p ->> 'birthDate', '')::date; exception when others then return 'Please enter a valid date of birth.'; end;
  if bd is not null and (bd > current_date - interval '5 years' or bd < date '1900-01-01') then return 'Please enter a valid date of birth.'; end if;
  update devotee_profiles set full_name = nm, is_initiated = init,
         initiated_name = case when init then left(iname, 120) end, deeksha_guru = case when init then left(guru, 120) end,
         initiation_answered = case when p ? 'isInitiated' then true else initiation_answered end,
         gender = g, birth_date = bd,
         locality = left(nullif(btrim(coalesce(p ->> 'locality', '')), ''), 120), occupation = left(nullif(btrim(coalesce(p ->> 'occupation', '')), ''), 120),
         updated_at = now(), updated_by = me
   where user_id = me;
  perform _audit('profile.update', me::text, 'Updated own profile details', coalesce(_temple_of(me), _my_requested_temple()));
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
    end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_guard_users_status on users;
create trigger trg_guard_users_status before update on users for each row execute function guard_account_status();
drop trigger if exists trg_guard_profile_temple on devotee_profiles;
create trigger trg_guard_profile_temple before update on devotee_profiles for each row execute function guard_account_status();

revoke execute on function _my_requested_temple(), signup_temples(), self_signup(text, text, text, uuid), _signup_requests(),
  review_signup(uuid, boolean, uuid, text), update_my_profile(jsonb) from public;
-- Choosing a temple and signing up happen before signing in, so the public (anon) key may call them.
grant execute on function signup_temples(), self_signup(text, text, text, uuid) to anon, authenticated;
grant execute on function _my_requested_temple(), _signup_requests(), review_signup(uuid, boolean, uuid, text), update_my_profile(jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';
