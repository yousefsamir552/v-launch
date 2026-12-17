import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { api } from '../api/client';
import {
  Printer,
  Shirt,
  Sparkles,
  Flame,
  Package,
  PackageCheck,
  Search,
  FileSpreadsheet,
  AlertTriangle,
  Camera,
  CreditCard,
  ArrowUpLeft,
  FileText,
  X,
  CheckCircle2,
  Clock,
  Layers,
  Tag,
  ImageOff,
  Loader2,
  Wrench,
  Calendar,
  GitBranch
} from 'lucide-react';
import {
  AssemblyStageRecord,
  DesignModel,
  DozenProductionRunItem,
  DozenReadyModel,
  DozensDashboardResponse,
  FinishingRecord,
  GarmentPart,
  ModelRoutingGroup,
  ModelRoutingPieceSummary,
  PART_EMOJI,
  PART_STAGE_LABELS,
  PartStage,
  PrintDispatch,
  ReadinessStageKey,
  SewingDispatch,
  getPartLabel
} from '../types';
import { finishedSetsOf, photographyOutstandingOf, stageRank } from '../utils/completedModels';
import { QCPartStageCounts, qcPartStageCounts } from '../utils/qcStageCounts';
import { ZoomableImage } from './ZoomableImage';
import { exportCsv, datedFileName, CsvValue } from '../utils/exportExcel';
import { toLatinDigits } from '../utils/latinDigits';
import { ViewModeToggle, usePersistedViewMode } from './ViewModeToggle';
import { ExportPrintMenu, ExportPrintMenuItem } from './ExportPrintMenu';
import {
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  safeImageSrc
} from '../utils/printShared';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import {
  AdvancedFilterFunnelButton,
  AdvancedFilterFunnelPanel,
  AdvancedFunnelFilterState,
  EMPTY_ADVANCED_FUNNEL_STATE,
  countActiveAdvancedFilters,
  matchesAdvancedFunnelFilter
} from './AdvancedFilterFunnel';
import { buildPieceFilterOptions } from './OperationsLogFilterBar';
import {
  ModelRoutingCompactCardStrip,
  ModelRoutingTrackerModal
} from './ModelRoutingLiveTrackerSection';

type ReadinessBucket = 'ready' | 'in_progress' | 'completed';
type ReadinessSortKey = 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc' | 'newest' | 'oldest';
type GenderBucket = 'boys' | 'girls' | 'other';
type UnitKind = 'routing_piece' | 'routing_group' | 'legacy_part' | 'model_set';
type UnitTone = 'shirt' | 'pants' | 'jacket' | 'custom' | 'set';
type PhotoCardFilter =
  | 'all'
  | 'no_photo'
  | 'has_photo'
  | 'no_card'
  | 'has_card'
  | 'both_done';

const READINESS_SORT_OPTIONS: { value: ReadinessSortKey; label: string }[] = [
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'العدد (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'العدد (الأقل أولاً)' },
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' }
];

interface StageConfig {
  key: ReadinessStageKey;
  label: string;
  facilityLabel: string;
  fullTitle: string;
  precedingLabel: string;
  actionLabel: string;
  targetTab: string;
  targetPerm: string;
  accentBg: string;
  accentText: string;
  accentBadge: string;
  icon: React.ComponentType<{ className?: string }>;
  targetPartStage: PartStage;
}

const STAGE_CONFIGS: Record<ReadinessStageKey, StageConfig> = {
  print: {
    key: 'print',
    label: 'المطابع',
    facilityLabel: 'المطبعة',
    fullTitle: 'جاهزية الموديلات — قسم المطابع',
    precedingLabel: 'العد قبل الطباعة',
    actionLabel: 'إرسال للمطبعة',
    targetTab: 'printing',
    targetPerm: 'printing',
    accentBg: 'bg-teal-600',
    accentText: 'text-teal-700 dark:text-teal-300',
    accentBadge:
      'bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-800/60',
    icon: Printer,
    targetPartStage: 'printing'
  },
  sewing: {
    key: 'sewing',
    label: 'المكن',
    facilityLabel: 'ورشة المكن',
    fullTitle: 'جاهزية الموديلات — قسم المكن',
    precedingLabel: 'العد بعد الطباعة / تخطي الطباعة',
    actionLabel: 'إرسال للمكن',
    targetTab: 'sewing',
    targetPerm: 'sewing',
    accentBg: 'bg-emerald-600',
    accentText: 'text-emerald-700 dark:text-emerald-300',
    accentBadge:
      'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60',
    icon: Shirt,
    targetPartStage: 'sewing'
  },
  finishing: {
    key: 'finishing',
    label: 'التشطيب',
    facilityLabel: 'ورشة التشطيب',
    fullTitle: 'جاهزية الموديلات — قسم التشطيب',
    precedingLabel: 'العد بعد المكن',
    actionLabel: 'إدخال للتشطيب',
    targetTab: 'assembly_packaging',
    targetPerm: 'assembly_packaging',
    accentBg: 'bg-purple-600',
    accentText: 'text-purple-700 dark:text-purple-300',
    accentBadge:
      'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60',
    icon: Sparkles,
    targetPartStage: 'finishing'
  },
  ironing: {
    key: 'ironing',
    label: 'المكواة',
    facilityLabel: 'ورشة المكواة',
    fullTitle: 'جاهزية الموديلات — قسم المكواة',
    precedingLabel: 'التشطيب',
    actionLabel: 'إدخال للمكواة',
    targetTab: 'assembly_packaging',
    targetPerm: 'assembly_packaging',
    accentBg: 'bg-rose-600',
    accentText: 'text-rose-700 dark:text-rose-300',
    accentBadge:
      'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60',
    icon: Flame,
    targetPartStage: 'ironing'
  },
  packaging: {
    key: 'packaging',
    label: 'التغليف',
    facilityLabel: 'جهة التغليف',
    fullTitle: 'جاهزية الموديلات — قسم التغليف',
    precedingLabel: 'المكواة (اكتمال جميع القطع)',
    actionLabel: 'إدخال للتغليف',
    targetTab: 'assembly_packaging',
    targetPerm: 'assembly_packaging',
    accentBg: 'bg-orange-600',
    accentText: 'text-orange-700 dark:text-orange-300',
    accentBadge:
      'bg-orange-50 dark:bg-orange-950/40 text-orange-800 dark:text-orange-300 border-orange-200 dark:border-orange-800/60',
    icon: Package,
    targetPartStage: 'packaging'
  },
  dest: {
    key: 'dest',
    label: 'الدَست',
    facilityLabel: 'جهة الدَست',
    fullTitle: 'جاهزية الموديلات — قسم الدَست',
    precedingLabel: 'التعبئة والتغليف',
    actionLabel: 'إدخال للدَست',
    targetTab: 'assembly_packaging',
    targetPerm: 'assembly_packaging',
    accentBg: 'bg-indigo-600',
    accentText: 'text-indigo-700 dark:text-[#8ab4f8]',
    accentBadge:
      'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-800 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/40',
    icon: PackageCheck,
    targetPartStage: 'dest'
  }
};

const GIRLS_TOKENS = ['بنات', 'بناتي', 'حريمي', 'نسائي'];
const BOYS_TOKENS = ['ولاد', 'أولاد', 'اولاد', 'ولادي', 'رجالي', 'شبابي'];

const fmtNum = (n: number): string => toLatinDigits(Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US'));
const fmtDate = (raw?: string | null): string => {
  const s = toLatinDigits(String(raw || '').trim());
  return s ? s.slice(0, 10) : '';
};

function classifyGender(modelType?: string, sizeCategoryName?: string): GenderBucket {
  const combined = `${modelType || ''} ${sizeCategoryName || ''}`.trim();
  if (!combined) return 'boys';
  if (GIRLS_TOKENS.some((tok) => combined.includes(tok))) return 'girls';
  if (BOYS_TOKENS.some((tok) => combined.includes(tok))) return 'boys';
  return 'other';
}

function genderLabel(g: GenderBucket): string {
  if (g === 'girls') return 'بناتي';
  if (g === 'boys') return 'ولادي';
  return 'أخرى';
}

function inferPartFromText(text?: string | null): GarmentPart | null {
  const v = String(text || '').trim().toLowerCase();
  if (!v) return null;
  if (
    v === 'shirt' ||
    v.includes('تيشرت') ||
    v.includes('تيشيرت') ||
    v.includes('توب') ||
    v.includes('قميص') ||
    v.includes('بلوز') ||
    v.includes('صدر') ||
    v.includes('ظهر') ||
    v.includes('كم')
  ) {
    return 'shirt';
  }
  if (
    v === 'pants' ||
    v.includes('بنطلون') ||
    v.includes('بنطال') ||
    v.includes('شورت') ||
    v.includes('ليجن') ||
    v.includes('بانتس')
  ) {
    return 'pants';
  }
  if (
    v === 'jacket' ||
    v.includes('جاكيت') ||
    v.includes('سويت') ||
    v.includes('هودي') ||
    v.includes('فيست')
  ) {
    return 'jacket';
  }
  if (v === 'single' || v.includes('قطعة واحدة') || v.includes('فستان') || v.includes('سالوبيت')) {
    return 'single';
  }
  return null;
}

function resolveUnitTone(unitKind: UnitKind, partKey: GarmentPart | null): UnitTone {
  if (unitKind === 'model_set') return 'set';
  if (partKey === 'shirt') return 'shirt';
  if (partKey === 'pants') return 'pants';
  if (partKey === 'jacket') return 'jacket';
  return 'custom';
}

function resolveUnitEmoji(unitKind: UnitKind, partKey: GarmentPart | null): string {
  if (unitKind === 'model_set') return '📦';
  if (partKey) return PART_EMOJI[partKey] || '🧩';
  return '🧩';
}

function unitPillClasses(tone: UnitTone): string {
  switch (tone) {
    case 'shirt':
      return 'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-800 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/40';
    case 'pants':
      return 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-700/60';
    case 'jacket':
      return 'bg-purple-50 dark:bg-purple-950/50 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-700/60';
    case 'set':
      return 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700/60';
    default:
      return 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-700/60';
  }
}

function formatCustomPieceLabel(piece: ModelRoutingPieceSummary): string {
  const pName = String(piece.name || '').trim();
  const gName = String(piece.group_name || '').trim();
  if (piece.group_id != null && gName && gName !== pName) {
    return `${pName} — من ${gName}`;
  }
  return pName || 'قطعة';
}

function customStageRank(sk?: string | null): number {
  if (!sk) return 0;
  if (sk === 'completed') return 99;
  if (sk === 'dozens') return stageRank('dest');
  return stageRank(sk as PartStage);
}

function customStageLabel(sk?: string | null): string {
  if (!sk) return '';
  if (sk === 'completed') return 'مكتمل الإنتاج';
  if (sk === 'dozens') return 'الدَست';
  return PART_STAGE_LABELS[sk as PartStage] || sk;
}

const isPrintDispatchReceived = (d: PrintDispatch): boolean =>
  d.status === 'تم الاستلام بالمصنع' || (d.status as string) === 'تم الاستلام';

const isPrintDispatchOpen = (d: PrintDispatch): boolean => !isPrintDispatchReceived(d);

const isSewingDispatchReceived = (d: SewingDispatch): boolean => d.status === 'تم الاستلام';

const isSewingDispatchOpen = (d: SewingDispatch): boolean => !isSewingDispatchReceived(d);

const isFinishingRecordDone = (r: FinishingRecord): boolean =>
  Boolean(r.is_received) || Boolean(r.actual_exit_date) || r.status === 'تم الاستلام';

const isFinishingRecordOpen = (r: FinishingRecord): boolean => !isFinishingRecordDone(r);

const isAssemblyRecordDone = (r: AssemblyStageRecord): boolean =>
  Boolean(r.is_completed) || Boolean(r.actual_exit_date) || r.status === 'مكتملة';

const isAssemblyRecordOpen = (r: AssemblyStageRecord): boolean => !isAssemblyRecordDone(r);

const dispatchEffectiveReceived = (d: {
  received_pieces?: number;
  pieces_count?: number;
  status?: string;
}): number => {
  const rec = Number(d.received_pieces || 0);
  if (rec > 0) return rec;
  if (d.status === 'تم الاستلام' || d.status === 'تم الاستلام بالمصنع') {
    return Number(d.pieces_count || 0);
  }
  return 0;
};

const latestDateOf = (dates: (string | null | undefined)[]): string => {
  const cleaned = dates.map((d) => fmtDate(d)).filter(Boolean);
  if (cleaned.length === 0) return '';
  return cleaned.sort().reverse()[0];
};

const earliestDateOf = (dates: (string | null | undefined)[]): string => {
  const cleaned = dates.map((d) => fmtDate(d)).filter(Boolean);
  if (cleaned.length === 0) return '';
  return cleaned.sort()[0];
};

const pieceHasStageInRouting = (piece: ModelRoutingPieceSummary, stageKey: string): boolean => {
  if (Array.isArray(piece.stage_keys) && piece.stage_keys.length > 0) {
    return piece.stage_keys.includes(stageKey as any);
  }
  if (Array.isArray(piece.steps) && piece.steps.length > 0) {
    return piece.steps.some((s) => s.stage_key === stageKey);
  }
  return piece.current_stage_key === stageKey;
};

const pieceHasFutureStageStep = (piece: ModelRoutingPieceSummary, stageKey: string): boolean => {
  if (piece.is_completed || piece.current_stage_key === 'completed') return false;
  const steps = piece.steps || [];
  if (steps.length === 0) return false;
  const curIdx = Number(piece.current_step_index || 1);
  return steps.some((s) => Number(s.step_index) > curIdx && s.stage_key === stageKey);
};

interface PieceQcDetail {
  actualCut: number;
  counts: QCPartStageCounts;
  hasBeforePrintQc: boolean;
  hasAfterPrintQc: boolean;
}

interface ReadinessCardItem {
  cardKey: string;
  model: DesignModel;
  unitKind: UnitKind;
  unitLabel: string;
  unitShortName: string;
  unitParentGroupName?: string;
  subPieceNames: string[];
  unitEmoji: string;
  unitTone: UnitTone;
  unitSortOrder: number;
  partKey: GarmentPart | null;
  routingPieceId?: number | null;
  routingGroupId?: number | null;
  pieceFilterValues: string[];
  quantity: number;
  setsCount: number;
  colors: string[];
  sizes: string[];
  sizeCategoryName: string;
  gender: GenderBucket;
  pieceDefects: number;
  destShortage: number;
  photoShortage: number;
  photoOutstanding: number;
  hasIssue: boolean;
  pieceNotes: string;
  photoStatus: 'done' | 'sent' | 'none';
  cardStatus: 'done' | 'sent' | 'none';
  photoSentQty: number;
  photoReceivedQty: number;
  /** Strictly stage- & piece-scoped workshops/vendors (empty on 'ready'). */
  stageVendors: string[];
  expectedDate: string;
  receivedDate: string;
  currentStageBadge?: string;
  dozenSummaryNote?: string;
  qcDetail?: PieceQcDetail;
}

interface ModelReadinessViewProps {
  stage: ReadinessStageKey;
  onNavigate: (tab: string, modelId?: string) => void;
}

const PART_SORT_ORDER: Record<GarmentPart, number> = {
  shirt: 0,
  pants: 1,
  jacket: 2,
  single: 3
};

export const ModelReadinessView: React.FC<ModelReadinessViewProps> = ({ stage, onNavigate }) => {
  const {
    models,
    factories,
    sizeDefs,
    cuttingRecords,
    qcRecords,
    printDispatches,
    sewingDispatches,
    finishingRecords,
    assemblyStageRecords,
    packagingRequirements,
    modelSecondaryRequirements,
    getModelParts,
    getPartStages,
    getModelColorList,
    getModelSizeList,
    normalizePartKey,
    hasPermission,
    hasAssemblyPackagingAccess,
    canAccessDozensPacking,
    canViewPreviousModels,
    canConfirmAccessoriesReady,
    toggleModelAccessoriesReady,
    ensureArchivedModelsLoaded,
    isArchivedLoaded,
    isLoadingArchived,
    archivedModelsCount,
    globalSettings,
    logAction,
    addFlashMessage
  } = useApp();

  const canSeePrevious = canViewPreviousModels();
  const allowConfirmAccessories = canConfirmAccessoriesReady();
  const [viewMode, setViewMode] = usePersistedViewMode('model_readiness', 'cards');
  const allowDozensApi = canAccessDozensPacking();
  const cfg = STAGE_CONFIGS[stage];
  const StageIcon = cfg.icon;
  const isModelSetStage = stage === 'packaging' || stage === 'dest';

  // 3-state segmented switcher (defaults to 'ready' whenever stage changes)
  const [bucket, setBucket] = useState<ReadinessBucket>('ready');
  const effectiveBucket: ReadinessBucket =
    bucket === 'completed' && !canSeePrevious ? 'ready' : bucket;
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<ReadinessSortKey>('code_asc');
  const [genderFilter, setGenderFilter] = useState<'all' | GenderBucket>('all');
  const [sizeCategoryFilter, setSizeCategoryFilter] = useState<string>('all');
  const [issuesOnly, setIssuesOnly] = useState<boolean>(false);
  const [photoCardFilter, setPhotoCardFilter] = useState<PhotoCardFilter>('all');
  const [funnelOpen, setFunnelOpen] = useState<boolean>(false);
  const [funnelFilter, setFunnelFilter] = useState<AdvancedFunnelFilterState>(
    EMPTY_ADVANCED_FUNNEL_STATE
  );
  const [togglingAccModelId, setTogglingAccModelId] = useState<string | null>(null);
  const [routingTrackerModel, setRoutingTrackerModel] = useState<DesignModel | null>(null);
  const [dozensDashboard, setDozensDashboard] = useState<DozensDashboardResponse | null>(null);

  // Reset bucket & stage-scoped filters whenever stage changes
  useEffect(() => {
    setBucket('ready');
    setFunnelFilter((prev) => ({ ...prev, facility: 'all', piece: 'all' }));
  }, [stage]);

  // Clear workshop filter automatically whenever entering "جاهزة للدخول" (ready)
  useEffect(() => {
    if (effectiveBucket === 'ready' && funnelFilter.facility && funnelFilter.facility !== 'all') {
      setFunnelFilter((prev) => ({ ...prev, facility: 'all' }));
    }
  }, [effectiveBucket, funnelFilter.facility]);

  // Hydrate archived models (>30 days) automatically when opening "تم الانتهاء منها"
  useEffect(() => {
    if (effectiveBucket === 'completed' && !isArchivedLoaded) {
      void ensureArchivedModelsLoaded();
    }
  }, [effectiveBucket, isArchivedLoaded, ensureArchivedModelsLoaded]);

  // Load DozenProductionRun state when viewing 'dest' stage
  useEffect(() => {
    if (stage !== 'dest' || !allowDozensApi) {
      setDozensDashboard(null);
      return;
    }
    let cancelled = false;
    api
      .getDozens()
      .then((res) => {
        if (!cancelled && res && typeof res === 'object') {
          setDozensDashboard(res);
        }
      })
      .catch(() => {
        if (!cancelled) setDozensDashboard(null);
      });
    return () => {
      cancelled = true;
    };
  }, [stage, allowDozensApi, models.length]);

  // Pre-index records by model_id & classify every independent piece/unit into ready / in_progress / completed
  const indexed = useMemo(() => {
    const activeModels = models.filter((m) => !m.is_deleted);

    const printsByModel = new Map<string, PrintDispatch[]>();
    printDispatches.forEach((d) => {
      const list = printsByModel.get(d.model_id) || [];
      list.push(d);
      printsByModel.set(d.model_id, list);
    });

    const sewingsByModel = new Map<string, SewingDispatch[]>();
    sewingDispatches.forEach((d) => {
      const list = sewingsByModel.get(d.model_id) || [];
      list.push(d);
      sewingsByModel.set(d.model_id, list);
    });

    const finishingByModel = new Map<string, FinishingRecord[]>();
    finishingRecords.forEach((r) => {
      const list = finishingByModel.get(r.model_id) || [];
      list.push(r);
      finishingByModel.set(r.model_id, list);
    });

    const assemblyByModelStage = new Map<string, AssemblyStageRecord[]>();
    const destShortageByModel = new Map<string, number>();
    assemblyStageRecords.forEach((r) => {
      const key = `${r.model_id}__${r.stage}`;
      const list = assemblyByModelStage.get(key) || [];
      list.push(r);
      assemblyByModelStage.set(key, list);
      if (r.stage === 'dest' && Number(r.shortage_pieces || 0) > 0) {
        destShortageByModel.set(
          r.model_id,
          (destShortageByModel.get(r.model_id) || 0) + Number(r.shortage_pieces || 0)
        );
      }
    });

    const activeDozenByModel = new Map<string, DozenProductionRunItem>();
    const completedDozenByModel = new Map<string, DozenProductionRunItem>();
    const readyDozenByModel = new Map<string, DozenReadyModel>();
    if (dozensDashboard) {
      [...(dozensDashboard.in_progress || []), ...(dozensDashboard.shelved || [])].forEach(
        (run) => {
          if (run.completed_at) {
            completedDozenByModel.set(run.model_id, run);
          } else {
            activeDozenByModel.set(run.model_id, run);
          }
        }
      );
      (dozensDashboard.completed || []).forEach((run) => {
        completedDozenByModel.set(run.model_id, run);
      });
      (dozensDashboard.ready || []).forEach((r) => {
        readyDozenByModel.set(r.model_id, r);
      });
    }

    const pkgReqByModel = new Map<string, (typeof packagingRequirements)[number]>();
    packagingRequirements.forEach((p) => pkgReqByModel.set(p.model_id, p));
    const secReqByModel = new Map<string, (typeof modelSecondaryRequirements)[number]>();
    modelSecondaryRequirements.forEach((s) => secReqByModel.set(s.model_id, s));

    const sizeDefById = new Map<string, string>();
    sizeDefs.forEach((s) => sizeDefById.set(s.id, s.name));

    const cuttingByModel = new Map<string, typeof cuttingRecords>();
    cuttingRecords.forEach((r) => {
      const list = cuttingByModel.get(r.model_id) || [];
      list.push(r);
      cuttingByModel.set(r.model_id, list);
    });

    const qcByModel = new Map<string, typeof qcRecords>();
    qcRecords.forEach((r) => {
      const list = qcByModel.get(r.model_id) || [];
      list.push(r);
      qcByModel.set(r.model_id, list);
    });

    const resolveModelSharedMeta = (model: DesignModel) => {
      const sizeCategoryName =
        (model.size_category_id && sizeDefById.get(model.size_category_id)) || 'غير محددة';
      const gender = classifyGender(model.model_type, sizeCategoryName);
      const sizes = getModelSizeList(model.id);
      const pkgReq = pkgReqByModel.get(model.id);
      const secReq = secReqByModel.get(model.id);

      const photoStatus: 'done' | 'sent' | 'none' = secReq
        ? secReq.photo_status === 'received'
          ? 'done'
          : secReq.photo_status === 'in_progress'
          ? 'sent'
          : 'none'
        : pkgReq?.received_from_photo_date
        ? 'done'
        : pkgReq?.sent_to_photo_date
        ? 'sent'
        : 'none';
      const cardStatus: 'done' | 'sent' | 'none' = secReq
        ? secReq.cards_status === 'received'
          ? 'done'
          : secReq.cards_status === 'in_progress'
          ? 'sent'
          : 'none'
        : pkgReq?.received_printed_cards_date
        ? 'done'
        : pkgReq?.sent_to_print_cards_date
        ? 'sent'
        : 'none';
      const photoSentQty = secReq
        ? Number(secReq.photo_sent_qty || 0)
        : Number(pkgReq?.photography_sent_qty || 0);
      const photoReceivedQty = secReq
        ? Number(secReq.photo_received_qty || 0)
        : Number(pkgReq?.photography_received_qty || 0);
      const photoShortage = secReq
        ? Number(secReq.photo_shortage || 0)
        : Number(pkgReq?.photography_shortage || 0);
      const photoOutstanding = secReq
        ? Number(secReq.photo_outstanding_qty || Math.max(0, photoSentQty - photoReceivedQty))
        : Number(pkgReq?.photography_outstanding_qty || 0) || photographyOutstandingOf(model);
      const destShortage = destShortageByModel.get(model.id) || 0;

      return {
        sizeCategoryName,
        gender,
        sizes,
        pkgReq,
        photoStatus,
        cardStatus,
        photoSentQty,
        photoReceivedQty,
        photoShortage,
        photoOutstanding,
        destShortage
      };
    };

    const computePartQcDetail = (model: DesignModel, part: GarmentPart): PieceQcDetail => {
      const counts = qcPartStageCounts({
        model,
        part,
        qcRecords,
        printDispatches,
        sewingDispatches,
        normalizePartKey
      });
      const modelCutRecs = cuttingByModel.get(model.id) || [];
      const modelQcRecs = qcByModel.get(model.id) || [];
      const partQcRecs = modelQcRecs.filter(
        (r) => normalizePartKey(r.part_type || r.partType || 'shirt') === part
      );
      const hasBeforePrintQc = partQcRecs.some((r) => r.stage === 'before_print');
      const hasAfterPrintQc = partQcRecs.some((r) => r.stage === 'after_print');
      const legacyPartCut =
        part === 'shirt'
          ? Number(model.cut_shirt_pieces || 0)
          : part === 'pants'
          ? Number(model.cut_pants_pieces || 0)
          : part === 'jacket'
          ? Number(model.cut_jacket_pieces || 0)
          : 0;
      const cutRecordsSum = modelCutRecs
        .filter((r) => !r.is_sub_cut && normalizePartKey(r.part_type || r.part || 'shirt') === part)
        .reduce((sum, r) => sum + Number(r.pieces_count || r.cut_pieces || 0), 0);
      const qcCutRef = partQcRecs.reduce(
        (max, r) => Math.max(max, Number(r.pieces_cut || r.cut_pieces_ref || 0)),
        0
      );
      const actualCut = counts.cutPieces || legacyPartCut || cutRecordsSum || qcCutRef || 0;
      return { actualCut, counts, hasBeforePrintQc, hasAfterPrintQc };
    };

    const resolvePieceColors = (
      model: DesignModel,
      parts: GarmentPart[],
      partKey: GarmentPart | null
    ): string[] => {
      if (partKey) {
        const scoped = getModelColorList(model.id, partKey);
        if (scoped.length > 0) return scoped;
      }
      const set = new Set<string>();
      parts.forEach((p) => getModelColorList(model.id, p).forEach((c) => set.add(c)));
      return Array.from(set);
    };

    const resolvePieceNotes = (
      model: DesignModel,
      partKey: GarmentPart | null,
      extraNotes: (string | null | undefined)[],
      includeAllParts = false
    ): string => {
      const pkgReq = pkgReqByModel.get(model.id);
      const raw: (string | null | undefined)[] = [...extraNotes];
      if (includeAllParts) {
        raw.push(
          model.design_notes,
          model.notes_shirt,
          model.notes_pants,
          model.notes_jacket,
          pkgReq?.notes
        );
      } else {
        if (partKey === 'shirt') raw.push(model.notes_shirt);
        else if (partKey === 'pants') raw.push(model.notes_pants);
        else if (partKey === 'jacket') raw.push(model.notes_jacket);
        raw.push(model.design_notes);
      }
      return Array.from(new Set(raw.map((s) => String(s || '').trim()).filter(Boolean))).join(' • ');
    };

    const computeRoutingQcDefects = (
      modelId: string,
      opts: { routingPieceIds?: number[]; routingGroupId?: number | null; partKey?: GarmentPart | null }
    ): number => {
      const mQcs = qcByModel.get(modelId) || [];
      const pieceIdSet = new Set((opts.routingPieceIds || []).map((id) => Number(id)));
      const matched = mQcs.filter((r) => {
        const rPid = Number(r.routing_piece_id ?? r.routingPieceId ?? 0);
        const rGid = Number(r.routing_group_id ?? r.routingGroupId ?? 0);
        if (opts.routingGroupId != null && rGid === Number(opts.routingGroupId)) return true;
        if (rPid > 0 && pieceIdSet.has(rPid)) return true;
        return false;
      });
      if (matched.length > 0) {
        return matched.reduce((sum, r) => sum + Number(r.defect_qty ?? r.defect_pieces ?? 0), 0);
      }
      if (opts.partKey) {
        return mQcs
          .filter((r) => normalizePartKey(r.part_type || r.partType || 'shirt') === opts.partKey)
          .reduce((sum, r) => sum + Number(r.defect_qty ?? r.defect_pieces ?? 0), 0);
      }
      return 0;
    };

    const buildUnitCard = (params: {
      cardKey: string;
      model: DesignModel;
      parts: GarmentPart[];
      unitKind: UnitKind;
      unitLabel: string;
      unitShortName: string;
      unitParentGroupName?: string;
      subPieceNames?: string[];
      unitSortOrder: number;
      partKey: GarmentPart | null;
      routingPieceId?: number | null;
      routingGroupId?: number | null;
      pieceFilterValues: (string | null | undefined)[];
      quantity: number;
      setsCount?: number;
      pieceDefects: number;
      extraNotes?: (string | null | undefined)[];
      stageVendors: string[];
      expectedDate?: string;
      receivedDate?: string;
      currentStageBadge?: string;
      dozenSummaryNote?: string;
      qcDetail?: PieceQcDetail;
      includeModelDestShortage?: boolean;
    }): ReadinessCardItem => {
      const meta = resolveModelSharedMeta(params.model);
      const includeAll = params.unitKind === 'model_set';
      const colors = includeAll
        ? resolvePieceColors(params.model, params.parts, null)
        : resolvePieceColors(params.model, params.parts, params.partKey);
      const pieceNotes = resolvePieceNotes(
        params.model,
        params.partKey,
        params.extraNotes || [],
        includeAll
      );
      const destShortage = params.includeModelDestShortage ? meta.destShortage : 0;
      const hasIssue = params.pieceDefects > 0 || destShortage > 0 || meta.photoShortage > 0;
      const uniqueVendors = Array.from(
        new Set(params.stageVendors.map((v) => String(v || '').trim()).filter(Boolean))
      );

      return {
        cardKey: params.cardKey,
        model: params.model,
        unitKind: params.unitKind,
        unitLabel: params.unitLabel,
        unitShortName: params.unitShortName,
        unitParentGroupName: params.unitParentGroupName,
        subPieceNames: params.subPieceNames || [],
        unitEmoji: resolveUnitEmoji(params.unitKind, params.partKey),
        unitTone: resolveUnitTone(params.unitKind, params.partKey),
        unitSortOrder: params.unitSortOrder,
        partKey: params.partKey,
        routingPieceId: params.routingPieceId ?? null,
        routingGroupId: params.routingGroupId ?? null,
        pieceFilterValues: Array.from(
          new Set(params.pieceFilterValues.map((v) => String(v || '').trim()).filter(Boolean))
        ),
        quantity: Math.max(0, Math.round(Number(params.quantity) || 0)),
        setsCount:
          params.setsCount !== undefined
            ? Math.max(0, Math.round(Number(params.setsCount) || 0))
            : Math.max(0, Math.round(Number(params.quantity) || 0)),
        colors,
        sizes: meta.sizes,
        sizeCategoryName: meta.sizeCategoryName,
        gender: meta.gender,
        pieceDefects: Math.max(0, Math.round(Number(params.pieceDefects) || 0)),
        destShortage,
        photoShortage: meta.photoShortage,
        photoOutstanding: meta.photoOutstanding,
        hasIssue,
        pieceNotes,
        photoStatus: meta.photoStatus,
        cardStatus: meta.cardStatus,
        photoSentQty: meta.photoSentQty,
        photoReceivedQty: meta.photoReceivedQty,
        stageVendors: uniqueVendors,
        expectedDate: fmtDate(params.expectedDate),
        receivedDate: fmtDate(params.receivedDate),
        currentStageBadge: params.currentStageBadge,
        dozenSummaryNote: params.dozenSummaryNote,
        qcDetail: params.qcDetail
      };
    };

    const ready: ReadinessCardItem[] = [];
    const inProgress: ReadinessCardItem[] = [];
    const completed: ReadinessCardItem[] = [];

    for (const model of activeModels) {
      const parts = getModelParts(model.id);
      const stages = getPartStages(model.id);
      const partStage = (p: GarmentPart): PartStage => (stages[p] || 'cutting') as PartStage;
      const modelPrints = printsByModel.get(model.id) || [];
      const modelSewings = sewingsByModel.get(model.id) || [];
      const modelFinishings = finishingByModel.get(model.id) || [];

      // ------------------------------------------------------------------
      // MODEL-LEVEL STAGES: packaging & dest (1 converged set card/model)
      // ------------------------------------------------------------------
      if (stage === 'packaging' || stage === 'dest') {
        const stageRecs = assemblyByModelStage.get(`${model.id}__${stage}`) || [];
        const openRecs = stageRecs.filter(isAssemblyRecordOpen);
        const doneRecs = stageRecs.filter(isAssemblyRecordDone);
        const rPieces = model.routing_pieces || model.routing_pieces_summary || [];

        const modelDefects = parts.reduce((sum, p) => {
          const d = computePartQcDetail(model, p);
          return (
            sum +
            Number(d.counts.beforePrintDefect || 0) +
            Number(d.counts.afterPrintDefect || 0) +
            Number(d.counts.afterSewingDefect || 0)
          );
        }, 0);
        const setsQty = finishedSetsOf(model);
        const unitLabel =
          parts.length > 1 ? 'طقم كامل' : getPartLabel(parts[0] || 'single');
        const pieceFilterValues = [
          ...parts.flatMap((p) => [p, getPartLabel(p)]),
          ...(model.routing_groups || []).map((g) => g.name),
          ...rPieces.map((p) => p.name)
        ];

        if (stage === 'packaging') {
          let allReached = false;
          let allPassed = false;
          if (model.routing_mode === 'custom' && rPieces.length > 0) {
            allReached = rPieces.every(
              (p) => customStageRank(p.current_stage_key) >= customStageRank('packaging')
            );
            allPassed = rPieces.every(
              (p) => customStageRank(p.current_stage_key) > customStageRank('packaging')
            );
          } else {
            allReached =
              parts.length > 0 &&
              parts.every((p) => stageRank(partStage(p)) >= stageRank('packaging'));
            allPassed =
              parts.length > 0 &&
              parts.every((p) => stageRank(partStage(p)) > stageRank('packaging'));
          }

          if (openRecs.length > 0) {
            inProgress.push(
              buildUnitCard({
                cardKey: `${model.id}__model`,
                model,
                parts,
                unitKind: 'model_set',
                unitLabel,
                unitShortName: unitLabel,
                unitSortOrder: 0,
                partKey: null,
                pieceFilterValues,
                quantity: setsQty,
                setsCount: setsQty,
                pieceDefects: modelDefects,
                extraNotes: openRecs.map((r) => r.notes),
                stageVendors: openRecs.map((r) => r.vendor_name || ''),
                expectedDate: earliestDateOf(openRecs.map((r) => r.expected_exit_date)),
                includeModelDestShortage: false
              })
            );
          } else if (doneRecs.length > 0 || allPassed) {
            completed.push(
              buildUnitCard({
                cardKey: `${model.id}__model`,
                model,
                parts,
                unitKind: 'model_set',
                unitLabel,
                unitShortName: unitLabel,
                unitSortOrder: 0,
                partKey: null,
                pieceFilterValues,
                quantity: setsQty,
                setsCount: setsQty,
                pieceDefects: modelDefects,
                extraNotes: doneRecs.map((r) => r.notes),
                stageVendors: doneRecs.map((r) => r.vendor_name || ''),
                receivedDate: latestDateOf(doneRecs.map((r) => r.actual_exit_date)),
                includeModelDestShortage: false
              })
            );
          } else if (allReached) {
            ready.push(
              buildUnitCard({
                cardKey: `${model.id}__model`,
                model,
                parts,
                unitKind: 'model_set',
                unitLabel,
                unitShortName: unitLabel,
                unitSortOrder: 0,
                partKey: null,
                pieceFilterValues,
                quantity: setsQty,
                setsCount: setsQty,
                pieceDefects: modelDefects,
                stageVendors: [],
                includeModelDestShortage: false
              })
            );
          }
        } else {
          // stage === 'dest'
          const activeDozenRun = activeDozenByModel.get(model.id);
          const completedDozenRun = completedDozenByModel.get(model.id);
          const readyDozenModel = readyDozenByModel.get(model.id);

          let allReached = false;
          let allPassed = false;
          if (model.routing_mode === 'custom' && rPieces.length > 0) {
            allReached = rPieces.every(
              (p) => customStageRank(p.current_stage_key) >= customStageRank('dozens')
            );
            allPassed =
              rPieces.every((p) => p.is_completed || p.current_stage_key === 'completed') ||
              model.status === 'مخزن الإنتاج التام' ||
              model.status === 'مكتمل الإنتاج';
          } else {
            allReached =
              (parts.length > 0 &&
                parts.every((p) => stageRank(partStage(p)) >= stageRank('dest'))) ||
              model.status === 'جاهز للدَست';
            allPassed =
              (parts.length > 0 && parts.every((p) => partStage(p) === 'completed')) ||
              model.status === 'مخزن الإنتاج التام' ||
              model.status === 'مكتمل الإنتاج';
          }

          if (openRecs.length > 0 || Boolean(activeDozenRun)) {
            const qty = activeDozenRun?.actual_pieces || setsQty;
            const dozenNote = activeDozenRun
              ? `دَست: ${fmtNum(activeDozenRun.completed_dozens)} من ${fmtNum(
                  activeDozenRun.expected_dozens
                )} دستة${activeDozenRun.is_temporarily_shelved ? ' (مؤجّل مؤقتاً)' : ''}`
              : undefined;
            inProgress.push(
              buildUnitCard({
                cardKey: `${model.id}__model`,
                model,
                parts,
                unitKind: 'model_set',
                unitLabel,
                unitShortName: unitLabel,
                unitSortOrder: 0,
                partKey: null,
                pieceFilterValues,
                quantity: qty,
                setsCount: qty,
                pieceDefects: modelDefects,
                extraNotes: openRecs.map((r) => r.notes),
                stageVendors: openRecs.map((r) => r.vendor_name || ''),
                expectedDate: earliestDateOf(openRecs.map((r) => r.expected_exit_date)),
                dozenSummaryNote: dozenNote,
                includeModelDestShortage: true
              })
            );
          } else if (doneRecs.length > 0 || Boolean(completedDozenRun) || allPassed) {
            const qty = completedDozenRun?.completed_pieces || setsQty;
            const dozenNote = completedDozenRun
              ? `تم تسليم ${fmtNum(completedDozenRun.completed_dozens)} دستة${
                  completedDozenRun.completed_remainder_pieces > 0
                    ? ` + ${fmtNum(completedDozenRun.completed_remainder_pieces)} ق`
                    : ''
                }`
              : undefined;
            completed.push(
              buildUnitCard({
                cardKey: `${model.id}__model`,
                model,
                parts,
                unitKind: 'model_set',
                unitLabel,
                unitShortName: unitLabel,
                unitSortOrder: 0,
                partKey: null,
                pieceFilterValues,
                quantity: qty,
                setsCount: qty,
                pieceDefects: modelDefects,
                extraNotes: doneRecs.map((r) => r.notes),
                stageVendors: doneRecs.map((r) => r.vendor_name || ''),
                receivedDate: latestDateOf([
                  ...doneRecs.map((r) => r.actual_exit_date),
                  completedDozenRun?.completed_at
                ]),
                dozenSummaryNote: dozenNote,
                includeModelDestShortage: true
              })
            );
          } else if (Boolean(readyDozenModel) || allReached) {
            const qty = readyDozenModel?.actual_pieces || setsQty;
            ready.push(
              buildUnitCard({
                cardKey: `${model.id}__model`,
                model,
                parts,
                unitKind: 'model_set',
                unitLabel,
                unitShortName: unitLabel,
                unitSortOrder: 0,
                partKey: null,
                pieceFilterValues,
                quantity: qty,
                setsCount: qty,
                pieceDefects: modelDefects,
                stageVendors: [],
                includeModelDestShortage: true
              })
            );
          }
        }
        continue;
      }

      // ------------------------------------------------------------------
      // CUSTOM ROUTING MODELS (per piece for print; per group/standalone piece for sewing/finishing/ironing)
      // ------------------------------------------------------------------
      if (model.routing_mode === 'custom') {
        const rPieces = model.routing_pieces || model.routing_pieces_summary || [];
        const rGroups = model.routing_groups || [];

        if (stage === 'print') {
          for (const piece of rPieces) {
            const pieceDispatches = modelPrints.filter((d) => {
              const dPid = Number(d.routing_piece_id ?? d.routingPieceId ?? 0);
              if (dPid > 0) return dPid === Number(piece.id);
              const dName = String(d.routing_piece_name || '').trim();
              if (dName) return dName === String(piece.name || '').trim();
              return false;
            });

            // Pieces whose routing path has NO 'printing' step at all do not belong in Print Readiness
            if (!pieceHasStageInRouting(piece, 'printing') && pieceDispatches.length === 0) {
              continue;
            }

            const openDisps = pieceDispatches.filter(isPrintDispatchOpen);
            const recDisps = pieceDispatches.filter(isPrintDispatchReceived);
            const curIdx = Number(piece.current_step_index || 1);
            const curCycle = Number(piece.current_cycle_number || 1);
            const hasFuturePrint = pieceHasFutureStageStep(piece, 'printing');
            const curStepReceived = recDisps.some((d) => {
              const stepIdx = Number(d.routing_step_index ?? d.routingStepIndex ?? 0);
              if (stepIdx > 0) return stepIdx === curIdx;
              return Number(d.cycle_number ?? d.cycleNumber ?? 1) === curCycle;
            });
            const isAtUnfulfilledPrintStep =
              piece.current_stage_key === 'printing' && !curStepReceived;

            const inferredPart =
              inferPartFromText(piece.group_garment_type) ||
              inferPartFromText(piece.group_name) ||
              inferPartFromText(piece.name);
            const unitLabel = formatCustomPieceLabel(piece);
            const filterVals = [
              piece.name,
              unitLabel,
              piece.group_name,
              piece.group_garment_type,
              inferredPart || '',
              inferredPart ? getPartLabel(inferredPart) : ''
            ];
            const pieceDefects = computeRoutingQcDefects(model.id, {
              routingPieceIds: [piece.id],
              partKey: inferredPart
            });
            const qcDetail = inferredPart ? computePartQcDetail(model, inferredPart) : undefined;
            const baseQty =
              Number(piece.expected_quantity || 0) ||
              qcDetail?.counts.beforePrintGood ||
              qcDetail?.actualCut ||
              0;

            if (openDisps.length > 0) {
              const openQty =
                openDisps.reduce((s, d) => s + Number(d.pieces_count || 0), 0) || baseQty;
              inProgress.push(
                buildUnitCard({
                  cardKey: `${model.id}__piece_${piece.id}`,
                  model,
                  parts,
                  unitKind: 'routing_piece',
                  unitLabel,
                  unitShortName: piece.name,
                  unitParentGroupName: piece.group_name || undefined,
                  unitSortOrder: Number(piece.sort_order || 0),
                  partKey: inferredPart,
                  routingPieceId: piece.id,
                  routingGroupId: piece.group_id,
                  pieceFilterValues: filterVals,
                  quantity: openQty,
                  pieceDefects,
                  extraNotes: openDisps.map((d) => d.notes),
                  stageVendors: openDisps.map((d) => d.shop_name),
                  expectedDate: earliestDateOf(openDisps.map((d) => d.expected_delivery_date)),
                  qcDetail
                })
              );
            } else if (
              !hasFuturePrint &&
              !isAtUnfulfilledPrintStep &&
              (recDisps.length > 0 ||
                customStageRank(piece.current_stage_key) > customStageRank('printing'))
            ) {
              const doneQty =
                recDisps.reduce((s, d) => s + dispatchEffectiveReceived(d), 0) || baseQty;
              completed.push(
                buildUnitCard({
                  cardKey: `${model.id}__piece_${piece.id}`,
                  model,
                  parts,
                  unitKind: 'routing_piece',
                  unitLabel,
                  unitShortName: piece.name,
                  unitParentGroupName: piece.group_name || undefined,
                  unitSortOrder: Number(piece.sort_order || 0),
                  partKey: inferredPart,
                  routingPieceId: piece.id,
                  routingGroupId: piece.group_id,
                  pieceFilterValues: filterVals,
                  quantity: doneQty,
                  pieceDefects,
                  extraNotes: recDisps.map((d) => d.notes),
                  stageVendors: recDisps.map((d) => d.shop_name),
                  receivedDate: latestDateOf(recDisps.map((d) => d.received_at)),
                  currentStageBadge: customStageLabel(piece.current_stage_key),
                  qcDetail
                })
              );
            } else if (piece.current_stage_key === 'printing') {
              ready.push(
                buildUnitCard({
                  cardKey: `${model.id}__piece_${piece.id}`,
                  model,
                  parts,
                  unitKind: 'routing_piece',
                  unitLabel,
                  unitShortName: piece.name,
                  unitParentGroupName: piece.group_name || undefined,
                  unitSortOrder: Number(piece.sort_order || 0),
                  partKey: inferredPart,
                  routingPieceId: piece.id,
                  routingGroupId: piece.group_id,
                  pieceFilterValues: filterVals,
                  quantity: baseQty,
                  pieceDefects,
                  stageVendors: [],
                  qcDetail
                })
              );
            }
          }
          continue;
        }

        // Converged units for sewing / finishing / ironing:
        // Each ModelRoutingGroup + each standalone ModelRoutingPieceSummary (group_id == null)
        type ConvergedUnit =
          | {
              kind: 'group';
              group: ModelRoutingGroup;
              pieces: ModelRoutingPieceSummary[];
              sortOrder: number;
            }
          | {
              kind: 'piece';
              piece: ModelRoutingPieceSummary;
              pieces: ModelRoutingPieceSummary[];
              sortOrder: number;
            };

        const units: ConvergedUnit[] = [];
        rGroups.forEach((g) => {
          const gPieces = rPieces.filter((p) => Number(p.group_id) === Number(g.id));
          units.push({
            kind: 'group',
            group: g,
            pieces: gPieces,
            sortOrder: Number(g.sort_order || 0)
          });
        });
        rPieces
          .filter((p) => p.group_id == null)
          .forEach((p) => {
            units.push({
              kind: 'piece',
              piece: p,
              pieces: [p],
              sortOrder: 100 + Number(p.sort_order || 0)
            });
          });

        const readySewingUnits = model.routing_sewing_units?.ready_units || [];
        const modelIroningRecs =
          stage === 'ironing' ? assemblyByModelStage.get(`${model.id}__ironing`) || [] : [];

        for (const u of units) {
          const isGroup = u.kind === 'group';
          const unitId = isGroup ? Number(u.group.id) : Number(u.piece.id);
          const unitName = isGroup ? u.group.name : u.piece.name;
          const unitCardKey = isGroup
            ? `${model.id}__group_${unitId}`
            : `${model.id}__piece_${unitId}`;
          const inferredPart = isGroup
            ? inferPartFromText(u.group.garment_type) || inferPartFromText(u.group.name)
            : inferPartFromText(u.piece.name);
          const subPieceNames = isGroup ? u.pieces.map((p) => p.name) : [];
          const filterVals = [
            unitName,
            ...(isGroup ? [u.group.garment_type, ...subPieceNames] : []),
            inferredPart || '',
            inferredPart ? getPartLabel(inferredPart) : ''
          ];
          const pieceDefects = computeRoutingQcDefects(model.id, {
            routingGroupId: isGroup ? unitId : null,
            routingPieceIds: u.pieces.map((p) => p.id),
            partKey: inferredPart
          });
          const qcDetail = inferredPart ? computePartQcDetail(model, inferredPart) : undefined;
          const pieceExpectedList = u.pieces
            .map((p) => Number(p.expected_quantity || 0))
            .filter((n) => n > 0);
          const minPieceExpected =
            pieceExpectedList.length > 0 ? Math.min(...pieceExpectedList) : 0;
          const fallbackUnitQty =
            minPieceExpected ||
            (isGroup ? Number(u.group.cut_pieces || 0) : 0) ||
            qcDetail?.counts.afterPrintGood ||
            qcDetail?.actualCut ||
            0;

          if (stage === 'sewing') {
            const unitDisps = modelSewings.filter((d) => {
              const dGid = Number(d.routing_group_id ?? d.routingGroupId ?? 0);
              const dPid = Number(d.routing_piece_id ?? d.routingPieceId ?? 0);
              if (isGroup) {
                if (dGid > 0) return dGid === unitId;
                return dGid === 0 && dPid === 0 && String(d.piece_label || '').trim() === unitName.trim();
              }
              if (dPid > 0 && dGid === 0) return dPid === unitId;
              return dGid === 0 && dPid === 0 && String(d.piece_label || '').trim() === unitName.trim();
            });

            const unitHasSewingInRouting =
              u.pieces.length === 0 ||
              u.pieces.some((p) => pieceHasStageInRouting(p, 'sewing')) ||
              unitDisps.length > 0;
            if (!unitHasSewingInRouting) continue;

            const openDisps = unitDisps.filter(isSewingDispatchOpen);
            const recDisps = unitDisps.filter(isSewingDispatchReceived);
            const matchedReadyUnit = readySewingUnits.find((ru) =>
              isGroup
                ? ru.unit_type === 'group' && Number(ru.routing_group_id) === unitId
                : ru.unit_type === 'piece' && Number(ru.routing_piece_id) === unitId
            );

            const hasFutureSewing = u.pieces.some((p) => pieceHasFutureStageStep(p, 'sewing'));
            const isReadyForNextSewingCycle = Boolean(
              matchedReadyUnit &&
                Number(matchedReadyUnit.remaining_quantity || 0) > 0 &&
                u.pieces.some(
                  (p) => p.current_stage_key === 'sewing' && Number(p.current_cycle_number || 1) > 1
                )
            );
            const allConvergedAtSewing =
              u.pieces.length > 0 && u.pieces.every((p) => p.current_stage_key === 'sewing');
            const allPassedSewing =
              u.pieces.length > 0 &&
              u.pieces.every((p) => customStageRank(p.current_stage_key) > customStageRank('sewing'));

            if (openDisps.length > 0) {
              const openQty =
                openDisps.reduce((s, d) => s + Number(d.pieces_count || 0), 0) ||
                matchedReadyUnit?.available_quantity ||
                fallbackUnitQty;
              inProgress.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: openQty,
                  pieceDefects,
                  extraNotes: openDisps.map((d) => d.notes),
                  stageVendors: openDisps.map((d) => d.workshop_name),
                  expectedDate: earliestDateOf(openDisps.map((d) => d.expected_delivery_date)),
                  qcDetail
                })
              );
            } else if (
              !hasFutureSewing &&
              !isReadyForNextSewingCycle &&
              (recDisps.length > 0 || allPassedSewing)
            ) {
              const doneQty =
                recDisps.reduce((s, d) => s + dispatchEffectiveReceived(d), 0) || fallbackUnitQty;
              const slowestStage = u.pieces.reduce<string | undefined>((acc, p) => {
                if (!acc) return p.current_stage_key;
                return customStageRank(p.current_stage_key) < customStageRank(acc)
                  ? p.current_stage_key
                  : acc;
              }, undefined);
              completed.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: doneQty,
                  pieceDefects,
                  extraNotes: recDisps.map((d) => d.notes),
                  stageVendors: recDisps.map((d) => d.workshop_name),
                  receivedDate: latestDateOf(recDisps.map((d) => d.received_at)),
                  currentStageBadge: customStageLabel(slowestStage),
                  qcDetail
                })
              );
            } else if (Boolean(matchedReadyUnit) || allConvergedAtSewing) {
              const readyQty =
                matchedReadyUnit?.remaining_quantity ||
                matchedReadyUnit?.available_quantity ||
                fallbackUnitQty;
              ready.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: readyQty,
                  pieceDefects,
                  stageVendors: [],
                  qcDetail
                })
              );
            }
          } else if (stage === 'finishing') {
            const unitRecs = modelFinishings.filter((r) => {
              if (isGroup) {
                return (
                  Number(r.routing_group_id ?? 0) === unitId ||
                  String(r.part_type) === `grp-${unitId}` ||
                  (!r.routing_group_id &&
                    !r.routing_piece_id &&
                    String(r.piece_label || '').trim() === unitName.trim())
                );
              }
              return (
                (!r.routing_group_id && Number(r.routing_piece_id ?? 0) === unitId) ||
                String(r.part_type) === `pc-${unitId}` ||
                (!r.routing_group_id &&
                  !r.routing_piece_id &&
                  String(r.piece_label || '').trim() === unitName.trim())
              );
            });
            const openRecs = unitRecs.filter(isFinishingRecordOpen);
            const doneRecs = unitRecs.filter(isFinishingRecordDone);

            const anyAtFinishing = u.pieces.some((p) => p.current_stage_key === 'finishing');
            const allAtOrBeyondFinishing =
              u.pieces.length > 0 &&
              u.pieces.every(
                (p) => customStageRank(p.current_stage_key) >= customStageRank('finishing')
              );
            const allPassedFinishing =
              u.pieces.length > 0 &&
              u.pieces.every(
                (p) => customStageRank(p.current_stage_key) > customStageRank('finishing')
              );

            if (openRecs.length > 0) {
              const openQty =
                openRecs.reduce((s, r) => s + Number(r.pieces_count || 0), 0) || fallbackUnitQty;
              inProgress.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: openQty,
                  pieceDefects,
                  extraNotes: openRecs.map((r) => r.notes),
                  stageVendors: openRecs.map((r) => r.vendor_name || ''),
                  expectedDate: earliestDateOf(openRecs.map((r) => r.expected_exit_date)),
                  qcDetail
                })
              );
            } else if (doneRecs.length > 0 || allPassedFinishing) {
              const doneQty =
                doneRecs.reduce((s, r) => s + Number(r.pieces_count || 0), 0) || fallbackUnitQty;
              completed.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: doneQty,
                  pieceDefects,
                  extraNotes: doneRecs.map((r) => r.notes),
                  stageVendors: doneRecs.map((r) => r.vendor_name || ''),
                  receivedDate: latestDateOf(doneRecs.map((r) => r.actual_exit_date)),
                  qcDetail
                })
              );
            } else if (anyAtFinishing && allAtOrBeyondFinishing) {
              ready.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: fallbackUnitQty,
                  pieceDefects,
                  stageVendors: [],
                  qcDetail
                })
              );
            }
          } else if (stage === 'ironing') {
            const unitRecs = modelIroningRecs.filter((r) => {
              if (!r.part_type) return true;
              if (isGroup && String(r.part_type) === `grp-${unitId}`) return true;
              if (!isGroup && String(r.part_type) === `pc-${unitId}`) return true;
              return inferredPart !== null && normalizePartKey(r.part_type) === inferredPart;
            });
            const openRecs = unitRecs.filter(isAssemblyRecordOpen);
            const doneRecs = unitRecs.filter(isAssemblyRecordDone);

            const anyAtIroning = u.pieces.some((p) => p.current_stage_key === 'ironing');
            const allAtOrBeyondIroning =
              u.pieces.length > 0 &&
              u.pieces.every(
                (p) => customStageRank(p.current_stage_key) >= customStageRank('ironing')
              );
            const allPassedIroning =
              u.pieces.length > 0 &&
              u.pieces.every(
                (p) => customStageRank(p.current_stage_key) > customStageRank('ironing')
              );

            if (openRecs.length > 0) {
              inProgress.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: fallbackUnitQty,
                  pieceDefects,
                  extraNotes: openRecs.map((r) => r.notes),
                  stageVendors: openRecs.map((r) => r.vendor_name || ''),
                  expectedDate: earliestDateOf(openRecs.map((r) => r.expected_exit_date)),
                  qcDetail
                })
              );
            } else if (doneRecs.length > 0 || allPassedIroning) {
              completed.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: fallbackUnitQty,
                  pieceDefects,
                  extraNotes: doneRecs.map((r) => r.notes),
                  stageVendors: doneRecs.map((r) => r.vendor_name || ''),
                  receivedDate: latestDateOf(doneRecs.map((r) => r.actual_exit_date)),
                  qcDetail
                })
              );
            } else if (anyAtIroning && allAtOrBeyondIroning) {
              ready.push(
                buildUnitCard({
                  cardKey: unitCardKey,
                  model,
                  parts,
                  unitKind: isGroup ? 'routing_group' : 'routing_piece',
                  unitLabel: unitName,
                  unitShortName: unitName,
                  subPieceNames,
                  unitSortOrder: u.sortOrder,
                  partKey: inferredPart,
                  routingGroupId: isGroup ? unitId : null,
                  routingPieceId: isGroup ? null : unitId,
                  pieceFilterValues: filterVals,
                  quantity: fallbackUnitQty,
                  pieceDefects,
                  stageVendors: [],
                  qcDetail
                })
              );
            }
          }
        }
        continue;
      }

      // ------------------------------------------------------------------
      // LEGACY MODELS (independent card per garment part: تيشرت / بنطلون / جاكيت / قطعة واحدة)
      // ------------------------------------------------------------------
      const modelIroningRecs =
        stage === 'ironing' ? assemblyByModelStage.get(`${model.id}__ironing`) || [] : [];

      for (const part of parts) {
        const pStage = partStage(part);
        const pLabel = getPartLabel(part);
        const qcDetail = computePartQcDetail(model, part);
        const { counts, actualCut } = qcDetail;
        const partDefects =
          Number(counts.beforePrintDefect || 0) +
          Number(counts.afterPrintDefect || 0) +
          Number(counts.afterSewingDefect || 0);
        const filterVals = [part, pLabel];
        const cardKey = `${model.id}__part_${part}`;
        const sortOrder = PART_SORT_ORDER[part] ?? 9;

        if (stage === 'print') {
          const partDisps = modelPrints.filter(
            (d) => normalizePartKey(d.piece_type || d.piece_label || 'shirt') === part
          );
          const openDisps = partDisps.filter(isPrintDispatchOpen);
          const recDisps = partDisps.filter(isPrintDispatchReceived);
          const baseQty = counts.beforePrintGood || actualCut || 0;

          if (openDisps.length > 0) {
            const openQty =
              openDisps.reduce((s, d) => s + Number(d.pieces_count || 0), 0) || baseQty;
            inProgress.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: openQty,
                pieceDefects: partDefects,
                extraNotes: openDisps.map((d) => d.notes),
                stageVendors: openDisps.map((d) => d.shop_name),
                expectedDate: earliestDateOf(openDisps.map((d) => d.expected_delivery_date)),
                qcDetail
              })
            );
          } else if (recDisps.length > 0 || stageRank(pStage) > stageRank('printing')) {
            const doneQty =
              counts.afterPrintGood ||
              recDisps.reduce((s, d) => s + dispatchEffectiveReceived(d), 0) ||
              baseQty;
            completed.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: doneQty,
                pieceDefects: partDefects,
                extraNotes: recDisps.map((d) => d.notes),
                stageVendors: recDisps.map((d) => d.shop_name),
                receivedDate: latestDateOf(recDisps.map((d) => d.received_at)),
                currentStageBadge: PART_STAGE_LABELS[pStage] || undefined,
                qcDetail
              })
            );
          } else if (pStage === 'printing') {
            ready.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: baseQty,
                pieceDefects: partDefects,
                stageVendors: [],
                qcDetail
              })
            );
          }
        } else if (stage === 'sewing') {
          const partDisps = modelSewings.filter(
            (d) => normalizePartKey(d.piece_type || d.piece_label || 'shirt') === part
          );
          const openDisps = partDisps.filter(isSewingDispatchOpen);
          const recDisps = partDisps.filter(isSewingDispatchReceived);
          const readyQty =
            Number(model.sewing_available?.[part] || 0) ||
            counts.afterPrintGood ||
            counts.beforePrintGood ||
            actualCut ||
            0;

          if (openDisps.length > 0) {
            const openQty =
              openDisps.reduce((s, d) => s + Number(d.pieces_count || 0), 0) || readyQty;
            inProgress.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: openQty,
                pieceDefects: partDefects,
                extraNotes: openDisps.map((d) => d.notes),
                stageVendors: openDisps.map((d) => d.workshop_name),
                expectedDate: earliestDateOf(openDisps.map((d) => d.expected_delivery_date)),
                qcDetail
              })
            );
          } else if (recDisps.length > 0 || stageRank(pStage) > stageRank('sewing')) {
            const doneQty =
              recDisps.reduce((s, d) => s + dispatchEffectiveReceived(d), 0) ||
              counts.sewingReceived ||
              counts.afterSewingGood ||
              readyQty;
            completed.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: doneQty,
                pieceDefects: partDefects,
                extraNotes: recDisps.map((d) => d.notes),
                stageVendors: recDisps.map((d) => d.workshop_name),
                receivedDate: latestDateOf(recDisps.map((d) => d.received_at)),
                currentStageBadge: PART_STAGE_LABELS[pStage] || undefined,
                qcDetail
              })
            );
          } else if (pStage === 'sewing') {
            ready.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: readyQty,
                pieceDefects: partDefects,
                stageVendors: [],
                qcDetail
              })
            );
          }
        } else if (stage === 'finishing') {
          const partRecs = modelFinishings.filter(
            (r) =>
              !r.routing_group_id &&
              !r.routing_piece_id &&
              normalizePartKey(r.part_type || r.piece_label || 'shirt') === part
          );
          const openRecs = partRecs.filter(isFinishingRecordOpen);
          const doneRecs = partRecs.filter(isFinishingRecordDone);
          const baseQty =
            counts.afterSewingGood ||
            counts.sewingReceived ||
            counts.afterPrintGood ||
            actualCut ||
            0;

          if (openRecs.length > 0) {
            const openQty =
              openRecs.reduce((s, r) => s + Number(r.pieces_count || 0), 0) || baseQty;
            inProgress.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: openQty,
                pieceDefects: partDefects,
                extraNotes: openRecs.map((r) => r.notes),
                stageVendors: openRecs.map((r) => r.vendor_name || ''),
                expectedDate: earliestDateOf(openRecs.map((r) => r.expected_exit_date)),
                qcDetail
              })
            );
          } else if (doneRecs.length > 0 || stageRank(pStage) > stageRank('finishing')) {
            const doneQty =
              doneRecs.reduce((s, r) => s + Number(r.pieces_count || 0), 0) || baseQty;
            completed.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: doneQty,
                pieceDefects: partDefects,
                extraNotes: doneRecs.map((r) => r.notes),
                stageVendors: doneRecs.map((r) => r.vendor_name || ''),
                receivedDate: latestDateOf(doneRecs.map((r) => r.actual_exit_date)),
                currentStageBadge: PART_STAGE_LABELS[pStage] || undefined,
                qcDetail
              })
            );
          } else if (pStage === 'finishing') {
            ready.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: baseQty,
                pieceDefects: partDefects,
                stageVendors: [],
                qcDetail
              })
            );
          }
        } else if (stage === 'ironing') {
          const partRecs = modelIroningRecs.filter(
            (r) => !r.part_type || normalizePartKey(r.part_type) === part
          );
          const openRecs = partRecs.filter(isAssemblyRecordOpen);
          const doneRecs = partRecs.filter(isAssemblyRecordDone);
          const baseQty =
            counts.afterSewingGood ||
            counts.sewingReceived ||
            counts.afterPrintGood ||
            actualCut ||
            0;

          if (openRecs.length > 0) {
            inProgress.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: baseQty,
                pieceDefects: partDefects,
                extraNotes: openRecs.map((r) => r.notes),
                stageVendors: openRecs.map((r) => r.vendor_name || ''),
                expectedDate: earliestDateOf(openRecs.map((r) => r.expected_exit_date)),
                qcDetail
              })
            );
          } else if (doneRecs.length > 0 || stageRank(pStage) > stageRank('ironing')) {
            completed.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: baseQty,
                pieceDefects: partDefects,
                extraNotes: doneRecs.map((r) => r.notes),
                stageVendors: doneRecs.map((r) => r.vendor_name || ''),
                receivedDate: latestDateOf(doneRecs.map((r) => r.actual_exit_date)),
                currentStageBadge: PART_STAGE_LABELS[pStage] || undefined,
                qcDetail
              })
            );
          } else if (pStage === 'ironing') {
            ready.push(
              buildUnitCard({
                cardKey,
                model,
                parts,
                unitKind: 'legacy_part',
                unitLabel: pLabel,
                unitShortName: pLabel,
                unitSortOrder: sortOrder,
                partKey: part,
                pieceFilterValues: filterVals,
                quantity: baseQty,
                pieceDefects: partDefects,
                stageVendors: [],
                qcDetail
              })
            );
          }
        }
      }
    }

    const defaultSort = (a: ReadinessCardItem, b: ReadinessCardItem) =>
      compareNatural(a.model.model_code, b.model.model_code) ||
      a.unitSortOrder - b.unitSortOrder ||
      a.unitLabel.localeCompare(b.unitLabel, 'ar');

    return {
      ready: ready.sort(defaultSort),
      in_progress: inProgress.sort(defaultSort),
      completed: completed.sort(defaultSort)
    };
  }, [
    models,
    sizeDefs,
    cuttingRecords,
    qcRecords,
    printDispatches,
    sewingDispatches,
    finishingRecords,
    assemblyStageRecords,
    packagingRequirements,
    modelSecondaryRequirements,
    dozensDashboard,
    stage,
    getModelParts,
    getPartStages,
    getModelColorList,
    getModelSizeList,
    normalizePartKey
  ]);

  const bucketItems = indexed[effectiveBucket];

  /**
   * Stage- & Piece-Scoped Workshop Resolution:
   * - Never mixes printshops into sewing or another piece's workshop into this card.
   * - Always empty on "جاهزة للدخول" (ready).
   */
  const getStagePieceFacilities = (item: ReadinessCardItem): string[] => {
    if (effectiveBucket === 'ready') return [];
    return item.stageVendors;
  };

  const effectiveFunnelFilter: AdvancedFunnelFilterState = useMemo(
    () => (effectiveBucket === 'ready' ? { ...funnelFilter, facility: 'all' } : funnelFilter),
    [effectiveBucket, funnelFilter]
  );

  const readinessFacilityOptions = useMemo(() => {
    if (effectiveBucket === 'ready') return [];
    const names = new Set<string>();
    bucketItems.forEach((item) => item.stageVendors.forEach((n) => names.add(n)));
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'ar'));
  }, [bucketItems, effectiveBucket]);

  const readinessPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions(
        bucketItems.flatMap((item) =>
          item.unitKind === 'model_set'
            ? item.pieceFilterValues
            : [item.unitShortName, item.unitParentGroupName || '']
        )
      ),
    [bucketItems]
  );

  const readinessModelTypes = useMemo(
    () => Array.from(new Set(bucketItems.map((i) => i.model.model_type || '').filter(Boolean))),
    [bucketItems]
  );

  // Apply Search, Smart Filters & Sort By
  const filteredItems = useMemo(() => {
    const q = toLatinDigits(searchQuery).trim().toLowerCase();
    const list = bucketItems.filter((item) => {
      if (genderFilter !== 'all' && item.gender !== genderFilter) return false;
      if (
        sizeCategoryFilter !== 'all' &&
        (item.model.size_category_id || '') !== sizeCategoryFilter
      ) {
        return false;
      }
      if (issuesOnly && !item.hasIssue) return false;
      if (photoCardFilter === 'no_photo' && item.photoStatus === 'done') return false;
      if (photoCardFilter === 'has_photo' && item.photoStatus !== 'done') return false;
      if (photoCardFilter === 'no_card' && item.cardStatus === 'done') return false;
      if (photoCardFilter === 'has_card' && item.cardStatus !== 'done') return false;
      if (
        photoCardFilter === 'both_done' &&
        !(item.photoStatus === 'done' && item.cardStatus === 'done')
      ) {
        return false;
      }
      if (
        !matchesAdvancedFunnelFilter(effectiveFunnelFilter, {
          model: item.model,
          facilityNames: getStagePieceFacilities(item),
          pieceValues: item.pieceFilterValues
        })
      ) {
        return false;
      }
      if (q) {
        const hit =
          toLatinDigits(item.model.model_code || '').toLowerCase().includes(q) ||
          (item.model.model_type || '').toLowerCase().includes(q) ||
          item.unitLabel.toLowerCase().includes(q) ||
          item.sizeCategoryName.toLowerCase().includes(q) ||
          item.colors.some((c) => c.toLowerCase().includes(q)) ||
          item.pieceNotes.toLowerCase().includes(q) ||
          getStagePieceFacilities(item).some((v) => v.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'code_desc') cmp = compareNatural(b.model.model_code, a.model.model_code);
      else if (sortBy === 'qty_desc') cmp = b.quantity - a.quantity;
      else if (sortBy === 'qty_asc') cmp = a.quantity - b.quantity;
      else if (sortBy === 'newest')
        cmp = toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
      else if (sortBy === 'oldest')
        cmp = toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      else cmp = compareNatural(a.model.model_code, b.model.model_code);
      if (cmp !== 0) return cmp;
      return a.unitSortOrder - b.unitSortOrder || a.unitLabel.localeCompare(b.unitLabel, 'ar');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    bucketItems,
    searchQuery,
    genderFilter,
    sizeCategoryFilter,
    issuesOnly,
    photoCardFilter,
    sortBy,
    effectiveFunnelFilter,
    effectiveBucket
  ]);

  // Dynamic KPIs for current tab & filters (reflecting independent cards/pieces)
  const kpis = useMemo(() => {
    let boys = 0;
    let girls = 0;
    let other = 0;
    let totalQuantity = 0;
    const uniqueModelIds = new Set<string>();
    filteredItems.forEach((item) => {
      uniqueModelIds.add(item.model.id);
      if (item.gender === 'girls') girls += 1;
      else if (item.gender === 'boys') boys += 1;
      else other += 1;
      totalQuantity += item.quantity;
    });
    return {
      totalCards: filteredItems.length,
      uniqueModelsCount: uniqueModelIds.size,
      boys,
      girls,
      other,
      totalQuantity
    };
  }, [filteredItems]);

  const canJumpToOperationalStage =
    cfg.targetPerm === 'assembly_packaging'
      ? hasAssemblyPackagingAccess()
      : cfg.targetPerm === 'printing'
      ? hasPermission('printing') || hasPermission('reports')
      : hasPermission(cfg.targetPerm as any);

  const canOpenUnifiedCard = hasPermission('models_tracking') || hasPermission('reports');

  const bucketLabel =
    effectiveBucket === 'ready'
      ? 'جاهزة للدخول'
      : effectiveBucket === 'in_progress'
      ? 'قيد التشغيل حالياً'
      : 'تم الانتهاء منها';

  const handleQuickJump = (item: ReadinessCardItem) => {
    logAction(
      'جاهزية الموديلات',
      `انتقال سريع (${cfg.actionLabel}) للموديل ${toLatinDigits(item.model.model_code)} (${item.unitLabel}) من شاشة جاهزية ${cfg.label}`,
      { persist: true, actionType: 'custom', targetName: item.model.model_code }
    );
    if (canJumpToOperationalStage) {
      onNavigate(cfg.targetTab, item.model.id);
    } else if (canOpenUnifiedCard) {
      onNavigate('unified_model_cards', item.model.id);
    } else {
      addFlashMessage('لا تمتلك صلاحية فتح شاشة التشغيل المباشرة لهذا القسم', 'warning');
    }
  };

  const handleOpenUnifiedCard = (item: ReadinessCardItem) => {
    logAction(
      'جاهزية الموديلات',
      `فتح بطاقة الموديل الشاملة للموديل ${toLatinDigits(item.model.model_code)} (${item.unitLabel}) من جاهزية ${cfg.label}`,
      { persist: true, actionType: 'custom', targetName: item.model.model_code }
    );
    onNavigate('unified_model_cards', item.model.id);
  };

  const handleExportExcel = () => {
    const headers: CsvValue[] = [
      'كود الموديل',
      'القطعة / الوحدة',
      'النوع',
      'التصنيف',
      'فئة المقاس',
      'حالة المرحلة',
      isModelSetStage ? 'الأطقم التامة' : 'الكمية بالقطعة',
      'الألوان',
      'المقاسات',
      'التصوير',
      'الكارت/الباركود',
      'جاهزية الإكسسوارات',
      'العيوب/العجز',
      cfg.facilityLabel,
      effectiveBucket === 'completed' ? 'تاريخ الاستلام' : 'تاريخ متوقع',
      'ملاحظات'
    ];
    const rows: CsvValue[][] = filteredItems.map((it) => [
      toLatinDigits(it.model.model_code),
      it.unitLabel,
      it.model.model_type || 'أولادي',
      genderLabel(it.gender),
      it.sizeCategoryName,
      bucketLabel,
      toLatinDigits(it.quantity),
      it.colors.join('، ') || '—',
      toLatinDigits(it.sizes.join('، ') || '—'),
      it.photoStatus === 'done'
        ? 'تم التصوير'
        : it.photoStatus === 'sent'
        ? `في التصوير (${toLatinDigits(it.photoSentQty)})`
        : 'لم يتصور',
      it.cardStatus === 'done'
        ? 'تم عمل الكارت'
        : it.cardStatus === 'sent'
        ? 'قيد الطباعة'
        : 'بدون كارت',
      it.model.accessories_ready_for_sewing ? 'جاهز' : 'غير مؤكد',
      toLatinDigits(it.pieceDefects + it.destShortage + it.photoShortage),
      getStagePieceFacilities(it).join('، ') || '—',
      effectiveBucket === 'completed' ? it.receivedDate || '—' : it.expectedDate || '—',
      toLatinDigits(it.pieceNotes || '')
    ]);
    exportCsv(datedFileName(`readiness_${stage}_${effectiveBucket}`), headers, rows);
    logAction(
      'جاهزية الموديلات',
      `تصدير شيت Excel لـ ${cfg.fullTitle} (${bucketLabel} — ${toLatinDigits(filteredItems.length)} كارت)`,
      { persist: true, actionType: 'export', targetName: `${cfg.label} (${bucketLabel})` }
    );
    addFlashMessage(`تم تصدير كشف جاهزية ${cfg.label} بنجاح`);
  };

  // Pure Black-and-White (#ffffff / #000000) A4 Landscape Print
  const handlePrint = () => {
    logClientPrintAction(
      'جاهزية الموديلات',
      `طباعة كشف ${cfg.fullTitle} (${bucketLabel} — ${toLatinDigits(filteredItems.length)} كارت)`,
      `${cfg.label} - ${bucketLabel}`
    );

    const isSewingInProgress = stage === 'sewing' && effectiveBucket === 'in_progress';
    const isSewingReady = stage === 'sewing' && effectiveBucket === 'ready';
    const isPrintCompleted = stage === 'print' && effectiveBucket === 'completed';

    const showDefectsCol = !isSewingInProgress;
    const showVendorNotesCol = effectiveBucket !== 'ready';

    const renderDefectsCellHtml = (it: ReadinessCardItem): string => {
      if (isSewingReady && it.qcDetail) {
        const d = it.qcDetail;
        const lastGood = d.hasAfterPrintQc
          ? d.counts.afterPrintGood
          : d.hasBeforePrintQc
          ? d.counts.beforePrintGood
          : null;
        if (d.actualCut > 0 && lastGood !== null) {
          const shortage = Math.max(0, d.actualCut - lastGood);
          return shortage > 0
            ? `<strong>عجز: -${escapeHtml(fmtNum(shortage))} ق</strong>`
            : '<span>لا يوجد عجز</span>';
        }
        return '<span>لم يُعدّ بعد</span>';
      }

      if (isPrintCompleted && it.qcDetail) {
        const d = it.qcDetail;
        if (!d.hasAfterPrintQc) return '<span>لم يُعدّ بعد</span>';
        const baseline =
          d.hasBeforePrintQc && d.counts.beforePrintGood > 0
            ? d.counts.beforePrintGood
            : d.actualCut;
        const shortage =
          baseline > 0
            ? Math.max(0, baseline - d.counts.afterPrintGood)
            : d.counts.afterPrintDefect;
        return shortage > 0
          ? `<strong>عجز: ${escapeHtml(fmtNum(shortage))} ق</strong>`
          : '<span>لا يوجد عجز</span>';
      }

      if (!it.hasIssue) return '<span>—</span>';
      const issueBits: string[] = [];
      if (it.pieceDefects > 0) issueBits.push(`${fmtNum(it.pieceDefects)} تالف`);
      if (it.destShortage > 0) issueBits.push(`${fmtNum(it.destShortage)} عجز`);
      if (it.photoShortage > 0) issueBits.push(`${fmtNum(it.photoShortage)} تصوير`);
      return `<strong>${escapeHtml(issueBits.join(' • ') || '—')}</strong>`;
    };

    const totalCols = 9 + (showDefectsCol ? 1 : 0) + (showVendorNotesCol ? 1 : 0);
    const hasBothTailCols = showDefectsCol && showVendorNotesCol;

    const rowsHtml = filteredItems
      .map((it, idx) => {
        const imgSrc = safeImageSrc(it.model.image);
        const photoTxt =
          it.photoStatus === 'done'
            ? 'تم التصوير'
            : it.photoStatus === 'sent'
            ? `قيد التصوير${it.photoSentQty ? ` (${fmtNum(it.photoSentQty)})` : ''}`
            : 'لم يتصور';

        const defectsTd = showDefectsCol
          ? `<td class="num">${renderDefectsCellHtml(it)}</td>`
          : '';
        const vendorsText = getStagePieceFacilities(it).join('، ');
        const dateText =
          effectiveBucket === 'completed'
            ? it.receivedDate
              ? `استلام: ${it.receivedDate}`
              : ''
            : it.expectedDate
            ? `متوقع: ${it.expectedDate}`
            : '';
        const tailSummary = [vendorsText, dateText, toLatinDigits(it.pieceNotes)]
          .filter(Boolean)
          .join(' • ');
        const vendorNotesTd = showVendorNotesCol
          ? `<td class="text-right">${escapeHtml(tailSummary || '—')}</td>`
          : '';

        return `<tr>
          <td class="num">${escapeHtml(toLatinDigits(idx + 1))}</td>
          <td class="rd-img-cell">${
            imgSrc
              ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(
                  toLatinDigits(it.model.model_code)
                )}" class="rd-thumb" onerror="this.style.display='none'" />`
              : '<div class="rd-thumb-empty">بدون صورة</div>'
          }</td>
          <td class="text-right">
            <strong>${escapeHtml(toLatinDigits(it.model.model_code))}</strong>
            <div class="rd-sub">${escapeHtml(it.model.model_type || '')}</div>
          </td>
          <td class="text-right">
            <span class="rd-piece-pill">${escapeHtml(it.unitLabel)}</span>
            ${
              it.subPieceNames.length > 0
                ? `<div class="rd-sub">${escapeHtml(it.subPieceNames.join('، '))}</div>`
                : ''
            }
          </td>
          <td>${escapeHtml(genderLabel(it.gender))}</td>
          <td>${escapeHtml(toLatinDigits(it.sizeCategoryName))}</td>
          <td class="num"><strong>${escapeHtml(fmtNum(it.quantity))}</strong></td>
          <td>${escapeHtml(toLatinDigits(it.sizes.join(' - ') || '—'))}</td>
          <td>${escapeHtml(photoTxt)}</td>
          ${defectsTd}
          ${vendorNotesTd}
        </tr>`;
      })
      .join('');

    const bodyHtml = `
      <div class="p-kpis rd-bw-kpis">
        <div class="p-kpi"><span class="p-kpi-label">${
          isModelSetStage ? 'إجمالي الموديلات' : 'إجمالي القطع / الكروت'
        }</span><span class="p-kpi-val">${escapeHtml(fmtNum(kpis.totalCards))}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">ولادي</span><span class="p-kpi-val">${escapeHtml(
          fmtNum(kpis.boys)
        )}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">بناتي</span><span class="p-kpi-val">${escapeHtml(
          fmtNum(kpis.girls)
        )}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">${
          isModelSetStage ? 'إجمالي الأطقم التامة' : 'إجمالي الكمية بالقطعة'
        }</span><span class="p-kpi-val">${escapeHtml(fmtNum(kpis.totalQuantity))}</span></div>
      </div>
      <table class="rd-table">
        <thead>
          <tr>
            <th style="width:3%">#</th>
            <th style="width:12%">الصورة</th>
            <th class="text-right" style="width:${hasBothTailCols ? '10%' : '12%'}">الموديل</th>
            <th class="text-right" style="width:${hasBothTailCols ? '14%' : '17%'}">القطعة / الوحدة</th>
            <th style="width:6%">الجنس</th>
            <th style="width:8%">فئة المقاس</th>
            <th style="width:7%">${isModelSetStage ? 'الأطقم' : 'الكمية'}</th>
            <th style="width:9%">المقاسات</th>
            <th style="width:8%">التصوير</th>
            ${showDefectsCol ? `<th style="width:${hasBothTailCols ? '10%' : '13%'}">عيوب / عجز</th>` : ''}
            ${
              showVendorNotesCol
                ? `<th class="text-right" style="width:${hasBothTailCols ? '13%' : '16%'}">${escapeHtml(
                    cfg.facilityLabel
                  )} / ملاحظات</th>`
                : ''
            }
          </tr>
        </thead>
        <tbody>${
          rowsHtml ||
          `<tr><td colspan="${totalCols}">لا توجد قطع مطابقة للفلتر الحالي.</td></tr>`
        }</tbody>
      </table>
      ${renderSignatureBar(['مسؤول المتابعة', 'مشرف القسم', 'مدير الإنتاج'], true)}
    `;

    openUnifiedPrintWindow({
      documentTitle: `${cfg.fullTitle} - ${bucketLabel}`,
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name,
        logo: globalSettings?.logo,
        title: `${cfg.fullTitle} — ${bucketLabel}`,
        subtitle: `المرحلة السابقة: ${cfg.precedingLabel}`,
        metaItems: [
          `${isModelSetStage ? 'عدد الموديلات' : 'عدد القطع / الكروت'}: ${fmtNum(kpis.totalCards)}`,
          `${isModelSetStage ? 'إجمالي الأطقم' : 'إجمالي الكمية بالقطعة'}: ${fmtNum(kpis.totalQuantity)}`
        ]
      },
      bodyHtml,
      extraCss: `
        html, body, .print-sheet, .p-header, .p-kpis, .p-kpi, table.rd-table, table.rd-table th, table.rd-table td {
          background: #ffffff !important;
          color: #000000 !important;
          border-color: #000000 !important;
        }
        .p-kpi {
          border: 1px solid #000000 !important;
          background: #ffffff !important;
        }
        .p-kpi-label, .p-kpi-val, .ok, .warn, .bad, .muted {
          color: #000000 !important;
          background: #ffffff !important;
        }
        table.rd-table {
          table-layout: fixed;
          border-collapse: collapse;
          border: 1px solid #000000 !important;
        }
        table.rd-table th {
          border: 1px solid #000000 !important;
          font-weight: 800;
          color: #000000 !important;
          background: #ffffff !important;
        }
        table.rd-table td {
          border: 1px solid #000000 !important;
          color: #000000 !important;
          background: #ffffff !important;
          vertical-align: middle;
        }
        table.rd-table td.rd-img-cell { padding: 4px !important; text-align: center; vertical-align: middle; }
        .rd-thumb {
          width: 96px;
          height: 96px;
          object-fit: contain;
          border: 1px solid #000000;
          border-radius: 4px;
          background: #ffffff;
          display: block;
          margin: 0 auto;
        }
        .rd-thumb-empty {
          width: 96px;
          height: 96px;
          margin: 0 auto;
          border: 1px dashed #000000;
          border-radius: 4px;
          background: #ffffff;
          color: #000000;
          font-size: 9px;
          font-weight: 700;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .rd-piece-pill {
          display: inline-block;
          font-size: 9.5px;
          font-weight: 800;
          padding: 2px 6px;
          border-radius: 4px;
          border: 1px solid #000000;
          background: #ffffff;
          color: #000000;
        }
        .rd-sub {
          font-size: 8.5px;
          color: #000000;
          margin-top: 2px;
        }
      `,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة كشف الجاهزية.'
    });
  };

  const advancedFilterCount = countActiveAdvancedFilters(effectiveFunnelFilter);

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    genderFilter !== 'all' ||
    sizeCategoryFilter !== 'all' ||
    issuesOnly ||
    photoCardFilter !== 'all' ||
    advancedFilterCount > 0;

  const handleQuickToggleAccessoriesReady = async (m: DesignModel) => {
    if (!allowConfirmAccessories || togglingAccModelId === m.id) return;
    setTogglingAccModelId(m.id);
    try {
      await toggleModelAccessoriesReady(m.id, !m.accessories_ready_for_sewing);
    } finally {
      setTogglingAccModelId(null);
    }
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200 min-w-0 overflow-x-hidden">
      {/* Header & 3-State Segmented Switcher */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-5 sm:p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div
              className={`w-12 h-12 rounded-2xl ${cfg.accentBg} text-white flex items-center justify-center shadow-sm shrink-0`}
            >
              <StageIcon className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-[#e3e3e3]">
                  {cfg.fullTitle}
                </h1>
                <span
                  className={`text-[11px] font-black px-2.5 py-0.5 rounded-full border ${cfg.accentBadge}`}
                >
                  بعد: {cfg.precedingLabel}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-[#9aa0a6] mt-1">
                {isModelSetStage
                  ? `متابعة فورية للموديلات الجاهزة للدخول أو الجارية حالياً أو المنتهية من مرحلة ${cfg.label}.`
                  : `متابعة مستقلة لكل قطعة (كارت مستقل لكل قطعة) — الجاهزة للدخول، قيد التشغيل، والمنتهية من مرحلة ${cfg.label}.`}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <ExportPrintMenu
              size="sm"
              items={[
                {
                  key: 'print-readiness',
                  label: 'طباعة (A4 أفقي)',
                  sublabel: `كشف ${cfg.label} (${toLatinDigits(filteredItems.length)} ${isModelSetStage ? 'موديل' : 'قطعة'})`,
                  group: 'print',
                  icon: <Printer className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />,
                  onClick: handlePrint
                },
                {
                  key: 'export-readiness',
                  label: 'تصدير Excel',
                  sublabel: 'ملف CSV مطابق للفلاتر الحالية',
                  group: 'export',
                  icon: <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
                  onClick: handleExportExcel
                }
              ]}
            />
          </div>
        </div>

        {/* Segmented Switcher ("تم الانتهاء منها" gated by previous_models_view + auto-hydrates archive) */}
        <div
          className={`grid grid-cols-1 ${
            canSeePrevious ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
          } gap-2 bg-slate-100 dark:bg-[#28292c] p-1.5 rounded-2xl border border-slate-200 dark:border-[#3c4043]`}
        >
          <button
            type="button"
            onClick={() => {
              setBucket('ready');
              if (funnelFilter.facility && funnelFilter.facility !== 'all') {
                setFunnelFilter((prev) => ({ ...prev, facility: 'all' }));
              }
            }}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer ${
              effectiveBucket === 'ready'
                ? 'bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] shadow-sm ring-1 ring-slate-200 dark:ring-[#3c4043]'
                : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
            }`}
          >
            <CheckCircle2
              className={`w-4 h-4 ${
                effectiveBucket === 'ready'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400 dark:text-[#9aa0a6]'
              }`}
            />
            <span>جاهزة للدخول</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-black tabular-nums ${
                effectiveBucket === 'ready'
                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
              }`}
            >
              {fmtNum(indexed.ready.length)}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setBucket('in_progress')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer ${
              effectiveBucket === 'in_progress'
                ? 'bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] shadow-sm ring-1 ring-slate-200 dark:ring-[#3c4043]'
                : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
            }`}
          >
            <Clock
              className={`w-4 h-4 ${
                effectiveBucket === 'in_progress'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-400 dark:text-[#9aa0a6]'
              }`}
            />
            <span>قيد التشغيل حالياً</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-black tabular-nums ${
                effectiveBucket === 'in_progress'
                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
              }`}
            >
              {fmtNum(indexed.in_progress.length)}
            </span>
          </button>

          {canSeePrevious && (
            <button
              type="button"
              onClick={() => {
                setBucket('completed');
                void ensureArchivedModelsLoaded();
              }}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer ${
                effectiveBucket === 'completed'
                  ? 'bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] shadow-sm ring-1 ring-slate-200 dark:ring-[#3c4043]'
                  : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
              }`}
            >
              {isLoadingArchived && effectiveBucket === 'completed' ? (
                <Loader2 className="w-4 h-4 animate-spin text-blue-600 dark:text-[#8ab4f8]" />
              ) : (
                <Layers
                  className={`w-4 h-4 ${
                    effectiveBucket === 'completed'
                      ? 'text-blue-600 dark:text-[#8ab4f8]'
                      : 'text-slate-400 dark:text-[#9aa0a6]'
                  }`}
                />
              )}
              <span>تم الانتهاء منها</span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-black tabular-nums ${
                  effectiveBucket === 'completed'
                    ? 'bg-blue-100 dark:bg-[#8ab4f8]/20 text-blue-800 dark:text-[#8ab4f8]'
                    : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
                }`}
              >
                {fmtNum(indexed.completed.length)}
              </span>
            </button>
          )}
        </div>

        {/* Archive Loading Banner when hydrating older completed models */}
        {effectiveBucket === 'completed' && isLoadingArchived && (
          <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-blue-50 dark:bg-[#28292c] border border-blue-200 dark:border-[#8ab4f8]/40 text-xs font-bold text-blue-800 dark:text-[#8ab4f8]">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>
              جاري تحميل أرشيف الموديلات المنتهية الأقدم من 30 يوماً
              {archivedModelsCount > 0 ? ` (${fmtNum(archivedModelsCount)} موديل مؤرشف)` : ''}...
            </span>
          </div>
        )}

        {/* Dynamic KPI Summary Cards (Per-Piece / Per-Card Counts) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] block">
              {isModelSetStage ? 'إجمالي الموديلات' : 'إجمالي القطع / الكروت'}
            </span>
            <strong className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
              {fmtNum(kpis.totalCards)}
            </strong>
            <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] block mt-0.5">
              {isModelSetStage
                ? bucketLabel
                : `${bucketLabel} • ${fmtNum(kpis.uniqueModelsCount)} موديل`}
            </span>
          </div>

          <div className="rounded-xl border border-blue-200/80 dark:border-blue-800/60 bg-blue-50/50 dark:bg-blue-950/40 p-3.5">
            <span className="text-[11px] font-bold text-blue-700 dark:text-[#8ab4f8] block">
              ولادي
            </span>
            <strong className="text-2xl font-black text-blue-900 dark:text-[#e3e3e3] font-mono tabular-nums">
              {fmtNum(kpis.boys)}
            </strong>
            <span className="text-[10px] font-bold text-blue-600/80 dark:text-[#8ab4f8] block mt-0.5 font-mono tabular-nums">
              {kpis.totalCards > 0
                ? `${toLatinDigits(Math.round((kpis.boys / kpis.totalCards) * 100))}%`
                : '0%'}
            </span>
          </div>

          <div className="rounded-xl border border-pink-200/80 dark:border-pink-800/60 bg-pink-50/50 dark:bg-pink-950/40 p-3.5">
            <span className="text-[11px] font-bold text-pink-700 dark:text-pink-300 block">
              بناتي
            </span>
            <strong className="text-2xl font-black text-pink-900 dark:text-[#e3e3e3] font-mono tabular-nums">
              {fmtNum(kpis.girls)}
            </strong>
            <span className="text-[10px] font-bold text-pink-600/80 dark:text-pink-300 block mt-0.5 font-mono tabular-nums">
              {kpis.other > 0
                ? `+ ${fmtNum(kpis.other)} أخرى`
                : kpis.totalCards > 0
                ? `${toLatinDigits(Math.round((kpis.girls / kpis.totalCards) * 100))}%`
                : '0%'}
            </span>
          </div>

          <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/40 p-3.5">
            <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 block">
              {isModelSetStage ? 'إجمالي الأطقم التامة' : 'إجمالي الكمية بالقطعة'}
            </span>
            <strong className="text-2xl font-black text-emerald-900 dark:text-[#e3e3e3] font-mono tabular-nums">
              {fmtNum(kpis.totalQuantity)}
            </strong>
            <span className="text-[10px] font-bold text-emerald-700/80 dark:text-emerald-400 block mt-0.5">
              {isModelSetStage ? 'طقم تام' : 'إجمالي القطع في العرض الحالي'}
            </span>
          </div>
        </div>

        {/* Search & Smart Filters Bar */}
        <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex flex-col gap-3 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            {/* Search */}
            <div className="relative flex-1 min-w-0 sm:min-w-[180px]">
              <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-2.5 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث بكود الموديل، اسم القطعة، النوع، اللون، الورشة، أو الملاحظات..."
                className="w-full min-w-0 ps-9 pe-8 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute end-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Gender Pills */}
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-1 rounded-xl shrink-0 max-w-full overflow-x-auto">
              {(
                [
                  { id: 'all', label: 'الكل' },
                  { id: 'boys', label: 'ولادي' },
                  { id: 'girls', label: 'بناتي' },
                  ...(kpis.other > 0 || genderFilter === 'other'
                    ? [{ id: 'other', label: 'أخرى' }]
                    : [])
                ] as Array<{ id: 'all' | GenderBucket; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setGenderFilter(opt.id)}
                  className={`px-3 py-1 rounded-lg text-[11px] font-black transition cursor-pointer whitespace-nowrap ${
                    genderFilter === opt.id
                      ? 'bg-indigo-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Size Category Dropdown */}
            <select
              value={sizeCategoryFilter}
              onChange={(e) => setSizeCategoryFilter(e.target.value)}
              className="min-w-0 max-w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
            >
              <option value="all">كل فئات المقاس</option>
              {sizeDefs.map((s) => (
                <option key={s.id} value={s.id}>
                  {toLatinDigits(s.name)}
                </option>
              ))}
            </select>

            <SortBySelect
              value={sortBy}
              onChange={(v) => setSortBy(v as ReadinessSortKey)}
              options={READINESS_SORT_OPTIONS}
              compact
            />

            {/* Photo & Card Status Filter */}
            <select
              value={photoCardFilter}
              onChange={(e) => setPhotoCardFilter(e.target.value as PhotoCardFilter)}
              className="min-w-0 max-w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
            >
              <option value="all">التصوير والكارت: الكل</option>
              <option value="no_photo">لم يتصور بعد</option>
              <option value="has_photo">تم التصوير</option>
              <option value="no_card">لم يُعمل له كارت</option>
              <option value="has_card">تم عمل الكارت</option>
              <option value="both_done">التصوير والكارت مكتملان</option>
            </select>

            {/* Issues / Defects Toggle */}
            <button
              type="button"
              onClick={() => setIssuesOnly((v) => !v)}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-black transition cursor-pointer shrink-0 ${
                issuesOnly
                  ? 'bg-rose-600 hover:bg-rose-700 text-white border-rose-700 dark:border-rose-500 shadow-sm'
                  : 'bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043] hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>بها عيوب / عجز</span>
            </button>

            <AdvancedFilterFunnelButton
              open={funnelOpen}
              onToggle={() => setFunnelOpen((v) => !v)}
              activeCount={advancedFilterCount}
            />

            <ViewModeToggle value={viewMode} onChange={setViewMode} size="sm" />

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setGenderFilter('all');
                  setSizeCategoryFilter('all');
                  setIssuesOnly(false);
                  setPhotoCardFilter('all');
                  setFunnelFilter(EMPTY_ADVANCED_FUNNEL_STATE);
                }}
                className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer shrink-0"
              >
                إعادة ضبط
              </button>
            )}
          </div>

          <AdvancedFilterFunnelPanel
            open={funnelOpen}
            value={effectiveFunnelFilter}
            onChange={(next) =>
              setFunnelFilter(
                effectiveBucket === 'ready' ? { ...next, facility: 'all' } : next
              )
            }
            facilityLabel={cfg.facilityLabel}
            facilityOptions={readinessFacilityOptions}
            disableFacilityFilter={effectiveBucket === 'ready'}
            facilityDisabledHint="فلتر الورشة متاح في (قيد التشغيل) و(تم الانتهاء)"
            pieceOptions={readinessPieceOptions}
            factories={factories}
            modelTypes={readinessModelTypes}
          />
        </div>
      </div>

      {/* Independent Per-Piece Actionable Cards Grid OR Executive Compact Table */}
      {filteredItems.length > 0 ? (
        viewMode === 'table' ? (
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-start border-collapse">
                <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-black">
                  <tr>
                    <th className="py-3 px-2.5 text-center w-14">الصورة</th>
                    <th className="py-3 px-3 text-start whitespace-nowrap">كود الموديل</th>
                    <th className="py-3 px-3 text-start whitespace-nowrap">القطعة</th>
                    <th className="py-3 px-3 text-start whitespace-nowrap">الجنس / فئة المقاس</th>
                    <th className="py-3 px-3 text-center whitespace-nowrap">الكمية المتاحة</th>
                    <th className="py-3 px-3 text-start min-w-[140px]">الألوان والمقاسات</th>
                    <th className="py-3 px-3 text-center whitespace-nowrap">الإكسسوارات</th>
                    <th className="py-3 px-3 text-center whitespace-nowrap">التصوير / الكارت</th>
                    <th className="py-3 px-3 text-start min-w-[160px]">العيوب / الجهة الحالية</th>
                    <th className="py-3 px-3 text-center whitespace-nowrap">الإجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]">
                  {filteredItems.map((item) => {
                    const { model } = item;
                    const genderBadgeClass =
                      item.gender === 'girls'
                        ? 'bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
                        : item.gender === 'boys'
                        ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-[#8ab4f8] border-blue-200 dark:border-[#8ab4f8]/40'
                        : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]';
                    const cardFacilities = getStagePieceFacilities(item);

                    return (
                      <tr
                        key={item.cardKey}
                        className="hover:bg-slate-50/90 dark:hover:bg-[#28292c]/70 transition"
                      >
                        {/* 40x40 Thumbnail */}
                        <td className="py-2.5 px-2.5 text-center">
                          {model.image ? (
                            <ZoomableImage
                              src={model.image}
                              thumbSrc={model.image_thumb}
                              alt={`${toLatinDigits(model.model_code)} - ${item.unitLabel}`}
                              downloadName={`${toLatinDigits(model.model_code)}.jpg`}
                              className="w-10 h-10 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] mx-auto p-0.5"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-dashed border-slate-300 dark:border-[#3c4043] text-slate-400 dark:text-[#9aa0a6] flex items-center justify-center mx-auto">
                              <ImageOff className="w-4 h-4" />
                            </div>
                          )}
                        </td>

                        {/* Model Code + Type */}
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="font-mono font-black text-sm text-slate-900 dark:text-[#e3e3e3]">
                            {toLatinDigits(model.model_code)}
                          </div>
                          {model.model_type && (
                            <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                              {model.model_type}
                            </span>
                          )}
                        </td>

                        {/* Prominent Per-Piece Badge + Dynamic Routing Tracker Trigger */}
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-black shadow-2xs ${unitPillClasses(
                                item.unitTone
                              )}`}
                            >
                              <span>{item.unitEmoji}</span>
                              <span>{item.unitLabel}</span>
                            </span>
                            {model.routing_mode === 'custom' && (
                              <button
                                type="button"
                                onClick={() => setRoutingTrackerModel(model)}
                                className="p-1 rounded-lg bg-indigo-50 dark:bg-[#28292c] hover:bg-indigo-100 dark:hover:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043] transition cursor-pointer"
                                title="متابعة خط سير القطع الديناميكي"
                              >
                                <GitBranch className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                          {item.subPieceNames.length > 0 && (
                            <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] mt-0.5 truncate max-w-[180px]">
                              {item.subPieceNames.join(' • ')}
                            </div>
                          )}
                        </td>

                        {/* Gender / Size Category */}
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <span className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${genderBadgeClass}`}>
                              {genderLabel(item.gender)}
                            </span>
                            <span className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                              {toLatinDigits(item.sizeCategoryName)}
                            </span>
                          </div>
                        </td>

                        {/* Available Quantity */}
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <strong className="font-mono font-black text-sm text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                            {fmtNum(item.quantity)}
                          </strong>{' '}
                          <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                            {isModelSetStage ? 'طقم' : 'قطعة'}
                          </span>
                          {item.dozenSummaryNote && (
                            <div className="text-[10px] font-bold text-indigo-700 dark:text-[#8ab4f8]">
                              {item.dozenSummaryNote}
                            </div>
                          )}
                        </td>

                        {/* Colors & Sizes */}
                        <td className="py-2.5 px-3">
                          <div className="flex flex-col gap-1">
                            {item.colors.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {item.colors.slice(0, 3).map((c) => (
                                  <span
                                    key={c}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-[10px] font-bold"
                                  >
                                    {c}
                                  </span>
                                ))}
                                {item.colors.length > 3 && (
                                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] font-mono">
                                    +{toLatinDigits(item.colors.length - 3)}
                                  </span>
                                )}
                              </div>
                            )}
                            {item.sizes.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {item.sizes.slice(0, 5).map((sz) => (
                                  <span
                                    key={sz}
                                    className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] font-mono font-bold text-[10px]"
                                  >
                                    {toLatinDigits(sz)}
                                  </span>
                                ))}
                                {item.sizes.length > 5 && (
                                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] font-mono">
                                    +{toLatinDigits(item.sizes.length - 5)}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Accessories Readiness */}
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {allowConfirmAccessories ? (
                            <button
                              type="button"
                              disabled={togglingAccModelId === model.id}
                              onClick={() => void handleQuickToggleAccessoriesReady(model)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl border text-[10px] font-black transition cursor-pointer disabled:opacity-60 ${
                                model.accessories_ready_for_sewing
                                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
                                  : model.entered_sewing_without_accessories_confirmation
                                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-400 dark:border-amber-600/80'
                                  : 'bg-amber-50 dark:bg-[#28292c] text-amber-800 dark:text-amber-300 border-amber-200 dark:border-[#3c4043] hover:bg-amber-100 dark:hover:bg-[#323438]'
                              }`}
                            >
                              {model.accessories_ready_for_sewing ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <Clock className="w-3 h-3" />
                              )}
                              <span>
                                {togglingAccModelId === model.id
                                  ? '...'
                                  : model.accessories_ready_for_sewing
                                  ? 'جاهز ✓'
                                  : 'غير مؤكد'}
                              </span>
                            </button>
                          ) : (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-xl border text-[10px] font-black ${
                                model.accessories_ready_for_sewing
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                  : 'bg-amber-50 dark:bg-[#28292c] text-amber-800 dark:text-amber-300 border-amber-200 dark:border-[#3c4043]'
                              }`}
                            >
                              {model.accessories_ready_for_sewing ? 'جاهز ✓' : 'غير مؤكد'}
                            </span>
                          )}
                        </td>

                        {/* Photography / Card */}
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <div className="flex flex-col items-center gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold ${
                                item.photoStatus === 'done'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                  : item.photoStatus === 'sent'
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                  : 'bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                              }`}
                            >
                              <Camera className="w-3 h-3" />
                              <span>
                                {item.photoStatus === 'done'
                                  ? 'تم التصوير'
                                  : item.photoStatus === 'sent'
                                  ? 'قيد التصوير'
                                  : 'لم يتصور'}
                              </span>
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg border text-[10px] font-bold ${
                                item.cardStatus === 'done'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                  : item.cardStatus === 'sent'
                                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                                  : 'bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                              }`}
                            >
                              <CreditCard className="w-3 h-3" />
                              <span>
                                {item.cardStatus === 'done'
                                  ? 'تم الكارت'
                                  : item.cardStatus === 'sent'
                                  ? 'قيد الطباعة'
                                  : 'بدون كارت'}
                              </span>
                            </span>
                          </div>
                        </td>

                        {/* Defects / Stage-Scoped Facility & Date */}
                        <td className="py-2.5 px-3">
                          <div className="flex flex-col gap-1">
                            {effectiveBucket === 'in_progress' &&
                              (cardFacilities.length > 0 || item.expectedDate) && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-lg px-2 py-0.5 w-fit max-w-[200px] truncate">
                                  <Wrench className="w-3 h-3 shrink-0" />
                                  <span className="truncate">
                                    {cardFacilities.length > 0
                                      ? cardFacilities.join('، ')
                                      : 'قيد التشغيل'}
                                    {item.expectedDate ? ` • ${toLatinDigits(item.expectedDate)}` : ''}
                                  </span>
                                </span>
                              )}
                            {effectiveBucket === 'completed' &&
                              (cardFacilities.length > 0 || item.receivedDate) && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-lg px-2 py-0.5 w-fit max-w-[200px] truncate">
                                  <Calendar className="w-3 h-3 shrink-0" />
                                  <span className="truncate">
                                    {cardFacilities.length > 0
                                      ? cardFacilities.join('، ')
                                      : 'تم الاستلام'}
                                    {item.receivedDate ? ` • ${toLatinDigits(item.receivedDate)}` : ''}
                                  </span>
                                </span>
                              )}
                            {effectiveBucket === 'completed' && item.currentStageBadge && (
                              <span className="text-[10px] font-bold text-blue-700 dark:text-[#8ab4f8]">
                                حالياً: {item.currentStageBadge}
                              </span>
                            )}
                            {item.hasIssue && (
                              <span className="inline-flex items-center gap-1 text-[10px] font-black text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-lg px-2 py-0.5 w-fit">
                                <AlertTriangle className="w-3 h-3 shrink-0" />
                                <span>
                                  {[
                                    item.pieceDefects > 0 ? `توالف ${fmtNum(item.pieceDefects)}` : '',
                                    item.destShortage > 0 ? `عجز دست ${fmtNum(item.destShortage)}` : '',
                                    item.photoShortage > 0 ? `عجز تصوير ${fmtNum(item.photoShortage)}` : ''
                                  ]
                                    .filter(Boolean)
                                    .join(' • ')}
                                </span>
                              </span>
                            )}
                            {!item.hasIssue &&
                              !(effectiveBucket === 'in_progress' && (cardFacilities.length > 0 || item.expectedDate)) &&
                              !(effectiveBucket === 'completed' && (cardFacilities.length > 0 || item.receivedDate || item.currentStageBadge)) && (
                                <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6]">—</span>
                              )}
                          </div>
                        </td>

                        {/* Actions */}
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1.5">
                            {canOpenUnifiedCard && (
                              <button
                                type="button"
                                onClick={() => handleOpenUnifiedCard(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[11px] font-bold transition cursor-pointer"
                                title="فتح بطاقة الموديل الشاملة"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>البطاقة</span>
                              </button>
                            )}
                            {canJumpToOperationalStage && (
                              <button
                                type="button"
                                onClick={() => handleQuickJump(item)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black shadow-xs transition cursor-pointer"
                              >
                                <span>{cfg.actionLabel}</span>
                                <ArrowUpLeft className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredItems.map((item) => {
            const { model } = item;
            const genderBadgeClass =
              item.gender === 'girls'
                ? 'bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
                : item.gender === 'boys'
                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-[#8ab4f8] border-blue-200 dark:border-[#8ab4f8]/40'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]';
            const cardFacilities = getStagePieceFacilities(item);
            const quantityBoxLabel = isModelSetStage
              ? 'الأطقم التامة الجاهزة'
              : effectiveBucket === 'in_progress'
              ? 'كمية القطعة قيد التشغيل'
              : effectiveBucket === 'completed'
              ? 'كمية القطعة المنتهية'
              : 'كمية القطعة الجاهزة للمرحلة';

            return (
              <div
                key={item.cardKey}
                className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60 p-4 shadow-sm hover:shadow-md transition flex flex-col justify-between gap-3.5"
              >
                {/* Top: Photo + Model Code + Prominent Piece Header Pill */}
                <div className="flex items-start gap-3">
                  {model.image ? (
                    <ZoomableImage
                      src={model.image}
                      thumbSrc={model.image_thumb}
                      alt={`${toLatinDigits(model.model_code)} - ${item.unitLabel}`}
                      downloadName={`${toLatinDigits(model.model_code)}.jpg`}
                      className="w-18 h-18 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shrink-0 p-0.5"
                    />
                  ) : (
                    <div className="w-18 h-18 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-dashed border-slate-300 dark:border-[#3c4043] text-slate-400 dark:text-[#9aa0a6] flex flex-col items-center justify-center gap-0.5 shrink-0 text-[10px]">
                      <ImageOff className="w-4 h-4 text-slate-300 dark:text-[#8e918f]" />
                      <span className="font-bold">بدون صورة</span>
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-1.5 flex-wrap">
                      <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                        <h3 className="font-black text-base text-slate-900 dark:text-[#e3e3e3] font-mono">
                          {toLatinDigits(model.model_code)}
                        </h3>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[11px] font-black shadow-2xs ${unitPillClasses(
                            item.unitTone
                          )}`}
                        >
                          <span>{item.unitEmoji}</span>
                          <span className="truncate max-w-[165px]">{item.unitLabel}</span>
                        </span>
                      </div>
                      <span
                        className={`text-[10px] font-black px-2 py-0.5 rounded-full border shrink-0 ${genderBadgeClass}`}
                      >
                        {genderLabel(item.gender)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]">
                        <Tag className="w-3 h-3 text-slate-400 dark:text-[#9aa0a6]" />
                        {toLatinDigits(item.sizeCategoryName)}
                      </span>
                      {model.model_type && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]">
                          {model.model_type}
                        </span>
                      )}
                      {effectiveBucket === 'completed' && item.currentStageBadge && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-blue-50 dark:bg-[#8ab4f8]/15 text-blue-700 dark:text-[#8ab4f8] border border-blue-200 dark:border-[#8ab4f8]/30">
                          المرحلة الحالية: {item.currentStageBadge}
                        </span>
                      )}
                    </div>

                    {/* Stage- & Piece-Scoped Workshop / Date Pill (ONLY on in_progress & completed) */}
                    {effectiveBucket === 'in_progress' &&
                      (cardFacilities.length > 0 || item.expectedDate) && (
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-lg px-2 py-1 truncate">
                          <Wrench className="w-3 h-3 shrink-0" />
                          <span className="truncate">
                            {cardFacilities.length > 0
                              ? `${cfg.facilityLabel}: ${cardFacilities.join('، ')}`
                              : 'قيد التشغيل'}
                            {item.expectedDate ? ` • متوقع ${item.expectedDate}` : ''}
                          </span>
                        </div>
                      )}

                    {effectiveBucket === 'completed' &&
                      (cardFacilities.length > 0 || item.receivedDate) && (
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-lg px-2 py-1 truncate">
                          {cardFacilities.length > 0 ? (
                            <Wrench className="w-3 h-3 shrink-0" />
                          ) : (
                            <Calendar className="w-3 h-3 shrink-0" />
                          )}
                          <span className="truncate">
                            {cardFacilities.length > 0
                              ? `${cfg.facilityLabel}: ${cardFacilities.join('، ')}`
                              : 'تم الاستلام'}
                            {item.receivedDate ? ` • استلام ${item.receivedDate}` : ''}
                          </span>
                        </div>
                      )}
                  </div>
                </div>

                {/* Single-Piece Quantity Box */}
                <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="font-bold text-slate-600 dark:text-[#c4c7c5]">
                      {quantityBoxLabel}
                    </span>
                    <strong className="font-mono font-black text-slate-900 dark:text-[#e3e3e3] text-base tabular-nums">
                      {fmtNum(item.quantity)}{' '}
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        {isModelSetStage ? 'طقم' : 'قطعة'}
                      </span>
                    </strong>
                  </div>

                  {item.subPieceNames.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-slate-200/80 dark:border-[#3c4043]">
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        أجزاء المجموعة:
                      </span>
                      {item.subPieceNames.map((sp) => (
                        <span
                          key={sp}
                          className="px-1.5 py-0.5 rounded-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#e3e3e3]"
                        >
                          {sp}
                        </span>
                      ))}
                    </div>
                  )}

                  {item.dozenSummaryNote && (
                    <div className="text-[11px] font-black text-indigo-700 dark:text-[#8ab4f8] pt-1 border-t border-slate-200/80 dark:border-[#3c4043]">
                      {item.dozenSummaryNote}
                    </div>
                  )}
                </div>

                {/* Dynamic Routing Live Pieces Summary Strip */}
                {model.routing_mode === 'custom' && (
                  <ModelRoutingCompactCardStrip
                    model={model}
                    onOpenDetails={(m) => setRoutingTrackerModel(m)}
                  />
                )}

                {/* Piece-Scoped Colors & Model Sizes */}
                <div className="space-y-1.5 text-[11px]">
                  {item.colors.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="font-black text-slate-600 dark:text-[#9aa0a6] me-1">
                        الألوان:
                      </span>
                      {item.colors.slice(0, 6).map((c) => (
                        <span
                          key={c}
                          className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold"
                        >
                          {c}
                        </span>
                      ))}
                      {item.colors.length > 6 && (
                        <span className="text-slate-500 dark:text-[#9aa0a6] font-bold font-mono">
                          +{toLatinDigits(item.colors.length - 6)}
                        </span>
                      )}
                    </div>
                  )}
                  {item.sizes.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="font-black text-slate-600 dark:text-[#9aa0a6] me-1">
                        المقاسات:
                      </span>
                      {item.sizes.map((sz) => (
                        <span
                          key={sz}
                          className="px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] font-mono font-bold text-[10px]"
                        >
                          {toLatinDigits(sz)}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Accessories Readiness + Photography & Card/Barcode Badges */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-bold ${
                      item.photoStatus === 'done'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        : item.photoStatus === 'sent'
                        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                        : 'bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                    }`}
                  >
                    <Camera className="w-3.5 h-3.5" />
                    <span>
                      {item.photoStatus === 'done'
                        ? 'تم التصوير'
                        : item.photoStatus === 'sent'
                        ? `قيد التصوير${
                            item.photoSentQty ? ` (${fmtNum(item.photoSentQty)} عينة)` : ''
                          }`
                        : 'لم يتصور'}
                    </span>
                  </span>

                  {allowConfirmAccessories ? (
                    <button
                      type="button"
                      disabled={togglingAccModelId === model.id}
                      onClick={() => void handleQuickToggleAccessoriesReady(model)}
                      title={
                        model.accessories_ready_for_sewing
                          ? `تم تأكيد جاهزية الإكسسوارات للمكن${
                              model.accessories_ready_confirmed_by
                                ? ` بواسطة ${model.accessories_ready_confirmed_by}`
                                : ''
                            } — اضغط لإلغاء التأكيد`
                          : 'اضغط لتأكيد جاهزية إكسسوارات الموديل للمكن'
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-black transition cursor-pointer disabled:opacity-60 ${
                        model.accessories_ready_for_sewing
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
                          : model.entered_sewing_without_accessories_confirmation
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-400 dark:border-amber-600/80 hover:bg-amber-200/70'
                          : 'bg-amber-50 dark:bg-[#28292c] text-amber-800 dark:text-amber-300 border-amber-200 dark:border-[#3c4043] hover:bg-amber-100 dark:hover:bg-[#323438]'
                      }`}
                    >
                      {model.accessories_ready_for_sewing ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Clock className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {togglingAccModelId === model.id
                          ? 'جاري التحديث...'
                          : model.accessories_ready_for_sewing
                          ? 'إكسسوار جاهز ✓'
                          : 'إكسسوار غير مؤكد'}
                      </span>
                    </button>
                  ) : (
                    <span
                      title={
                        model.accessories_ready_for_sewing
                          ? `تم تأكيد جاهزية الإكسسوارات للمكن${
                              model.accessories_ready_confirmed_by
                                ? ` بواسطة ${model.accessories_ready_confirmed_by}`
                                : ''
                            }`
                          : 'بانتظار تأكيد جاهزية الإكسسوارات للمكن'
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-black ${
                        model.accessories_ready_for_sewing
                          ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                          : 'bg-amber-50 dark:bg-[#28292c] text-amber-800 dark:text-amber-300 border-amber-200 dark:border-[#3c4043]'
                      }`}
                    >
                      {model.accessories_ready_for_sewing ? (
                        <CheckCircle2 className="w-3.5 h-3.5" />
                      ) : (
                        <Clock className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {model.accessories_ready_for_sewing
                          ? 'إكسسوار جاهز ✓'
                          : 'إكسسوار غير مؤكد'}
                      </span>
                    </span>
                  )}

                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-bold ${
                      item.cardStatus === 'done'
                        ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                        : item.cardStatus === 'sent'
                        ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                        : 'bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    <span>
                      {item.cardStatus === 'done'
                        ? 'تم الكارت والباركود'
                        : item.cardStatus === 'sent'
                        ? 'الكارت قيد الطباعة'
                        : 'بدون كارت'}
                    </span>
                  </span>

                  {item.photoOutstanding > 0 && (
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-xl bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 text-[10px] font-bold">
                      📷 {fmtNum(item.photoOutstanding)} عينة محتجزة
                    </span>
                  )}
                </div>

                {/* Piece-Scoped Defects & Notes Summary */}
                {(item.hasIssue || item.pieceNotes) && (
                  <div className="space-y-1">
                    {item.hasIssue && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-black text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-2.5 py-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        {item.pieceDefects > 0 && (
                          <span>توالف فرز القطعة: {fmtNum(item.pieceDefects)}</span>
                        )}
                        {item.destShortage > 0 && (
                          <span>• عجز دَست: {fmtNum(item.destShortage)}</span>
                        )}
                        {item.photoShortage > 0 && (
                          <span>• عجز تصوير: {fmtNum(item.photoShortage)}</span>
                        )}
                      </div>
                    )}
                    {item.pieceNotes && (
                      <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl px-2.5 py-1.5 line-clamp-2">
                        {toLatinDigits(item.pieceNotes)}
                      </p>
                    )}
                  </div>
                )}

                {/* Action Footer */}
                <div className="pt-2.5 border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2">
                  {canOpenUnifiedCard && (
                    <button
                      type="button"
                      onClick={() => handleOpenUnifiedCard(item)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[11px] font-bold transition cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>بطاقة الموديل</span>
                    </button>
                  )}

                  {canJumpToOperationalStage && (
                    <button
                      type="button"
                      onClick={() => handleQuickJump(item)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black shadow-sm transition cursor-pointer ms-auto"
                    >
                      <span>{cfg.actionLabel}</span>
                      <ArrowUpLeft className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        )
      ) : (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-12 text-center space-y-2 shadow-sm">
          <StageIcon className="w-10 h-10 mx-auto text-slate-300 dark:text-[#8e918f]" />
          <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
            لا توجد {isModelSetStage ? 'موديلات' : 'قطع'} في حالة «{bucketLabel}» لمرحلة{' '}
            {cfg.label}
          </p>
          <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
            {hasActiveFilters
              ? 'جرّب تعديل أو مسح الفلاتر لعرض باقي العناصر.'
              : effectiveBucket === 'ready'
              ? `ستظهر العناصر هنا تلقائياً فور انتهائها من مرحلة «${cfg.precedingLabel}».`
              : 'لا توجد عناصر مطابقة حالياً.'}
          </p>
        </div>
      )}

      <ModelRoutingTrackerModal
        model={routingTrackerModel}
        onClose={() => setRoutingTrackerModel(null)}
      />
    </div>
  );
};
