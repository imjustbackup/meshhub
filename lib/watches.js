// Saved searches: MeshHub re-runs each one on a timer and keeps the results it hasn't seen before.
// The first run only records what exists, so you're alerted about models that appear after you save.
// Optional phone alert: a POST to an ntfy topic URL (https://ntfy.sh/<your-topic> or your own server).
const store = require('./store');

const MAX_SEEN = 3000, MAX_NEW = 100;
const list = () => store.load('watches', []);
const save = (l) => store.save('watches', l);

function add({ q, sources }) {
  q = String(q || '').trim().slice(0, 200);
  if (!q) throw new Error('Nothing to save: search is empty');
  const l = list();
  const dupe = l.find((w) => w.q.toLowerCase() === q.toLowerCase());
  if (dupe) return dupe;
  const w = { id: store.id(), q, sources: sources || null, createdAt: new Date().toISOString(), lastRun: null, lastError: null, seen: [], newItems: [], primed: false };
  l.push(w); save(l); return w;
}
function remove(id) { const l = list(); const n = l.filter((w) => w.id !== id); save(n); return n.length !== l.length; }
function markSeen(id) { const l = list(); const w = l.find((x) => x.id === id); if (!w) return null; w.newItems = []; save(l); return w; }
const publicView = (w) => ({ id: w.id, q: w.q, createdAt: w.createdAt, lastRun: w.lastRun, lastError: w.lastError, newItems: w.newItems, primed: w.primed });

// searchAll(q, page, sources) -> [{ id, name, status, items }]
async function checkOne(w, searchAll) {
  const res = await searchAll(w.q, 1, w.sources || undefined, { fresh: true });
  const seen = new Set(w.seen); const found = [];
  // Each site is "primed" by its first answer, so one that was down at first doesn't flood the
  // alerts with old models later. Watches saved before this have no list: sites with seen models count.
  const primed = new Set(w.primedSources || (w.primed ? w.seen.map((k) => k.split(':')[0]) : []));
  let anyOk = false; const errors = [];
  for (const s of res) {
    if (s.status !== 'ok') { if (s.status === 'error') errors.push(s.name); continue; }
    anyOk = true;
    for (const it of s.items) {
      const key = s.id + ':' + it.id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (primed.has(s.id)) found.push({ ...it, srcId: s.id, srcName: s.name, srcColor: s.color, foundAt: new Date().toISOString() });
    }
    primed.add(s.id);
  }
  w.seen = [...seen].slice(-MAX_SEEN);
  w.lastRun = new Date().toISOString();
  w.lastError = errors.length ? `${errors.join(', ')} did not answer` : null;
  if (anyOk) { w.primed = true; w.primedSources = [...primed]; }
  w.newItems = [...found, ...w.newItems].slice(0, MAX_NEW);
  return found;
}

// One check at a time, so a button press during the timed check can't send the same alert twice.
let running = Promise.resolve();
function checkAll(searchAll, notify) {
  const run = running.then(() => checkEach(searchAll, notify));
  running = run.catch(() => {});
  return run;
}
async function checkEach(searchAll, notify) {
  const l = list(); const report = [];
  for (const w of l) {
    try {
      const found = await checkOne(w, searchAll);
      if (found.length) report.push({ q: w.q, count: found.length, first: found[0].title });
    } catch (e) { w.lastError = String(e.message || e); }
  }
  // re-read in case the list changed during the check, keep the updated entries
  const current = list();
  save(current.map((c) => l.find((w) => w.id === c.id) || c));
  if (report.length && notify) {
    const text = report.map((r) => `${r.count} new for "${r.q}" (e.g. ${r.first})`).join('\n');
    await notify(text).catch((e) => console.error('Alert not sent:', e.message));
  }
  return report;
}

async function ntfy(url, text) {
  if (!url) return;
  const res = await fetch(url, { method: 'POST', headers: { title: 'MeshHub: new models', tags: 'printer' }, body: text });
  if (!res.ok) throw new Error('ntfy HTTP ' + res.status);
}

let timer = null;
function startScheduler(getHours, searchAll, notify) {
  const tick = async () => {
    try { if (list().length) await checkAll(searchAll, notify); } catch (e) { console.error('Saved search check failed:', e.message); }
    timer = setTimeout(tick, Math.max(0.25, getHours()) * 3600 * 1000);
    timer.unref?.();
  };
  timer = setTimeout(tick, 60 * 1000); // first check a minute after start
  timer.unref?.();
}

module.exports = { list, add, remove, markSeen, checkOne, checkAll, ntfy, startScheduler, publicView };
