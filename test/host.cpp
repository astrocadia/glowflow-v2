#include <cassert>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <set>
#include <string>
#include "../firmware/src/gfa.h"
#include "../firmware/src/schedule.h"
static std::vector<uint8_t> rd(std::string p) { std::ifstream f(p, std::ios::binary); return {std::istreambuf_iterator<char>(f), {}}; }
#define CHECK(x) do { if (!(x)) { printf("FAIL line %d: %s\n", __LINE__, #x); return 1; } } while (0)
int main() {
  for (int i = 0; i < 3; i++) {
    auto f = rd("test/tmp/a" + std::to_string(i) + ".gfa"), want = rd("test/tmp/a" + std::to_string(i) + ".rgb");
    GfaInfo g; CHECK(gfaParse(f.data(), f.size(), g)); CHECK(!gfaParse(f.data(), f.size() - 1, g));
    CHECK(gfaParse(f.data(), f.size(), g)); CHECK(want.size() == g.frames * 768u); CHECK(gfaU16(&f[g.durOff + 2]) == 51);
    uint8_t pal[768] = {0}, out[768]; memcpy(pal, &f[g.palOff], g.palCount * 3);
    for (int k = 0; k < g.frames; k++) { gfaExpand(g.mode, &f[g.dataOff + k * g.frameBytes], pal, out); CHECK(!memcmp(out, &want[k * 768], 768)); }
  }
  for (int r = 0; r < 4; r++) { std::set<int> s; for (int y = 0; y < 16; y++) for (int x = 0; x < 16; x++) s.insert(panelIndex(x, y, r)); CHECK(s.size() == 256); }
  CHECK(panelIndex(15, 15, 0) == 0 && panelIndex(0, 15, 0) == 15 && panelIndex(0, 14, 0) == 16 && panelIndex(15, 14, 0) == 31);
  CHECK(panelIndex(0, 0, 1) == panelIndex(15, 0, 0) && panelIndex(0, 0, 2) == panelIndex(15, 15, 0));
  const int mon = 1440; std::vector<SchedEvent> ev = {{127, 18 * 60}, {127, 23 * 60}}; int last = -1;
  CHECK(scheduleDue(ev, last, mon + 20 * 60) == 0);            // boot at 8pm: on
  CHECK(scheduleDue(ev, last, mon + 20 * 60) == -1);
  CHECK(scheduleDue(ev, last, mon + 20 * 60 + 1) == -1);
  CHECK(scheduleDue(ev, last, mon + 23 * 60) == 1);            // off at 11pm, once
  CHECK(scheduleDue(ev, last, mon + 23 * 60 + 1) == -1);
  last = -1; CHECK(scheduleDue(ev, last, 5) == 1);             // Sunday 00:05 looks back to Saturday
  ev = {{1, 90}, {1, 150}}; last = 80;
  CHECK(scheduleDue(ev, last, 90) == 0); CHECK(scheduleDue(ev, last, 119) == -1);
  CHECK(scheduleDue(ev, last, 60) == -1 && last == 119); CHECK(scheduleDue(ev, last, 90) == -1); // clocks go back: no repeat
  last = 119; CHECK(scheduleDue(ev, last, 180) == 1);          // clocks go forward past an event: still runs
  last = WEEK_MIN - 1; ev = {{1, 0}}; CHECK(scheduleDue(ev, last, 0) == 0); // week wrap
  ev = {}; last = -1; CHECK(scheduleDue(ev, last, 7) == -1);
  puts("host tests passed");
}
