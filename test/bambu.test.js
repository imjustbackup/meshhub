// Tests "Send to Bambu" against a fake printer (FTPS on one port, MQTT on another), both over TLS
// with a throwaway self-signed certificate, the way a real Bambu printer answers on the LAN.
const test = require('node:test'); const assert = require('node:assert/strict');
const bambu = require('../lib/bambu');

const { fakePrinter, hasCert, CODE, SERIAL } = require('./fake-printer');
const cert = hasCert();

test('needs IP, access code and serial', async () => {
  await assert.rejects(bambu.print({ ip: '', accessCode: '', serial: '' }, { data: Buffer.from('x'), fileName: 'a.3mf' }), /Set the printer IP address, access code, serial number/);
});

test('status, upload and start a print on a fake Bambu printer', { skip: !cert && 'openssl not available' }, async () => {
  const p = await fakePrinter();
  try {
    const st = await bambu.status(p.cfg);
    assert.equal(st.connected, true); assert.equal(st.state, 'IDLE');
    const data = Buffer.alloc(300000, 3); // large enough to need several TLS records
    const r = await bambu.print(p.cfg, { data, fileName: 'My Bracket (v2).gcode.3mf', plate: 2 });
    assert.equal(r.uploaded, 'My_Bracket_v2_.3mf');
    assert.ok(p.got.files['My_Bracket_v2_.3mf'], 'file uploaded');
    assert.ok(p.got.files['My_Bracket_v2_.3mf'].equals(data), 'uploaded bytes match');
    const cmd = p.got.commands.find((c) => c.msg.print);
    assert.equal(cmd.topic, `device/${SERIAL}/request`);
    assert.equal(cmd.msg.print.command, 'project_file');
    assert.equal(cmd.msg.print.param, 'Metadata/plate_2.gcode');
    assert.equal(cmd.msg.print.url, 'file:///sdcard/My_Bracket_v2_.3mf');
    assert.equal(cmd.msg.print.use_ams, false);
  } finally { p.close(); }
});

test('busy printer is not sent a new job', { skip: !cert && 'openssl not available' }, async () => {
  const p = await fakePrinter({ state: 'RUNNING' });
  try {
    await assert.rejects(bambu.print(p.cfg, { data: Buffer.from('x'), fileName: 'a.3mf' }), /busy \(RUNNING: thing\)/);
    assert.equal(Object.keys(p.got.files).length, 0, 'nothing uploaded');
  } finally { p.close(); }
});

test('wrong access code and unreachable printer give clear errors', { skip: !cert && 'openssl not available' }, async () => {
  const p = await fakePrinter();
  try {
    await assert.rejects(bambu.status({ ...p.cfg, accessCode: 'wrong' }), /rejected the access code/);
    await assert.rejects(bambu.ftpsUpload({ host: '127.0.0.1', port: p.cfg.ftpPort, password: 'wrong', remoteName: 'a.3mf', data: Buffer.from('x') }), /rejected the access code/);
  } finally { p.close(); }
  await assert.rejects(bambu.status({ ...p.cfg, mqttPort: 1 }), /Could not reach printer/);
});
