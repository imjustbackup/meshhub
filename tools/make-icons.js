// Draws the app icons (orange cube on dark tile) as PNG with no dependencies.
// Run: node tools/make-icons.js  -> public/icons/icon-192.png, icon-512.png, maskable-512.png
const fs = require('fs'); const zlib = require('zlib'); const path = require('path');
const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
function png(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const inPoly = (x, y, p) => { let c = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c; return c; };
function draw(S, maskable) {
  const px = Buffer.alloc(S * S * 4); const s = maskable ? 0.62 : 0.78; const cx = S / 2, cy = S / 2 + S * 0.02; const r = S * s / 2;
  const h = r * 0.5, w = r * 0.866;
  const top = [[cx, cy - r], [cx + w, cy - h], [cx, cy], [cx - w, cy - h]];
  const left = [[cx - w, cy - h], [cx, cy], [cx, cy + r], [cx - w, cy + h]];
  const right = [[cx, cy], [cx + w, cy - h], [cx + w, cy + h], [cx, cy + r]];
  const rad = maskable ? 0 : S * 0.2;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4; let col = null;
    const dx = Math.max(rad - x, x - (S - 1 - rad), 0), dy = Math.max(rad - y, y - (S - 1 - rad), 0);
    if (rad && dx * dx + dy * dy > rad * rad) { px[i + 3] = 0; continue; }
    col = [15, 23, 42];
    const X = x + 0.5, Y = y + 0.5;
    if (inPoly(X, Y, top)) col = [251, 146, 60]; else if (inPoly(X, Y, left)) col = [234, 88, 12]; else if (inPoly(X, Y, right)) col = [194, 65, 12];
    px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = 255;
  }
  return png(S, S, px);
}
const out = path.join(__dirname, '..', 'public', 'icons'); fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon-192.png'), draw(192));
fs.writeFileSync(path.join(out, 'icon-512.png'), draw(512));
fs.writeFileSync(path.join(out, 'maskable-512.png'), draw(512, true));
console.log('icons written to', out);
