// Cults3D. OFFICIAL GraphQL API (https://cults3d.com/en/api). Needs a Cults account:
// set CULTS_USERNAME and CULTS_API_KEY (key from your Cults API settings page).
const { fetchJson, item } = require('./_util');
module.exports = {
  id: 'cults3d', order: 5, name: 'Cults3D', color: '#8224e3', homepage: 'https://cults3d.com',
  access: 'official', requires: ['CULTS_USERNAME', 'CULTS_API_KEY'],
  searchUrl: (q) => `https://cults3d.com/en/search?q=${encodeURIComponent(q)}`,
  async search(q, { page = 1, limit = 24 }) {
    const query = `query($q:String!,$limit:Int,$offset:Int){creationsSearchBatch(query:$q,limit:$limit,offset:$offset){
      total results{identifier name(locale:EN) url(locale:EN) illustrationImageUrl likesCount downloadsCount
      publishedAt creator{nick} price(currency:USD){cents}}}}`;
    const auth = Buffer.from(`${process.env.CULTS_USERNAME}:${process.env.CULTS_API_KEY}`).toString('base64');
    const d = await fetchJson('https://cults3d.com/graphql', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Basic ${auth}` },
      body: JSON.stringify({ query, variables: { q, limit, offset: (page - 1) * limit } }),
    });
    if (d.errors) throw new Error(d.errors[0].message);
    const r = d.data.creationsSearchBatch;
    return {
      total: r.total,
      items: r.results.map((m) => item({
        id: m.identifier || m.url, title: m.name, url: m.url, image: m.illustrationImageUrl,
        author: m.creator?.nick, likes: m.likesCount, downloads: m.downloadsCount,
        price: m.price ? m.price.cents / 100 : 0, created: m.publishedAt,
      })),
    };
  },
};
