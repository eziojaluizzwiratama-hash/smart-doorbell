# Bel Rumah Pintar (Smart Doorbell IoT)

Proyek IoT end-to-end **Bel Rumah Pintar** yang menghubungkan **ESP32 (simulasi Wokwi)**, broker **EMQX (MQTT TCP & WSS)**, backend **Express.js**, database **Supabase (PostgreSQL)**, dan frontend **Next.js** responsif lintas platform (**Android, Windows, Linux**).

---

## 1. Struktur Proyek

```text
smart door bell/
├── docs/
│   └── mqtt-protocol.md          # Arsitektur, desain topik MQTT & format payload JSON
├── supabase/
│   └── schema.sql                # Skema SQL tabel doorbell_logs + indeks + RLS
├── firmware/
│   ├── sketch.ino                # Kode lengkap C++ ESP32 (Arduino framework)
│   ├── diagram.json              # Skema rangkaian siap-impor di Wokwi
│   ├── libraries.txt             # Daftar library Wokwi
│   ├── wokwi.toml                # Konfigurasi ekstensi Wokwi VS Code / CLI
│   └── platformio.ini            # Konfigurasi build lokal PlatformIO
├── backend/
│   ├── package.json
│   ├── .env.example
│   ├── src/
│   │   ├── config.js             # Konfigurasi env EMQX & Supabase
│   │   ├── store.js              # Integrasi Supabase PostgreSQL (+ fallback in-memory)
│   │   ├── mqttBridge.js         # Bridge MQTT subscriber/publisher <-> Supabase
│   │   ├── routes.js             # REST API (/api/logs, /api/reply, /api/status, /api/health)
│   │   └── server.js             # Entry point Express.js
│   └── test/
│       └── store.test.js         # Unit test siklus ring -> read -> reply
└── frontend/
    ├── package.json
    ├── .env.local.example
    ├── public/
    │   ├── manifest.json         # PWA manifest (Android/Desktop)
    │   └── sw.js                 # Service Worker untuk klik notifikasi browser
    └── src/
        ├── app/                  # Next.js App Router (layout, page, globals.css)
        ├── components/
        │   └── DoorbellDashboard.tsx
        └── lib/
            ├── audio.ts          # Synthesizer suara "Ding-Dong" Web Audio API
            ├── constants.ts      # 4 quick replies & konfigurasi env
            └── types.ts
```

---

## 2. Daftar Pinout (Wiring) ESP32

| Komponen | Pin Komponen | Pin ESP32 | Keterangan |
|---|---|---|---|
| **Pushbutton** | Kaki `1.l` | `GPIO 14` | Mode `INPUT_PULLUP` (aktif LOW saat ditekan) |
| **Pushbutton** | Kaki `2.l` | `GND` | Ground bersama |
| **Active Buzzer** | Positif (`+` / pin `2`) | `GPIO 27` | Bunyi bel & nada konfirmasi balasan |
| **Active Buzzer** | Negatif (`-` / pin `1`) | `GND` | Ground |
| **LED Merah** | Anoda (`A`) via Resistor 220Ω | `GPIO 26` | Indikator **Mengirim** pesan ke broker EMQX |
| **LED Oranye** | Anoda (`A`) via Resistor 220Ω | `GPIO 25` | Indikator **Terkirim**, menunggu dibaca pemilik |
| **LED Hijau** | Anoda (`A`) via Resistor 220Ω | `GPIO 33` | Indikator **Dibaca / Dibalas** pemilik rumah |
| **3x LED** | Katoda (`C`) | `GND` | Ground bersama |
| **OLED SSD1306 (128x64)** | `VCC` | `3V3` | Daya 3.3V |
| **OLED SSD1306 (128x64)** | `GND` | `GND` | Ground |
| **OLED SSD1306 (128x64)** | `SDA` | `GPIO 21` | I2C Data (`Wire`) |
| **OLED SSD1306 (128x64)** | `SCL` | `GPIO 22` | I2C Clock (`Wire`), alamat I2C `0x3C` |

---

## 3. Langkah Menjalankan & Pengujian

### Tahap 1 — Setup Database Supabase
1. Buat project baru di [Supabase](https://supabase.com).
2. Buka **SQL Editor**, salin seluruh isi [`supabase/schema.sql`](supabase/schema.sql), lalu klik **Run**.
3. Ambil **Project URL** dan **Service Role Key** dari menu **Project Settings -> API**.

### Tahap 2 — Jalankan Backend Express.js (MQTT-to-Supabase Bridge)
```powershell
cd backend
copy .env.example .env
# Edit .env lalu isi SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY
npm install
npm start
```
Backend berjalan di `http://localhost:4000` dan otomatis terhubung ke broker EMQX (`mqtt://broker.emqx.io:1883`).

### Tahap 3 — Jalankan Frontend Next.js (Siap Deploy ke Vercel)
```powershell
cd frontend
copy .env.local.example .env.local
npm install
npm run dev
```
Buka `http://localhost:3000` di browser (Windows/Linux/Android) dan klik **"Aktifkan Notif & Suara"** pada penggunaan pertama.
- Untuk deploy ke **Vercel**, arahkan Root Directory ke `frontend` dan isi Environment Variables (`NEXT_PUBLIC_API_URL` menunjuk ke URL backend publik Anda, serta `NEXT_PUBLIC_MQTT_WSS_URL=wss://broker.emqx.io:8084/mqtt`).

### Tahap 4 — Simulasi Hardware ESP32 di Wokwi
1. Buka [wokwi.com](https://wokwi.com) dan buat project **ESP32** baru.
2. Ganti isi `sketch.ino` dengan [`firmware/sketch.ino`](firmware/sketch.ino).
3. Ganti isi `diagram.json` dengan [`firmware/diagram.json`](firmware/diagram.json).
4. Tambahkan daftar library dari [`firmware/libraries.txt`](firmware/libraries.txt) di tab **Library Manager** Wokwi.
5. Klik **Start Simulation**:
   - OLED menampilkan arti lampu (`Merah: Mengirim`, `Oren: Terkirim`, `Hijau: Dibaca`).
   - Tekan tombol bel: buzzer berbunyi, LED Merah menyala saat mengirim lalu berubah Oranye saat terkirim ke EMQX (cooldown anti-spam 8 detik).
   - Buka/fokuskan Web App: bel berbunyi di browser, notifikasi muncul, status `"READ"` dikirim sehingga LED ESP32 berubah **Hijau**.
   - Klik salah satu dari 4 tombol Respon Cepat atau kirim Pesan Custom: pesan langsung tampil di OLED ESP32, tersimpan ke Supabase, dan otomatis kembali ke mode Standby setelah **45 detik**.
