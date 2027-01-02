// Checks the clock and verse screens.
#include <cstdio>
#include <utility>
#include <vector>
#include "../firmware/src/widgets.h"
#define CHECK(x) do { if (!(x)) { printf("FAIL line %d: %s\n", __LINE__, #x); return 1; } } while (0)
int main() {
  static uint8_t f[768];
  Canvas c{f};
  std::vector<std::pair<int, int>> ring; for (int i = 0; i < 60; i++) { int x, y; ringPos(i, x, y); CHECK(x == 0 || y == 0 || x == 15 || y == 15); for (auto &p : ring) CHECK(p != std::make_pair(x, y)); ring.push_back({x, y}); }
  { struct tm t{}; for (t.tm_hour = 0; t.tm_hour < 24; t.tm_hour++) for (t.tm_min = 0; t.tm_min < 60; t.tm_min++) { drawClock(c, t, false); drawClock(c, t, true); } }
  // verses: every one is complete and drawable, and the day picks one
  for (int i = 0; i < VERSE_COUNT; i++) { const char *bar = strchr(VERSES[i], '|'); CHECK(bar && bar - VERSES[i] < 28 && strlen(bar) > 8); for (const char *p = VERSES[i]; *p; p++) CHECK(*p == '|' || *p == ' ' || glyph(*p).bits); }
  { struct tm a{}, b{}; a.tm_year = b.tm_year = 127; b.tm_yday = 1; Verse v = verseFor(a); CHECK(strcmp(v.text, verseFor(b).text)); CHECK(!strcmp(v.text, verseFor(a).text));
    uint32_t end = verseMs(v); CHECK(end < 60000); printf("verse %s lasts %u ms\n", v.ref, end);
    for (uint32_t m : {500u, 2000u, 4000u, 7000u, end - 3500, end - 2500}) { drawVerse(c, v, m); } drawVerse(c, v, end - 1); for (int i = 9 * 48; i < 768; i++) CHECK(!f[i]); for (int i = 0; i < 4; i++) { drawVerse(c, v, 1500 + i * 500); } }
  puts("screen tests passed");
}
