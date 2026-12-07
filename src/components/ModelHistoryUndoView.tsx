import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  RotateCcw,
  Search,
  History,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Eye,
  X,
  RefreshCw,
  Layers,
  Filter,
  ShieldAlert,
  FileJson,
  ArrowLeft,
  GitBranch,
  Lock
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../api/client';
import { Model, PART_STAGE_LABELS, PartStage } from '../types';
import { ZoomableImage } from './ZoomableImage';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';

interface RollbackTimelineItem {
  stage: string;
  label: string;
  order: number;
  is_current: boolean;
  records_count: number;
  summary: string;
}

interface RollbackImpactItem {
  key: string;
  label: string;
  count: number;
}

interface RollbackTargetOption {
  stage: string;
  label: string;
  steps_back: number;
  existing_records_count: number;
  existing_summary: string;
  impact: {
    total_records: number;
    items: RollbackImpactItem[];
    counts: Record<string, number>;
    fabric_refunds: Array<{
      color_code?: string;
      color_name?: string;
      fabric_name?: string;
      quantity: number;
      unit?: string;
    }>;
    packaging_material_refunds: Array<{
      material_name?: string;
      size_label?: string;
      quantity: number;
      unit?: string;
    }>;
  };
}

interface RollbackPreviewRoutingPiece {
  piece_id: number;
  piece_name: string;
  group_id: number | null;
  group_name: string;
  current_step_index: number;
  current_stage_key: string;
  current_cycle_number: number;
  current_step_label: string;
  steps_count: number;
}

interface RollbackablePieceStep {
  step_index: number;
  stage_key: string;
  cycle_number: number;
  label: string;
  is_current: boolean;
  is_completed: boolean;
}

interface RollbackablePieceTarget {
  target_step_index: number | null;
  stage: string;
  stage_key: string;
  cycle_number: number;
  label: string;
  steps_back: number;
  blocked_reason: string;
  impact: RollbackTargetOption['impact'];
}

interface RollbackablePieceItem {
  scope_type: 'routing_piece' | 'legacy_part';
  piece_key: string;
  routing_piece_id: number | null;
  part_type: string | null;
  piece_name: string;
  group_id: number | null;
  group_name: string;
  group_garment_type?: string;
  current_step_index: number | null;
  steps_count: number | null;
  current_stage_key: string;
  current_stage_label: string;
  current_step_label: string;
  current_cycle_number: number;
  is_completed: boolean;
  can_rollback: boolean;
  blocked_reason: string;
  steps: RollbackablePieceStep[];
  available_targets: RollbackablePieceTarget[];
}

interface RollbackPreviewData {
  model_id: string;
  model_code: string;
  model_type: string;
  image?: string;
  routing_mode?: 'legacy' | 'custom';
  routing_pieces?: RollbackPreviewRoutingPiece[];
  supports_piece_rollback?: boolean;
  rollbackable_pieces?: RollbackablePieceItem[];
  current_status: string;
  current_stage: string;
  current_stage_label: string;
  part_stages: Record<string, string>;
  timeline: RollbackTimelineItem[];
  available_targets: RollbackTargetOption[];
}

interface RollbackLogRow {
  id: string;
  model_id: string;
  model_code: string;
  scope?: 'model' | 'piece';
  scope_type?: string;
  routing_piece_id?: number | null;
  part_type?: string;
  piece_name?: string;
  group_name?: string;
  target_scope_label?: string;
  from_step_index?: number | null;
  to_step_index?: number | null;
  from_step_label?: string;
  to_step_label?: string;
  from_stage: string;
  from_stage_label: string;
  to_stage: string;
  to_stage_label: string;
  reason: string;
  performed_by: string;
  deleted_records_snapshot: Record<string, any>;
  created_at: string;
}

const ALL_STAGE_LABELS: Record<string, string> = {
  design: 'مرحلة التصميم',
  cutting: 'القص',
  qc_before_print: 'العد قبل الطباعة',
  printing: 'المطابع والتطريز',
  qc_after_print: 'العد بعد الطباعة',
  sewing: 'المكن (الخياطة)',
  qc_after_sewing: 'العد بعد المكن',
  finishing: 'التشطيب',
  ironing: 'المكواة',
  packaging: 'التعبئة والتغليف',
  dest: 'الدَست',
  completed: 'مخزن الإنتاج التام'
};

const STAGE_ORDER = Object.keys(ALL_STAGE_LABELS);

const resolveClientStageKey = (model: Model, partStages: Record<string, PartStage>): string => {
  const status = (model.status || '').trim();
  const stageValues = Object.values(partStages || {});
  const routingPieces = model.routing_mode === 'custom'
    ? model.routing_pieces || model.routing_pieces_summary || []
    : [];

  const statusMap: Record<string, string> = {
    'مرحلة التصميم': 'design',
    'تصميم': 'design',
    'في القص': 'cutting',
    'جاري القص': 'cutting',
    'العد قبل الطباعة': 'qc_before_print',
    'فرز قبل الطباعة': 'qc_before_print',
    'فرز وكنترول': 'qc_before_print',
    'جاهز للطباعة / التجميع': 'printing',
    'في الطباعة والتطريز': 'printing',
    'جاهز للمطبعة': 'printing',
    'مرسل للمطبعة': 'printing',
    'في المطبعة': 'printing',
    'العد بعد الطباعة': 'qc_after_print',
    'جاهز للمكن': 'sewing',
    'في قسم المكن': 'sewing',
    'في قسم المكن (الخياطة)': 'sewing',
    'العد بعد المكن': 'qc_after_sewing',
    'العد بعد المكن (الفحص النهائي)': 'qc_after_sewing',
    'في التشطيب': 'finishing',
    'في المكواة': 'ironing',
    'في التعبئة والتغليف': 'packaging',
    'جاهز للدَست': 'dest',
    'مخزن الإنتاج التام': 'completed',
    'مكتمل الإنتاج': 'completed'
  };
  const candidates: string[] = [];
  if (statusMap[status]) candidates.push(statusMap[status]);
  stageValues.forEach((st) => {
    if (st && STAGE_ORDER.includes(st)) candidates.push(st);
  });
  routingPieces.forEach((rp) => {
    const raw = rp.current_stage_key === 'dozens' ? 'dest' : rp.current_stage_key;
    if (raw && STAGE_ORDER.includes(raw)) candidates.push(raw);
  });
  if (
    (status === 'مرحلة التصميم' || status === 'تصميم') &&
    stageValues.length === 0 &&
    (candidates.length === 0 || candidates.every((c) => c === 'design'))
  ) {
    return 'design';
  }
  if (candidates.length === 0) return 'design';
  return candidates.reduce((best, cur) =>
    STAGE_ORDER.indexOf(cur) > STAGE_ORDER.indexOf(best) ? cur : best
  );
};

export const ModelHistoryUndoView: React.FC = () => {
  const {
    models,
    sizeDefs,
    getPartStages,
    refreshState,
    addFlashMessage,
    canRollbackModelStage
  } = useApp();

  const [activeTab, setActiveTab] = useState<'rollback' | 'history'>('rollback');

  // Tab 1 filters
  const [searchTerm, setSearchTerm] = useState('');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [sizeFilter, setSizeFilter] = useState<string>('all');

  // Rollback modal state
  const [selectedModel, setSelectedModel] = useState<Model | null>(null);
  const [preview, setPreview] = useState<RollbackPreviewData | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [rollbackScope, setRollbackScope] = useState<'piece' | 'model'>('piece');
  const [selectedPieceKey, setSelectedPieceKey] = useState('');
  const [selectedPieceTargetKey, setSelectedPieceTargetKey] = useState('');
  const [selectedTargetStage, setSelectedTargetStage] = useState('');
  const [rollbackReason, setRollbackReason] = useState('');
  const [isRollingBack, setIsRollingBack] = useState(false);

  // Tab 2 audit history state
  const [logs, setLogs] = useState<RollbackLogRow[]>([]);
  const [logsSearch, setLogsSearch] = useState('');
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [snapshotLog, setSnapshotLog] = useState<RollbackLogRow | null>(null);
  const [showRawJson, setShowRawJson] = useState(false);

  useModalBackHandler(Boolean(selectedModel), () => {
    setSelectedModel(null);
    setPreview(null);
  });
  useModalBackHandler(Boolean(snapshotLog), () => {
    setSnapshotLog(null);
    setShowRawJson(false);
  });

  const loadLogs = useCallback(async (q = '') => {
    setIsLoadingLogs(true);
    try {
      const data = await api.getModelStageRollbacks(q ? { q } : undefined);
      setLogs(Array.isArray(data) ? data : []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحميل سجل التراجعات السابقة', 'danger');
    } finally {
      setIsLoadingLogs(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeTab === 'history') {
      void loadLogs(logsSearch.trim());
    }
  }, [activeTab, loadLogs]);

  const sizeMap = useMemo(() => {
    const map = new Map<string, string>();
    sizeDefs.forEach((sd) => {
      map.set(sd.id, sd.name);
    });
    return map;
  }, [sizeDefs]);

  const activeModels = useMemo(
    () => models.filter((m) => !m.is_deleted),
    [models]
  );

  const distinctTypes = useMemo(() => {
    const set = new Set<string>();
    activeModels.forEach((m) => {
      const t = (m.model_type || '').trim();
      if (t) set.add(t);
    });
    return Array.from(set).sort();
  }, [activeModels]);

  const enrichedModels = useMemo(() => {
    return activeModels.map((m) => {
      const ps = getPartStages(m.id);
      const stageKey = resolveClientStageKey(m, ps);
      return {
        model: m,
        stageKey,
        stageLabel: ALL_STAGE_LABELS[stageKey] || PART_STAGE_LABELS[stageKey as PartStage] || m.status,
        sizeCategoryName: m.size_category_id ? sizeMap.get(m.size_category_id) || '' : ''
      };
    });
  }, [activeModels, getPartStages, sizeMap]);

  const filteredModels = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    return enrichedModels.filter(({ model, stageKey, stageLabel, sizeCategoryName }) => {
      if (stageFilter !== 'all' && stageKey !== stageFilter) return false;
      if (typeFilter !== 'all' && (model.model_type || '').trim() !== typeFilter) return false;
      if (sizeFilter !== 'all' && (model.size_category_id || '') !== sizeFilter) return false;
      if (!q) return true;
      return (
        toLatinDigits(model.model_code || '').toLowerCase().includes(q) ||
        (model.model_type || '').toLowerCase().includes(q) ||
        stageLabel.toLowerCase().includes(q) ||
        sizeCategoryName.toLowerCase().includes(q)
      );
    });
  }, [enrichedModels, searchTerm, stageFilter, typeFilter, sizeFilter]);

  const getPieceTargetKey = (t: RollbackablePieceTarget) =>
    t.target_step_index !== null && t.target_step_index !== undefined
      ? `step:${t.target_step_index}`
      : `stage:${t.stage}`;

  const syncSelectionFromPreview = (
    res: RollbackPreviewData | null,
    preferredPieceKey?: string
  ) => {
    const pieces = Array.isArray(res?.rollbackable_pieces) ? res!.rollbackable_pieces! : [];
    const modelTargets = Array.isArray(res?.available_targets) ? res!.available_targets : [];
    setSelectedTargetStage(modelTargets[0]?.stage || '');

    const hasRollbackablePiece = pieces.some((p) => p.can_rollback);
    const shouldPreferPiece =
      pieces.length > 0 &&
      (res?.routing_mode === 'custom' || pieces.length > 1 || hasRollbackablePiece);

    if (shouldPreferPiece) {
      setRollbackScope(hasRollbackablePiece ? 'piece' : 'model');
      const matchedPreferred = preferredPieceKey
        ? pieces.find((p) => p.piece_key === preferredPieceKey)
        : undefined;
      const chosenPiece =
        (matchedPreferred && matchedPreferred.can_rollback ? matchedPreferred : null) ||
        pieces.find((p) => p.can_rollback) ||
        matchedPreferred ||
        pieces[0];
      if (chosenPiece) {
        setSelectedPieceKey(chosenPiece.piece_key);
        const firstUnlocked = chosenPiece.available_targets.find((t) => !t.blocked_reason);
        setSelectedPieceTargetKey(firstUnlocked ? getPieceTargetKey(firstUnlocked) : '');
      } else {
        setSelectedPieceKey('');
        setSelectedPieceTargetKey('');
      }
    } else {
      setRollbackScope('model');
      setSelectedPieceKey('');
      setSelectedPieceTargetKey('');
    }
  };

  const openModelPreview = async (model: Model) => {
    setSelectedModel(model);
    setPreview(null);
    setPreviewError('');
    setSelectedTargetStage('');
    setSelectedPieceKey('');
    setSelectedPieceTargetKey('');
    setRollbackReason('');
    setIsLoadingPreview(true);
    try {
      const res = await api.getModelRollbackPreview(model.id);
      setPreview(res);
      syncSelectionFromPreview(res);
    } catch (err: any) {
      setPreviewError(err?.message || 'تعذر تحميل تفاصيل المراحل لهذا الموديل');
    } finally {
      setIsLoadingPreview(false);
    }
  };

  const selectedTargetObj = useMemo(() => {
    if (!preview || !selectedTargetStage) return null;
    return preview.available_targets.find((t) => t.stage === selectedTargetStage) || null;
  }, [preview, selectedTargetStage]);

  const rollbackablePieces = useMemo(
    () => (Array.isArray(preview?.rollbackable_pieces) ? preview!.rollbackable_pieces! : []),
    [preview]
  );

  const groupedRollbackablePieces = useMemo(() => {
    const groups: Array<{ groupLabel: string; pieces: RollbackablePieceItem[] }> = [];
    const idxMap = new Map<string, number>();
    rollbackablePieces.forEach((p) => {
      const label =
        p.scope_type === 'routing_piece'
          ? p.group_name || 'قطع منفردة (بدون مجموعة)'
          : 'أجزاء / قطع الموديل';
      let gIdx = idxMap.get(label);
      if (gIdx === undefined) {
        gIdx = groups.length;
        idxMap.set(label, gIdx);
        groups.push({ groupLabel: label, pieces: [] });
      }
      groups[gIdx].pieces.push(p);
    });
    return groups;
  }, [rollbackablePieces]);

  const selectedPieceObj = useMemo(() => {
    if (!selectedPieceKey) return null;
    return rollbackablePieces.find((p) => p.piece_key === selectedPieceKey) || null;
  }, [rollbackablePieces, selectedPieceKey]);

  const selectedPieceTargetObj = useMemo(() => {
    if (!selectedPieceObj || !selectedPieceTargetKey) return null;
    return (
      selectedPieceObj.available_targets.find(
        (t) => getPieceTargetKey(t) === selectedPieceTargetKey && !t.blocked_reason
      ) || null
    );
  }, [selectedPieceObj, selectedPieceTargetKey]);

  const handleSelectPiece = (piece: RollbackablePieceItem) => {
    setSelectedPieceKey(piece.piece_key);
    const firstUnlocked = piece.available_targets.find((t) => !t.blocked_reason);
    setSelectedPieceTargetKey(firstUnlocked ? getPieceTargetKey(firstUnlocked) : '');
  };

  const canSubmitRollback =
    Boolean(selectedModel) &&
    Boolean(rollbackReason.trim()) &&
    !isRollingBack &&
    (rollbackScope === 'piece'
      ? Boolean(selectedPieceObj && selectedPieceTargetObj && !selectedPieceTargetObj.blocked_reason)
      : Boolean(selectedTargetStage && selectedTargetObj));

  const handleConfirmRollback = async () => {
    if (!selectedModel || !canSubmitRollback) return;
    setIsRollingBack(true);
    try {
      let res: any;
      if (rollbackScope === 'piece' && selectedPieceObj && selectedPieceTargetObj) {
        const payload =
          selectedPieceObj.scope_type === 'routing_piece'
            ? {
                scope: 'piece' as const,
                routing_piece_id: selectedPieceObj.routing_piece_id ?? undefined,
                target_step_index: selectedPieceTargetObj.target_step_index ?? undefined,
                target_stage: selectedPieceTargetObj.stage,
                reason: rollbackReason.trim()
              }
            : {
                scope: 'piece' as const,
                part_type: selectedPieceObj.part_type ?? undefined,
                target_stage: selectedPieceTargetObj.stage,
                reason: rollbackReason.trim()
              };
        res = await api.rollbackModelStage(selectedModel.id, payload);
        const pieceLabel = selectedPieceObj.group_name
          ? `${selectedPieceObj.group_name} ← ${selectedPieceObj.piece_name}`
          : selectedPieceObj.piece_name;
        const toLabel =
          res?.rollback_log?.to_step_label ||
          selectedPieceTargetObj.label ||
          res?.rollback_log?.to_stage_label ||
          '';
        addFlashMessage(
          `تم التراجع بالقطعة «${pieceLabel}» في الموديل ${selectedModel.model_code} إلى «${toLabel}» بنجاح دون المساس بباقي القطع`,
          'success'
        );
      } else {
        res = await api.rollbackModelStage(selectedModel.id, {
          scope: 'model',
          target_stage: selectedTargetStage,
          reason: rollbackReason.trim()
        });
        const toLabel =
          res?.rollback_log?.to_stage_label || ALL_STAGE_LABELS[selectedTargetStage] || selectedTargetStage;
        addFlashMessage(
          `تم التراجع بالموديل ${selectedModel.model_code} إلى مرحلة «${toLabel}» بنجاح وحفظ نسخة السجلات في الأرشيف الدائم`,
          'success'
        );
      }

      await refreshState();
      if (res?.model) {
        setSelectedModel(res.model);
      }
      if (res?.preview) {
        setPreview(res.preview);
        syncSelectionFromPreview(
          res.preview,
          rollbackScope === 'piece' ? selectedPieceKey : undefined
        );
      } else {
        setSelectedModel(null);
        setPreview(null);
      }
      setRollbackReason('');
      void loadLogs(logsSearch.trim());
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تنفيذ عملية التراجع عن المرحلة', 'danger');
    } finally {
      setIsRollingBack(false);
    }
  };

  if (!canRollbackModelStage()) {
    return (
      <div className="max-w-2xl mx-auto py-12 px-4">
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-800/60 p-8 text-center space-y-3 shadow-sm">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 flex items-center justify-center">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-black text-slate-900 dark:text-slate-100">
            ليس لديك صلاحية الوصول إلى «سجل المراحل والتراجع»
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-300">
            هذه الصفحة محمية بصلاحية مستقلة (سجل المراحل والتراجع — History / Undo) ومفعّلة افتراضياً للإدارة العليا فقط.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-sm relative overflow-hidden">
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
              <RotateCcw className="w-6 h-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-xl font-black text-slate-900 dark:text-slate-100">
                  سجل المراحل والتراجع (History / Undo)
                </h1>
                <span className="px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-[11px] font-black font-mono">
                  Ctrl+Z آمن وموثّق
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 max-w-2xl leading-relaxed">
                إرجاع أي موديل خطوة أو أكثر للخلف بأمان ذري كامل عند حدوث خطأ إدخال أو تحويل مبكر، مع حفظ نسخة كاملة دائمة (Snapshot) في سجل التراجعات وسجل المراقبة العام واسترداد خامات القماش/التغليف تلقائياً عند الحاجة.
              </p>
            </div>
          </div>

          {/* Tabs Switcher */}
          <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 p-1.5 rounded-xl shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('rollback')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
                activeTab === 'rollback'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              <RotateCcw className="w-4 h-4" />
              <span>التراجع عن مراحل الموديلات</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
                activeTab === 'history'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-700'
              }`}
            >
              <History className="w-4 h-4" />
              <span>سجل التراجعات السابقة</span>
              {logs.length > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-mono">
                  {logs.length}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* TAB 1: Rollback Models */}
      {activeTab === 'rollback' && (
        <div className="space-y-4">
          {/* Search & Filters Bar */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="بحث فوري بكود الموديل أو الاسم..."
                className="w-full pr-10 pl-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
              />
            </div>

            <div className="flex items-center gap-2">
              <Filter className="w-4 h-4 text-slate-400 shrink-0" />
              <select
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
              >
                <option value="all">كل المراحل الحالية ({activeModels.length})</option>
                {STAGE_ORDER.map((st) => (
                  <option key={st} value={st}>
                    {ALL_STAGE_LABELS[st]}
                  </option>
                ))}
              </select>
            </div>

            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
            >
              <option value="all">كل الأنواع / الجنس</option>
              {distinctTypes.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>

            <select
              value={sizeFilter}
              onChange={(e) => setSizeFilter(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
            >
              <option value="all">كل فئات المقاسات</option>
              {sizeDefs.map((sd) => (
                <option key={sd.id} value={sd.id}>
                  {sd.name}
                </option>
              ))}
            </select>
          </div>

          {/* Models Grid */}
          {filteredModels.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
              {filteredModels.map(({ model, stageKey, stageLabel, sizeCategoryName }) => {
                const canStepBack = stageKey !== 'design';
                return (
                  <div
                    key={model.id}
                    onClick={() => void openModelPreview(model)}
                    className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 hover:border-rose-400 dark:hover:border-rose-500/60 shadow-sm hover:shadow-md p-4 flex flex-col justify-between gap-3 transition cursor-pointer group"
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className="w-16 h-16 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 p-1 shrink-0 overflow-hidden flex items-center justify-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ZoomableImage
                          src={model.image}
                          alt={model.model_code}
                          downloadName={`${model.model_code}.jpg`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <h3 className="font-black text-sm text-slate-900 dark:text-slate-100 truncate font-mono">
                            {model.model_code}
                          </h3>
                          <ChevronLeft className="w-4 h-4 text-slate-400 group-hover:text-rose-600 dark:group-hover:text-rose-400 transition shrink-0" />
                        </div>
                        <p className="text-[11px] font-bold text-slate-600 dark:text-slate-400 truncate mt-0.5">
                          {model.model_type || 'بدون نوع محدد'}
                        </p>
                        {sizeCategoryName && (
                          <span className="inline-block mt-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-bold">
                            {sizeCategoryName}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-black border ${
                          canStepBack
                            ? 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <Layers className="w-3 h-3" />
                        {stageLabel}
                      </span>

                      <span
                        className={`text-[11px] font-black inline-flex items-center gap-1 ${
                          canStepBack ? 'text-rose-600 dark:text-rose-400 group-hover:underline' : 'text-slate-400'
                        }`}
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        {canStepBack ? 'تراجع / معاينة' : 'بداية المسار'}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-10 text-center text-slate-400 text-sm font-bold">
              لا توجد موديلات مطابقة لخيارات البحث والفلترة الحالية.
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Audit History */}
      {activeTab === 'history' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="p-5 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <History className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              <h2 className="font-black text-base text-slate-900 dark:text-slate-100">
                سجل عمليات التراجع الدائم (Audit History)
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-black font-mono">
                {logs.length}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={logsSearch}
                  onChange={(e) => setLogsSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadLogs(logsSearch.trim());
                  }}
                  placeholder="بحث بكود الموديل أو المنفّذ أو السبب..."
                  className="pr-9 pl-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs font-bold w-64 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadLogs(logsSearch.trim())}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black transition cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLogs ? 'animate-spin' : ''}`} />
                <span>تحديث</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="px-5 py-3.5">الموديل</th>
                  <th className="px-5 py-3.5">نطاق التراجع / القطعة</th>
                  <th className="px-5 py-3.5">الانتقال (من ⬅️ إلى)</th>
                  <th className="px-5 py-3.5">المنفّذ</th>
                  <th className="px-5 py-3.5 text-center">التاريخ والتوقيت</th>
                  <th className="px-5 py-3.5">سبب التراجع</th>
                  <th className="px-5 py-3.5 text-center">البيانات المتراجع عنها</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {isLoadingLogs ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-10 text-center text-slate-400 font-bold">
                      جارٍ تحميل سجل التراجعات...
                    </td>
                  </tr>
                ) : logs.length > 0 ? (
                  logs.map((row) => {
                    const counts = row.deleted_records_snapshot?.counts_summary || {};
                    const totalRecs = Object.values(counts).reduce(
                      (s: number, v: any) => s + (Number(v) || 0),
                      0
                    );
                    const isPieceScope =
                      row.scope === 'piece' || row.deleted_records_snapshot?.scope === 'piece';
                    const scopeBadgeLabel =
                      row.target_scope_label ||
                      row.deleted_records_snapshot?.target_scope_label ||
                      (isPieceScope
                        ? row.group_name
                          ? `${row.group_name} ← ${row.piece_name}`
                          : row.piece_name || 'قطعة محددة'
                        : 'الموديل بالكامل');
                    const fromDisplay = row.from_step_label || row.from_stage_label || row.from_stage;
                    const toDisplay = row.to_step_label || row.to_stage_label || row.to_stage;
                    return (
                      <tr key={row.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition">
                        <td className="px-5 py-3.5 font-black text-slate-900 dark:text-slate-100 font-mono text-sm">
                          {row.model_code}
                        </td>
                        <td className="px-5 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-black border ${
                              isPieceScope
                                ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                            }`}
                          >
                            {isPieceScope ? <GitBranch className="w-3 h-3 shrink-0" /> : <Layers className="w-3 h-3 shrink-0" />}
                            <span>{scopeBadgeLabel}</span>
                          </span>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="px-2.5 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 font-black text-[11px]">
                              {fromDisplay}
                            </span>
                            <ArrowLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-black text-[11px]">
                              {toDisplay}
                            </span>
                            {row.from_step_index != null && row.to_step_index != null && (
                              <span className="text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400">
                                (خطوة {row.from_step_index} ⬅️ {row.to_step_index})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 font-bold text-slate-800 dark:text-slate-200">
                          {row.performed_by || '—'}
                        </td>
                        <td className="px-5 py-3.5 text-center font-mono text-slate-600 dark:text-slate-400 font-bold">
                          {row.created_at}
                        </td>
                        <td className="px-5 py-3.5 text-slate-700 dark:text-slate-300 font-semibold max-w-sm">
                          {row.reason}
                        </td>
                        <td className="px-5 py-3.5 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              setSnapshotLog(row);
                              setShowRawJson(false);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] transition cursor-pointer whitespace-nowrap"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>عرض البيانات ({totalRecs} سجل)</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={7} className="px-5 py-10 text-center text-slate-400 font-bold">
                      لا توجد عمليات تراجع مسجلة حتى الآن.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL 1: Model Details & Stage Rollback */}
      {selectedModel && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/65 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => {
            if (!isRollingBack) {
              setSelectedModel(null);
              setPreview(null);
            }
          }}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl w-[96vw] sm:w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-12 h-12 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-1 shrink-0 overflow-hidden flex items-center justify-center">
                  <ZoomableImage
                    src={selectedModel.image}
                    alt={selectedModel.model_code}
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="min-w-0">
                  <h3 className="font-black text-base text-slate-900 dark:text-slate-100 truncate">
                    إرجاع مرحلة الموديل: <span className="font-mono">{selectedModel.model_code}</span>
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-slate-400 font-bold">
                    {selectedModel.model_type || 'ملابس جاهزة'}
                    {preview ? ` — المرحلة الحالية: ${preview.current_stage_label}` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isRollingBack}
                onClick={() => {
                  setSelectedModel(null);
                  setPreview(null);
                }}
                className="p-2 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto flex-1 space-y-5">
              {isLoadingPreview ? (
                <div className="py-12 text-center text-slate-500 dark:text-slate-400 text-sm font-bold">
                  جارٍ تحليل المسار الزمني وسجلات الموديل...
                </div>
              ) : previewError ? (
                <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-bold">
                  {previewError}
                </div>
              ) : preview ? (
                <>
                  {/* Rollback Scope Selector (قطعة محددة vs الموديل بالكامل) */}
                  {rollbackablePieces.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="font-black text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <GitBranch className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                        <span>نطاق التراجع (Rollback Scope)</span>
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => setRollbackScope('piece')}
                          className={`text-right p-3.5 rounded-2xl border-2 transition cursor-pointer ${
                            rollbackScope === 'piece'
                              ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 shadow-xs'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:border-slate-300 dark:hover:border-slate-600'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-xs sm:text-sm text-slate-900 dark:text-slate-100">
                              قطعة محددة (موصى به)
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-black font-mono">
                              {rollbackablePieces.length} قطعة
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 font-semibold mt-1">
                            إرجاع قطعة / جزء واحد فقط إلى خطوة سابقة دون المساس بباقي قطع الموديل.
                          </p>
                        </button>

                        <button
                          type="button"
                          onClick={() => setRollbackScope('model')}
                          className={`text-right p-3.5 rounded-2xl border-2 transition cursor-pointer ${
                            rollbackScope === 'model'
                              ? 'border-rose-600 bg-rose-50/70 dark:bg-rose-950/40 shadow-xs'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:border-slate-300 dark:hover:border-slate-600'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-black text-xs sm:text-sm text-slate-900 dark:text-slate-100">
                              الموديل بالكامل
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-black">
                              تراجع شامل
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-600 dark:text-slate-300 font-semibold mt-1">
                            إرجاع جميع قطع وسجلات الموديل معاً (بما فيها الرجوع للتصميم واسترداد القماش).
                          </p>
                        </button>
                      </div>
                    </div>
                  )}

                  {/* PIECE-LEVEL ROLLBACK PANEL */}
                  {rollbackScope === 'piece' && rollbackablePieces.length > 0 ? (
                    <div className="space-y-4">
                      {/* Grouped Piece Picker */}
                      <div className="space-y-2.5">
                        <h4 className="font-black text-xs text-slate-800 dark:text-slate-200">
                          اختر القطعة المحددة المراد التراجع بها:
                        </h4>
                        <div className="space-y-2.5">
                          {groupedRollbackablePieces.map((grp) => (
                            <div
                              key={grp.groupLabel}
                              className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-black text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                                  <Layers className="w-3.5 h-3.5 shrink-0" />
                                  <span>{grp.groupLabel}</span>
                                </span>
                                <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 font-mono">
                                  {grp.pieces.length} {grp.pieces.length === 1 ? 'قطعة' : 'قطع'}
                                </span>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {grp.pieces.map((pc) => {
                                  const isPicked = selectedPieceKey === pc.piece_key;
                                  return (
                                    <button
                                      key={pc.piece_key}
                                      type="button"
                                      onClick={() => handleSelectPiece(pc)}
                                      className={`text-right p-3 rounded-xl border-2 transition cursor-pointer ${
                                        isPicked
                                          ? 'border-indigo-600 bg-white dark:bg-slate-900 shadow-xs'
                                          : 'border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900/70 hover:border-indigo-300 dark:hover:border-indigo-500/60'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-black text-xs text-slate-900 dark:text-slate-100 truncate">
                                          {pc.group_name ? `${pc.group_name} ← ${pc.piece_name}` : pc.piece_name}
                                        </span>
                                        {pc.steps_count ? (
                                          <span className="font-mono text-[10px] font-black px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                                            {Math.min(pc.current_step_index || 1, pc.steps_count)}/{pc.steps_count}
                                          </span>
                                        ) : null}
                                      </div>
                                      <div className="flex flex-wrap items-center justify-between gap-1 mt-1.5">
                                        <span className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                                          الحالية: {pc.current_step_label}
                                        </span>
                                        {pc.can_rollback ? (
                                          <span className="text-[10px] font-black text-emerald-700 dark:text-emerald-400">
                                            قابل للتراجع
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-slate-400">
                                            <Lock className="w-3 h-3" />
                                            {pc.available_targets.length === 0 ? 'أول خطوة' : 'مقفل'}
                                          </span>
                                        )}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Selected Piece Steps Strip & Prior Targets */}
                      {selectedPieceObj && (
                        <div className="space-y-3">
                          {selectedPieceObj.steps.length > 0 && (
                            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 space-y-1.5">
                              <p className="text-[11px] font-black text-slate-700 dark:text-slate-200">
                                مسار خطوات «{selectedPieceObj.piece_name}»:
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                {selectedPieceObj.steps.map((st) => (
                                  <span
                                    key={st.step_index}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10px] font-bold ${
                                      st.is_current
                                        ? 'bg-indigo-600 text-white border-indigo-600 font-black'
                                        : st.is_completed
                                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                        : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                                    }`}
                                  >
                                    <span className="font-mono">#{st.step_index}</span>
                                    <span>{st.label}</span>
                                    {st.is_completed && <span>✓</span>}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}

                          {selectedPieceObj.available_targets.length === 0 ? (
                            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-center text-xs font-bold text-slate-500 dark:text-slate-400">
                              القطعة «{selectedPieceObj.piece_name}» حالياً في أول خطوة ولا توجد خطوة سابقة للتراجع إليها.
                            </div>
                          ) : (
                            <div className="space-y-2">
                              <h4 className="font-black text-xs text-slate-800 dark:text-slate-200">
                                اختر الخطوة / المرحلة المستهدفة للقطعة «{selectedPieceObj.piece_name}»:
                              </h4>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                                {selectedPieceObj.available_targets.map((opt) => {
                                  const tKey = getPieceTargetKey(opt);
                                  const isPicked = selectedPieceTargetKey === tKey && !opt.blocked_reason;
                                  const isBlocked = Boolean(opt.blocked_reason);
                                  return (
                                    <button
                                      key={tKey}
                                      type="button"
                                      disabled={isBlocked}
                                      onClick={() => setSelectedPieceTargetKey(tKey)}
                                      className={`text-right p-3.5 rounded-2xl border-2 transition ${
                                        isBlocked
                                          ? 'border-slate-200 dark:border-slate-800 bg-slate-100/80 dark:bg-slate-800/40 opacity-75 cursor-not-allowed'
                                          : isPicked
                                          ? 'border-rose-600 bg-rose-50/70 dark:bg-rose-950/40 shadow-xs cursor-pointer'
                                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:border-slate-300 dark:hover:border-slate-600 cursor-pointer'
                                      }`}
                                    >
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-black text-xs sm:text-sm text-slate-900 dark:text-slate-100">
                                          {opt.target_step_index != null ? `خطوة #${opt.target_step_index}: ` : ''}
                                          {opt.label}
                                        </span>
                                        <span
                                          className={`px-2 py-0.5 rounded-full text-[10px] font-black shrink-0 ${
                                            isBlocked
                                              ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                              : 'bg-indigo-600 text-white'
                                          }`}
                                        >
                                          {isBlocked
                                            ? 'مقفل'
                                            : `رجوع ${opt.steps_back} ${
                                                opt.steps_back === 1
                                                  ? 'خطوة'
                                                  : opt.steps_back === 2
                                                  ? 'خطوتين'
                                                  : 'خطوات'
                                              }`}
                                        </span>
                                      </div>
                                      {isBlocked ? (
                                        <p className="text-[11px] text-amber-800 dark:text-amber-300 font-bold mt-1.5 flex items-start gap-1">
                                          <Lock className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                          <span>{opt.blocked_reason}</span>
                                        </p>
                                      ) : (
                                        <p className="text-[11px] text-slate-600 dark:text-slate-300 font-bold mt-1">
                                          سجلات هذه القطعة المتأثرة:{' '}
                                          <strong className="text-rose-700 dark:text-rose-400 font-mono">
                                            {opt.impact.total_records}
                                          </strong>
                                        </p>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Piece-Level Impact Preview */}
                          {selectedPieceTargetObj && (
                            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border-2 border-amber-300 dark:border-amber-800/70 space-y-3">
                              <div className="flex items-start gap-2.5">
                                <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                                <div>
                                  <h5 className="font-black text-sm text-amber-950 dark:text-amber-200">
                                    معاينة تراجع قطعة محددة: «
                                    {selectedPieceObj.group_name
                                      ? `${selectedPieceObj.group_name} ← ${selectedPieceObj.piece_name}`
                                      : selectedPieceObj.piece_name}
                                    » ⬅️ «{selectedPieceTargetObj.label}»
                                  </h5>
                                  <p className="text-xs text-amber-900 dark:text-amber-300 font-semibold mt-0.5">
                                    سيتم التراجع عن سجلات وخطوة هذه القطعة فقط مع حفظ نسخة (Snapshot) دائمة — باقي قطع الموديل لن تتأثر نهائياً.
                                  </p>
                                </div>
                              </div>

                              {selectedPieceTargetObj.impact.items.length > 0 ? (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  {selectedPieceTargetObj.impact.items.map((item) => (
                                    <div
                                      key={item.key}
                                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 text-xs"
                                    >
                                      <span className="font-bold text-slate-800 dark:text-slate-200">{item.label}</span>
                                      <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 font-black font-mono">
                                        {item.count}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <p className="text-xs font-bold text-amber-900 dark:text-amber-200 bg-white/70 dark:bg-slate-900/70 rounded-xl px-3 py-2 border border-amber-200 dark:border-amber-800/60">
                                  لا توجد سجلات تشغيلية لاحقة ستمسح لهذه القطعة — سيتم إرجاع خطوة القطعة فقط إلى «{selectedPieceTargetObj.label}».
                                </p>
                              )}
                            </div>
                          )}

                          {/* Mandatory Reason for Piece Rollback */}
                          {selectedPieceTargetObj && (
                            <div className="space-y-1.5">
                              <label className="block text-xs font-black text-slate-800 dark:text-slate-200">
                                سبب التراجع (إجباري — يُسجّل باسم القطعة في سجل التراجعات وسجل المراقبة) *
                              </label>
                              <textarea
                                rows={3}
                                value={rollbackReason}
                                onChange={(e) => setRollbackReason(e.target.value)}
                                placeholder={`مثال: تم إدخال قطعة «${selectedPieceObj.piece_name}» بالخطأ للمرحلة التالية قبل مراجعة العدد...`}
                                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs font-bold focus:ring-2 focus:ring-rose-500 focus:outline-hidden"
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {/* FULL-MODEL ROLLBACK PANEL (Existing Backwards-Compatible Flow) */}
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <h4 className="font-black text-xs text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                            <Clock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                            <span>المسار الزمني للمراحل التي مر بها الموديل</span>
                          </h4>
                          <span className="px-3 py-1 rounded-full bg-indigo-600 text-white text-[11px] font-black">
                            المرحلة الحالية: {preview.current_stage_label}
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                          {preview.timeline.map((step) => (
                            <div
                              key={step.stage}
                              className={`px-3 py-2 rounded-xl border text-xs ${
                                step.is_current
                                  ? 'bg-indigo-600 text-white border-indigo-700 font-black shadow-xs'
                                  : 'bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-700 font-bold'
                              }`}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-[10px] opacity-80">#{step.order + 1}</span>
                                <span>{step.label}</span>
                              </div>
                              <div
                                className={`text-[10px] mt-0.5 ${
                                  step.is_current ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {step.summary}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Custom Dynamic Routing Pieces Positions */}
                      {preview.routing_mode === 'custom' &&
                        Array.isArray(preview.routing_pieces) &&
                        preview.routing_pieces.length > 0 && (
                          <div className="p-3.5 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/60 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-black text-indigo-900 dark:text-indigo-200">
                                🔀 موقف قطع خط السير الديناميكي حالياً ({preview.routing_pieces.length} قطعة)
                              </span>
                              <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                                يتم الاحتفاظ بمخطط خط السير وإعادة ضبط خطوة كل قطعة بدقة
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {preview.routing_pieces.map((rp) => (
                                <span
                                  key={rp.piece_id}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-bold text-slate-800 dark:text-slate-200"
                                >
                                  <span className="font-black text-indigo-700 dark:text-indigo-300">
                                    {rp.group_name ? `${rp.group_name} / ` : ''}
                                    {rp.piece_name}
                                  </span>
                                  <span>• {rp.current_step_label}</span>
                                  <span className="font-mono text-[10px] text-slate-500">
                                    ({Math.min(rp.current_step_index, rp.steps_count)}/{rp.steps_count})
                                  </span>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}

                      {/* Available Target Stages */}
                      {preview.available_targets.length === 0 ? (
                        <div className="p-5 rounded-2xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-center space-y-1">
                          <CheckCircle2 className="w-7 h-7 text-slate-400 mx-auto" />
                          <p className="text-sm font-black text-slate-700 dark:text-slate-200">
                            الموديل حالياً في أول مرحلة (مرحلة التصميم)
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            لا توجد مراحل سابقة للتراجع إليها.
                          </p>
                        </div>
                      ) : (
                        <>
                          <div className="space-y-2.5">
                            <h4 className="font-black text-xs text-slate-800 dark:text-slate-200">
                              اختر المرحلة المستهدفة للرجوع إليها:
                            </h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                              {preview.available_targets.map((opt) => {
                                const isSelected = selectedTargetStage === opt.stage;
                                return (
                                  <button
                                    key={opt.stage}
                                    type="button"
                                    onClick={() => setSelectedTargetStage(opt.stage)}
                                    className={`text-right p-3.5 rounded-2xl border-2 transition cursor-pointer ${
                                      isSelected
                                        ? 'border-rose-600 bg-rose-50/70 dark:bg-rose-950/40 shadow-xs'
                                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 hover:border-slate-300 dark:hover:border-slate-600'
                                    }`}
                                  >
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="font-black text-sm text-slate-900 dark:text-slate-100">
                                        {opt.label}
                                      </span>
                                      <span className="px-2 py-0.5 rounded-full bg-indigo-600 text-white text-[10px] font-black">
                                        رجوع {opt.steps_back}{' '}
                                        {opt.steps_back === 1
                                          ? 'خطوة'
                                          : opt.steps_back === 2
                                            ? 'خطوتين'
                                            : 'خطوات'}
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-slate-600 dark:text-slate-300 font-bold mt-1">
                                      سجلات سيتم التراجع عنها: <strong className="text-rose-700 dark:text-rose-400 font-mono">{opt.impact.total_records}</strong>
                                    </p>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Warning Impact Preview */}
                          {selectedTargetObj && (
                            <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border-2 border-amber-300 dark:border-amber-800/70 space-y-3">
                              <div className="flex items-start gap-2.5">
                                <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                                <div>
                                  <h5 className="font-black text-sm text-amber-950 dark:text-amber-200">
                                    معاينة تحذيرية قبل التنفيذ: الرجوع إلى «{selectedTargetObj.label}»
                                  </h5>
                                  <p className="text-xs text-amber-900 dark:text-amber-300 font-semibold mt-0.5">
                                    سيتم حفظ نسخة كاملة (Snapshot) من جميع البيانات التالية في الأرشيف الدائم وسجل المراقبة قبل مسح السجلات التشغيلية للمراحل اللاحقة:
                                  </p>
                                </div>
                              </div>

                              {selectedTargetObj.impact.items.length > 0 ? (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  {selectedTargetObj.impact.items.map((item) => (
                                    <div
                                      key={item.key}
                                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/60 text-xs"
                                    >
                                      <span className="font-bold text-slate-800 dark:text-slate-200">{item.label}</span>
                                      <span className="px-2 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 font-black font-mono">
                                        {item.count}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              ) : (
                                <p className="text-xs font-bold text-amber-900 dark:text-amber-200 bg-white/70 dark:bg-slate-900/70 rounded-xl px-3 py-2 border border-amber-200 dark:border-amber-800/60">
                                  لا توجد سجلات تشغيلية لاحقة ستمسح — سيتم إرجاع حالة الموديل ومراحله فقط إلى «{selectedTargetObj.label}».
                                </p>
                              )}

                              {selectedTargetObj.impact.fabric_refunds.length > 0 && (
                                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800/60 text-xs text-emerald-950 dark:text-emerald-200 space-y-1">
                                  <p className="font-black">
                                    ♻️ سيتم استرداد كميات القماش التالية بأمان إلى مخزن القماش:
                                  </p>
                                  <ul className="list-disc pr-5 space-y-0.5 font-bold">
                                    {selectedTargetObj.impact.fabric_refunds.map((f, idx) => (
                                      <li key={idx}>
                                        {f.fabric_name} — {f.color_name} ({f.color_code}):{' '}
                                        <span className="font-mono">
                                          +{f.quantity} {f.unit}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}

                              {selectedTargetObj.impact.packaging_material_refunds.length > 0 && (
                                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800/60 text-xs text-emerald-950 dark:text-emerald-200 space-y-1">
                                  <p className="font-black">
                                    ♻️ سيتم استرداد خامات التغليف التالية بأمان إلى المخزن:
                                  </p>
                                  <ul className="list-disc pr-5 space-y-0.5 font-bold">
                                    {selectedTargetObj.impact.packaging_material_refunds.map((p, idx) => (
                                      <li key={idx}>
                                        {p.material_name} ({p.size_label}):{' '}
                                        <span className="font-mono">
                                          +{p.quantity} {p.unit}
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          )}

                          {/* Mandatory Reason */}
                          <div className="space-y-1.5">
                            <label className="block text-xs font-black text-slate-800 dark:text-slate-200">
                              سبب التراجع (إجباري — يُسجّل في سجل التراجعات وسجل المراقبة) *
                            </label>
                            <textarea
                              rows={3}
                              value={rollbackReason}
                              onChange={(e) => setRollbackReason(e.target.value)}
                              placeholder="مثال: تم تحويل الموديل للمكن بالخطأ قبل إتمام تعديل أعداد الفرز بعد الطباعة..."
                              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 text-xs font-bold focus:ring-2 focus:ring-rose-500 focus:outline-hidden"
                            />
                          </div>
                        </>
                      )}
                    </>
                  )}
                </>
              ) : null}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                disabled={isRollingBack}
                onClick={() => {
                  setSelectedModel(null);
                  setPreview(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-black transition cursor-pointer"
              >
                إغلاق
              </button>
              {preview &&
                ((rollbackScope === 'piece' && selectedPieceObj && selectedPieceTargetObj) ||
                  (rollbackScope === 'model' && preview.available_targets.length > 0)) && (
                  <button
                    type="button"
                    disabled={!canSubmitRollback}
                    onClick={() => void handleConfirmRollback()}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-black shadow-sm transition cursor-pointer"
                  >
                    <RotateCcw className={`w-4 h-4 ${isRollingBack ? 'animate-spin' : ''}`} />
                    <span>
                      {isRollingBack
                        ? 'جارٍ تنفيذ التراجع الذري...'
                        : rollbackScope === 'piece' && selectedPieceObj && selectedPieceTargetObj
                        ? `تأكيد تراجع «${selectedPieceObj.piece_name}» إلى «${selectedPieceTargetObj.label}»`
                        : `تأكيد التراجع إلى «${selectedTargetObj?.label || ''}»`}
                    </span>
                  </button>
                )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: Permanent Snapshot Viewer */}
      {snapshotLog && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/65 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={() => setSnapshotLog(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl w-[96vw] sm:w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-in fade-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/80 flex items-center justify-between gap-3 shrink-0">
              <div>
                <h3 className="font-black text-base text-slate-900 dark:text-slate-100">
                  البيانات المتراجع عنها (Snapshot) — موديل{' '}
                  <span className="font-mono">{snapshotLog.model_code}</span>
                  {(snapshotLog.scope === 'piece' || snapshotLog.deleted_records_snapshot?.scope === 'piece') && (
                    <span className="ms-2 inline-flex items-center px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 text-xs font-black">
                      قطعة: {snapshotLog.target_scope_label || snapshotLog.piece_name || 'قطعة محددة'}
                    </span>
                  )}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 font-bold mt-0.5">
                  من «{snapshotLog.from_step_label || snapshotLog.from_stage_label}» ⬅️ إلى «{snapshotLog.to_step_label || snapshotLog.to_stage_label}» • بواسطة{' '}
                  {snapshotLog.performed_by} • <span className="font-mono">{snapshotLog.created_at}</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowRawJson((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-black cursor-pointer"
                >
                  <FileJson className="w-3.5 h-3.5" />
                  <span>{showRawJson ? 'عرض منسّق' : 'عرض JSON كامل'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSnapshotLog(null)}
                  className="p-2 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-950 dark:text-amber-200 font-bold">
                سبب التراجع: {snapshotLog.reason}
              </div>

              {showRawJson ? (
                <pre
                  dir="ltr"
                  className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-emerald-300 font-mono text-[11px] overflow-x-auto leading-relaxed"
                >
                  {JSON.stringify(snapshotLog.deleted_records_snapshot, null, 2)}
                </pre>
              ) : (
                <div className="space-y-4">
                  {/* Counts summary */}
                  {snapshotLog.deleted_records_snapshot?.counts_summary && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {Object.entries(snapshotLog.deleted_records_snapshot.counts_summary).map(
                        ([key, count]) => {
                          const labels: Record<string, string> = {
                            cutting_records: 'سجلات القص',
                            qc_records: 'سجلات الفرز',
                            print_dispatches: 'إرساليات المطابع',
                            sewing_dispatches: 'إرساليات المكن',
                            finishing_records: 'سجلات التشطيب',
                            assembly_stage_records: 'سجلات الأسمبلي',
                            packaging_requirements: 'متطلبات التغليف',
                            workshop_evaluations: 'تقييمات الورش'
                          };
                          return (
                            <div
                              key={key}
                              className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 flex items-center justify-between"
                            >
                              <span className="font-bold text-slate-600 dark:text-slate-300">{labels[key] || key}</span>
                              <span className="font-black font-mono text-slate-900 dark:text-slate-100">
                                {Number(count) || 0}
                              </span>
                            </div>
                          );
                        }
                      )}
                    </div>
                  )}

                  {/* Custom Routing Step Resets Snapshot */}
                  {Array.isArray(snapshotLog.deleted_records_snapshot?.routing_pieces_rollback) &&
                    snapshotLog.deleted_records_snapshot.routing_pieces_rollback.length > 0 && (
                      <div className="p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/35 border border-indigo-200 dark:border-indigo-800/60 space-y-1.5">
                        <h4 className="font-black text-indigo-900 dark:text-indigo-200">
                          🔀 إعادة ضبط خطوات قطع خط السير الديناميكي:
                        </h4>
                        <div className="flex flex-wrap gap-1.5">
                          {snapshotLog.deleted_records_snapshot.routing_pieces_rollback.map(
                            (entry: any, idx: number) => (
                              <span
                                key={idx}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-bold text-slate-800 dark:text-slate-200"
                              >
                                <span className="font-black text-indigo-700 dark:text-indigo-300">
                                  {entry.piece_name}
                                </span>
                                <span className="font-mono">
                                  خطوة {entry.previous_step_index} ⬅️ {entry.new_step_index}
                                </span>
                                <span className="text-slate-500">({entry.new_step_label})</span>
                              </span>
                            )
                          )}
                        </div>
                      </div>
                    )}

                  {/* Fabric Refunds */}
                  {Array.isArray(snapshotLog.deleted_records_snapshot?.fabric_refunds) &&
                    snapshotLog.deleted_records_snapshot.fabric_refunds.length > 0 && (
                      <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                        <h4 className="font-black text-emerald-900 dark:text-emerald-200">القماش المسترد للمخزن:</h4>
                        <ul className="list-disc pr-5 space-y-0.5 font-bold text-emerald-800 dark:text-emerald-300">
                          {snapshotLog.deleted_records_snapshot.fabric_refunds.map((f: any, idx: number) => (
                            <li key={idx}>
                              {f.fabric_name} — {f.color_name} ({f.color_code}): +{f.quantity} {f.unit}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                  {/* Detailed arrays */}
                  {[
                    { key: 'cutting_records', title: 'سجلات القص المتراجع عنها' },
                    { key: 'qc_records', title: 'سجلات الفرز والعد المتراجع عنها' },
                    { key: 'print_dispatches', title: 'إرساليات المطابع المتراجع عنها' },
                    { key: 'sewing_dispatches', title: 'إرساليات ورش المكن المتراجع عنها' },
                    { key: 'finishing_records', title: 'سجلات التشطيب المتراجع عنها' },
                    { key: 'assembly_stage_records', title: 'سجلات الأسمبلي المتراجع عنها' },
                    { key: 'workshop_evaluations', title: 'تقييمات الورش المتراجع عنها' }
                  ].map(({ key, title }) => {
                    const arr = snapshotLog.deleted_records_snapshot?.[key];
                    if (!Array.isArray(arr) || arr.length === 0) return null;
                    return (
                      <div key={key} className="border border-slate-200 dark:border-slate-700 rounded-2xl overflow-hidden">
                        <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-800/80 font-black text-slate-800 dark:text-slate-100 flex items-center justify-between border-b border-slate-200 dark:border-slate-700">
                          <span>{title}</span>
                          <span className="font-mono text-slate-600 dark:text-slate-300">{arr.length}</span>
                        </div>
                        <div className="p-3 space-y-2 bg-white dark:bg-slate-900 max-h-56 overflow-y-auto">
                          {arr.map((entry: any, idx: number) => (
                            <div
                              key={idx}
                              className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 font-mono text-[11px] text-slate-800 dark:text-slate-200 break-words"
                              dir="ltr"
                            >
                              {JSON.stringify(entry)}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
