export const QUICK_REPLIES = [
  {
    id: 'coming-now',
    label: 'Saya kesana sekarang',
    description: 'Minta tamu menunggu sebentar',
    tone: 'emerald',
  },
  {
    id: 'busy',
    label: 'Sebentar, sedang sibuk',
    description: 'Sedang ada aktivitas di dalam',
    tone: 'amber',
  },
  {
    id: 'not-home',
    label: 'Tidak berada di rumah',
    description: 'Rumah sedang kosong',
    tone: 'rose',
  },
  {
    id: 'drop-package',
    label: 'Taruh saja paketnya',
    description: 'Instruksi untuk kurir paket',
    tone: 'sky',
  },
] as const;

export const APP_CONFIG = {
  apiUrl: (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/$/, ''),
  mqttWssUrl: process.env.NEXT_PUBLIC_MQTT_WSS_URL || 'wss://broker.emqx.io:8084/mqtt',
  mqttUsername: process.env.NEXT_PUBLIC_MQTT_USERNAME || undefined,
  mqttPassword: process.env.NEXT_PUBLIC_MQTT_PASSWORD || undefined,
  deviceId: process.env.NEXT_PUBLIC_DEVICE_ID || 'esp32-bell-01',
  topics: {
    ring: process.env.NEXT_PUBLIC_TOPIC_RING || 'doorbell/ring',
    status: process.env.NEXT_PUBLIC_TOPIC_STATUS || 'doorbell/status',
    reply: process.env.NEXT_PUBLIC_TOPIC_REPLY || 'doorbell/reply',
    presence: process.env.NEXT_PUBLIC_TOPIC_PRESENCE || 'doorbell/presence',
  },
};

export function getApiUrl(): string {
  const configured = APP_CONFIG.apiUrl;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (
      host &&
      host !== 'localhost' &&
      host !== '127.0.0.1' &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(configured)
    ) {
      return configured.replace(/localhost|127\.0\.0\.1/i, host);
    }
  }
  return configured;
}
