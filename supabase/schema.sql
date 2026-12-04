-- SadhanaSetu: production schema for Supabase (PostgreSQL 15+)
-- Multi-temple, hierarchy-based access with row-level security, locked submissions,
-- versioned scoring rules, auditable corrections and audit logging.
-- Run in the Supabase SQL editor or as a migration. All names are snake_case.

create extension if not exists pgcrypto;
create extension if not exists citext;

-- ============================================================================
-- Enums
-- ============================================================================
create type role_code        as enum ('platform_admin', 'temple_president', 'senior_leader', 'leader', 'devotee');
create type sadhana_status   as enum ('draft', 'submitted');
create type activity_type    as enum ('reading', 'hearing', 'class');
create type feedback_kind    as enum ('encouragement', 'guidance', 'question');
create type correction_state as enum ('pending', 'approved', 'rejected');
create type insight_kind     as enum ('strength', 'opportunity', 'recommendation', 'info');

-- Common audit columns are created_at, updated_at, created_by, updated_by.
create or replace function set_updated() returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  return new;
end $$;

-- ============================================================================
-- Organisation
-- ============================================================================
create table temples (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  city             text,
  time_zone        text not null default 'Asia/Kolkata',
  president_id     uuid,                               -- FK added after users
  backfill_days    smallint not null default 1 check (backfill_days between 0 and 7),
  green_threshold  numeric(5,1) not null default 75,
  amber_threshold  numeric(5,1) not null default 50 check (amber_threshold < green_threshold),
  reminder_time    time not null default '20:30',
  is_active        boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid, updated_by uuid
);

-- One row per person. id = auth.users.id (Supabase Auth handles OTP, password, sessions).
create table users (
  id               uuid primary key references auth.users(id) on delete cascade,
  email            citext unique,
  mobile           text unique,
  is_active        boolean not null default true,
  consent_at       timestamptz,                          -- privacy notice accepted
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid, updated_by uuid,
  check (email is not null or mobile is not null)
);

create table congregation_groups (
  id          uuid primary key default gen_random_uuid(),
  temple_id   uuid not null references temples(id),
  name        text not null,
  leader_id   uuid references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid, updated_by uuid,
  unique (temple_id, name)
);

create table devotee_profiles (
  user_id           uuid primary key references users(id) on delete cascade,
  devotee_code      text not null unique,                -- human-readable Devotee ID, e.g. SS-1001
  full_name         text not null,                      -- original (legal) name
  is_initiated      boolean not null default false,      -- asked at registration
  initiated_name    text,                                -- spiritual name, only if initiated
  deeksha_guru      text,                                -- Guru Maharaj (Deeksha Guru), only if initiated
  photo_path        text,                                -- Supabase Storage object path
  temple_id         uuid not null references temples(id),
  group_id          uuid references congregation_groups(id),
  joined_on         date not null default current_date,
  tracking_start    date not null default current_date,
  preferred_lang    text not null default 'en' check (preferred_lang in ('en', 'te', 'hi')),
  reminder_time     time,
  weekly_summary    boolean not null default true,
  monthly_summary   boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid, updated_by uuid,
  -- Initiated devotees must give both their initiated name and Guru Maharaj; others give neither.
  constraint devotee_profiles_initiation_ck check (
    (is_initiated and nullif(btrim(initiated_name), '') is not null and nullif(btrim(deeksha_guru), '') is not null)
    or (not is_initiated and initiated_name is null and deeksha_guru is null)
  )
);
create index on devotee_profiles (temple_id);
create index on devotee_profiles (group_id);

alter table temples add constraint temples_president_fk foreign key (president_id) references users(id);

create table roles (
  code        role_code primary key,
  label       text not null
);
insert into roles values
  ('platform_admin', 'Platform administrator'), ('temple_president', 'Temple president'),
  ('senior_leader', 'Senior congregation leader'), ('leader', 'Congregation leader'), ('devotee', 'Devotee');

create table user_roles (
  user_id     uuid not null references users(id) on delete cascade,
  role        role_code not null references roles(code),
  temple_id   uuid references temples(id),               -- null only for platform_admin
  granted_at  timestamptz not null default now(),
  granted_by  uuid references users(id),
  primary key (user_id, role),
  check ((role = 'platform_admin') = (temple_id is null))
);

-- Reporting line with full history. Exactly one open row (valid_to is null) per devotee.
create table devotee_hierarchy (
  id           bigint generated always as identity primary key,
  devotee_id   uuid not null references users(id) on delete cascade,
  leader_id    uuid references users(id),                 -- null only for the temple president
  temple_id    uuid not null references temples(id),
  cross_temple_authorized_by uuid references users(id),  -- platform admin, when an exception is approved
  valid_from   timestamptz not null default now(),
  valid_to     timestamptz,
  created_by   uuid references users(id),
  check (leader_id is null or leader_id <> devotee_id)
);
create unique index devotee_hierarchy_current on devotee_hierarchy (devotee_id) where valid_to is null;
create index on devotee_hierarchy (leader_id) where valid_to is null;

-- Prevent cycles and unauthorized cross-temple reporting.
create or replace function check_hierarchy() returns trigger language plpgsql as $$
declare leader_temple uuid; cycle boolean;
begin
  if new.valid_to is not null or new.leader_id is null then return new; end if;
  select temple_id into leader_temple from devotee_profiles where user_id = new.leader_id;
  if leader_temple is distinct from new.temple_id and new.cross_temple_authorized_by is null then
    raise exception 'Cross-temple reporting requires explicit authorization';
  end if;
  with recursive up(id) as (
    select new.leader_id
    union
    select h.leader_id from devotee_hierarchy h join up on h.devotee_id = up.id
    where h.valid_to is null and h.leader_id is not null
  ) select exists (select 1 from up where id = new.devotee_id) into cycle;
  if cycle then raise exception 'Circular reporting relationship'; end if;
  return new;
end $$;
create trigger trg_check_hierarchy before insert or update on devotee_hierarchy
  for each row execute function check_hierarchy();

-- ============================================================================
-- Scoring configuration (versioned by effective date)
-- ============================================================================
create table sadhana_scoring_rules (           -- one logical rule set per temple
  id          uuid primary key default gen_random_uuid(),
  temple_id   uuid not null unique references temples(id),
  name        text not null default 'Standard Sadhana chart',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid, updated_by uuid
);

create table scoring_rule_versions (
  id                     uuid primary key default gen_random_uuid(),
  rule_id                uuid not null references sadhana_scoring_rules(id),
  effective_from         date not null,
  mangala_points         numeric(5,1) not null default 24,
  sb_points              numeric(5,1) not null default 8,
  pts_before_10          numeric(4,2) not null default 3,
  pts_10_to_18           numeric(4,2) not null default 2,
  pts_18_to_21           numeric(4,2) not null default 1,
  pts_after_21           numeric(4,2) not null default 0,
  score_after_21         boolean not null default false,
  window_1_end           time not null default '10:00',
  window_2_end           time not null default '18:00',
  window_3_end           time not null default '21:00',
  chant_max              numeric(5,1) not null default 48,
  read_max               numeric(5,1) not null default 20,
  chant_target_rounds    smallint not null default 16,
  read_target_minutes    smallint not null default 120,
  bonus_per_extra_round  numeric(4,2) not null default 1,
  bonus_max              numeric(5,1) not null default 16,
  created_at timestamptz not null default now(), created_by uuid references users(id),
  unique (rule_id, effective_from),
  check (mangala_points + sb_points + chant_max + read_max = 100)
);
-- Versions are append-only; a new version may only start today or later (temple time).
create or replace function guard_rule_version() returns trigger language plpgsql as $$
declare tz text;
begin
  if tg_op <> 'INSERT' then raise exception 'Scoring rule versions are immutable; create a new version'; end if;
  select t.time_zone into tz from sadhana_scoring_rules r join temples t on t.id = r.temple_id where r.id = new.rule_id;
  if new.effective_from < (now() at time zone tz)::date then
    raise exception 'New scoring rules cannot take effect in the past';
  end if;
  return new;
end $$;
create trigger trg_guard_rule_version before insert or update or delete on scoring_rule_versions
  for each row execute function guard_rule_version();

create table sadhana_targets (                  -- personal targets, with history
  id            bigint generated always as identity primary key,
  devotee_id    uuid not null references users(id) on delete cascade,
  rounds        smallint not null default 16 check (rounds between 1 and 192),
  read_minutes  smallint not null default 120 check (read_minutes between 0 and 1440),
  valid_from    date not null default current_date,
  created_at timestamptz not null default now(), created_by uuid references users(id),
  unique (devotee_id, valid_from)
);

-- ============================================================================
-- Daily Sadhana
-- ============================================================================
create table daily_sadhana (
  id                uuid primary key default gen_random_uuid(),
  devotee_id        uuid not null references users(id),
  temple_id         uuid not null references temples(id),
  sadhana_date      date not null,
  status            sadhana_status not null default 'draft',
  wake_time         time,
  mangala_arati     boolean,
  sb_class          boolean,
  bed_time          time,
  last_round_time   time,
  version           smallint not null default 1,
  submitted_at      timestamptz,
  submitted_by      uuid references users(id),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  created_by uuid, updated_by uuid,
  unique (devotee_id, sadhana_date),                -- one record (and so one final submission) per day
  check ((status = 'submitted') = (submitted_at is not null))
);
-- Lateness is derived in the sadhana_current view: submitted_at (temple time) > sadhana_date.
create index on daily_sadhana (temple_id, sadhana_date);
create index on daily_sadhana (devotee_id, sadhana_date desc);

create table chanting_details (
  sadhana_id     uuid primary key references daily_sadhana(id) on delete cascade,
  rounds_before_10   smallint not null default 0 check (rounds_before_10 between 0 and 192),
  rounds_10_to_18    smallint not null default 0 check (rounds_10_to_18 between 0 and 192),
  rounds_18_to_21    smallint not null default 0 check (rounds_18_to_21 between 0 and 192),
  rounds_after_21    smallint not null default 0 check (rounds_after_21 between 0 and 192)
);

create table reading_hearing_details (
  id            uuid primary key default gen_random_uuid(),
  sadhana_id    uuid not null references daily_sadhana(id) on delete cascade,
  activity      activity_type not null,
  title         text not null,
  minutes       smallint not null check (minutes between 0 and 1440),
  notes         text
);
create index on reading_hearing_details (sadhana_id);

-- Reflections live in their own table so a stricter policy applies (devotee + direct leader only).
create table sadhana_reflections (
  sadhana_id        uuid primary key references daily_sadhana(id) on delete cascade,
  experience        text,
  challenges        text,
  reflection        text,
  guidance_request  text,
  improvement_plan  text
);

-- Score snapshot written by the server at submission. Never recomputed when rules change.
create table daily_sadhana_scores (
  sadhana_id        uuid not null references daily_sadhana(id) on delete cascade,
  version           smallint not null,
  rule_version_id   uuid not null references scoring_rule_versions(id),
  mangala_score     numeric(5,1) not null,
  sb_score          numeric(5,1) not null,
  chant_score       numeric(5,1) not null,
  read_score        numeric(5,1) not null,
  standard_total    numeric(5,1) not null check (standard_total between 0 and 100),
  additional_score  numeric(5,1) not null default 0,
  total_rounds      smallint not null,
  extra_rounds      smallint not null,
  reading_minutes   smallint not null,
  hearing_minutes   smallint not null,
  computed_at       timestamptz not null default now(),
  primary key (sadhana_id, version)
);

-- Immutable copies of earlier versions when a correction is approved.
create table daily_sadhana_versions (
  sadhana_id    uuid not null references daily_sadhana(id),
  version       smallint not null,
  snapshot      jsonb not null,             -- full record incl. chanting and activities
  replaced_at   timestamptz not null default now(),
  replaced_by   uuid references users(id),
  reason        text not null,
  primary key (sadhana_id, version)
);

-- ============================================================================
-- Guidance, insights, notifications, corrections, audit
-- ============================================================================
create table leader_feedback (
  id          uuid primary key default gen_random_uuid(),
  from_user   uuid not null references users(id),
  to_user     uuid not null references users(id),
  kind        feedback_kind not null,
  body        text not null check (length(body) between 1 and 4000),
  sadhana_id  uuid references daily_sadhana(id),
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index on leader_feedback (to_user, created_at desc);
create index on leader_feedback (from_user, created_at desc);

create table sadhana_insights (
  id            uuid primary key default gen_random_uuid(),
  devotee_id    uuid not null references users(id) on delete cascade,
  kind          insight_kind not null,
  window_days   smallint not null check (window_days in (7, 30, 90)),
  title         text not null,
  supporting    jsonb not null,             -- the numbers behind the insight
  engine        text not null default 'rules-v1',
  generated_at  timestamptz not null default now()
);
create index on sadhana_insights (devotee_id, generated_at desc);

create table notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  kind        text not null,               -- reminder, submitted, weekly, monthly, guidance, guidance_request, assignment, correction
  body        text not null,
  link        text,
  channel     text not null default 'in_app' check (channel in ('in_app', 'whatsapp', 'email', 'push')),
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index on notifications (user_id, created_at desc);

create table correction_requests (
  id            uuid primary key default gen_random_uuid(),
  sadhana_id    uuid not null references daily_sadhana(id),
  devotee_id    uuid not null references users(id),
  reason        text not null,
  proposed      jsonb not null,
  status        correction_state not null default 'pending',
  reviewer_id   uuid references users(id),
  reviewed_at   timestamptz,
  review_note   text,
  created_at    timestamptz not null default now()
);
create unique index one_pending_correction on correction_requests (sadhana_id) where status = 'pending';

create table support_access_grants (
  id           uuid primary key default gen_random_uuid(),
  admin_id     uuid not null references users(id),
  devotee_id   uuid not null references users(id),
  reason       text not null,
  approved_by  uuid not null references users(id),  -- temple president of the devotee
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  check (expires_at <= created_at + interval '24 hours')
);

create table audit_logs (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor_id    uuid,
  temple_id   uuid,
  action      text not null,
  target      text,
  outcome     text not null default 'ok' check (outcome in ('ok', 'denied')),
  detail      jsonb
);
create index on audit_logs (temple_id, at desc);
-- Append-only.
create rule audit_no_update as on update to audit_logs do instead nothing;
create rule audit_no_delete as on delete to audit_logs do instead nothing;

-- ============================================================================
-- Access helpers (SECURITY DEFINER so policies can read hierarchy without recursion)
-- ============================================================================
create or replace function has_role(r role_code, t uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles ur join users u on u.id = ur.user_id
                 where ur.user_id = auth.uid() and u.is_active and ur.role = r and (t is null or ur.temple_id = t));
$$;

create or replace function my_temple() returns uuid
language sql stable security definer set search_path = public as $$
  select temple_id from devotee_profiles where user_id = auth.uid();
$$;

-- Is `target` anywhere below `leader` in the current reporting line?
create or replace function reports_to(target uuid, leader uuid) returns boolean
language sql stable security definer set search_path = public as $$
  with recursive up(id, depth) as (
    select leader_id, 1 from devotee_hierarchy where devotee_id = target and valid_to is null
    union all
    select h.leader_id, up.depth + 1 from devotee_hierarchy h join up on h.devotee_id = up.id
    where h.valid_to is null and up.depth < 64
  ) select exists (select 1 from up where id = leader);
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
        or reports_to(target, auth.uid())
      )
    )
    or exists (select 1 from support_access_grants g
               where g.admin_id = auth.uid() and g.devotee_id = target and g.expires_at > now())
$$;

-- Reflections: the devotee and their direct reporting leader only.
create or replace function can_view_reflection(target uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select target = auth.uid()
      or exists (select 1 from devotee_hierarchy where devotee_id = target and leader_id = auth.uid() and valid_to is null);
$$;

-- ============================================================================
-- Record locking and date policy
-- ============================================================================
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
  if tg_op = 'INSERT' and new.sadhana_date < today - back then
    raise exception 'This temple allows entries for the previous % day(s) only', back;
  end if;
  return new;
end $$;
create trigger trg_guard_sadhana before insert or update or delete on daily_sadhana
  for each row execute function guard_sadhana();
create trigger trg_sadhana_updated before update on daily_sadhana for each row execute function set_updated();

-- Child rows of a submitted record are locked too.
create or replace function guard_children() returns trigger language plpgsql as $$
declare s sadhana_status;
begin
  select status into s from daily_sadhana where id = coalesce(new.sadhana_id, old.sadhana_id);
  if s = 'submitted' and current_setting('sadhana.correction', true) is distinct from 'on' then
    raise exception 'Submitted Sadhana records are locked';
  end if;
  return coalesce(new, old);
end $$;
create trigger trg_lock_chanting   before insert or update or delete on chanting_details        for each row execute function guard_children();
create trigger trg_lock_reading    before insert or update or delete on reading_hearing_details for each row execute function guard_children();
create trigger trg_lock_reflection before insert or update or delete on sadhana_reflections     for each row execute function guard_children();

-- ============================================================================
-- Scoring engine (server side) and submission RPC
-- ============================================================================
create or replace function compute_score(p_sadhana uuid, p_rule uuid)
returns daily_sadhana_scores language plpgsql stable security definer set search_path = public as $$
declare d daily_sadhana; c chanting_details; v scoring_rule_versions; r daily_sadhana_scores;
        rounds int[]; per numeric[]; remaining int; chant numeric := 0; take int; rd int; hr int; total int;
begin
  select * into d from daily_sadhana where id = p_sadhana;
  select * into c from chanting_details where sadhana_id = p_sadhana;
  select * into v from scoring_rule_versions where id = p_rule;
  rounds := array[coalesce(c.rounds_before_10,0), coalesce(c.rounds_10_to_18,0), coalesce(c.rounds_18_to_21,0), coalesce(c.rounds_after_21,0)];
  per := array[v.pts_before_10, v.pts_10_to_18, v.pts_18_to_21, case when v.score_after_21 then v.pts_after_21 else 0 end];
  total := rounds[1] + rounds[2] + rounds[3] + rounds[4];
  remaining := v.chant_target_rounds;                 -- standard score counts the first N rounds in time order
  for i in 1..4 loop
    take := least(rounds[i], remaining); chant := chant + take * per[i]; remaining := remaining - take;
  end loop;
  select coalesce(sum(minutes) filter (where activity = 'reading'), 0), coalesce(sum(minutes) filter (where activity <> 'reading'), 0)
    into rd, hr from reading_hearing_details where sadhana_id = p_sadhana;
  r.sadhana_id := p_sadhana; r.version := d.version; r.rule_version_id := v.id;
  r.mangala_score := case when d.mangala_arati then v.mangala_points else 0 end;
  r.sb_score := case when d.sb_class then v.sb_points else 0 end;
  r.chant_score := least(chant, v.chant_max);
  r.read_score := round(least(v.read_max, (rd + hr)::numeric / v.read_target_minutes * v.read_max), 1);
  r.standard_total := least(100, r.mangala_score + r.sb_score + r.chant_score + r.read_score);
  r.extra_rounds := greatest(0, total - v.chant_target_rounds);
  r.additional_score := least(r.extra_rounds * v.bonus_per_extra_round, v.bonus_max);
  r.total_rounds := total; r.reading_minutes := rd; r.hearing_minutes := hr; r.computed_at := now();
  return r;
end $$;

create or replace function rule_version_for(p_temple uuid, p_date date) returns uuid
language sql stable as $$
  select v.id from scoring_rule_versions v join sadhana_scoring_rules r on r.id = v.rule_id
  where r.temple_id = p_temple and v.effective_from <= p_date order by v.effective_from desc limit 1;
$$;

-- The only way to finalize a record. Clients never send scores.
create or replace function submit_sadhana(p_date date) returns daily_sadhana_scores
language plpgsql security definer set search_path = public as $$
declare d daily_sadhana; s daily_sadhana_scores;
begin
  select * into d from daily_sadhana where devotee_id = auth.uid() and sadhana_date = p_date for update;
  if not found then raise exception 'No draft for this date'; end if;
  if d.status = 'submitted' then
    insert into audit_logs(actor_id, temple_id, action, target, outcome) values (auth.uid(), d.temple_id, 'sadhana.submit', d.id::text, 'denied');
    raise exception 'A final submission already exists for this date';
  end if;
  if d.wake_time is null or d.mangala_arati is null or d.sb_class is null then raise exception 'Wake-up time, Mangala Arati and SB class are required'; end if;
  s := compute_score(d.id, rule_version_for(d.temple_id, d.sadhana_date));
  insert into daily_sadhana_scores select s.*;
  update daily_sadhana set status = 'submitted', submitted_at = now(), submitted_by = auth.uid() where id = d.id;
  insert into audit_logs(actor_id, temple_id, action, target, detail)
    values (auth.uid(), d.temple_id, 'sadhana.submit', d.id::text, jsonb_build_object('standard', s.standard_total, 'additional', s.additional_score));
  insert into notifications(user_id, kind, body, link)
    values (auth.uid(), 'submitted', format('Sadhana for %s submitted. Score %s/100.', p_date, s.standard_total), 'calendar');
  return s;
end $$;

-- Approve a correction: snapshot the current version, apply the change, rescore with the ORIGINAL rule version.
create or replace function approve_correction(p_request uuid, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare c correction_requests; d daily_sadhana; old_rule uuid; s daily_sadhana_scores; snap jsonb;
begin
  select * into c from correction_requests where id = p_request and status = 'pending' for update;
  if not found then raise exception 'Request not found or already reviewed'; end if;
  select * into d from daily_sadhana where id = c.sadhana_id for update;
  if not ((exists (select 1 from devotee_hierarchy where devotee_id = d.devotee_id and leader_id = auth.uid() and valid_to is null)
          or has_role('temple_president', d.temple_id)) and auth.uid() <> d.devotee_id) then
    insert into audit_logs(actor_id, temple_id, action, target, outcome) values (auth.uid(), d.temple_id, 'correction.approve', p_request::text, 'denied');
    raise exception 'Not authorized to review this request';
  end if;
  select to_jsonb(d) || jsonb_build_object('chanting', (select to_jsonb(x) from chanting_details x where sadhana_id = d.id),
         'activities', (select coalesce(jsonb_agg(x), '[]') from reading_hearing_details x where sadhana_id = d.id)) into snap;
  insert into daily_sadhana_versions(sadhana_id, version, snapshot, replaced_by, reason) values (d.id, d.version, snap, auth.uid(), c.reason);
  select rule_version_id into old_rule from daily_sadhana_scores where sadhana_id = d.id and version = d.version;
  perform set_config('sadhana.correction', 'on', true);
  update daily_sadhana set
    mangala_arati = coalesce((c.proposed->>'mangala_arati')::boolean, mangala_arati),
    sb_class      = coalesce((c.proposed->>'sb_class')::boolean, sb_class),
    wake_time     = coalesce((c.proposed->>'wake_time')::time, wake_time),
    bed_time      = coalesce((c.proposed->>'bed_time')::time, bed_time),
    version       = version + 1
  where id = d.id;
  if c.proposed ? 'rounds' then
    update chanting_details set rounds_before_10 = (c.proposed->'rounds'->>0)::int, rounds_10_to_18 = (c.proposed->'rounds'->>1)::int,
           rounds_18_to_21 = (c.proposed->'rounds'->>2)::int, rounds_after_21 = (c.proposed->'rounds'->>3)::int where sadhana_id = d.id;
  end if;
  perform set_config('sadhana.correction', 'off', true);
  s := compute_score(d.id, old_rule);
  insert into daily_sadhana_scores select s.*;
  update correction_requests set status = 'approved', reviewer_id = auth.uid(), reviewed_at = now(), review_note = p_note where id = c.id;
  insert into audit_logs(actor_id, temple_id, action, target, detail) values (auth.uid(), d.temple_id, 'correction.approve', d.id::text, c.proposed);
end $$;

-- Current score per record (latest version) for dashboards.
create view sadhana_current with (security_invoker = true) as
select d.*, s.mangala_score, s.sb_score, s.chant_score, s.read_score, s.standard_total, s.additional_score,
       s.total_rounds, s.extra_rounds, s.reading_minutes, s.hearing_minutes,
       (d.submitted_at at time zone t.time_zone)::date > d.sadhana_date as is_late
from daily_sadhana d
join temples t on t.id = d.temple_id
left join daily_sadhana_scores s on s.sadhana_id = d.id and s.version = d.version;

-- ============================================================================
-- Row-level security
-- ============================================================================
alter table temples                  enable row level security;
alter table users                    enable row level security;
alter table devotee_profiles         enable row level security;
alter table user_roles               enable row level security;
alter table congregation_groups      enable row level security;
alter table devotee_hierarchy        enable row level security;
alter table sadhana_scoring_rules    enable row level security;
alter table scoring_rule_versions    enable row level security;
alter table sadhana_targets          enable row level security;
alter table daily_sadhana            enable row level security;
alter table chanting_details         enable row level security;
alter table reading_hearing_details  enable row level security;
alter table sadhana_reflections      enable row level security;
alter table daily_sadhana_scores     enable row level security;
alter table daily_sadhana_versions   enable row level security;
alter table leader_feedback          enable row level security;
alter table sadhana_insights         enable row level security;
alter table notifications            enable row level security;
alter table correction_requests      enable row level security;
alter table support_access_grants    enable row level security;
alter table audit_logs               enable row level security;

-- Temples: members see their own temple; admins see all; president and admin can edit.
create policy temples_read   on temples for select using (id = my_temple() or has_role('platform_admin'));
create policy temples_admin  on temples for all    using (has_role('platform_admin')) with check (has_role('platform_admin'));
create policy temples_pres   on temples for update using (president_id = auth.uid()) with check (president_id = auth.uid());

-- People directory: anyone you may view, plus your own reporting line upward (to see your leader's name).
create policy users_read on users for select using (
  id = auth.uid() or can_view_devotee(id) or reports_to(auth.uid(), id) or has_role('platform_admin'));
create policy users_self_update on users for update using (id = auth.uid()) with check (id = auth.uid());
create policy users_admin on users for update using (has_role('platform_admin') or has_role('temple_president', (select temple_id from devotee_profiles where user_id = users.id)));

create policy profiles_read on devotee_profiles for select using (
  user_id = auth.uid() or can_view_devotee(user_id) or reports_to(auth.uid(), user_id) or has_role('platform_admin'));
create policy profiles_self on devotee_profiles for update using (user_id = auth.uid()) with check (user_id = auth.uid() and temple_id = my_temple());
create policy profiles_manage on devotee_profiles for all using (has_role('temple_president', temple_id)) with check (has_role('temple_president', temple_id));

create policy roles_read on user_roles for select using (user_id = auth.uid() or can_view_devotee(user_id) or has_role('platform_admin'));
create policy roles_manage on user_roles for all using (has_role('platform_admin') or (role <> 'platform_admin' and has_role('temple_president', temple_id)))
  with check (has_role('platform_admin') or (role not in ('platform_admin', 'temple_president') and has_role('temple_president', temple_id)));

create policy groups_read on congregation_groups for select using (temple_id = my_temple() or has_role('platform_admin'));
create policy groups_manage on congregation_groups for all using (has_role('temple_president', temple_id)) with check (has_role('temple_president', temple_id));

create policy hier_read on devotee_hierarchy for select using (devotee_id = auth.uid() or can_view_devotee(devotee_id));
create policy hier_manage on devotee_hierarchy for all using (has_role('temple_president', temple_id) or has_role('platform_admin'))
  with check (has_role('temple_president', temple_id) or has_role('platform_admin'));

create policy rules_read on sadhana_scoring_rules for select using (temple_id = my_temple() or has_role('platform_admin'));
create policy rules_manage on sadhana_scoring_rules for all using (has_role('temple_president', temple_id)) with check (has_role('temple_president', temple_id));
create policy rule_versions_read on scoring_rule_versions for select using (
  exists (select 1 from sadhana_scoring_rules r where r.id = rule_id and (r.temple_id = my_temple() or has_role('platform_admin'))));
create policy rule_versions_insert on scoring_rule_versions for insert with check (
  exists (select 1 from sadhana_scoring_rules r where r.id = rule_id and has_role('temple_president', r.temple_id)));

create policy targets_read on sadhana_targets for select using (can_view_devotee(devotee_id));
create policy targets_self on sadhana_targets for insert with check (devotee_id = auth.uid());

-- Daily Sadhana: read by hierarchy; only the devotee writes, and only drafts (the trigger enforces locking).
create policy sadhana_read   on daily_sadhana for select using (can_view_devotee(devotee_id));
create policy sadhana_insert on daily_sadhana for insert with check (devotee_id = auth.uid() and temple_id = my_temple() and status = 'draft');
create policy sadhana_update on daily_sadhana for update using (devotee_id = auth.uid() and status = 'draft') with check (devotee_id = auth.uid() and status = 'draft');
create policy sadhana_delete on daily_sadhana for delete using (devotee_id = auth.uid() and status = 'draft');

create policy chanting_read  on chanting_details for select using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and can_view_devotee(d.devotee_id)));
create policy chanting_write on chanting_details for all using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'draft'))
  with check (exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'draft'));
create policy reading_read   on reading_hearing_details for select using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and can_view_devotee(d.devotee_id)));
create policy reading_write  on reading_hearing_details for all using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'draft'))
  with check (exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'draft'));
create policy refl_read      on sadhana_reflections for select using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and can_view_reflection(d.devotee_id)));
create policy refl_write     on sadhana_reflections for all using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'draft'))
  with check (exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'draft'));

-- Scores and versions are written only by SECURITY DEFINER functions; users can read what they may view.
create policy scores_read   on daily_sadhana_scores   for select using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and can_view_devotee(d.devotee_id)));
create policy versions_read on daily_sadhana_versions for select using (exists (select 1 from daily_sadhana d where d.id = sadhana_id and can_view_devotee(d.devotee_id)));

-- Guidance: private between a devotee and their reporting line.
create policy feedback_read on leader_feedback for select using (from_user = auth.uid() or to_user = auth.uid());
create policy feedback_send on leader_feedback for insert with check (
  from_user = auth.uid() and (
    (kind in ('encouragement', 'guidance') and to_user <> auth.uid() and can_view_devotee(to_user))
    or (kind = 'question' and reports_to(auth.uid(), to_user))));
create policy feedback_mark_read on leader_feedback for update using (to_user = auth.uid()) with check (to_user = auth.uid());

create policy insights_read on sadhana_insights for select using (can_view_devotee(devotee_id));

create policy notif_own on notifications for select using (user_id = auth.uid());
create policy notif_mark on notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy corr_read on correction_requests for select using (devotee_id = auth.uid() or can_view_devotee(devotee_id));
create policy corr_create on correction_requests for insert with check (
  devotee_id = auth.uid() and status = 'pending'
  and exists (select 1 from daily_sadhana d where d.id = sadhana_id and d.devotee_id = auth.uid() and d.status = 'submitted'));

create policy grants_read on support_access_grants for select using (admin_id = auth.uid() or approved_by = auth.uid());
create policy grants_create on support_access_grants for insert with check (
  has_role('temple_president', (select temple_id from devotee_profiles where user_id = devotee_id)) and approved_by = auth.uid());

create policy audit_read on audit_logs for select using (has_role('platform_admin') or has_role('temple_president', temple_id));
-- Inserts into audit_logs happen only from SECURITY DEFINER functions and triggers (no insert policy for clients).

-- Lock down function execution to signed-in users.
revoke execute on function compute_score(uuid, uuid) from public, anon, authenticated;
grant execute on function submit_sadhana(date), approve_correction(uuid, text) to authenticated;
