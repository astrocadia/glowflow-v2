const $ = (id) => document.getElementById(id);
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) e[k.toLowerCase()] = v;
    else if (k in e && k !== "list") e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return e;
}
const btn = (text, onClick, props = {}) => h("button", { type: "button", onClick, ...props }, text);
const newId = () => Array.from({ length: 8 }, () => ((Math.random() * 16) | 0).toString(16)).join("");

let toastTimer;
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 4000);
}

async function api(method, path, body) {
  const isData = body instanceof Uint8Array || body instanceof Blob;
  let r;
  try {
    r = await fetch("/api/" + path, {
      method, headers: { "X-GlowFlow": "1" },
      body: body === undefined ? undefined : isData ? body : JSON.stringify(body),
    });
  } catch { throw new Error("Can't reach the lights. Check they have power and WiFi."); }
  if (!r.ok) throw new Error((await r.text()) || "Something went wrong");
  return r;
}
async function saveAnim(id, a) {
  const data = GF.encode(a), s = await getJson("state");
  if (data.length + 24576 > s.total - s.used) throw new Error("Not enough storage left. Delete an animation first.");
  await api("POST", "anim?id=" + id, data);
}
const getJson = async (path) => (await api("GET", path)).json();
// Wraps an action so any failure is shown instead of lost.
const safe = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message); } };

// ---- shared data
let state = null, anims = [], config = { playlists: [], schedule: [] }, tab = "library";
const cache = new Map(); // id -> decoded animation
let loading = Promise.resolve();
const pending = new Map();
function loadAnim(id) {
  if (cache.has(id)) return Promise.resolve(cache.get(id));
  if (pending.has(id)) return pending.get(id);
  // One at a time: the ESP32 is a small server.
  const p = loading.then(async () => {
    if (!anims.some((a) => a.id === id)) throw new Error("That animation was deleted");
    const a = GF.decode(await (await api("GET", "anim?id=" + id)).arrayBuffer());
    cache.set(id, a);
    return a;
  }).finally(() => pending.delete(id));
  pending.set(id, p);
  loading = p.catch(() => {});
  return p;
}
// Live screens are drawn by the lights; the app fetches pictures of them.
const SCREENS = [{ id: "@clock", name: "Clock" }, { id: "@verse", name: "Verse of the day" }];
const isScreen = (id) => id.startsWith("@");
const screenFrames = new Map();
async function fetchScreens() {
  const ids = new Set([...document.querySelectorAll("canvas[data-screen]")].map((c) => c.dataset.screen));
  if (state?.power && isScreen(state.playing)) ids.add(state.playing);
  for (const id of ids) {
    try { screenFrames.set(id, { frames: [new Uint8Array(await (await api("GET", "widget?id=" + id.slice(1))).arrayBuffer())], durs: [1000] }); } catch { /* next round */ }
  }
}
(async function loop() { if (!document.hidden) await fetchScreens(); setTimeout(loop, 2000); })();
const allItems = () => [...SCREENS, ...anims];
const animName = (id) => allItems().find((a) => a.id === id)?.name ?? "Deleted animation";
const playlistName = (id) => (id === "all" ? "All animations" : id === "cycle" ? "Cycle everything" : config.playlists.find((p) => p.id === id)?.name ?? "Deleted playlist");
const plays = (n) => `${n} ${n === 1 ? "frame" : "frames"}`;

function paint(canvas, f) {
  const ctx = canvas.getContext("2d"), img = ctx.createImageData(16, 16);
  for (let i = 0; i < 256; i++) {
    img.data[i * 4] = f[i * 3]; img.data[i * 4 + 1] = f[i * 3 + 1]; img.data[i * 4 + 2] = f[i * 3 + 2]; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

// Every animated canvas on the page shares one clock.
const movies = new Map(); // canvas -> () => animation
function frameAt(a, t) {
  const total = a.durs.reduce((s, d) => s + d, 0);
  t %= total || 1;
  let i = 0;
  while (i < a.durs.length - 1 && t >= a.durs[i]) t -= a.durs[i++];
  return i;
}
function tick(t) {
  for (const [c, get] of movies) {
    if (!c.isConnected) { movies.delete(c); continue; }
    const a = get();
    if (!a) continue;
    const i = frameAt(a, t), f = a.frames[i];
    if (c.shown !== f) { c.shown = f; paint(c, f); }
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
function thumb(id) {
  const c = h("canvas", { width: 16, height: 16 });
  c.setAttribute("aria-hidden", "true");
  if (isScreen(id)) { c.dataset.screen = id; movies.set(c, () => screenFrames.get(id)); return c; }
  loadAnim(id).catch(() => {});
  movies.set(c, () => cache.get(id));
  return c;
}

const saveConfig = async () => { await api("POST", "config", config); state.rev = (await getJson("state")).rev; };

async function refresh() {
  const s = await getJson("state");
  const changed = !state || s.rev !== state.rev;
  const moved = !state || s.active !== state.active || s.solo !== state.solo;
  state = s;
  if (!s.timeOk) await api("POST", "state", { epoch: Math.floor(Date.now() / 1000) });
  if (changed) {
    const old = new Map(anims.map((a) => [a.id, a.size]));
    anims = await getJson("anims");
    for (const a of anims) if (old.has(a.id) && old.get(a.id) !== a.size) { cache.delete(a.id); nowId = null; }
    config = await getJson("config");
  }
  drawHeader();
  if ((changed && tab !== "draw" && tab !== "games") || (moved && tab === "library")) render();
  markPlaying();
}
const markPlaying = () => document.querySelectorAll(".card").forEach((c) => c.classList.toggle("playing", c.dataset.id === state.playing));
function drawHeader() {
  const s = state;
  $("power").classList.toggle("on", s.power);
  $("power").setAttribute("aria-pressed", s.power);
  $("power").textContent = s.power ? "Lights on" : "Lights off";
  if (document.activeElement !== $("bri")) $("bri").value = s.bri;
  $("status").textContent = !s.power ? "Lights are off" : s.game ? `Playing ${GAMES[s.game][0]}` : s.live ? "Showing your drawing" : s.playing
    ? `${animName(s.playing)} · ${s.solo ? "playing on repeat" : playlistName(s.active)}` : "Nothing to play yet";
}
let nowId = null;
movies.set($("now"), () => {
  if (!state?.playing) return null;
  if (isScreen(state.playing)) return screenFrames.get(state.playing);
  if (nowId !== state.playing) { nowId = state.playing; loadAnim(nowId).catch(() => {}); }
  return cache.get(nowId);
});
const command = safe(async (body) => { delete state.game; state = { ...state, ...(await (await api("POST", "state", body)).json()) }; drawHeader(); if (tab === "library") render(); });
$("power").onclick = () => command({ power: !state?.power });
let briTimer;
$("bri").oninput = () => { clearTimeout(briTimer); briTimer = setTimeout(() => command({ bri: +$("bri").value }), 80); };

// ---- library
function viewLibrary() {
  const pick = h("select", { "aria-label": "Playlist", onChange: (e) => command({ active: e.target.value }) },
    h("option", { value: "cycle" }, "Cycle everything"), h("option", { value: "all" }, "All animations"), config.playlists.map((p) => h("option", { value: p.id }, p.name)));
  pick.value = state.active;
  return [
    h("div", { class: "row head" },
      h("div", { class: "row" }, pick,
        state.solo && btn("Resume playlist", () => command({ active: state.active })),
        btn("Previous", () => command({ step: -1 })), btn("Next", () => command({ step: 1 }))),
      h("div", { class: "row" }, importButton(), btn("New animation", () => { if (newDraft()) go("draw"); }, { className: "main" }))),
    anims.length ? null : h("p", { class: "dim" }, "No animations yet. Draw one or import a GIF."),
    h("div", { class: "grid" }, anims.map((a) => h("div", { class: "card" + (a.id === state.playing ? " playing" : ""), "data-id": a.id },
      thumb(a.id), h("h3", { title: a.name }, a.name), h("p", { class: "dim" }, plays(a.frames)),
      h("div", { class: "row" },
        btn("Play", () => command({ play: a.id })),
        btn("Edit", safe(async () => { const x = await loadAnim(a.id); if (openDraft(a.id, x)) go("draw"); })),
        btn("Export", safe(async () => {
          const url = URL.createObjectURL(new Blob([GF.encode(await loadAnim(a.id))]));
          h("a", { href: url, download: a.name.replace(/[^\w-]+/g, "-") + ".gfa" }).click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        })),
        btn("Delete", safe(async () => {
          if (!confirm(`Delete "${a.name}"? It will also leave any playlists.`)) return;
          await api("DELETE", "anim?id=" + a.id);
          cache.delete(a.id);
          anims = anims.filter((x) => x.id !== a.id);
          render();
          for (const p of config.playlists) p.items = p.items.filter((i) => i.a !== a.id);
          await saveConfig();
        }), { className: "bad" }))))),
  ];
}

// ---- import
async function readImage(file) {
  const data = await file.arrayBuffer(), name = file.name.replace(/\.[^.]+$/, "");
  const magic = String.fromCharCode(...new Uint8Array(data.slice(0, 4)));
  if (magic === "GFA1") return GF.decode(data);
  if (magic.startsWith("GIF")) return { name, ...GF.decodeGif(data) };
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error(`Can't read ${file.name}. Use a GIF, PNG, JPG or .gfa file.`); });
    const k = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k)), ht = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = h("canvas", { width: w, height: ht }).getContext("2d");
    ctx.drawImage(img, 0, 0, w, ht);
    return { name, frames: [GF.shrink(ctx.getImageData(0, 0, w, ht).data, w, ht)], durs: [100] };
  } finally { URL.revokeObjectURL(url); }
}
const fileButton = (text, accept, multiple, onFiles) => h("label", { class: "file" }, text,
  h("input", { type: "file", accept, multiple, onChange: safe(async (e) => { const f = [...e.target.files]; e.target.value = ""; await onFiles(f); }) }));
const importButton = () => fileButton("Import images or GIFs", "image/*,.gfa", true, async (files) => {
  try {
    for (const f of files) { const a = await readImage(f); await saveAnim(newId(), a); }
  } finally { await refresh(); }
  toast(files.length === 1 ? "Imported" : `Imported ${files.length} files`);
});

// ---- editor
const PALETTE = ["#000000", "#ffffff", "#ff0000", "#ff7a00", "#ffd500", "#00c853", "#00b8ff", "#1848ff", "#7a2cff", "#ff2fa0", "#7a3b10", "#ffb98a", "#606060", "#b0b0b0", "#004d26", "#5a0000"];
let draft = null, sel = 0, tool = "draw", color = "#ffd500", playing = false, live = false, undo = [], redo = [], dirty = false;
const rgb = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const snap = () => ({ frames: [...draft.frames], durs: [...draft.durs], sel });
const keepDraft = () => {
  try {
    if (!dirty) return localStorage.removeItem("draft");
    const b = GF.encode(draft);
    let s = "";
    for (const x of b) s += String.fromCharCode(x);
    localStorage.setItem("draft", JSON.stringify({ id: draft.id, data: btoa(s) }));
  } catch { /* storage full or blocked: the draft just isn't backed up */ }
};
function openDraft(id, a) {
  if (dirty && !confirm("Discard your unsaved drawing?")) return false;
  draft = { id, name: a.name, frames: [...a.frames], durs: [...a.durs] };
  sel = 0; undo = []; redo = []; dirty = false; playing = false;
  keepDraft();
  return true;
}
const newDraft = () => openDraft(newId(), { name: "Untitled", frames: [GF.blank()], durs: [100] });
function restoreDraft() {
  try {
    const d = JSON.parse(localStorage.getItem("draft"));
    draft = { id: d.id, ...GF.decode(Uint8Array.from(atob(d.data), (c) => c.charCodeAt(0))) };
    dirty = true;
  } catch { newDraft(); }
}
let keepTimer;
function touched() { dirty = true; clearTimeout(keepTimer); keepTimer = setTimeout(keepDraft, 500); sendLive(); }
function change(fn) { undo.push(snap()); if (undo.length > 100) undo.shift(); redo = []; fn(); touched(); render(); }
function timeTravel(from, to) {
  if (!from.length) return;
  to.push(snap());
  const s = from.pop();
  draft.frames = s.frames; draft.durs = s.durs; sel = s.sel;
  touched(); render();
}

// Live preview: only the latest picture matters, so sends never queue up.
let liveBusy = false, liveAgain = false, liveTimer;
function sendLive() {
  if (!live) return;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(async () => {
    if (liveBusy) { liveAgain = true; return; }
    liveBusy = true;
    try { await api("POST", "live", playing ? GF.encode(draft) : draft.frames[sel]); }
    catch (e) { if (live) toast(e.message); }
    liveBusy = false;
    if (liveAgain) { liveAgain = false; sendLive(); }
  }, playing ? 400 : 30);
}
const stopLive = safe(async () => { if (!live) return; live = false; clearTimeout(liveTimer); await api("DELETE", "live"); });
setInterval(() => { if (live && !document.hidden) api("POST", "live").catch(() => {}); }, 15000);

function viewDraw() {
  if (!draft) restoreDraft();
  sel = Math.min(sel, draft.frames.length - 1);
  const cv = h("canvas", { id: "draw", width: 16, height: 16 });
  cv.setAttribute("aria-label", "Drawing area, 16 by 16 pixels");
  if (playing) movies.set(cv, () => draft); else paint(cv, draft.frames[sel]);

  const at = (e) => { const r = cv.getBoundingClientRect(); return [Math.floor((e.clientX - r.left) / r.width * 16), Math.floor((e.clientY - r.top) / r.height * 16)]; };
  let last = null;
  const dot = (x, y) => { if (x >= 0 && y >= 0 && x < 16 && y < 16) draft.frames[sel].set(tool === "erase" ? [0, 0, 0] : rgb(color), (y * 16 + x) * 3); };
  cv.onpointerdown = (e) => {
    if (playing) { playing = false; sendLive(); return render(); }
    const [x, y] = at(e);
    if (x < 0 || y < 0 || x > 15 || y > 15) return;
    if (tool === "pick") {
      color = "#" + [...draft.frames[sel].slice((y * 16 + x) * 3, (y * 16 + x) * 3 + 3)].map((v) => v.toString(16).padStart(2, "0")).join("");
      tool = "draw";
      return render();
    }
    if (tool === "fill") return change(() => (draft.frames[sel] = GF.fill(draft.frames[sel], x, y, rgb(color))));
    cv.setPointerCapture(e.pointerId);
    undo.push(snap()); redo = [];
    draft.frames[sel] = draft.frames[sel].slice();
    last = [x, y];
    dot(x, y); paint(cv, draft.frames[sel]); touched();
  };
  cv.onpointermove = (e) => {
    if (!last) return;
    const [x, y] = at(e), n = Math.max(Math.abs(x - last[0]), Math.abs(y - last[1]));
    for (let i = 1; i <= n; i++) dot(Math.round(last[0] + (x - last[0]) * i / n), Math.round(last[1] + (y - last[1]) * i / n));
    if (n) { last = [x, y]; paint(cv, draft.frames[sel]); touched(); }
  };
  cv.onpointerup = cv.onpointercancel = () => { if (last) { last = null; render(); } };

  const toolBtn = (id, text) => btn(text, () => { tool = id; render(); }, { className: tool === id ? "on" : "", "aria-pressed": tool === id });
  const move = (d) => change(() => {
    for (const list of [draft.frames, draft.durs]) list.splice(sel + d, 0, ...list.splice(sel, 1));
    sel += d;
  });
  const insert = (f) => change(() => { draft.frames.splice(sel + 1, 0, f); draft.durs.splice(sel + 1, 0, draft.durs[sel]); sel++; });
  const nudge = (text, dx, dy) => btn(text, () => change(() => (draft.frames[sel] = GF.shift(draft.frames[sel], dx, dy))), { "aria-label": "Shift picture " + { "←": "left", "→": "right", "↑": "up", "↓": "down" }[text] });
  const strip = h("div", { class: "strip" }, draft.frames.map((f, i) => {
    const c = h("canvas", { width: 16, height: 16 });
    paint(c, f);
    return h("button", { type: "button", className: i === sel && !playing ? "sel" : "", "aria-label": `Frame ${i + 1}`, onClick: () => { sel = i; playing = false; sendLive(); render(); } }, c, String(i + 1));
  }));
  const oldStrip = document.querySelector(".strip"), scroll = oldStrip ? oldStrip.scrollLeft : 0;
  requestAnimationFrame(() => { strip.scrollLeft = scroll; strip.querySelector(".sel")?.scrollIntoView({ block: "nearest", inline: "nearest" }); });
  const fps = h("input", { type: "number", min: 1, max: 60, value: Math.max(1, Math.round(1000 / draft.durs[sel])), onChange: (e) => {
    const ms = Math.round(1000 / Math.min(60, Math.max(1, +e.target.value || 10)));
    change(() => (draft.durs = draft.durs.map(() => ms)));
  } });

  return [
    h("div", { class: "row head" },
      h("input", { value: draft.name, "aria-label": "Animation name", maxLength: 32, onInput: (e) => { draft.name = e.target.value; dirty = true; clearTimeout(keepTimer); keepTimer = setTimeout(keepDraft, 500); } }),
      h("div", { class: "row" },
        btn("New", () => { if (newDraft()) { sendLive(); render(); } }),
        btn(live ? "Live on matrix" : "Show on matrix", safe(async () => { if (live) await stopLive(); else { live = true; sendLive(); } render(); }), { className: live ? "on" : "", "aria-pressed": live }),
        btn("Save", safe(async () => {
          draft.name = GF.fitName(draft.name);
          await saveAnim(draft.id, draft);
          cache.set(draft.id, { name: draft.name, frames: [...draft.frames], durs: [...draft.durs] });
          dirty = false; clearTimeout(keepTimer); keepDraft();
          await refresh();
          render();
          toast("Saved to your library");
        }), { className: "main" }))),
    h("div", { class: "editor" },
      h("div", {}, h("div", { class: "stage" }, cv), strip),
      h("div", { class: "side" },
        h("div", { class: "row" }, toolBtn("draw", "Draw"), toolBtn("erase", "Erase"), toolBtn("fill", "Fill"), toolBtn("pick", "Pick color")),
        h("div", { class: "row" }, h("input", { type: "color", value: color, "aria-label": "Color", onChange: (e) => { color = e.target.value; render(); } }),
          btn("Undo", () => timeTravel(undo, redo), { disabled: !undo.length }), btn("Redo", () => timeTravel(redo, undo), { disabled: !redo.length })),
        h("div", { class: "swatches" }, PALETTE.map((c) => h("button", { type: "button", "aria-label": "Color " + c, style: "background:" + c, className: c === color ? "sel" : "", onClick: () => { color = c; if (tool !== "fill") tool = "draw"; render(); } }))),
        h("div", { class: "row" }, nudge("←", -1, 0), nudge("→", 1, 0), nudge("↑", 0, -1), nudge("↓", 0, 1),
          btn("Clear", () => change(() => (draft.frames[sel] = GF.blank())))),
        h("h3", {}, `Frame ${sel + 1} of ${draft.frames.length}`),
        h("div", { class: "row" },
          btn("Add blank", () => insert(GF.blank())), btn("Duplicate", () => insert(draft.frames[sel].slice())),
          btn("Move left", () => move(-1), { disabled: !sel }), btn("Move right", () => move(1), { disabled: sel === draft.frames.length - 1 }),
          btn("Delete", () => change(() => { draft.frames.splice(sel, 1); draft.durs.splice(sel, 1); sel = Math.max(0, sel - 1); }), { disabled: draft.frames.length < 2, className: "bad" })),
        h("div", { class: "row" },
          btn(playing ? "Stop" : "Play", () => { playing = !playing; sendLive(); render(); }, { className: playing ? "on" : "", disabled: draft.frames.length < 2 }),
          h("label", {}, "Frames per second ", fps)),
        fileButton("Add frames from image or GIF", "image/*,.gfa", false, async ([f]) => {
          if (!f) return;
          const a = await readImage(f);
          change(() => {
            const empty = draft.frames.length === 1 && draft.frames[0].every((v) => !v);
            draft.frames.splice(empty ? 0 : sel + 1, empty ? 1 : 0, ...a.frames);
            draft.durs.splice(empty ? 0 : sel + 1, empty ? 1 : 0, ...a.durs);
            if (!empty) sel++;
          });
        }))),
  ];
}

// ---- playlists
const edit = (fn) => safe(async () => { fn(); render(); await saveConfig(); });
function viewPlaylists() {
  const skip = config.cycle?.skip ?? [];
  const include = (id, name) => h("label", {}, h("input", { type: "checkbox", checked: !skip.includes(id),
    onChange: (e) => edit(() => (config.cycle = { skip: e.target.checked ? skip.filter((x) => x !== id) : [...skip, id] }))() }), " " + name);
  return [
    h("section", { class: "panel" },
      h("div", { class: "row head" }, h("h2", {}, "Cycle everything"), btn("Play", () => command({ active: "cycle", power: true }), { className: "main" })),
      h("p", { class: "dim" }, "Plays each playlist once, showing the screens after each one, then starts over."),
      h("div", { class: "row", style: "margin-top:12px" }, config.playlists.map((p) => include(p.id, p.name)), SCREENS.map((s) => include(s.id, s.name)))),
    h("div", { class: "row head" }, h("h2", {}, "Playlists"), btn("New playlist", edit(() => config.playlists.push({ id: newId(), name: `Playlist ${config.playlists.length + 1}`, shuffle: false, items: [] })), { className: "main" })),
    config.playlists.length ? null : h("p", { class: "dim" }, "Without a playlist, the lights play every animation for 15 seconds each."),
    config.playlists.map((p) => {
      const add = h("select", { "aria-label": "Add an animation", onChange: (e) => { const id = e.target.value; if (id) edit(() => p.items.push(id === "@verse" ? { a: id, secs: false, n: 1 } : { a: id, secs: true, n: 15 }))(); } },
        h("option", { value: "" }, "Add an animation…"), allItems().map((a) => h("option", { value: a.id }, a.name)));
      const swap = (i, j) => edit(() => ([p.items[i], p.items[j]] = [p.items[j], p.items[i]]));
      return h("section", { class: "panel" },
        h("div", { class: "row head" },
          h("input", { value: p.name, maxLength: 40, "aria-label": "Playlist name", onChange: (e) => edit(() => (p.name = e.target.value.trim() || "Playlist"))() }),
          h("div", { class: "row" },
            h("label", {}, h("input", { type: "checkbox", checked: p.shuffle, onChange: (e) => edit(() => (p.shuffle = e.target.checked))() }), " Shuffle"),
            btn("Play", () => command({ active: p.id, power: true }), { disabled: !p.items.length }),
            btn("Delete", () => { if (confirm(`Delete "${p.name}"? The animations stay in your library.`)) edit(() => (config.playlists = config.playlists.filter((x) => x !== p)))(); }, { className: "bad" }))),
        p.items.map((it, i) => h("div", { class: "item" }, thumb(it.a), h("span", { class: "name" }, animName(it.a)),
          h("input", { type: "number", min: 1, max: 3600, value: it.n, "aria-label": "How long", onChange: (e) => edit(() => (it.n = Math.min(3600, Math.max(1, Math.round(+e.target.value) || 1))))() }),
          h("select", { "aria-label": "Unit", value: "", onChange: (e) => edit(() => (it.secs = e.target.value === "s"))() },
            h("option", { value: "s", selected: it.secs }, "seconds"), h("option", { value: "l", selected: !it.secs }, "loops")),
          btn("↑", swap(i, i - 1), { disabled: !i, "aria-label": "Move up" }), btn("↓", swap(i, i + 1), { disabled: i === p.items.length - 1, "aria-label": "Move down" }),
          btn("Remove", edit(() => p.items.splice(i, 1))))),
        h("div", { class: "item" }, add));
    }),
  ];
}

// ---- schedule
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hhmm = (t) => String((t / 60) | 0).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0");
function viewSchedule() {
  return [
    h("div", { class: "row head" }, h("h2", {}, "Schedule"), btn("Add time", edit(() => config.schedule.push({ en: true, days: 127, t: 18 * 60, on: true, pl: "", bri: 0 })), { className: "main" })),
    h("p", { class: "dim", style: "margin-bottom:16px" }, state.timeOk ? `The lights' clock says ${state.time}. ` : "The lights don't know the time yet. ",
      "The button and this app still work between scheduled times."),
    config.schedule.map((e, i) => h("section", { class: "panel" },
      h("div", { class: "row head" },
        h("div", { class: "row" }, "At",
          h("input", { type: "time", value: hhmm(e.t), "aria-label": "Time", onChange: (ev) => { const [a, b] = ev.target.value.split(":").map(Number); if (a >= 0) edit(() => (e.t = a * 60 + b))(); } }),
          h("select", { "aria-label": "Action", onChange: (ev) => edit(() => (e.on = ev.target.value === "1"))() },
            h("option", { value: "1", selected: e.on }, "turn on"), h("option", { value: "0", selected: !e.on }, "turn off"))),
        h("div", { class: "row" },
          h("label", {}, h("input", { type: "checkbox", checked: e.en, onChange: (ev) => edit(() => (e.en = ev.target.checked))() }), " Enabled"),
          btn("Delete", edit(() => config.schedule.splice(i, 1)), { className: "bad" }))),
      h("div", { class: "row days" }, DAYS.map((d, k) => btn(d, edit(() => (e.days ^= 1 << k)), { className: e.days & (1 << k) ? "on" : "", "aria-pressed": !!(e.days & (1 << k)) }))),
      e.on && h("div", { class: "row", style: "margin-top:12px" },
        h("label", {}, "Play ", h("select", { onChange: (ev) => edit(() => (e.pl = ev.target.value))() },
          [["", "whatever was last playing"], ["cycle", "Cycle everything"], ["all", "All animations"], ...config.playlists.map((p) => [p.id, p.name])].map(([v, n]) => h("option", { value: v, selected: e.pl === v }, n)))),
        h("label", {}, "Brightness ", h("select", { onChange: (ev) => edit(() => (e.bri = +ev.target.value))() },
          [[0, "unchanged"], [20, "very dim"], [45, "dim"], [85, "normal"], [150, "bright"], [255, "full"]].map(([v, n]) => h("option", { value: v, selected: e.bri === v }, n))))))),
  ];
}

// ---- live screens
const screenCfg = () => (config.screens ??= {});
function viewScreens() {
  const s = screenCfg();
  const panel = (id, name, ...body) => h("section", { class: "panel screen" }, thumb(id), h("div", {}, h("div", { class: "row head" }, h("h2", {}, name), btn("Play", () => command({ play: id, power: true }))), body));
  const choice = (label, key, options) => h("label", { class: "field" }, label, h("select", { onChange: (e) => edit(() => (screenCfg()[key] = e.target.value === "1"))() }, options.map((o, i) => h("option", { value: i, selected: !!s[key] === !!i }, o))));
  const verse = h("p", {});
  getJson("verse").then((v) => verse.replaceChildren(...(v.text ? [v.text, h("br"), h("span", { class: "dim" }, `${v.ref} (King James Version)`)] : ["Waiting for the lights to learn the date."])), () => {});
  return [
    h("p", { class: "dim", style: "margin-bottom:16px" }, "Add these to a playlist to mix them with your animations."),
    panel("@clock", "Clock", choice("Hours", "h24", ["12-hour", "24-hour"])),
    panel("@verse", "Verse of the day", verse),
  ];
}

// ---- games: the lights run them, this page is the controller
const GAMES = {
  snake: ["Snake", "Eat the red dot. The edges wrap around.", { L: "←", U: "↑", D: "↓", R: "→" }],
  blocks: ["Blocks", "Fill rows to clear them. Hold ↓ to fall faster.", { L: "←", A: "Turn", D: "↓", R: "→", B: "Drop" }],
  breakout: ["Breakout", "Clear the bricks. You have three balls.", { L: "←", A: "Launch", R: "→" }],
  pong: ["Pong", "First to 5. A friend can open this page and take Player 2.", { U: "↑", D: "↓" }],
};
let game = null, player = 0, keyChain = Promise.resolve();
const downKeys = new Set();
function press(k, down) {
  if (!game?.game || !(k in GAMES[game.game][2]) || down === downKeys.has(k)) return;
  down ? downKeys.add(k) : downKeys.delete(k);
  // In order, or a release could overtake its press.
  keyChain = keyChain.then(() => api("POST", `game?k=${k}&d=${+down}&p=${player}`)).catch((e) => toast(e.message));
}
const releaseAll = () => [...downKeys].forEach((k) => press(k, false));
addEventListener("blur", releaseAll);
addEventListener("keydown", (e) => keyPress(e, true));
addEventListener("keyup", (e) => keyPress(e, false));
function keyPress(e, down) {
  if (tab !== "games" || !game?.game || e.metaKey || e.ctrlKey || e.target.matches?.("input,select")) return;
  const pad = GAMES[game.game][2], arrows = { ArrowLeft: "L", ArrowRight: "R", ArrowUp: "U", ArrowDown: "D", " ": "B", Enter: "A" };
  let k = arrows[e.key];
  if (k === "U" && !("U" in pad)) k = "A";
  if (k === "B" && !("B" in pad)) k = "A";
  if (!k) return;
  e.preventDefault();
  if (!e.repeat) press(k, down);
}
const startGame = (id) => safe(async () => { downKeys.clear(); game = await (await api("POST", "game?start=" + id)).json(); render(); })();
function scoreText() { return !game?.game ? "" : `Score ${game.score}` + (game.best ? ` · Best ${Math.max(game.best, game.score)}` : "") + (game.over ? " · Game over" : ""); }
async function pollGame() {
  if (tab === "games" && !document.hidden) {
    try {
      const was = game;
      game = await getJson("game");
      if (was?.game !== game.game || was?.over !== game.over) { if (game.over) releaseAll(); render(); }
      else if ($("score")) $("score").textContent = scoreText();
    } catch { /* the header already reports connection trouble */ }
  }
  setTimeout(pollGame, 1000);
}
function viewGames() {
  const on = game?.game, pad = on && GAMES[on][2];
  return [
    h("div", { class: "row head" }, h("div", { class: "row" }, Object.entries(GAMES).map(([id, [name]]) => btn(name, () => startGame(id), { className: id === on ? "on" : "" }))),
      on && h("div", { class: "row" }, game.over && btn("Play again", () => startGame(on), { className: "main" }),
        btn("Quit", safe(async () => { await api("DELETE", "game"); game = null; render(); })))),
    !on ? h("p", { class: "dim" }, "Pick a game. It plays on the lights and this screen becomes the controller.") : [
      h("p", { class: "dim" }, GAMES[on][1]), h("p", { id: "score" }, scoreText()),
      on === "pong" && h("div", { class: "row", style: "margin-top:10px" }, ["Player 1, orange", "Player 2, blue"].map((n, i) => btn(n, () => { releaseAll(); player = i; render(); }, { className: player === i ? "on" : "", "aria-pressed": player === i }))),
      h("div", { class: "pad pad-" + on }, Object.entries(pad).map(([k, label]) => {
        const b = btn(label, null, { "aria-label": { L: "Left", R: "Right", U: "Up", D: "Down" }[k] ?? label, class: "key-" + k });
        b.onpointerdown = (e) => { e.preventDefault(); b.setPointerCapture(e.pointerId); press(k, true); };
        b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => press(k, false);
        b.oncontextmenu = (e) => e.preventDefault();
        return b;
      })),
    ],
  ];
}

// ---- settings
const ZONES = [["EST5EDT,M3.2.0,M11.1.0", "Eastern"], ["CST6CDT,M3.2.0,M11.1.0", "Central"], ["MST7MDT,M3.2.0,M11.1.0", "Mountain"], ["MST7", "Arizona"], ["PST8PDT,M3.2.0,M11.1.0", "Pacific"],
  ["AKST9AKDT,M3.2.0,M11.1.0", "Alaska"], ["HST10", "Hawaii"], ["UTC0", "UTC"], ["GMT0BST,M3.5.0/1,M10.5.0", "UK"], ["CET-1CEST,M3.5.0,M10.5.0/3", "Central Europe"]];
function viewSettings() {
  const field = (name, ...c) => h("label", { class: "field" }, h("span", {}, name), h("span", { class: "row" }, c));
  const slider = (min, max, step, value, set) => { const out = h("output", { style: "min-width:3ch" }, String(value)); return [h("input", { type: "range", min, max, step, value, onInput: (e) => (out.textContent = e.target.value), onChange: (e) => edit(() => set(+e.target.value))() }), out]; };
  const ssid = h("input", { required: true, maxLength: 32, autocomplete: "off", autocapitalize: "none" }), pass = h("input", { type: "password", maxLength: 63, autocomplete: "off" });
  const nets = h("div", { class: "row" });
  const mb = (b) => (b / 1048576).toFixed(2);
  return [
    h("section", { class: "panel" }, h("h2", {}, "Picture"),
      field("Rotate picture", h("select", { onChange: (e) => edit(() => (config.rot = +e.target.value))() }, [0, 1, 2, 3].map((r) => h("option", { value: r, selected: config.rot === r }, r * 90 + "°")))),
      field("Color depth (gamma)", slider(1, 3, 0.1, config.gamma, (v) => (config.gamma = v))),
      ["Red", "Green", "Blue"].map((n, i) => field(n + " level %", slider(10, 100, 5, config.rgb[i], (v) => (config.rgb[i] = v))))),
    h("section", { class: "panel" }, h("h2", {}, "Power"),
      field("LED current limit", h("input", { type: "number", min: 0.5, max: 15, step: 0.5, value: (config.maxMa ?? 5500) / 1000, "aria-label": "LED current limit in amps",
        onChange: (e) => edit(() => (config.maxMa = Math.round(Math.min(15, Math.max(0.5, +e.target.value || 5.5)) * 1000)))() }), "amps"),
      h("p", { class: "dim" }, "Bright pictures are dimmed to stay under this. It's an estimate, and real use can be up to 40% higher, so set it to about half of what your 5V power supply is rated for.")),
    h("section", { class: "panel" }, h("h2", {}, "WiFi"),
      h("p", { class: "dim" }, state.ip ? `Connected to ${state.ssid} at ${state.ip}` : "Not connected"),
      h("form", { onSubmit: safe(async (e) => { e.preventDefault(); await api("POST", "wifi", { ssid: ssid.value, pass: pass.value }); toast("Connecting. Join that network, then open http://glowflow.local"); }) },
        field("Network", ssid), field("Password", pass), nets,
        h("div", { class: "row" }, btn("Find networks", safe(async () => {
          nets.textContent = "Searching…";
          try {
            const list = await getJson("scan"), names = [...new Set(list.map((n) => n.ssid).filter(Boolean))];
            nets.replaceChildren(...(names.length ? names.map((n) => btn(n, () => { ssid.value = n; pass.focus(); })) : ["No networks found"]));
          } catch (x) { nets.textContent = ""; throw x; }
        })), h("button", { className: "main" }, "Connect")))),
    h("section", { class: "panel" }, h("h2", {}, "Device"),
      field("Time zone", h("select", { onChange: (e) => edit(() => (config.tz = e.target.value))() }, ZONES.map(([v, n]) => h("option", { value: v, selected: config.tz === v }, n)))),
      field("Storage", `${mb(state.used)} of ${mb(state.total)} MB used`),
      field("Version", state.version),
      h("div", { class: "field" }, "Update firmware", fileButton("Choose .bin file", ".bin", false, async ([f]) => {
        if (!f || !confirm(`Install ${f.name}? The lights will restart.`)) return;
        toast("Installing. Keep the lights plugged in.");
        await api("POST", "update", f);
        toast("Installed. Restarting…");
        setTimeout(() => location.reload(), 9000);
      }))),
  ];
}

// ---- shell
const VIEWS = { library: ["Library", viewLibrary], draw: ["Draw", viewDraw], playlists: ["Playlists", viewPlaylists], schedule: ["Schedule", viewSchedule], screens: ["Screens", viewScreens], games: ["Games", viewGames], settings: ["Settings", viewSettings] };
function go(t) { releaseAll(); if (t !== "games") player = 0; if (tab === "draw" && t !== "draw") { stopLive(); playing = false; } tab = t; render(); }
function render() {
  $("tabs").replaceChildren(...Object.entries(VIEWS).map(([k, [n]]) => h("button", { type: "button", "aria-current": k === tab ? "page" : "false", onClick: () => go(k) }, n)));
  if (state) $("main").replaceChildren(...VIEWS[tab][1]().flat().filter(Boolean));
}
addEventListener("keydown", (e) => {
  if (tab !== "draw" || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || e.target.matches("input")) return;
  e.preventDefault();
  e.shiftKey ? timeTravel(redo, undo) : timeTravel(undo, redo);
});
async function poll() {
  if (!document.hidden) {
    try { await refresh(); }
    catch (e) { $("status").textContent = e.message; }
  }
  setTimeout(poll, 3000);
}
render();
poll();
pollGame();
