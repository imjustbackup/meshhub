// MakerWorld (Bambu Lab). No official public API; uses the site's own search endpoint.
const { fetchJson, item } = require('./_util');
module.exports = {
  id: 'makerworld', order: 2, name: 'MakerWorld', color: '#00ae42', homepage: 'https://makerworld.com',
  access: 'unofficial', requires: [],
  searchUrl: (q) => `https://makerworld.com/en/search/models?keyword=${encodeURIComponent(q)}`,
  async search(q, { page = 1, limit = 24 }) {
    const u = `https://makerworld.com/api/v1/search-service/select/design2?keyword=${encodeURIComponent(q)}&limit=${limit}&offset=${(page - 1) * limit}`;
    const d = await fetchJson(u);
    return {
      total: d.total,
      items: (d.hits || []).filter((m) => !m.nsfw).map((m) => item({
        id: m.id, title: m.title, url: `https://makerworld.com/en/models/${m.id}${m.slug ? '-' + m.slug : ''}`,
        image: m.cover, author: m.designCreator?.name, likes: m.likeCount, downloads: m.downloadCount,
        price: 0, created: m.createTime, fileTypes: ['3MF'],
        prints: m.printCount ?? m.printsCount ?? null, license: typeof m.license === 'string' ? m.license : null,
      })),
    };
  },
};
