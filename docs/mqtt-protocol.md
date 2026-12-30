# Arsitektur & Desain Topik MQTT — Smart Doorbell IoT

## 1. Gambaran Arsitektur & Koneksi EMQX

```text
+-------------------+        MQTT TCP (1883 / 8883 TLS)        +--------------------+
|   ESP32 (Wokwi)   | <----------------------------------------> |                    |
|  - Pushbutton     |                                            |   EMQX Broker      |
|  - Buzzer & 3 LED |        MQTT TCP / TLS (1883 / 8883)        |  broker.emqx.io    |
|  - OLED SSD1306   |   +--------------------------------------> |  (atau EMQX Cloud) |
+-------------------+   |                                        +--------------------+
                        v                                          ^               ^
            +------------------------+                             |               |
            |  Express.js Backend    | <---------------------------+               |
            |  - MQTT Bridge         |                                             |
            |  - REST API            | <------ HTTP/REST -------+                  |
            +------------------------+                          |                  |
                        |                                       v                  |
                        v                        +------------------------------+  |
            +------------------------+           |   Next.js Web App (Vercel)   |  |
            |  Supabase PostgreSQL   |           |  - MQTT over WSS (:8084) ----+--+
            |  - tabel doorbell_logs |           |  - Audio & Browser Notif     |
            +------------------------+           |  - Quick Reply & Log Viewer  |
                                                 +------------------------------+
```

### Parameter Broker EMQX
| Klien | Protokol | Host Default | Port | Path |
|---|---|---|---|---|
| **ESP32 (PubSubClient)** | MQTT over TCP | `broker.emqx.io` | `1883` | - |
| **Backend (Express.js)** | MQTT over TCP / MQTTS | `broker.emqx.io` | `1883` (atau `8883`) | - |
| **Frontend (Next.js Browser)** | MQTT over WebSocket Secure (WSS) | `broker.emqx.io` | `8084` | `/mqtt` |

> **Catatan Production:** Jika memakai **EMQX Serverless / Dedicated**, aktifkan autentikasi username/password dan TLS (`8883` untuk ESP32/Backend dan `8084/mqtt` WSS untuk Browser), lalu ubah variabel environment pada backend, frontend, dan konstanta firmware. Jika memakai broker publik `broker.emqx.io` untuk uji coba Wokwi, ganti prefix topik (`TOPIC_PREFIX`) misalnya `doorbell/<id-unik>` bila perlu menghindari tabrakan dengan pengguna lain.

---

## 2. Desain Topik MQTT & Format JSON Payload

Semua topik menggunakan struktur dasar `doorbell/*` (dapat dikustomisasi lewat prefix jika diperlukan).

### A. `doorbell/ring` (ESP32 -> Broker -> Backend & Frontend)
Dikirim oleh ESP32 saat tombol bel ditekan (lolos debounce + cooldown 8 detik).
- **QoS:** `1` (Backend & Frontend subscribe QoS 1; PubSubClient publish QoS 0 dengan tracking koneksi).
- **Retain:** `false`
- **Payload JSON:**
```json
{
  "event_id": "esp32-bell-01-1-12450",
  "device_id": "esp32-bell-01",
  "event": "RING",
  "uptime_ms": 12450,
  "cooldown_sec": 8
}
```

### B. `doorbell/status` (Backend / Frontend -> Broker -> ESP32 & Semua Klien)
Menyinkronkan status pembacaan notifikasi sehingga LED Oranye/Hijau pada ESP32 berubah real-time.
- **QoS:** `1`
- **Retain:** `false`
- **Payload JSON (`DELIVERED` dari Backend saat log tersimpan):**
```json
{
  "event_id": "esp32-bell-01-1-12450",
  "log_id": "550e8400-e29b-41d4-a716-446655440000",
  "device_id": "esp32-bell-01",
  "status": "DELIVERED",
  "source": "backend",
  "timestamp": "2026-12-30T09:20:00.123Z"
}
```
- **Payload JSON (`READ` dari Web App saat pemilik rumah membuka dashboard / klik notifikasi):**
```json
{
  "event_id": "esp32-bell-01-1-12450",
  "log_id": "550e8400-e29b-41d4-a716-446655440000",
  "device_id": "esp32-bell-01",
  "status": "READ",
  "source": "webapp",
  "timestamp": "2026-12-30T09:20:04.500Z"
}
```
Nilai `status` yang didukung:
- `DELIVERED` -> LED ESP32 **Oranye** (pesan diterima broker/server, menunggu dibaca).
- `READ` -> LED ESP32 **Hijau** (pemilik rumah sudah membaca notifikasi).
- `REPLIED` -> LED ESP32 **Hijau** (pemilik rumah mengirim balasan).
- `RESET` -> LED ESP32 mati & OLED kembali standby.

### C. `doorbell/reply` (Web App / Backend -> Broker -> ESP32 & Backend)
Dikirim saat pemilik rumah memilih salah satu dari 4 tombol respon cepat atau mengetik pesan custom.
- **QoS:** `1`
- **Retain:** `false`
- **Payload JSON:**
```json
{
  "event_id": "esp32-bell-01-1-12450",
  "log_id": "550e8400-e29b-41d4-a716-446655440000",
  "device_id": "esp32-bell-01",
  "reply_type": "QUICK",
  "message": "Saya kesana sekarang",
  "source": "backend",
  "timestamp": "2026-12-30T09:20:10.000Z"
}
```
- `reply_type`: `"QUICK"` atau `"CUSTOM"`.
- Setelah ESP32 menerima topik ini, ESP32 menyalakan LED Hijau, menampilkan pesan di OLED dengan word-wrap yang rapi, dan menjalankan timer auto-reset **45 detik** (30–60 detik) sebelum kembali ke mode standby.

### D. `doorbell/presence` (ESP32 -> Broker, Retained + LWT)
Menunjukkan apakah perangkat ESP32 sedang online atau terputus.
- **QoS:** `1`
- **Retain:** `true`
- **Payload JSON:**
```json
{
  "device_id": "esp32-bell-01",
  "online": true
}
```
Last Will & Testament (LWT) mengirim `{"device_id":"esp32-bell-01","online":false}` secara otomatis jika ESP32 terputus mendadak.
