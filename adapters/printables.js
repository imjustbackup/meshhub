// Printables (Prusa). No official public API; uses the GraphQL endpoint the website itself calls.
const { fetchJson, item } = require('./_util');
module.exports = {
  id: 'printables', order: 1, name: 'Printables', color: '#fa6831', homepage: 'https://www.printables.com',
  access: 'unofficial', requires: [],
  searchUrl: (q) => `https://www.printables.com/search/models?q=${encodeURIComponent(q)}`,
  async search(q, { page = 1, limit = 24 }) {
    const query = `query($q:String!,$limit:Int,$offset:Int){searchPrints2(query:$q,limit:$limit,offset:$offset){
      totalCount items{id name slug likesCount downloadCount datePublished price image{filePath} user{publicUsername}}}}`;
    const d = await fetchJson('https://api.printables.com/graphql/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query, variables: { q, limit, offset: (page - 1) * limit } }),
    });
    if (d.errors) throw new Error(d.errors[0].message);
    const r = d.data.searchPrints2;
    return {
      total: r.totalCount,
      items: r.items.map((m) => item({
        id: m.id, title: m.name, url: `https://www.printables.com/model/${m.id}-${m.slug}`,
        image: m.image ? `https://media.printables.com/${m.image.filePath}` : null,
        author: m.user?.publicUsername, likes: m.likesCount, downloads: m.downloadCount,
        price: m.price ? Number(m.price) : 0, created: m.datePublished,
      })),
    };
  },
  // UNTESTED (the site's own API, not documented): license and makes count. Failures show as "–".
  async details(id) {
    const query = `query($id:ID!){print(id:$id){license{name} makesCount likesCount downloadCount}}`;
    const d = await fetchJson('https://api.printables.com/graphql/', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables: { id: String(id) } }),
    });
    if (d.errors) throw new Error(d.errors[0].message);
    const p = d.data.print || {};
    return { license: p.license?.name || null, prints: p.makesCount ?? null, likes: p.likesCount ?? null, downloads: p.downloadCount ?? null };
  },
};
