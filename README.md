# NWS Radar

A plain viewer for US National Weather Service radar and active alerts, on a simple map. No ads, no accounts,
no tracking, no weather fluff. Installable to a phone's home screen.

Live: **https://radar.unclemoke.com**

- National mosaic (base/composite reflectivity, echo tops, precipitation type) or any single NEXRAD site
  (base reflectivity, base velocity, storm-relative velocity, hydrometeor type, 1-hour and storm-total precipitation)
- Loop animation of up to two hours, with a loading bar; the map never blanks while new images load
- Satellite pictures under the radar, moving in step with the loop: live infrared clouds (default), visible, cloud phase / night microphysics, dust, GeoColor
- Active alerts drawn in NWS hazard colours; tap an area for the full alert text
- Tap anywhere in the US for the NWS text forecast at that spot
- Colour legend, scale bar, state and county lines over the radar, radar site markers
- Opens on your location (optional); works as a home-screen app that opens without a signal

## How it works
There's no build step and no server code. `site/` is the whole app: static HTML, CSS and JavaScript
(with [Leaflet](https://leafletjs.com/) for the map). Each visitor's browser fetches the data directly:

| What | From | Notes |
|---|---|---|
| Radar images | NWS map server, `opengeo.ncep.noaa.gov/geoserver/{conus or site}/ows` (WMS 1.3.0, EPSG:3857, `time=`) | CORS open; about 2 h of frame times in GetCapabilities |
| Storm-relative velocity | Iowa Environmental Mesonet, `cgi-bin/wms/nexrad/ridge.cgi` (`layers=single-archive`, `sector`, `prod`, `year/month/day/time`) and `json/radar.py?operation=list` | IEM's per-site archive holds only N0B and N0S |
| Alerts | `api.weather.gov/alerts/active?status=actual` | CORS open; most alerts name zones instead of carrying a polygon |
| Forecast text | `api.weather.gov/points/{lat},{lon}`, then the `forecast` URL it names | US land only; water points link to the marine text forecast |
| Alert outlines | NWS zone, county, fire-zone and marine-zone shapefiles, simplified with mapshaper (`site/zones/`) | ~2.4 MB gzipped, fetched only when an alert needs them |
| Satellite | UW-Madison SSEC RealEarth, `tiles/G19-ABI-CONUS-{product}/{YYYYMMDD}/{HHMMSS}/{z}/{x}/{y}.png`, times from `api/times?products=` | 5-min steps, a week of history, so clouds loop with the radar; infrared redrawn in the browser as white clouds. Anonymous visitors get [500 megapixels per 24 h](https://realearth.ssec.wisc.edu/doc/watermarks.php) before watermarks; the app counts and stops at 450 |
| Satellite stand-ins | IEM `cgi-bin/wms/goes_east.cgi` (infrared, visible), NASA GIBS `GOES-East_ABI_GeoColor` | latest picture only, used when RealEarth isn't answering |
| Basemaps | OpenStreetMap (the dark one is OSM inverted in CSS), USGS National Map | no keys needed |

## Run it
Serve `site/` with any static web server, for example:

```
python -m http.server 8765 -d site
```

then open http://127.0.0.1:8765/. Any static host works (GitHub Pages, Netlify, Cloudflare...).

## Deploy to Cloudflare
`wrangler.jsonc` deploys `site/` as a static-assets-only Worker (no script runs, so requests aren't billed).
Change `name` and the `routes` domain to your own, then run `npx wrangler deploy`.

## Rebuild the alert outlines
NWS republishes its zone shapefiles a few times a year. From `tools/`, run `npm install`, update the shapefile
dates in `build-zones.sh` (see https://www.weather.gov/gis/PublicZones and the County, Fire and Marine pages),
and run `sh build-zones.sh`.

## Not for life-safety decisions
This is a hobby viewer of public data. Images can be late or missing when the data servers are slow. For warnings
that matter, use NOAA Weather Radio, Wireless Emergency Alerts and weather.gov.

## License
MIT (see LICENSE). Leaflet is BSD-2-Clause (`site/vendor/leaflet/LICENSE.txt`). The NWS data and shapefiles
are public domain.

A vibe-coded site by Uncle Moke and Claude Opus 5.5.
