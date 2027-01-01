// GFA1: GlowFlow animation file. Little-endian.
//  0  "GFA1"   4 width(16)  5 height(16)  6 mode  7 reserved
//  8  u16 frame count      10 u16 palette count   12 u32 reserved
// 16  name, 32 bytes UTF-8, zero padded
// 48  palette (count*3 RGB), then u16 duration_ms per frame, then frames.
// mode 0: 768-byte RGB frames, 1: 256-byte palette indexes,
// mode 2: 128-byte 4-bit indexes (high nibble first).
// Pixels are row-major from the top-left; the firmware handles panel wiring.
#pragma once
#include <stdint.h>
#include <string.h>

static const uint32_t GFA_HEADER = 48;

struct GfaInfo {
  uint8_t mode;
  uint16_t frames, palCount;
  char name[33];
  uint32_t palOff, durOff, dataOff, frameBytes, total;
};

inline uint16_t gfaU16(const uint8_t *p) { return p[0] | (p[1] << 8); }

// Validates the header against the real file size.
inline bool gfaParse(const uint8_t *h, uint32_t size, GfaInfo &g) {
  if (size < GFA_HEADER || memcmp(h, "GFA1", 4) || h[4] != 16 || h[5] != 16) return false;
  g.mode = h[6];
  g.frames = gfaU16(h + 8);
  g.palCount = gfaU16(h + 10);
  if (g.mode > 2 || !g.frames) return false;
  if (g.mode == 0 ? g.palCount != 0 : (!g.palCount || g.palCount > (g.mode == 1 ? 256 : 16))) return false;
  memcpy(g.name, h + 16, 32);
  g.name[32] = 0;
  g.frameBytes = g.mode == 0 ? 768 : g.mode == 1 ? 256 : 128;
  g.palOff = GFA_HEADER;
  g.durOff = g.palOff + g.palCount * 3u;
  g.dataOff = g.durOff + g.frames * 2u;
  g.total = g.dataOff + g.frames * g.frameBytes;
  return g.total == size;
}

// Expands one stored frame to 768 bytes of RGB. pal must hold 768 bytes.
inline void gfaExpand(uint8_t mode, const uint8_t *in, const uint8_t *pal, uint8_t *rgb) {
  if (mode == 0) { memcpy(rgb, in, 768); return; }
  for (int i = 0; i < 256; i++) {
    uint8_t v = mode == 1 ? in[i] : (i & 1 ? in[i >> 1] & 15 : in[i >> 1] >> 4);
    memcpy(rgb + i * 3, pal + v * 3, 3);
  }
}

// Serpentine panel whose first LED is bottom-right (same mapping as v1).
// rot turns the picture clockwise in 90 degree steps.
inline uint8_t panelIndex(int x, int y, int rot) {
  for (int i = 0; i < (rot & 3); i++) { int nx = 15 - y; y = x; x = nx; }
  int row = 15 - y;
  return row * 16 + ((row & 1) ? x : 15 - x);
}
