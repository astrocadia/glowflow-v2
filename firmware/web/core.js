// Animation model, file format and importers. No DOM use, so Node can test it.
// An animation is { name, frames: [Uint8Array(768) RGB], durs: [ms] }.
const GF = (() => {
  const blank = () => new Uint8Array(768);

  function fitName(name) {
    const enc = new TextEncoder();
    let s = (name || "Untitled").trim() || "Untitled";
    while (enc.encode(s).length > 32) s = [...s].slice(0, -1).join("");
    return s;
  }

  function encode(anim) {
    const n = anim.frames.length;
    const colors = new Map();
    for (const f of anim.frames) {
      for (let i = 0; i < 768 && colors.size <= 256; i += 3) {
        const c = (f[i] << 16) | (f[i + 1] << 8) | f[i + 2];
        if (!colors.has(c)) colors.set(c, colors.size);
      }
    }
    const mode = colors.size <= 16 ? 2 : colors.size <= 256 ? 1 : 0;
    const pal = mode ? colors.size : 0;
    const size = [768, 256, 128][mode];
    const out = new Uint8Array(48 + pal * 3 + n * 2 + n * size);
    const v = new DataView(out.buffer);
    out.set([71, 70, 65, 49, 16, 16, mode]);
    v.setUint16(8, n, true);
    v.setUint16(10, pal, true);
    out.set(new TextEncoder().encode(fitName(anim.name)), 16);
    if (mode) for (const [c, i] of colors) out.set([c >> 16, (c >> 8) & 255, c & 255], 48 + i * 3);
    let at = 48 + pal * 3;
    for (const d of anim.durs) { v.setUint16(at, d, true); at += 2; }
    for (const f of anim.frames) {
      if (!mode) out.set(f, at);
      else for (let i = 0; i < 256; i++) {
        const c = colors.get((f[i * 3] << 16) | (f[i * 3 + 1] << 8) | f[i * 3 + 2]);
        if (mode === 1) out[at + i] = c;
        else out[at + (i >> 1)] |= i & 1 ? c : c << 4;
      }
      at += size;
    }
    return out;
  }

  function decode(buf) {
    const b = new Uint8Array(buf);
    const bad = () => new Error("Not a GlowFlow animation");
    if (b.length < 48 || String.fromCharCode(...b.slice(0, 4)) !== "GFA1") throw bad();
    const v = new DataView(b.buffer, b.byteOffset, b.length);
    const mode = b[6], n = v.getUint16(8, true), pal = v.getUint16(10, true);
    const size = [768, 256, 128][mode];
    if (!size || !n || b.length !== 48 + pal * 3 + n * 2 + n * size) throw bad();
    let end = 16;
    while (end < 48 && b[end]) end++;
    const anim = { name: new TextDecoder().decode(b.slice(16, end)), frames: [], durs: [] };
    let at = 48 + pal * 3;
    for (let i = 0; i < n; i++, at += 2) anim.durs.push(v.getUint16(at, true));
    for (let i = 0; i < n; i++, at += size) {
      if (!mode) { anim.frames.push(b.slice(at, at + 768)); continue; }
      const f = blank();
      for (let p = 0; p < 256; p++) {
        const c = mode === 1 ? b[at + p] : p & 1 ? b[at + (p >> 1)] & 15 : b[at + (p >> 1)] >> 4;
        for (let k = 0; k < 3; k++) f[p * 3 + k] = b[48 + c * 3 + k] || 0;
      }
      anim.frames.push(f);
    }
    return anim;
  }

  // RGBA of any size to a 16x16 frame: small art is centred untouched, larger
  // images are cropped to a square and area-averaged. Transparent is black.
  function shrink(rgba, w, h) {
    const f = blank();
    if (w <= 16 && h <= 16) {
      const ox = (16 - w) >> 1, oy = (16 - h) >> 1;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const s = (y * w + x) * 4, d = ((y + oy) * 16 + x + ox) * 3, a = rgba[s + 3] / 255;
        for (let k = 0; k < 3; k++) f[d + k] = Math.round(rgba[s + k] * a);
      }
      return f;
    }
    const side = Math.min(w, h), ox = (w - side) >> 1, oy = (h - side) >> 1;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const x0 = Math.floor((x * side) / 16), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * side) / 16));
      const y0 = Math.floor((y * side) / 16), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * side) / 16));
      const sum = [0, 0, 0];
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
        const s = ((j + oy) * w + i + ox) * 4, a = rgba[s + 3] / 255;
        for (let k = 0; k < 3; k++) sum[k] += rgba[s + k] * a;
      }
      const c = (x1 - x0) * (y1 - y0);
      for (let k = 0; k < 3; k++) f[(y * 16 + x) * 3 + k] = Math.round(sum[k] / c);
    }
    return f;
  }

  // GIF decoder. Needed because browsers only offer ImageDecoder on https.
  function decodeGif(buf, maxFrames = 600) {
    const b = new Uint8Array(buf);
    if (String.fromCharCode(...b.slice(0, 3)) !== "GIF") throw new Error("Not a GIF");
    const u16 = (i) => b[i] | (b[i + 1] << 8);
    const W = u16(6), H = u16(8);
    let p = 13, gct = null, transparent = -1, delay = 100, disposal = 0;
    if (b[10] & 128) { const n = 3 << ((b[10] & 7) + 1); gct = b.subarray(p, p + n); p += n; }
    const canvas = new Uint8ClampedArray(W * H * 4);
    const frames = [], durs = [];
    while (p < b.length && frames.length < maxFrames) {
      const tag = b[p++];
      if (tag === 0x3b) break;
      if (tag === 0x21) {
        if (b[p++] === 0xf9) {
          disposal = (b[p + 1] >> 2) & 7;
          delay = u16(p + 2) * 10;
          if (delay < 20) delay = 100; // same rule browsers use
          transparent = b[p + 1] & 1 ? b[p + 4] : -1;
        }
        while (b[p]) p += b[p] + 1;
        p++;
        continue;
      }
      if (tag !== 0x2c) break;
      const fx = u16(p), fy = u16(p + 2), fw = u16(p + 4), fh = u16(p + 6), flags = b[p + 8];
      p += 9;
      let ct = gct;
      if (flags & 128) { const n = 3 << ((flags & 7) + 1); ct = b.subarray(p, p + n); p += n; }
      const min = b[p++];
      const chunks = [];
      while (b[p]) { chunks.push(b.subarray(p + 1, p + 1 + b[p])); p += b[p] + 1; }
      p++;
      const px = lzw(min, chunks, fw * fh);
      const saved = disposal === 3 ? canvas.slice() : null;
      const rows = [];
      if (flags & 64) for (const [s, d] of [[0, 8], [4, 8], [2, 4], [1, 2]]) for (let y = s; y < fh; y += d) rows.push(y);
      else for (let y = 0; y < fh; y++) rows.push(y);
      rows.forEach((y, j) => {
        for (let x = 0; x < fw; x++) {
          const c = px[j * fw + x];
          if (c === transparent || !ct || x + fx >= W || y + fy >= H) continue;
          const d = ((y + fy) * W + x + fx) * 4;
          canvas[d] = ct[c * 3]; canvas[d + 1] = ct[c * 3 + 1]; canvas[d + 2] = ct[c * 3 + 2]; canvas[d + 3] = 255;
        }
      });
      frames.push(shrink(canvas, W, H));
      durs.push(Math.min(delay, 65535));
      if (disposal === 2) {
        for (let y = fy; y < Math.min(H, fy + fh); y++) canvas.fill(0, (y * W + fx) * 4, (y * W + Math.min(W, fx + fw)) * 4);
      } else if (saved) canvas.set(saved);
      transparent = -1; delay = 100; disposal = 0;
    }
    if (!frames.length) throw new Error("This GIF has no frames");
    return { frames, durs };
  }

  function lzw(min, chunks, count) {
    const out = new Uint8Array(count), prefix = new Int16Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
    const clear = 1 << min, end = clear + 1;
    for (let i = 0; i < clear; i++) suffix[i] = i;
    let size = min + 1, next = end + 1, prev = -1, first = 0, bits = 0, acc = 0, n = 0;
    for (const chunk of chunks) for (const byte of chunk) {
      acc |= byte << bits;
      bits += 8;
      while (bits >= size) {
        let code = acc & ((1 << size) - 1);
        acc >>>= size;
        bits -= size;
        if (code === clear) { size = min + 1; next = end + 1; prev = -1; continue; }
        if (code === end) return out;
        if (prev < 0) { first = suffix[code]; if (n < count) out[n++] = first; prev = code; continue; }
        const input = code;
        let top = 0;
        if (code > next) return out; // damaged data
        if (code === next) { stack[top++] = first; code = prev; }
        while (code > end) { stack[top++] = suffix[code]; code = prefix[code]; }
        first = suffix[code];
        stack[top++] = first;
        if (next < 4096) {
          prefix[next] = prev;
          suffix[next] = first;
          next++;
          if (next === 1 << size && size < 12) size++;
        }
        prev = input;
        while (top && n < count) out[n++] = stack[--top];
      }
    }
    return out;
  }

  function shift(f, dx, dy) {
    const o = blank();
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const s = (y * 16 + x) * 3, d = (((y + dy) & 15) * 16 + ((x + dx) & 15)) * 3;
      o[d] = f[s]; o[d + 1] = f[s + 1]; o[d + 2] = f[s + 2];
    }
    return o;
  }

  function fill(f, x, y, rgb) {
    const o = f.slice(), at = (i) => (f[i * 3] << 16) | (f[i * 3 + 1] << 8) | f[i * 3 + 2];
    const from = at(y * 16 + x), todo = [[x, y]], seen = new Set();
    while (todo.length) {
      const [a, b] = todo.pop(), i = b * 16 + a;
      if (a < 0 || b < 0 || a > 15 || b > 15 || seen.has(i) || at(i) !== from) continue;
      seen.add(i);
      o.set(rgb, i * 3);
      todo.push([a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]);
    }
    return o;
  }

  return { blank, fitName, encode, decode, shrink, decodeGif, shift, fill };
})();
if (typeof module !== "undefined") module.exports = GF;
