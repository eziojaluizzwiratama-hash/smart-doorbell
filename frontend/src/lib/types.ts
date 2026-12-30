export type DoorbellStatus = 'SENDING' | 'DELIVERED' | 'READ' | 'REPLIED' | 'EXPIRED';

export interface DoorbellLog {
  id: string;
  event_id: string;
  device_id: string;
  status: DoorbellStatus;
  reply_type: 'QUICK' | 'CUSTOM' | null;
  reply_message: string | null;
  ring_at: string;
  read_at: string | null;
  replied_at: string | null;
  metadata?: Record<string, unknown>;
}

export interface RingEventPayload {
  event_id: string;
  device_id: string;
  event: string;
  uptime_ms?: number;
  cooldown_sec?: number;
}

export interface StatusEventPayload {
  event_id?: string | null;
  log_id?: string | null;
  device_id?: string;
  status: 'DELIVERED' | 'READ' | 'REPLIED' | 'RESET';
  source?: string;
  timestamp?: string;
}

export interface ReplyEventPayload {
  event_id?: string | null;
  log_id?: string | null;
  device_id?: string;
  reply_type: 'QUICK' | 'CUSTOM';
  message: string;
  source?: string;
  timestamp?: string;
}
