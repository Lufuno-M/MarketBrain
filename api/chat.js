// MarketBrain server-side OpenAI proxy.
// The API key exists only in Vercel's server environment; it is never sent to the browser.
const TEXT_MODEL = process.env.MB_OPENAI_MODEL || 'gpt-5.4-mini';
const VISION_MODEL = process.env.MB_OPENAI_VISION_MODEL || 'gpt-5.4-mini';
const MAX_MESSAGES = 12;
const MAX_TEXT_CHARS = 12000;
const MAX_SYSTEM_CHARS = 18000;
const MAX_IMAGE_BYTES = 3_000_000;
const windows = globalThis.__mbAiWindows || (globalThis.__mbAiWindows = new Map());

function send(res, status, body) {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.end(JSON.stringify(body));
}

function throttle(ip) {
  const now = Date.now();
  const recent = (windows.get(ip) || []).filter((time) => now - time < 60_000);
  if (recent.length >= 8) return false;
  recent.push(now);
  windows.set(ip, recent);
  if (windows.size > 4000) {
    for (const [key, times] of windows) {
      if (!times.length || now - times[times.length - 1] > 60_000) windows.delete(key);
    }
  }
  return true;
}

function extractText(response) {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim();
  }
  return (response.output || [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content || [])
    .filter((part) => part.type === 'output_text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { error: 'Use POST for an assistant message.' });
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return send(res, 503, { error: 'MarketBrain AI is not configured yet. Add OPENAI_API_KEY in Vercel.' });

  const origin = req.headers.origin;
  const host = req.headers.host;
  if (origin && host) {
    try {
      if (new URL(origin).host !== host) {
        return send(res, 403, { error: 'This MarketBrain site is not permitted to use the assistant.' });
      }
    } catch (_) {
      return send(res, 403, { error: 'Invalid request origin.' });
    }
  }

  const ip = (typeof req.headers['x-forwarded-for'] === 'string'
    ? req.headers['x-forwarded-for'].split(',')[0].trim()
    : '') || 'unknown';
  if (!throttle(ip)) {
    return send(res, 429, { error: 'A few too many requests. Please wait a minute and try again.' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) {
      return send(res, 400, { error: 'Invalid request body.' });
    }
  }
  if (!body || typeof body !== 'object') return send(res, 400, { error: 'Invalid request body.' });

  const system = typeof body.system === 'string' ? body.system.slice(0, MAX_SYSTEM_CHARS) : '';
  const incoming = Array.isArray(body.messages) ? body.messages.slice(-MAX_MESSAGES) : [];
  if (!system || !incoming.length) {
    return send(res, 400, { error: 'The assistant needs a question and its market context.' });
  }

  const total = system.length + incoming.reduce(
    (sum, item) => sum + (item && typeof item.text === 'string' ? item.text.length : 0),
    0
  );
  if (total > 24_000) return send(res, 413, { error: 'That conversation is too long. Shorten the context and try again.' });

  const input = [];
  let imageAttached = false;

  for (let index = 0; index < incoming.length; index += 1) {
    const item = incoming[index];
    if (!item || !['user', 'assistant'].includes(item.role) || typeof item.text !== 'string') continue;

    const content = [{ type: 'input_text', text: item.text.slice(0, MAX_TEXT_CHARS) }];
    if (item.role === 'user' && body.image && index === incoming.length - 1) {
      const image = body.image;
      if (typeof image.dataUrl !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(image.dataUrl)) {
        return send(res, 400, { error: 'Attach a JPEG, PNG, or WebP chart image.' });
      }
      const encoded = image.dataUrl.split(',')[1] || '';
      if (!encoded || encoded.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3)) {
        return send(res, 413, { error: 'That chart image is too large. Keep it under 3 MB.' });
      }
      content.push({ type: 'input_image', image_url: image.dataUrl, detail: 'high' });
      imageAttached = true;
    }
    input.push({ role: item.role, content });
  }

  if (!input.length) return send(res, 400, { error: 'No usable conversation messages were provided.' });

  try {
    const upstream = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: imageAttached ? VISION_MODEL : TEXT_MODEL,
        instructions: system,
        input,
        max_output_tokens: 1200,
      }),
    });

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const upstreamMessage = data.error && data.error.message;
      if (upstream.status === 401) {
        return send(res, 502, { error: 'OpenAI rejected the saved API key. Check OPENAI_API_KEY in Vercel.' });
      }
      if (upstream.status === 429) {
        const errorCode = data.error && typeof data.error.code === 'string' ? data.error.code : '';
        const errorType = data.error && typeof data.error.type === 'string' ? data.error.type : '';
        const detail = [errorCode, errorType].filter(Boolean).join(' / ');
        if (/insufficient_quota|billing|spend_limit|usage_limit/i.test(errorCode + ' ' + errorType)) {
          return send(res, 429, { error: 'OpenAI has blocked this request because the API project has reached its available credit or spending limit.' + (detail ? ' (' + detail + ')' : '') });
        }
        if (/rate_limit|slow_down/i.test(errorCode + ' ' + errorType)) {
          const retryAfter = upstream.headers.get('retry-after');
          if (retryAfter) res.setHeader('Retry-After', retryAfter);
          return send(res, 429, { error: 'OpenAI rate limit reached. Wait briefly before trying again.' + (detail ? ' (' + detail + ')' : '') });
        }
        return send(res, 429, { error: 'OpenAI rejected the request with HTTP 429.' + (detail ? ' (' + detail + ')' : '') });
      }
      if ((upstream.status === 400 || upstream.status === 404) && upstreamMessage && /model/i.test(upstreamMessage)) {
        return send(res, 502, { error: 'The selected OpenAI model is unavailable to this API project. Check MB_OPENAI_MODEL and MB_OPENAI_VISION_MODEL in Vercel.' });
      }
      return send(res, 502, { error: 'OpenAI could not complete the request. ' + (upstreamMessage || 'Check the server configuration.') });
    }

    const answer = extractText(data);
    if (!answer) return send(res, 502, { error: 'OpenAI returned no readable text.' });
    return send(res, 200, { answer });
  } catch (_) {
    return send(res, 502, { error: 'MarketBrain could not reach the OpenAI API.' });
  }
};
