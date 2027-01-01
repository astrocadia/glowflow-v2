const test = require("node:test"), assert = require("node:assert"), fs = require("fs"), path = require("path");
const GF = require("../firmware/web/core.js"), starters = require("./starters.js");
const fix = (n) => fs.readFileSync(path.join(__dirname, "tmp", n));
const mk = (colors, n = 3) => ({ name: "Tést", durs: Array.from({ length: n }, (_, i) => 50 + i), frames: Array.from({ length: n }, (_, k) => { const f = GF.blank(); for (let i = 0; i < 256; i++) { const c = (i + k * 7) % colors; f.set([c & 255, c >> 8, 9], i * 3); } return f; }) });
for (const [colors, mode] of [[1, 2], [16, 2], [17, 1], [256, 1]]) test(`roundtrip ${colors} colors`, () => { const a = mk(colors), b = GF.encode(a); assert.equal(b[6], mode); assert.deepEqual(GF.decode(b), a); });
test("roundtrip raw", () => { const a = mk(256, 4); a.frames[3].fill(77); a.frames[2][2] = 200; const b = GF.encode(a); assert.equal(b[6], 0); assert.deepEqual(GF.decode(b), a); });
test("rejects damage", () => { const b = GF.encode(mk(4)); assert.throws(() => GF.decode(b.slice(0, -1))); assert.throws(() => GF.decode(new Uint8Array(60))); });
test("name fits 32 bytes", () => assert.ok(new TextEncoder().encode(GF.fitName("é".repeat(40))).length <= 32));
for (const n of ["plain", "interlaced", "disposal", "big"]) test("gif " + n + " matches Pillow", () => {
  const g = GF.decodeGif(fix(n + ".gif")), want = fix(n + ".rgb");
  assert.equal(g.frames.length * 768, want.length);
  g.frames.forEach((f, i) => f.forEach((v, j) => assert.ok(Math.abs(v - want[i * 768 + j]) <= 1, `frame ${i} byte ${j}: ${v} vs ${want[i * 768 + j]}`)));
  assert.equal(g.durs[0], 120);
});
test("starters encode", () => { for (const a of starters()) assert.deepEqual(GF.decode(GF.encode(a)), { ...a }); });
test("write fixtures for C++", () => { [mk(5), mk(200), (() => { const a = mk(256, 4); a.frames[3].fill(77); return a; })()].forEach((a, i) => { fs.writeFileSync(path.join(__dirname, "tmp", `a${i}.gfa`), GF.encode(a)); fs.writeFileSync(path.join(__dirname, "tmp", `a${i}.rgb`), Buffer.concat(a.frames)); }); });
