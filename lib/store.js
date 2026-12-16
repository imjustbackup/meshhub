// Small JSON-file store in DATA_DIR (default ./data). On the NAS this folder is mounted from
// /volume1/docker/meshhub/data, so settings, saved searches, the queue and the library survive restarts.
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
const cache = new Map();

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); return d; }

function load(name, fallback) {
  if (cache.has(name)) return cache.get(name);
  const file = path.join(DATA_DIR, name + '.json');
  let v = fallback;
  try { v = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code !== 'ENOENT') console.error(`Could not read ${file}: ${e.message}. Starting with defaults.`);
  }
  cache.set(name, v);
  return v;
}

function save(name, value) {
  cache.set(name, value);
  ensureDir(DATA_DIR);
  const file = path.join(DATA_DIR, name + '.json');
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, file); // atomic replace
  return value;
}

function checkWritable() {
  try {
    ensureDir(DATA_DIR);
    const t = path.join(DATA_DIR, '.write-test'); fs.writeFileSync(t, 'ok'); fs.unlinkSync(t);
    return null;
  } catch (e) { return `Data folder ${DATA_DIR} is not writable (${e.code || e.message})`; }
}

const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

module.exports = { DATA_DIR, load, save, ensureDir, checkWritable, id, _reset: () => cache.clear() };
