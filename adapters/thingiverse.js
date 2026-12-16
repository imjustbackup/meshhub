// Thingiverse. OFFICIAL REST API. Needs a free app token: register an app at
// https://www.thingiverse.com/developers and set THINGIVERSE_TOKEN.
const { fetchJson, item } = require('./_util');
const auth = () => ({ authorization: `Bearer ${process.env.THINGIVERSE_TOKEN}` });
module.exports = {
  id: 'thingiverse', order: 3, name: 'Thingiverse', color: '#248bfb', homepage: 'https://www.thingiverse.com',
  access: 'official', requires: ['THINGIVERSE_TOKEN'],
  searchUrl: (q) => `https://www.thingiverse.com/search?q=${encodeURIComponent(q)}&type=things`,
  async search(q, { page = 1, limit = 24 }) {
    const u = `https://api.thingiverse.com/search/${encodeURIComponent(q)}?type=things&per_page=${limit}&page=${page}&sort=relevant`;
    const d = await fetchJson(u, { headers: { authorization: `Bearer ${process.env.THINGIVERSE_TOKEN}` } });
    const hits = Array.isArray(d) ? d : d.hits || [];
    return {
      total: d.total ?? hits.length,
      items: hits.map((m) => item({
        id: m.id, title: m.name, url: m.public_url || `https://www.thingiverse.com/thing:${m.id}`,
        image: m.preview_image || m.thumbnail, author: m.creator?.name,
        likes: m.like_count, downloads: m.download_count, price: 0, created: m.created_at,
        prints: m.make_count,
      })),
    };
  },
  // Official API: license and make count for the compare view.
  async details(id) {
    const m = await fetchJson(`https://api.thingiverse.com/things/${encodeURIComponent(id)}`, { headers: auth() });
    return { license: m.license || null, prints: m.make_count ?? null, likes: m.like_count ?? null, downloads: m.download_count ?? null };
  },
  // Official API: the thing's files. Model files first, 3MF before STL.
  async files(id) {
    const l = await fetchJson(`https://api.thingiverse.com/things/${encodeURIComponent(id)}/files`, { headers: auth() });
    const rank = (n) => (/\.3mf$/i.test(n) ? 0 : /\.stl$/i.test(n) ? 1 : /\.obj$/i.test(n) ? 2 : 9);
    return (Array.isArray(l) ? l : []).filter((f) => rank(f.name) < 9).sort((a, b) => rank(a.name) - rank(b.name))
      .map((f) => ({ name: f.name, size: f.size, url: f.direct_url || f.download_url, headers: f.direct_url ? {} : auth() }));
  },
};
