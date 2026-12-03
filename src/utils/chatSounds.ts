/**
 * أدوات الصوت وإشعارات المتصفح للشات الداخلي — موحّدة فوق محرك notificationSounds.ts
 * مع دعم إزالة التكرار عبر tag (لتفادي تكرار الإشعار مع Web Push).
 */
import {
  playCategoryNotificationSound,
  startBuzzRingtone,
  stopBuzzRingtone,
  unlockNotificationAudio
} from './notificationSounds';

/** فتح/تنشيط AudioContext عند أول تفاعل للمستخدم لتفادي حظر المتصفح للصوت التلقائي. */
export function unlockChatAudio(): void {
  unlockNotificationAudio();
}

/** تشغيل نغمة الشات المختارة من إعدادات المستخدم. */
export function playMessageNotificationSound(): void {
  playCategoryNotificationSound('chat');
}

/** تشغيل رنة الاستدعاء (Buzz) المتكررة حسب نغمة المستخدم ومستوى صوته. */
export function startIncomingRingtone(): void {
  startBuzzRingtone();
}

/** إيقاف رنة الاستدعاء فوراً. */
export function stopIncomingRingtone(): void {
  stopBuzzRingtone();
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * عرض إشعار متصفح أصلي عندما يكون التاب في الخلفية (document.hidden === true)
 * مع تمرير tag مطابق لـ Web Push حتى يقوم المتصفح/النظام بإزالة أي تكرار تلقائياً.
 */
export function showDesktopMessageNotification(
  title: string,
  body: string,
  onClick?: () => void,
  options?: { tag?: string; requireInteraction?: boolean }
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const notif = new Notification(title, {
      body,
      icon: '/icons/icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      tag: options?.tag || 'factory-chat-msg',
      requireInteraction: Boolean(options?.requireInteraction)
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore
      }
      notif.close();
      onClick?.();
    };
  } catch {
    // ignore environments where Notification constructor is restricted (e.g. mobile browsers requiring SW)
  }
}
