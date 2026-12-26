-- Apply before deploying the readers, export and account deletion changes.
create table public.personal_api_keys (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    name text not null check (char_length(btrim(name)) between 1 and 60),
    token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
    last_four text not null check (char_length(last_four) = 4),
    scope text not null check (scope = 'days:read'),
    created_at timestamptz not null default now(),
    last_used_at timestamptz,
    expires_at timestamptz not null default (now() + interval '168 hours')
);
create index personal_api_keys_owner on public.personal_api_keys(user_id, expires_at);
alter table public.personal_api_keys enable row level security;
revoke all on public.personal_api_keys from public, anon, authenticated;
grant select, insert, update, delete on public.personal_api_keys to service_role;

-- Serialize concurrent creates for one owner, including the first key.
-- Empty result means all five slots are occupied. Never return the hash.
create function public.create_personal_api_key(
    p_user_id uuid, p_name text, p_hash text, p_last_four text
) returns table (
    id uuid, name text, last_four text, scope text, created_at timestamptz,
    last_used_at timestamptz, expires_at timestamptz
) language plpgsql security invoker set search_path = '' as $$
begin
    perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 283));
    if (select count(*) from public.personal_api_keys k
        where k.user_id = p_user_id and k.expires_at > clock_timestamp()) >= 5 then
        return;
    end if;
    return query insert into public.personal_api_keys as k
        (user_id, name, token_hash, last_four, scope)
        values (p_user_id, p_name, p_hash, p_last_four, 'days:read')
        returning k.id, k.name, k.last_four, k.scope, k.created_at, k.last_used_at, k.expires_at;
end;
$$;

-- After a successful read lock and recheck the key before releasing data.
create function public.touch_personal_api_key(p_id uuid, p_user_id uuid)
returns text language plpgsql security invoker set search_path = '' as $$
declare
    expiry timestamptz;
    used_at timestamptz;
begin
    select expires_at into expiry from public.personal_api_keys
        where id = p_id and user_id = p_user_id and scope = 'days:read' for update;
    if not found then return 'invalid_key'; end if;
    used_at := clock_timestamp();
    if expiry <= used_at then return 'key_expired'; end if;
    update public.personal_api_keys set
        last_used_at = greatest(last_used_at, used_at),
        expires_at = greatest(expiry, used_at + interval '168 hours')
        where id = p_id;
    return 'ok';
end;
$$;
revoke all on function public.create_personal_api_key(uuid,text,text,text),
    public.touch_personal_api_key(uuid,uuid) from public, anon, authenticated;
grant execute on function public.create_personal_api_key(uuid,text,text,text),
    public.touch_personal_api_key(uuid,uuid) to service_role;
