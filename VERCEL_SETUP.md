# MarketBrain — Vercel setup

## Required environment variables
Set these in Vercel → Project → Settings → Environment Variables for Production and Preview:
- `OPENAI_API_KEY` — private OpenAI API key
- `MB_AI_ENABLED` — `true`
- `MB_OPENAI_MODEL` — optional; defaults to `gpt-6-luna` for text
- `MB_OPENAI_VISION_MODEL` — optional; defaults to `gpt-6.1-terra` for chart screenshots
- `TWELVE_DATA_API_KEY` — private Twelve Data API key

Redeploy after adding or changing environment variables. Never put provider keys in GitHub, HTML, browser storage or client-side settings.

## What is server-side
- AI text and chart-image requests use `/api/chat` and OpenAI.
- Twelve Data candle requests use `/api/market-data`; the browser no longer needs the provider key.
- Binance public crypto candles remain public direct requests and require no private key.

## Pilot limitations
Routes include origin checks, input validation, conservative limits, response caching and best-effort per-instance IP throttles. In-memory throttles are not durable multi-instance quotas or a billing cap. Before public launch, add sign-in, durable shared rate limiting, usage metering, account storage and provider spend alerts.

Journal, chat history and account state remain local to each device. Cloud sync is not included.

The Twelve Data route is REST candle delivery, not a shared WebSocket streaming service. A separate streaming gateway and provider-licence review are still required before promising multi-user live streaming, especially for indices and equities.