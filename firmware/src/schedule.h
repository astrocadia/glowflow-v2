// Weekly schedule logic, free of Arduino dependencies so it can be tested on a PC.
#pragma once
#include <stdint.h>
#include <vector>

static const int WEEK_MIN = 7 * 1440;

struct SchedEvent {
  uint8_t days;      // bit 0 = Sunday
  uint16_t minute;   // minute of the day
};

// Returns the most recent event in the window (last, now], or -1. Both are
// minutes of the week. last < 0 means "just learned the time": the whole past
// week is searched so the lights land in the state they should be in.
// When the clock steps back (DST), nothing fires and last is kept, so events
// in the repeated hour do not run twice.
inline int scheduleDue(const std::vector<SchedEvent> &ev, int &last, int now) {
  int window = last < 0 ? WEEK_MIN : (now - last + WEEK_MIN) % WEEK_MIN;
  if (window == 0 || (last >= 0 && window > WEEK_MIN - 180)) return -1;
  last = now;
  int best = -1, bestAge = WEEK_MIN;
  for (size_t i = 0; i < ev.size(); i++)
    for (int d = 0; d < 7; d++) {
      if (!(ev[i].days & (1 << d))) continue;
      int age = (now - (d * 1440 + ev[i].minute) + WEEK_MIN) % WEEK_MIN;
      if (age < window && age <= bestAge) { best = (int)i; bestAge = age; }
    }
  return best;
}
