'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import mqtt, { MqttClient } from 'mqtt';
import {
  Bell,
  BellRing,
  CheckCircle2,
  Clock,
  MessageSquareText,
  Radio,
  RefreshCw,
  Send,
  Volume2,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { playDoorbellChime, unlockAudio } from '@/lib/audio';
import { APP_CONFIG, QUICK_REPLIES } from '@/lib/constants';
import type {
  DoorbellLog,
  DoorbellStatus,
  ReplyEventPayload,
  RingEventPayload,
  StatusEventPayload,
} from '@/lib/types';

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function getStatusBadge(status: DoorbellStatus) {
  switch (status) {
    case 'SENDING':
      return {
        label: 'Mengirim',
        ledText: 'LED Merah',
        cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        dot: 'bg-rose-500',
      };
    case 'DELIVERED':
      return {
        label: 'Menunggu Dibaca',
        ledText: 'LED Oranye',
        cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
        dot: 'bg-amber-400',
      };
    case 'READ':
      return {
        label: 'Sudah Dibaca',
        ledText: 'LED Hijau',
        cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
        dot: 'bg-emerald-400',
      };
    case 'REPLIED':
      return {
        label: 'Dibalas ke OLED',
        ledText: 'LED Hijau',
        cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
        dot: 'bg-cyan-400',
      };
    default:
      return {
        label: 'Selesai',
        ledText: 'Standby',
        cls: 'bg-slate-500/15 text-slate-300 border-slate-500/40',
        dot: 'bg-slate-400',
      };
  }
}

export default function DoorbellDashboard() {
  const mqttRef = useRef<MqttClient | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);

  const [mqttConnected, setMqttConnected] = useState(false);
  const [deviceOnline, setDeviceOnline] = useState<boolean | null>(null);
  const [backendReachable, setBackendReachable] = useState<boolean | null>(null);

  const [logs, setLogs] = useState<DoorbellLog[]>([]);
  const [activeLog, setActiveLog] = useState<DoorbellLog | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [sendingReply, setSendingReply] = useState(false);
  const [customMessage, setCustomMessage] = useState('');
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    'default'
  );
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [autoReadEnabled, setAutoReadEnabled] = useState(true);
  const [isRingingFlash, setIsRingingFlash] = useState(false);

  const activeLogRef = useRef<DoorbellLog | null>(null);
  activeLogRef.current = activeLog;

  const showToast = useCallback((type: 'success' | 'error' | 'info', text: string) => {
    setFeedbackBanner({ type, text });
  }, []);

  // Ambil riwayat tamu dari backend Express -> Supabase
  const fetchLogs = useCallback(async () => {
    try {
      const res = await fetch(`${APP_CONFIG.apiUrl}/api/logs?limit=25`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setBackendReachable(true);

      const fetchedLogs: DoorbellLog[] = Array.isArray(data.logs) ? data.logs : [];
      setLogs(fetchedLogs);

      if (data.devices && data.devices[APP_CONFIG.deviceId]) {
        setDeviceOnline(Boolean(data.devices[APP_CONFIG.deviceId].online));
      }

      if (fetchedLogs.length > 0) {
        setActiveLog((prev) => {
          const newest = fetchedLogs[0];
          if (!prev) return newest;
          const updatedPrev = fetchedLogs.find((item) => item.event_id === prev.event_id);
          return updatedPrev || newest;
        });
      }
    } catch {
      setBackendReachable(false);
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  // Publikasikan status READ ke EMQX (agar LED ESP32 jadi Hijau) & catat ke backend
  const markAsRead = useCallback(
    async (target?: DoorbellLog | null) => {
      const item = target ?? activeLogRef.current;
      if (!item) return;
      if (item.status === 'READ' || item.status === 'REPLIED') return;

      const nowIso = new Date().toISOString();
      const statusPayload: StatusEventPayload = {
        event_id: item.event_id,
        log_id: item.id,
        device_id: item.device_id || APP_CONFIG.deviceId,
        status: 'READ',
        source: 'webapp',
        timestamp: nowIso,
      };

      // Optimistic update di UI
      setActiveLog((prev) =>
        prev && prev.event_id === item.event_id
          ? { ...prev, status: 'READ', read_at: prev.read_at || nowIso }
          : prev
      );
      setLogs((prev) =>
        prev.map((row) =>
          row.event_id === item.event_id
            ? { ...row, status: 'READ', read_at: row.read_at || nowIso }
            : row
        )
      );

      // 1. Publish langsung lewat MQTT WSS agar LED Hijau ESP32 menyala instan
      if (mqttRef.current?.connected) {
        mqttRef.current.publish(
          APP_CONFIG.topics.status,
          JSON.stringify(statusPayload),
          { qos: 1 }
        );
      }

      // 2. Sinkronkan ke Backend Express -> Supabase
      try {
        await fetch(`${APP_CONFIG.apiUrl}/api/status`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(statusPayload),
        });
      } catch {
        // MQTT subscriber backend juga mendengarkan topik status dari webapp
      }
    },
    []
  );

  // Tampilkan notifikasi browser (mendukung Android Chrome via SW + Windows/Linux Desktop)
  const triggerBrowserNotification = useCallback(
    async (ring: RingEventPayload) => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;

      const title = 'Bel Rumah Berbunyi!';
      const options: NotificationOptions = {
        body: `Ada tamu menekan bel (${ring.device_id}). Klik untuk membaca & membalas.`,
        tag: `doorbell-${ring.device_id}`,
        renotify: true,
        requireInteraction: true,
        data: { event_id: ring.event_id, device_id: ring.device_id },
      } as NotificationOptions;

      try {
        if (swRegRef.current) {
          await swRegRef.current.showNotification(title, options);
          return;
        }
      } catch {
        // Fallback ke Notification API standar
      }

      const notif = new Notification(title, options);
      notif.onclick = () => {
        window.focus();
        notif.close();
        void markAsRead();
      };
    },
    [markAsRead]
  );

  // Setup Service Worker & permission awal
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if (!('Notification' in window)) {
      setNotifPermission('unsupported');
    } else {
      setNotifPermission(Notification.permission);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          swRegRef.current = reg;
        })
        .catch(() => {
          // Abaikan jika SW gagal didaftarkan
        });

      const onSwMessage = (event: MessageEvent) => {
        if (event.data?.type === 'NOTIFICATION_CLICKED') {
          void markAsRead();
        }
      };
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
    }
  }, [markAsRead]);

  // Deteksi otomatis saat pemilik rumah membuka/memfokuskan tab dashboard
  useEffect(() => {
    const handleFocusOrVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!autoReadEnabled) return;
      const current = activeLogRef.current;
      if (current && (current.status === 'DELIVERED' || current.status === 'SENDING')) {
        void markAsRead(current);
      }
    };

    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);
    return () => {
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [autoReadEnabled, markAsRead]);

  // Muat log awal dari Supabase via Express API
  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  // Koneksi EMQX MQTT over WSS
  useEffect(() => {
    const clientId = `webapp-${Math.random().toString(16).slice(2, 10)}`;
    const client = mqtt.connect(APP_CONFIG.mqttWssUrl, {
      clientId,
      username: APP_CONFIG.mqttUsername,
      password: APP_CONFIG.mqttPassword,
      clean: true,
      reconnectPeriod: 3000,
      connectTimeout: 10000,
    });

    mqttRef.current = client;

    client.on('connect', () => {
      setMqttConnected(true);
      client.subscribe(
        [
          APP_CONFIG.topics.ring,
          APP_CONFIG.topics.status,
          APP_CONFIG.topics.reply,
          APP_CONFIG.topics.presence,
        ],
        { qos: 1 }
      );
    });

    client.on('close', () => setMqttConnected(false));
    client.on('offline', () => setMqttConnected(false));

    client.on('message', (topic, payloadBuffer) => {
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(payloadBuffer.toString());
      } catch {
        return;
      }
      if (!parsed) return;

      if (topic === APP_CONFIG.topics.ring) {
        const ring = parsed as unknown as RingEventPayload;
        const nowIso = new Date().toISOString();
        const incomingLog: DoorbellLog = {
          id: ring.event_id,
          event_id: ring.event_id,
          device_id: ring.device_id || APP_CONFIG.deviceId,
          status: 'DELIVERED',
          reply_type: null,
          reply_message: null,
          ring_at: nowIso,
          read_at: null,
          replied_at: null,
        };

        setActiveLog(incomingLog);
        setLogs((prev) => [
          incomingLog,
          ...prev.filter((item) => item.event_id !== incomingLog.event_id),
        ]);
        setIsRingingFlash(true);
        setTimeout(() => setIsRingingFlash(false), 6000);

        void playDoorbellChime();
        void triggerBrowserNotification(ring);
        showToast('info', 'Tamu baru menekan bel rumah!');

        // Jika dashboard sedang terbuka & terlihat oleh pemilik rumah, tandai READ setelah 900ms
        // agar indikator LED Oranye sempat terlihat lalu berubah menjadi Hijau.
        if (autoReadEnabled && document.visibilityState === 'visible') {
          setTimeout(() => {
            void markAsRead(incomingLog);
          }, 900);
        }

        // Refresh dari backend agar UUID Supabase sinkron
        setTimeout(() => {
          void fetchLogs();
        }, 700);
      } else if (topic === APP_CONFIG.topics.status) {
        const statusMsg = parsed as unknown as StatusEventPayload;
        if (!statusMsg.status) return;

        setLogs((prev) =>
          prev.map((row) => {
            const matches =
              (statusMsg.event_id && row.event_id === statusMsg.event_id) ||
              (statusMsg.log_id && row.id === statusMsg.log_id);
            if (!matches) return row;

            const nextStatus = statusMsg.status as DoorbellStatus;
            return {
              ...row,
              id: statusMsg.log_id || row.id,
              status: row.status === 'REPLIED' && nextStatus === 'READ' ? 'REPLIED' : nextStatus,
              read_at:
                nextStatus === 'READ' ? row.read_at || statusMsg.timestamp || new Date().toISOString() : row.read_at,
            };
          })
        );

        setActiveLog((prev) => {
          if (!prev) return prev;
          if (statusMsg.event_id && prev.event_id !== statusMsg.event_id) return prev;
          const nextStatus = statusMsg.status as DoorbellStatus;
          return {
            ...prev,
            id: statusMsg.log_id || prev.id,
            status: prev.status === 'REPLIED' && nextStatus === 'READ' ? 'REPLIED' : nextStatus,
            read_at:
              nextStatus === 'READ' ? prev.read_at || statusMsg.timestamp || new Date().toISOString() : prev.read_at,
          };
        });
      } else if (topic === APP_CONFIG.topics.reply) {
        const replyMsg = parsed as unknown as ReplyEventPayload;
        if (!replyMsg.message) return;
        setTimeout(() => {
          void fetchLogs();
        }, 400);
      } else if (topic === APP_CONFIG.topics.presence) {
        setDeviceOnline(Boolean(parsed.online));
      }
    });

    return () => {
      client.end(true);
      mqttRef.current = null;
    };
  }, [autoReadEnabled, fetchLogs, markAsRead, showToast, triggerBrowserNotification]);

  const handleEnableAlerts = async () => {
    const unlocked = await unlockAudio();
    setAudioUnlocked(unlocked);
    await playDoorbellChime();

    if (typeof window !== 'undefined' && 'Notification' in window) {
      const permission = await Notification.requestPermission();
      setNotifPermission(permission);
      if (permission === 'granted') {
        showToast('success', 'Suara chime & notifikasi browser aktif!');
      } else {
        showToast('info', 'Suara aktif, tetapi izin notifikasi browser ditolak.');
      }
    } else {
      showToast('info', 'Audio aktif. Browser ini tidak mendukung Notification API.');
    }
  };

  const handleSendReply = async (message: string, replyType: 'QUICK' | 'CUSTOM') => {
    const trimmed = message.trim();
    if (!trimmed) {
      showToast('error', 'Pesan balasan tidak boleh kosong.');
      return;
    }

    setSendingReply(true);
    const current = activeLogRef.current;

    try {
      const res = await fetch(`${APP_CONFIG.apiUrl}/api/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          log_id: current?.id,
          event_id: current?.event_id,
          device_id: current?.device_id || APP_CONFIG.deviceId,
          reply_type: replyType,
          message: trimmed,
        }),
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      if (data.log) {
        setActiveLog(data.log);
        setLogs((prev) => [
          data.log,
          ...prev.filter((item) => item.event_id !== data.log.event_id),
        ]);
      }
      if (replyType === 'CUSTOM') setCustomMessage('');
      showToast('success', `Balasan "${trimmed}" dikirim ke OLED ESP32 & disimpan ke Supabase.`);
    } catch {
      // Fallback: kirim langsung via MQTT WSS jika backend offline
      if (mqttRef.current?.connected) {
        const fallbackPayload: ReplyEventPayload = {
          event_id: current?.event_id || null,
          log_id: current?.id || null,
          device_id: current?.device_id || APP_CONFIG.deviceId,
          reply_type: replyType,
          message: trimmed.slice(0, 120),
          source: 'webapp',
          timestamp: new Date().toISOString(),
        };
        mqttRef.current.publish(
          APP_CONFIG.topics.reply,
          JSON.stringify(fallbackPayload),
          { qos: 1 }
        );
        if (replyType === 'CUSTOM') setCustomMessage('');
        showToast(
          'info',
          `Dikirim langsung via EMQX WSS ke OLED (Backend offline, belum tersimpan ke Supabase).`
        );
      } else {
        showToast('error', 'Gagal mengirim balasan: Backend & EMQX WSS tidak terhubung.');
      }
    } finally {
      setSendingReply(false);
    }
  };

  const handleSimulateRing = async () => {
    try {
      const res = await fetch(`${APP_CONFIG.apiUrl}/api/ring-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: APP_CONFIG.deviceId }),
      });
      if (!res.ok) throw new Error('Backend error');
      showToast('info', 'Simulasi bel dikirim via Backend.');
    } catch {
      if (mqttRef.current?.connected) {
        const simRing: RingEventPayload = {
          event_id: `${APP_CONFIG.deviceId}-sim-${Date.now()}`,
          device_id: APP_CONFIG.deviceId,
          event: 'RING',
          uptime_ms: 0,
          cooldown_sec: 8,
        };
        mqttRef.current.publish(APP_CONFIG.topics.ring, JSON.stringify(simRing), { qos: 1 });
        showToast('info', 'Simulasi bel dikirim via EMQX WSS.');
      } else {
        showToast('error', 'Tidak dapat simulasi: Backend & EMQX WSS belum terhubung.');
      }
    }
  };

  const activeBadge = useMemo(
    () => (activeLog ? getStatusBadge(activeLog.status) : null),
    [activeLog]
  );

  return (
    <main className="mx-auto max-w-4xl px-4 py-6 sm:px-6 lg:py-8">
      {/* Header & Connection Badges */}
      <header className="mb-6 flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-12 w-12 items-center justify-center rounded-xl border ${
                isRingingFlash
                  ? 'animate-bounce border-amber-400 bg-amber-500/20 text-amber-300'
                  : 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
              }`}
            >
              {isRingingFlash ? <BellRing className="h-6 w-6" /> : <Bell className="h-6 w-6" />}
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                Bel Rumah Pintar
              </h1>
              <p className="text-xs text-slate-400 sm:text-sm">
                ESP32 + EMQX MQTT (WSS) + Supabase Dashboard
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleEnableAlerts}
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-cyan-400 active:scale-95 sm:text-sm"
            >
              <Volume2 className="h-4 w-4" />
              {notifPermission === 'granted' && audioUnlocked
                ? 'Tes Suara & Notif'
                : 'Aktifkan Notif & Suara'}
            </button>
            <button
              type="button"
              onClick={handleSimulateRing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-slate-700 sm:text-sm"
              title="Uji alur notifikasi tanpa menekan tombol Wokwi"
            >
              <Zap className="h-4 w-4 text-amber-400" />
              Simulasi Bel
            </button>
          </div>
        </div>

        {/* Status Pills */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
              mqttConnected
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
            }`}
          >
            {mqttConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            EMQX WSS: {mqttConnected ? 'Terhubung' : 'Terputus'}
          </span>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
              deviceOnline === true
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : deviceOnline === false
                ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            ESP32 ({APP_CONFIG.deviceId}):{' '}
            {deviceOnline === true ? 'Online' : deviceOnline === false ? 'Offline' : 'Menunggu'}
          </span>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
              backendReachable
                ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-300'
                : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
            }`}
          >
            Backend API: {backendReachable ? 'Aktif' : backendReachable === false ? 'Offline' : '...'}
          </span>

          <label className="ml-auto inline-flex cursor-pointer items-center gap-2 rounded-full border border-slate-700 bg-slate-800/80 px-3 py-1 text-slate-300">
            <input
              type="checkbox"
              checked={autoReadEnabled}
              onChange={(e) => setAutoReadEnabled(e.target.checked)}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
            Auto-kirim status READ (LED Hijau)
          </label>
        </div>
      </header>

      {/* Feedback Banner */}
      {feedbackBanner && (
        <div
          className={`mb-5 flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
            feedbackBanner.type === 'success'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : feedbackBanner.type === 'error'
              ? 'border-rose-500/40 bg-rose-500/10 text-rose-200'
              : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
          }`}
        >
          <span>{feedbackBanner.text}</span>
          <button
            type="button"
            onClick={() => setFeedbackBanner(null)}
            className="ml-4 text-xs opacity-75 hover:opacity-100"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Status Tamu Terakhir + Aksi Tandai Dibaca */}
      <section className="mb-6 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400">
            Status Panggilan Terakhir
          </h2>
          {activeBadge && (
            <span
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${activeBadge.cls}`}
            >
              <span className={`h-2 w-2 rounded-full ${activeBadge.dot}`} />
              {activeBadge.label} • {activeBadge.ledText}
            </span>
          )}
        </div>

        {activeLog ? (
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
            <div className="space-y-1">
              <p className="text-lg font-semibold text-white">
                {activeLog.status === 'DELIVERED'
                  ? 'Ada tamu menunggu di depan pintu!'
                  : activeLog.status === 'READ'
                  ? 'Notifikasi telah dibaca. Pilih balasan untuk tamu:'
                  : activeLog.status === 'REPLIED'
                  ? `Balasan terkirim: "${activeLog.reply_message}"`
                  : 'Aktivitas bel tercatat'}
              </p>
              <p className="text-xs text-slate-400">
                Waktu Bel: {formatDateTime(activeLog.ring_at)} • Event ID: {activeLog.event_id}
              </p>
            </div>

            {activeLog.status === 'DELIVERED' && (
              <button
                type="button"
                onClick={() => void markAsRead(activeLog)}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 active:scale-95"
              >
                <CheckCircle2 className="h-4 w-4" />
                Tandai Dibaca (LED Hijau)
              </button>
            )}
          </div>
        ) : (
          <p className="text-sm text-slate-400">
            Belum ada panggilan bel terbaru. Tekan tombol bel pada ESP32 atau klik &quot;Simulasi Bel&quot;.
          </p>
        )}
      </section>

      {/* 4 Tombol Respon Cepat & Pesan Custom */}
      <section className="mb-6 grid gap-6 lg:grid-cols-5">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg lg:col-span-3">
          <h2 className="mb-1 text-base font-semibold text-white">Tombol Respon Cepat</h2>
          <p className="mb-4 text-xs text-slate-400">
            Klik untuk langsung menampilkan pesan di layar OLED ESP32 dan menyimpannya ke Supabase.
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {QUICK_REPLIES.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={sendingReply}
                onClick={() => void handleSendReply(item.label, 'QUICK')}
                className="group flex flex-col items-start rounded-xl border border-slate-700/80 bg-slate-800/70 p-4 text-left transition hover:border-cyan-500/60 hover:bg-slate-800 active:scale-[0.99] disabled:opacity-50"
              >
                <span className="text-sm font-semibold text-white group-hover:text-cyan-300">
                  {item.label}
                </span>
                <span className="mt-1 text-xs text-slate-400">{item.description}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Pesan Custom */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg lg:col-span-2">
          <div className="mb-1 flex items-center gap-2">
            <MessageSquareText className="h-4 w-4 text-cyan-400" />
            <h2 className="text-base font-semibold text-white">Pesan Custom ke OLED</h2>
          </div>
          <p className="mb-4 text-xs text-slate-400">
            Tulis pesan bebas (maksimal 120 karakter) agar terbaca jelas di layar OLED 128x64.
          </p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendReply(customMessage, 'CUSTOM');
            }}
            className="flex flex-col gap-3"
          >
            <textarea
              rows={3}
              maxLength={120}
              value={customMessage}
              onChange={(e) => setCustomMessage(e.target.value)}
              placeholder="Contoh: Mohon tunggu 5 menit ya, saya sedang di kamar mandi."
              className="w-full resize-none rounded-xl border border-slate-700 bg-slate-950/90 p-3 text-sm text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>{customMessage.length}/120 karakter</span>
              <button
                type="submit"
                disabled={sendingReply || !customMessage.trim()}
                className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                Kirim ke OLED
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* Riwayat Tamu dari Supabase */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg">
        <div className="mb-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-cyan-400" />
            <h2 className="text-base font-semibold text-white">Riwayat Kedatangan Tamu</h2>
          </div>
          <button
            type="button"
            onClick={() => void fetchLogs()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {loadingLogs && logs.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">Memuat riwayat tamu...</p>
        ) : logs.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-400">
            Belum ada riwayat tamu tersimpan di database.
          </p>
        ) : (
          <div className="space-y-2.5">
            {logs.map((log) => {
              const badge = getStatusBadge(log.status);
              return (
                <div
                  key={log.id || log.event_id}
                  className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-white">
                        {formatDateTime(log.ring_at)}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${badge.dot}`} />
                        {badge.label}
                      </span>
                    </div>

                    {log.reply_message ? (
                      <p className="text-xs text-cyan-300">
                        Balasan ({log.reply_type === 'CUSTOM' ? 'Custom' : 'Cepat'}): &quot;
                        {log.reply_message}&quot;
                      </p>
                    ) : (
                      <p className="text-xs text-slate-500">Belum ada balasan tertulis</p>
                    )}
                  </div>

                  <div className="text-left text-[11px] text-slate-500 sm:text-right">
                    <div>Perangkat: {log.device_id}</div>
                    {log.read_at && <div>Dibaca: {formatDateTime(log.read_at)}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
