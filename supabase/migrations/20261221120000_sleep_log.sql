-- Sleep (issue #314). At most one row per user and wake-up date: sleep_date is
-- the local calendar date the user woke up on, a plain date, so changing the
-- profile timezone never moves a night. Main sleep only; naps, stages and
-- scores are not stored. bed_time and wake_time are optional instants.
-- There is no idempotency_key: the unique date is what dedupes a retry.
--
-- Release order: apply to dev before the code reaches `dev`, and to production
-- before it reaches `main` (merging to main deploys). Account deletion and the
-- export read this table as soon as the code boots.
create table if not exists public.sleep_log (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    sleep_date date not null,
    asleep_minutes integer not null
        constraint sleep_log_asleep_minutes_check
        check (asleep_minutes between 1 and 1440),
    bed_time timestamptz,
    wake_time timestamptz,
    notes text,
    created_at timestamptz not null default now(),
    -- A null on either side makes this null, which a check lets through.
    constraint sleep_log_wake_after_bed_check check (wake_time > bed_time),
    -- Its index also serves the reads by user and date.
    constraint sleep_log_user_date_key unique (user_id, sleep_date)
);

alter table public.sleep_log enable row level security;

-- Same own-rows policy as body_measurement_log, scoped to `authenticated` so it
-- never applies to anon (see 20260726130000_restrict_service_role_policies.sql).
create policy "Users manage their own sleep_log"
    on public.sleep_log
    for all
    to authenticated
    using (auth.uid() = user_id)
    with check (auth.uid() = user_id);

grant all on table public.sleep_log to service_role;
