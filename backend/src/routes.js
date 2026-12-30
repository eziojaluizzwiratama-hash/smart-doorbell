import { Router } from 'express';
import { config } from './config.js';
import { getMqttState, publishMqtt } from './mqttBridge.js';
import {
  createRingLog,
  isSupabaseEnabled,
  listLogs,
  markLogRead,
  recordReplyLog,
} from './store.js';

export const router = Router();

router.get('/health', (_req, res) => {
  const mqttState = getMqttState();
  res.json({
    ok: true,
    mqttConnected: mqttState.connected,
    supabaseConfigured: isSupabaseEnabled(),
    devices: mqttState.devices,
    timestamp: new Date().toISOString(),
  });
});

router.get('/logs', async (req, res, next) => {
  try {
    const limit = req.query.limit ? Number(req.query.limit) : 30;
    const deviceId = req.query.deviceId ? String(req.query.deviceId) : undefined;
    const logs = await listLogs({ limit, deviceId });
    const mqttState = getMqttState();

    res.json({
      logs,
      latest: logs[0] || null,
      mqttConnected: mqttState.connected,
      devices: mqttState.devices,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/status', async (req, res, next) => {
  try {
    const { log_id, event_id, device_id, status } = req.body || {};
    const normalizedStatus = String(status || 'READ').toUpperCase();
    const targetDevice = device_id || config.defaultDeviceId;

    if (!['READ', 'RESET'].includes(normalizedStatus)) {
      return res.status(400).json({ error: 'Status harus READ atau RESET' });
    }

    let updated = null;
    if (normalizedStatus === 'READ') {
      updated = await markLogRead({
        logId: log_id,
        eventId: event_id,
        deviceId: targetDevice,
      });
    }

    await publishMqtt(config.topics.status, {
      event_id: updated?.event_id || event_id || null,
      log_id: updated?.id || log_id || null,
      device_id: targetDevice,
      status: normalizedStatus,
      source: 'backend',
      timestamp: new Date().toISOString(),
    });

    res.json({
      ok: true,
      status: normalizedStatus,
      log: updated,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/reply', async (req, res, next) => {
  try {
    const { log_id, event_id, device_id, reply_type, message } = req.body || {};
    const cleanMessage = String(message || '').trim();

    if (!cleanMessage) {
      return res.status(400).json({ error: 'Pesan balasan tidak boleh kosong' });
    }

    const boundedMessage = cleanMessage.slice(0, 120);
    const targetDevice = device_id || config.defaultDeviceId;
    const normalizedType = String(reply_type || 'QUICK').toUpperCase() === 'CUSTOM'
      ? 'CUSTOM'
      : 'QUICK';

    const updated = await recordReplyLog({
      logId: log_id,
      eventId: event_id,
      deviceId: targetDevice,
      replyType: normalizedType,
      message: boundedMessage,
    });

    await publishMqtt(config.topics.reply, {
      event_id: updated.event_id,
      log_id: updated.id,
      device_id: targetDevice,
      reply_type: normalizedType,
      message: boundedMessage,
      source: 'backend',
      timestamp: new Date().toISOString(),
    });

    res.json({
      ok: true,
      log: updated,
    });
  } catch (err) {
    next(err);
  }
});

// Endpoint simulasi opsional untuk mengetes ring tanpa perangkat fisik
router.post('/ring-test', async (req, res, next) => {
  try {
    const deviceId = req.body?.device_id || config.defaultDeviceId;
    const eventId = `${deviceId}-sim-${Date.now()}`;

    const log = await createRingLog({
      eventId,
      deviceId,
      metadata: { simulated: true },
    });

    await publishMqtt(config.topics.ring, {
      event_id: eventId,
      device_id: deviceId,
      event: 'RING',
      uptime_ms: 0,
      cooldown_sec: 8,
    });

    await publishMqtt(config.topics.status, {
      event_id: eventId,
      log_id: log.id,
      device_id: deviceId,
      status: 'DELIVERED',
      source: 'backend',
      timestamp: new Date().toISOString(),
    });

    res.json({ ok: true, log });
  } catch (err) {
    next(err);
  }
});
