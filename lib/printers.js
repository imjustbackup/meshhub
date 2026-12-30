// Your Bambu Lab printers, kept in DATA_DIR/printers.json. Each printer has its LAN details
// (IP, serial, access code) plus what the print queue last saw on it: its state, the queue item it
// is printing, and whether the plate still needs clearing before the next job.
// The access code is never sent back to the browser: the browser only sees whether it is set.
// A printer set up in an older MeshHub (Settings > Bambu) is copied in here the first time.
const store = require('./store');
const settings = require('./settings');

const RUNTIME = ['state', 'percent', 'remainingMin', 'job', 'lastSeen', 'lastError', 'currentItemId', 'dispatchedAt', 'dispatchJob', 'sawBusy', 'failedBefore', 'needsClear', 'outsideJob'];

function list() {
  let l = store.load('printers', null);
  if (l === null) {
    const b = settings.get().bambu;
    if (!(b.ip && b.serial)) return []; // nothing to copy yet; stays unsaved so a later .env printer is picked up
    l = [clean({ id: store.id(), name: 'Printer 1', ip: b.ip, serial: b.serial, accessCode: b.accessCode, useAms: b.useAms, bedLeveling: b.bedLeveling, timelapse: b.timelapse })];
    store.save('printers', l);
  }
  return l;
}
const save = (l) => store.save('printers', l);
const get = (id) => list().find((p) => p.id === id) || null;

function clean(p) {
  return {
    id: p.id, name: String(p.name || 'Printer').trim().slice(0, 60) || 'Printer',
    ip: String(p.ip || '').trim(), serial: String(p.serial || '').trim(), accessCode: String(p.accessCode || '').trim(),
    ftpPort: p.ftpPort ? Number(p.ftpPort) : undefined, mqttPort: p.mqttPort ? Number(p.mqttPort) : undefined,
    useAms: !!p.useAms, bedLeveling: p.bedLeveling !== false, timelapse: !!p.timelapse, enabled: p.enabled !== false,
    state: p.state || null, needsClear: !!p.needsClear, currentItemId: p.currentItemId || null,
  };
}

function check(p) {
  if (!p.ip) throw new Error('Printer IP address is required');
  if (!/^[\w.\-:]+$/.test(p.ip)) throw new Error('Printer IP address looks wrong');
  if (!p.serial) throw new Error('Printer serial number is required');
}

function add(input) {
  const l = list();
  const p = clean({ ...input, id: store.id() });
  check(p);
  if (!p.accessCode) throw new Error('Printer access code is required');
  l.push(p); save(l); return p;
}

// An empty access code means "keep the saved one".
function update(id, patch) {
  const l = list(); const p = l.find((x) => x.id === id); if (!p) return null;
  const allowed = ['name', 'ip', 'serial', 'accessCode', 'useAms', 'bedLeveling', 'timelapse', 'enabled', 'ftpPort', 'mqttPort'];
  const next = { ...p };
  for (const k of allowed) if (patch && patch[k] !== undefined && !(k === 'accessCode' && !patch[k])) next[k] = patch[k];
  const c = { ...p, ...clean({ ...next, id }) };
  for (const k of RUNTIME) if (p[k] !== undefined) c[k] = p[k];
  check(c);
  Object.assign(p, c); save(l); return p;
}

// Runtime fields the queue keeps up to date (survive restarts).
function setRuntime(id, patch) {
  const l = list(); const p = l.find((x) => x.id === id); if (!p) return null;
  for (const [k, v] of Object.entries(patch)) if (RUNTIME.includes(k)) p[k] = v;
  save(l); return p;
}

function remove(id) { save(list().filter((p) => p.id !== id)); }

function publicView(p) {
  if (!p) return p;
  const { accessCode, ...rest } = p;
  return { ...rest, accessCodeSet: !!accessCode };
}

// The details lib/bambu.js needs to talk to the printer.
const cfg = (p) => ({ ip: p.ip, serial: p.serial, accessCode: p.accessCode, ftpPort: p.ftpPort, mqttPort: p.mqttPort, useAms: p.useAms, bedLeveling: p.bedLeveling, timelapse: p.timelapse });

module.exports = { list, get, add, update, remove, setRuntime, publicView, cfg };
