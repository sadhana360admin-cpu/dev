-- SadhanaSetu update: bulk onboarding from Excel, and sign-in with mobile number + PIN.
--
-- HOW TO APPLY: Supabase > SQL Editor > New query, paste this whole file and press Run.
-- Safe to run more than once. New installs get the same thing from supabase/schema.sql.

begin;

-- ============================================================================
-- Mobile numbers and sign-in PINs (testing phase; to be replaced by SMS codes)
-- ============================================================================

-- A 10-digit Indian mobile number (starting 6-9), from "+91 98480 12345", "098480 12345" and so on.
-- Returns null when the text is not such a number.
create or replace function norm_mobile(p text) returns text
language sql immutable set search_path = public as $$
  select case when d ~ '^[6-9][0-9]{9}$' then d end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as raw) x,
  lateral (select case when length(raw) = 12 and raw like '91%' then substr(raw, 3)
                       when length(raw) = 11 and raw like '0%' then substr(raw, 2)
                       else raw end as d) y;
$$;

-- One PIN per person, stored only as a bcrypt hash. Nobody can read this table through the
-- API (row-level security with no policies); only the functions below use it.
create table if not exists login_pins (
  user_id        uuid primary key references users(id) on delete cascade,
  pin_hash       text not null,
  must_change    boolean not null default true,     -- set by someone else, so the person picks their own
  failed_count   smallint not null default 0,
  locked_until   timestamptz,
  stash_hash     text,                              -- the account's own password, put back after a PIN sign-in
  stash_pending  boolean not null default false,
  set_by         uuid references users(id),
  updated_at     timestamptz not null default now()
);
alter table login_pins enable row level security;

-- A PIN is exactly 6 digits and not an obvious one.
create or replace function _pin_problem(p_pin text) returns text
language sql immutable as $$
  select case
    when p_pin is null or p_pin !~ '^[0-9]{6}$' then 'The PIN must be exactly 6 digits.'
    when p_pin ~ '^(.)\1{5}$' or p_pin in ('123456', '234567', '345678', '456789', '987654', '876543', '765432', '654321', '012345', '543210')
      then 'That PIN is too easy to guess. Please choose another.'
  end;
$$;

create or replace function _set_pin(p_user uuid, p_pin text, p_must_change boolean) returns void
language sql security definer set search_path = public as $$
  insert into login_pins(user_id, pin_hash, must_change, set_by, updated_at)
  values (p_user, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)), p_must_change, auth.uid(), now())
  on conflict (user_id) do update set pin_hash = excluded.pin_hash, must_change = excluded.must_change,
    failed_count = 0, locked_until = null, set_by = excluded.set_by, updated_at = now();
$$;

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

  select email, encrypted_password into au from auth.users where id = u.id;
  if au.email is null then return jsonb_build_object('ok', false, 'message', 'This account cannot use PIN sign-in yet. Please sign in with your email.'); end if;
  tok := encode(extensions.gen_random_bytes(24), 'hex');
  update login_pins set failed_count = 0, locked_until = null,
    stash_hash = case when stash_pending then stash_hash else au.encrypted_password end, stash_pending = true
   where user_id = u.id;
  update auth.users set encrypted_password = extensions.crypt(tok, extensions.gen_salt('bf', 6)), updated_at = now() where id = u.id;
  return jsonb_build_object('ok', true, 'email', au.email, 'password', tok, 'mustChange', lp.must_change);
end $$;

-- Step 2, right after signing in: puts back the account's own password (or none), so the
-- one-time password stops working, and records that the person accepted the privacy notice.
create or replace function finish_pin_login() returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); lp login_pins;
begin
  select * into lp from login_pins where user_id = me for update;
  if found and lp.stash_pending then
    update auth.users set encrypted_password = coalesce(lp.stash_hash, ''), updated_at = now() where id = me;
    update login_pins set stash_hash = null, stash_pending = false where user_id = me;
  end if;
  update users set consent_at = coalesce(consent_at, now()) where id = me;
  insert into audit_logs(actor_id, temple_id, action, target, detail) values (me, _temple_of(me), 'auth.pin_login', me::text, to_jsonb('Signed in with mobile and PIN'::text));
end $$;

-- What the signed-in person's PIN sign-in looks like.
create or replace function my_pin_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('mobile', coalesce(u.mobile, ''), 'hasPin', lp.user_id is not null, 'mustChange', coalesce(lp.must_change, false))
  from users u left join login_pins lp on lp.user_id = u.id where u.id = auth.uid();
$$;

-- The signed-in person sets their own PIN (and their mobile number, if none is on file).
create or replace function set_my_pin(p_pin text, p_mobile text default null) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); cur text; m text; problem text := _pin_problem(p_pin);
begin
  if me is null or not exists (select 1 from users where id = me) then raise exception 'Not signed in'; end if;
  if problem is not null then return problem; end if;
  select mobile into cur from users where id = me;
  if norm_mobile(cur) is null then
    m := norm_mobile(p_mobile);
    if m is null then return 'Please enter a valid 10-digit mobile number.'; end if;
    if exists (select 1 from users where norm_mobile(mobile) = m and id <> me) then return 'That mobile number already belongs to another member.'; end if;
    update users set mobile = m where id = me;
  end if;
  perform _set_pin(me, p_pin, false);
  perform _audit('pin.change', me::text, 'Changed own sign-in PIN', _temple_of(me));
  return null;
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
  if problem is not null then return problem; end if;
  if (select norm_mobile(mobile) from users where id = p_user) is null then
    return 'This member has no valid mobile number on file, so they cannot sign in with a PIN.';
  end if;
  perform _set_pin(p_user, p_pin, true);
  perform _audit('pin.reset', p_user::text, format('Set a new sign-in PIN for %s', _name(p_user)), t);
  return null;
end $$;

-- ============================================================================
-- Bulk onboarding: a temple's leaders and devotees from an Excel sheet
-- ============================================================================

-- p_temple: an existing temple, or null to create the temple described in p_new_temple
--           ({name, city, backfillDays, reminder}); only platform administrators can do that.
-- p_rows:   [{row, name, mobile, role, reportsTo, email, isInitiated, initiatedName, deekshaGuru, pin}]
--           role is president, senior, leader or devotee; reportsTo is the leader's mobile
--           (someone in the sheet or already in the temple); blank means the temple president.
-- p_dry_run: true only checks the rows.
-- Returns {ok, errors: [{row, message}], skipped: [{row, message}], created, templeId}. Nothing is
-- saved unless every row is fine; people whose mobile is already registered are skipped.
create or replace function import_people(p_temple uuid, p_new_temple jsonb, p_rows jsonb, p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid(); t uuid := p_temple; rid uuid; pres uuid; r record; errs jsonb := '[]'; skips jsonb := '[]';
  n int := 0; v_uid uuid; em text; existing uuid; lead uuid; code text; rec jsonb; tname text;
begin
  if me is null then raise exception 'Not signed in'; end if;
  if t is null then
    if not has_role('platform_admin') then return jsonb_build_object('ok', false, 'refused', _deny('people.import', null, 'Only platform administrators can create temples.')); end if;
    tname := nullif(btrim(p_new_temple ->> 'name'), '');
    if tname is null then errs := errs || jsonb_build_object('row', 0, 'message', 'The Temple sheet needs a temple name.'); end if;
    if exists (select 1 from temples where lower(name) = lower(tname)) then
      errs := errs || jsonb_build_object('row', 0, 'message', format('A temple called "%s" already exists. Choose it from the list to add people to it.', tname));
    end if;
  else
    if not exists (select 1 from temples where id = t) then raise exception 'Unknown temple'; end if;
    if not _is_temple_admin(t) then return jsonb_build_object('ok', false, 'refused', _deny('people.import', t::text, 'Only the temple president or a platform administrator can do this.', t)); end if;
    select president_id into pres from temples where id = t;
  end if;

  -- Work through the rows in a scratch table.
  create temp table if not exists _imp (
    rn int, name text, mobile text, role role_code, reports_to text, email text, init boolean, iname text, guru text, pin text,
    uid uuid, auth_id uuid, skip boolean default false) on commit drop;
  truncate _imp;
  for rec in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    insert into _imp(rn, name, mobile, role, reports_to, email, init, iname, guru, pin)
    values ((rec ->> 'row')::int, nullif(btrim(rec ->> 'name'), ''), norm_mobile(rec ->> 'mobile'),
            case lower(btrim(coalesce(rec ->> 'role', ''))) when 'president' then 'temple_president'::role_code when 'senior' then 'senior_leader'
                 when 'leader' then 'leader' when 'devotee' then 'devotee' end,
            nullif(norm_mobile(rec ->> 'reportsTo'), ''), nullif(lower(btrim(rec ->> 'email')), ''),
            coalesce((rec ->> 'isInitiated')::boolean, false), nullif(btrim(rec ->> 'initiatedName'), ''), nullif(btrim(rec ->> 'deekshaGuru'), ''),
            nullif(btrim(rec ->> 'pin'), ''));
    if nullif(btrim(rec ->> 'reportsTo'), '') is not null and norm_mobile(rec ->> 'reportsTo') is null then
      errs := errs || jsonb_build_object('row', (rec ->> 'row')::int, 'message', 'The reporting leader''s mobile is not a valid 10-digit number.');
    end if;
  end loop;
  if not exists (select 1 from _imp) then errs := errs || jsonb_build_object('row', 0, 'message', 'There are no people to import.'); end if;

  -- Rows whose mobile is already registered are skipped (so a sheet can be uploaded again).
  update _imp i set skip = true, uid = u.id from users u where i.mobile is not null and norm_mobile(u.mobile) = i.mobile;
  for r in select i.rn, i.uid from _imp i where i.skip loop
    if _temple_of(r.uid) is distinct from t or t is null then
      errs := errs || jsonb_build_object('row', r.rn, 'message', format('This mobile already belongs to %s in another temple.', _name(r.uid)));
    else
      skips := skips || jsonb_build_object('row', r.rn, 'message', format('Already registered as %s; left as it is.', _name(r.uid)));
    end if;
  end loop;

  for r in select * from _imp i where not i.skip order by i.rn loop
    if r.name is null then errs := errs || jsonb_build_object('row', r.rn, 'message', 'Name is required.'); end if;
    if r.mobile is null then errs := errs || jsonb_build_object('row', r.rn, 'message', 'A valid 10-digit mobile number is required.'); end if;
    if r.role is null then errs := errs || jsonb_build_object('row', r.rn, 'message', 'Role must be President, Senior leader, Leader or Devotee.'); end if;
    if r.mobile is not null and (select count(*) from _imp where mobile = r.mobile) > 1 then
      errs := errs || jsonb_build_object('row', r.rn, 'message', 'This mobile number appears more than once in the sheet.');
    end if;
    if r.email is not null then
      if r.email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then errs := errs || jsonb_build_object('row', r.rn, 'message', 'The email address does not look right.');
      elsif (select count(*) from _imp where email = r.email) > 1 then errs := errs || jsonb_build_object('row', r.rn, 'message', 'This email appears more than once in the sheet.');
      elsif exists (select 1 from users where email = r.email) then errs := errs || jsonb_build_object('row', r.rn, 'message', 'This email already belongs to another member.');
      end if;
    end if;
    if r.init and (r.iname is null or r.guru is null) then
      errs := errs || jsonb_build_object('row', r.rn, 'message', 'For an initiated devotee, give both the initiated name and the Guru Maharaj.');
    end if;
    if r.pin is not null and _pin_problem(r.pin) is not null then errs := errs || jsonb_build_object('row', r.rn, 'message', _pin_problem(r.pin)); end if;
    if r.reports_to is not null and r.reports_to = r.mobile then errs := errs || jsonb_build_object('row', r.rn, 'message', 'A person cannot report to themselves.'); end if;
    if r.reports_to is not null and not exists (select 1 from _imp where mobile = r.reports_to)
       and not exists (select 1 from users u where norm_mobile(u.mobile) = r.reports_to and t is not null and _temple_of(u.id) = t) then
      errs := errs || jsonb_build_object('row', r.rn, 'message', format('The reporting leader %s is not in this sheet or in the temple.', r.reports_to));
    end if;
    if r.role = 'temple_president' and r.reports_to is not null then
      errs := errs || jsonb_build_object('row', r.rn, 'message', 'The temple president does not report to anyone; leave "Reports to" empty.');
    end if;
  end loop;
  if (select count(*) from _imp where role = 'temple_president' and not skip) > 1 then
    errs := errs || jsonb_build_object('row', 0, 'message', 'Only one person can be the temple president.');
  end if;
  if pres is not null and exists (select 1 from _imp where role = 'temple_president' and not skip) then
    errs := errs || jsonb_build_object('row', 0, 'message', format('This temple already has a president (%s). Give the new row another role.', _name(pres)));
  end if;
  if pres is null and not exists (select 1 from _imp where role = 'temple_president') then
    errs := errs || jsonb_build_object('row', 0, 'message', 'The sheet needs one person with the role President.');
  end if;

  if jsonb_array_length(errs) > 0 or p_dry_run then
    return jsonb_build_object('ok', jsonb_array_length(errs) = 0, 'errors', errs, 'skipped', skips,
                              'created', (select count(*) from _imp where not skip), 'templeId', t);
  end if;

  -- Everything checks out: create the temple (if new) and the people.
  if t is null then
    insert into temples(name, city, backfill_days, reminder_time, created_by)
      values (tname, nullif(btrim(p_new_temple ->> 'city'), ''), coalesce((p_new_temple ->> 'backfillDays')::smallint, 1),
              coalesce(nullif(p_new_temple ->> 'reminder', '')::time, '20:30'), me) returning id into t;
    insert into sadhana_scoring_rules(temple_id, created_by) values (t, me) returning id into rid;
    insert into scoring_rule_versions(rule_id, effective_from, created_by) values (rid, (now() at time zone 'Asia/Kolkata')::date, me);
    perform _audit('temple.create', t::text, format('%s (from Excel)', tname), t);
  end if;

  for r in select * from _imp i where not i.skip order by (i.role = 'temple_president') desc, i.rn loop
    -- Sign-in identity: their own email, or one made from the mobile number (never emailed).
    em := coalesce(r.email, r.mobile || '@mobile.sadhanasetu.app');
    select id into existing from auth.users where lower(email) = em;
    if existing is not null then
      v_uid := existing;              -- they tried signing in before they were added
    else
      v_uid := gen_random_uuid();
      insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
                             confirmation_token, recovery_token, email_change_token_new, email_change, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', v_uid, 'authenticated', 'authenticated', em, '', now(),
                '{"provider":"email","providers":["email"]}', '{}', '', '', '', '', now(), now());
      insert into auth.identities(id, user_id, provider_id, provider, identity_data, created_at, updated_at)
        values (gen_random_uuid(), v_uid, v_uid::text, 'email', jsonb_build_object('sub', v_uid::text, 'email', em, 'email_verified', true, 'phone_verified', false), now(), now());
    end if;
    update _imp set uid = v_uid where rn = r.rn;
    insert into users(id, email, mobile, created_by) values (v_uid, r.email, r.mobile, me);
    code := 'SS-' || nextval('devotee_code_seq');
    insert into devotee_profiles(user_id, devotee_code, full_name, is_initiated, initiated_name, deeksha_guru, temple_id, created_by)
      values (v_uid, code, r.name, r.init, case when r.init then r.iname end, case when r.init then r.guru end, t, me);
    insert into user_roles(user_id, role, temple_id, granted_by) values (v_uid, 'devotee', t, me);
    if r.role <> 'devotee' then insert into user_roles(user_id, role, temple_id, granted_by) values (v_uid, r.role, t, me); end if;
    insert into sadhana_targets(devotee_id, created_by) values (v_uid, me);
    if r.role = 'temple_president' then update temples set president_id = v_uid where id = t; pres := v_uid; end if;
    if r.pin is not null then perform _set_pin(v_uid, r.pin, true); end if;
    n := n + 1;
  end loop;

  -- Reporting lines, once everyone exists. Blank means the temple president.
  for r in select * from _imp i where not i.skip order by i.rn loop
    if r.role = 'temple_president' then
      lead := null;
    elsif r.reports_to is null then
      lead := pres;
    else
      select coalesce((select x.uid from _imp x where x.mobile = r.reports_to),
                      (select u.id from users u where norm_mobile(u.mobile) = r.reports_to and _temple_of(u.id) = t limit 1)) into lead;
    end if;
    insert into devotee_hierarchy(devotee_id, leader_id, temple_id, created_by) values (r.uid, lead, t, me);
    if lead is not null and not exists (select 1 from user_roles where user_id = lead and role in ('leader', 'senior_leader', 'temple_president')) then
      insert into user_roles(user_id, role, temple_id, granted_by) values (lead, 'leader', t, me);
    end if;
  end loop;
  update devotee_profiles p set group_id = l.group_id
    from _imp i join devotee_hierarchy h on h.devotee_id = i.uid and h.valid_to is null join devotee_profiles l on l.user_id = h.leader_id
   where p.user_id = i.uid and not i.skip and l.group_id is not null;

  perform _audit('people.import', t::text, format('Added %s people from Excel; %s already registered', n, jsonb_array_length(skips)), t);
  return jsonb_build_object('ok', true, 'errors', '[]'::jsonb, 'skipped', skips, 'created', n, 'templeId', t);
exception
  when raise_exception then
    if sqlerrm like 'Circular reporting%' then raise exception 'The "Reports to" column goes round in a circle. Please check who reports to whom.'; end if;
    raise;
end $$;

-- ============================================================================
-- Privileges
-- ============================================================================
revoke all on login_pins from anon, authenticated;
revoke execute on function norm_mobile(text), _pin_problem(text), _set_pin(uuid, text, boolean), pin_login(text, text), finish_pin_login(),
  my_pin_status(), set_my_pin(text, text), set_member_pin(uuid, text), import_people(uuid, jsonb, jsonb, boolean) from public;
-- PIN sign-in starts before the person is signed in, so the public (anon) key may call it.
grant usage on schema public to anon;
grant execute on function pin_login(text, text) to anon, authenticated;
grant execute on function finish_pin_login(), my_pin_status(), set_my_pin(text, text), set_member_pin(uuid, text),
  import_people(uuid, jsonb, jsonb, boolean), norm_mobile(text), _pin_problem(text) to authenticated;

commit;

notify pgrst, 'reload schema';
