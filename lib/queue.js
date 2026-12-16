// Print queue: pick several models, then download them all at once into the library, and send
// them to the printer. A printer can only run one job at a time, so "print" sends the next ready
// model; you press it again once the plate is clear (MeshHub never starts a print on a full plate).
const store = require('./store');

const list = () => store.load('queue', []);
const save = (l) => store.save('queue', l);

function add(items) {
  const l = list(); const added = [];
  for (const it of items || []) {
    const key = it.libraryId ? 'lib:' + it.libraryId : it.sourceKey;
    if (key && l.some((q) => q.key === key && q.status !== 'sent')) continue; // already waiting
    const q = {
      id: store.id(), key: key || null, title: String(it.title || 'Model').slice(0, 200), image: it.image || null,
      pageUrl: it.pageUrl || null, fileUrl: it.fileUrl || null, srcId: it.srcId || null, itemId: it.itemId || null,
      site: it.site || null, author: it.author || null, libraryId: it.libraryId || null, plate: it.plate || 1,
      status: it.libraryId ? 'ready' : 'waiting', error: null, addedAt: new Date().toISOString(),
    };
    l.push(q); added.push(q);
  }
  save(l); return added;
}
function update(id, patch) { const l = list(); const q = l.find((x) => x.id === id); if (!q) return null; Object.assign(q, patch); save(l); return q; }
function remove(id) { const l = list(); save(l.filter((q) => q.id !== id)); }
function clearDone() { save(list().filter((q) => q.status !== 'sent')); }
function move(id, dir) {
  const l = list(); const i = l.findIndex((q) => q.id === id); const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= l.length) return; [l[i], l[j]] = [l[j], l[i]]; save(l);
}

// fetchToLibrary(q) -> library entry; throws an Error with code 'NEEDS_FILE' when the site has no download API.
async function downloadAll(fetchToLibrary) {
  const pending = list().filter((q) => ['waiting', 'error', 'needs_file'].includes(q.status) && !q.libraryId);
  const results = await Promise.all(pending.map(async (q) => {
    update(q.id, { status: 'downloading', error: null });
    try {
      const e = await fetchToLibrary(q);
      return update(q.id, { status: 'ready', libraryId: e.id, error: null });
    } catch (err) {
      return update(q.id, { status: err.code === 'NEEDS_FILE' ? 'needs_file' : 'error', error: String(err.message || err) });
    }
  }));
  return results;
}

// print(q) sends one item. Picks the first item that is ready and sliced.
async function printNext(isPrintable, print) {
  const l = list();
  const next = l.find((q) => q.status === 'ready' && q.libraryId && isPrintable(q));
  if (!next) {
    const notSliced = l.find((q) => q.status === 'ready' && q.libraryId);
    throw new Error(notSliced ? `"${notSliced.title}" is not a sliced 3MF. Slice it in Bambu Studio (Export plate sliced file) and add that file instead.` : 'Nothing in the queue is ready to print. Download the models first.');
  }
  update(next.id, { status: 'printing', error: null });
  try {
    const r = await print(next);
    return update(next.id, { status: 'sent', sentAt: new Date().toISOString(), result: r });
  } catch (e) {
    update(next.id, { status: 'ready', error: String(e.message || e) });
    throw e;
  }
}

module.exports = { list, add, update, remove, clearDone, move, downloadAll, printNext };
