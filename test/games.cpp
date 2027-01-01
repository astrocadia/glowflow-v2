// Plays hundreds of random games to catch crashes, hangs and rule mistakes.
#include <cstdio>
#include <cstdlib>
#include <memory>
#include "../firmware/src/games.h"
#define CHECK(x) do { if (!(x)) { printf("FAIL line %d: %s\n", __LINE__, #x); return 1; } } while (0)
int main() {
  uint8_t f[768];
  Canvas c{f};
  for (const char *n : {"snake", "blocks", "breakout", "pong"})
    for (int seed = 1; seed <= 100; seed++) {
      gameSeed = seed * 7919;
      srand(seed);
      std::unique_ptr<Arcade> g(newArcade(n));
      uint32_t ms = 1000;
      for (int i = 0; !g->over && i < 60000; i++, ms += 33) {
        if (rand() % 4 == 0) g->key(0, "LRUDAB"[rand() % 6], rand() % 3);
        g->frame(c, ms);
      }
      if (!g->over) { printf("%s seed %d never ended\n", n, seed); return 1; }
      for (int i = 0; i < 60; i++, ms += 33) g->frame(c, ms);
    }
  // blocks: every rotation keeps four cells inside the box; a full row clears
  for (int k = 1; k <= 7; k++) for (int r = 0; r < 4; r++) { int n = 0; for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) n += Blocks::solid(k, r, i, j); if (n != 4) printf("piece %d rot %d cells %d\n", k, r, n); CHECK(n == 4); }
  { Blocks b; memset(b.cell[15], 1, 10); b.cell[14][0] = 3; b.kind = 2; b.x = 6; b.y = 11; b.lock(5); CHECK(b.lines == 1 && b.score == 1 && b.cell[15][0] == 3 && b.cell[14][0] == 0); }
  { Snake s; s.food = 0x86; s.step(1); CHECK(s.score == 1 && s.body.size() == 4); s.key(0, 'L', true); s.key(0, 'U', true); CHECK(s.turns.size() == 1); }
  puts("game tests passed");
}
