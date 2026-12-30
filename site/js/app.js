// NWS Radar: radar images from NWS's own map server (opengeo.ncep.noaa.gov, the one radar.weather.gov uses),
// active alerts and tap-for-forecast text from api.weather.gov, on a plain basemap. The browser fetches all of it directly; this site only
// serves these files.
//
// How the radar stays usable while it loads: each frame is one image of the visible area (plus a margin), fetched
// in the background. Whatever is on screen stays on screen until its replacement has fully arrived, so panning,
// zooming, changing product or refreshing never blanks the map; the bar at the top shows the progress.

import { track } from "./progress.js";
import { createAlerts, renderAlertList } from "./alerts.js";
import { showForecast } from "./forecast.js";
import { createSatellite, SAT_KINDS, SAT_KEYS } from "./satellite.js";

const GEO = "https://opengeo.ncep.noaa.gov/geoserver";
const IEM = "https://mesonet.agron.iastate.edu";
const NATIONAL = [
  ["conus_bref_qcd", "Base reflectivity"], ["conus_cref_qcd", "Composite reflectivity"],
  ["conus_neet_v18", "Echo tops"], ["conus_pcpn_typ", "Precipitation type"],
];
const SITE = [
  ["sr_bref", "Base reflectivity"], ["sr_bvel", "Base velocity"], ["bdhc", "Hydrometeor type"],
  ["boha", "1-hour precipitation"], ["bdsa", "Storm total precipitation"], ["iem:N0S", "Storm-relative velocity"],
];
const MAX_FRAMES = 13, PAD = 0.2, MAX_PIXELS = 1.6e6, PARALLEL = 4, REFRESH_MS = 60000, STALE_MIN = 15;

const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ saved settings
const DEFAULTS = { mode: "national", site: null, natProduct: "conus_bref_qcd", siteProduct: "sr_bref", opacity: 0.75,
  loopMin: 60, speed: 450, alerts: "land", tapForecast: true, clouds: true, satKind: "ir", satOpacity: 0.6, base: "dark", lines: true, sites: true, startHere: true, view: [39, -96, 4] };
const S = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem("nwsradar.v1") || "null") || {}) };
if (!["dark","streets","topo","imagery","relief"].includes(S.base)) S.base = "dark";
delete S.sat;                                          // the first satellite build saved "off" as a kind
if (!SAT_KINDS[S.satKind]) S.satKind = "ir";
const save = () => localStorage.setItem("nwsradar.v1", JSON.stringify(S));

// ------------------------------------------------------------------ map
const map = L.map("map", { zoomControl: false, attributionControl: true, worldCopyJump: false, minZoom: 3, maxZoom: 12 })
  .setView([S.view[0], S.view[1]], S.view[2]);
map.attributionControl.setPrefix('<span class="credit">A <a href="https://github.com/unclemoke/nwsradar" target="_blank" rel="noopener">vibe-coded site</a> by Uncle Moke and Claude Opus 5.5</span>');
map.createPane("sat").style.zIndex = 300;            // satellite: over the basemap, under the radar
map.getPane("sat").style.pointerEvents = "none";
map.createPane("radar").style.zIndex = 380;
map.createPane("labels").style.zIndex = 450;
map.getPane("labels").style.pointerEvents = "none";

const OSM = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const USGS = 'Basemap: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS</a>';
const osm = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const usgs = (name) => `https://basemap.nationalmap.gov/arcgis/rest/services/${name}/MapServer/tile/{z}/{y}/{x}`;
// "dark" is the OpenStreetMap map with its colours inverted in the browser (css .tiles-dark): no dark tile service
// that's free and keyless exists, and this one reads well under radar colours.
const BASES = {
  dark: { url: osm, attr: OSM, max: 19, cls: "tiles-dark", dark: true },
  streets: { url: osm, attr: OSM, max: 19 },
  topo: { url: usgs("USGSTopo"), attr: USGS, max: 16 },
  imagery: { url: usgs("USGSImageryOnly"), attr: USGS, max: 16, dark: true },
  relief: { url: usgs("USGSShadedReliefOnly"), attr: USGS, max: 13 },
};
let baseLayer = null;
function setBase() {
  const b = BASES[S.base] || BASES.dark;
  baseLayer?.remove();
  baseLayer = L.tileLayer(b.url, { maxNativeZoom: b.max, maxZoom: 19, attribution: b.attr, className: b.cls || "" }).addTo(map);
  drawLines();
}

// state and county lines, drawn above the radar (the basemap's own lines end up underneath it)
const linesRenderer = L.canvas({ pane: "labels", padding: 0.3 });
const lineFiles = {};
const lineFile = (n) => (lineFiles[n] ||= track(fetch(`zones/${n}.json`).then((r) => r.json())).catch((e) => { delete lineFiles[n]; throw e; }));
let stateLines = null, countyLines = null;
async function drawLines() {
  const dark = (BASES[S.base] || BASES.dark).dark;
  const style = (w, o) => ({ color: dark ? "#d8e0e8" : "#30363d", weight: w, opacity: o, interactive: false });
  stateLines?.remove(); countyLines?.remove(); stateLines = countyLines = null;
  if (!S.lines) return;
  try {
    const st = await lineFile("states");
    stateLines = L.geoJSON(st, { renderer: linesRenderer, style: style(1.4, 0.75), interactive: false }).addTo(map);
    if (map.getZoom() >= 6) {
      const co = await lineFile("county-lines");
      countyLines = L.geoJSON(co, { renderer: linesRenderer, style: style(0.7, 0.45), interactive: false }).addTo(map);
    }
  } catch (e) { console.warn("lines", e); }
}
let lastLineZoom = map.getZoom() >= 6;
map.on("zoomend", () => { const z = map.getZoom() >= 6; if (z !== lastLineZoom) { lastLineZoom = z; drawLines(); } });
// ------------------------------------------------------------------ satellite
const fmtClock = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function showSatKey() {
  const key = SAT_KEYS[sat?.keyId];
  const el = $("satKey");
  el.hidden = !key;
  if (!key) return;
  const k = SAT_KINDS[S.satKind];
  const which = k?.night ? `<div class="keyNote">Showing <b>${key.title.toLowerCase()}</b>: it switches with day and night at the middle of the map.</div>` : "";
  el.innerHTML = which + key.rows.map(([c, label]) => `<div class="keyRow"><i style="background:${c}"></i><span>${label}</span></div>`).join("") +
    (sat.keyId !== S.satKind ? `<div class="keyNote">Colours vary with season, latitude and time of day.</div>` : "");
}
function showSatTime() {
  showSatKey();
  const el = $("satTime"), t = sat.time;
  if (!t) { el.textContent = ""; return; }
  const mins = Math.round((Date.now() - t) / 60000);
  el.textContent = `${fmtClock(new Date(t))} · ${mins < 1 ? "just now" : mins < 90 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`}`;
}
const sat = createSatellite(map, { track, pane: "sat", onChange: () => updateClouds() });
sat.setOpacity(S.satOpacity);
// Each radar frame gets the cloud picture nearest to it in time. History is only kept while the loop is playing or
// being stepped through; otherwise just the latest picture is.
const inHistory = () => playing || !follow;
function wantClouds() { if (S.clouds) sat.want(inHistory() ? wanted : null); }
let satShown = "";
function updateClouds() {
  const list = frameList(), last = !list.length || idx >= list.length - 1 || idx < 0;
  const up = sat.show(list[idx], last), el = $("sumSat");
  el.hidden = !S.clouds;
  el.textContent = up ? `w/ ${SAT_KINDS[S.satKind].short}` : inHistory() && !sat.canLoop ? "clouds hidden during loop"
    : sat.ready(list[idx], last) ? "no cloud picture for this time" : "loading clouds…";
  const now = `${sat.keyId}|${sat.time}`;
  if (now !== satShown) { satShown = now; showSatTime(); }
}
setInterval(showSatTime, 60000);
let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg; el.hidden = false;
  void el.offsetWidth;                                 // let it render hidden first, so it fades in
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove("show"); setTimeout(() => (el.hidden = true), 400); }, 3500);
}

map.attributionControl.addAttribution('Radar &amp; alerts: <a href="https://www.weather.gov/">NWS</a>, <a href="https://mesonet.agron.iastate.edu/">IEM</a>');

// ------------------------------------------------------------------ radar sites
let SITES = [];                                        // [icao, name, state, lat, lon]
const siteName = (id) => { const s = SITES.find((x) => x[0] === id); return s ? `${s[1]}, ${s[2]}` : ""; };
function nearestSite(lat, lon) {
  let best = null, bd = Infinity;
  for (const s of SITES) {
    const dx = (s[4] - lon) * Math.cos((lat * Math.PI) / 180), dy = s[3] - lat, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = s[0]; }
  }
  return best;
}
const siteLayer = L.layerGroup();
function drawSites() {
  siteLayer.clearLayers();
  if (!S.sites) { siteLayer.remove(); return; }
  // labels: none when zoomed far out (hover/tap shows the name), the 3-letter code from zoom 6, code + city from zoom 8
  const tier = labelTier(), labels = tier > 0;
  for (const [id, name, st, lat, lon] of SITES) {
    const sel = S.mode === "site" && id === S.site;
    const m = L.circleMarker([lat, lon], { radius: sel ? 7 : map.getZoom() >= 6 ? 5 : 3.5, weight: sel ? 2.5 : 1.5, color: sel ? "#ffffff" : "#4cc46a", fillColor: sel ? "#4cc46a" : "#10161c",
      fillOpacity: 1, bubblingMouseEvents: false }).addTo(siteLayer);
    const full = `${id.slice(1)} · ${name}, ${st}`, short = tier === 2 ? `${id.slice(1)} ${name}` : id.slice(1);
    m.bindTooltip(labels ? short : full, { permanent: labels, direction: "top", offset: [0, -6], className: "siteLbl" });
    if (labels) { m.on("mouseover", () => m.setTooltipContent(full)); m.on("mouseout", () => m.setTooltipContent(short)); }
    m.on("click", () => { S.mode = "site"; S.site = id; save(); syncUI(); drawSites(); sync({ newProduct: true }); });
  }
  siteLayer.addTo(map);
}
function labelTier() { const z = map.getZoom(); return z >= 8 ? 2 : z >= 6 ? 1 : 0; }
let lastLabelZoom = null;
map.on("zoomend", () => { const t = labelTier(); if (t !== lastLabelZoom) { lastLabelZoom = t; drawSites(); } });

// ------------------------------------------------------------------ which layer
function current() {
  if (S.mode === "site" && S.site) {
    const ws = S.site.toLowerCase();
    const p = SITE.find((x) => x[0] === S.siteProduct) || SITE[0];
    const where = `${S.site} · ${siteName(S.site)}`;
    if (p[0].startsWith("iem:")) {                     // from Iowa State's RIDGE mirror, not NWS's map server
      const prod = p[0].slice(4), sector = S.site.slice(1);
      return { ws: `iem:${sector}`, layer: prod, sector, name: p[1], where, legend: prod, siteWs: ws };
    }
    return { ws, layer: `${ws}_${p[0]}`, name: p[1], where, legend: p[0], siteWs: ws };
  }
  const p = NATIONAL.find((x) => x[0] === S.natProduct) || NATIONAL[0];
  return { ws: "conus", layer: p[0], name: p[1], where: "National mosaic", legend: p[0] };
}

// ------------------------------------------------------------------ capabilities (frame times per layer)
const caps = new Map();                                // ws -> { at, promise }
// Frame times for a layer: from NWS's GetCapabilities, or for an IEM product from IEM's scan list.
function getTimes(cur, maxAge) {
  if (!cur.ws.startsWith("iem:")) return getCaps(cur.ws, maxAge);
  const key = `${cur.ws}:${cur.layer}`, c = caps.get(key);
  if (c && Date.now() - c.at < maxAge) return c.promise;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 16) + "Z";
  const url = `${IEM}/json/radar.py?operation=list&radar=${cur.sector}&product=${cur.layer}&start=${iso(Date.now() - 130 * 60000)}&end=${iso(Date.now())}`;
  const once = () => fetch(url).then((r) => { if (!r.ok) throw new Error(`IEM: HTTP ${r.status}`); return r.json(); });
  const promise = track(once().catch(() => once()).then((j) => {   // IEM is sometimes slow or drops one: try twice
    const times = (j.scans || []).map((x) => x.ts).filter(Boolean).sort();
    return new Map([[cur.layer, times]]);
  }));
  caps.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (caps.get(key)?.promise === promise) caps.delete(key); });
  return promise;
}
function getCaps(ws, maxAge) {
  const c = caps.get(ws);
  if (c && Date.now() - c.at < maxAge) return c.promise;
  const promise = track(fetch(`${GEO}/${ws}/ows?service=WMS&version=1.3.0&request=GetCapabilities`).then((r) => {
    if (!r.ok) throw new Error(`${ws}: HTTP ${r.status}`);
    return r.text();
  }).then((txt) => {
    const doc = new DOMParser().parseFromString(txt, "text/xml"), out = new Map();
    for (const layer of doc.getElementsByTagName("Layer")) {
      const name = [...layer.children].find((e) => e.localName === "Name")?.textContent;
      const dim = [...layer.children].find((e) => e.localName === "Dimension" && e.getAttribute("name") === "time");
      if (name && dim) out.set(name, dim.textContent.trim().split(",").map((s) => s.trim()).filter(Boolean).sort());
    }
    if (!out.size) throw new Error(`${ws}: no layers`);
    return out;
  }));
  caps.set(ws, { at: Date.now(), promise });
  promise.catch(() => { if (caps.get(ws)?.promise === promise) caps.delete(ws); });
  return promise;
}

// Loop frames: the first scan in each clock interval (5 minutes for a 1-hour loop), plus the newest one. Tied to the
// clock rather than to the newest scan, so when a new scan comes in the frames already loaded are still the right ones.
function pickTimes(times, minutes) {
  const from = Date.parse(times[times.length - 1]) - minutes * 60000;
  const win = times.filter((t) => Date.parse(t) >= from);
  if (win.length <= MAX_FRAMES) return win;
  const step = (minutes * 60000) / (MAX_FRAMES - 1), slot = (t) => Math.floor(Date.parse(t) / step);
  return times.filter((t, i) => i === times.length - 1 || (Date.parse(t) >= from && i > 0 && slot(t) !== slot(times[i - 1])));
}

// ------------------------------------------------------------------ image loading (a small priority queue)
const queue = [];
let active = 0;
function enqueue(job) { queue.push(job); pump(); }
function pump() {
  queue.sort((a, b) => b.prio - a.prio);
  while (active < PARALLEL && queue.length) {
    const j = queue.shift();
    if (j.cancelled) { j.resolve(null); continue; }
    active++;
    j.run().then(j.resolve, j.reject).finally(() => { active--; pump(); });
  }
}
function loadImg(url, job, timeout = 45000) {
  return new Promise((res, rej) => {
    const img = new Image();
    job.abort = () => { img.src = ""; rej(new Error("cancelled")); };
    const t = setTimeout(() => { img.src = ""; rej(new Error("timeout")); }, timeout);
    img.onload = () => { clearTimeout(t); (img.decode ? img.decode() : Promise.resolve()).catch(() => {}).then(() => res(img)); };
    img.onerror = () => { clearTimeout(t); rej(new Error("failed")); };
    img.src = url;
  });
}

// ------------------------------------------------------------------ frame sets: one layer, one map area, many times
let shown = null, pending = null;
let wanted = [];                                        // times the display should have, oldest first
let loopOn = false, playing = false, idx = -1, follow = true, animTimer = null;

function viewBox() {
  const b = map.getBounds().pad(PAD), size = map.getSize();
  const P = (lat, lon) => L.CRS.EPSG3857.project(L.latLng(Math.max(-85, Math.min(85, lat)), lon));
  const sw = P(b.getSouth(), Math.max(-180, b.getWest())), ne = P(b.getNorth(), Math.min(180, b.getEast()));
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  let w = size.x * (1 + 2 * PAD) * dpr;
  let h = (w * (ne.y - sw.y)) / (ne.x - sw.x);
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)), 2048 / w, 2048 / h);
  w = Math.max(64, Math.round(w * k)); h = Math.max(64, Math.round(h * k));
  const bounds = L.latLngBounds(L.CRS.EPSG3857.unproject(sw), L.CRS.EPSG3857.unproject(ne));
  return { bbox: [sw.x, sw.y, ne.x, ne.y].map((v) => v.toFixed(0)).join(","), w, h, bounds, zoom: map.getZoom() };
}

function newSet(ws, layer) {
  return { ws, layer, ...viewBox(), frames: new Map(), dead: false };
}
function covers(set) {
  return set && set.zoom === map.getZoom() && set.bounds.contains(map.getBounds());
}
function disposeSet(set) {
  if (!set) return;
  set.dead = true;
  for (const f of set.frames.values()) { f.job && (f.job.cancelled = true, f.job.abort?.()); f.overlay?.remove(); }
  set.frames.clear();
}

function requestFrame(set, time, prio) {
  if (set.frames.has(time)) return;
  let url;
  if (set.ws.startsWith("iem:")) {                   // IEM's RIDGE archive: one image per scan, picked by date and HHMI
    const [, y, mo, d, hh, mi] = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(time);
    url = `${IEM}/cgi-bin/wms/nexrad/ridge.cgi?service=WMS&version=1.1.1&request=GetMap&layers=single-archive&styles=` +
      `&sector=${set.ws.slice(4)}&prod=${set.layer}&year=${y}&month=${mo}&day=${d}&time=${hh}${mi}` +
      `&format=image/png&transparent=true&srs=EPSG:3857&bbox=${set.bbox}&width=${set.w}&height=${set.h}`;
  } else {
    url = `${GEO}/${set.ws}/ows?service=WMS&version=1.3.0&request=GetMap&layers=${set.layer}&styles=&format=image/png` +
      `&transparent=true&crs=EPSG:3857&bbox=${set.bbox}&width=${set.w}&height=${set.h}&time=${encodeURIComponent(time)}`;
  }
  const f = { time, state: "queued", overlay: null, job: null };
  set.frames.set(time, f);
  const attempt = (n) => new Promise((resolve, reject) => {
    const job = { prio, cancelled: false, resolve, reject };
    job.run = () => loadImg(url, job);
    f.job = job;
    enqueue(job);
  }).catch((e) => (n < 1 && !set.dead && e.message !== "cancelled" ? attempt(n + 1) : Promise.reject(e)));
  f.state = "loading";
  track(attempt(0).then((img) => {
    if (!img || set.dead) return;
    f.overlay = L.imageOverlay(img, set.bounds, { pane: "radar", opacity: 0, interactive: false }).addTo(map);
    f.state = "ok";
    settle();
  }, (e) => {
    if (set.dead) return;
    f.state = "err";
    console.warn("radar frame", time, e.message);
    settle();
    throw e;
  })).catch(() => {});
}

function settled(set, times) { return times.every((t) => { const s = set.frames.get(t)?.state; return s === "ok" || s === "err"; }); }

// After any frame arrives: promote the pending set if it's ready, drop frames nobody wants, redraw.
function settle() {
  if (pending) {
    const latest = wanted[wanted.length - 1];
    const ready = loopOn ? settled(pending, wanted) && wanted.some((t) => pending.frames.get(t)?.state === "ok")
      : pending.frames.get(latest)?.state === "ok";
    const hopeless = settled(pending, wanted) && !wanted.some((t) => pending.frames.get(t)?.state === "ok");
    if (ready) { disposeSet(shown); shown = pending; pending = null; }
    else if (hopeless) { disposeSet(pending); pending = null; setStatus("Radar images failed to load", true); }
  }
  if (shown) {
    const keep = new Set(wanted);
    const latestOk = wanted.slice().reverse().find((t) => shown.frames.get(t)?.state === "ok");
    for (const [t, f] of shown.frames) {
      // an unwanted frame goes once something newer is showing (so "latest" never blinks out during refresh)
      if (!keep.has(t) && latestOk && t < latestOk) { f.job && (f.job.cancelled = true); f.overlay?.remove(); shown.frames.delete(t); }
    }
  }
  render();
}

function frameList() {
  return shown ? wanted.filter((t) => shown.frames.get(t)?.state === "ok") : [];
}

function render() {
  const list = frameList();
  if (!list.length) { if (!pending) { updateSlider(list); showTime(null); } return; }   // switching: old picture and time stay up
  if (follow || idx < 0 || idx >= list.length) idx = list.length - 1;
  const t = list[idx];
  for (const [ft, f] of shown.frames) {
    if (!f.overlay) continue;
    const on = ft === t;
    f.overlay.setOpacity(on ? S.opacity : 0);
    const el = f.overlay.getElement();
    if (el) el.style.visibility = on ? "visible" : "hidden";
  }
  updateSlider(list);
  showTime(t);
  updateClouds();
}

// ------------------------------------------------------------------ the main loop: figure out what's needed and ask for it
let syncing = null, syncAgain = false;
async function sync(opts = {}) {
  if (syncing) { syncAgain = true; return syncing; }
  syncing = (async () => {
    const cur = current();
    $("sumProduct").textContent = cur.name;
    $("sumWhere").textContent = cur.where;
    updateLegend(cur);
    let layers;
    try {
      layers = await getTimes(cur, opts.fresh ? 0 : REFRESH_MS - 5000);
    } catch (e) {
      console.warn(e);
      setStatus(S.mode === "site" ? `${S.site} isn't answering` : "NWS radar server isn't answering", true);
      return;
    }
    if (S.mode === "site") {
      if (cur.ws === cur.siteWs) markAvailable(layers);
      else getCaps(cur.siteWs, REFRESH_MS).then(markAvailable, () => {});
    }
    const times = layers.get(cur.layer);
    if (!times?.length) { setStatus(`${cur.name} isn't available ${S.mode === "site" ? `from ${S.site}` : ""}`, true); return; }
    setStatus(null);
    wanted = loopOn ? pickTimes(times, S.loopMin) : [times[times.length - 1]];

    wantClouds();
    const same = (set) => set && set.ws === cur.ws && set.layer === cur.layer;
    let target;
    if (same(shown) && covers(shown)) { target = shown; if (pending) { disposeSet(pending); pending = null; } }
    else if (same(pending) && covers(pending)) target = pending;
    else { disposeSet(pending); pending = target = newSet(cur.ws, cur.layer); if (!shown) { shown = pending; pending = null; } }

    // newest first, so the current picture arrives before the loop's history
    wanted.forEach((t, i) => requestFrame(target, t, 100 + i));
    settle();
  })().finally(() => {
    syncing = null;
    if (syncAgain) { syncAgain = false; sync(); }
  });
  return syncing;
}

// ------------------------------------------------------------------ loop controls
function updateSlider(list) {
  const s = $("frameSlider");
  s.disabled = list.length < 2;
  if (s.disabled) { s.max = 1; s.value = 1; return; }      // one picture: show the thumb at "now"
  s.max = list.length - 1;
  s.value = Math.max(0, Math.min(idx, list.length - 1));
}
const CLOUD_WAIT = 20000;                              // how long the loop holds for its clouds before going on without
let playStart = 0;
function tick() {
  const list = frameList();
  if (!playing) return;
  if (list.length) {
    const next = idx >= list.length - 1 ? 0 : idx + 1;
    // start moving once the radar and clouds for every frame are in, so the two move together from the first step
    const allIn = () => wanted.length > 1 && settled(shown, wanted) && wanted.every((t) => sat.ready(t, false));
    if (S.clouds && sat.canLoop && Date.now() - playStart < CLOUD_WAIT && !allIn()) {
      updateClouds(); animTimer = setTimeout(tick, 200); return;
    }
    follow = false;
    idx = next;
    render();
  }
  animTimer = setTimeout(tick, idx === list.length - 1 ? Math.max(1400, S.speed * 3) : S.speed);
}
function setPlaying(on) {
  playing = on;
  $("btnPlay").textContent = on ? "❚❚" : "▶";
  $("btnPlay").classList.toggle("on", on);
  clearTimeout(animTimer);
  if (on) {
    playStart = Date.now();
    if (!loopOn) { loopOn = true; sync(); } else wantClouds();
    if (S.clouds && !sat.canLoop) toast("Clouds are hidden while the loop plays: only the latest satellite picture is available right now.");
    animTimer = setTimeout(tick, S.speed);
  } else { follow = true; render(); wantClouds(); }
}
$("btnPlay").onclick = () => setPlaying(!playing);
$("frameSlider").oninput = (e) => {
  if (playing) { playing = false; clearTimeout(animTimer); $("btnPlay").textContent = "▶"; $("btnPlay").classList.remove("on"); }
  const was = inHistory();
  idx = +e.target.value; follow = idx >= frameList().length - 1; render();
  if (inHistory() !== was) wantClouds();
};

function showTime(t) {
  if (!t) { $("timeLabel").textContent = "–"; $("ageLabel").textContent = ""; return; }
  const d = new Date(t), mins = Math.round((Date.now() - d) / 60000);
  $("timeLabel").textContent = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  $("ageLabel").textContent = mins < 1 ? "just now" : mins < 120 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  $("ageLabel").classList.toggle("stale", mins > STALE_MIN && idx === frameList().length - 1);
}
setInterval(() => { const l = frameList(); if (l.length) showTime(l[Math.min(idx, l.length - 1)]); }, 30000);

// ------------------------------------------------------------------ status, legend
function setStatus(msg, warn) {
  const el = $("status");
  el.hidden = !msg; el.textContent = msg || ""; el.classList.toggle("warn", !!warn);
}
// NWS's legend images are a fixed 500x30 px: a colour strip (top 10 px) over small labels. Shrunk onto a phone the
// labels are unreadable, so only the strip is shown and the labels are redrawn as text at the same spots
// (measured from the images: x out of 500). Labels that would crowd each other are skipped.
const DBZ = { ticks: [[37, "-20"], [87, "-10"], [137, "0"], [188, "10"], [237, "20"], [287, "30"], [337, "40"], [387, "50"], [437, "60"], [488, "70"]], units: "dBZ" };
const LEGENDS = {
  conus_bref_qcd: DBZ, conus_cref_qcd: DBZ, sr_bref: DBZ,
  conus_neet_v18: { ticks: [[90, "10"], [160, "20"], [232, "30"], [303, "40"], [374, "50"], [446, "60"], [482, "70"]], units: "kft" },
  sr_bvel: { ticks: [[10, "RF"], [32, "-100"], [76, "-80"], [119, "-60"], [162, "-45"], [206, "-20"], [271, "0"], [315, "20"], [358, "45"],
    [402, "60"], [445, "80"], [489, "100"]], units: "kt" },
  boha: { ticks: [[39, "0"], [66, ".1"], [92, ".25"], [118, ".5"], [144, ".75"], [171, "1"], [197, "1.25"], [224, "1.5"], [250, "1.75"], [276, "2"],
    [302, "2.5"], [328, "3"], [355, "3.5"], [381, "4"], [407, "5"], [434, "6"], [460, "7"], [486, "8"]], units: "in" },
  bdsa: { ticks: [[12, "0"], [39, ".1"], [66, ".3"], [92, ".6"], [118, "1"], [144, "1.5"], [171, "2"], [197, "2.5"], [223, "3"], [250, "4"],
    [276, "5"], [302, "6"], [329, "7"], [355, "8"], [381, "9"], [408, "10"], [434, "12"], [460, "13"], [486, "15"]], units: "in" },
  // IEM's storm-relative velocity: no legend image, so a plain inbound/outbound scale (green toward the radar, red away)
  N0S: { gradient: "linear-gradient(90deg, #7a2f8f 0 7%, #02fc02 7%, #01e401 20%, #018d01 40%, #6e8a6e 50%, #8a6e6e 54%, #890000 64%, #e40000 86%, #fc0000)",
    ticks: [[17, "RF"], [110, "◀ toward radar"], [440, "away ▶"]], units: "" },
  conus_pcpn_typ: { cat: true, ticks: [[36, "WS"], [106, "S"], [178, "C"], [250, "H"], [321, "CS"], [392, "ST"], [463, "CT"]],
    key: [["WS", "Warm stratiform rain"], ["S", "Snow"], ["C", "Convective rain"], ["H", "Hail"], ["CS", "Cool stratiform rain"],
      ["ST", "Tropical stratiform rain"], ["CT", "Tropical convective rain"]] },
  bdhc: { cat: true, ticks: [[18, "BI"], [54, "GC"], [90, "IC"], [125, "DS"], [160, "WS"], [196, "RA"], [232, "HR"], [268, "BD"], [303, "GR"],
    [340, "HA"], [374, "LH"], [410, "GH"], [446, "UK"], [482, "RF"]],
    key: [["BI", "Biological (birds, insects)"], ["GC", "Ground clutter"], ["IC", "Ice crystals"], ["DS", "Dry snow"], ["WS", "Wet snow"],
      ["RA", "Light/moderate rain"], ["HR", "Heavy rain"], ["BD", "Big drops"], ["GR", "Graupel"], ["HA", "Hail mixed with rain"],
      ["LH", "Large hail"], ["GH", "Giant hail"], ["UK", "Unknown"], ["RF", "Range folded (no data)"]] },
};
let legendKey = null;
function updateLegend(cur) {
  const def = LEGENDS[cur.legend];
  const src = def?.gradient || `url("${GEO}/${cur.ws}/ows?service=WMS&version=1.3.0&request=GetLegendGraphic&format=image/png&layer=${cur.layer}")`;
  const lg = $("legend"), strip = lg.querySelector(".strip");
  if (strip.dataset.src !== src) { strip.dataset.src = src; strip.style.backgroundImage = src; }
  lg.classList.toggle("cat", !!def?.cat);
  $("units").textContent = def?.units || "";
  legendKey = def?.key ? { name: cur.name, key: def.key } : null;
  const ticks = lg.querySelector(".ticks"), w = ticks.clientWidth || 200;
  let last = -1e9, html = "";
  for (const [x, label] of def?.ticks || []) {
    const px = (x / 500) * w, need = 6 + label.length * 6;     // rough label width at 10 px
    if (px - last < need) continue;
    last = px;
    html += `<span style="left:${((x / 500) * 100).toFixed(2)}%">${label}</span>`;
  }
  ticks.innerHTML = html;
}
$("legend").onclick = () => {
  if (!legendKey) return;
  showSheet(legendKey.name);
  $("sheetBody").innerHTML = `<div class="al" style="--c:#4cc46a"><div class="body" style="padding-top:10px">` +
    legendKey.key.map(([k, v]) => `<div><strong>${k}</strong> &nbsp;${v}</div>`).join("") + `</div></div>`;
};
window.addEventListener("resize", () => updateLegend(current()));

// scale bar: a round number of miles, at most ~80 px long, measured across the middle of the map
function updateScale() {
  const y = map.getSize().y / 2, mPerPx = map.distance(map.containerPointToLatLng([0, y]), map.containerPointToLatLng([100, y])) / 100;
  const maxMi = (80 * mPerPx) / 1609.344;
  const p = 10 ** Math.floor(Math.log10(maxMi)), d = maxMi / p;
  const mi = (d >= 5 ? 5 : d >= 2 ? 2 : 1) * p;
  $("scale").querySelector(".sbar").style.width = `${Math.round((mi * 1609.344) / mPerPx)}px`;
  $("scale").querySelector(".slabel").textContent = `${mi >= 1 ? mi : mi.toFixed(1)} mi`;
}
map.on("zoomend moveend", updateScale);
updateScale();

// ------------------------------------------------------------------ alerts
const alerts = createAlerts(map, {
  onChange: updateAlertCount,
  onStatus: (m) => { if (m) setStatus(m, true); },
});
function updateAlertCount() {
  const n = S.alerts === "off" ? 0 : alerts.inView(map.getBounds()).length;
  $("alertCount").hidden = n === 0;
  $("alertCount").textContent = n > 99 ? "99+" : n;
}
// the sheet at the bottom: alerts, the color legend, or a tapped spot's forecast
let spot = null;                                       // the tapped spot: its pin, and a way to cancel its lookup
function clearSpot() { spot?.pin.remove(); spot?.ctl.abort(); spot = null; }
function hideSheet() { clearSpot(); $("sheet").hidden = true; }
function showSheet(title) {
  clearSpot();
  $("sheetTitle").textContent = title;
  $("sheet").hidden = false; $("panel").hidden = true;
  $("sheet").scrollTop = 0;
}
function openSheet(title, list, openFirst) {
  showSheet(title);
  renderAlertList($("sheetBody"), list, openFirst);
}
$("btnSheetClose").onclick = hideSheet;
$("btnAlerts").onclick = () => {
  if (!$("sheet").hidden) { hideSheet(); return; }
  if (S.alerts === "off") { openSheet("Alerts", [], false); $("sheetBody").innerHTML = `<div class="empty">Alerts are turned off. Turn them on in the settings panel.</div>`; return; }
  const list = alerts.inView(map.getBounds());
  openSheet(`${list.length} alert${list.length === 1 ? "" : "s"} in view`, list, list.length === 1);
};
// Alerts at the tapped spot, folded up, with its forecast under them.
function openSpot(latlng) {
  const hits = S.alerts === "off" ? [] : alerts.at(latlng);
  showSheet("Forecast");
  const ctl = new AbortController(), body = $("sheetBody");
  spot = { ctl, pin: L.marker(latlng, { icon: L.divIcon({ className: "spotPin", iconSize: [18, 18], iconAnchor: [9, 22] }), interactive: false }).addTo(map) };
  body.innerHTML = `<div class="here"></div><div class="fcst"></div>`;
  if (hits.length) renderAlertList(body.querySelector(".here"), hits, false);
  showForecast(body.querySelector(".fcst"), latlng, ctl.signal, (place) => { $("sheetTitle").textContent = place; });
}
function onTap(latlng) {
  if (S.tapForecast) { if ($("sheet").hidden) openSpot(latlng); else hideSheet(); return; }
  const hits = S.alerts === "off" ? [] : alerts.at(latlng);
  if (hits.length) openSheet(hits.length === 1 ? "Alert here" : `${hits.length} alerts here`, hits, hits.length === 1);
  else hideSheet();
}
// a double-tap zooms, so a tap waits a moment to see whether a second one follows
let tapTimer = null;
map.on("click", (e) => {
  clearTimeout(tapTimer);
  if (!$("panel").hidden) { $("panel").hidden = true; return; }
  tapTimer = setTimeout(() => onTap(e.latlng), 280);
});
map.on("dblclick", () => clearTimeout(tapTimer));

// ------------------------------------------------------------------ my location
let me = null;
const REGION_M = 520000;                               // regional view: a square about 320 miles across
const regional = (ll) => map.fitBounds(L.latLng(ll).toBounds(REGION_M));
function locate(then, quiet) {
  if (!navigator.geolocation) { if (!quiet) setStatus("Location isn't available in this browser", true); return; }
  $("btnLocate").classList.add("active");
  navigator.geolocation.getCurrentPosition((p) => {
    const ll = [p.coords.latitude, p.coords.longitude];
    me?.remove();
    me = L.marker(ll, { icon: L.divIcon({ className: "", html: '<div class="myDot"></div>', iconSize: [16, 16] }), interactive: false }).addTo(map);
    then ? then(ll) : map.getZoom() < 7 ? regional(ll) : map.panTo(ll);
  }, (err) => { $("btnLocate").classList.remove("active"); if (!quiet) setStatus(`Location: ${err.message}`, true); then?.(null); },
  { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
}
$("btnLocate").onclick = () => locate();
// the MK logo: hover shows its line on a computer; on a phone the first tap shows it for a few seconds
let brandTimer = null;
$("brand").onclick = (e) => {
  if (e.target.closest(".tip")) return;                 // tapping the line itself follows its link
  $("brand").classList.add("show"); clearTimeout(brandTimer);
  brandTimer = setTimeout(() => $("brand").classList.remove("show"), 3500);
};
$("btnNearest").onclick = () => locate((ll) => {
  S.mode = "site"; S.site = nearestSite(ll[0], ll[1]); save(); syncUI(); drawSites();
  if (ll) { map.getZoom() < 7 ? regional(ll) : map.panTo(ll); sync(); }
});

// ------------------------------------------------------------------ settings panel
function fillProducts() {
  const list = S.mode === "site" ? SITE : NATIONAL, val = S.mode === "site" ? S.siteProduct : S.natProduct;
  $("selProduct").innerHTML = list.map(([k, n]) => `<option value="${k}">${n}</option>`).join("");
  $("selProduct").value = val;
}
function markAvailable(layers) {
  const ws = S.site.toLowerCase();
  for (const o of $("selProduct").options) {
    const ok = o.value.startsWith("iem:") || layers.has(`${ws}_${o.value}`);
    o.disabled = !ok; o.textContent = SITE.find((x) => x[0] === o.value)[1] + (ok ? "" : " (not offered here)");
  }
}
function syncUI() {
  $("selMode").value = S.mode;
  $("rowSite").hidden = S.mode !== "site";
  if (S.site) $("selSite").value = S.site;
  fillProducts();
  $("rngOpacity").value = Math.round(S.opacity * 100); $("opVal").textContent = `${Math.round(S.opacity * 100)}%`;
  $("selLoop").value = S.loopMin; $("selSpeed").value = S.speed; $("selAlerts").value = S.alerts; $("selBase").value = S.base;
  $("chkClouds").checked = S.clouds; $("satOpts").hidden = !S.clouds; $("selSat").value = S.satKind;
  $("rngSatOp").value = Math.round(S.satOpacity * 100); $("satOpVal").textContent = `${Math.round(S.satOpacity * 100)}%`;
  $("chkForecast").checked = S.tapForecast; $("chkLines").checked = S.lines; $("chkSites").checked = S.sites; $("chkStartHere").checked = S.startHere;
}
$("btnPanel").onclick = () => { $("panel").hidden = !$("panel").hidden; hideSheet(); };
$("btnPanelClose").onclick = () => { $("panel").hidden = true; };
$("selMode").onchange = (e) => {
  S.mode = e.target.value;
  if (S.mode === "site" && !S.site) { const c = map.getCenter(); S.site = nearestSite(c.lat, c.lng); }
  save(); syncUI(); drawSites(); sync();
};
$("selSite").onchange = (e) => {
  S.site = e.target.value; save(); syncUI(); drawSites();
  const s = SITES.find((x) => x[0] === S.site);
  if (s && !map.getBounds().contains([s[3], s[4]])) map.setView([s[3], s[4]], Math.max(map.getZoom(), 7));
  sync();
};
$("selProduct").onchange = (e) => { if (S.mode === "site") S.siteProduct = e.target.value; else S.natProduct = e.target.value; save(); sync(); };
$("rngOpacity").oninput = (e) => { S.opacity = +e.target.value / 100; $("opVal").textContent = `${e.target.value}%`; save(); render(); };
$("selLoop").onchange = (e) => { S.loopMin = +e.target.value; save(); if (loopOn) sync(); };
$("selSpeed").onchange = (e) => { S.speed = +e.target.value; save(); };
$("selAlerts").onchange = (e) => { S.alerts = e.target.value; save(); alerts.setMode(S.alerts); };
$("selBase").onchange = (e) => { S.base = e.target.value; save(); setBase(); };
const applyClouds = () => { playStart = Date.now(); sat.set(S.clouds ? S.satKind : "off"); wantClouds(); updateClouds(); };
$("chkClouds").onchange = (e) => { S.clouds = e.target.checked; save(); syncUI(); applyClouds(); };
$("selSat").onchange = (e) => { S.satKind = e.target.value; save(); applyClouds(); };
$("rngSatOp").oninput = (e) => { S.satOpacity = +e.target.value / 100; $("satOpVal").textContent = `${e.target.value}%`; save(); sat.setOpacity(S.satOpacity); };
$("chkForecast").onchange = (e) => { S.tapForecast = e.target.checked; save(); };
$("chkLines").onchange = (e) => { S.lines = e.target.checked; save(); drawLines(); };
$("chkSites").onchange = (e) => { S.sites = e.target.checked; save(); drawSites(); };
$("chkStartHere").onchange = (e) => { S.startHere = e.target.checked; save(); };

// ------------------------------------------------------------------ keeping it fresh
let moveTimer = null;
map.on("moveend", () => {
  const c = map.getCenter(); S.view = [+c.lat.toFixed(3), +c.lng.toFixed(3), map.getZoom()]; save();
  updateAlertCount();
  clearTimeout(moveTimer); moveTimer = setTimeout(() => sync(), 350);
});
let lastRefresh = Date.now();
function refreshAll(force) {
  lastRefresh = Date.now();
  sync({ fresh: force });
  wantClouds();
  if (S.alerts !== "off") alerts.refresh(force);
}
setInterval(() => { if (!document.hidden) refreshAll(false); }, REFRESH_MS);
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastRefresh > 45000) refreshAll(true); });
window.addEventListener("online", () => { setStatus(null); refreshAll(true); });
window.addEventListener("offline", () => setStatus("Offline", true));

// ------------------------------------------------------------------ start
(async () => {
  setBase();
  $("selSat").innerHTML =
    Object.entries(SAT_KINDS).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("");
  applyClouds();
  try { SITES = await (await fetch("data/sites.json")).json(); } catch { SITES = []; }
  SITES.sort((a, b) => (a[2] + a[1]).localeCompare(b[2] + b[1]));
  $("selSite").innerHTML = SITES.map(([id, n, st]) => `<option value="${id}">${st} · ${n} (${id})</option>`).join("");
  if (S.mode === "site" && !S.site) S.mode = "national";
  syncUI(); drawSites(); lastLabelZoom = labelTier();
  if (!navigator.onLine) setStatus("Offline", true);
  if (S.startHere) {
    // open on where you are, at a regional zoom. Wait a moment for the fix before asking for radar, so the
    // first pictures are of the right place; a late fix still moves the map (and the radar follows).
    await new Promise((done) => {
      const t = setTimeout(done, 4000);
      locate((ll) => { if (ll) regional(ll); clearTimeout(t); done(); }, true);
    });
  }
  sync();
  alerts.setMode(S.alerts);
})();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
