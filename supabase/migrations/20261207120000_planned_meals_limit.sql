-- Planned meals (#267): enforce the per-account cap inside insert_planned_meal.
--
-- plan_meal counts a user's plans and inserts the new one in separate
-- requests, so two concurrent calls could both see 199 and both insert. The
-- count now happens in the insert's own transaction, after a transaction-scoped
-- advisory lock keyed on the user, so concurrent inserts for one user run one
-- at a time and the second sees the first's row. Other users never wait.
--
-- 200 is MAX_PLANNED_MEALS_PER_USER in src/mcp/constants.ts; change both
-- together. Over the cap the function raises 'planned_meal_limit' (SQLSTATE
-- P0001), which src/db/planned-meals.ts turns into PlannedMealLimitError.
--
-- A separate migration with the identical signature, because
-- 20261206120000_planned_meals.sql may already be applied.

create or replace function public.insert_planned_meal(
    p_user_id uuid,
    p_meal jsonb,
    p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_planned public.planned_meals%rowtype;
    v_count integer;
begin
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('insert_planned_meal'),
        pg_catalog.hashtext(p_user_id::text)
    );

    select count(*) into v_count
    from public.planned_meals
    where user_id = p_user_id;

    if v_count >= 200 then
        raise exception using
            errcode = 'P0001',
            message = 'planned_meal_limit',
            detail = 'This user already holds the most planned meals allowed.';
    end if;

    insert into public.planned_meals (
        user_id, planned_for, meal_type, description, calories, protein_g,
        carbs_g, fat_g, saturated_fat_g, trans_fat_g, fiber_g, sugar_g,
        added_sugar_g, alcohol_g, caffeine_mg, sodium_mg, notes,
        saved_meal_id, nutrient_sources, source_detail
    )
    values (
        p_user_id,
        (p_meal->>'planned_for')::timestamptz,
        p_meal->>'meal_type',
        p_meal->>'description',
        (p_meal->>'calories')::integer,
        (p_meal->>'protein_g')::numeric,
        (p_meal->>'carbs_g')::numeric,
        (p_meal->>'fat_g')::numeric,
        (p_meal->>'saturated_fat_g')::numeric,
        (p_meal->>'trans_fat_g')::numeric,
        (p_meal->>'fiber_g')::numeric,
        (p_meal->>'sugar_g')::numeric,
        (p_meal->>'added_sugar_g')::numeric,
        (p_meal->>'alcohol_g')::numeric,
        (p_meal->>'caffeine_mg')::numeric,
        (p_meal->>'sodium_mg')::numeric,
        p_meal->>'notes',
        (p_meal->>'saved_meal_id')::uuid,
        nullif(p_meal->'nutrient_sources', 'null'::jsonb),
        nullif(p_meal->'source_detail', 'null'::jsonb)
    )
    returning * into v_planned;

    insert into public.planned_meal_items (
        planned_meal_id, user_id, position, name, amount, unit, calories,
        protein_g, carbs_g, fat_g, saturated_fat_g, trans_fat_g, fiber_g,
        sugar_g, added_sugar_g, alcohol_g, caffeine_mg, sodium_mg,
        nutrient_sources, source_detail
    )
    select
        v_planned.id, p_user_id, i.position, i.name, i.amount, i.unit,
        i.calories, i.protein_g, i.carbs_g, i.fat_g, i.saturated_fat_g,
        i.trans_fat_g, i.fiber_g, i.sugar_g, i.added_sugar_g, i.alcohol_g,
        i.caffeine_mg, i.sodium_mg,
        nullif(i.nutrient_sources, 'null'::jsonb),
        nullif(i.source_detail, 'null'::jsonb)
    from jsonb_to_recordset(p_items) as i(
        position smallint,
        name text,
        amount numeric,
        unit text,
        calories numeric,
        protein_g numeric,
        carbs_g numeric,
        fat_g numeric,
        saturated_fat_g numeric,
        trans_fat_g numeric,
        fiber_g numeric,
        sugar_g numeric,
        added_sugar_g numeric,
        alcohol_g numeric,
        caffeine_mg numeric,
        sodium_mg numeric,
        nutrient_sources jsonb,
        source_detail jsonb
    );

    return to_jsonb(v_planned);
end;
$$;

-- create or replace keeps the grants and comment, but restate them so this
-- file stands on its own.
revoke all on function public.insert_planned_meal(uuid, jsonb, jsonb)
    from public, anon, authenticated;
grant execute on function public.insert_planned_meal(uuid, jsonb, jsonb)
    to service_role;
comment on function public.insert_planned_meal(uuid, jsonb, jsonb) is
    'Creates a planned meal and its ingredients atomically, refusing with planned_meal_limit once the user holds 200. Service role only.';
