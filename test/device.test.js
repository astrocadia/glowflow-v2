// Run against a real board: HOST=<board-ip> node --test test/device.test.js
// Restores power, brightness, config and the active playlist afterwards.
const { test, before, after } = require("node:test"), assert = require("node:assert"), GF = require("../firmware/web/core.js");
const base = `http://${process.env.HOST || "glowflow.local"}/api/`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const raw = (m, p, body, headers = { "X-GlowFlow": "1" }) => fetch(base + p, { method: m, headers, body: body && !(body instanceof Uint8Array) ? JSON.stringify(body) : body });
const json = async (...a) => { const r = await raw(...a); assert.ok(r.ok, a[1] + " " + r.status); return r.json(); };
const A = "feed0001", B = "feed0002";
const mk = (name, c, n = 3, ms = 100) => ({ name, frames: Array.from({ length: n }, (_, i) => GF.blank().fill(c + i)), durs: Array(n).fill(ms) });
let s0, c0;
before(async () => { s0 = await json("GET", "state"); c0 = await json("GET", "config"); });
after(async () => {
  for (const id of [A, B]) await raw("DELETE", "anim?id=" + id);
  await raw("DELETE", "live");
  await json("POST", "config", c0);
  await json("POST", "state", { bri: s0.bri, power: s0.power, active: s0.active });
});
test("page is served", async () => { const r = await fetch(base.replace("api/", "")); assert.ok((await r.text()).includes("GlowFlow")); });
test("save, read back, overwrite", async () => {
  await json("POST", "anim?id=" + A, GF.encode(mk("T1", 5))); await json("POST", "anim?id=" + B, GF.encode(mk("T2", 9)));
  await json("POST", "anim?id=" + A, GF.encode(mk("T1b", 6, 4)));
  assert.deepEqual(GF.decode(await (await raw("GET", "anim?id=" + A)).arrayBuffer()), mk("T1b", 6, 4));
  assert.equal((await json("GET", "anims")).filter((a) => a.id.startsWith("feed")).length, 2);
});
test("rejects bad input", async () => {
  assert.equal((await raw("POST", "anim?id=" + A, new Uint8Array(500))).status, 400);
  assert.equal((await raw("POST", "anim?id=../../x", GF.encode(mk("x", 1)))).status, 400);
  assert.equal((await raw("POST", "state", { power: true }, {})).status, 403);
  assert.equal((await raw("POST", "config", { a: 1 })).status, 400);
  assert.equal((await raw("POST", "state", { play: "00000000" })).status, 404);
  assert.equal((await raw("GET", "nope")).status, 404);
  // Refused before the upload finishes, so the client may only see a closed connection.
  assert.equal(await raw("POST", "anim?id=" + A, new Uint8Array(1500000)).then((r) => r.status, () => 507), 507);
  for (let i = 0; i < 10; i++) assert.equal((await raw("POST", "anim?id=zz", new Uint8Array(9000))).status, 400);
  assert.equal((await raw("POST", "update", new Uint8Array(3000))).status, 400);
  assert.equal(GF.decode(await (await raw("GET", "anim?id=" + A)).arrayBuffer()).name, "T1b");
});
test("playlist order, loops and seconds", async () => {
  await json("POST", "config", { ...c0, playlists: [{ id: "p1", name: "P", shuffle: false, items: [{ a: A, secs: false, n: 2 }, { a: B, secs: true, n: 1 }] }] });
  await json("POST", "state", { power: true, active: "p1" });
  const seen = [], t0 = Date.now();
  while (Date.now() - t0 < 4200) { const p = (await json("GET", "state")).playing; if (p !== seen.at(-1)?.[0]) seen.push([p, Date.now() - t0]); await sleep(40); }
  assert.deepEqual(seen.slice(0, 4).map((x) => x[0]), [A, B, A, B]);
  assert.ok(Math.abs(seen[2][1] - seen[1][1] - 1000) < 300, "seconds " + JSON.stringify(seen));
  assert.ok(Math.abs(seen[3][1] - seen[2][1] - 800) < 300, "loops " + JSON.stringify(seen));
});
test("next, solo, power", async () => {
  await json("POST", "state", { play: B }); await sleep(1400);
  let s = await json("GET", "state"); assert.equal(s.playing, B); assert.ok(s.solo);
  s = await json("POST", "state", { step: 1 }); assert.ok(!s.solo);
  assert.equal((await json("POST", "state", { power: false })).power, false); assert.equal((await json("POST", "state", { power: true })).power, true);
});
test("live frames and draft", async () => {
  const t0 = Date.now();
  for (let i = 0; i < 40; i++) await json("POST", "live", GF.blank().fill(i));
  console.log("live frame ms:", (Date.now() - t0) / 40);
  await json("POST", "live", GF.encode(mk("d", 20, 30))); assert.ok((await json("GET", "state")).live);
  await json("DELETE", "live"); assert.ok(!(await json("GET", "state")).live);
});
test("schedule fires", async () => {
  const s = await json("GET", "state"); assert.ok(s.timeOk, "clock set");
  const [h, m] = s.time.split(" ")[1].split(":").map(Number), t = (h * 60 + m + 1) % 1440;
  await json("POST", "config", { ...c0, schedule: [{ en: true, days: 127, t, on: false, pl: "", bri: 0 }] });
  for (let i = 0; i < 65; i++) { await sleep(1000); if (!(await json("GET", "state")).power) return; }
  assert.fail("lights did not turn off");
});
test("deleting the playing animation is safe, no leak", async () => {
  await json("POST", "state", { power: true, play: A }); await json("DELETE", "anim?id=" + A);
  const s = await json("GET", "state"); assert.notEqual(s.playing, A); console.log("heap", s0.heap, "->", s.heap); assert.ok(s.heap > s0.heap - 15000);
});
test("live screens render and play", async () => {
  for (const id of ["clock", "verse"]) { const r = await raw("GET", "widget?id=" + id); assert.equal((await r.arrayBuffer()).byteLength, 768); }
  assert.equal((await raw("GET", "widget?id=nope")).status, 404);
  await json("POST", "config", { ...c0, playlists: [{ id: "p2", name: "W", shuffle: false, items: [{ a: "@clock", secs: true, n: 1 }, { a: "@verse", secs: true, n: 1 }, { a: B, secs: true, n: 1 }] }] });
  await json("POST", "state", { power: true, active: "p2" });
  const seen = new Set(); for (let i = 0; i < 35; i++) { seen.add((await json("GET", "state")).playing); await sleep(100); }
  assert.deepEqual([...seen].sort(), ["@clock", "@verse", B].sort());
});
test("current limit dims bright pictures", async () => {
  await json("POST", "state", { power: true });
  const white = async (maxMa) => { await json("POST", "config", { ...c0, maxMa }); await json("POST", "live", GF.blank().fill(255)); await json("POST", "state", { bri: 60 }); return json("GET", "state"); };
  const low = await white(500), mid = await white(1000), off = await white(15000);
  console.log("estimated mA", low.ma, mid.ma, off.ma);
  assert.ok(low.limited && low.ma > 300 && low.ma <= 500); assert.ok(mid.limited && mid.ma > 800 && mid.ma <= 1000); assert.ok(!off.limited && off.ma > 2000);
  await json("DELETE", "live"); await json("POST", "state", { bri: s0.bri });
});
test("whole frames reach the panel", async () => {
  await json("POST", "state", { power: true }); await sleep(500);
  for (let i = 0; i < 5; i++) { const us = (await json("GET", "state")).frameUs; assert.ok(us > 7000, "frame cut short: " + us + " us"); await sleep(200); }
});
test("cycle plays every playlist with screens between, honours skips", async () => {
  await json("POST", "anim?id=" + A, GF.encode(mk("T1", 5))); await json("POST", "anim?id=" + B, GF.encode(mk("T2", 9)));
  const pls = [{ id: "p1", name: "One", shuffle: false, items: [{ a: A, secs: true, n: 9 }] }, { id: "p2", name: "Two", shuffle: false, items: [{ a: B, secs: true, n: 9 }] }];
  const walk = async (n) => { const out = []; let s = await json("POST", "state", { active: "cycle" }); for (let i = 0; i < n; i++) { out.push(s.playing); s = await json("POST", "state", { step: 1 }); } return out; };
  await json("POST", "config", { ...c0, playlists: pls, cycle: undefined });
  assert.deepEqual(await walk(7), [A, "@clock", "@verse", B, "@clock", "@verse", A]);
  await json("POST", "config", { ...c0, playlists: pls, cycle: { skip: ["p2", "@clock"] } });
  assert.deepEqual(await walk(3), [A, "@verse", A]);
});
test("games run, take keys and end cleanly", async () => {
  assert.equal((await raw("POST", "game?start=nope")).status, 404);
  for (const g of ["snake", "blocks", "breakout", "pong"]) { const s = await json("POST", "game?start=" + g); assert.equal(s.game, g); assert.equal(s.over, false); }
  await json("POST", "game?start=blocks");
  const t0 = Date.now(); for (let i = 0; i < 30; i++) await json("POST", `game?k=${"LR"[i % 2]}&d=${+(i % 4 < 2)}`);
  const ms = (Date.now() - t0) / 30; console.log("key ms", ms); assert.ok(ms < 80);
  let s; for (let i = 0; i < 40 && !(s = await json("POST", "game?k=B&d=1")).over; i++) await sleep(60);
  assert.ok(s.over, "stacking to the top ends the game");
  await json("DELETE", "game"); assert.equal((await json("GET", "game")).game, null);
  assert.ok(!(await json("GET", "state")).live);
});
