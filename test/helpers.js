// Test helpers: build small model files in memory.
const { writeZip } = require('../lib/zip');

// Axis-aligned box as 12 triangles, outward normals (counter-clockwise from outside).
function boxTris(sx, sy, sz, ox = 0, oy = 0, oz = 0) {
  const v = [[0, 0, 0], [sx, 0, 0], [sx, sy, 0], [0, sy, 0], [0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz]].map(([x, y, z]) => [x + ox, y + oy, z + oz]);
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return { v, f };
}
function binaryStl(sx, sy, sz) {
  const { v, f } = boxTris(sx, sy, sz);
  const b = Buffer.alloc(84 + f.length * 50); b.writeUInt32LE(f.length, 80);
  f.forEach((t, i) => { const p = 84 + i * 50; t.forEach((vi, k) => v[vi].forEach((c, j) => b.writeFloatLE(c, p + 12 + k * 12 + j * 4))); });
  return b;
}
function asciiStl(sx, sy, sz) {
  const { v, f } = boxTris(sx, sy, sz);
  return Buffer.from('solid box\n' + f.map((t) => ' facet normal 0 0 0\n  outer loop\n' + t.map((i) => `   vertex ${v[i].join(' ')}`).join('\n') + '\n  endloop\n endfacet').join('\n') + '\nendsolid box\n');
}
function obj(sx, sy, sz) {
  const { v, f } = boxTris(sx, sy, sz);
  return Buffer.from(v.map((p) => 'v ' + p.join(' ')).join('\n') + '\n' + f.map((t) => 'f ' + t.map((i) => i + 1).join(' ')).join('\n'));
}
function meshXml(id, sx, sy, sz) {
  const { v, f } = boxTris(sx, sy, sz);
  return `<object id="${id}" type="model"><mesh><vertices>${v.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join('')}</vertices>` +
    `<triangles>${f.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join('')}</triangles></mesh></object>`;
}
// items: [{ size:[x,y,z], transform:"12 numbers" }]
function threeMf({ items = [{ size: [20, 20, 20] }], unit = 'millimeter', extra = [], viaComponent = false } = {}) {
  let objs = ''; let build = '';
  items.forEach((it, i) => {
    const id = i + 1;
    if (viaComponent) {
      objs += meshXml(100 + id, ...it.size) + `<object id="${id}" type="model"><components><component objectid="${100 + id}" transform="2 0 0 0 1 0 0 0 1 0 0 0"/></components></object>`;
    } else objs += meshXml(id, ...it.size);
    build += `<item objectid="${id}"${it.transform ? ` transform="${it.transform}"` : ''}/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?><model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objs}</resources><build>${build}</build></model>`;
  return writeZip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: '3D/3dmodel.model', data: model }, ...extra]);
}

module.exports = { binaryStl, asciiStl, obj, threeMf };
