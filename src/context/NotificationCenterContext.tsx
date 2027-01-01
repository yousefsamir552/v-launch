import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { api } from '../api/client';
import { useApp } from './AppContext';
import type {
  AppNotification,
  CustomSoundSlot,
  FiredPersonalReminder,
  InAppNotificationToast,
  InAppToastCategory,
  UserNotificationPreference,
  WebPushTestResponse
} from '../types';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  invalidateCustomSoundCache,
  playCategoryNotificationSound,
  resetCachedNotificationPreferences,
  setCachedNotificationPreferences,
  stopPreviewCustomAudio,
  unlockNotificationAudio
} from '../utils/notificationSounds';
import { showDesktopMessageNotification } from '../utils/chatSounds';
import {
  DevicePushStatus,
  getDevicePushStatus,
  sendTestPushNotification,
  subscribeCurrentDeviceToPush,
  syncExistingPushSubscriptionIfGranted,
  unsubscribeCurrentDeviceFromPush
} from '../utils/webPushClient';

interface NotificationCenterContextValue {
  preferences: UserNotificationPreference;
  isLoadingPreferences: boolean;
  isSavingPreferences: boolean;
  updatePreferences: (
    patch: Partial<UserNotificationPreference>
  ) => Promise<UserNotificationPreference>;
  uploadCustomSound: (
    slot: CustomSoundSlot,
    file: File,
    durationSec?: number
  ) => Promise<UserNotificationPreference>;
  deleteCustomSound: (slot: CustomSoundSlot) => Promise<UserNotificationPreference>;
  pushStatus: DevicePushStatus;
  pushSubscribedCount: number;
  pushBusy: boolean;
  refreshPushStatus: () => Promise<void>;
  enableDevicePush: () => Promise<{ ok: boolean; message: string }>;
  disableDevicePush: () => Promise<{ ok: boolean; message: string }>;
  sendTestPush: () => Promise<WebPushTestResponse>;
  toasts: InAppNotificationToast[];
  pushInAppToast: (toast: Omit<InAppNotificationToast, 'id' | 'createdAt'> & { id?: string }) => void;
  dismissToast: (id: string) => void;
  clearAllToasts: () => void;
  settingsModalOpen: boolean;
  openNotificationSettings: () => void;
  closeNotificationSettings: () => void;
}

const NotificationCenterContext = createContext<NotificationCenterContextValue | null>(null);

const MAX_VISIBLE_TOASTS = 3;
const AUTO_DISMISS_MS = 6000;

function resolveNotificationTargetTab(notif: AppNotification): string {
  if (notif.kind === 'cheque_due' || notif.stage === 'accounting_cheques') {
    return 'accounting_cheques';
  }
  if (notif.kind === 'material_anomaly' || notif.stage === 'material_anomaly') {
    return 'settings';
  }
  if (notif.kind === 'task' || notif.stage === 'tasks') return 'tasks';
  if (notif.kind === 'material' || notif.stage === 'materials') return 'packaging_materials';
  if (notif.stage === 'finishing') return 'finishing';
  if (notif.stage === 'ironing') return 'ironing';
  if (notif.stage === 'packaging') return 'packing';
  if (notif.stage === 'dest') return 'dozens';
  if (notif.stage === 'sewing') return 'sewing';
  if (notif.stage === 'printing') return 'printing';
  return 'qc';
}

export const NotificationCenterProvider: React.FC<{ children: React.ReactNode }> = ({
  children
}) => {
  const { currentUser, appNotifications, isLoadingState, canAccessTasksPersonal } = useApp();

  const [preferences, setPreferences] = useState<UserNotificationPreference>({
    ...DEFAULT_NOTIFICATION_PREFERENCES
  });
  const [isLoadingPreferences, setIsLoadingPreferences] = useState<boolean>(false);
  const [isSavingPreferences, setIsSavingPreferences] = useState<boolean>(false);

  const [pushStatus, setPushStatus] = useState<DevicePushStatus>('unsubscribed');
  const [pushSubscribedCount, setPushSubscribedCount] = useState<number>(0);
  const [pushBusy, setPushBusy] = useState<boolean>(false);

  const [toasts, setToasts] = useState<InAppNotificationToast[]>([]);
  const [settingsModalOpen, setSettingsModalOpen] = useState<boolean>(false);

  const preferencesRef = useRef<UserNotificationPreference>(preferences);
  preferencesRef.current = preferences;

  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const seenPersonalReminderKeysRef = useRef<Set<string>>(new Set());
  const reminderCheckInFlightRef = useRef<boolean>(false);
  const lastReminderCheckAtRef = useRef<number>(0);
  const baselineReadyRef = useRef<boolean>(false);
  const baselineTimerRef = useRef<number | null>(null);

  // Unlock Web Audio API on first user pointer/key gesture across the whole app
  useEffect(() => {
    const unlock = () => unlockNotificationAudio();
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const clearToastTimer = useCallback((id: string) => {
    const existing = toastTimersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const dismissToast = useCallback(
    (id: string) => {
      clearToastTimer(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    },
    [clearToastTimer]
  );

  const clearAllToasts = useCallback(() => {
    toastTimersRef.current.forEach((timerId) => window.clearTimeout(timerId));
    toastTimersRef.current.clear();
    setToasts([]);
  }, []);

  const pushInAppToast = useCallback(
    (input: Omit<InAppNotificationToast, 'id' | 'createdAt'> & { id?: string }) => {
      if (!preferencesRef.current.show_in_app_toasts && input.category !== 'buzz') {
        return;
      }
      const id =
        input.id ||
        `toast-${input.category}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const item: InAppNotificationToast = {
        ...input,
        id,
        createdAt: Date.now()
      };

      setToasts((prev) => {
        const deduped = prev.filter((t) => t.id !== id && (!item.tag || t.tag !== item.tag));
        const next = [item, ...deduped];
        const trimmed = next.slice(0, MAX_VISIBLE_TOASTS);
        // Clean timers for any evicted toasts
        for (const evicted of next.slice(MAX_VISIBLE_TOASTS)) {
          clearToastTimer(evicted.id);
        }
        return trimmed;
      });

      clearToastTimer(id);
      if (!item.sticky) {
        const timerId = window.setTimeout(() => {
          dismissToast(id);
        }, AUTO_DISMISS_MS);
        toastTimersRef.current.set(id, timerId);
      }
    },
    [clearToastTimer, dismissToast]
  );

  const refreshPushStatus = useCallback(async () => {
    const dev = await getDevicePushStatus();
    setPushStatus(dev.status);
    if (!currentUser?.id) {
      setPushSubscribedCount(0);
      return;
    }
    try {
      const cfg = await api.getPushConfig();
      setPushSubscribedCount(Number(cfg?.subscribed_count || 0));
    } catch {
      // ignore transient errors
    }
  }, [currentUser?.id]);

  // Load user's saved preferences + device Web Push state on login / user switch
  useEffect(() => {
    if (!currentUser?.id) {
      resetCachedNotificationPreferences();
      setPreferences({ ...DEFAULT_NOTIFICATION_PREFERENCES });
      setPushSubscribedCount(0);
      setSettingsModalOpen(false);
      clearAllToasts();
      seenNotifIdsRef.current.clear();
      seenPersonalReminderKeysRef.current.clear();
      baselineReadyRef.current = false;
      if (baselineTimerRef.current !== null) {
        window.clearTimeout(baselineTimerRef.current);
        baselineTimerRef.current = null;
      }
      return;
    }

    let cancelled = false;
    seenNotifIdsRef.current.clear();
    seenPersonalReminderKeysRef.current.clear();
    baselineReadyRef.current = false;
    setIsLoadingPreferences(true);

    (async () => {
      try {
        const serverPrefs = await api.getPushPreferences();
        if (!cancelled) {
          const normalized = setCachedNotificationPreferences(serverPrefs);
          setPreferences(normalized);
        }
      } catch {
        if (!cancelled) {
          const fallback = setCachedNotificationPreferences(DEFAULT_NOTIFICATION_PREFERENCES);
          setPreferences(fallback);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingPreferences(false);
        }
      }

      try {
        const syncedCount = await syncExistingPushSubscriptionIfGranted();
        const dev = await getDevicePushStatus();
        if (!cancelled) {
          setPushStatus(dev.status);
          if (syncedCount !== null) {
            setPushSubscribedCount(syncedCount);
          } else {
            const cfg = await api.getPushConfig();
            if (!cancelled) {
              setPushSubscribedCount(Number(cfg?.subscribed_count || 0));
            }
          }
        }
      } catch {
        if (!cancelled) {
          const dev = await getDevicePushStatus();
          setPushStatus(dev.status);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentUser?.id, clearAllToasts]);

  // Watch incoming AppNotifications (tasks, escalations, urgent alerts) after initial hydration baseline
  useEffect(() => {
    if (!currentUser?.id) return;

    if (!baselineReadyRef.current) {
      // Seed baseline with current notifications while initial state/poll finishes
      for (const n of appNotifications) {
        if (n?.id) seenNotifIdsRef.current.add(n.id);
      }
      if (!isLoadingState && baselineTimerRef.current === null) {
        baselineTimerRef.current = window.setTimeout(() => {
          baselineReadyRef.current = true;
          baselineTimerRef.current = null;
        }, 2500);
      }
      return;
    }

    const newlyArrived: AppNotification[] = [];
    for (const n of appNotifications) {
      if (!n?.id || seenNotifIdsRef.current.has(n.id)) continue;
      seenNotifIdsRef.current.add(n.id);
      if (n.is_read) continue;
      newlyArrived.push(n);
    }

    if (newlyArrived.length === 0) return;

    // Play task/alert sound once per batch
    playCategoryNotificationSound('task');

    // Display up to 3 visual toast banners for the newest incoming notifications
    for (const notif of newlyArrived.slice(0, MAX_VISIBLE_TOASTS)) {
      const isEscalation =
        String(notif.id || '').startsWith('task-escalation-') ||
        String(notif.title || '').includes('تصعيد') ||
        notif.urgency === 'critical';
      const isPersonalReminder = String(notif.id || '').startsWith('personal-task-');
      const category: InAppToastCategory = isEscalation ? 'escalation' : 'task';
      const targetTab = resolveNotificationTargetTab(notif);

      pushInAppToast({
        id: `notif-${notif.id}`,
        tag: notif.id,
        category,
        title: notif.title || 'إشعار جديد',
        body: notif.message || 'لديك تحديث جديد في النظام',
        sticky: isEscalation || isPersonalReminder,
        targetTab,
        targetSubTab: isPersonalReminder ? 'personal' : undefined
      });

      if (typeof document !== 'undefined' && document.hidden) {
        showDesktopMessageNotification(
          notif.title || 'إشعار جديد — Joneer ERP',
          notif.message || 'لديك تحديث جديد',
          undefined,
          { tag: notif.id, requireInteraction: isEscalation || isPersonalReminder }
        );
      }
    }
  }, [appNotifications, currentUser?.id, isLoadingState, pushInAppToast]);

  const allowTasksPersonal = canAccessTasksPersonal();
  const allowTasksPersonalRef = useRef<boolean>(allowTasksPersonal);
  allowTasksPersonalRef.current = allowTasksPersonal;

  // 60-second lightweight live checker for due Personal Task Reminders (paused when tab is hidden)
  const checkPersonalReminders = useCallback(async () => {
    if (!currentUser?.id || !allowTasksPersonalRef.current) return;
    if (reminderCheckInFlightRef.current) return;
    const now = Date.now();
    if (lastReminderCheckAtRef.current > 0 && now - lastReminderCheckAtRef.current < 15000) {
      return;
    }
    reminderCheckInFlightRef.current = true;
    lastReminderCheckAtRef.current = now;
    try {
      const res = await api.checkPersonalTaskReminders();
      const reminders = Array.isArray(res?.reminders) ? res.reminders : [];
      if (reminders.length === 0) return;

      const fresh: FiredPersonalReminder[] = [];
      for (const rem of reminders) {
        if (!rem || rem.id == null) continue;
        const baseTag = `personal-task-${rem.id}`;
        const dedupKey = rem.reminded_at ? `${baseTag}:${rem.reminded_at}` : baseTag;
        if (seenPersonalReminderKeysRef.current.has(dedupKey)) continue;
        seenPersonalReminderKeysRef.current.add(dedupKey);
        // Prevent duplicate toast/sound if /api/notifications/ poll also returns this reminder
        seenNotifIdsRef.current.add(baseTag);
        fresh.push(rem);
      }

      if (fresh.length === 0) return;

      // Play user's configured task_sound at their saved volume
      playCategoryNotificationSound('task');

      for (const rem of fresh.slice(0, MAX_VISIBLE_TOASTS)) {
        const tag = `personal-task-${rem.id}`;
        const bodyText = (rem.notes || 'حان موعد مهمتك الشخصية').trim();
        pushInAppToast({
          id: `${tag}-${rem.reminded_at || Date.now()}`,
          tag,
          category: 'task',
          title: `تذكير: ${rem.title}`,
          body: bodyText,
          sticky: true,
          targetTab: 'tasks',
          targetSubTab: 'personal'
        });

        if (typeof document !== 'undefined' && document.hidden) {
          showDesktopMessageNotification(
            `تذكير: ${rem.title}`,
            bodyText,
            undefined,
            { tag, requireInteraction: true }
          );
        }
      }

      // Broadcast live update so open TasksHubView immediately reflects the "تم التذكير" badge
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('joneer:personal-reminders-fired', { detail: { reminders: fresh } })
        );
      }
    } catch {
      // Ignore transient network errors during background polling
    } finally {
      reminderCheckInFlightRef.current = false;
    }
  }, [currentUser?.id, pushInAppToast]);

  useEffect(() => {
    if (!currentUser?.id || !allowTasksPersonal) return;

    const initialTimer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      checkPersonalReminders();
    }, 1500);

    // 60s interval, paused when tab is hidden (Web Push handles background/closed alerts)
    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      checkPersonalReminders();
    }, 60000);

    const checkIfStaleOnReturn = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (Date.now() - lastReminderCheckAtRef.current < 15000) return;
      checkPersonalReminders();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        checkIfStaleOnReturn();
      }
    };

    window.addEventListener('focus', checkIfStaleOnReturn);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      window.removeEventListener('focus', checkIfStaleOnReturn);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentUser?.id, allowTasksPersonal, checkPersonalReminders]);

  const updatePreferences = useCallback(
    async (patch: Partial<UserNotificationPreference>): Promise<UserNotificationPreference> => {
      const optimistic = setCachedNotificationPreferences({
        ...preferencesRef.current,
        ...patch
      });
      setPreferences(optimistic);
      if (!currentUser?.id) return optimistic;

      setIsSavingPreferences(true);
      try {
        const saved = await api.updatePushPreferences(patch);
        const normalized = setCachedNotificationPreferences(saved);
        setPreferences(normalized);
        return normalized;
      } catch {
        return optimistic;
      } finally {
        setIsSavingPreferences(false);
      }
    },
    [currentUser?.id]
  );

  const uploadCustomSound = useCallback(
    async (
      slot: CustomSoundSlot,
      file: File,
      durationSec?: number
    ): Promise<UserNotificationPreference> => {
      setIsSavingPreferences(true);
      try {
        const res = await api.uploadCustomNotificationSound(slot, file, durationSec);
        stopPreviewCustomAudio();
        invalidateCustomSoundCache(slot);
        const normalized = setCachedNotificationPreferences(res.preferences);
        setPreferences(normalized);
        return normalized;
      } finally {
        setIsSavingPreferences(false);
      }
    },
    []
  );

  const deleteCustomSound = useCallback(
    async (slot: CustomSoundSlot): Promise<UserNotificationPreference> => {
      setIsSavingPreferences(true);
      try {
        const res = await api.deleteCustomNotificationSound(slot);
        stopPreviewCustomAudio();
        invalidateCustomSoundCache(slot);
        const normalized = setCachedNotificationPreferences(res.preferences);
        setPreferences(normalized);
        return normalized;
      } finally {
        setIsSavingPreferences(false);
      }
    },
    []
  );

  const enableDevicePush = useCallback(async () => {
    setPushBusy(true);
    try {
      const res = await subscribeCurrentDeviceToPush();
      setPushStatus(res.status);
      setPushSubscribedCount(res.subscribedCount);
      return { ok: res.ok, message: res.message };
    } catch (err: any) {
      await refreshPushStatus();
      return {
        ok: false,
        message: err?.message || 'تعذر تفعيل الإشعارات على هذا الجهاز.'
      };
    } finally {
      setPushBusy(false);
    }
  }, [refreshPushStatus]);

  const disableDevicePush = useCallback(async () => {
    setPushBusy(true);
    try {
      const res = await unsubscribeCurrentDeviceFromPush();
      setPushStatus(res.status);
      setPushSubscribedCount(res.subscribedCount);
      return { ok: res.ok, message: res.message };
    } catch (err: any) {
      await refreshPushStatus();
      return {
        ok: false,
        message: err?.message || 'تعذر إيقاف الإشعارات على هذا الجهاز.'
      };
    } finally {
      setPushBusy(false);
    }
  }, [refreshPushStatus]);

  const sendTestPush = useCallback(async () => {
    setPushBusy(true);
    try {
      const res = await sendTestPushNotification();
      if (typeof res.subscribed_count === 'number') {
        setPushSubscribedCount(res.subscribed_count);
      }
      return res;
    } finally {
      setPushBusy(false);
    }
  }, []);

  const openNotificationSettings = useCallback(() => {
    setSettingsModalOpen(true);
    refreshPushStatus();
  }, [refreshPushStatus]);

  const closeNotificationSettings = useCallback(() => {
    setSettingsModalOpen(false);
  }, []);

  const value = useMemo<NotificationCenterContextValue>(
    () => ({
      preferences,
      isLoadingPreferences,
      isSavingPreferences,
      updatePreferences,
      uploadCustomSound,
      deleteCustomSound,
      pushStatus,
      pushSubscribedCount,
      pushBusy,
      refreshPushStatus,
      enableDevicePush,
      disableDevicePush,
      sendTestPush,
      toasts,
      pushInAppToast,
      dismissToast,
      clearAllToasts,
      settingsModalOpen,
      openNotificationSettings,
      closeNotificationSettings
    }),
    [
      preferences,
      isLoadingPreferences,
      isSavingPreferences,
      updatePreferences,
      uploadCustomSound,
      deleteCustomSound,
      pushStatus,
      pushSubscribedCount,
      pushBusy,
      refreshPushStatus,
      enableDevicePush,
      disableDevicePush,
      sendTestPush,
      toasts,
      pushInAppToast,
      dismissToast,
      clearAllToasts,
      settingsModalOpen,
      openNotificationSettings,
      closeNotificationSettings
    ]
  );

  return (
    <NotificationCenterContext.Provider value={value}>
      {children}
    </NotificationCenterContext.Provider>
  );
};

export const useNotificationCenter = (): NotificationCenterContextValue => {
  const ctx = useContext(NotificationCenterContext);
  if (!ctx) {
    throw new Error('useNotificationCenter must be used within a NotificationCenterProvider');
  }
  return ctx;
};
