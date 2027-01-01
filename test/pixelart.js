// Original 16x16 pixel art loops, drawn for GlowFlow.
const GF = require("../firmware/web/core.js");
const TAU = Math.PI * 2;
const C = { K: [0, 0, 0], W: [255, 255, 255], w: [170, 180, 200], g: [90, 95, 110], R: [235, 40, 40], r: [140, 15, 25], O: [255, 130, 20], Y: [255, 215, 50], y: [200, 140, 10], G: [60, 200, 70], d: [20, 110, 45],
  B: [50, 120, 255], b: [20, 50, 150], C: [110, 220, 255], P: [170, 70, 240], p: [90, 30, 140], M: [255, 110, 180], N: [130, 75, 35], n: [75, 40, 20] };
const put = (f, x, y, c) => { x = Math.round(x); y = Math.round(y); if (c && x >= 0 && y >= 0 && x < 16 && y < 16) f.set(c.map((v) => Math.max(0, Math.min(255, Math.round(v)))), (y * 16 + x) * 3); };
const sprite = (f, rows, dx = 0, dy = 0, key = C) => rows.forEach((r, y) => [...r].forEach((c, x) => key[c] && put(f, x + dx, y + dy, key[c])));
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, k)));
const each = (f, fn) => { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) put(f, x, y, fn(x, y)); };
const rnd = (a, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5; return s - Math.floor(s); };
const make = (name, n, ms, draw) => ({ name, durs: Array(n).fill(ms), frames: Array.from({ length: n }, (_, t) => { const f = GF.blank(); draw(f, t, t / n); return f; }) });
const stars = (f, t, n, count = 9) => { for (let i = 0; i < count; i++) put(f, rnd(i, 3) * 15, rnd(i, 8) * 15, mix([15, 18, 40], [200, 210, 255], 0.5 + 0.5 * Math.sin(t / n * TAU * (1 + (i % 3)) + i))); };

const campfire = make("Campfire", 24, 75, (f, t) => {
  each(f, (x, y) => (y === 14 ? mix([60, 25, 5], [10, 8, 4], Math.abs(x - 7.5) / 8) : null));
  for (let y = 3; y < 13; y++) for (let x = 2; x < 14; x++) {
    const h = (13 - y) / 10, sway = Math.sin(t / 24 * TAU * 2 + y * 0.7) * h * 1.3, w = 4.4 * (1 - h) ** 0.7;
    const d = Math.abs(x - 7.5 - sway) / Math.max(0.6, w) + h * 0.5 + (rnd(x + t * 7, y) - 0.5) * 0.35;
    if (d < 1.05) put(f, x, y, d < 0.35 ? [255, 245, 170] : d < 0.62 ? C.Y : d < 0.85 ? C.O : C.R);
  }
  sprite(f, ["NN......NN", ".nNNNNNNn.", "NNn....nNN"], 3, 12);
  for (let i = 0; i < 3; i++) { const q = (t / 24 + i / 3) % 1; put(f, 7.5 + Math.sin(q * 9 + i * 2) * 3, 7 - q * 8, mix(C.O, [40, 5, 0], q)); }
});

const rocket = make("Rocket", 24, 55, (f, t) => {
  for (let i = 0; i < 10; i++) { const s = 1 + (i % 2), y = (rnd(i, 1) * 16 + (t * s * 16) / 24) % 16, x = Math.floor(rnd(i, 5) * 16); put(f, x, Math.floor(y), s > 1 ? C.w : [50, 60, 100]); }
  const dx = Math.round(Math.sin(t / 24 * TAU) * 1.2);
  sprite(f, ["...R...", "..RRR..", "..WWW..", ".WWCWw.", ".WCBCw.", ".WWCWw.", ".WWWWw.", "RWWWWwR", "RRWWwRR", "R.ggg.R"], 4 + dx, 1);
  const len = 3 + (t % 3);
  for (let y = 0; y < len; y++) for (let x = -1; x <= 1; x++) if (Math.abs(x) + y < len) put(f, 7 + dx + x, 11 + y, y < 1 ? [255, 250, 190] : y < 3 ? C.Y : C.O);
});

const ghost = make("Ghost", 24, 80, (f, t, p) => {
  stars(f, t, 24, 7);
  const dy = Math.round(1 + Math.sin(p * TAU) * 1.4), look = t < 12 ? 0 : 1, shut = t === 6 || t === 18;
  ["...WWWWW...", "..WWWWWWW..", ".WWWWWWWWW.", ".WWWWWWWWW.", ".WWWWWWWWW.", ".WWWWWWWWW.", "WWWWWWWWWWW", "WWWWWWWWWWW", ".WWWWWWWWw.", ".WWWWWWWWw."].forEach((r, y) => sprite(f, [r], 2, y + 1 + dy, { W: [225, 230, 255], w: [150, 160, 215] }));
  for (let x = 3; x < 12; x++) if ((x + (t >> 2)) % 4) put(f, x, 11 + dy, [150, 160, 215]);
  for (const x of [5, 9]) { if (!shut) put(f, x + look, 4 + dy, C.K); put(f, x + look, 5 + dy, C.K); }
  put(f, 4, 7 + dy, C.M); put(f, 11, 7 + dy, C.M); put(f, 7 + look, 7 + dy, C.K);
});

const cat = make("Sleepy cat", 32, 90, (f, t, p) => {
  each(f, (x, y) => (y > 13 ? [45, 25, 70] : null));
  const asleep = t > 8 && t < 22, shut = asleep || t === 27, key = { O: [255, 150, 50], o: [215, 100, 20], W: C.W, M: C.M, E: shut ? [150, 65, 10] : [60, 220, 120], e: shut ? [255, 150, 50] : [60, 220, 120] };
  const tail = Math.round(Math.sin(p * TAU * 2));
  [[12, 13], [13, 12], [14, 11], [14 + tail, 10], [14 + tail, 9]].forEach(([x, y]) => put(f, x, y, key.o));
  sprite(f, ["..OOOOOOO.", ".OOOOOOOOO", ".OWWWOOOOO", ".OWWWOOOoO", ".WW.WWOOO."], 2, 9, key);
  sprite(f, ["O......O", "OO....OO", "OOOooOOO", "OeOOOOeO", "OEOOOOEO", "OOWMMWOO", ".OWWWWO."], 2, asleep ? 3 : 2, key);
  if (asleep && t > 10) { const k = (t - 11) >> 1; sprite(f, ["CCCC", "..C.", ".C..", "CCCC"], 11, 5 - k, { C: [90, 140, 220] }); }
});

const SLIME = [["...GGGGGG...", "..GWWGGGGG..", ".GWWGGGGGGG.", ".GGGKGGKGGG.", "GGGGKGGKGGGG", "GGGGGGGGGGGG", "GGGGGKKGGGGd", "dGGGGGGGGGdd", ".dddddddddd."], ["..GGGGGGGGGG..", ".GWWWGGGGGGGG.", "GGGGKGGGGKGGGG", "GGGGKGGGGKGGGG", "GGGGGGKKGGGGGd", "dddddddddddddd"], ["...GGGG...", "..GWGGGG..", ".GWGGGGGG.", ".GGGGGGGG.", ".GGKGGKGG.", "GGGKGGKGGG", "GGGGGGGGGG", "GGGGKKGGGG", "GGGGKKGGGd", "dGGGGGGGdd", ".dddddddd."]];
const slime = make("Slime", 12, 80, (f, t) => {
  each(f, (x, y) => (y === 15 ? [40, 45, 70] : null));
  const [s, up] = [[0, 0], [1, 0], [1, 0], [0, 0], [2, 1], [2, 2], [2, 4], [0, 5], [0, 4], [2, 2], [2, 0], [1, 0]][t], r = SLIME[s];
  const w = 6 - up / 2; for (let x = 0; x < 16; x++) if (Math.abs(x - 7.5) < w) put(f, x, 15, [15, 18, 30]);
  sprite(f, r, 8 - r[0].length / 2, 15 - r.length - up);
});

const potion = make("Potion", 24, 75, (f, t, p) => {
  const c = (k) => { const h = p * 3, a = [C.P, C.B, C.M], i = Math.floor(h) % 3; return mix(mix(a[i], a[(i + 1) % 3], h % 1), C.K, k); };
  for (let y = 5; y < 15; y++) for (let x = 2; x < 14; x++) {
    const r = Math.hypot(x - 7.5, y - 9.5); if (r > 5.2) continue;
    const top = 7.6 + Math.sin(x * 0.9 + p * TAU * 2) * 0.7;
    put(f, x, y, r > 4.3 ? [130, 150, 190] : y < top ? [12, 14, 28] : y < top + 1 ? mix(c(0), C.W, 0.45) : c((y - 8) / 14));
  }
  sprite(f, ["NNNN", "NnnN", "w..w", "w..w"], 6, 1);
  [[6, 0], [9, 0.4], [7, 0.7]].forEach(([x, o]) => { const q = (p * 2 + o) % 1; put(f, x + Math.sin(q * 8) * 0.6, 13 - q * 6, mix(c(0), C.W, 0.7)); });
  put(f, 4, 8, C.W); put(f, 4, 9, C.w); put(f, 5, 7, C.W);
});

const fish = make("Fish tank", 32, 75, (f, t, p) => {
  each(f, (x, y) => (y === 15 ? [170, 130, 60] : y === 14 ? [120, 90, 40] : mix([0, 50, 110], [0, 12, 50], y / 14 + Math.sin(x * 0.8 + p * TAU) * 0.06)));
  for (const x of [2, 13]) for (let y = 0; y < 6; y++) put(f, x + Math.round(Math.sin(y * 0.9 + p * TAU) * 0.7 * (y / 4)), 14 - y, y % 2 ? C.d : [40, 160, 60]);
  const flap = t % 4 < 2, a = Math.round(p * 32) - 8, b = 23 - Math.round(p * 32);
  sprite(f, flap ? ["O..OOO.", "OOOOWOO", "OOOOOOO", "O..OOO."] : ["...OOO.", "OOOOWOO", "OOOOOOO", "...OOO."], a, 3 + Math.round(Math.sin(p * TAU)), { O: C.O, W: C.K });
  sprite(f, flap ? [".MMM.M", "MKMMMM", ".MMM.M"] : [".MMM..", "MKMMMM", ".MMM.."], b, 9);
  for (let i = 0; i < 3; i++) { const q = (p * 2 + i / 3) % 1; put(f, 8 + i + Math.sin(q * 7), 13 - q * 13, [130, 210, 255]); }
});

const storm = make("Rain cloud", 24, 65, (f, t) => {
  const flash = t === 15 || t === 17;
  for (let i = 0; i < 9; i++) { const y = (rnd(i, 2) * 12 + t * 1.5) % 12, x = 2 + ((i * 5) % 12); put(f, x, 7 + y, C.B); put(f, x, 6 + y, C.b); }
  sprite(f, ["....WWW.....", "..WWWWWWW...", ".WWWWWWWWWW.", "WWWWWWWWWWWW", "wwWWWWwwWWww", ".wwwwwwwwww."], 2, 1, flash ? { W: C.W, w: [220, 225, 255] } : { W: [150, 160, 185], w: [85, 95, 125] });
  if (t >= 15 && t < 18) sprite(f, ["..YY", ".YY.", "YYYY", "..YY", ".YY.", ".Y..", "Y..."], 6, 7, { Y: t === 16 ? C.y : [255, 245, 150] });
});

const ufo = make("UFO", 32, 70, (f, t, p) => {
  stars(f, t, 32, 8);
  each(f, (x, y) => (y > 13 ? (y === 14 && x % 3 ? C.d : [25, 90, 35]) : null));
  const on = t >= 8 && t < 26, dy = Math.round(Math.sin(p * TAU * 2) * 0.6);
  if (on) for (let y = 7 + dy; y < 14; y++) for (let x = 0; x < 16; x++) if (Math.abs(x - 7.5) < 1.5 + (y - 6) * 0.42) put(f, x, y, mix([60, 230, 150], [10, 70, 50], ((y + 16 - t) % 4) / 4 * 0.7 + 0.2));
  const lift = on ? Math.min(6, Math.max(0, (t - 10) * 0.45)) : 0;
  if (t < 24) sprite(f, [".WKW.", "WKWWM", "W..W."], 5, 11 - lift);
  sprite(f, [".....CCC.....", "....CWCCC....", ".wwwwwwwwwww.", "wwwwwwwwwwwww", "..ggggggggg.."], 1, 2 + dy);
  for (let i = 0; i < 4; i++) put(f, 2 + i * 3.4, 5 + dy, (i + (t >> 1)) % 2 ? C.R : C.Y);
});

const sunset = make("Sunset", 32, 90, (f, t, p) => each(f, (x, y) => {
  if (y < 9) { if (Math.hypot(x - 7.5, y - 7.5) < 4.6) return mix([255, 235, 110], [255, 90, 60], (y - 3) / 6); return mix([45, 15, 100], [255, 90, 70], (y / 9) ** 1.4); }
  const wave = Math.sin(x * 1.1 + y * 2.3 + p * TAU) + Math.sin(x * 0.5 - y * 1.7 - p * TAU * 2), glow = Math.abs(x - 7.5) < 4.5 - (y - 9) * 0.35 + wave * 0.7;
  return glow && (y + (wave > 0)) % 2 ? mix([255, 170, 80], [200, 60, 90], (y - 9) / 7) : mix([75, 30, 120], [15, 10, 60], (y - 9) / 7 + wave * 0.08);
}));

const GEM = ["..CCCCCCCC..", ".CWWCCCCBBC.", "CWWCCCCCBBBC", "CCCCCCCCCCCC", ".BCCBBBBBBb.", "..BCCBBBBb..", "...BCCBBb...", "....BCBb....", ".....Bb....."];
const gem = make("Gem", 24, 65, (f, t, p) => {
  const dy = Math.round(Math.sin(p * TAU) * 1.2);
  GEM.forEach((r, y) => [...r].forEach((c, x) => C[c] && put(f, x + 2, y + 3 + dy, Math.abs(x + y - t * 1.5 + 3) < 1.6 ? C.W : C[c])));
  [[2, 2, 2], [13, 3, 10], [12, 12, 17]].forEach(([x, y, s]) => { const k = (t - s) / 6; if (k <= 0 || k >= 1) return; const v = Math.sin(k * Math.PI); put(f, x, y, mix(C.K, C.W, v)); if (v > 0.6) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) put(f, x + a, y + b, mix(C.K, C.C, v * 0.5)); });
});
module.exports = () => [campfire, rocket, ghost, cat, slime, potion, fish, storm, ufo, sunset, gem];
