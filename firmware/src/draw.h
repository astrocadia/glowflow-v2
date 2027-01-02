// Tiny drawing kit for 16x16 RGB frames. No Arduino dependencies.
#pragma once
#include <ctype.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

struct Rgb { uint8_t r, g, b; };
inline Rgb mixRgb(Rgb a, Rgb b, float k) {
  k = k < 0 ? 0 : k > 1 ? 1 : k;
  return {(uint8_t)(a.r + (b.r - a.r) * k), (uint8_t)(a.g + (b.g - a.g) * k), (uint8_t)(a.b + (b.b - a.b) * k)};
}
inline Rgb dimRgb(Rgb a, float k) { return mixRgb({0, 0, 0}, a, k); }
static const Rgb WHITE = {255, 255, 255}, BLACK = {0, 0, 0};

struct Canvas {
  uint8_t *p;
  void clear() { memset(p, 0, 768); }
  void set(int x, int y, Rgb c) {
    if (x < 0 || y < 0 || x > 15 || y > 15) return;
    uint8_t *q = p + (y * 16 + x) * 3;
    q[0] = c.r; q[1] = c.g; q[2] = c.b;
  }
  void rect(int x, int y, int w, int h, Rgb c) { for (int j = 0; j < h; j++) for (int i = 0; i < w; i++) set(x + i, y + j, c); }
  void art(const char *const *rows, int n, int x, int y, char key, Rgb c) {
    for (int j = 0; j < n; j++) for (int i = 0; rows[j][i]; i++) if (rows[j][i] == key) set(x + i, y + j, c);
  }
};

// 3x5 font, one octal digit per row. '1', ':', '.' and the degree sign ('*') are narrower.
struct Glyph { uint8_t w; uint16_t bits; };
inline Glyph glyph(char ch) {
  static const uint16_t digits[] = {075557, 013111, 071747, 071717, 055711, 074717, 074757, 071122, 075757, 075717};
  static const uint16_t letters[] = {025755, 065656, 034443, 065556, 074647, 074644, 034553, 055755, 072227, 011152, 055655, 044447, 057755,
                                     065555, 025552, 065644, 025573, 065655, 034216, 072222, 055557, 055552, 055775, 055255, 055222, 071247};
  ch = toupper((unsigned char)ch);
  if (ch == '1') return {2, digits[1]};
  if (isdigit((unsigned char)ch)) return {3, digits[ch - '0']};
  if (ch >= 'A' && ch <= 'Z') return {3, letters[ch - 'A']};
  switch (ch) {
    case ':': return {1, 001010};
    case '.': return {1, 000001};
    case '*': return {2, 033000};
    case ',': return {2, 000012};
    case ';': return {2, 001012};
    case '\'': return {1, 011000};
    case '!': return {1, 011101};
    case '(': return {2, 012221};
    case ')': return {2, 021112};
    case '-': return {3, 000700};
    case '/': return {3, 011244};
    case '+': return {3, 002720};
    case '?': return {3, 071202};
    default: return {2, 0};
  }
}
inline int textWidth(const char *s) { int w = 0; for (; *s; s++) w += glyph(*s).w + 1; return w ? w - 1 : 0; }
inline void text(Canvas &c, int x, int y, const char *s, Rgb col) {
  for (; *s; s++) {
    Glyph g = glyph(*s);
    for (int r = 0; r < 5; r++) for (int i = 0; i < g.w; i++) if ((g.bits >> ((4 - r) * 3 + (g.w - 1 - i))) & 1) c.set(x + i, y + r, col);
    x += g.w + 1;
  }
}
inline void textCenter(Canvas &c, int y, const char *s, Rgb col) { text(c, (16 - textWidth(s) + 1) / 2, y, s, col); }

// Centred when it fits, otherwise scrolled once. scrollMs is how long that takes.
inline uint32_t scrollMs(const char *s) { int w = textWidth(s); return w <= 16 ? 0 : (w + 18) * 65; }
inline void textScroll(Canvas &c, int y, const char *s, Rgb col, uint32_t ms) {
  if (textWidth(s) <= 16) textCenter(c, y, s, col);
  else text(c, 16 - (int)(ms / 65) % (textWidth(s) + 18), y, s, col);
}

// Large digits, 5 wide; tall ones are 7 rows, short ones 5.
inline void bigDigit(Canvas &c, int x, int y, int d, Rgb col, bool tall) {
  static const uint8_t segs[] = {0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f};
  int h = tall ? 3 : 2;
  uint8_t s = segs[d % 10];
  if (d % 10 == 1) { c.rect(x + 2, y, 1, 2 * h + 1, col); c.set(x + 1, y + 1, col); c.rect(x + 1, y + 2 * h, 3, 1, col); return; }
  if (s & 1) c.rect(x, y, 5, 1, col);
  if (s & 2) c.rect(x + 4, y, 1, h + 1, col);
  if (s & 4) c.rect(x + 4, y + h, 1, h + 1, col);
  if (s & 8) c.rect(x, y + 2 * h, 5, 1, col);
  if (s & 16) c.rect(x, y + h, 1, h + 1, col);
  if (s & 32) c.rect(x, y, 1, h + 1, col);
  if (s & 64) c.rect(x, y + h, 5, 1, col);
}
