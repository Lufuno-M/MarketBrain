-- MarketBrain cloud workspace foundation
-- Apply in Supabase SQL Editor. User data is isolated by auth.uid().

create extension if not exists pgcrypto;

create table if not exists public.workspace_state (
  user_id uuid not null references auth.users(id) on delete cascade,
  state_key text not null,
  state jsonb not null default '{}'::jsonb,
  schema_version integer not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, state_key),
  constraint workspace_state_key_length check (char_length(state_key) between 1 and 80),
  constraint workspace_state_json_object check (jsonb_typeof(state) in ('object', 'array'))
);

create index if not exists workspace_state_updated_at_idx
  on public.workspace_state (user_id, updated_at desc);

alter table public.workspace_state enable row level security;

drop policy if exists "Users can read their own workspace state" on public.workspace_state;
create policy "Users can read their own workspace state"
  on public.workspace_state for select
  using (auth.uid() = user_id);

drop policy if exists "Users can insert their own workspace state" on public.workspace_state;
create policy "Users can insert their own workspace state"
  on public.workspace_state for insert
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own workspace state" on public.workspace_state;
create policy "Users can update their own workspace state"
  on public.workspace_state for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own workspace state" on public.workspace_state;
create policy "Users can delete their own workspace state"
  on public.workspace_state for delete
  using (auth.uid() = user_id);

comment on table public.workspace_state is
  'Private per-user MarketBrain workspace snapshots. Keep provider secrets out of this table.';
