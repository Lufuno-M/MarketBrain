const MAX_BODY_BYTES = 1_000_000;
const ALLOWED_KEYS = new Set(['journal','chat','trading-account','trading-history','alerts','preferences','market-notes']);
function send(res, status, body) {
  res.status(status);
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  return res.end(JSON.stringify(body));
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (_) { return null; } }
  return null;
}
module.exports = async function handler(req,res) {
  if (!['GET','PUT'].includes(req.method)) { res.setHeader('Allow','GET, PUT'); return send(res,405,{error:'Use GET or PUT.'}); }
  const rootUrl = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!rootUrl || !publishableKey) return send(res,503,{error:'Cloud storage is not configured yet.'});
  const tokenMatch = String(req.headers.authorization || '').match(/^Bearer\\s+(.+)$/i);
  if (!tokenMatch) return send(res,401,{error:'Sign in to sync your workspace.'});
  try {
    const root = rootUrl.replace(/\\/+$/,'');
    const authHeaders = { apikey:publishableKey, Authorization:'Bearer '+tokenMatch[1] };
    const userResponse = await fetch(root+'/auth/v1/user',{headers:authHeaders});
    if (!userResponse.ok) return send(res,401,{error:'Your session is invalid or expired. Please sign in again.'});
    const user = await userResponse.json();
    if (!user || typeof user.id !== 'string') return send(res,401,{error:'Could not verify your account.'});
    const stateKey = req.method === 'GET' ? String((req.query && req.query.key)||'') : String((readBody(req)||{}).key||'');
    if (!ALLOWED_KEYS.has(stateKey)) return send(res,400,{error:'Unsupported workspace section.'});
    const headers = {...authHeaders,'Content-Type':'application/json',Accept:'application/json'};
    const table = root+'/rest/v1/workspace_state';
    if (req.method === 'GET') {
      const query = new URLSearchParams({select:'state,schema_version,updated_at',user_id:'eq.'+user.id,state_key:'eq.'+stateKey,limit:'1'});
      const response = await fetch(table+'?'+query,{headers});
      if (!response.ok) return send(res,502,{error:'Could not load your cloud workspace.'});
      const rows = await response.json();
      return send(res,200,{key:stateKey,state:rows[0]?rows[0].state:null,updatedAt:rows[0]?rows[0].updated_at:null});
    }
    const body = readBody(req);
    if (!body || !Object.prototype.hasOwnProperty.call(body,'state')) return send(res,400,{error:'A workspace state value is required.'});
    if (Buffer.byteLength(JSON.stringify(body.state),'utf8') > MAX_BODY_BYTES) return send(res,413,{error:'This workspace section is too large to sync in one request.'});
    if (body.state === null || typeof body.state !== 'object') return send(res,400,{error:'Workspace state must be an object or array.'});
    const response = await fetch(table+'?on_conflict=user_id,state_key',{
      method:'POST',headers:{...headers,Prefer:'resolution=merge-duplicates,return=representation'},
      body:JSON.stringify([{user_id:user.id,state_key:stateKey,state:body.state,schema_version:1,updated_at:new Date().toISOString()}])
    });
    if (!response.ok) return send(res,502,{error:'Could not save your cloud workspace.'});
    const rows = await response.json();
    return send(res,200,{key:stateKey,saved:true,updatedAt:rows[0]&&rows[0].updated_at});
  } catch (_) { return send(res,502,{error:'MarketBrain could not reach cloud storage.'}); }
};