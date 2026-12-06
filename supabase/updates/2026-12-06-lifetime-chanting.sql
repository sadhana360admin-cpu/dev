-- SadhanaSetu database update, 6 Dec 2026: lifetime chanting total.
-- Adds the database function behind "Rounds chanted to date" on the personal dashboard.
-- For a database set up before this date. Paste the whole file into the Supabase SQL Editor and click Run.
-- Safe to run more than once.
begin;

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

commit;

notify pgrst, 'reload schema';
