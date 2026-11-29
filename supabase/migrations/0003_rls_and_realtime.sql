-- =============================================================================
-- OmessengeR 2.0 — RLS, Realtime publication and defence-in-depth
--
-- Authorization model: ALL data access goes through the Edge Function, which
-- holds the service-role key as a SERVER-ONLY secret. RLS is ENABLED on every
-- sensitive table and no anon/authenticated policy grants access, so even a
-- leaked publishable (anon) key cannot read a single row directly over
-- PostgREST. The service role bypasses RLS by design and every privileged
-- operation performs an explicit authorization check in code.
-- =============================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'users', 'messages', 'group_messages', 'groups', 'group_members',
    'follows', 'device_identity', 'typing_indicators', 'broadcasts',
    'audit_logs', 'reports', 'om_file_settings', 'om_file_attachments',
    'om_rate_limits'
  ] loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists om_deny_direct on public.%I', t);
      execute format(
        'create policy om_deny_direct on public.%I for all to anon, authenticated using (false) with check (false)',
        t
      );
      execute format('revoke all on public.%I from anon, authenticated', t);
      execute format('grant all on public.%I to service_role', t);
    end if;
  end loop;
end $$;

-- Storage: even if a client obtains the publishable key, it cannot list,
-- read, upload, update or delete objects in the private bucket.
drop policy if exists om_files_deny_direct on storage.objects;
create policy om_files_deny_direct on storage.objects
  for all to anon, authenticated
  using (bucket_id = 'omessenger-files' and false)
  with check (bucket_id = 'omessenger-files' and false);

-- Optional DB-backed rate limiter (atomic, works across Edge Function
-- isolates). The Edge Function currently uses its in-process limiter and can
-- be switched to this RPC by calling public.om_rate_limit.
create table if not exists public.om_rate_limits (
  key          text primary key,
  window_start timestamptz not null default now(),
  count        integer not null default 0
);
-- This table is created after the loop above, so apply its restrictive RLS here.
alter table public.om_rate_limits enable row level security;
drop policy if exists om_deny_direct on public.om_rate_limits;
create policy om_deny_direct on public.om_rate_limits
  for all to anon, authenticated using (false) with check (false);
revoke all on public.om_rate_limits from anon, authenticated;
grant all on public.om_rate_limits to service_role;

create or replace function public.om_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  insert into public.om_rate_limits (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update
    set count = case
          when now() - public.om_rate_limits.window_start > make_interval(secs => p_window_seconds) then 1
          else public.om_rate_limits.count + 1
        end,
        window_start = case
          when now() - public.om_rate_limits.window_start > make_interval(secs => p_window_seconds) then now()
          else public.om_rate_limits.window_start
        end
  returning count into v_count;
  return v_count <= p_limit;
end $$;
revoke all on function public.om_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.om_rate_limit(text, integer, integer) to service_role;

-- Realtime: add the live tables to the publication. Subscriptions still
-- require a Supabase Auth session; this deployment uses the compatible custom
-- session, so browser Realtime stays disabled and polling is the live path.
do $$
declare
  t text;
begin
  foreach t in array array['messages', 'group_messages', 'groups', 'group_members', 'follows', 'om_file_attachments'] loop
    if to_regclass('public.' || t) is not null
       and not exists (
         select 1 from pg_publication_tables
         where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
       ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
