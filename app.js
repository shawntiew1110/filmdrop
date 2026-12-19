import { Renderer, compilePreset, IDENTITY } from "./renderer.js";

const $ = (id) => document.getElementById(id);
const els = {
  start: $("start"), editor: $("editor"), file: $("file"), back: $("back"), save: $("save"), fav: $("fav"),
  name: $("presetName"), cat: $("presetCat"), stage: $("stage"), view: $("view"), flash: $("flash"),
  strength: $("strength"), strengthOut: $("strengthOut"), tabs: $("tabs"), strip: $("strip"),
  toast: $("toast"), busy: $("busy"), busyText: $("busyText"),
};

const THUMB_PX = 152; // thumbnails are drawn at 2x their 76 px CSS size
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const FAV = "fav";   // the Favourites tab's id; the other tabs are category numbers
const FAV_KEY = "filmdrop.favourites";

const state = {
  data: null,
  index: -1,          // -1 = Original, else index into data.presets
  tab: 0,
  favs: loadFavs(),   // preset names, in the order they were starred
  strength: 1,
  image: null,        // decoded full-size photo
  fileName: "photo",
  compiled: new Map(),
  thumbJob: 0,
  pendingShare: null, // a saved file waiting for a second tap (iOS share needs a fresh tap)
};
if (state.favs.size) state.tab = FAV; // open on your favourites once you have some

let view, thumbs;
try {
  view = new Renderer(els.view);
  thumbs = new Renderer(document.createElement("canvas"), { preserve: true });
} catch (e) {
  document.body.innerHTML = `<p style="padding:24px">This browser can't run FilmDrop (${e.message}).</p>`;
  throw e;
}

function compiled(i) {
  if (i < 0) return IDENTITY;
  if (!state.compiled.has(i)) state.compiled.set(i, compilePreset(state.data.presets[i]));
  return state.compiled.get(i);
}

// ---------- loading ----------
const dataReady = fetch("presets.json").then((r) => r.json()).then((d) => {
  state.data = d;
  buildTabs();
});

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img); // EXIF orientation is applied by the browser
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("This photo format can't be opened here. Try a JPEG.")); };
    img.src = url;
  });
}

els.file.addEventListener("change", async () => {
  const file = els.file.files?.[0];
  if (!file) return;
  showBusy("Opening photo…");
  try {
    const [img] = await Promise.all([loadImage(file), dataReady]);
    if (state.image?.src) URL.revokeObjectURL(state.image.src);
    state.image = img;
    state.fileName = file.name.replace(/\.[^.]+$/, "") || "photo";
    els.start.hidden = true;
    els.editor.hidden = false;
    await nextFrame();
    const r = els.stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const edge = Math.max(1080, Math.min(2048, Math.ceil(Math.max(r.width, r.height) * dpr)));
    view.setSource(img, edge);
    thumbs.setSource(img, 200);
    select(state.index, { quiet: true, rebuild: true });
  } catch (e) {
    toast(e.message);
  } finally {
    hideBusy();
    els.file.value = "";
  }
});

els.back.addEventListener("click", () => {
  els.editor.hidden = true;
  els.start.hidden = false;
  state.pendingShare = null;
  els.save.textContent = "Save";
});

// ---------- favourites ----------
function loadFavs() {
  try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY)) || []); } catch { return new Set(); }
}

function saveFavs() {
  try { localStorage.setItem(FAV_KEY, JSON.stringify([...state.favs])); } catch { /* private mode: keep for this visit */ }
}

function isFav(i) {
  return i >= 0 && state.favs.has(state.data.presets[i].n);
}

function favIndices() {
  const byName = new Map(state.data.presets.map((p, i) => [p.n, i]));
  return [...state.favs].map((n) => byName.get(n)).filter((i) => i !== undefined);
}

function markFavButton() {
  const on = isFav(state.index);
  els.fav.disabled = state.index < 0;
  els.fav.setAttribute("aria-pressed", String(on));
  els.fav.setAttribute("aria-label", on ? "Remove from favourites" : "Add to favourites");
}

els.fav.addEventListener("click", () => {
  if (state.index < 0) return;
  const name = state.data.presets[state.index].n;
  const adding = !state.favs.has(name);
  if (adding) state.favs.add(name); else state.favs.delete(name);
  saveFavs();
  markFavButton();
  markTabs(false);
  els.fav.classList.remove("pop");
  void els.fav.offsetWidth; // restart the animation
  if (adding) els.fav.classList.add("pop");
  if (state.tab === FAV) buildStrip();
  else {
    const t = els.strip.querySelector(`[data-i="${state.index}"]`);
    if (t) setStar(t, adding);
  }
  toast(adding ? "Added to Favourites" : "Removed from Favourites");
});

function setStar(thumb, on) {
  thumb.querySelector(".star")?.remove();
  if (!on) return;
  const s = document.createElement("span");
  s.className = "star";
  s.setAttribute("aria-hidden", "true");
  s.textContent = "★";
  thumb.prepend(s);
}

// ---------- tabs and thumbnails ----------
function tabIds() {
  return [FAV, ...state.data.categories.map((_, i) => i)];
}

function buildTabs() {
  els.tabs.innerHTML = "";
  for (const id of tabIds()) {
    const b = document.createElement("button");
    b.className = "tab";
    b.role = "tab";
    b.dataset.tab = id;
    b.addEventListener("click", () => { state.tab = id; markTabs(); buildStrip(); });
    els.tabs.append(b);
  }
  markTabs(false);
}

function markTabs(scroll = true) {
  for (const b of els.tabs.children) {
    const id = b.dataset.tab === FAV ? FAV : +b.dataset.tab;
    b.textContent = id === FAV ? `★ Favourites${state.favs.size ? ` ${state.favs.size}` : ""}` : state.data.categories[id].label;
    b.setAttribute("aria-selected", String(id === state.tab));
    if (scroll && id === state.tab) b.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }
}

function presetsInTab(t) {
  if (t === FAV) return favIndices();
  const out = [];
  state.data.presets.forEach((p, i) => { if (p.c === t) out.push(i); });
  return out;
}

function buildStrip() {
  const job = ++state.thumbJob;
  els.strip.innerHTML = "";
  const items = [-1, ...presetsInTab(state.tab)];
  const queue = [];
  for (const i of items) {
    const b = document.createElement("button");
    b.className = "thumb";
    b.role = "option";
    b.dataset.i = i;
    b.setAttribute("aria-selected", String(i === state.index));
    const c = document.createElement("canvas");
    c.width = c.height = THUMB_PX;
    const label = document.createElement("span");
    label.textContent = i < 0 ? "Original" : shortName(state.data.presets[i].n);
    b.append(c, label);
    setStar(b, isFav(i));
    b.addEventListener("click", () => select(i));
    els.strip.append(b);
    queue.push([i, c]);
  }
  if (state.tab === FAV && items.length === 1) {
    const e = document.createElement("p");
    e.className = "empty";
    e.textContent = "No favourites yet. Tap ☆ at the top on any preset to keep it here.";
    els.strip.append(e);
  }
  scrollThumbIntoView(false);
  // Draw a few thumbnails per frame so the strip appears without freezing the page.
  const step = () => {
    if (job !== state.thumbJob || !state.image) return;
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 12) {
      const [i, c] = queue.shift();
      drawThumb(i, c);
    }
    if (queue.length) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function drawThumb(i, canvas) {
  thumbs.render(compiled(i), 1);
  const src = thumbs.canvas;
  const s = Math.min(src.width, src.height);
  canvas.getContext("2d").drawImage(src, (src.width - s) / 2, (src.height - s) / 2, s, s, 0, 0, THUMB_PX, THUMB_PX);
}

function shortName(n) {
  return n.replace(/^(Kodak|Fujifilm|Fuji|Ilford|Agfa|Polaroid) /, "");
}

function scrollThumbIntoView(smooth = true) {
  const el = els.strip.querySelector(`[data-i="${state.index}"]`);
  el?.scrollIntoView({ inline: "center", block: "nearest", behavior: smooth ? "smooth" : "auto" });
}

// ---------- selection ----------
function select(i, { quiet = false, rebuild = false } = {}) {
  state.index = i;
  state.pendingShare = null;
  els.save.textContent = "Save";
  const p = i >= 0 ? state.data.presets[i] : null;
  els.name.textContent = p ? p.n : "Original";
  els.cat.textContent = p ? state.data.categories[p.c].label : "";
  const inTab = state.tab === FAV ? i < 0 || isFav(i) : !p || p.c === state.tab;
  if (!inTab) { state.tab = p.c; markTabs(); rebuild = true; }
  markFavButton();
  if (rebuild) buildStrip();
  else {
    for (const b of els.strip.children) b.setAttribute("aria-selected", String(+b.dataset.i === i));
    scrollThumbIntoView();
  }
  draw();
  if (!quiet) flash(p ? p.n : "Original");
}

let drawQueued = false;
function draw() {
  if (drawQueued || !state.image) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    view.render(compiled(state.index), state.strength);
  });
}

function step(dir) {
  if (state.tab === FAV && state.favs.size) {
    // On the Favourites tab, swiping cycles through Original and the favourites only.
    const order = [-1, ...favIndices()];
    const at = Math.max(0, order.indexOf(state.index));
    return select(order[(at + dir + order.length) % order.length]);
  }
  const n = state.data.presets.length;
  // Order: Original, then every preset in tab order; wraps at both ends.
  let i = state.index + dir;
  if (i >= n) i = -1;
  if (i < -1) i = n - 1;
  select(i);
}

els.strength.addEventListener("input", () => {
  state.strength = els.strength.value / 100;
  els.strengthOut.textContent = els.strength.value;
  state.pendingShare = null;
  els.save.textContent = "Save";
  draw();
});

// ---------- swipe ----------
let touch = null;
els.stage.addEventListener("pointerdown", (e) => {
  touch = { x: e.clientX, y: e.clientY, id: e.pointerId };
});
els.stage.addEventListener("pointermove", (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.x;
  if (Math.abs(dx) > 8) els.view.style.transform = `translateX(${dx * 0.35}px)`;
});
const endSwipe = (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
  touch = null;
  els.view.style.transform = "";
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) step(dx < 0 ? 1 : -1);
};
els.stage.addEventListener("pointerup", endSwipe);
els.stage.addEventListener("pointercancel", endSwipe);
document.addEventListener("keydown", (e) => {
  if (els.editor.hidden) return;
  if (e.key === "ArrowRight") step(1);
  if (e.key === "ArrowLeft") step(-1);
});

// ---------- save ----------
els.save.addEventListener("click", async () => {
  if (state.pendingShare) {
    const f = state.pendingShare;
    state.pendingShare = null;
    els.save.textContent = "Save";
    return shareFile(f);
  }
  if (!state.image) return;
  els.save.disabled = true;
  showBusy("Developing full size…");
  let r;
  try {
    await nextFrame();
    const img = state.image;
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    // Phones refuse canvases much over 16 megapixels; scale down only if needed.
    const scale = Math.min(1, Math.sqrt(16_000_000 / (w0 * h0)));
    r = new Renderer(document.createElement("canvas"), { preserve: true });
    r.setSource(img, Math.floor(Math.max(w0, h0) * scale));
    r.render(compiled(state.index), state.strength);
    const blob = await new Promise((res, rej) => r.canvas.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't encode the photo"))), "image/jpeg", 0.92));
    const slug = state.index < 0 ? "original" : state.data.presets[state.index].n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const file = new File([blob], `${state.fileName}_${slug}.jpg`, { type: "image/jpeg" });
    hideBusy();
    if (isIOS && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
      } catch (e) {
        if (e.name === "NotAllowedError") {
          // The tap that started the save has expired; ask for one more.
          state.pendingShare = file;
          els.save.textContent = "Share";
          toast("Ready. Tap Share, then Save Image.");
        }
      }
    } else {
      download(file);
      toast("Saved to Downloads");
    }
  } catch (e) {
    toast(e.message || "Save failed");
  } finally {
    r?.dispose();
    hideBusy();
    els.save.disabled = false;
  }
});

async function shareFile(file) {
  try { await navigator.share({ files: [file] }); } catch { /* user cancelled */ }
}

function download(file) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

// ---------- bits ----------
let flashTimer, toastTimer;
function flash(text) {
  els.flash.textContent = text;
  els.flash.classList.add("show");
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => els.flash.classList.remove("show"), 700);
}
function toast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2600);
}
function showBusy(t) { els.busyText.textContent = t; els.busy.hidden = false; }
function hideBusy() { els.busy.hidden = true; }
function nextFrame() { return new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); }

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js");
}
