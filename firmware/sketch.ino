/**
 * ============================================================================
 * Smart Doorbell IoT - ESP32 Firmware (Arduino / Wokwi Simulation)
 * ============================================================================
 * Components:
 *  - 1x Pushbutton        (GPIO 14 -> GND, INPUT_PULLUP)
 *  - 1x Active Buzzer     (GPIO 27 -> GND)
 *  - 3x Indicator LEDs    (Red: GPIO 26, Orange: GPIO 25, Green: GPIO 33)
 *  - 1x OLED SSD1306 I2C  (128x64, SDA: GPIO 21, SCL: GPIO 22, Addr: 0x3C)
 *
 * MQTT Broker: EMQX (broker.emqx.io:1883 TCP)
 * Topics:
 *  - Publish   : doorbell/ring, doorbell/presence
 *  - Subscribe : doorbell/status, doorbell/reply
 * ============================================================================
 */

#include <WiFi.h>
#include <PubSubClient.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ArduinoJson.h>

// ----------------------------------------------------------------------------
// 1. Konfigurasi WiFi & EMQX MQTT Broker
// ----------------------------------------------------------------------------
const char* WIFI_SSID     = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";

const char* MQTT_BROKER   = "broker.emqx.io";
const uint16_t MQTT_PORT  = 1883;
const char* MQTT_USER     = ""; // Isi jika memakai EMQX Private/Serverless
const char* MQTT_PASS     = "";

const char* DEVICE_ID     = "esp32-bell-01";

// Topik MQTT
const char* TOPIC_RING     = "doorbell/ring";
const char* TOPIC_STATUS   = "doorbell/status";
const char* TOPIC_REPLY    = "doorbell/reply";
const char* TOPIC_PRESENCE = "doorbell/presence";

// ----------------------------------------------------------------------------
// 2. Definisi Pin Hardware ESP32
// ----------------------------------------------------------------------------
#define PIN_BUTTON      14
#define PIN_BUZZER      27
#define PIN_LED_RED     26
#define PIN_LED_ORANGE  25
#define PIN_LED_GREEN   33
#define PIN_I2C_SDA     21
#define PIN_I2C_SCL     22

#define SCREEN_WIDTH    128
#define SCREEN_HEIGHT   64
#define OLED_RESET      -1
#define OLED_ADDR       0x3C

// Gunakan tone() untuk Wokwi / Passive Buzzer; set 0 jika memakai Active Buzzer DC murni
#define BUZZER_USE_TONE 1

// ----------------------------------------------------------------------------
// 3. Konstanta Waktu (Debounce, Cooldown, Auto-Reset)
// ----------------------------------------------------------------------------
const unsigned long DEBOUNCE_MS       = 50UL;     // Debounce mekanis tombol
const unsigned long RING_COOLDOWN_MS  = 8000UL;   // Anti-spam cooldown (8 detik, rentang 5-10 detik)
const unsigned long REPLY_DISPLAY_MS  = 45000UL;  // Timer reset otomatis OLED & LED (45 detik, rentang 30-60 detik)
const unsigned long UNREAD_TIMEOUT_MS = 180000UL; // Safety reset jika tidak dibaca setelah 3 menit
const unsigned long MQTT_RETRY_MS     = 4000UL;

// ----------------------------------------------------------------------------
// 4. State Machine & Variabel Global
// ----------------------------------------------------------------------------
enum BellState {
  STATE_STANDBY,
  STATE_SENDING,
  STATE_WAITING_READ,
  STATE_READ,
  STATE_REPLY_SHOWN
};

BellState currentState = STATE_STANDBY;

Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, OLED_RESET);
WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

// Tracking Event & Reply
String activeEventId   = "";
String lastReplyText   = "";
String lastReplyType   = "";
uint32_t ringCounter   = 0;

// Timer Non-Blocking
unsigned long lastRingTimeMs      = 0;
unsigned long stateEnteredAtMs    = 0;
unsigned long lastMqttAttemptMs   = 0;
unsigned long lastOledRefreshMs   = 0;
unsigned long cooldownNoticeUntil = 0;

// Debounce Pushbutton
int lastSteadyButtonState = HIGH;
int lastFlickerState      = HIGH;
unsigned long lastDebounceMs = 0;

// Non-blocking Buzzer Sequencer
enum BuzzerPattern { BUZZ_NONE, BUZZ_DOORBELL, BUZZ_REPLY_CHIME };
BuzzerPattern activeBuzzPattern = BUZZ_NONE;
uint8_t buzzStep = 0;
unsigned long buzzStepStartMs = 0;

// ----------------------------------------------------------------------------
// 5. Helper LED & Buzzer
// ----------------------------------------------------------------------------
void setIndicatorLeds(bool red, bool orange, bool green) {
  digitalWrite(PIN_LED_RED,    red    ? HIGH : LOW);
  digitalWrite(PIN_LED_ORANGE, orange ? HIGH : LOW);
  digitalWrite(PIN_LED_GREEN,  green  ? HIGH : LOW);
}

void buzzerOn(uint16_t freqHz) {
#if BUZZER_USE_TONE
  tone(PIN_BUZZER, freqHz);
#else
  digitalWrite(PIN_BUZZER, HIGH);
#endif
}

void buzzerOff() {
#if BUZZER_USE_TONE
  noTone(PIN_BUZZER);
#else
  digitalWrite(PIN_BUZZER, LOW);
#endif
}

void startBuzzerPattern(BuzzerPattern pattern) {
  activeBuzzPattern = pattern;
  buzzStep = 0;
  buzzStepStartMs = millis();
  if (pattern == BUZZ_DOORBELL) {
    buzzerOn(1319); // Nada E6 ("Ding")
  } else if (pattern == BUZZ_REPLY_CHIME) {
    buzzerOn(1760); // Nada A6
  }
}

void updateBuzzer() {
  if (activeBuzzPattern == BUZZ_NONE) return;

  unsigned long elapsed = millis() - buzzStepStartMs;

  if (activeBuzzPattern == BUZZ_DOORBELL) {
    if (buzzStep == 0 && elapsed >= 220) {
      buzzerOff();
      buzzStep = 1;
      buzzStepStartMs = millis();
    } else if (buzzStep == 1 && elapsed >= 45) {
      buzzerOn(1047); // Nada C6 ("Dong")
      buzzStep = 2;
      buzzStepStartMs = millis();
    } else if (buzzStep == 2 && elapsed >= 420) {
      buzzerOff();
      activeBuzzPattern = BUZZ_NONE;
    }
  } else if (activeBuzzPattern == BUZZ_REPLY_CHIME) {
    if (buzzStep == 0 && elapsed >= 90) {
      buzzerOff();
      buzzStep = 1;
      buzzStepStartMs = millis();
    } else if (buzzStep == 1 && elapsed >= 55) {
      buzzerOn(2093); // Nada C7
      buzzStep = 2;
      buzzStepStartMs = millis();
    } else if (buzzStep == 2 && elapsed >= 120) {
      buzzerOff();
      activeBuzzPattern = BUZZ_NONE;
    }
  }
}

// ----------------------------------------------------------------------------
// 6. Helper Tampilan OLED SSD1306 (128x64)
// ----------------------------------------------------------------------------
void drawHeaderBar(const char* title) {
  display.fillRect(0, 0, SCREEN_WIDTH, 12, SSD1306_WHITE);
  display.setTextColor(SSD1306_BLACK);
  display.setTextSize(1);
  display.setCursor(3, 2);
  display.print(title);

  // Indikator status koneksi di pojok kanan atas
  display.setCursor(98, 2);
  if (WiFi.status() != WL_CONNECTED) {
    display.print("NO-WF");
  } else if (!mqttClient.connected()) {
    display.print("NO-MQ");
  } else {
    display.print("EMQX");
  }
  display.setTextColor(SSD1306_WHITE);
}

void drawWrappedText(const String& text, int16_t x, int16_t y, uint8_t maxCharsPerLine, uint8_t maxLines) {
  int len = text.length();
  int idx = 0;
  uint8_t line = 0;

  while (idx < len && line < maxLines) {
    int remaining = len - idx;
    int take = min((int)maxCharsPerLine, remaining);

    // Cari spasi terakhir agar kata tidak terpotong di tengah
    if (remaining > maxCharsPerLine) {
      int lastSpace = -1;
      for (int i = idx; i < idx + take; i++) {
        if (text[i] == ' ') lastSpace = i - idx;
      }
      if (lastSpace > 0) {
        take = lastSpace;
      }
    }

    String segment = text.substring(idx, idx + take);
    segment.trim();
    display.setCursor(x, y + (line * 10));
    display.print(segment);

    idx += take;
    while (idx < len && text[idx] == ' ') idx++;
    line++;
  }
}

void renderOled() {
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);

  unsigned long now = millis();

  if (currentState == STATE_STANDBY) {
    drawHeaderBar("BEL PINTAR");

    display.setCursor(0, 16);
    display.println("Tekan tombol bel");
    display.drawFastHLine(0, 26, SCREEN_WIDTH, SSD1306_WHITE);

    // Legenda Arti Lampu Indikator agar tamu mengerti
    display.setCursor(0, 30);
    display.println("Merah : Mengirim");
    display.setCursor(0, 41);
    display.println("Oren  : Terkirim");
    display.setCursor(0, 52);
    display.println("Hijau : Dibaca");

  } else if (currentState == STATE_SENDING) {
    drawHeaderBar("MENGIRIM...");
    display.setTextSize(1);
    display.setCursor(0, 22);
    display.println("Menghubungi pemilik");
    display.setCursor(0, 34);
    display.println("rumah via EMQX...");
    display.setCursor(0, 50);
    display.println("[LED MERAH AKTIF]");

  } else if (currentState == STATE_WAITING_READ) {
    drawHeaderBar("TERKIRIM");
    display.setCursor(0, 16);
    display.println("Menunggu dibaca...");
    display.drawFastHLine(0, 26, SCREEN_WIDTH, SSD1306_WHITE);
    display.setCursor(0, 30);
    display.println("Merah : Mengirim");
    display.setCursor(0, 41);
    display.println("Oren  : Terkirim <");
    display.setCursor(0, 52);
    display.println("Hijau : Dibaca");

  } else if (currentState == STATE_READ) {
    drawHeaderBar("NOTIF DIBACA");
    display.setCursor(0, 18);
    display.println("Pemilik rumah sudah");
    display.setCursor(0, 29);
    display.println("membuka notifikasi.");
    display.setCursor(0, 44);
    display.println("Mohon tunggu balasan");
    display.setCursor(0, 54);
    display.println("[LED HIJAU AKTIF]");

  } else if (currentState == STATE_REPLY_SHOWN) {
    drawHeaderBar("BALASAN PEMILIK");

    // Tampilkan pesan balasan dengan word-wrap (maks 4 baris x 21 karakter)
    drawWrappedText(lastReplyText, 0, 16, 21, 4);

    // Hitung mundur reset otomatis
    unsigned long elapsed = now - stateEnteredAtMs;
    unsigned long remainSec = (elapsed < REPLY_DISPLAY_MS)
                                ? ((REPLY_DISPLAY_MS - elapsed + 999) / 1000)
                                : 0;

    // Progress bar countdown di bagian bawah
    int barWidth = map((long)min(elapsed, REPLY_DISPLAY_MS), 0L, (long)REPLY_DISPLAY_MS, SCREEN_WIDTH, 0);
    display.drawFastHLine(0, 55, barWidth, SSD1306_WHITE);
    display.setCursor(0, 57);
    display.print("Reset dlm ");
    display.print(remainSec);
    display.print(" dtk");
  }

  // Overlay notifikasi anti-spam cooldown jika tombol ditekan saat cooldown
  if (now < cooldownNoticeUntil) {
    unsigned long waitSec = (lastRingTimeMs + RING_COOLDOWN_MS - now + 999) / 1000;
    display.fillRect(0, 52, SCREEN_WIDTH, 12, SSD1306_WHITE);
    display.setTextColor(SSD1306_BLACK);
    display.setCursor(4, 54);
    display.print("Anti-spam: tunggu ");
    display.print(waitSec);
    display.print("s");
    display.setTextColor(SSD1306_WHITE);
  }

  display.display();
}

void enterState(BellState nextState) {
  currentState = nextState;
  stateEnteredAtMs = millis();

  switch (nextState) {
    case STATE_STANDBY:
      activeEventId = "";
      lastReplyText = "";
      lastReplyType = "";
      setIndicatorLeds(false, false, false);
      break;
    case STATE_SENDING:
      setIndicatorLeds(true, false, false);
      break;
    case STATE_WAITING_READ:
      setIndicatorLeds(false, true, false);
      break;
    case STATE_READ:
    case STATE_REPLY_SHOWN:
      setIndicatorLeds(false, false, true);
      break;
  }

  renderOled();
}

// ----------------------------------------------------------------------------
// 7. MQTT Callback & Publish Handlers
// ----------------------------------------------------------------------------
void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  String msg;
  msg.reserve(length + 1);
  for (unsigned int i = 0; i < length; i++) {
    msg += (char)payload[i];
  }

  Serial.print("[MQTT IN] ");
  Serial.print(topic);
  Serial.print(" => ");
  Serial.println(msg);

#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument doc;
#else
  StaticJsonDocument<512> doc;
#endif

  DeserializationError err = deserializeJson(doc, msg);
  if (err) {
    Serial.print("[JSON ERROR] ");
    Serial.println(err.c_str());
    return;
  }

  // Filter berdasarkan device_id jika disertakan
  const char* targetDevice = doc["device_id"] | "";
  if (strlen(targetDevice) > 0 && strcmp(targetDevice, DEVICE_ID) != 0) {
    return;
  }

  if (strcmp(topic, TOPIC_STATUS) == 0) {
    String status = doc["status"] | "";
    status.toUpperCase();

    if (status == "DELIVERED") {
      if (currentState == STATE_SENDING) {
        enterState(STATE_WAITING_READ);
      }
    } else if (status == "READ") {
      if (currentState == STATE_WAITING_READ || currentState == STATE_SENDING || currentState == STATE_STANDBY) {
        enterState(STATE_READ);
      }
    } else if (status == "RESET") {
      enterState(STATE_STANDBY);
    }
  } else if (strcmp(topic, TOPIC_REPLY) == 0) {
    String replyMsg = doc["message"] | "";
    if (replyMsg.length() > 0) {
      lastReplyText = replyMsg;
      lastReplyType = doc["reply_type"] | "QUICK";
      startBuzzerPattern(BUZZ_REPLY_CHIME);
      enterState(STATE_REPLY_SHOWN);
    }
  }
}

void publishPresence(bool online) {
  if (!mqttClient.connected()) return;
  String payload = String("{\"device_id\":\"") + DEVICE_ID + "\",\"online\":" + (online ? "true" : "false") + "}";
  mqttClient.publish(TOPIC_PRESENCE, payload.c_str(), true);
}

void connectWifi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.print("[WiFi] Menghubungkan ke ");
  Serial.println(WIFI_SSID);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 12000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("[WiFi] Terhubung! IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("[WiFi] Timeout, akan mencoba ulang...");
  }
}

bool connectMqtt() {
  if (WiFi.status() != WL_CONNECTED) return false;
  if (mqttClient.connected()) return true;

  unsigned long now = millis();
  if (now - lastMqttAttemptMs < MQTT_RETRY_MS) return false;
  lastMqttAttemptMs = now;

  String clientId = String(DEVICE_ID) + "-" + String((uint32_t)ESP.getEfuseMac(), HEX);
  String lwtPayload = String("{\"device_id\":\"") + DEVICE_ID + "\",\"online\":false}";

  Serial.print("[MQTT] Menghubungkan ke ");
  Serial.print(MQTT_BROKER);
  Serial.print(":");
  Serial.println(MQTT_PORT);

  bool connected = false;
  if (strlen(MQTT_USER) > 0) {
    connected = mqttClient.connect(clientId.c_str(), MQTT_USER, MQTT_PASS, TOPIC_PRESENCE, 1, true, lwtPayload.c_str());
  } else {
    connected = mqttClient.connect(clientId.c_str(), TOPIC_PRESENCE, 1, true, lwtPayload.c_str());
  }

  if (connected) {
    Serial.println("[MQTT] Terhubung ke EMQX!");
    mqttClient.subscribe(TOPIC_STATUS, 1);
    mqttClient.subscribe(TOPIC_REPLY, 1);
    publishPresence(true);
    renderOled();
    return true;
  } else {
    Serial.print("[MQTT] Gagal rc=");
    Serial.println(mqttClient.state());
    renderOled();
    return false;
  }
}

void triggerDoorbellRing() {
  unsigned long now = millis();

  // Cek Cooldown Anti-Spam (5-10 detik)
  if (lastRingTimeMs != 0 && (now - lastRingTimeMs) < RING_COOLDOWN_MS) {
    Serial.println("[ANTI-SPAM] Tombol ditekan saat cooldown.");
    cooldownNoticeUntil = now + 1500;
    renderOled();
    return;
  }

  lastRingTimeMs = now;
  ringCounter++;
  activeEventId = String(DEVICE_ID) + "-" + String(ringCounter) + "-" + String(now);

  // Bunyikan bel & nyalakan LED Merah (Mengirim)
  startBuzzerPattern(BUZZ_DOORBELL);
  enterState(STATE_SENDING);

  // Pastikan MQTT tersambung sebelum publish
  if (!mqttClient.connected()) {
    connectMqtt();
  }

#if ARDUINOJSON_VERSION_MAJOR >= 7
  JsonDocument doc;
#else
  StaticJsonDocument<256> doc;
#endif
  doc["event_id"]     = activeEventId;
  doc["device_id"]    = DEVICE_ID;
  doc["event"]        = "RING";
  doc["uptime_ms"]    = now;
  doc["cooldown_sec"] = RING_COOLDOWN_MS / 1000;

  char jsonBuffer[256];
  serializeJson(doc, jsonBuffer, sizeof(jsonBuffer));

  bool ok = mqttClient.publish(TOPIC_RING, jsonBuffer);
  Serial.print("[MQTT OUT] ");
  Serial.print(TOPIC_RING);
  Serial.print(" => ");
  Serial.println(jsonBuffer);

  if (ok) {
    // Pesan diterima broker EMQX -> LED Oranye (menunggu dibaca)
    enterState(STATE_WAITING_READ);
  } else {
    Serial.println("[MQTT] Gagal publish doorbell/ring!");
    // Tetap biarkan LED merah selama 2 detik lalu standby agar user tahu gagal
    delay(1500);
    enterState(STATE_STANDBY);
  }
}

// ----------------------------------------------------------------------------
// 8. Setup & Loop
// ----------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(100);
  Serial.println("\n=== Smart Doorbell ESP32 Starting ===");

  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_ORANGE, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);

  buzzerOff();
  setIndicatorLeds(false, false, false);

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("[OLED] SSD1306 gagal diinisialisasi!");
  } else {
    display.clearDisplay();
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(10, 24);
    display.println("Menghubungkan WiFi");
    display.setCursor(22, 36);
    display.println("& EMQX Broker...");
    display.display();
  }

  connectWifi();

  mqttClient.setServer(MQTT_BROKER, MQTT_PORT);
  mqttClient.setCallback(onMqttMessage);
  mqttClient.setBufferSize(512);
  connectMqtt();

  enterState(STATE_STANDBY);
}

void loop() {
  // 1. Jaga koneksi WiFi & MQTT
  if (WiFi.status() != WL_CONNECTED) {
    connectWifi();
  }
  if (!mqttClient.connected()) {
    connectMqtt();
  }
  mqttClient.loop();

  // 2. Update sequencer buzzer non-blocking
  updateBuzzer();

  // 3. Pembacaan tombol dengan debounce
  int reading = digitalRead(PIN_BUTTON);
  if (reading != lastFlickerState) {
    lastDebounceMs = millis();
    lastFlickerState = reading;
  }

  if ((millis() - lastDebounceMs) > DEBOUNCE_MS) {
    if (reading != lastSteadyButtonState) {
      lastSteadyButtonState = reading;
      if (lastSteadyButtonState == LOW) {
        triggerDoorbellRing();
      }
    }
  }

  // 4. Timer Reset Otomatis setelah balasan ditampilkan (30-60 detik -> 45 detik)
  unsigned long now = millis();
  if (currentState == STATE_REPLY_SHOWN) {
    if (now - stateEnteredAtMs >= REPLY_DISPLAY_MS) {
      Serial.println("[TIMER] 45 detik selesai, kembali ke Standby.");
      enterState(STATE_STANDBY);
    } else if (now - lastOledRefreshMs >= 1000) {
      lastOledRefreshMs = now;
      renderOled();
    }
  } else if ((currentState == STATE_WAITING_READ || currentState == STATE_READ) &&
             (now - stateEnteredAtMs >= UNREAD_TIMEOUT_MS)) {
    // Safety reset jika tidak ada balasan setelah 3 menit
    Serial.println("[TIMER] Timeout menunggu respon, kembali ke Standby.");
    enterState(STATE_STANDBY);
  } else if (cooldownNoticeUntil != 0 && now >= cooldownNoticeUntil) {
    cooldownNoticeUntil = 0;
    renderOled();
  }
}
