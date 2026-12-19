-- Meal-planning partners: two accounts pair up, see each other's planned meals
-- and four shared goals, and can put planned meals on each other's plan.
--
-- A pair is two symmetric partner_links rows, one per member, so "who is my
-- partner" is a primary-key lookup and "at most one partner" is the primary
-- key plus the unique partner_id. Only the functions below write a pair, always
-- both rows in one transaction. An invite is a link the inviter passes on; the
-- other person accepts it signed in to their own account.
--
-- A plan added by a partner is an ordinary planned meal of its owner, and only
-- the owner's confirm_planned_meal logs it. The copy keeps a mark saying its
-- text is another person's (see "whose text it is").
--
-- Only the server (service role) touches the new tables, the same pattern as
-- 20261206120000_planned_meals.sql.
--
-- Release order: apply before the code deploys. deleteAllUserData calls
-- disconnect_partner and deletes from partner_invites, so without this
-- migration account deletion fails. The code running before that deploy keeps
-- working: the four functions it calls that are re-created here keep their
-- signatures, and the one new key they read is optional.

-- ---------- partner_links ----------

create table if not exists public.partner_links (
    user_id uuid primary key references auth.users(id) on delete cascade,
    partner_id uuid not null unique references auth.users(id) on delete cascade,
    -- What user_id sees the partner called. user_id can change it.
    partner_name text not null check (char_length(partner_name) between 1 and 40),
    created_at timestamptz not null default now(),
    -- Null until user_id has opened /partner after the pairing.
    seen_at timestamptz null,
    check (user_id <> partner_id)
);

-- ---------- partner_invites ----------

-- One live invite per account: creating another replaces the row. Only
-- hashSecret(raw) (src/token-hash.ts) is stored, never the token itself. The
-- hourly sweep (src/oauth-cleanup.ts) deletes expired rows.
create table if not exists public.partner_invites (
    inviter_id uuid primary key references auth.users(id) on delete cascade,
    token_hash text not null unique,
    inviter_name text not null check (char_length(inviter_name) between 1 and 40),
    created_at timestamptz not null default now(),
    expires_at timestamptz not null
);

create index if not exists partner_invites_expires_at_idx
    on public.partner_invites (expires_at);

-- ---------- planned_meals.planned_by ----------

-- The current partner, when they added the plan; null when the owner did, or
-- when that pairing has ended.
alter table public.planned_meals
    add column if not exists planned_by uuid null
        references auth.users(id) on delete set null;

-- Whether a partner added it, a former one included. planned_by is cleared when
-- the pair ends, but the text is still another person's: this is what keeps it
-- quoted in tool results and defused in the export. It names nobody.
alter table public.planned_meals
    add column if not exists added_by_partner boolean not null default false;

create index if not exists idx_planned_meals_planned_by
    on public.planned_meals (planned_by)
    where planned_by is not null;

-- ---------- whose text it is ----------

-- The same mark on what is copied from such a plan: the meal it is confirmed
-- as, a saved meal made from that meal, and meals logged from the saved meal.
-- Set on insert only. An edit never clears it: the original ingredients can
-- outlive a new description.
alter table public.meals
    add column if not exists added_by_partner boolean not null default false;

alter table public.saved_meals
    add column if not exists added_by_partner boolean not null default false;

-- A plan its owner made from a saved meal with that mark. Not added_by_partner,
-- which says the partner put it on the plan.
alter table public.planned_meals
    add column if not exists partner_text boolean not null default false;

-- ---------- row level security and grants ----------

alter table public.partner_links enable row level security;
alter table public.partner_invites enable row level security;

revoke all on table public.partner_links from anon, authenticated;
revoke all on table public.partner_invites from anon, authenticated;

grant all on table public.partner_links to service_role;
grant all on table public.partner_invites to service_role;

-- ---------- functions ----------
--
-- Two kinds of lock keep a pair whole:
--   * accept_partner_invite creates rows, so there is nothing to lock yet: it
--     takes one advisory lock per member, in ascending key order, so crossing
--     accepts queue instead of deadlocking. create_partner_invite takes its
--     caller's, so nobody is left with both a partner and an open invite.
--   * everything that relies on or ends an existing pair locks both of its
--     rows in user_id order (lock_partner_link), and holds them to commit. A
--     disconnect and a partner insert therefore run one after the other.

-- Locks the caller's pair and returns the partner, or null when there is none.
-- The partner comes from the locked rows themselves: a separate read after the
-- lock could see a newer pair that this transaction does not hold. For the same
-- reason it tries again when the pair it waited for ended and the caller has
-- paired anew meanwhile.
create or replace function public.lock_partner_link(p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_link public.partner_links%rowtype;
    v_partner uuid;
begin
    loop
        for v_link in
            select *
            from public.partner_links
            where user_id = p_user_id
               or partner_id = p_user_id
            order by user_id
            for update
        loop
            if v_link.user_id = p_user_id then
                v_partner := v_link.partner_id;
            end if;
        end loop;

        exit when v_partner is not null or not exists (
            select 1 from public.partner_links where user_id = p_user_id
        );
    end loop;

    return v_partner;
end;
$$;

-- Creates the caller's invite, replacing any earlier one. Returns 'ok', or
-- 'already_paired' with nothing written. Under the lock accept_partner_invite
-- takes, so an accept of the earlier invite is either seen here or finds it
-- replaced.
create or replace function public.create_partner_invite(
    p_user_id uuid,
    p_token_hash text,
    p_name text,
    p_expires_at timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('accept_partner_invite'),
        pg_catalog.hashtext(p_user_id::text)
    );

    if exists (
        select 1 from public.partner_links
        where user_id = p_user_id or partner_id = p_user_id
    ) then
        return 'already_paired';
    end if;

    insert into public.partner_invites (
        inviter_id, token_hash, inviter_name, created_at, expires_at
    )
    values (p_user_id, p_token_hash, p_name, now(), p_expires_at)
    on conflict (inviter_id) do update
    set token_hash = excluded.token_hash,
        inviter_name = excluded.inviter_name,
        created_at = excluded.created_at,
        expires_at = excluded.expires_at;

    return 'ok';
end;
$$;

-- Returns 'ok', 'invalid' (unknown, used, replaced or expired invite, or an
-- inviter who has since paired: the caller is not told which), 'own' or
-- 'already_paired' (the caller has a partner). p_name is what the inviter
-- will see the caller called.
create or replace function public.accept_partner_invite(
    p_token_hash text,
    p_user_id uuid,
    p_name text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_inviter uuid;
    v_inviter_name text;
    v_key_a integer;
    v_key_b integer;
begin
    select i.inviter_id into v_inviter
    from public.partner_invites i
    where i.token_hash = p_token_hash
      and i.expires_at > pg_catalog.clock_timestamp();

    if v_inviter is null then
        return 'invalid';
    end if;
    if v_inviter = p_user_id then
        return 'own';
    end if;

    -- Ordered by the lock keys themselves, not by uuid: two uuids can hash to
    -- one key, and only the key order decides whether two calls can deadlock.
    v_key_a := pg_catalog.hashtext(v_inviter::text);
    v_key_b := pg_catalog.hashtext(p_user_id::text);
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('accept_partner_invite'), least(v_key_a, v_key_b)
    );
    perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtext('accept_partner_invite'), greatest(v_key_a, v_key_b)
    );

    -- Everything is checked again under the locks. The caller's own pairing
    -- comes first: of two people accepting each other's invites at once, the
    -- second finds the invite gone and itself paired.
    if exists (
        select 1 from public.partner_links
        where user_id = p_user_id or partner_id = p_user_id
    ) then
        return 'already_paired';
    end if;

    select i.inviter_name into v_inviter_name
    from public.partner_invites i
    where i.token_hash = p_token_hash
      and i.inviter_id = v_inviter
      and i.expires_at > pg_catalog.clock_timestamp()
    for update;

    if v_inviter_name is null then
        return 'invalid';
    end if;

    if exists (
        select 1 from public.partner_links
        where user_id = v_inviter or partner_id = v_inviter
    ) then
        return 'invalid';
    end if;

    insert into public.partner_links (user_id, partner_id, partner_name, seen_at)
    values
        (p_user_id, v_inviter, v_inviter_name, now()),
        (v_inviter, p_user_id, p_name, null);

    delete from public.partner_invites
    where inviter_id in (p_user_id, v_inviter);

    return 'ok';
end;
$$;

-- p_since is the created_at of the pairing the caller means, so a request about
-- an earlier partner cannot end the current one; null ends whichever there is
-- (account deletion). Returns 'ok', 'none' (no pair) or 'changed' (another
-- pairing than p_since); only 'ok' changes anything. The plans each added for
-- the other stay on the owner's plan and become the owner's own;
-- added_by_partner still says their text was written by someone else.
create or replace function public.disconnect_partner(
    p_user_id uuid,
    p_since timestamptz
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_partner uuid;
begin
    v_partner := public.lock_partner_link(p_user_id);
    if v_partner is null then
        return 'none';
    end if;

    if p_since is not null and not exists (
        select 1 from public.partner_links
        where user_id = p_user_id and created_at = p_since
    ) then
        return 'changed';
    end if;

    delete from public.partner_links
    where user_id in (p_user_id, v_partner);

    -- None can be open while paired; a link made before must not pair anyone
    -- with either account after this.
    delete from public.partner_invites
    where inviter_id in (p_user_id, v_partner);

    update public.planned_meals
    set planned_by = null
    where (user_id = p_user_id and planned_by = v_partner)
       or (user_id = v_partner and planned_by = p_user_id);

    return 'ok';
end;
$$;

-- Changes what the caller sees the partner called, in the pairing p_since
-- names. Returns 'ok', 'none' or 'changed', as disconnect_partner.
create or replace function public.rename_partner(
    p_user_id uuid,
    p_since timestamptz,
    p_name text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_partner uuid;
begin
    v_partner := public.lock_partner_link(p_user_id);
    if v_partner is null then
        return 'none';
    end if;

    update public.partner_links
    set partner_name = p_name
    where user_id = p_user_id and created_at = p_since;

    return case when found then 'ok' else 'changed' end;
end;
$$;

-- Plans a meal for the caller's partner and, when p_own is given, for the
-- caller too: both or neither. Returns {"own": row or null, "partner": row}.
--
-- p_partner_id is the partner the meal was prepared for (its time was resolved
-- in their timezone). When the caller has since disconnected, or paired with
-- someone else, nothing is written.
--
-- Raises (SQLSTATE P0001, read by src/db/partners.ts) 'no_partner',
-- 'planned_meal_limit' (the caller's own plan is full) or
-- 'partner_planned_meal_limit'. The cap is insert_planned_meal's: it counts
-- under a per-user lock. Its locks cannot deadlock here, because two calls
-- that would take both members' locks first queue on the pair's rows.
create or replace function public.insert_partner_planned_meals(
    p_user_id uuid,
    p_partner_id uuid,
    p_own jsonb,
    p_own_items jsonb,
    p_partner jsonb,
    p_partner_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_partner uuid;
    v_own jsonb;
    v_inserted jsonb;
    v_planned public.planned_meals%rowtype;
begin
    v_partner := public.lock_partner_link(p_user_id);
    if v_partner is distinct from p_partner_id or v_partner is null then
        raise exception using
            errcode = 'P0001',
            message = 'no_partner',
            detail = 'This user is not paired with that meal-planning partner.';
    end if;

    if p_own is not null and jsonb_typeof(p_own) = 'object' then
        v_own := public.insert_planned_meal(
            p_user_id, p_own, coalesce(p_own_items, '[]'::jsonb)
        );
    end if;

    begin
        -- Notes are private to their writer, and a saved meal belongs to one
        -- account, so neither ever reaches the partner's copy.
        v_inserted := public.insert_planned_meal(
            v_partner,
            p_partner || '{"notes": null, "saved_meal_id": null}'::jsonb,
            coalesce(p_partner_items, '[]'::jsonb)
        );
    exception when sqlstate 'P0001' then
        if sqlerrm = 'planned_meal_limit' then
            raise exception using
                errcode = 'P0001',
                message = 'partner_planned_meal_limit',
                detail = 'The partner already holds the most planned meals allowed.';
        end if;
        raise;
    end;

    update public.planned_meals
    set planned_by = p_user_id,
        added_by_partner = true
    where id = (v_inserted->>'id')::uuid
    returning * into v_planned;

    return jsonb_build_object('own', v_own, 'partner', to_jsonb(v_planned));
end;
$$;

-- Deletes a plan the caller put on their current partner's plan and returns
-- it; null when there is no such plan (confirmed, deleted, or not the
-- caller's). The owner may have added notes since, so those are left out.
create or replace function public.delete_partner_planned_meal(
    p_user_id uuid,
    p_planned_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_partner uuid;
    v_planned public.planned_meals%rowtype;
begin
    v_partner := public.lock_partner_link(p_user_id);
    if v_partner is null then
        return null;
    end if;

    delete from public.planned_meals
    where id = p_planned_id
      and user_id = v_partner
      and planned_by = p_user_id
    returning * into v_planned;

    if not found then
        return null;
    end if;

    return to_jsonb(v_planned) - 'notes' - 'saved_meal_id';
end;
$$;

-- ---------- carrying the mark ----------
--
-- Re-created with the same signatures and return shapes as before
-- (20261024120000_sodium.sql, 20261207120000_planned_meals_limit.sql and
-- 20261206120000_planned_meals.sql); all that changes is the mark. Where the
-- source row is at hand the mark is read from it, not from the caller.

-- From the saved meal it was logged from, or from confirm_planned_meal.
create or replace function public.insert_meal_with_items(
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
    v_meal public.meals%rowtype;
begin
    insert into public.meals (
        user_id, logged_at, meal_type, description, calories, protein_g,
        carbs_g, fat_g, saturated_fat_g, trans_fat_g, fiber_g, sugar_g,
        added_sugar_g, alcohol_g, caffeine_mg, sodium_mg, notes, idempotency_key,
        saved_meal_id, nutrient_sources, source_detail, added_by_partner
    )
    values (
        p_user_id,
        (p_meal->>'logged_at')::timestamptz,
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
        p_meal->>'idempotency_key',
        (p_meal->>'saved_meal_id')::uuid,
        nullif(p_meal->'nutrient_sources', 'null'::jsonb),
        nullif(p_meal->'source_detail', 'null'::jsonb),
        coalesce((p_meal->>'added_by_partner')::boolean, false) or exists (
            select 1 from public.saved_meals s
            where s.id = (p_meal->>'saved_meal_id')::uuid
              and s.user_id = p_user_id
              and s.added_by_partner
        )
    )
    on conflict (user_id, idempotency_key) where idempotency_key is not null
    do nothing
    returning * into v_meal;

    -- No row back means the conflict fired: return the row that already exists.
    if v_meal.id is null then
        select * into v_meal
        from public.meals
        where user_id = p_user_id
          and idempotency_key = p_meal->>'idempotency_key';

        return jsonb_build_object(
            'meal', to_jsonb(v_meal),
            'deduplicated', true
        );
    end if;

    insert into public.meal_items (
        meal_id, user_id, position, name, amount, unit, calories, protein_g,
        carbs_g, fat_g, saturated_fat_g, trans_fat_g, fiber_g, sugar_g,
        added_sugar_g, alcohol_g, caffeine_mg, sodium_mg, nutrient_sources,
        source_detail
    )
    select
        v_meal.id, p_user_id, i.position, i.name, i.amount, i.unit, i.calories,
        i.protein_g, i.carbs_g, i.fat_g, i.saturated_fat_g, i.trans_fat_g,
        i.fiber_g, i.sugar_g, i.added_sugar_g, i.alcohol_g, i.caffeine_mg,
        i.sodium_mg,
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

    return jsonb_build_object(
        'meal', to_jsonb(v_meal),
        'deduplicated', false
    );
end;
$$;

-- p_saved's optional added_by_partner: the meal it is copied from had the mark.
create or replace function public.insert_saved_meal(
    p_user_id uuid,
    p_saved jsonb,
    p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_saved public.saved_meals%rowtype;
begin
    insert into public.saved_meals (
        user_id, name, description, meal_type, calories, protein_g, carbs_g,
        fat_g, saturated_fat_g, trans_fat_g, fiber_g, sugar_g, added_sugar_g,
        alcohol_g, caffeine_mg, sodium_mg, nutrient_sources, source_detail,
        added_by_partner
    )
    values (
        p_user_id,
        p_saved->>'name',
        p_saved->>'description',
        p_saved->>'meal_type',
        (p_saved->>'calories')::integer,
        (p_saved->>'protein_g')::numeric,
        (p_saved->>'carbs_g')::numeric,
        (p_saved->>'fat_g')::numeric,
        (p_saved->>'saturated_fat_g')::numeric,
        (p_saved->>'trans_fat_g')::numeric,
        (p_saved->>'fiber_g')::numeric,
        (p_saved->>'sugar_g')::numeric,
        (p_saved->>'added_sugar_g')::numeric,
        (p_saved->>'alcohol_g')::numeric,
        (p_saved->>'caffeine_mg')::numeric,
        (p_saved->>'sodium_mg')::numeric,
        nullif(p_saved->'nutrient_sources', 'null'::jsonb),
        nullif(p_saved->'source_detail', 'null'::jsonb),
        coalesce((p_saved->>'added_by_partner')::boolean, false)
    )
    returning * into v_saved;

    insert into public.saved_meal_items (
        saved_meal_id, user_id, position, name, amount, unit, calories,
        protein_g, carbs_g, fat_g, saturated_fat_g, trans_fat_g, fiber_g,
        sugar_g, added_sugar_g, alcohol_g, caffeine_mg, sodium_mg,
        nutrient_sources, source_detail
    )
    select
        v_saved.id, p_user_id, i.position, i.name, i.amount, i.unit, i.calories,
        i.protein_g, i.carbs_g, i.fat_g, i.saturated_fat_g, i.trans_fat_g,
        i.fiber_g, i.sugar_g, i.added_sugar_g, i.alcohol_g, i.caffeine_mg,
        i.sodium_mg,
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

    return to_jsonb(v_saved);
end;
$$;

-- From the saved meal it was planned from.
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
        saved_meal_id, nutrient_sources, source_detail, partner_text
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
        nullif(p_meal->'source_detail', 'null'::jsonb),
        exists (
            select 1 from public.saved_meals s
            where s.id = (p_meal->>'saved_meal_id')::uuid
              and s.user_id = p_user_id
              and s.added_by_partner
        )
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

-- As before, except that the meal takes the plan's mark.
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
declare
    v_partner_text boolean;
begin
    delete from public.planned_meals
    where id = p_planned_id
      and user_id = p_user_id
    returning added_by_partner or partner_text into v_partner_text;

    if not found then
        return null;
    end if;

    return public.insert_meal_with_items(
        p_user_id,
        p_meal || jsonb_build_object('added_by_partner', v_partner_text),
        p_items
    );
end;
$$;

-- Internal: only the functions above call it, as their owner.
revoke all on function public.lock_partner_link(uuid)
    from public, anon, authenticated, service_role;
comment on function public.lock_partner_link(uuid) is
    'Locks both rows of a user''s pair and returns the partner. Internal.';

revoke all on function public.accept_partner_invite(text, uuid, text)
    from public, anon, authenticated;
grant execute on function public.accept_partner_invite(text, uuid, text)
    to service_role;
comment on function public.accept_partner_invite(text, uuid, text) is
    'Pairs the caller with the inviter atomically; returns ok, invalid, own or already_paired. Service role only.';

revoke all on function public.create_partner_invite(uuid, text, text, timestamptz)
    from public, anon, authenticated;
grant execute on function public.create_partner_invite(uuid, text, text, timestamptz)
    to service_role;
comment on function public.create_partner_invite(uuid, text, text, timestamptz) is
    'Creates or replaces a user''s invite; returns ok or already_paired. Service role only.';

revoke all on function public.disconnect_partner(uuid, timestamptz)
    from public, anon, authenticated;
grant execute on function public.disconnect_partner(uuid, timestamptz)
    to service_role;
comment on function public.disconnect_partner(uuid, timestamptz) is
    'Ends the pairing created at p_since (any when null) for both members; returns ok, none or changed. Service role only.';

revoke all on function public.rename_partner(uuid, timestamptz, text)
    from public, anon, authenticated;
grant execute on function public.rename_partner(uuid, timestamptz, text)
    to service_role;
comment on function public.rename_partner(uuid, timestamptz, text) is
    'Renames the partner as this user sees them, in the pairing created at p_since; returns ok, none or changed. Service role only.';

revoke all on function public.insert_partner_planned_meals(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
    from public, anon, authenticated;
grant execute on function public.insert_partner_planned_meals(uuid, uuid, jsonb, jsonb, jsonb, jsonb)
    to service_role;
comment on function public.insert_partner_planned_meals(uuid, uuid, jsonb, jsonb, jsonb, jsonb) is
    'Creates a planned meal for the caller''s partner, and optionally the caller, all or nothing. Service role only.';

revoke all on function public.delete_partner_planned_meal(uuid, uuid)
    from public, anon, authenticated;
grant execute on function public.delete_partner_planned_meal(uuid, uuid)
    to service_role;
comment on function public.delete_partner_planned_meal(uuid, uuid) is
    'Deletes a planned meal the caller added to their current partner''s plan. Service role only.';

-- create or replace keeps the grants and comments of the re-created functions;
-- the grants are restated so this file stands on its own.
revoke all on function public.insert_meal_with_items(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.insert_meal_with_items(uuid, jsonb, jsonb) to service_role;
revoke all on function public.insert_saved_meal(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.insert_saved_meal(uuid, jsonb, jsonb) to service_role;
revoke all on function public.insert_planned_meal(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.insert_planned_meal(uuid, jsonb, jsonb) to service_role;
revoke all on function public.confirm_planned_meal(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.confirm_planned_meal(uuid, uuid, jsonb, jsonb) to service_role;
