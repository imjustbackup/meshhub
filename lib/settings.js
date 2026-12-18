// User settings, kept in DATA_DIR/settings.json. Secrets (printer access code, API key) are never
// sent back to the browser: the browser only sees whether each one is set.
const store = require('./store');

const DEFAULTS = {
  printer: { preset: 'bambu-p1', bed: { x: 256, y: 256, z: 256 } },
  filters: { hideTooBig: false, hideUnknownSize: false, mergeDuplicates: true },
  estimate: { material: 'PLA', infill: 0.15, walls: 2, speed: 'fast' },
  bambu: { ip: '', serial: '', accessCode: '', useAms: false, bedLeveling: true, timelapse: false },
  photo: { apiKey: '', model: 'claude-opus-5-5' },
  alerts: { everyHours: 6, ntfyUrl: '' },
  // Print queue: autoAdvance = start the next job by itself when a printer is free;
  // requireBedClear = wait for "Plate cleared" after every print (a Bambu can't clear its own plate).
  queue: { autoAdvance: false, requireBedClear: true, pollSeconds: 60 },
};
const SECRETS = [['bambu', 'accessCode'], ['photo', 'apiKey']];

function merge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

function get() {
  const s = merge(DEFAULTS, store.load('settings', {}));
  // Environment variables (from .env / docker) fill anything left empty in the app.
  if (!s.bambu.ip && process.env.BAMBU_IP) s.bambu.ip = process.env.BAMBU_IP;
  if (!s.bambu.serial && process.env.BAMBU_SERIAL) s.bambu.serial = process.env.BAMBU_SERIAL;
  if (!s.bambu.accessCode && process.env.BAMBU_ACCESS_CODE) s.bambu.accessCode = process.env.BAMBU_ACCESS_CODE;
  if (!s.photo.apiKey && process.env.ANTHROPIC_API_KEY) s.photo.apiKey = process.env.ANTHROPIC_API_KEY;
  if (!s.alerts.ntfyUrl && process.env.NTFY_URL) s.alerts.ntfyUrl = process.env.NTFY_URL;
  return s;
}

function publicView() {
  const s = JSON.parse(JSON.stringify(get()));
  for (const [a, b] of SECRETS) { s[a][b + 'Set'] = !!s[a][b]; delete s[a][b]; }
  return s;
}

function update(patch) {
  const cur = store.load('settings', {});
  const clean = JSON.parse(JSON.stringify(patch || {}));
  // An empty secret field from the form means "leave as is"; send null to clear it.
  for (const [a, b] of SECRETS) {
    if (clean[a] && (clean[a][b] === '' || clean[a][b] === undefined)) delete clean[a][b];
    if (clean[a] && clean[a][b] === null) clean[a][b] = '';
  }
  const next = merge(cur, clean);
  const bed = next.printer && next.printer.bed;
  if (bed) for (const k of ['x', 'y', 'z']) {
    const v = Number(bed[k]);
    if (!(v > 0 && v < 2000)) throw new Error(`Bed ${k.toUpperCase()} must be between 1 and 2000 mm`);
    bed[k] = v;
  }
  if (next.alerts && next.alerts.everyHours != null) {
    const h = Number(next.alerts.everyHours);
    if (!(h >= 0.25 && h <= 168)) throw new Error('Check saved searches every 0.25 to 168 hours');
    next.alerts.everyHours = h;
  }
  if (next.alerts && next.alerts.ntfyUrl && !/^https?:\/\//i.test(next.alerts.ntfyUrl)) throw new Error('Phone alert URL must start with http:// or https://');
  if (next.queue) {
    if (next.queue.pollSeconds != null) {
      const sec = Number(next.queue.pollSeconds);
      if (!(sec >= 15 && sec <= 3600)) throw new Error('Check printers every 15 to 3600 seconds');
      next.queue.pollSeconds = sec;
    }
    for (const k of ['autoAdvance', 'requireBedClear']) if (next.queue[k] != null) next.queue[k] = next.queue[k] === true || next.queue[k] === 'true';
  }
  if (next.estimate && next.estimate.infill != null) {
    const i = Number(next.estimate.infill); if (!(i >= 0 && i <= 1)) throw new Error('Infill must be 0 to 100%');
    next.estimate.infill = i;
  }
  store.save('settings', next);
  return publicView();
}

module.exports = { get, publicView, update, DEFAULTS };
