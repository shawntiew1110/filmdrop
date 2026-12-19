import { Renderer, compilePreset, IDENTITY } from "./renderer.js";

const $ = (id) => document.getElementById(id);
const els = {
  start: $("start"), editor: $("editor"), file: $("file"), back: $("back"), save: $("save"), fav: $("fav"),
  name: $("presetName"), cat: $("presetCat"), stage: $("stage"), view: $("view"), flash: $("flash"),
  strength: $("strength"), strengthOut: $("strengthOut"), tabs: $("tabs"), strip: $("strip"),
  toast: $("toast"), busy: $("busy"), busyText: $("busyText"), busyCancel: $("busyCancel"),
  batch: $("batch"), batchFiles: $("batchFiles"), holdLabel: $("holdLabel"),
  searchRow: $("searchRow"), search: $("search"), searchClose: $("searchClose"),
};

const THUMB_PX = 152; // thumbnails are drawn at 2x their 76 px CSS size
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const FAV = "fav";   // the Favourites tab's id; the other tabs are category numbers
const SEARCH = "search";
const FAV_KEY = "filmdrop.favourites";
const TIP_KEY = "filmdrop.holdTipShown";
const BATCH_MAX = 50;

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
  pendingShare: null, // saved files waiting for a second tap (iOS share needs a fresh tap)
  query: "",
  tabBeforeSearch: 0,
  holding: false,
  cancelBatch: false,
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
    if (!localStorage.getItem(TIP_KEY)) {
      toast("Tip: hold the photo to see the original");
      try { localStorage.setItem(TIP_KEY, "1"); } catch { /* ignore */ }
    }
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
  closeSearch();
  resetSaveButton();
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
  return [SEARCH, FAV, ...state.data.categories.map((_, i) => i)];
}

const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20 20"/></svg>';

function buildTabs() {
  els.tabs.innerHTML = "";
  for (const id of tabIds()) {
    const b = document.createElement("button");
    b.className = "tab";
    b.role = "tab";
    b.dataset.tab = id;
    b.addEventListener("click", () => {
      if (id === SEARCH) return openSearch();
      closeSearch(false);
      state.tab = id; markTabs(); buildStrip();
    });
    els.tabs.append(b);
  }
  markTabs(false);
}

function markTabs(scroll = true) {
  for (const b of els.tabs.children) {
    const id = b.dataset.tab === FAV || b.dataset.tab === SEARCH ? b.dataset.tab : +b.dataset.tab;
    if (id === SEARCH) { b.innerHTML = SEARCH_ICON; b.setAttribute("aria-label", "Search presets"); }
    else b.textContent = id === FAV ? `★ Favourites${state.favs.size ? ` ${state.favs.size}` : ""}` : state.data.categories[id].label;
    b.setAttribute("aria-selected", String(id === state.tab));
    if (scroll && id === state.tab) b.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }
}

// Lower-case letters and digits only, so "trix" finds "Tri-X" and "portra400" finds "Portra 400".
const squash = (t) => t.toLowerCase().replace(/[^a-z0-9]/g, "");

function searchResults() {
  const words = state.query.toLowerCase().split(/\s+/).map(squash).filter(Boolean);
  if (!words.length) return [];
  const out = [];
  state.data.presets.forEach((p, i) => {
    const hay = squash(p.n + " " + state.data.categories[p.c].label);
    if (words.every((w) => hay.includes(w))) out.push(i);
  });
  return out;
}

function presetsInTab(t) {
  if (t === FAV) return favIndices();
  if (t === SEARCH) return searchResults();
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
  const empty =
    state.tab === FAV ? "No favourites yet. Tap ☆ at the top on any preset to keep it here." :
    state.tab === SEARCH ? (state.query.trim() ? `Nothing matches “${state.query.trim()}”.` : "Type a film name, brand or style.") : "";
  if (empty && items.length === 1) {
    const e = document.createElement("p");
    e.className = "empty";
    e.textContent = empty;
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
  resetSaveButton();
  const p = i >= 0 ? state.data.presets[i] : null;
  els.name.textContent = p ? p.n : "Original";
  els.cat.textContent = p ? state.data.categories[p.c].label : "";
  const inTab =
    state.tab === FAV ? i < 0 || isFav(i) :
    state.tab === SEARCH ? i < 0 || searchResults().includes(i) :
    !p || p.c === state.tab;
  if (!inTab) { closeSearch(false); state.tab = p.c; markTabs(); rebuild = true; }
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
    view.render(state.holding ? IDENTITY : compiled(state.index), state.holding ? 1 : state.strength);
  });
}

function step(dir) {
  const list = state.tab === FAV || state.tab === SEARCH ? presetsInTab(state.tab) : null;
  if (list && list.length) {
    // On Favourites and Search, swiping cycles through Original and that list only.
    const order = [-1, ...list];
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
  resetSaveButton();
  draw();
});

// ---------- search ----------
function openSearch() {
  if (state.tab !== SEARCH) state.tabBeforeSearch = state.tab;
  state.tab = SEARCH;
  els.searchRow.hidden = false;
  markTabs();
  buildStrip();
  els.search.focus();
}

function closeSearch(restore = true) {
  if (els.searchRow.hidden) return;
  els.searchRow.hidden = true;
  els.search.blur();
  if (restore && state.tab === SEARCH) {
    state.tab = state.tabBeforeSearch;
    markTabs();
    buildStrip();
  }
}

let searchTimer;
els.search.addEventListener("input", () => {
  state.query = els.search.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(buildStrip, 120);
});
els.search.addEventListener("keydown", (e) => {
  if (e.key === "Enter") els.search.blur(); // hide the keyboard so the results show
  if (e.key === "Escape") closeSearch();
});
els.searchClose.addEventListener("click", () => closeSearch());
els.strip.addEventListener("click", () => { if (state.tab === SEARCH) els.search.blur(); });

// ---------- swipe, and hold for the original ----------
const HOLD_MS = 220;
let touch = null, holdTimer = null;

function setHolding(on) {
  if (state.holding === on) return;
  state.holding = on;
  els.holdLabel.hidden = !on;
  draw();
}

els.stage.addEventListener("pointerdown", (e) => {
  touch = { x: e.clientX, y: e.clientY, id: e.pointerId, moved: false };
  try { els.stage.setPointerCapture(e.pointerId); } catch { /* synthetic events have no capture */ }
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => { if (touch && !touch.moved && state.index >= 0) setHolding(true); }, HOLD_MS);
});
els.stage.addEventListener("pointermove", (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
  if (Math.hypot(dx, dy) > 10) touch.moved = true;
  if (!state.holding && Math.abs(dx) > 8) els.view.style.transform = `translateX(${dx * 0.35}px)`;
});
const endSwipe = (e) => {
  if (!touch || e.pointerId !== touch.id) return;
  clearTimeout(holdTimer);
  const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
  touch = null;
  els.view.style.transform = "";
  if (state.holding) return setHolding(false);
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) step(dx < 0 ? 1 : -1);
};
els.stage.addEventListener("contextmenu", (e) => e.preventDefault());
els.stage.addEventListener("pointerup", endSwipe);
els.stage.addEventListener("pointercancel", endSwipe);
document.addEventListener("keydown", (e) => {
  if (els.editor.hidden || e.target === els.search) return;
  if (e.key === "ArrowRight") step(1);
  if (e.key === "ArrowLeft") step(-1);
});

// ---------- save ----------
// Phones refuse canvases much over 16 megapixels; scale down only if needed.
function exportEdge(img) {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  return Math.floor(Math.max(w0, h0) * Math.min(1, Math.sqrt(16_000_000 / (w0 * h0))));
}

function presetSlug() {
  return state.index < 0 ? "original" : state.data.presets[state.index].n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

async function develop(renderer, img, baseName) {
  renderer.setSource(img, exportEdge(img));
  renderer.render(compiled(state.index), state.strength);
  const blob = await new Promise((res, rej) =>
    renderer.canvas.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't encode the photo"))), "image/jpeg", 0.92));
  return new File([blob], `${baseName}_${presetSlug()}.jpg`, { type: "image/jpeg" });
}

function resetSaveButton() {
  state.pendingShare = null;
  els.save.textContent = "Save";
}

// iPhone: share sheet (Save Image / Save N Images). Elsewhere: download to the Downloads folder.
async function deliver(files) {
  if (isIOS && navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files });
    } catch (e) {
      if (e.name === "NotAllowedError") {
        // The tap that started the save has expired; ask for one more.
        state.pendingShare = files;
        els.save.textContent = files.length > 1 ? `Share ${files.length}` : "Share";
        toast(files.length > 1 ? `Ready. Tap Share ${files.length}, then Save ${files.length} Images.` : "Ready. Tap Share, then Save Image.");
      }
    }
    return;
  }
  for (const [k, f] of files.entries()) {
    download(f);
    if (k < files.length - 1) await new Promise((r) => setTimeout(r, 400)); // browsers drop rapid back-to-back downloads
  }
  toast(files.length > 1 ? `Saved ${files.length} photos to Downloads` : "Saved to Downloads");
}

els.save.addEventListener("click", async () => {
  if (state.pendingShare) {
    const f = state.pendingShare;
    resetSaveButton();
    return shareFiles(f);
  }
  if (!state.image) return;
  els.save.disabled = true;
  showBusy("Developing full size…");
  let r;
  try {
    await nextFrame();
    r = new Renderer(document.createElement("canvas"), { preserve: true });
    const file = await develop(r, state.image, state.fileName);
    r.dispose(); r = null;
    hideBusy();
    await deliver([file]);
  } catch (e) {
    toast(e.message || "Save failed");
  } finally {
    r?.dispose();
    hideBusy();
    els.save.disabled = false;
  }
});

// ---------- batch ----------
els.batch.addEventListener("click", () => {
  if (!state.image) return;
  resetSaveButton();
  els.batchFiles.click();
});

els.batchFiles.addEventListener("change", async () => {
  let files = [...(els.batchFiles.files || [])];
  els.batchFiles.value = "";
  if (!files.length) return;
  if (files.length > BATCH_MAX) {
    toast(`Doing the first ${BATCH_MAX} photos`);
    files = files.slice(0, BATCH_MAX);
  }
  const look = state.index < 0 ? "Original" : state.data.presets[state.index].n;
  state.cancelBatch = false;
  els.busyCancel.hidden = false;
  els.save.disabled = els.batch.disabled = true;
  const done = [], failed = [];
  let r;
  try {
    r = new Renderer(document.createElement("canvas"), { preserve: true });
    for (const [k, file] of files.entries()) {
      if (state.cancelBatch) break;
      showBusy(`${look}: photo ${k + 1} of ${files.length}…`);
      await nextFrame();
      let img;
      try {
        img = await loadImage(file);
        done.push(await develop(r, img, file.name.replace(/\.[^.]+$/, "") || `photo-${k + 1}`));
      } catch {
        failed.push(file.name);
      } finally {
        if (img) URL.revokeObjectURL(img.src);
      }
    }
  } catch (e) {
    toast(e.message || "Batch failed");
  } finally {
    r?.dispose();
    hideBusy();
    els.busyCancel.hidden = true;
    els.save.disabled = els.batch.disabled = false;
  }
  if (done.length) await deliver(done);
  if (failed.length) setTimeout(() => toast(`${failed.length} photo${failed.length > 1 ? "s" : ""} couldn't be opened`), done.length ? 2800 : 0);
  else if (!done.length && state.cancelBatch) toast("Cancelled");
});

els.busyCancel.addEventListener("click", () => {
  state.cancelBatch = true;
  els.busyText.textContent = "Stopping after this photo…";
});

async function shareFiles(files) {
  try { await navigator.share({ files }); } catch { /* user cancelled */ }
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
