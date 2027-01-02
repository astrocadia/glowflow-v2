// GlowFlow v2: plays animations from onboard flash on a 16x16 WS2812B panel
// and serves the web app that manages them.
#include <Arduino.h>
#include <ArduinoJson.h>
#include <DNSServer.h>
#include <ESPmDNS.h>
#include <FastLED.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <Update.h>
#include <WiFi.h>
#include <esp_http_server.h>
#include <nvs.h>
#include <algorithm>
#include <vector>

#include "games.h"
#include "gfa.h"
#include "schedule.h"
#include "widgets.h"

#define VERSION "2.2.0"
#define PIN_LEDS 16
#define PIN_RELAY 2
#define PIN_BUTTON 4
#define PIN_BUTTON_LED 13
#define DEFAULT_MILLIAMPS 5500  // LED current limit until one is chosen in Settings
#define HOSTNAME "glowflow"

extern const uint8_t pageStart[] asm("_binary_web_dist_index_html_gz_start");
extern const uint8_t pageEnd[] asm("_binary_web_dist_index_html_gz_end");

// One lock for player state, LEDs and flash. Flash writes stall both cores, so
// they must never overlap an LED refresh.
static SemaphoreHandle_t mtx;
struct Lock {
  Lock() { xSemaphoreTakeRecursive(mtx, portMAX_DELAY); }
  ~Lock() { xSemaphoreGiveRecursive(mtx); }
};

// Live screens appear in playlists under these ids, next to animations.
static const char *const WIDGETS[] = {"@clock", "@verse"};
static bool isWidget(const String &id) { return id.length() && id[0] == '@'; }
static bool clock24 = false;

struct Meta { String id, name; uint16_t frames; uint32_t size; };
struct Item { String id; bool secs; uint16_t n; };
struct Playlist { String id, name; bool shuffle; std::vector<Item> items; };
struct Action { bool on; String playlist; int bri; };

static CRGB leds[256];
static uint8_t lut[3][256];
static uint8_t rotation = 0;
static uint32_t maxMilliamps = DEFAULT_MILLIAMPS;
static Preferences prefs;
static DNSServer dns;
static httpd_handle_t httpd;

static std::vector<Meta> anims;
static std::vector<Playlist> playlists;
static std::vector<String> cycleSkip;  // playlists and screens left out of "cycle"
static std::vector<SchedEvent> events;
static std::vector<Action> actions;
static String timezone_;

static bool power = true;
static uint8_t brightness = 85;
static bool brightnessDirty = false;
static uint32_t brightnessAt = 0;
static size_t usedBytes = 0, totalBytes = 0;  // cached: measuring takes 100+ ms and would stall playback
static uint32_t rev = 1;  // bumped when animations or config change

static const char *DEFAULT_CONFIG =
    "{\"tz\":\"EST5EDT,M3.2.0,M11.1.0\",\"gamma\":1.8,\"rgb\":[100,100,100],"
    "\"rot\":0,\"playlists\":[],\"schedule\":[]}";

// ---------------------------------------------------------------- animation source

struct Source {
  File file;
  uint8_t *mem = nullptr;
  GfaInfo info;
  uint8_t pal[768];
  bool ok = false;

  bool read(uint32_t off, void *buf, size_t n) {
    if (mem) { memcpy(buf, mem + off, n); return true; }
    return file.seek(off) && file.read((uint8_t *)buf, n) == n;
  }
  bool start(uint32_t size) {
    uint8_t h[GFA_HEADER];
    memset(pal, 0, sizeof pal);
    ok = size >= GFA_HEADER && read(0, h, sizeof h) && gfaParse(h, size, info) &&
         read(info.palOff, pal, info.palCount * 3);
    return ok;
  }
  void close() {
    if (file) file.close();
    free(mem);
    mem = nullptr;
    ok = false;
  }
  bool frame(uint16_t i, uint8_t *rgb, uint16_t &dur) {
    static uint8_t buf[768];
    uint8_t d[2];
    if (!ok || !read(info.durOff + i * 2u, d, 2) || !read(info.dataOff + i * info.frameBytes, buf, info.frameBytes))
      return false;
    gfaExpand(info.mode, buf, pal, rgb);
    dur = std::max<uint16_t>(gfaU16(d), 15);
    return true;
  }
};

static String animPath(const String &id) { return "/a/" + id + ".gfa"; }

static bool validId(const String &id) {
  if (id.length() != 8) return false;
  for (char c : id) if (!isxdigit((uint8_t)c)) return false;
  return true;
}

static const Meta *findAnim(const String &id) {
  for (auto &a : anims) if (a.id == id) return &a;
  return nullptr;
}

static bool playable(const String &id) {
  for (auto w : WIDGETS) if (id == w) return true;
  return findAnim(id) != nullptr;
}

static void scanAnims() {
  usedBytes = LittleFS.usedBytes();
  totalBytes = LittleFS.totalBytes();
  anims.clear();
  File dir = LittleFS.open("/a");
  for (File f = dir.openNextFile(); f; f = dir.openNextFile()) {
    String n = f.name();
    uint8_t h[GFA_HEADER];
    GfaInfo g;
    if (n.endsWith(".gfa") && f.read(h, sizeof h) == sizeof h && gfaParse(h, f.size(), g))
      anims.push_back({n.substring(0, 8), g.name, g.frames, (uint32_t)f.size()});
  }
  std::sort(anims.begin(), anims.end(), [](const Meta &a, const Meta &b) {
    int c = strcasecmp(a.name.c_str(), b.name.c_str());
    return c ? c < 0 : a.id < b.id;
  });
}

// ---------------------------------------------------------------- player

static Source cur;                 // animation from flash
static Source draft;               // unsaved animation sent by the editor
static String curId, active = "all";
static bool solo = false;          // one animation pinned by "play now"
static std::vector<Item> queue;
static size_t queuePos = 0;
static uint16_t frameNo = 0, loopsDone = 0;
static uint32_t nextAt = 0, itemStart = 0;
enum Live { LIVE_OFF, LIVE_FRAME, LIVE_DRAFT, LIVE_GAME };
static Live live = LIVE_OFF;
static uint32_t liveSeen = 0;
static uint8_t rgbFrame[768];
static Arcade *arcade = nullptr;
static String arcadeName;
static int arcadeBest = 0;

static uint32_t showUs = 0;  // a whole frame takes about 7700; much less means it was cut short

static void pushLeds() {
  for (int y = 0; y < 16; y++)
    for (int x = 0; x < 16; x++) {
      const uint8_t *p = rgbFrame + (y * 16 + x) * 3;
      leds[panelIndex(x, y, rotation)] = CRGB(lut[0][p[0]], lut[1][p[1]], lut[2][p[2]]);
    }
  if (!power) return;
  uint32_t t = micros();
  FastLED.show();
  showUs = micros() - t;
}

static void blank() { memset(rgbFrame, 0, sizeof rgbFrame); pushLeds(); }

static void queuePlaylist(const Playlist &p) {
  size_t from = queue.size();
  for (auto &it : p.items) if (playable(it.id)) queue.push_back(it);
  if (p.shuffle)
    for (size_t n = queue.size() - from; n > 1; n--) std::swap(queue[from + n - 1], queue[from + esp_random() % n]);
}

// Every playlist in turn, with the live screens after each one.
static void queueCycle() {
  auto wanted = [](const String &id) { return std::find(cycleSkip.begin(), cycleSkip.end(), id) == cycleSkip.end(); };
  auto addScreens = [&] {
    if (wanted("@clock")) queue.push_back({"@clock", true, 15});
    if (wanted("@verse")) queue.push_back({"@verse", false, 1});
  };
  for (auto &p : playlists) {
    size_t before = queue.size();
    if (wanted(p.id)) queuePlaylist(p);
    if (queue.size() > before) addScreens();
  }
  if (playlists.empty()) for (auto &a : anims) queue.push_back({a.id, true, 15});
  if (queue.empty() || playlists.empty()) addScreens();
}

static void buildQueue() {
  queue.clear();
  for (auto &p : playlists) if (p.id == active) queuePlaylist(p);
  if (active == "all") for (auto &a : anims) queue.push_back({a.id, true, 15});
  if (active == "cycle") queueCycle();
  queuePos = 0;
}

// Draws a live screen. ms is how long it has been up.
static void drawWidget(const String &id, uint32_t ms, Canvas c) {
  time_t t = time(nullptr);
  struct tm tm;
  localtime_r(&t, &tm);
  if (id == "@clock") {
    if (t < 1700000000) drawMessage(c, "...", ms); else drawClock(c, tm, clock24);
  } else if (id == "@verse") {
    if (t < 1700000000) drawMessage(c, "...", ms); else drawVerse(c, verseFor(tm), ms);
  }
}

static void widgetTick(uint32_t now) {
  uint32_t up = now - itemStart;
  if (curId == "@verse") {
    time_t t = time(nullptr);
    struct tm tm;
    localtime_r(&t, &tm);
    loopsDone = up / (t < 1700000000 ? 5000 : verseMs(verseFor(tm)));
  } else loopsDone = up / 10000;
  drawWidget(curId, up, Canvas{rgbFrame});
  pushLeds();
  nextAt = now + 50;
}

static void startAnim(const String &id) {
  if (isWidget(id)) {
    cur.close();
    curId = id;
  } else if (!cur.ok || id != curId) {
    cur.close();
    curId = "";
    cur.file = LittleFS.open(animPath(id));
    if (cur.file && cur.start(cur.file.size())) curId = id;
    else cur.close();
  }
  frameNo = loopsDone = 0;
  itemStart = nextAt = millis();
}

static void playQueue() {
  if (queue.empty()) { cur.close(); curId = ""; blank(); return; }
  startAnim(queue[queuePos].id);
}

static void step(int dir) {
  if (queue.empty()) return playQueue();
  if (dir > 0 && queuePos + 1 >= queue.size()) {
    String last = queue[queuePos].id;
    buildQueue();  // reshuffles when the playlist is shuffled
    if (queue.size() > 1 && queue[0].id == last) std::swap(queue[0], queue[queue.size() - 1]);
  } else {
    queuePos = (queuePos + queue.size() + dir) % queue.size();
  }
  playQueue();
}

static void setActive(const String &id) {
  active = id;
  solo = false;
  prefs.putString("active", id);
  buildQueue();
  playQueue();
}

// Called after animations or playlists change; keeps the current item if possible.
static void refreshQueue() {
  bool known = active == "all" || active == "cycle";
  for (auto &p : playlists) known |= p.id == active;
  if (!known) { active = "all"; prefs.putString("active", active); }
  size_t pos = queuePos;
  buildQueue();
  if (solo && playable(curId)) return;
  solo = false;
  // A screen can be queued several times: prefer the same spot.
  if (pos < queue.size() && queue[pos].id == curId) { queuePos = pos; return; }
  for (size_t i = 0; i < queue.size(); i++)
    if (queue[i].id == curId) { queuePos = i; return; }
  playQueue();
}

static void endLive() {
  if (live == LIVE_OFF) return;
  live = LIVE_OFF;
  delete arcade;
  arcade = nullptr;
  draft.close();
  frameNo = 0;
  nextAt = itemStart = millis();
  if (!cur.ok) blank();
}

static void setPower(bool on) {
  if (on == power) return;
  if (!on) {
    // Leave the data line idle and the panel dark before cutting its supply.
    FastLED.clear(true);
    power = false;
    digitalWrite(PIN_RELAY, LOW);
  } else {
    digitalWrite(PIN_RELAY, HIGH);
    delay(60);  // relay contacts and panel supply settle
    power = true;
    nextAt = millis();
    pushLeds();
  }
}

static void setBrightness(int v) {
  brightness = constrain(v, 1, 255);
  FastLED.setBrightness(brightness);
  brightnessDirty = true;
  brightnessAt = millis();
  if (power) FastLED.show();
}

static void playerTick() {
  uint32_t now = millis();
  if (live != LIVE_OFF && now - liveSeen > 45000) endLive();
  if (power && live == LIVE_GAME && (int32_t)(now - nextAt) >= 0) {
    bool was = arcade->over;
    Canvas c{rgbFrame};
    arcade->frame(c, now);
    pushLeds();
    nextAt = now + 33;
    if (arcade->over && !was && arcade->score > arcadeBest) prefs.putInt(("hi_" + arcadeName).c_str(), arcadeBest = arcade->score);
  }
  if (!power || live == LIVE_GAME || live == LIVE_FRAME || (int32_t)(now - nextAt) < 0) return;
  Source &s = live == LIVE_DRAFT ? draft : cur;
  bool widget = live == LIVE_OFF && isWidget(curId);
  if (!s.ok && !widget) { nextAt = now + 500; return; }

  if (live == LIVE_OFF && !solo && queuePos < queue.size()) {
    Item &it = queue[queuePos];
    bool done = it.secs ? now - itemStart >= it.n * 1000u : loopsDone >= it.n;
    if (done) { step(1); return; }
  }
  if (widget) return widgetTick(now);
  uint16_t dur = 100;
  if (!s.frame(frameNo, rgbFrame, dur)) { s.close(); curId = ""; nextAt = now + 500; return; }
  pushLeds();
  if (++frameNo >= s.info.frames) { frameNo = 0; if (loopsDone < 65535) loopsDone++; }
  nextAt += dur;
  if ((int32_t)(now - nextAt) > 100) nextAt = now + dur;  // fell behind: resync
}

static void playerTask(void *) {
  for (;;) {
    { Lock l; playerTick(); }
    vTaskDelay(pdMS_TO_TICKS(3));
  }
}

// ---------------------------------------------------------------- config

static bool writeFile(const char *path, const char *data, size_t n) {
  String tmp = String(path) + ".tmp";
  File f = LittleFS.open(tmp, "w");
  bool ok = f && f.write((const uint8_t *)data, n) == n;
  f.close();
  ok = ok && LittleFS.rename(tmp, path);
  if (!ok) LittleFS.remove(tmp);
  return ok;
}

static bool applyConfig(const char *json, size_t n) {
  JsonDocument d;
  if (deserializeJson(d, json, n) || !d["playlists"].is<JsonArray>() || !d["schedule"].is<JsonArray>()) return false;
  playlists.clear();
  for (JsonObject p : d["playlists"].as<JsonArray>()) {
    Playlist pl{p["id"] | "", p["name"] | "", p["shuffle"] | false, {}};
    for (JsonObject i : p["items"].as<JsonArray>())
      pl.items.push_back({i["a"] | "", i["secs"] | true, (uint16_t)constrain(i["n"] | 15, 1, 65000)});
    playlists.push_back(pl);
  }
  cycleSkip.clear();
  for (JsonVariant v : d["cycle"]["skip"].as<JsonArray>()) cycleSkip.push_back(v.as<String>());
  events.clear();
  actions.clear();
  for (JsonObject e : d["schedule"].as<JsonArray>()) {
    if (!(e["en"] | true)) continue;
    events.push_back({(uint8_t)(e["days"] | 0), (uint16_t)constrain(e["t"] | 0, 0, 1439)});
    actions.push_back({e["on"] | true, e["pl"] | "", e["bri"] | 0});
  }
  float gamma = constrain(d["gamma"] | 1.8f, 1.0f, 3.0f);
  for (int c = 0; c < 3; c++) {
    float k = constrain(d["rgb"][c] | 100, 10, 100) / 100.0f;
    for (int i = 0; i < 256; i++) lut[c][i] = lroundf(powf(i / 255.0f, gamma) * 255 * k);
  }
  rotation = (d["rot"] | 0) & 3;
  maxMilliamps = constrain(d["maxMa"] | DEFAULT_MILLIAMPS, 500, 15000);
  FastLED.setMaxPowerInVoltsAndMilliamps(5, maxMilliamps);
  clock24 = d["screens"]["h24"] | false;
  String tz = d["tz"] | "UTC0";
  if (tz != timezone_) {
    timezone_ = tz;
    setenv("TZ", tz.c_str(), 1);
    tzset();
  }
  return true;
}

static void scheduleTick() {
  static uint32_t lastCheck = 0;
  static int lastMinute = -1;
  if (millis() - lastCheck < 1000) return;
  lastCheck = millis();
  time_t t = time(nullptr);
  if (t < 1700000000) return;
  struct tm tm;
  localtime_r(&t, &tm);
  Lock l;
  int i = scheduleDue(events, lastMinute, tm.tm_wday * 1440 + tm.tm_hour * 60 + tm.tm_min);
  if (i < 0) return;
  Action a = actions[i];
  if (a.on) {
    if (a.bri > 0) setBrightness(a.bri);
    if (a.playlist.length()) setActive(a.playlist);
  }
  setPower(a.on);
}

// ---------------------------------------------------------------- wifi

static bool apOn = false;
static uint32_t offlineSince = 0, onlineSince = 0, lastRetry = 0;
static bool everOnline = false, mdnsUp = false;
static volatile bool wifiPending = false;
static String newSsid, newPass;
static uint32_t rebootAt = 0;

static void startAp() {
  apOn = true;
  WiFi.setAutoReconnect(false);  // constant rescans would make the AP unusable
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAP("GlowFlow-Setup");
  dns.start(53, "*", WiFi.softAPIP());
  Serial.println("Setup network GlowFlow-Setup is up");
}

static void wifiTick() {
  uint32_t now = millis();
  if (apOn) dns.processNextRequest();
  if (wifiPending) {
    Lock l;  // credentials are written to flash
    wifiPending = false;
    offlineSince = lastRetry = now;
    WiFi.disconnect();
    WiFi.begin(newSsid.c_str(), newPass.c_str());
    newPass = "";
  }
  if (WiFi.status() == WL_CONNECTED) {
    if (!onlineSince) {
      onlineSince = std::max<uint32_t>(now, 1);  // 0 means unset
      everOnline = true;
      Serial.printf("Connected: http://%s  http://" HOSTNAME ".local\n", WiFi.localIP().toString().c_str());
      if (mdnsUp) MDNS.end();
      mdnsUp = MDNS.begin(HOSTNAME);
      if (mdnsUp) MDNS.addService("http", "tcp", 80);
      configTzTime(timezone_.c_str(), "pool.ntp.org", "time.google.com");
    }
    offlineSince = 0;
    if (apOn && now - onlineSince > 60000) {  // leave time to read the new address
      dns.stop();
      WiFi.softAPdisconnect(true);
      WiFi.mode(WIFI_STA);
      WiFi.setAutoReconnect(true);
      apOn = false;
    }
    return;
  }
  onlineSince = 0;
  if (!offlineSince) offlineSince = std::max<uint32_t>(now, 1);  // 0 means unset
  if (!apOn && now - offlineSince > (everOnline ? 180000u : 45000u)) { startAp(); lastRetry = now; }
  if (now - lastRetry > (apOn ? 60000u : 20000u) && (!apOn || WiFi.softAPgetStationNum() == 0)) {
    lastRetry = now;
    WiFi.begin();
  }
}

// ---------------------------------------------------------------- http

static esp_err_t fail(httpd_req_t *r, const char *status, const char *msg) {
  // Closing with unread data resets the connection and loses the message.
  char junk[512];
  for (size_t n = 0; n < 262144;) {
    int got = httpd_req_recv(r, junk, sizeof junk);
    if (got <= 0) break;
    n += got;
  }
  httpd_resp_set_hdr(r, "Connection", "close");
  httpd_resp_set_status(r, status);
  httpd_resp_set_type(r, "text/plain");
  httpd_resp_sendstr(r, msg);
  return ESP_FAIL;  // closes the socket
}

static esp_err_t sendJson(httpd_req_t *r, JsonDocument &d) {
  String s;
  serializeJson(d, s);
  httpd_resp_set_type(r, "application/json");
  httpd_resp_set_hdr(r, "Cache-Control", "no-store");
  return httpd_resp_send(r, s.c_str(), s.length());
}

static esp_err_t sendOk(httpd_req_t *r) {
  httpd_resp_set_type(r, "application/json");
  return httpd_resp_sendstr(r, "{}");
}

// Browsers will not let another website add this header to a request here.
static bool trusted(httpd_req_t *r) {
  if (httpd_req_get_hdr_value_len(r, "X-GlowFlow")) return true;
  fail(r, "403 Forbidden", "Missing X-GlowFlow header");
  return false;
}

static String query(httpd_req_t *r, const char *key) {
  char q[64], v[16];
  if (httpd_req_get_url_query_str(r, q, sizeof q) != ESP_OK || httpd_query_key_value(q, key, v, sizeof v) != ESP_OK) return "";
  return v;
}

static String queryId(httpd_req_t *r) {
  String s = query(r, "id");
  s.toLowerCase();
  return validId(s) ? s : String();
}

static int recvSome(httpd_req_t *r, uint8_t *buf, size_t n) {
  for (int tries = 0; tries < 3; tries++) {
    int got = httpd_req_recv(r, (char *)buf, n);
    if (got != HTTPD_SOCK_ERR_TIMEOUT) return got;
  }
  return -1;
}

// Returns a malloc'd, zero-terminated body, or null.
static uint8_t *readBody(httpd_req_t *r, size_t maxLen) {
  size_t n = r->content_len;
  if (!n || n > maxLen || heap_caps_get_largest_free_block(MALLOC_CAP_8BIT) < n + 24000) return nullptr;
  uint8_t *b = (uint8_t *)malloc(n + 1);
  if (!b) return nullptr;
  for (size_t at = 0; at < n;) {
    int got = recvSome(r, b + at, n - at);
    if (got <= 0) { free(b); return nullptr; }
    at += got;
  }
  b[n] = 0;
  return b;
}

static bool readJson(httpd_req_t *r, JsonDocument &d) {
  uint8_t *b = readBody(r, 4096);
  bool ok = b && !deserializeJson(d, (const char *)b, r->content_len);
  free(b);
  return ok;
}

static esp_err_t getPage(httpd_req_t *r) {
  // Computers can take 5 seconds to look up a .local name, every time. Moving
  // the browser to the plain address means that happens once at most.
  char host[32] = "";
  httpd_req_get_hdr_value_str(r, "Host", host, sizeof host);
  if (!strcasecmp(host, HOSTNAME ".local") && WiFi.status() == WL_CONNECTED) {
    String to = "http://" + WiFi.localIP().toString() + "/";
    httpd_resp_set_status(r, "302 Found");
    httpd_resp_set_hdr(r, "Location", to.c_str());
    httpd_resp_set_hdr(r, "Cache-Control", "no-store");
    return httpd_resp_send(r, nullptr, 0);
  }
  httpd_resp_set_type(r, "text/html; charset=utf-8");
  httpd_resp_set_hdr(r, "Content-Encoding", "gzip");
  httpd_resp_set_hdr(r, "Cache-Control", "no-cache");
  return httpd_resp_send(r, (const char *)pageStart, pageEnd - pageStart);
}

static esp_err_t getState(httpd_req_t *r) {
  JsonDocument d;
  {
    Lock l;
    d["version"] = VERSION;
    d["power"] = power;
    d["bri"] = brightness;
    d["playing"] = curId;
    d["active"] = active;
    d["solo"] = solo;
    d["live"] = live != LIVE_OFF;
    if (live == LIVE_GAME) d["game"] = arcadeName;
    d["rev"] = rev;
    time_t t = time(nullptr);
    d["timeOk"] = t > 1700000000;
    char buf[24];
    struct tm tm;
    localtime_r(&t, &tm);
    strftime(buf, sizeof buf, "%a %H:%M", &tm);
    d["time"] = buf;
    d["used"] = usedBytes;
    d["total"] = totalBytes;
    d["heap"] = ESP.getFreeHeap();
    d["uptime"] = millis() / 1000;
    static const char *const why[] = {"unknown", "power", "external", "software", "crash", "watchdog", "watchdog", "watchdog", "sleep", "brownout", "sdio"};
    d["restart"] = why[std::min<int>(esp_reset_reason(), 10)];
    d["frameUs"] = showUs;
    // FastLED's estimate for the current picture, after the limit.
    uint8_t shown = calculate_max_brightness_for_power_mW(leds, 256, brightness, maxMilliamps * 5);
    d["ma"] = power ? calculate_unscaled_power_mW(leds, 256) * shown / 256 / 5 : 0;
    d["limited"] = power && shown < brightness;
    d["ssid"] = WiFi.SSID();
    d["ip"] = WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : String();
    d["rssi"] = WiFi.RSSI();
    d["setup"] = apOn;
  }
  return sendJson(r, d);
}

static esp_err_t postState(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  JsonDocument d;
  if (!readJson(r, d)) return fail(r, "400 Bad Request", "Invalid JSON");
  {
    Lock l;
    if (d["bri"].is<int>()) setBrightness(d["bri"]);
    if (d["active"].is<const char *>()) { endLive(); setActive(d["active"].as<String>()); }
    if (d["play"].is<const char *>()) {
      String id = d["play"].as<String>();
      if (!playable(id)) return fail(r, "404 Not Found", "No such animation");
      endLive();
      solo = true;
      startAnim(id);
    }
    if (d["step"].is<int>()) { endLive(); solo = false; step(d["step"].as<int>() < 0 ? -1 : 1); }
    if (d["power"].is<bool>()) setPower(d["power"]);
    // Lets the schedule work on networks with no internet access.
    if (d["epoch"].is<uint32_t>() && time(nullptr) < 1700000000) {
      timeval tv{(time_t)d["epoch"].as<uint32_t>(), 0};
      settimeofday(&tv, nullptr);
    }
  }
  return getState(r);
}

static esp_err_t getAnims(httpd_req_t *r) {
  JsonDocument d;
  JsonArray a = d.to<JsonArray>();
  {
    Lock l;
    for (auto &m : anims) {
      JsonObject o = a.add<JsonObject>();
      o["id"] = m.id;
      o["name"] = m.name;
      o["frames"] = m.frames;
      o["size"] = m.size;
    }
  }
  return sendJson(r, d);
}

static esp_err_t sendFile(httpd_req_t *r, const String &path, const char *type) {
  File f;
  { Lock l; if (LittleFS.exists(path)) f = LittleFS.open(path); }
  if (!f) return fail(r, "404 Not Found", "Not found");
  httpd_resp_set_type(r, type);
  httpd_resp_set_hdr(r, "Cache-Control", "no-store");
  static uint8_t buf[2048];  // the http server handles one request at a time
  esp_err_t e = ESP_OK;
  for (;;) {
    size_t n;
    { Lock l; n = f.read(buf, sizeof buf); }
    if (!n || (e = httpd_resp_send_chunk(r, (char *)buf, n)) != ESP_OK) break;
  }
  { Lock l; f.close(); }
  return e == ESP_OK ? httpd_resp_send_chunk(r, nullptr, 0) : e;
}

static esp_err_t getAnim(httpd_req_t *r) {
  String id = queryId(r);
  if (!id.length()) return fail(r, "400 Bad Request", "Bad id");
  return sendFile(r, animPath(id), "application/octet-stream");
}

static esp_err_t postAnim(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  String id = queryId(r);
  if (!id.length()) return fail(r, "400 Bad Request", "Bad id");
  size_t total = r->content_len;
  // The old version stays until the new one is complete, so both must fit.
  if (total + 24576 > totalBytes - usedBytes) return fail(r, "507 Insufficient Storage", "Not enough storage left");
  File f;
  {
    Lock l;
    f = LittleFS.open("/upload.tmp", "w");
  }
  if (!f) return fail(r, "500 Internal Server Error", "Could not write to storage");
  static uint8_t buf[2048];
  uint8_t head[GFA_HEADER] = {0};
  size_t at = 0;
  bool ok = true;
  while (ok && at < total) {
    int got = recvSome(r, buf, std::min(sizeof buf, total - at));
    if (got <= 0) { ok = false; break; }
    for (int i = 0; i < got && at + i < GFA_HEADER; i++) head[at + i] = buf[i];
    Lock l;
    ok = f.write(buf, got) == (size_t)got;
    at += got;
  }
  Lock l;
  f.close();
  GfaInfo g;
  if (!ok || !gfaParse(head, total, g)) {
    LittleFS.remove("/upload.tmp");
    return fail(r, "400 Bad Request", ok ? "Not a valid animation" : "Upload failed");
  }
  bool wasPlaying = curId == id;
  if (wasPlaying) { cur.close(); curId = ""; }
  if (!LittleFS.rename("/upload.tmp", animPath(id))) return fail(r, "500 Internal Server Error", "Could not save");
  scanAnims();
  rev++;
  if (wasPlaying) startAnim(id);
  refreshQueue();
  return sendOk(r);
}

static esp_err_t deleteAnim(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  String id = queryId(r);
  Lock l;
  if (!id.length() || !findAnim(id)) return fail(r, "404 Not Found", "No such animation");
  if (curId == id) { cur.close(); curId = ""; }
  LittleFS.remove(animPath(id));
  scanAnims();
  rev++;
  refreshQueue();
  return sendOk(r);
}

static esp_err_t getConfig(httpd_req_t *r) {
  bool have;
  { Lock l; have = LittleFS.exists("/config.json"); }
  if (have) return sendFile(r, "/config.json", "application/json");
  httpd_resp_set_type(r, "application/json");
  return httpd_resp_sendstr(r, DEFAULT_CONFIG);
}

static esp_err_t postConfig(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  uint8_t *b = readBody(r, 24576);
  if (!b) return fail(r, "400 Bad Request", "Config missing or too large");
  const char *err = nullptr;
  {
    Lock l;
    if (!applyConfig((char *)b, r->content_len)) err = "Invalid config";
    else if (!writeFile("/config.json", (char *)b, r->content_len)) err = "Could not save config";
    else { rev++; refreshQueue(); }
  }
  free(b);
  return err ? fail(r, "400 Bad Request", err) : sendOk(r);
}

// One raw 768-byte frame (what is being drawn), a whole unsaved animation, or
// an empty body to keep the preview alive.
static esp_err_t postLive(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  if (r->content_len == 0) {
    Lock l;
    liveSeen = millis();
    return sendOk(r);
  }
  { Lock l; if (live == LIVE_GAME) endLive(); }
  if (r->content_len > 768) { Lock l; draft.close(); if (live == LIVE_DRAFT) live = LIVE_FRAME; }
  uint8_t *b = readBody(r, 120000);
  if (!b) return fail(r, "413 Payload Too Large", "Too long to preview. Save it to play it.");
  Lock l;
  liveSeen = millis();
  if (r->content_len == 768) {
    memcpy(rgbFrame, b, 768);
    free(b);
    draft.close();
    live = LIVE_FRAME;
    pushLeds();
    return sendOk(r);
  }
  draft.close();
  draft.mem = b;
  if (!draft.start(r->content_len)) {
    draft.close();
    return fail(r, "400 Bad Request", "Not a valid animation");
  }
  live = LIVE_DRAFT;
  frameNo = 0;
  nextAt = millis();
  return sendOk(r);
}

static esp_err_t deleteLive(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  Lock l;
  endLive();
  return sendOk(r);
}

static esp_err_t sendFrame(httpd_req_t *r, const uint8_t *rgb) {
  httpd_resp_set_type(r, "application/octet-stream");
  httpd_resp_set_hdr(r, "Cache-Control", "no-store");
  return httpd_resp_send(r, (const char *)rgb, 768);
}

// Current picture of a live screen, for the app's previews.
static esp_err_t getWidget(httpd_req_t *r) {
  static uint8_t buf[768];
  String id = "@" + query(r, "id");
  if (!playable(id)) return fail(r, "404 Not Found", "No such screen");
  {
    Lock l;
    uint32_t ms = millis() % 1000000;
    drawWidget(id, ms, Canvas{buf});
  }
  return sendFrame(r, buf);
}

static esp_err_t getVerse(httpd_req_t *r) {
  JsonDocument d;
  time_t t = time(nullptr);
  if (t > 1700000000) {
    struct tm tm;
    localtime_r(&t, &tm);
    Verse v = verseFor(tm);
    d["ref"] = String(v.ref);
    d["text"] = v.text;
  }
  return sendJson(r, d);
}

static esp_err_t getGame(httpd_req_t *r) {
  JsonDocument d;
  {
    Lock l;
    if (live == LIVE_GAME) {
      liveSeen = millis();
      d["game"] = arcadeName;
      d["score"] = arcade->score;
      d["best"] = arcadeBest;
      d["over"] = arcade->over;
    } else d["game"] = nullptr;
  }
  return sendJson(r, d);
}

static esp_err_t postGame(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  String start = query(r, "start"), key = query(r, "k");
  {
    Lock l;
    if (start.length()) {
      gameSeed = esp_random() | 1;
      Arcade *g = newArcade(start.c_str());
      if (!g) return fail(r, "404 Not Found", "No such game");
      endLive();
      setPower(true);
      arcade = g;
      arcadeName = start;
      arcadeBest = prefs.getInt(("hi_" + start).c_str(), 0);
      live = LIVE_GAME;
      nextAt = millis();
    } else if (key.length() && live == LIVE_GAME) arcade->key(query(r, "p") == "1", key[0], query(r, "d") != "0");
  }
  return getGame(r);
}

static esp_err_t getScan(httpd_req_t *r) {
  int n = WiFi.scanNetworks();
  JsonDocument d;
  JsonArray a = d.to<JsonArray>();
  for (int i = 0; i < n; i++) {
    JsonObject o = a.add<JsonObject>();
    o["ssid"] = WiFi.SSID(i);
    o["rssi"] = WiFi.RSSI(i);
  }
  WiFi.scanDelete();
  return sendJson(r, d);
}

static esp_err_t postWifi(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  JsonDocument d;
  if (!readJson(r, d) || !(d["ssid"] | "")[0]) return fail(r, "400 Bad Request", "Network name missing");
  newSsid = d["ssid"].as<String>();
  newPass = d["pass"] | "";
  sendOk(r);
  delay(300);  // let the reply out before the connection drops
  wifiPending = true;
  return ESP_OK;
}

static esp_err_t postUpdate(httpd_req_t *r) {
  if (!trusted(r)) return ESP_FAIL;
  static uint8_t buf[2048];
  size_t total = r->content_len, at = 0;
  bool begun;
  { Lock l; begun = total && Update.begin(total); }
  if (!begun) return fail(r, "400 Bad Request", "Firmware file is too large or empty");
  while (at < total) {
    int got = recvSome(r, buf, std::min(sizeof buf, total - at));
    bool ok;
    {
      Lock l;
      ok = got > 0 && Update.write(buf, got) == (size_t)got;
      if (!ok) Update.abort();
    }
    if (!ok) {
      return fail(r, "400 Bad Request", "Not a valid firmware file");
    }
    at += got;
  }
  Lock l;
  if (!Update.end()) return fail(r, "400 Bad Request", "Not a valid firmware file");
  sendOk(r);
  rebootAt = millis() + 800;
  return ESP_OK;
}

static esp_err_t notFound(httpd_req_t *r, httpd_err_code_t) {
  if (apOn) {  // captive portal: phones open the setup page by themselves
    httpd_resp_set_status(r, "302 Found");
    httpd_resp_set_hdr(r, "Location", "http://192.168.4.1/");
    return httpd_resp_send(r, nullptr, 0);
  }
  return fail(r, "404 Not Found", "Not found");
}

static void startHttp() {
  httpd_config_t c = HTTPD_DEFAULT_CONFIG();
  c.stack_size = 10240;
  c.max_uri_handlers = 24;
  c.lru_purge_enable = true;
  c.core_id = 0;
  if (httpd_start(&httpd, &c) != ESP_OK) { Serial.println("Web server failed to start"); return; }
  const httpd_uri_t routes[] = {
      {"/", HTTP_GET, getPage, nullptr},
      {"/api/state", HTTP_GET, getState, nullptr},
      {"/api/state", HTTP_POST, postState, nullptr},
      {"/api/anims", HTTP_GET, getAnims, nullptr},
      {"/api/anim", HTTP_GET, getAnim, nullptr},
      {"/api/anim", HTTP_POST, postAnim, nullptr},
      {"/api/anim", HTTP_DELETE, deleteAnim, nullptr},
      {"/api/config", HTTP_GET, getConfig, nullptr},
      {"/api/config", HTTP_POST, postConfig, nullptr},
      {"/api/live", HTTP_POST, postLive, nullptr},
      {"/api/live", HTTP_DELETE, deleteLive, nullptr},
      {"/api/widget", HTTP_GET, getWidget, nullptr},
      {"/api/verse", HTTP_GET, getVerse, nullptr},
      {"/api/game", HTTP_GET, getGame, nullptr},
      {"/api/game", HTTP_POST, postGame, nullptr},
      {"/api/game", HTTP_DELETE, deleteLive, nullptr},
      {"/api/scan", HTTP_GET, getScan, nullptr},
      {"/api/wifi", HTTP_POST, postWifi, nullptr},
      {"/api/update", HTTP_POST, postUpdate, nullptr},
  };
  for (auto &u : routes) httpd_register_uri_handler(httpd, &u);
  httpd_register_err_handler(httpd, HTTPD_404_NOT_FOUND, notFound);
}

// ---------------------------------------------------------------- main

// Earlier projects on this board filled the settings storage, so nothing new
// could be saved. Removes only their entries; wifi credentials are elsewhere.
static void clearOldSettings() {
  for (const char *ns : {"neopixels", "eeprom"}) {
    nvs_handle_t h;
    if (nvs_open(ns, NVS_READONLY, &h) != ESP_OK) continue;
    nvs_close(h);
    if (nvs_open(ns, NVS_READWRITE, &h) != ESP_OK) continue;
    nvs_erase_all(h);
    nvs_commit(h);
    nvs_close(h);
  }
}

static void buttonTick() {
  static bool pressed = false;
  static uint32_t changed = 0;
  bool now = digitalRead(PIN_BUTTON) == LOW;
  if (now == pressed || millis() - changed < 50) return;
  changed = millis();
  pressed = now;
  if (pressed) { Lock l; setPower(!power); }
}

void setup() {
  Serial.begin(115200);
  Serial.println("\nGlowFlow " VERSION);
  mtx = xSemaphoreCreateRecursiveMutex();

  clearOldSettings();
  prefs.begin("glowflow");
  // On when plugged in; a restart after an update keeps them as they were.
  power = !(esp_reset_reason() == ESP_RST_SW && prefs.getBool("off", true));
  pinMode(PIN_RELAY, OUTPUT);
  digitalWrite(PIN_RELAY, power ? HIGH : LOW);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  ledcSetup(0, 5000, 8);
  ledcAttachPin(PIN_BUTTON_LED, 0);
  ledcWrite(0, 64);

  brightness = prefs.getUChar("bri", 85);
  active = prefs.getString("active", "all");

  FastLED.addLeds<NEOPIXEL, PIN_LEDS>(leds, 256);
  FastLED.setDither(DISABLE_DITHER);
  FastLED.setBrightness(brightness);
  // Always send this first frame, even with the lights off. FastLED puts its
  // interrupt on the core that sends first; if that is not the player's core,
  // every later frame is cut off after a few LEDs.
  FastLED.clear(true);

  if (!LittleFS.begin(true)) Serial.println("Storage failed to mount");
  LittleFS.mkdir("/a");
  applyConfig(DEFAULT_CONFIG, strlen(DEFAULT_CONFIG));
  if (LittleFS.exists("/config.json")) {
    File f = LittleFS.open("/config.json");
    String s = f.readString();
    if (!applyConfig(s.c_str(), s.length())) Serial.println("Ignoring damaged config");
  }
  scanAnims();
  Serial.printf("%u animations, %u of %u KB used\n", anims.size(), LittleFS.usedBytes() / 1024, LittleFS.totalBytes() / 1024);
  buildQueue();
  playQueue();
  xTaskCreatePinnedToCore(playerTask, "player", 6144, nullptr, 3, nullptr, 1);

  WiFi.setHostname(HOSTNAME);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin();  // credentials live in the ESP32's own wifi storage
  lastRetry = millis();
  startHttp();
}

void loop() {
  buttonTick();
  wifiTick();
  scheduleTick();
  if (brightnessDirty && millis() - brightnessAt > 3000) {
    Lock l;
    brightnessDirty = false;
    prefs.putUChar("bri", brightness);
  }
  if (rebootAt && (int32_t)(millis() - rebootAt) > 0) {
    Lock l;
    prefs.putBool("off", !power);
    ESP.restart();
  }
  delay(5);
}
