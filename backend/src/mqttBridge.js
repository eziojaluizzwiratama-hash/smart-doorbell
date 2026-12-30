import mqtt from 'mqtt';
import { config } from './config.js';
import { createRingLog, markLogRead, recordReplyLog } from './store.js';

let client = null;
let mqttConnected = false;
const devicePresence = new Map();

function safeJsonParse(buffer) {
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    return null;
  }
}

export function getMqttState() {
  return {
    connected: mqttConnected,
    devices: Object.fromEntries(devicePresence.entries()),
  };
}

export function publishMqtt(topic, payload, options = { qos: 1, retain: false }) {
  return new Promise((resolve, reject) => {
    if (!client || !mqttConnected) {
      return reject(new Error('MQTT client belum terhubung ke broker EMQX'));
    }

    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    client.publish(topic, body, options, (err) => {
      if (err) return reject(err);
      resolve();
    });
  });
}

export function startMqttBridge() {
  const clientId = `${config.mqtt.clientIdPrefix}-${Math.random().toString(16).slice(2, 8)}`;

  client = mqtt.connect(config.mqtt.url, {
    clientId,
    username: config.mqtt.username,
    password: config.mqtt.password,
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 10000,
  });

  client.on('connect', () => {
    mqttConnected = true;
    console.log(`[MQTT] Terhubung ke EMQX: ${config.mqtt.url} (clientId=${clientId})`);

    const topics = [
      config.topics.ring,
      config.topics.status,
      config.topics.reply,
      config.topics.presence,
    ];
    client.subscribe(topics, { qos: 1 }, (err) => {
      if (err) {
        console.error('[MQTT] Gagal subscribe topik:', err.message);
      } else {
        console.log('[MQTT] Subscribed:', topics.join(', '));
      }
    });
  });

  client.on('reconnect', () => {
    console.log('[MQTT] Mencoba reconnect ke EMQX...');
  });

  client.on('close', () => {
    mqttConnected = false;
  });

  client.on('error', (err) => {
    console.error('[MQTT] Error:', err.message);
  });

  client.on('message', async (topic, messageBuffer) => {
    const data = safeJsonParse(messageBuffer);
    if (!data) {
      console.warn(`[MQTT] Payload non-JSON diabaikan pada topik ${topic}`);
      return;
    }

    try {
      if (topic === config.topics.ring) {
        const deviceId = data.device_id || config.defaultDeviceId;
        const eventId = data.event_id || `${deviceId}-${Date.now()}`;

        const log = await createRingLog({
          eventId,
          deviceId,
          metadata: {
            uptime_ms: data.uptime_ms ?? null,
            cooldown_sec: data.cooldown_sec ?? null,
          },
        });

        console.log(`[MQTT] Ring dicatat: event_id=${log.event_id}, log_id=${log.id}`);

        // Kirim konfirmasi DELIVERED agar ESP32 menyalakan LED Oranye & menyimpan konteks event
        await publishMqtt(config.topics.status, {
          event_id: log.event_id,
          log_id: log.id,
          device_id: deviceId,
          status: 'DELIVERED',
          source: 'backend',
          timestamp: new Date().toISOString(),
        });
      } else if (topic === config.topics.status) {
        if (data.source === 'backend') return;

        const status = String(data.status || '').toUpperCase();
        if (status === 'READ') {
          const updated = await markLogRead({
            logId: data.log_id,
            eventId: data.event_id,
            deviceId: data.device_id || config.defaultDeviceId,
          });
          if (updated) {
            console.log(`[MQTT] Status READ diperbarui untuk log_id=${updated.id}`);
          }
        }
      } else if (topic === config.topics.reply) {
        if (data.source === 'backend') return;
        const message = String(data.message || '').trim();
        if (!message) return;

        const updated = await recordReplyLog({
          logId: data.log_id,
          eventId: data.event_id,
          deviceId: data.device_id || config.defaultDeviceId,
          replyType: data.reply_type || 'QUICK',
          message: message.slice(0, 120),
        });
        console.log(`[MQTT] Reply dari MQTT disimpan untuk log_id=${updated.id}`);
      } else if (topic === config.topics.presence) {
        const deviceId = data.device_id || config.defaultDeviceId;
        devicePresence.set(deviceId, {
          online: Boolean(data.online),
          updatedAt: new Date().toISOString(),
        });
      }
    } catch (err) {
      console.error(`[MQTT] Gagal memproses pesan topik ${topic}:`, err.message);
    }
  });

  return client;
}
