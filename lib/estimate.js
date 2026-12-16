// Print time and filament estimate from a model's volume and surface area.
// This is a rough rule of thumb, not a slicer: real numbers depend on supports, infill pattern,
// speeds, cooling and the printer. When a file was already sliced (G-code, or a Bambu "sliced"
// 3MF), the slicer's own numbers are used instead and marked exact.

const MATERIALS = { PLA: 1.24, PETG: 1.27, ABS: 1.04, ASA: 1.07, TPU: 1.21, 'PLA-CF': 1.3 };

// Average volumetric throughput over a whole print (mm³/s), travel and slow layers included.
// "fast" ~ Bambu Lab class core-XY printers at default speeds; "standard" ~ bed-slinger at 60 mm/s.
const SPEED = { fast: 9, standard: 4 };

function estimate(geo, opts = {}) {
  if (!geo || !(geo.volumeCm3 > 0)) return null;
  const infill = clamp(opts.infill ?? 0.15, 0, 1);
  const walls = opts.walls ?? 2;
  const lineWidth = opts.lineWidth ?? 0.42;
  const layerH = opts.layerHeight ?? 0.2;
  const density = MATERIALS[opts.material] || opts.density || MATERIALS.PLA;
  const flow = SPEED[opts.speed] || SPEED.fast;

  const vol = geo.volumeCm3 * 1000; // mm³
  const area = (geo.areaCm2 || 0) * 100; // mm²
  const shell = Math.min(vol, area * walls * lineWidth); // walls + top/bottom skins
  const plastic = shell + (vol - shell) * infill; // mm³
  const grams = plastic / 1000 * density;
  const meters = plastic / (Math.PI * 0.875 ** 2) / 1000; // 1.75 mm filament
  const layers = (geo.dims?.z || 0) / layerH;
  const timeSec = plastic / flow + layers * 1.5 + 6 * 60; // + per-layer moves + heat-up/levelling
  const r = (n) => Math.round(n);
  return {
    exact: false, grams: round1(grams), meters: round1(meters), timeSec: r(timeSec),
    range: { grams: [round1(grams * 0.7), round1(grams * 1.35)], timeSec: [r(timeSec * 0.65), r(timeSec * 1.5)] },
    assumptions: { infill, walls, material: opts.material || 'PLA', speed: opts.speed || 'fast', supports: 'not included' },
  };
}

// Use the slicer's numbers when the file has them.
function fromAnalysis(a, opts) {
  const plates = (a && a.plates) || [];
  const exact = plates.filter((p) => p.timeSec != null || p.grams != null);
  if (exact.length) {
    return {
      exact: true,
      timeSec: sum(exact.map((p) => p.timeSec)), grams: round1(sum(exact.map((p) => p.grams))),
      plates: exact.map((p) => ({ index: p.index, timeSec: p.timeSec, grams: p.grams })),
    };
  }
  if (a && a.contents) { // ZIP of several files: add them up
    const parts = a.contents.map((c) => fromAnalysis(c, opts)).filter(Boolean);
    if (!parts.length) return null;
    return { exact: parts.every((p) => p.exact), timeSec: sum(parts.map((p) => p.timeSec)), grams: round1(sum(parts.map((p) => p.grams))), files: parts.length };
  }
  return estimate(a, opts);
}

const sum = (l) => l.reduce((s, v) => s + (v || 0), 0);
const round1 = (n) => Math.round(n * 10) / 10;
const clamp = (n, a, b) => Math.min(b, Math.max(a, Number(n) || 0));

module.exports = { estimate, fromAnalysis, MATERIALS };
