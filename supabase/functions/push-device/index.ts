import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.102.0";
import webpush from "npm:web-push@3.6.7";

const PROJECT_URL = "https://qiqdoppgndhvgeyaanac.supabase.co";
const PUSH_VAPID_PUBLIC = "BNpl3hAKzi2_yZevO6C4o2Qxid-4oxx4bHPGXFoLLgiVRwiMq4R0jYFvhVdzAfrZZlpnGPBfswqdPu49OfsTtck";
const allowedOrigin = (origin: string) => origin === "https://marketbrain.co.za" || origin === "https://www.marketbrain.co.za" || /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin);

function reply(body: Record<string, unknown>, status = 200, origin = "https://marketbrain.co.za") {
  return new Response(JSON.stringify(body), { status, headers: {
    "Content-Type":"application/json", "Cache-Control":"no-store",
    "Access-Control-Allow-Origin":origin, "Access-Control-Allow-Headers":"authorization, apikey, content-type",
    "Access-Control-Allow-Methods":"POST, OPTIONS", "Vary":"Origin"
  }});
}
function validId(value: unknown) { return /^[0-9a-f-]{36}$/i.test(String(value || "")); }

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin") || "";
  if (!allowedOrigin(origin)) return reply({ok:false,error:"This origin is not allowed."},403);
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:{
    "Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization, apikey, content-type",
    "Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"
  }});
  if (req.method !== "POST") return reply({ok:false,error:"Use POST."},405,origin);
  const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!service) return reply({ok:false,error:"Push service is not configured."},500,origin);
  const admin = createClient(Deno.env.get("SUPABASE_URL") || PROJECT_URL,service,{auth:{persistSession:false,autoRefreshToken:false}});
  try {
    const body = await req.json();
    const deviceId = String(body?.deviceId || "");
    const action = String(body?.action || "");
    if (!validId(deviceId)) return reply({ok:false,error:"A valid device identifier is required."},400,origin);
    if (action === "preferences") {
      const p = body?.preferences || {};
      const {error} = await admin.from("mb_push_device_preferences").upsert({
        device_id:deviceId,surges_enabled:p.surges!==false,news_enabled:p.news!==false,
        calendar_enabled:p.calendar!==false,updated_at:new Date().toISOString()
      },{onConflict:"device_id"});
      if (error) throw error;
      return reply({ok:true,message:"Notification preferences saved."},200,origin);
    }
    if (action === "subscribe") {
      const sub = body?.subscription || {};
      const endpoint = String(sub.endpoint || ""), p256dh = String(sub.keys?.p256dh || ""), auth = String(sub.keys?.auth || "");
      if (!endpoint.startsWith("https://") || endpoint.length>4096 || p256dh.length<20 || auth.length<8)
        return reply({ok:false,error:"The browser supplied an invalid push subscription."},400,origin);
      const {data:existing,error:lookupError}=await admin.from("mb_push_subscriptions").select("user_id,device_id").eq("endpoint",endpoint).maybeSingle();
      if (lookupError) throw lookupError;
      if (existing?.user_id) return reply({ok:false,error:"This device is already linked to a signed-in MarketBrain account. Sign in to manage its notifications."},409,origin);
      const {error}=await admin.from("mb_push_subscriptions").upsert({
        user_id:null,device_id:deviceId,endpoint,p256dh,auth,
        expiration_time:sub.expirationTime?Number(sub.expirationTime):null,updated_at:new Date().toISOString()
      },{onConflict:"endpoint"});
      if (error) throw error;
      return reply({ok:true,message:"Push notifications are enabled for this device."},200,origin);
    }
    if (action === "unsubscribe") {
      const endpoint=String(body?.endpoint || "");
      if(!endpoint.startsWith("https://"))return reply({ok:false,error:"A valid endpoint is required."},400,origin);
      const {error}=await admin.from("mb_push_subscriptions").delete().eq("device_id",deviceId).eq("endpoint",endpoint);
      if(error)throw error;
      return reply({ok:true,message:"Push notifications disabled."},200,origin);
    }
    if (action === "test") {
      const {data:rows,error}=await admin.from("mb_push_subscriptions").select("id,endpoint,p256dh,auth").eq("device_id",deviceId);
      if(error)throw error;
      if(!rows?.length)return reply({ok:false,error:"Enable push notifications on this device first."},400,origin);
      const {data:privateKey,error:privateError}=await admin.rpc("mb_get_push_vapid_secret",{p_name:"mb_push_vapid_private"});
      if(privateError||!privateKey)return reply({ok:false,error:"Push signing is not configured."},500,origin);
      webpush.setVapidDetails("https://marketbrain.co.za",PUSH_VAPID_PUBLIC,privateKey);
      let sent=0;
      for(const row of rows){
        try{
          await webpush.sendNotification({endpoint:row.endpoint,keys:{p256dh:row.p256dh,auth:row.auth}},
            JSON.stringify({title:"MarketBrain",body:"Push notifications are connected on this device.",url:"/",tag:"mb-device-push-test"}),{TTL:60});
          sent++;
        }catch(error){
          const code=Number((error as any)?.statusCode||0);
          if(code===404||code===410)await admin.from("mb_push_subscriptions").delete().eq("id",row.id);
        }
      }
      return reply({ok:sent>0,message:sent>0?"A test push was sent to this device.":"The push service could not deliver to this device."},sent>0?200:502,origin);
    }
    return reply({ok:false,error:"Unknown push action."},400,origin);
  } catch(error) {
    console.error("push-device",String((error as Error)?.message||error).slice(0,160));
    return reply({ok:false,error:"MarketBrain could not complete the push request."},500,origin);
  }
});
