import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Clock,
  Edit3,
  ExternalLink,
  FileText,
  Filter,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  RotateCcw,
  Scale,
  Scissors,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  User as UserIcon,
  Wrench,
  X,
  Zap
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import {
  FabricAuditBatchReconcileResult,
  FabricAuditDiscrepancyRow,
  FabricAuditResponse,
  MaterialAnomalyEventItem,
  MaterialAnomalyType
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { FabricAutoReconcileWizardModal } from './FabricAutoReconcileWizardModal';
import { MaterialAnomalyTriageModal } from './MaterialAnomalyTriageModal';

type StatusFilter = 'open' | 'resolved' | 'all';
type FabricAuditFilterMode = 'design' | 'cutting' | 'all';

const normalizeArabicSearch = (input: string): string =>
  toLatinDigits(String(input || ''))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();

const rowHasDesignMismatch = (row: FabricAuditDiscrepancyRow): boolean =>
  typeof row.has_design_mismatch === 'boolean'
    ? row.has_design_mismatch
    : Math.abs(Number(row.design_vs_issued_diff_kg ?? row.discrepancy_kg ?? 0)) >= 0.01;

const rowHasCuttingMismatch = (row: FabricAuditDiscrepancyRow): boolean =>
  typeof row.has_cutting_mismatch === 'boolean'
    ? row.has_cutting_mismatch
    : Number(row.cut_vs_issued_diff_kg ?? row.cut_minus_issued_kg ?? 0) > 0.01;

const rowDesignDiff = (row: FabricAuditDiscrepancyRow): number =>
  Number(row.design_vs_issued_diff_kg ?? row.discrepancy_kg ?? 0);

const rowCutDiff = (row: FabricAuditDiscrepancyRow): number =>
  Number(row.cut_vs_issued_diff_kg ?? row.cut_minus_issued_kg ?? 0);

const ANOMALY_TYPE_OPTIONS: { value: 'all' | MaterialAnomalyType; label: string }[] = [
  { value: 'all', label: 'جميع أنواع الانحرافات' },
  { value: 'post_cutting_fabric_edit', label: 'تعديل قماش بعد القص' },
  { value: 'post_issue_accessory_edit', label: 'تعديل إكسسوارات بعد الصرف/القص' },
  { value: 'routing_change_with_materials', label: 'تعديل خط السير لموديل عليه خامات' },
  { value: 'manual_stock_adjustment', label: 'تعديل يدوي مباشر لرصيد المخزن' },
  { value: 'deleted_model_unrefunded', label: 'موديل محذوف بأرصدة غير مستردة' }
];

const formatTimestamp = (iso?: string | null): string => {
  if (!iso) return '—';
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return toLatinDigits(iso);
    const yyyy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    const hh = String(dt.getHours()).padStart(2, '0');
    const min = String(dt.getMinutes()).padStart(2, '0');
    return toLatinDigits(`${yyyy}-${mm}-${dd} ${hh}:${min}`);
  } catch {
    return toLatinDigits(iso);
  }
};

const formatNum = (val: any): string => {
  if (val === null || val === undefined || val === '') return '—';
  const n = Number(val);
  if (!Number.isFinite(n)) return toLatinDigits(String(val));
  const rounded = Math.round(n * 1000) / 1000;
  return toLatinDigits(String(rounded));
};

const extractPrimaryMetric = (
  payload: Record<string, any>,
  materialType: MaterialAnomalyEventItem['material_type']
): { label: string; value: string; unit: string; stock: string | null; extra: string[] } => {
  const unit = String(payload?.unit || (materialType === 'fabric' ? 'كجم' : 'قطعة'));
  const extra: string[] = [];

  if (payload?.part_name) extra.push(`الجزء: ${payload.part_name}`);
  if (payload?.color_name || payload?.color_code) {
    extra.push(
      `اللون: ${[payload.color_name, payload.color_code].filter(Boolean).join(' - ')}`
    );
  }
  if (payload?.spread_number) extra.push(`فرشة #${toLatinDigits(payload.spread_number)}`);
  if (payload?.layers_count !== undefined && payload?.target_kind === 'cutting_record') {
    extra.push(`الراقات: ${toLatinDigits(payload.layers_count)}`);
  }
  if (payload?.pieces_count !== undefined && payload?.target_kind === 'cutting_record') {
    extra.push(`القطع: ${toLatinDigits(payload.pieces_count)}`);
  }
  if (payload?.notes) extra.push(`ملاحظة: ${payload.notes}`);

  const hasStock =
    payload?.warehouse_stock !== undefined &&
    payload?.warehouse_stock !== null &&
    payload?.target_kind !== 'cutting_record' &&
    payload?.target_kind !== 'routing';

  const stock = hasStock ? `${formatNum(payload.warehouse_stock)} ${unit}` : null;

  if (payload?.target_kind === 'model_requirement') {
    return {
      label: 'الوزن / الكمية على الموديل',
      value: formatNum(payload.weight_kg),
      unit,
      stock,
      extra
    };
  }
  if (payload?.target_kind === 'model_accessory') {
    const qty = payload.is_issued ? payload.issued_qty : payload.planned_quantity;
    return {
      label: payload.is_issued ? 'الكمية المصروفة للموديل' : 'الكمية المخططة للموديل',
      value: formatNum(qty),
      unit,
      stock,
      extra
    };
  }
  if (payload?.target_kind === 'fabric_color' || payload?.target_kind === 'accessory') {
    return {
      label: 'رصيد المخزن',
      value: formatNum(payload.warehouse_stock),
      unit,
      stock: null,
      extra
    };
  }
  if (payload?.target_kind === 'cutting_record') {
    return {
      label: 'وزن الفرشة',
      value: formatNum(payload.layer_weight),
      unit,
      stock: null,
      extra
    };
  }
  if (payload?.target_kind === 'routing') {
    return {
      label: 'وضع خط السير',
      value: payload.routing_mode === 'custom' ? 'ديناميكي مخصص' : 'تقليدي (Legacy)',
      unit: '',
      stock: null,
      extra: [
        ...(payload.pieces_count !== undefined
          ? [`القطع: ${toLatinDigits(payload.pieces_count)}`]
          : []),
        ...(payload.total_steps !== undefined
          ? [`الخطوات: ${toLatinDigits(payload.total_steps)}`]
          : [])
      ]
    };
  }
  return {
    label: 'القيمة المسجلة',
    value: formatNum(payload?.weight_kg ?? payload?.warehouse_stock ?? payload?.issued_qty ?? '—'),
    unit,
    stock,
    extra
  };
};

interface MaterialAnomalyMonitorViewProps {
  onOpenModelCutting?: (modelId: string) => void;
  onOpenModelDetails?: (modelId: string) => void;
}

export const MaterialAnomalyMonitorView: React.FC<MaterialAnomalyMonitorViewProps> = ({
  onOpenModelCutting,
  onOpenModelDetails
}) => {
  const {
    canViewMaterialAnomalies,
    canResolveMaterialAnomalies,
    hasPermission,
    addFlashMessage,
    refreshState,
    setLocalMaterialAnomalyCounts,
    refreshMaterialAnomalySummary
  } = useApp();

  const canView = canViewMaterialAnomalies();
  const canResolve = canResolveMaterialAnomalies();
  const canJumpToCutting = Boolean(onOpenModelCutting) && hasPermission('cutting');

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('open');
  const [typeFilter, setTypeFilter] = useState<'all' | MaterialAnomalyType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [items, setItems] = useState<MaterialAnomalyEventItem[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [criticalCount, setCriticalCount] = useState(0);
  const [resolvedCount, setResolvedCount] = useState(0);
  const [loading, setLoading] = useState(false);

  // Per-card inline remediation state
  const [busyId, setBusyId] = useState<number | null>(null);
  const [activeCorrectId, setActiveCorrectId] = useState<number | null>(null);
  const [correctValueDraft, setCorrectValueDraft] = useState('');
  const [correctNoteDraft, setCorrectNoteDraft] = useState('');
  const [activeIgnoreId, setActiveIgnoreId] = useState<number | null>(null);
  const [ignoreNoteDraft, setIgnoreNoteDraft] = useState('');

  // Custom dropdown for anomaly type filter (ZERO native <select>)
  const [typeDropdownOpen, setTypeDropdownOpen] = useState(false);
  const typeDropdownRef = useRef<HTMLDivElement | null>(null);

  // Bulk Approve & 1-by-1 Triage Mode state
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkIncludeCritical, setBulkIncludeCritical] = useState(true);
  const [bulkNoteDraft, setBulkNoteDraft] = useState('اعتماد جماعي بعد المراجعة');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);

  const filteredOpenAnomalies = useMemo(
    () => items.filter((ev) => ev.status === 'open'),
    [items]
  );
  const filteredOpenCriticalCount = useMemo(
    () => filteredOpenAnomalies.filter((ev) => ev.severity === 'critical').length,
    [filteredOpenAnomalies]
  );
  const bulkTargetCount = useMemo(
    () =>
      bulkIncludeCritical
        ? filteredOpenAnomalies.length
        : filteredOpenAnomalies.filter((ev) => ev.severity !== 'critical').length,
    [filteredOpenAnomalies, bulkIncludeCritical]
  );

  useEffect(() => {
    if (!typeDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (typeDropdownRef.current && !typeDropdownRef.current.contains(e.target as Node)) {
        setTypeDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [typeDropdownOpen]);

  useModalBackHandler(bulkModalOpen, () => {
    if (!bulkBusy) setBulkModalOpen(false);
  });

  // Deleted-models recovery scan modal / drawer state
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundReport, setRefundReport] = useState<any | null>(null);

  // Historical Fabric Discrepancy Scanner & Reconciliation state (on-demand)
  const [fabricAuditLoading, setFabricAuditLoading] = useState(false);
  const [fabricAuditData, setFabricAuditData] = useState<FabricAuditResponse | null>(null);
  const [auditFilterMode, setAuditFilterMode] = useState<FabricAuditFilterMode>('design');
  const [auditFilterTouched, setAuditFilterTouched] = useState(false);
  const [auditSearchQuery, setAuditSearchQuery] = useState('');
  const [reconcileTarget, setReconcileTarget] = useState<FabricAuditDiscrepancyRow | null>(null);
  const [reconcileMode, setReconcileMode] = useState<'sync_to_planned' | 'sync_to_actual_cut'>(
    'sync_to_actual_cut'
  );
  const [reconcileNote, setReconcileNote] = useState('');
  const [reconcileBusy, setReconcileBusy] = useState(false);
  const [autoWizardOpen, setAutoWizardOpen] = useState(false);

  const auditSearchFilteredRows = useMemo(() => {
    const allRows = fabricAuditData?.rows || [];
    const q = normalizeArabicSearch(auditSearchQuery);
    if (!q) return allRows;
    return allRows.filter((row) => {
      const haystack = normalizeArabicSearch(
        `${row.model_code} ${row.model_type} ${row.fabric_name} ${row.color_code} ${row.color_name} ${row.model_status}`
      );
      return haystack.includes(q);
    });
  }, [fabricAuditData, auditSearchQuery]);

  const auditCounts = useMemo(() => {
    let design = 0;
    let cutting = 0;
    for (const row of auditSearchFilteredRows) {
      if (rowHasDesignMismatch(row)) design += 1;
      if (rowHasCuttingMismatch(row)) cutting += 1;
    }
    return {
      design,
      cutting,
      all: auditSearchFilteredRows.length
    };
  }, [auditSearchFilteredRows]);

  const filteredAuditRows = useMemo(() => {
    const subset = auditSearchFilteredRows.filter((row) => {
      if (auditFilterMode === 'design') return rowHasDesignMismatch(row);
      if (auditFilterMode === 'cutting') return rowHasCuttingMismatch(row);
      return true;
    });
    const sortMag = (row: FabricAuditDiscrepancyRow): number => {
      if (auditFilterMode === 'design') return Math.abs(rowDesignDiff(row));
      if (auditFilterMode === 'cutting') return Math.max(0, rowCutDiff(row));
      return Math.max(Math.abs(rowDesignDiff(row)), Math.max(0, rowCutDiff(row)));
    };
    return [...subset].sort(
      (a, b) =>
        sortMag(b) - sortMag(a) ||
        a.model_code.localeCompare(b.model_code) ||
        a.color_code.localeCompare(b.color_code)
    );
  }, [auditSearchFilteredRows, auditFilterMode]);

  const dynamicAuditSummary = useMemo(() => {
    const modelIds = new Set<string>();
    let underKg = 0;
    let overKg = 0;
    for (const row of filteredAuditRows) {
      modelIds.add(String(row.model_id));
      if (auditFilterMode === 'design') {
        const diff = rowDesignDiff(row);
        if (diff > 0) underKg += diff;
        else if (diff < 0) overKg += Math.abs(diff);
      } else if (auditFilterMode === 'cutting') {
        const cutDiff = rowCutDiff(row);
        if (cutDiff > 0) underKg += cutDiff;
      } else {
        const diff = rowDesignDiff(row);
        const cutDiff = rowCutDiff(row);
        if (rowHasDesignMismatch(row)) {
          if (diff > 0) underKg += diff;
          else if (diff < 0) overKg += Math.abs(diff);
        } else if (cutDiff > 0) {
          underKg += cutDiff;
        }
      }
    }
    return {
      affected_models_count: modelIds.size,
      affected_rows_count: filteredAuditRows.length,
      total_under_deducted_kg: Math.round(underKg * 1000) / 1000,
      total_over_deducted_kg: Math.round(overKg * 1000) / 1000
    };
  }, [filteredAuditRows, auditFilterMode]);

  useModalBackHandler(Boolean(reconcileTarget), () => {
    if (!reconcileBusy) setReconcileTarget(null);
  });

  const handleRunFabricAudit = useCallback(async () => {
    if (!canView || fabricAuditLoading) return;
    setFabricAuditLoading(true);
    try {
      const report = await api.getFabricAudit();
      setFabricAuditData(report);
      const rows = report?.rows || [];
      if (!auditFilterTouched && rows.length > 0) {
        const hasAnyDesign = rows.some((r) => rowHasDesignMismatch(r));
        setAuditFilterMode(hasAnyDesign ? 'design' : 'all');
      }
      if (rows.length === 0) {
        addFlashMessage('فحص فروقات القماش مكتمل: لا توجد فروقات تاريخية بين التصميم ودفتر المخزن', 'success');
      }
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تشغيل فحص فروقات القماش التاريخية', 'danger');
    } finally {
      setFabricAuditLoading(false);
    }
  }, [canView, fabricAuditLoading, auditFilterTouched, addFlashMessage]);

  const openReconcileModal = (row: FabricAuditDiscrepancyRow) => {
    setReconcileTarget(row);
    setReconcileMode(row.can_sync_to_actual_cut ? 'sync_to_actual_cut' : 'sync_to_planned');
    setReconcileNote('');
  };

  const handleAutoWizardClose = useCallback(
    async (didMutate: boolean, summary?: FabricAuditBatchReconcileResult) => {
      setAutoWizardOpen(false);
      if (summary && summary.reconciled_count > 0) {
        addFlashMessage(
          `تمت تسوية ${toLatinDigits(summary.reconciled_count)} بند بنجاح${
            summary.skipped_count > 0
              ? ` (تم تخطي ${toLatinDigits(summary.skipped_count)} بند)`
              : ''
          }`,
          'success'
        );
      }
      if (didMutate || summary) {
        setFabricAuditLoading(true);
        try {
          await Promise.all([
            refreshState(),
            refreshMaterialAnomalySummary(),
            api.getFabricAudit().then((fresh) => setFabricAuditData(fresh))
          ]);
        } catch (err: any) {
          addFlashMessage(err?.message || 'تعذر تحديث جدول فروقات القماش بعد التسوية', 'danger');
        } finally {
          setFabricAuditLoading(false);
        }
      }
    },
    [addFlashMessage, refreshState, refreshMaterialAnomalySummary]
  );

  const handleConfirmReconcile = async () => {
    if (!canResolve || !reconcileTarget || reconcileBusy) return;
    setReconcileBusy(true);
    try {
      const res = await api.reconcileFabricAudit({
        model_id: reconcileTarget.model_id,
        fabric_color_id: reconcileTarget.fabric_color_id,
        mode: reconcileMode,
        note: reconcileNote.trim()
      });
      const modeLabel =
        reconcileMode === 'sync_to_actual_cut' ? 'المقصوص الفعلي' : 'رقم التصميم';
      addFlashMessage(
        `تمت تسوية فرق القماش للموديل ${toLatinDigits(reconcileTarget.model_code)} (${reconcileTarget.color_code}) على ${modeLabel} بنجاح (المصروف الفعلي الآن: ${formatNum(res?.actual_issued_kg)} ${reconcileTarget.unit})`,
        'success'
      );
      setReconcileTarget(null);
      setReconcileNote('');
      await Promise.all([
        refreshState(),
        refreshMaterialAnomalySummary(),
        api.getFabricAudit().then((fresh) => setFabricAuditData(fresh))
      ]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ تسوية فرق القماش', 'danger');
    } finally {
      setReconcileBusy(false);
    }
  };

  const loadAnomalies = useCallback(async () => {
    if (!canView) return;
    setLoading(true);
    try {
      const res = await api.getMaterialAnomalies({
        status: statusFilter,
        anomaly_type: typeFilter,
        search: searchQuery.trim() || undefined
      });
      setItems(Array.isArray(res?.results) ? res.results : []);
      const nextOpen = Number(res?.open_count || 0);
      const nextCrit = Number(res?.critical_count || 0);
      setOpenCount(nextOpen);
      setCriticalCount(nextCrit);
      setResolvedCount(Number(res?.resolved_count || 0));
      setLocalMaterialAnomalyCounts(nextOpen, nextCrit);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحميل أحداث رقابة الخامات والانحرافات', 'danger');
    } finally {
      setLoading(false);
    }
  }, [canView, statusFilter, typeFilter, searchQuery, addFlashMessage]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadAnomalies();
    }, searchQuery ? 220 : 0);
    return () => window.clearTimeout(timer);
  }, [loadAnomalies, searchQuery]);

  const applyInstantLocalApproval = useCallback(
    (approvedIds: number[], nextCounts?: { open?: number; critical?: number; resolved?: number }) => {
      const idSet = new Set(approvedIds);
      const removedOpenEvents = items.filter((ev) => idSet.has(ev.id) && ev.status === 'open');
      const deltaOpen = removedOpenEvents.length;
      const deltaCrit = removedOpenEvents.filter((ev) => ev.severity === 'critical').length;

      const resolvedOpen =
        nextCounts?.open !== undefined ? nextCounts.open : Math.max(0, openCount - deltaOpen);
      const resolvedCrit =
        nextCounts?.critical !== undefined
          ? nextCounts.critical
          : Math.max(0, criticalCount - deltaCrit);
      const resolvedDone =
        nextCounts?.resolved !== undefined ? nextCounts.resolved : resolvedCount + deltaOpen;

      setItems((prev) =>
        statusFilter === 'open'
          ? prev.filter((ev) => !idSet.has(ev.id))
          : prev.map((ev) =>
              idSet.has(ev.id)
                ? { ...ev, status: 'ignored', status_label: 'معتمد' }
                : ev
            )
      );
      setOpenCount(resolvedOpen);
      setCriticalCount(resolvedCrit);
      setResolvedCount(resolvedDone);
      setLocalMaterialAnomalyCounts(resolvedOpen, resolvedCrit);
    },
    [items, openCount, criticalCount, resolvedCount, statusFilter, setLocalMaterialAnomalyCounts]
  );

  const handleIgnore = async (ev: MaterialAnomalyEventItem, customNote?: string): Promise<boolean> => {
    if (!canResolve || busyId !== null) return false;
    setBusyId(ev.id);
    try {
      const noteToUse = customNote !== undefined ? customNote : ignoreNoteDraft.trim();
      await api.ignoreMaterialAnomaly(ev.id, noteToUse);
      applyInstantLocalApproval([ev.id]);
      addFlashMessage('تم اعتماد الحدث وتوثيقه في سجل التدقيق بنجاح', 'success');
      setActiveIgnoreId(null);
      setIgnoreNoteDraft('');
      return true;
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر اعتماد الحدث', 'danger');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const handleBulkApproveConfirm = async () => {
    if (!canResolve || bulkBusy || bulkTargetCount === 0) return;
    setBulkBusy(true);
    try {
      const targetIds = filteredOpenAnomalies
        .filter((ev) => bulkIncludeCritical || ev.severity !== 'critical')
        .map((ev) => ev.id);
      const res = await api.bulkApproveMaterialAnomalies({
        anomaly_ids: targetIds,
        anomaly_type: typeFilter !== 'all' ? typeFilter : undefined,
        search: searchQuery.trim() || undefined,
        include_critical: bulkIncludeCritical,
        resolution_note: bulkNoteDraft.trim() || 'اعتماد جماعي بعد المراجعة'
      });
      applyInstantLocalApproval(res.approved_ids || targetIds, {
        open: res.open_count,
        critical: res.critical_count,
        resolved: res.resolved_count
      });
      setBulkModalOpen(false);
      addFlashMessage(
        `تم اعتماد ${toLatinDigits(res.approved_count)} بند دفعة واحدة وتوثيق العملية في سجل التدقيق`,
        'success'
      );
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ الاعتماد الجماعي', 'danger');
    } finally {
      setBulkBusy(false);
    }
  };

  const handlePromoteConsumable = async (
    ev: MaterialAnomalyEventItem,
    customNote?: string
  ): Promise<{ ok: boolean; approvedIds: number[] }> => {
    if (!canResolve || busyId !== null) return { ok: false, approvedIds: [] };
    setBusyId(ev.id);
    try {
      const res = await api.promoteMaterialAnomalyConsumable(
        ev.id,
        customNote || 'تعيين كصنف استهلاكي عام + اعتماد'
      );
      const approvedIds = Array.isArray(res.approved_ids) && res.approved_ids.length > 0
        ? res.approved_ids
        : [ev.id];
      applyInstantLocalApproval(approvedIds, {
        open: res.open_count,
        critical: res.critical_count,
        resolved: res.resolved_count
      });
      addFlashMessage(
        `تم تعيين «${res.accessory_name}» كصنف استهلاكي عام واعتماد ${toLatinDigits(
          res.approved_count
        )} بلاغ انحراف مرتبط به`,
        'success'
      );
      void refreshState();
      return { ok: true, approvedIds };
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تعيين الصنف كاستهلاكي عام', 'danger');
      return { ok: false, approvedIds: [] };
    } finally {
      setBusyId(null);
    }
  };

  const handleRevert = async (ev: MaterialAnomalyEventItem, customNote?: string): Promise<boolean> => {
    if (!canResolve || busyId !== null) return false;
    if (customNote === undefined) {
      const confirmed = window.confirm(
        `هل أنت متأكد من التراجع عن هذا التعديل (${ev.anomaly_type_label})؟\nسيتم استعادة القيمة السابقة وتسوية رصيد المخزن ذرياً وتسجيل حركة مخزنية رسمية.`
      );
      if (!confirmed) return false;
    }
    setBusyId(ev.id);
    try {
      await api.revertMaterialAnomaly(ev.id, customNote || '');
      addFlashMessage('تم التراجع عن التعديل وتسوية رصيد المخزن ذرياً بنجاح', 'success');
      await Promise.all([loadAnomalies(), refreshMaterialAnomalySummary(), refreshState()]);
      return true;
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ التراجع عن التعديل', 'danger');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const handleCorrectSubmit = async (
    ev: MaterialAnomalyEventItem,
    overrideVal?: string,
    overrideNote?: string
  ): Promise<boolean> => {
    if (!canResolve || busyId !== null) return false;
    const normalized = toLatinDigits(overrideVal !== undefined ? overrideVal : correctValueDraft).trim();
    if (!normalized || Number.isNaN(Number(normalized)) || Number(normalized) < 0) {
      addFlashMessage('يرجى إدخال قيمة رقمية صحيحة غير سالبة للتصحيح اليدوي', 'warning');
      return false;
    }
    setBusyId(ev.id);
    try {
      const noteToUse = overrideNote !== undefined ? overrideNote : correctNoteDraft.trim();
      await api.correctMaterialAnomaly(ev.id, normalized, noteToUse);
      addFlashMessage(
        `تم تطبيق التصحيح اليدوي (${toLatinDigits(normalized)}) وتسوية رصيد المخزن بنجاح`,
        'success'
      );
      setActiveCorrectId(null);
      setCorrectValueDraft('');
      setCorrectNoteDraft('');
      await Promise.all([loadAnomalies(), refreshMaterialAnomalySummary(), refreshState()]);
      return true;
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ التصحيح اليدوي', 'danger');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const handleRefundDeletedInventory = async () => {
    if (!canResolve || refundBusy) return;
    setRefundBusy(true);
    setRefundReport(null);
    try {
      const result = await api.refundDeletedInventory();
      setRefundReport(result);
      const count = result?.total_models_refunded ?? 0;
      if (count > 0) {
        addFlashMessage(
          `تم استرداد خامات وإكسسوارات ${toLatinDigits(count)} موديل محذوف إلى المخزن بنجاح (قماش ${toLatinDigits(
            result?.total_fabric_quantity ?? 0
          )} + إكسسوارات ${toLatinDigits(result?.total_accessories_quantity ?? 0)})`,
          'success'
        );
      } else {
        addFlashMessage('لا توجد موديلات محذوفة لها خامات مصروفة بانتظار الاسترداد', 'info');
      }
      await Promise.all([refreshState(), loadAnomalies(), refreshMaterialAnomalySummary()]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل فحص واسترداد خامات الموديلات المحذوفة', 'danger');
    } finally {
      setRefundBusy(false);
    }
  };

  if (!canView) {
    return (
      <div className="p-8 text-center bg-rose-50 dark:bg-rose-950/30 rounded-3xl border border-rose-200 dark:border-rose-800/60">
        <ShieldAlert className="w-12 h-12 text-rose-600 dark:text-rose-400 mx-auto mb-3" />
        <h3 className="text-lg font-black text-rose-900 dark:text-rose-200">
          منطقة رقابية مقيدة بالصلاحيات
        </h3>
        <p className="text-xs sm:text-sm text-rose-700 dark:text-rose-300 mt-1">
          شاشة «رقابة الخامات والانحرافات» متاحة فقط للمستخدمين الحاصلين على صلاحية استلام إشعارات
          وعرض رقابة الخامات أو صلاحية الاعتماد والتصحيح.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5 min-w-0 overflow-x-hidden">
      {/* Row 1: Two-Row Page Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 shrink-0">
              <ShieldAlert className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                  رقابة الخامات والانحرافات
                </h3>
                {openCount > 0 && (
                  <span className="px-2.5 py-0.5 rounded-full bg-rose-600 text-white text-[11px] font-black tabular-nums">
                    {toLatinDigits(openCount)} مفتوحة
                  </span>
                )}
                {criticalCount > 0 && (
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700/60 text-[11px] font-black tabular-nums">
                    {toLatinDigits(criticalCount)} حرج
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                رصد فوري لتعديلات القماش والإكسسوارات بعد القص والصرف والتعديلات اليدوية لرصيد المخزن مع تسوية ذرية كاملة.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
            {canResolve && (
              <button
                type="button"
                onClick={() => setRecoveryOpen((v) => !v)}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-indigo-600 dark:text-[#8ab4f8]" />
                <span>فحص استرداد الموديلات المحذوفة</span>
              </button>
            )}
            <button
              type="button"
              onClick={loadAnomalies}
              disabled={loading}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>
          </div>
        </div>

        {/* Read-only notice for alerts-only viewers */}
        {!canResolve && (
          <div className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-amber-800 dark:text-amber-300 text-xs font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              وضع العرض والرقابة فقط: يمكنك متابعة جميع الانحرافات والفروقات، بينما إجراءات الاعتماد
              والتراجع والتصحيح اليدوي تتطلب صلاحية «اعتماد وتصحيح انحرافات الخامات».
            </span>
          </div>
        )}

        {/* Secondary Deleted-Models Recovery Card (migrated cleanly from Global Settings) */}
        {recoveryOpen && canResolve && (
          <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] p-4 space-y-3 animate-in fade-in duration-150">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] shrink-0">
                  <RotateCcw className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    فحص واسترداد خامات الموديلات المحذوفة سابقاً
                  </h4>
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] mt-0.5 leading-relaxed">
                    فحص آمن وقابل للتكرار للموديلات المحذوفة سابقاً لإعادة صافي ما صُرف فعلياً من
                    قماش وإكسسوارات وخامات تغليف إلى المخزن دون أي تكرار في الاسترداد.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRecoveryOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-200/70 dark:hover:bg-[#3c4043] cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {refundReport && (
              <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-3 space-y-2 max-h-56 overflow-y-auto">
                <p className="text-[11px] font-black text-slate-800 dark:text-[#e3e3e3]">
                  نتيجة الفحص: {toLatinDigits(refundReport.total_models_refunded ?? 0)} موديل تم
                  استرداد أرصدته
                  {Number(refundReport.total_deleted_models ?? 0) > 0
                    ? ` (من إجمالي ${toLatinDigits(refundReport.total_deleted_models)} موديل محذوف)`
                    : ''}
                </p>
                {(refundReport.refunded_models || []).map((m: any) => (
                  <div
                    key={m.model_id || m.model_code}
                    className="border border-slate-200 dark:border-[#3c4043] rounded-lg p-2 space-y-0.5"
                  >
                    <p className="text-[11px] font-black text-slate-800 dark:text-[#e3e3e3]">
                      {toLatinDigits(m.model_code)}
                    </p>
                    {(m.fabric_details || []).map((f: any) => (
                      <p
                        key={`fab-${m.model_code}-${f.color_id}`}
                        className="text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5]"
                      >
                        قماش: {f.fabric_name} ({f.color_code}) +{toLatinDigits(f.quantity)}{' '}
                        {f.unit}
                      </p>
                    ))}
                    {(m.accessory_details || []).map((a: any) => (
                      <p
                        key={`acc-${m.model_code}-${a.accessory_id}`}
                        className="text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5]"
                      >
                        إكسسوار: {a.accessory_name} ({a.accessory_code}) +{toLatinDigits(a.quantity)}{' '}
                        {a.unit}
                      </p>
                    ))}
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={handleRefundDeletedInventory}
              disabled={refundBusy}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition disabled:opacity-60 cursor-pointer"
            >
              {refundBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RotateCcw className="w-4 h-4" />
              )}
              <span>
                {refundBusy ? 'جارٍ الفحص والاسترداد...' : 'تشغيل فحص استرداد الموديلات المحذوفة'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Historical Fabric Discrepancy Scanner & Reconciliation Card */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 text-amber-600 dark:text-amber-400 border border-amber-200 dark:border-amber-800/60 shrink-0">
              <Scale className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h4 className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                فحص وتسوية فروقات القماش التاريخية
              </h4>
              <p className="text-[11px] sm:text-xs font-semibold text-slate-500 dark:text-[#c4c7c5] mt-0.5 leading-relaxed">
                مقارنة فورية لكل الموديلات المصروفة للقص بين الوزن المخطط بالتصميم، والمصروف الفعلي في دفتر مخزن القماش، والمقصوص فعلياً بالفرشات.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
            {canResolve && filteredAuditRows.length > 0 && (
              <button
                type="button"
                onClick={() => setAutoWizardOpen(true)}
                disabled={fabricAuditLoading}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition disabled:opacity-60 cursor-pointer shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                <span>تسوية تلقائية</span>
                <span className="px-1.5 py-0.2 rounded-full bg-white/20 text-white text-[10px] font-mono tabular-nums">
                  {toLatinDigits(filteredAuditRows.length)}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRunFabricAudit}
              disabled={fabricAuditLoading}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-xs transition disabled:opacity-60 cursor-pointer shrink-0"
            >
              {fabricAuditLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Scale className="w-4 h-4" />
              )}
              <span>
                {fabricAuditLoading
                  ? 'جارٍ فحص فروقات القماش...'
                  : fabricAuditData
                  ? 'إعادة فحص فروقات القماش'
                  : 'فحص فروقات القماش الآن'}
              </span>
            </button>
          </div>
        </div>

        {fabricAuditData && (
          <div className="space-y-4 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
            {/* Compact Summary KPI Pills (dynamically recalculated for active filter mode) */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3.5 py-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">موديلات بها فرق</p>
                <p className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                  {toLatinDigits(dynamicAuditSummary.affected_models_count)}
                </p>
              </div>
              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3.5 py-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">بنود متأثرة</p>
                <p className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                  {toLatinDigits(dynamicAuditSummary.affected_rows_count)}
                </p>
              </div>
              <div className="rounded-2xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold text-rose-700 dark:text-rose-300">
                  {auditFilterMode === 'cutting'
                    ? 'إجمالي زيادة القص عن المصروف (كجم)'
                    : 'إجمالي نقص الخصم (كجم)'}
                </p>
                <p className="text-lg font-black text-rose-800 dark:text-rose-200 font-mono tabular-nums">
                  {formatNum(dynamicAuditSummary.total_under_deducted_kg)}
                </p>
              </div>
              <div className="rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 px-3.5 py-2.5">
                <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                  إجمالي زيادة الخصم (كجم)
                </p>
                <p className="text-lg font-black text-emerald-800 dark:text-emerald-200 font-mono tabular-nums">
                  {formatNum(dynamicAuditSummary.total_over_deducted_kg)}
                </p>
              </div>
            </div>

            {fabricAuditData.rows.length === 0 ? (
              <div className="rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/50 p-5 text-center space-y-1">
                <ShieldCheck className="w-7 h-7 text-emerald-600 dark:text-emerald-400 mx-auto" />
                <p className="text-xs sm:text-sm font-black text-emerald-900 dark:text-emerald-200">
                  سجل القماش متطابق 100% — لا توجد فروقات تاريخية
                </p>
                <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300/80">
                  جميع الموديلات المصروفة للقص متطابقة بين أوزان التصميم ودفتر حركات مخزن القماش والفرشات.
                </p>
              </div>
            ) : (
              <>
                {/* Discrepancy Filter Mode Pills + Compact Search Bar */}
                <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        {
                          id: 'design',
                          label: 'فرق التصميم والمخزن',
                          count: auditCounts.design
                        },
                        {
                          id: 'cutting',
                          label: 'فرق راقات/فرشات القص',
                          count: auditCounts.cutting
                        },
                        {
                          id: 'all',
                          label: 'الكل',
                          count: auditCounts.all
                        }
                      ] as const
                    ).map((pill) => {
                      const active = auditFilterMode === pill.id;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          onClick={() => {
                            setAuditFilterTouched(true);
                            setAuditFilterMode(pill.id);
                          }}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold transition cursor-pointer border ${
                            active
                              ? pill.id === 'cutting'
                                ? 'bg-amber-500 text-white border-amber-500 shadow-2xs'
                                : 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                              : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                          }`}
                        >
                          <span>{pill.label}</span>
                          <span
                            className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums ${
                              active
                                ? 'bg-white/20 text-white'
                                : 'bg-slate-100 dark:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
                            }`}
                          >
                            {toLatinDigits(pill.count)}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Compact Search Input (Arabic-normalized + Latin digits) */}
                  <div className="relative flex-1 min-w-[200px] sm:max-w-xs">
                    <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#8e918f] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={auditSearchQuery}
                      onChange={(e) => setAuditSearchQuery(e.target.value)}
                      placeholder="بحث بكود الموديل أو الخامة أو اللون..."
                      className="w-full ps-8 pe-7 py-1.5 rounded-xl text-xs font-semibold bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                    />
                    {auditSearchQuery && (
                      <button
                        type="button"
                        onClick={() => setAuditSearchQuery('')}
                        aria-label="مسح البحث"
                        className="absolute end-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {filteredAuditRows.length === 0 ? (
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-6 text-center space-y-1">
                    <ShieldCheck className="w-6 h-6 text-emerald-600 dark:text-emerald-400 mx-auto" />
                    <p className="text-xs sm:text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                      لا توجد بنود مطابقة للتصفية الحالية
                    </p>
                    <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5]">
                      {auditSearchQuery
                        ? 'جرّب تعديل كلمة البحث أو التبديل بين أوضاع التصفية أعلاه.'
                        : auditFilterMode === 'design'
                        ? 'جميع الموديلات متطابقة بين المخطط بالتصميم والمصروف الفعلي من المخزن.'
                        : 'لا توجد فرشات قص تتجاوز الكميات المصروفة من المخزن.'}
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Desktop Table */}
                    <div className="hidden md:block overflow-x-auto rounded-2xl border border-slate-200 dark:border-[#3c4043]">
                      <table className="w-full text-xs text-start">
                        <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-bold">
                          <tr>
                            <th className="p-3">الموديل</th>
                            <th className="p-3">الخامة واللون</th>
                            <th className="p-3 text-center">المخطط بالتصميم</th>
                            <th className="p-3 text-center">المصروف الفعلي</th>
                            <th className="p-3 text-center">المقصوص بالفرشات</th>
                            <th className="p-3 text-center">الفرق</th>
                            <th className="p-3 text-center">إجراء التسوية</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]">
                          {filteredAuditRows.map((row) => {
                            const hasDesign = rowHasDesignMismatch(row);
                            const hasCutting = rowHasCuttingMismatch(row);
                            const dDiff = rowDesignDiff(row);
                            const cDiff = rowCutDiff(row);
                            return (
                              <tr
                                key={`${row.model_id}-${row.fabric_color_id}`}
                                className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/60"
                              >
                                <td className="p-3">
                                  {hasCutting && canJumpToCutting && onOpenModelCutting ? (
                                    <button
                                      type="button"
                                      onClick={() => onOpenModelCutting(row.model_id)}
                                      title="فتح شاشة القص لمراجعة فرشات هذا الموديل"
                                      className="font-black text-indigo-700 dark:text-[#8ab4f8] hover:underline font-mono cursor-pointer text-start"
                                    >
                                      {toLatinDigits(row.model_code)}
                                    </button>
                                  ) : (
                                    <p className="font-black text-indigo-700 dark:text-[#8ab4f8] font-mono">
                                      {toLatinDigits(row.model_code)}
                                    </p>
                                  )}
                                  <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">
                                    {row.model_status}
                                  </p>
                                </td>
                                <td className="p-3">
                                  <div className="flex items-center gap-2">
                                    <span
                                      className="w-3.5 h-3.5 rounded-full border border-slate-300 dark:border-[#3c4043] shrink-0"
                                      style={{ backgroundColor: row.hex_code || '#64748b' }}
                                    />
                                    <div className="min-w-0">
                                      <p className="font-black text-slate-900 dark:text-[#e3e3e3]">
                                        {row.fabric_name} — {row.color_code}
                                      </p>
                                      <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5] tabular-nums">
                                        {row.color_name ? `${row.color_name} • ` : ''}
                                        بالمخزن حالياً: {formatNum(row.fabric_remaining_kg)} {row.unit}
                                      </p>
                                    </div>
                                  </div>
                                </td>
                                <td className="p-3 text-center font-mono font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                                  {formatNum(row.planned_kg)} {row.unit}
                                </td>
                                <td className="p-3 text-center font-mono font-black text-blue-700 dark:text-[#8ab4f8] tabular-nums">
                                  {formatNum(row.actual_issued_kg)} {row.unit}
                                </td>
                                <td className="p-3 text-center font-mono font-black text-slate-700 dark:text-[#e3e3e3] tabular-nums">
                                  {formatNum(row.actual_cut_kg)} {row.unit}
                                </td>
                                <td className="p-3 text-center">
                                  <div className="inline-flex flex-col items-center gap-1">
                                    {hasDesign && (
                                      <span
                                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black border ${
                                          dDiff > 0
                                            ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                        }`}
                                      >
                                        <span>فرق تصميم:</span>
                                        <span className="font-mono tabular-nums">
                                          {dDiff > 0 ? '+' : ''}
                                          {formatNum(dDiff)} {row.unit}
                                        </span>
                                      </span>
                                    )}
                                    {hasCutting && (
                                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black border bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700/70">
                                        <span>فرق قص:</span>
                                        <span className="font-mono tabular-nums">
                                          +{formatNum(cDiff)} {row.unit}
                                        </span>
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="p-3 text-center">
                                  <div className="inline-flex items-center justify-center gap-1.5 flex-wrap">
                                    {hasCutting && canJumpToCutting && onOpenModelCutting && (
                                      <button
                                        type="button"
                                        onClick={() => onOpenModelCutting(row.model_id)}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold transition cursor-pointer"
                                        title="الانتقال السريع إلى فرشات القص لتصحيح الأوزان أو الراقات"
                                      >
                                        <Scissors className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                                        <span>مراجعة القص</span>
                                      </button>
                                    )}
                                    {canResolve ? (
                                      <button
                                        type="button"
                                        onClick={() => openReconcileModal(row)}
                                        className="px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black shadow-xs transition cursor-pointer"
                                      >
                                        تسوية
                                      </button>
                                    ) : (
                                      <span className="text-[10px] font-bold text-slate-400 dark:text-[#8e918f]">
                                        للعرض فقط
                                      </span>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Cards */}
                    <div className="md:hidden space-y-2.5">
                      {filteredAuditRows.map((row) => {
                        const hasDesign = rowHasDesignMismatch(row);
                        const hasCutting = rowHasCuttingMismatch(row);
                        const dDiff = rowDesignDiff(row);
                        const cDiff = rowCutDiff(row);
                        return (
                          <div
                            key={`mob-${row.model_id}-${row.fabric_color_id}`}
                            className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3.5 space-y-2.5"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-xs font-black text-indigo-700 dark:text-[#8ab4f8] font-mono">
                                  موديل {toLatinDigits(row.model_code)}{' '}
                                  <span className="text-[10px] font-sans font-bold text-slate-500 dark:text-[#c4c7c5]">
                                    ({row.model_status})
                                  </span>
                                </p>
                                <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] mt-0.5">
                                  {row.fabric_name} — {row.color_code}
                                  {row.color_name ? ` (${row.color_name})` : ''}
                                </p>
                              </div>
                              <div className="flex flex-col items-end gap-1 shrink-0">
                                {hasDesign && (
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                                      dDiff > 0
                                        ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                        : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                    }`}
                                  >
                                    فرق تصميم:{' '}
                                    <span className="font-mono tabular-nums">
                                      {dDiff > 0 ? '+' : ''}
                                      {formatNum(dDiff)} {row.unit}
                                    </span>
                                  </span>
                                )}
                                {hasCutting && (
                                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black border bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700/70">
                                    فرق قص:{' '}
                                    <span className="font-mono tabular-nums">
                                      +{formatNum(cDiff)} {row.unit}
                                    </span>
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="grid grid-cols-3 gap-1.5 text-center text-[10px]">
                              <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2">
                                <p className="text-slate-500 dark:text-[#c4c7c5] font-bold">التصميم</p>
                                <p className="font-mono font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                                  {formatNum(row.planned_kg)}
                                </p>
                              </div>
                              <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2">
                                <p className="text-slate-500 dark:text-[#c4c7c5] font-bold">المصروف</p>
                                <p className="font-mono font-black text-blue-700 dark:text-[#8ab4f8] tabular-nums">
                                  {formatNum(row.actual_issued_kg)}
                                </p>
                              </div>
                              <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-2">
                                <p className="text-slate-500 dark:text-[#c4c7c5] font-bold">المقصوص</p>
                                <p className="font-mono font-black text-slate-800 dark:text-[#e3e3e3] tabular-nums">
                                  {formatNum(row.actual_cut_kg)}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2">
                              {hasCutting && canJumpToCutting && onOpenModelCutting && (
                                <button
                                  type="button"
                                  onClick={() => onOpenModelCutting(row.model_id)}
                                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 rounded-xl bg-slate-100 dark:bg-[#1e1f20] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer"
                                >
                                  <Scissors className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                  <span>مراجعة القص</span>
                                </button>
                              )}
                              {canResolve && (
                                <button
                                  type="button"
                                  onClick={() => openReconcileModal(row)}
                                  className="flex-1 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
                                >
                                  تسوية الفرق
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Dedicated Filter & Search Bar */}
      <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 shadow-xs flex flex-wrap items-center gap-3">
        {/* Status Pills */}
        <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200 dark:border-[#3c4043]">
          {(
            [
              { id: 'open', label: 'المفتوحة', count: openCount },
              { id: 'resolved', label: 'المعالجة', count: resolvedCount },
              { id: 'all', label: 'الكل', count: openCount + resolvedCount }
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  active
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums ${
                    active
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200 dark:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
                  }`}
                >
                  {toLatinDigits(tab.count)}
                </span>
              </button>
            );
          })}
        </div>

        {/* Anomaly Type Custom Dropdown (ZERO native <select>) */}
        <div className="relative" ref={typeDropdownRef}>
          <button
            type="button"
            onClick={() => setTypeDropdownOpen((v) => !v)}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
          >
            <Filter className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6]" />
            <span>
              {ANOMALY_TYPE_OPTIONS.find((o) => o.value === typeFilter)?.label || 'جميع أنواع الانحرافات'}
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] transition-transform ${
                typeDropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
          {typeDropdownOpen && (
            <div className="absolute start-0 mt-1.5 z-40 w-64 rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-xl py-1.5 animate-in fade-in zoom-in-95 duration-100">
              {ANOMALY_TYPE_OPTIONS.map((opt) => {
                const selected = typeFilter === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setTypeFilter(opt.value);
                      setTypeDropdownOpen(false);
                    }}
                    className={`w-full px-3.5 py-2 text-start text-xs font-bold flex items-center justify-between gap-2 transition cursor-pointer ${
                      selected
                        ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8]'
                        : 'text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#28292c]'
                    }`}
                  >
                    <span>{opt.label}</span>
                    {selected && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Search Input */}
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث بكود الموديل أو اسم الخامة أو اسم المنفذ..."
            className="w-full ps-9 pe-8 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Fast Review Actions: 1-by-1 Triage Mode + Bulk Approve */}
        {canResolve && filteredOpenAnomalies.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setTriageOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8] dark:hover:bg-[#aecbfa] text-white dark:text-[#131314] text-xs font-black shadow-xs transition cursor-pointer"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>⚡ مراجعة واحدة بواحدة</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setBulkIncludeCritical(true);
                setBulkNoteDraft('اعتماد جماعي بعد المراجعة');
                setBulkModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>✓ اعتماد الكل ({toLatinDigits(filteredOpenAnomalies.length)})</span>
            </button>
          </div>
        )}
      </div>

      {/* Results List */}
      {loading && items.length === 0 ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-12 text-center">
          <Loader2 className="w-8 h-8 text-indigo-600 dark:text-[#8ab4f8] animate-spin mx-auto mb-2" />
          <p className="text-xs font-bold text-slate-500 dark:text-[#c4c7c5]">
            جارٍ تحميل أحداث رقابة الخامات والانحرافات...
          </p>
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-12 text-center space-y-2">
          <div className="w-12 h-12 mx-auto rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
            {statusFilter === 'open'
              ? 'لا توجد انحرافات خامات مفتوحة حالياً'
              : 'لا توجد أحداث مطابقة لخيارات البحث الحالية'}
          </h4>
          <p className="text-xs text-slate-500 dark:text-[#c4c7c5]">
            جميع حركات القماش والإكسسوارات والمخازن متطابقة ولم يتم رصد أي تعديلات معلّقة.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {items.map((ev) => {
            const beforeInfo = extractPrimaryMetric(ev.before_payload || {}, ev.material_type);
            const afterInfo = extractPrimaryMetric(ev.after_payload || {}, ev.material_type);
            const isOpen = ev.status === 'open';
            const isBusy = busyId === ev.id;
            const deltaNum = Number(ev.stock_delta || 0);
            const unitLabel = afterInfo.unit || beforeInfo.unit || '';

            const severityStyle =
              ev.severity === 'critical'
                ? 'bg-rose-600 text-white'
                : ev.severity === 'high'
                ? 'bg-amber-500 text-white'
                : 'bg-sky-600 text-white';

            const statusBadgeStyle =
              ev.status === 'open'
                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                : ev.status === 'reverted'
                ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/30'
                : ev.status === 'corrected'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]';

            return (
              <div
                key={ev.id}
                className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-4 sm:p-5 shadow-xs space-y-4"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black ${severityStyle}`}
                      >
                        <AlertTriangle className="w-3 h-3" />
                        <span>{ev.severity_label}</span>
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-black">
                        {ev.anomaly_type_label}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full border text-[10px] font-black ${statusBadgeStyle}`}
                      >
                        {ev.status_label}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400 dark:text-[#8e918f]">
                        #{toLatinDigits(ev.id)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      <span className="font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                        الخامة: {ev.material_name_snapshot || '—'}
                      </span>
                      {ev.supplier_name && (
                        <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                          • المورد: {ev.supplier_name}
                        </span>
                      )}
                      {ev.estimated_financial_impact !== null &&
                        ev.estimated_financial_impact !== undefined && (
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-mono font-bold text-slate-700 dark:text-[#c4c7c5]">
                            الأثر المالي التقديري: {ev.estimated_financial_impact > 0 ? '+' : ''}
                            {formatNum(ev.estimated_financial_impact)} ج.م
                          </span>
                        )}
                    </div>
                  </div>

                  {/* Actor & Timestamp */}
                  <div className="flex flex-col items-start sm:items-end gap-1 text-[11px] text-slate-500 dark:text-[#c4c7c5] shrink-0">
                    <span className="inline-flex items-center gap-1.5 font-bold text-slate-700 dark:text-[#e3e3e3]">
                      <UserIcon className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6]" />
                      <span>{ev.actor_name || 'مستخدم النظام'}</span>
                      {ev.actor_role_title && (
                        <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold">
                          {ev.actor_role_title}
                        </span>
                      )}
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[10px] text-slate-400 dark:text-[#9aa0a6]">
                      <Clock className="w-3 h-3" />
                      <span>{formatTimestamp(ev.occurred_at)}</span>
                    </span>
                  </div>
                </div>

                {/* Rich Forensic Context Strip: HOW, MODEL LINKAGE, WHY */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 text-xs">
                  {/* 1. Mechanism / Source */}
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                        <Wrench className="w-3 h-3 text-indigo-600 dark:text-[#8ab4f8]" />
                        <span>كيف تم التعديل؟</span>
                      </span>
                      {ev.source_screen_label && (
                        <span className="px-1.5 py-0.5 rounded-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[9px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                          {ev.source_screen_label}
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] font-extrabold text-slate-900 dark:text-[#e3e3e3] leading-snug">
                      {ev.source_method_label || ev.anomaly_type_label}
                    </p>
                  </div>

                  {/* 2. Model Linkage */}
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-1">
                    <span className="inline-flex items-center gap-1 text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                      <Layers className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                      <span>ارتباط بموديل</span>
                    </span>
                    {ev.is_linked_to_model ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ev.linked_model_ext_id && onOpenModelDetails ? (
                          <button
                            type="button"
                            onClick={() => onOpenModelDetails(ev.linked_model_ext_id!)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30 text-[11px] font-black hover:underline cursor-pointer"
                          >
                            <span>{toLatinDigits(ev.linked_model_badge || `موديل #${ev.model_code_snapshot}`)}</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] text-[11px] font-black">
                            {toLatinDigits(ev.linked_model_badge || `موديل #${ev.model_code_snapshot}`)}
                          </span>
                        )}
                        {(ev.linked_model_type || ev.linked_model_stage) && (
                          <span className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                            {[ev.linked_model_type, ev.linked_model_stage].filter(Boolean).join(' • ')}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 text-[11px] font-black">
                        <Package className="w-3 h-3 shrink-0" />
                        <span>غير مرتبط بموديل (صرف / تعديل حر بالمخزن)</span>
                      </div>
                    )}
                  </div>

                  {/* 3. Recorded Reason / Notes */}
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 space-y-1">
                    <span className="inline-flex items-center gap-1 text-[10px] font-black text-slate-500 dark:text-[#9aa0a6]">
                      <FileText className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                      <span>السبب / الملاحظة المسجلة</span>
                    </span>
                    <p
                      className={`text-[11px] leading-snug ${
                        ev.recorded_reason
                          ? 'font-extrabold text-slate-900 dark:text-[#e3e3e3]'
                          : 'font-semibold italic text-slate-500 dark:text-[#9aa0a6]'
                      }`}
                    >
                      {ev.recorded_reason
                        ? `«${ev.recorded_reason}»`
                        : 'السبب المسجل: لم يكتب الموظف سبباً أو ملاحظة'}
                    </p>
                  </div>
                </div>

                {/* Side-by-Side Diff Box */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* Before */}
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-black text-slate-500 dark:text-[#c4c7c5]">
                        قبل التعديل
                      </span>
                      <span className="text-[10px] font-bold text-slate-400 dark:text-[#8e918f]">
                        {beforeInfo.label}
                      </span>
                    </div>
                    <div className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                      {beforeInfo.value}{' '}
                      {beforeInfo.unit && (
                        <span className="text-xs font-bold text-slate-500 dark:text-[#c4c7c5]">
                          {beforeInfo.unit}
                        </span>
                      )}
                    </div>
                    {beforeInfo.stock && (
                      <div className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                        رصيد المخزن قبل: <span className="font-mono">{beforeInfo.stock}</span>
                      </div>
                    )}
                    {beforeInfo.extra.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {beforeInfo.extra.map((line, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5]"
                          >
                            {line}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* After */}
                  <div className="rounded-2xl bg-rose-50/50 dark:bg-[#28292c] border border-rose-200/90 dark:border-rose-800/60 p-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-black text-rose-700 dark:text-rose-400">
                        بعد التعديل
                      </span>
                      {deltaNum !== 0 && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black font-mono tabular-nums ${
                            deltaNum > 0
                              ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                              : 'bg-rose-100 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          صافي أثر المخزن: {deltaNum > 0 ? '+' : ''}
                          {formatNum(deltaNum)} {unitLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-lg font-black text-rose-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                      {afterInfo.value}{' '}
                      {afterInfo.unit && (
                        <span className="text-xs font-bold text-slate-500 dark:text-[#c4c7c5]">
                          {afterInfo.unit}
                        </span>
                      )}
                    </div>
                    {afterInfo.stock && (
                      <div className="text-[11px] font-bold text-slate-700 dark:text-[#c4c7c5]">
                        رصيد المخزن بعد: <span className="font-mono">{afterInfo.stock}</span>
                      </div>
                    )}
                    {afterInfo.extra.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {afterInfo.extra.map((line, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-semibold text-slate-600 dark:text-[#c4c7c5]"
                          >
                            {line}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Resolved Summary Banner */}
                {!isOpen && (
                  <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex flex-wrap items-center gap-2 text-slate-700 dark:text-[#e3e3e3] font-bold">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>
                        تمت المعالجة ({ev.status_label}) بواسطة {ev.resolved_by_name || 'المراجع'}
                      </span>
                      {ev.corrected_value !== null && (
                        <span className="px-2 py-0.5 rounded-lg bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 font-mono">
                          القيمة المصححة: {formatNum(ev.corrected_value)} {unitLabel}
                        </span>
                      )}
                      {ev.resolution_note && (
                        <span className="text-slate-500 dark:text-[#c4c7c5] font-semibold">
                          • ملاحظة: {ev.resolution_note}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10px] text-slate-400 dark:text-[#8e918f]">
                      {formatTimestamp(ev.resolved_at)}
                    </span>
                  </div>
                )}

                {/* Auditor Action Buttons (only for open events + material_anomaly_resolve / Sudo) */}
                {isOpen && canResolve && (
                  <div className="space-y-3 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {/* Approve */}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setActiveCorrectId(null);
                          setActiveIgnoreId(activeIgnoreId === ev.id ? null : ev.id);
                          setIgnoreNoteDraft('');
                        }}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition disabled:opacity-60 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>✓ اعتماد</span>
                      </button>

                      {/* 1-Click Promote Accessory to General Consumable + Approve */}
                      {ev.can_promote_to_consumable && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handlePromoteConsumable(ev)}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold shadow-xs transition disabled:opacity-60 cursor-pointer"
                          title="تعيين الصنف كصنف استهلاكي عام واعتماد جميع بلاغات الصرف الحر المفتوحة لهذا الصنف"
                        >
                          <span>🧰 تعيين كصنف استهلاكي عام + اعتماد</span>
                        </button>
                      )}

                      {/* Revert to Before */}
                      {ev.is_revertible && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleRevert(ev)}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition disabled:opacity-60 cursor-pointer"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          <span>تراجع عن التعديل</span>
                        </button>
                      )}

                      {/* Manual Correction */}
                      {ev.is_correctable && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setActiveIgnoreId(null);
                            if (activeCorrectId === ev.id) {
                              setActiveCorrectId(null);
                            } else {
                              setActiveCorrectId(ev.id);
                              setCorrectValueDraft(
                                String(
                                  ev.before_payload?.weight_kg ??
                                    ev.before_payload?.issued_qty ??
                                    ev.before_payload?.planned_quantity ??
                                    ev.before_payload?.warehouse_stock ??
                                    ev.before_payload?.layer_weight ??
                                    ''
                                )
                              );
                              setCorrectNoteDraft('');
                            }
                          }}
                          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs transition disabled:opacity-60 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>تصحيح يدوي</span>
                        </button>
                      )}
                    </div>

                    {/* Inline Ignore / Approve Note Panel */}
                    {activeIgnoreId === ev.id && (
                      <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-emerald-200 dark:border-emerald-800/50 p-3 flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={ignoreNoteDraft}
                          onChange={(e) => setIgnoreNoteDraft(e.target.value)}
                          placeholder="ملاحظة الاعتماد (اختياري)..."
                          className="flex-1 min-w-[200px] px-3 py-2 rounded-xl text-xs bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleIgnore(ev)}
                          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black cursor-pointer disabled:opacity-60"
                        >
                          {isBusy ? 'جارٍ الحفظ...' : 'تأكيد الاعتماد'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveIgnoreId(null)}
                          className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    )}

                    {/* Inline Manual Correction Panel */}
                    {activeCorrectId === ev.id && (
                      <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] p-3 flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-2">
                          <label className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                            القيمة الصحيحة ({unitLabel || 'رقم'}):
                          </label>
                          <input
                            type="number"
                            step="any"
                            min="0"
                            value={correctValueDraft}
                            onChange={(e) => setCorrectValueDraft(toLatinDigits(e.target.value))}
                            placeholder="0"
                            className="w-32 px-3 py-2 rounded-xl text-xs font-mono font-bold bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                          />
                        </div>
                        <input
                          type="text"
                          value={correctNoteDraft}
                          onChange={(e) => setCorrectNoteDraft(e.target.value)}
                          placeholder="سبب التصحيح اليدوي (اختياري)..."
                          className="flex-1 min-w-[180px] px-3 py-2 rounded-xl text-xs bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleCorrectSubmit(ev)}
                          className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer disabled:opacity-60"
                        >
                          {isBusy ? 'جارٍ التطبيق...' : 'تطبيق التصحيح'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveCorrectId(null)}
                          className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Historical Fabric Reconciliation Confirmation Modal */}
      {reconcileTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="fabric-reconcile-modal-title"
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
        >
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4 my-auto animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-[#3c4043] pb-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="p-2 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] shrink-0">
                  <Scale className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h3
                    id="fabric-reconcile-modal-title"
                    className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]"
                  >
                    تسوية فرق القماش التاريخي
                  </h3>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#c4c7c5] mt-0.5">
                    موديل {toLatinDigits(reconcileTarget.model_code)} • {reconcileTarget.fabric_name} (
                    {reconcileTarget.color_code})
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={reconcileBusy}
                onClick={() => setReconcileTarget(null)}
                aria-label="إغلاق"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Snapshot numbers */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">المخطط بالتصميم</p>
                <p className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] font-mono tabular-nums">
                  {formatNum(reconcileTarget.planned_kg)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">المصروف الفعلي</p>
                <p className="text-sm font-black text-blue-700 dark:text-[#8ab4f8] font-mono tabular-nums">
                  {formatNum(reconcileTarget.actual_issued_kg)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">المقصوص بالفرشات</p>
                <p className="text-sm font-black text-rose-700 dark:text-rose-400 font-mono tabular-nums">
                  {formatNum(reconcileTarget.actual_cut_kg)}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-2.5">
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#c4c7c5]">المتاح بالمخزن</p>
                <p className="text-sm font-black text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                  {formatNum(reconcileTarget.fabric_remaining_kg)}
                </p>
              </div>
            </div>

            {/* Mode Options */}
            <div className="space-y-2.5">
              {/* Option 1: sync_to_planned */}
              {(() => {
                const delta = reconcileTarget.sync_to_planned_delta_kg;
                const insufficientStock = delta > 0 && reconcileTarget.fabric_remaining_kg + 0.0005 < delta;
                const blockedByCut = delta < 0 && reconcileTarget.planned_kg + 0.0005 < reconcileTarget.actual_cut_kg;
                const active = reconcileMode === 'sync_to_planned';
                return (
                  <label
                    className={`block rounded-2xl border p-3.5 cursor-pointer transition ${
                      active
                        ? 'border-indigo-500 bg-indigo-50/50 dark:bg-[#8ab4f8]/10'
                        : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c]'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="radio"
                        name="reconcile_mode"
                        checked={active}
                        onChange={() => setReconcileMode('sync_to_planned')}
                        className="mt-1 accent-indigo-600"
                      />
                      <div className="space-y-1 min-w-0">
                        <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                          تسوية على رقم التصميم ({formatNum(reconcileTarget.planned_kg)}{' '}
                          {reconcileTarget.unit})
                        </p>
                        <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
                          {delta > 0
                            ? `سيتم خصم فرق ${formatNum(delta)} ${reconcileTarget.unit} من رصيد مخزن القماش وتسجيل حركة صرف تكميلية مع الإبقاء على وزن التصميم كما هو.`
                            : delta < 0
                            ? `سيتم إرجاع فرق ${formatNum(Math.abs(delta))} ${reconcileTarget.unit} إلى رصيد مخزن القماش وتسجيل حركة إرجاع مع الإبقاء على وزن التصميم كما هو.`
                            : 'لا يوجد فرق بين المصروف الفعلي ورقم التصميم.'}
                        </p>
                        {insufficientStock && (
                          <p className="text-[10px] font-black text-rose-600 dark:text-rose-400">
                            ⚠️ رصيد المخزن الحالي ({formatNum(reconcileTarget.fabric_remaining_kg)}{' '}
                            {reconcileTarget.unit}) لا يكفي لخصم {formatNum(delta)} {reconcileTarget.unit}.
                          </p>
                        )}
                        {blockedByCut && (
                          <p className="text-[10px] font-black text-rose-600 dark:text-rose-400">
                            ⚠️ رقم التصميم أقل من المقصوص فعلياً ({formatNum(reconcileTarget.actual_cut_kg)}{' '}
                            {reconcileTarget.unit}).
                          </p>
                        )}
                      </div>
                    </div>
                  </label>
                );
              })()}

              {/* Option 2: sync_to_actual_cut (whenever actual_cut_kg > 0) */}
              {reconcileTarget.can_sync_to_actual_cut && (() => {
                const delta = reconcileTarget.sync_to_actual_cut_delta_kg;
                const insufficientStock = delta > 0 && reconcileTarget.fabric_remaining_kg + 0.0005 < delta;
                const active = reconcileMode === 'sync_to_actual_cut';
                return (
                  <label
                    className={`block rounded-2xl border p-3.5 cursor-pointer transition ${
                      active
                        ? 'border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30'
                        : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c]'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="radio"
                        name="reconcile_mode"
                        checked={active}
                        onChange={() => setReconcileMode('sync_to_actual_cut')}
                        className="mt-1 accent-emerald-600"
                      />
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                            تسوية على المقصوص الفعلي ({formatNum(reconcileTarget.actual_cut_kg)}{' '}
                            {reconcileTarget.unit})
                          </p>
                          <span className="px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 text-[9px] font-black">
                            موصى به (صفر فائض وهمي)
                          </span>
                        </div>
                        <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
                          {delta > 0
                            ? `سيتم خصم فرق ${formatNum(delta)} ${reconcileTarget.unit} من رصيد مخزن القماش، وتحديث وزن التصميم ليصبح مطابقاً تماماً للمقصوص الفعلي (${formatNum(reconcileTarget.actual_cut_kg)} ${reconcileTarget.unit}).`
                            : delta < 0
                            ? `سيتم إرجاع فرق ${formatNum(Math.abs(delta))} ${reconcileTarget.unit} إلى رصيد مخزن القماش، وتحديث وزن التصميم ليصبح مطابقاً للمقصوص الفعلي (${formatNum(reconcileTarget.actual_cut_kg)} ${reconcileTarget.unit}).`
                            : `سيتم مزامنة وزن التصميم ليطابق المصروف والمقصوص الفعلي (${formatNum(reconcileTarget.actual_cut_kg)} ${reconcileTarget.unit}) بدون حركة مخزن إضافية.`}
                        </p>
                        {insufficientStock && (
                          <p className="text-[10px] font-black text-rose-600 dark:text-rose-400">
                            ⚠️ رصيد المخزن الحالي ({formatNum(reconcileTarget.fabric_remaining_kg)}{' '}
                            {reconcileTarget.unit}) لا يكفي لخصم {formatNum(delta)} {reconcileTarget.unit}.
                          </p>
                        )}
                      </div>
                    </div>
                  </label>
                );
              })()}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                ملاحظة التسوية (اختياري)
              </label>
              <input
                type="text"
                disabled={reconcileBusy}
                value={reconcileNote}
                onChange={(e) => setReconcileNote(e.target.value)}
                placeholder="سبب أو مرجع التسوية (يُحفظ في سجل الحركات والتدقيق)..."
                className="w-full px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                disabled={reconcileBusy}
                onClick={() => setReconcileTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={reconcileBusy}
                onClick={handleConfirmReconcile}
                className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-60"
              >
                {reconcileBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>{reconcileBusy ? 'جارٍ التسوية الذرية...' : 'تأكيد وتنفيذ التسوية'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Approve Confirmation Modal */}
      {bulkModalOpen && canResolve && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="bulk-approve-modal-title"
          className="fixed inset-0 z-[95] bg-black/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
        >
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-md p-5 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-[#3c4043] pb-3">
              <div className="flex items-start gap-2.5">
                <div className="p-2 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
                  <CheckCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3
                    id="bulk-approve-modal-title"
                    className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]"
                  >
                    تأكيد الاعتماد الجماعي
                  </h3>
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                    سيتم اعتماد البنود المطابقة للفلاتر الحالية دون تعديل أرصدة المخزن.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
                aria-label="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-600 dark:text-[#c4c7c5]">
                  عدد البنود التي سيتم اعتمادها:
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-600 text-white font-black font-mono tabular-nums">
                  {toLatinDigits(bulkTargetCount)} بند
                </span>
              </div>
              {typeFilter !== 'all' && (
                <div className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  الفلتر النشط:{' '}
                  <span className="text-slate-800 dark:text-[#e3e3e3]">
                    {ANOMALY_TYPE_OPTIONS.find((o) => o.value === typeFilter)?.label}
                  </span>
                </div>
              )}
              {searchQuery.trim() && (
                <div className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  كلمة البحث:{' '}
                  <span className="text-slate-800 dark:text-[#e3e3e3]">«{searchQuery.trim()}»</span>
                </div>
              )}
            </div>

            {filteredOpenCriticalCount > 0 && (
              <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkIncludeCritical}
                  onChange={(e) => setBulkIncludeCritical(e.target.checked)}
                  className="mt-0.5 w-4 h-4 accent-amber-600"
                />
                <div className="text-[11px] leading-relaxed">
                  <span className="font-black text-amber-900 dark:text-amber-300 block">
                    تضمين البنود الحرجة ({toLatinDigits(filteredOpenCriticalCount)} بند حرج)
                  </span>
                  <span className="font-semibold text-amber-800 dark:text-[#c4c7c5]">
                    أزل التحديد لاعتماد البنود العادية فقط وإبقاء البنود الحرجة مفتوحة للمراجعة الفردية.
                  </span>
                </div>
              </label>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                ملاحظة الاعتماد الجماعي:
              </label>
              <input
                type="text"
                disabled={bulkBusy}
                value={bulkNoteDraft}
                onChange={(e) => setBulkNoteDraft(e.target.value)}
                placeholder="اعتماد جماعي بعد المراجعة"
                className="w-full px-3.5 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setBulkModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={bulkBusy || bulkTargetCount === 0}
                onClick={() => void handleBulkApproveConfirm()}
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {bulkBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCheck className="w-3.5 h-3.5" />
                )}
                <span>
                  {bulkBusy
                    ? 'جارٍ الاعتماد...'
                    : `تأكيد اعتماد ${toLatinDigits(bulkTargetCount)} بند`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* One-by-One Interactive Triage Mode Modal */}
      {triageOpen && canResolve && (
        <MaterialAnomalyTriageModal
          initialQueue={filteredOpenAnomalies}
          onClose={() => setTriageOpen(false)}
          onApproveOne={(ev, note) => handleIgnore(ev, note)}
          onPromoteConsumable={(ev, note) => handlePromoteConsumable(ev, note)}
          onRevertOne={(ev, note) => handleRevert(ev, note)}
          onCorrectOne={(ev, val, note) => handleCorrectSubmit(ev, val, note)}
          onOpenModelDetails={onOpenModelDetails}
        />
      )}

      {/* Auto-Reconciliation Wizard Modal (Step-by-Step Review & Batch Auto Mode) */}
      {autoWizardOpen && canResolve && (
        <FabricAutoReconcileWizardModal
          rows={filteredAuditRows}
          initialFilterMode={auditFilterMode}
          onClose={handleAutoWizardClose}
        />
      )}
    </div>
  );
};
