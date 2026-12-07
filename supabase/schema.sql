-- SadhanaSetu: production database for Supabase (PostgreSQL 15+)
-- Multi-temple, hierarchy-based access with row-level security, locked submissions,
-- versioned scoring rules, auditable corrections and audit logging.
--
-- HOW TO INSTALL: open your Supabase project > SQL Editor > New query, paste this whole
-- file and press Run. It runs as one transaction: either everything is created or nothing is.
-- Run it once, on an empty project. See docs/SUPABASE_SETUP.md for the full steps.
--
-- The app talks to the database only through the functions in the "App API" section at the
-- end. Row-level security still guards every table, so a signed-in person can only ever read
-- or change what the policies below allow.

begin;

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
  -- Self sign-ups wait as 'pending' (no temple, role or leader) until the temple president approves.
  approval         text not null default 'approved' check (approval in ('pending', 'approved', 'rejected')),
  approval_note    text,                                 -- why a request was turned down, if given
  reviewed_by      uuid references users(id),
  reviewed_at      timestamptz,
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
-- A leader leads at most one group, so everyone in their reporting line has one clear group.
create unique index congregation_groups_one_per_leader on congregation_groups (leader_id) where leader_id is not null;

create table devotee_profiles (
  user_id           uuid primary key references users(id) on delete cascade,
  devotee_code      text not null unique,                -- human-readable Devotee ID, e.g. SS-1001
  full_name         text not null,                      -- original (legal) name
  is_initiated      boolean not null default false,      -- asked at registration
  initiated_name    text,                                -- spiritual name, only if initiated
  deeksha_guru      text,                                -- Guru Maharaj (Deeksha Guru), only if initiated
  photo_path        text,                                -- Supabase Storage object path
  temple_id         uuid references temples(id),       -- null only for platform administrators and pending sign-ups
  requested_temple_id uuid references temples(id),     -- the temple a pending sign-up asked to join
  gender            text check (gender is null or gender in ('male', 'female')),
  birth_date        date,
  locality          text,                               -- area or locality where they live
  occupation        text,
  initiation_answered boolean not null default true,    -- false until a self-registered person says whether they are initiated
  group_id          uuid references congregation_groups(id),
  group_pinned      boolean not null default false,       -- true when the president placed this person in a group by hand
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
create index devotee_profiles_requested on devotee_profiles (requested_temple_id) where requested_temple_id is not null;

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

-- Announcements: important updates or guidance a temple's leaders share with every member.
create table announcements (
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
create index on announcements (temple_id, created_at desc);
create trigger trg_announcements_updated before update on announcements for each row execute function set_updated();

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
  detail      jsonb,
  as_coordinator boolean not null default false   -- done by a temple coordinator (not the president)
);
create index on audit_logs (temple_id, at desc);
-- Append-only.
create rule audit_no_update as on update to audit_logs do instead nothing;
create rule audit_no_delete as on delete to audit_logs do instead nothing;

-- Temple coordinators: devotees or leaders the temple president has chosen to share the
-- president's day-to-day admin work (approving sign-ups, people, groups, announcements, reports,
-- importing past Sadhana). Only the president appoints or removes them (set_coordinator).
create table temple_coordinators (
  temple_id   uuid not null references temples(id) on delete cascade,
  user_id     uuid not null references users(id) on delete cascade,
  granted_by  uuid references users(id),
  granted_at  timestamptz not null default now(),
  primary key (temple_id, user_id)
);

-- ============================================================================
-- Access helpers (SECURITY DEFINER so policies can read hierarchy without recursion)
-- ============================================================================
create or replace function has_role(r role_code, t uuid default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from user_roles ur join users u on u.id = ur.user_id
                 where ur.user_id = auth.uid() and u.is_active and ur.role = r and (t is null or ur.temple_id = t));
$$;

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

create or replace function my_temple() returns uuid
language sql stable security definer set search_path = public as $$
  select temple_id from devotee_profiles where user_id = auth.uid();
$$;

-- The temple the signed-in person asked to join, if they are waiting for approval.
create or replace function _my_requested_temple() returns uuid
language sql stable security definer set search_path = public as $$
  select requested_temple_id from devotee_profiles where user_id = auth.uid();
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
        or is_coordinator(my_temple())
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
  -- Past days imported by a temple president (import_sadhana) are exempt from the back-fill window.
  if tg_op = 'INSERT' and new.sadhana_date < today - back
     and current_setting('sadhana.import', true) is distinct from 'on' then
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

-- submit_sadhana() and review_correction() are defined in the App API section below.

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
alter table announcements            enable row level security;

-- Temples: members see their own temple; admins see all; president and admin can edit.
create policy temples_read   on temples for select using (id = my_temple() or has_role('platform_admin'));
create policy temples_admin  on temples for all    using (has_role('platform_admin')) with check (has_role('platform_admin'));
create policy temples_pres   on temples for update using (president_id = auth.uid()) with check (president_id = auth.uid());
-- A person waiting for approval may read their requested temple's row (to show its name).
create policy temples_read_requested on temples for select using (id = _my_requested_temple());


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

-- Everyone in the temple may see who its coordinators are. Changes go through set_coordinator() only.
alter table temple_coordinators enable row level security;
create policy coordinators_read on temple_coordinators for select using (temple_id = my_temple() or has_role('platform_admin'));
-- Inserts into audit_logs happen only from SECURITY DEFINER functions and triggers (no insert policy for clients).

-- Announcements: every member of the temple reads them. Only the temple's president, coordinators,
-- senior leaders and leaders may post; the author, the president or a coordinator may edit or remove one.
create or replace function can_announce(p_temple uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_temple is not null and (has_role('temple_president', p_temple) or is_coordinator(p_temple) or has_role('senior_leader', p_temple) or has_role('leader', p_temple));
$$;
create policy announcements_read   on announcements for select using (temple_id = my_temple() and exists (select 1 from users where id = auth.uid() and is_active));
create policy announcements_post   on announcements for insert with check (author_id = auth.uid() and temple_id = my_temple() and can_announce(temple_id));
create policy announcements_edit   on announcements for update
  using ((author_id = auth.uid() and can_announce(temple_id)) or can_manage_temple(temple_id))
  with check (temple_id = my_temple() and ((author_id = auth.uid() and can_announce(temple_id)) or can_manage_temple(temple_id)));
create policy announcements_remove on announcements for delete
  using ((author_id = auth.uid() and can_announce(temple_id)) or can_manage_temple(temple_id));

-- ============================================================================
-- Invitations (accounts are created when an invited person first signs in)
-- ============================================================================
create sequence devotee_code_seq start 1001;

create table invites (
  id              uuid primary key default gen_random_uuid(),
  temple_id       uuid references temples(id),            -- null only for a platform administrator invite
  leader_id       uuid references users(id),              -- who the new person will report to
  role            role_code not null default 'devotee',
  full_name       text not null check (length(btrim(full_name)) between 1 and 200),
  email           citext,
  mobile          text,
  is_initiated    boolean not null default false,
  initiated_name  text,
  deeksha_guru    text,
  status          text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  created_at      timestamptz not null default now(),
  created_by      uuid references users(id),
  reviewed_by     uuid references users(id),
  reviewed_at     timestamptz,
  claimed_by      uuid references users(id),
  claimed_at      timestamptz,
  check (email is not null or mobile is not null),
  check ((role = 'platform_admin') = (temple_id is null)),
  constraint invites_initiation_ck check (
    (is_initiated and nullif(btrim(initiated_name), '') is not null and nullif(btrim(deeksha_guru), '') is not null)
    or (not is_initiated and initiated_name is null and deeksha_guru is null)
  )
);
create unique index invites_open_email on invites (email) where claimed_at is null and status <> 'declined';
create index on invites (temple_id, created_at desc);

alter table invites enable row level security;
create policy invites_read on invites for select using (
  created_by = auth.uid() or has_role('platform_admin') or can_manage_temple(temple_id));
-- All writes to invites go through create_invite(), review_invite(), create_temple() and claim_invite().

-- Past Sadhana imported by a temple president for someone who has not signed in yet.
-- The days move into their record (as submitted days) the moment they first sign in.
create table pending_imports (
  invite_id     uuid not null references invites(id) on delete cascade,
  sadhana_date  date not null,
  entry         jsonb not null,                -- one day in the app's shape (wake, mangala, sb, bed, lastRound, r, acts)
  imported_by   uuid references users(id),
  imported_at   timestamptz not null default now(),
  primary key (invite_id, sadhana_date)
);
alter table pending_imports enable row level security;
create policy pending_imports_read on pending_imports for select using (
  exists (select 1 from invites i where i.id = invite_id and can_manage_temple(i.temple_id)));
-- All writes go through import_sadhana() and the claim trigger below.

-- The roles lookup table is readable by signed-in people only.
alter table roles enable row level security;
create policy roles_lookup on roles for select using (auth.uid() is not null);

-- ============================================================================
-- Internal helpers (not callable by the app)
-- ============================================================================
create or replace function _notify(p_user uuid, p_kind text, p_body text, p_link text default null) returns void
language sql security definer set search_path = public as $$
  insert into notifications(user_id, kind, body, link) values (p_user, p_kind, p_body, p_link);
$$;

create or replace function _audit(p_action text, p_target text, p_detail text, p_temple uuid default null, p_outcome text default 'ok') returns void
language sql security definer set search_path = public as $$
  -- Actions by a temple coordinator are marked, so the president can see who did what on their behalf.
  insert into audit_logs(actor_id, temple_id, action, target, outcome, detail, as_coordinator)
  select auth.uid(), x.t, p_action, p_target, p_outcome, to_jsonb(p_detail),
         coalesce(is_coordinator(x.t) and not has_role('temple_president', x.t) and not has_role('platform_admin'), false)
    from (select coalesce(p_temple, my_temple()) as t) x;
$$;

create or replace function _deny(p_action text, p_target text, p_message text, p_temple uuid default null) returns text
language plpgsql security definer set search_path = public as $$
begin
  -- Denied attempts are logged and the message is returned (not raised), so the audit row is kept.
  -- App API functions return null on success, or this message when the action was refused.
  perform _audit(p_action, p_target, p_message, p_temple, 'denied');
  return p_message;
end $$;

-- Timestamps in the app's ISO format (UTC, ending in Z).
create or replace function _ts(t timestamptz) returns text language sql immutable as $$
  select to_char(t at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- Display name used in notification text.
create or replace function _name(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(initiated_name, ''), full_name, 'Someone') from devotee_profiles where user_id = p_user;
$$;

create or replace function _leader_of(p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select leader_id from devotee_hierarchy where devotee_id = p_user and valid_to is null;
$$;

create or replace function _temple_of(p_user uuid) returns uuid
language sql stable security definer set search_path = public as $$
  select temple_id from devotee_profiles where user_id = p_user;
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

-- Sign-up requests waiting for the signed-in temple president (or any, for an administrator).
create or replace function _signup_requests() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', p.full_name, 'mobile', coalesce(u.mobile, ''), 'templeId', p.requested_temple_id,
           'at', _ts(u.created_at)) order by u.created_at), '[]'::jsonb)
  from users u join devotee_profiles p on p.user_id = u.id
  where u.approval = 'pending' and p.requested_temple_id is not null and _is_temple_admin(p.requested_temple_id);
$$;


create or replace function _hm(t time) returns text language sql immutable as $$ select to_char(t, 'HH24:MI') $$;

-- One Sadhana record in the app's shape. Runs with the caller's rights, so reflections
-- the caller may not read come back empty.
create or replace function _entry_json(p_id uuid, p_with_history boolean default true) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object(
    'uid', d.devotee_id, 'date', d.sadhana_date, 'status', d.status,
    'wake', coalesce(_hm(d.wake_time), ''), 'mangala', d.mangala_arati, 'sb', d.sb_class,
    'bed', coalesce(_hm(d.bed_time), ''), 'lastRound', coalesce(_hm(d.last_round_time), ''),
    'r', jsonb_build_array(coalesce(c.rounds_before_10, 0), coalesce(c.rounds_10_to_18, 0), coalesce(c.rounds_18_to_21, 0), coalesce(c.rounds_after_21, 0)),
    'acts', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'type', initcap(a.activity::text), 'name', a.title, 'min', a.minutes, 'notes', coalesce(a.notes, '')) order by a.title)
                      from reading_hearing_details a where a.sadhana_id = d.id), '[]'::jsonb),
    'refl', jsonb_build_object('exp', coalesce(r.experience, ''), 'chal', coalesce(r.challenges, ''), 'refl', coalesce(r.reflection, ''),
                               'guide', coalesce(r.guidance_request, ''), 'plan', coalesce(r.improvement_plan, '')),
    'savedAt', _ts(d.updated_at), 'submittedAt', _ts(d.submitted_at), 'submittedBy', d.submitted_by, 'version', d.version,
    'score', (select jsonb_build_object('mangala', s.mangala_score, 'sb', s.sb_score, 'chant', s.chant_score, 'read', s.read_score,
                'total', s.standard_total, 'bonus', s.additional_score, 'rounds', s.total_rounds, 'early', coalesce(c.rounds_before_10, 0),
                'extra', s.extra_rounds, 'readMin', s.reading_minutes, 'hearMin', s.hearing_minutes, 'ruleId', s.rule_version_id)
              from daily_sadhana_scores s where s.sadhana_id = d.id and s.version = d.version),
    'history', case when p_with_history then
                 (select jsonb_agg(jsonb_build_object('version', v.version, 'entry', v.snapshot, 'replacedAt', _ts(v.replaced_at), 'by', v.replaced_by, 'reason', v.reason) order by v.version)
                  from daily_sadhana_versions v where v.sadhana_id = d.id) end
  )
  from daily_sadhana d
  left join chanting_details c on c.sadhana_id = d.id
  left join sadhana_reflections r on r.sadhana_id = d.id
  where d.id = p_id;
$$;

-- ============================================================================
-- App API: account
-- ============================================================================

-- Called after every sign-in. Turns an approved invitation for this email into an account.
-- Returns 'ok' when the account exists, 'pending' when an invitation awaits approval, or 'none'.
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

-- ============================================================================
-- App API: daily Sadhana
-- ============================================================================

-- Create or update today's (or a back-filled day's) draft. Runs with the caller's rights:
-- the row-level security policies and the locking triggers decide what is allowed.
create or replace function save_draft(p_entry jsonb) returns text
language plpgsql set search_path = public as $$
declare
  me uuid := auth.uid();
  d_date date := (p_entry ->> 'date')::date;
  sid uuid; st sadhana_status;
  r jsonb := coalesce(p_entry -> 'r', '[0,0,0,0]'::jsonb);
begin
  if me is null then raise exception 'Not signed in'; end if;
  if (p_entry ->> 'uid') is distinct from me::text then
    return _deny('sadhana.write', p_entry ->> 'uid', 'Only the devotee can enter their own Sadhana.');
  end if;
  select id, status into sid, st from daily_sadhana where devotee_id = me and sadhana_date = d_date;
  if st = 'submitted' then
    return _deny('sadhana.write', me::text || '|' || d_date, 'This record is submitted and locked.');
  end if;
  if sid is null then
    insert into daily_sadhana(devotee_id, temple_id, sadhana_date, created_by, updated_by)
      values (me, my_temple(), d_date, me, me) returning id into sid;
  end if;
  update daily_sadhana set
    wake_time = nullif(p_entry ->> 'wake', '')::time,
    mangala_arati = (p_entry ->> 'mangala')::boolean,
    sb_class = (p_entry ->> 'sb')::boolean,
    bed_time = nullif(p_entry ->> 'bed', '')::time,
    last_round_time = nullif(p_entry ->> 'lastRound', '')::time
  where id = sid;
  insert into chanting_details(sadhana_id, rounds_before_10, rounds_10_to_18, rounds_18_to_21, rounds_after_21)
    values (sid, greatest(0, coalesce((r ->> 0)::int, 0)), greatest(0, coalesce((r ->> 1)::int, 0)), greatest(0, coalesce((r ->> 2)::int, 0)), greatest(0, coalesce((r ->> 3)::int, 0)))
    on conflict (sadhana_id) do update set rounds_before_10 = excluded.rounds_before_10, rounds_10_to_18 = excluded.rounds_10_to_18,
      rounds_18_to_21 = excluded.rounds_18_to_21, rounds_after_21 = excluded.rounds_after_21;
  delete from reading_hearing_details where sadhana_id = sid;
  insert into reading_hearing_details(sadhana_id, activity, title, minutes, notes)
    select sid, lower(a ->> 'type')::activity_type, coalesce(nullif(btrim(a ->> 'name'), ''), initcap(a ->> 'type')),
           least(1440, greatest(0, coalesce((a ->> 'min')::numeric, 0)))::smallint, nullif(a ->> 'notes', '')
    from jsonb_array_elements(coalesce(p_entry -> 'acts', '[]'::jsonb)) a;
  insert into sadhana_reflections(sadhana_id, experience, challenges, reflection, guidance_request, improvement_plan)
    values (sid, nullif(p_entry #>> '{refl,exp}', ''), nullif(p_entry #>> '{refl,chal}', ''), nullif(p_entry #>> '{refl,refl}', ''),
            nullif(p_entry #>> '{refl,guide}', ''), nullif(p_entry #>> '{refl,plan}', ''))
    on conflict (sadhana_id) do update set experience = excluded.experience, challenges = excluded.challenges, reflection = excluded.reflection,
      guidance_request = excluded.guidance_request, improvement_plan = excluded.improvement_plan;
  return null;
end $$;

-- The only way to finalize a record. The score is computed here; clients never send scores.
create or replace function submit_sadhana(p_date date) returns text
language plpgsql security definer set search_path = public as $$
declare d daily_sadhana; s daily_sadhana_scores; guide text; lead uuid;
begin
  select * into d from daily_sadhana where devotee_id = auth.uid() and sadhana_date = p_date for update;
  if not found then raise exception 'No draft for this date'; end if;
  if d.status = 'submitted' then
    return _deny('sadhana.submit', d.id::text, 'A final submission already exists for this date.', d.temple_id);
  end if;
  if d.wake_time is null or d.mangala_arati is null or d.sb_class is null then raise exception 'Wake-up time, Mangala Arati and SB class are required'; end if;
  s := compute_score(d.id, rule_version_for(d.temple_id, d.sadhana_date));
  if s.rule_version_id is null then raise exception 'Your temple has no scoring rules for this date yet. Please ask your temple president.'; end if;
  insert into daily_sadhana_scores select s.*;
  update daily_sadhana set status = 'submitted', submitted_at = now(), submitted_by = auth.uid() where id = d.id;
  insert into audit_logs(actor_id, temple_id, action, target, detail)
    values (auth.uid(), d.temple_id, 'sadhana.submit', auth.uid()::text || '|' || p_date,
            to_jsonb(format('Submitted with standard score %s (+%s additional)', s.standard_total, s.additional_score)));
  perform _notify(auth.uid(), 'submitted', format('Sadhana for %s submitted. Score %s/100.', p_date, s.standard_total), 'calendar');
  select guidance_request into guide from sadhana_reflections where sadhana_id = d.id;
  lead := _leader_of(auth.uid());
  if nullif(guide, '') is not null and lead is not null then
    perform _notify(lead, 'guidance-request', format('%s asked for guidance (%s).', _name(auth.uid()), p_date), 'guidance');
  end if;
  return null;
end $$;

create or replace function request_correction(p_date date, p_reason text, p_proposed jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare d daily_sadhana; lead uuid;
begin
  select * into d from daily_sadhana where devotee_id = auth.uid() and sadhana_date = p_date;
  if not found or d.status <> 'submitted' then raise exception 'Only submitted records need a correction request.'; end if;
  if exists (select 1 from correction_requests where sadhana_id = d.id and status = 'pending') then
    raise exception 'A correction request for this date is already pending.';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Please give a reason for the correction.'; end if;
  insert into correction_requests(sadhana_id, devotee_id, reason, proposed) values (d.id, auth.uid(), p_reason, coalesce(p_proposed, '{}'::jsonb));
  lead := _leader_of(auth.uid());
  if lead is not null then
    perform _notify(lead, 'correction', format('%s requested a correction for %s.', _name(auth.uid()), p_date), 'corrections');
  end if;
  perform _audit('correction.request', auth.uid()::text || '|' || p_date, p_reason, d.temple_id);
end $$;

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
-- App API: guidance, notifications, profile
-- ============================================================================
create or replace function send_feedback(p_to uuid, p_text text, p_kind feedback_kind) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); ok boolean;
begin
  if length(btrim(coalesce(p_text, ''))) = 0 then raise exception 'Please write a message.'; end if;
  ok := coalesce(p_to <> me and can_view_devotee(p_to), false) or coalesce(p_to = _leader_of(me), false);
  if not ok then return _deny('guidance.send', p_to::text, 'You can only message people in your reporting line.'); end if;
  insert into leader_feedback(from_user, to_user, kind, body) values (me, p_to, p_kind, p_text);
  perform _notify(p_to, case when p_kind = 'question' then 'guidance-request' else 'guidance' end,
                  case when p_kind = 'question' then format('%s sent you a question.', _name(me)) else format('New %s from %s.', p_kind, _name(me)) end, 'guidance');
  perform _audit('guidance.send', p_to::text, p_kind::text);
  return null;
end $$;

create or replace function mark_notifications_read(p_id uuid default null) returns void
language sql set search_path = public as $$
  update notifications set read_at = now() where user_id = auth.uid() and read_at is null and (p_id is null or id = p_id);
$$;

create or replace function update_targets(p_rounds int, p_read_minutes int) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into sadhana_targets(devotee_id, rounds, read_minutes, valid_from, created_by)
    values (auth.uid(), p_rounds, p_read_minutes, (now() at time zone 'Asia/Kolkata')::date, auth.uid())
    on conflict (devotee_id, valid_from) do update set rounds = excluded.rounds, read_minutes = excluded.read_minutes;
  perform _audit('profile.update', auth.uid()::text, format('Targets: %s rounds, %s min', p_rounds, p_read_minutes));
end $$;

create or replace function update_prefs(p_prefs jsonb) returns void
language sql security definer set search_path = public as $$
  update devotee_profiles set
    reminder_time   = case when p_prefs ? 'reminder' then nullif(p_prefs ->> 'reminder', '')::time else reminder_time end,
    weekly_summary  = case when p_prefs ? 'weekly' then (p_prefs ->> 'weekly')::boolean else weekly_summary end,
    monthly_summary = case when p_prefs ? 'monthly' then (p_prefs ->> 'monthly')::boolean else monthly_summary end,
    preferred_lang  = case when p_prefs ? 'lang' then p_prefs ->> 'lang' else preferred_lang end
  where user_id = auth.uid();
$$;

create or replace function log_event(p_action text, p_target text, p_detail text) returns void
language sql security definer set search_path = public as $$
  select _audit(left(p_action, 80), left(p_target, 200), left(p_detail, 1000));
$$;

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

create or replace function review_invite(p_id uuid, p_approve boolean) returns text
language plpgsql security definer set search_path = public as $$
declare inv invites;
begin
  select * into inv from invites where id = p_id for update;
  if not found or inv.status <> 'pending' then raise exception 'This invitation was already reviewed.'; end if;
  if not _is_temple_admin(inv.temple_id) then
    return _deny('invite.review', p_id::text, 'Only the temple president or a platform administrator can do this.', inv.temple_id);
  end if;
  update invites set status = case when p_approve then 'approved' else 'declined' end, reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
  perform _audit(case when p_approve then 'invite.approve' else 'invite.decline' end, coalesce(inv.email::text, inv.mobile), inv.full_name, inv.temple_id);
  return null;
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

-- Platform administrators create a temple with default scoring rules and invite its president.
create or replace function create_temple(p_name text, p_city text, p_president_name text, p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare t uuid; rid uuid;
begin
  if not has_role('platform_admin') then
    return _deny('temple.create', p_name, 'Only platform administrators can create temples.');
  end if;
  if nullif(btrim(p_email), '') is null then raise exception 'Please give the president''s email so they can sign in.'; end if;
  insert into temples(name, city, created_by) values (btrim(p_name), nullif(btrim(p_city), ''), auth.uid()) returning id into t;
  insert into sadhana_scoring_rules(temple_id, created_by) values (t, auth.uid()) returning id into rid;
  insert into scoring_rule_versions(rule_id, effective_from, created_by) values (rid, (now() at time zone 'Asia/Kolkata')::date, auth.uid());
  insert into invites(temple_id, leader_id, role, full_name, email, status, created_by, reviewed_by, reviewed_at)
    values (t, null, 'temple_president', btrim(p_president_name), lower(btrim(p_email)), 'approved', auth.uid(), auth.uid(), now());
  perform _audit('temple.create', t::text, format('%s; president %s', p_name, p_president_name), t);
  return null;
exception
  when unique_violation then raise exception 'There is already an open invitation for that email.';
end $$;

-- The first platform administrator. Run once from the SQL editor (see docs/SUPABASE_SETUP.md).
create or replace function bootstrap_admin(p_name text, p_email text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from user_roles where role = 'platform_admin') or exists (select 1 from invites where role = 'platform_admin' and status = 'approved') then
    raise exception 'A platform administrator already exists.';
  end if;
  insert into invites(temple_id, role, full_name, email, status, reviewed_at) values (null, 'platform_admin', btrim(p_name), lower(btrim(p_email)), 'approved', now());
  return format('Done. %s can now sign in to SadhanaSetu with %s.', p_name, lower(btrim(p_email)));
end $$;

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
create trigger trg_apply_pending_imports after update of claimed_at on invites
  for each row when (old.claimed_at is null and new.claimed_at is not null and new.claimed_by is not null)
  execute function apply_pending_imports();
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

-- ============================================================================
-- Privileges: the app (role "authenticated") may call only the App API functions.
-- ============================================================================
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke execute on all functions in schema public from public, anon, authenticated;
-- Signed-in users may reach the tables, and row-level security (above) decides which rows.
-- Older Supabase projects granted this by default; newer ones don't, so it is granted here.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function
  claim_invite(), app_snapshot(), save_draft(jsonb), submit_sadhana(date), request_correction(date, text, jsonb),
  review_correction(uuid, boolean, text), send_feedback(uuid, text, feedback_kind), mark_notifications_read(uuid),
  update_targets(int, int), update_prefs(jsonb), log_event(text, text, text), create_invite(jsonb), review_invite(uuid, boolean),
  reassign_leader(uuid, uuid), set_user_active(uuid, boolean), add_rule_version(jsonb), update_temple(uuid, jsonb),
  create_temple(text, text, text, text), import_sadhana(uuid, jsonb),
  save_announcement(uuid, text, text, boolean), delete_announcement(uuid)
  to authenticated;
-- Policies and invoker functions call these helpers, so signed-in users need to execute them.
grant execute on function has_role(role_code, uuid), my_temple(), reports_to(uuid, uuid), can_view_devotee(uuid), can_view_reflection(uuid), can_announce(uuid),
  _entry_json(uuid, boolean), _hm(time), _ts(timestamptz), _deny(text, text, text, uuid) to authenticated;

-- Mobile + PIN sign-in and bulk onboarding.
revoke all on login_pins from anon, authenticated;
revoke execute on function norm_mobile(text), _pin_problem(text), _set_pin(uuid, text, boolean), pin_login(text, text), finish_pin_login(),
  my_pin_status(), set_my_pin(text, text), set_member_pin(uuid, text), import_people(uuid, jsonb, jsonb, boolean) from public;
-- PIN sign-in starts before the person is signed in, so the public (anon) key may call it.
grant usage on schema public to anon;
grant execute on function pin_login(text, text) to anon, authenticated;
grant execute on function finish_pin_login(), my_pin_status(), set_my_pin(text, text), set_member_pin(uuid, text),
  import_people(uuid, jsonb, jsonb, boolean), norm_mobile(text), _pin_problem(text) to authenticated;


-- ============================================================================
-- Self sign-up: a devotee asks to join a temple; the temple president approves
-- ============================================================================
-- A sign-up creates a real account straight away (so the person can sign in with their mobile
-- and PIN) but it is "pending": no temple, no role, no reporting leader. Every temple-scoped rule
-- (my_temple(), has_role(), can_view_devotee()) therefore gives a pending person nothing but their
-- own profile. When the president approves, they choose the reporting leader and the person joins
-- the temple. When live sign-in moves to SMS codes, only how the account is signed in to changes.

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
    elsif (new.group_id, new.group_pinned) is distinct from (old.group_id, old.group_pinned) and not can_manage_temple(old.temple_id) then
      raise exception 'Congregation groups can only be changed by the temple president.';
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

revoke execute on function set_coordinator(uuid, boolean), _is_temple_head(uuid), _shielded(uuid, uuid, boolean) from public, anon;
revoke execute on function _is_temple_head(uuid), _shielded(uuid, uuid, boolean) from authenticated;
grant execute on function set_coordinator(uuid, boolean), is_coordinator(uuid), can_manage_temple(uuid) to authenticated;

commit;

-- Ask the Supabase API to pick up the new functions straight away.
notify pgrst, 'reload schema';

-- ============================================================================
-- Lifetime chanting (6 Dec 2026): every round a devotee has chanted, on all submitted days
-- ============================================================================
-- The app only loads the last 400 days of records, so the "rounds chanted to date" figure on the
-- personal dashboard is added up here. It runs with the caller's rights, so row-level security
-- decides whose records count: yourself, and the people you may already see (your reporting line,
-- or your whole temple for the temple president). Anyone else gets null.
create or replace function lifetime_chanting(p_user uuid default null) returns jsonb
language sql stable security invoker set search_path = public as $$
  select case when can_view_devotee(coalesce(p_user, auth.uid())) then (
    select jsonb_build_object(
      'rounds', coalesce(sum(c.rounds_before_10 + c.rounds_10_to_18 + c.rounds_18_to_21 + c.rounds_after_21), 0),
      'days', count(d.id),
      'first', min(d.sadhana_date))
    from daily_sadhana d left join chanting_details c on c.sadhana_id = d.id
    where d.devotee_id = coalesce(p_user, auth.uid()) and d.status = 'submitted')
  end;
$$;
revoke execute on function lifetime_chanting(uuid) from public, anon;
grant execute on function lifetime_chanting(uuid) to authenticated;
