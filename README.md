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

- `index.html` — page shell, loads Leaflet from CDN
- `styles.css` — layout; the map fills the space below the header
- `app.js` — map setup, tile layer, markers
