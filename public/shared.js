// Code shared by the browser and the server: printer fit check, duplicate grouping, ready-to-print hints.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MeshShared = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Bed sizes in mm (x, y, z), from each maker's published build volume.
  const PRINTERS = {
    'bambu-a1-mini': { name: 'Bambu Lab A1 mini', bed: { x: 180, y: 180, z: 180 }, bambu: true },
    'bambu-a1': { name: 'Bambu Lab A1', bed: { x: 256, y: 256, z: 256 }, bambu: true },
    'bambu-p1': { name: 'Bambu Lab P1P / P1S', bed: { x: 256, y: 256, z: 256 }, bambu: true },
    'bambu-x1': { name: 'Bambu Lab X1 / X1C / X1E', bed: { x: 256, y: 256, z: 256 }, bambu: true },
    'bambu-p2s': { name: 'Bambu Lab P2S', bed: { x: 256, y: 256, z: 256 }, bambu: true },
    'bambu-h2d': { name: 'Bambu Lab H2D (single nozzle)', bed: { x: 325, y: 320, z: 325 }, bambu: true },
    'prusa-mk4': { name: 'Prusa MK4 / MK4S', bed: { x: 250, y: 210, z: 220 } },
    'prusa-core-one': { name: 'Prusa CORE One', bed: { x: 250, y: 220, z: 270 } },
    'ender-3': { name: 'Creality Ender-3 (V2/V3)', bed: { x: 220, y: 220, z: 250 } },
    'custom': { name: 'Custom size', bed: { x: 256, y: 256, z: 256 } },
  };

  // 'fits' = fits as laid out (X/Y swap allowed), 'fits_rotated' = fits only if stood on another side,
  // 'too_big' = no orientation fits, 'unknown' = size not known.
  function fit(dims, bed) {
    if (!dims || !bed || !(dims.x > 0) || !(dims.y > 0) || !(dims.z > 0)) return 'unknown';
    const tol = 0.5; // mm
    const flat = (dims.z <= bed.z + tol) &&
      ((dims.x <= bed.x + tol && dims.y <= bed.y + tol) || (dims.y <= bed.x + tol && dims.x <= bed.y + tol));
    if (flat) return 'fits';
    const d = [dims.x, dims.y, dims.z].sort((a, b) => b - a);
    const b = [bed.x, bed.y, bed.z].sort((a, b2) => b2 - a);
    if (d[0] <= b[0] + tol && d[1] <= b[1] + tol && d[2] <= b[2] + tol) return 'fits_rotated';
    return 'too_big';
  }

  const STOP = new Set(['stl', '3mf', 'obj', 'step', '3d', 'print', 'printable', 'printed', 'printing', 'model',
    'models', 'file', 'files', 'free', 'the', 'a', 'an', 'for', 'and', 'with', 'of', 'by', 'to', 'in', 'on', 'bambu', 'lab', 'remix']);
  const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  function titleTokens(t) {
    return [...new Set(norm(t).replace(/(\d)\s*x\s*(\d)/g, '$1x$2').replace(/(\d)\s*(mm|cm|in|inch)\b/g, '$1$2').replace(/[^a-z0-9]+/g, ' ').split(' ')
      .filter((w) => w && !STOP.has(w) && !/^v\d+$/.test(w)))];
  }
  const authorKey = (a) => norm(a).replace(/[^a-z0-9]/g, '');
  function similar(a, b) {
    const A = titleTokens(a), B = titleTokens(b);
    if (!A.length || !B.length) return 0;
    const setB = new Set(B); const inter = A.filter((w) => setB.has(w)).length;
    return inter / (A.length + B.length - inter);
  }

  // Groups the same model posted on several sites. Needs the same creator name (a different
  // creator's "Benchy" is a different model) and closely matching titles. Never merges two
  // results from the same site. Returns [{ ...bestItem, alts: [otherItems] }].
  function groupDuplicates(items, minSim = 0.7) {
    const parent = items.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    const byAuthor = new Map();
    items.forEach((it, i) => {
      const k = authorKey(it.author);
      if (k.length < 3) return;
      if (!byAuthor.has(k)) byAuthor.set(k, []);
      byAuthor.get(k).push(i);
    });
    for (const list of byAuthor.values()) {
      for (let x = 0; x < list.length; x++) for (let y = x + 1; y < list.length; y++) {
        const i = list[x], j = list[y];
        if (srcId(items[i]) === srcId(items[j])) continue;
        if (similar(items[i].title, items[j].title) >= minSim) {
          // don't join two groups that would then hold two results from one site
          const gi = find(i), gj = find(j); if (gi === gj) continue;
          const sitesI = new Set(items.map((it, k) => (find(k) === gi ? srcId(it) : null)).filter(Boolean));
          const clash = items.some((it, k) => find(k) === gj && sitesI.has(srcId(it)));
          if (!clash) parent[gj] = gi;
        }
      }
    }
    const groups = new Map();
    items.forEach((it, i) => { const g = find(i); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); });
    const out = [];
    const seen = new Set();
    items.forEach((it, i) => { // keep the original order of each group's first member
      const g = find(i); if (seen.has(g)) return; seen.add(g);
      const members = groups.get(g).slice().sort((a, b) => (b.downloads ?? -1) - (a.downloads ?? -1));
      out.push({ ...members[0], alts: members.slice(1) });
    });
    return out;
  }
  const srcId = (it) => (it.src && it.src.id) || it.srcId || it.source;

  // Hint from search data alone. MakerWorld models are published with a Bambu Studio 3MF that
  // carries plate and print settings; elsewhere a 3MF or G-code in the file list is the signal.
  // The exact answer comes from reading the file (see lib/mesh.js readyLevel).
  function readyHint(it) {
    const types = (it.fileTypes || []).map((t) => String(t).toUpperCase());
    if (srcId(it) === 'makerworld') return 'profile';
    if (types.some((t) => t.includes('GCODE'))) return 'sliced';
    if (types.includes('3MF')) return '3mf'; // a 3MF can still be a bare mesh
    return null;
  }

  return { PRINTERS, fit, groupDuplicates, titleTokens, similar, readyHint };
});
