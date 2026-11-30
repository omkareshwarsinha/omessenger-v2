-- Web Push subscriptions (VAPID). One row per browser/device endpoint.
-- All access goes through the Edge Function; anon/authenticated cannot read.
create table if not exists public.om_push_subscriptions (
  id         text primary key,
  user_id    text not null,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  created_at timestamptz not null default now()
);
create index if not exists om_push_subscriptions_user_idx
  on public.om_push_subscriptions (user_id);

alter table public.om_push_subscriptions enable row level security;
drop policy if exists om_deny_direct on public.om_push_subscriptions;
create policy om_deny_direct on public.om_push_subscriptions
  for all to anon, authenticated using (false) with check (false);
revoke all on public.om_push_subscriptions from anon, authenticated;
grant all on public.om_push_subscriptions to service_role;
