-- Fails when a table in schema public has row level security off. Supabase
-- exposes that schema through its Data API, so such a table may be open to
-- anyone who holds the project's publishable key.
--
-- CI runs this on an empty local database after every migration has applied:
--   supabase db start
--   supabase db query --file scripts/check-migrations.sql
-- `db query` targets the local database unless it is given --remote.
do $$
declare
    v_total int;
    v_open  text;
begin
    -- r: ordinary tables, p: partitioned tables.
    select
        count(*),
        string_agg(c.relname, ', ' order by c.relname)
            filter (where not c.relrowsecurity)
    into v_total, v_open
    from pg_catalog.pg_class c
    where c.relnamespace = 'public'::regnamespace
        and c.relkind in ('r', 'p');

    -- Without this, a run that applied no migrations would pass.
    if v_total = 0 then
        raise exception 'No tables in schema public: the migrations did not run';
    end if;

    if v_open is not null then
        -- `db query` prints the message only, so the fix belongs in it and not
        -- in a HINT.
        raise exception 'Row level security is off in schema public for: %. Add "alter table public.<name> enable row level security;" to the migration that creates it.', v_open;
    end if;
end;
$$;
