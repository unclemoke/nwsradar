// Top-of-screen loading bar. Anything slow (radar frames, the alert list, zone outlines) goes through track(), which
// counts it in the current batch. The bar fills by finished/started; while something is still out, it creeps a
// little further so it never looks frozen, but it never reaches the end until everything is in. When the batch is
// done the bar fills, fades, and the count starts over. Failures turn it amber for that batch.

const el = document.getElementById("progress");
const bar = el.querySelector(".bar");
let total = 0, done = 0, failed = 0, creep = 0, timer = null, hideTimer = null;
const listeners = new Set();

function draw() {
  if (total === 0) return;
  const base = done / total;
  const room = (1 - base) * 0.85;                        // creep into (never past) 85% of what's left
  const w = done >= total ? 1 : base + room * (1 - Math.exp(-creep / 6));
  bar.style.width = `${Math.max(4, w * 100).toFixed(1)}%`;
  el.classList.toggle("err", failed > 0);
  for (const f of listeners) f({ total, done, failed, busy: done < total });
}

function start() {
  clearTimeout(hideTimer);
  el.classList.add("on");
  if (!timer) timer = setInterval(() => { creep++; draw(); }, 400);
}

function finish() {
  clearInterval(timer); timer = null;
  draw();
  hideTimer = setTimeout(() => {
    el.classList.remove("on");
    setTimeout(() => { if (done >= total) { total = done = failed = creep = 0; bar.style.width = "0"; } }, 450);
  }, 350);
}

/** Count a promise in the loading bar; returns the same promise. */
export function track(promise) {
  if (done >= total) { total = done = failed = creep = 0; }   // last batch is over: this starts a new one
  total++; start(); draw();
  promise.then(() => {}, () => { failed++; }).finally(() => {
    done++; creep = 0;
    if (done >= total) finish(); else draw();
  });
  return promise;
}

export function onProgress(f) { listeners.add(f); }
