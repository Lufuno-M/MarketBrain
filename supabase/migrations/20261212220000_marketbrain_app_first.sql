-- MarketBrain app-first release: OpenAI credentials, push subscriptions, and background alerts.
-- The base provider-connection table and Vault credential functions are part of the existing MarketBrain backend.

alter table public.mb_provider_connections
  drop constraint if exists mb_provider_connections_provider_check;
alter table public.mb_provider_connections
  add constraint mb_provider_connections_provider_check
  check (provider in ('twelvedata','anthropic','google','openai'));

create or replace function public.mb_store_provider_secret(p_user_id uuid, p_provider text, p_secret text)
returns void language plpgsql security definer set search_path = ''
as $function$
declare v_id uuid; v_name text;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Not authorized'; end if;
  if p_user_id is null or p_provider not in ('twelvedata','anthropic','google','openai') then raise exception 'Invalid provider'; end if;
  if p_secret is null or length(p_secret) < 8 or length(p_secret) > 4096 then raise exception 'Invalid secret length'; end if;
  v_name := 'marketbrain:' || p_user_id::text || ':' || p_provider;
  select vault_secret_id into v_id from public.mb_provider_connections where user_id=p_user_id and provider=p_provider;
  if v_id is null then
    v_id := vault.create_secret(p_secret,v_name,'MarketBrain per-account provider credential',null);
  else
    perform vault.update_secret(v_id,p_secret,v_name,'MarketBrain per-account provider credential',null);
  end if;
  insert into public.mb_provider_connections(user_id,provider,vault_secret_id,status,last_error_code,updated_at)
  values(p_user_id,p_provider,v_id,'saved',null,now())
  on conflict(user_id,provider) do update set vault_secret_id=excluded.vault_secret_id,status='saved',last_error_code=null,updated_at=now();
end $function$;

create table if not exists public.mb_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  expiration_time bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mb_push_subscriptions_user_idx on public.mb_push_subscriptions(user_id);
alter table public.mb_push_subscriptions enable row level security;
revoke all on table public.mb_push_subscriptions from anon, authenticated;
grant all on table public.mb_push_subscriptions to service_role;

create or replace function public.mb_get_push_vapid_secret(p_name text)
returns text language plpgsql security definer set search_path = ''
as $function$
declare v_secret text;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' then raise exception 'Not authorized'; end if;
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name=p_name limit 1;
  return v_secret;
end $function$;
revoke all on function public.mb_get_push_vapid_secret(text) from public, anon, authenticated;
grant execute on function public.mb_get_push_vapid_secret(text) to service_role;

create table if not exists public.mb_price_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_key text not null,
  label text not null default '',
  symbol text not null,
  source text not null check (source in ('binance','deriv','twelvedata')),
  direction text not null check (direction in ('above','below')),
  target numeric not null check (target > 0),
  last_price numeric,
  active boolean not null default true,
  fired_at timestamptz,
  last_checked_at timestamptz,
  last_error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mb_price_alerts_active_idx on public.mb_price_alerts(active,created_at) where active=true;
create index if not exists mb_price_alerts_user_idx on public.mb_price_alerts(user_id,created_at desc);
alter table public.mb_price_alerts enable row level security;
revoke all on table public.mb_price_alerts from anon, authenticated;
grant all on table public.mb_price_alerts to service_role;

create table if not exists public.mb_push_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  calendar_enabled boolean not null default true,
  news_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.mb_push_preferences enable row level security;
revoke all on table public.mb_push_preferences from anon, authenticated;
grant all on table public.mb_push_preferences to service_role;

create table if not exists public.mb_push_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  event_key text not null,
  kind text not null check (kind in ('calendar','news','price')),
  created_at timestamptz not null default now(),
  unique(user_id,event_key)
);
create index if not exists mb_push_events_created_idx on public.mb_push_events(created_at desc);
alter table public.mb_push_events enable row level security;
revoke all on table public.mb_push_events from anon, authenticated;
grant all on table public.mb_push_events to service_role;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
