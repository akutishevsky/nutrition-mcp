create function public.valid_weekday_calories(schedule jsonb, daily integer)
returns boolean
language sql immutable
set search_path = ''
as $$
    select case
        when schedule is null or schedule = '{}'::jsonb then true
        when jsonb_typeof(schedule) <> 'object' or coalesce(daily, 0) <= 0 then false
        else not exists (
            select 1 from jsonb_each(schedule)
            where key !~ '^[1-7]$'
               or jsonb_typeof(value) <> 'number'
               or value::text !~ '^[1-9][0-9]{0,4}$'
               or value > '20000'::jsonb
        )
    end
$$;

alter table public.nutrition_goals
    add column weekday_calories jsonb
    check (public.valid_weekday_calories(weekday_calories, daily_calories));

alter table public.nutrition_goals_history
    add column weekday_calories jsonb
    check (public.valid_weekday_calories(weekday_calories, daily_calories));
