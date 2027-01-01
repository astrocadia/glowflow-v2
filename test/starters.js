// Starter animations. As a script: node test/starters.js <host>
// uploads them, adds a playlist and plays it. Existing names are skipped.
const GF = require("../firmware/web/core.js");
const hsv = (h, s, v) => [5, 3, 1].map((n) => { const k = (n + h * 6) % 6; return Math.round(255 * v * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)))); });
const make = (name, n, ms, px) => ({ name, durs: Array(n).fill(ms), frames: Array.from({ length: n }, (_, t) => {
  const f = GF.blank();
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) f.set(px(x, y, t / n, t) || [0, 0, 0], (y * 16 + x) * 3);
  return f;
}) });
const T = Math.PI * 2;
const art = (rows, key) => (x, y) => key[rows[y]?.[x]] || null;
const heart = ["", "", "..1111....1111", ".111111..111111", "1111111111111111", "1111111111111111", "1111111111111111", ".11111111111111.", "..111111111111", "...1111111111", "....11111111", ".....111111", "......1111", ".......11"];

const starters = () => {
  const fire = (() => {
    const N = 32, rnd = (x, y) => { const s = Math.sin(x * 127.1 + (((y % N) + N) % N) * 311.7) * 43758.5; return s - Math.floor(s); };
    return make("Fire", N, 70, (x, y, p, t) => {
      const n = (rnd(x, y + t) + rnd(x + 1, y + t) + rnd(x - 1, y + t) + rnd(x, y + t + 1)) / 4;
      const v = n * 1.1 + (y - 11) / 9 - Math.abs(x - 7.5) / 26;
      return v < 0.12 ? null : v < 0.4 ? [150, 12, 0] : v < 0.7 ? [255, 70, 0] : v < 1 ? [255, 160, 0] : [255, 230, 90];
    });
  })();
  return [
    ...require("./pixelart.js")(), fire,
    make("Rainbow", 32, 50, (x, y, p) => hsv(((x + y) / 32 + p) % 1, 1, 1)),
    make("Plasma", 48, 60, (x, y, p) => hsv(((Math.sin(x / 3 + p * T) + Math.sin(y / 4 - p * T) + Math.sin((x + y) / 5 + p * T)) / 6 + 1.5) % 1, 0.9, 0.9)),
    make("Heartbeat", 12, 80, (x, y, p, t) => art(heart, { 1: [[255, 20, 60], [255, 70, 110], [255, 20, 60], [220, 10, 45], [255, 60, 100], [230, 15, 50]][t] || [150, 5, 30] })(x, y - 1)),
  ];
};
// toItems turns { name: id } into playlist entries.
async function upload(host, anims, playlist, toItems) {
  const api = async (method, path, body) => {
    const r = await fetch(`http://${host}/api/${path}`, { method, headers: { "X-GlowFlow": "1" }, body });
    if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const have = (await api("GET", "anims")).map((a) => a.name);
  for (const a of anims) {
    if (have.includes(a.name)) { console.log("already there:", a.name); continue; }
    const id = Array.from({ length: 8 }, () => ((Math.random() * 16) | 0).toString(16)).join("");
    await api("POST", "anim?id=" + id, GF.encode(a));
    console.log("added:", a.name);
  }
  const ids = Object.fromEntries((await api("GET", "anims")).map((a) => [a.name, a.id])), config = await api("GET", "config");
  if (!config.playlists.some((p) => p.id === playlist.id)) {
    config.playlists.push({ ...playlist, shuffle: false, items: toItems(ids) });
    await api("POST", "config", JSON.stringify(config));
  }
  await api("POST", "state", JSON.stringify({ active: playlist.id }));
  console.log("playing:", playlist.name);
}
module.exports = Object.assign(starters, { upload });
if (require.main === module) {
  const anims = starters();
  upload(process.argv[2] || "glowflow.local", anims, { id: "p1xe1001", name: "Pixel art" }, (ids) => anims.map((a) => ({ a: ids[a.name], secs: true, n: 10 })))
    .catch((e) => { console.error(e.message); process.exit(1); });
}
