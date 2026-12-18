// End to end: the MeshHub server's print queue driving a fake Bambu printer over the network
// (real FTPS upload + MQTT start), with auto-start, "Plate cleared" and "Print now".
const os = require('os'); const fs = require('fs'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meshhub-qp-'));
delete process.env.MESHHUB_PASSWORD; delete process.env.BAMBU_IP;
const test = require('node:test'); const assert = require('node:assert/strict');
const H = require('./helpers');
const { fakePrinter, hasCert, CODE, SERIAL } = require('./fake-printer');
const { server } = require('../server');

const skip = !hasCert() && 'openssl not available';
let base, P;
const sliced = (n) => H.threeMf({ items: [{ size: [10 + n, 10, 10] }], extra: [{ name: 'Metadata/slice_info.config', data: '<config><plate><metadata key="index" value="1"/></plate></config>' }, { name: 'Metadata/plate_1.gcode', data: ';g' + n }] });

async function call(p, opts = {}) {
  const o = { ...opts };
  if (o.json !== undefined) { o.method = o.method || 'POST'; o.headers = { 'content-type': 'application/json' }; o.body = JSON.stringify(o.json); delete o.json; }
  const res = await fetch(base + p, o);
  const text = await res.text(); let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

test.before(async () => {
  if (skip) return;
  P = await fakePrinter();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); if (P) P.close(); });

test('queue runs three prints in a row on a printer over the network', { skip }, async () => {
  // add the printer; the access code never comes back
  let r = await call('/api/printers', { json: { name: 'Shop P1S', ip: '127.0.0.1', serial: SERIAL, accessCode: CODE, ftpPort: P.cfg.ftpPort, mqttPort: P.cfg.mqttPort } });
  assert.equal(r.status, 200); const pid = r.body.id;
  assert.equal(r.body.accessCodeSet, true); assert.equal(r.body.accessCode, undefined);
  r = await call('/api/printers', { json: { name: 'x', ip: '1.2.3.4' } }); assert.equal(r.status, 400); assert.match(r.body.error, /serial/);
  r = await call(`/api/printers/${pid}/status`); assert.equal(r.body.state, 'IDLE');

  // three sliced files in the library, queued
  const ids = [];
  for (const n of [1, 2, 3]) {
    r = await call(`/api/library/upload?name=part${n}.3mf&title=Part${n}`, { method: 'POST', body: sliced(n) });
    ids.push(r.body.entry.id);
  }
  r = await call('/api/queue', { json: { items: ids.map((id, i) => ({ libraryId: id, title: 'Part' + (i + 1) })) } });
  assert.equal(r.body.added.length, 3);

  // auto-start on: the first job uploads and starts
  r = await call('/api/queue/auto', { json: { autoAdvance: true } }); assert.equal(r.body.auto.autoAdvance, true); assert.equal(r.body.auto.requireBedClear, true);
  r = await call('/api/queue/state?check=1');
  let q = r.body.queue;
  assert.equal(q[0].status, 'sending'); assert.equal(q[0].startedOn, pid);
  assert.ok(P.got.files['part1.3mf'], 'file uploaded over FTPS');
  assert.equal(P.got.commands.filter((c) => c.msg.print).length, 1, 'one start command');

  // printer runs, then finishes: job done, waits for the plate
  P.got.state = 'RUNNING'; r = await call('/api/queue/state?check=1');
  assert.equal(r.body.queue[0].status, 'printing'); assert.equal(r.body.printers[0].state, 'RUNNING');
  P.got.state = 'FINISH'; r = await call('/api/queue/state?check=1');
  assert.equal(r.body.queue[0].status, 'done'); assert.equal(r.body.printers[0].needsClear, true);
  assert.equal(r.body.queue[1].status, 'ready', 'second job waits for Plate cleared');
  r = await call('/api/queue/state?check=1'); assert.equal(P.got.commands.filter((c) => c.msg.print).length, 1);

  // pick from the queue: move Part3 to the top, then Plate cleared starts it
  r = await call(`/api/queue/${r.body.queue[2].id}/top`, { method: 'POST' }); assert.equal(r.body[0].title, 'Part3');
  r = await call(`/api/printers/${pid}/cleared`, { method: 'POST' });
  for (let i = 0; i < 50 && !P.got.files['part3.3mf']; i++) await new Promise((res) => setTimeout(res, 50));
  assert.ok(P.got.files['part3.3mf'], 'Plate cleared started the picked job');
  r = await call('/api/queue/state');
  assert.equal(r.body.queue.find((x) => x.title === 'Part3').status, 'sending');

  // removing a job that's on the printer is refused
  const p3 = r.body.queue.find((x) => x.title === 'Part3');
  r = await call(`/api/queue/${p3.id}`, { method: 'DELETE' }); assert.equal(r.status, 409);
  r = await call(`/api/printers/${pid}`, { method: 'DELETE' }); assert.equal(r.status, 409, 'printer with a job is not removed');

  // auto off, finish, then Print now on the last job by hand
  await call('/api/queue/auto', { json: { autoAdvance: false } });
  P.got.state = 'RUNNING'; await call('/api/queue/state?check=1');
  P.got.state = 'FINISH'; r = await call('/api/queue/state?check=1');
  const p2 = r.body.queue.find((x) => x.title === 'Part2');
  r = await call(`/api/queue/${p2.id}/print`, { json: {} });
  assert.equal(r.status, 409); assert.match(r.body.error, /needs its plate cleared/);
  r = await call(`/api/queue/${p2.id}/print`, { json: { plateCleared: true } });
  assert.equal(r.status, 200); assert.equal(r.body.sent.title, 'Part2'); assert.ok(P.got.files['part2.3mf']);
  P.got.state = 'RUNNING'; await call('/api/queue/state?check=1');
  P.got.state = 'FINISH'; r = await call('/api/queue/state?check=1');
  assert.deepEqual(r.body.queue.map((x) => x.status), ['done', 'done', 'done']);

  // copies, Print again, Clear finished
  r = await call(`/api/queue/${p2.id}/copy`, { method: 'POST' }); assert.equal(r.body.length, 4); assert.equal(r.body.filter((x) => x.status === 'ready').length, 1);
  r = await call(`/api/queue/${p2.id}/again`, { method: 'POST' }); assert.equal(r.body.find((x) => x.id === p2.id).status, 'ready');
  r = await call('/api/queue/clear-done', { method: 'POST' }); assert.equal(r.body.length, 2);
  r = await call(`/api/queue/${r.body[0].id}`, { method: 'PATCH', json: { printerId: 'nope' } }); assert.equal(r.status, 400);
  r = await call('/api/queue/auto', { json: { pollSeconds: 5 } }); assert.equal(r.status, 400);
});
