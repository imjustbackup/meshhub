// MeshHub server: one search box over many 3D model marketplaces.
// Zero dependencies. Run: node server.js  (Node 18+)
const http = require('http');
const fs = require('fs');
const path = require('path');

// Load .env (KEY=value lines) if present.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// --- Source registry -------------------------------------------------------
// 1) API adapters: every file in ./adapters not starting with "_".
// 2) Link-only sources: entries in sources.json (no API, just an "open search" link).
function loadSources() {
  const dir = path.join(__dirname, 'adapters');
  const adapters = fs.readdirSync(dir)
    .filter((f) => f.endsWith('.js') && !f.startsWith('_'))
    .map((f) => require(path.join(dir, f)));
  const cfgFile = path.join(__dirname, 'sources.json');
  const cfg = fs.existsSync(cfgFile) ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : {};
  const disabled = new Set(cfg.disabled || []);
  const links = (cfg.linkOnly || []).map((s) => ({
    ...s, access: 'link', requires: [],
    searchUrl: (q) => s.searchUrlTemplate.replace('{query}', encodeURIComponent(q)),
  }));
  return [...adapters, ...links].filter((s) => !disabled.has(s.id))
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}
const SOURCES = loadSources();
const missingKeys = (s) => (s.requires || []).filter((k) => !process.env[k]);

// --- Cache -----------------------------------------------------------------
const cache = new Map(); const TTL = 5 * 60 * 1000;
async function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return v;
}

async function searchAll(q, page, wanted) {
  const list = SOURCES.filter((s) => !wanted || wanted.includes(s.id));
  return Promise.all(list.map(async (s) => {
    const base = { id: s.id, name: s.name, color: s.color, access: s.access, link: s.searchUrl(q) };
    if (s.access === 'link') return { ...base, status: 'link', items: [] };
    const miss = missingKeys(s);
    if (miss.length) return { ...base, status: 'needs_key', error: `Set ${miss.join(', ')}`, items: [] };
    const t0 = Date.now();
    try {
      const r = await cached(`${s.id}|${q}|${page}`, () => s.search(q, { page, limit: 24 }));
      return { ...base, status: 'ok', total: r.total ?? null, items: r.items, ms: Date.now() - t0 };
    } catch (e) {
      return { ...base, status: 'error', error: String(e.message || e).slice(0, 200), items: [], ms: Date.now() - t0 };
    }
  }));
}

// --- HTTP ------------------------------------------------------------------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type + '; charset=utf-8' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/sources') {
    return send(res, 200, SOURCES.map((s) => ({
      id: s.id, name: s.name, color: s.color, homepage: s.homepage, access: s.access,
      ready: s.access === 'link' || missingKeys(s).length === 0, needs: missingKeys(s),
    })));
  }
  if (u.pathname === '/api/search') {
    const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
    if (!q) return send(res, 400, { error: 'Missing q' });
    const page = Math.max(1, Math.min(50, parseInt(u.searchParams.get('page') || '1', 10) || 1));
    const wanted = u.searchParams.get('sources')?.split(',').filter(Boolean);
    try {
      return send(res, 200, { q, page, sources: await searchAll(q, page, wanted) });
    } catch (e) {
      return send(res, 500, { error: String(e.message || e) });
    }
  }
  // Static files
  const root = path.join(__dirname, 'public');
  let rel; try { rel = decodeURIComponent(u.pathname); } catch { return send(res, 400, 'Bad path', 'text/plain'); }
  const file = path.normalize(path.join(root, rel === '/' ? 'index.html' : rel));
  if (!file.startsWith(root + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  server.listen(port, () => {
    console.log(`MeshHub running at http://localhost:${port}`);
    for (const s of SOURCES) {
      const miss = missingKeys(s);
      console.log(`  ${s.access === 'link' ? '↗' : miss.length ? '✗' : '✓'} ${s.name}${miss.length ? ' (set ' + miss.join(', ') + ')' : ''}`);
    }
  });
}
module.exports = { searchAll, SOURCES };
