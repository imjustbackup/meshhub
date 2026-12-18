// MeshHub web app. Talks to the MeshHub server (server.js) through /api/*.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '–' : n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : n);
const { PRINTERS, fit, groupDuplicates, readyHint } = window.MeshShared;
const dur = (s) => { if (s == null) return '–'; const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h}h ${m}m` : `${m}m`; };
const mm = (d) => (d ? `${d.x} × ${d.y} × ${d.z} mm` : '–');
const READY = {
  sliced: ['Sliced, ready to print', 'bg-emerald-500 text-black'],
  profile: ['Has print profile', 'bg-teal-500 text-black'],
  '3mf': ['3MF (may have settings)', 'bg-slate-600'],
  model: ['Model only (needs slicing)', 'bg-slate-700'],
};
const FIT = {
  fits: ['Fits your printer', 'bg-emerald-700'], fits_rotated: ['Fits if turned', 'bg-amber-500 text-black'],
  too_big: ['Too big for your printer', 'bg-red-600'], unknown: ['Size unknown', 'bg-slate-700'],
};

async function api(path, opts = {}) {
  const o = { ...opts };
  if (o.json !== undefined) { o.method = o.method || 'POST'; o.headers = { 'content-type': 'application/json' }; o.body = JSON.stringify(o.json); delete o.json; }
  const res = await fetch(path, o);
  let body = null; try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) { const e = new Error((body && body.error) || 'HTTP ' + res.status); e.status = res.status; e.code = body && body.code; e.body = body; throw e; }
  return body;
}

// ---------------- state ----------------
let SOURCES = [], SETTINGS = null;
const off = new Set(JSON.parse(localStorage.off || '[]'));
let results = {}, query = '', page = 1, lastStatus = {}, reqId = 0;
let saved = JSON.parse(localStorage.saved || '[]');
const selected = new Map(); // key -> item
let libIndex = new Map(); // "src:id" -> library entry
const measured = new Map(); // "src:id" -> { fit, readyLevel } from estimates this session
const shown = new Map(); // key -> item currently on screen

// ---------------- start ----------------
async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  window.addEventListener('online', () => $('offline').classList.add('hidden'));
  window.addEventListener('offline', () => $('offline').classList.remove('hidden'));
  if (!navigator.onLine) $('offline').classList.remove('hidden');
  renderSaved();
  try {
    [SOURCES, SETTINGS] = await Promise.all([api('/api/sources'), api('/api/settings')]);
  } catch (e) {
    $('empty').innerHTML = '<i class="fa-solid fa-plug-circle-xmark text-5xl mb-4 block text-red-400"></i>MeshHub server not reachable (' + esc(e.message) + ').<br>Start it with <code>node server.js</code>; a static web server alone can\'t run searches.';
    loadLibrary(); return;
  }
  $('fMerge').checked = SETTINGS.filters.mergeDuplicates;
  $('fFit').checked = SETTINGS.filters.hideTooBig;
  renderSources();
  loadLibrary(); loadQueue(); loadWatches();
  setInterval(loadWatches, 10 * 60 * 1000);
  const q = new URLSearchParams(location.search).get('q'); if (q) { $('q').value = q; search(q); }
}

function renderSources(status = {}) {
  $('sources').innerHTML = SOURCES.map((s) => {
    const st = status[s.id]; let badge = '';
    if (!s.ready) badge = '<i class="fa-solid fa-key text-amber-400" title="Needs API key: ' + esc(s.needs.join(', ')) + '"></i>';
    else if (s.access === 'link') badge = '<i class="fa-solid fa-arrow-up-right-from-square text-slate-400" title="No API: opens site search"></i>';
    else if (st?.status === 'ok') badge = `<span class="text-emerald-400 font-mono">${fmt(st.total ?? st.items.length)}</span>`;
    else if (st?.status === 'error') badge = `<i class="fa-solid fa-triangle-exclamation text-red-400" title="${esc(st.error)}"></i>`;
    else if (st === 'loading') badge = '<i class="fa-solid fa-spinner fa-spin text-slate-400"></i>';
    return `<button class="chip ${off.has(s.id) ? 'off' : ''} flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-900 border text-sm" style="border-color:${esc(s.color)}" data-id="${esc(s.id)}">
      <span class="w-2 h-2 rounded-full" style="background:${esc(s.color)}"></span>${esc(s.name)} ${badge}</button>`;
  }).join('');
  document.querySelectorAll('.chip').forEach((b) => (b.onclick = () => {
    const id = b.dataset.id; off.has(id) ? off.delete(id) : off.add(id);
    localStorage.off = JSON.stringify([...off]); renderSources(lastStatus); renderGrid();
  }));
}

// ---------------- search ----------------
async function search(q, more = false) {
  const my = ++reqId;
  query = q; page = more ? page + 1 : 1;
  if (!more) { results = {}; history.replaceState(null, '', '?q=' + encodeURIComponent(q)); }
  const ids = SOURCES.filter((s) => s.ready).map((s) => s.id);
  ids.forEach((id) => (lastStatus[id] = 'loading')); renderSources(lastStatus);
  $('empty').classList.add('hidden'); $('more').classList.add('hidden');
  if (!more) $('grid').innerHTML = '<div class="col-span-full text-center text-slate-400 py-16"><i class="fa-solid fa-spinner fa-spin"></i> Searching ' + ids.length + ' sources…</div>';
  let r;
  try { r = await api(`/api/search?q=${encodeURIComponent(q)}&page=${page}`); } catch (e) {
    if (my !== reqId) return;
    lastStatus = {}; renderSources(lastStatus); if (more) page--;
    $('grid').innerHTML = '<div class="col-span-full text-center text-red-400 py-16">Search failed: ' + esc(navigator.onLine ? e.message : 'you are offline') + '</div>';
    return;
  }
  if (my !== reqId) return; // a newer search started; drop this stale answer
  lastStatus = {};
  for (const s of r.sources) {
    lastStatus[s.id] = s;
    results[s.id] = (results[s.id] || []).concat(s.items.map((it) => ({ ...it, src: s })));
  }
  renderSources(lastStatus);
  $('links').innerHTML = r.sources.filter((s) => ['link', 'needs_key', 'error'].includes(s.status))
    .map((s) => `<a target="_blank" rel="noopener" href="${esc(s.link)}" class="text-xs px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 hover:border-orange-500">
      Search “${esc(q)}” on ${esc(s.name)} <i class="fa-solid fa-arrow-up-right-from-square ml-1"></i></a>`).join('');
  $('watchBtn').classList.remove('hidden');
  renderGrid();
  $('more').classList.toggle('hidden', !r.sources.some((s) => s.items.length >= 20));
}

const keyOf = (it) => (it.src ? it.src.id : it.srcId) + ':' + it.id;
function knownInfo(it) { // fit + ready level we actually measured (library or estimate)
  const k = keyOf(it); const lib = libIndex.get(k);
  if (lib) return { fit: lib.fit, readyLevel: lib.analysis?.readyLevel, inLibrary: true };
  return measured.get(k) || null;
}
function visible() {
  const price = $('price').value, sort = $('sort').value;
  const hideBig = $('fFit').checked, readyOnly = $('fReady').checked;
  const keep = (it) => {
    if (!(price === 'all' || (price === 'free' ? !it.price : it.price > 0))) return false;
    const k = knownInfo(it);
    if (hideBig && k && k.fit === 'too_big') return false;
    if (hideBig && SETTINGS?.filters.hideUnknownSize && !(k && k.fit && k.fit !== 'unknown')) return false;
    if (readyOnly) { const lvl = k?.readyLevel || readyHint(it); if (!lvl || lvl === 'model') return false; }
    return true;
  };
  const lists = Object.entries(results).filter(([id]) => !off.has(id)).map(([, l]) => l.filter(keep));
  let out;
  if (sort === 'mix') { // round-robin so each site's top hits show near the top
    out = []; for (let i = 0; lists.some((l) => l[i]); i++) lists.forEach((l) => l[i] && out.push(l[i]));
  } else {
    const key = { likes: (x) => x.likes ?? -1, downloads: (x) => x.downloads ?? -1, new: (x) => Date.parse(x.created) || 0 }[sort];
    out = lists.flat().sort((a, b) => key(b) - key(a));
  }
  return $('fMerge').checked ? groupDuplicates(out) : out.map((x) => ({ ...x, alts: [] }));
}
function renderGrid() {
  if (!query) return;
  const items = visible();
  const merged = items.reduce((n, it) => n + (it.alts?.length || 0), 0);
  $('summary').textContent = `${items.length} results for “${query}”` + (merged ? ` (${merged} duplicates merged)` : '');
  $('fitNote').classList.toggle('hidden', !$('fFit').checked);
  $('fitNote').textContent = `Printer: ${PRINTERS[SETTINGS.printer.preset]?.name || 'Custom'} (${mm(SETTINGS.printer.bed)}). Sites don't publish model sizes, so MeshHub only knows a size after you tap Estimate or keep the file in your library. Models with an unknown size stay visible${SETTINGS.filters.hideUnknownSize ? ' — except you set Settings to hide them' : ''}.`;
  shown.clear();
  $('grid').innerHTML = items.length ? items.map(card).join('') : '<div class="col-span-full text-center text-slate-500 py-16">No results. Try the site links above.</div>';
}
function card(it) {
  const key = keyOf(it); shown.set(key, it); for (const a of it.alts || []) shown.set(keyOf(a), a);
  const isSaved = saved.some((s) => s.key === key), isSel = selected.has(key);
  const k = knownInfo(it); const lvl = k?.readyLevel || readyHint(it);
  const ready = lvl && lvl !== 'model' ? `<span class="badge ${READY[lvl][1]}">${READY[lvl][0]}</span>` : '';
  const fitB = k?.fit ? `<span class="badge ${FIT[k.fit][1]}">${FIT[k.fit][0]}</span>` : '';
  const also = (it.alts || []).map((a) => `<a href="${esc(a.url)}" target="_blank" rel="noopener" class="badge" style="background:${esc(a.src.color)}">${esc(a.src.name)}</a>`).join(' ');
  return `<div class="card ${isSel ? 'sel' : ''} rounded-xl overflow-hidden bg-slate-900 border border-slate-800 flex flex-col">
    <div class="block aspect-square bg-slate-950 relative overflow-hidden">
      <a href="${esc(it.url)}" target="_blank" rel="noopener">${it.image ? `<img loading="lazy" src="${esc(it.image)}" class="absolute inset-0 w-full h-full object-cover" onerror="this.remove()">` : ''}</a>
      <span class="absolute top-2 left-2 badge" style="background:${esc(it.src.color)}">${esc(it.src.name)}</span>
      <span class="absolute top-2 right-2 badge ${it.price ? 'bg-amber-500 text-black' : 'bg-emerald-600'}">${it.price ? '$' + it.price.toFixed(2) : 'Free'}</span>
      <label class="absolute bottom-2 left-2 bg-slate-900/80 rounded px-1.5 py-0.5 text-xs cursor-pointer"><input type="checkbox" data-act="select" data-key="${esc(key)}" ${isSel ? 'checked' : ''}> Pick</label>
      <div class="absolute bottom-2 right-2 flex flex-col items-end gap-1">${ready}${fitB}${k?.inLibrary ? '<span class="badge bg-sky-600">In library</span>' : ''}</div>
    </div>
    <div class="p-3 flex-1 flex flex-col gap-1">
      <a href="${esc(it.url)}" target="_blank" rel="noopener" class="font-semibold text-sm leading-snug line-clamp-2 hover:text-orange-400">${esc(it.title)}</a>
      <div class="text-xs text-slate-400 truncate">${esc(it.author || '')}</div>
      ${also ? `<div class="text-[11px] text-slate-400">Also on ${also}</div>` : ''}
      <div class="mt-auto flex items-center justify-between text-xs text-slate-400 pt-2">
        <span><i class="fa-solid fa-heart"></i> ${fmt(it.likes)} &nbsp; <i class="fa-solid fa-download"></i> ${fmt(it.downloads)}</span>
        <span class="flex gap-3">
          <button data-act="estimate" data-key="${esc(key)}" title="Size, fit, time and filament"><i class="fa-solid fa-ruler-combined text-sky-400"></i></button>
          <button data-act="save" data-key="${esc(key)}" title="Bookmark"><i class="fa-${isSaved ? 'solid' : 'regular'} fa-bookmark text-orange-400"></i></button>
        </span>
      </div>
    </div></div>`;
}
const metaOf = (it) => ({
  srcId: it.src ? it.src.id : it.srcId, itemId: it.id, title: it.title, author: it.author, image: it.image,
  pageUrl: it.url, site: it.src ? it.src.name : it.srcName,
});

$('grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const it = shown.get(b.dataset.key);
  if (b.dataset.act === 'save') toggleSave(b.dataset.key);
  if (b.dataset.act === 'estimate' && it) openEstimate(it);
});
$('grid').addEventListener('change', (e) => {
  const b = e.target.closest('[data-act="select"]'); if (!b) return;
  const it = shown.get(b.dataset.key); if (!it) return;
  b.checked ? selected.set(b.dataset.key, it) : selected.delete(b.dataset.key);
  b.closest('.card').classList.toggle('sel', b.checked);
  renderSelBar();
});
function renderSelBar() {
  $('selBar').classList.toggle('hidden', !selected.size);
  $('selCount').textContent = `${selected.size} picked`;
  $('cmpBtn').disabled = selected.size < 1;
}
$('selClear').onclick = () => { selected.clear(); renderSelBar(); renderGrid(); };

// ---------------- bookmarks ----------------
function toggleSave(key) {
  const it = shown.get(key); const m = saved.find((s) => s.key === key) || (it && { key, title: it.title, url: it.url, image: it.image, src: it.src.name });
  if (!m) return;
  saved = saved.some((s) => s.key === key) ? saved.filter((s) => s.key !== key) : [m, ...saved];
  localStorage.saved = JSON.stringify(saved); renderSaved(); renderGrid();
}
function renderSaved() {
  $('savedCount').textContent = saved.length;
  $('savedList').innerHTML = saved.length ? saved.map((m) => `<div class="flex gap-3 items-center bg-slate-950 rounded-lg p-2">
    ${m.image ? `<img src="${esc(m.image)}" class="w-12 h-12 rounded object-cover" onerror="this.remove()">` : ''}
    <a href="${esc(m.url)}" target="_blank" rel="noopener" class="flex-1 text-sm hover:text-orange-400">${esc(m.title)}<div class="text-xs text-slate-500">${esc(m.src)}</div></a>
    <button data-unsave="${esc(m.key)}"><i class="fa-solid fa-trash text-slate-500"></i></button></div>`).join('')
    : '<p class="text-slate-500 text-sm">Nothing bookmarked yet.</p>';
}
$('savedList').onclick = (e) => { const b = e.target.closest('[data-unsave]'); if (!b) return; saved = saved.filter((s) => s.key !== b.dataset.unsave); localStorage.saved = JSON.stringify(saved); renderSaved(); if (query) renderGrid(); };

// ---------------- modal + panels ----------------
function modal(html) { $('modalBody').innerHTML = html; $('modal').classList.remove('hidden'); }
function closeModal() { $('modal').classList.add('hidden'); }
$('modal').addEventListener('click', (e) => { if (e.target === $('modal') || e.target.closest('[data-close-modal]')) closeModal(); });
document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => {
  $(b.dataset.open).classList.remove('hidden');
  if (b.dataset.open === 'libPanel') loadLibrary(); if (b.dataset.open === 'queuePanel') loadQueue(); if (b.dataset.open === 'watchPanel') loadWatches();
}));
document.querySelectorAll('.panel').forEach((p) => p.addEventListener('click', (e) => { if (e.target === p || e.target.closest('[data-close]')) p.classList.add('hidden'); }));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden')); } });

// ---------------- estimate (time, filament, fit, ready-to-print) ----------------
function estimateHtml(r) {
  const a = r.analysis || {}; const est = r.estimate;
  const lvl = a.readyLevel || 'model';
  const rows = [
    ['File', esc(r.file || r.entry?.file || '') + (r.size ? ` (${(r.size / 1e6).toFixed(1)} MB)` : '')],
    ['Size', mm(a.dims) + (a.parts > 1 ? ` <span class="text-slate-400">(${a.parts} parts; largest ${mm(a.largestPart)})</span>` : '')],
    ['Your printer', `<span class="badge ${FIT[r.fit][1]}">${FIT[r.fit][0]}</span> <span class="text-slate-400">${esc(mm(SETTINGS.printer.bed))}</span>`],
    ['Print-ready', `<span class="badge ${READY[lvl][1]}">${READY[lvl][0]}</span>${a.printerModel ? ' <span class="text-slate-400">for ' + esc(a.printerModel) + '</span>' : ''}`],
  ];
  if (est) {
    rows.push(['Print time', est.exact ? `${dur(est.timeSec)} <span class="text-slate-400">(from the slicer, in the file)</span>` : `about ${dur(est.timeSec)} <span class="text-slate-400">(range ${dur(est.range.timeSec[0])} to ${dur(est.range.timeSec[1])})</span>`]);
    rows.push(['Filament', est.exact ? `${est.grams} g <span class="text-slate-400">(from the slicer)</span>` : `about ${est.grams} g <span class="text-slate-400">(${est.range.grams[0]}–${est.range.grams[1]} g, ${esc(est.assumptions.material)}, ${Math.round(est.assumptions.infill * 100)}% infill, no supports)</span>`]);
    if (est.plates && est.plates.length > 1) rows.push(['Plates', est.plates.map((p) => `Plate ${p.index}: ${dur(p.timeSec)}, ${p.grams ?? '–'} g`).join('<br>')]);
  }
  if (a.contents) rows.push(['Files in ZIP', a.contents.map((c) => esc(c.name) + (c.error ? ' (could not read)' : ' ' + mm(c.dims))).join('<br>')]);
  return `<table class="cmp w-full">${rows.map(([k, v]) => `<tr><th class="text-slate-400 w-32">${k}</th><td>${v}</td></tr>`).join('')}</table>
    ${est && !est.exact ? '<p class="text-xs text-slate-400 mt-2">Rough estimate from the model\'s volume. Your slicer will differ, especially with supports.</p>' : ''}`;
}
async function openEstimate(it) {
  const meta = metaOf(it);
  modal(`<div class="flex justify-between mb-3"><h3 class="font-bold">${esc(it.title)}</h3><button data-close-modal><i class="fa-solid fa-xmark"></i></button></div>
    <div id="estBody" class="text-sm text-slate-300"><i class="fa-solid fa-spinner fa-spin"></i> Getting the file to measure it…</div>`);
  let r;
  try { r = await api('/api/estimate', { json: meta }); } catch (e) {
    $('estBody').innerHTML = e.code === 'NEEDS_FILE'
      ? `<p class="mb-3">${esc(e.message)}</p><div class="flex flex-wrap gap-2"><a class="btn" target="_blank" rel="noopener" href="${esc(it.url)}">Open on ${esc(meta.site)} <i class="fa-solid fa-arrow-up-right-from-square"></i></a>
         <label class="btn btn-o cursor-pointer"><i class="fa-solid fa-upload"></i> Add the downloaded file<input type="file" class="hidden" id="estUpload" accept=".stl,.3mf,.obj,.gcode,.zip"></label></div>`
      : `<p class="text-red-400">${esc(e.message)}</p>`;
    const up = $('estUpload');
    if (up) up.onchange = async () => {
      const f = up.files[0]; if (!f) return;
      $('estBody').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Adding to library…';
      try { const res = await uploadFile(f, it); await loadLibrary(); showEstimateResult(it, { ...res.entry, inLibrary: true, entry: res.entry, file: res.entry.file, size: res.entry.size }); }
      catch (err) { $('estBody').innerHTML = `<p class="text-red-400">${esc(err.message)}</p>`; }
    };
    return;
  }
  showEstimateResult(it, r);
}
function showEstimateResult(it, r) {
  const a = r.analysis || r.entry?.analysis || {};
  measured.set(keyOf(it), { fit: r.fit, readyLevel: a.readyLevel });
  const entry = r.entry;
  const canPrint = entry && a.readyLevel === 'sliced' && /3MF/.test(a.format || '');
  $('estBody').innerHTML = estimateHtml({ ...r, analysis: a }) + `<div class="flex flex-wrap gap-2 mt-4">
    ${entry ? `<span class="badge bg-sky-600 self-center">In your library</span>` : `<button class="btn btn-o" id="estKeep"><i class="fa-solid fa-box-archive"></i> Keep in library</button>`}
    <button class="btn" id="estQueue"><i class="fa-solid fa-list-check"></i> Add to print queue</button>
    ${canPrint ? `<button class="btn" id="estPrint"><i class="fa-solid fa-print"></i> Send to Bambu</button>` : ''}
    <a class="btn" target="_blank" rel="noopener" href="${esc(it.url)}">Open on site</a></div><div id="estMsg" class="text-sm mt-2"></div>`;
  const keep = $('estKeep');
  if (keep) keep.onclick = async () => {
    keep.disabled = true;
    try { const res = await api('/api/library/fetch', { json: metaOf(it) }); $('estMsg').textContent = res.duplicate ? 'Already in your library.' : 'Saved to your library.'; await loadLibrary(); showEstimateResult(it, { ...r, entry: res.entry, inLibrary: true }); }
    catch (e) { $('estMsg').innerHTML = `<span class="text-red-400">${esc(e.message)}</span>`; keep.disabled = false; }
  };
  $('estQueue').onclick = async () => { await addToQueue([it]); $('estMsg').textContent = 'Added to the print queue.'; };
  const pr = $('estPrint'); if (pr) pr.onclick = () => sendToPrinter(entry, $('estMsg'));
  renderGrid();
}

// ---------------- compare ----------------
$('cmpBtn').onclick = async () => {
  const items = [];
  for (const it of selected.values()) { items.push(it); for (const a of it.alts || []) items.push(a); }
  const list = items.slice(0, 8);
  const cell = (v) => (v == null || v === '' ? '<span class="text-slate-500">–</span>' : esc(v));
  const render = (details) => {
    const rows = [
      ['Site', (it) => `<span class="badge" style="background:${esc(it.src.color)}">${esc(it.src.name)}</span>`],
      ['Creator', (it) => cell(it.author)],
      ['Likes', (it) => cell(fmt(details[keyOf(it)]?.likes ?? it.likes))],
      ['Downloads', (it) => cell(fmt(details[keyOf(it)]?.downloads ?? it.downloads))],
      ['Prints / makes', (it) => cell(fmt(details[keyOf(it)]?.prints ?? it.prints))],
      ['License', (it) => cell(details[keyOf(it)]?.license ?? it.license)],
      ['Price', (it) => (it.price ? '$' + it.price.toFixed(2) : 'Free')],
      ['Files', (it) => cell((it.fileTypes || []).join(', '))],
      ['Print-ready', (it) => { const l = knownInfo(it)?.readyLevel || readyHint(it); return l ? READY[l][0] : '<span class="text-slate-500">–</span>'; }],
      ['Fits printer', (it) => { const k = knownInfo(it); return k?.fit ? FIT[k.fit][0] : '<span class="text-slate-500">Tap Estimate</span>'; }],
    ];
    return `<div class="flex justify-between mb-3"><h3 class="font-bold">Compare ${list.length} models</h3><button data-close-modal><i class="fa-solid fa-xmark"></i></button></div>
      <div class="overflow-x-auto"><table class="cmp min-w-full"><tr><th></th>${list.map((it) => `<th><a href="${esc(it.url)}" target="_blank" rel="noopener" class="hover:text-orange-400">${esc(it.title)}</a></th>`).join('')}</tr>
      ${rows.map(([name, f]) => `<tr><th class="text-slate-400">${name}</th>${list.map((it) => `<td>${f(it)}</td>`).join('')}</tr>`).join('')}</table></div>
      <p class="text-xs text-slate-400 mt-2">A dash means the site doesn't share that number. Prints and license come from each site's model page where MeshHub can read it (Thingiverse with a key; Printables is tried but not guaranteed).</p>`;
  };
  const details = {};
  modal(render(details));
  await Promise.all(list.map(async (it) => {
    if (!SOURCES.find((s) => s.id === it.src.id)?.hasDetails) return;
    try { const d = await api(`/api/details?src=${encodeURIComponent(it.src.id)}&id=${encodeURIComponent(it.id)}`); if (d.available) details[keyOf(it)] = d; } catch { /* keep dash */ }
  }));
  if (!$('modal').classList.contains('hidden')) $('modalBody').innerHTML = render(details);
};

// ---------------- photo search ----------------
$('photoBtn').onclick = () => $('photoInput').click();
$('photoInput').onchange = async () => {
  const f = $('photoInput').files[0]; $('photoInput').value = ''; if (!f) return;
  const box = $('photoInfo'); box.classList.remove('hidden');
  box.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Looking at your photo…';
  try {
    const blob = await shrinkImage(f);
    const r = await api('/api/photo-search', { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
    box.innerHTML = `<div class="mb-2"><i class="fa-solid fa-camera text-orange-400"></i> Looks like: <b>${esc(r.part || 'a part')}</b>${r.belongsTo ? ' from ' + esc(r.belongsTo) : ''}.
      ${r.notes ? `<span class="text-slate-400">${esc(r.notes)}</span>` : ''}</div>
      <div class="flex flex-wrap gap-2">${r.queries.map((q) => `<button class="btn" data-q="${esc(q)}">${esc(q)}</button>`).join('')}
      <button class="btn" data-hide><i class="fa-solid fa-xmark"></i></button></div>
      <p class="text-xs text-slate-400 mt-2">The photo is described by AI and turned into search words, so check that the results really match your part.</p>`;
    box.querySelectorAll('[data-q]').forEach((b) => (b.onclick = () => { $('q').value = b.dataset.q; search(b.dataset.q); }));
    $('q').value = r.queries[0]; search(r.queries[0]);
  } catch (e) {
    box.innerHTML = `<span class="${e.code === 'NO_KEY' ? 'text-amber-300' : 'text-red-400'}">${esc(e.message)}</span>
      ${e.code === 'NO_KEY' ? ' <button class="btn" data-settings>Open Settings</button>' : ''} <button class="btn" data-hide><i class="fa-solid fa-xmark"></i></button>`;
    const sb = box.querySelector('[data-settings]'); if (sb) sb.onclick = openSettings;
  }
  const h = box.querySelector('[data-hide]'); if (h) h.onclick = () => box.classList.add('hidden');
};
// Phone photos are large; send at most ~1600 px JPEG.
function shrinkImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image(); const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read the photo'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read the photo')); };
    img.src = url;
  });
}

// ---------------- saved searches ----------------
$('watchBtn').onclick = async () => {
  try { await api('/api/watches', { json: { q: query } }); $('watchBtn').innerHTML = '<i class="fa-solid fa-check"></i> Saved. You\'ll see new models under the bell'; loadWatches(); }
  catch (e) { alert(e.message); }
};
async function loadWatches() {
  let l; try { l = await api('/api/watches'); } catch { return; }
  const n = l.reduce((s, w) => s + w.newItems.length, 0);
  $('watchCount').textContent = n; $('watchCount').classList.toggle('hidden', !n);
  $('watchList').innerHTML = l.length ? l.map((w) => `<div class="bg-slate-950 rounded-lg p-3">
    <div class="flex items-center gap-2"><b class="flex-1">“${esc(w.q)}”</b>
      <button class="btn" data-run="${esc(w.q)}">Search</button>${w.newItems.length ? `<button class="btn" data-seen="${esc(w.id)}">Mark seen</button>` : ''}<button class="btn" data-del="${esc(w.id)}"><i class="fa-solid fa-trash"></i></button></div>
    <div class="text-xs text-slate-400 mt-1">${w.lastRun ? 'Checked ' + new Date(w.lastRun).toLocaleString() : 'Not checked yet'}${w.lastError ? ' · ' + esc(w.lastError) : ''}${!w.primed && w.lastRun ? ' · no site answered yet' : ''}</div>
    ${w.newItems.length ? `<div class="mt-2 space-y-1">${w.newItems.map((it) => `<a target="_blank" rel="noopener" href="${esc(it.url)}" class="flex items-center gap-2 text-sm hover:text-orange-400">
      ${it.image ? `<img src="${esc(it.image)}" class="w-8 h-8 rounded object-cover" onerror="this.remove()">` : ''}<span class="flex-1">${esc(it.title)}</span><span class="badge" style="background:${esc(it.srcColor)}">${esc(it.srcName)}</span></a>`).join('')}</div>` : '<div class="text-xs text-slate-500 mt-1">Nothing new.</div>'}
  </div>`).join('') : '<p class="text-sm text-slate-500">No saved searches. Search, then tap “Alert me about new results”.</p>';
}
$('watchList').onclick = async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.run) { $('watchPanel').classList.add('hidden'); $('q').value = b.dataset.run; search(b.dataset.run); }
  if (b.dataset.seen) { await api(`/api/watches/${b.dataset.seen}/seen`, { method: 'POST' }); loadWatches(); }
  if (b.dataset.del && confirm('Stop watching this search?')) { await api(`/api/watches/${b.dataset.del}`, { method: 'DELETE' }); loadWatches(); }
};
$('watchCheck').onclick = async () => {
  $('watchCheck').disabled = true; $('watchCheck').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking…';
  try { await api('/api/watches/check', { method: 'POST' }); } catch (e) { alert(e.message); }
  $('watchCheck').disabled = false; $('watchCheck').innerHTML = '<i class="fa-solid fa-rotate"></i> Check now';
  loadWatches();
};
if ('Notification' in window && Notification.permission === 'default') { /* asked from Settings only */ }

// ---------------- library ----------------
let libTimer = null;
async function loadLibrary() {
  const q = $('libQ').value.trim();
  let l;
  try { l = await api('/api/library' + (q ? '?q=' + encodeURIComponent(q) : '')); localStorage.libCache = JSON.stringify(l.slice(0, 500)); $('libMsg').textContent = ''; }
  catch { // offline: search the copy kept on this device
    const all = JSON.parse(localStorage.libCache || '[]'); const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    l = all.filter((e) => words.every((w) => [e.title, e.file, e.author, ...(e.tags || [])].join(' ').toLowerCase().includes(w)));
    $('libMsg').textContent = 'Offline: showing the copy of your library list saved on this device.';
  }
  if (!q) { libIndex = new Map(); for (const e of l) for (const k of e.sourceKeys || []) libIndex.set(k, e); $('libCount').textContent = l.length; }
  $('libList').innerHTML = l.length ? l.map(libRow).join('') : `<p class="text-sm text-slate-500">${q ? 'No matches.' : 'Empty. Tap the ruler on a result and choose “Keep in library”, or add files you already have.'}</p>`;
  if (query) renderGrid();
}
function libRow(e) {
  const a = e.analysis || {}; const lvl = a.readyLevel || 'model'; const est = e.estimate;
  const canPrint = lvl === 'sliced' && /3MF/.test(a.format || '');
  return `<div class="bg-slate-950 rounded-lg p-2 flex gap-3">
    ${e.image ? `<img src="${esc(e.image)}" class="w-14 h-14 rounded object-cover" onerror="this.remove()">` : '<div class="w-14 h-14 rounded bg-slate-800 flex items-center justify-center"><i class="fa-solid fa-cube text-slate-500"></i></div>'}
    <div class="flex-1 min-w-0">
      <div class="text-sm font-semibold truncate">${esc(e.title)}</div>
      <div class="text-xs text-slate-400 truncate">${esc(e.file)} · ${(e.size / 1e6).toFixed(1)} MB${e.sources[0] ? ` · <a class="hover:text-orange-400" target="_blank" rel="noopener" href="${esc(e.sources[0].url)}">${esc(e.sources[0].site || 'source')}</a>` : ''}</div>
      <div class="flex flex-wrap gap-1 mt-1"><span class="badge ${READY[lvl][1]}">${READY[lvl][0]}</span><span class="badge ${FIT[e.fit][1]}">${FIT[e.fit][0]}</span>
        ${est ? `<span class="badge bg-slate-700">${est.exact ? '' : '~'}${dur(est.timeSec)} · ${est.exact ? '' : '~'}${est.grams} g</span>` : ''}</div>
      <div class="flex flex-wrap gap-2 mt-2">
        <a class="btn" href="/api/library/${esc(e.id)}/file"><i class="fa-solid fa-download"></i></a>
        <button class="btn" data-lib-info="${esc(e.id)}"><i class="fa-solid fa-ruler-combined"></i> Details</button>
        <button class="btn" data-lib-queue="${esc(e.id)}"><i class="fa-solid fa-list-check"></i> Queue</button>
        ${canPrint ? `<button class="btn" data-lib-print="${esc(e.id)}"><i class="fa-solid fa-print"></i> Print</button>` : ''}
        <button class="btn" data-lib-del="${esc(e.id)}"><i class="fa-solid fa-trash"></i></button>
      </div><div class="text-xs mt-1" data-lib-msg="${esc(e.id)}"></div>
    </div></div>`;
}
$('libQ').oninput = () => { clearTimeout(libTimer); libTimer = setTimeout(loadLibrary, 250); };
$('libList').onclick = async (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  const id = b.dataset.libInfo || b.dataset.libQueue || b.dataset.libPrint || b.dataset.libDel;
  const msg = document.querySelector(`[data-lib-msg="${CSS.escape(id)}"]`);
  try {
    const e = await api('/api/library/' + encodeURIComponent(id));
    if (b.dataset.libInfo) {
      modal(`<div class="flex justify-between mb-3"><h3 class="font-bold">${esc(e.title)}</h3><button data-close-modal><i class="fa-solid fa-xmark"></i></button></div>${estimateHtml({ ...e, entry: e, file: e.file, size: e.size })}`);
    }
    if (b.dataset.libQueue) { await addToQueue([], [e]); msg.textContent = 'Added to the print queue.'; }
    if (b.dataset.libPrint) await sendToPrinter(e, msg);
    if (b.dataset.libDel && confirm(`Delete "${e.title}" from the NAS?`)) { await api('/api/library/' + encodeURIComponent(id), { method: 'DELETE' }); loadLibrary(); }
  } catch (err) { if (msg) msg.innerHTML = `<span class="text-red-400">${esc(err.message)}</span>`; }
};
$('libUpload').onchange = async () => {
  const files = [...$('libUpload').files]; $('libUpload').value = '';
  for (const f of files) {
    $('libMsg').textContent = `Adding ${f.name}…`;
    try { const r = await uploadFile(f); $('libMsg').textContent = r.duplicate ? `${f.name} was already in your library.` : `Added ${f.name}.`; }
    catch (e) { $('libMsg').innerHTML = `<span class="text-red-400">${esc(f.name)}: ${esc(e.message)}</span>`; }
  }
  loadLibrary();
};
async function uploadFile(f, it) {
  const extra = it ? { title: it.title, author: it.author, site: it.src?.name, sourceKey: keyOf(it), pageUrl: it.url, image: it.image } : {};
  const qs = new URLSearchParams({ name: f.name, ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v)) }).toString();
  const r = await api('/api/library/upload?' + qs, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f });
  return r;
}

// ---------------- printer ----------------
let MY_PRINTERS = [];
async function loadPrinters() { try { MY_PRINTERS = await api('/api/printers'); } catch { /* offline */ } return MY_PRINTERS; }
async function sendToPrinter(entry, msgEl) {
  await loadPrinters();
  if (!MY_PRINTERS.length) { msgEl.innerHTML = '<span class="text-amber-300">Add your Bambu printer in Settings first (IP address, access code, serial).</span>'; return; }
  const where = MY_PRINTERS.length > 1 ? 'the first free printer' : MY_PRINTERS[0].name;
  if (!confirm(`Start printing "${entry.title}" on ${where} now?\n\nCheck the plate is clear and the right filament is loaded.`)) return;
  msgEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending to the printer…';
  try { const r = await api('/api/bambu/print', { json: { libraryId: entry.id, plateCleared: true } }); msgEl.innerHTML = `<span class="text-emerald-400">Sent. ${esc(r.printer)} is starting plate ${r.plate}.</span>`; }
  catch (e) { msgEl.innerHTML = `<span class="text-red-400">${esc(e.message)}</span>`; }
}

// ---------------- queue ----------------
let QSTATE = { queue: [], printers: [], auto: { autoAdvance: false, requireBedClear: true, pollSeconds: 60 } };
let qTimer = null;
async function addToQueue(items, libEntries = []) {
  const payload = items.map((it) => ({ ...metaOf(it), sourceKey: keyOf(it) }))
    .concat(libEntries.map((e) => ({ libraryId: e.id, title: e.title, image: e.image, pageUrl: e.sources[0]?.url })));
  const r = await api('/api/queue', { json: { items: payload } });
  renderQueue(r.queue); return r.added;
}
$('selQueueBtn').onclick = async () => {
  const n = await addToQueue([...selected.values()]);
  selected.clear(); renderSelBar(); renderGrid();
  openQueue(); $('qMsg').textContent = `${n.length} added.`;
};
function openQueue() { $('queuePanel').classList.remove('hidden'); loadQueue(); }
async function loadQueue(check = false) {
  try { renderQueueState(await api('/api/queue/state' + (check ? '?check=1' : ''))); } catch { /* offline */ }
  clearTimeout(qTimer);
  // keep the page fresh while the queue is open
  if (!$('queuePanel').classList.contains('hidden')) qTimer = setTimeout(() => loadQueue(), 15000);
}
const QS = { waiting: ['Waiting to download', 'bg-slate-700'], downloading: ['Downloading…', 'bg-sky-600'], ready: ['Ready', 'bg-emerald-700'],
  needs_file: ['Download it on the site', 'bg-amber-500 text-black'], error: ['Problem', 'bg-red-600'], sending: ['Sending to printer…', 'bg-sky-600'],
  printing: ['Printing', 'bg-sky-500 text-black'], done: ['Printed', 'bg-emerald-500 text-black'], failed: ['Print failed', 'bg-red-600'], sent: ['Sent to printer', 'bg-emerald-500 text-black'] };
const PS = { IDLE: ['Free', 'bg-emerald-600'], FINISH: ['Finished', 'bg-emerald-600'], FAILED: ['Last print failed', 'bg-red-600'], RUNNING: ['Printing', 'bg-sky-500 text-black'],
  PREPARE: ['Starting', 'bg-sky-600'], SLICING: ['Slicing', 'bg-sky-600'], PAUSE: ['Paused', 'bg-amber-500 text-black'], UNKNOWN: ['Unknown', 'bg-slate-700'] };
const pName = (id) => QSTATE.printers.find((p) => p.id === id)?.name || 'a removed printer';
function renderQueueState(st) {
  QSTATE = st; MY_PRINTERS = st.printers;
  $('qAuto').checked = !!st.auto.autoAdvance; $('qWaitPlate').checked = st.auto.requireBedClear !== false;
  $('qAutoNote').textContent = !st.printers.length ? 'Add your printer in Settings to print from the queue.'
    : st.auto.autoAdvance ? `On. MeshHub checks the printers every ${st.auto.pollSeconds} seconds${st.auto.requireBedClear !== false ? ' and waits for Plate cleared between prints' : ' and starts the next job as soon as one finishes'}.`
      : 'Off. Press Print next, or ▶ on a job, to start one.';
  $('qPrinters').innerHTML = st.printers.map((p) => {
    const job = p.currentItemId && st.queue.find((q) => q.id === p.currentItemId);
    const busy = ['RUNNING', 'PREPARE', 'SLICING', 'PAUSE'].includes(p.state);
    const s = p.lastError ? ['Not reachable', 'bg-red-600'] : p.currentItemId && !busy ? ['Starting a job', 'bg-sky-600'] : PS[p.state] || ['Not checked yet', 'bg-slate-700'];
    return `<div class="bg-slate-950 rounded-lg p-2 text-sm">
      <div class="flex flex-wrap items-center gap-2"><i class="fa-solid fa-print text-slate-400"></i><b>${esc(p.name)}</b><span class="badge ${s[1]}">${s[0]}</span>
        ${busy && p.percent != null ? `<span class="text-xs text-slate-300">${p.percent}%${p.remainingMin != null ? ` · ${dur(p.remainingMin * 60)} left` : ''}</span>` : ''}
        ${p.enabled === false ? '<span class="badge bg-slate-700">Turned off in MeshHub</span>' : ''}</div>
      ${job ? `<div class="text-xs text-slate-300 mt-1">Job: ${esc(job.title)}</div>` : p.job && busy ? `<div class="text-xs text-slate-300 mt-1">Job: ${esc(p.job)} (not from the queue)</div>` : ''}
      ${p.lastError ? `<div class="text-xs text-red-400 mt-1">${esc(p.lastError)}</div>` : ''}
      ${p.needsClear && !busy && !p.currentItemId ? `<div class="flex flex-wrap items-center gap-2 mt-2"><span class="text-xs text-amber-300">A print is on the plate.${st.auto.requireBedClear === false ? '' : ' Take it off, then press:'}</span><button class="btn btn-o" data-p-clear="${esc(p.id)}"><i class="fa-solid fa-check"></i> Plate cleared</button></div>` : ''}
      ${st.printers.length > 1 ? `<div class="mt-2"><button class="btn" data-p-next="${esc(p.id)}"><i class="fa-solid fa-print"></i> Print next on ${esc(p.name)}</button></div>` : ''}
    </div>`;
  }).join('');
  renderQueue(st.queue);
}
function renderQueue(l) {
  QSTATE.queue = l;
  const multi = QSTATE.printers.length > 1;
  const DONE = ['done', 'failed', 'sent'], ACTIVE = ['sending', 'printing'];
  $('queueCount').textContent = l.filter((q) => !DONE.includes(q.status)).length;
  let n = 0;
  $('qList').innerHTML = l.length ? l.map((q) => {
    const done = DONE.includes(q.status), active = ACTIVE.includes(q.status);
    const num = done || active ? '' : ++n;
    return `<div class="bg-slate-950 rounded-lg p-2 flex gap-2 items-start ${done ? 'opacity-60' : ''}">
    <span class="text-slate-500 text-xs w-5 pt-1">${active ? '<i class="fa-solid fa-print text-sky-400"></i>' : done ? '<i class="fa-solid fa-check"></i>' : num}</span>
    <div class="flex-1 min-w-0"><div class="text-sm truncate">${q.pageUrl ? `<a target="_blank" rel="noopener" class="hover:text-orange-400" href="${esc(q.pageUrl)}">${esc(q.title)}</a>` : esc(q.title)}</div>
      <div class="flex flex-wrap gap-1 mt-1"><span class="badge ${(QS[q.status] || QS.error)[1]}">${(QS[q.status] || [q.status])[0]}</span>
        ${q.hold ? '<span class="badge bg-amber-500 text-black">On hold</span>' : ''}
        ${q.startedOn && (active || done) ? `<span class="badge bg-slate-700">${esc(pName(q.startedOn))}</span>` : ''}
        ${q.site ? `<span class="badge bg-slate-700">${esc(q.site)}</span>` : ''}</div>
      ${multi && !done && !active ? `<label class="text-xs text-slate-400 flex items-center gap-1 mt-1">Printer <select class="inp" style="width:auto;padding-top:0;padding-bottom:0" data-q-printer="${esc(q.id)}"><option value="">Any free printer</option>${QSTATE.printers.map((p) => `<option value="${esc(p.id)}" ${p.id === q.printerId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      ${q.error ? `<div class="text-xs ${q.status === 'needs_file' ? 'text-amber-300' : 'text-red-400'} mt-1">${esc(q.error)}</div>` : ''}</div>
    <div class="flex flex-wrap gap-1 justify-end max-w-[11rem]">
      ${q.status === 'ready' ? `<button class="btn" data-q-go="${esc(q.id)}" title="Print this one now"><i class="fa-solid fa-play"></i></button>` : ''}
      ${done ? `<button class="btn" data-q-again="${esc(q.id)}" title="Print again"><i class="fa-solid fa-rotate-left"></i></button>` : ''}
      ${!done && !active ? `<button class="btn" data-q-top="${esc(q.id)}" title="Make this next"><i class="fa-solid fa-angles-up"></i></button><button class="btn" data-q-up="${esc(q.id)}" title="Move up"><i class="fa-solid fa-arrow-up"></i></button><button class="btn" data-q-down="${esc(q.id)}" title="Move down"><i class="fa-solid fa-arrow-down"></i></button>
        <button class="btn" data-q-hold="${esc(q.id)}" title="${q.hold ? 'Resume' : 'Hold (skip for now)'}"><i class="fa-solid fa-${q.hold ? 'play-circle' : 'pause'}"></i></button>` : ''}
      <button class="btn" data-q-copy="${esc(q.id)}" title="Add another copy"><i class="fa-solid fa-clone"></i></button>
      ${active ? '' : `<button class="btn" data-q-del="${esc(q.id)}" title="Remove"><i class="fa-solid fa-xmark"></i></button>`}</div>
  </div>`;
  }).join('') : '<p class="text-sm text-slate-500">Empty. Tick “Pick” on results, then “Add to print queue”, or press Queue on a model in your library.</p>';
}
const qErr = (e) => { if (e.body?.queue) (e.body.printers ? renderQueueState(e.body) : renderQueue(e.body.queue)); $('qMsg').innerHTML = `<span class="text-red-400">${esc(e.message)}</span>`; };
async function startJob(url, body, what) {
  if (!QSTATE.printers.length) { $('qMsg').innerHTML = '<span class="text-amber-300">Add your Bambu printer in Settings first.</span>'; return; }
  if (!confirm(`${what}\n\nCheck the plate is clear and the right filament is loaded.`)) return;
  $('qMsg').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Sending…';
  try {
    const r = await api(url, { json: { ...body, plateCleared: true } }); renderQueueState(r);
    $('qMsg').innerHTML = `<span class="text-emerald-400">Started "${esc(r.sent.title)}" on ${esc(r.printer.name)}.</span>`;
  } catch (e) { qErr(e); }
}
$('qList').onclick = async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset; $('qMsg').textContent = '';
  try {
    if (d.qDel) renderQueue(await api('/api/queue/' + d.qDel, { method: 'DELETE' }));
    for (const k of ['up', 'down', 'top', 'copy', 'again']) {
      const id = d['q' + k[0].toUpperCase() + k.slice(1)];
      if (id) renderQueue(await api(`/api/queue/${id}/${k}`, { method: 'POST' }));
    }
    if (d.qHold) { const q = QSTATE.queue.find((x) => x.id === d.qHold); renderQueue(await api('/api/queue/' + d.qHold, { method: 'PATCH', json: { hold: !q?.hold } })); }
    if (d.qGo) { const q = QSTATE.queue.find((x) => x.id === d.qGo); await startJob(`/api/queue/${d.qGo}/print`, {}, `Print "${q?.title}" now${q?.printerId ? ' on ' + pName(q.printerId) : ''}?`); }
  } catch (err) { qErr(err); }
};
$('qList').onchange = async (e) => {
  const s = e.target.closest('[data-q-printer]'); if (!s) return;
  try { renderQueue(await api('/api/queue/' + s.dataset.qPrinter, { method: 'PATCH', json: { printerId: s.value || null } })); } catch (err) { qErr(err); }
};
$('qPrinters').onclick = async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.pClear) {
    b.disabled = true;
    try { renderQueueState(await api(`/api/printers/${b.dataset.pClear}/cleared`, { method: 'POST' })); $('qMsg').innerHTML = QSTATE.auto.autoAdvance ? '<span class="text-emerald-400">Thanks. The next job will start in a moment.</span>' : 'Thanks. Press Print next when you are ready.'; setTimeout(() => loadQueue(), 4000); }
    catch (err) { qErr(err); b.disabled = false; }
  }
  if (b.dataset.pNext) await startJob('/api/queue/print-next', { printerId: b.dataset.pNext }, `Send the next ready job to ${pName(b.dataset.pNext)} and start it?`);
};
async function setAuto(patch) {
  try { renderQueueState(await api('/api/queue/auto', { json: patch })); } catch (e) { qErr(e); loadQueue(); }
}
$('qAuto').onchange = () => {
  if ($('qAuto').checked && !confirm('Turn on auto-start?\n\nMeshHub will send the next ready job to a printer as soon as it is free' + ($('qWaitPlate').checked ? ' and you have pressed Plate cleared.' : '. The plate wait is off, so make sure the plate really is clear each time.') + '\n\nCheck the right filament is loaded for the jobs in the queue.')) { $('qAuto').checked = false; return; }
  setAuto({ autoAdvance: $('qAuto').checked });
};
$('qWaitPlate').onchange = () => {
  if (!$('qWaitPlate').checked && !confirm('Stop waiting for Plate cleared?\n\nWith auto-start on, the next job will start as soon as a print finishes, even if the last print is still on the plate. Only do this if your plate clears itself.')) { $('qWaitPlate').checked = true; return; }
  setAuto({ requireBedClear: $('qWaitPlate').checked });
};
$('qDownload').onclick = async () => {
  $('qDownload').disabled = true; $('qMsg').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Downloading everything…';
  try {
    const l = await api('/api/queue/download-all', { method: 'POST' }); renderQueue(l);
    const need = l.filter((q) => q.status === 'needs_file').length, bad = l.filter((q) => q.status === 'error').length;
    $('qMsg').textContent = `Done.${need ? ` ${need} need downloading on their site, then add them in Library.` : ''}${bad ? ` ${bad} had a problem.` : ''}`;
    loadLibrary();
  } catch (e) { $('qMsg').innerHTML = `<span class="text-red-400">${esc(e.message)}</span>`; }
  $('qDownload').disabled = false;
};
$('qPrint').onclick = () => startJob('/api/queue/print-next', {}, `Send the next ready job to ${QSTATE.printers.length > 1 ? 'the first free printer' : QSTATE.printers[0]?.name || 'your printer'} and start it?`);
$('qCheck').onclick = async () => { $('qMsg').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking the printers…'; await loadQueue(true); $('qMsg').textContent = ''; };
$('qClear').onclick = async () => renderQueue(await api('/api/queue/clear-done', { method: 'POST' }));

// ---------------- settings ----------------
$('settingsBtn').onclick = () => openSettings();
function openSettings() {
  const s = SETTINGS; if (!s) return;
  const opt = (v, cur, label) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
  modal(`<div class="flex justify-between mb-3"><h3 class="font-bold">Settings</h3><button data-close-modal><i class="fa-solid fa-xmark"></i></button></div>
  <form id="setForm" class="space-y-5 text-sm">
    <section><h4 class="font-semibold mb-2">Your printer</h4>
      <select class="inp" name="preset">${Object.entries(PRINTERS).map(([k, p]) => opt(k, s.printer.preset, p.name)).join('')}</select>
      <div class="grid grid-cols-3 gap-2 mt-2">${['x', 'y', 'z'].map((k) => `<label>${k.toUpperCase()} mm<input class="inp" name="bed_${k}" type="number" min="1" max="2000" step="0.1" value="${s.printer.bed[k]}"></label>`).join('')}</div>
      <label class="flex items-center gap-2 mt-2"><input type="checkbox" name="hideTooBig" ${s.filters.hideTooBig ? 'checked' : ''}> Turn on “Fits my printer” by default</label>
      <label class="flex items-center gap-2 mt-1"><input type="checkbox" name="hideUnknownSize" ${s.filters.hideUnknownSize ? 'checked' : ''}> With “Fits my printer” on, also hide models whose size isn't known yet</label>
      <label class="flex items-center gap-2 mt-1"><input type="checkbox" name="mergeDuplicates" ${s.filters.mergeDuplicates ? 'checked' : ''}> Merge the same model posted on several sites</label>
    </section>
    <section><h4 class="font-semibold mb-2">Estimates</h4><div class="grid grid-cols-3 gap-2">
      <label>Material<select class="inp" name="material">${['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PLA-CF'].map((m) => opt(m, s.estimate.material, m)).join('')}</select></label>
      <label>Infill %<input class="inp" name="infill" type="number" min="0" max="100" value="${Math.round(s.estimate.infill * 100)}"></label>
      <label>Printer speed<select class="inp" name="speed">${opt('fast', s.estimate.speed, 'Fast (Bambu class)')}${opt('standard', s.estimate.speed, 'Standard (60 mm/s)')}</select></label></div>
    </section>
    <section><h4 class="font-semibold mb-1">Bambu Lab printers (send to printer, print queue)</h4>
      <p class="text-xs text-slate-400 mb-2">On the printer screen: Settings › Network shows the IP address and access code; Settings › Device shows the serial. The printers and NAS must be on the same network. Newer firmware may need “LAN Only Mode” and “Developer Mode” turned on. Add each printer you have; the print queue uses whichever is free.</p>
      <div id="prList" class="space-y-1"></div>
      <div id="prForm" class="hidden bg-slate-950 rounded-lg p-2 mt-2">
        <div class="grid grid-cols-2 gap-2">
          <label>Name<input class="inp" name="pf_name" placeholder="P1S in the shop"></label>
          <label>IP address<input class="inp" name="pf_ip" placeholder="192.168.1.50"></label>
          <label>Serial<input class="inp" name="pf_serial"></label>
          <label>Access code<input class="inp" name="pf_access" type="password"></label></div>
        <div class="flex flex-wrap gap-3 mt-2"><label class="flex items-center gap-1"><input type="checkbox" name="pf_ams"> Use AMS</label>
          <label class="flex items-center gap-1"><input type="checkbox" name="pf_level" checked> Bed levelling</label>
          <label class="flex items-center gap-1"><input type="checkbox" name="pf_tl"> Timelapse</label>
          <label class="flex items-center gap-1" title="Turned off: the queue won't send jobs to it"><input type="checkbox" name="pf_on" checked> Use for the queue</label></div>
        <div class="flex gap-2 mt-2"><button type="button" class="btn btn-o" id="prSave">Save printer</button><button type="button" class="btn" id="prCancel">Cancel</button></div>
      </div>
      <button type="button" class="btn mt-2" id="prAdd"><i class="fa-solid fa-plus"></i> Add printer</button>
      <div id="printerMsg" class="text-xs mt-1"></div>
      <label class="block mt-2">Print queue: check the printers every (seconds)<input class="inp" name="pollSeconds" type="number" min="15" max="3600" step="5" value="${s.queue?.pollSeconds ?? 60}"></label>
    </section>
    <section><h4 class="font-semibold mb-1">Photo search</h4>
      <p class="text-xs text-slate-400 mb-2">Uses Claude (Anthropic API) to describe your photo. Each photo costs a small amount on your Anthropic account. Get a key at console.anthropic.com.</p>
      <div class="grid grid-cols-2 gap-2"><label>Anthropic API key<input class="inp" name="apiKey" type="password" placeholder="${s.photo.apiKeySet ? 'saved (leave blank to keep)' : 'sk-ant-…'}"></label>
      <label>Model<input class="inp" name="model" value="${esc(s.photo.model)}"></label></div>
    </section>
    <section><h4 class="font-semibold mb-1">Saved search alerts</h4>
      <div class="grid grid-cols-2 gap-2"><label>Check every (hours)<input class="inp" name="everyHours" type="number" min="0.25" max="168" step="0.25" value="${s.alerts.everyHours}"></label>
      <label>Phone alert link (optional)<input class="inp" name="ntfyUrl" value="${esc(s.alerts.ntfyUrl)}" placeholder="https://ntfy.sh/your-secret-topic"></label></div>
      <p class="text-xs text-slate-400 mt-1">Install the free ntfy app, subscribe to a hard-to-guess topic name, and paste its link here to get a push message when something new turns up.</p>
    </section>
    <div class="flex gap-2"><button class="btn btn-o">Save</button><span id="setMsg" class="self-center"></span></div>
  </form>`);
  const f = $('setForm'); const F = (n) => f.elements.namedItem(n);
  F('preset').onchange = () => { const p = PRINTERS[F('preset').value]; if (p && F('preset').value !== 'custom') { F('bed_x').value = p.bed.x; F('bed_y').value = p.bed.y; F('bed_z').value = p.bed.z; } };
  let editing = null;
  const showPrinters = async () => {
    await loadPrinters();
    $('prList').innerHTML = MY_PRINTERS.length ? MY_PRINTERS.map((p) => `<div class="flex flex-wrap items-center gap-2 bg-slate-950 rounded-lg p-2">
      <b>${esc(p.name)}</b><span class="text-xs text-slate-400">${esc(p.ip)} · ${esc(p.serial)}${p.enabled === false ? ' · off for the queue' : ''}</span>
      <span class="flex-1"></span><button type="button" class="btn" data-pr-test="${esc(p.id)}">Test</button><button type="button" class="btn" data-pr-edit="${esc(p.id)}">Edit</button><button type="button" class="btn" data-pr-del="${esc(p.id)}"><i class="fa-solid fa-trash"></i></button></div>`).join('')
      : '<p class="text-xs text-amber-300">No printer yet. Press Add printer.</p>';
  };
  const openForm = (p) => {
    editing = p ? p.id : null;
    F('pf_name').value = p?.name || (MY_PRINTERS.length ? `Printer ${MY_PRINTERS.length + 1}` : 'Printer 1'); F('pf_ip').value = p?.ip || ''; F('pf_serial').value = p?.serial || '';
    F('pf_access').value = ''; F('pf_access').placeholder = p?.accessCodeSet ? 'saved (leave blank to keep)' : '8 characters';
    F('pf_ams').checked = !!p?.useAms; F('pf_level').checked = p ? p.bedLeveling !== false : true; F('pf_tl').checked = !!p?.timelapse; F('pf_on').checked = p ? p.enabled !== false : true;
    $('prForm').classList.remove('hidden'); $('prAdd').classList.add('hidden');
  };
  const closeForm = () => { editing = null; $('prForm').classList.add('hidden'); $('prAdd').classList.remove('hidden'); };
  showPrinters();
  $('prAdd').onclick = () => openForm(null);
  $('prCancel').onclick = closeForm;
  $('prSave').onclick = async () => {
    const body = { name: F('pf_name').value.trim(), ip: F('pf_ip').value.trim(), serial: F('pf_serial').value.trim(), accessCode: F('pf_access').value.trim(),
      useAms: F('pf_ams').checked, bedLeveling: F('pf_level').checked, timelapse: F('pf_tl').checked, enabled: F('pf_on').checked };
    try {
      const p = await api(editing ? '/api/printers/' + editing : '/api/printers', { method: editing ? 'PATCH' : 'POST', json: body });
      closeForm(); await showPrinters();
      $('printerMsg').innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Saved ${esc(p.name)}. Checking the connection…`;
      const r = await api(`/api/printers/${p.id}/status`).catch((e) => ({ error: e.message }));
      $('printerMsg').innerHTML = r.connected ? `<span class="text-emerald-400">${esc(p.name)} connected. State: ${esc(r.state)}${r.note ? '. ' + esc(r.note) : ''}</span>` : `<span class="text-red-400">${esc(p.name)} saved, but: ${esc(r.error || 'not connected')}</span>`;
    } catch (err) { $('printerMsg').innerHTML = `<span class="text-red-400">${esc(err.message)}</span>`; }
  };
  $('prList').onclick = async (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    const p = MY_PRINTERS.find((x) => x.id === (b.dataset.prTest || b.dataset.prEdit || b.dataset.prDel)); if (!p) return;
    if (b.dataset.prEdit) openForm(p);
    if (b.dataset.prTest) {
      $('printerMsg').innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Checking…';
      const r = await api(`/api/printers/${p.id}/status`).catch((e) => ({ error: e.message }));
      $('printerMsg').innerHTML = r.connected ? `<span class="text-emerald-400">${esc(p.name)} connected. State: ${esc(r.state)}${r.job ? ' (' + esc(r.job) + ')' : ''}${r.note ? '. ' + esc(r.note) : ''}</span>` : `<span class="text-red-400">${esc(r.error || 'Not connected')}</span>`;
    }
    if (b.dataset.prDel && confirm(`Remove ${p.name} from MeshHub? Jobs set to it go back to "any free printer".`)) {
      try { await api('/api/printers/' + p.id, { method: 'DELETE' }); showPrinters(); } catch (err) { $('printerMsg').innerHTML = `<span class="text-red-400">${esc(err.message)}</span>`; }
    }
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const patch = {
      printer: { preset: F('preset').value, bed: { x: +F('bed_x').value, y: +F('bed_y').value, z: +F('bed_z').value } },
      filters: { hideTooBig: F('hideTooBig').checked, hideUnknownSize: F('hideUnknownSize').checked, mergeDuplicates: F('mergeDuplicates').checked },
      estimate: { material: F('material').value, infill: Number(F('infill').value) / 100, speed: F('speed').value },
      queue: { pollSeconds: Number(F('pollSeconds').value) },
      photo: { apiKey: F('apiKey').value.trim(), model: F('model').value.trim() || 'claude-opus-5-5' },
      alerts: { everyHours: Number(F('everyHours').value), ntfyUrl: F('ntfyUrl').value.trim() },
    };
    try {
      SETTINGS = await api('/api/settings', { json: patch });
      $('fMerge').checked = SETTINGS.filters.mergeDuplicates; $('fFit').checked = SETTINGS.filters.hideTooBig;
      $('setMsg').innerHTML = '<span class="text-emerald-400">Saved.</span>';
      loadLibrary(); measured.clear(); renderGrid();
    } catch (err) { $('setMsg').innerHTML = `<span class="text-red-400">${esc(err.message)}</span>`; }
  };
}

// ---------------- wiring ----------------
$('form').onsubmit = (e) => { e.preventDefault(); const q = $('q').value.trim(); if (q) { $('watchBtn').innerHTML = '<i class="fa-solid fa-bell"></i> Alert me about new results'; search(q); } };
$('more').onclick = () => search(query, true);
$('sort').onchange = $('price').onchange = $('fMerge').onchange = $('fFit').onchange = $('fReady').onchange = renderGrid;
init();
