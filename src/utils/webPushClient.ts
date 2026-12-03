/**
 * عميل إشعارات الدفع الحقيقية (PWA Service Worker + Web Push VAPID)
 * يتعامل مع تسجيل الـ Service Worker والاشتراك وإلغاء الاشتراك ومزامنة الجهاز الحالي بأمان.
 */
import { api } from '../api/client';
import type { WebPushTestResponse } from '../types';

export type DevicePushStatus = 'unsupported' | 'denied' | 'subscribed' | 'unsubscribed';

let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    Boolean(nav.standalone) ||
    Boolean(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
  );
}

export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  if (!swRegistrationPromise) {
    swRegistrationPromise = navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => reg)
      .catch(() => null);
  }
  return swRegistrationPromise;
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!isWebPushSupported()) return null;
  try {
    const existing = await registerServiceWorker();
    if (existing) {
      return (await navigator.serviceWorker.ready) || existing;
    }
    return await navigator.serviceWorker.ready;
  } catch {
    return null;
  }
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  const reg = await getReadyRegistration();
  if (!reg || !reg.pushManager) return null;
  try {
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function getDevicePushStatus(): Promise<{
  status: DevicePushStatus;
  subscription: PushSubscription | null;
}> {
  if (!isWebPushSupported()) {
    return { status: 'unsupported', subscription: null };
  }
  if (Notification.permission === 'denied') {
    return { status: 'denied', subscription: null };
  }
  const sub = await getCurrentPushSubscription();
  if (sub && Notification.permission === 'granted') {
    return { status: 'subscribed', subscription: sub };
  }
  return { status: 'unsubscribed', subscription: null };
}

function extractSubscriptionPayload(sub: PushSubscription) {
  const json = sub.toJSON();
  const endpoint = String(json.endpoint || sub.endpoint || '').trim();
  const p256dh = String(json.keys?.p256dh || '').trim();
  const auth = String(json.keys?.auth || '').trim();
  return {
    endpoint,
    p256dh,
    auth,
    keys: { p256dh, auth },
    user_agent: (typeof navigator !== 'undefined' ? navigator.userAgent : '').slice(0, 255)
  };
}

/**
 * يطلب إذن الإشعارات ويشترك عبر Service Worker + VAPID ثم يحفظ الاشتراك في الباك إند.
 */
export async function subscribeCurrentDeviceToPush(): Promise<{
  ok: boolean;
  status: DevicePushStatus;
  subscribedCount: number;
  message: string;
}> {
  if (!isWebPushSupported()) {
    return {
      ok: false,
      status: 'unsupported',
      subscribedCount: 0,
      message: 'هذا المتصفح لا يدعم إشعارات الدفع (Web Push).'
    };
  }

  let permission: NotificationPermission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      permission = Notification.permission;
    }
  }

  if (permission === 'denied') {
    return {
      ok: false,
      status: 'denied',
      subscribedCount: 0,
      message: 'تم حظر الإشعارات من المتصفح. يرجى السماح بها من إعدادات الموقع في المتصفح.'
    };
  }

  if (permission !== 'granted') {
    return {
      ok: false,
      status: 'unsubscribed',
      subscribedCount: 0,
      message: 'لم يتم منح إذن الإشعارات.'
    };
  }

  const reg = await getReadyRegistration();
  if (!reg || !reg.pushManager) {
    return {
      ok: false,
      status: 'unsupported',
      subscribedCount: 0,
      message: 'تعذر تهيئة Service Worker على هذا المتصفح.'
    };
  }

  const config = await api.getPushConfig();
  if (!config.enabled || !config.vapid_public_key) {
    return {
      ok: false,
      status: 'unsubscribed',
      subscribedCount: config.subscribed_count || 0,
      message: 'إعدادات VAPID غير متاحة حالياً على الخادم.'
    };
  }

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    const applicationServerKey = urlBase64ToUint8Array(config.vapid_public_key);
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: applicationServerKey.buffer as ArrayBuffer
    });
  }

  const payload = extractSubscriptionPayload(sub);
  const saved = await api.subscribeWebPush(payload);
  return {
    ok: true,
    status: 'subscribed',
    subscribedCount: Number(saved.subscribed_count || 1),
    message: 'تم تفعيل الإشعارات على هذا الجهاز بنجاح!'
  };
}

/**
 * يلغي اشتراك الجهاز الحالي من المتصفح والباك إند.
 */
export async function unsubscribeCurrentDeviceFromPush(): Promise<{
  ok: boolean;
  status: DevicePushStatus;
  subscribedCount: number;
  message: string;
}> {
  const sub = await getCurrentPushSubscription();
  let endpoint = '';
  if (sub) {
    endpoint = sub.endpoint;
    try {
      await sub.unsubscribe();
    } catch {
      // continue cleaning up server record
    }
  }

  let subscribedCount = 0;
  try {
    if (endpoint) {
      const res = await api.unsubscribeWebPush({ endpoint });
      subscribedCount = Number(res.subscribed_count || 0);
    } else {
      const cfg = await api.getPushConfig();
      subscribedCount = Number(cfg.subscribed_count || 0);
    }
  } catch {
    // ignore
  }

  return {
    ok: true,
    status: Notification.permission === 'denied' ? 'denied' : 'unsubscribed',
    subscribedCount,
    message: 'تم إيقاف الإشعارات على هذا الجهاز.'
  };
}

/**
 * مزامنة صامتة عند تسجيل الدخول: إذا كان المستخدم قد فعّل الإشعارات مسبقاً على هذا الجهاز،
 * نضمن ربط الاشتراك بالمستخدم الحالي في قاعدة البيانات.
 */
export async function syncExistingPushSubscriptionIfGranted(): Promise<number | null> {
  if (!isWebPushSupported() || Notification.permission !== 'granted') return null;
  try {
    const sub = await getCurrentPushSubscription();
    if (!sub) return null;
    const payload = extractSubscriptionPayload(sub);
    if (!payload.endpoint || !payload.p256dh || !payload.auth) return null;
    const saved = await api.subscribeWebPush(payload);
    return Number(saved.subscribed_count || 1);
  } catch {
    return null;
  }
}

export async function sendTestPushNotification(): Promise<WebPushTestResponse> {
  return api.sendTestWebPush();
}
