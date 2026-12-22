/*
  ESP32 3D wire bender, built from Ender 3 parts
  Mechanics based on the How To Mechatronics 3D Wire Bending Machine:
  https://howtomechatronics.com/projects/arduino-3d-wire-bending-machine/

  Board:     ESP32 Dev Module (ESP32-WROOM-32)
  Libraries: AccelStepper (Mike McCauley), ESP32Servo (Kevin Harrington)

  Program words, separated by spaces or new lines:
    F40    feed 40 mm of wire
    B90    bend 90 degrees one way      B-90  bend 90 degrees the other way
    Z90    rotate the head 90 degrees   Z-90  rotate it back (relative moves)
    R      return the Z axis to where it was at power-up
    P500   pause 500 ms
    H      home the bender
  Settings, sent on their own and only while idle:
    SET gain 1.08      (names are listed in the settings table below)
*/
#include <WiFi.h>
#include <WebServer.h>
#include <Preferences.h>
#include <AccelStepper.h>
#include <ESP32Servo.h>
#include <atomic>

// ---------- Wi-Fi: the bender makes its own network ----------
// Put your own name and password in secrets.h (copy secrets.example.h). Git ignores that file.
#if __has_include("secrets.h")
  #include "secrets.h"
#else
  #warning "No secrets.h found: using the default Wi-Fi password, which is public"
  #define WIFI_AP_NAME "WireBender"
  #define WIFI_AP_PASS "bendwire"          // no secrets.h? change this, 8 to 63 characters
#endif
const char* AP_NAME = WIFI_AP_NAME;
const char* AP_PASS = WIFI_AP_PASS;
static_assert(sizeof(WIFI_AP_PASS) >= 9 && sizeof(WIFI_AP_PASS) <= 64, "The Wi-Fi password must be 8 to 63 characters");

// ---------- Pins ----------
const int FEED_STEP = 16, FEED_DIR = 17;
const int Z_STEP    = 18, Z_DIR    = 19;
const int BEND_STEP = 25, BEND_DIR = 26;
const int DRV_EN    = 27;                  // all three EN pins, LOW = on
const int SERVO_PIN = 13;
const int HOME_PIN  = 32;                  // Ender endstop, normally closed to GND

// Flip one of these if that axis runs backwards
const bool FEED_REV = false, Z_REV = false, BEND_REV = false;

// ---------- Geometry ----------
// 200 steps x 16 microsteps x (30 / 18 teeth) / 360 degrees
const float STEPS_PER_DEG = 200.0f * 16.0f * (30.0f / 18.0f) / 360.0f;   // 14.815
const float BEND_GEARBOX  = 1;             // 5 if the bender motor has a 5:1 gearbox
const float BEND_STEPS_PER_DEG = STEPS_PER_DEG * BEND_GEARBOX;

// Travel limits of the bending head, measured from its rest position.
// The home switch is on the positive side. Check these by hand first.
const float HEAD_MIN = -135, HEAD_MAX = 85;
const float Z_LIMIT  = 180;                // the bender cables twist with the head

// ---------- Settings you can change with SET, kept in flash ----------
struct Setting { const char* name; float value; float lo; float hi; };
Setting cfg[] = {
  {"feed",   93.0f, 10, 500},   // steps per mm, the Ender 3 extruder value
  {"gain",   1.08f, 0.8f, 1.6f},// bend: head angle = gain * bend + offset
  {"offset", 0.0f, -10, 30},
  {"zgain",  1.05f, 0.8f, 1.5f},// Z overdrive for twist in the wire
  {"gap",    43.0f, 10, 80},    // head travel from one side of the wire to the other
  {"home",   94.5f, 20, 130},   // degrees from the switch to rest position
  {"pinup",  40.0f, 0, 180},    // servo angles
  {"pindown",130.0f, 0, 180},
};
enum { FEED, GAIN, OFFSET, ZGAIN, GAP, HOME, PINUP, PINDOWN, CFG_COUNT };

// ---------- Speeds ----------
const float FEED_MM_S = 20, BEND_DEG_S = 45, RETURN_DEG_S = 80, Z_DEG_S = 30, HOME_DEG_S = 30;

AccelStepper feeder(AccelStepper::DRIVER, FEED_STEP, FEED_DIR);
AccelStepper zaxis (AccelStepper::DRIVER, Z_STEP, Z_DIR);
AccelStepper bender(AccelStepper::DRIVER, BEND_STEP, BEND_DIR);
Servo pin;
Preferences prefs;
WebServer server(80);

struct Cmd { char op; float v; };
const int MAX_CMDS = 400;
Cmd prog[MAX_CMDS];
int progLen = 0;
std::atomic<bool> busy{false}, ready{false}, stopReq{false}, homed{false};
std::atomic<int> stepNo{0};
std::atomic<const char*> state{"Not homed"};

float bendToHead(float deg) { return cfg[GAIN].value * deg + cfg[OFFSET].value; }

// ---------- Motion. Every move returns false if STOP was pressed ----------
bool waitMs(uint32_t ms) {
  uint32_t t = millis();
  while (millis() - t < ms) { if (stopReq) return false; delay(1); }
  return !stopReq;
}

bool moveTo(AccelStepper& m, long target, float stepsPerSec) {
  m.setMaxSpeed(stepsPerSec);
  m.setAcceleration(stepsPerSec * 5);      // about 0.2 s to reach speed
  m.moveTo(target);
  while (m.distanceToGo() != 0) {
    if (stopReq) { m.setCurrentPosition(m.currentPosition()); return false; }
    m.run();
  }
  return true;
}

bool headTo(float deg, float degPerSec) {
  return moveTo(bender, lroundf(deg * BEND_STEPS_PER_DEG), degPerSec * BEND_STEPS_PER_DEG);
}
bool pinUp()   { pin.write((int)cfg[PINUP].value);   return waitMs(300); }
bool pinDown() { pin.write((int)cfg[PINDOWN].value); return waitMs(300); }

bool switchPressed() {                     // open circuit = pressed (or broken wire)
  if (digitalRead(HOME_PIN) == LOW) return false;
  delayMicroseconds(200);
  return digitalRead(HOME_PIN) == HIGH;
}

bool homeBender() {
  state = "Homing";
  homed = false;
  if (!pinDown()) return false;
  bender.setCurrentPosition(0);
  if (switchPressed()) {                   // already on the switch: back off first
    if (!headTo(-15, HOME_DEG_S)) return false;
    if (switchPressed()) { state = "Home switch stuck open: check its wiring"; return false; }
    bender.setCurrentPosition(0);
  }
  float sps = HOME_DEG_S * BEND_STEPS_PER_DEG;
  bender.setMaxSpeed(sps);
  bender.setSpeed(sps);
  const long limit = lroundf(260 * BEND_STEPS_PER_DEG);
  while (!switchPressed()) {
    if (stopReq) return false;
    if (bender.currentPosition() > limit) { state = "Home switch not found"; return false; }
    bender.runSpeed();
  }
  bender.setCurrentPosition(lroundf(cfg[HOME].value * BEND_STEPS_PER_DEG));
  if (!headTo(0, HOME_DEG_S)) return false;
  homed = true;
  return true;
}

bool bend(float deg) {
  if (deg == 0) return true;
  float head = bendToHead(fabsf(deg));
  if (deg > 0) {                           // pin rests on this side already
    return pinUp() && headTo(-head, BEND_DEG_S) && waitMs(100)
        && headTo(0, RETURN_DEG_S) && pinDown();
  }
  float side = -cfg[GAP].value;            // duck under the wire, come up on the far side
  return pinDown() && headTo(side, RETURN_DEG_S)
      && pinUp() && headTo(side + head, BEND_DEG_S) && waitMs(100)
      && headTo(side, RETURN_DEG_S)
      && pinDown() && headTo(0, RETURN_DEG_S);
}

bool rotateTo(float deg) {
  return moveTo(zaxis, lroundf(deg * STEPS_PER_DEG * cfg[ZGAIN].value), Z_DEG_S * STEPS_PER_DEG);
}

float zNow = 0;                            // in program degrees

bool runCmd(const Cmd& c) {
  switch (c.op) {
    case 'F':
      feeder.setCurrentPosition(0);
      return moveTo(feeder, lroundf(c.v * cfg[FEED].value), FEED_MM_S * cfg[FEED].value) && waitMs(100);
    case 'B': return bend(c.v);
    case 'Z': zNow += c.v; return rotateTo(zNow) && waitMs(100);
    case 'R': zNow = 0;    return rotateTo(0);
    case 'P': return waitMs((uint32_t)c.v);
    case 'H': return homeBender();
  }
  return false;
}

void runProgram() {
  state = "Running";
  digitalWrite(DRV_EN, LOW);
  delay(150);                              // let the drivers settle at standstill
  bool ok = homed || homeBender();
  for (int i = 0; ok && i < progLen; i++) {
    stepNo = i + 1;
    state = "Running";
    ok = runCmd(prog[i]);
  }
  if (ok) state = "Done";
  else if (stopReq) {                      // position can no longer be trusted
    homed = false;
    zNow = zaxis.currentPosition() / (STEPS_PER_DEG * cfg[ZGAIN].value);
    pin.write((int)cfg[PINDOWN].value);
    state = "Stopped: will home before the next run";
  }
}

// ---------- Commands. The whole program is checked before anything moves ----------
String loadProgram(const String& text) {
  int n = 0, i = 0;
  float z = zNow;
  while (i < (int)text.length()) {
    if (isspace((unsigned char)text[i])) { i++; continue; }
    int e = i;
    while (e < (int)text.length() && !isspace((unsigned char)text[e])) e++;
    String w = text.substring(i, e);
    i = e;
    char op = toupper((unsigned char)w[0]);
    const char* num = w.c_str() + 1;
    char* end;
    float v = strtof(num, &end);
    bool hasNum = end != num && *end == 0 && isfinite(v);
    bool bare = *num == 0;
    if (n >= MAX_CMDS) return "Too long: 400 steps at most";
    if ((op == 'R' || op == 'H') ? !bare : !(strchr("FBZP", op) && hasNum))
      return "I don't understand \"" + w + "\"";
    if (op == 'F' && (v <= 0 || v > 1000)) return w + ": feed 0 to 1000 mm";
    if (op == 'P' && (v < 0 || v > 60000)) return w + ": pause 0 to 60000 ms";
    if (op == 'B' && v != 0) {
      float head = bendToHead(fabsf(v));
      bool fits = v > 0 ? -head >= HEAD_MIN : head - cfg[GAP].value <= HEAD_MAX;
      if (!fits || head <= 0) return w + ": outside the head's travel";
    }
    if (op == 'Z') { z += v; if (fabsf(z) > Z_LIMIT) return w + ": Z would pass 180 degrees and wind the cables"; }
    if (op == 'R') z = 0;
    prog[n++] = {op, v};
  }
  if (!n) return "Nothing to run";
  progLen = n;
  return "";
}

String handleSet(const String& text) {
  char name[16]; float v;
  if (sscanf(text.c_str() + 3, " %15s %f", name, &v) != 2) return "Use: SET name value";
  for (Setting& s : cfg) if (!strcasecmp(s.name, name)) {
    if (!(v >= s.lo && v <= s.hi)) return String(s.name) + " must be " + String(s.lo) + " to " + String(s.hi);
    if (&s == &cfg[ZGAIN] && zNow != 0) return "Send R first: zgain can only change at Z zero";
    s.value = v;
    prefs.putFloat(s.name, v);
    if (&s == &cfg[HOME]) homed = false;
    return "";
  }
  return String("No setting called ") + name;
}

// Returns "" when accepted, otherwise the reason it was refused
String submit(String text) {
  text.trim();
  if (busy.exchange(true)) return "Busy";
  bool isSet = text.length() > 3 && strncasecmp(text.c_str(), "SET", 3) == 0 && isspace((unsigned char)text[3]);
  String err = isSet ? handleSet(text) : loadProgram(text);
  if (isSet || err.length()) { busy = false; return err; }
  stepNo = 0;
  stopReq = false;
  ready = true;                            // loop() picks it up
  return "";
}

String statusText() {
  String s = String(state.load());
  if (busy) s += " (" + String(stepNo.load()) + "/" + String(progLen) + ")";
  s += "\n";
  for (const Setting& c : cfg) s += String(c.name) + "=" + String(c.value, 3) + "  ";
  return s;
}

// ---------- Control page ----------
const char PAGE[] PROGMEM = R"HTML(<!DOCTYPE html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>Wire bender</title>
<style>body{font:17px system-ui;max-width:560px;margin:0 auto;padding:16px;background:#fff;color:#111}
button,textarea{font:inherit;padding:12px;border-radius:8px;border:1px solid #888;box-sizing:border-box}
textarea{width:100%;height:150px;font-family:monospace}button{background:#eee;color:#111;margin:4px 4px 4px 0}
#stop{background:#c00;color:#fff;width:100%;font-size:24px;font-weight:700;margin:12px 0}
#go{background:#1447d4;color:#fff}pre{white-space:pre-wrap;background:#f3f3f3;padding:12px;border-radius:8px}</style>
<h1>Wire bender</h1><pre id="s">Connecting</pre><button id="stop">STOP</button>
<p><button data-c="H">Home</button><button data-c="F10">Feed 10</button><button data-c="B45">Bend 45</button>
<button data-c="B-45">Bend -45</button><button data-c="Z15">Z 15</button><button data-c="Z-15">Z -15</button>
<button data-c="R">Z to zero</button></p>
<p><button data-p="star">Star</button><button data-p="cube">Cube</button><button data-p="square">Square</button></p>
<textarea id="t" spellcheck="false" aria-label="Program">F40 B90 F40 B90 F40 B90 F40</textarea>
<button id="go">Run program</button><p id="m" role="status"></p>
<script>
const $=i=>document.getElementById(i),r=(n,s)=>Array(n).fill(s).join(' ');
const P={star:r(5,'F38 B120 F38 B-48'),cube:r(3,'F40 B90')+' Z90 '+r(2,'F40 B90')+' Z90 '+r(3,'F40 B-90'),square:r(3,'F40 B90')+' F40'};
const post=(u,b)=>fetch(u,{method:'POST',headers:{'Content-Type':'text/plain'},body:b||'-'}).then(x=>x.text()).then(x=>$('m').textContent=x).catch(()=>$('m').textContent='No connection to the bender');
$('stop').onclick=()=>post('/stop');$('go').onclick=()=>post('/run',$('t').value);
document.querySelectorAll('[data-c]').forEach(b=>b.onclick=()=>post('/run',b.dataset.c));
document.querySelectorAll('[data-p]').forEach(b=>b.onclick=()=>$('t').value=P[b.dataset.p]);
setInterval(()=>fetch('/status').then(x=>x.text()).then(x=>$('s').textContent=x).catch(()=>$('s').textContent='No connection'),700);
</script></html>)HTML";

void webTask(void*) {
  server.on("/", [] { server.send_P(200, "text/html", PAGE); });
  server.on("/status", [] { server.send(200, "text/plain", statusText()); });
  server.on("/stop", HTTP_POST, [] { stopReq = true; server.send(200, "text/plain", "Stopping"); });
  server.on("/run", HTTP_POST, [] {
    String err = submit(server.arg("plain"));
    server.send(err.length() ? 400 : 200, "text/plain", err.length() ? err : String("OK"));
  });
  server.begin();
  for (;;) { server.handleClient(); vTaskDelay(pdMS_TO_TICKS(2)); }
}

void setup() {
  pinMode(DRV_EN, OUTPUT);
  digitalWrite(DRV_EN, HIGH);              // motors off until the first run
  pinMode(HOME_PIN, INPUT_PULLUP);
  Serial.begin(115200);
  Serial.setTimeout(50);

  prefs.begin("bender", false);
  for (Setting& s : cfg) s.value = prefs.getFloat(s.name, s.value);

  feeder.setPinsInverted(FEED_REV);
  zaxis.setPinsInverted(Z_REV);
  bender.setPinsInverted(BEND_REV);

  pin.setPeriodHertz(50);
  pin.attach(SERVO_PIN, 500, 2400);
  pin.write((int)cfg[PINDOWN].value);

  WiFi.mode(WIFI_AP);
  WiFi.softAP(AP_NAME, AP_PASS);
  // Wi-Fi and web page on core 0, step pulses on core 1
  xTaskCreatePinnedToCore(webTask, "web", 8192, nullptr, 1, nullptr, 0);
  Serial.printf("Join Wi-Fi \"%s\" and open http://192.168.4.1\n", AP_NAME);
}

void loop() {
  if (ready.exchange(false)) {
    runProgram();
    busy = false;
    Serial.println(statusText());
  }
  if (Serial.available()) {
    String err = submit(Serial.readStringUntil('\n'));
    Serial.println(err.length() ? err : String("OK"));
  }
  delay(2);
}
