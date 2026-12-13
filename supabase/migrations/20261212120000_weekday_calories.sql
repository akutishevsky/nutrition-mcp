create function public.valid_weekday_goals(schedule jsonb, daily integer)
returns boolean
language sql immutable
set search_path = ''
as $$
    select case
        when schedule is null then true
        when schedule = '{}'::jsonb then false
        when jsonb_typeof(schedule) <> 'object' or coalesce(daily, 0) <= 0 then false
        else not exists (
            select 1 from jsonb_each(schedule)
            where key !~ '^[1-7]$'
               or jsonb_typeof(value) <> 'object'
               or jsonb_typeof(value -> 'daily_calories') is distinct from 'number'
               or (value ->> 'daily_calories') !~ '^[1-9][0-9]{0,4}$'
               or (value -> 'daily_calories') > '20000'::jsonb
        )
    end
$$;

alter table public.nutrition_goals
    add column weekday_goals jsonb
    check (public.valid_weekday_goals(weekday_goals, daily_calories));

alter table public.nutrition_goals_history
    add column weekday_goals jsonb
    check (public.valid_weekday_goals(weekday_goals, daily_calories));
