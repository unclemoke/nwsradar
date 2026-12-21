// Satellite cloud imagery under the radar.
//
// Two sources, both free, keyless and open to any website:
//  - Iowa State's IEM (mesonet.agron.iastate.edu) redraws the GOES-East CONUS picture every 5 minutes and serves it
//    as a map service, so its infrared and visible images are only minutes old. It keeps only the latest picture.
//  - NASA GIBS (gibs.earthdata.nasa.gov) has GOES-East GeoColor as map tiles, but it runs 40-80 minutes behind.
//
// Changing the picture never blanks it: the new one loads underneath and the old one is removed once it's in.

const IEM = "https://mesonet.agron.iastate.edu";
const GIBS = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";

export const SAT_KINDS = {
  ir: { name: "Infrared (live)", short: "Infrared clouds", iem: "conus_ch13", clouds: true, json: "channel13/GOES-19_C13.json" },
  vis: { name: "Visible (live, daytime)", short: "Visible clouds", iem: "conus_ch02", json: "channel02/GOES-19_C02.json" },
  geocolor: { name: "GeoColor (NASA, ~1 hr old)", short: "GeoColor clouds", gibs: "GOES-East_ABI_GeoColor", matrix: "GoogleMapsCompatible_Level7", max: 7 },
};
const ATTR = {
  iem: 'Satellite: NOAA GOES via <a href="https://mesonet.agron.iastate.edu/">IEM</a>',
  gibs: 'Satellite: NOAA GOES via <a href="https://earthdata.nasa.gov/gibs">NASA GIBS</a>',
};

async function latestTime(k) {
  if (k.json) {
    const j = await (await fetch(`${IEM}/data/gis/images/GOES/conus/${k.json}`, { cache: "no-store" })).json();
    return j.meta.valid;
  }
  // GIBS "describe domains": the list of times it has in a window, as ranges; the last range's end is the newest
  const now = new Date(), from = new Date(now - 6 * 3600e3);
  const iso = (d) => d.toISOString().slice(0, 19) + "Z";
  const txt = await (await fetch(`${GIBS}/1.0.0/${k.gibs}/default/${k.matrix}/all/${iso(from)}--${iso(now)}.xml`)).text();
  const dom = /<Domain>([^<]*)<\/Domain>/.exec(txt)?.[1] || "";
  const last = dom.split(",").pop().split("/");
  return last.length > 1 ? last[1] : last[0];
}

export function createSatellite(map, { track, pane, onTime }) {
  let kind = "off", opacity = 0.7, layer = null, time = null, gen = 0;

  function makeLayer(k, t) {
    if (k.iem) {
      const url = `${IEM}/cgi-bin/wms/goes_east.cgi?service=WMS&request=GetMap&version=1.1.1&layers=${k.iem}` +
        `&styles=&format=image/png&transparent=true&srs=EPSG:3857&width=512&height=512&t=${encodeURIComponent(t || "")}`;
      // "t" is not a WMS parameter: it only makes the URL change when the picture does, so browsers don't reuse
      // an old one
      return k.clouds ? cloudLayer(url) : L.tileLayer.wms(url.split("?")[0], {
        layers: k.iem, format: "image/png", transparent: true, version: "1.1.1", tileSize: 512,
        t: t || "", pane, opacity, attribution: ATTR.iem, maxZoom: 19,
      });
    }
    const stamp = t ? `${t}/` : "";
    return L.tileLayer(`${GIBS}/${k.gibs}/default/${stamp}${k.matrix}/{z}/{y}/{x}.png`, {
      maxNativeZoom: k.max, maxZoom: 19, pane, opacity, attribution: ATTR.gibs,
    });
  }

  // Iowa State's infrared is grey for warm (ground, low cloud) and coloured for the coldest cloud tops, and those
  // colours fight the radar's. Redrawn here as "clouds only": the colder the cloud the whiter and more solid,
  // and bare ground fades out so the basemap shows through.
  function cloudLayer(base) {
    const Layer = L.GridLayer.extend({
      createTile(coords, done) {
        const c = document.createElement("canvas"); c.width = c.height = 512;
        const ts = this.getTileSize(), nw = coords.scaleBy(ts), se = nw.add(ts);
        const crs = map.options.crs, a = crs.project(map.unproject(nw, coords.z)), b = crs.project(map.unproject(se, coords.z));
        const img = new Image(); img.crossOrigin = "anonymous";
        img.onload = () => {
          const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, 512, 512), p = d.data;
          for (let i = 0; i < p.length; i += 4) {
            if (!p[i + 3]) continue;
            const r = p[i], gr = p[i + 1], bl = p[i + 2], hi = Math.max(r, gr, bl), lo = Math.min(r, gr, bl);
            let v, al;
            if (hi - lo > 24) { v = 255; al = 245; }                     // coloured = coldest tops
            else { v = Math.min(255, hi * 1.08); al = Math.max(0, Math.min(1, (hi - 132) / 75)) * 235; }
            p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = al;
          }
          g.putImageData(d, 0, 0); done(null, c);
        };
        img.onerror = () => done(new Error("satellite tile"), c);
        img.src = `${base}&bbox=${a.x},${b.y},${b.x},${a.y}`;
        return c;
      },
    });
    return new Layer({ tileSize: 512, pane, opacity, attribution: ATTR.iem, maxZoom: 19 });
  }

  // put a new layer in; once its tiles have arrived, take the old one away
  function swapIn(next) {
    const old = layer, my = ++gen;
    layer = next;
    let finish;
    track(new Promise((res) => (finish = res)));
    next.once("load", () => { finish(); if (old && my === gen) old.remove(); });
    next.once("remove", () => finish());
    next.addTo(map);
    // stragglers from an even older layer
    map.eachLayer((l) => { if (l._satLayer && l !== old && l !== next) l.remove(); });
    next._satLayer = true;
  }

  async function update(force) {
    const k = SAT_KINDS[kind];
    if (!k) { gen++; map.eachLayer((l) => l._satLayer && l.remove()); layer = null; time = null; onTime?.(null); return; }
    let t = null;
    try { t = await track(latestTime(k)); } catch { /* no time: show the newest anyway */ }
    if (SAT_KINDS[kind] !== k) return;                       // changed while we were asking
    if (!force && layer && t && t === time) return;           // nothing new
    time = t; onTime?.(t);
    swapIn(makeLayer(k, t));
  }

  return {
    set(k) { if (k === kind) return; kind = k; layer = null; map.eachLayer((l) => l._satLayer && l.remove()); update(true); },
    setOpacity(o) { opacity = o; map.eachLayer((l) => l._satLayer && l.setOpacity(o)); },
    refresh() { if (kind !== "off") update(false); },
    get time() { return time; },
  };
}
