import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Layers, Search, Shirt, X } from 'lucide-react';
import {
  PART_EMOJI,
  PART_STAGE_LABELS,
  getPartLabel,
  type DesignModel,
  type GarmentPart,
  type PartStage
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { getThumbnailFallbackUrl, resolveThumbUrl } from '../utils/mediaUrl';

interface TaskModelMultiPickerProps {
  models: DesignModel[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

interface StagePill {
  key: string;
  label: string;
  tone: 'emerald' | 'indigo' | 'amber' | 'sky' | 'purple' | 'neutral';
}

const ROUTING_STAGE_AR_LABELS: Record<string, string> = {
  design: 'التصميم',
  cutting: 'في القص',
  qc_before_print: 'العد قبل الطباعة',
  printing: 'في المطابع',
  qc_after_print: 'العد بعد الطباعة',
  sewing: 'في المكن',
  qc_after_sewing: 'العد بعد المكن',
  finishing: 'في التشطيب',
  ironing: 'في المكواة',
  packaging: 'في التعبئة',
  dozens: 'في الدست',
  dest: 'في الدست',
  completed: 'مكتمل'
};

function getToneForStageKey(stageKey?: string): StagePill['tone'] {
  const k = String(stageKey || '').toLowerCase();
  if (k === 'completed' || k.includes('مكتمل') || k.includes('التام')) return 'emerald';
  if (k === 'sewing' || k.includes('المكن')) return 'indigo';
  if (k === 'printing' || k.includes('المطابع') || k.includes('المطبعة')) return 'purple';
  if (k === 'cutting' || k.includes('القص')) return 'sky';
  if (
    k === 'qc_before_print' ||
    k === 'qc_after_print' ||
    k === 'qc_after_sewing' ||
    k === 'finishing' ||
    k === 'ironing' ||
    k === 'packaging' ||
    k === 'dest' ||
    k === 'dozens' ||
    k.includes('العد') ||
    k.includes('التشطيب') ||
    k.includes('المكواة') ||
    k.includes('التعبئة')
  ) {
    return 'amber';
  }
  return 'neutral';
}

const PILL_TONE_CLASSES: Record<StagePill['tone'], string> = {
  emerald:
    'bg-emerald-50 dark:bg-emerald-950/45 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
  indigo:
    'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/30',
  purple:
    'bg-purple-50 dark:bg-purple-950/45 text-purple-700 dark:text-purple-300 border-purple-200 dark:border-purple-800/60',
  sky:
    'bg-sky-50 dark:bg-sky-950/45 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60',
  amber:
    'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
  neutral:
    'bg-slate-100 dark:bg-[#323438] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
};

function getModelLiveStagePills(model: DesignModel): StagePill[] {
  // 1) Custom Dynamic Routing models
  if (model.routing_mode === 'custom') {
    const summaryPieces =
      (Array.isArray(model.routing_pieces_summary) && model.routing_pieces_summary.length > 0
        ? model.routing_pieces_summary
        : Array.isArray(model.routing_pieces) && model.routing_pieces.length > 0
        ? model.routing_pieces
        : []) || [];

    if (summaryPieces.length > 0) {
      const grouped = new Map<
        string,
        { groupName: string; pieces: typeof summaryPieces }
      >();
      const standalone: typeof summaryPieces = [];

      summaryPieces.forEach((p) => {
        if (p.group_name) {
          const gKey = String(p.group_id ?? p.group_name);
          if (!grouped.has(gKey)) {
            grouped.set(gKey, { groupName: p.group_name, pieces: [] });
          }
          grouped.get(gKey)!.pieces.push(p);
        } else {
          standalone.push(p);
        }
      });

      const pills: StagePill[] = [];
      const resolvePieceStageLabel = (p: (typeof summaryPieces)[number]) => {
        if (p.is_completed || p.current_stage_key === 'completed') return 'مكتمل';
        if (p.current_step_label) return toLatinDigits(p.current_step_label);
        if (p.current_stage_key && ROUTING_STAGE_AR_LABELS[p.current_stage_key]) {
          return ROUTING_STAGE_AR_LABELS[p.current_stage_key];
        }
        return model.status || 'قيد التشغيل';
      };

      grouped.forEach((grp, gKey) => {
        const distinctLabels = Array.from(
          new Set(grp.pieces.map((p) => resolvePieceStageLabel(p)))
        );
        if (distinctLabels.length === 1) {
          const stageKey = grp.pieces[0]?.current_stage_key || distinctLabels[0];
          pills.push({
            key: `grp-${gKey}`,
            label: `${grp.groupName}: ${distinctLabels[0]}`,
            tone: getToneForStageKey(stageKey)
          });
        } else {
          grp.pieces.forEach((p) => {
            const stLbl = resolvePieceStageLabel(p);
            pills.push({
              key: `piece-${p.id}`,
              label: `${p.name}: ${stLbl}`,
              tone: getToneForStageKey(p.current_stage_key || stLbl)
            });
          });
        }
      });

      standalone.forEach((p) => {
        const stLbl = resolvePieceStageLabel(p);
        pills.push({
          key: `standalone-${p.id}`,
          label: `${p.name}: ${stLbl}`,
          tone: getToneForStageKey(p.current_stage_key || stLbl)
        });
      });

      if (pills.length > 0) return pills;
    }

    if (Array.isArray(model.routing_groups) && model.routing_groups.length > 0) {
      return model.routing_groups.map((g) => {
        const stLbl = g.is_cutting_completed ? 'بعد القص' : 'في القص';
        return {
          key: `rgrp-${g.id}`,
          label: `${g.name}: ${stLbl}`,
          tone: g.is_cutting_completed ? 'indigo' : 'sky'
        };
      });
    }
  }

  // 2) Legacy / Standard Per-Part Stage Tracking
  const rawParts: GarmentPart[] =
    Array.isArray(model.parts) && model.parts.length > 0
      ? model.parts
      : Array.isArray(model.garment_parts) && model.garment_parts.length > 0
      ? model.garment_parts
      : (Object.keys(model.part_stages_detail || model.part_stages || {}) as GarmentPart[]);

  const uniqueParts = Array.from(new Set(rawParts)).filter(Boolean);
  const isSinglePiece = uniqueParts.length === 0 || (uniqueParts.length === 1 && uniqueParts[0] === 'single');

  if (!isSinglePiece) {
    return uniqueParts.map((part) => {
      const detail = model.part_stages_detail?.[part];
      const stageCode = (detail?.stage || model.part_stages?.[part]) as PartStage | undefined;
      const stageLabel =
        detail?.stage_label ||
        (stageCode ? PART_STAGE_LABELS[stageCode] : '') ||
        model.status ||
        'مرحلة التصميم';
      const emoji = PART_EMOJI[part] || '🧵';
      return {
        key: `part-${part}`,
        label: `${emoji} ${getPartLabel(part)}: ${stageLabel}`,
        tone: getToneForStageKey(stageCode || stageLabel)
      };
    });
  }

  // 3) Single-piece fallback -> current model status pill
  const singleDetail = model.part_stages_detail?.single;
  const singleStage = (singleDetail?.stage || model.part_stages?.single) as PartStage | undefined;
  const statusLabel =
    singleDetail?.stage_label ||
    (singleStage ? PART_STAGE_LABELS[singleStage] : '') ||
    model.status ||
    'مرحلة التصميم';

  return [
    {
      key: 'single-status',
      label: statusLabel,
      tone: getToneForStageKey(singleStage || statusLabel)
    }
  ];
}

const ModelThumb: React.FC<{
  image?: string | null;
  imageThumb?: string | null;
  code: string;
  size?: 'sm' | 'md';
}> = ({ image, imageThumb, code, size = 'md' }) => {
  const primarySrc = useMemo(() => resolveThumbUrl(image, imageThumb), [image, imageThumb]);
  const fallbackSrc = useMemo(() => getThumbnailFallbackUrl(image), [image]);
  const [src, setSrc] = useState(primarySrc);
  const [failed, setFailed] = useState(!primarySrc);

  useEffect(() => {
    setSrc(primarySrc);
    setFailed(!primarySrc);
  }, [primarySrc]);

  const dim = size === 'sm' ? 'w-10 h-10 rounded-lg' : 'w-12 h-12 rounded-xl';

  if (failed || !src) {
    return (
      <div
        className={`${dim} border border-slate-200 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] text-slate-400 dark:text-[#9aa0a6] flex items-center justify-center shrink-0`}
      >
        <Shirt className={size === 'sm' ? 'w-4 h-4' : 'w-5 h-5'} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={`موديل ${toLatinDigits(code)}`}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (fallbackSrc && src !== fallbackSrc) {
          setSrc(fallbackSrc);
        } else {
          setFailed(true);
        }
      }}
      className={`${dim} object-cover border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] shrink-0`}
    />
  );
};

export const TaskModelMultiPicker: React.FC<TaskModelMultiPickerProps> = ({
  models,
  selectedIds,
  onChange,
  disabled = false
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const activeModels = useMemo(() => models.filter((m) => !m.is_deleted), [models]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedModels = useMemo(() => {
    const byId = new Map<string, DesignModel>();
    activeModels.forEach((m) => byId.set(m.id, m));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((m): m is DesignModel => Boolean(m));
  }, [activeModels, selectedIds]);

  const filteredModels = useMemo(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    if (!term) return activeModels.slice(0, 60);
    return activeModels
      .filter((m) => {
        const haystack = toLatinDigits(
          [m.model_code, m.model_type, m.factory_name, m.status].filter(Boolean).join(' ')
        ).toLowerCase();
        return haystack.includes(term);
      })
      .slice(0, 60);
  }, [activeModels, searchTerm]);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearchTerm('');
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setIsOpen(false);
        setSearchTerm('');
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const toggleModel = (modelId: string) => {
    if (disabled) return;
    if (selectedSet.has(modelId)) {
      onChange(selectedIds.filter((id) => id !== modelId));
    } else {
      onChange([...selectedIds, modelId]);
    }
  };

  return (
    <div ref={rootRef} className="relative space-y-2.5">
      {/* Trigger Button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (isOpen) setSearchTerm('');
          setIsOpen((prev) => !prev);
        }}
        className={`w-full px-3.5 py-2.5 text-xs rounded-xl border bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-between gap-2 text-start transition ${
          isOpen
            ? 'border-indigo-400 dark:border-[#8ab4f8] ring-2 ring-indigo-200/80 dark:ring-[#8ab4f8]/25'
            : 'border-slate-300 dark:border-[#3c4043]'
        } ${
          disabled
            ? 'opacity-60 cursor-not-allowed'
            : 'cursor-pointer hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
        }`}
      >
        <span className="inline-flex items-center gap-2 min-w-0 flex-1">
          <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] shrink-0" />
          <span className="truncate font-bold text-slate-600 dark:text-[#c4c7c5]">
            {selectedModels.length > 0
              ? `تم تحديد ${toLatinDigits(selectedModels.length)} ${
                  selectedModels.length === 1 ? 'موديل' : 'موديلات'
                } — اضغط لإضافة أو تعديل`
              : 'ابحث واختر موديلاً أو أكثر لربطه بالمهمة...'}
          </span>
        </span>
        <span className="flex items-center gap-1.5 shrink-0">
          {selectedModels.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-600 dark:bg-[#8ab4f8]/20 text-white dark:text-[#8ab4f8] text-[10px] font-mono font-black tabular-nums">
              {toLatinDigits(selectedModels.length)}
            </span>
          )}
          <ChevronDown
            className={`w-4 h-4 text-slate-400 dark:text-[#9aa0a6] transition ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </span>
      </button>

      {/* Dropdown Panel */}
      {isOpen && !disabled && (
        <div className="absolute z-40 mt-1 w-full rounded-2xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          {/* Sticky Search Header */}
          <div className="p-2.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute top-1/2 -translate-y-1/2 start-2.5" />
              <input
                ref={searchInputRef}
                autoFocus
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(toLatinDigits(e.target.value))}
                placeholder="ابحث بكود الموديل (مثال: 435) أو النوع أو البراند..."
                className="w-full ps-8 pe-8 py-1.5 text-[11px] font-bold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] focus:outline-hidden focus:ring-2 focus:ring-indigo-400 dark:focus:ring-[#8ab4f8] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6]"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    searchInputRef.current?.focus();
                  }}
                  title="مسح البحث"
                  className="absolute top-1/2 -translate-y-1/2 end-2 w-5 h-5 rounded-full bg-slate-200 dark:bg-[#323438] hover:bg-slate-300 dark:hover:bg-[#3c4043] text-slate-600 dark:text-[#c4c7c5] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-bold text-slate-500 dark:text-[#9aa0a6]">
                عرض{' '}
                <span className="font-mono text-slate-800 dark:text-[#e3e3e3]">
                  {toLatinDigits(filteredModels.length)}
                </span>{' '}
                موديل
                {selectedIds.length > 0 && (
                  <>
                    {' '}
                    • محدد:{' '}
                    <strong className="font-mono text-indigo-700 dark:text-[#8ab4f8]">
                      {toLatinDigits(selectedIds.length)}
                    </strong>
                  </>
                )}
              </span>
              <div className="flex items-center gap-2">
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange([])}
                    className="px-2 py-0.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-black transition cursor-pointer"
                  >
                    مسح التحديد
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    setSearchTerm('');
                  }}
                  className="px-2.5 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8]/20 dark:hover:bg-[#8ab4f8]/30 text-white dark:text-[#8ab4f8] font-black transition cursor-pointer"
                >
                  تم
                </button>
              </div>
            </div>
          </div>

          {/* Models List */}
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {filteredModels.length === 0 ? (
              <div className="p-5 text-center text-[11px] font-bold text-slate-400 dark:text-[#9aa0a6]">
                لا توجد موديلات مطابقة لبحثك.
              </div>
            ) : (
              filteredModels.map((model) => {
                const isSelected = selectedSet.has(model.id);
                const pills = getModelLiveStagePills(model);
                return (
                  <button
                    key={model.id}
                    type="button"
                    onClick={() => toggleModel(model.id)}
                    className={`w-full px-3 py-2.5 flex items-start gap-3 text-start transition cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50/90 dark:bg-[#8ab4f8]/12 ring-1 ring-inset ring-indigo-300/70 dark:ring-[#8ab4f8]/30'
                        : 'hover:bg-slate-50 dark:hover:bg-[#28292c]'
                    }`}
                  >
                    <ModelThumb
                      image={model.image}
                      imageThumb={model.image_thumb}
                      code={model.model_code}
                      size="md"
                    />

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black font-mono text-slate-900 dark:text-[#e3e3e3] shrink-0">
                          {toLatinDigits(model.model_code)}
                        </span>
                        {model.model_type && (
                          <span className="px-2 py-0.2 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#c4c7c5]">
                            {model.model_type}
                          </span>
                        )}
                        {model.factory_name && (
                          <span className="px-2 py-0.2 rounded-full bg-indigo-50/80 dark:bg-[#8ab4f8]/12 border border-indigo-200/80 dark:border-[#8ab4f8]/25 text-[10px] font-bold text-indigo-700 dark:text-[#8ab4f8]">
                            {model.factory_name}
                          </span>
                        )}
                        {model.routing_mode === 'custom' && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full bg-purple-50 dark:bg-purple-950/45 border border-purple-200 dark:border-purple-800/60 text-[9px] font-black text-purple-700 dark:text-purple-300">
                            <Layers className="w-2.5 h-2.5" />
                            خط سير ديناميكي
                          </span>
                        )}
                      </div>

                      {/* Live Per-Part Department / Stage Status Pills */}
                      <div className="flex flex-wrap items-center gap-1">
                        {pills.map((pill) => (
                          <span
                            key={pill.key}
                            className={`px-2 py-0.5 rounded-full border text-[10px] font-bold leading-tight ${
                              PILL_TONE_CLASSES[pill.tone]
                            }`}
                          >
                            {pill.label}
                          </span>
                        ))}
                      </div>
                    </div>

                    <span
                      className={`mt-1 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                        isSelected
                          ? 'bg-indigo-600 border-indigo-600 dark:bg-[#8ab4f8] dark:border-[#8ab4f8] text-white dark:text-[#131314]'
                          : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043]'
                      }`}
                    >
                      {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* Selected Models Visual Cards */}
      {selectedModels.length > 0 && (
        <div className="grid grid-cols-1 gap-2">
          {selectedModels.map((model) => {
            const pills = getModelLiveStagePills(model);
            return (
              <div
                key={model.id}
                className="p-2.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-indigo-200/80 dark:border-[#3c4043] flex items-start gap-2.5 shadow-2xs"
              >
                <ModelThumb
                  image={model.image}
                  imageThumb={model.image_thumb}
                  code={model.model_code}
                  size="sm"
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-black font-mono text-slate-900 dark:text-[#e3e3e3]">
                      موديل {toLatinDigits(model.model_code)}
                    </span>
                    {model.model_type && (
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                        • {model.model_type}
                      </span>
                    )}
                    {model.factory_name && (
                      <span className="text-[10px] font-bold text-indigo-600 dark:text-[#8ab4f8]">
                        ({model.factory_name})
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {pills.map((pill) => (
                      <span
                        key={pill.key}
                        className={`px-2 py-0.5 rounded-full border text-[10px] font-bold leading-tight ${
                          PILL_TONE_CLASSES[pill.tone]
                        }`}
                      >
                        {pill.label}
                      </span>
                    ))}
                  </div>
                </div>
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => toggleModel(model.id)}
                    title={`إزالة موديل ${toLatinDigits(model.model_code)}`}
                    className="p-1 rounded-lg text-slate-400 dark:text-[#9aa0a6] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
