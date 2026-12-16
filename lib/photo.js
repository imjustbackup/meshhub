// Search by photo: a picture of a broken or missing part is described by Claude (Anthropic API),
// and the description becomes ordinary search words. Needs an Anthropic API key in Settings or
// ANTHROPIC_API_KEY. Without a key this feature is off and says so.
// Raw HTTPS is used (no SDK) to keep MeshHub free of npm packages.

const API = 'https://api.anthropic.com/v1/messages';
const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

const PROMPT = `This photo shows a physical object, usually a broken, worn or missing part that the owner wants to 3D print a replacement for.
Identify what the part is and what it belongs to (appliance, car, furniture, toy, tool...). Include brand or model only if it is clearly readable in the photo.
Reply with JSON only, no other text:
{"part": "short name of the part", "belongsTo": "what it is from, or null", "queries": ["3 to 5 short search phrases a person would type on Printables or Thingiverse, best first"], "notes": "one sentence on anything that limits the match (e.g. unreadable model number), or null"}`;

async function describePhoto(image, mime, { apiKey, model = 'claude-opus-5-5', timeoutMs = 60000 } = {}) {
  if (!apiKey) { const e = new Error('Photo search needs an Anthropic API key (Settings > Photo search)'); e.code = 'NO_KEY'; throw e; }
  if (!TYPES.has(mime)) throw new Error('Use a JPEG, PNG, WebP or GIF photo');
  if (image.length > 5 * 1024 * 1024) throw new Error('Photo is over 5 MB; send a smaller one');
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  let res, body;
  try {
    res = await fetch(API, {
      method: 'POST', signal: ctrl.signal,
      headers: {
        'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2026-10-21',
        'anthropic-beta': 'server-side-fallback-2026-07-01',
      },
      body: JSON.stringify({
        model, max_tokens: 1024, fallbacks: 'default',
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: [
          { type: 'image', source: { type: 'base64', media_type: mime, data: image.toString('base64') } },
          { type: 'text', text: PROMPT },
        ] }],
      }),
    });
    body = await res.json().catch(() => ({}));
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Photo search timed out' : `Could not reach the Anthropic API (${e.message})`);
  } finally { clearTimeout(t); }
  if (!res.ok) {
    const msg = body?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error('The Anthropic API key was rejected');
    throw new Error('Photo search failed: ' + msg);
  }
  if (body.stop_reason === 'refusal') throw new Error('The photo could not be described. Try another photo or type what the part is.');
  const text = (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  return parseReply(text);
}

function parseReply(text) {
  const m = String(text).match(/\{[\s\S]*\}/);
  if (!m) throw new Error('Photo search gave no usable answer');
  let j; try { j = JSON.parse(m[0]); } catch { throw new Error('Photo search gave no usable answer'); }
  const queries = (Array.isArray(j.queries) ? j.queries : []).map((q) => String(q).trim()).filter(Boolean).slice(0, 5);
  if (!queries.length && j.part) queries.push(String(j.part));
  if (!queries.length) throw new Error('Photo search could not tell what the part is');
  return { part: j.part || null, belongsTo: j.belongsTo || null, queries, notes: j.notes || null };
}

module.exports = { describePhoto, parseReply };
