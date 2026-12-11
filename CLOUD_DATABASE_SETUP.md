# MarketBrain cloud workspace foundation

This branch adds the first server-side persistence layer without changing the current single-file trading interface.

## Stack
- Vercel: static app hosting and serverless API route.
- Supabase: PostgreSQL and Supabase Auth.
- The browser sends a Supabase access token to `/api/account-state`.
- The API validates that token with Supabase Auth, then accesses only that verified user's rows.
- The Supabase service-role key is server-only and must never be exposed to browser code.

## Supabase setup
1. Create a Supabase project in the region closest to the Vercel deployment and keep its database password safe.
2. Open the project's SQL Editor and run `supabase/migrations/0001_workspace_state.sql`.
3. In Supabase Authentication, enable email/password sign-in. Configure email confirmation and password recovery before inviting other users.
4. Copy the project URL and service_role key from Project Settings → API.

## Vercel environment
Add these variables to the MarketBrain Vercel project for Preview and Production:
- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: Supabase service_role secret. Never use the anon key here and never prefix it with `VITE_`.

Redeploy after adding variables. This route returns 503 until both values are configured.

## API contract
- `GET /api/account-state?key=journal` with `Authorization: Bearer <supabase-access-token>`
- `PUT /api/account-state` with the same header and JSON body `{"key":"journal","state":{...}}`

Allowed state keys: `journal`, `chat`, `trading-account`, `trading-history`, `alerts`, `preferences`, `market-notes`.

Every request verifies the user token; writes are scoped to that verified user ID. Database RLS independently enforces ownership for direct client access. Requests are capped at 1 MB per state section.

## Important migration behavior
This is a persistence foundation, not yet a live browser sync rollout. Existing localStorage remains untouched. The next integration step is to add sign-in and a one-time, user-confirmed import from the current browser, then switch each workspace section to cloud-first reads/writes with local fallback. Do not automatically overwrite cloud data with local browser data.

## Current limitations before public launch
- No signup/login UI is wired into the app yet.
- No one-time local data import or cross-device sync UI yet.
- No durable usage quotas for AI or provider APIs.
- Configure Supabase Auth email templates, redirect URLs, password recovery, backups and spend monitoring before public onboarding.
