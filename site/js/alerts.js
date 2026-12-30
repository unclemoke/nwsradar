// Active NWS alerts from api.weather.gov, drawn on the map with their standard hazard colours.
// Storm-based warnings (tornado, severe thunderstorm, flash flood...) come with their own polygon. Most others
// (winter storm, wind, flood watch, marine...) only name the zones or counties they cover, so their outlines come
// from zones/*.json: NWS's zone, county, fire-zone and marine-zone shapefiles, simplified (tools/build-zones.sh).
// Those files are only fetched when an alert needs them.

import { track } from "./progress.js";

const API = "https://api.weather.gov/alerts/active?status=actual";
const REFRESH_MS = 120000;
const MARINE = /^(AM|AN|GM|LC|LE|LH|LM|LO|LS|PH|PK|PM|PS|PZ|SL)Z/;   // marine UGC prefixes (land zones use state codes)

// NWS hazard map colours (weather.gov/help-map), the common ones
const COLORS = {
  "Tornado Warning": "#FF0000", "Extreme Wind Warning": "#FF8C00", "Severe Thunderstorm Warning": "#FFA500",
  "Flash Flood Warning": "#8B0000", "Flash Flood Emergency": "#8B0000", "Tornado Emergency": "#800080",
  "Snow Squall Warning": "#C71585", "Dust Storm Warning": "#FFE4C4", "Special Marine Warning": "#FFA500",
  "Tornado Watch": "#FFFF00", "Severe Thunderstorm Watch": "#DB7093", "Flash Flood Watch": "#2E8B57", "Flood Watch": "#2E8B57",
  "Flood Warning": "#00FF00", "Flood Advisory": "#00FF7F", "Flash Flood Statement": "#8B0000", "Flood Statement": "#00FF00",
  "Coastal Flood Warning": "#228B22", "Coastal Flood Advisory": "#7CFC00", "Coastal Flood Watch": "#66CDAA", "Coastal Flood Statement": "#6B8E23",
  "Lakeshore Flood Warning": "#228B22", "Lakeshore Flood Advisory": "#7CFC00", "Lakeshore Flood Watch": "#66CDAA",
  "Hydrologic Outlook": "#90EE90",
  "Blizzard Warning": "#FF4500", "Winter Storm Warning": "#FF69B4", "Winter Storm Watch": "#4682B4", "Winter Weather Advisory": "#7B68EE",
  "Ice Storm Warning": "#8B008B", "Lake Effect Snow Warning": "#008B8B", "Lake Effect Snow Advisory": "#48D1CC", "Lake Effect Snow Watch": "#87CEFA",
  "Heavy Freezing Spray Warning": "#00BFFF", "Freezing Spray Advisory": "#00BFFF", "Freezing Fog Advisory": "#008080", "Freezing Rain Advisory": "#DA70D6",
  "Extreme Cold Warning": "#0000FF", "Extreme Cold Watch": "#5F9EA0", "Cold Weather Advisory": "#AFEEEE",
  "Wind Chill Warning": "#B0C4DE", "Wind Chill Watch": "#5F9EA0", "Wind Chill Advisory": "#AFEEEE",
  "Freeze Warning": "#483D8B", "Freeze Watch": "#00FFFF", "Frost Advisory": "#6495ED", "Hard Freeze Warning": "#9400D3", "Hard Freeze Watch": "#4169E1",
  "High Wind Warning": "#DAA520", "High Wind Watch": "#B8860B", "Wind Advisory": "#D2B48C", "Lake Wind Advisory": "#D2B48C", "Brisk Wind Advisory": "#D8BFD8",
  "Extreme Heat Warning": "#C71585", "Excessive Heat Warning": "#C71585", "Extreme Heat Watch": "#800000", "Excessive Heat Watch": "#800000", "Heat Advisory": "#FF7F50",
  "Red Flag Warning": "#FF1493", "Fire Weather Watch": "#FFDEAD", "Fire Warning": "#A0522D",
  "Dense Fog Advisory": "#708090", "Dense Smoke Advisory": "#F0E68C", "Blowing Dust Advisory": "#BDB76B", "Blowing Dust Warning": "#FFE4C4",
  "Air Quality Alert": "#808080", "Air Stagnation Advisory": "#808080", "Ashfall Advisory": "#696969", "Ashfall Warning": "#A9A9A9",
  "Hurricane Warning": "#DC143C", "Hurricane Watch": "#FF00FF", "Tropical Storm Warning": "#B22222", "Tropical Storm Watch": "#F08080",
  "Storm Surge Warning": "#B524F7", "Storm Surge Watch": "#DB7FF7", "Hurricane Force Wind Warning": "#CD5C5C", "Hurricane Force Wind Watch": "#9932CC",
  "Storm Warning": "#9400D3", "Storm Watch": "#FFE4B5", "Gale Warning": "#DDA0DD", "Gale Watch": "#FFC0CB",
  "Hazardous Seas Warning": "#D8BFD8", "Hazardous Seas Watch": "#483D8B", "Small Craft Advisory": "#D8BFD8",
  "Low Water Advisory": "#A52A2A", "Marine Weather Statement": "#FFDAB9",
  "High Surf Warning": "#228B22", "High Surf Advisory": "#BA55D3", "Rip Current Statement": "#40E0D0", "Beach Hazards Statement": "#40E0D0",
  "Tsunami Warning": "#FD6347", "Tsunami Advisory": "#D2691E", "Tsunami Watch": "#FF00FF",
  "Avalanche Warning": "#1E90FF", "Avalanche Watch": "#F4A460", "Avalanche Advisory": "#CD853F",
  "Special Weather Statement": "#FFE4B5", "Severe Weather Statement": "#00FFFF", "Child Abduction Emergency": "#FFFFFF",
  "Civil Danger Warning": "#FFB6C1", "Civil Emergency Message": "#FFB6C1", "Evacuation Immediate": "#7FFF00",
  "Shelter In Place Warning": "#FA8072", "Law Enforcement Warning": "#C0C0C0", "Local Area Emergency": "#C0C0C0",
  "911 Telephone Outage": "#C0C0C0", "Hazardous Materials Warning": "#4B0082", "Radiological Hazard Warning": "#4B0082",
  "Earthquake Warning": "#8B4513", "Volcano Warning": "#2F4F4F",
};
const TOP = ["Tornado Emergency", "Tornado Warning", "Extreme Wind Warning", "Flash Flood Emergency", "Severe Thunderstorm Warning",
  "Flash Flood Warning", "Snow Squall Warning", "Special Marine Warning", "Dust Storm Warning"];

const colorOf = (ev) => COLORS[ev] || "#B0B0B0";
function rankOf(p) {
  const ev = p.event || "";
  let r = /Emergency|Warning/.test(ev) ? 300 : /Watch/.test(ev) ? 200 : /Advisory/.test(ev) ? 100 : 50;
  r += { Extreme: 40, Severe: 30, Moderate: 20, Minor: 10 }[p.severity] || 0;
  const t = TOP.indexOf(ev);
  if (t >= 0) r += 1000 - t * 10;
  return r;
}

// ------------------------------------------------------------------ zone outlines
const zoneFiles = {};
function zoneFile(name) {
  if (!zoneFiles[name]) {
    zoneFiles[name] = track(fetch(`zones/${name}.json`).then((r) => {
      if (!r.ok) throw new Error(`zones/${name}: ${r.status}`);
      return r.json();
    }).then((fc) => new Map(fc.features.map((f) => [f.properties.id, f.geometry]))));
    zoneFiles[name].catch(() => { delete zoneFiles[name]; });
  }
  return zoneFiles[name];
}
// ".../zones/forecast/WIZ066" -> which file and which key
function zoneRef(url) {
  const m = /\/zones\/(\w+)\/([A-Z]{2}[CZ]\d{3})$/.exec(url || "");
  if (!m) return null;
  const [, type, id] = m;
  if (type === "county") return { file: "county", key: `C:${id}` };
  if (type === "fire") return { file: "fire", key: `F:${id}` };
  return { file: MARINE.test(id) ? "marine" : "zone", key: `Z:${id}` };
}

// ------------------------------------------------------------------ geometry helpers
function eachRing(g, f) {
  if (!g) return;
  if (g.type === "Polygon") f(g.coordinates);
  else if (g.type === "MultiPolygon") g.coordinates.forEach(f);
  else if (g.type === "GeometryCollection") g.geometries.forEach((x) => eachRing(x, f));
}
function bboxOf(geoms) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const g of geoms) eachRing(g, (poly) => { for (const [x, y] of poly[0]) {
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y; if (x > b[2]) b[2] = x; if (y > b[3]) b[3] = y;
  } });
  return b;
}
function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function contains(a, x, y) {
  if (x < a.bbox[0] || x > a.bbox[2] || y < a.bbox[1] || y > a.bbox[3]) return false;
  let hit = false;
  for (const g of a.geoms) eachRing(g, (poly) => {
    if (!hit && inRing(x, y, poly[0]) && !poly.slice(1).some((h) => inRing(x, y, h))) hit = true;
  });
  return hit;
}

// ------------------------------------------------------------------ the layer
export function createAlerts(map, { onChange, onStatus }) {
  map.createPane("alerts").style.zIndex = 420;
  map.getPane("alerts").style.pointerEvents = "none";     // taps go through to the radar site markers and the map
  const renderer = L.canvas({ pane: "alerts", padding: 0.3 });
  const group = L.layerGroup().addTo(map);
  let mode = "off", raw = [], shown = [], timer = null, lastFetch = 0, inflight = null;

  async function fetchAlerts() {
    if (inflight) return inflight;
    inflight = track(fetch(API, { headers: { Accept: "application/geo+json" } }).then((r) => {
      if (!r.ok) throw new Error(`alerts: HTTP ${r.status}`);
      return r.json();
    })).then((j) => { raw = j.features || []; lastFetch = Date.now(); onStatus?.(null); },
      (e) => { onStatus?.("Alerts unavailable, retrying"); console.warn(e); })
      .finally(() => { inflight = null; });
    return inflight;
  }

  function wanted(p, marine) {
    if (mode === "off") return false;
    if (mode === "warn") return /Warning|Emergency/.test(p.event || "");
    if (mode === "land") return !marine;
    return true;
  }

  async function rebuild() {
    const picks = [];
    for (const f of raw) {
      const p = f.properties || {};
      const ugc = p.geocode?.UGC || [];
      const marine = ugc.length > 0 && ugc.every((u) => MARINE.test(u));
      if (!wanted(p, marine)) continue;
      picks.push({ f, p, marine });
    }
    const files = new Set();
    for (const a of picks) if (!a.f.geometry) for (const z of a.p.affectedZones || []) { const r = zoneRef(z); if (r) files.add(r.file); }
    const maps = {};
    await Promise.all([...files].map((n) => zoneFile(n).then((m) => { maps[n] = m; }, () => {})));

    const out = [];
    for (const { f, p, marine } of picks) {
      let geoms = [], polygon = false;
      if (f.geometry) { geoms = [f.geometry]; polygon = true; }
      else for (const z of p.affectedZones || []) {
        const r = zoneRef(z), g = r && maps[r.file]?.get(r.key);
        if (g) geoms.push(g);
      }
      if (!geoms.length) continue;
      out.push({ id: p.id, p, marine, polygon, geoms, bbox: bboxOf(geoms), color: colorOf(p.event), rank: rankOf(p) + (polygon ? 5 : 0) });
    }
    out.sort((a, b) => a.rank - b.rank);                 // least important first, so warnings draw on top
    shown = out;
    draw();
  }

  function draw() {
    group.clearLayers();
    for (const a of shown) {
      const strong = a.rank >= 300;
      L.geoJSON({ type: "GeometryCollection", geometries: a.geoms }, {
        renderer, interactive: false,
        style: { color: a.color, weight: a.polygon ? 3 : strong ? 1.6 : 1, opacity: a.polygon ? 0.95 : 0.7, fillColor: a.color, fillOpacity: a.polygon ? 0.18 : 0.1 },
      }).addTo(group);
    }
    onChange?.();
  }

  async function refresh(force) {
    if (mode === "off") return;
    if (force || Date.now() - lastFetch > REFRESH_MS - 5000) await fetchAlerts();
    await rebuild();
  }

  function schedule() {
    clearInterval(timer);
    if (mode !== "off") timer = setInterval(() => { if (!document.hidden) refresh(true); }, REFRESH_MS);
  }

  return {
    async setMode(m) {
      mode = m; schedule();
      if (mode === "off") { shown = []; group.clearLayers(); onChange?.(); return; }
      await refresh(false);
    },
    refresh,
    stale: () => Date.now() - lastFetch > REFRESH_MS,
    /** alerts covering a map point, most important first */
    at(latlng) { return shown.filter((a) => contains(a, latlng.lng, latlng.lat)).reverse(); },
    /** alerts overlapping the given LatLngBounds, most important first */
    inView(b) {
      const w = b.getWest(), s = b.getSouth(), e = b.getEast(), n = b.getNorth();
      return shown.filter((a) => !(a.bbox[2] < w || a.bbox[0] > e || a.bbox[3] < s || a.bbox[1] > n)).reverse();
    },
  };
}

// ------------------------------------------------------------------ list / text
export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const when = (t) => t ? new Date(t).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";

export function renderAlertList(container, list, openFirst) {
  if (!list.length) { container.innerHTML = `<div class="empty">No active alerts here.</div>`; return; }
  container.innerHTML = list.map((a, i) => {
    const p = a.p, until = p.ends || p.expires;
    return `<div class="al" style="--c:${a.color}">
      <button data-i="${i}"><div class="ev">${esc(p.event)}</div>
        <div class="meta">${esc(p.senderName || "")}${until ? ` · until ${esc(when(until))}` : ""}</div></button>
      <div class="body" ${openFirst && i === 0 ? "" : "hidden"}>
        ${p.headline ? `<pre>${esc(p.headline)}</pre>` : ""}
        <h4>Area</h4><pre>${esc(p.areaDesc)}</pre>
        ${p.description ? `<h4>Details</h4><pre>${esc(p.description)}</pre>` : ""}
        ${p.instruction ? `<h4>What to do</h4><pre>${esc(p.instruction)}</pre>` : ""}
        <h4>Issued</h4><pre>${esc(when(p.sent))}${p.onset ? ` · starts ${esc(when(p.onset))}` : ""}</pre>
      </div></div>`;
  }).join("");
  container.querySelectorAll(".al > button").forEach((b) => b.addEventListener("click", () => {
    const body = b.nextElementSibling; body.hidden = !body.hidden;
  }));
}
