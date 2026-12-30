import test from 'node:test';
import assert from 'node:assert/strict';
import { createRingLog, listLogs, markLogRead, recordReplyLog } from '../src/store.js';

test('store lifecycle: ring -> read -> reply (in-memory fallback)', async () => {
  const eventId = `esp32-bell-01-test-${Date.now()}`;
  const created = await createRingLog({
    eventId,
    deviceId: 'esp32-bell-01',
    metadata: { uptime_ms: 1234 },
  });

  assert.equal(created.event_id, eventId);
  assert.equal(created.status, 'DELIVERED');
  assert.equal(created.read_at, null);

  const readLog = await markLogRead({ eventId, deviceId: 'esp32-bell-01' });
  assert.equal(readLog.status, 'READ');
  assert.ok(readLog.read_at);

  const repliedLog = await recordReplyLog({
    eventId,
    deviceId: 'esp32-bell-01',
    replyType: 'QUICK',
    message: 'Saya kesana sekarang',
  });
  assert.equal(repliedLog.status, 'REPLIED');
  assert.equal(repliedLog.reply_type, 'QUICK');
  assert.equal(repliedLog.reply_message, 'Saya kesana sekarang');
  assert.ok(repliedLog.replied_at);

  const logs = await listLogs({ limit: 10 });
  assert.ok(logs.some((item) => item.event_id === eventId));
});
