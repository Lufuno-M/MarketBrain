# MarketBrain cloud workspace foundation

This branch adds the first server-side persistence layer without changing the current trading interface.

## Stack
- Vercel: static app hosting and serverless API route.
- Supabase: PostgreSQL and Supabase Auth.
- The browser sends a Supabase access token to `/api/account-state`.
- The API validates the token with Supabase Auth and uses that same user's JWT for database access.
- Row Level Security enforces ownership. No service-role secret is required by this API.

## Supabase setup
1. Create a Supabase project.
2. Apply `supabase/migrations/0001_workspace_state.sql`.
3. In Supabase Authentication, enable email/password sign-in. Configure email confirmation and password recovery before inviting other users.
4. Copy the project URL and publishable key from the project's Connect dialog or API Keys settings.

## Vercel environment
Add these variables to MarketBrain for Preview, Production and Development:
- `SUPABASE_URL`: Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY`: Supabase publishable key. Use with user-scoped RLS.
- `VITE_SUPABASE_URL`: same project URL, for browser-side Supabase Auth.
- `VITE_SUPABASE_PUBLISHABLE_KEY`: same publishable key, for browser-side Supabase Auth.

Do not add a service-role or secret key to browser code. Redeploy after changing environment variables.

## API contract
- `GET /api/account-state?key=journal` with `Authorization: Bearer <supabase-access-token>`
- `PUT /api/account-state` with the same header and JSON body `{"key":"journal","state":{...}}`

Allowed state keys: `journal`, `chat`, `trading-account`, `trading-history`, `alerts`, `preferences`, `market-notes`.

Every request verifies the user token; database access uses that user's JWT and RLS. Requests are capped at 1 MB per state section.

## Important migration behavior
This is a persistence foundation, not yet a live browser sync rollout. Existing localStorage remains untouched. The next integration step is to add sign-in and a one-time, user-confirmed import from the current browser, then switch each workspace section to cloud-first reads/writes with local fallback. Do not automatically overwrite cloud data with local browser data.

## Current limitations before public launch
- No signup/login UI is wired into the app yet.
- No one-time local data import or cross-device sync UI yet.
- No durable usage quotas for AI or provider APIs.
- Configure Supabase Auth email templates, redirect URLs, password recovery, backups and spend monitoring before public onboarding.
