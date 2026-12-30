// MeshHub server: one search box over many 3D model marketplaces, plus a model library,
// printer tools and a print queue. Zero npm dependencies. Run: node server.js  (Node 18+)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream');

// Load .env (KEY=value lines) if present.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const store = require('./lib/store');
const settings = require('./lib/settings');
const library = require('./lib/library');
const watches = require('./lib/watches');
const queue = require('./lib/queue');
const bambu = require('./lib/bambu');
const printers = require('./lib/printers');
const { createRunner } = require('./lib/runner');
const { analyze } = require('./lib/mesh');
const { describePhoto } = require('./lib/photo');
const { fromAnalysis } = require('./lib/estimate');
const { fit } = require('./public/shared');
const { needsFile } = require('./adapters/_util');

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
const sourceById = (id) => SOURCES.find((s) => s.id === id);

// --- Cache -----------------------------------------------------------------
const cache = new Map(); const TTL = 5 * 60 * 1000;
async function cached(key, fn, fresh) {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.t < TTL) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return v;
}

async function searchAll(q, page, wanted, opts = {}) {
  const list = SOURCES.filter((s) => !wanted || wanted.includes(s.id));
  return Promise.all(list.map(async (s) => {
    const base = { id: s.id, name: s.name, color: s.color, access: s.access, link: s.searchUrl(q) };
    if (s.access === 'link') return { ...base, status: 'link', items: [] };
    const miss = missingKeys(s);
    if (miss.length) return { ...base, status: 'needs_key', error: `Set ${miss.join(', ')}`, items: [] };
    const t0 = Date.now();
    try {
      const r = await cached(`${s.id}|${q}|${page}`, () => s.search(q, { page, limit: 24 }), opts.fresh);
      return { ...base, status: 'ok', total: r.total ?? null, items: r.items, ms: Date.now() - t0 };
    } catch (e) {
      return { ...base, status: 'error', error: String(e.message || e).slice(0, 200), items: [], ms: Date.now() - t0 };
    }
  }));
}

// --- Model files: get one from a link or a site's download API ---------------
const temp = new Map(); // short-lived downloads used for estimates, so "add to library" needn't download again
const TEMP_TTL = 30 * 60 * 1000;
function tempGet(k) { const h = temp.get(k); return h && Date.now() - h.t < TEMP_TTL ? h : null; }
function tempSet(k, v) { temp.delete(k); temp.set(k, { ...v, t: Date.now() }); while (temp.size > 8) temp.delete(temp.keys().next().value); }

async function fetchModel(meta) {
  const key = meta.fileUrl || `${meta.srcId}:${meta.itemId}`;
  const hit = tempGet(key); if (hit) return hit;
  let url = meta.fileUrl, headers = {};
  if (!url) {
    const src = sourceById(meta.srcId);
    if (!src || !meta.itemId) throw new Error('Unknown model');
    if (!src.files || missingKeys(src).length) throw needsFile(src.name);
    const files = await src.files(meta.itemId);
    if (!files.length) throw needsFile(src.name);
    url = files[0].url; headers = files[0].headers || {};
  }
  const { buf, name } = await library.download(url, headers);
  const out = { buf, name, fileUrl: url };
  tempSet(key, out);
  return out;
}
const sourceKey = (m) => (m.srcId && m.itemId ? `${m.srcId}:${m.itemId}` : m.sourceKey || null);

function describe(analysis) {
  const s = settings.get();
  const dims = analysis.largestPart || analysis.dims || null;
  return { estimate: fromAnalysis(analysis, s.estimate), fit: fit(dims, s.printer.bed), fitDims: dims };
}
const withInfo = (e) => (e ? { ...e, ...describe(e.analysis) } : e);

async function addToLibrary(meta) {
  const known = library.findBySource({ sourceKey: sourceKey(meta), fileUrl: meta.fileUrl });
  if (known) return { entry: known, duplicate: true };
  const f = await fetchModel(meta);
  return library.addBuffer(f.buf, {
    name: f.name, title: meta.title, author: meta.author, image: meta.image, site: meta.site,
    pageUrl: meta.pageUrl, sourceKey: sourceKey(meta), fileUrl: f.fileUrl,
  });
}

function printablePlate(a) {
  if (!a || a.readyLevel !== 'sliced' || !/3MF/.test(a.format || '')) return null;
  const plate = (a.plates || []).find((p) => p.hasGcode);
  return plate ? plate.index : null;
}
async function printLibraryEntry(printer, entry, plate) {
  if (!entry) throw new Error('The model file is no longer in the library. Remove this job and add the model again.');
  const p = plate || printablePlate(entry.analysis);
  if (!p) throw new Error('Only sliced 3MF files can be sent to a Bambu printer. In Bambu Studio use "Export plate sliced file", then add that file.');
  return bambu.print(printers.cfg(printer), { data: library.readFile(entry), fileName: entry.file, plate: p });
}
const isPrintable = (q) => !!printablePlate(library.get(q.libraryId)?.analysis);

// The print queue runner: watches the printers and starts the next job (lib/runner.js).
const runner = createRunner({
  queue, printers, isPrintable,
  status: (cfg) => bambu.status(cfg),
  print: (printer, item) => printLibraryEntry(printer, library.get(item.libraryId), null),
  options: () => settings.get().queue,
  notify: (text) => (settings.get().alerts.ntfyUrl ? watches.ntfy(settings.get().alerts.ntfyUrl, text) : null),
});
const queueState = () => ({
  queue: queue.list(), printers: printers.list().map(printers.publicView),
  auto: settings.get().queue,
});

// --- HTTP helpers ------------------------------------------------------------
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.ico': 'image/x-icon',
};
const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0; let over = false;
    req.on('data', (c) => { n += c.length; if (n > limit) { if (!over) { over = true; reject(Object.assign(new Error('Upload too large'), { status: 413 })); } } else chunks.push(c); });
    req.on('end', () => { if (!over) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}
async function readJson(req) {
  const b = await readBody(req, 1024 * 1024);
  if (!b.length) return {};
  try { return JSON.parse(b.toString('utf8')); } catch { throw Object.assign(new Error('Bad JSON'), { status: 400 }); }
}
// Optional password (MESHHUB_PASSWORD): otherwise anyone on your network can use MeshHub,
// including starting prints. The browser asks once (any user name).
function authorized(req) {
  const pw = process.env.MESHHUB_PASSWORD; if (!pw) return true;
  const m = (req.headers.authorization || '').match(/^Basic\s+(.+)$/i);
  if (!m) return false;
  return Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':') === pw;
}
// Browsers name the page that sent a change in the Origin header. Refuse changes from other
// websites, so a page you happen to visit can't start prints or edit settings.
function fromOtherSite(req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.headers.origin === undefined) return false;
  let host; try { host = new URL(req.headers.origin).host; } catch { return true; }
  return host !== req.headers.host && host !== req.headers['x-forwarded-host']; // forwarded: behind Tailscale or a proxy
}
const fail = (res, e) => send(res, e.code === 'NEEDS_FILE' ? 422 : e.status || 502, { error: String(e.message || e), code: e.code || null });

// --- Routes --------------------------------------------------------------------
async function api(req, res, u) {
  const p = u.pathname; const M = req.method;
  const seg = p.split('/').filter(Boolean); // ['api', ...]

  if (p === '/api/sources') {
    return send(res, 200, SOURCES.map((s) => ({
      id: s.id, name: s.name, color: s.color, homepage: s.homepage, access: s.access,
      ready: s.access === 'link' || missingKeys(s).length === 0, needs: missingKeys(s),
      canDownload: !!s.files && missingKeys(s).length === 0, hasDetails: !!s.details && missingKeys(s).length === 0,
    })));
  }
  if (p === '/api/search') {
    const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
    if (!q) return send(res, 400, { error: 'Missing q' });
    const page = Math.max(1, Math.min(50, parseInt(u.searchParams.get('page') || '1', 10) || 1));
    const wanted = u.searchParams.get('sources')?.split(',').filter(Boolean);
    return send(res, 200, { q, page, sources: await searchAll(q, page, wanted) });
  }
  if (p === '/api/details') { // compare view: extra numbers from sites that offer them
    const src = sourceById(u.searchParams.get('src')); const id = u.searchParams.get('id');
    if (!src || !src.details || !id || missingKeys(src).length) return send(res, 200, { available: false });
    try { return send(res, 200, { available: true, ...(await cached(`d|${src.id}|${id}`, () => src.details(id))) }); }
    catch (e) { return send(res, 200, { available: false, error: String(e.message || e).slice(0, 200) }); }
  }

  if (p === '/api/settings') {
    if (M === 'GET') return send(res, 200, settings.publicView());
    if (M === 'POST') {
      try { return send(res, 200, settings.update(await readJson(req))); } catch (e) { return send(res, e.status || 400, { error: e.message }); }
    }
  }

  if (p === '/api/photo-search' && M === 'POST') {
    const img = await readBody(req, 6 * 1024 * 1024);
    const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    try { return send(res, 200, await describePhoto(img, mime, settings.get().photo)); }
    catch (e) { return send(res, e.code === 'NO_KEY' ? 412 : 502, { error: e.message, code: e.code || null }); }
  }

  // Saved searches
  if (p === '/api/watches') {
    if (M === 'GET') return send(res, 200, watches.list().map(watches.publicView));
    if (M === 'POST') {
      try { return send(res, 200, watches.publicView(watches.add(await readJson(req)))); } catch (e) { return send(res, 400, { error: e.message }); }
    }
  }
  if (p === '/api/watches/check' && M === 'POST') {
    const s = settings.get();
    const report = await watches.checkAll(searchAll, s.alerts.ntfyUrl ? (t) => watches.ntfy(s.alerts.ntfyUrl, t) : null);
    return send(res, 200, { report, watches: watches.list().map(watches.publicView) });
  }
  if (seg[1] === 'watches' && seg[2]) {
    if (M === 'DELETE' && !seg[3]) { watches.remove(seg[2]); return send(res, 200, { ok: true }); }
    if (seg[3] === 'seen' && M === 'POST') { const w = watches.markSeen(seg[2]); return w ? send(res, 200, watches.publicView(w)) : send(res, 404, { error: 'Not found' }); }
  }

  // Estimate: downloads to a short-lived cache, not the library
  if (p === '/api/estimate' && M === 'POST') {
    const meta = await readJson(req);
    const known = library.findBySource({ sourceKey: sourceKey(meta), fileUrl: meta.fileUrl });
    if (known) return send(res, 200, { inLibrary: true, entry: withInfo(known), analysis: known.analysis, ...describe(known.analysis) });
    try {
      const f = await fetchModel(meta);
      const analysis = analyze(f.buf, f.name);
      return send(res, 200, { inLibrary: false, file: f.name, size: f.buf.length, analysis, ...describe(analysis) });
    } catch (e) { return fail(res, e); }
  }

  // Library
  if (p === '/api/library' && M === 'GET') return send(res, 200, library.search(u.searchParams.get('q') || '').map(withInfo));
  if (p === '/api/library/fetch' && M === 'POST') {
    try { const r = await addToLibrary(await readJson(req)); return send(res, 200, { duplicate: r.duplicate, entry: withInfo(r.entry) }); }
    catch (e) { return fail(res, e); }
  }
  if (p === '/api/library/upload' && M === 'POST') {
    const buf = await readBody(req, library.MAX_BYTES);
    try {
      const g = (k) => u.searchParams.get(k) || undefined;
      const pageUrl = /^https?:\/\//i.test(g('pageUrl') || '') ? g('pageUrl') : undefined;
      const image = /^https?:\/\//i.test(g('image') || '') ? g('image') : undefined;
      const r = library.addBuffer(buf, { name: g('name') || 'model.stl', title: g('title'), author: g('author'), site: g('site'), sourceKey: g('sourceKey'), pageUrl, image });
      return send(res, 200, { duplicate: r.duplicate, entry: withInfo(r.entry) });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (seg[1] === 'library' && seg[2]) {
    const e = library.get(seg[2]);
    if (!e) return send(res, 404, { error: 'Not in library' });
    if (seg[3] === 'file' && M === 'GET') {
      // The file can be moved or deleted on the NAS behind MeshHub's back.
      let size; try { size = (await fs.promises.stat(library.filePath(e))).size; }
      catch { return send(res, 404, { error: 'The file is missing from the library folder' }); }
      res.writeHead(200, {
        'content-type': 'application/octet-stream', 'content-length': size,
        'content-disposition': `attachment; filename="${e.file.replace(/"/g, '')}"`,
      });
      return pipeline(fs.createReadStream(library.filePath(e)), res, () => {}); // a read error just ends the download
    }
    if (!seg[3] && M === 'DELETE') { library.remove(e.id); return send(res, 200, { ok: true }); }
    if (!seg[3] && M === 'PATCH') return send(res, 200, withInfo(library.update(e.id, await readJson(req))));
    if (!seg[3] && M === 'GET') return send(res, 200, withInfo(e));
  }

  // Printers
  if (p === '/api/printers') {
    if (M === 'GET') return send(res, 200, printers.list().map(printers.publicView));
    if (M === 'POST') { try { return send(res, 200, printers.publicView(printers.add(await readJson(req)))); } catch (e) { return send(res, 400, { error: e.message }); } }
  }
  if (seg[1] === 'printers' && seg[2]) {
    const pr = printers.get(seg[2]);
    if (!pr) return send(res, 404, { error: 'No such printer' });
    if (!seg[3] && M === 'PATCH') { try { return send(res, 200, printers.publicView(printers.update(pr.id, await readJson(req)))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (!seg[3] && M === 'DELETE') {
      if (pr.currentItemId) return send(res, 409, { error: `${pr.name} is printing a job from the queue. Remove it after the job ends.` });
      printers.remove(pr.id);
      for (const q of queue.list()) if (q.printerId === pr.id) queue.setPrinter(q.id, null); // back to any free printer
      return send(res, 200, { ok: true });
    }
    if (seg[3] === 'status' && M === 'GET') {
      try { const st = await bambu.status(printers.cfg(pr)); runner.observe(pr, st); return send(res, 200, st); }
      catch (e) { return send(res, 200, { connected: false, error: e.message }); }
    }
    if (seg[3] === 'cleared' && M === 'POST') {
      await runner.plateCleared(pr.id);
      if (settings.get().queue.autoAdvance) runner.poll().catch(() => {}); // start the next job now, not at the next check
      return send(res, 200, queueState());
    }
  }

  // Older single-printer routes: they use the first printer (or the one named).
  if (p === '/api/bambu/status') {
    const pr = printers.list()[0];
    if (!pr) return send(res, 200, { connected: false, error: 'Add your printer first (Settings > Printers)' });
    try { return send(res, 200, await bambu.status(printers.cfg(pr))); }
    catch (e) { return send(res, 200, { connected: false, error: e.message }); }
  }
  if (p === '/api/bambu/print' && M === 'POST') {
    const b = await readJson(req);
    const e = library.get(b.libraryId);
    if (!e) return send(res, 404, { error: 'Not in library' });
    if (!b.plate && !printablePlate(e.analysis)) return send(res, 409, { error: 'Only sliced 3MF files can be sent to a Bambu printer. In Bambu Studio use "Export plate sliced file", then add that file.' });
    try { return send(res, 200, { ok: true, ...(await runner.direct(b.printerId, (pr) => printLibraryEntry(pr, e, b.plate), { plateCleared: !!b.plateCleared })) }); }
    catch (err) { return send(res, 409, { error: err.message }); }
  }

  // Print queue
  if (p === '/api/queue') {
    if (M === 'GET') return send(res, 200, queue.list());
    if (M === 'POST') { const b = await readJson(req); return send(res, 200, { added: queue.add(b.items), queue: queue.list() }); }
  }
  if (p === '/api/queue/state' && M === 'GET') {
    runner.viewed();
    if (u.searchParams.get('check') === '1') await runner.poll().catch(() => {});
    return send(res, 200, queueState());
  }
  if (p === '/api/queue/auto' && M === 'POST') {
    const b = await readJson(req);
    try { settings.update({ queue: b }); } catch (e) { return send(res, 400, { error: e.message }); }
    if (settings.get().queue.autoAdvance) runner.poll().catch(() => {});
    return send(res, 200, queueState());
  }
  if (p === '/api/queue/download-all' && M === 'POST') {
    await queue.downloadAll(async (q) => (await addToLibrary(q)).entry);
    return send(res, 200, queue.list());
  }
  if (p === '/api/queue/reorder' && M === 'POST') { queue.reorder((await readJson(req)).ids); return send(res, 200, queue.list()); }
  if (p === '/api/queue/print-next' && M === 'POST') {
    const b = await readJson(req);
    try {
      const r = await runner.start({ printerId: b.printerId, plateCleared: !!b.plateCleared });
      return send(res, 200, { ok: true, sent: r.item, printer: r.printer, ...queueState() });
    } catch (e) { return send(res, 409, { error: e.message, ...queueState() }); }
  }
  if (p === '/api/queue/clear-done' && M === 'POST') { queue.clearDone(); return send(res, 200, queue.list()); }
  if (seg[1] === 'queue' && seg[2]) {
    const id = seg[2];
    if (!queue.get(id)) return send(res, 404, { error: 'That job is not in the queue any more.', queue: queue.list() });
    if (M === 'DELETE' && !seg[3]) { try { queue.remove(id); } catch (e) { return send(res, 409, { error: e.message, queue: queue.list() }); } return send(res, 200, queue.list()); }
    if (M === 'PATCH' && !seg[3]) {
      const b = await readJson(req);
      if (b.printerId !== undefined) {
        if (b.printerId && !printers.get(b.printerId)) return send(res, 400, { error: 'No such printer' });
        queue.setPrinter(id, b.printerId);
      }
      if (b.hold !== undefined) queue.setHold(id, b.hold);
      return send(res, 200, queue.list());
    }
    if (M === 'POST') {
      if (seg[3] === 'up' || seg[3] === 'down') { queue.move(id, seg[3] === 'up' ? -1 : 1); return send(res, 200, queue.list()); }
      if (seg[3] === 'top') { queue.toTop(id); return send(res, 200, queue.list()); }
      if (seg[3] === 'copy') { queue.copy(id); return send(res, 200, queue.list()); }
      if (seg[3] === 'again') { queue.again(id); return send(res, 200, queue.list()); }
      if (seg[3] === 'print') {
        const b = await readJson(req);
        try {
          const r = await runner.start({ itemId: id, printerId: b.printerId, plateCleared: !!b.plateCleared });
          return send(res, 200, { ok: true, sent: r.item, printer: r.printer, ...queueState() });
        } catch (e) { return send(res, 409, { error: e.message, ...queueState() }); }
      }
    }
  }
  return send(res, 404, { error: 'Unknown API route' });
}

const server = http.createServer(async (req, res) => {
  // Docker's health check: no data in it, so it works without the password
  if (req.url === '/api/health') return send(res, 200, { ok: true });
  if (!authorized(req)) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="MeshHub"' }); return res.end('Password required');
  }
  if (fromOtherSite(req)) return send(res, 403, { error: 'This request came from another website, so MeshHub blocked it.' });
  let u; try { u = new URL(req.url, 'http://x'); } catch { return send(res, 400, 'Bad path', 'text/plain'); }
  if (u.pathname.startsWith('/api/')) {
    try { return await api(req, res, u); }
    catch (e) { if (!res.headersSent) send(res, e.status || 500, { error: String(e.message || e) }); return; }
  }
  // Static files
  const root = path.join(__dirname, 'public');
  let rel; try { rel = decodeURIComponent(u.pathname); } catch { return send(res, 400, 'Bad path', 'text/plain'); }
  if (rel.includes('\0')) return send(res, 400, 'Bad path', 'text/plain');
  const file = path.normalize(path.join(root, rel === '/' ? 'index.html' : rel));
  if (!file.startsWith(root + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      // the page and service worker must update straight away; icons can be cached
      'cache-control': ext === '.png' ? 'public, max-age=86400' : 'no-cache',
    });
    res.end(data);
  });
});

function start(port = process.env.PORT || 3000) {
  const bad = store.checkWritable();
  if (bad) console.error('WARNING: ' + bad + '. Library, settings and saved searches will fail until this is fixed.');
  else {
    // A full disk must not stop MeshHub from starting.
    try { queue.recover(); } catch (e) { console.error('Could not reset interrupted downloads: ' + e.message); }
  }
  server.listen(port, () => {
    console.log(`MeshHub running at http://localhost:${port}  (data: ${store.DATA_DIR})`);
    for (const s of SOURCES) {
      const miss = missingKeys(s);
      console.log(`  ${s.access === 'link' ? '↗' : miss.length ? '✗' : '✓'} ${s.name}${miss.length ? ' (set ' + miss.join(', ') + ')' : ''}`);
    }
    const ps = printers.list();
    console.log(ps.length ? `  Printers: ${ps.map((x) => x.name).join(', ')}${settings.get().queue.autoAdvance ? ' (print queue auto-start on)' : ''}` : '  Bambu printer: not set up yet (Settings in the app)');
    runner.startTimer();
    watches.startScheduler(() => settings.get().alerts.everyHours, searchAll,
      (t) => (settings.get().alerts.ntfyUrl ? watches.ntfy(settings.get().alerts.ntfyUrl, t) : Promise.resolve()));
  });
}
if (require.main === module) start();
module.exports = { searchAll, SOURCES, server, start, runner };
