import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: Number(process.env.PORT || 4000),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  mqtt: {
    url: process.env.MQTT_URL || 'mqtt://broker.emqx.io:1883',
    username: process.env.MQTT_USERNAME || undefined,
    password: process.env.MQTT_PASSWORD || undefined,
    clientIdPrefix: process.env.MQTT_CLIENT_ID_PREFIX || 'doorbell-backend',
  },
  topics: {
    ring: process.env.TOPIC_RING || 'doorbell/ring',
    status: process.env.TOPIC_STATUS || 'doorbell/status',
    reply: process.env.TOPIC_REPLY || 'doorbell/reply',
    presence: process.env.TOPIC_PRESENCE || 'doorbell/presence',
  },
  defaultDeviceId: process.env.DEFAULT_DEVICE_ID || 'esp32-bell-01',
  supabase: {
    url: (process.env.SUPABASE_URL || '')
      .trim()
      .replace(/\/rest\/v1\/?$/i, '')
      .replace(/\/+$/, ''),
    serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
  },
};
