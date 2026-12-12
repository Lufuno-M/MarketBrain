import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.102.0";
import webpush from "npm:web-push@3.6.7";

const PROJECT_URL = "https://qiqdoppgndhvgeyaanac.supabase.co";
const PUSH_VAPID_PUBLIC = "BNpl3hAKzi2_yZevO6C4o2Qxid-4oxx4bHPGXFoLLgiVRwiMq4R0jYFvhVdzAfrZZlpnGPBfswqdPu49OfsTtck";
const DERIV_WS = "wss://api.derivws.com/trading/v1/options/ws/public";

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}
async function derivPrice(symbol: string): Promise<number> {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(DERIV_WS);
    let settled = false;
    const finish = (error?: Error, value?: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch (_) {}
      error ? reject(error) : resolve(value as number);
    };
    const timer = setTimeout(() => finish(new Error("Deriv price request timed out.")), 10000);
    socket.onopen = () => {
      try { socket.send(JSON.stringify({ ticks: symbol, req_id: 1 })); }
      catch (error) { finish(error as Error); }
    };
    socket.onmessage = (event) => {
      try {
        const data = JSON.parse(String(event.data));
        if (data.error) return finish(new Error(String(data.error.message || "Deriv rejected the price request.")));
        const price = Number(data.tick?.quote ?? data.data?.tick?.quote);
        if (Number.isFinite(price)) finish(undefined, price);
      } catch (_) {}
    };
    socket.onerror = () => finish(new Error("Deriv market data connection failed."));
    socket.onclose = () => { if (!settled) finish(new Error("Deriv closed the price connection.")); };
  });
}
async function readPrice(admin: any, alert: any, keyCache: Map<string, string | null>, priceCache: Map<string, number>): Promise<number> {
  const cacheKey = alert.user_id + ":" + alert.source + ":" + alert.symbol;
  if (priceCache.has(cacheKey)) return priceCache.get(cacheKey)!;
  let price = NaN;
  if (alert.source === "binance") {
    const response = await fetch("https://api.binance.com/api/v3/ticker/price?symbol=" + encodeURIComponent(alert.symbol), { signal: AbortSignal.timeout(9000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.price) throw new Error("Binance price unavailable.");
    price = Number(data.price);
  } else if (alert.source === "twelvedata") {
    let key = keyCache.get(alert.user_id);
    if (key === undefined) {
      const result = await admin.rpc("mb_get_provider_secret", { p_user_id: alert.user_id, p_provider: "twelvedata" });
      if (result.error) throw result.error;
      key = result.data || null;
      keyCache.set(alert.user_id, key);
    }
    if (!key) throw new Error("Twelve Data is not connected for this account.");
    const params = new URLSearchParams({ symbol: alert.symbol, apikey: key });
    const response = await fetch("https://api.twelvedata.com/price?" + params, { signal: AbortSignal.timeout(10000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data?.price) {
      const message = String(data?.message || "Twelve Data price unavailable.");
      if (response.status === 429 || /rate limit|credits|quota/i.test(message)) {
        await admin.rpc("mb_set_provider_status", { p_user_id: alert.user_id, p_provider: "twelvedata", p_status: "rate_limited", p_error_code: "rate_limited" });
      }
      throw new Error(message);
    }
    price = Number(data.price);
  } else if (alert.source === "deriv") {
    price = await derivPrice(alert.symbol);
  }
  if (!Number.isFinite(price)) throw new Error("The market feed returned an invalid price.");
  priceCache.set(cacheKey, price);
  return price;
}

async function claimEvent(admin: any, userId: string, eventKey: string, kind: "calendar" | "news" | "surge") {
  const { data, error } = await admin.from("mb_push_events")
    .upsert({ user_id: userId, event_key: eventKey, kind }, { onConflict: "user_id,event_key", ignoreDuplicates: true })
    .select("id").maybeSingle();
  if (error) throw error;
  return !!data;
}
async function sendUserPush(admin: any, userId: string, payload: Record<string, unknown>) {
  const { data: subscriptions, error } = await admin.from("mb_push_subscriptions")
    .select("id,endpoint,p256dh,auth").eq("user_id", userId);
  if (error) throw error;
  let sent = 0;
  for (const sub of subscriptions || []) {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload), { TTL: 300 });
      sent++;
    } catch (pushError) {
      const statusCode = Number((pushError as any)?.statusCode || 0);
      if (statusCode === 404 || statusCode === 410) await admin.from("mb_push_subscriptions").delete().eq("id", sub.id);
      else console.error("push delivery failed", statusCode);
    }
  }
  return sent;
}
async function claimDeviceEvent(admin: any, deviceId: string, eventKey: string, kind: "calendar" | "news" | "surge") {
 const {data,error}=await admin.from("mb_push_device_events").upsert({device_id:deviceId,event_key:eventKey,kind},{onConflict:"device_id,event_key",ignoreDuplicates:true}).select("id").maybeSingle();
 if(error)throw error; return !!data;
}
async function sendDevicePush(admin: any, deviceId: string, payload: Record<string, unknown>) {
 const {data:rows,error}=await admin.from("mb_push_subscriptions").select("id,endpoint,p256dh,auth").eq("device_id",deviceId);
 if(error)throw error; let sent=0;
 for(const row of rows||[]){try{await webpush.sendNotification({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},JSON.stringify(payload),{TTL:300});sent++;}catch(problem){const code=Number((problem as any)?.statusCode||0);if(code===404||code===410)await admin.from("mb_push_subscriptions").delete().eq("id",row.id);}}
 return sent;
}
function parseGdeltDate(value: unknown) {
  const text = String(value || "");
  if (!/^\d{8}T\d{6}Z$/.test(text)) return NaN;
  return Date.parse(text.slice(0,4)+"-"+text.slice(4,6)+"-"+text.slice(6,8)+"T"+text.slice(9,11)+":"+text.slice(11,13)+":"+text.slice(13,15)+"Z");
}
async function runMarketSurges(admin: any) {
  const { data: subscriptions, error } = await admin.from("mb_push_subscriptions").select("user_id,device_id");
  if (error || !subscriptions?.length) return { surgeSent: 0, surgeChecks: 0 };
  const userIds = [...new Set(subscriptions.map((row: any) => row.user_id).filter(Boolean))];
  const deviceIds = [...new Set(subscriptions.map((row: any) => row.device_id).filter(Boolean))];
  const { data: preferenceRows, error: prefError } = userIds.length
    ? await admin.from("mb_push_preferences").select("user_id,surges_enabled").in("user_id", userIds)
    : { data: [], error: null };
  if (prefError) throw prefError;
  const eligible = userIds.filter((id: string) => preferenceRows?.find((row: any) => row.user_id === id)?.surges_enabled !== false);
  const { data: devicePrefs, error: devicePrefError } = deviceIds.length
    ? await admin.from("mb_push_device_preferences").select("device_id,surges_enabled").in("device_id", deviceIds)
    : { data: [], error: null };
  if (devicePrefError) throw devicePrefError;
  const eligibleDevices = deviceIds.filter((id: string) => devicePrefs?.find((row: any) => row.device_id === id)?.surges_enabled !== false);
  if (!eligible.length && !eligibleDevices.length) return { surgeSent: 0, surgeChecks: 0 };
  const markets = [
    { symbol: "BTCUSDT", label: "Bitcoin", threshold: 1.25 },
    { symbol: "ETHUSDT", label: "Ethereum", threshold: 1.5 },
    { symbol: "SOLUSDT", label: "Solana", threshold: 2.0 },
    { symbol: "BNBUSDT", label: "BNB", threshold: 1.5 },
    { symbol: "XRPUSDT", label: "XRP", threshold: 2.0 }
  ];
  let surgeSent = 0, surgeChecks = 0;
  for (const market of markets) {
    try {
      const params = new URLSearchParams({ symbol: market.symbol, interval: "5m", limit: "2" });
      const response = await fetch("https://api.binance.com/api/v3/klines?" + params, { signal: AbortSignal.timeout(8000) });
      const candles = await response.json().catch(() => []);
      if (!response.ok || !Array.isArray(candles) || candles.length < 2) continue;
      const previous = Number(candles[0]?.[4]), current = Number(candles[1]?.[4]);
      const candleAt = Number(candles[1]?.[0]);
      if (!(previous > 0) || !(current > 0) || !Number.isFinite(candleAt)) continue;
      const change = ((current - previous) / previous) * 100;
      surgeChecks++;
      if (Math.abs(change) < market.threshold) continue;
      const direction = change > 0 ? "surged" : "dropped";
      const eventKey = "surge:" + market.symbol + ":" + candleAt + ":" + direction;
      const payload = {
        title: market.label + (change > 0 ? " price surge" : " sharp drop"),
        body: market.label + " moved " + (change > 0 ? "+" : "") + change.toFixed(2) + "% over the previous 5-minute candle.",
        url: "/#markets", tag: eventKey
      };
      for (const userId of eligible) {
        if (!await claimEvent(admin, userId, eventKey, "surge")) continue;
        surgeSent += await sendUserPush(admin, userId, payload);
      }
      for (const deviceId of eligibleDevices) {
        if (!await claimDeviceEvent(admin, deviceId, eventKey, "surge")) continue;
        surgeSent += await sendDevicePush(admin, deviceId, payload);
      }
    } catch (error) { console.error("market surge check failed", market.symbol, String((error as Error)?.message || error).slice(0, 120)); }
  }
  return { surgeSent, surgeChecks };
}

async function runCalendarAndNews(admin: any) {
  const { data: subscriptions, error: subError } = await admin.from("mb_push_subscriptions").select("user_id,device_id");
  if (subError || !subscriptions?.length) return { calendarSent: 0, newsSent: 0 };
  const userIds = [...new Set(subscriptions.map((row: any) => row.user_id).filter(Boolean))];
  const deviceIds = [...new Set(subscriptions.map((row: any) => row.device_id).filter(Boolean))];
  const { data: preferenceRows, error: prefError } = userIds.length
    ? await admin.from("mb_push_preferences").select("user_id,calendar_enabled,news_enabled").in("user_id", userIds)
    : { data: [], error: null };
  if (prefError) throw prefError;
  const prefs = new Map((preferenceRows || []).map((row: any) => [row.user_id, row]));
  const { data: devicePrefs, error: devicePrefError } = deviceIds.length
    ? await admin.from("mb_push_device_preferences").select("device_id,calendar_enabled,news_enabled").in("device_id", deviceIds)
    : { data: [], error: null };
  if (devicePrefError) throw devicePrefError;
  const devicePreferenceMap = new Map((devicePrefs || []).map((row: any) => [row.device_id, row]));
  const now = Date.now();
  let calendarSent = 0, newsSent = 0;

  try {
    const response = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", { signal: AbortSignal.timeout(12000) });
    if (response.ok) {
      const events = await response.json();
      const currencies = new Set(["USD","GBP","EUR","JPY","AUD","CAD","CHF","NZD","ZAR","CNY"]);
      for (const event of Array.isArray(events) ? events : []) {
        if (event.impact !== "High" || !currencies.has(String(event.country || ""))) continue;
        const at = Date.parse(String(event.date || ""));
        const mins = (at - now) / 60000;
        if (!Number.isFinite(at) || mins <= 0 || mins > 30) continue;
        const base = [event.country,event.title,event.date].join("|");
        const lead = mins <= 5 ? 5 : 30;
        const eventKey = "calendar:" + base + ":" + lead;
        const payload = {
          title: String(event.country) + " · " + String(event.title),
          body: "High-impact economic release in about " + Math.max(1,Math.round(mins)) + " minutes.",
          url: "/#news", tag: eventKey
        };
        for (const userId of userIds) {
          if (prefs.get(userId)?.calendar_enabled === false) continue;
          if (!await claimEvent(admin,userId,eventKey,"calendar")) continue;
          calendarSent += await sendUserPush(admin,userId,payload);
        }
        for (const deviceId of deviceIds) {
          if (devicePreferenceMap.get(deviceId)?.calendar_enabled === false) continue;
          if (!await claimDeviceEvent(admin,deviceId,eventKey,"calendar")) continue;
          calendarSent += await sendDevicePush(admin,deviceId,payload);
        }
      }
    }
  } catch (error) { console.error("calendar feed unavailable",String((error as Error)?.message||error).slice(0,120)); }

  try {
    const query='("Federal Reserve" OR "inflation" OR "CPI" OR "jobs report" OR "nonfarm payrolls" OR "Bank of England" OR "ECB" OR "Nasdaq" OR "S&P 500" OR "Bitcoin" OR "oil prices") sourcelang:english';
    const params = new URLSearchParams({query,mode:"ArtList",format:"json",maxrecords:"30",sort:"DateDesc",timespan:"1h"});
    const response = await fetch("https://api.gdeltproject.org/api/v2/doc/doc?"+params,{signal:AbortSignal.timeout(12000)});
    if (response.ok) {
      const data = await response.json();
      const articles = (data.articles || []).filter((item: any) => item.title && /^https?:/.test(item.url || ""))
        .map((item: any) => ({...item,seenAt:parseGdeltDate(item.seendate)}))
        .filter((item: any) => Number.isFinite(item.seenAt) && now-item.seenAt >= 0 && now-item.seenAt <= 10*60000)
        .sort((a: any,b: any)=>b.seenAt-a.seenAt).slice(0,2);
      for (const article of articles) {
        const eventKey = "news:" + String(article.url);
        const payload = { title:"Market news", body:String(article.title).slice(0,170), url:String(article.url), tag:eventKey };
        for (const userId of userIds) {
          if (prefs.get(userId)?.news_enabled === false) continue;
          if (!await claimEvent(admin,userId,eventKey,"news")) continue;
          newsSent += await sendUserPush(admin,userId,payload);
        }
        for (const deviceId of deviceIds) {
          if (devicePreferenceMap.get(deviceId)?.news_enabled === false) continue;
          if (!await claimDeviceEvent(admin,deviceId,eventKey,"news")) continue;
          newsSent += await sendDevicePush(admin,deviceId,payload);
        }
      }
    }
  } catch (error) { console.error("market news feed unavailable",String((error as Error)?.message||error).slice(0,120)); }
  await admin.from("mb_push_events").delete().lt("created_at",new Date(now-30*86400000).toISOString());
  await admin.from("mb_push_device_events").delete().lt("created_at",new Date(now-30*86400000).toISOString());
  return { calendarSent, newsSent };
}
Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "Use POST." }, 405);
  const url = Deno.env.get("SUPABASE_URL") || PROJECT_URL;
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!service) return json({ ok: false, error: "Server configuration is incomplete." }, 500);
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: cronSecret, error: cronError } = await admin.rpc("mb_get_push_vapid_secret", { p_name: "mb_push_cron_secret" });
  if (cronError || !cronSecret || req.headers.get("Authorization") !== "Bearer " + cronSecret)
    return json({ ok: false, error: "Unauthorized." }, 401);
  const { data: privateKey, error: privateError } = await admin.rpc("mb_get_push_vapid_secret", { p_name: "mb_push_vapid_private" });
  if (privateError || !privateKey) return json({ ok: false, error: "Push signing is not configured." }, 500);
  webpush.setVapidDetails("https://marketbrain.co.za", PUSH_VAPID_PUBLIC, privateKey);

  const { data: alerts, error } = await admin.from("mb_price_alerts")
    .select("id,user_id,market_key,label,symbol,source,direction,target,last_price,last_checked_at")
    .eq("active", true).is("fired_at", null).order("last_checked_at", { ascending: true, nullsFirst: true }).limit(300);
  if (error) return json({ ok: false, error: "Could not load background alerts." }, 500);

  const keyCache = new Map<string, string | null>(), priceCache = new Map<string, number>();
  const checksPerUser = new Map<string, number>();
  let checked = 0, fired = 0, sent = 0, skipped = 0;
  for (const alert of alerts || []) {
    const used = checksPerUser.get(alert.user_id) || 0;
    if (alert.source === "twelvedata" && used >= 8) { skipped++; continue; }
    if (alert.source === "twelvedata") checksPerUser.set(alert.user_id, used + 1);
    try {
      const price = await readPrice(admin, alert, keyCache, priceCache);
      checked++;
      const previous = Number(alert.last_price);
      const hit = alert.direction === "above" ? price >= Number(alert.target) : price <= Number(alert.target);
      const crossed = Number.isFinite(previous)
        ? (alert.direction === "above" ? previous < Number(alert.target) && hit : previous > Number(alert.target) && hit)
        : hit;
      const now = new Date().toISOString();
      if (crossed) {
        const { data: claimed, error: claimError } = await admin.from("mb_price_alerts")
          .update({ last_price: price, last_checked_at: now, active: false, fired_at: now, last_error_code: null })
          .eq("id", alert.id).eq("active", true).is("fired_at", null).select("id").maybeSingle();
        if (claimError) throw claimError;
        if (!claimed) continue;
        fired++;
        const { data: subscriptions, error: subError } = await admin.from("mb_push_subscriptions")
          .select("id,endpoint,p256dh,auth").eq("user_id", alert.user_id);
        if (subError) throw subError;
        const title = (alert.market_key || alert.symbol) + " price alert";
        const body = alert.label + " reached " + String(price) + " (" + alert.direction + " " + String(alert.target) + ").";
        for (const sub of subscriptions || []) {
          try {
            await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
              JSON.stringify({ title, body, url: "/#alerts", tag: "price-" + alert.id }), { TTL: 300 });
            sent++;
          } catch (pushError) {
            const statusCode = Number((pushError as any)?.statusCode || 0);
            if (statusCode === 404 || statusCode === 410) await admin.from("mb_push_subscriptions").delete().eq("id", sub.id);
            else console.error("push delivery failed", statusCode);
          }
        }
      } else {
        await admin.from("mb_price_alerts").update({ last_price: price, last_checked_at: now, last_error_code: null }).eq("id", alert.id).eq("active", true);
      }
    } catch (problem) {
      skipped++;
      await admin.from("mb_price_alerts").update({ last_checked_at: new Date().toISOString(), last_error_code: "feed_error" }).eq("id", alert.id).eq("active", true);
      console.error("price alert check failed", alert.market_key, String((problem as Error)?.message || problem).slice(0, 160));
    }
  }
  const surges = await runMarketSurges(admin);
  const other = await runCalendarAndNews(admin);
  return json({ ok: true, checked, fired, sent, skipped, surgeSent: surges.surgeSent, surgeChecks: surges.surgeChecks, calendarSent: other.calendarSent, newsSent: other.newsSent });
});
