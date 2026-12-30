// Model library on the NAS: every downloaded file is kept in DATA_DIR/library, indexed in
// library.json, searchable without internet, and never downloaded twice (same source link or
// same file contents = same entry).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { analyze, MODEL_EXT } = require('./mesh');

const LIB_DIR = () => path.join(store.DATA_DIR, 'library');
const MAX_BYTES = Number(process.env.MAX_DOWNLOAD_MB || 250) * 1024 * 1024;
const index = () => store.load('library', []);
const saveIndex = (l) => store.save('library', l);

function safeName(n) {
  const base = path.basename(String(n || 'model')).replace(/[^\w.\- ()]+/g, '_').replace(/^\.+/, '').slice(0, 120);
  return base || 'model';
}
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Download a file (http/https only), following redirects, capped at MAX_BYTES.
async function download(url, headers = {}, timeoutMs = 120000) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) links can be downloaded');
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'user-agent': 'MeshHub/0.2', ...headers }, redirect: 'follow', signal: ctrl.signal });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_BYTES) throw new Error(`File is ${Math.round(len / 1e6)} MB, over the ${MAX_BYTES / 1e6} MB limit`);
    const chunks = []; let total = 0;
    for await (const c of res.body) {
      total += c.length; if (total > MAX_BYTES) throw new Error(`File is over the ${MAX_BYTES / 1e6} MB limit`);
      chunks.push(c);
    }
    const buf = Buffer.concat(chunks);
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
    // A plain file name may hold a bare "%" ("100%_infill.stl"): keep it as written then.
    const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
    let name = m ? decode(m[1]) : decode(new URL(res.url || url).pathname.split('/').pop() || 'model');
    if (!path.extname(name)) name += guessExt(buf);
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type.includes('text/html')) throw new Error('That link opened a web page, not a model file');
    return { buf, name };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Download timed out');
    throw e;
  } finally { clearTimeout(t); }
}
function guessExt(buf) {
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) return '.3mf';
  if (/^\s*solid/.test(buf.subarray(0, 64).toString('latin1'))) return '.stl';
  if (buf.length >= 84 && 84 + buf.readUInt32LE(80) * 50 === buf.length) return '.stl';
  return '';
}

function findBySource(meta) {
  const l = index();
  return l.find((e) => (meta.sourceKey && e.sourceKeys?.includes(meta.sourceKey)) ||
    (meta.fileUrl && e.fileUrls?.includes(meta.fileUrl))) || null;
}

// Adds a file. Returns { entry, duplicate } — duplicate=true when the same file was already there.
function addBuffer(buf, meta = {}) {
  if (!buf || !buf.length) throw new Error('Empty file');
  if (buf.length > MAX_BYTES) throw new Error('File too large');
  const name = safeName(meta.name);
  const ext = path.extname(name).toLowerCase();
  if (!MODEL_EXT.has(ext) && ext !== '.zip') throw new Error('MeshHub keeps STL, 3MF, OBJ, G-code and ZIP files');
  let analysis; try { analysis = analyze(buf, name); } catch (e) { throw new Error(`Could not read ${name}: ${e.message}`); }
  const hash = sha(buf);
  const l = index();
  const existing = l.find((e) => e.sha256 === hash);
  if (existing) { mergeMeta(existing, meta); saveIndex(l); return { entry: existing, duplicate: true }; }
  const id = hash.slice(0, 16);
  const dir = store.ensureDir(path.join(LIB_DIR(), id));
  fs.writeFileSync(path.join(dir, name), buf);
  const entry = {
    id, sha256: hash, file: name, size: buf.length, addedAt: new Date().toISOString(),
    title: meta.title || name.replace(/\.[^.]+$/, ''), author: meta.author || null, image: meta.image || null,
    sources: [], sourceKeys: [], fileUrls: [], tags: meta.tags || [], analysis,
  };
  mergeMeta(entry, meta);
  l.unshift(entry); saveIndex(l);
  return { entry, duplicate: false };
}
function mergeMeta(e, m) {
  if (m.sourceKey && !e.sourceKeys.includes(m.sourceKey)) e.sourceKeys.push(m.sourceKey);
  if (m.fileUrl && !e.fileUrls.includes(m.fileUrl)) e.fileUrls.push(m.fileUrl);
  if (m.pageUrl && !e.sources.some((s) => s.url === m.pageUrl)) e.sources.push({ site: m.site || null, url: m.pageUrl });
  if (!e.image && m.image) e.image = m.image;
  if (!e.author && m.author) e.author = m.author;
}

// Search works offline: matches every word against title, file name, author, tags and site.
function search(q = '') {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
  const l = index();
  if (!words.length) return l;
  return l.filter((e) => {
    const hay = [e.title, e.file, e.author, ...(e.tags || []), ...e.sources.map((s) => s.site || '')].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
const get = (id) => index().find((e) => e.id === id) || null;
function filePath(e) {
  const p = path.join(LIB_DIR(), e.id, e.file);
  if (!p.startsWith(LIB_DIR() + path.sep)) throw new Error('Bad path');
  return p;
}
function readFile(e) { return fs.readFileSync(filePath(e)); }
function remove(id) {
  const l = index(); const e = l.find((x) => x.id === id);
  if (!e) return false;
  fs.rmSync(path.join(LIB_DIR(), e.id), { recursive: true, force: true });
  saveIndex(l.filter((x) => x.id !== id));
  return true;
}
function update(id, patch) {
  const l = index(); const e = l.find((x) => x.id === id); if (!e) return null;
  if (typeof patch.title === 'string' && patch.title.trim()) e.title = patch.title.trim().slice(0, 200);
  if (Array.isArray(patch.tags)) e.tags = patch.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 30);
  saveIndex(l); return e;
}

module.exports = { download, addBuffer, findBySource, search, get, readFile, filePath, remove, update, safeName, MAX_BYTES };
