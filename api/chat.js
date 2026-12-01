// MarketBrain server-side OpenAI proxy. Provider credentials never reach the browser.
const MODEL = process.env.MB_OPENAI_MODEL || 'gpt-6-luna';
const VISION_MODEL = process.env.MB_OPENAI_VISION_MODEL || 'gpt-6.1-terra';
const MAX_MESSAGES=12,MAX_TEXT_CHARS=12000,MAX_SYSTEM_CHARS=18000,MAX_IMAGE_BYTES=3000000;
const windows=globalThis.__mbAiWindows||(globalThis.__mbAiWindows=new Map());
function send(res,status,body){res.status(status).setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');return res.end(JSON.stringify(body));}
function throttle(ip){const now=Date.now(),recent=(windows.get(ip)||[]).filter(t=>now-t<60000);if(recent.length>=8)return false;recent.push(now);windows.set(ip,recent);if(windows.size>4000)for(const[k,v]of windows)if(!v.length||now-v[v.length-1]>60000)windows.delete(k);return true;}
module.exports=async function handler(req,res){
 if(req.method!=='POST')return send(res,405,{error:'Use POST for an assistant message.'});
 if(process.env.MB_AI_ENABLED!=='true'||!process.env.OPENAI_API_KEY)return send(res,503,{error:'MarketBrain AI is not configured yet.'});
 const origin=req.headers.origin,host=req.headers.host;if(origin&&host){try{if(new URL(origin).host!==host)return send(res,403,{error:'This MarketBrain site is not permitted to use the assistant.'});}catch(_){return send(res,403,{error:'Invalid request origin.'});}}
 const ip=(typeof req.headers['x-forwarded-for']==='string'?req.headers['x-forwarded-for'].split(',')[0].trim():'')||'unknown';if(!throttle(ip))return send(res,429,{error:'A few too many requests. Please wait a minute and try again.'});
 let body=req.body;if(typeof body==='string'){try{body=JSON.parse(body)}catch(_){return send(res,400,{error:'Invalid request body.'})}}if(!body||typeof body!=='object')return send(res,400,{error:'Invalid request body.'});
 const system=typeof body.system==='string'?body.system.slice(0,MAX_SYSTEM_CHARS):'',incoming=Array.isArray(body.messages)?body.messages.slice(-MAX_MESSAGES):[];if(!system||!incoming.length)return send(res,400,{error:'The assistant needs a question and its market context.'});
 const total=system.length+incoming.reduce((n,x)=>n+(x&&typeof x.text==='string'?x.text.length:0),0);if(total>24000)return send(res,413,{error:'That conversation is too long. Shorten the context and try again.'});
 const messages=[{role:'system',content:system}];
 for(let i=0;i<incoming.length;i++){const item=incoming[i];if(!item||!['user','assistant'].includes(item.role)||typeof item.text!=='string')continue;const content=item.text.slice(0,MAX_TEXT_CHARS);
  if(item.role==='user'&&body.image&&i===incoming.length-1){const image=body.image;if(typeof image.dataUrl!=='string'||!/^data:image\/(jpeg|png|webp);base64,/.test(image.dataUrl))return send(res,400,{error:'Attach a JPEG, PNG, or WebP chart image.'});const encoded=image.dataUrl.split(',')[1]||'';if(encoded.length>MAX_IMAGE_BYTES*1.4)return send(res,413,{error:'That chart image is too large.'});messages.push({role:'user',content:[{type:'text',text:content||'Please analyse this chart.'},{type:'image_url',image_url:{url:image.dataUrl,detail:'high'}}]});}
  else messages.push({role:item.role,content});
 }
 if(messages.length<2)return send(res,400,{error:'No usable conversation messages were provided.'});
 try{const upstream=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model:body.image?VISION_MODEL:MODEL,messages,max_completion_tokens:1200})});const data=await upstream.json().catch(()=>({}));if(!upstream.ok)return send(res,upstream.status===429?429:502,{error:upstream.status===429?'MarketBrain AI is temporarily busy. Try again shortly.':'MarketBrain could not get an AI reply. Check the server model configuration.'});const answer=data.choices?.[0]?.message?.content;if(typeof answer!=='string'||!answer.trim())return send(res,502,{error:'The AI returned an empty reply.'});return send(res,200,{answer:answer.trim()});}
 catch(_){return send(res,502,{error:'MarketBrain could not reach its AI service.'});}
};