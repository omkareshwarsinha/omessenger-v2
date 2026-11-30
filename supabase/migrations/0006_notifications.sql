-- OmessengeR 2.0 — first-party notification relay.
-- The Edge Function writes one row per intended notification; the Android
-- foreground service polls its own rows with the signed-in session and marks
-- them delivered. No Firebase, no ntfy.sh, no third-party push provider.
create table if not exists public.om_notifications (
  id           text primary key,
  recipient_id text not null,
  actor_id     text,
  type         text not null default 'message',
  title        text not null default '',
  body         text not null default '',
  url          text,
  tag          text,
  created_at   timestamptz not null default now(),
  delivered_at timestamptz,
  read_at      timestamptz
);
create index if not exists om_notifications_pending_idx
  on public.om_notifications (recipient_id, created_at) where delivered_at is null;
create index if not exists om_notifications_recipient_idx
  on public.om_notifications (recipient_id, created_at desc);

alter table public.om_notifications enable row level security;
drop policy if exists om_deny_direct on public.om_notifications;
create policy om_deny_direct on public.om_notifications
  for all to anon, authenticated using (false) with check (false);
revoke all on public.om_notifications from anon, authenticated;
grant all on public.om_notifications to service_role;
