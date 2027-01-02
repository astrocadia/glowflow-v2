// Live screens: the clock and the verse of the day. Pure drawing from plain data, so
// they can be rendered and checked on a PC.
#pragma once
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include "draw.h"
#include "verses.h"

inline void drawMessage(Canvas &c, const char *s, uint32_t ms) { c.clear(); textScroll(c, 5, s, {255, 190, 60}, ms); }

// ---- clock: the 60 edge pixels are the seconds
inline void ringPos(int i, int &x, int &y) {
  i = (i + 8) % 60;  // start at top centre
  if (i < 15) { x = i; y = 0; } else if (i < 30) { x = 15; y = i - 15; } else if (i < 45) { x = 45 - i; y = 15; } else { x = 0; y = 60 - i; }
}
inline void drawClock(Canvas &c, const struct tm &t, bool h24) {
  c.clear();
  for (int i = 0; i < 60; i++) {
    int x, y;
    ringPos(i, x, y);
    c.set(x, y, i == t.tm_sec ? WHITE : i < t.tm_sec ? Rgb{0, 90, 200} : i % 5 == 0 ? Rgb{40, 45, 70} : BLACK);
  }
  int h = h24 ? t.tm_hour : (t.tm_hour + 11) % 12 + 1;
  Rgb hour = {255, 190, 60}, minute = {230, 240, 255};
  if (h >= 10 || h24) { bigDigit(c, 2, 2, h / 10, hour, false); bigDigit(c, 9, 2, h % 10, hour, false); }
  else bigDigit(c, 5, 2, h, hour, false);
  bigDigit(c, 2, 9, t.tm_min / 10, minute, false);
  bigDigit(c, 9, 9, t.tm_min % 10, minute, false);
}

// ---- verse of the day: changes at local midnight
struct Verse { char ref[28]; const char *text; };
inline Verse verseFor(const struct tm &t) {
  const char *v = VERSES[(t.tm_year * 366 + t.tm_yday) % VERSE_COUNT], *bar = strchr(v, '|');
  Verse out;
  snprintf(out.ref, sizeof out.ref, "%.*s", (int)(bar - v), v);
  out.text = bar + 1;
  return out;
}
static const int VERSE_GAP = 10, VERSE_STEP_MS = 65;
inline uint32_t verseMs(const Verse &v) { return (16 + textWidth(v.text) + VERSE_GAP + textWidth(v.ref) + 2) * VERSE_STEP_MS; }
inline void drawVerse(Canvas &c, const Verse &v, uint32_t ms) {
  static const char *const book[] = {".#####.#####.", "#-----#-----#", "#######-#####", "#-----#-----#", "######.######", "bbbbbb.bbbbbb", "......b......"};
  c.clear();
  int shine = (int)(ms / 70 % 60) - 8;
  for (int j = 0; j < 7; j++) for (int i = 0; i < 13; i++) {
    char k = book[j][i];
    if (k == '#' || k == '-') c.set(i + 1, j + 1, mixRgb(k == '#' ? Rgb{200, 180, 130} : Rgb{95, 75, 50}, {255, 250, 220}, abs(i + j - shine) < 2 ? 0.8f : 0));
    else if (k == 'b') c.set(i + 1, j + 1, {150, 40, 30});
  }
  int x = 16 - (int)(ms % verseMs(v) / VERSE_STEP_MS);
  text(c, x, 10, v.text, WHITE);
  text(c, x + textWidth(v.text) + VERSE_GAP, 10, v.ref, {255, 180, 40});
}
