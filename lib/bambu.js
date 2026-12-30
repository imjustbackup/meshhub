// Send a sliced 3MF to a Bambu Lab printer on your home network, with no cloud account:
//   1. upload the file over FTPS (port 990, user "bblp", password = the printer's access code)
//   2. tell the printer to start it over MQTT (port 8883, topic device/<serial>/request)
// The printer must be on the same network, and the access code and serial come from the printer's
// screen (Settings > Network / WLAN for IP + access code, Settings > Device for the serial).
// Newer firmware may need "LAN Only" and "Developer Mode" turned on for prints started this way.
// The printer uses a self-signed certificate, so certificate checks are off for these LAN connections.
const tls = require('tls');

function needConfig(cfg) {
  const miss = [];
  if (!cfg.ip) miss.push('printer IP address');
  if (!cfg.accessCode) miss.push('access code');
  if (!cfg.serial) miss.push('serial number');
  if (miss.length) throw new Error('Set the ' + miss.join(', ') + ' in Settings first');
}

// ---------------- FTPS (implicit TLS) ----------------
function ftpsUpload({ host, port = 990, user = 'bblp', password, remoteName, data, timeoutMs = 60000 }) {
  return new Promise((resolve, reject) => {
    let buf = ''; const waiters = []; const replies = []; let done = false;
    // Big files take a while on a printer: allow extra time, down to about 100 KB/s.
    const timer = setTimeout(() => fail(new Error('Printer did not answer (FTPS timeout)')), timeoutMs + Math.ceil(data.length / 100));
    const ctrl = tls.connect({ host, port, rejectUnauthorized: false, servername: undefined }, () => {});
    ctrl.setEncoding('utf8');
    function fail(e) { if (done) return; done = true; clearTimeout(timer); ctrl.destroy(); reject(e); }
    function ok(v) { if (done) return; done = true; clearTimeout(timer); ctrl.end(); resolve(v); }
    ctrl.on('error', (e) => fail(new Error(`Could not reach printer at ${host}:${port} (${e.code || e.message})`)));
    ctrl.on('data', (d) => {
      buf += d;
      let m;
      // A reply ends with a line "ddd <text>" (multi-line replies start with "ddd-").
      while ((m = buf.match(/^([\s\S]*?)(?:^|\n)(\d{3}) ([^\r\n]*)\r?\n/))) {
        buf = buf.slice(m[0].length);
        const r = { code: +m[2], text: m[3] };
        const w = waiters.shift(); if (w) w(r); else replies.push(r);
      }
    });
    const reply = () => (replies.length ? Promise.resolve(replies.shift()) : new Promise((r) => waiters.push(r)));
    const cmd = async (line, expect) => {
      ctrl.write(line + '\r\n');
      const r = await reply();
      if (expect && !expect.includes(r.code)) throw new Error(`Printer refused "${line.split(' ')[0]}": ${r.code} ${r.text}`);
      return r;
    };
    (async () => {
      const hello = await reply(); if (hello.code !== 220) throw new Error('Unexpected FTPS greeting: ' + hello.text);
      await cmd('USER ' + user, [331, 230]);
      const p = await cmd('PASS ' + password, [230, 530]);
      if (p.code === 530) throw new Error('Printer rejected the access code');
      await cmd('PBSZ 0', [200]);
      await cmd('PROT P', [200]);
      await cmd('TYPE I', [200]);
      const pasv = await cmd('PASV', [227]);
      const nums = pasv.text.match(/(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/);
      if (!nums) throw new Error('Bad PASV reply');
      const dataPort = +nums[5] * 256 + +nums[6];
      // Data channel must reuse the control channel's TLS session (the printer checks this).
      // The printer (vsftpd) only starts TLS on the data channel after it has seen STOR, so send
      // STOR first and wait for the handshake afterwards. Waiting before STOR would hang both sides.
      const dsock = tls.connect({ host, port: dataPort, rejectUnauthorized: false, session: ctrl.getSession() });
      const secured = new Promise((r, j) => { dsock.once('secureConnect', r); dsock.once('error', j); });
      // A dead data channel must not leave us waiting for a reply that never comes. The short delay
      // lets a refusal from the printer, which also closes the channel, be reported as such.
      secured.catch((e) => setTimeout(() => fail(new Error(`Could not open the data connection (${e.code || e.message})`)), 2000).unref());
      ctrl.write('STOR ' + remoteName + '\r\n');
      const st = await reply();
      if (![125, 150].includes(st.code)) { dsock.destroy(); throw new Error(`Printer refused upload: ${st.code} ${st.text}`); }
      await secured;
      await new Promise((r, j) => { dsock.once('error', j); dsock.end(data, r); });
      const fin = await reply();
      if (fin.code !== 226) throw new Error(`Upload did not finish: ${fin.code} ${fin.text}`);
      ctrl.write('QUIT\r\n');
      ok({ bytes: data.length, name: remoteName });
    })().catch(fail);
  });
}

// ---------------- MQTT 3.1.1 (just what we need) ----------------
const enc = (s) => { const b = Buffer.from(s, 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length); return Buffer.concat([l, b]); };
function remLen(n) { const out = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; out.push(d); } while (n > 0); return Buffer.from(out); }
const packet = (type, flags, body) => Buffer.concat([Buffer.from([(type << 4) | flags]), remLen(body.length), body]);

function mqttSession({ host, port = 8883, user = 'bblp', password, clientId = 'meshhub-' + Math.random().toString(36).slice(2, 8), timeoutMs = 15000 }) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, rejectUnauthorized: false });
    let buf = Buffer.alloc(0); let connected = false; const listeners = []; let pid = 1;
    const timer = setTimeout(() => { if (!connected) { sock.destroy(); reject(new Error('Printer did not answer (MQTT timeout)')); } }, timeoutMs);
    sock.on('error', (e) => { if (!connected) { clearTimeout(timer); reject(new Error(`Could not reach printer at ${host}:${port} (${e.code || e.message})`)); } });
    sock.on('secureConnect', () => {
      const body = Buffer.concat([enc('MQTT'), Buffer.from([4, 0b11000010]), Buffer.from([0, 60]), enc(clientId), enc(user), enc(password)]);
      sock.write(packet(1, 0, body));
    });
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        let mult = 1, len = 0, i = 1, byte;
        do { if (i >= buf.length) return; byte = buf[i++]; len += (byte & 127) * mult; mult *= 128; } while (byte & 128);
        if (buf.length < i + len) return;
        const d0 = buf[0]; const type = d0 >> 4; const body = buf.subarray(i, i + len); buf = buf.subarray(i + len);
        if (type === 2) { // CONNACK
          clearTimeout(timer);
          if (body[1] !== 0) { sock.destroy(); return reject(new Error(body[1] === 4 || body[1] === 5 ? 'Printer rejected the access code' : 'Printer refused the connection (code ' + body[1] + ')')); }
          connected = true; resolve(api);
        } else if (type === 3) { // PUBLISH
          const tl = body.readUInt16BE(0); const topic = body.toString('utf8', 2, 2 + tl);
          const qos = (d0 >> 1) & 3; // we subscribe at QoS 0, but skip a packet id if one is sent
          const payload = body.subarray(2 + tl + (qos ? 2 : 0)).toString('utf8');
          for (const l of listeners) l(topic, payload);
        }
      }
    });
    const api = {
      publish(topic, obj) { sock.write(packet(3, 0, Buffer.concat([enc(topic), Buffer.from(JSON.stringify(obj))]))); },
      subscribe(topic) { const id = pid++; sock.write(packet(8, 2, Buffer.concat([Buffer.from([id >> 8, id & 255]), enc(topic), Buffer.from([0])]))); },
      onMessage(fn) { listeners.push(fn); },
      close() { try { sock.write(Buffer.from([0xe0, 0])); } catch { /* closing */ } sock.end(); },
    };
  });
}

// Reads the printer's current state (pushall asks it to send a full report).
async function status(cfg, waitMs = 8000) {
  needConfig(cfg);
  const m = await mqttSession({ host: cfg.ip, password: cfg.accessCode, port: cfg.mqttPort });
  try {
    const report = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), waitMs);
      m.onMessage((topic, payload) => {
        try { const j = JSON.parse(payload); if (j.print && j.print.gcode_state) { clearTimeout(t); resolve(j.print); } } catch { /* ignore */ }
      });
      m.subscribe(`device/${cfg.serial}/report`);
      m.publish(`device/${cfg.serial}/request`, { pushing: { sequence_id: '0', command: 'pushall' } });
    });
    if (!report) return { connected: true, state: 'UNKNOWN', note: 'Connected, but the printer sent no status. Check the serial number.' };
    return {
      connected: true, state: report.gcode_state, percent: report.mc_percent ?? null,
      remainingMin: report.mc_remaining_time ?? null, job: report.subtask_name || null,
    };
  } finally { m.close(); }
}

const BUSY = new Set(['RUNNING', 'PREPARE', 'SLICING', 'PAUSE']);

// Upload + start. plate = which plate in the 3MF (1 = first).
async function print(cfg, { data, fileName, plate = 1, checkIdle = true }) {
  needConfig(cfg);
  if (checkIdle) {
    const st = await status(cfg);
    if (BUSY.has(st.state)) throw new Error(`Printer is busy (${st.state}${st.job ? ': ' + st.job : ''}). Wait until it finishes.`);
  }
  const remoteName = fileName.replace(/[^\w.\-]+/g, '_').replace(/(\.gcode)?\.3mf$/i, '') + '.3mf';
  await ftpsUpload({ host: cfg.ip, port: cfg.ftpPort, password: cfg.accessCode, remoteName, data });
  const m = await mqttSession({ host: cfg.ip, password: cfg.accessCode, port: cfg.mqttPort });
  try {
    m.publish(`device/${cfg.serial}/request`, {
      print: {
        sequence_id: '0', command: 'project_file', param: `Metadata/plate_${plate}.gcode`,
        project_id: '0', profile_id: '0', task_id: '0', subtask_id: '0', subtask_name: remoteName.replace(/\.3mf$/, ''),
        url: `file:///sdcard/${remoteName}`, md5: '', timelapse: !!cfg.timelapse, bed_type: 'auto',
        bed_levelling: cfg.bedLeveling !== false, flow_cali: true, vibration_cali: true, layer_inspect: false,
        use_ams: !!cfg.useAms, ams_mapping: cfg.useAms ? [0] : [],
      },
    });
    await new Promise((r) => setTimeout(r, 500));
  } finally { m.close(); }
  return { uploaded: remoteName, plate };
}

module.exports = { ftpsUpload, mqttSession, status, print, needConfig };
