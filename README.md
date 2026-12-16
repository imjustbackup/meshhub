# MeshHub v0.1: search every 3D model marketplace at once

One search box, live results from Printables, MakerWorld, Thangs, MakerOnline, Thingiverse and Cults3D,
mixed into one grid. Filter by site and free/paid, sort by likes/downloads/newest, save models.

## Run
Needs Node 18+. No `npm install` needed (zero dependencies).
```
cp .env.example .env     # optional: add Thingiverse / Cults3D keys
node server.js           # open http://localhost:3000
node test.js benchy      # check every source is answering
```

## Run on a UGREEN NAS (Docker)
Search needs the Node server. A plain nginx container only serves the page, so every search fails.
1. Copy this repo to `/volume1/docker/meshhub` (add `.env` there if you have keys).
2. In that folder run `docker compose up -d --build`.
3. Open `http://<nas-ip>:8085`.

## Source status (checked 13 Dec 2026)
| Source | Access | Key needed | Notes |
|---|---|---|---|
| Printables | Site's own GraphQL (unofficial) | No | No public API exists |
| MakerWorld | Site's own search endpoint (unofficial) | No | Bambu API is partner-only |
| Thangs | Site's own search endpoint (unofficial) | No | |
| MakerOnline | Site's own search endpoint (unofficial) | No | |
| Thingiverse | **Official API** | `THINGIVERSE_TOKEN` (free, thingiverse.com/developers) | |
| Cults3D | **Official GraphQL API** | `CULTS_USERNAME` + `CULTS_API_KEY` (cults3d.com/en/api) | |

"Unofficial" endpoints can change or be blocked at any time, and their terms of use may not allow
automated access. Fine for personal use; check each site's terms (or ask for API access) before
running this as a public service. The app only shows titles, thumbnails and links; files are always
downloaded from the original site.

## Add a new source
**With an API:** copy any file in `adapters/` (e.g. `thangs.js`), change `id`, `name`, `color`,
`searchUrl` and `search()`. `search(q, {page, limit})` returns `{ total, items: [item({...})] }`.
Restart the server; it loads every file in `adapters/` automatically.

**Without an API:** add an entry under `linkOnly` in `sources.json`. It shows as a
"Search on <site>" button. Turn any source off by adding its id to `disabled`.

## Files
- `server.js`: web server, source loader, `/api/search` and `/api/sources`, 5-minute cache
- `adapters/*.js`: one file per marketplace
- `public/index.html`: the app UI (based on the MeshHub prototype)
- `Dockerfile`, `docker-compose.yml`: NAS / Docker setup (port 8085)
