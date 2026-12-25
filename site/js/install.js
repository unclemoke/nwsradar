// "Install as app" popup in the corner, with a Hide button that is remembered, plus the same button in the settings
// panel for anyone who hid the popup. Chrome and Edge say when the site can be installed (not when it already is) and
// hand over their own prompt. iPhones and iPads have no such prompt, so they get a one-line how-to instead.
// Nothing shows when running as the installed app.
// Loaded before app.js so the browser's one-time offer isn't missed while the rest starts up.
const $ = (id) => document.getElementById(id);
const HIDDEN = "nwsradar.hideInstall";
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const asApp = navigator.standalone || matchMedia("(display-mode: standalone)").matches;
let offer = null, hidden = false;
try { hidden = localStorage.getItem(HIDDEN) === "1"; } catch {}

function update() {
  const how = ios && !asApp, can = !!offer && !asApp;
  $("btnInstall").hidden = $("popInstall").hidden = !can;
  $("iosInstall").hidden = $("popIos").hidden = !how;
  $("installPop").hidden = hidden || !(can || how);
}

addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();                       // keep it for our button instead of the browser's own banner
  offer = e;
  update();
});
addEventListener("appinstalled", () => { offer = null; update(); });

$("btnInstall").onclick = $("popInstall").onclick = () => {
  if (offer) offer.prompt();
  offer = null;                             // each offer works once; if declined, the browser may send a new one
  update();
};
$("popHide").onclick = () => {
  hidden = true;
  try { localStorage.setItem(HIDDEN, "1"); } catch {}
  update();
};
update();
