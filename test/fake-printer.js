// A fake Bambu Lab printer for tests: FTPS on one port, MQTT on another, both over TLS with a
// throwaway self-signed certificate, the way a real printer answers on the LAN.
// p.got.state can be changed to make the printer report another state (IDLE, RUNNING, FINISH...).
const tls = require('tls'); const net = require('net'); const os = require('os'); const fs = require('fs'); const path = require('path');
const { execFileSync } = require('child_process');

let cert, key;
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshhub-cert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=printer'], { stdio: 'ignore' });
  cert = fs.readFileSync(path.join(dir, 'c.pem')); key = fs.readFileSync(path.join(dir, 'k.pem'));
} catch { /* no openssl: tests skip */ }

const CODE = '12345678', SERIAL = '01P00A000000001';

function fakePrinter({ state = 'IDLE' } = {}) {
  const got = { files: {}, commands: [], logins: [], state };
  // ---- FTPS (implicit TLS) ----
  const ftp = tls.createServer({ cert, key }, (s) => {
    let user = null, authed = false, pending = null, dataServer = null, dataSock = null, dataBuf = [], raw = null, storing = false;
    // Like the printer (vsftpd): TLS on the data connection starts only once STOR has been answered.
    const openData = () => {
      if (!raw || !storing || dataSock) return;
      dataSock = new tls.TLSSocket(raw, { isServer: true, cert, key });
      dataSock.on('error', () => {});
      dataSock.on('data', (c) => dataBuf.push(c));
      dataSock.on('end', () => { got.files[pending] = Buffer.concat(dataBuf); s.write('226 Transfer complete\r\n'); });
    };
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
          dataServer = net.createServer({ pauseOnConnect: true }, (c) => { raw = c; c.on('error', () => {}); openData(); });
          dataServer.listen(0, '127.0.0.1', () => { const p = dataServer.address().port; s.write(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})\r\n`); });
        } else if (cmd === 'STOR') { pending = arg; storing = true; s.write('150 Opening data connection\r\n'); openData(); }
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
            const rt = Buffer.from(`device/${SERIAL}/report`); const pl = Buffer.from(JSON.stringify({ print: { gcode_state: got.state, mc_percent: 40, subtask_name: 'thing' } }));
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


module.exports = { fakePrinter, hasCert: () => !!cert, CODE, SERIAL };
