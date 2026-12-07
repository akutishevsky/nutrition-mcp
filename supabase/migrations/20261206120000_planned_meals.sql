-- Planned meals (#267): a meal put on the calendar ahead of time, kept apart
-- from the meals the user ate.
--
-- Why a table of its own rather than a status column on meals: every reader of
-- meals (totals, goals, trends, patterns, the digest, search, the widgets and
-- web dashboard, export, Apple Health sync, the landing stats, the import
-- duplicate check) would otherwise have to filter planned rows out, and one
-- that missed it would count food nobody ate. Here nothing that reads meals
-- changes: a planned meal reaches meals only when it is confirmed, through
-- confirm_planned_meal below, which moves it in one transaction.
--
-- Only the server (service role) touches the new tables, the same pattern as
-- the saved-meal tables (20261010120000_saved_meals.sql).

-- ---------- planned_meals ----------

create table if not exists public.planned_meals (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    planned_for timestamptz not null,
    meal_type text not null check (meal_type in (
        'breakfast', 'second_breakfast', 'lunch', 'afternoon_snack',
        'dinner', 'supper', 'pre_workout', 'post_workout', 'snack'
    )),
    description text not null,
    calories integer null check (calories >= 0),
    protein_g numeric null check (protein_g >= 0),
    carbs_g numeric null check (carbs_g >= 0),
    fat_g numeric null check (fat_g >= 0),
    saturated_fat_g numeric null check (saturated_fat_g >= 0),
    trans_fat_g numeric null check (trans_fat_g >= 0),
    fiber_g numeric null check (fiber_g >= 0),
    sugar_g numeric null check (sugar_g >= 0),
    added_sugar_g numeric null check (added_sugar_g >= 0),
    alcohol_g numeric null check (alcohol_g >= 0),
    caffeine_mg numeric null check (caffeine_mg >= 0),
    sodium_mg numeric null check (sodium_mg >= 0),
    notes text null,
    -- The saved meal this plan was made from, when there was one. Set null on
    -- delete, as on meals: the plan keeps its own copy of the values.
    saved_meal_id uuid null references public.saved_meals(id) on delete set null,
    nutrient_sources jsonb null
        check (jsonb_typeof(nutrient_sources) = 'object'),
    source_detail jsonb null
        check (jsonb_typeof(source_detail) = 'object'),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists idx_planned_meals_user_planned_for
    on public.planned_meals (user_id, planned_for);

-- ---------- planned_meal_items ----------

create table if not exists public.planned_meal_items (
    id uuid primary key default gen_random_uuid(),
    planned_meal_id uuid not null references public.planned_meals(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    position smallint not null check (position >= 1),
    name text not null check (char_length(name) between 1 and 200),
    amount numeric null check (amount > 0),
    unit text null check (char_length(unit) between 1 and 20),
    calories numeric not null check (calories >= 0),
    protein_g numeric not null check (protein_g >= 0),
    carbs_g numeric not null check (carbs_g >= 0),
    fat_g numeric not null check (fat_g >= 0),
    saturated_fat_g numeric null check (saturated_fat_g >= 0),
    trans_fat_g numeric null check (trans_fat_g >= 0),
    fiber_g numeric null check (fiber_g >= 0),
    sugar_g numeric null check (sugar_g >= 0),
    added_sugar_g numeric null check (added_sugar_g >= 0),
    alcohol_g numeric null check (alcohol_g >= 0),
    caffeine_mg numeric null check (caffeine_mg >= 0),
    sodium_mg numeric null check (sodium_mg >= 0),
    nutrient_sources jsonb null
        check (jsonb_typeof(nutrient_sources) = 'object'),
    source_detail jsonb null
        check (jsonb_typeof(source_detail) = 'object'),
    unique (planned_meal_id, position)
);

create index if not exists idx_planned_meal_items_user
    on public.planned_meal_items (user_id);

-- ---------- row level security and grants ----------

alter table public.planned_meals enable row level security;
alter table public.planned_meal_items enable row level security;

revoke all on table public.planned_meals from anon, authenticated;
revoke all on table public.planned_meal_items from anon, authenticated;

grant all on table public.planned_meals to service_role;
grant all on table public.planned_meal_items to service_role;

-- ---------- write functions ----------
--
-- They trust their input, like the saved-meal functions: the values were
-- validated, summed and labelled in TypeScript, where the tests are.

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
begin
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

-- The meal goes through insert_meal_with_items so it is written exactly as
-- log_meal writes one, idempotency key included.
--
-- The delete comes first and doubles as the lock: a second confirm of the same
-- plan waits for the first to commit, then finds no row and returns SQL null,
-- so a plan is never logged twice. Null also when this user has no planned
-- meal with p_planned_id. When p_meal's idempotency key matches a meal already
-- logged, insert_meal_with_items returns that meal with deduplicated = true;
-- the plan is still removed, since the meal it stood for is in the log.
create or replace function public.confirm_planned_meal(
    p_user_id uuid,
    p_planned_id uuid,
    p_meal jsonb,
    p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    delete from public.planned_meals
    where id = p_planned_id
      and user_id = p_user_id;

    if not found then
        return null;
    end if;

    return public.insert_meal_with_items(p_user_id, p_meal, p_items);
end;
$$;

revoke all on function public.insert_planned_meal(uuid, jsonb, jsonb)
    from public, anon, authenticated;
grant execute on function public.insert_planned_meal(uuid, jsonb, jsonb)
    to service_role;
comment on function public.insert_planned_meal(uuid, jsonb, jsonb) is
    'Creates a planned meal and its ingredients atomically. Service role only.';

revoke all on function public.confirm_planned_meal(uuid, uuid, jsonb, jsonb)
    from public, anon, authenticated;
grant execute on function public.confirm_planned_meal(uuid, uuid, jsonb, jsonb)
    to service_role;
comment on function public.confirm_planned_meal(uuid, uuid, jsonb, jsonb) is
    'Moves a planned meal into meals atomically; null when the plan is not this user''s or is already gone. Service role only.';
