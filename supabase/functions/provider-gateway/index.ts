import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.102.0";
import webpush from "npm:web-push@3.6.7";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};
const AI_MODELS = { openai: "gpt-6-luna", anthropic: "claude-sonnet-5-5", google: "gemini-3.8-flash" };
const PUSH_VAPID_PUBLIC = "BNpl3hAKzi2_yZevO6C4o2Qxid-4oxx4bHPGXFoLLgiVRwiMq4R0jYFvhVdzAfrZZlpnGPBfswqdPu49OfsTtck";
const PROVIDERS = new Set(["twelvedata", "anthropic", "google", "openai"]);

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: cors });
}
function fail(code: string, message: string, status = "error") {
  return { ok: false, code, status, error: message };
}
function classify(status: number, body: any) {
  const msg = String(body?.message || body?.error?.message || body?.error || "");
  if (status === 401 || status === 403 || body?.code === 401 || body?.code === 403 || /invalid.*key|api key.*invalid|unauthorized/i.test(msg))
    return { code: "invalid_key", status: "invalid_key", message: "The provider rejected this key. Check it and try again." };
  if (status === 429 || body?.code === 429 || /rate limit|credits|too many requests|quota/i.test(msg))
    return { code: "rate_limited", status: "rate_limited", message: "The provider is rate-limiting requests or the account has reached its current quota." };
  return { code: "provider_error", status: "error", message: msg.slice(0, 240) || "The provider could not complete the request." };
}

async function testProvider(provider: string, key: string) {
  let url = "";
  let init: RequestInit = { method: "GET", headers: {} };
  if (provider === "openai") {
    url = "https://api.openai.com/v1/models";
    init.headers = { "Authorization": "Bearer " + key };
  } else if (provider === "twelvedata") {
    url = "https://api.twelvedata.com/time_series?symbol=EUR%2FUSD&interval=1min&outputsize=1&apikey=" + encodeURIComponent(key);
  } else if (provider === "anthropic") {
    url = "https://api.anthropic.com/v1/models?limit=1";
    init.headers = { "x-api-key": key, "anthropic-version": "2023-06-01" };
  } else if (provider === "google") {
    url = "https://generativelanguage.googleapis.com/v1beta/models?key=" + encodeURIComponent(key);
  } else return { ok: false, ...classify(400, { message: "Unsupported provider." }) };

  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  const data = await response.json().catch(() => ({}));
  const bad = !response.ok || data?.status === "error" || data?.error;
  if (bad) return { ok: false, ...classify(response.status || 400, data) };
  if (provider === "twelvedata" && !Array.isArray(data.values)) return { ok: false, ...classify(400, data) };
  if (provider === "google" && !Array.isArray(data.models)) return { ok: false, ...classify(400, data) };
  if (provider === "openai" && !Array.isArray(data.data)) return { ok: false, ...classify(400, data) };
  return { ok: true, status: "connected", code: "connected", message: "Connection tested successfully." };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(fail("method_not_allowed", "Use POST."));
  const authHeader = req.headers.get("Authorization") || "";
  const token = authHeader.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return reply(fail("not_signed_in", "Sign in to manage provider connections."), 401);

  const url = Deno.env.get("SUPABASE_URL") || "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") || "";
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !anon || !service) return reply(fail("server_config", "Provider connections are not configured on the server."));
  const userClient = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: "Bearer " + token } } });
  const { data: userData, error: authError } = await userClient.auth.getUser(token);
  if (authError || !userData?.user) return reply(fail("not_signed_in", "Your session is invalid or expired. Sign in again."), 401);
  const userId = userData.user.id;
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const body = await req.json();
    const action = String(body?.action || "");
    const provider = String(body?.provider || "");
    if (action === "list") {
      const { data, error } = await admin.from("mb_provider_connections")
        .select("provider,status,last_checked_at,last_error_code,updated_at")
        .eq("user_id", userId).order("updated_at", { ascending: false });
      if (error) throw error;
      return reply({ ok: true, connections: data || [] });
    }
    if (action === "save") {
      if (!PROVIDERS.has(provider)) return reply(fail("unsupported_provider", "Choose a supported provider."));
      const key = String(body?.key || "").trim();
      if (key.length < 8 || key.length > 4096) return reply(fail("invalid_key", "Enter a valid provider key.", "invalid_key"));
      const { error } = await admin.rpc("mb_store_provider_secret", { p_user_id: userId, p_provider: provider, p_secret: key });
      if (error) throw error;
      const test = await testProvider(provider, key);
      await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: provider, p_status: test.status, p_error_code: test.ok ? null : test.code });
      return reply({ ...test, provider });
    }
    if (action === "test") {
      if (!PROVIDERS.has(provider)) return reply(fail("unsupported_provider", "Choose a supported provider."));
      const { data: key, error } = await admin.rpc("mb_get_provider_secret", { p_user_id: userId, p_provider: provider });
      if (error) throw error;
      if (!key) return reply(fail("disconnected", "No key is saved for this provider.", "disconnected"));
      const test = await testProvider(provider, key);
      await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: provider, p_status: test.status, p_error_code: test.ok ? null : test.code });
      return reply({ ...test, provider });
    }
    if (action === "remove") {
      if (!PROVIDERS.has(provider)) return reply(fail("unsupported_provider", "Choose a supported provider."));
      const { error } = await admin.rpc("mb_delete_provider_secret", { p_user_id: userId, p_provider: provider });
      if (error) throw error;
      return reply({ ok: true, provider, status: "disconnected", code: "disconnected", message: "Provider key removed from your account." });
    }
    if (action === "twelve-price") {
      const { data: key, error } = await admin.rpc("mb_get_provider_secret", { p_user_id: userId, p_provider: "twelvedata" });
      if (error) throw error;
      if (!key) return reply(fail("disconnected", "Connect Twelve Data in Account Center.", "disconnected"));
      const symbol = String(body?.symbol || "").slice(0, 40);
      if (!symbol) return reply(fail("bad_request", "A market symbol is required."));
      const params = new URLSearchParams({ symbol, apikey: key });
      const response = await fetch("https://api.twelvedata.com/price?" + params, { signal: AbortSignal.timeout(12000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data?.price) {
        const c = classify(response.status || 400, data);
        await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: "twelvedata", p_status: c.status, p_error_code: c.code });
        return reply({ ...fail(c.code, c.message, c.status), provider: "twelvedata" });
      }
      await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: "twelvedata", p_status: "connected", p_error_code: null });
      return reply({ ok: true, price: Number(data.price), provider: "twelvedata", status: "connected" });
    }
    if (action === "twelve-data") {
      const { data: key, error } = await admin.rpc("mb_get_provider_secret", { p_user_id: userId, p_provider: "twelvedata" });
      if (error) throw error;
      if (!key) return reply(fail("disconnected", "Connect Twelve Data in Account Center.", "disconnected"));
      const symbol = String(body?.symbol || "").slice(0, 40);
      const interval = String(body?.interval || "15min");
      const outputsize = Math.min(500, Math.max(1, Number(body?.outputsize) || 300));
      const allowedIntervals = new Set(["1min", "5min", "15min", "30min", "1h", "1day"]);
      if (!symbol || !allowedIntervals.has(interval)) return reply(fail("bad_request", "Invalid market-data request."));
      const params = new URLSearchParams({ symbol, interval, outputsize: String(outputsize), timezone: "UTC", apikey: key });
      const response = await fetch("https://api.twelvedata.com/time_series?" + params, { signal: AbortSignal.timeout(16000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data?.status === "error" || data?.code === 429) {
        const c = classify(response.status || 400, data);
        await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: "twelvedata", p_status: c.status, p_error_code: c.code });
        return reply({ ...fail(c.code, c.message, c.status), provider: "twelvedata" });
      }
      if (!Array.isArray(data.values)) return reply(fail("unsupported_symbol", String(data?.message || "This symbol is not available on the connected Twelve Data plan.")));
      await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: "twelvedata", p_status: "connected", p_error_code: null });
      return reply({ ok: true, data, provider: "twelvedata", status: "connected", code: "connected" });
    }
    if (action === "price-alert-save") {
      const alert = body?.alert || {};
      const id = String(alert.id || "");
      const marketKey = String(alert.market_key || "").slice(0, 24);
      const label = String(alert.label || marketKey).slice(0, 80);
      const symbol = String(alert.symbol || "").slice(0, 40);
      const source = String(alert.source || "");
      const direction = String(alert.direction || "");
      const target = Number(alert.target);
      if (!/^[0-9a-f-]{36}$/i.test(id) || !marketKey || !symbol ||
          !["binance","deriv","twelvedata"].includes(source) ||
          !["above","below"].includes(direction) || !Number.isFinite(target) || target <= 0)
        return reply(fail("bad_alert", "The price alert details are invalid."));
      const { data: existing, error: lookupError } = await admin.from("mb_price_alerts").select("user_id").eq("id", id).maybeSingle();
      if (lookupError) throw lookupError;
      if (existing && existing.user_id !== userId) return reply(fail("alert_owned", "This alert belongs to another account."));
      const row = { id, user_id: userId, market_key: marketKey, label, symbol, source, direction, target, active: true, fired_at: null, updated_at: new Date().toISOString() };
      const write = existing
        ? await admin.from("mb_price_alerts").update(row).eq("id", id).eq("user_id", userId)
        : await admin.from("mb_price_alerts").insert(row);
      if (write.error) throw write.error;
      return reply({ ok: true, status: "saved", id, message: "Price alert saved to your account for background monitoring." });
    }
    if (action === "price-alert-remove") {
      const id = String(body?.id || "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return reply(fail("bad_alert", "A valid alert ID is required."));
      const { error } = await admin.from("mb_price_alerts").delete().eq("id", id).eq("user_id", userId);
      if (error) throw error;
      return reply({ ok: true, status: "removed", id });
    }
    if (action === "push-preferences") {
      const preferences = body?.preferences || {};
      const row = {
        user_id: userId,
        calendar_enabled: preferences.calendar !== false,
        news_enabled: preferences.news !== false,
        surges_enabled: preferences.surges !== false,
        updated_at: new Date().toISOString()
      };
      const { error } = await admin.from("mb_push_preferences").upsert(row, { onConflict: "user_id" });
      if (error) throw error;
      return reply({ ok: true, status: "saved", message: "Notification preferences saved to your account." });
    }
    if (action === "push-subscribe") {
      const sub = body?.subscription || {};
      const endpoint = String(sub.endpoint || "");
      const p256dh = String(sub.keys?.p256dh || "");
      const authKey = String(sub.keys?.auth || "");
      if (!endpoint.startsWith("https://") || endpoint.length > 4096 || p256dh.length < 20 || authKey.length < 8)
        return reply(fail("bad_subscription", "The browser supplied an invalid push subscription."));
      const { data: existing, error: lookupError } = await admin.from("mb_push_subscriptions").select("user_id").eq("endpoint", endpoint).maybeSingle();
      if (lookupError) throw lookupError;
      if (existing && existing.user_id !== userId)
        return reply(fail("subscription_owned", "This device subscription is already attached to another account."));
      const { error } = await admin.from("mb_push_subscriptions").upsert({
        user_id: userId, endpoint, p256dh, auth: authKey,
        expiration_time: sub.expirationTime ? Number(sub.expirationTime) : null,
        updated_at: new Date().toISOString()
      }, { onConflict: "endpoint" });
      if (error) throw error;
      return reply({ ok: true, status: "subscribed", message: "This device is registered for MarketBrain push notifications." });
    }
    if (action === "push-unsubscribe") {
      const endpoint = String(body?.endpoint || "");
      if (!endpoint.startsWith("https://")) return reply(fail("bad_subscription", "A valid push endpoint is required."));
      const { error } = await admin.from("mb_push_subscriptions").delete().eq("user_id", userId).eq("endpoint", endpoint);
      if (error) throw error;
      return reply({ ok: true, status: "unsubscribed" });
    }
    if (action === "push-test") {
      const { data: rows, error } = await admin.from("mb_push_subscriptions").select("id,endpoint,p256dh,auth").eq("user_id", userId);
      if (error) throw error;
      if (!rows?.length) return reply(fail("no_subscription", "Enable push notifications on this device first."));
      const { data: privateKey, error: secretError } = await admin.rpc("mb_get_push_vapid_secret", { p_name: "mb_push_vapid_private" });
      if (secretError) throw secretError;
      if (!privateKey) return reply(fail("push_config", "Push delivery is not configured on the server."));
      webpush.setVapidDetails("https://marketbrain.co.za", PUSH_VAPID_PUBLIC, privateKey);
      let sent = 0, expired = 0;
      for (const row of rows) {
        try {
          await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
            JSON.stringify({ title: "MarketBrain", body: "Background push is connected on this device.", url: "/", tag: "mb-push-test" }), { TTL: 60 });
          sent++;
        } catch (error) {
          const statusCode = Number((error as any)?.statusCode || 0);
          if (statusCode === 404 || statusCode === 410) {
            await admin.from("mb_push_subscriptions").delete().eq("id", row.id);
            expired++;
          } else console.error("push delivery failed", statusCode);
        }
      }
      return reply({ ok: sent > 0, status: sent > 0 ? "sent" : "failed", sent, expired,
        message: sent > 0 ? "A test push was sent to this device." : "No push endpoint accepted the test notification." });
    }
    if (action === "ai" || action === "ai-image") {
      const aiProvider = String(body?.provider || "openai");
      if (aiProvider !== "openai" && aiProvider !== "google" && aiProvider !== "anthropic")
        return reply(fail("unsupported_provider", "Choose OpenAI, Google Gemini or Anthropic."));
      const { data: key, error } = await admin.rpc("mb_get_provider_secret", { p_user_id: userId, p_provider: aiProvider });
      if (error) throw error;
      if (!key) return reply(fail("disconnected", "Connect an AI provider in Account Center.", "disconnected"));
      const system = String(body?.system || "").slice(0, 30000);
      const messages = Array.isArray(body?.messages) ? body.messages.slice(-14) : [];
      if (!messages.length) return reply(fail("bad_request", "A conversation is required."));
      let response: Response;
      if (aiProvider === "openai") {
        const input = messages.map((m: any) => ({
          role: m.role === "assistant" ? "assistant" : "user",
          content: [{ type: "input_text", text: String(m.text || "").slice(0, 30000) }]
        }));
        if (action === "ai-image") {
          const image = body?.image || {};
          const mime = String(image.mime || "");
          const imageData = String(image.data || "");
          if (!["image/jpeg", "image/png", "image/webp"].includes(mime) || !imageData || imageData.length > 12_000_000)
            return reply(fail("bad_image", "The attached image is too large or is not a supported image."));
          const last = input[input.length - 1];
          if (!last || last.role !== "user") return reply(fail("bad_request", "Attach the chart to a user message."));
          last.content.push({ type: "input_image", image_url: "data:" + mime + ";base64," + imageData });
        }
        response = await fetch("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { "content-type": "application/json", "Authorization": "Bearer " + key },
          body: JSON.stringify({ model: AI_MODELS.openai, instructions: system, input,
            max_output_tokens: action === "ai-image" ? 1800 : 1800, stream: body?.stream === true }),
          signal: AbortSignal.timeout(45000)
        });
      } else if (aiProvider === "google") {
        const contents = messages.map((m: any) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: String(m.text || "").slice(0, 30000) }]
        }));
        if (action === "ai-image") {
          const image = body?.image || {};
          const mime = String(image.mime || "");
          const data = String(image.data || "");
          if (!["image/jpeg", "image/png", "image/webp"].includes(mime) || !data || data.length > 12_000_000)
            return reply(fail("bad_image", "The attached image is too large or is not a supported image."));
          contents[contents.length - 1].parts.push({ inline_data: { mime_type: mime, data } });
        }
        response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + AI_MODELS.google + ":generateContent", {
          method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: action === "ai-image" ? 1800 : 4096, temperature: .55 } }),
          signal: AbortSignal.timeout(45000)
        });
      } else {
        if (action === "ai-image") return reply(fail("image_provider_unsupported", "Chart screenshot understanding currently requires Google Gemini. Connect a Gemini key for image analysis."));
        response = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
          body: JSON.stringify({ model: AI_MODELS.anthropic, max_tokens: 1200, system, messages: messages.map((m: any) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.text || "").slice(0, 30000) })) }),
          signal: AbortSignal.timeout(45000)
        });
      }
      if (response.ok && aiProvider === "openai" && body?.stream === true) {
        await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: aiProvider, p_status: "connected", p_error_code: null });
        return new Response(response.body, { status: 200, headers: {
          ...cors, "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"
        }});
      }
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const c = classify(response.status, data);
        await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: aiProvider, p_status: c.status, p_error_code: c.code });
        return reply({ ...fail(c.code, c.message, c.status), provider: aiProvider });
      }
      const text = aiProvider === "openai"
        ? (data?.output_text || (data?.output || []).flatMap((item: any) => item.content || [])
            .filter((part: any) => part.type === "output_text").map((part: any) => part.text || "").join("\n"))
        : aiProvider === "google"
          ? (data?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || "").join("\n")
          : (data?.content || []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("\n");
      if (!text) return reply(fail("empty_response", "The AI provider returned no readable text."));
      await admin.rpc("mb_set_provider_status", { p_user_id: userId, p_provider: aiProvider, p_status: "connected", p_error_code: null });
      return reply({ ok: true, text, provider: aiProvider, status: "connected", code: "connected" });
    }
    return reply(fail("unknown_action", "Unknown provider action."));
  } catch (error) {
    console.error("provider-gateway", error);
    return reply(fail("server_error", "MarketBrain could not complete the provider request."));
  }
});