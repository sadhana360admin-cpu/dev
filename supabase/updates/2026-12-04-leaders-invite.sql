-- SadhanaSetu database update, 4 Dec 2026: any member can be a reporting leader, and leaders can invite.
-- For a database set up before this date. Paste the whole file into the Supabase SQL Editor and click Run.
-- Safe to run more than once.
begin;

create or replace function claim_invite() returns text
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  my_email text := nullif(lower(auth.jwt() ->> 'email'), '');
  my_phone text := nullif(auth.jwt() ->> 'phone', '');
  inv invites; lead_group uuid; code text;
begin
  if me is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from users where id = me) then return 'ok'; end if;
  select * into inv from invites
   where claimed_at is null and status = 'approved'
     and ((my_email is not null and email = my_email)
          or (my_phone is not null and mobile is not null and right(regexp_replace(mobile, '\D', '', 'g'), 10) = right(my_phone, 10)))
   order by created_at limit 1 for update;
  if not found then
    if exists (select 1 from invites where claimed_at is null and status = 'pending'
               and ((my_email is not null and email = my_email) or (my_phone is not null and right(regexp_replace(mobile, '\D', '', 'g'), 10) = right(my_phone, 10)))) then
      return 'pending';
    end if;
    return 'none';
  end if;

  insert into users(id, email, mobile, consent_at, created_by) values (me, coalesce(inv.email, my_email), inv.mobile, now(), inv.created_by);
  select group_id into lead_group from devotee_profiles where user_id = inv.leader_id;
  code := 'SS-' || nextval('devotee_code_seq');
  insert into devotee_profiles(user_id, devotee_code, full_name, is_initiated, initiated_name, deeksha_guru, temple_id, group_id, created_by)
    values (me, code, inv.full_name, inv.is_initiated, inv.initiated_name, inv.deeksha_guru, inv.temple_id, lead_group, inv.created_by);

  if inv.role = 'platform_admin' then
    insert into user_roles(user_id, role, temple_id, granted_by) values (me, 'platform_admin', null, inv.created_by);
  else
    insert into user_roles(user_id, role, temple_id, granted_by) values (me, 'devotee', inv.temple_id, inv.created_by);
    if inv.role <> 'devotee' then
      insert into user_roles(user_id, role, temple_id, granted_by) values (me, inv.role, inv.temple_id, inv.created_by);
    end if;
    insert into devotee_hierarchy(devotee_id, leader_id, temple_id, created_by) values (me, inv.leader_id, inv.temple_id, inv.created_by);
    insert into sadhana_targets(devotee_id, created_by) values (me, me);
    if inv.role = 'temple_president' then
      update temples set president_id = me where id = inv.temple_id;
    end if;
    if inv.leader_id is not null then
      -- Whoever the newcomer reports to becomes a leader, as when a president moves someone under them.
      if not exists (select 1 from user_roles where user_id = inv.leader_id and role in ('leader', 'senior_leader', 'temple_president')) then
        insert into user_roles(user_id, role, temple_id, granted_by) values (inv.leader_id, 'leader', inv.temple_id, inv.created_by);
      end if;
      perform _notify(inv.leader_id, 'assignment', format('%s joined and reports to you.', inv.full_name), 'congregation');
    end if;
  end if;
  update invites set claimed_by = me, claimed_at = now() where id = inv.id;
  insert into audit_logs(actor_id, temple_id, action, target, detail)
    values (me, inv.temple_id, 'user.create', me::text, to_jsonb(format('Account created from invitation (%s)', inv.role)));
  return 'ok';
end $$;

create or replace function create_invite(p_invite jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); lead uuid := (p_invite ->> 'leaderId')::uuid; t uuid; pres boolean; init boolean := coalesce((p_invite ->> 'isInitiated')::boolean, false);
begin
  t := _temple_of(lead);
  if t is null then raise exception 'Choose a reporting leader in a temple.'; end if;
  pres := has_role('temple_president', t);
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

-- Signed-in users may reach the tables; row-level security decides which rows.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

commit;

notify pgrst, 'reload schema';
