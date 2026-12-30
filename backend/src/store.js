import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

const hasSupabaseCredentials =
  Boolean(config.supabase.url) &&
  Boolean(config.supabase.serviceRoleKey) &&
  !config.supabase.url.includes('your-project-ref');

const supabase = hasSupabaseCredentials
  ? createClient(config.supabase.url, config.supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

if (!supabase) {
  console.warn(
    '[STORE] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi. Menggunakan penyimpanan in-memory sementara.'
  );
}

// In-memory fallback untuk pengujian lokal sebelum Supabase dihubungkan
const memoryLogs = [];

export function isSupabaseEnabled() {
  return Boolean(supabase);
}

export async function createRingLog({ eventId, deviceId, metadata = {} }) {
  const nowIso = new Date().toISOString();

  if (!supabase) {
    const existing = memoryLogs.find((item) => item.event_id === eventId);
    if (existing) return existing;

    const record = {
      id: crypto.randomUUID(),
      event_id: eventId,
      device_id: deviceId,
      status: 'DELIVERED',
      reply_type: null,
      reply_message: null,
      ring_at: nowIso,
      read_at: null,
      replied_at: null,
      metadata,
      created_at: nowIso,
      updated_at: nowIso,
    };
    memoryLogs.unshift(record);
    return record;
  }

  const { data, error } = await supabase
    .from('doorbell_logs')
    .upsert(
      {
        event_id: eventId,
        device_id: deviceId,
        status: 'DELIVERED',
        ring_at: nowIso,
        metadata,
      },
      { onConflict: 'event_id' }
    )
    .select()
    .single();

  if (error) {
    throw new Error(`Supabase createRingLog error: ${error.message}`);
  }
  return data;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function resolveTargetLogId({ logId, eventId, deviceId }) {
  const validLogId = typeof logId === 'string' && UUID_REGEX.test(logId) ? logId : null;

  if (!supabase) {
    const match = memoryLogs.find(
      (item) =>
        (logId && item.id === logId) ||
        (eventId && item.event_id === eventId) ||
        (!logId && !eventId && (!deviceId || item.device_id === deviceId))
    );
    return match ? match.id : null;
  }

  if (validLogId) return validLogId;

  let query = supabase.from('doorbell_logs').select('id, status, read_at');
  if (eventId) {
    query = query.eq('event_id', eventId);
  } else {
    if (deviceId) query = query.eq('device_id', deviceId);
    query = query.order('ring_at', { ascending: false }).limit(1);
  }

  const { data, error } = await query.maybeSingle();
  if (error) {
    throw new Error(`Supabase resolveTargetLogId error: ${error.message}`);
  }
  return data?.id || null;
}

export async function markLogRead({ logId, eventId, deviceId }) {
  const nowIso = new Date().toISOString();

  if (!supabase) {
    const id = await resolveTargetLogId({ logId, eventId, deviceId });
    if (!id) return null;
    const item = memoryLogs.find((r) => r.id === id);
    if (!item) return null;
    if (item.status === 'DELIVERED' || item.status === 'SENDING') {
      item.status = 'READ';
    }
    if (!item.read_at) item.read_at = nowIso;
    item.updated_at = nowIso;
    return item;
  }

  const id = await resolveTargetLogId({ logId, eventId, deviceId });
  if (!id) return null;

  const { data: current, error: fetchErr } = await supabase
    .from('doorbell_logs')
    .select('*')
    .eq('id', id)
    .single();

  if (fetchErr || !current) return null;

  const nextStatus =
    current.status === 'DELIVERED' || current.status === 'SENDING'
      ? 'READ'
      : current.status;

  const { data, error } = await supabase
    .from('doorbell_logs')
    .update({
      status: nextStatus,
      read_at: current.read_at || nowIso,
    })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    throw new Error(`Supabase markLogRead error: ${error.message}`);
  }
  return data;
}

export async function recordReplyLog({
  logId,
  eventId,
  deviceId,
  replyType = 'QUICK',
  message,
}) {
  const nowIso = new Date().toISOString();
  const normalizedType = replyType === 'CUSTOM' ? 'CUSTOM' : 'QUICK';

  if (!supabase) {
    const id = await resolveTargetLogId({ logId, eventId, deviceId });
    if (id) {
      const item = memoryLogs.find((r) => r.id === id);
      if (item) {
        item.status = 'REPLIED';
        item.reply_type = normalizedType;
        item.reply_message = message;
        item.read_at = item.read_at || nowIso;
        item.replied_at = nowIso;
        item.updated_at = nowIso;
        return item;
      }
    }

    const fallbackRecord = {
      id: crypto.randomUUID(),
      event_id: eventId || `manual-${Date.now()}`,
      device_id: deviceId || config.defaultDeviceId,
      status: 'REPLIED',
      reply_type: normalizedType,
      reply_message: message,
      ring_at: nowIso,
      read_at: nowIso,
      replied_at: nowIso,
      metadata: { manual_reply_without_ring: true },
      created_at: nowIso,
      updated_at: nowIso,
    };
    memoryLogs.unshift(fallbackRecord);
    return fallbackRecord;
  }

  const id = await resolveTargetLogId({ logId, eventId, deviceId });
  if (!id) {
    const { data, error } = await supabase
      .from('doorbell_logs')
      .insert({
        event_id: eventId || `manual-${Date.now()}`,
        device_id: deviceId || config.defaultDeviceId,
        status: 'REPLIED',
        reply_type: normalizedType,
        reply_message: message,
        ring_at: nowIso,
        read_at: nowIso,
        replied_at: nowIso,
        metadata: { manual_reply_without_ring: true },
      })
      .select()
      .single();

    if (error) {
      throw new Error(`Supabase insert manual reply error: ${error.message}`);
    }
    return data;
  }

  const { data: current } = await supabase
    .from('doorbell_logs')
    .select('read_at')
    .eq('id', id)
    .single();

  const { data, error } = await supabase
    .from('doorbell_logs')
    .update({
      status: 'REPLIED',
      reply_type: normalizedType,
      reply_message: message,
      read_at: current?.read_at || nowIso,
      replied_at: nowIso,
    })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    throw new Error(`Supabase recordReplyLog error: ${error.message}`);
  }
  return data;
}

export async function listLogs({ limit = 30, deviceId } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);

  if (!supabase) {
    const filtered = deviceId
      ? memoryLogs.filter((item) => item.device_id === deviceId)
      : memoryLogs;
    return filtered.slice(0, safeLimit);
  }

  let query = supabase
    .from('doorbell_logs')
    .select('*')
    .order('ring_at', { ascending: false })
    .limit(safeLimit);

  if (deviceId) {
    query = query.eq('device_id', deviceId);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Supabase listLogs error: ${error.message}`);
  }
  return data || [];
}
