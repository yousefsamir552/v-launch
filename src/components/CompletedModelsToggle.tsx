import React, { useEffect } from 'react';
import { CheckCircle2, History, Loader2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { toLatinDigits } from '../utils/latinDigits';

export type CompletedToggleTone = 'slate' | 'rose' | 'teal' | 'purple' | 'emerald' | 'orange';

interface CompletedModelsToggleProps {
  /** حالة التبديل الحالية (false = الموديلات الحالية فقط | true = الموديلات السابقة فقط). */
  enabled: boolean;
  /** عدد الموديلات/القطع السابقة/المنتهية في القسم (يظهر كشارة). */
  count?: number;
  onChange: (enabled: boolean) => void;
  className?: string;
  /** لون القسم لتوحيد شكل المفتاح مع هوية كل قسم. */
  tone?: CompletedToggleTone;
}

const TONE_ACTIVE: Record<CompletedToggleTone, string> = {
  slate: 'bg-indigo-600 border-indigo-600',
  rose: 'bg-rose-600 border-rose-600',
  teal: 'bg-teal-700 border-teal-700',
  purple: 'bg-purple-700 border-purple-700',
  emerald: 'bg-emerald-700 border-emerald-700',
  orange: 'bg-orange-600 border-orange-600'
};

/**
 * مفتاح عرض حصري موحّد للتبديل بين "الموديلات الحالية" و"الموديلات السابقة / المنتهية"
 * في أعلى كل شاشة إنتاج.
 * - لا يظهر إلا لمن يملك صلاحية `previous_models_view` (أو admin/sudo).
 * - عند التفعيل تُخفى الموديلات الحالية وتُعرض الموديلات السابقة فقط.
 */
export const CompletedModelsToggle: React.FC<CompletedModelsToggleProps> = ({
  enabled,
  count,
  onChange,
  className = '',
  tone = 'slate'
}) => {
  const {
    canViewPreviousModels,
    archivedModelsCount,
    isArchivedLoaded,
    isLoadingArchived,
    ensureArchivedModelsLoaded
  } = useApp();

  useEffect(() => {
    if (enabled && archivedModelsCount > 0 && !isArchivedLoaded) {
      void ensureArchivedModelsLoaded();
    }
  }, [enabled, archivedModelsCount, isArchivedLoaded, ensureArchivedModelsLoaded]);

  if (!canViewPreviousModels()) {
    return null;
  }

  const handleToggle = () => {
    const nextEnabled = !enabled;
    if (nextEnabled && archivedModelsCount > 0 && !isArchivedLoaded) {
      void ensureArchivedModelsLoaded();
    }
    onChange(nextEnabled);
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      onClick={handleToggle}
      title={
        enabled
          ? 'العودة لعرض الموديلات الحالية النشطة فقط'
          : 'عرض الموديلات السابقة / المنتهية فقط (إخفاء الحالية)'
      }
      className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-full border text-[11px] font-black transition shadow-xs cursor-pointer ${
        enabled
          ? `${TONE_ACTIVE[tone]} text-white`
          : 'bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#323438]'
      } ${className}`}
    >
      {isLoadingArchived ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : (
        <History className="w-4 h-4" />
      )}
      <span>الموديلات السابقة</span>
      {typeof count === 'number' && (
        <span
          className={`min-w-[20px] h-5 px-1.5 rounded-full text-[10px] flex items-center justify-center font-black tabular-nums ${
            enabled ? 'bg-white/25 text-white' : 'bg-slate-100 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
          }`}
        >
          {toLatinDigits(count)}
          {archivedModelsCount > 0 && !isArchivedLoaded && !isLoadingArchived
            ? ` (+${toLatinDigits(archivedModelsCount)})`
            : ''}
        </span>
      )}
      {isLoadingArchived && (
        <span className="text-[10px] font-bold opacity-90">جارٍ تحميل الأرشيف...</span>
      )}
      {/* dir="ltr" يثبّت اتجاه مسار السويتش ليبقى طرفا التفعيل/الإيقاف داخل المسار مهما كان اتجاه الصفحة */}
      <span
        dir="ltr"
        className={`relative inline-flex h-4 w-7 items-center rounded-full transition ${
          enabled ? 'bg-white/40' : 'bg-slate-300 dark:bg-[#3c4043]'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition ${
            enabled ? 'translate-x-3.5' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
};

interface EndedModelBadgeProps {
  /** المرحلة الحالية للموديل بعد تجاوز مرحلة القسم. */
  currentStage?: string;
  className?: string;
}

/** شارة موحّدة توضح أن الكارت لموديل منتهٍ من هذا القسم وأن أزرار التحويل معطلة. */
export const EndedModelBadge: React.FC<EndedModelBadgeProps> = ({
  currentStage,
  className = ''
}) => (
  <span
    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-200 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] text-[10px] font-black ${className}`}
  >
    <CheckCircle2 className="w-3.5 h-3.5" />
    <span>منتهي في هذا القسم</span>
    {currentStage && <span className="text-slate-500 dark:text-[#9aa0a6] font-bold">— حالياً في {currentStage}</span>}
  </span>
);

export default CompletedModelsToggle;
