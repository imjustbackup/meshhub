// Offline tests for MeshHub's own code (no internet needed). Run: npm test
const os = require('os'); const fs = require('fs'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meshhub-unit-'));
const test = require('node:test'); const assert = require('node:assert/strict');

const { fit, groupDuplicates, readyHint, PRINTERS } = require('../public/shared');
const { analyze, gcodeInfo, parseDuration } = require('../lib/mesh');
const { readZip, writeZip } = require('../lib/zip');
const { estimate, fromAnalysis } = require('../lib/estimate');
const settings = require('../lib/settings');
const library = require('../lib/library');
const watches = require('../lib/watches');
const queue = require('../lib/queue');
const { parseReply, describePhoto } = require('../lib/photo');
const H = require('./helpers');

const close = (a, b, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${a} not within ${tol} of ${b}`);

// ---------- printer fit ----------
test('fit: fits, fits if turned, too big, unknown', () => {
  const bed = PRINTERS['bambu-p1'].bed;
  assert.equal(fit({ x: 100, y: 200, z: 50 }, bed), 'fits');
  assert.equal(fit({ x: 256, y: 256, z: 256 }, bed), 'fits');
  assert.equal(fit({ x: 300, y: 20, z: 20 }, bed), 'too_big');
  assert.equal(fit({ x: 20, y: 20, z: 300 }, bed), 'too_big');
  assert.equal(fit({ x: 200, y: 200, z: 10 }, { x: 250, y: 210, z: 220 }), 'fits');
  assert.equal(fit({ x: 230, y: 10, z: 10 }, { x: 220, y: 220, z: 250 }), 'fits_rotated'); // stand it up
  assert.equal(fit(null, bed), 'unknown');
  assert.equal(fit({ x: 0, y: 1, z: 1 }, bed), 'unknown');
});

// ---------- duplicates ----------
test('groupDuplicates merges same creator + same title across sites only', () => {
  const S = (id) => ({ id, name: id, color: '#000' });
  const items = [
    { id: '1', title: 'Gridfinity Baseplate 4x4 (remix)', author: 'Zack Freedman', src: S('printables'), downloads: 50 },
    { id: '2', title: 'gridfinity baseplate 4x4 - STL', author: 'zackfreedman', src: S('thingiverse'), downloads: 900 },
    { id: '3', title: 'Gridfinity Baseplate 4x4', author: 'Someone Else', src: S('thangs'), downloads: 10 },
    { id: '4', title: 'Gridfinity Baseplate 4x4 v2', author: 'Zack Freedman', src: S('printables'), downloads: 5 }, // same site: not merged
    { id: '5', title: 'Benchy', author: null, src: S('makerworld') },
    { id: '6', title: 'Benchy', author: null, src: S('thangs') }, // no creator: never merged
  ];
  const g = groupDuplicates(items);
  assert.equal(g.length, 5);
  const merged = g.find((x) => x.alts.length);
  assert.equal(merged.id, '2', 'most-downloaded copy is shown');
  assert.deepEqual(merged.alts.map((a) => a.id), ['1']);
  assert.ok(g.find((x) => x.id === '3' && !x.alts.length));
});

test('readyHint', () => {
  assert.equal(readyHint({ src: { id: 'makerworld' } }), 'profile');
  assert.equal(readyHint({ src: { id: 'thangs' }, fileTypes: ['STL', '3MF'] }), '3mf');
  assert.equal(readyHint({ src: { id: 'thangs' }, fileTypes: ['GCODE'] }), 'sliced');
  assert.equal(readyHint({ src: { id: 'printables' }, fileTypes: [] }), null);
});

// ---------- file reading ----------
test('binary + ASCII STL: size, volume, area', () => {
  for (const buf of [H.binaryStl(20, 30, 10), H.asciiStl(20, 30, 10)]) {
    const a = analyze(buf, 'box.stl');
    assert.equal(a.format, 'STL'); assert.equal(a.readyLevel, 'model'); assert.equal(a.triangles, 12);
    assert.deepEqual(a.dims, { x: 20, y: 30, z: 10 });
    close(a.volumeCm3, 6); close(a.areaCm2, 22);
  }
});
test('STL without .stl extension is still read', () => { assert.equal(analyze(H.binaryStl(5, 5, 5), 'download').format, 'STL'); });
test('OBJ', () => { const a = analyze(H.obj(10, 10, 10), 'c.obj'); assert.deepEqual(a.dims, { x: 10, y: 10, z: 10 }); close(a.volumeCm3, 1); });
test('broken files give clear errors', () => {
  assert.throws(() => analyze(Buffer.from('hello'), 'x.stl'), /Unrecognised STL/);
  assert.throws(() => analyze(Buffer.from('PK\u0003\u0004junk'), 'x.3mf'), /ZIP/);
});

test('zip round trip', () => {
  const z = readZip(writeZip([{ name: 'a.txt', data: 'hello' }, { name: 'b/c.bin', data: Buffer.alloc(5000, 7) }]));
  assert.deepEqual(z.names, ['a.txt', 'b/c.bin']);
  assert.equal(z.read('a.txt').toString(), 'hello'); assert.equal(z.read('b/c.bin').length, 5000);
});

test('3MF: mesh, build transform, components, units', () => {
  let a = analyze(H.threeMf(), 'm.3mf');
  assert.equal(a.format, '3MF'); assert.equal(a.readyLevel, 'model'); assert.deepEqual(a.dims, { x: 20, y: 20, z: 20 }); close(a.volumeCm3, 8);
  // two parts on two plates far apart: overall box is wide, largest part is 30 mm
  a = analyze(H.threeMf({ items: [{ size: [30, 30, 30] }, { size: [10, 10, 10], transform: '1 0 0 0 1 0 0 0 1 400 0 0' }] }), 'm.3mf');
  assert.equal(a.parts, 2); assert.deepEqual(a.largestPart, { x: 30, y: 30, z: 30 }); assert.equal(a.dims.x, 410);
  // component with a 2x X scale
  a = analyze(H.threeMf({ viaComponent: true, items: [{ size: [10, 10, 10] }] }), 'm.3mf');
  assert.deepEqual(a.dims, { x: 20, y: 10, z: 10 }); close(a.volumeCm3, 2);
  // inches
  a = analyze(H.threeMf({ unit: 'inch', items: [{ size: [1, 1, 1] }] }), 'm.3mf');
  assert.deepEqual(a.dims, { x: 25.4, y: 25.4, z: 25.4 });
});

test('3MF ready-to-print levels: profile and sliced (Bambu)', () => {
  const prof = analyze(H.threeMf({ extra: [{ name: 'Metadata/project_settings.config', data: JSON.stringify({ printer_model: 'Bambu Lab P1S' }) }] }), 'p.3mf');
  assert.equal(prof.readyLevel, 'profile'); assert.equal(prof.printerModel, 'Bambu Lab P1S');
  const slice = `<?xml version="1.0"?><config><plate><metadata key="index" value="1"/><metadata key="prediction" value="5400"/><metadata key="weight" value="42.5"/>
    <filament id="1" type="PLA" color="#FF0000" used_m="14.1" used_g="42.5"/></plate></config>`;
  const s = analyze(H.threeMf({ extra: [
    { name: 'Metadata/project_settings.config', data: '{}' }, { name: 'Metadata/slice_info.config', data: slice },
    { name: 'Metadata/plate_1.gcode', data: '; HEADER\nG28\n' }] }), 'plate.gcode.3mf');
  assert.equal(s.readyLevel, 'sliced');
  assert.equal(s.plates.length, 1); assert.equal(s.plates[0].timeSec, 5400); assert.equal(s.plates[0].grams, 42.5); assert.ok(s.plates[0].hasGcode);
  const e = fromAnalysis(s, {}); assert.equal(e.exact, true); assert.equal(e.timeSec, 5400); assert.equal(e.grams, 42.5);
  // G-code plate without slice_info: read the header
  const s2 = analyze(H.threeMf({ extra: [{ name: 'Metadata/plate_2.gcode', data: '; total estimated time: 1h 2m 3s\n; total filament weight [g] : 12.5\n' }] }), 'x.3mf');
  assert.equal(s2.readyLevel, 'sliced'); assert.equal(s2.plates[0].index, 2); assert.equal(s2.plates[0].timeSec, 3723); assert.equal(s2.plates[0].grams, 12.5);
});

test('G-code headers from Bambu, PrusaSlicer and Cura', () => {
  assert.equal(parseDuration('2d 1h 5m 3s'), 2 * 86400 + 3600 + 300 + 3);
  let g = gcodeInfo('; estimated printing time (normal mode) = 3h 20m 5s\n; filament used [g] = 33.21\n');
  assert.equal(g.timeSec, 3 * 3600 + 20 * 60 + 5); assert.equal(g.grams, 33.21);
  g = gcodeInfo(';FLAVOR:Marlin\n;TIME:6000\n;Filament used: 2.5m\n');
  assert.equal(g.timeSec, 6000); assert.ok(g.grams > 7 && g.grams < 8);
  const a = analyze(Buffer.from('; model printing time: 10m 0s; total estimated time: 15m 0s\n; total filament weight [g] : 3.2\nG1 X0\n'), 'a.gcode');
  assert.equal(a.readyLevel, 'sliced'); assert.equal(a.plates[0].timeSec, 900); assert.equal(fromAnalysis(a).exact, true);
});

test('ZIP of model files', () => {
  const z = writeZip([{ name: 'parts/a.stl', data: H.binaryStl(10, 10, 10) }, { name: 'parts/b.stl', data: H.asciiStl(5, 5, 5) }, { name: 'readme.txt', data: 'hi' }, { name: '__MACOSX/parts/._a.stl', data: 'x' }]);
  const a = analyze(z, 'pack.zip');
  assert.equal(a.format, 'ZIP'); assert.equal(a.contents.length, 2);
  const e = fromAnalysis(a, {}); assert.equal(e.files, 2); assert.equal(e.exact, false); assert.ok(e.grams > 0);
  assert.throws(() => analyze(writeZip([{ name: 'a.txt', data: 'x' }]), 'x.zip'), /no STL/);
});

test('estimate: plausible numbers for a 20 mm cube', () => {
  const g = analyze(H.binaryStl(20, 20, 20), 'c.stl');
  const e = estimate(g, { infill: 0.15, material: 'PLA' });
  // 8 cm³ solid cube; shell 24 cm² x 0.84 mm = 2.0 cm³; plastic ~ 2.0 + 6*0.15 = 2.9 cm³ -> ~3.6 g
  assert.ok(e.grams > 3 && e.grams < 4.5, 'grams ' + e.grams);
  assert.ok(e.timeSec > 6 * 60 && e.timeSec < 30 * 60, 'time ' + e.timeSec);
  assert.ok(e.range.grams[0] < e.grams && e.grams < e.range.grams[1]);
  assert.equal(estimate({ volumeCm3: 0 }), null);
  const solid = estimate(g, { infill: 1 }); close(solid.grams, 8 * 1.24, 0.1);
});

// ---------- settings ----------
test('settings: validation and secrets stay on the server', () => {
  let v = settings.update({ printer: { preset: 'bambu-a1-mini', bed: { x: 180, y: 180, z: 180 } }, bambu: { accessCode: 'abc12345', ip: '10.0.0.5' }, photo: { apiKey: 'sk-test' } });
  assert.equal(v.bambu.accessCodeSet, true); assert.equal(v.bambu.accessCode, undefined); assert.equal(v.photo.apiKey, undefined); assert.equal(v.photo.apiKeySet, true);
  assert.equal(settings.get().bambu.accessCode, 'abc12345');
  v = settings.update({ bambu: { accessCode: '' } }); // blank = keep
  assert.equal(settings.get().bambu.accessCode, 'abc12345');
  v = settings.update({ bambu: { accessCode: null } }); // null = clear
  assert.equal(v.bambu.accessCodeSet, false);
  assert.throws(() => settings.update({ printer: { bed: { x: -1, y: 1, z: 1 } } }), /Bed X/);
  assert.throws(() => settings.update({ alerts: { everyHours: 0 } }), /hours/);
  assert.throws(() => settings.update({ alerts: { ntfyUrl: 'ftp://x' } }), /http/);
  settings.update({ printer: { preset: 'bambu-p1', bed: { x: 256, y: 256, z: 256 } }, photo: { apiKey: null } });
});

// ---------- library ----------
test('library: add, no duplicates, search offline, delete', () => {
  const stl = H.binaryStl(30, 30, 30);
  const a = library.addBuffer(stl, { name: 'cube.stl', title: 'Calibration cube', site: 'Printables', pageUrl: 'https://example.com/m/1', sourceKey: 'printables:1', fileUrl: 'https://example.com/f/1.stl' });
  assert.equal(a.duplicate, false); assert.equal(a.entry.analysis.dims.x, 30);
  assert.ok(fs.existsSync(library.filePath(a.entry)));
  const b = library.addBuffer(stl, { name: 'other-name.stl', sourceKey: 'thangs:9', pageUrl: 'https://example.com/t/9' });
  assert.equal(b.duplicate, true); assert.equal(b.entry.id, a.entry.id);
  assert.deepEqual(b.entry.sourceKeys, ['printables:1', 'thangs:9']);
  assert.equal(library.findBySource({ sourceKey: 'thangs:9' }).id, a.entry.id);
  assert.equal(library.findBySource({ fileUrl: 'https://example.com/f/1.stl' }).id, a.entry.id);
  assert.equal(library.search('calibration cube').length, 1); assert.equal(library.search('printables').length, 1); assert.equal(library.search('benchy').length, 0);
  assert.throws(() => library.addBuffer(Buffer.from('x'), { name: 'evil.exe' }), /keeps STL/);
  assert.throws(() => library.addBuffer(Buffer.from('nope'), { name: 'bad.stl' }), /Could not read/);
  const c = library.addBuffer(H.binaryStl(1, 1, 1), { name: '../../etc/passwd.stl' });
  assert.equal(c.entry.file, 'passwd.stl'); assert.ok(library.filePath(c.entry).startsWith(path.join(process.env.DATA_DIR, 'library')));
  assert.ok(library.remove(c.entry.id)); assert.equal(library.get(c.entry.id), null);
  assert.equal(library.update(a.entry.id, { tags: ['calibration', ' '] }).tags.length, 1);
});

// ---------- saved searches ----------
test('saved searches: first check records, later checks report only new models', async () => {
  let items = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
  let down = false;
  const fake = async () => [{ id: 'printables', name: 'Printables', color: '#f60', status: down ? 'error' : 'ok', items: down ? [] : items }];
  const w = watches.add({ q: 'vase' });
  assert.equal(watches.add({ q: 'VASE' }).id, w.id, 'no duplicate saved searches');
  assert.throws(() => watches.add({ q: '  ' }), /empty/);
  let r = await watches.checkAll(fake); assert.deepEqual(r, []);
  items = [{ id: 'c', title: 'C new' }, ...items];
  const sent = [];
  r = await watches.checkAll(fake, async (t) => sent.push(t));
  assert.equal(r.length, 1); assert.equal(r[0].count, 1); assert.match(sent[0], /1 new for "vase"/);
  assert.equal(watches.list()[0].newItems[0].title, 'C new');
  r = await watches.checkAll(fake); assert.equal(r.length, 0, 'same results again are not new');
  down = true; r = await watches.checkAll(fake); assert.equal(watches.list()[0].lastError, 'Printables did not answer');
  watches.markSeen(w.id); assert.equal(watches.list()[0].newItems.length, 0);
  // a search saved while every site is down must not report everything as new later
  const w2 = watches.add({ q: 'hook' }); await watches.checkAll(fake);
  down = false; r = await watches.checkAll(fake);
  assert.ok(!r.some((x) => x.q === 'hook'), 'first successful check only records');
  watches.remove(w.id); watches.remove(w2.id); assert.equal(watches.list().length, 0);
});

// ---------- queue ----------
test('queue: download all, needs-file handling, print one at a time', async () => {
  const added = queue.add([
    { title: 'One', srcId: 'thingiverse', itemId: '1', sourceKey: 'thingiverse:1' },
    { title: 'Two', srcId: 'makerworld', itemId: '2', sourceKey: 'makerworld:2' },
  ]);
  assert.equal(added.length, 2);
  assert.equal(queue.add([{ title: 'One again', sourceKey: 'thingiverse:1' }]).length, 0, 'no duplicates in the queue');
  const lib = library.addBuffer(H.threeMf({ extra: [{ name: 'Metadata/plate_1.gcode', data: ';x' }] }), { name: 'one.3mf' }).entry;
  await queue.downloadAll(async (q) => {
    if (q.srcId === 'makerworld') { const e = new Error('Download on MakerWorld'); e.code = 'NEEDS_FILE'; throw e; }
    return lib;
  });
  const l = queue.list();
  assert.equal(l[0].status, 'ready'); assert.equal(l[1].status, 'needs_file');
  const [one, two] = [...l]; // list() is the live array, so keep these before it changes
  const isP = () => true;
  assert.equal(queue.nextFor('p1', isP).title, 'One');
  assert.match(queue.whyNothing('p1', () => false), /not a sliced 3MF/);
  // order: copy, to top, reorder, hold, tie to a printer
  const c = queue.copy(one.id); assert.equal(queue.list()[1].id, c.id); assert.equal(c.status, 'ready');
  queue.toTop(two.id); assert.equal(queue.list()[0].title, 'Two');
  queue.reorder([c.id, one.id]); assert.deepEqual(queue.list().map((q) => q.id), [c.id, one.id, two.id]);
  queue.setHold(c.id, true); assert.equal(queue.nextFor('p1', isP).id, one.id, 'held job is skipped');
  queue.setPrinter(one.id, 'p2'); assert.equal(queue.nextFor('p1', isP), null, 'job for another printer is skipped');
  assert.equal(queue.nextFor('p2', isP).id, one.id);
  assert.match(queue.whyNothing('p1', isP), /on hold/);
  // a job on a printer can't be removed; done jobs clear and can be printed again
  queue.update(one.id, { status: 'printing' });
  assert.throws(() => queue.remove(one.id), /on the printer now/);
  queue.update(one.id, { status: 'done' });
  assert.equal(queue.add([{ title: 'One again', sourceKey: 'thingiverse:1' }]).length, 1, 'a finished model can be queued again');
  queue.again(one.id); assert.equal(queue.get(one.id).status, 'ready');
  queue.update(one.id, { status: 'sent' }); queue.clearDone(); assert.ok(!queue.get(one.id), 'old "sent" jobs clear too');
  for (const q of queue.list()) queue.remove(q.id);
});

// ---------- photo search ----------
test('photo: reply parsing and request shape', async () => {
  assert.deepEqual(parseReply('Sure: {"part":"knob","belongsTo":"oven","queries":["oven knob","stove knob"],"notes":null}').queries, ['oven knob', 'stove knob']);
  assert.throws(() => parseReply('no json here'), /no usable/);
  await assert.rejects(describePhoto(Buffer.alloc(10), 'image/jpeg', {}), (e) => e.code === 'NO_KEY');
  await assert.rejects(describePhoto(Buffer.alloc(10), 'image/bmp', { apiKey: 'k' }), /JPEG/);
  const realFetch = global.fetch; let sentReq;
  global.fetch = async (url, opts) => { sentReq = { url, opts }; return { ok: true, status: 200, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"part":"clip","queries":["hose clip"]}' }] }) }; };
  try {
    const r = await describePhoto(Buffer.from('img'), 'image/png', { apiKey: 'sk-x', model: 'claude-opus-5-5' });
    assert.deepEqual(r.queries, ['hose clip']);
    const body = JSON.parse(sentReq.opts.body);
    assert.equal(sentReq.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(sentReq.opts.headers['x-api-key'], 'sk-x'); assert.equal(body.model, 'claude-opus-5-5');
    assert.equal(body.messages[0].content[0].source.media_type, 'image/png');
    assert.equal(body.messages[0].content[0].source.data, Buffer.from('img').toString('base64'));
    global.fetch = async () => ({ ok: true, json: async () => ({ stop_reason: 'refusal', content: [] }) });
    await assert.rejects(describePhoto(Buffer.from('i'), 'image/png', { apiKey: 'k' }), /could not be described/);
    global.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'invalid x-api-key' } }) });
    await assert.rejects(describePhoto(Buffer.from('i'), 'image/png', { apiKey: 'k' }), /rejected/);
  } finally { global.fetch = realFetch; }
});

// ---------- printers ----------
test('printers: the one printer from older Settings is copied in once, access code stays hidden', () => {
  const printers = require('../lib/printers');
  settings.update({ bambu: { ip: '192.168.1.50', serial: '01P00A1', accessCode: 'abcd1234' } });
  const l = printers.list();
  assert.equal(l.length, 1); assert.equal(l[0].name, 'Printer 1'); assert.equal(l[0].accessCode, 'abcd1234');
  assert.equal(printers.publicView(l[0]).accessCode, undefined); assert.equal(printers.publicView(l[0]).accessCodeSet, true);
  printers.update(l[0].id, { name: 'Shop', accessCode: '' }); assert.equal(printers.get(l[0].id).accessCode, 'abcd1234', 'blank code keeps the saved one');
  assert.throws(() => printers.update(l[0].id, { ip: '' }), /IP address is required/);
  printers.remove(l[0].id); assert.equal(printers.list().length, 0, 'not copied in again after removing it');
  assert.throws(() => printers.add({ name: 'x', ip: '1.2.3.4', serial: 'S' }), /access code is required/);
  assert.throws(() => settings.update({ queue: { pollSeconds: 5 } }), /15 to 3600/);
});

test('saved searches: a site that was down at first records quietly when it comes back', async () => {
  let down = true;
  const fake = async () => [
    { id: 'printables', name: 'Printables', status: 'ok', items: [{ id: 'a', title: 'A' }] },
    { id: 'thangs', name: 'Thangs', status: down ? 'error' : 'ok', items: down ? [] : [{ id: 'old', title: 'Old model' }] },
  ];
  const w = watches.add({ q: 'clip' });
  await watches.checkAll(fake);
  down = false;
  assert.ok(!(await watches.checkAll(fake)).some((x) => x.q === 'clip'));
  assert.deepEqual(watches.list().find((x) => x.id === w.id).primedSources.sort(), ['printables', 'thangs']);
  watches.remove(w.id);
});

test('saved searches: older watches still alert, and overlapping checks alert once', async () => {
  const items = [{ id: 'a', title: 'A' }];
  const fake = async () => [{ id: 'printables', name: 'Printables', status: 'ok', items: [...items] }];
  const w = { seen: ['printables:a'], newItems: [], primed: true }; // saved before primedSources existed
  items.push({ id: 'b', title: 'B' });
  assert.deepEqual((await watches.checkOne(w, fake)).map((x) => x.title), ['B']);
  const saved = watches.add({ q: 'gear' }); await watches.checkAll(fake);
  items.push({ id: 'c', title: 'C' });
  const sent = [];
  await Promise.all([watches.checkAll(fake, async (t) => sent.push(t)), watches.checkAll(fake, async (t) => sent.push(t))]);
  assert.equal(sent.length, 1);
  watches.remove(saved.id);
});
