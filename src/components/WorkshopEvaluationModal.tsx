import React, { useEffect, useState } from 'react';
import { Star, X, CheckCircle2, Sparkles } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  WorkshopEvaluation,
  WorkshopEvaluationStage,
  WORKSHOP_EVALUATION_STAGE_LABELS,
  WORKSHOP_EVALUATION_CRITERIA
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';

/**
 * يقترح تقييم «الالتزام بموعد التسليم» تلقائياً (1–5 نجوم) بمقارنة تاريخ الاستلام الفعلي بالمتوقع.
 */
export const suggestTimelinessRating = (
  expectedDate?: string | null,
  actualDate?: string | null
): { score: number; hint: string } => {
  if (!expectedDate) {
    return { score: 5, hint: 'لا يوجد موعد متوقع مسجّل — التقييم الافتراضي 5/5' };
  }
  const exp = new Date(String(expectedDate).slice(0, 10));
  const act = actualDate ? new Date(String(actualDate).slice(0, 10)) : new Date();
  if (Number.isNaN(exp.getTime()) || Number.isNaN(act.getTime())) {
    return { score: 5, hint: 'التقييم الافتراضي 5/5' };
  }
  exp.setHours(0, 0, 0, 0);
  act.setHours(0, 0, 0, 0);
  const lateDays = Math.round((act.getTime() - exp.getTime()) / (1000 * 60 * 60 * 24));
  if (lateDays <= 0) {
    return { score: 5, hint: 'تم التسليم في الموعد المحدد — مقترح 5/5' };
  }
  if (lateDays <= 2) {
    return {
      score: 4,
      hint: toLatinDigits(`تأخير ${lateDays} ${lateDays === 1 ? 'يوم' : 'يومين'} — مقترح 4/5`)
    };
  }
  if (lateDays <= 4) {
    return { score: 3, hint: toLatinDigits(`تأخير ${lateDays} أيام — مقترح 3/5`) };
  }
  if (lateDays <= 6) {
    return { score: 2, hint: toLatinDigits(`تأخير ${lateDays} أيام — مقترح 2/5`) };
  }
  return { score: 1, hint: toLatinDigits(`تأخير ${lateDays} يوماً — مقترح 1/5`) };
};

export const buildInitialCriteriaScores = (
  stage: WorkshopEvaluationStage,
  expectedDate?: string | null,
  actualDate?: string | null,
  existing?: WorkshopEvaluation | null
): Record<string, number> => {
  const defs = WORKSHOP_EVALUATION_CRITERIA[stage] || WORKSHOP_EVALUATION_CRITERIA.sewing;
  const scores: Record<string, number> = {};
  const sug = suggestTimelinessRating(expectedDate, actualDate).score;

  defs.forEach(({ key }) => {
    const fromExisting = existing?.criteria_scores?.[key];
    if (typeof fromExisting === 'number' && fromExisting >= 1 && fromExisting <= 5) {
      scores[key] = fromExisting;
    } else if (existing) {
      if (key === 'delivery_timeliness') scores[key] = existing.delivery_timeliness || 5;
      else if (key === 'finishing_quality') {
        scores[key] = existing.finishing_quality || 5;
      } else {
        scores[key] = existing.work_quality || 5;
      }
    } else {
      scores[key] = key === 'delivery_timeliness' ? sug : 5;
    }
  });
  return scores;
};

export const mapCriteriaToLegacyFields = (
  stage: WorkshopEvaluationStage,
  scores: Record<string, number>
): { deliveryTimeliness: number; workQuality: number; finishingQuality: number } => {
  const deliveryTimeliness = scores.delivery_timeliness || 5;
  if (stage === 'printing') {
    const workQuality = scores.print_quality || 5;
    const finishingQuality = Math.round(
      ((scores.color_accuracy || workQuality) + (scores.placement_accuracy || workQuality)) / 2
    );
    return { deliveryTimeliness, workQuality, finishingQuality };
  }
  if (stage === 'sewing') {
    return {
      deliveryTimeliness,
      workQuality: scores.sewing_quality || 5,
      finishingQuality: scores.sewing_quality || 5
    };
  }
  if (stage === 'finishing') {
    const fq = scores.finishing_quality || 5;
    return {
      deliveryTimeliness,
      workQuality: fq,
      finishingQuality: fq
    };
  }
  return {
    deliveryTimeliness,
    workQuality: scores.work_quality || 5,
    finishingQuality: scores.finishing_quality || 5
  };
};

export const computeCriteriaAverage = (
  stage: WorkshopEvaluationStage,
  scores: Record<string, number>
): number => {
  const defs = WORKSHOP_EVALUATION_CRITERIA[stage] || WORKSHOP_EVALUATION_CRITERIA.sewing;
  const vals = defs.map((d) => Number(scores[d.key] || 5));
  if (!vals.length) return 5;
  return vals.reduce((acc, v) => acc + v, 0) / vals.length;
};

export const StarRatingPicker: React.FC<{
  label: string;
  value: number;
  onChange: (val: number) => void;
  hint?: string;
  compact?: boolean;
}> = ({ label, value, onChange, hint, compact = false }) => {
  const [hovered, setHovered] = useState<number | null>(null);
  const displayVal = hovered ?? value;
  return (
    <div className={compact ? 'space-y-1' : 'space-y-1.5'}>
      <div className="flex items-center justify-between gap-2">
        <span
          className={
            compact ? 'text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3]' : 'text-xs font-bold text-slate-700 dark:text-[#e3e3e3]'
          }
        >
          {label}
        </span>
        <span className="text-[11px] font-black text-amber-600 dark:text-amber-400 tabular-nums">
          {toLatinDigits(`${value} / 5`)}
        </span>
      </div>
      <div className="flex items-center gap-1 flex-wrap">
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            onMouseEnter={() => setHovered(star)}
            onMouseLeave={() => setHovered(null)}
            onClick={() => onChange(star)}
            className="p-0.5 rounded-md transition hover:scale-110 cursor-pointer"
            title={toLatinDigits(`${star} من 5`)}
          >
            <Star
              className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} transition ${
                star <= displayVal
                  ? 'fill-amber-400 text-amber-500'
                  : 'fill-slate-100 dark:fill-[#28292c] text-slate-300 dark:text-[#8e918f]'
              }`}
            />
          </button>
        ))}
        {hint && (
          <span className="ms-2 text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate">{hint}</span>
        )}
      </div>
    </div>
  );
};

export interface InlineEvaluationDraft {
  enabled: boolean;
  stage?: WorkshopEvaluationStage;
  deliveryTimeliness: number;
  workQuality: number;
  finishingQuality: number;
  criteriaScores: Record<string, number>;
  notes: string;
}

export const createInitialEvaluationDraft = (
  expectedDate?: string | null,
  actualDate?: string | null,
  existing?: WorkshopEvaluation | null,
  stage: WorkshopEvaluationStage = existing?.stage || 'sewing'
): InlineEvaluationDraft => {
  const criteriaScores = buildInitialCriteriaScores(stage, expectedDate, actualDate, existing);
  const legacy = mapCriteriaToLegacyFields(stage, criteriaScores);
  return {
    enabled: Boolean(existing),
    stage,
    deliveryTimeliness: legacy.deliveryTimeliness,
    workQuality: legacy.workQuality,
    finishingQuality: legacy.finishingQuality,
    criteriaScores,
    notes: existing?.notes || ''
  };
};

/**
 * قسم تقييم اختياري مدمج داخل نوافذ العد بعد الطباعة/المكن والتشطيب بمعايير مخصصة لكل نوع جهة.
 */
export const InlineWorkshopEvaluationBox: React.FC<{
  workshopName: string;
  stage?: WorkshopEvaluationStage;
  expectedDate?: string | null;
  actualDate?: string | null;
  title?: string;
  isEditing?: boolean;
  draft: InlineEvaluationDraft;
  onChange: (next: InlineEvaluationDraft) => void;
}> = ({
  workshopName,
  stage,
  expectedDate,
  actualDate,
  title,
  isEditing = false,
  draft,
  onChange
}) => {
  const effectiveStage: WorkshopEvaluationStage = stage || draft.stage || 'sewing';
  const defs =
    WORKSHOP_EVALUATION_CRITERIA[effectiveStage] || WORKSHOP_EVALUATION_CRITERIA.sewing;
  const suggestion = suggestTimelinessRating(expectedDate, actualDate);

  const currentScores: Record<string, number> = {};
  defs.forEach(({ key }) => {
    currentScores[key] =
      draft.criteriaScores?.[key] ??
      (key === 'delivery_timeliness'
        ? draft.deliveryTimeliness
        : key === 'finishing_quality'
        ? draft.finishingQuality
        : draft.workQuality) ??
      5;
  });

  const avg = toLatinDigits(computeCriteriaAverage(effectiveStage, currentScores).toFixed(2));

  const updateCriterion = (key: string, val: number) => {
    const nextScores = { ...currentScores, [key]: val };
    const legacy = mapCriteriaToLegacyFields(effectiveStage, nextScores);
    onChange({
      ...draft,
      stage: effectiveStage,
      criteriaScores: nextScores,
      deliveryTimeliness: legacy.deliveryTimeliness,
      workQuality: legacy.workQuality,
      finishingQuality: legacy.finishingQuality
    });
  };

  const defaultHeading =
    effectiveStage === 'printing'
      ? `تقييم أداء المطبعة (${workshopName})`
      : effectiveStage === 'sewing'
      ? `تقييم أداء ورشة المكن (${workshopName})`
      : effectiveStage === 'ironing'
      ? `تقييم أداء قسم / ورشة المكواة (${workshopName})`
      : effectiveStage === 'packing'
      ? `تقييم أداء قسم / ورشة التعبئة والتغليف (${workshopName})`
      : `تقييم أداء ورشة التشطيب (${workshopName})`;

  return (
    <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/40 p-3 space-y-2.5">
      <label className="flex items-center justify-between gap-2 cursor-pointer">
        <span className="flex items-center gap-1.5 text-xs font-black text-amber-900 dark:text-amber-200">
          <Star className="w-4 h-4 fill-amber-400 text-amber-500 shrink-0" />
          <span>
            {title || defaultHeading}
            {isEditing ? ' — تعديل التقييم المسجّل' : ' — اختياري'}
          </span>
        </span>
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) =>
            onChange({
              ...draft,
              stage: effectiveStage,
              criteriaScores: currentScores,
              enabled: e.target.checked
            })
          }
          className="w-4 h-4 accent-amber-600 rounded cursor-pointer shrink-0"
        />
      </label>

      {draft.enabled && (
        <div className="space-y-2.5 pt-2 border-t border-amber-200/80 dark:border-amber-800/60">
          {defs.map((def, idx) => (
            <StarRatingPicker
              key={def.key}
              compact
              label={toLatinDigits(`${idx + 1}. ${def.label}`)}
              value={currentScores[def.key]}
              onChange={(v) => updateCriterion(def.key, v)}
              hint={def.key === 'delivery_timeliness' ? suggestion.hint : undefined}
            />
          ))}
          <input
            type="text"
            value={draft.notes}
            onChange={(e) => onChange({ ...draft, notes: e.target.value })}
            placeholder="ملاحظات التقييم (اختياري)..."
            className="w-full px-3 py-1.5 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-white dark:bg-[#28292c] text-[11px] font-semibold focus:outline-none focus:ring-2 focus:ring-amber-400 text-slate-900 dark:text-[#e3e3e3]"
          />
          <div className="flex items-center justify-between text-[11px] font-bold text-amber-900 dark:text-amber-200">
            <span>المتوسط العام لهذا التقييم:</span>
            <span className="px-2 py-0.5 rounded-full bg-amber-200/80 dark:bg-amber-900/50 font-black tabular-nums">
              ⭐ {avg} / 5
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

export interface WorkshopEvaluationTarget {
  workshopId?: string;
  workshopName: string;
  stage: WorkshopEvaluationStage;
  modelId: string;
  modelCode: string;
  printDispatchId?: string;
  sewingDispatchId?: string;
  finishingRecordId?: string;
  assemblyStageRecordId?: string;
  expectedDate?: string | null;
  actualDate?: string | null;
  existing?: WorkshopEvaluation | null;
}

/**
 * نافذة تقييم ورشة/مطبعة مستقلة بمعايير مخصصة لكل نوع جهة (مطابع vs ورش مكن vs تشطيب).
 */
export const WorkshopEvaluationModal: React.FC<{
  target: WorkshopEvaluationTarget | null;
  onClose: () => void;
  onSaved?: (evaluation: WorkshopEvaluation) => void;
}> = ({ target, onClose, onSaved }) => {
  const { submitWorkshopEvaluation } = useApp();
  const [criteriaScores, setCriteriaScores] = useState<Record<string, number>>({});
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  useModalBackHandler(Boolean(target), onClose);

  useEffect(() => {
    if (!target) return;
    setCriteriaScores(
      buildInitialCriteriaScores(
        target.stage,
        target.expectedDate,
        target.actualDate,
        target.existing
      )
    );
    setNotes(target.existing?.notes || '');
  }, [target]);

  if (!target) return null;

  const defs =
    WORKSHOP_EVALUATION_CRITERIA[target.stage] || WORKSHOP_EVALUATION_CRITERIA.sewing;
  const suggestion = suggestTimelinessRating(target.expectedDate, target.actualDate);
  const avg = toLatinDigits(computeCriteriaAverage(target.stage, criteriaScores).toFixed(2));

  const headerTitle =
    target.stage === 'printing'
      ? target.existing
        ? 'تعديل تقييم المطبعة / التطريز'
        : 'تقييم أداء المطبعة / التطريز'
      : target.stage === 'sewing'
      ? target.existing
        ? 'تعديل تقييم ورشة المكن والخياطة'
        : 'تقييم أداء ورشة المكن والخياطة'
      : target.stage === 'ironing'
      ? target.existing
        ? 'تعديل تقييم جهة المكواة'
        : 'تقييم أداء جهة المكواة'
      : target.stage === 'packing'
      ? target.existing
        ? 'تعديل تقييم جهة التعبئة والتغليف'
        : 'تقييم أداء جهة التعبئة والتغليف'
      : target.existing
      ? 'تعديل تقييم ورشة التشطيب'
      : 'تقييم أداء ورشة التشطيب';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const legacy = mapCriteriaToLegacyFields(target.stage, criteriaScores);
    const res = await submitWorkshopEvaluation({
      workshopId: target.workshopId,
      workshopName: target.workshopName,
      stage: target.stage,
      modelId: target.modelId,
      printDispatchId: target.printDispatchId,
      sewingDispatchId: target.sewingDispatchId,
      finishingRecordId: target.finishingRecordId,
      assemblyStageRecordId: target.assemblyStageRecordId,
      deliveryTimeliness: legacy.deliveryTimeliness,
      workQuality: legacy.workQuality,
      finishingQuality: legacy.finishingQuality,
      criteriaScores,
      notes
    });
    setSaving(false);
    if (res.success && res.evaluation) {
      onSaved?.(res.evaluation);
      onClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-md shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-5 py-4 text-white flex items-center justify-between gap-3 ${
            target.stage === 'printing'
              ? 'bg-gradient-to-l from-indigo-600 to-violet-700'
              : 'bg-gradient-to-l from-amber-500 to-orange-600'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-black text-sm truncate">{headerTitle}</h3>
              <p className="text-[11px] text-white/90 font-semibold truncate">
                {target.workshopName} • {WORKSHOP_EVALUATION_STAGE_LABELS[target.stage]} • موديل{' '}
                {toLatinDigits(target.modelCode)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full bg-white/15 hover:bg-white/25 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] p-3.5 space-y-3">
            {defs.map((def, idx) => (
              <StarRatingPicker
                key={def.key}
                label={toLatinDigits(`${idx + 1}. ${def.label}`)}
                value={criteriaScores[def.key] ?? 5}
                onChange={(v) => setCriteriaScores((prev) => ({ ...prev, [def.key]: v }))}
                hint={def.key === 'delivery_timeliness' ? suggestion.hint : undefined}
              />
            ))}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
              ملاحظات التقييم (اختياري)
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                target.stage === 'printing'
                  ? 'اكتب أي ملاحظات عن دقة الطباعة أو ثبات الألوان أو موعد التسليم...'
                  : target.stage === 'finishing'
                  ? 'اكتب أي ملاحظات عن جودة التشطيب النهائي أو الالتزام بموعد التسليم...'
                  : 'اكتب أي ملاحظات عن جودة الشغل أو الالتزام بموعد التسليم...'
              }
              className="w-full px-3.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs focus:ring-2 focus:ring-amber-400 focus:outline-none text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 px-4 py-2.5">
            <span className="text-xs font-bold text-amber-900 dark:text-amber-200">المتوسط العام للتقييم</span>
            <span className="text-base font-black text-amber-700 dark:text-amber-300 tabular-nums">⭐ {avg} / 5</span>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-full text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition disabled:opacity-50 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{saving ? 'جارٍ الحفظ...' : 'حفظ التقييم'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
