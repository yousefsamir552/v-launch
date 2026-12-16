import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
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
  ImageOff
} from 'lucide-react';
import {
  DesignModel,
  GarmentPart,
  PART_EMOJI,
  PartStage,
  ReadinessStageKey,
  getPartLabel
} from '../types';
import { finishedSetsOf, photographyOutstandingOf, stageRank } from '../utils/completedModels';
import { QCPartStageCounts, qcPartStageCounts } from '../utils/qcStageCounts';
import { ZoomableImage } from './ZoomableImage';
import { exportCsv, datedFileName, CsvValue } from '../utils/exportExcel';
import { toLatinDigits } from '../utils/latinDigits';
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

const READINESS_SORT_OPTIONS: { value: ReadinessSortKey; label: string }[] = [
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'العدد (الأكثر أولاً)' },
  { value: 'qty_asc', label: 'العدد (الأقل أولاً)' },
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' }
];
type GenderBucket = 'boys' | 'girls' | 'other';
type PhotoCardFilter =
  | 'all'
  | 'no_photo'
  | 'has_photo'
  | 'no_card'
  | 'has_card'
  | 'both_done';

interface StageConfig {
  key: ReadinessStageKey;
  label: string;
  fullTitle: string;
  precedingLabel: string;
  actionLabel: string;
  targetTab: string;
  targetPerm: string;
  accentBg: string;
  accentText: string;
  accentBadge: string;
  icon: any;
  targetPartStage: PartStage;
}

const STAGE_CONFIGS: Record<ReadinessStageKey, StageConfig> = {
  print: {
    key: 'print',
    label: 'المطابع',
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
    fullTitle: 'جاهزية الموديلات — قسم الدَست',
    precedingLabel: 'التعبئة والتغليف',
    actionLabel: 'إدخال للدَست',
    targetTab: 'assembly_packaging',
    targetPerm: 'assembly_packaging',
    accentBg: 'bg-indigo-600',
    accentText: 'text-indigo-700 dark:text-indigo-300',
    accentBadge:
      'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60',
    icon: PackageCheck,
    targetPartStage: 'dest'
  }
};

const GIRLS_TOKENS = ['بنات', 'بناتي', 'حريمي', 'نسائي'];
const BOYS_TOKENS = ['ولاد', 'أولاد', 'اولاد', 'ولادي', 'رجالي', 'شبابي'];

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

interface PartReadinessDetail {
  part: GarmentPart;
  qty: number;
  stage: PartStage;
  isInCurrentBucket: boolean;
  isInPrintShop: boolean;
  isInSewingWorkshop: boolean;
  isInFinishing: boolean;
  actualCut: number;
  counts: QCPartStageCounts;
  hasBeforePrintQc: boolean;
  hasAfterPrintQc: boolean;
}

function describeOtherPartLocation(detail: PartReadinessDetail): string {
  if (detail.isInPrintShop) return 'في المطابع';
  if (detail.isInSewingWorkshop) return 'داخل المكن';
  if (detail.isInFinishing) return 'في التشطيب';
  switch (detail.stage) {
    case 'cutting':
      return 'في القص';
    case 'qc_before_print':
      return 'في العد قبل الطباعة';
    case 'printing':
      return 'في المطابع';
    case 'qc_after_print':
      return 'في العد بعد الطباعة';
    case 'sewing':
      return 'جاهز للمكن';
    case 'qc_after_sewing':
      return 'في العد بعد المكن';
    case 'finishing':
      return 'في التشطيب';
    case 'ironing':
      return 'في المكواة';
    case 'packaging':
      return 'في التعبئة والتغليف';
    case 'dest':
      return 'في الدَست';
    case 'completed':
      return 'مكتمل الإنتاج';
    default:
      return 'في القص';
  }
}

function activePartStatusLabel(stage: ReadinessStageKey, bucket: ReadinessBucket): string {
  if (bucket === 'ready') return 'جاهز للدخول';
  if (bucket === 'in_progress') {
    if (stage === 'print') return 'في المطبعة';
    if (stage === 'sewing') return 'داخل المكن';
    return 'قيد التشغيل';
  }
  if (stage === 'print') return 'تمت الطباعة';
  if (stage === 'sewing') return 'تم المكن';
  return 'تم الانتهاء';
}

function allPartsSummaryLabel(
  stage: ReadinessStageKey,
  bucket: ReadinessBucket,
  partsCount: number
): string {
  const isPair = partsCount === 2;
  if (bucket === 'ready') return isPair ? 'الاثنان جاهزان' : 'جميع القطع جاهزة';
  if (bucket === 'in_progress') {
    if (stage === 'print') return isPair ? 'الاثنان في المطبعة' : 'جميع القطع في المطبعة';
    if (stage === 'sewing') return isPair ? 'الاثنان داخل المكن' : 'جميع القطع داخل المكن';
    return isPair ? 'الاثنان قيد التشغيل' : 'جميع القطع قيد التشغيل';
  }
  if (stage === 'print') return isPair ? 'الاثنان منتهيان من الطباعة' : 'جميع القطع منتهية من الطباعة';
  return isPair ? 'الاثنان منتهيان' : 'جميع القطع منتهية';
}

interface ReadinessCardItem {
  model: DesignModel;
  parts: GarmentPart[];
  relevantParts: GarmentPart[];
  partQuantities: Array<{ part: GarmentPart; qty: number; stateNote?: string }>;
  partDetails: PartReadinessDetail[];
  totalPieces: number;
  setsCount: number;
  colors: string[];
  sizes: string[];
  sizeCategoryName: string;
  gender: GenderBucket;
  totalDefects: number;
  destShortage: number;
  photoShortage: number;
  photoOutstanding: number;
  hasIssue: boolean;
  notesSummary: string;
  photoStatus: 'done' | 'sent' | 'none';
  cardStatus: 'done' | 'sent' | 'none';
  photoSentQty: number;
  photoReceivedQty: number;
  activeVendors: string[];
  expectedDate: string;
}

interface ModelReadinessViewProps {
  stage: ReadinessStageKey;
  onNavigate: (tab: string, modelId?: string) => void;
}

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
    canViewPreviousModels,
    canConfirmAccessoriesReady,
    toggleModelAccessoriesReady,
    globalSettings,
    logAction,
    addFlashMessage
  } = useApp();

  const canSeePrevious = canViewPreviousModels();
  const allowConfirmAccessories = canConfirmAccessoriesReady();
  const cfg = STAGE_CONFIGS[stage];
  const StageIcon = cfg.icon;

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

  useEffect(() => {
    setBucket('ready');
  }, [stage]);

  // Pre-index records by model_id for fast O(N) classification
  const indexed = useMemo(() => {
    const activeModels = models.filter((m) => !m.is_deleted);

    const openPrintByModel = new Map<string, typeof printDispatches>();
    printDispatches.forEach((d) => {
      if (d.status !== 'تم الاستلام بالمصنع') {
        const list = openPrintByModel.get(d.model_id) || [];
        list.push(d);
        openPrintByModel.set(d.model_id, list);
      }
    });

    const openSewingByModel = new Map<string, typeof sewingDispatches>();
    sewingDispatches.forEach((d) => {
      if (d.status !== 'تم الاستلام') {
        const list = openSewingByModel.get(d.model_id) || [];
        list.push(d);
        openSewingByModel.set(d.model_id, list);
      }
    });

    const openFinishingByModel = new Map<string, typeof finishingRecords>();
    finishingRecords.forEach((r) => {
      if (!r.is_received && r.status !== 'تم الاستلام') {
        const list = openFinishingByModel.get(r.model_id) || [];
        list.push(r);
        openFinishingByModel.set(r.model_id, list);
      }
    });

    const openAssemblyByModelStage = new Map<string, typeof assemblyStageRecords>();
    const destShortageByModel = new Map<string, number>();
    assemblyStageRecords.forEach((r) => {
      if (!r.is_completed && r.status !== 'مكتملة') {
        const key = `${r.model_id}__${r.stage}`;
        const list = openAssemblyByModelStage.get(key) || [];
        list.push(r);
        openAssemblyByModelStage.set(key, list);
      }
      if (r.stage === 'dest' && Number(r.shortage_pieces || 0) > 0) {
        destShortageByModel.set(
          r.model_id,
          (destShortageByModel.get(r.model_id) || 0) + Number(r.shortage_pieces || 0)
        );
      }
    });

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

    const buildCard = (
      model: DesignModel,
      parts: GarmentPart[],
      relevantParts: GarmentPart[],
      activeVendors: string[],
      expectedDate: string
    ): ReadinessCardItem => {
      const sizeCategoryName =
        (model.size_category_id && sizeDefById.get(model.size_category_id)) || 'غير محددة';
      const gender = classifyGender(model.model_type, sizeCategoryName);

      const sizes = getModelSizeList(model.id);
      const colorSet = new Set<string>();
      parts.forEach((p) => getModelColorList(model.id, p).forEach((c) => colorSet.add(c)));
      const colors = Array.from(colorSet);

      const stages = getPartStages(model.id);
      const modelOpenPrintParts = new Set(
        (openPrintByModel.get(model.id) || []).map((d) =>
          normalizePartKey(d.piece_type || d.piece_label || 'shirt')
        )
      );
      const modelOpenSewingParts = new Set(
        (openSewingByModel.get(model.id) || []).map((d) =>
          normalizePartKey(d.piece_type || d.piece_label || 'shirt')
        )
      );
      const modelOpenFinishingParts = new Set(
        (openFinishingByModel.get(model.id) || []).map((r) =>
          normalizePartKey(r.part_type || r.piece_label || 'shirt')
        )
      );
      const modelCutRecs = cuttingByModel.get(model.id) || [];
      const modelQcRecs = qcByModel.get(model.id) || [];

      let totalDefects = 0;
      const partDetails: PartReadinessDetail[] = parts.map((part) => {
        const counts = qcPartStageCounts({
          model,
          part,
          qcRecords,
          printDispatches,
          sewingDispatches,
          normalizePartKey
        });
        totalDefects +=
          Number(counts.beforePrintDefect || 0) +
          Number(counts.afterPrintDefect || 0) +
          Number(counts.afterSewingDefect || 0);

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
          .filter(
            (r) => !r.is_sub_cut && normalizePartKey(r.part_type || r.part || 'shirt') === part
          )
          .reduce((sum, r) => sum + Number(r.pieces_count || r.cut_pieces || 0), 0);
        const qcCutRef = partQcRecs.reduce(
          (max, r) => Math.max(max, Number(r.pieces_cut || r.cut_pieces_ref || 0)),
          0
        );
        const actualCut = counts.cutPieces || legacyPartCut || cutRecordsSum || qcCutRef || 0;

        let qty = 0;
        if (stage === 'print') {
          qty = counts.beforePrintGood || actualCut || 0;
        } else if (stage === 'sewing') {
          qty =
            Number(model.sewing_available?.[part] || 0) ||
            counts.afterPrintGood ||
            counts.beforePrintGood ||
            actualCut ||
            0;
        } else {
          qty =
            counts.afterSewingGood ||
            counts.sewingReceived ||
            counts.afterPrintGood ||
            actualCut ||
            0;
        }

        return {
          part,
          qty,
          stage: (stages[part] || 'cutting') as PartStage,
          isInCurrentBucket: relevantParts.includes(part),
          isInPrintShop: modelOpenPrintParts.has(part),
          isInSewingWorkshop: modelOpenSewingParts.has(part),
          isInFinishing: modelOpenFinishingParts.has(part),
          actualCut,
          counts,
          hasBeforePrintQc,
          hasAfterPrintQc
        };
      });

      const partQuantities = partDetails.map(({ part, qty }) => ({ part, qty }));

      const setsCount =
        stage === 'packaging' || stage === 'dest'
          ? finishedSetsOf(model)
          : partQuantities.length > 0
          ? Math.min(...partQuantities.map((p) => p.qty))
          : 0;

      const totalPieces =
        stage === 'packaging' || stage === 'dest'
          ? setsCount
          : partQuantities
              .filter((pq) => relevantParts.length === 0 || relevantParts.includes(pq.part))
              .reduce((sum, pq) => sum + pq.qty, 0);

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
        ? secReq.cards_status === 'received' && secReq.photo_paper_status === 'received'
          ? 'done'
          : secReq.cards_status !== 'not_started' ||
            secReq.photo_paper_status !== 'not_started' ||
            secReq.barcode_status !== 'not_started'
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

      const notesParts = [
        model.design_notes,
        model.notes_shirt,
        model.notes_pants,
        model.notes_jacket,
        pkgReq?.notes
      ]
        .map((s) => String(s || '').trim())
        .filter(Boolean);
      const notesSummary = notesParts.join(' • ');

      const hasIssue = totalDefects > 0 || destShortage > 0 || photoShortage > 0;

      return {
        model,
        parts,
        relevantParts,
        partQuantities,
        partDetails,
        totalPieces,
        setsCount,
        colors,
        sizes,
        sizeCategoryName,
        gender,
        totalDefects,
        destShortage,
        photoShortage,
        photoOutstanding,
        hasIssue,
        notesSummary,
        photoStatus,
        cardStatus,
        photoSentQty,
        photoReceivedQty,
        activeVendors: Array.from(new Set(activeVendors.filter(Boolean))),
        expectedDate
      };
    };

    const ready: ReadinessCardItem[] = [];
    const inProgress: ReadinessCardItem[] = [];
    const completed: ReadinessCardItem[] = [];

    const customStageRank = (sk?: string): number => {
      if (!sk) return 0;
      if (sk === 'completed') return 99;
      if (sk === 'dozens') return stageRank('dest');
      return stageRank(sk as PartStage);
    };

    for (const model of activeModels) {
      const parts = getModelParts(model.id);
      const stages = getPartStages(model.id);
      const partStage = (p: GarmentPart): PartStage => (stages[p] || 'cutting') as PartStage;

      if (model.routing_mode === 'custom') {
        const rPieces = model.routing_pieces || model.routing_pieces_summary || [];
        if (stage === 'print') {
          const openDispatches = openPrintByModel.get(model.id) || [];
          const openPieceIds = new Set(
            openDispatches
              .map((d) => Number(d.routing_piece_id ?? d.routingPieceId ?? 0))
              .filter((id) => id > 0)
          );
          const hasReady = rPieces.some(
            (p) => p.current_stage_key === 'printing' && !openPieceIds.has(p.id)
          );
          const allPassed =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) > customStageRank('printing'));
          if (hasReady) ready.push(buildCard(model, parts, parts, [], ''));
          if (openDispatches.length > 0) {
            inProgress.push(
              buildCard(
                model,
                parts,
                parts,
                openDispatches.map((d) => d.shop_name),
                openDispatches.map((d) => d.expected_delivery_date || '').filter(Boolean)[0] || ''
              )
            );
          }
          if (allPassed) completed.push(buildCard(model, parts, parts, [], ''));
        } else if (stage === 'sewing') {
          const openDispatches = openSewingByModel.get(model.id) || [];
          const readyUnits = model.routing_sewing_units?.ready_units || [];
          const allPassed =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) > customStageRank('sewing'));
          if (readyUnits.length > 0) ready.push(buildCard(model, parts, parts, [], ''));
          if (openDispatches.length > 0) {
            inProgress.push(
              buildCard(
                model,
                parts,
                parts,
                openDispatches.map((d) => d.workshop_name),
                openDispatches.map((d) => d.expected_delivery_date || '').filter(Boolean)[0] || ''
              )
            );
          }
          if (allPassed) completed.push(buildCard(model, parts, parts, [], ''));
        } else if (stage === 'finishing') {
          const openRecs = openFinishingByModel.get(model.id) || [];
          const hasReady = openRecs.length === 0 && rPieces.some((p) => p.current_stage_key === 'finishing');
          const allPassed =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) > customStageRank('finishing'));
          if (hasReady) ready.push(buildCard(model, parts, parts, [], ''));
          if (openRecs.length > 0) {
            inProgress.push(
              buildCard(
                model,
                parts,
                parts,
                openRecs.map((r) => r.vendor_name || ''),
                openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
              )
            );
          }
          if (allPassed) completed.push(buildCard(model, parts, parts, [], ''));
        } else if (stage === 'ironing') {
          const openRecs = openAssemblyByModelStage.get(`${model.id}__ironing`) || [];
          const hasReady = openRecs.length === 0 && rPieces.some((p) => p.current_stage_key === 'ironing');
          const allPassed =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) > customStageRank('ironing'));
          if (hasReady) ready.push(buildCard(model, parts, parts, [], ''));
          if (openRecs.length > 0) {
            inProgress.push(
              buildCard(
                model,
                parts,
                parts,
                openRecs.map((r) => r.vendor_name || ''),
                openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
              )
            );
          }
          if (allPassed) completed.push(buildCard(model, parts, parts, [], ''));
        } else if (stage === 'packaging') {
          const openRecs = openAssemblyByModelStage.get(`${model.id}__packaging`) || [];
          const allReached =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) >= customStageRank('packaging'));
          const allPassed =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) > customStageRank('packaging'));
          if (openRecs.length > 0) {
            inProgress.push(
              buildCard(
                model,
                parts,
                parts,
                openRecs.map((r) => r.vendor_name || ''),
                openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
              )
            );
          } else if (allReached && !allPassed) {
            ready.push(buildCard(model, parts, parts, [], ''));
          }
          if (allPassed) completed.push(buildCard(model, parts, parts, [], ''));
        } else if (stage === 'dest') {
          const openRecs = openAssemblyByModelStage.get(`${model.id}__dest`) || [];
          const allReached =
            rPieces.length > 0 &&
            rPieces.every((p) => customStageRank(p.current_stage_key) >= customStageRank('dozens'));
          const allPassed =
            (rPieces.length > 0 && rPieces.every((p) => p.is_completed || p.current_stage_key === 'completed')) ||
            model.status === 'مخزن الإنتاج التام' ||
            model.status === 'مكتمل الإنتاج';
          if (openRecs.length > 0) {
            inProgress.push(
              buildCard(
                model,
                parts,
                parts,
                openRecs.map((r) => r.vendor_name || ''),
                openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
              )
            );
          } else if (allReached && !allPassed) {
            ready.push(buildCard(model, parts, parts, [], ''));
          }
          if (allPassed) completed.push(buildCard(model, parts, parts, [], ''));
        }
        continue;
      }

      if (stage === 'print') {
        const openDispatches = openPrintByModel.get(model.id) || [];
        const openParts = new Set(openDispatches.map((d) => normalizePartKey(d.piece_type || 'shirt')));
        const readyParts = parts.filter((p) => partStage(p) === 'printing' && !openParts.has(p));
        const allPassed =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) > stageRank('printing'));

        if (readyParts.length > 0) {
          ready.push(buildCard(model, parts, readyParts, [], ''));
        }
        if (openDispatches.length > 0) {
          inProgress.push(
            buildCard(
              model,
              parts,
              Array.from(openParts),
              openDispatches.map((d) => d.shop_name),
              openDispatches.map((d) => d.expected_delivery_date || '').filter(Boolean)[0] || ''
            )
          );
        }
        if (allPassed) {
          completed.push(buildCard(model, parts, parts, [], ''));
        }
      } else if (stage === 'sewing') {
        const openDispatches = openSewingByModel.get(model.id) || [];
        const openParts = new Set(openDispatches.map((d) => normalizePartKey(d.piece_type || 'shirt')));
        const readyParts = parts.filter((p) => partStage(p) === 'sewing' && !openParts.has(p));
        const allPassed =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) > stageRank('sewing'));

        if (readyParts.length > 0) {
          ready.push(buildCard(model, parts, readyParts, [], ''));
        }
        if (openDispatches.length > 0) {
          inProgress.push(
            buildCard(
              model,
              parts,
              Array.from(openParts),
              openDispatches.map((d) => d.workshop_name),
              openDispatches.map((d) => d.expected_delivery_date || '').filter(Boolean)[0] || ''
            )
          );
        }
        if (allPassed) {
          completed.push(buildCard(model, parts, parts, [], ''));
        }
      } else if (stage === 'finishing') {
        const openRecs = openFinishingByModel.get(model.id) || [];
        const openParts = new Set(openRecs.map((r) => normalizePartKey(r.part_type || 'shirt')));
        const readyParts = parts.filter((p) => partStage(p) === 'finishing' && !openParts.has(p));
        const allPassed =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) > stageRank('finishing'));

        if (readyParts.length > 0) {
          ready.push(buildCard(model, parts, readyParts, [], ''));
        }
        if (openRecs.length > 0) {
          inProgress.push(
            buildCard(
              model,
              parts,
              Array.from(openParts),
              openRecs.map((r) => r.vendor_name || ''),
              openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
            )
          );
        }
        if (allPassed) {
          completed.push(buildCard(model, parts, parts, [], ''));
        }
      } else if (stage === 'ironing') {
        const openRecs = openAssemblyByModelStage.get(`${model.id}__ironing`) || [];
        const hasModelLevelOpen = openRecs.some((r) => !r.part_type);
        const openParts = new Set(
          openRecs.filter((r) => Boolean(r.part_type)).map((r) => normalizePartKey(r.part_type))
        );
        const readyParts = hasModelLevelOpen
          ? []
          : parts.filter((p) => partStage(p) === 'ironing' && !openParts.has(p));
        const allPassed =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) > stageRank('ironing'));

        if (readyParts.length > 0) {
          ready.push(buildCard(model, parts, readyParts, [], ''));
        }
        if (openRecs.length > 0) {
          inProgress.push(
            buildCard(
              model,
              parts,
              hasModelLevelOpen ? parts : Array.from(openParts),
              openRecs.map((r) => r.vendor_name || ''),
              openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
            )
          );
        }
        if (allPassed) {
          completed.push(buildCard(model, parts, parts, [], ''));
        }
      } else if (stage === 'packaging') {
        const openRecs = openAssemblyByModelStage.get(`${model.id}__packaging`) || [];
        const allReachedPackaging =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) >= stageRank('packaging'));
        const allPassed =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) > stageRank('packaging'));

        if (openRecs.length > 0) {
          inProgress.push(
            buildCard(
              model,
              parts,
              parts,
              openRecs.map((r) => r.vendor_name || ''),
              openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
            )
          );
        } else if (allReachedPackaging && !allPassed) {
          ready.push(buildCard(model, parts, parts, [], ''));
        }
        if (allPassed) {
          completed.push(buildCard(model, parts, parts, [], ''));
        }
      } else if (stage === 'dest') {
        const openRecs = openAssemblyByModelStage.get(`${model.id}__dest`) || [];
        const allReachedDest =
          parts.length > 0 && parts.every((p) => stageRank(partStage(p)) >= stageRank('dest'));
        const allPassed =
          (parts.length > 0 && parts.every((p) => partStage(p) === 'completed')) ||
          model.status === 'مخزن الإنتاج التام' ||
          model.status === 'مكتمل الإنتاج';

        if (openRecs.length > 0) {
          inProgress.push(
            buildCard(
              model,
              parts,
              parts,
              openRecs.map((r) => r.vendor_name || ''),
              openRecs.map((r) => r.expected_exit_date || '').filter(Boolean)[0] || ''
            )
          );
        } else if (allReachedDest && !allPassed) {
          ready.push(buildCard(model, parts, parts, [], ''));
        }
        if (allPassed) {
          completed.push(buildCard(model, parts, parts, [], ''));
        }
      }
    }

    const sortByCode = (a: ReadinessCardItem, b: ReadinessCardItem) =>
      String(a.model.model_code || '').localeCompare(String(b.model.model_code || ''));

    return {
      ready: ready.sort(sortByCode),
      in_progress: inProgress.sort(sortByCode),
      completed: completed.sort(sortByCode)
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
    stage,
    getModelParts,
    getPartStages,
    getModelColorList,
    getModelSizeList,
    normalizePartKey
  ]);

  const bucketItems = indexed[effectiveBucket];

  const getReadinessModelFacilities = (item: ReadinessCardItem): string[] => {
    const names = new Set<string>(item.activeVendors.map((v: string) => String(v || '').trim()).filter(Boolean));
    const mId = item.model.id;
    printDispatches
      .filter((d) => d.model_id === mId && d.shop_name)
      .forEach((d) => names.add(String(d.shop_name || '').trim()));
    sewingDispatches
      .filter((d) => d.model_id === mId && d.workshop_name)
      .forEach((d) => names.add(String(d.workshop_name || '').trim()));
    finishingRecords
      .filter((r) => r.model_id === mId && r.vendor_name)
      .forEach((r) => names.add(String(r.vendor_name || '').trim()));
    assemblyStageRecords
      .filter((r) => r.model_id === mId && r.vendor_name)
      .forEach((r) => names.add(String(r.vendor_name || '').trim()));
    if (item.model.print_house_name) names.add(item.model.print_house_name.trim());
    if (item.model.sewing_workshop) names.add(item.model.sewing_workshop.trim());
    return Array.from(names).filter(Boolean);
  };

  const readinessFacilityOptions = useMemo(() => {
    const names = new Set<string>();
    bucketItems.forEach((item) => getReadinessModelFacilities(item).forEach((n) => names.add(n)));
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'ar'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucketItems, printDispatches, sewingDispatches, finishingRecords, assemblyStageRecords]);

  const readinessPieceOptions = useMemo(
    () =>
      buildPieceFilterOptions(
        bucketItems.flatMap((item) => [
          ...(item.model.routing_groups || []).map((g) => g.name),
          ...(item.model.routing_pieces || []).map((p) => p.name)
        ])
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
      if (sizeCategoryFilter !== 'all' && (item.model.size_category_id || '') !== sizeCategoryFilter) {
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
      const itemPieces = [
        ...item.parts.flatMap((p) => [p, getPartLabel(p)]),
        ...(item.model.routing_groups || []).map((g) => g.name),
        ...(item.model.routing_pieces || []).map((p) => p.name)
      ];
      if (
        !matchesAdvancedFunnelFilter(funnelFilter, {
          model: item.model,
          facilityNames: getReadinessModelFacilities(item),
          pieceValues: itemPieces
        })
      ) {
        return false;
      }
      if (q) {
        const hit =
          (item.model.model_code || '').toLowerCase().includes(q) ||
          (item.model.model_type || '').toLowerCase().includes(q) ||
          item.sizeCategoryName.toLowerCase().includes(q) ||
          item.colors.some((c) => c.toLowerCase().includes(q)) ||
          item.notesSummary.toLowerCase().includes(q) ||
          item.activeVendors.some((v) => v.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (sortBy === 'qty_desc') return b.totalPieces - a.totalPieces;
      if (sortBy === 'qty_asc') return a.totalPieces - b.totalPieces;
      if (sortBy === 'newest') return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
      if (sortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return compareNatural(a.model.model_code, b.model.model_code);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bucketItems, searchQuery, genderFilter, sizeCategoryFilter, issuesOnly, photoCardFilter, sortBy, funnelFilter, printDispatches, sewingDispatches, finishingRecords, assemblyStageRecords]);

  // Dynamic KPIs for current tab & filters
  const kpis = useMemo(() => {
    let boys = 0;
    let girls = 0;
    let other = 0;
    let totalPieces = 0;
    let totalSets = 0;
    filteredItems.forEach((item) => {
      if (item.gender === 'girls') girls += 1;
      else if (item.gender === 'boys') boys += 1;
      else other += 1;
      totalPieces += item.totalPieces;
      totalSets += item.setsCount;
    });
    return {
      totalModels: filteredItems.length,
      boys,
      girls,
      other,
      totalPieces,
      totalSets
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
      `انتقال سريع (${cfg.actionLabel}) للموديل ${item.model.model_code} من شاشة جاهزية ${cfg.label}`,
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
      `فتح بطاقة الموديل الشاملة للموديل ${item.model.model_code} من جاهزية ${cfg.label}`,
      { persist: true, actionType: 'custom', targetName: item.model.model_code }
    );
    onNavigate('unified_model_cards', item.model.id);
  };

  const handleExportExcel = () => {
    const headers: CsvValue[] = [
      'كود الموديل',
      'النوع',
      'التصنيف',
      'فئة المقاس',
      'حالة المرحلة',
      'القطع والكميات',
      'إجمالي القطع',
      'الأطقم',
      'الألوان',
      'المقاسات',
      'التصوير',
      'الكارت/الباركود',
      'العيوب/التوالف',
      'الجهة الحالية',
      'ملاحظات'
    ];
    const rows: CsvValue[][] = filteredItems.map((it) => [
      it.model.model_code,
      it.model.model_type || 'أولادي',
      genderLabel(it.gender),
      it.sizeCategoryName,
      bucketLabel,
      it.partQuantities.map((pq) => `${getPartLabel(pq.part)}: ${pq.qty}`).join(' | '),
      it.totalPieces,
      it.setsCount,
      it.colors.join('، ') || '—',
      it.sizes.join('، ') || '—',
      it.photoStatus === 'done'
        ? 'تم التصوير'
        : it.photoStatus === 'sent'
        ? `في التصوير (${it.photoSentQty})`
        : 'لم يتصور',
      it.cardStatus === 'done'
        ? 'تم عمل الكارت'
        : it.cardStatus === 'sent'
        ? 'قيد الطباعة'
        : 'بدون كارت',
      it.totalDefects + it.destShortage + it.photoShortage,
      it.activeVendors.join('، ') || '—',
      it.notesSummary || ''
    ]);
    exportCsv(datedFileName(`readiness_${stage}_${bucket}`), headers, rows);
    logAction(
      'جاهزية الموديلات',
      `تصدير شيت Excel لـ ${cfg.fullTitle} (${bucketLabel} — ${filteredItems.length} موديل)`,
      { persist: true, actionType: 'export', targetName: `${cfg.label} (${bucketLabel})` }
    );
    addFlashMessage(`تم تصدير كشف جاهزية ${cfg.label} بنجاح`);
  };

  const handlePrint = () => {
    logClientPrintAction(
      'جاهزية الموديلات',
      `طباعة كشف ${cfg.fullTitle} (${bucketLabel} — ${filteredItems.length} موديل)`,
      `${cfg.label} - ${bucketLabel}`
    );

    const isSewingInProgress = stage === 'sewing' && effectiveBucket === 'in_progress';
    const isSewingReady = stage === 'sewing' && effectiveBucket === 'ready';
    const isPrintCompleted = stage === 'print' && effectiveBucket === 'completed';

    const showDefectsCol = !isSewingInProgress;
    const showVendorNotesCol = !(isSewingReady || isPrintCompleted);

    const activeLabel = activePartStatusLabel(stage, effectiveBucket);
    const badgeToneClass =
      effectiveBucket === 'in_progress'
        ? ' is-progress'
        : effectiveBucket === 'completed'
        ? ' is-done'
        : '';

    const renderSmartPartsHtml = (it: ReadinessCardItem): string => {
      const details = it.partDetails;
      if (details.length === 0) return '<span class="muted">—</span>';

      const allInCurrent = details.length >= 2 && details.every((d) => d.isInCurrentBucket);
      if (allInCurrent) {
        const summaryBadge = `<div class="part-all-badge${badgeToneClass}">${escapeHtml(
          allPartsSummaryLabel(stage, effectiveBucket, details.length)
        )}</div>`;
        const lines = details
          .map((d) => {
            const label = escapeHtml(getPartLabel(d.part));
            const qtyTxt = d.qty.toLocaleString('en-US');
            const extraStage = isPrintCompleted
              ? ` <span class="part-tag-other">${escapeHtml(describeOtherPartLocation(d))}</span>`
              : '';
            return `<div class="part-line part-active"><strong>${label}:</strong> <span class="num">${qtyTxt}</span>${extraStage}</div>`;
          })
          .join('');
        return `${summaryBadge}${lines}`;
      }

      const ordered = [
        ...details.filter((d) => d.isInCurrentBucket),
        ...details.filter((d) => !d.isInCurrentBucket)
      ];

      return ordered
        .map((d) => {
          const label = escapeHtml(getPartLabel(d.part));
          if (d.isInCurrentBucket) {
            return `<div class="part-line part-active"><strong>${label}:</strong> <span class="num">${d.qty.toLocaleString(
              'en-US'
            )}</span> <span class="part-tag-active${badgeToneClass}">(${escapeHtml(
              activeLabel
            )})</span></div>`;
          }
          return `<div class="part-line part-other"><strong>${label}:</strong> <span class="part-tag-other">${escapeHtml(
            describeOtherPartLocation(d)
          )}</span></div>`;
        })
        .join('');
    };

    const renderDefectsCellHtml = (it: ReadinessCardItem): string => {
      if (isSewingReady) {
        const targetDetails = it.partDetails.filter((d) => d.isInCurrentBucket);
        const list = targetDetails.length > 0 ? targetDetails : it.partDetails;
        const lines: string[] = [];
        let anyCounted = false;
        let anyShortage = false;
        let anyUncounted = false;

        list.forEach((d) => {
          const lastGood = d.hasAfterPrintQc
            ? d.counts.afterPrintGood
            : d.hasBeforePrintQc
            ? d.counts.beforePrintGood
            : null;
          if (d.actualCut > 0 && lastGood !== null) {
            anyCounted = true;
            const shortage = Math.max(0, d.actualCut - lastGood);
            if (shortage > 0) {
              anyShortage = true;
              lines.push(
                `<div class="bad">${escapeHtml(getPartLabel(d.part))}: -${shortage.toLocaleString(
                  'en-US'
                )} ق</div>`
              );
            } else {
              lines.push(
                `<div class="ok">${escapeHtml(getPartLabel(d.part))}: لا يوجد عجز</div>`
              );
            }
          } else {
            anyUncounted = true;
            lines.push(
              `<div class="muted">${escapeHtml(getPartLabel(d.part))}: لم يُعدّ بعد</div>`
            );
          }
        });

        if (!anyCounted) {
          return '<span class="muted">لم يُعدّ بعد</span>';
        }
        if (!anyShortage && !anyUncounted) {
          return '<span class="ok">لا يوجد عجز</span>';
        }
        return lines.join('');
      }

      if (isPrintCompleted) {
        const anyAfterPrint = it.partDetails.some((d) => d.hasAfterPrintQc);
        if (!anyAfterPrint) {
          return '<span class="warn">لم يُعدّ بعد</span>';
        }
        const lines: string[] = [];
        let anyShortage = false;
        let anyMissingAfterPrint = false;

        it.partDetails.forEach((d) => {
          if (!d.hasAfterPrintQc) {
            anyMissingAfterPrint = true;
            lines.push(
              `<div class="warn">${escapeHtml(getPartLabel(d.part))}: لم يُعدّ بعد</div>`
            );
            return;
          }
          const baseline =
            d.hasBeforePrintQc && d.counts.beforePrintGood > 0
              ? d.counts.beforePrintGood
              : d.actualCut;
          const shortage =
            baseline > 0
              ? Math.max(0, baseline - d.counts.afterPrintGood)
              : d.counts.afterPrintDefect;
          if (shortage > 0) {
            anyShortage = true;
            lines.push(
              `<div class="bad">عجز ${escapeHtml(getPartLabel(d.part))}: ${shortage.toLocaleString(
                'en-US'
              )} ق</div>`
            );
          } else {
            lines.push(
              `<div class="ok">${escapeHtml(getPartLabel(d.part))}: لا يوجد عجز</div>`
            );
          }
        });

        if (!anyShortage && !anyMissingAfterPrint) {
          return '<span class="ok">لا يوجد عجز</span>';
        }
        return lines.join('');
      }

      if (!it.hasIssue) return '<span class="muted">—</span>';
      const issueBits: string[] = [];
      if (it.totalDefects > 0) {
        issueBits.push(`${it.totalDefects.toLocaleString('en-US')} تالف`);
      }
      if (it.destShortage > 0) {
        issueBits.push(`${it.destShortage.toLocaleString('en-US')} عجز`);
      }
      if (it.photoShortage > 0) {
        issueBits.push(`${it.photoShortage.toLocaleString('en-US')} تصوير`);
      }
      return `<span class="bad">${issueBits.join(' • ') || '—'}</span>`;
    };

    const totalCols = 9 + (showDefectsCol ? 1 : 0) + (showVendorNotesCol ? 1 : 0);
    const hasBothTailCols = showDefectsCol && showVendorNotesCol;

    const rowsHtml = filteredItems
      .map((it, idx) => {
        const imgSrc = safeImageSrc(it.model.image);
        const partsHtml = renderSmartPartsHtml(it);
        const photoTxt =
          it.photoStatus === 'done'
            ? '<span class="ok">تم التصوير</span>'
            : it.photoStatus === 'sent'
            ? `<span class="warn">قيد التصوير${it.photoSentQty ? ` (${it.photoSentQty})` : ''}</span>`
            : '<span class="muted">لم يتصور</span>';

        const defectsTd = showDefectsCol
          ? `<td class="num">${renderDefectsCellHtml(it)}</td>`
          : '';
        const vendorNotesTd = showVendorNotesCol
          ? `<td class="text-right">${escapeHtml(it.activeVendors.join('، ') || it.notesSummary || '—')}</td>`
          : '';

        return `<tr>
          <td class="num muted">${idx + 1}</td>
          <td class="rd-img-cell">${
            imgSrc
              ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(it.model.model_code)}" class="rd-thumb" onerror="this.style.display='none'" />`
              : '<div class="rd-thumb-empty">بدون صورة</div>'
          }</td>
          <td class="text-right"><strong>${escapeHtml(it.model.model_code)}</strong><div style="font-size:8.5px;color:#64748b">${escapeHtml(it.model.model_type || '')}</div></td>
          <td>${escapeHtml(genderLabel(it.gender))}</td>
          <td>${escapeHtml(it.sizeCategoryName)}</td>
          <td class="text-right">${partsHtml}</td>
          <td class="num"><strong>${it.totalPieces.toLocaleString('en-US')}</strong></td>
          <td>${escapeHtml(it.sizes.join(' - ') || '—')}</td>
          <td>${photoTxt}</td>
          ${defectsTd}
          ${vendorNotesTd}
        </tr>`;
      })
      .join('');

    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الموديلات</span><span class="p-kpi-val">${kpis.totalModels.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">ولادي</span><span class="p-kpi-val">${kpis.boys.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">بناتي</span><span class="p-kpi-val">${kpis.girls.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي القطع / الأطقم</span><span class="p-kpi-val ok">${kpis.totalPieces.toLocaleString('en-US')}</span></div>
      </div>
      <table class="rd-table">
        <thead>
          <tr>
            <th style="width:3%">#</th>
            <th style="width:13%">الصورة</th>
            <th class="text-right" style="width:${hasBothTailCols ? '10%' : '11%'}">الموديل</th>
            <th style="width:${hasBothTailCols ? '5%' : '6%'}">الجنس</th>
            <th style="width:${hasBothTailCols ? '7%' : '8%'}">فئة المقاس</th>
            <th class="text-right" style="width:${hasBothTailCols ? '21%' : '24%'}">توزيع القطع</th>
            <th style="width:${hasBothTailCols ? '6%' : '7%'}">الإجمالي</th>
            <th style="width:8%">المقاسات</th>
            <th style="width:${hasBothTailCols ? '7%' : '8%'}">التصوير</th>
            ${showDefectsCol ? `<th style="width:${hasBothTailCols ? '10%' : '12%'}">عيوب / عجز</th>` : ''}
            ${showVendorNotesCol ? `<th class="text-right" style="width:${hasBothTailCols ? '10%' : '12%'}">جهة / ملاحظات</th>` : ''}
          </tr>
        </thead>
        <tbody>${rowsHtml || `<tr><td colspan="${totalCols}" class="muted">لا توجد موديلات مطابقة للفلتر الحالي.</td></tr>`}</tbody>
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
          `عدد الموديلات: ${kpis.totalModels.toLocaleString('en-US')}`,
          `إجمالي القطع: ${kpis.totalPieces.toLocaleString('en-US')}`
        ]
      },
      bodyHtml,
      extraCss: `
        table.rd-table { table-layout: fixed; }
        table.rd-table td.rd-img-cell { padding: 4px !important; text-align: center; vertical-align: middle; }
        .rd-thumb {
          width: 118px;
          height: 118px;
          object-fit: contain;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          background: #ffffff;
          display: block;
          margin: 0 auto;
        }
        .rd-thumb-empty {
          width: 118px;
          height: 118px;
          margin: 0 auto;
          border: 1px dashed #cbd5e1;
          border-radius: 6px;
          background: #f8fafc;
          color: #94a3b8;
          font-size: 9px;
          font-weight: 700;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .part-all-badge {
          display: inline-block;
          font-size: 9px;
          font-weight: 800;
          padding: 1.5px 6px;
          border-radius: 4px;
          background: #ecfdf5;
          color: #047857;
          border: 1px solid #a7f3d0;
          margin-bottom: 4px;
        }
        .part-all-badge.is-progress {
          background: #fffbeb;
          color: #b45309;
          border-color: #fde68a;
        }
        .part-all-badge.is-done {
          background: #eff6ff;
          color: #1d4ed8;
          border-color: #bfdbfe;
        }
        .part-line {
          margin: 2px 0;
          line-height: 1.45;
          font-size: 9.5px;
        }
        .part-line.part-active {
          color: #0f172a;
          font-weight: 700;
        }
        .part-line.part-other {
          color: #475569;
          font-weight: 600;
        }
        .part-tag-active {
          display: inline-block;
          font-size: 8.5px;
          font-weight: 800;
          color: #047857;
          background: #ecfdf5;
          border: 1px solid #a7f3d0;
          border-radius: 3px;
          padding: 0 4px;
          margin-right: 3px;
        }
        .part-tag-active.is-progress {
          color: #b45309;
          background: #fffbeb;
          border-color: #fde68a;
        }
        .part-tag-active.is-done {
          color: #1d4ed8;
          background: #eff6ff;
          border-color: #bfdbfe;
        }
        .part-tag-other {
          display: inline-block;
          font-size: 8.5px;
          font-weight: 700;
          color: #475569;
          background: #f1f5f9;
          border: 1px solid #cbd5e1;
          border-radius: 3px;
          padding: 0 5px;
        }
      `,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة كشف الجاهزية.'
    });
  };

  const advancedFilterCount = countActiveAdvancedFilters(funnelFilter);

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
    <div className="space-y-5 animate-in fade-in duration-200">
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
                <span className={`text-[11px] font-black px-2.5 py-0.5 rounded-full border ${cfg.accentBadge}`}>
                  بعد: {cfg.precedingLabel}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-[#9aa0a6] mt-1">
                متابعة فورية للموديلات الجاهزة للدخول أو الجارية حالياً أو المنتهية من مرحلة {cfg.label}.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-bold shadow-sm transition cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة (A4 أفقي)</span>
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition cursor-pointer"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>تصدير Excel</span>
            </button>
          </div>
        </div>

        {/* Segmented Switcher ("تم الانتهاء منها" gated by previous_models_view) */}
        <div
          className={`grid grid-cols-1 ${
            canSeePrevious ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
          } gap-2 bg-slate-100 dark:bg-[#28292c] p-1.5 rounded-2xl border border-slate-200 dark:border-[#3c4043]`}
        >
          <button
            type="button"
            onClick={() => setBucket('ready')}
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
              className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-black ${
                effectiveBucket === 'ready'
                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
              }`}
            >
              {indexed.ready.length}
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
              className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-black ${
                effectiveBucket === 'in_progress'
                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300'
                  : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
              }`}
            >
              {indexed.in_progress.length}
            </span>
          </button>

          {canSeePrevious && (
            <button
              type="button"
              onClick={() => setBucket('completed')}
              className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer ${
                effectiveBucket === 'completed'
                  ? 'bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3] shadow-sm ring-1 ring-slate-200 dark:ring-[#3c4043]'
                  : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
              }`}
            >
              <Layers
                className={`w-4 h-4 ${
                  effectiveBucket === 'completed'
                    ? 'text-blue-600 dark:text-blue-400'
                    : 'text-slate-400 dark:text-[#9aa0a6]'
                }`}
              />
              <span>تم الانتهاء منها</span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-mono font-black ${
                  effectiveBucket === 'completed'
                    ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300'
                    : 'bg-slate-200 dark:bg-[#323438] text-slate-600 dark:text-[#c4c7c5]'
                }`}
              >
                {indexed.completed.length}
              </span>
            </button>
          )}
        </div>

        {/* Dynamic KPI Summary Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3.5">
            <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] block">
              إجمالي الموديلات
            </span>
            <strong className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
              {kpis.totalModels.toLocaleString('en-US')}
            </strong>
            <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6] block mt-0.5">
              {bucketLabel}
            </span>
          </div>

          <div className="rounded-xl border border-blue-200/80 dark:border-blue-800/60 bg-blue-50/50 dark:bg-blue-950/40 p-3.5">
            <span className="text-[11px] font-bold text-blue-700 dark:text-blue-300 block">
              موديلات ولادي
            </span>
            <strong className="text-2xl font-black text-blue-900 dark:text-blue-100 font-mono">
              {kpis.boys.toLocaleString('en-US')}
            </strong>
            <span className="text-[10px] font-bold text-blue-600/80 dark:text-blue-400 block mt-0.5">
              {kpis.totalModels > 0 ? `${Math.round((kpis.boys / kpis.totalModels) * 100)}%` : '0%'}
            </span>
          </div>

          <div className="rounded-xl border border-pink-200/80 dark:border-pink-800/60 bg-pink-50/50 dark:bg-pink-950/40 p-3.5">
            <span className="text-[11px] font-bold text-pink-700 dark:text-pink-300 block">
              موديلات بناتي
            </span>
            <strong className="text-2xl font-black text-pink-900 dark:text-pink-100 font-mono">
              {kpis.girls.toLocaleString('en-US')}
            </strong>
            <span className="text-[10px] font-bold text-pink-600/80 dark:text-pink-400 block mt-0.5">
              {kpis.other > 0
                ? `+ ${kpis.other} أخرى`
                : kpis.totalModels > 0
                ? `${Math.round((kpis.girls / kpis.totalModels) * 100)}%`
                : '0%'}
            </span>
          </div>

          <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/40 p-3.5">
            <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 block">
              {stage === 'packaging' || stage === 'dest' ? 'إجمالي الأطقم التامة' : 'إجمالي القطع المتاحة'}
            </span>
            <strong className="text-2xl font-black text-emerald-900 dark:text-emerald-100 font-mono">
              {kpis.totalPieces.toLocaleString('en-US')}
            </strong>
            {stage !== 'packaging' && stage !== 'dest' && (
              <span className="text-[10px] font-bold text-emerald-700/80 dark:text-emerald-400 block mt-0.5">
                أطقم تقريبية: {kpis.totalSets.toLocaleString('en-US')}
              </span>
            )}
          </div>
        </div>

        {/* Search & Smart Filters Bar */}
        <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex flex-col gap-3">
          <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
            {/* Search */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث بكود الموديل، النوع، اللون، الورشة، أو الملاحظات..."
                className="w-full ps-9 pe-8 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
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
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-1 rounded-xl shrink-0">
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
                  className={`px-3 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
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
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
            >
              <option value="all">كل فئات المقاس</option>
              {sizeDefs.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>

            <SortBySelect
              value={sortBy}
              onChange={(v) => setSortBy(v as ReadinessSortKey)}
              options={READINESS_SORT_OPTIONS}
            />

            {/* Photo & Card Status Filter */}
            <select
              value={photoCardFilter}
              onChange={(e) => setPhotoCardFilter(e.target.value as PhotoCardFilter)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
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
            value={funnelFilter}
            onChange={setFunnelFilter}
            facilityLabel="الورشة / المطبعة"
            facilityOptions={readinessFacilityOptions}
            pieceOptions={readinessPieceOptions}
            factories={factories}
            modelTypes={readinessModelTypes}
          />
        </div>
      </div>

      {/* Rich Actionable Model Cards Grid */}
      {filteredItems.length > 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredItems.map((item) => {
            const { model } = item;
            const genderBadgeClass =
              item.gender === 'girls'
                ? 'bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
                : item.gender === 'boys'
                ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]';

            return (
              <div
                key={model.id}
                className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-500/50 p-4 shadow-sm hover:shadow-md transition flex flex-col justify-between gap-3.5"
              >
                {/* Top: Photo + Code + Badges */}
                <div className="flex items-start gap-3">
                  {model.image ? (
                    <ZoomableImage
                      src={model.image}
                      thumbSrc={model.image_thumb}
                      alt={model.model_code}
                      downloadName={`${model.model_code}.jpg`}
                      className="w-18 h-18 rounded-xl object-contain bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shrink-0 p-0.5"
                    />
                  ) : (
                    <div className="w-18 h-18 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-dashed border-slate-300 dark:border-[#3c4043] text-slate-400 dark:text-[#9aa0a6] flex flex-col items-center justify-center gap-0.5 shrink-0 text-[10px]">
                      <ImageOff className="w-4 h-4 text-slate-300 dark:text-[#8e918f]" />
                      <span className="font-bold">بدون صورة</span>
                    </div>
                  )}

                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-1.5">
                      <h3 className="font-black text-base text-slate-900 dark:text-[#e3e3e3] truncate">
                        {model.model_code}
                      </h3>
                      <span
                        className={`text-[10px] font-black px-2 py-0.5 rounded-full border shrink-0 ${genderBadgeClass}`}
                      >
                        {genderLabel(item.gender)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]">
                        <Tag className="w-3 h-3 text-slate-400 dark:text-[#9aa0a6]" />
                        {item.sizeCategoryName}
                      </span>
                      {model.model_type && (
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]">
                          {model.model_type}
                        </span>
                      )}
                    </div>

                    {item.activeVendors.length > 0 && (
                      <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-lg px-2 py-0.5 truncate">
                        الجهة الحالية: {item.activeVendors.join('، ')}
                        {item.expectedDate ? ` • متوقع ${item.expectedDate.slice(0, 10)}` : ''}
                      </p>
                    )}
                  </div>
                </div>

                {/* Quantities per Part */}
                <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-600 dark:text-[#c4c7c5]">
                      {stage === 'packaging' || stage === 'dest'
                        ? 'الأطقم التامة الجاهزة'
                        : 'الكمية المتاحة للمرحلة'}
                    </span>
                    <strong className="font-mono font-black text-slate-900 dark:text-[#e3e3e3] text-sm">
                      {item.totalPieces.toLocaleString('en-US')}{' '}
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        {stage === 'packaging' || stage === 'dest' ? 'طقم' : 'قطعة'}
                      </span>
                    </strong>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {item.partQuantities.map(({ part, qty }) => {
                      const isRelevant = item.relevantParts.includes(part);
                      return (
                        <span
                          key={part}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
                            isRelevant
                              ? 'bg-white dark:bg-[#1e1f20] border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] shadow-2xs'
                              : 'bg-slate-100/70 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#9aa0a6]'
                          }`}
                        >
                          <span>{PART_EMOJI[part]}</span>
                          <span>{getPartLabel(part)}:</span>
                          <strong className="font-mono">{qty.toLocaleString('en-US')}</strong>
                        </span>
                      );
                    })}
                  </div>
                </div>

                {/* Dynamic Routing Live Pieces Summary Strip */}
                {model.routing_mode === 'custom' && (
                  <ModelRoutingCompactCardStrip
                    model={model}
                    onOpenDetails={(m) => setRoutingTrackerModel(m)}
                  />
                )}

                {/* Colors & Sizes */}
                <div className="space-y-1.5 text-[11px]">
                  {item.colors.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="font-black text-slate-600 dark:text-[#9aa0a6] me-1">الألوان:</span>
                      {item.colors.slice(0, 6).map((c) => (
                        <span
                          key={c}
                          className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold"
                        >
                          {c}
                        </span>
                      ))}
                      {item.colors.length > 6 && (
                        <span className="text-slate-400 dark:text-[#9aa0a6] font-bold">
                          +{item.colors.length - 6}
                        </span>
                      )}
                    </div>
                  )}
                  {item.sizes.length > 0 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="font-black text-slate-600 dark:text-[#9aa0a6] me-1">المقاسات:</span>
                      {item.sizes.map((sz) => (
                        <span
                          key={sz}
                          className="px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-mono font-bold text-[10px]"
                        >
                          {sz}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Packaging Status Indicators: Photography & Card/Barcode */}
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
                        ? `قيد التصوير${item.photoSentQty ? ` (${item.photoSentQty} عينة)` : ''}`
                        : 'لم يتصور'}
                    </span>
                  </span>

                  {/* Quick Accessories Readiness Status / Toggle Pill */}
                  {allowConfirmAccessories ? (
                    <button
                      type="button"
                      disabled={togglingAccModelId === model.id}
                      onClick={() => void handleQuickToggleAccessoriesReady(model)}
                      title={
                        model.accessories_ready_for_sewing
                          ? `تم تأكيد جاهزية الإكسسوارات للمكن${model.accessories_ready_confirmed_by ? ` بواسطة ${model.accessories_ready_confirmed_by}` : ''} — اضغط لإلغاء التأكيد`
                          : 'اضغط لتأكيد جاهزية إكسسوارات الموديل للمكن'
                      }
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-black transition cursor-pointer disabled:opacity-60 ${
                        model.accessories_ready_for_sewing
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700/70 hover:bg-emerald-100 dark:hover:bg-emerald-900/50'
                          : model.entered_sewing_without_accessories_confirmation
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-400 dark:border-amber-600/80 hover:bg-amber-200/70'
                          : 'bg-amber-50 dark:bg-[#28292c] text-amber-800 dark:text-amber-300 border-amber-200 dark:border-[#3c4043] hover:bg-amber-100 dark:hover:bg-[#333539]'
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
                          ? `تم تأكيد جاهزية الإكسسوارات للمكن${model.accessories_ready_confirmed_by ? ` بواسطة ${model.accessories_ready_confirmed_by}` : ''}`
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
                        {model.accessories_ready_for_sewing ? 'إكسسوار جاهز ✓' : 'إكسسوار غير مؤكد'}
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
                      📷 {item.photoOutstanding} عينة محتجزة
                    </span>
                  )}
                </div>

                {/* Defects & Notes Summary */}
                {(item.hasIssue || item.notesSummary) && (
                  <div className="space-y-1">
                    {item.hasIssue && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-black text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-2.5 py-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        {item.totalDefects > 0 && <span>توالف فرز: {item.totalDefects}</span>}
                        {item.destShortage > 0 && <span>• عجز دَست: {item.destShortage}</span>}
                        {item.photoShortage > 0 && <span>• عجز تصوير: {item.photoShortage}</span>}
                      </div>
                    )}
                    {item.notesSummary && (
                      <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl px-2.5 py-1.5 line-clamp-2">
                        {item.notesSummary}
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
      ) : (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-12 text-center space-y-2 shadow-sm">
          <StageIcon className="w-10 h-10 mx-auto text-slate-300 dark:text-[#8e918f]" />
          <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
            لا توجد موديلات في حالة «{bucketLabel}» لمرحلة {cfg.label}
          </p>
          <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
            {hasActiveFilters
              ? 'جرّب تعديل أو مسح الفلاتر لعرض باقي الموديلات.'
              : bucket === 'ready'
              ? `ستظهر الموديلات هنا تلقائياً فور انتهائها من مرحلة «${cfg.precedingLabel}».`
              : 'لا توجد موديلات مطابقة حالياً.'}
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
