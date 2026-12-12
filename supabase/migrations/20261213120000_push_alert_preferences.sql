-- MarketBrain push preferences and anonymous device subscriptions.
alter table public.mb_push_subscriptions alter column user_id drop not null;
alter table public.mb_push_subscriptions add column if not exists device_id uuid;
alter table public.mb_push_subscriptions drop constraint if exists mb_push_subscriptions_owner_check;
alter table public.mb_push_subscriptions add constraint mb_push_subscriptions_owner_check check ((user_id is not null and device_id is null) or (user_id is null and device_id is not null));
create index if not exists mb_push_subscriptions_device_idx on public.mb_push_subscriptions(device_id) where device_id is not null;
create table if not exists public.mb_push_device_preferences (device_id uuid primary key, surges_enabled boolean not null default true, news_enabled boolean not null default true, calendar_enabled boolean not null default true, updated_at timestamptz not null default now());
alter table public.mb_push_device_preferences enable row level security;
revoke all on table public.mb_push_device_preferences from anon, authenticated;
grant all on table public.mb_push_device_preferences to service_role;
create table if not exists public.mb_push_device_events (id uuid primary key default gen_random_uuid(), device_id uuid not null, event_key text not null, kind text not null check (kind in ('calendar','news','surge')), created_at timestamptz not null default now(), unique(device_id,event_key));
create index if not exists mb_push_device_events_created_idx on public.mb_push_device_events(created_at desc);
alter table public.mb_push_device_events enable row level security;
revoke all on table public.mb_push_device_events from anon, authenticated;
grant all on table public.mb_push_device_events to service_role;
alter table public.mb_push_preferences add column if not exists surges_enabled boolean not null default true;
alter table public.mb_push_events drop constraint if exists mb_push_events_kind_check;
alter table public.mb_push_events add constraint mb_push_events_kind_check check (kind in ('calendar','news','price','surge'));
select cron.alter_job(1, schedule := '* * * * *', command := $job$ select net.http_post(url := 'https://qiqdoppgndhvgeyaanac.supabase.co/functions/v1/push-dispatch', body := '{}'::jsonb, headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='mb_push_cron_secret' limit 1)), timeout_milliseconds := 60000); $job$);
