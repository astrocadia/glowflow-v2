// Games for a 16x16 screen. Pure logic plus drawing, so they can run on a PC.
// Keys: L R U D, A (rotate / launch / restart) and B (drop).
#pragma once
#include <deque>
#include <vector>
#include <stdio.h>
#include "draw.h"

static uint32_t gameSeed = 1;
inline uint32_t gameRand(uint32_t n) {
  gameSeed ^= gameSeed << 13; gameSeed ^= gameSeed >> 17; gameSeed ^= gameSeed << 5;
  return gameSeed % n;
}

struct Arcade {
  int score = 0;
  bool over = false;
  uint32_t overAt = 0;
  virtual ~Arcade() {}
  virtual void key(int player, char k, bool down) = 0;
  virtual void step(uint32_t now) = 0;  // called about 30 times a second
  virtual void draw(Canvas &c, uint32_t now) = 0;
  void end(uint32_t now) { over = true; overAt = now; }
  void frame(Canvas &c, uint32_t now) {
    if (!over) step(now);
    c.clear();
    if (!over || now - overAt < 900) { if (!over || (now / 150) % 2) draw(c, now); return; }
    char b[12];
    snprintf(b, sizeof b, "%d", score);
    textCenter(c, 2, "END", {255, 70, 60});
    textScroll(c, 9, b, WHITE, now - overAt);
  }
};

struct Snake : Arcade {
  std::deque<uint8_t> body{0x85, 0x84, 0x83};  // head first, y*16+x
  std::deque<char> turns;
  char dir = 'R';
  uint8_t food = 0x8b;
  uint32_t next = 0;
  bool has(uint8_t p) const { for (uint8_t b : body) if (b == p) return true; return false; }
  void key(int, char k, bool down) override {
    if (!down || (k != 'L' && k != 'R' && k != 'U' && k != 'D')) return;
    char last = turns.empty() ? dir : turns.back();
    bool sideways = last == 'L' || last == 'R';
    if (sideways == (k == 'L' || k == 'R') || turns.size() > 2) return;
    turns.push_back(k);
  }
  void step(uint32_t now) override {
    if ((int32_t)(now - next) < 0) return;
    int speed = 190 - score * 4;
    next = now + (speed < 80 ? 80 : speed);
    if (!turns.empty()) { dir = turns.front(); turns.pop_front(); }
    int x = body[0] & 15, y = body[0] >> 4;
    x = (x + (dir == 'R') - (dir == 'L')) & 15;  // edges wrap around
    y = (y + (dir == 'D') - (dir == 'U')) & 15;
    uint8_t head = y * 16 + x;
    bool ate = head == food;
    if (!ate) body.pop_back();
    if (has(head)) { body.push_front(head); return end(now); }
    body.push_front(head);
    if (!ate) return;
    score++;
    if (body.size() >= 256) return end(now);
    do food = gameRand(256); while (has(food));
  }
  void draw(Canvas &c, uint32_t now) override {
    c.set(food & 15, food >> 4, now % 500 < 250 ? Rgb{255, 40, 40} : Rgb{160, 15, 15});
    for (size_t i = body.size(); i-- > 0;) c.set(body[i] & 15, body[i] >> 4, i ? mixRgb({40, 220, 70}, {0, 70, 40}, (float)i / body.size()) : Rgb{220, 255, 120});
  }
};

struct Blocks : Arcade {
  static const int W = 10, H = 16;
  uint8_t cell[H][W] = {};
  int kind, nextKind, rot = 0, x = 3, y = -1, lines = 0;
  std::vector<int> bag;
  uint32_t fallAt = 0, repeatAt = 0;
  char held = 0;
  bool soft = false;
  static Rgb color(int k) { static const Rgb c[] = {{0, 0, 0}, {0, 200, 230}, {240, 200, 0}, {170, 50, 230}, {40, 210, 50}, {235, 35, 35}, {40, 70, 250}, {250, 120, 0}}; return c[k]; }
  Blocks() { nextKind = draw7(); spawn(0); }
  int draw7() {
    if (bag.empty()) for (int i = 1; i <= 7; i++) bag.push_back(i);
    int i = gameRand(bag.size()), k = bag[i];
    bag.erase(bag.begin() + i);
    return k;
  }
  // Is cell (i, j) of the 4x4 box filled, for this piece and rotation?
  static bool solid(int k, int r, int i, int j) {
    static const uint16_t shape[] = {0, 0x0f00, 0x0660, 0x0e40, 0x06c0, 0x0c60, 0x08e0, 0x02e0};
    int n = k == 1 ? 4 : 3;
    if (k == 2) r = 0;
    for (r &= 3; r; r--) { int t = i; i = j; j = n - 1 - t; if (i < 0 || j < 0 || i >= n || j >= n) return false; }
    return i >= 0 && j >= 0 && i < 4 && j < 4 && (shape[k] >> (15 - (j * 4 + i)) & 1);
  }
  bool fits(int px, int py, int r) const {
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
      if (!solid(kind, r, i, j)) continue;
      int a = px + i, b = py + j;
      if (a < 0 || a >= W || b >= H || (b >= 0 && cell[b][a])) return false;
    }
    return true;
  }
  void spawn(uint32_t now) { kind = nextKind; nextKind = draw7(); rot = 0; x = 3; y = -1; soft = false; if (!fits(x, y, rot)) end(now); }
  void move(int d) { if (fits(x + d, y, rot)) x += d; }
  void lock(uint32_t now) {
    bool top = false;
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) if (solid(kind, rot, i, j)) { if (y + j < 0) top = true; else cell[y + j][x + i] = kind; }
    int n = 0;
    for (int r = H - 1; r >= 0; r--) {
      bool full = true;
      for (int i = 0; i < W; i++) full &= cell[r][i] != 0;
      if (!full) continue;
      for (int k = r; k > 0; k--) memcpy(cell[k], cell[k - 1], W);
      memset(cell[0], 0, W);
      n++; r++;
    }
    static const int points[] = {0, 1, 3, 5, 8};
    lines += n; score += points[n];
    if (top) return end(now);
    spawn(now);
  }
  uint32_t fallMs() const { int ms = 650 - (lines / 5) * 60; return soft ? 45 : ms < 120 ? 120 : ms; }
  void key(int, char k, bool down) override {
    if (over) return;
    if (k == 'D') { soft = down; if (down) fallAt = 0; return; }
    if (k == 'L' || k == 'R') { if (down) { held = k; repeatAt = 0; move(k == 'L' ? -1 : 1); } else if (held == k) held = 0; return; }
    if (!down) return;
    if (k == 'U' || k == 'A') { static const int kick[] = {0, -1, 1, -2, 2}; for (int d : kick) if (fits(x + d, y, rot + 1)) { x += d; rot = (rot + 1) & 3; break; } }
    if (k == 'B') { while (fits(x, y + 1, rot)) y++; fallAt = 1; dropNow = true; }
  }
  bool dropNow = false;
  void step(uint32_t now) override {
    if (held) {
      if (!repeatAt) repeatAt = now + 220;
      else if ((int32_t)(now - repeatAt) >= 0) { move(held == 'L' ? -1 : 1); repeatAt = now + 70; }
    }
    if (dropNow) { dropNow = false; lock(now); fallAt = now + fallMs(); return; }
    if ((int32_t)(now - fallAt) < 0) return;
    bool first = fallAt == 0 && !soft;
    fallAt = now + fallMs();
    if (first) return;
    if (fits(x, y + 1, rot)) y++; else lock(now);
  }
  void draw(Canvas &c, uint32_t) override {
    for (int r = 0; r < H; r++) { c.set(W, r, {35, 38, 55}); for (int i = 0; i < W; i++) if (cell[r][i]) c.set(i, r, dimRgb(color(cell[r][i]), 0.6f)); }
    int g = y;
    while (fits(x, g + 1, rot)) g++;
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) if (!over && solid(kind, rot, i, j) && g + j >= 0) c.set(x + i, g + j, dimRgb(color(kind), 0.16f));
    for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
      if (!over && solid(kind, rot, i, j) && y + j >= 0) c.set(x + i, y + j, color(kind));
      if (solid(nextKind, 0, i, j)) c.set(12 + i, j, color(nextKind));
    }
    for (int i = 0; i < lines % 5; i++) c.rect(12, 14 - i * 2, 3, 1, {90, 110, 180});  // progress to the next speed
  }
};

struct Breakout : Arcade {
  float bx = 7.5f, by = 13, vx = 0.2f, vy = -0.24f, px = 6;
  uint8_t brick[5][8];
  int lives = 3, left = 0, level = 0;
  int move = 0;
  bool stuck = true;
  Breakout() { build(); }
  void build() { left = 40; memset(brick, 1, sizeof brick); stuck = true; }
  void key(int, char k, bool down) override {
    int d = k == 'L' ? -1 : k == 'R' ? 1 : 0;
    if (d) { if (down) move = d; else if (move == d) move = 0; }
    else if (down) stuck = false;
  }
  void step(uint32_t now) override {
    px += move * 0.45f;
    px = px < 0 ? 0 : px > 12 ? 12 : px;
    if (stuck) { bx = px + 1.5f; by = 13.9f; vy = -0.24f - level * 0.03f; vx = gameRand(2) ? 0.2f : -0.2f; return; }
    bx += vx;
    if (bx < 0) { bx = -bx; vx = -vx; } else if (bx > 15) { bx = 30 - bx; vx = -vx; }
    if (hit()) { vx = -vx; bx += vx; }
    by += vy;
    if (by < 0) { by = -by; vy = -vy; }
    if (hit()) { vy = -vy; by += vy; }
    if (!left) { level++; build(); return; }
    if (vy > 0 && by >= 14 && by < 15.2f && bx > px - 0.9f && bx < px + 3.9f) {
      by = 14; vy = -vy;
      vx = (bx - px - 1.5f) * 0.14f;  // where it lands on the paddle sets the angle
      if (fabsf(vx) < 0.05f) vx = 0.05f;
    }
    if (by > 16) { stuck = true; if (--lives <= 0) end(now); }
  }
  bool hit() {
    int x = (int)lroundf(bx), y = (int)lroundf(by) - 2;
    if (y < 0 || y > 4 || x < 0 || x > 15 || !brick[y][x / 2]) return false;
    brick[y][x / 2] = 0; left--; score++;
    return true;
  }
  void draw(Canvas &c, uint32_t) override {
    static const Rgb rows[] = {{235, 40, 50}, {255, 130, 20}, {255, 210, 40}, {50, 200, 70}, {50, 120, 255}};
    for (int y = 0; y < 5; y++) for (int x = 0; x < 8; x++) if (brick[y][x]) { c.set(x * 2, y + 2, rows[y]); c.set(x * 2 + 1, y + 2, dimRgb(rows[y], 0.65f)); }
    for (int i = 0; i < lives; i++) c.set(i * 2, 0, {120, 30, 40});
    c.rect((int)lroundf(px), 15, 4, 1, {120, 210, 255});
    c.set((int)lroundf(bx), (int)lroundf(by), WHITE);
  }
};

struct Pong : Arcade {
  float y[2] = {6, 6}, bx = 7.5f, by = 7.5f, vx = 0.22f, vy = 0.1f;
  int move[2] = {0, 0}, points[2] = {0, 0};
  bool human = false;  // becomes true when a second player presses a key
  uint32_t pauseUntil = 0;
  bool started = false;
  void key(int p, char k, bool down) override {
    p = p ? 1 : 0;
    if (p) human = true;
    int d = k == 'U' ? -1 : k == 'D' ? 1 : 0;
    if (d) { if (down) move[p] = d; else if (move[p] == d) move[p] = 0; }
  }
  void serve(uint32_t now, int dir) { bx = by = 7.5f; vx = 0.22f * dir; vy = (gameRand(21) - 10.0f) / 50; pauseUntil = now + 1500; }
  void step(uint32_t now) override {
    if (!started) { started = true; serve(now, 1); pauseUntil = now + 1000; }
    if (!human) { float d = by - 1.5f - y[1]; move[1] = vx > 0 && bx > 5 && fabsf(d) > 0.7f ? (d > 0 ? 1 : -1) : 0; }
    for (int p = 0; p < 2; p++) { y[p] += move[p] * (p && !human ? 0.19f : 0.42f); y[p] = y[p] < 0 ? 0 : y[p] > 12 ? 12 : y[p]; }
    if ((int32_t)(now - pauseUntil) < 0) return;
    bx += vx; by += vy;
    if (by < 0) { by = -by; vy = -vy; } else if (by > 15) { by = 30 - by; vy = -vy; }
    int p = bx < 1 ? 0 : bx > 14 ? 1 : -1;
    if (p < 0 || (p == 0) != (vx < 0)) return;
    float off = by - y[p] - 1.5f;
    if (fabsf(off) < 2.4f) {
      float s = fabsf(vx) * 1.06f;
      vx = (p ? -1 : 1) * (s > 0.55f ? 0.55f : s);
      vy += off * 0.07f;
      vy = vy > 0.4f ? 0.4f : vy < -0.4f ? -0.4f : vy;
      bx = p ? 14 : 1;
    } else if (bx < -0.5f || bx > 15.5f) {
      points[1 - p]++;
      score = points[0];
      if (points[1 - p] >= 5) return end(now);
      serve(now, p ? -1 : 1);
    }
  }
  void draw(Canvas &c, uint32_t now) override {
    const Rgb a = {255, 150, 40}, b = {70, 170, 255};
    if (started && (int32_t)(now - pauseUntil) < 0) {
      char s[2] = {(char)('0' + points[0]), 0};
      text(c, 3, 5, s, a); s[0] = '0' + points[1]; text(c, 10, 5, s, b);
    } else {
      for (int i = 1; i < 16; i += 3) c.set(7, i, {30, 32, 45});
      c.set((int)lroundf(bx), (int)lroundf(by), WHITE);
    }
    c.rect(0, (int)lroundf(y[0]), 1, 4, a);
    c.rect(15, (int)lroundf(y[1]), 1, 4, b);
  }
};

inline Arcade *newArcade(const char *n) {
  if (!strcmp(n, "snake")) return new Snake;
  if (!strcmp(n, "blocks")) return new Blocks;
  if (!strcmp(n, "breakout")) return new Breakout;
  if (!strcmp(n, "pong")) return new Pong;
  return nullptr;
}
