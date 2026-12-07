import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  MessageSquare,
  Play,
  Send,
  Smartphone,
  Volume2,
  VolumeX,
  CheckSquare,
  AlertTriangle
} from 'lucide-react';
import { useNotificationCenter } from '../context/NotificationCenterContext';
import { useApp } from '../context/AppContext';
import {
  NOTIFICATION_SOUND_OPTIONS,
  playNotificationSound
} from '../utils/notificationSounds';
import type { NotificationSoundKey } from '../types';
import { toLatinDigits } from '../utils/latinDigits';

interface NotificationSoundSettingsPanelProps {
  compact?: boolean;
}

export const NotificationSoundSettingsPanel: React.FC<NotificationSoundSettingsPanelProps> = ({
  compact = false
}) => {
  const { addFlashMessage } = useApp();
  const {
    preferences,
    isLoadingPreferences,
    isSavingPreferences,
    updatePreferences,
    pushStatus,
    pushSubscribedCount,
    pushBusy,
    enableDevicePush,
    disableDevicePush,
    sendTestPush,
    pushInAppToast
  } = useNotificationCenter();

  const [volumeDraft, setVolumeDraft] = useState<number>(preferences.volume);
  const [testFeedback, setTestFeedback] = useState<{
    type: 'success' | 'warning' | 'danger';
    text: string;
  } | null>(null);
  const volumeSaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setVolumeDraft(preferences.volume);
  }, [preferences.volume]);

  useEffect(() => {
    return () => {
      if (volumeSaveTimerRef.current !== null) {
        window.clearTimeout(volumeSaveTimerRef.current);
      }
    };
  }, []);

  const handleVolumeChange = (nextVol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
    setVolumeDraft(clamped);
    if (volumeSaveTimerRef.current !== null) {
      window.clearTimeout(volumeSaveTimerRef.current);
    }
    volumeSaveTimerRef.current = window.setTimeout(() => {
      updatePreferences({ volume: clamped });
      volumeSaveTimerRef.current = null;
    }, 220);
  };

  const handleToggleDevicePush = async () => {
    setTestFeedback(null);
    if (pushStatus === 'subscribed') {
      const res = await disableDevicePush();
      addFlashMessage(res.message, res.ok ? 'info' : 'warning');
    } else {
      const res = await enableDevicePush();
      addFlashMessage(res.message, res.ok ? 'success' : 'warning');
      if (!res.ok) {
        setTestFeedback({ type: 'warning', text: res.message });
      }
    }
  };

  const handleSendTestPush = async () => {
    setTestFeedback(null);
    try {
      const res = await sendTestPush();
      if (res.sent > 0) {
        const msg = `تم إرسال إشعار تجريبي بنجاح إلى ${toLatinDigits(res.sent)} جهاز.`;
        setTestFeedback({ type: 'success', text: msg });
        addFlashMessage(msg, 'success');
      } else if (res.subscribed_count === 0) {
        const msg = res.detail || 'فعّل الإشعارات على هذا الجهاز أولاً ثم جرّب الإرسال.';
        setTestFeedback({ type: 'warning', text: msg });
      } else {
        const msg = `تعذر تسليم الإشعار التجريبي (${toLatinDigits(res.failed)} فشل). تأكد من اتصال الإنترنت وتثبيت pywebpush على الخادم.`;
        setTestFeedback({ type: 'danger', text: msg });
      }
    } catch (err: any) {
      setTestFeedback({
        type: 'danger',
        text: err?.message || 'حدث خطأ أثناء إرسال الإشعار التجريبي.'
      });
    }
  };

  const handleTestSound = (soundKey: NotificationSoundKey) => {
    if (soundKey === 'silent') {
      addFlashMessage('النغمة المختارة صامتة (بدون صوت)', 'info');
      return;
    }
    playNotificationSound(soundKey, volumeDraft);
  };

  const statusPill = (() => {
    if (pushStatus === 'subscribed') {
      return {
        text:
          pushSubscribedCount > 1
            ? `مفعّلة على هذا الجهاز (${toLatinDigits(pushSubscribedCount)} أجهزة)`
            : 'مفعّلة على هذا الجهاز',
        classes:
          'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/70'
      };
    }
    if (pushStatus === 'denied') {
      return {
        text: 'محظورة من المتصفح',
        classes:
          'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/70'
      };
    }
    if (pushStatus === 'unsupported') {
      return {
        text: 'غير مدعومة على هذا المتصفح',
        classes:
          'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
      };
    }
    return {
      text: 'غير مفعّلة',
      classes:
        'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
    };
  })();

  const soundRows: {
    field: 'chat_sound' | 'task_sound' | 'buzz_sound';
    label: string;
    subtitle: string;
    icon: React.ReactNode;
  }[] = [
    {
      field: 'chat_sound',
      label: 'نغمة رسائل الشات',
      subtitle: 'تعمل عند وصول رسالة أو منشن جديد في الشات الداخلي',
      icon: <MessageSquare className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
    },
    {
      field: 'task_sound',
      label: 'نغمة المهام والتنبيهات',
      subtitle: 'تعمل عند توكيل مهمة جديدة أو اعتمادها أو التصعيد التلقائي',
      icon: <CheckSquare className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
    },
    {
      field: 'buzz_sound',
      label: 'نغمة رنة الاستدعاء (Buzz)',
      subtitle: 'تعمل عند استلام رنة استدعاء فورية من زميل في المصنع',
      icon: <BellRing className="w-4 h-4 text-amber-600 dark:text-amber-400" />
    }
  ];

  return (
    <div className={compact ? 'space-y-4' : 'space-y-5'} dir="rtl">
      {/* Section 1: Real Device Web Push Notifications */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-center shrink-0">
              <Bell className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
                إشعارات الجهاز (حتى لو الموقع مقفول)
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                استقبل إشعارات الشات، رنات الاستدعاء، والمهام الموكلة مباشرة على الموبايل أو الكمبيوتر حتى عند إغلاق التبويب.
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black border shrink-0 ${statusPill.classes}`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                pushStatus === 'subscribed'
                  ? 'bg-emerald-500'
                  : pushStatus === 'denied'
                    ? 'bg-rose-500'
                    : 'bg-amber-500'
              }`}
            />
            <span>{statusPill.text}</span>
          </span>
        </div>

        {/* Action buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={pushBusy || pushStatus === 'unsupported'}
            onClick={handleToggleDevicePush}
            className={`inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
              pushStatus === 'subscribed'
                ? 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700'
                : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm'
            }`}
          >
            {pushStatus === 'subscribed' ? (
              <>
                <BellOff className="w-4 h-4" />
                <span>{pushBusy ? 'جارٍ التنفيذ...' : 'إيقاف على هذا الجهاز'}</span>
              </>
            ) : (
              <>
                <BellRing className="w-4 h-4" />
                <span>{pushBusy ? 'جارٍ التفعيل...' : 'تفعيل الإشعارات على هذا الجهاز'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={pushBusy || pushSubscribedCount === 0}
            onClick={handleSendTestPush}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Send className="w-3.5 h-3.5" />
            <span>إرسال إشعار تجريبي</span>
          </button>

          <button
            type="button"
            onClick={() => {
              playNotificationSound(preferences.task_sound, volumeDraft);
              pushInAppToast({
                category: 'task',
                title: '🔔 معاينة بانر الإشعار داخل الموقع',
                body: 'هكذا تظهر التنبيهات الفورية أثناء عملك داخل النظام.',
                targetTab: 'tasks'
              });
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" />
            <span>معاينة بانر داخلي</span>
          </button>
        </div>

        {/* Account-wide Push delivery toggle */}
        <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 cursor-pointer">
          <div className="min-w-0">
            <p className="text-xs font-black text-slate-900 dark:text-slate-100">
              استقبال إشعارات الدفع لهذا الحساب
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              عند إيقاف هذا الخيار يتم إيقاف إرسال إشعارات الدفع مؤقتاً على جميع أجهزتك دون حذف اشتراك الجهاز.
            </p>
          </div>
          <input
            type="checkbox"
            checked={preferences.push_enabled}
            onChange={(e) => updatePreferences({ push_enabled: e.target.checked })}
            className="w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0"
          />
        </label>

        {pushStatus === 'denied' && (
          <div className="flex items-start gap-2.5 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <p className="leading-relaxed font-semibold">
              الإشعارات محظورة حالياً في إعدادات المتصفح لهذا الموقع. اضغط على أيقونة القفل بجانب عنوان الموقع واختر السماح (Allow) للإشعارات ثم أعد المحاولة.
            </p>
          </div>
        )}

        {testFeedback && (
          <div
            className={`flex items-center gap-2 p-3 rounded-xl text-xs font-bold border ${
              testFeedback.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200'
                : testFeedback.type === 'warning'
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200'
                  : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{testFeedback.text}</span>
          </div>
        )}

        {/* Compact iOS Safari PWA Tip Box */}
        <div className="flex items-start gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
          <Smartphone className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
          <p className="leading-relaxed font-semibold">
            على iPhone: افتح الموقع من Safari واضغط Share ← Add to Home Screen ثم افتحه من الشاشة الرئيسية لتفعيل الإشعارات.
          </p>
        </div>
      </div>

      {/* Section 2: Custom Loud & Clear Sound Center */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
              {volumeDraft === 0 ? (
                <VolumeX className="w-4 h-4 text-rose-500" />
              ) : (
                <Volume2 className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
              )}
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
                إعدادات الأصوات والنغمات
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                تُحفظ تفضيلاتك تلقائياً وتُزامَن مع حسابك على جميع أجهزتك.
              </p>
            </div>
          </div>

          <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
            {isLoadingPreferences
              ? 'جارٍ التحميل...'
              : isSavingPreferences
                ? 'جارٍ الحفظ...'
                : 'محفوظة تلقائياً ✓'}
          </span>
        </div>

        {/* Master Volume Slider (0% - 100%) */}
        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="joneer-master-volume"
              className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-2"
            >
              <span>مستوى الصوت العام</span>
            </label>
            <span className="px-2.5 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-black text-indigo-600 dark:text-indigo-400">
              {toLatinDigits(volumeDraft)}%
            </span>
          </div>

          <input
            id="joneer-master-volume"
            type="range"
            min={0}
            max={100}
            step={5}
            value={volumeDraft}
            onChange={(e) => handleVolumeChange(Number(e.target.value))}
            dir="ltr"
            className="w-full h-2 rounded-lg appearance-none cursor-pointer accent-indigo-600 bg-slate-200 dark:bg-slate-700"
          />

          <div className="flex items-center justify-between text-[10px] font-mono font-bold text-slate-400" dir="ltr">
            <span>0%</span>
            <span>50%</span>
            <span>100%</span>
          </div>
        </div>

        {/* 3 Tone Selector Rows + Instant Test Button */}
        <div className="space-y-2.5">
          {soundRows.map((row) => {
            const currentTone = preferences[row.field];
            return (
              <div
                key={row.field}
                className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shrink-0 mt-0.5">
                    {row.icon}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-black text-slate-900 dark:text-slate-100">
                      {row.label}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {row.subtitle}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                  <select
                    value={currentTone}
                    onChange={(e) => {
                      const nextKey = e.target.value as NotificationSoundKey;
                      updatePreferences({ [row.field]: nextKey });
                      if (nextKey !== 'silent') {
                        playNotificationSound(nextKey, volumeDraft);
                      }
                    }}
                    className="flex-1 sm:w-52 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
                  >
                    {NOTIFICATION_SOUND_OPTIONS.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    onClick={() => handleTestSound(currentTone)}
                    className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer shrink-0"
                    title="تجربة النغمة المختارة"
                  >
                    <span>▶ تجربة</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* In-App Visual Toast Banner Toggle */}
        <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 cursor-pointer">
          <div className="min-w-0">
            <p className="text-xs font-black text-slate-900 dark:text-slate-100">
              إظهار بانر الإشعارات داخل الموقع
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              عرض شريط تنبيه مرئي أنيق أعلى الشاشة عند وصول رسالة شات أو مهمة جديدة أثناء تصفحك للنظام.
            </p>
          </div>
          <input
            type="checkbox"
            checked={preferences.show_in_app_toasts}
            onChange={(e) => updatePreferences({ show_in_app_toasts: e.target.checked })}
            className="w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0"
          />
        </label>

        {/* Smart Sidebar Task Badge Preference Toggle */}
        <label className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 cursor-pointer">
          <div className="min-w-0">
            <p className="text-xs font-black text-slate-900 dark:text-slate-100">
              تضمين المهام التلقائية في عدّاد الشريط الجانبي
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              الافتراضي: إظهار المهام البشرية الفعلية فقط (الموكلة + بانتظار الموافقة + الشخصية) في عدّاد الشريط الجانبي دون تضخيمه بالتنبيهات التلقائية.
            </p>
          </div>
          <input
            type="checkbox"
            checked={Boolean(preferences.include_automated_in_task_badge)}
            onChange={(e) =>
              updatePreferences({ include_automated_in_task_badge: e.target.checked })
            }
            className="w-4 h-4 accent-indigo-600 rounded cursor-pointer shrink-0"
          />
        </label>
      </div>
    </div>
  );
};
