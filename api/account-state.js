const MAX_SECTION_BYTES = 1_000_000;
const MAX_REQUEST_BYTES = 4_000_000;
const ALLOWED_KEYS = new Set(['journal','chat','trading-account','trading-history','alerts','preferences','market-notes']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function send(res, status, body) {
  res.status(status);
  res.setHeader('Content-Type','application/json; charset=utf-8');
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  return res.end(JSON.stringify(body));
}
function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (_) { return null; } }
  return null;
}
/* Reads who the token claims to be. This is NOT verification: the database verifies the signature on every
   request below, and row-level security only ever returns or accepts rows owned by the verified user. Reading the
   claim locally just saves a separate round trip to Supabase Auth on every call. */
function claimsOf(token) {
  try {
    const part = token.split('.')[1];
    const claims = JSON.parse(Buffer.from(part.replace(/-/g,'+').replace(/_/g,'/'), 'base64').toString('utf8'));
    if (!claims || typeof claims.sub !== 'string' || !UUID.test(claims.sub)) return null;
    if (typeof claims.exp === 'number' && claims.exp * 1000 < Date.now() - 5000) return null;
    return claims;
  } catch (_) { return null; }
}
function parseKeys(query) {
  const raw = String((query && (query.keys || query.key)) || '');
  const keys = [...new Set(raw.split(',').map(x => x.trim()).filter(Boolean))];
  return keys;
}

module.exports = async function handler(req,res) {
  if (!['GET','PUT'].includes(req.method)) { res.setHeader('Allow','GET, PUT'); return send(res,405,{error:'Use GET or PUT.'}); }
  const rootUrl = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!rootUrl || !publishableKey) return send(res,503,{error:'Cloud storage is not configured yet.'});
  const tokenMatch = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return send(res,401,{error:'Sign in to sync your workspace.'});
  const token = tokenMatch[1];
  const claims = claimsOf(token);
  if (!claims) return send(res,401,{error:'Your session is invalid or expired. Please sign in again.'});
  const userId = claims.sub;
  const root = rootUrl.replace(/\/+$/,'');
  const table = root + '/rest/v1/workspace_state';
  const headers = { apikey:publishableKey, Authorization:'Bearer '+token, 'Content-Type':'application/json', Accept:'application/json' };
  const signal = AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined;
  const fail = (status, fallback) => send(res, status === 401 || status === 403 ? 401 : 502, { error: status === 401 || status === 403 ? 'Your session is invalid or expired. Please sign in again.' : fallback });
  try {
    if (req.method === 'GET') {
      const keys = parseKeys(req.query);
      if (!keys.length || keys.some(k => !ALLOWED_KEYS.has(k))) return send(res,400,{error:'Unsupported workspace section.'});
      const query = new URLSearchParams({
        select:'state_key,state,updated_at',
        user_id:'eq.'+userId,
        state_key:'in.('+keys.map(k => '"'+k+'"').join(',')+')'
      });
      const response = await fetch(table+'?'+query,{headers,signal});
      if (!response.ok) return fail(response.status,'Could not load your cloud workspace.');
      const rows = await response.json();
      const states = {};
      for (const row of rows) states[row.state_key] = { state: row.state, updatedAt: row.updated_at };
      const body = { states };
      if (keys.length === 1) { const only = states[keys[0]]; body.key = keys[0]; body.state = only ? only.state : null; body.updatedAt = only ? only.updatedAt : null; }
      return send(res,200,body);
    }
    const body = readBody(req);
    if (!body) return send(res,400,{error:'A workspace state value is required.'});
    const entries = body.states && typeof body.states === 'object' && !Array.isArray(body.states)
      ? Object.entries(body.states)
      : (Object.prototype.hasOwnProperty.call(body,'state') ? [[String(body.key||''), body.state]] : []);
    if (!entries.length) return send(res,400,{error:'A workspace state value is required.'});
    let total = 0;
    const now = new Date().toISOString();
    const rows = [];
    for (const [key,state] of entries) {
      if (!ALLOWED_KEYS.has(key)) return send(res,400,{error:'Unsupported workspace section.'});
      if (state === null || typeof state !== 'object') return send(res,400,{error:'Workspace state must be an object or array.'});
      const size = Buffer.byteLength(JSON.stringify(state),'utf8');
      if (size > MAX_SECTION_BYTES) return send(res,413,{error:'This workspace section is too large to sync in one request.'});
      total += size;
      rows.push({ user_id:userId, state_key:key, state, schema_version:1, updated_at:now });
    }
    if (total > MAX_REQUEST_BYTES) return send(res,413,{error:'This upload is too large to sync in one request.'});
    const response = await fetch(table+'?on_conflict=user_id,state_key',{
      method:'POST',signal,headers:{...headers,Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(rows)
    });
    if (!response.ok) return fail(response.status,'Could not save your cloud workspace.');
    return send(res,200,{saved:true,keys:rows.map(r => r.state_key),updatedAt:now,...(rows.length===1?{key:rows[0].state_key}:{})});
  } catch (_) { return send(res,502,{error:'MarketBrain could not reach cloud storage.'}); }
};
