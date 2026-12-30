// End-to-end tests of the MeshHub HTTP API with a temporary data folder and a local file server.
const os = require('os'); const fs = require('fs'); const path = require('path'); const http = require('http');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meshhub-api-'));
delete process.env.ANTHROPIC_API_KEY; delete process.env.MESHHUB_PASSWORD;
const test = require('node:test'); const assert = require('node:assert/strict');
const H = require('./helpers');
const { server } = require('../server');

let base, files; let cubeHits = 0;
const stl = H.binaryStl(40, 20, 10);
const sliced = H.threeMf({ extra: [{ name: 'Metadata/slice_info.config', data: '<config><plate><metadata key="index" value="1"/><metadata key="prediction" value="600"/><metadata key="weight" value="5"/></plate></config>' }, { name: 'Metadata/plate_1.gcode', data: ';g' }] });
test.before(async () => {
  files = http.createServer((req, res) => {
    if (req.url === '/cube.stl') { cubeHits++; res.writeHead(200, { 'content-type': 'application/octet-stream' }); return res.end(stl); }
    if (req.url === '/redirect') { res.writeHead(302, { location: '/cube.stl' }); return res.end(); }
    if (req.url === '/dl?id=7') { res.writeHead(200, { 'content-disposition': 'attachment; filename="part.3mf"' }); return res.end(sliced); }
    if (req.url === '/page') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>login</html>'); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => files.listen(0, '127.0.0.1', r));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); files.close(); });
const F = (p) => `http://127.0.0.1:${files.address().port}${p}`;

async function call(p, opts = {}) {
  const o = { ...opts };
  if (o.json !== undefined) { o.method = o.method || 'POST'; o.headers = { 'content-type': 'application/json' }; o.body = JSON.stringify(o.json); delete o.json; }
  const res = await fetch(base + p, o);
  const text = await res.text(); let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, headers: res.headers };
}

test('app files, PWA files and blocked paths', async () => {
  let r = await call('/'); assert.equal(r.status, 200); assert.match(r.body, /manifest\.webmanifest/);
  r = await call('/manifest.webmanifest'); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /manifest\+json/); assert.equal(r.body.display, 'standalone');
  r = await call('/sw.js'); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); assert.equal(r.headers.get('cache-control'), 'no-cache');
  r = await call('/icons/icon-512.png'); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /png/);
  for (const f of ['/app.js', '/shared.js']) assert.equal((await call(f)).status, 200);
  assert.ok([403, 404].includes((await call('/..%2fserver.js')).status));
  assert.ok([403, 404].includes((await call('/%2e%2e/.env')).status));
  assert.equal((await call('/api/nope')).status, 404);
});

test('sources list says which sites can download and give details', async () => {
  const r = await call('/api/sources');
  const tv = r.body.find((s) => s.id === 'thingiverse');
  assert.equal(tv.canDownload, !!process.env.THINGIVERSE_TOKEN); assert.equal(tv.hasDetails, !!process.env.THINGIVERSE_TOKEN);
  assert.equal(r.body.find((s) => s.id === 'makerworld').canDownload, false);
});

test('search route (link-only site, no internet needed)', async () => {
  const r = await call('/api/search?q=benchy&sources=myminifactory');
  assert.equal(r.body.sources.length, 1); assert.equal(r.body.sources[0].status, 'link');
  assert.equal((await call('/api/search?q=')).status, 400);
});

test('settings round trip and validation', async () => {
  let r = await call('/api/settings'); assert.equal(r.body.printer.bed.x, 256); assert.equal(r.body.bambu.accessCodeSet, false);
  r = await call('/api/settings', { json: { printer: { preset: 'custom', bed: { x: 30, y: 30, z: 30 } } } });
  assert.equal(r.status, 200); assert.equal(r.body.printer.bed.x, 30);
  r = await call('/api/settings', { json: { printer: { bed: { x: 'abc', y: 1, z: 1 } } } }); assert.equal(r.status, 400);
  r = await call('/api/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' }); assert.equal(r.status, 400);
});

test('estimate before keeping, then keep in library without a second download', async () => {
  let r = await call('/api/estimate', { json: { fileUrl: F('/redirect'), title: 'Cube' } });
  assert.equal(r.status, 200); assert.equal(r.body.inLibrary, false);
  assert.deepEqual(r.body.analysis.dims, { x: 40, y: 20, z: 10 });
  assert.equal(r.body.fit, 'too_big', 'bed is 30 mm now');
  assert.ok(r.body.estimate.grams > 0 && r.body.estimate.exact === false);
  assert.equal((await call('/api/library')).body.length, 0, 'estimate does not add to library');
  assert.equal(cubeHits, 1);
  r = await call('/api/library/fetch', { json: { fileUrl: F('/redirect'), title: 'Cube', site: 'Test', pageUrl: 'https://example.com/cube' } });
  assert.equal(r.status, 200); assert.equal(r.body.duplicate, false); assert.equal(r.body.entry.title, 'Cube');
  r = await call('/api/library/fetch', { json: { fileUrl: F('/redirect'), title: 'Cube' } });
  assert.equal(r.body.duplicate, true, 'same link is not downloaded twice');
  assert.equal(cubeHits, 1, 'keeping used the download from the estimate');
  r = await call('/api/estimate', { json: { fileUrl: F('/redirect') } }); assert.equal(r.body.inLibrary, true);
});

test('download problems give clear messages', async () => {
  let r = await call('/api/estimate', { json: { fileUrl: F('/page') } }); assert.equal(r.status, 502); assert.match(r.body.error, /web page, not a model file/);
  r = await call('/api/estimate', { json: { fileUrl: F('/missing') } }); assert.match(r.body.error, /HTTP 404/);
  r = await call('/api/estimate', { json: { fileUrl: 'file:///etc/passwd' } }); assert.match(r.body.error, /Only http/);
  r = await call('/api/estimate', { json: { srcId: 'makerworld', itemId: '123', title: 'x' } });
  assert.equal(r.status, 422); assert.equal(r.body.code, 'NEEDS_FILE'); assert.match(r.body.error, /MakerWorld has no download link/);
});

test('library: upload, search, file download, delete, print checks', async () => {
  let r = await call('/api/library/upload?name=part.3mf&title=Bracket&sourceKey=thangs:55&pageUrl=https://thangs.com/m/55&site=Thangs', { method: 'POST', body: sliced });
  assert.equal(r.status, 200); const id = r.body.entry.id;
  assert.equal(r.body.entry.analysis.readyLevel, 'sliced'); assert.equal(r.body.entry.estimate.exact, true); assert.equal(r.body.entry.estimate.timeSec, 600);
  assert.deepEqual(r.body.entry.sourceKeys, ['thangs:55']);
  r = await call('/api/library/upload?name=evil.html', { method: 'POST', body: '<script>' }); assert.equal(r.status, 400);
  r = await call('/api/library?q=bracket'); assert.equal(r.body.length, 1);
  const file = await fetch(`${base}/api/library/${id}/file`); assert.equal(file.status, 200);
  assert.ok(Buffer.from(await file.arrayBuffer()).equals(sliced));
  // printer not set up -> clear message, nothing crashes
  r = await call('/api/bambu/print', { json: { libraryId: id } }); assert.equal(r.status, 409); assert.match(r.body.error, /Add your printer first/);
  const cube = (await call('/api/library?q=cube')).body[0];
  r = await call('/api/bambu/print', { json: { libraryId: cube.id } }); assert.match(r.body.error, /Only sliced 3MF/);
  r = await call('/api/bambu/status'); assert.equal(r.body.connected, false);
  r = await call(`/api/library/${id}`, { method: 'PATCH', json: { tags: ['shelf'] } }); assert.deepEqual(r.body.tags, ['shelf']);
  r = await call(`/api/library/${id}`, { method: 'DELETE' }); assert.equal(r.status, 200);
  assert.equal((await call(`/api/library/${id}`)).status, 404);
});

test('queue over HTTP: add, download all, print next without a printer', async () => {
  let r = await call('/api/queue', { json: { items: [
    { title: 'Direct file', fileUrl: F('/dl?id=7'), sourceKey: 'test:7' },
    { title: 'MakerWorld one', srcId: 'makerworld', itemId: '9', site: 'MakerWorld' },
  ] } });
  assert.equal(r.body.added.length, 2);
  r = await call('/api/queue/download-all', { method: 'POST' });
  assert.equal(r.body[0].status, 'ready'); assert.equal(r.body[1].status, 'needs_file');
  r = await call('/api/queue/print-next', { method: 'POST' });
  assert.equal(r.status, 409); assert.match(r.body.error, /Add your printer first/);
  assert.equal(r.body.queue[0].status, 'ready', 'item stays ready after a failed send');
  r = await call(`/api/queue/${r.body.queue[1].id}/up`, { method: 'POST' }); assert.equal(r.body[0].title, 'MakerWorld one');
  r = await call(`/api/queue/${r.body[0].id}`, { method: 'DELETE' }); assert.equal(r.body.length, 1);
});

test('saved searches over HTTP', async () => {
  let r = await call('/api/watches', { json: { q: 'cable clip' } }); assert.equal(r.status, 200);
  r = await call('/api/watches', { json: { q: '' } }); assert.equal(r.status, 400);
  r = await call('/api/watches'); assert.equal(r.body.length, 1); assert.equal(r.body[0].seen, undefined, 'internal list not sent');
  r = await call(`/api/watches/${r.body[0].id}`, { method: 'DELETE' }); assert.equal((await call('/api/watches')).body.length, 0);
});

test('photo search without a key says what to set', async () => {
  const r = await call('/api/photo-search', { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: Buffer.alloc(100) });
  assert.equal(r.status, 412); assert.equal(r.body.code, 'NO_KEY');
});

test('optional password', async () => {
  process.env.MESHHUB_PASSWORD = 'pw';
  try {
    assert.equal((await call('/api/sources')).status, 401);
    assert.equal((await call('/api/health')).status, 200); // Docker's health check has no password
    const ok = await call('/api/sources', { headers: { authorization: 'Basic ' + Buffer.from('me:pw').toString('base64') } });
    assert.equal(ok.status, 200);
  } finally { delete process.env.MESHHUB_PASSWORD; }
});

test('other websites cannot change anything through the browser', async () => {
  const post = (headers) => call('/api/queue/clear-done', { method: 'POST', headers: { 'content-type': 'text/plain', ...headers }, body: '{}' });
  assert.equal((await post({ origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ origin: 'null' })).status, 403);
  assert.equal((await post({ origin: base })).status, 200);
  assert.equal((await post({ origin: 'https://meshhub.example.ts.net', 'x-forwarded-host': 'meshhub.example.ts.net' })).status, 200);
  assert.equal((await post({})).status, 200); // not a browser page, e.g. curl
});

test('odd addresses and a file deleted behind MeshHub do not stop the server', async () => {
  const net = require('net');
  const raw = (p) => new Promise((resolve, reject) => {
    const s = net.connect(server.address().port, '127.0.0.1', () => s.write(`GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
    let d = ''; s.on('data', (c) => (d += c)); s.on('end', () => resolve(d.split('\r\n')[0])); s.on('error', reject);
  });
  assert.match(await raw('/%00'), / 400 /);
  assert.match(await raw('//'), / 400 /);
  const up = await call('/api/library/upload?name=gone.stl', { method: 'POST', body: H.binaryStl(3, 4, 5) });
  fs.rmSync(path.join(process.env.DATA_DIR, 'library', up.body.entry.id), { recursive: true });
  assert.equal((await call(`/api/library/${up.body.entry.id}/file`)).status, 404);
  assert.equal((await call('/api/health')).status, 200);
});
