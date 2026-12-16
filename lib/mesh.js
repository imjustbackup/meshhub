// Reads 3D print files and reports size, volume, and whether they come ready to print.
// Formats: STL (binary + ASCII), OBJ, 3MF (incl. Bambu Studio / PrusaSlicer projects),
// G-code, and ZIP archives that hold any of these.
const path = require('path');
const { readZip } = require('./zip');

const MODEL_EXT = new Set(['.stl', '.3mf', '.obj', '.gcode', '.bgcode']);

// --- geometry helpers ------------------------------------------------------
function newStats() {
  return { tris: 0, vol6: 0, area2: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
}
function addTri(s, ax, ay, az, bx, by, bz, cx, cy, cz) {
  s.tris++;
  // signed volume of tetrahedron with origin, times 6
  s.vol6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  s.area2 += Math.sqrt(nx * nx + ny * ny + nz * nz);
  for (const [x, y, z] of [[ax, ay, az], [bx, by, bz], [cx, cy, cz]]) {
    if (x < s.min[0]) s.min[0] = x; if (y < s.min[1]) s.min[1] = y; if (z < s.min[2]) s.min[2] = z;
    if (x > s.max[0]) s.max[0] = x; if (y > s.max[1]) s.max[1] = y; if (z > s.max[2]) s.max[2] = z;
  }
}
function finish(s, unitScale = 1) {
  if (!s.tris || !isFinite(s.min[0])) return null;
  const k = unitScale;
  return {
    triangles: s.tris,
    dims: { x: r1((s.max[0] - s.min[0]) * k), y: r1((s.max[1] - s.min[1]) * k), z: r1((s.max[2] - s.min[2]) * k) },
    volumeCm3: r2(Math.abs(s.vol6) / 6 * k ** 3 / 1000),
    areaCm2: r2(s.area2 / 2 * k ** 2 / 100),
  };
}
const r1 = (n) => Math.round(n * 10) / 10;
const r2 = (n) => Math.round(n * 100) / 100;

// --- STL -------------------------------------------------------------------
function parseStl(buf) {
  const s = newStats();
  const n = buf.length >= 84 ? buf.readUInt32LE(80) : -1;
  if (n >= 0 && 84 + n * 50 === buf.length) {
    for (let i = 0, p = 84; i < n; i++, p += 50) {
      addTri(s, buf.readFloatLE(p + 12), buf.readFloatLE(p + 16), buf.readFloatLE(p + 20),
        buf.readFloatLE(p + 24), buf.readFloatLE(p + 28), buf.readFloatLE(p + 32),
        buf.readFloatLE(p + 36), buf.readFloatLE(p + 40), buf.readFloatLE(p + 44));
    }
    return finish(s);
  }
  const text = buf.toString('latin1');
  if (!/^\s*solid/.test(text)) throw new Error('Unrecognised STL file');
  const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
  const v = []; let m;
  while ((m = re.exec(text))) {
    v.push(+m[1], +m[2], +m[3]);
    if (v.length === 9) { addTri(s, ...v); v.length = 0; }
  }
  return finish(s);
}

// --- OBJ -------------------------------------------------------------------
function parseObj(buf) {
  const s = newStats(); const vs = [];
  for (const line of buf.toString('utf8').split(/\r?\n/)) {
    if (line.startsWith('v ')) { const p = line.trim().split(/\s+/); vs.push([+p[1], +p[2], +p[3]]); }
    else if (line.startsWith('f ')) {
      const idx = line.trim().split(/\s+/).slice(1).map((t) => { const i = parseInt(t, 10); return i < 0 ? vs.length + i : i - 1; });
      for (let k = 1; k + 1 < idx.length; k++) {
        const a = vs[idx[0]], b = vs[idx[k]], c = vs[idx[k + 1]];
        if (a && b && c) addTri(s, ...a, ...b, ...c);
      }
    }
  }
  return finish(s);
}

// --- 3MF -------------------------------------------------------------------
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`)); return m ? m[1] : null; };
function parseTransform(t) {
  if (!t) return null;
  const a = t.trim().split(/\s+/).map(Number);
  return a.length === 12 && a.every(isFinite) ? a : null;
}
// 3MF transforms are row-major 3x4: x' = x*m00 + y*m10 + z*m20 + m30 ...
function mul(a, b) { // apply a then b
  if (!a) return b; if (!b) return a;
  const o = new Array(12);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 3; c++) {
    o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c] + (r === 3 ? b[9 + c] : 0);
  }
  return o;
}
const UNIT = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

function parse3mfModels(zip) {
  const objects = new Map(); // "path#id" -> { verts, tris, comps }
  const items = [];
  let unit = 1;
  const modelFiles = zip.names.filter((n) => /\.model$/i.test(n));
  for (const file of modelFiles) {
    const xml = zip.read(file).toString('utf8');
    const p = '/' + file.replace(/^\/+/, '');
    const u = xml.match(/<model[^>]*\sunit\s*=\s*"([^"]+)"/);
    if (/3dmodel\.model$/i.test(file) && u && UNIT[u[1]]) unit = UNIT[u[1]];
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g; let om;
    while ((om = objRe.exec(xml))) {
      const id = attr(om[0], 'id'); const body = om[2];
      const o = { verts: null, tris: null, comps: [] };
      const meshM = body.match(/<mesh[\s\S]*?<\/mesh>/);
      if (meshM) {
        const vs = []; const vre = /<vertex\b[^>]*>/g; let vm;
        while ((vm = vre.exec(meshM[0]))) vs.push(+attr(vm[0], 'x'), +attr(vm[0], 'y'), +attr(vm[0], 'z'));
        const ts = []; const tre = /<triangle\b[^>]*>/g; let tm;
        while ((tm = tre.exec(meshM[0]))) ts.push(+attr(tm[0], 'v1'), +attr(tm[0], 'v2'), +attr(tm[0], 'v3'));
        o.verts = vs; o.tris = ts;
      }
      const cre = /<component\b[^>]*>/g; let cm;
      while ((cm = cre.exec(body))) {
        const cp = attr(cm[0], 'p:path') || attr(cm[0], 'path');
        o.comps.push({ ref: (cp ? '/' + cp.replace(/^\/+/, '') : p) + '#' + attr(cm[0], 'objectid'), t: parseTransform(attr(cm[0], 'transform')) });
      }
      objects.set(p + '#' + id, o);
    }
    if (/3dmodel\.model$/i.test(file)) {
      const build = xml.match(/<build\b[\s\S]*?<\/build>/);
      if (build) {
        const ire = /<item\b[^>]*>/g; let im;
        while ((im = ire.exec(build[0]))) {
          const ip = attr(im[0], 'p:path');
          items.push({ ref: (ip ? '/' + ip.replace(/^\/+/, '') : p) + '#' + attr(im[0], 'objectid'), t: parseTransform(attr(im[0], 'transform')) });
        }
      }
    }
  }
  return { objects, items, unit };
}

function addObject(objects, ref, t, s, depth = 0) {
  const o = objects.get(ref);
  if (!o || depth > 16) return;
  if (o.verts && o.tris) {
    const v = o.verts; const T = t;
    const tv = (i) => {
      const x = v[i * 3], y = v[i * 3 + 1], z = v[i * 3 + 2];
      return T ? [x * T[0] + y * T[3] + z * T[6] + T[9], x * T[1] + y * T[4] + z * T[7] + T[10], x * T[2] + y * T[5] + z * T[8] + T[11]] : [x, y, z];
    };
    for (let k = 0; k + 2 < o.tris.length; k += 3) {
      const a = tv(o.tris[k]), b = tv(o.tris[k + 1]), c = tv(o.tris[k + 2]);
      if (a.every(isFinite) && b.every(isFinite) && c.every(isFinite)) addTri(s, ...a, ...b, ...c);
    }
  }
  for (const c of o.comps) addObject(objects, c.ref, mul(c.t, t), s, depth + 1);
}

function parse3mf(zip) {
  const { objects, items, unit } = parse3mfModels(zip);
  const all = newStats(); const parts = [];
  const list = items.length ? items : [...objects.keys()].map((ref) => ({ ref, t: null }));
  for (const it of list) {
    const s = newStats(); addObject(objects, it.ref, it.t, s);
    const f = finish(s, unit);
    if (f) parts.push(f);
    addObject(objects, it.ref, it.t, all);
  }
  const total = finish(all, unit);
  if (!total) return null;
  // Separate build items can sit on separate plates, so the fit check uses the largest single part.
  const largest = parts.slice().sort((a, b) => b.dims.x * b.dims.y * b.dims.z - a.dims.x * a.dims.y * a.dims.z)[0] || total;
  return { ...total, parts: parts.length, largestPart: largest.dims };
}

// Slicer data inside a 3MF: plate G-code and Bambu's slice_info (time + weight per plate).
function read3mfPrintInfo(zip) {
  const names = zip.names;
  const gcodes = names.filter((n) => /^Metadata\/plate_\d+\.gcode$/i.test(n));
  const hasProfile = names.some((n) => /^Metadata\/(project_settings\.config|Slic3r_PE\.config|PrusaSlicer\.config|print_profile\.config)$/i.test(n)) ||
    names.some((n) => /^Metadata\/Cura\//i.test(n));
  const plates = [];
  if (zip.has('Metadata/slice_info.config')) {
    const x = zip.read('Metadata/slice_info.config').toString('utf8');
    const pre = /<plate>([\s\S]*?)<\/plate>/g; let pm;
    while ((pm = pre.exec(x))) {
      const meta = {}; const mre = /<metadata\s+key="([^"]+)"\s+value="([^"]*)"/g; let mm;
      while ((mm = mre.exec(pm[1]))) meta[mm[1]] = mm[2];
      const fil = []; const fre = /<filament\b[^>]*>/g; let fm;
      while ((fm = fre.exec(pm[1]))) fil.push({ type: attr(fm[0], 'type'), color: attr(fm[0], 'color'), grams: num(attr(fm[0], 'used_g')), meters: num(attr(fm[0], 'used_m')) });
      plates.push({
        index: parseInt(meta.index, 10) || plates.length + 1,
        timeSec: num(meta.prediction), grams: num(meta.weight),
        printer: meta.printer_model_id || null, nozzle: num(meta.nozzle_diameters), filaments: fil,
        gcode: `Metadata/plate_${parseInt(meta.index, 10) || plates.length + 1}.gcode`,
      });
    }
  }
  // Plates sliced without slice_info: read the G-code header instead.
  for (const g of gcodes) {
    const index = parseInt(g.match(/plate_(\d+)/i)[1], 10);
    let p = plates.find((q) => q.index === index);
    if (!p) { p = { index, gcode: g }; plates.push(p); }
    p.hasGcode = true;
    if (p.timeSec == null || p.grams == null) {
      const head = zip.read(g).subarray(0, 64 * 1024).toString('utf8');
      const gi = gcodeInfo(head);
      if (p.timeSec == null) p.timeSec = gi.timeSec; if (p.grams == null) p.grams = gi.grams;
    }
  }
  let printerModel = null;
  if (zip.has('Metadata/project_settings.config')) {
    try { const j = JSON.parse(zip.read('Metadata/project_settings.config').toString('utf8')); printerModel = j.printer_model || j.printer_settings_id || null; } catch { /* not JSON */ }
  }
  const sliced = plates.filter((p) => p.hasGcode);
  return {
    readyLevel: sliced.length ? 'sliced' : hasProfile ? 'profile' : 'model',
    plates: plates.sort((a, b) => a.index - b.index), printerModel,
  };
}
const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));

// --- G-code header (Bambu, PrusaSlicer, OrcaSlicer, Cura) --------------------
function parseDuration(s) {
  let t = 0; let any = false;
  for (const [re, k] of [[/(\d+)\s*d/, 86400], [/(\d+)\s*h/, 3600], [/(\d+)\s*m(?!m)/, 60], [/(\d+)\s*s/, 1]]) {
    const m = s.match(re); if (m) { t += +m[1] * k; any = true; }
  }
  return any ? t : null;
}
function gcodeInfo(text) {
  let timeSec = null, grams = null, meters = null;
  let m;
  // Prefer the total (includes heat-up and levelling) over model-only time.
  for (const label of ['total estimated time', 'estimated printing time \\(normal mode\\)', 'model printing time']) {
    if (timeSec == null && (m = text.match(new RegExp(';[^\\n]*?' + label + '\\s*[:=]\\s*([^\\n;]+)', 'i')))) timeSec = parseDuration(m[1]);
  }
  if (timeSec == null && (m = text.match(/;TIME:(\d+)/))) timeSec = +m[1];
  if ((m = text.match(/;\s*(?:total filament weight \[g\]|filament used \[g\]|total filament used \[g\])\s*[:=]\s*([\d.]+)/i))) grams = +m[1];
  if ((m = text.match(/;\s*filament used \[mm\]\s*=\s*([\d.]+)/i))) meters = +m[1] / 1000;
  if (meters == null && (m = text.match(/;Filament used:\s*([\d.]+)m/))) meters = +m[1];
  if (grams == null && meters != null) grams = Math.round(meters * 2.405 * 1.24 * 10) / 10; // 1.75 mm filament = 2.405 cm³/m, PLA
  return { timeSec, grams, meters };
}

// --- entry point -----------------------------------------------------------
function analyze(buf, filename = '') {
  const ext = path.extname(filename).toLowerCase();
  const isZip = buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50;
  if (ext === '.gcode' || ext === '.bgcode') {
    if (ext === '.bgcode') return { format: 'BGCODE', readyLevel: 'sliced', plates: [], note: 'Binary G-code: time and filament not read' };
    const gi = gcodeInfo(buf.subarray(0, 256 * 1024).toString('utf8') + '\n' + buf.subarray(Math.max(0, buf.length - 64 * 1024)).toString('utf8'));
    return { format: 'GCODE', readyLevel: 'sliced', plates: [{ index: 1, ...gi, hasGcode: true }] };
  }
  if (ext === '.obj') return { format: 'OBJ', readyLevel: 'model', ...need(parseObj(buf)) };
  if (ext === '.stl' || (!isZip && ext !== '.3mf' && ext !== '.zip')) {
    return { format: 'STL', readyLevel: 'model', ...need(parseStl(buf)) };
  }
  if (!isZip) throw new Error('Not a supported model file');
  const zip = readZip(buf);
  const isProject = zip.names.some((n) => /^3D\/.*\.model$/i.test(n));
  if (isProject) {
    const info = read3mfPrintInfo(zip);
    let geo = null; try { geo = parse3mf(zip); } catch (e) { geo = null; }
    return { format: ext === '.zip' ? 'ZIP(3MF)' : '3MF', ...info, ...(geo || { note: 'No mesh found' }) };
  }
  // A plain ZIP of model files: analyse each one.
  const files = zip.names.filter((n) => MODEL_EXT.has(path.extname(n).toLowerCase()) && !n.startsWith('__MACOSX'));
  const contents = [];
  for (const n of files.slice(0, 50)) {
    try { contents.push({ name: n, ...analyze(zip.read(n), n) }); } catch (e) { contents.push({ name: n, error: e.message }); }
  }
  if (!contents.length) throw new Error('ZIP has no STL, 3MF, OBJ or G-code files');
  return { format: 'ZIP', readyLevel: contents.some((c) => c.readyLevel === 'sliced') ? 'sliced' : contents.some((c) => c.readyLevel === 'profile') ? 'profile' : 'model', contents };
}
function need(g) { if (!g) throw new Error('File has no triangles'); return g; }

module.exports = { analyze, gcodeInfo, parseDuration, MODEL_EXT };
