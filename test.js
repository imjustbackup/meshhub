// Live smoke test: runs one search against every source and prints status.
const { searchAll } = require('./server');
(async () => {
  const q = process.argv[2] || 'benchy';
  for (const s of await searchAll(q, 1)) {
    console.log(`${s.status.padEnd(9)} ${s.name.padEnd(13)} items=${String(s.items.length).padEnd(3)} total=${s.total ?? '-'} ${s.ms ?? ''}ms ${s.error || ''}`);
    if (s.items[0]) console.log('          e.g.', s.items[0].title, '→', s.items[0].url);
  }
})();
