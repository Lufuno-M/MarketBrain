# MarketBrain backend release notes

The app-first release uses two Supabase Edge Functions:

- `provider-gateway`: authenticated account provider connections, OpenAI Responses API (including streaming), price-alert persistence, and device push subscriptions.
- `push-dispatch`: scheduled server-side price, economic-calendar, and market-news checks.

## Required Vault secrets

The production Supabase Vault contains these secrets (never commit their values):

- `mb_push_vapid_private`: private VAPID key used to sign Web Push messages.
- `mb_push_cron_secret`: internal bearer token used only by the scheduled dispatcher.

The public VAPID key is intentionally included in the client and edge-function source.

## Scheduled dispatcher

The production project has a `pg_cron` job named `marketbrain-push-dispatch` scheduled every minute. It calls the `push-dispatch` Edge Function through `pg_net`, reading the internal bearer token from Vault at runtime.

The dispatcher only sends device push notifications to subscriptions registered by signed-in users. Price alerts are account-scoped. Economic-calendar and market-news preferences are stored per account.

## AI

OpenAI GPT-6 Luna is the default low-cost, responsive assistant model. Requests use the OpenAI Responses API. The user supplies their own OpenAI API key in Account Center; it is stored in Supabase Vault and is never returned to the browser. OpenAI API billing is separate from ChatGPT subscriptions.

The migration in this folder is a delta migration for the existing MarketBrain Supabase project. It assumes the original account/provider base schema is already installed.
