// Shared helpers for source adapters.
const UA = 'MeshHub/0.1 (personal model search aggregator)';

async function fetchJson(url, opts = {}, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...opts,
      headers: { 'user-agent': UA, accept: 'application/json', ...(opts.headers || {}) },
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
    try { return JSON.parse(text); } catch { throw new Error(`Bad JSON: ${text.slice(0, 120)}`); }
  } finally { clearTimeout(t); }
}

// Every adapter returns items in this shape.
function item(o) {
  return {
    id: String(o.id), title: o.title || 'Untitled', url: o.url, image: o.image || null,
    author: o.author || null, likes: num(o.likes), downloads: num(o.downloads),
    price: o.price == null ? null : Number(o.price), // null/0 = free, number = USD
    currency: o.currency || 'USD', created: o.created || null, fileTypes: o.fileTypes || [],
  };
}
const num = (v) => (v == null || isNaN(Number(v)) ? null : Number(v));

module.exports = { fetchJson, item };
