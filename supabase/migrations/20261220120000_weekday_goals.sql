-- Weekday targets for every daily goal, not calories alone (#309). weekday_goals
-- keeps its shape, {"1": {"daily_carbs_g": 350}}: an ISO weekday (Monday 1 to
-- Sunday 7) holding the goals that differ that day. Every schedule the old check
-- accepted passes this one, so no stored row changes.
--
-- Apply before deploying the code that writes the new keys.

-- `defaults` is the row's own goals, in the order of the list below. An override
-- needs a default for the same goal: the value of every other day. A target to
-- reach (calories, protein, carbs, fat, fiber, water) must be above 0 in both
-- places; for a limit, 0 is a real value meaning none at all.
create function public.valid_weekday_goals(schedule jsonb, defaults numeric[])
returns boolean
language sql immutable
set search_path = ''
as $$
    select case
        when schedule is null then true
        when jsonb_typeof(schedule) <> 'object' or schedule = '{}'::jsonb then false
        when exists (
            select 1 from jsonb_each(schedule) as d
            where d.key !~ '^[1-7]$'
               or jsonb_typeof(d.value) <> 'object'
               or d.value = '{}'::jsonb
        ) then false
        else not exists (
            select 1
            from jsonb_each(schedule) as d
            cross join lateral jsonb_each(d.value) as t
            left join (values
                (1, 'daily_calories', true, 20000, 0),
                (2, 'daily_protein_g', true, 9999.99, 2),
                (3, 'daily_carbs_g', true, 9999.99, 2),
                (4, 'daily_fat_g', true, 9999.99, 2),
                (5, 'daily_saturated_fat_g', false, 9999.99, 2),
                (6, 'daily_fiber_g', true, 9999.99, 2),
                (7, 'daily_sugar_g', false, 9999.99, 2),
                (8, 'daily_added_sugar_g', false, 9999.99, 2),
                (9, 'daily_alcohol_g', false, 9999.99, 2),
                (10, 'daily_caffeine_mg', false, 99999.99, 2),
                (11, 'daily_sodium_mg', false, 99999.99, 2),
                (12, 'daily_water_ml', true, 100000, 0)
            ) as goal(n, name, to_reach, top, places) on goal.name = t.key
            where goal.name is null
               or not case
                   when jsonb_typeof(t.value) <> 'number' then false
                   else (t.value)::numeric <= goal.top
                    and (t.value)::numeric = round((t.value)::numeric, goal.places)
                    and case
                        when goal.to_reach then
                            (t.value)::numeric > 0
                            and coalesce(defaults[goal.n], 0) > 0
                        else
                            (t.value)::numeric >= 0
                            and coalesce(defaults[goal.n], -1) >= 0
                    end
               end
        )
    end
$$;

alter table public.nutrition_goals
    drop constraint nutrition_goals_check,
    add constraint nutrition_goals_weekday_goals_check check (
        public.valid_weekday_goals(weekday_goals, array[
            daily_calories, daily_protein_g, daily_carbs_g, daily_fat_g,
            daily_saturated_fat_g, daily_fiber_g, daily_sugar_g,
            daily_added_sugar_g, daily_alcohol_g, daily_caffeine_mg,
            daily_sodium_mg, daily_water_ml
        ]::numeric[])
    );

alter table public.nutrition_goals_history
    drop constraint nutrition_goals_history_check,
    add constraint nutrition_goals_history_weekday_goals_check check (
        public.valid_weekday_goals(weekday_goals, array[
            daily_calories, daily_protein_g, daily_carbs_g, daily_fat_g,
            daily_saturated_fat_g, daily_fiber_g, daily_sugar_g,
            daily_added_sugar_g, daily_alcohol_g, daily_caffeine_mg,
            daily_sodium_mg, daily_water_ml
        ]::numeric[])
    );

drop function public.valid_weekday_goals(jsonb, integer);
