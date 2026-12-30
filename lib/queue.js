// Print queue: line up models in the order you want them printed. "Download all" fetches them into
// the library. Then each printer takes the next ready job, either when you press "Print next" or
// "Print now" on a job, or by itself when auto-start is on (see lib/runner.js).
//
// Item status: waiting -> downloading -> ready -> sending -> printing -> done (or failed)
//   needs_file: the site has no download API, download it there and add it to the library
//   error:      download problem (Download all tries again)
// An item can also be on hold (skipped by auto-start) and can be tied to one printer (printerId).
const store = require('./store');

const DONE = new Set(['done', 'failed', 'sent']); // "sent" is from older MeshHub versions
const ACTIVE = new Set(['sending', 'printing']);
const list = () => store.load('queue', []);
const save = (l) => store.save('queue', l);
const get = (id) => list().find((q) => q.id === id) || null;

function add(items) {
  const l = list(); const added = [];
  for (const it of items || []) {
    const key = it.libraryId ? 'lib:' + it.libraryId : it.sourceKey;
    if (key && l.some((q) => q.key === key && !DONE.has(q.status))) continue; // already waiting
    const q = {
      id: store.id(), key: key || null, title: String(it.title || 'Model').slice(0, 200), image: it.image || null,
      pageUrl: it.pageUrl || null, fileUrl: it.fileUrl || null, srcId: it.srcId || null, itemId: it.itemId || null,
      site: it.site || null, author: it.author || null, libraryId: it.libraryId || null, plate: it.plate || 1,
      printerId: it.printerId || null, hold: false, tries: 0,
      status: it.libraryId ? 'ready' : 'waiting', error: null, addedAt: new Date().toISOString(),
    };
    l.push(q); added.push(q);
  }
  save(l); return added;
}

function update(id, patch) { const l = list(); const q = l.find((x) => x.id === id); if (!q) return null; Object.assign(q, patch); save(l); return q; }
function remove(id) {
  const q = get(id);
  if (q && ACTIVE.has(q.status)) throw new Error(`"${q.title}" is on the printer now. Stop it on the printer first, or wait until it finishes.`);
  save(list().filter((x) => x.id !== id));
}
function clearDone() { save(list().filter((q) => !DONE.has(q.status))); }

function move(id, dir) {
  const l = list(); const i = l.findIndex((q) => q.id === id); const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; save(l);
}
function toTop(id) {
  const l = list(); const i = l.findIndex((q) => q.id === id); if (i <= 0) return;
  const [q] = l.splice(i, 1); l.unshift(q); save(l);
}
// ids: the new order. Items not named keep their place at the end.
function reorder(ids) {
  const l = list(); const pos = new Map((Array.isArray(ids) ? ids : []).map((id, i) => [id, i]));
  const named = l.filter((q) => pos.has(q.id)).sort((a, b) => pos.get(a.id) - pos.get(b.id));
  save([...named, ...l.filter((q) => !pos.has(q.id))]);
}

// Another copy of the same model, right after it (for printing the same thing several times).
function copy(id) {
  const l = list(); const i = l.findIndex((q) => q.id === id); if (i < 0) return null;
  const src = l[i]; const n = store.id();
  const c = { ...src, id: n, key: src.key ? src.key + '#' + n : null, status: src.libraryId ? 'ready' : 'waiting', error: null, hold: false, tries: 0,
    addedAt: new Date().toISOString(), sentAt: null, finishedAt: null, startedOn: null, result: null };
  l.splice(i + 1, 0, c); save(l); return c;
}

function setHold(id, hold) { return update(id, { hold: !!hold, ...(hold ? {} : { tries: 0 }) }); }
function setPrinter(id, printerId) { return update(id, { printerId: printerId || null }); }
// Put a finished or failed job back in line.
function again(id) {
  const q = get(id); if (!q) return null;
  if (ACTIVE.has(q.status)) return q;
  return update(id, { status: q.libraryId ? 'ready' : 'waiting', error: null, hold: false, tries: 0, startedOn: null, finishedAt: null });
}

// Call at start-up: a download that was cut off by a restart goes back in line.
function recover() {
  const l = list(); const stuck = l.filter((q) => q.status === 'downloading');
  for (const q of stuck) q.status = q.libraryId ? 'ready' : 'waiting';
  if (stuck.length) save(l);
}

// fetchToLibrary(q) -> library entry; throws an Error with code 'NEEDS_FILE' when the site has no download API.
async function downloadAll(fetchToLibrary) {
  const pending = list().filter((q) => ['waiting', 'error', 'needs_file'].includes(q.status) && !q.libraryId);
  return Promise.all(pending.map(async (q) => {
    update(q.id, { status: 'downloading', error: null });
    try {
      const e = await fetchToLibrary(q);
      return update(q.id, { status: 'ready', libraryId: e.id, error: null });
    } catch (err) {
      return update(q.id, { status: err.code === 'NEEDS_FILE' ? 'needs_file' : 'error', error: String(err.message || err) });
    }
  }));
}

// The first job, in queue order, that this printer may take. isPrintable(q) says whether the
// library file is a sliced 3MF. Jobs on hold or tied to another printer are skipped.
function nextFor(printerId, isPrintable) {
  return list().find((q) => q.status === 'ready' && q.libraryId && !q.hold && (!q.printerId || q.printerId === printerId) && isPrintable(q)) || null;
}
// Why nothing can start on this printer, in plain words (for the page).
function whyNothing(printerId, isPrintable) {
  const ready = list().filter((q) => q.status === 'ready' && q.libraryId && (!q.printerId || q.printerId === printerId));
  if (!ready.length) {
    const waiting = list().some((q) => ['waiting', 'error', 'needs_file', 'downloading'].includes(q.status));
    return waiting ? 'Nothing in the queue is ready to print. Press Download all first.' : 'Nothing in the queue is ready to print.';
  }
  if (ready.every((q) => q.hold)) return 'Every ready job is on hold.';
  const notSliced = ready.find((q) => !q.hold && !isPrintable(q));
  if (notSliced) return `"${notSliced.title}" is not a sliced 3MF. Slice it in Bambu Studio (Export plate sliced file) and add that file instead.`;
  return 'Nothing in the queue is ready to print.';
}

module.exports = { list, get, add, update, remove, clearDone, move, toTop, reorder, copy, setHold, setPrinter, again, recover, downloadAll, nextFor, whyNothing, DONE, ACTIVE };
