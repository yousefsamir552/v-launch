/**
 * محرك الأصوات والنغمات الموحّد (Multi-Harmonic Web Audio Synthesizer — Zero Dependency)
 *
 * مصمم بنغمات عالية الوضوح ومضبوطة بمحدد ديناميكي (DynamicsCompressor) لمنع التشويش
 * مع تحكم دقيق في مستوى الصوت (0–100) وتوافق تام مع قيود التشغيل التلقائي للمتصفحات.
 */
import type {
  NotificationSoundCategory,
  NotificationSoundKey,
  UserNotificationPreference
} from '../types';

export interface NotificationSoundOption {
  key: NotificationSoundKey;
  label: string;
  description: string;
}

export const NOTIFICATION_SOUND_OPTIONS: NotificationSoundOption[] = [
  {
    key: 'crystal_chime',
    label: 'نغمة كريستال واضحة',
    description: 'رنة ثنائية مشرقة ومناسبة للمهام والتنبيهات'
  },
  {
    key: 'double_ping',
    label: 'رنة مزدوجة سريعة',
    description: 'نبضتان سريعتان وواضحتان لرسائل الشات'
  },
  {
    key: 'sharp_bell',
    label: 'جرس تنبيه حاد',
    description: 'جرس معدني عالي الوضوح مناسب لبيئة المصنع'
  },
  {
    key: 'urgent_alert',
    label: 'تنبيه عاجل قوي',
    description: '3 نبضات متصاعدة للفت الانتباه الفوري'
  },
  {
    key: 'classic_ring',
    label: 'رنة استدعاء طويلة (Buzz)',
    description: 'رنة مزدوجة إيقاعية واضحة لنداء الاستدعاء'
  },
  {
    key: 'silent',
    label: 'صامت (بدون صوت)',
    description: 'كتم الصوت لهذا النوع مع بقاء الإشعار المرئي'
  }
];

export const DEFAULT_NOTIFICATION_PREFERENCES: UserNotificationPreference = {
  chat_sound: 'double_ping',
  task_sound: 'crystal_chime',
  buzz_sound: 'classic_ring',
  volume: 85,
  show_in_app_toasts: true,
  push_enabled: true,
  include_automated_in_task_badge: false
};

const VALID_SOUND_KEYS = new Set<NotificationSoundKey>(
  NOTIFICATION_SOUND_OPTIONS.map((o) => o.key)
);

let sharedAudioCtx: AudioContext | null = null;
let cachedPreferences: UserNotificationPreference = { ...DEFAULT_NOTIFICATION_PREFERENCES };
let buzzLoopIntervalId: number | null = null;
let activeBuzzNodes: OscillatorNode[] = [];

export function normalizeSoundKey(
  raw: string | undefined | null,
  fallback: NotificationSoundKey
): NotificationSoundKey {
  const clean = String(raw || '').trim() as NotificationSoundKey;
  return VALID_SOUND_KEYS.has(clean) ? clean : fallback;
}

export function normalizeNotificationPreferences(
  raw?: Partial<UserNotificationPreference> | null
): UserNotificationPreference {
  const volRaw = Number(raw?.volume ?? DEFAULT_NOTIFICATION_PREFERENCES.volume);
  const volume = Number.isFinite(volRaw) ? Math.max(0, Math.min(100, Math.round(volRaw))) : 85;
  return {
    owner_key: raw?.owner_key,
    chat_sound: normalizeSoundKey(raw?.chat_sound, DEFAULT_NOTIFICATION_PREFERENCES.chat_sound),
    task_sound: normalizeSoundKey(raw?.task_sound, DEFAULT_NOTIFICATION_PREFERENCES.task_sound),
    buzz_sound: normalizeSoundKey(raw?.buzz_sound, DEFAULT_NOTIFICATION_PREFERENCES.buzz_sound),
    volume,
    show_in_app_toasts:
      raw?.show_in_app_toasts !== undefined
        ? Boolean(raw.show_in_app_toasts)
        : DEFAULT_NOTIFICATION_PREFERENCES.show_in_app_toasts,
    push_enabled:
      raw?.push_enabled !== undefined
        ? Boolean(raw.push_enabled)
        : DEFAULT_NOTIFICATION_PREFERENCES.push_enabled,
    include_automated_in_task_badge:
      raw?.include_automated_in_task_badge !== undefined
        ? Boolean(raw.include_automated_in_task_badge)
        : DEFAULT_NOTIFICATION_PREFERENCES.include_automated_in_task_badge,
    updated_at: raw?.updated_at ?? null
  };
}

export function setCachedNotificationPreferences(
  prefs: Partial<UserNotificationPreference> | null
): UserNotificationPreference {
  cachedPreferences = normalizeNotificationPreferences({
    ...cachedPreferences,
    ...(prefs || {})
  });
  return cachedPreferences;
}

export function resetCachedNotificationPreferences(): void {
  cachedPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES };
}

export function getCachedNotificationPreferences(): UserNotificationPreference {
  return cachedPreferences;
}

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
export function unlockNotificationAudio(): void {
  getAudioContext();
}

function createMasterBus(ctx: AudioContext, volumePercent: number): GainNode {
  const clamped = Math.max(0, Math.min(100, Number(volumePercent) || 0));
  // منحنى إدراكي واضح يجعل النغمات مسموعة بقوة ووضوح دون تشويش عند 100%
  const normalized = clamped / 100;
  const gainLevel = normalized === 0 ? 0.0001 : Math.pow(normalized, 0.85) * 0.92;

  const master = ctx.createGain();
  master.gain.setValueAtTime(gainLevel, ctx.currentTime);

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-10, ctx.currentTime);
  compressor.knee.setValueAtTime(12, ctx.currentTime);
  compressor.ratio.setValueAtTime(6, ctx.currentTime);
  compressor.attack.setValueAtTime(0.003, ctx.currentTime);
  compressor.release.setValueAtTime(0.12, ctx.currentTime);

  master.connect(compressor);
  compressor.connect(ctx.destination);
  return master;
}

function scheduleTone(
  ctx: AudioContext,
  destination: AudioNode,
  opts: {
    freq: number;
    endFreq?: number;
    type: OscillatorType;
    startOffset: number;
    duration: number;
    peakGain: number;
    attack?: number;
    trackBuzz?: boolean;
  }
): void {
  const now = ctx.currentTime;
  const start = now + opts.startOffset;
  const attack = opts.attack ?? 0.012;
  const end = start + opts.duration;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.freq, start);
  if (opts.endFreq && opts.endFreq !== opts.freq) {
    osc.frequency.exponentialRampToValueAtTime(opts.endFreq, end);
  }

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, opts.peakGain), start + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  osc.connect(gain);
  gain.connect(destination);
  osc.start(start);
  osc.stop(end + 0.025);

  if (opts.trackBuzz) {
    activeBuzzNodes.push(osc);
    osc.onended = () => {
      activeBuzzNodes = activeBuzzNodes.filter((n) => n !== osc);
    };
  }
}

function synthesizeSound(
  ctx: AudioContext,
  soundKey: NotificationSoundKey,
  volumePercent: number,
  trackBuzz = false
): void {
  if (soundKey === 'silent' || volumePercent <= 0) return;

  const bus = createMasterBus(ctx, volumePercent);

  switch (soundKey) {
    case 'crystal_chime': {
      // نغمة كريستال مشرقة ثنائية مع توافقيات أوكتاف واضحة (E6 -> B6)
      const notes = [
        { freq: 1046.5, offset: 0.0, dur: 0.36, gain: 0.52 }, // C6
        { freq: 2093.0, offset: 0.0, dur: 0.24, gain: 0.22 }, // C7 harmonic
        { freq: 1318.5, offset: 0.11, dur: 0.42, gain: 0.56 }, // E6
        { freq: 2637.0, offset: 0.11, dur: 0.28, gain: 0.24 }, // E7 harmonic
        { freq: 1567.98, offset: 0.22, dur: 0.52, gain: 0.58 } // G6
      ];
      for (const n of notes) {
        scheduleTone(ctx, bus, {
          freq: n.freq,
          type: 'triangle',
          startOffset: n.offset,
          duration: n.dur,
          peakGain: n.gain,
          attack: 0.008,
          trackBuzz
        });
      }
      break;
    }

    case 'double_ping': {
      // رنة شات مزدوجة سريعة ونقية (WhatsApp / Slack pop style)
      scheduleTone(ctx, bus, {
        freq: 783.99, // G5
        endFreq: 830.6,
        type: 'triangle',
        startOffset: 0.0,
        duration: 0.13,
        peakGain: 0.62,
        attack: 0.006,
        trackBuzz
      });
      scheduleTone(ctx, bus, {
        freq: 1567.98, // G6 overtone
        type: 'sine',
        startOffset: 0.0,
        duration: 0.11,
        peakGain: 0.28,
        attack: 0.005,
        trackBuzz
      });
      scheduleTone(ctx, bus, {
        freq: 1046.5, // C6
        endFreq: 1108.7,
        type: 'triangle',
        startOffset: 0.125,
        duration: 0.22,
        peakGain: 0.68,
        attack: 0.006,
        trackBuzz
      });
      scheduleTone(ctx, bus, {
        freq: 2093.0, // C7 overtone
        type: 'sine',
        startOffset: 0.125,
        duration: 0.18,
        peakGain: 0.28,
        attack: 0.005,
        trackBuzz
      });
      break;
    }

    case 'sharp_bell': {
      // جرس مصنع معدني حاد عالي الوضوح مع توافقيات جرسية
      const partials = [
        { freq: 880, dur: 0.65, gain: 0.55, type: 'triangle' as OscillatorType },
        { freq: 1760, dur: 0.48, gain: 0.34, type: 'sine' as OscillatorType },
        { freq: 2489, dur: 0.36, gain: 0.25, type: 'sine' as OscillatorType },
        { freq: 3520, dur: 0.24, gain: 0.16, type: 'sine' as OscillatorType }
      ];
      for (const strikeOffset of [0, 0.26]) {
        for (const p of partials) {
          scheduleTone(ctx, bus, {
            freq: p.freq,
            type: p.type,
            startOffset: strikeOffset,
            duration: p.dur,
            peakGain: p.gain,
            attack: 0.004,
            trackBuzz
          });
        }
      }
      break;
    }

    case 'urgent_alert': {
      // تنبيه عاجل قوي: 3 نبضات ثنائية النغمة متصاعدة
      const pulses = [
        { offset: 0.0, f1: 880, f2: 1108.73 },
        { offset: 0.19, f1: 987.77, f2: 1244.51 },
        { offset: 0.38, f1: 1174.66, f2: 1479.98 }
      ];
      for (const pulse of pulses) {
        scheduleTone(ctx, bus, {
          freq: pulse.f1,
          type: 'sawtooth',
          startOffset: pulse.offset,
          duration: 0.15,
          peakGain: 0.34,
          attack: 0.006,
          trackBuzz
        });
        scheduleTone(ctx, bus, {
          freq: pulse.f2,
          type: 'triangle',
          startOffset: pulse.offset,
          duration: 0.16,
          peakGain: 0.55,
          attack: 0.006,
          trackBuzz
        });
      }
      break;
    }

    case 'classic_ring': {
      // رنة استدعاء هاتف كلاسيكية قوية ومميزة (نبضتان مزدوجتان واضحتان)
      const bursts = [
        { offset: 0.0, dur: 0.42 },
        { offset: 0.54, dur: 0.42 }
      ];
      for (const b of bursts) {
        scheduleTone(ctx, bus, {
          freq: 440,
          type: 'triangle',
          startOffset: b.offset,
          duration: b.dur,
          peakGain: 0.54,
          attack: 0.015,
          trackBuzz
        });
        scheduleTone(ctx, bus, {
          freq: 554.37,
          type: 'triangle',
          startOffset: b.offset,
          duration: b.dur,
          peakGain: 0.46,
          attack: 0.015,
          trackBuzz
        });
        scheduleTone(ctx, bus, {
          freq: 880,
          type: 'sine',
          startOffset: b.offset,
          duration: b.dur,
          peakGain: 0.24,
          attack: 0.015,
          trackBuzz
        });
      }
      break;
    }
  }
}

/** تشغيل نغمة محددة فوراً (مثلاً عند الضغط على زر "▶ تجربة"). */
export function playNotificationSound(
  soundKey: NotificationSoundKey,
  volumeOverride?: number
): void {
  if (soundKey === 'silent') return;
  const ctx = getAudioContext();
  if (!ctx) return;
  const vol = volumeOverride !== undefined ? volumeOverride : cachedPreferences.volume;
  if (vol <= 0) return;

  const run = () => {
    try {
      synthesizeSound(ctx, soundKey, vol, false);
    } catch {
      // Ignore Web Audio errors when autoplay is restricted before user gesture
    }
  };

  if (ctx.state === 'suspended') {
    ctx.resume().then(run).catch(() => {});
  } else {
    run();
  }
}

/** تشغيل النغمة المحفوظة للمستخدم حسب الفئة (chat | task | buzz). */
export function playCategoryNotificationSound(category: NotificationSoundCategory): void {
  const prefs = cachedPreferences;
  const key =
    category === 'chat'
      ? prefs.chat_sound
      : category === 'buzz'
        ? prefs.buzz_sound
        : prefs.task_sound;
  playNotificationSound(key, prefs.volume);
}

/** تشغيل رنة الاستدعاء (Buzz) بشكل متكرر حتى يتم إيقافها صراحةً. */
export function startBuzzRingtone(): void {
  if (typeof window === 'undefined') return;
  if (buzzLoopIntervalId !== null) return;
  const prefs = cachedPreferences;
  if (prefs.buzz_sound === 'silent' || prefs.volume <= 0) return;

  const playBurst = () => {
    const currentPrefs = cachedPreferences;
    if (currentPrefs.buzz_sound === 'silent' || currentPrefs.volume <= 0) return;
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      synthesizeSound(ctx, currentPrefs.buzz_sound, currentPrefs.volume, true);
    } catch {
      // ignore
    }
  };

  playBurst();
  buzzLoopIntervalId = window.setInterval(playBurst, 2000);
}

/** إيقاف رنة الاستدعاء المتكررة فوراً. */
export function stopBuzzRingtone(): void {
  if (buzzLoopIntervalId !== null && typeof window !== 'undefined') {
    window.clearInterval(buzzLoopIntervalId);
    buzzLoopIntervalId = null;
  }
  for (const osc of activeBuzzNodes) {
    try {
      osc.stop();
    } catch {
      // already stopped
    }
  }
  activeBuzzNodes = [];
}
