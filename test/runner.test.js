// Print queue runner: auto-start, plate-cleared waits, several printers, failures, restarts.
// Printers are fakes here (status and print are plain functions); test/queue-printer.test.js runs
// the same thing against the fake Bambu printer over the network.
const os = require('os'); const fs = require('fs'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meshhub-runner-'));
const test = require('node:test'); const assert = require('node:assert/strict');
const store = require('../lib/store');
const queue = require('../lib/queue');
const printers = require('../lib/printers');
const { createRunner, START_GRACE_MS } = require('../lib/runner');

function setup({ auto = true, requireBedClear = true, names = ['P1'] } = {}) {
  for (const q of queue.list()) queue.update(q.id, { status: 'done' });
  queue.clearDone();
  for (const p of printers.list()) printers.remove(p.id);
  const ps = names.map((n, i) => printers.add({ name: n, ip: '10.0.0.' + (i + 1), serial: 'S' + i, accessCode: '12345678' }));
  const world = { t: 1_000_000, states: Object.fromEntries(ps.map((p) => [p.ip, 'IDLE'])), sent: [], alerts: [], failPrint: null, offline: new Set() };
  const opts = { autoAdvance: auto, requireBedClear, pollSeconds: 60 };
  const r = createRunner({
    queue, printers, isPrintable: (q) => !q.title.includes('unsliced'),
    status: async (cfg) => {
      if (world.offline.has(cfg.ip)) throw new Error('Could not reach printer');
      return { connected: true, state: world.states[cfg.ip] };
    },
    print: async (p, item) => {
      await new Promise((res) => setTimeout(res, 5));
      if (world.failPrint) throw new Error(world.failPrint);
      world.sent.push(`${item.title}@${p.name}`); world.states[p.ip] = 'PREPARE'; return { ok: 1 };
    },
    notify: (text) => world.alerts.push(text),
    now: () => world.t,
    options: () => opts,
  });
  return { r, ps, world, opts };
}
const addReady = (titles, extra = {}) => queue.add(titles.map((t) => ({ title: t, libraryId: 'lib-' + t, ...extra })));
const st = (id) => queue.get(id).status;

test('auto-start: one job at a time, waits for "Plate cleared", then starts the next', async () => {
  const { r, ps, world } = setup();
  const [a, b] = addReady(['A', 'B']);
  await r.poll();
  assert.deepEqual(world.sent, ['A@P1']); assert.equal(st(a.id), 'sending');
  await r.poll(); // still PREPARE
  assert.equal(st(a.id), 'printing'); assert.deepEqual(world.sent, ['A@P1'], 'busy printer gets nothing new');
  world.states[ps[0].ip] = 'RUNNING'; await r.poll();
  world.states[ps[0].ip] = 'FINISH'; world.t += 3600e3; await r.poll();
  assert.equal(st(a.id), 'done');
  assert.equal(printers.get(ps[0].id).needsClear, true);
  assert.deepEqual(world.sent, ['A@P1'], 'nothing starts on a full plate');
  assert.match(world.alerts.at(-1), /"A" finished on P1\. Clear the plate.*to start the next job/);
  await r.poll(); assert.deepEqual(world.sent, ['A@P1']);
  await r.plateCleared(ps[0].id); await r.poll();
  assert.deepEqual(world.sent, ['A@P1', 'B@P1']); assert.equal(st(b.id), 'sending');
});

test('auto-start off: nothing is sent by itself', async () => {
  const { r, world } = setup({ auto: false });
  addReady(['A']); await r.poll(); await r.poll();
  assert.deepEqual(world.sent, []);
});

test('plate wait turned off: next job starts as soon as one finishes', async () => {
  const { r, ps, world } = setup({ requireBedClear: false });
  addReady(['A', 'B', 'C']);
  await r.poll(); world.states[ps[0].ip] = 'RUNNING'; await r.poll();
  world.states[ps[0].ip] = 'FINISH'; await r.poll();
  assert.deepEqual(world.sent, ['A@P1', 'B@P1']);
  assert.ok(!/Clear the plate/.test(world.alerts.join(' ')));
});

test('two printers: each takes a different job, jobs tied to a printer wait for it', async () => {
  const { r, ps, world } = setup({ names: ['P1', 'P2'] });
  const [x, y, z] = addReady(['X', 'Y', 'Z']);
  queue.setPrinter(x.id, ps[1].id); // X only on P2
  await r.poll();
  assert.deepEqual(world.sent.sort(), ['X@P2', 'Y@P1']);
  assert.equal(st(z.id), 'ready');
  assert.equal(queue.get(x.id).startedOn, ps[1].id);
  // two polls at once never send the same job twice
  world.states[ps[0].ip] = 'RUNNING'; world.states[ps[1].ip] = 'RUNNING'; await r.poll();
  world.states[ps[0].ip] = 'FINISH'; world.states[ps[1].ip] = 'FINISH';
  await r.plateCleared(ps[0].id);
  await Promise.all([r.poll(), r.poll(), r.start({}).catch(() => {})]);
  assert.equal(world.sent.filter((s) => s.startsWith('Z@')).length, 1);
});

test('on hold, unsliced and tied-elsewhere jobs are skipped by auto-start', async () => {
  const { r, world } = setup();
  const [h] = addReady(['Held']); queue.setHold(h.id, true);
  addReady(['unsliced cube']); const [ok] = addReady(['Good']);
  await r.poll();
  assert.deepEqual(world.sent, ['Good@P1']); assert.equal(st(ok.id), 'sending'); assert.equal(st(h.id), 'ready');
});

test('a send that keeps failing is put on hold after 3 tries', async () => {
  const { r, world } = setup();
  const [a] = addReady(['A']); world.failPrint = 'Printer rejected the access code';
  for (let i = 0; i < 4; i++) await r.poll();
  const q = queue.get(a.id);
  assert.equal(q.status, 'ready'); assert.equal(q.hold, true); assert.equal(q.tries, 3);
  assert.match(q.error, /access code.*On hold after 3 tries/);
  assert.equal(printers.list()[0].currentItemId, null, 'printer is free again');
  world.failPrint = null; queue.setHold(a.id, false); await r.poll();
  assert.deepEqual(world.sent, ['A@P1']);
});

test('printer took the file but never started: job goes back, plate not marked full', async () => {
  const { r, ps, world } = setup();
  const [a] = addReady(['A']);
  await r.poll(); world.states[ps[0].ip] = 'IDLE';
  world.t += 60e3; await r.poll(); assert.equal(st(a.id), 'sending', 'still within the start-up time');
  world.t += START_GRACE_MS; await r.poll();
  const q = queue.get(a.id);
  assert.equal(q.status, 'sending', 'sent again straight away after giving it back'); // auto is on, plate clear
  assert.equal(q.tries, 1); assert.equal(printers.get(ps[0].id).needsClear, false);
  assert.match(world.alerts.join(' '), /did not start "A"/);
});

test('FINISH without ever seeing it run: done only if the printer names our job', async () => {
  const { r, ps, world } = setup({ auto: false });
  const [a, b] = addReady(['A', 'B']);
  let reportJob = null;
  const r2 = createRunner({
    queue, printers, isPrintable: () => true, now: () => world.t, options: () => ({ autoAdvance: false, requireBedClear: true }),
    status: async (cfg) => ({ connected: true, state: world.states[cfg.ip], job: reportJob }),
    print: async (p, item) => ({ uploaded: item.title + '.3mf' }),
  });
  await r2.start({ itemId: a.id });
  world.states[ps[0].ip] = 'FINISH'; world.t += START_GRACE_MS + 1; reportJob = 'something else';
  await r2.poll(); assert.equal(st(a.id), 'ready', 'old FINISH from an earlier print is not counted'); assert.match(queue.get(a.id).error, /never started/);
  await r2.start({ itemId: b.id });
  world.t += START_GRACE_MS + 1; reportJob = 'B';
  await r2.poll(); assert.equal(st(b.id), 'done', 'short print that ran between checks'); assert.equal(printers.get(ps[0].id).needsClear, true);
  void r;
});

test('failed print is marked failed and can be put back with Print again', async () => {
  const { r, ps, world } = setup();
  const [a] = addReady(['A']);
  await r.poll(); world.states[ps[0].ip] = 'RUNNING'; await r.poll();
  world.states[ps[0].ip] = 'FAILED'; await r.poll();
  assert.equal(st(a.id), 'failed'); assert.match(world.alerts.at(-1), /"A" failed on P1/);
  queue.again(a.id); assert.equal(st(a.id), 'ready');
});

test('prints started on the printer itself are respected', async () => {
  const { r, ps, world } = setup();
  world.states[ps[0].ip] = 'RUNNING';
  addReady(['A']); await r.poll();
  assert.deepEqual(world.sent, []); assert.equal(printers.get(ps[0].id).outsideJob, true);
  world.states[ps[0].ip] = 'FINISH'; await r.poll();
  assert.deepEqual(world.sent, [], 'waits for the plate after someone else\'s print');
  assert.equal(printers.get(ps[0].id).needsClear, true);
  assert.match(world.alerts.at(-1), /A print finished on P1/);
});

test('first look at a printer showing FINISH assumes the plate is full', async () => {
  const { r, ps, world } = setup();
  world.states[ps[0].ip] = 'FINISH'; addReady(['A']); await r.poll();
  assert.deepEqual(world.sent, []); assert.equal(printers.get(ps[0].id).needsClear, true);
});

test('unreachable printer: nothing sent, reason shown', async () => {
  const { r, ps, world } = setup();
  world.offline.add(ps[0].ip); addReady(['A']); await r.poll();
  assert.deepEqual(world.sent, []); assert.match(printers.get(ps[0].id).lastError, /Could not reach/);
  await assert.rejects(r.start({}), /P1: Could not reach printer/);
  world.offline.clear(); await r.poll(); assert.deepEqual(world.sent, ['A@P1']);
});

test('Print next and Print now (pick from the queue) by hand', async () => {
  const { r, ps, world } = setup({ auto: false });
  const [a, b, c] = addReady(['A', 'B', 'C']);
  const got = await r.start({ itemId: c.id }); // pick C, not the first one
  assert.equal(got.item.id, c.id); assert.deepEqual(world.sent, ['C@P1']);
  await assert.rejects(r.start({}), /P1 is busy with a job MeshHub sent/);
  world.states[ps[0].ip] = 'RUNNING'; await r.poll(); world.states[ps[0].ip] = 'FINISH'; await r.poll();
  await assert.rejects(r.start({}), /needs its plate cleared/);
  const n = await r.start({ plateCleared: true });
  assert.equal(n.item.id, a.id); assert.deepEqual(world.sent, ['C@P1', 'A@P1']);
  await assert.rejects(r.start({ itemId: a.id }), /already on a printer/);
  queue.setPrinter(b.id, 'other'); await assert.rejects(r.start({ itemId: b.id, printerId: ps[0].id }), /another printer/);
  assert.equal(st(b.id), 'ready');
});

test('nothing ready gives a clear reason', async () => {
  const { r } = setup({ auto: false });
  queue.add([{ title: 'Not downloaded', sourceKey: 'x:1' }]);
  await assert.rejects(r.start({}), /Press Download all first/);
  addReady(['unsliced thing']);
  await assert.rejects(r.start({}), /not a sliced 3MF/);
});

test('direct "Send to Bambu" marks the printer busy so auto-start waits', async () => {
  const { r, ps, world } = setup();
  addReady(['A']);
  world.opts = null;
  const res = await r.direct(ps[0].id, async () => ({ uploaded: 'x.3mf' }));
  assert.equal(res.printer, 'P1');
  await r.poll(); assert.deepEqual(world.sent, [], 'auto-start does not pile on');
  world.states[ps[0].ip] = 'RUNNING'; await r.poll(); world.states[ps[0].ip] = 'FINISH'; await r.poll();
  assert.equal(printers.get(ps[0].id).needsClear, true); assert.equal(printers.get(ps[0].id).currentItemId, null);
});

test('survives a restart in the middle of a print', async () => {
  const { r, ps, world } = setup();
  const [a, b] = addReady(['A', 'B']);
  await r.poll(); world.states[ps[0].ip] = 'RUNNING'; await r.poll();
  store._reset(); // forget everything in memory: as if MeshHub restarted
  const r2 = createRunner({
    queue, printers, isPrintable: () => true, now: () => world.t, options: () => ({ autoAdvance: true, requireBedClear: true }),
    status: async (cfg) => ({ connected: true, state: world.states[cfg.ip] }),
    print: async (p, item) => { world.sent.push(`${item.title}@${p.name}`); return {}; },
  });
  assert.equal(printers.get(ps[0].id).currentItemId, a.id, 'printer job was saved');
  world.states[ps[0].ip] = 'FINISH'; await r2.poll();
  assert.equal(st(a.id), 'done'); assert.equal(st(b.id), 'ready', 'waits for Plate cleared after restart too');
  assert.equal(printers.get(ps[0].id).needsClear, true);
});

test('job lost from a removed printer is marked, not left "printing" forever', async () => {
  const { r, ps } = setup();
  const [a] = addReady(['A']); await r.poll();
  printers.remove(ps[0].id); await r.poll();
  assert.equal(st(a.id), 'failed'); assert.match(queue.get(a.id).error, /lost track/);
});

test('a FAILED left from the last print is not counted against the next one', async () => {
  const { r, ps, world } = setup({ auto: false });
  world.states[ps[0].ip] = 'FAILED';
  const [a] = addReady(['A']);
  await r.start({ plateCleared: true });
  world.states[ps[0].ip] = 'FAILED'; world.t += 5e3; await r.poll(); // the printer has not switched over yet
  assert.equal(st(a.id), 'sending');
  world.states[ps[0].ip] = 'RUNNING'; await r.poll(); assert.equal(st(a.id), 'printing');
  world.states[ps[0].ip] = 'FAILED'; await r.poll(); assert.equal(st(a.id), 'failed');
});

test('a download cut off by a restart goes back in line', () => {
  setup();
  const [a] = queue.add([{ title: 'A', sourceKey: 's:1' }]);
  queue.update(a.id, { status: 'downloading' });
  queue.recover();
  assert.equal(st(a.id), 'waiting');
});
