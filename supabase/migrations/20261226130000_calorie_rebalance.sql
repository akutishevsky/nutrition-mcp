-- Optional dated calorie adjustments, private to the goal owner. Saving one
-- does not touch updated_at, weekday_goals or nutrition_goals_history.
-- Apply before the server. Rollback is in supabase/rollback/.
alter table public.nutrition_goals
    add column rebalance jsonb,
    add column rebalance_version uuid not null default gen_random_uuid(),
    add constraint rebalance_shape check (
        rebalance is null or (
            jsonb_typeof(rebalance) = 'object'
            and rebalance ? 'days' and jsonb_typeof(rebalance->'days') = 'object'
        )
    );

-- Only goal writes advance the revision. Logging a meal, syncing activity,
-- changing the profile and recording history are independent of this feature.
create function public.calorie_goal_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
    if current_user not in ('service_role','postgres') and
       new.rebalance is distinct from (case when tg_op='UPDATE' then old.rebalance else null end) then
        raise exception 'Calorie plans require a validated server write';
    end if;
    new.rebalance_version := gen_random_uuid();
    return new;
end;
$$;
create trigger calorie_goal_revision before insert or update on public.nutrition_goals
    for each row execute function public.calorie_goal_revision();

-- One MVCC snapshot, also used in the conditional UPDATE below. Keep rows
-- ordered and timestamps in UTC so a JSON round trip through PostgREST is
-- stable. A single JSON value avoids separate pages of a changing window.
create function public.calorie_rebalance_inputs(
    p_user_id uuid, p_revision uuid, p_today date, p_tz text, p_start date,
    p_start_utc timestamptz, p_day_start_utc timestamptz, p_end_utc timestamptz
) returns jsonb language sql stable security invoker
set search_path = '' set timezone = 'UTC' as $$
    select jsonb_build_object(
        'start', p_start,
        'meals', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', m.id, 'logged_at', m.logged_at, 'calories', m.calories
            ) order by m.logged_at, m.id)
            from public.meals m
            where m.user_id = p_user_id
              and m.logged_at >= p_start_utc
              and m.logged_at < p_end_utc
        ), '[]'::jsonb),
        'activity', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', a.id, 'logged_at', a.logged_at, 'kcal', a.kcal,
                'credit_pct', a.credit_pct, 'source', a.source
            ) order by a.logged_at, a.id)
            from public.active_calories_log a
            where a.user_id = p_user_id
              and a.logged_at >= p_start_utc
              and a.logged_at < p_end_utc
        ), '[]'::jsonb),
        'history', coalesce((
            select jsonb_agg(to_jsonb(h) - 'user_id' - 'id' order by h.effective_at, h.id)
            from public.nutrition_goals_history h
            where h.user_id = p_user_id and p_start < p_today
        ), '[]'::jsonb)
    )
    from public.nutrition_goals g
    where g.user_id = p_user_id and g.rebalance_version = p_revision
      and p_today - p_start between 0 and 6
      and p_start_utc <= p_day_start_utc
      and statement_timestamp() >= p_day_start_utc and statement_timestamp() < p_end_utc
      and coalesce((select timezone from public.profiles where user_id = p_user_id),'UTC') = p_tz;
$$;

-- Lock only this user's goal row first. At READ COMMITTED the following
-- UPDATE gets a fresh statement snapshot after any wait. Apply supplies
-- the exact input rows the server just checked, never a client-sent snapshot.
-- A source write after that snapshot is a later change for review.
create function public.save_calorie_rebalance(
    p_user_id uuid, p_revision uuid, p_today date, p_tz text, p_state jsonb, p_inputs jsonb,
    p_start_utc timestamptz, p_day_start_utc timestamptz, p_end_utc timestamptz
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare
    revision uuid;
begin
    perform 1 from public.nutrition_goals where user_id = p_user_id for update;
    update public.nutrition_goals set rebalance = p_state
    where user_id = p_user_id and rebalance_version = p_revision
      and clock_timestamp() >= p_day_start_utc and clock_timestamp() < p_end_utc
      and coalesce((select timezone from public.profiles where user_id = p_user_id),'UTC') = p_tz
      and (p_inputs is null or p_inputs = public.calorie_rebalance_inputs(
          p_user_id, p_revision, p_today, p_tz, (p_inputs->>'start')::date,
          p_start_utc, p_day_start_utc, p_end_utc
      ))
    returning rebalance_version into revision;
    return revision;
end;
$$;
revoke all on function public.calorie_rebalance_inputs(uuid,uuid,date,text,date,timestamptz,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.calorie_rebalance_inputs(uuid,uuid,date,text,date,timestamptz,timestamptz,timestamptz) to service_role;
revoke all on function public.save_calorie_rebalance(uuid,uuid,date,text,jsonb,jsonb,timestamptz,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.save_calorie_rebalance(uuid,uuid,date,text,jsonb,jsonb,timestamptz,timestamptz,timestamptz) to service_role;
