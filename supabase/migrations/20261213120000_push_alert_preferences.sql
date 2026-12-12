-- MarketBrain push alert preferences: automatic price surges are independent of custom price levels.
alter table public.mb_push_preferences
  add column if not exists surges_enabled boolean not null default true;

alter table public.mb_push_events
  drop constraint if exists mb_push_events_kind_check;
alter table public.mb_push_events
  add constraint mb_push_events_kind_check
  check (kind in ('calendar','news','price','surge'));

-- Allow the scheduled dispatcher enough time for the background feed checks.
select cron.alter_job(
  1,
  schedule := '* * * * *',
  command := $job$
    select net.http_post(
      url := 'https://qiqdoppgndhvgeyaanac.supabase.co/functions/v1/push-dispatch',
      body := '{}'::jsonb,
      headers := jsonb_build_object(
        'Content-Type','application/json',
        'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name='mb_push_cron_secret' limit 1)
      ),
      timeout_milliseconds := 60000
    );
  $job$
);
