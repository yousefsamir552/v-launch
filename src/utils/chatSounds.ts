/**
 * أدوات الصوت والتنبيهات للشات الداخلي عبر Web Audio API (بدون ملفات mp3 خارجية)
 * بالإضافة إلى دعم إشعارات المتصفح (Browser Desktop Notifications).
 */

let sharedAudioCtx: AudioContext | null = null;
let ringIntervalId: number | null = null;
let activeRingOscillators: OscillatorNode[] = [];

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/** فتح/تنشيط AudioContext عند أول تفاعل للمستخدم لتفادي حظر المتصفح للصوت التلقائي. */
export function unlockChatAudio(): void {
  getAudioContext();
}

/** تشغيل نغمة تنبيه واضحة ومميزة عند وصول رسالة جديدة (نغمتين صافيتين). */
export function playMessageNotificationSound(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const notes = [
      { freq: 659.25, start: 0, dur: 0.14, gain: 0.16 }, // E5
      { freq: 987.77, start: 0.12, dur: 0.22, gain: 0.18 } // B5
    ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(note.freq, now + note.start);

      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(note.gain, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
  } catch {
    // Ignore audio errors when browser policy blocks autoplay before interaction
  }
}

function playSingleRingBurst(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    // نمط رنة هاتف كلاسيكية واضحة (نبضتان متتاليتان بتردد مزدوج 440Hz + 523Hz)
    const bursts = [
      { offset: 0, dur: 0.42 },
      { offset: 0.56, dur: 0.42 }
    ];
    for (const b of bursts) {
      for (const freq of [440, 523.25]) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + b.offset);

        gain.gain.setValueAtTime(0.0001, now + b.offset);
        gain.gain.exponentialRampToValueAtTime(0.14, now + b.offset + 0.03);
        gain.gain.setValueAtTime(0.14, now + b.offset + b.dur - 0.05);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + b.offset + b.dur);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + b.offset);
        osc.stop(now + b.offset + b.dur + 0.02);
        activeRingOscillators.push(osc);
        osc.onended = () => {
          activeRingOscillators = activeRingOscillators.filter((o) => o !== osc);
        };
      }
    }
  } catch {
    // ignore
  }
}

/** تشغيل رنة هاتف متكررة وواضحة حتى يتم إيقافها صراحةً. */
export function startIncomingRingtone(): void {
  if (typeof window === 'undefined') return;
  if (ringIntervalId !== null) return;
  playSingleRingBurst();
  ringIntervalId = window.setInterval(() => {
    playSingleRingBurst();
  }, 2100);
}

/** إيقاف رنة الهاتف فوراً. */
export function stopIncomingRingtone(): void {
  if (ringIntervalId !== null && typeof window !== 'undefined') {
    window.clearInterval(ringIntervalId);
    ringIntervalId = null;
  }
  for (const osc of activeRingOscillators) {
    try {
      osc.stop();
    } catch {
      // already stopped
    }
  }
  activeRingOscillators = [];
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

/** عرض إشعار سطح المكتب (Browser Desktop Notification) عندما يكون التاب في الخلفية. */
export function showDesktopMessageNotification(
  title: string,
  body: string,
  onClick?: () => void
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const notif = new Notification(title, {
      body,
      icon: '/icons/icon-192.png',
      dir: 'rtl',
      lang: 'ar',
      tag: 'factory-chat-msg'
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
    // ignore environments where Notification constructor is restricted
  }
}
