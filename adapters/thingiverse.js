// Thingiverse. OFFICIAL REST API. Needs a free app token: register an app at
// https://www.thingiverse.com/developers and set THINGIVERSE_TOKEN.
const { fetchJson, item } = require('./_util');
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
      })),
    };
  },
};
