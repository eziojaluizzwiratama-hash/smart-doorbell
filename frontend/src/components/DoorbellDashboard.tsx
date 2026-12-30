'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import mqtt, { MqttClient } from 'mqtt';
import {
  ArrowUpRight,
  Bell,
  BellRing,
  Check,
  Clock,
  Cpu,
  Download,
  History,
  LayoutGrid,
  Radio,
  RefreshCw,
  Search,
  Send,
  Volume2,
  Wifi,
  WifiOff,
  Zap,
} from 'lucide-react';
import { playDoorbellChime, unlockAudio } from '@/lib/audio';
import { APP_CONFIG, QUICK_REPLIES, getApiUrl } from '@/lib/constants';
import type {
  DoorbellLog,
  DoorbellStatus,
  ReplyEventPayload,
  RingEventPayload,
  StatusEventPayload,
} from '@/lib/types';

type ActiveTab = 'dashboard' | 'riwayat' | 'perangkat';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function isUuid(value: string | null | undefined): boolean {
  return Boolean(
    value &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value
      )
  );
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return '--:--';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return '--:--';
  }
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function padTwo(num: number): string {
  return String(num).padStart(2, '0');
}

function getStatusMeta(status: DoorbellStatus) {
  switch (status) {
    case 'SENDING':
      return {
        label: 'Mengirim',
        shortLabel: 'Mengirim',
        ledName: 'Merah',
        dotClass: 'bg-[#E5484D]',
        pillClass: 'bg-[#FDECEC] text-[#B91C1C] border-[#F7C9C9]',
        progressPercent: 30,
      };
    case 'DELIVERED':
      return {
        label: 'Menunggu Dibaca',
        shortLabel: 'Terkirim',
        ledName: 'Oranye',
        dotClass: 'bg-[#F97316]',
        pillClass: 'bg-[#FFF1E5] text-[#C2410C] border-[#FED7AA]',
        progressPercent: 55,
      };
    case 'READ':
      return {
        label: 'Dibaca Pemilik',
        shortLabel: 'Dibaca',
        ledName: 'Hijau',
        dotClass: 'bg-[#10B981]',
        pillClass: 'bg-[#E6F8F0] text-[#047857] border-[#A7F3D0]',
        progressPercent: 80,
      };
    case 'REPLIED':
      return {
        label: 'Dibalas ke OLED',
        shortLabel: 'Dibalas',
        ledName: 'Hijau',
        dotClass: 'bg-[#10B981]',
        pillClass: 'bg-[#E6F8F0] text-[#047857] border-[#A7F3D0]',
        progressPercent: 100,
      };
    default:
      return {
        label: 'Selesai',
        shortLabel: 'Standby',
        ledName: 'Mati',
        dotClass: 'bg-[#9CA3AF]',
        pillClass: 'bg-[#ECECE8] text-[#52524D] border-[#DCDCD5]',
        progressPercent: 100,
      };
  }
}

export default function DoorbellDashboard() {
  const mqttRef = useRef<MqttClient | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DELIVERED' | 'REPLIED'>('ALL');

  const [mqttConnected, setMqttConnected] = useState(false);
  const [deviceOnline, setDeviceOnline] = useState<boolean | null>(null);
  const [backendReachable, setBackendReachable] = useState<boolean | null>(null);

  const [logs, setLogs] = useState<DoorbellLog[]>([]);
  const [activeLog, setActiveLog] = useState<DoorbellLog | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(true);
  const [sendingReply, setSendingReply] = useState(false);
  const [customMessage, setCustomMessage] = useState('');
  const [feedbackToast, setFeedbackToast] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  const [notifPermission, setNotifPermission] = useState<NotificationPermission | 'unsupported'>(
    'default'
  );
  const [audioUnlocked, setAudioUnlocked] = useState(false);
  const [autoReadEnabled, setAutoReadEnabled] = useState(true);
  const [isRingingFlash, setIsRingingFlash] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  const activeLogRef = useRef<DoorbellLog | null>(null);
  activeLogRef.current = activeLog;

  const showToast = useCallback((type: 'success' | 'error' | 'info', text: string) => {
    setFeedbackToast({ type, text });
  }, []);

  useEffect(() => {
    if (!feedbackToast) return;
    const timer = setTimeout(() => setFeedbackToast(null), 4500);
    return () => clearTimeout(timer);
  }, [feedbackToast]);

  // Ambil riwayat tamu dari backend Express -> Supabase
  const fetchLogs = useCallback(async () => {
    try {
      const res = await fetch(`${getApiUrl()}/api/logs?limit=40`, {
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

  // Publikasikan status READ ke EMQX (lampu ESP32 jadi Hijau) & catat ke Supabase
  const markAsRead = useCallback(async (target?: DoorbellLog | null) => {
    const item = target ?? activeLogRef.current;
    if (!item) return;
    if (item.status === 'READ' || item.status === 'REPLIED') return;

    const nowIso = new Date().toISOString();
    const statusPayload: StatusEventPayload = {
      event_id: item.event_id,
      log_id: isUuid(item.id) ? item.id : null,
      device_id: item.device_id || APP_CONFIG.deviceId,
      status: 'READ',
      source: 'webapp',
      timestamp: nowIso,
    };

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

    if (mqttRef.current?.connected) {
      mqttRef.current.publish(
        APP_CONFIG.topics.status,
        JSON.stringify(statusPayload),
        { qos: 1 }
      );
    }

    try {
      await fetch(`${getApiUrl()}/api/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(statusPayload),
      });
    } catch {
      // Backend MQTT subscriber juga memantau topik status
    }
  }, []);

  const triggerBrowserNotification = useCallback(
    async (ring: RingEventPayload) => {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      if (Notification.permission !== 'granted') return;

      const title = 'Bel Rumah Berbunyi';
      const options: NotificationOptions = {
        body: `Tamu menekan bel (${ring.device_id}). Buka untuk membalas ke OLED.`,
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

  // Registrasi Service Worker & izin notifikasi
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
        .catch(() => {});

      const onSwMessage = (event: MessageEvent) => {
        if (event.data?.type === 'NOTIFICATION_CLICKED') {
          void markAsRead();
        }
      };
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
    }
  }, [markAsRead]);

  // Tangkap event PWA install prompt agar user bisa install 1-klik
  useEffect(() => {
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setInstallPrompt(null);
      showToast('success', 'BellSync berhasil di-install ke perangkat Anda!');
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, [showToast]);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const result = await installPrompt.userChoice;
    if (result.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  // Deteksi otomatis saat tab dibuka / difokuskan
  useEffect(() => {
    const handleFocusOrVisible = () => {
      if (document.visibilityState !== 'visible' || !autoReadEnabled) return;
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

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  // Coba ulang otomatis setiap 8 detik jika backend sempat offline/restart
  useEffect(() => {
    if (backendReachable !== false) return;
    const retryTimer = setInterval(() => {
      void fetchLogs();
    }, 8000);
    return () => clearInterval(retryTimer);
  }, [backendReachable, fetchLogs]);

  // Koneksi EMQX MQTT over WSS
  useEffect(() => {
    const clientId = `bellsync-web-${Math.random().toString(16).slice(2, 10)}`;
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
        showToast('info', 'Bel berbunyi! Tamu menunggu di depan pintu.');

        if (autoReadEnabled && document.visibilityState === 'visible') {
          setTimeout(() => {
            void markAsRead(incomingLog);
          }, 900);
        }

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
                nextStatus === 'READ'
                  ? row.read_at || statusMsg.timestamp || new Date().toISOString()
                  : row.read_at,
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
              nextStatus === 'READ'
                ? prev.read_at || statusMsg.timestamp || new Date().toISOString()
                : prev.read_at,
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
        showToast('success', 'Suara chime & notifikasi browser aktif.');
      } else {
        showToast('info', 'Suara aktif, tetapi izin notifikasi browser belum diberikan.');
      }
    } else {
      showToast('info', 'Audio aktif.');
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
      const res = await fetch(`${getApiUrl()}/api/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          log_id: isUuid(current?.id) ? current?.id : null,
          event_id: current?.event_id,
          device_id: current?.device_id || APP_CONFIG.deviceId,
          reply_type: replyType,
          message: trimmed,
        }),
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const data = await res.json();
      if (data.log) {
        setActiveLog(data.log);
        setLogs((prev) => [
          data.log,
          ...prev.filter((item) => item.event_id !== data.log.event_id),
        ]);
      }
      if (replyType === 'CUSTOM') setCustomMessage('');
      showToast('success', `Terkirim ke OLED & Supabase: "${trimmed}"`);
    } catch {
      if (mqttRef.current?.connected) {
        const fallbackPayload: ReplyEventPayload = {
          event_id: current?.event_id || null,
          log_id: isUuid(current?.id) ? current?.id : null,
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
        showToast('info', `Terkirim ke OLED via EMQX WSS (Backend offline).`);
      } else {
        showToast('error', 'Gagal mengirim: Backend & EMQX WSS terputus.');
      }
    } finally {
      setSendingReply(false);
    }
  };

  const handleSimulateRing = async () => {
    try {
      const res = await fetch(`${getApiUrl()}/api/ring-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: APP_CONFIG.deviceId }),
      });
      if (!res.ok) throw new Error('Backend error');
      showToast('info', 'Simulasi bel dikirim lewat Backend.');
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
        showToast('info', 'Simulasi bel dikirim lewat EMQX WSS.');
      } else {
        showToast('error', 'Simulasi gagal: Backend & EMQX WSS belum terhubung.');
      }
    }
  };

  // Metrik KPI dihitung langsung dari data Supabase
  const metrics = useMemo(() => {
    const todayKey = new Date().toDateString();
    const unreadCount = logs.filter(
      (l) => l.status === 'DELIVERED' || l.status === 'SENDING'
    ).length;
    const todayCount = logs.filter(
      (l) => new Date(l.ring_at).toDateString() === todayKey
    ).length;
    const repliedCount = logs.filter((l) => l.status === 'REPLIED').length;
    const totalCount = logs.length;

    const replyRate = totalCount > 0 ? Math.round((repliedCount / totalCount) * 100) : 0;

    // Hitung waktu respon rata-rata (detik) dari ring_at ke read_at/replied_at
    const durations = logs
      .map((l) => {
        const end = l.replied_at || l.read_at;
        if (!end) return null;
        const sec = Math.max(
          1,
          Math.round((new Date(end).getTime() - new Date(l.ring_at).getTime()) / 1000)
        );
        return sec < 3600 ? sec : null;
      })
      .filter((v): v is number => v !== null);

    const avgResponseSec =
      durations.length > 0
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : 0;

    // Agregasi 7 hari terakhir untuk chart batang (Sen..Min)
    const dayLabels = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
    const dailyStats = Array.from({ length: 7 }, (_, offset) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - offset));
      const key = d.toDateString();
      const dayLogs = logs.filter((l) => new Date(l.ring_at).toDateString() === key);
      const dayReplied = dayLogs.filter((l) => l.status === 'REPLIED').length;
      return {
        label: dayLabels[d.getDay()],
        isToday: offset === 6,
        total: dayLogs.length,
        replied: dayReplied,
      };
    });

    return {
      unreadCount,
      todayCount,
      repliedCount,
      totalCount,
      replyRate,
      avgResponseSec,
      dailyStats,
    };
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((log) => {
      if (statusFilter === 'DELIVERED' && log.status !== 'DELIVERED' && log.status !== 'SENDING') {
        return false;
      }
      if (statusFilter === 'REPLIED' && log.status !== 'REPLIED') {
        return false;
      }
      if (!q) return true;
      return (
        log.event_id.toLowerCase().includes(q) ||
        log.device_id.toLowerCase().includes(q) ||
        (log.reply_message || '').toLowerCase().includes(q) ||
        log.status.toLowerCase().includes(q)
      );
    });
  }, [logs, searchQuery, statusFilter]);

  const activeMeta = activeLog ? getStatusMeta(activeLog.status) : null;
  const maxDailyTotal = Math.max(1, ...metrics.dailyStats.map((d) => d.total));

  // Warna glow pada dark hero card menyesuaikan status LED hardware (Merah / Oranye / Hijau)
  const heroGlowStyle = useMemo(() => {
    if (!activeLog) {
      return 'radial-gradient(circle at 75% 32%, rgba(16, 185, 129, 0.35), rgba(20, 20, 19, 0) 62%)';
    }
    if (activeLog.status === 'SENDING') {
      return 'radial-gradient(circle at 75% 32%, rgba(229, 72, 77, 0.55), rgba(20, 20, 19, 0) 62%)';
    }
    if (activeLog.status === 'DELIVERED') {
      return 'radial-gradient(circle at 75% 32%, rgba(249, 115, 22, 0.58), rgba(20, 20, 19, 0) 62%)';
    }
    return 'radial-gradient(circle at 75% 32%, rgba(16, 185, 129, 0.52), rgba(20, 20, 19, 0) 62%)';
  }, [activeLog]);

  return (
    <div className="min-h-screen bg-[#ECECE8] px-3 py-4 text-[#141413] sm:px-6 sm:py-6">
      <div className="mx-auto max-w-[1380px] rounded-[28px] border border-[#E0E0D9] bg-[#F4F4F0] p-4 shadow-[0_20px_50px_rgba(20,20,19,0.06)] sm:rounded-[34px] sm:p-6">
        {/* TOP NAVIGATION BAR */}
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          {/* Brand + Nav Pills */}
          <div className="flex flex-wrap items-center gap-3 sm:gap-5">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-full bg-[#141413] text-[#F7F7F5] transition ${
                  isRingingFlash ? 'ring-4 ring-[#F97316]/40' : ''
                }`}
              >
                {isRingingFlash ? (
                  <BellRing className="h-4 w-4 text-[#FB923C]" />
                ) : (
                  <Bell className="h-4 w-4" />
                )}
              </div>
              <span className="text-base font-semibold tracking-tight">BellSync</span>
            </div>

            <nav className="flex items-center gap-1.5 rounded-full bg-[#EAEAE4] p-1">
              <button
                type="button"
                onClick={() => setActiveTab('dashboard')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition sm:text-[13px] ${
                  activeTab === 'dashboard'
                    ? 'bg-[#141413] text-[#F7F7F5]'
                    : 'text-[#52524D] hover:text-[#141413]'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                Dashboard
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('riwayat')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition sm:text-[13px] ${
                  activeTab === 'riwayat'
                    ? 'bg-[#141413] text-[#F7F7F5]'
                    : 'text-[#52524D] hover:text-[#141413]'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                Riwayat
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('perangkat')}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition sm:text-[13px] ${
                  activeTab === 'perangkat'
                    ? 'bg-[#141413] text-[#F7F7F5]'
                    : 'text-[#52524D] hover:text-[#141413]'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                Perangkat
              </button>
            </nav>
          </div>

          {/* Search + Notification Trigger + Device Pill */}
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2 sm:flex-initial">
            <div className="relative flex-1 sm:w-56 sm:flex-initial">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#787871]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari riwayat tamu..."
                className="w-full rounded-full border border-[#E2E2DC] bg-white py-2 pl-9 pr-4 text-xs text-[#141413] placeholder-[#8A8A82] focus:border-[#141413] focus:outline-none"
              />
            </div>

            {installPrompt && (
              <button
                type="button"
                onClick={() => void handleInstallApp()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#141413] px-3.5 text-xs font-medium text-[#F7F7F5] transition hover:bg-[#2B2B28] active:scale-95"
              >
                <Download className="h-3.5 w-3.5 text-[#10B981]" />
                <span>Install App</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleEnableAlerts}
              title="Aktifkan suara chime & notifikasi browser"
              className="relative inline-flex h-9 items-center gap-2 rounded-full border border-[#E2E2DC] bg-white px-3.5 text-xs font-medium text-[#141413] transition hover:border-[#141413]"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span className="hidden md:inline">
                {notifPermission === 'granted' && audioUnlocked
                  ? 'Notif Aktif'
                  : 'Aktifkan Notif'}
              </span>
              {metrics.unreadCount > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#F97316] px-1 text-[10px] font-semibold text-white">
                  {metrics.unreadCount}
                </span>
              )}
            </button>

            <div className="inline-flex h-9 items-center gap-2 rounded-full border border-[#E2E2DC] bg-white px-3 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  deviceOnline === true
                    ? 'bg-[#10B981]'
                    : deviceOnline === false
                    ? 'bg-[#E5484D]'
                    : 'bg-[#F97316]'
                }`}
              />
              <span className="font-mono-tech text-[11px] font-medium text-[#141413]">
                {APP_CONFIG.deviceId}
              </span>
            </div>
          </div>
        </header>

        {/* HERO HEADER & KPI COUNTERS */}
        <section className="mb-6 flex flex-col justify-between gap-4 border-b border-[#E4E4DD] pb-5 lg:flex-row lg:items-end">
          <div className="flex flex-wrap items-baseline gap-x-8 gap-y-3">
            <h1 className="text-4xl font-light tracking-[-0.03em] text-[#141413] sm:text-[46px]">
              {activeTab === 'dashboard'
                ? 'Doorbell'
                : activeTab === 'riwayat'
                ? 'Riwayat Tamu'
                : 'Perangkat IoT'}
            </h1>

            <div className="flex flex-wrap items-center gap-6 sm:gap-8">
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-light tracking-tight sm:text-4xl">
                  {padTwo(metrics.unreadCount)}
                </span>
                <span className="text-[11px] leading-tight text-[#6F6F69]">
                  Menunggu
                  <br />
                  dibaca
                </span>
              </div>

              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-light tracking-tight sm:text-4xl">
                  {padTwo(metrics.todayCount)}
                </span>
                <span className="text-[11px] leading-tight text-[#6F6F69]">
                  Tamu
                  <br />
                  hari ini
                </span>
              </div>

              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-light tracking-tight sm:text-4xl">
                  {padTwo(metrics.totalCount)}
                </span>
                <span className="text-[11px] leading-tight text-[#6F6F69]">
                  Total
                  <br />
                  kunjungan
                </span>
              </div>
            </div>
          </div>

          {/* Filter & Action Pills */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${
                mqttConnected
                  ? 'border-[#C7EAD8] bg-[#ECF8F2] text-[#065F46]'
                  : 'border-[#F5C6C6] bg-[#FDF0F0] text-[#991B1B]'
              }`}
            >
              {mqttConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              EMQX {mqttConnected ? 'Online' : 'Offline'}
            </span>

            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${
                backendReachable
                  ? 'border-[#E2E2DC] bg-white text-[#141413]'
                  : 'border-[#FED7AA] bg-[#FFF4E8] text-[#9A3412]'
              }`}
            >
              Supabase API: {backendReachable ? 'Aktif' : backendReachable === false ? 'Offline' : '...'}
            </span>

            <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#E2E2DC] bg-white px-3 py-1.5 text-xs font-medium text-[#141413]">
              <input
                type="checkbox"
                checked={autoReadEnabled}
                onChange={(e) => setAutoReadEnabled(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#141413]"
              />
              Auto-READ
            </label>

            <button
              type="button"
              onClick={handleSimulateRing}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#141413] px-4 py-1.5 text-xs font-medium text-[#F7F7F5] transition hover:bg-[#2B2B28] active:scale-95"
            >
              <Zap className="h-3.5 w-3.5 text-[#FB923C]" />
              Simulasi Bel
            </button>
          </div>
        </section>

        {/* TOAST FEEDBACK */}
        {feedbackToast && (
          <div
            className={`mb-5 flex items-center justify-between rounded-2xl border px-4 py-3 text-xs font-medium sm:text-sm ${
              feedbackToast.type === 'success'
                ? 'border-[#B8E6CF] bg-[#ECF8F2] text-[#065F46]'
                : feedbackToast.type === 'error'
                ? 'border-[#F5C6C6] bg-[#FDF0F0] text-[#991B1B]'
                : 'border-[#FED7AA] bg-[#FFF4E8] text-[#9A3412]'
            }`}
          >
            <span>{feedbackToast.text}</span>
            <button
              type="button"
              onClick={() => setFeedbackToast(null)}
              className="ml-4 text-xs underline opacity-75 hover:opacity-100"
            >
              Tutup
            </button>
          </div>
        )}

        {/* TAB VIEW: RIWAYAT LENGKAP */}
        {activeTab === 'riwayat' ? (
          <section className="rounded-[26px] border border-[#E4E4DD] bg-white p-5 sm:p-6">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {(['ALL', 'DELIVERED', 'REPLIED'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setStatusFilter(f)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                      statusFilter === f
                        ? 'bg-[#141413] text-white'
                        : 'bg-[#F2F2EE] text-[#52524D] hover:text-[#141413]'
                    }`}
                  >
                    {f === 'ALL'
                      ? 'Semua'
                      : f === 'DELIVERED'
                      ? 'Menunggu Dibaca'
                      : 'Sudah Dibalas'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void fetchLogs()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#E2E2DC] bg-[#F7F7F5] px-3.5 py-1.5 text-xs font-medium text-[#141413] hover:bg-[#ECECE8]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
                Refresh Supabase
              </button>
            </div>

            {filteredLogs.length === 0 ? (
              <p className="py-10 text-center text-sm text-[#6F6F69]">
                Tidak ada riwayat tamu yang cocok dengan filter saat ini.
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                {filteredLogs.map((log) => {
                  const meta = getStatusMeta(log.status);
                  return (
                    <div
                      key={log.id || log.event_id}
                      className="flex flex-col justify-between rounded-2xl border border-[#E7E7E0] bg-[#F9F9F7] p-4"
                    >
                      <div>
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#141413]">
                            {formatDateTime(log.ring_at)}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.pillClass}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                            {meta.shortLabel}
                          </span>
                        </div>

                        <p className="mb-3 text-sm font-medium text-[#141413]">
                          {log.reply_message
                            ? `"${log.reply_message}"`
                            : 'Belum ada pesan balasan'}
                        </p>
                      </div>

                      <div>
                        <div className="mb-2 flex items-center justify-between text-[11px] text-[#6F6F69]">
                          <span className="font-mono-tech">{log.device_id}</span>
                          <span>
                            {log.reply_type === 'CUSTOM'
                              ? 'Custom'
                              : log.reply_type === 'QUICK'
                              ? 'Respon Cepat'
                              : 'Menunggu'}
                          </span>
                        </div>
                        <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#E6E6E0]">
                          <div
                            className="h-full rounded-full bg-[#141413] transition-all"
                            style={{ width: `${meta.progressPercent}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : activeTab === 'perangkat' ? (
          /* TAB VIEW: DETAIL HARDWARE & PINOUT */
          <section className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-[26px] border border-[#E4E4DD] bg-white p-6">
              <h2 className="mb-1 text-lg font-medium">Konfigurasi & Status Perangkat</h2>
              <p className="mb-5 text-xs text-[#6F6F69]">
                Status koneksi ESP32 melalui broker EMQX ({APP_CONFIG.mqttWssUrl}).
              </p>

              <div className="space-y-3 text-sm">
                <div className="flex items-center justify-between rounded-2xl bg-[#F6F6F3] px-4 py-3">
                  <span className="text-[#6F6F69]">Device ID</span>
                  <span className="font-mono-tech font-medium">{APP_CONFIG.deviceId}</span>
                </div>
                <div className="flex items-center justify-between rounded-2xl bg-[#F6F6F3] px-4 py-3">
                  <span className="text-[#6F6F69]">Status ESP32</span>
                  <span className="font-medium">
                    {deviceOnline === true
                      ? 'Online (Terhubung EMQX)'
                      : deviceOnline === false
                      ? 'Offline'
                      : 'Menunggu sinyal presence'}
                  </span>
                </div>
                <div className="flex items-center justify-between rounded-2xl bg-[#F6F6F3] px-4 py-3">
                  <span className="text-[#6F6F69]">Cooldown Anti-Spam</span>
                  <span className="font-medium">8 Detik</span>
                </div>
                <div className="flex items-center justify-between rounded-2xl bg-[#F6F6F3] px-4 py-3">
                  <span className="text-[#6F6F69]">Timer Reset OLED</span>
                  <span className="font-medium">45 Detik Otomatis</span>
                </div>
              </div>
            </div>

            <div className="rounded-[26px] border border-[#E4E4DD] bg-[#141413] p-6 text-[#F7F7F5]">
              <h2 className="mb-1 text-lg font-medium">Arti 3 Lampu Indikator LED</h2>
              <p className="mb-5 text-xs text-[#A3A39D]">
                Ditampilkan juga pada layar OLED SSD1306 saat mode Standby agar tamu memahami status bel.
              </p>
              <div className="space-y-3">
                <div className="flex items-center justify-between rounded-2xl bg-[#20201E] px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <span className="h-3.5 w-3.5 rounded-full bg-[#E5484D]" />
                    <span className="text-sm font-medium">LED Merah (GPIO 26)</span>
                  </div>
                  <span className="text-xs text-[#B5B5AE]">Sedang mengirim ke EMQX</span>
                </div>
                <div className="flex items-center justify-between rounded-2xl bg-[#20201E] px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <span className="h-3.5 w-3.5 rounded-full bg-[#F97316]" />
                    <span className="text-sm font-medium">LED Oranye (GPIO 25)</span>
                  </div>
                  <span className="text-xs text-[#B5B5AE]">Terkirim, menunggu dibaca</span>
                </div>
                <div className="flex items-center justify-between rounded-2xl bg-[#20201E] px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <span className="h-3.5 w-3.5 rounded-full bg-[#10B981]" />
                    <span className="text-sm font-medium">LED Hijau (GPIO 33)</span>
                  </div>
                  <span className="text-xs text-[#B5B5AE]">Dibaca / dibalas pemilik</span>
                </div>
              </div>
            </div>
          </section>
        ) : (
          /* TAB VIEW: DASHBOARD BENTO UTAMA (Desktop: Kivo Bento, Mobile: Kontrol Utama di Atas) */
          <div className="grid gap-5 lg:grid-cols-12">
            {/* KOLOM KIRI (8/12 di desktop, tampil setelah Hero Card di HP) */}
            <div className="order-2 flex flex-col gap-5 lg:order-1 lg:col-span-8">
              {/* 1. WIDE CARD: RITME & ALUR PANGGILAN BEL */}
              <section className="order-2 rounded-[26px] border border-[#E4E4DD] bg-white p-5 lg:order-1">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-medium text-[#141413]">Alur panggilan terbaru</h2>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6F6F69]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-4 rounded-full bg-[#141413]" /> Dibalas
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2 w-4 rounded-full bg-[#F97316]" /> Menunggu
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="bg-hatched-pending h-2 w-4 rounded-full border border-[#D4D4CC]" />{' '}
                      Sisa tahap
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#ECF8F2] px-2.5 py-0.5 font-medium text-[#065F46]">
                      ● Cooldown 8s aktif
                    </span>
                  </div>
                </div>

                {logs.length === 0 ? (
                  <div className="rounded-2xl bg-[#F7F7F5] px-4 py-8 text-center text-xs text-[#6F6F69]">
                    Belum ada panggilan masuk. Tekan tombol bel pada ESP32 atau klik{' '}
                    <strong className="text-[#141413]">Simulasi Bel</strong> di kanan atas.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {logs.slice(0, 4).map((log, index) => {
                      const meta = getStatusMeta(log.status);
                      const isWaiting = log.status === 'DELIVERED' || log.status === 'SENDING';
                      const isReplied = log.status === 'REPLIED';

                      return (
                        <div
                          key={log.id || log.event_id}
                          className="grid items-center gap-2 sm:grid-cols-12"
                        >
                          <div className="flex items-center justify-between text-xs sm:col-span-3">
                            <span className="font-mono-tech text-[11px] text-[#6F6F69]">
                              {formatTimeShort(log.ring_at)}
                            </span>
                            <span className="font-medium text-[#141413]">
                              Tamu #{logs.length - index}
                            </span>
                          </div>

                          <div className="sm:col-span-9">
                            <div className="relative flex h-9 w-full overflow-hidden rounded-full bg-hatched-pending">
                              <div
                                className={`flex h-full items-center justify-between rounded-full px-3.5 text-xs font-medium transition-all ${
                                  isWaiting
                                    ? 'bg-[#FB923C] text-[#141413]'
                                    : isReplied
                                    ? 'bg-[#141413] text-[#F7F7F5]'
                                    : 'bg-[#10B981] text-[#052E16]'
                                }`}
                                style={{ width: `${Math.max(meta.progressPercent, 36)}%` }}
                              >
                                <span className="truncate">
                                  {log.reply_message || meta.label}
                                </span>
                                <span className="ml-2 shrink-0 text-[11px] opacity-80">
                                  {meta.progressPercent}%
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 2. MIDDLE 3-CARD BENTO ROW */}
              <div className="order-1 grid gap-5 md:grid-cols-3 lg:order-2">
                {/* Card A: Grafik 7 Hari Kedatangan Tamu */}
                <section className="order-2 flex flex-col justify-between rounded-[26px] border border-[#E4E4DD] bg-white p-5 md:order-1">
                  <div className="mb-4 flex items-center justify-between">
                    <h3 className="text-sm font-medium text-[#141413]">Pola kedatangan</h3>
                    <div className="flex items-center gap-2 text-[10px] text-[#6F6F69]">
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#141413]" /> Tamu
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-[#10B981]" /> Dibalas
                      </span>
                    </div>
                  </div>

                  <div className="grid h-36 grid-cols-7 items-end gap-1.5 pt-2">
                    {metrics.dailyStats.map((day, idx) => {
                      const topHeight =
                        day.total > 0 ? Math.max(18, Math.round((day.total / maxDailyTotal) * 52)) : 10;
                      const bottomHeight =
                        day.replied > 0
                          ? Math.max(16, Math.round((day.replied / maxDailyTotal) * 48))
                          : 10;

                      return (
                        <div key={idx} className="flex flex-col items-center gap-1.5">
                          <div className="flex w-full flex-col items-center gap-1">
                            <div
                              className={`w-5 rounded-md transition-all ${
                                day.total > 0 ? 'bg-[#141413]' : 'bg-[#E5E5DF]'
                              }`}
                              style={{ height: `${topHeight}px` }}
                              title={`${day.label}: ${day.total} tamu`}
                            />
                            <div
                              className={`w-5 rounded-md transition-all ${
                                day.replied > 0 ? 'bg-[#10B981]' : 'bg-[#EFEFEA]'
                              }`}
                              style={{ height: `${bottomHeight}px` }}
                              title={`${day.label}: ${day.replied} dibalas`}
                            />
                          </div>
                          <span
                            className={`text-[10px] ${
                              day.isToday ? 'font-semibold text-[#141413]' : 'text-[#7A7A73]'
                            }`}
                          >
                            {day.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Card B: Metrik Tingkat Balasan & Kecepatan Respon */}
                <section className="order-3 flex flex-col justify-between rounded-[26px] border border-[#E4E4DD] bg-white p-5 md:order-2">
                  <div className="flex items-start justify-between">
                    <h3 className="text-sm font-medium text-[#141413]">Tingkat respon</h3>
                    <button
                      type="button"
                      onClick={() => setActiveTab('riwayat')}
                      title="Lihat semua riwayat"
                      className="flex h-7 w-7 items-center justify-center rounded-full border border-[#E2E2DC] text-[#141413] transition hover:bg-[#141413] hover:text-white"
                    >
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="my-3">
                    <div className="text-4xl font-light tracking-tight text-[#141413]">
                      {metrics.replyRate}%
                    </div>
                    <p className="mt-1 text-[11px] text-[#6F6F69]">
                      Rata-rata respon:{' '}
                      <span className="font-medium text-[#141413]">
                        {metrics.avgResponseSec > 0 ? `${metrics.avgResponseSec} dtk` : 'Belum ada'}
                      </span>
                    </p>
                  </div>

                  <div>
                    <div className="mb-2 flex h-7 w-full overflow-hidden rounded-xl bg-hatched-pending">
                      <div
                        className="h-full rounded-xl bg-[#141413] transition-all"
                        style={{ width: `${Math.max(metrics.replyRate, 8)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-[#6F6F69]">
                      <span>Dibalas: {metrics.repliedCount}</span>
                      <span>Menunggu: {metrics.unreadCount}</span>
                    </div>
                  </div>
                </section>

                {/* Card C: 4 TOMBOL RESPON CEPAT */}
                <section className="order-1 flex flex-col justify-between rounded-[26px] border border-[#E4E4DD] bg-white p-5 md:order-3">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-medium text-[#141413]">Respon cepat OLED</h3>
                    <span className="rounded-full bg-[#F2F2EE] px-2 py-0.5 text-[10px] font-medium text-[#52524D]">
                      4 preset
                    </span>
                  </div>

                  <div className="space-y-2">
                    {QUICK_REPLIES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        disabled={sendingReply}
                        onClick={() => void handleSendReply(item.label, 'QUICK')}
                        className="group flex w-full items-center justify-between rounded-full border border-[#E8E8E2] bg-[#F8F8F5] px-3.5 py-2.5 text-left transition hover:border-[#141413] hover:bg-[#141413] hover:text-white active:scale-[0.98] disabled:opacity-50 sm:px-3 sm:py-2"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              item.tone === 'emerald'
                                ? 'bg-[#10B981]'
                                : item.tone === 'amber'
                                ? 'bg-[#F97316]'
                                : item.tone === 'rose'
                                ? 'bg-[#E5484D]'
                                : 'bg-[#0EA5E9]'
                            }`}
                          />
                          <span className="truncate text-xs font-medium">{item.label}</span>
                        </div>
                        <ArrowUpRight className="ml-2 h-3.5 w-3.5 shrink-0 opacity-60 transition group-hover:opacity-100" />
                      </button>
                    ))}
                  </div>
                </section>
              </div>

              {/* 3. BOTTOM WIDE CARD: RIWAYAT TAMU TERBARU DARI SUPABASE */}
              <section className="order-3 rounded-[26px] border border-[#E4E4DD] bg-white p-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setStatusFilter('ALL')}
                      className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
                        statusFilter === 'ALL'
                          ? 'bg-[#141413] text-white'
                          : 'bg-[#F2F2EE] text-[#52524D] hover:text-[#141413]'
                      }`}
                    >
                      Riwayat tamu
                      <span className="rounded-full bg-[#10B981] px-1.5 py-0.2 text-[10px] font-semibold text-[#052E16]">
                        {filteredLogs.length}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('DELIVERED')}
                      className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                        statusFilter === 'DELIVERED'
                          ? 'bg-[#141413] text-white'
                          : 'bg-[#F2F2EE] text-[#52524D] hover:text-[#141413]'
                      }`}
                    >
                      Belum dibaca ({metrics.unreadCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStatusFilter('REPLIED')}
                      className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                        statusFilter === 'REPLIED'
                          ? 'bg-[#141413] text-white'
                          : 'bg-[#F2F2EE] text-[#52524D] hover:text-[#141413]'
                      }`}
                    >
                      Sudah dibalas ({metrics.repliedCount})
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void fetchLogs()}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#6F6F69] hover:text-[#141413]"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingLogs ? 'animate-spin' : ''}`} />
                      Sync
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('riwayat')}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#141413] hover:underline"
                    >
                      View all <ArrowUpRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {loadingLogs && filteredLogs.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#6F6F69]">
                    Memuat riwayat tamu dari Supabase...
                  </p>
                ) : filteredLogs.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#6F6F69]">
                    Belum ada riwayat tamu pada filter ini.
                  </p>
                ) : (
                  <div className="grid gap-3 md:grid-cols-3">
                    {filteredLogs.slice(0, 3).map((log) => {
                      const meta = getStatusMeta(log.status);
                      const segmentsDone =
                        log.status === 'REPLIED'
                          ? 3
                          : log.status === 'READ'
                          ? 2
                          : log.status === 'DELIVERED' || log.status === 'SENDING'
                          ? 1
                          : 3;

                      return (
                        <div
                          key={log.id || log.event_id}
                          className="flex flex-col justify-between rounded-2xl border border-[#EAEAE3] bg-[#F9F9F7] p-4"
                        >
                          <div>
                            <div className="mb-3 flex items-start gap-2.5">
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-[#141413] shadow-sm">
                                <Clock className="h-3.5 w-3.5" />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold text-[#141413]">
                                  {log.reply_message || 'Bel ditekan tamu'}
                                </p>
                                <p className="text-[11px] text-[#6F6F69]">
                                  {formatDateTime(log.ring_at)}
                                </p>
                              </div>
                            </div>
                          </div>

                          <div>
                            <div className="mb-2 flex items-center justify-between">
                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${meta.pillClass}`}
                              >
                                <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                                {meta.shortLabel}
                              </span>
                              <span className="text-[10px] text-[#6F6F69]">
                                {segmentsDone}/3 tahap
                              </span>
                            </div>
                            <div className="grid grid-cols-3 gap-1">
                              {[1, 2, 3].map((step) => (
                                <div
                                  key={step}
                                  className={`h-2 rounded-full ${
                                    step <= segmentsDone
                                      ? 'bg-[#141413]'
                                      : 'bg-hatched-pending border border-[#DCDCD5]'
                                  }`}
                                />
                              ))}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* KOLOM KANAN (4/12 di desktop, paling atas di HP untuk aksi cepat) */}
            <div className="order-1 flex flex-col gap-5 lg:order-2 lg:col-span-4">
              {/* 1. DARK CHARCOAL HERO CARD: LIVE STATE + CUSTOM MESSAGE KE OLED */}
              <section
                className="relative flex flex-1 flex-col justify-between overflow-hidden rounded-[28px] bg-[#141413] p-6 text-[#F7F7F5]"
                style={{ backgroundImage: heroGlowStyle }}
              >
                {/* Header status LED hardware */}
                <div className="relative z-10 flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs text-[#A8A8A0]">Status OLED & LED</p>
                    <div className="mt-1 text-4xl font-light tracking-tight text-white">
                      {activeMeta ? activeMeta.shortLabel : 'Standby'}
                    </div>
                    <p className="mt-2 text-xs text-[#A8A8A0]">
                      Lampu aktif:{' '}
                      <span className="font-medium text-white">
                        {activeMeta ? `LED ${activeMeta.ledName}` : 'Semua mati'}
                      </span>
                    </p>
                  </div>

                  {/* 3 Lampu Indikator Virtual (Cerminan ESP32) */}
                  <div className="flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1.5">
                    <span
                      title="Merah = Mengirim"
                      className={`h-2.5 w-2.5 rounded-full transition ${
                        activeLog?.status === 'SENDING'
                          ? 'bg-[#E5484D] shadow-[0_0_10px_#E5484D]'
                          : 'bg-white/15'
                      }`}
                    />
                    <span
                      title="Oranye = Terkirim"
                      className={`h-2.5 w-2.5 rounded-full transition ${
                        activeLog?.status === 'DELIVERED'
                          ? 'bg-[#F97316] shadow-[0_0_10px_#F97316]'
                          : 'bg-white/15'
                      }`}
                    />
                    <span
                      title="Hijau = Dibaca"
                      className={`h-2.5 w-2.5 rounded-full transition ${
                        activeLog?.status === 'READ' || activeLog?.status === 'REPLIED'
                          ? 'bg-[#10B981] shadow-[0_0_10px_#10B981]'
                          : 'bg-white/15'
                      }`}
                    />
                  </div>
                </div>

                {/* Tengah: Pratinjau Pesan OLED & Aksi Tandai Dibaca */}
                <div className="relative z-10 my-6 space-y-3">
                  <div className="rounded-2xl border border-white/10 bg-black/40 p-4 backdrop-blur-sm">
                    <div className="mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-wider text-[#9A9A92]">
                      <span>Layar OLED 128x64</span>
                      <span className="font-mono-tech">
                        {activeLog ? formatTimeShort(activeLog.ring_at) : 'STANDBY'}
                      </span>
                    </div>
                    <p className="text-sm font-medium leading-relaxed text-white">
                      {activeLog?.reply_message
                        ? `"${activeLog.reply_message}"`
                        : activeLog?.status === 'DELIVERED'
                        ? 'Terkirim! Menunggu pemilik rumah membuka notifikasi...'
                        : activeLog?.status === 'READ'
                        ? 'Pemilik rumah sudah membaca notifikasi. Menunggu balasan...'
                        : 'Merah: Mengirim • Oren: Terkirim • Hijau: Dibaca'}
                    </p>
                  </div>

                  {activeLog?.status === 'DELIVERED' && (
                    <button
                      type="button"
                      onClick={() => void markAsRead(activeLog)}
                      className="flex w-full items-center justify-center gap-2 rounded-full bg-[#10B981] px-4 py-2.5 text-xs font-semibold text-[#052E16] transition hover:bg-[#34D399] active:scale-[0.98]"
                    >
                      <Check className="h-4 w-4" />
                      Tandai Dibaca (Nyalakan LED Hijau)
                    </button>
                  )}
                </div>

                {/* Bawah: Form Pesan Custom ke OLED */}
                <div className="relative z-10">
                  <p className="mb-2 text-lg font-light leading-snug text-white">
                    Kirim pesan bebas ke layar depan pintu
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSendReply(customMessage, 'CUSTOM');
                    }}
                    className="flex items-center gap-2 rounded-full border border-white/15 bg-white/10 p-1.5 pl-4 backdrop-blur-md focus-within:border-white/40"
                  >
                    <input
                      type="text"
                      maxLength={120}
                      value={customMessage}
                      onChange={(e) => setCustomMessage(e.target.value)}
                      placeholder="Ketik pesan custom ke OLED..."
                      className="min-w-0 flex-1 bg-transparent text-sm text-white placeholder-[#A3A39B] focus:outline-none sm:text-xs"
                    />
                    <button
                      type="submit"
                      disabled={sendingReply || !customMessage.trim()}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-semibold text-[#141413] transition hover:bg-[#EAEAE4] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <Send className="h-3 w-3" />
                      Kirim
                    </button>
                  </form>
                  <div className="mt-1.5 flex items-center justify-between px-2 text-[10px] text-[#9A9A92]">
                    <span>Auto-reset OLED setelah 45 detik</span>
                    <span>{customMessage.length}/120</span>
                  </div>
                </div>
              </section>

              {/* 2. BOTTOM-RIGHT CARD: LEGENDA HARDWARE & STATUS ESP32 */}
              <section className="rounded-[26px] border border-[#E4E4DD] bg-white p-5">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-medium text-[#141413]">Legenda indikator</h3>
                    <span className="font-mono-tech text-[11px] text-[#6F6F69]">03</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('perangkat')}
                    className="text-xs font-medium text-[#6F6F69] hover:text-[#141413]"
                  >
                    Detail <ArrowUpRight className="inline h-3 w-3" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-2xl border border-[#F5C6C6] bg-[#FDF2F2] p-3">
                    <span className="mb-2 block h-2.5 w-2.5 rounded-full bg-[#E5484D]" />
                    <div className="text-xs font-semibold text-[#141413]">Merah</div>
                    <div className="text-[10px] text-[#6F6F69]">Mengirim</div>
                  </div>
                  <div className="rounded-2xl border border-[#FED7AA] bg-[#FFF4E8] p-3">
                    <span className="mb-2 block h-2.5 w-2.5 rounded-full bg-[#F97316]" />
                    <div className="text-xs font-semibold text-[#141413]">Oranye</div>
                    <div className="text-[10px] text-[#6F6F69]">Terkirim</div>
                  </div>
                  <div className="rounded-2xl border border-[#B8E6CF] bg-[#ECF8F2] p-3">
                    <span className="mb-2 block h-2.5 w-2.5 rounded-full bg-[#10B981]" />
                    <div className="text-xs font-semibold text-[#141413]">Hijau</div>
                    <div className="text-[10px] text-[#6F6F69]">Dibaca</div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between rounded-2xl bg-[#F5F5F1] px-3.5 py-2.5 text-xs">
                  <span className="inline-flex items-center gap-2 text-[#52524D]">
                    <Radio className="h-3.5 w-3.5 text-[#141413]" />
                    Node ESP32
                  </span>
                  <span className="font-medium text-[#141413]">
                    {deviceOnline === true
                      ? 'Online'
                      : deviceOnline === false
                      ? 'Offline'
                      : 'Menunggu'}
                  </span>
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
