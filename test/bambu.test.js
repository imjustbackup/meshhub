// Tests "Send to Bambu" against a fake printer (FTPS on one port, MQTT on another), both over TLS
// with a throwaway self-signed certificate, the way a real Bambu printer answers on the LAN.
const test = require('node:test'); const assert = require('node:assert/strict');
const tls = require('tls'); const os = require('os'); const fs = require('fs'); const path = require('path');
const { execFileSync } = require('child_process');
const bambu = require('../lib/bambu');

let cert, key;
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshhub-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=printer'], { stdio: 'ignore' });
  cert = fs.readFileSync(path.join(dir, 'c.pem')); key = fs.readFileSync(path.join(dir, 'k.pem'));
} catch { /* no openssl: tests skip */ }

const CODE = '12345678', SERIAL = '01P00A000000001';

function fakePrinter({ state = 'IDLE' } = {}) {
  const got = { files: {}, commands: [], logins: [] };
  // ---- FTPS (implicit TLS) ----
  const ftp = tls.createServer({ cert, key }, (s) => {
    let user = null, authed = false, pending = null, dataServer = null, dataSock = null, dataBuf = [];
    s.write('220 Bambu FTPS ready\r\n');
    let buf = '';
    s.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        const [cmd, ...rest] = line.split(' '); const arg = rest.join(' ');
        if (cmd === 'USER') { user = arg; s.write('331 need password\r\n'); }
        else if (cmd === 'PASS') { got.logins.push(arg); if (user === 'bblp' && arg === CODE) { authed = true; s.write('230 ok\r\n'); } else s.write('530 Login incorrect\r\n'); }
        else if (!authed) s.write('530 Not logged in\r\n');
        else if (cmd === 'PBSZ' || cmd === 'PROT' || cmd === 'TYPE') s.write('200 ok\r\n');
        else if (cmd === 'PASV') {
          dataServer = tls.createServer({ cert, key }, (ds) => { dataSock = ds; ds.on('data', (c) => dataBuf.push(c)); ds.on('end', () => { if (pending) { got.files[pending] = Buffer.concat(dataBuf); s.write('226 Transfer complete\r\n'); } }); });
          dataServer.listen(0, '127.0.0.1', () => { const p = dataServer.address().port; s.write(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})\r\n`); });
        } else if (cmd === 'STOR') { pending = arg; s.write('150 Opening data connection\r\n'); }
        else if (cmd === 'QUIT') { s.end('221 bye\r\n'); dataServer && dataServer.close(); }
        else s.write('502 not implemented\r\n');
      }
    });
    s.on('error', () => {}); s.on('close', () => { dataServer && dataServer.close(); dataSock && dataSock.destroy(); });
  });
  // ---- MQTT ----
  const mqtt = tls.createServer({ cert, key }, (s) => {
    let buf = Buffer.alloc(0);
    s.on('error', () => {});
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        let mult = 1, len = 0, i = 1, b; do { if (i >= buf.length) return; b = buf[i++]; len += (b & 127) * mult; mult *= 128; } while (b & 128);
        if (buf.length < i + len) return;
        const type = buf[0] >> 4; const body = buf.subarray(i, i + len); buf = buf.subarray(i + len);
        if (type === 1) { // CONNECT: skip protocol name, level, flags, keepalive, client id, read user + pass
          let p = 2 + body.readUInt16BE(0) + 4; const str = () => { const l = body.readUInt16BE(p); const v = body.toString('utf8', p + 2, p + 2 + l); p += 2 + l; return v; };
          str(); const u = str(), pw = str();
          s.write(Buffer.from([0x20, 2, 0, u === 'bblp' && pw === CODE ? 0 : 5]));
        } else if (type === 8) { s.write(Buffer.from([0x90, 3, body[0], body[1], 0])); }
        else if (type === 3) {
          const tl = body.readUInt16BE(0); const topic = body.toString('utf8', 2, 2 + tl); const msg = JSON.parse(body.toString('utf8', 2 + tl));
          got.commands.push({ topic, msg });
          if (msg.pushing) {
            const rt = Buffer.from(`device/${SERIAL}/report`); const pl = Buffer.from(JSON.stringify({ print: { gcode_state: state, mc_percent: 40, subtask_name: 'thing' } }));
            const hdr = Buffer.alloc(2); hdr.writeUInt16BE(rt.length);
            const pb = Buffer.concat([hdr, rt, pl]); const rl = []; let n = pb.length; do { let x = n % 128; n = Math.floor(n / 128); if (n) x |= 128; rl.push(x); } while (n);
            s.write(Buffer.concat([Buffer.from([0x30, ...rl]), pb]));
          }
        } else if (type === 14) s.end();
      }
    });
  });
  return new Promise((resolve) => ftp.listen(0, '127.0.0.1', () => mqtt.listen(0, '127.0.0.1', () => resolve({
    got, cfg: { ip: '127.0.0.1', ftpPort: ftp.address().port, mqttPort: mqtt.address().port, serial: SERIAL, accessCode: CODE, useAms: false },
    close: () => { ftp.close(); mqtt.close(); },
  }))));
}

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
