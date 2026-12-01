# Travel Tracker

A static map web app built with plain HTML, CSS and JavaScript, using
[Leaflet](https://leafletjs.com/) with OpenStreetMap tiles. No build step, no
framework, no API key.

## Run locally

Open `index.html` directly in a browser, or serve the folder:

```sh
python3 -m http.server 8000
```

Then visit http://localhost:8000.

## Deploy

The site is served from GitHub Pages off the `main` branch root. Pushing to
`main` publishes it.

## Files

- `index.html` — page shell: full-screen map, side panel (bottom sheet on
  mobile), layer card, toast, sync dialog
- `styles.css` — design tokens (light + dark), layout and components
- `src/main.js` — wires everything together: sync, map, search, panel tabs
- `src/map.js` — Leaflet map, country/region/pin layers, popups, hover
- `src/overview.js` / `src/stats.js` — the Overview tab and the pure stats behind it
- `src/list.js` — the filterable "My places" list
- `src/sheet.js` — draggable bottom sheet for narrow screens
- `src/toast.js` — transient messages (e.g. "Japan · Visited — Undo")
- `src/store.js`, `src/sync*.js`, `src/adapters/` — local-first storage and GitHub sync
- `data/` — country/region GeoJSON, `continents.json` and `areas.json` (km² per
  country). Rebuild with `tools/build-regions.sh`, `tools/build-continents.sh`
  and `node tools/build-areas.mjs` (re-run the latter two after the first).

## Tips

- Press `/` to jump to search; arrow keys + Enter pick a result. Search only
  shows you the place — mark it from the popup if you want to.
- Every mark shows an Undo toast for a few seconds.
- Overview tiles open the list pre-filtered (e.g. bucket list).
