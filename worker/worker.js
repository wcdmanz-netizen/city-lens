// City Lens discovery proxy (Cloudflare Worker).
// Keeps the Anthropic API key server-side, only answers the City Lens site, rate-limits per IP,
// and streams Claude's answer straight back so pins can drop onto the map as they arrive.
//
// Settings (Worker → Settings → Variables and Secrets):
//   ANTHROPIC_API_KEY  (Secret, required)
//   MODEL              (optional, default claude-sonnet-5-5)

const ALLOWED_ORIGINS = ['https://wcdmanz-netizen.github.io'];
const PER_IP_PER_HOUR = 6;
const hits = new Map(); // best-effort, per Worker instance

const SYSTEM = `You build city packs for City Lens, a phone app that floats nearby places over the camera view, gives walking directions, stamps, quizzes and a daily hidden-creature hunt.

Use web search to check what is open and current (closures, new openings, exhibitions on now, prices, opening hours). Prefer free and low-cost things. Cover a walkable central area first, then a few bigger outings.

OUTPUT FORMAT: newline-delimited JSON only. One complete JSON object per line, no markdown, no code fences, no commentary before, between or after the lines. Emit lines in this order:

1. {"type":"city","name":"<city>","country":"<country>","lat":<centre lat>,"lng":<centre lng>,"tz":"<IANA time zone>","intro":"<one sentence on why this city is fun to explore>","country_note":{"title":"Whose land is this?","body":"<2-3 sentences on the Indigenous or traditional peoples and place names, if relevant; otherwise a short note on the city's origins. Note that names and spellings vary.>"},"hunt":{"emoji":"<one emoji>","name":"<a creature or symbol tied to the city's story>","story":"<one sentence on why it belongs to this city>"}}
2. Then 16 places, each:
{"type":"place","id":"<kebab-id>","name":"<full name>","short":"<max 16 chars>","emoji":"<one emoji>","lat":<lat>,"lng":<lng>,"cost":<0 free | 1 under ~$10 | 2 paid>,"area":"<neighbourhood>","mins":<suggested visit minutes>,"tag":"<max 8 words hook>","blurb":"<2-4 sentences; may use <b> and <i> only>","tips":["<max 4 words>","<max 4 words>","<max 4 words>"],"lookFor":"<a specific thing to spot on site>","quiz":{"q":"<question>","a":["<option>","<option>","<option>"],"c":<index of correct option>},"link":"<official https URL>"}
   Use precise coordinates for the entrance or centre of each place. At least 10 places must be free. Include at least one major art gallery or museum, one green space, one viewpoint, one food spot and one thing that teaches local history or Indigenous culture where relevant.
3. Then 3 routes: {"type":"route","name":"<name>","desc":"<one sentence>","stops":["<place id>", ...3-5 ids]}
4. Then 1 quest: {"type":"mission","id":"quest","title":"<fun title>","emoji":"<emoji>","bonus":30,"when":"<best time of day, no dates>","intro":"<2 sentences>","steps":[{"type":"place","place":"<place id>","radius":150,"title":"<short>","task":"<what to do>","challenge":"<playful photo or conversation challenge>"},{"type":"walk","metres":400,"title":"Walk & talk","task":"<conversation prompt for the walk>","challenge":"<thing to spot>"},{"type":"place","place":"<place id>","radius":150,"title":"<short>","task":"<what to do>","challenge":"<challenge>"}]}
5. Finally: {"type":"done"}

Be accurate. Never invent places. If unsure a place still exists, leave it out. Keep every field short; this is read on a phone in the street.`;

function cors(origin) {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

async function callClaude(env, city, withSearch) {
  const body = {
    model: env.MODEL || 'claude-sonnet-5-5',
    max_tokens: 16000,
    stream: true,
    system: SYSTEM,
    messages: [{ role: 'user', content: `City: ${city}` }]
  };
  if (withSearch) body.tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }];
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const h = cors(origin);
    if (req.method === 'OPTIONS') return new Response(null, { headers: h });
    const url = new URL(req.url);
    if (req.method === 'GET' && url.pathname === '/health') {
      return Response.json({ ok: true, key: !!env.ANTHROPIC_API_KEY, model: env.MODEL || 'claude-sonnet-5-5' }, { headers: h });
    }
    if (req.method !== 'POST' || !ALLOWED_ORIGINS.includes(origin)) return new Response('Not allowed', { status: 403, headers: h });
    if (!env.ANTHROPIC_API_KEY) return new Response('The Worker has no ANTHROPIC_API_KEY secret yet.', { status: 500, headers: h });

    const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
    const now = Date.now();
    const recent = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
    if (recent.length >= PER_IP_PER_HOUR) return new Response(`Easy tiger: ${PER_IP_PER_HOUR} new cities an hour.`, { status: 429, headers: h });
    recent.push(now); hits.set(ip, recent);

    let city = '';
    try { city = String((await req.json()).city || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80); } catch {}
    if (city.length < 2) return new Response('Which city?', { status: 400, headers: h });

    let up = await callClaude(env, city, true);
    if (up.status === 400) up = await callClaude(env, city, false); // search unavailable: fall back to Claude's own knowledge
    if (!up.ok) {
      const detail = (await up.text()).slice(0, 400);
      return new Response(`Claude API error ${up.status}: ${detail}`, { status: 502, headers: h });
    }
    return new Response(up.body, { headers: { ...h, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
  }
};
