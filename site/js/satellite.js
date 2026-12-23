// Satellite cloud imagery under the radar, still or moving with the radar loop.
//
// Main source: the University of Wisconsin's SSEC RealEarth (realearth.ssec.wisc.edu). GOES-East pictures of the lower
// 48 as map tiles, a new one every 5 minutes, usually 5-10 minutes old, with a week of history, so every radar frame
// can be paired with the cloud picture nearest to it in time. No key needed, but each visitor gets 500 megapixels a day
// before its pictures come back watermarked: see "allowance" below.
//
// Stand-ins when RealEarth isn't answering (latest picture only, so they can't loop):
//  - infrared and visible: Iowa State's IEM (mesonet.agron.iastate.edu), ~5 minutes old
//  - GeoColor: NASA GIBS (gibs.earthdata.nasa.gov), 40-80 minutes old
//
// Changing pictures never blanks the map: whatever is showing stays until the next one has fully loaded.

const IEM = "https://mesonet.agron.iastate.edu";
const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";
const RE = "https://realearth.ssec.wisc.edu";
const G = "G19-ABI-CONUS-";

// max: the deepest zoom worth asking for. The infrared-based pictures are 2 km per pixel, so zoom 6 already has all
// their detail; visible and GeoColor are sharper.
// heavy: colour pictures are ~6x the download of a grey one, so while looping they're fetched at half detail.
export const SAT_KINDS = {
  ir: { name: "Infrared clouds", short: "Infrared clouds", re: G + "BAND13", max: 6, clouds: "re",
    still: { iem: "conus_ch13", json: "channel13/GOES-19_C13.json", clouds: "iem" } },
  vis: { name: "Visible (daytime)", short: "Visible clouds", re: G + "BAND02", max: 7,
    still: { iem: "conus_ch02", json: "channel02/GOES-19_C02.json" } },
  phase: { name: "Cloud phase / Night microphysics", short: "Cloud phase / Night microphysics",
    re: G + "cloud-phase", night: G + "night-microphysics", max: 6, heavy: true },
  dust: { name: "Dust RGB", short: "Dust RGB", re: G + "dust", max: 6, heavy: true },
  geocolor: { name: "GeoColor", short: "GeoColor clouds", re: G + "geo-color", max: 7, heavy: true,
    still: { gibs: "GOES-East_ABI_GeoColor", matrix: "GoogleMapsCompatible_Level7" } },
};
// Colour keys. The RGB ones are from the official quick guides: NOAA/NASA SPoRT (Night Microphysics, Dust) and
// EUMETrain (Cloud Phase); the hex values are read off their swatches. A key row is [colour, label] where colour
// may be a CSS gradient.
export const SAT_KEYS = {
  ir: { title: "Infrared clouds", rows: [
    ["linear-gradient(90deg,transparent,#8a8f96)", "Clear, or low warm cloud (map shows through)"],
    ["#c8ccd2", "Mid-level cloud"], ["#ffffff", "High, cold cloud tops (storms)"]] },
  vis: { title: "Visible", rows: [["linear-gradient(90deg,#000,#fff)", "Brighter = thicker cloud (or snow)"],
    ["#000", "Black after dark: daytime only"]] },
  geocolor: { title: "GeoColor", rows: [["linear-gradient(90deg,#2d5a2a,#c8b48a,#fff)", "Day: true colour"],
    ["#5a7ab8", "Night: low cloud (blue tint)"], ["#e8e8e8", "Night: high cloud"], ["#f0c060", "Night: city lights"]] },
  "G19-ABI-CONUS-night-microphysics": { title: "Night microphysics", rows: [
    ["#9db7b4", "Fog (dull aqua to grey)"], ["#6fe0d2", "Very low, warm cloud"], ["#bdf06e", "Low, cool cloud"],
    ["#d8e68a", "Mid water cloud"], ["#a8865a", "Mid, thick water/ice cloud"], ["#7a1414", "High, thick cloud"],
    ["repeating-linear-gradient(90deg,#a01818 0 3px,#e8d040 3px 5px)", "High, very cold cloud (noisy)"],
    ["#1c2a8c", "High, thin ice cloud"], ["#6a2a8a", "High, very thin ice cloud"], ["#15101c", "High, thin cloud"],
    ["#d98aa0", "Clear ground (varies)"]] },
  "G19-ABI-CONUS-cloud-phase": { title: "Cloud phase (daytime)", rows: [
    ["#4a6fe0", "Thick ice cloud, large particles"], ["#80e0f0", "Thick ice cloud, small particles"],
    ["#7a9070", "Thin ice cloud"], ["#fbe3b5", "Thick water cloud, small drops"], ["#f2a2c6", "Thick water cloud, larger drops"],
    ["#9a4ab8", "Very large drops / mixed phase"], ["#4a2414", "Land (no snow)"], ["#000", "Sea"],
    ["#2a2ab0", "Snow or sea ice"], ["#f0d020", "Desert"]] },
  "G19-ABI-CONUS-dust": { title: "Dust", rows: [
    ["#f040b0", "Dust (day). At night, low dust turns purple"], ["#c8a0e8", "Low water cloud"], ["#a07838", "Mid, thick cloud"],
    ["#3a6a2a", "Mid, thin cloud"], ["#7a1010", "Cold, thick cloud"], ["#000", "High, thin ice cloud"],
    ["#2a30d0", "Very thin cloud over warm ground"], ["#c0dcf8", "Desert surface (day)"]] },
};

const ATTR = {
  iem: 'Satellite: NOAA GOES via <a href="https://mesonet.agron.iastate.edu/">IEM</a>',
  gibs: 'Satellite: NOAA GOES via <a href="https://earthdata.nasa.gov/gibs">NASA GIBS</a>',
  re: 'Satellite: NOAA GOES via <a href="https://realearth.ssec.wisc.edu/">SSEC RealEarth</a>',
};
const MIN = 60000;
const MATCH = 15 * MIN;              // a radar frame with no cloud picture this close in time shows none
const TIMES_AGE = 55000;             // how long a list of picture times is good for
const RETRY_RE = 5 * MIN;            // after RealEarth fails, use the stand-in this long before trying again
const LOAD_LIMIT = 30000;            // stop counting a picture in the loading bar after this
const AREA = [[8, -160], [60, -45]]; // what the GOES-East CONUS picture covers, roughly: no tiles asked for outside it

const getJson = (url) => fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) }).then((r) => {
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
});

// ------------------------------------------------------------------ RealEarth's daily allowance
// 500 megapixels per visitor per rolling 24 hours. This counts what the app asks for (tiles fetched once and then
// reused by the browser count once) and stops short of it: loops end and the stand-ins take over.
const ALLOWANCE = 450, USE_KEY = "nwsradar.re";
const seen = new Set();
let use = {};
try { use = JSON.parse(localStorage.getItem(USE_KEY)) || {}; } catch { /* start from zero */ }
const hour = () => Math.floor(Date.now() / 3600e3);
function countTile(url) {
  if (seen.has(url)) return;
  seen.add(url);
  use[hour()] = (use[hour()] || 0) + 0.065536;           // 256 x 256
}
function overAllowance() {
  let sum = 0;
  for (const h of Object.keys(use)) { if (+h < hour() - 24) delete use[h]; else sum += use[h]; }
  return sum > ALLOWANCE;
}
const saveUse = () => { try { localStorage.setItem(USE_KEY, JSON.stringify(use)); } catch { /* private window */ } };

// ------------------------------------------------------------------ picture times
// Sun height (degrees) at a place and time: close enough to tell day from night.
function sunElevation(lat, lon, d) {
  const rad = Math.PI / 180, day = (d - Date.UTC(d.getUTCFullYear(), 0, 1)) / 864e5;
  const decl = -23.44 * Math.cos(2 * Math.PI * (day + 10) / 365);
  const hourAngle = ((d.getUTCHours() + d.getUTCMinutes() / 60) * 15 + lon - 180);
  const s = Math.sin(lat * rad) * Math.sin(decl * rad) + Math.cos(lat * rad) * Math.cos(decl * rad) * Math.cos(hourAngle * rad);
  return Math.asin(s) / rad;
}

// RealEarth's times for a product, oldest first: [{ stamp: "20261221.081618", ms }]
const lists = new Map();
function reTimes(product) {
  const c = lists.get(product);
  if (c && Date.now() - c.at < TIMES_AGE) return c.promise;
  const promise = getJson(`${RE}/api/times?products=${product}`).then((j) => {
    const out = (j[product] || []).slice(-300).map((v) => ({ stamp: v,
      ms: Date.UTC(+v.slice(0, 4), v.slice(4, 6) - 1, +v.slice(6, 8), +v.slice(9, 11), +v.slice(11, 13), +v.slice(13, 15)) }));
    if (!out.length) throw new Error("no times");
    return out;
  });
  lists.set(product, { at: Date.now(), promise });
  promise.catch(() => { if (lists.get(product)?.promise === promise) lists.delete(product); });
  return promise;
}
const nearest = (list, ms) => list.reduce((a, b) => (Math.abs(b.ms - ms) < Math.abs(a.ms - ms) ? b : a));

// the stand-in's newest picture: { stamp, ms }
async function stillTime(s) {
  if (s.json) {
    const stamp = (await getJson(`${IEM}/data/gis/images/GOES/conus/${s.json}`)).meta.valid;
    return { stamp, ms: Date.parse(stamp) };
  }
  // GIBS "describe domains": the list of times it has in a window, as ranges; the last range's end is the newest
  const now = new Date(), from = new Date(now - 6 * 3600e3), iso = (d) => d.toISOString().slice(0, 19) + "Z";
  const txt = await (await fetch(`${GIBS}/1.0.0/${s.gibs}/default/${s.matrix}/all/${iso(from)}--${iso(now)}.xml`,
    { signal: AbortSignal.timeout(15000) })).text();
  const stamp = (/<Domain>([^<]*)<\/Domain>/.exec(txt)?.[1] || "").split(",").pop().split("/")[1];
  if (!stamp) throw new Error("no times");
  return { stamp, ms: Date.parse(stamp) };
}

// ------------------------------------------------------------------ drawing
// Infrared redrawn as "clouds only": the colder the cloud the whiter and more solid, and warm ground fades out so the
// basemap shows through. RealEarth's infrared is plain grey, brighter = colder. Iowa State's is grey for warm and
// coloured for cold, and those colours fight the radar's.
const REDRAW = {
  re(p) {
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const k = Math.max(0, Math.min(1, (p[i] - 102) / 50));
      p[i] = p[i + 1] = p[i + 2] = 180 + 75 * k; p[i + 3] = 245 * k;
    }
  },
  iem(p) {
    for (let i = 0; i < p.length; i += 4) {
      if (!p[i + 3]) continue;
      const hi = Math.max(p[i], p[i + 1], p[i + 2]), lo = Math.min(p[i], p[i + 1], p[i + 2]);
      let v, a;
      if (hi - lo > 24) { v = 255; a = 245; }                            // coloured = coldest tops
      else { v = Math.min(255, hi * 1.08); a = Math.max(0, Math.min(1, (hi - 132) / 75)) * 235; }
      p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = a;
    }
  },
};

// Map tiles from any of the sources: urlOf(coords, layer) gives the address, redraw (optional) recolours the pixels.
// A tile that fails is asked for once more.
const Tiles = L.GridLayer.extend({
  createTile(coords, done) {
    const { urlOf, redraw, tileSize: n } = this.options, url = urlOf(coords, this);
    const img = new Image(n, n), el = redraw ? document.createElement("canvas") : img;
    if (redraw) { el.width = el.height = n; img.crossOrigin = "anonymous"; } else img.alt = "";
    el._img = img;
    let tries = 0;
    img.onload = () => {
      if (redraw) {
        const g = el.getContext("2d", { willReadFrequently: true });
        g.drawImage(img, 0, 0, n, n);
        const d = g.getImageData(0, 0, n, n);
        redraw(d.data); g.putImageData(d, 0, 0);
      }
      done(null, el);
    };
    img.onerror = () => { if (tries++) done(new Error("satellite tile"), el); else setTimeout(() => { if (img.onerror) img.src = url; }, 1500); };
    img.src = url;
    return el;
  },
});

/**
 * onChange() is called whenever a picture arrives, or the source changes: the app then calls show() again.
 *   set(kind)          which picture type, or "off"; follow with want()
 *   want(times)        radar frame times (ISO) to have clouds for, or null for just the latest
 *   show(time, last)   put up the cloud picture for that radar frame (last: it's the newest one)
 *   ready(time, last)  is that picture in (or known not to exist)?
 */
export function createSatellite(map, { track, pane, onChange }) {
  let kind = "off", opacity = 0.7, times = null, serial = 0;
  let still = false;                 // showing a stand-in, which has no history
  let reDownUntil = 0;
  const frames = new Map();          // key -> { key, product, ms, layer, state: loading | ok | err }
  let plan = new Map();              // radar time -> frame key (null: no cloud picture near that time)
  let latestKey = null, shownKey = null;

  const productAt = (k, ms) => {     // the cloud phase / night microphysics pair goes by the sun at the middle of the map
    if (!k.night) return k.re;
    const c = map.getCenter();
    return sunElevation(c.lat, c.lng, new Date(ms)) > 0 ? k.re : k.night;
  };

  function addFrame(key, product, t, opts) {
    if (frames.has(key)) { frames.get(key).stale = false; return; }
    const f = { key, product, ms: t.ms, state: "loading", layer: null };
    frames.set(key, f);
    let bad = 0, good = 0, finish = null;
    const layer = f.layer = new Tiles({ pane, opacity, tileSize: 256, maxZoom: 19, keepBuffer: 1, updateWhenIdle: true,
      updateWhenZooming: false, ...opts });
    const settle = () => {
      finish?.(); finish = null; saveUse();
      if (!frames.has(key)) return;
      if (f.state === "loading") f.state = bad && !good ? "err" : "ok";
      // nothing from RealEarth at all (not just one late picture): go to the stand-in
      if (f.state === "err" && key === latestKey && !still && !newest() && Date.now() >= reDownUntil) { reDownUntil = Date.now() + RETRY_RE; update(); }
      onChange();
    };
    layer.on("loading", () => {
      if (finish) return;
      const t0 = setTimeout(() => finish?.(), LOAD_LIMIT);
      track(new Promise((res) => (finish = () => { clearTimeout(t0); res(); })));
    });
    layer.on("tileload", () => good++);
    layer.on("tileerror", () => bad++);
    layer.on("load", settle);
    layer.on("tileunload", ({ tile: { _img: i } }) => {   // not needed any more: stop the download if it's still going
      i.onload = i.onerror = null;
      if (!i.complete) i.src = "";
    });
    layer.addTo(map);
    layer.getContainer().style.visibility = "hidden";
    if (!layer.isLoading()) settle();                     // nothing to load here (outside the satellite's area)
    f.drop = () => { frames.delete(key); finish?.(); finish = null; layer.remove(); };
  }
  function addRE(k, key, product, t, half) {
    const path = t.stamp.replace(".", "/"), dz = half ? 1 : 0;   // half detail: tiles from one zoom level up, drawn double size
    addFrame(key, product, t, { maxNativeZoom: k.max, tileSize: half ? 512 : 256, bounds: AREA, attribution: ATTR.re, redraw: REDRAW[k.clouds],
      urlOf: (c) => { const u = `${RE}/tiles/${product}/${path}/${c.z - dz}/${c.x}/${c.y}.png`; countTile(u); return u; } });
  }
  function addStill(s, t) {
    const key = `still|${s.iem || s.gibs}|${t.stamp}`;
    if (s.gibs) {
      addFrame(key, null, t, { maxNativeZoom: 7, attribution: ATTR.gibs,
        urlOf: (c) => `${GIBS}/${s.gibs}/default/${t.stamp}/${s.matrix}/${c.z}/${c.y}/${c.x}.png` });
    } else {
      const W = 20037508.342789;
      // "t" is not a WMS parameter: it makes the address change when the picture does, so browsers don't reuse an old one
      addFrame(key, null, t, { tileSize: 512, attribution: ATTR.iem, redraw: REDRAW[s.clouds], urlOf: (c) => {
        const m = (2 * W * 512) / (256 * 2 ** c.z), x = -W + c.x * m, y = W - c.y * m;
        return `${IEM}/cgi-bin/wms/goes_east.cgi?service=WMS&request=GetMap&version=1.1.1&layers=${s.iem}&styles=` +
          `&format=image/png&transparent=true&srs=EPSG:3857&width=512&height=512&t=${encodeURIComponent(t.stamp)}` +
          `&bbox=${x},${y - m},${x + m},${y}`;
      } });
    }
    return key;
  }

  // Work out which pictures are needed and ask for the missing ones, newest first.
  async function update() {
    const my = ++serial, k = SAT_KINDS[kind];
    if (!k) return;
    const over = overAllowance();
    let useRE = !(k.still && (over || Date.now() < reDownUntil));
    if (useRE) {
      try {
        const now = Date.now(), loop = over ? [] : times || [];
        const need = new Set([productAt(k, now), ...loop.map((t) => productAt(k, Date.parse(t)))]);
        const got = new Map(await track(Promise.all([...need].map(async (p) => [p, await reTimes(p)]))));
        if (my !== serial) return;
        const wanted = new Map(), next = new Map();
        const half = !!k.heavy && loop.length > 0 && map.getZoom() <= 7;   // zoomed in further, few tiles are needed anyway
        const add = (product, t) => {
          const key = `${product}|${t.stamp}${half ? "|half" : ""}`;
          wanted.set(key, [product, t]);
          return key;
        };
        const p0 = productAt(k, now);
        latestKey = add(p0, got.get(p0).at(-1));
        for (const t of [...loop].reverse()) {
          const ms = Date.parse(t), p = productAt(k, ms), n = nearest(got.get(p), ms);
          next.set(t, Math.abs(n.ms - ms) <= MATCH ? add(p, n) : null);
        }
        plan = next; still = false;
        for (const [key, [product, t]] of wanted) addRE(k, key, product, t, half);
        prune(new Set(wanted.keys()));
      } catch (e) {
        if (my !== serial) return;
        console.warn("RealEarth", e);
        reDownUntil = Date.now() + RETRY_RE;
        useRE = false;
      }
    }
    if (!useRE) {
      if (!k.still) { onChange(); return; }               // no stand-in: keep what's there
      try {
        const t = await track(stillTime(k.still));
        if (my !== serial) return;
        still = true; plan = new Map();
        latestKey = addStill(k.still, t);
        prune(new Set([latestKey]));
      } catch (e) { console.warn("satellite", e); }
    }
    if (my === serial) onChange();
  }

  // drop pictures nobody wants, except the one on screen until its replacement is in
  function prune(keep) {
    for (const f of [...frames.values()]) if (!keep.has(f.key)) { if (f.key === shownKey) f.stale = true; else f.drop(); }
  }
  const newest = () => [...frames.values()].filter((f) => f.state === "ok").sort((a, b) => b.ms - a.ms)[0];

  function pick(time, last) {
    const exact = frames.get(last ? latestKey : plan.get(time));
    if (exact?.state === "ok") return exact;
    if (last) return newest();
    if (still || plan.get(time) === null) return null;
    const ms = Date.parse(time);                          // not in yet: the closest one that is
    return [...frames.values()].filter((f) => f.state === "ok" && Math.abs(f.ms - ms) <= MATCH)
      .sort((a, b) => Math.abs(a.ms - ms) - Math.abs(b.ms - ms))[0];
  }

  return {
    set(k) {
      if (k === kind) return;
      kind = k; serial++;
      for (const f of [...frames.values()]) f.drop();
      plan = new Map(); latestKey = shownKey = null; still = false;
    },
    want(list) { times = list; update(); },
    show(time, last) {
      const f = kind === "off" ? null : pick(time, last);
      shownKey = f?.key || null;
      for (const g of [...frames.values()]) {
        if (g !== f && g.stale) { g.drop(); continue; }
        g.layer.getContainer().style.visibility = g === f ? "inherit" : "hidden";
      }
      return !!f;
    },
    ready(time, last) {
      if (kind === "off" || still || overAllowance()) return true;
      if (last) return !!newest() || (Date.now() < reDownUntil && ![...frames.values()].some((f) => f.state === "loading"));
      if (!plan.has(time)) return false;
      const f = frames.get(plan.get(time));
      return !f || f.state !== "loading";
    },
    setOpacity(o) { opacity = o; for (const f of frames.values()) f.layer.setOpacity(o); },
    get canLoop() { return !still && !overAllowance(); },
    get time() { return frames.get(shownKey)?.ms || null; },
    // which colour key applies to what's on screen
    get keyId() { const p = frames.get(shownKey)?.product; return kind === "off" ? null : SAT_KEYS[p] ? p : kind; },
  };
}
