// MakerOnline (Anycubic). No public API; uses the site's own search endpoint.
const { fetchJson, item } = require('./_util');
module.exports = {
  id: 'makeronline', order: 6, name: 'MakerOnline', color: '#e11d48', homepage: 'https://www.makeronline.com',
  access: 'unofficial', requires: [],
  searchUrl: (q) => `https://www.makeronline.com/en/search?keyword=${encodeURIComponent(q)}`,
  async search(q, { page = 1, limit = 24 }) {
    const d = await fetchJson('https://www.makeronline.com/api/search/model/v2.8', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keyword: q, page, page_size: limit, print_type: 0 }),
    });
    if (d.code !== 0) throw new Error(d.message || 'MakerOnline error');
    return {
      total: d.data.page?.total,
      items: (d.data.data || []).filter((m) => !m.is_adult_nsfw).map((m) => item({
        id: m.mold_id, title: m.title, url: m.target_url, image: m.mold_image,
        author: m.user_display_name || m.user_name, likes: m.like_num, downloads: m.download_num,
        price: 0, created: m.created_time,
      })),
    };
  },
};
