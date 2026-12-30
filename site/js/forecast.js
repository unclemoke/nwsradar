// The NWS text forecast for a tapped spot, from api.weather.gov. Two steps: /points says which forecast office grid
// square the spot is in (and the nearest town), then that square's forecast. Land only: points on open water have a
// marine zone but no forecast here, so those get a link to the marine text forecast instead.

import { track } from "./progress.js";
import { esc, when } from "./alerts.js";

const API = "https://api.weather.gov";
const TIMEOUT_MS = 12000, RETRY_MS = 800;
const WINDS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];

/** JSON at a URL, or null for a 404 (nothing there). The service hiccups now and then, so other failures get one more go. */
async function get(url, signal) {
  for (let tries = 1; ; tries++) {
    const ctl = new AbortController(), stop = () => ctl.abort();
    const timer = setTimeout(stop, TIMEOUT_MS);
    signal.addEventListener("abort", stop);
    try {
      const r = await fetch(url, { headers: { Accept: "application/geo+json" }, signal: ctl.signal });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`forecast: HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (signal.aborted || tries === 2) throw e;
    } finally {
      clearTimeout(timer); signal.removeEventListener("abort", stop);
    }
    await new Promise((res) => setTimeout(res, RETRY_MS));
    if (signal.aborted) throw new Error("forecast: cancelled");
  }
}

function placeName(rel) {
  const p = rel?.properties;
  if (!p?.city) return "";
  const town = `${p.city}, ${p.state}`, mi = Math.round((p.distance?.value || 0) / 1609.344);
  return mi < 1 ? town : `${mi} mi ${WINDS[Math.round((p.bearing?.value || 0) / 22.5) % 16]} of ${town}`;
}

async function load(lat, lon, signal) {
  const pt = (await get(`${API}/points/${lat},${lon}`, signal))?.properties;
  if (!pt) return { kind: "outside" };
  const place = placeName(pt.relativeLocation);
  const fc = pt.forecast && (await get(pt.forecast, signal))?.properties;
  if (!fc) return { kind: "water", place, zone: /\/([A-Z]{2}Z\d{3})$/.exec(pt.forecastZone || "")?.[1] };
  const periods = (fc.periods || []).filter((p) => !(new Date(p.endTime) < Date.now()));   // a late update can still list a past one
  return { kind: "land", place, periods, updated: fc.updateTime };
}

const ext = (href, text) => `<a href="${esc(href)}" target="_blank" rel="noopener">${text}</a>`;
const period = (p) => `<p><strong>${esc(p.name)}</strong> ${esc(p.detailedForecast || p.shortForecast)}</p>`;

/** Fills `el` with the forecast for a spot, a loading line first. onPlace(name) is told the nearest town. */
export async function showForecast(el, latlng, signal, onPlace) {
  const ll = latlng.wrap(), lat = +ll.lat.toFixed(3), lon = +ll.lng.toFixed(3);
  el.innerHTML = `<div class="empty">Getting the forecast…</div>`;
  // a cancelled lookup isn't a failure, so it mustn't turn the loading bar amber
  const f = await track(load(lat, lon, signal).catch((e) => { if (signal.aborted) return null; throw e; })).catch((e) => { console.warn(e); return { kind: "failed" }; });
  if (!f || signal.aborted) return;
  if (f.place) onPlace(f.place);
  if (f.kind === "land" && f.periods.length) {
    el.innerHTML = f.periods.slice(0, 2).map(period).join("") +
      (f.periods.length > 2 ? `<details><summary>Rest of the week</summary>${f.periods.slice(2).map(period).join("")}</details>` : "") +
      `<p class="fine">Updated ${esc(when(f.updated))} · ${ext(`https://forecast.weather.gov/MapClick.php?lat=${lat}&lon=${lon}`, "More at weather.gov")}</p>`;
  } else if (f.kind === "water") {
    el.innerHTML = `<div class="empty">No land forecast for this spot.${f.zone ? ` ${ext(`https://forecast.weather.gov/shmrn.php?mz=${f.zone.toLowerCase()}`, "Marine forecast at weather.gov")}` : ""}</div>`;
  } else if (f.kind === "outside") {
    el.innerHTML = `<div class="empty">No forecast here. The National Weather Service only covers the US and its territories.</div>`;
  } else {
    el.innerHTML = `<div class="empty">Couldn't get the forecast from the National Weather Service. <button class="retry">Try again</button></div>`;
    el.querySelector(".retry").onclick = () => showForecast(el, latlng, signal, onPlace);
  }
}
