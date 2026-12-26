# MeshHub v0.2: search every 3D model marketplace at once

One search box, live results from Printables, MakerWorld, Thangs, MakerOnline, Thingiverse and Cults3D,
mixed into one grid. On top of search, MeshHub keeps a model library on your NAS and can send sliced
files straight to a Bambu Lab printer.

## What it does
| Feature | How it works | Limits |
|---|---|---|
| **Printer filter** | Pick your printer (or type the bed size) in Settings. Models are marked *Fits*, *Fits if turned* or *Too big*, and "Fits my printer" hides the too-big ones. | Sites don't publish model sizes, so a size is known only after you tap the ruler (Estimate) or keep the file in your library. Unknown sizes stay visible unless you choose to hide them. |
| **Compare** | Tick "Pick" on results, then Compare: likes, downloads, prints/makes, license, price, file types, print-ready, fit, side by side. | Prints and license only where a site shares them: MakerWorld search data, Thingiverse (with a key), Printables (tried, not guaranteed). Others show "–". |
| **Search by photo** | Camera button: a photo of a broken part is described by Claude (Anthropic API) and turned into search words. | Needs an Anthropic API key (Settings). Each photo costs a little on that account. It finds *similar* parts by name, not exact geometry. |
| **No duplicates** | The same model posted on several sites shows as one card with "Also on …". | Matches need the same creator name and a near-identical title, so a creator using different names on two sites stays as two cards. |
| **Saved searches** | "Alert me about new results" saves a search; MeshHub re-checks it every few hours (Settings) and lists new models under the bell. Optional push alert to your phone with the free ntfy app. | The first check only records what exists, so only models posted after you save are "new". |
| **Send to Bambu** | Library > Print (or Print queue > Print next) uploads a sliced 3MF to the printer over your home network and starts it. Asks you to confirm first. | Only sliced 3MF files ("Export plate sliced file" in Bambu Studio, or a file that already holds G-code). Needs the printer's IP, access code and serial; newer firmware may need LAN Only Mode + Developer Mode. Tested against a simulated printer, not a real one yet. |
| **Ready-to-print badge** | *Sliced, ready to print* (G-code inside), *Has print profile* (Bambu/Prusa project settings), *Model only*. Search shows a hint (MakerWorld always ships a Bambu Studio 3MF); the exact answer comes from reading the file. | |
| **Time + filament estimate** | Tap the ruler on any result. Sliced files show the slicer's own time and grams. Plain models get an estimate from their volume and surface, with a range. | The plain-model estimate is a rule of thumb (no supports, your infill/material from Settings); expect your slicer to differ by up to ±35%. Measuring needs the file, so it works where MeshHub can download (direct links, Thingiverse with a key). Elsewhere, download on the site and drop the file in. |
| **Library on the NAS** | Every file you keep is stored in `data/library`, searchable without internet, and never downloaded twice (same link or same file contents). Add files you already have with "Add files". | Only Thingiverse (with a key) and direct file links can be downloaded by MeshHub. MakerWorld, Printables, Thangs, Cults3D and MakerOnline need a login or have no download API: download there, then add the file. For a Thingiverse thing with several files, the first model file (3MF before STL) is kept. |
| **Phone app** | Installable (Add to Home Screen) with its own icon; opens full-screen; your library list and bookmarks work offline. | Phones only allow installing and offline mode on **https** (or localhost). On `http://<nas-ip>:8085` it still works in the browser, but to install it you need https, e.g. UGREEN's reverse proxy with a certificate, Tailscale `serve`, or a Cloudflare tunnel. |
| **Print queue** | Line up as many models as you like > Download all (in parallel). Each printer then takes the next ready job: press **Print next**, press ▶ on any job to print that one now, or turn on **Auto-start** and MeshHub starts the next job by itself whenever a printer is free. Reorder with ↑ ↓ and *make next*, put jobs on hold, add copies, tie a job to one printer, and print finished jobs again. Several printers are supported (Settings > Printers). The queue, and which printer is printing what, survive restarts. | A Bambu can't clear its own plate, so after each print MeshHub waits until you press **Plate cleared** (turn that off only if your plate really clears itself). Prints started from the printer screen, Bambu Studio or Handy are noticed: nothing is sent while they run, and MeshHub asks for Plate cleared afterwards. With a phone alert link set, you get a message when a print finishes or fails. MeshHub checks the printers every 60 seconds (Settings), so the next job can start up to a minute after you press Plate cleared or a print ends. Tested against simulated printers, not a real one yet. |

## Run
Needs Node 18+. No `npm install` needed (zero dependencies).
```
cp .env.example .env     # optional: keys and printer details (most can be set in the app instead)
node server.js           # open http://localhost:3000
npm test                 # offline tests (simulated sites and printer)
node test.js benchy      # live check that every source is answering
```

## Run on a UGREEN NAS (Docker + Tailscale)
Follow [DEPLOY.md](DEPLOY.md). You get `http://<nas-ip>:8085` at home and
`https://meshhub.<your-tailnet>.ts.net` anywhere your Tailscale is on, which also lets you install the phone app.

The library, settings, saved searches and queue live in the `data` folder next to `docker-compose.yml`, so they
survive updates. Back that folder up with the rest of the NAS. Anyone on your network can use MeshHub; once a
printer is connected, set `MESHHUB_PASSWORD` in `.env` so starting prints needs a password.

## What you need to provide
- **Printer filter:** your printer model or bed size (Settings).
- **Send to Bambu / print queue:** for each printer (Settings > Printers > Add printer): IP address and access code (printer screen: Settings > Network), serial number (Settings > Device). Printers and NAS on the same network. A printer set up in an older MeshHub is moved into the printer list automatically.
- **Photo search:** an Anthropic API key from console.anthropic.com.
- **Phone alerts (optional):** an ntfy topic link, e.g. `https://ntfy.sh/<hard-to-guess-name>`, and the ntfy app subscribed to it.
- **Downloads from Thingiverse (optional):** `THINGIVERSE_TOKEN`. Cults3D search: `CULTS_USERNAME` + `CULTS_API_KEY`.
- **Phone install:** an https address for the NAS (see above).

## Source status (checked 13 Dec 2026)
| Source | Access | Key needed | Download by MeshHub |
|---|---|---|---|
| Printables | Site's own GraphQL (unofficial) | No | No (download on site) |
| MakerWorld | Site's own search endpoint (unofficial) | No | No (login required) |
| Thangs | Site's own search endpoint (unofficial) | No | No |
| MakerOnline | Site's own search endpoint (unofficial) | No | No |
| Thingiverse | **Official API** | `THINGIVERSE_TOKEN` (free, thingiverse.com/developers) | Yes |
| Cults3D | **Official GraphQL API** | `CULTS_USERNAME` + `CULTS_API_KEY` (cults3d.com/en/api) | No |

"Unofficial" endpoints can change or be blocked at any time, and their terms of use may not allow
automated access. Fine for personal use; check each site's terms before running this as a public service.

## Add a new source
**With an API:** copy any file in `adapters/` (e.g. `thangs.js`), change `id`, `name`, `color`,
`searchUrl` and `search()`. `search(q, {page, limit})` returns `{ total, items: [item({...})] }`.
Optional: `details(id)` (likes, downloads, prints, license for Compare) and `files(id)`
(`[{ name, url, headers }]`, lets MeshHub download and measure the model).

**Without an API:** add an entry under `linkOnly` in `sources.json`.

## Files
- `server.js`: web server and API routes
- `adapters/*.js`: one file per marketplace
- `lib/mesh.js`: reads STL, OBJ, 3MF, G-code and ZIP files (size, volume, print-ready level, slicer time/weight)
- `lib/estimate.js`: time and filament estimate
- `lib/library.js`, `lib/store.js`, `lib/settings.js`: NAS library and saved data (`DATA_DIR`, default `./data`)
- `lib/bambu.js`: LAN upload (FTPS) and print start (MQTT) for Bambu Lab printers
- `lib/photo.js`: photo search via the Anthropic API
- `lib/watches.js`, `lib/queue.js`: saved searches and print queue
- `lib/printers.js`, `lib/runner.js`: your printers, and the part that watches them and starts the next queued job
- `docker-compose.yml`, `tailscale/serve.json`: NAS setup (see `DEPLOY.md`)
- `public/`: the app (`index.html`, `app.js`, `shared.js`), `sw.js` (offline), `manifest.webmanifest` + `icons/` (phone app)
- `test/`: offline tests; `tools/make-icons.js` redraws the icons
