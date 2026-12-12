/* Public browser configuration (project URL and publishable key). Both are designed to be public,
   so this response is safe to cache at the edge and in the browser instead of running a function on every visit. */
module.exports = function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Use GET.' });
  }
  const url = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(503).json({ error: 'Cloud configuration is incomplete.' });
  }
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
  return res.status(200).json({ url, publishableKey });
};
