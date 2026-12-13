// Thangs. No documented public API; uses the site's own search endpoint.
const { fetchJson, item } = require('./_util');
module.exports = {
  id: 'thangs', order: 4, name: 'Thangs', color: '#3b82f6', homepage: 'https://thangs.com',
  access: 'unofficial', requires: [],
  searchUrl: (q) => `https://thangs.com/search/${encodeURIComponent(q)}?scope=all`,
  async search(q, { page = 1, limit = 24 }) {
    const u = `https://thangs.com/api/models/v3/search-by-text?searchTerm=${encodeURIComponent(q)}&page=${page - 1}&pageSize=${limit}&scope=all`;
    const d = await fetchJson(u);
    return {
      total: d.searchMetadata?.totalResults,
      items: (d.results || []).map((m) => item({
        id: m.modelId, title: m.name || m.modelTitle, url: m.modelPageUrl || `https://thangs.com/m/${m.modelId}`,
        image: m.thumbnailUrl || m.thumbnails?.[0], author: m.ownerUsername,
        likes: m.likesCount, downloads: m.downloadCount, created: m.publishedOn,
        price: m.marketplaceInfo?.price ?? 0, fileTypes: (m.fileTypes || []).map((f) => f.toUpperCase()),
      })),
    };
  },
};
