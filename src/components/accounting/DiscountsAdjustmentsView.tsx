import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BadgePercent,
  Calculator,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardList,
  Eye,
  FileSpreadsheet,
  Filter,
  Gift,
  History,
  Layers,
  Loader2,
  Lock,
  Package,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { useBranding } from '../../context/BrandingContext';
import { AccountingSeasonSelector } from '../AccountingSeasonSelector';
import { toLatinDigits } from '../../utils/latinDigits';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import { printCustomerAdjustment } from '../../utils/printCustomerAdjustment';
import type {
  AccountingAdjustmentCustomerOption,
  AccountingCustomerAdjustment,
  AccountingSeason,
  CustomerAdjustmentBreakdownItem,
  CustomerAdjustmentHistoryResponse,
  CustomerAdjustmentType,
  SimulateDiscountResponse
} from '../../types';

const formatMoney = (val: number | null | undefined): string =>
  toLatinDigits(
    Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );

const formatInt = (val: number | null | undefined): string =>
  toLatinDigits(Number(val || 0).toLocaleString('en-US'));

const formatPercent = (val: number | null | undefined): string =>
  toLatinDigits(
    `${Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    })}%`
  );

const todayIsoDate = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

// تقريب عشري مطابق 100% لـ Decimal(..., ROUND_HALF_UP) على السيرفر بدون انحراف float64
const round2 = (num: number): number => {
  if (!Number.isFinite(num) || num === 0) return 0;
  const sign = num < 0 ? -1 : 1;
  const [intPart, fracPart = ''] = Math.abs(num).toFixed(8).split('.');
  const padded = fracPart.padEnd(3, '0');
  let cents = Number(intPart) * 100 + Number(padded.slice(0, 2));
  if (Number(padded[2]) >= 5) {
    cents += 1;
  }
  return (sign * cents) / 100;
};

const parseCleanNumber = (raw: string): number => {
  const cleaned = toLatinDigits(raw || '').replace(/,/g, '').replace(/%/g, '').trim();
  if (!cleaned) return 0;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
};

type InnerTab = 'simulator' | 'clearance' | 'eid' | 'log';

interface ClearanceRowDraft {
  uid: string;
  model_id: string;
  model_code: string;
  description: string;
  purchased_pieces: number;
  returned_pieces: number;
  net_purchased_pieces: number;
  unit_price: string;
  original_discount_pct: string;
  quantity_pieces: string;
  applied_discount_pct: string;
  invoice_ids: string[];
  invoice_numbers: number[];
  isManual?: boolean;
}

const ADJUSTMENT_TYPE_META: Record<
  CustomerAdjustmentType,
  { label: string; shortLabel: string; badgeCls: string }
> = {
  retroactive_discount: {
    label: 'إشعار خصم بأثر رجعي',
    shortLabel: 'خصم بأثر رجعي',
    badgeCls:
      'bg-fuchsia-50 dark:bg-fuchsia-950/40 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800/60'
  },
  clearance_break: {
    label: 'كسر موسم / جرد بضاعة',
    shortLabel: 'كسر موسم',
    badgeCls:
      'bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/60'
  },
  eid_bonus: {
    label: 'عيدية / حافز موسمي',
    shortLabel: 'عيدية / حافز',
    badgeCls:
      'bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
  },
  other_credit: {
    label: 'تسوية خصم أخرى',
    shortLabel: 'تسوية أخرى',
    badgeCls:
      'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
  }
};

const PRESET_TEST_PCTS = [5, 10, 15, 20, 25];

let clearanceSeq = 1;

export interface DiscountsAdjustmentsViewProps {
  selectedSeasonId?: string;
  onSelectSeasonId?: (seasonId: string) => void;
  onOpenSeasonsPage?: () => void;
}

export const DiscountsAdjustmentsView: React.FC<DiscountsAdjustmentsViewProps> = ({
  selectedSeasonId,
  onSelectSeasonId,
  onOpenSeasonsPage
}) => {
  const { addFlashMessage, canCancelAccountingInvoice, globalSettings } = useApp();
  const { branding } = useBranding();

  const [activeSeason, setActiveSeason] = useState<AccountingSeason | null>(null);
  const [activeTab, setActiveTab] = useState<InnerTab>('simulator');

  // Shared customers & adjustments for selected season
  const [customers, setCustomers] = useState<AccountingAdjustmentCustomerOption[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);
  const [adjustments, setAdjustments] = useState<AccountingCustomerAdjustment[]>([]);
  const [loadingLog, setLoadingLog] = useState(false);

  // =========================================================================
  // TAB 1: What-If Simulator & Apply Discount
  // =========================================================================
  const [simCustomerId, setSimCustomerId] = useState<string>('');
  const [simTestPercentages, setSimTestPercentages] = useState<number[]>([5, 10, 15]);
  const [simCustomPctInput, setSimCustomPctInput] = useState<string>('');
  const [simSelectedInvoiceIds, setSimSelectedInvoiceIds] = useState<string[] | null>(null);
  const [simResult, setSimResult] = useState<SimulateDiscountResponse | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string>('');

  const [applyPct, setApplyPct] = useState<string>('');
  const [applyScope, setApplyScope] = useState<'future_only' | 'retroactive_credit_note'>(
    'retroactive_credit_note'
  );
  const [applyUpdateDefault, setApplyUpdateDefault] = useState<boolean>(true);
  const [applyDate, setApplyDate] = useState<string>(todayIsoDate());
  const [applyNotes, setApplyNotes] = useState<string>('');
  const [applying, setApplying] = useState(false);
  const [lastRetroAdjustment, setLastRetroAdjustment] =
    useState<AccountingCustomerAdjustment | null>(null);

  // =========================================================================
  // TAB 2: Clearance Break (Customer Warehouse Inventory Audit)
  // =========================================================================
  const [clearCustomerId, setClearCustomerId] = useState<string>('');
  const [clearRows, setClearRows] = useState<ClearanceRowDraft[]>([]);
  const [clearLoadingModels, setClearLoadingModels] = useState(false);
  const [clearGlobalPct, setClearGlobalPct] = useState<string>('15');
  const [clearDate, setClearDate] = useState<string>(todayIsoDate());
  const [clearNotes, setClearNotes] = useState<string>('');
  const [clearSaving, setClearSaving] = useState(false);
  const [clearError, setClearError] = useState<string>('');
  const [lastClearAdjustment, setLastClearAdjustment] =
    useState<AccountingCustomerAdjustment | null>(null);

  // =========================================================================
  // TAB 3: Eid Bonus & Seasonal Incentives (+ Cross-Season History Side Panel)
  // =========================================================================
  const [eidCustomerId, setEidCustomerId] = useState<string>('');
  const [eidType, setEidType] = useState<'eid_bonus' | 'other_credit'>('eid_bonus');
  const [eidAmount, setEidAmount] = useState<string>('');
  const [eidDate, setEidDate] = useState<string>(todayIsoDate());
  const [eidNotes, setEidNotes] = useState<string>('');
  const [eidSaving, setEidSaving] = useState(false);
  const [eidError, setEidError] = useState<string>('');
  const [lastEidAdjustment, setLastEidAdjustment] =
    useState<AccountingCustomerAdjustment | null>(null);

  const [historyData, setHistoryData] = useState<CustomerAdjustmentHistoryResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string>('');

  // =========================================================================
  // TAB 4: Adjustments Log Filters & Modals
  // =========================================================================
  const [filterType, setFilterType] = useState<string>('');
  const [filterCustomerId, setFilterCustomerId] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterSearch, setFilterSearch] = useState<string>('');

  const [detailModalAdj, setDetailModalAdj] = useState<AccountingCustomerAdjustment | null>(null);
  const [cancelTarget, setCancelTarget] = useState<AccountingCustomerAdjustment | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [cancelling, setCancelling] = useState(false);

  const isClosedSeason = activeSeason?.status === 'closed';
  const effectiveSeasonId = activeSeason?.id || selectedSeasonId || undefined;
  const canCancel = canCancelAccountingInvoice();

  const printSiteName = branding?.company_name || globalSettings?.site_name;
  const printSiteLogo = branding?.company_logo_url || globalSettings?.logo;

  useModalBackHandler(Boolean(detailModalAdj), () => setDetailModalAdj(null));
  useModalBackHandler(Boolean(cancelTarget), () => {
    if (!cancelling) {
      setCancelTarget(null);
      setCancelReason('');
    }
  });

  const handleSelectSeason = useCallback(
    (season: AccountingSeason | null) => {
      setActiveSeason(season);
      if (season && onSelectSeasonId) {
        onSelectSeasonId(season.id);
      }
    },
    [onSelectSeasonId]
  );

  // =========================================================================
  // Data Loading
  // =========================================================================
  const loadCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    try {
      const data = await api.getAccountingAdjustmentCustomers(effectiveSeasonId);
      setCustomers(Array.isArray(data) ? data : []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحميل قائمة العملاء', 'danger');
    } finally {
      setLoadingCustomers(false);
    }
  }, [effectiveSeasonId, addFlashMessage]);

  const loadAdjustments = useCallback(async () => {
    setLoadingLog(true);
    try {
      const data = await api.getAccountingAdjustments({
        season_id: effectiveSeasonId
      });
      setAdjustments(Array.isArray(data) ? data : []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحميل سجل الخصومات والتسويات', 'danger');
    } finally {
      setLoadingLog(false);
    }
  }, [effectiveSeasonId, addFlashMessage]);

  useEffect(() => {
    loadCustomers();
    loadAdjustments();
  }, [loadCustomers, loadAdjustments]);

  // =========================================================================
  // Season Summary KPIs (Active Adjustments in Selected Season)
  // =========================================================================
  const seasonKpis = useMemo(() => {
    let retroactive = 0;
    let clearance = 0;
    let eid = 0;
    let other = 0;
    let activeCount = 0;

    adjustments.forEach((adj) => {
      if (adj.status !== 'active') return;
      activeCount += 1;
      const amt = Number(adj.amount || 0);
      if (adj.adjustment_type === 'retroactive_discount') retroactive += amt;
      else if (adj.adjustment_type === 'clearance_break') clearance += amt;
      else if (adj.adjustment_type === 'eid_bonus') eid += amt;
      else other += amt;
    });

    return {
      retroactive: round2(retroactive),
      clearance: round2(clearance),
      eid: round2(eid),
      other: round2(other),
      total: round2(retroactive + clearance + eid + other),
      activeCount
    };
  }, [adjustments]);

  // =========================================================================
  // TAB 1: Simulation Runner
  // =========================================================================
  const runSimulation = useCallback(
    async (
      custId: string,
      pcts: number[],
      invoiceIds: string[] | null
    ) => {
      if (!custId || pcts.length === 0) {
        setSimResult(null);
        return;
      }
      setSimLoading(true);
      setSimError('');
      try {
        const res = await api.simulateAccountingDiscount({
          customer_id: custId,
          season_id: effectiveSeasonId,
          test_percentages: pcts,
          invoice_ids: invoiceIds && invoiceIds.length > 0 ? invoiceIds : undefined
        });
        setSimResult(res);
      } catch (err: any) {
        setSimError(err?.message || 'تعذر تشغيل حاسبة المحاكاة');
        setSimResult(null);
      } finally {
        setSimLoading(false);
      }
    },
    [effectiveSeasonId]
  );

  // Reset selected invoices when customer or season changes
  useEffect(() => {
    setSimSelectedInvoiceIds(null);
    setLastRetroAdjustment(null);
    if (simCustomerId) {
      const cust = customers.find((c) => c.id === simCustomerId);
      if (cust) {
        const nextSuggested = Math.min(100, round2(Number(cust.discount_percentage || 0) + 5));
        setApplyPct(toLatinDigits(String(nextSuggested)));
      }
    }
  }, [simCustomerId, effectiveSeasonId]);

  useEffect(() => {
    if (!simCustomerId) {
      setSimResult(null);
      return;
    }
    runSimulation(simCustomerId, simTestPercentages, simSelectedInvoiceIds);
  }, [simCustomerId, simTestPercentages, simSelectedInvoiceIds, runSimulation]);

  const handleToggleTestPct = (pct: number) => {
    setSimTestPercentages((prev) => {
      if (prev.includes(pct)) {
        if (prev.length === 1) return prev;
        return prev.filter((p) => p !== pct);
      }
      return [...prev, pct].sort((a, b) => a - b);
    });
  };

  const handleAddCustomPct = () => {
    const val = round2(parseCleanNumber(simCustomPctInput));
    if (simCustomPctInput.trim() === '' || val < 0 || val > 100) {
      addFlashMessage('أدخل نسبة صالحة بين 0 و 100', 'danger');
      return;
    }
    setSimTestPercentages((prev) =>
      prev.includes(val) ? prev : [...prev, val].sort((a, b) => a - b)
    );
    setSimCustomPctInput('');
  };

  const handleToggleInvoiceSelection = (invId: string) => {
    if (!simResult) return;
    const allIds = simResult.invoices.map((i) => i.id);
    const currentSet = new Set(simSelectedInvoiceIds ?? allIds);
    if (currentSet.has(invId)) {
      currentSet.delete(invId);
    } else {
      currentSet.add(invId);
    }
    const next = Array.from(currentSet);
    if (next.length === 0) {
      addFlashMessage('يجب الإبقاء على فاتورة واحدة على الأقل ضمن نطاق المحاكاة', 'warning');
      return;
    }
    setSimSelectedInvoiceIds(next.length === allIds.length ? null : next);
  };

  const handleApplyDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!simCustomerId) {
      addFlashMessage('يرجى اختيار العميل أولاً', 'danger');
      return;
    }
    const pctVal = round2(parseCleanNumber(applyPct));
    if (applyPct.trim() === '' || pctVal < 0 || pctVal > 100) {
      addFlashMessage('يرجى إدخال نسبة خصم جديدة صالحة بين 0 و 100', 'danger');
      return;
    }
    if (applyScope === 'retroactive_credit_note' && isClosedSeason) {
      addFlashMessage('لا يمكن إصدار إشعار خصم داخل موسم مقفل', 'danger');
      return;
    }

    setApplying(true);
    try {
      const res = await api.applyAccountingDiscount({
        customer_id: simCustomerId,
        season_id: effectiveSeasonId,
        new_discount_percentage: pctVal,
        scope: applyScope,
        update_customer_default:
          applyScope === 'future_only' ? true : applyUpdateDefault,
        invoice_ids:
          applyScope === 'retroactive_credit_note' &&
          simSelectedInvoiceIds &&
          simSelectedInvoiceIds.length > 0
            ? simSelectedInvoiceIds
            : undefined,
        adjustment_date: applyDate || todayIsoDate(),
        notes: applyNotes.trim()
      });

      if (res.scope === 'future_only') {
        addFlashMessage(
          `تم تحديث نسبة خصم العميل للفواتير الجديدة فقط إلى ${formatPercent(
            res.new_discount_percentage
          )} دون تعديل الفواتير القديمة`,
          'success'
        );
        setLastRetroAdjustment(null);
      } else if (res.adjustment) {
        addFlashMessage(
          `تم إصدار إشعار خصم بأثر رجعي رقم #${toLatinDigits(
            String(res.adjustment.adjustment_number)
          )} بمبلغ ${formatMoney(res.adjustment.amount)} دون تعديل الفواتير القديمة`,
          'success'
        );
        setLastRetroAdjustment(res.adjustment);
      }

      setApplyNotes('');
      await Promise.all([loadCustomers(), loadAdjustments()]);
      await runSimulation(simCustomerId, simTestPercentages, simSelectedInvoiceIds);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تطبيق تعديل الخصم', 'danger');
    } finally {
      setApplying(false);
    }
  };

  // =========================================================================
  // TAB 2: Clearance Break (Customer Purchased Models & Inventory)
  // =========================================================================
  const loadPurchasedModels = useCallback(
    async (custId: string) => {
      if (!custId) {
        setClearRows([]);
        return;
      }
      setClearLoadingModels(true);
      setClearError('');
      try {
        const res = await api.getAccountingAdjustmentPurchasedModels(
          custId,
          effectiveSeasonId
        );
        const defaultBreakPct = toLatinDigits(clearGlobalPct || '15');
        const rows: ClearanceRowDraft[] = (res.models || []).map((m) => ({
          uid: `clr-${Date.now()}-${clearanceSeq++}`,
          model_id: m.model_id,
          model_code: m.model_code,
          description: m.description,
          purchased_pieces: m.purchased_pieces,
          returned_pieces: m.returned_pieces,
          net_purchased_pieces: m.net_purchased_pieces,
          unit_price: toLatinDigits(String(m.unit_price)),
          original_discount_pct: toLatinDigits(String(m.original_discount_pct)),
          quantity_pieces: '',
          applied_discount_pct: defaultBreakPct,
          invoice_ids: m.invoice_ids || [],
          invoice_numbers: m.invoice_numbers || [],
          isManual: false
        }));
        setClearRows(rows);
      } catch (err: any) {
        setClearError(err?.message || 'تعذر تحميل موديلات العميل في هذا الموسم');
        setClearRows([]);
      } finally {
        setClearLoadingModels(false);
      }
    },
    [effectiveSeasonId, clearGlobalPct]
  );

  useEffect(() => {
    setLastClearAdjustment(null);
    if (clearCustomerId) {
      loadPurchasedModels(clearCustomerId);
    } else {
      setClearRows([]);
    }
  }, [clearCustomerId, effectiveSeasonId]);

  const handleAddManualClearRow = () => {
    setClearRows((prev) => [
      ...prev,
      {
        uid: `clr-manual-${Date.now()}-${clearanceSeq++}`,
        model_id: '',
        model_code: '',
        description: '',
        purchased_pieces: 0,
        returned_pieces: 0,
        net_purchased_pieces: 0,
        unit_price: '',
        original_discount_pct: '0',
        quantity_pieces: '',
        applied_discount_pct: toLatinDigits(clearGlobalPct || '15'),
        invoice_ids: [],
        invoice_numbers: [],
        isManual: true
      }
    ]);
  };

  const handleApplyGlobalClearPct = () => {
    const pct = round2(parseCleanNumber(clearGlobalPct));
    if (pct < 0 || pct > 100) {
      addFlashMessage('نسبة الكسر يجب أن تكون بين 0 و 100', 'danger');
      return;
    }
    const cleanStr = toLatinDigits(String(pct));
    setClearRows((prev) =>
      prev.map((row) => ({ ...row, applied_discount_pct: cleanStr }))
    );
  };

  const updateClearRow = (uid: string, patch: Partial<ClearanceRowDraft>) => {
    setClearRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
  };

  const removeClearRow = (uid: string) => {
    setClearRows((prev) => prev.filter((r) => r.uid !== uid));
  };

  const clearanceTotals = useMemo(() => {
    let totalPieces = 0;
    let totalBase = 0;
    let totalDiscount = 0;
    let activeLines = 0;

    clearRows.forEach((row) => {
      const qty = Math.max(0, Math.floor(parseCleanNumber(row.quantity_pieces)));
      const price = round2(Math.max(0, parseCleanNumber(row.unit_price)));
      const pct = round2(Math.max(0, Math.min(100, parseCleanNumber(row.applied_discount_pct))));
      if (qty > 0 && price > 0) {
        activeLines += 1;
        const gross = round2(qty * price);
        const disc = round2((gross * pct) / 100);
        totalPieces += qty;
        totalBase += gross;
        totalDiscount += disc;
      }
    });

    return {
      totalPieces,
      totalBase: round2(totalBase),
      totalDiscount: round2(totalDiscount),
      activeLines
    };
  }, [clearRows]);

  const handleSubmitClearance = async (e: React.FormEvent) => {
    e.preventDefault();
    setClearError('');
    if (isClosedSeason) {
      setClearError('هذا الموسم مُقفل ومؤرشف للقراءة فقط');
      return;
    }
    if (!clearCustomerId) {
      setClearError('يرجى اختيار العميل أولاً');
      return;
    }

    const breakdown: CustomerAdjustmentBreakdownItem[] = [];
    const invoiceIdSet = new Set<string>();

    for (const row of clearRows) {
      const qty = Math.max(0, Math.floor(parseCleanNumber(row.quantity_pieces)));
      if (qty <= 0) continue;
      const price = round2(Math.max(0, parseCleanNumber(row.unit_price)));
      const origPct = round2(Math.max(0, Math.min(100, parseCleanNumber(row.original_discount_pct))));
      const appPct = round2(Math.max(0, Math.min(100, parseCleanNumber(row.applied_discount_pct))));
      if (!row.model_code.trim()) {
        setClearError('يرجى إدخال كود الموديل لكل سطر يحتوي على كمية جرد');
        return;
      }
      if (price <= 0 || appPct <= 0) {
        setClearError(
          `تأكد من إدخال سعر القطعة ونسبة الكسر الإضافية (> 0) للموديل (${row.model_code})`
        );
        return;
      }
      const gross = round2(qty * price);
      const lineDisc = round2((gross * appPct) / 100);
      breakdown.push({
        model_id: row.model_id,
        model_code: toLatinDigits(row.model_code.trim()),
        description: row.description.trim(),
        quantity_pieces: qty,
        unit_price: price,
        original_discount_pct: origPct,
        applied_discount_pct: appPct,
        line_discount_amount: lineDisc
      });
      row.invoice_ids.forEach((id) => invoiceIdSet.add(id));
    }

    if (breakdown.length === 0) {
      setClearError('أدخل كمية الجرد (> 0) لموديل واحد على الأقل لإصدار إشعار كسر الموسم');
      return;
    }

    const computedBreakdownBase = round2(
      breakdown.reduce((acc, it) => acc + round2(it.quantity_pieces * it.unit_price), 0)
    );
    const computedBreakdownDiscount = round2(
      breakdown.reduce((acc, it) => acc + it.line_discount_amount, 0)
    );

    setClearSaving(true);
    try {
      const created = await api.createAccountingAdjustment({
        customer_id: clearCustomerId,
        season_id: effectiveSeasonId,
        adjustment_type: 'clearance_break',
        adjustment_date: clearDate || todayIsoDate(),
        amount: computedBreakdownDiscount,
        base_amount: computedBreakdownBase,
        related_invoice_ids: Array.from(invoiceIdSet),
        items_breakdown: breakdown,
        notes: clearNotes.trim()
      });
      addFlashMessage(
        `تم إصدار إشعار كسر موسم رقم #${toLatinDigits(
          String(created.adjustment_number)
        )} بمبلغ ${formatMoney(created.amount)}`,
        'success'
      );
      setLastClearAdjustment(created);
      setClearNotes('');
      setClearRows((prev) => prev.map((r) => ({ ...r, quantity_pieces: '' })));
      await Promise.all([loadCustomers(), loadAdjustments()]);
    } catch (err: any) {
      setClearError(err?.message || 'تعذر حفظ إشعار كسر الموسم');
    } finally {
      setClearSaving(false);
    }
  };

  // =========================================================================
  // TAB 3: Eid Bonus + Cross-Season Customer History
  // =========================================================================
  const loadCustomerHistory = useCallback(async (custId: string) => {
    if (!custId) {
      setHistoryData(null);
      return;
    }
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const res = await api.getAccountingAdjustmentCustomerHistory(custId);
      setHistoryData(res);
    } catch (err: any) {
      setHistoryError(err?.message || 'تعذر تحميل سجل العيديات والتسويات السابقة');
      setHistoryData(null);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    setLastEidAdjustment(null);
    if (eidCustomerId) {
      loadCustomerHistory(eidCustomerId);
    } else {
      setHistoryData(null);
    }
  }, [eidCustomerId, loadCustomerHistory]);

  const handleSubmitEidBonus = async (e: React.FormEvent) => {
    e.preventDefault();
    setEidError('');
    if (isClosedSeason) {
      setEidError('هذا الموسم مُقفل ومؤرشف للقراءة فقط');
      return;
    }
    if (!eidCustomerId) {
      setEidError('يرجى اختيار العميل أولاً');
      return;
    }
    const amt = round2(parseCleanNumber(eidAmount));
    if (amt <= 0) {
      setEidError('يرجى إدخال مبلغ صحيح أكبر من صفر');
      return;
    }

    setEidSaving(true);
    try {
      const created = await api.createAccountingAdjustment({
        customer_id: eidCustomerId,
        season_id: effectiveSeasonId,
        adjustment_type: eidType,
        adjustment_date: eidDate || todayIsoDate(),
        amount: amt,
        notes: eidNotes.trim()
      });
      addFlashMessage(
        `تم تسجيل ${created.adjustment_type_label} رقم #${toLatinDigits(
          String(created.adjustment_number)
        )} بمبلغ ${formatMoney(created.amount)}`,
        'success'
      );
      setLastEidAdjustment(created);
      setEidAmount('');
      setEidNotes('');
      await Promise.all([
        loadCustomers(),
        loadAdjustments(),
        loadCustomerHistory(eidCustomerId)
      ]);
    } catch (err: any) {
      setEidError(err?.message || 'تعذر تسجيل الإشعار');
    } finally {
      setEidSaving(false);
    }
  };

  // =========================================================================
  // TAB 4: Filtered Log & Cancellation
  // =========================================================================
  const filteredAdjustments = useMemo(() => {
    const q = toLatinDigits(filterSearch || '').trim().toLowerCase();
    return adjustments.filter((adj) => {
      if (filterType && adj.adjustment_type !== filterType) return false;
      if (filterCustomerId && adj.customer_id !== filterCustomerId) return false;
      if (filterStatus && adj.status !== filterStatus) return false;
      if (q) {
        const hay = [
          String(adj.adjustment_number),
          adj.customer_name,
          adj.adjustment_type_label,
          adj.notes,
          ...(adj.items_breakdown || []).map((i) => i.model_code),
          ...(adj.related_invoice_numbers || []).map((n) => `#${n}`)
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [adjustments, filterType, filterCustomerId, filterStatus, filterSearch]);

  const handleConfirmCancel = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await api.cancelAccountingAdjustment(cancelTarget.id, cancelReason.trim());
      addFlashMessage(
        `تم إلغاء إشعار التسوية رقم #${toLatinDigits(
          String(cancelTarget.adjustment_number)
        )} وتحديث رصيد العميل`,
        'success'
      );
      setCancelTarget(null);
      setCancelReason('');
      await Promise.all([loadCustomers(), loadAdjustments()]);
      if (eidCustomerId) {
        loadCustomerHistory(eidCustomerId);
      }
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إلغاء الإشعار', 'danger');
    } finally {
      setCancelling(false);
    }
  };

  const selectedSimCustomer = useMemo(
    () => customers.find((c) => c.id === simCustomerId) || null,
    [customers, simCustomerId]
  );
  const selectedClearCustomer = useMemo(
    () => customers.find((c) => c.id === clearCustomerId) || null,
    [customers, clearCustomerId]
  );
  const selectedEidCustomer = useMemo(
    () => customers.find((c) => c.id === eidCustomerId) || null,
    [customers, eidCustomerId]
  );

  // =========================================================================
  // RENDER
  // =========================================================================
  return (
    <div className="space-y-5 pb-12" dir="rtl">
      {/* Season Selector */}
      <AccountingSeasonSelector
        selectedSeasonId={selectedSeasonId}
        onSelectSeason={handleSelectSeason}
        onOpenSeasonsPage={onOpenSeasonsPage}
      />

      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-fuchsia-600 to-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <BadgePercent className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3]">
              الخصومات والتسويات
            </h1>
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
              حاسبة المحاكاة What-If، إشعارات الخصم بأثر رجعي، كسر الموسم بجرد الموديلات، والعيديات الموسمية
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            loadCustomers();
            loadAdjustments();
          }}
          disabled={loadingCustomers || loadingLog}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c] text-xs font-black text-slate-700 dark:text-[#e3e3e3] shadow-xs transition cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw
            className={`w-4 h-4 ${loadingCustomers || loadingLog ? 'animate-spin' : ''}`}
          />
          <span>تحديث البيانات</span>
        </button>
      </div>

      {/* Closed Season Banner */}
      {isClosedSeason && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/35 px-4 py-3 flex items-center gap-2.5 text-amber-900 dark:text-amber-200 text-xs font-black">
          <Lock className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
          <span>
            أنت تستعرض أرشيف موسم {activeSeason?.name} (مُقفل للقراءة فقط) — يمكنك استخدام حاسبة المحاكاة واستعراض السجل والطباعة فقط دون إنشاء أو إلغاء إشعارات.
          </span>
        </div>
      )}

      {/* Top 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-fuchsia-200 dark:border-fuchsia-800/60 bg-white dark:bg-[#1e1f20] p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-black text-fuchsia-700 dark:text-fuchsia-300">
              خصومات الأثر الرجعي
            </span>
            <div className="w-8 h-8 rounded-xl bg-fuchsia-50 dark:bg-fuchsia-950/50 text-fuchsia-600 dark:text-fuchsia-300 flex items-center justify-center">
              <Calculator className="w-4 h-4" />
            </div>
          </div>
          <p
            className="text-2xl font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-2"
            dir="ltr"
          >
            {formatMoney(seasonKpis.retroactive)}
          </p>
          <p className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
            إشعارات فرق خصم دون تعديل الفواتير
          </p>
        </div>

        <div className="rounded-2xl border border-orange-200 dark:border-orange-800/60 bg-white dark:bg-[#1e1f20] p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-black text-orange-700 dark:text-orange-300">
              كسر الموسم وجرد البضاعة
            </span>
            <div className="w-8 h-8 rounded-xl bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-300 flex items-center justify-center">
              <Package className="w-4 h-4" />
            </div>
          </div>
          <p
            className="text-2xl font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-2"
            dir="ltr"
          >
            {formatMoney(seasonKpis.clearance)}
          </p>
          <p className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
            تسويات بواقي الموديلات بمخازن العملاء
          </p>
        </div>

        <div className="rounded-2xl border border-pink-200 dark:border-pink-800/60 bg-white dark:bg-[#1e1f20] p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-black text-pink-700 dark:text-pink-300">
              العيديات والحوافز الموسمية
            </span>
            <div className="w-8 h-8 rounded-xl bg-pink-50 dark:bg-pink-950/50 text-pink-600 dark:text-pink-300 flex items-center justify-center">
              <Gift className="w-4 h-4" />
            </div>
          </div>
          <p
            className="text-2xl font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-2"
            dir="ltr"
          >
            {formatMoney(seasonKpis.eid)}
          </p>
          <p className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
            مكافآت وعيديات مخصومة من أرصدة العملاء
          </p>
        </div>

        <div className="rounded-2xl border-2 border-emerald-300 dark:border-emerald-700/70 bg-emerald-50/50 dark:bg-emerald-950/30 p-4 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-black text-emerald-800 dark:text-emerald-300">
              الإجمالي الكلي للتسويات
            </span>
            <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <p
            className="text-2xl font-black font-mono text-emerald-900 dark:text-emerald-200 mt-2"
            dir="ltr"
          >
            {formatMoney(seasonKpis.total)}
          </p>
          <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
            {formatInt(seasonKpis.activeCount)} إشعار فعّال
            {seasonKpis.other > 0 ? ` • أخرى: ${formatMoney(seasonKpis.other)}` : ''}
          </p>
        </div>
      </div>

      {/* 4 Clean Internal Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {(
          [
            { id: 'simulator', label: 'حاسبة المحاكاة وتغيير الخصم', icon: Calculator },
            { id: 'clearance', label: 'كسر الموسم (جرد بضاعة العميل)', icon: Package },
            { id: 'eid', label: 'العيديات والحوافز الموسمية', icon: Gift },
            {
              id: 'log',
              label: `سجل الإشعارات والتسويات (${formatInt(adjustments.length)})`,
              icon: ClipboardList
            }
          ] as Array<{ id: InnerTab; label: string; icon: React.ComponentType<any> }>
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl text-xs font-black whitespace-nowrap transition cursor-pointer border ${
                isActive
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                  : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* =================================================================== */}
      {/* TAB 1: WHAT-IF SIMULATOR & DISCOUNT APPLICATION                     */}
      {/* =================================================================== */}
      {activeTab === 'simulator' && (
        <div className="space-y-5">
          {/* Customer & Percentages Control Panel */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-5 space-y-4 shadow-xs">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div className="flex-1 min-w-0">
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  اختر العميل للمحاكاة (What-If)
                </label>
                <select
                  value={simCustomerId}
                  onChange={(e) => setSimCustomerId(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500 cursor-pointer dark:[&>option]:bg-[#1e1f20]"
                >
                  <option value="">— اختر عميلاً لعرض فواتيره ومحاكاة نسب الخصم —</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} — خصم حالي: {formatPercent(c.discount_percentage)} — رصيد:{' '}
                      {formatMoney(c.current_balance)}
                    </option>
                  ))}
                </select>
              </div>

              {selectedSimCustomer && (
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                    <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      نسبة الخصم الحالية
                    </span>
                    <span
                      className="text-sm font-black font-mono text-emerald-700 dark:text-emerald-300"
                      dir="ltr"
                    >
                      {formatPercent(selectedSimCustomer.discount_percentage)}
                    </span>
                  </div>
                  <div className="px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                    <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      رصيد الموسم الحالي
                    </span>
                    <span
                      className="text-sm font-black font-mono text-slate-900 dark:text-[#e3e3e3]"
                      dir="ltr"
                    >
                      {formatMoney(selectedSimCustomer.current_balance)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Test Percentages Chips */}
            <div className="pt-2 border-t border-slate-100 dark:border-[#3c4043]/70 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
                  النسب التجريبية للمقارنة السريعة (اضغط لإضافة/إزالة):
                </span>
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-black">
                  <Eye className="w-3 h-3" />
                  <span>للمعاينة فقط — لا يُعدّل أي بيانات</span>
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {PRESET_TEST_PCTS.map((pct) => {
                  const active = simTestPercentages.includes(pct);
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => handleToggleTestPct(pct)}
                      dir="ltr"
                      className={`px-3 py-1.5 rounded-xl text-xs font-mono font-black border transition cursor-pointer ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:border-indigo-400'
                      }`}
                    >
                      {formatPercent(pct)}
                    </button>
                  );
                })}

                {simTestPercentages
                  .filter((p) => !PRESET_TEST_PCTS.includes(p))
                  .map((pct) => (
                    <span
                      key={pct}
                      dir="ltr"
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-mono font-black bg-fuchsia-600 text-white"
                    >
                      {formatPercent(pct)}
                      <button
                        type="button"
                        onClick={() => handleToggleTestPct(pct)}
                        className="hover:opacity-80 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}

                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={simCustomPctInput}
                    onChange={(e) => setSimCustomPctInput(toLatinDigits(e.target.value))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomPct();
                      }
                    }}
                    placeholder="نسبة أخرى %"
                    className="w-28 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 text-left"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomPct}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-900 dark:bg-slate-700 hover:bg-slate-800 text-white text-xs font-black cursor-pointer transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>إضافة</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Simulation Error / Loading / Results */}
          {simError && (
            <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{simError}</span>
            </div>
          )}

          {!simCustomerId ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-12 text-center space-y-2">
              <Calculator className="w-10 h-10 mx-auto text-slate-300 dark:text-[#5f6368]" />
              <p className="text-sm font-black text-slate-600 dark:text-[#c4c7c5]">
                اختر عميلاً من الأعلى لبدء محاكاة نسب الخصم ومقارنة الرصيد المتوقع فوراً
              </p>
            </div>
          ) : simLoading && !simResult ? (
            <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-12 text-center flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
              <span>جاري حساب المحاكاة...</span>
            </div>
          ) : simResult ? (
            <div className="space-y-5">
              {/* Comparison Table */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] overflow-hidden shadow-xs">
                <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <h2 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      جدول مقارنة المحاكاة (What-If) — {simResult.customer.name}
                    </h2>
                    <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                      نطاق المحاكاة: {formatInt(simResult.scope_summary.invoices_count)} من{' '}
                      {formatInt(simResult.scope_summary.total_invoices_in_season)} فاتورة • إجمالي
                      قبل الخصم:{' '}
                      <span className="font-mono" dir="ltr">
                        {formatMoney(simResult.scope_summary.subtotal)}
                      </span>{' '}
                      • الرصيد الحالي:{' '}
                      <span className="font-mono" dir="ltr">
                        {formatMoney(simResult.current_summary.current_balance)}
                      </span>
                    </p>
                  </div>
                  {simLoading && <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />}
                </div>

                {(simResult.total_returns_subtotal ??
                  simResult.scope_summary.total_returns_subtotal ??
                  0) > 0 && (
                  <div className="mx-4 mt-3 p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs font-bold flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      تم استبعاد مرتجعات بقيمة{' '}
                      <span className="font-mono font-black" dir="ltr">
                        {formatMoney(
                          simResult.total_returns_subtotal ??
                            simResult.scope_summary.total_returns_subtotal ??
                            0
                        )}
                      </span>{' '}
                      من وعاء المحاكاة والأثر الرجعي — صافي الوعاء المؤهل للخصم هو{' '}
                      <span className="font-mono font-black" dir="ltr">
                        {formatMoney(
                          simResult.net_eligible_subtotal ??
                            simResult.scope_summary.net_eligible_subtotal ??
                            simResult.scope_summary.subtotal
                        )}
                      </span>{' '}
                      بدلاً من{' '}
                      <span className="font-mono font-black" dir="ltr">
                        {formatMoney(simResult.scope_summary.subtotal)}
                      </span>
                      .
                    </span>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right min-w-[760px]">
                    <thead className="bg-slate-50/70 dark:bg-[#28292c]/80 text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                      <tr>
                        <th className="px-4 py-3 text-center">النسبة التجريبية</th>
                        <th className="px-4 py-3 text-center">الخصم الحالي</th>
                        <th className="px-4 py-3 text-center">الخصم المقترح</th>
                        <th className="px-4 py-3 text-center">فرق الخصم (قيمة الإشعار)</th>
                        <th className="px-4 py-3 text-center">صافي الفواتير المتوقع</th>
                        <th className="px-4 py-3 text-center">صافي رصيد العميل المتوقع</th>
                        <th className="px-4 py-3 text-center">اختيار</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {simResult.comparisons.map((row) => {
                        const isPicked =
                          Math.abs(parseCleanNumber(applyPct) - row.test_percentage) < 0.001;
                        return (
                          <tr
                            key={row.test_percentage}
                            className={`transition ${
                              isPicked
                                ? 'bg-emerald-50/70 dark:bg-emerald-950/35'
                                : 'hover:bg-slate-50/70 dark:hover:bg-[#28292c]/70'
                            }`}
                          >
                            <td className="px-4 py-3 text-center">
                              <span
                                dir="ltr"
                                className="inline-flex items-center px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-mono font-black"
                              >
                                {formatPercent(row.test_percentage)}
                              </span>
                            </td>
                            <td
                              className="px-4 py-3 text-center font-mono font-bold text-slate-600 dark:text-[#c4c7c5]"
                              dir="ltr"
                            >
                              {formatMoney(row.current_discount_amount)}
                            </td>
                            <td
                              className="px-4 py-3 text-center font-mono font-black text-indigo-700 dark:text-indigo-300"
                              dir="ltr"
                            >
                              {formatMoney(row.proposed_discount_amount)}
                            </td>
                            <td className="px-4 py-3 text-center" dir="ltr">
                              <span
                                className={`font-mono font-black text-sm ${
                                  row.discount_difference > 0
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : row.discount_difference < 0
                                    ? 'text-rose-700 dark:text-rose-300'
                                    : 'text-slate-500 dark:text-[#9aa0a6]'
                                }`}
                              >
                                {row.discount_difference > 0 ? '+' : ''}
                                {formatMoney(row.discount_difference)}
                              </span>
                            </td>
                            <td
                              className="px-4 py-3 text-center font-mono font-bold text-slate-700 dark:text-[#e3e3e3]"
                              dir="ltr"
                            >
                              {formatMoney(row.proposed_net_total)}
                            </td>
                            <td
                              className="px-4 py-3 text-center font-mono font-black text-slate-900 dark:text-[#e3e3e3] text-sm"
                              dir="ltr"
                            >
                              {formatMoney(row.projected_balance)}
                            </td>
                            <td className="px-4 py-3 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setApplyPct(toLatinDigits(String(row.test_percentage)))
                                }
                                className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer ${
                                  isPicked
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-slate-100 dark:bg-[#28292c] hover:bg-emerald-600 hover:text-white text-slate-700 dark:text-[#e3e3e3]'
                                }`}
                              >
                                {isPicked ? 'مُختارة ✓' : 'اختيار'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Invoices & Models Scope Selector + Apply Form */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Eligible Invoices Selection */}
                <div className="lg:col-span-6 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] overflow-hidden shadow-xs">
                  <div className="px-4 py-3 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      <h3 className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                        الفواتير المشمولة بالمحاكاة والأثر الرجعي ({formatInt(simResult.invoices.length)})
                      </h3>
                    </div>
                    {simResult.invoices.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSimSelectedInvoiceIds(null)}
                        className="text-[11px] font-black text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        تحديد الكل
                      </button>
                    )}
                  </div>

                  {simResult.invoices.length === 0 ? (
                    <div className="p-6 text-center text-xs font-bold text-slate-400">
                      لا توجد فواتير فعّالة لهذا العميل في الموسم المختار
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {simResult.invoices.map((inv) => (
                        <label
                          key={inv.id}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-slate-50/70 dark:hover:bg-[#28292c]/70 cursor-pointer text-xs"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={inv.is_selected}
                              onChange={() => handleToggleInvoiceSelection(inv.id)}
                              className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
                            />
                            <div>
                              <span
                                className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]"
                                dir="ltr"
                              >
                                #{formatInt(inv.invoice_number)}
                              </span>
                              <span
                                className="mx-2 text-[11px] font-mono text-slate-500 dark:text-[#9aa0a6]"
                                dir="ltr"
                              >
                                {toLatinDigits(inv.invoice_date)}
                              </span>
                              <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                ({formatInt(inv.total_pieces_count)} قطعة)
                              </span>
                            </div>
                          </div>
                          <div className="text-left shrink-0" dir="ltr">
                            <div className="font-mono font-black text-slate-800 dark:text-[#e3e3e3]">
                              {formatMoney(inv.subtotal)}
                            </div>
                            <div className="text-[10px] font-mono font-bold text-emerald-700 dark:text-emerald-300">
                              خصم {formatPercent(inv.discount_percentage)} ({formatMoney(inv.discount_amount)})
                            </div>
                            {(inv.prior_retroactive_discount || 0) > 0 && (
                              <div className="mt-0.5 inline-flex items-center px-1.5 py-0.5 rounded-md bg-fuchsia-50 dark:bg-fuchsia-950/50 border border-fuchsia-200 dark:border-fuchsia-800/60 text-[10px] font-mono font-black text-fuchsia-700 dark:text-fuchsia-300">
                                أثر رجعي سابق: {formatMoney(inv.prior_retroactive_discount)}
                              </div>
                            )}
                            {(inv.returned_subtotal || 0) > 0 && (
                              <div className="mt-0.5 text-[10px] font-mono font-bold text-amber-700 dark:text-amber-300">
                                مرتجع مستبعد: -{formatMoney(inv.returned_subtotal)} (وعاء: {formatMoney(inv.eligible_subtotal)})
                              </div>
                            )}
                          </div>
                        </label>
                      ))}
                    </div>
                  )}

                  {simResult.models_summary.length > 0 && (
                    <div className="px-4 py-3 bg-slate-50/70 dark:bg-[#28292c]/60 border-t border-slate-200 dark:border-[#3c4043]">
                      <p className="text-[11px] font-black text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                        ملخص الموديلات في الفواتير المحددة ({formatInt(simResult.models_summary.length)} موديل):
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {simResult.models_summary.map((m) => (
                          <span
                            key={m.model_code}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-mono font-bold text-slate-700 dark:text-[#e3e3e3]"
                            dir="ltr"
                          >
                            {toLatinDigits(m.model_code)} × {formatInt(m.quantity_pieces)}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Apply Discount Action Panel */}
                <form
                  onSubmit={handleApplyDiscount}
                  className="lg:col-span-6 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-white dark:bg-[#1e1f20] p-5 space-y-4 shadow-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                      <CheckCircle2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                        تطبيق تغيير نسبة الخصم
                      </h3>
                      <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        تبقى جميع الفواتير القديمة بأرقامها وتواريخها سليمة 100% دون أي تعديل
                      </p>
                    </div>
                  </div>

                  {/* Scope Choice */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => setApplyScope('future_only')}
                      className={`p-3 rounded-xl border text-right transition cursor-pointer ${
                        applyScope === 'future_only'
                          ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                          : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]'
                      }`}
                    >
                      <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                        على الفواتير الجديدة فقط
                      </div>
                      <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                        تحديث نسبة العميل الافتراضية فقط دون إصدار إشعار خصم
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setApplyScope('retroactive_credit_note')}
                      className={`p-3 rounded-xl border text-right transition cursor-pointer ${
                        applyScope === 'retroactive_credit_note'
                          ? 'border-fuchsia-500 bg-fuchsia-50/70 dark:bg-fuchsia-950/40'
                          : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]'
                      }`}
                    >
                      <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                        إصدار إشعار خصم بأثر رجعي
                      </div>
                      <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                        حفظ الفواتير القديمة كما هي وإصدار إشعار دائن بفرق الخصم
                      </div>
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                        نسبة الخصم الجديدة (%) <span className="text-rose-500">*</span>
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        dir="ltr"
                        required
                        value={applyPct}
                        onChange={(e) => setApplyPct(toLatinDigits(e.target.value))}
                        placeholder="10"
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-mono font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500 text-left"
                      />
                    </div>

                    {applyScope === 'retroactive_credit_note' && (
                      <div>
                        <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                          تاريخ إشعار التسوية
                        </label>
                        <input
                          type="date"
                          dir="ltr"
                          value={applyDate}
                          onChange={(e) => setApplyDate(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                        />
                      </div>
                    )}
                  </div>

                  {applyScope === 'retroactive_credit_note' && (
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={applyUpdateDefault}
                        onChange={(e) => setApplyUpdateDefault(e.target.checked)}
                        className="w-4 h-4 accent-emerald-600 rounded cursor-pointer"
                      />
                      <span>تحديث نسبة الخصم الافتراضية للعميل للفواتير القادمة أيضاً</span>
                    </label>
                  )}

                  <div>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                      ملاحظات التوثيق <span className="text-slate-400 font-semibold">(اختياري)</span>
                    </label>
                    <input
                      type="text"
                      value={applyNotes}
                      onChange={(e) => setApplyNotes(e.target.value)}
                      placeholder="سبب تعديل نسبة الخصم أو تفاصيل الاتفاق مع العميل..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={
                      applying ||
                      (applyScope === 'retroactive_credit_note' && isClosedSeason)
                    }
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50"
                  >
                    {applying ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>
                      {applying
                        ? 'جاري التنفيذ...'
                        : applyScope === 'future_only'
                        ? 'تحديث نسبة الخصم للفواتير الجديدة فقط'
                        : 'إصدار إشعار خصم بأثر رجعي الآن'}
                    </span>
                  </button>

                  {lastRetroAdjustment && (
                    <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-black text-emerald-800 dark:text-emerald-200">
                        تم إصدار إشعار #{formatInt(lastRetroAdjustment.adjustment_number)} بمبلغ{' '}
                        <span dir="ltr" className="font-mono">
                          {formatMoney(lastRetroAdjustment.amount)}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          printCustomerAdjustment({
                            adjustment: lastRetroAdjustment,
                            siteName: printSiteName,
                            siteLogo: printSiteLogo
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 text-[11px] font-black cursor-pointer hover:bg-emerald-100/60"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>طباعة الإشعار (A4)</span>
                      </button>
                    </div>
                  )}
                </form>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: CLEARANCE BREAK (CUSTOMER WAREHOUSE INVENTORY AUDIT)         */}
      {/* =================================================================== */}
      {activeTab === 'clearance' && (
        <form onSubmit={handleSubmitClearance} className="space-y-4">
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-5 space-y-4 shadow-xs">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
              <div className="md:col-span-5">
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  اختر العميل لجرد البضاعة المتبقية في مخزنه
                </label>
                <select
                  value={clearCustomerId}
                  onChange={(e) => setClearCustomerId(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-orange-500 cursor-pointer dark:[&>option]:bg-[#1e1f20]"
                >
                  <option value="">— اختر عميلاً لتحميل موديلاته المشتراة في الموسم —</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} — رصيد: {formatMoney(c.current_balance)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3">
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  نسبة كسر موحدة % (تعبئة سريعة)
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    inputMode="decimal"
                    dir="ltr"
                    value={clearGlobalPct}
                    onChange={(e) => setClearGlobalPct(toLatinDigits(e.target.value))}
                    className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-orange-500 text-left"
                    placeholder="15"
                  />
                  <button
                    type="button"
                    onClick={handleApplyGlobalClearPct}
                    className="px-3 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-black whitespace-nowrap cursor-pointer transition"
                  >
                    تطبيق للكل
                  </button>
                </div>
              </div>

              <div className="md:col-span-4 flex items-center gap-2 flex-wrap justify-end">
                <button
                  type="button"
                  disabled={!clearCustomerId || clearLoadingModels}
                  onClick={() => loadPurchasedModels(clearCustomerId)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-black cursor-pointer transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${clearLoadingModels ? 'animate-spin' : ''}`} />
                  <span>تحميل موديلات الموسم</span>
                </button>
                <button
                  type="button"
                  onClick={handleAddManualClearRow}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>سطر موديل يدوي</span>
                </button>
              </div>
            </div>

            {selectedClearCustomer && (
              <div className="flex items-center gap-4 text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex-wrap pt-1 border-t border-slate-100 dark:border-[#3c4043]/70">
                <span>
                  العميل:{' '}
                  <strong className="text-slate-900 dark:text-[#e3e3e3]">
                    {selectedClearCustomer.name}
                  </strong>
                </span>
                <span>
                  الخصم الافتراضي:{' '}
                  <strong className="font-mono text-emerald-700 dark:text-emerald-300" dir="ltr">
                    {formatPercent(selectedClearCustomer.discount_percentage)}
                  </strong>
                </span>
                <span>
                  الرصيد الحالي:{' '}
                  <strong className="font-mono text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                    {formatMoney(selectedClearCustomer.current_balance)}
                  </strong>
                </span>
              </div>
            )}
          </div>

          {clearError && (
            <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{clearError}</span>
            </div>
          )}

          {/* Inventory Breakdown Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="w-4 h-4 text-orange-600 dark:text-orange-400" />
                <h2 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  جدول جرد بضاعة العميل وحساب كسر الموسم
                </h2>
              </div>
              <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                قيمة الكسر = كمية الجرد × سعر القطعة × نسبة الكسر الإضافية %
              </span>
            </div>

            {clearLoadingModels ? (
              <div className="p-10 text-center flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
                <Loader2 className="w-5 h-5 animate-spin text-orange-600" />
                <span>جاري تحميل الموديلات التي اشتراها العميل في الموسم...</span>
              </div>
            ) : clearRows.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <Package className="w-10 h-10 mx-auto text-slate-300 dark:text-[#5f6368]" />
                <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                  {clearCustomerId
                    ? 'لم يشترِ هذا العميل موديلات في هذا الموسم — يمكنك الضغط على «سطر موديل يدوي» لإضافة موديل.'
                    : 'اختر عميلاً من الأعلى لتحميل موديلاته تلقائياً بضغطة واحدة.'}
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right min-w-[920px]">
                  <thead className="bg-slate-50/70 dark:bg-[#28292c]/80 text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                    <tr>
                      <th className="px-3 py-3">كود الموديل</th>
                      <th className="px-3 py-3">الوصف / الفواتير</th>
                      <th className="px-3 py-3 text-center">مشتراة / صافي</th>
                      <th className="px-3 py-3 text-center">سعر القطعة</th>
                      <th className="px-3 py-3 text-center">الخصم الأصلي %</th>
                      <th className="px-3 py-3 text-center">كمية الجرد بالمخزن</th>
                      <th className="px-3 py-3 text-center">نسبة الكسر الإضافية %</th>
                      <th className="px-3 py-3 text-center">قيمة الكسر (دائن)</th>
                      <th className="px-3 py-3 text-center w-12">حذف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {clearRows.map((row) => {
                      const qty = Math.max(0, Math.floor(parseCleanNumber(row.quantity_pieces)));
                      const price = round2(Math.max(0, parseCleanNumber(row.unit_price)));
                      const pct = round2(
                        Math.max(0, Math.min(100, parseCleanNumber(row.applied_discount_pct)))
                      );
                      const lineCredit = round2((round2(qty * price) * pct) / 100);
                      return (
                        <tr
                          key={row.uid}
                          className={
                            qty > 0
                              ? 'bg-orange-50/35 dark:bg-orange-950/20'
                              : 'hover:bg-slate-50/60 dark:hover:bg-[#28292c]/60'
                          }
                        >
                          <td className="px-3 py-2.5">
                            {row.isManual ? (
                              <input
                                type="text"
                                dir="ltr"
                                value={row.model_code}
                                onChange={(e) =>
                                  updateClearRow(row.uid, {
                                    model_code: toLatinDigits(e.target.value)
                                  })
                                }
                                placeholder="M-101"
                                className="w-28 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] font-mono font-black text-slate-900 dark:text-[#e3e3e3] text-left"
                              />
                            ) : (
                              <span
                                className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]"
                                dir="ltr"
                              >
                                {toLatinDigits(row.model_code)}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            {row.isManual ? (
                              <input
                                type="text"
                                value={row.description}
                                onChange={(e) =>
                                  updateClearRow(row.uid, { description: e.target.value })
                                }
                                placeholder="وصف الموديل..."
                                className="w-full min-w-[160px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] font-bold text-slate-900 dark:text-[#e3e3e3]"
                              />
                            ) : (
                              <div>
                                <div className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                                  {row.description || '—'}
                                </div>
                                {row.invoice_numbers.length > 0 && (
                                  <div
                                    className="text-[10px] font-mono text-slate-400"
                                    dir="ltr"
                                  >
                                    فواتير:{' '}
                                    {row.invoice_numbers.map((n) => `#${formatInt(n)}`).join(', ')}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center font-mono" dir="ltr">
                            {row.isManual ? (
                              <span className="text-slate-400">يدوي</span>
                            ) : (
                              <div>
                                <span className="font-black text-slate-800 dark:text-[#e3e3e3]">
                                  {formatInt(row.net_purchased_pieces)}
                                </span>
                                <span className="text-[10px] text-slate-400 block">
                                  شراء {formatInt(row.purchased_pieces)}
                                  {row.returned_pieces > 0
                                    ? ` / مرتجع ${formatInt(row.returned_pieces)}`
                                    : ''}
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              value={row.unit_price}
                              onChange={(e) =>
                                updateClearRow(row.uid, {
                                  unit_price: toLatinDigits(e.target.value)
                                })
                              }
                              className="w-24 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] font-mono font-bold text-slate-900 dark:text-[#e3e3e3] text-center"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              value={row.original_discount_pct}
                              onChange={(e) =>
                                updateClearRow(row.uid, {
                                  original_discount_pct: toLatinDigits(e.target.value)
                                })
                              }
                              className="w-20 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono font-bold text-slate-700 dark:text-[#c4c7c5] text-center"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="text"
                              inputMode="numeric"
                              dir="ltr"
                              value={row.quantity_pieces}
                              onChange={(e) =>
                                updateClearRow(row.uid, {
                                  quantity_pieces: toLatinDigits(e.target.value).replace(
                                    /[^\d]/g,
                                    ''
                                  )
                                })
                              }
                              placeholder="0"
                              className="w-24 px-2.5 py-1.5 rounded-lg border-2 border-orange-300 dark:border-orange-700/80 bg-white dark:bg-[#28292c] font-mono font-black text-orange-800 dark:text-orange-200 text-center focus:border-orange-500 outline-none"
                            />
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              value={row.applied_discount_pct}
                              onChange={(e) =>
                                updateClearRow(row.uid, {
                                  applied_discount_pct: toLatinDigits(e.target.value)
                                })
                              }
                              placeholder="15"
                              className="w-20 px-2 py-1.5 rounded-lg border-2 border-emerald-300 dark:border-emerald-700/80 bg-white dark:bg-[#28292c] font-mono font-black text-emerald-800 dark:text-emerald-200 text-center focus:border-emerald-500 outline-none"
                            />
                          </td>
                          <td
                            className="px-3 py-2.5 text-center font-mono font-black text-sm text-orange-700 dark:text-orange-300"
                            dir="ltr"
                          >
                            {formatMoney(lineCredit)}
                          </td>
                          <td className="px-3 py-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => removeClearRow(row.uid)}
                              className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer transition"
                              title="حذف السطر"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Totals & Submission Footer */}
            <div className="p-5 bg-slate-50/80 dark:bg-[#28292c]/60 border-t border-slate-200 dark:border-[#3c4043] space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-3 text-center">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    إجمالي قطع الجرد
                  </span>
                  <span
                    className="text-lg font-black font-mono text-slate-900 dark:text-[#e3e3e3]"
                    dir="ltr"
                  >
                    {formatInt(clearanceTotals.totalPieces)} قطعة
                  </span>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-3 text-center">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    قيمة البضاعة قبل الكسر
                  </span>
                  <span
                    className="text-lg font-black font-mono text-slate-900 dark:text-[#e3e3e3]"
                    dir="ltr"
                  >
                    {formatMoney(clearanceTotals.totalBase)}
                  </span>
                </div>
                <div className="rounded-xl bg-orange-50 dark:bg-orange-950/40 border-2 border-orange-300 dark:border-orange-700/70 p-3 text-center">
                  <span className="block text-[10px] font-black text-orange-800 dark:text-orange-300">
                    صافي إشعار كسر الموسم (يُطرح من الرصيد)
                  </span>
                  <span
                    className="text-xl font-black font-mono text-orange-800 dark:text-orange-200"
                    dir="ltr"
                  >
                    {formatMoney(clearanceTotals.totalDiscount)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                    تاريخ الإشعار
                  </label>
                  <input
                    type="date"
                    dir="ltr"
                    value={clearDate}
                    onChange={(e) => setClearDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none"
                  />
                </div>
                <div className="sm:col-span-6">
                  <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                    ملاحظات جرد كسر الموسم
                  </label>
                  <input
                    type="text"
                    value={clearNotes}
                    onChange={(e) => setClearNotes(e.target.value)}
                    placeholder="مثال: جرد مخزن العميل بتاريخ اليوم واعتماد كسر نهاية الموسم..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none"
                  />
                </div>
                <div className="sm:col-span-3">
                  <button
                    type="submit"
                    disabled={
                      clearSaving || isClosedSeason || clearanceTotals.totalDiscount <= 0
                    }
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50"
                  >
                    {clearSaving ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Check className="w-4 h-4" />
                    )}
                    <span>{clearSaving ? 'جاري الحفظ...' : 'إصدار إشعار كسر موسم'}</span>
                  </button>
                </div>
              </div>

              {lastClearAdjustment && (
                <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs font-black text-emerald-800 dark:text-emerald-200">
                    تم إصدار إشعار كسر موسم #{formatInt(lastClearAdjustment.adjustment_number)}{' '}
                    للعميل {lastClearAdjustment.customer_name} بمبلغ{' '}
                    <span dir="ltr" className="font-mono">
                      {formatMoney(lastClearAdjustment.amount)}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      printCustomerAdjustment({
                        adjustment: lastClearAdjustment,
                        siteName: printSiteName,
                        siteLogo: printSiteLogo
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 text-[11px] font-black cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>طباعة إشعار الكسر (A4)</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </form>
      )}

      {/* =================================================================== */}
      {/* TAB 3: EID BONUSES & SEASONAL INCENTIVES (+ HISTORY SIDE PANEL)     */}
      {/* =================================================================== */}
      {activeTab === 'eid' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Form Column */}
          <form
            onSubmit={handleSubmitEidBonus}
            className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-5 space-y-4 shadow-xs self-start"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-pink-600 text-white flex items-center justify-center shrink-0">
                <Gift className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  تسجيل عيدية / حافز موسمي أو تسوية خصم
                </h2>
                <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  يُخصم المبلغ مباشرةً من رصيد العميل مع مقارنة فورية بتاريخ عيدياته في المواسم السابقة
                </p>
              </div>
            </div>

            {eidError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{eidError}</span>
              </div>
            )}

            {/* Type Toggle */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setEidType('eid_bonus')}
                className={`p-3 rounded-xl border text-right transition cursor-pointer ${
                  eidType === 'eid_bonus'
                    ? 'border-pink-500 bg-pink-50/70 dark:bg-pink-950/40'
                    : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]'
                }`}
              >
                <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                  عيدية / حافز موسمي
                </div>
                <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  تظهر في مقارنة العيديات عبر المواسم
                </div>
              </button>
              <button
                type="button"
                onClick={() => setEidType('other_credit')}
                className={`p-3 rounded-xl border text-right transition cursor-pointer ${
                  eidType === 'other_credit'
                    ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                    : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]'
                }`}
              >
                <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                  تسوية خصم أخرى
                </div>
                <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  أي خصم إضافي أو تسوية مالية دائنة
                </div>
              </button>
            </div>

            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                العميل <span className="text-rose-500">*</span>
              </label>
              <select
                value={eidCustomerId}
                onChange={(e) => setEidCustomerId(e.target.value)}
                required
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-pink-500 cursor-pointer dark:[&>option]:bg-[#1e1f20]"
              >
                <option value="">— اختر العميل لعرض سجل عيدياته السابقة —</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} — الرصيد الحالي: {formatMoney(c.current_balance)}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  المبلغ <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  required
                  value={eidAmount}
                  onChange={(e) => setEidAmount(toLatinDigits(e.target.value))}
                  placeholder="0.00"
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-mono font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-pink-500 text-left"
                />
              </div>
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  التاريخ
                </label>
                <input
                  type="date"
                  dir="ltr"
                  value={eidDate}
                  onChange={(e) => setEidDate(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-pink-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                الملاحظات / المناسبة
              </label>
              <textarea
                rows={3}
                value={eidNotes}
                onChange={(e) => setEidNotes(e.target.value)}
                placeholder="مثال: عيدية عيد الفطر المبارك / حافز مبيعات الموسم..."
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-pink-500 resize-none"
              />
            </div>

            <button
              type="submit"
              disabled={eidSaving || isClosedSeason}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-pink-600 hover:bg-pink-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50"
            >
              {eidSaving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4" />
              )}
              <span>
                {eidSaving
                  ? 'جاري التسجيل...'
                  : eidType === 'eid_bonus'
                  ? 'تسجيل العيدية / الحافز الموسمي'
                  : 'تسجيل تسوية الخصم'}
              </span>
            </button>

            {lastEidAdjustment && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-black text-emerald-800 dark:text-emerald-200">
                  تم تسجيل #{formatInt(lastEidAdjustment.adjustment_number)} بمبلغ{' '}
                  <span dir="ltr" className="font-mono">
                    {formatMoney(lastEidAdjustment.amount)}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    printCustomerAdjustment({
                      adjustment: lastEidAdjustment,
                      siteName: printSiteName,
                      siteLogo: printSiteLogo
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-200 text-[11px] font-black cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>طباعة الإشعار (A4)</span>
                </button>
              </div>
            )}
          </form>

          {/* Side Panel: Cross-Season Eid & Adjustments History */}
          <div className="lg:col-span-5 rounded-2xl border border-pink-200 dark:border-pink-800/60 bg-white dark:bg-[#1e1f20] overflow-hidden shadow-xs self-start">
            <div className="px-5 py-3.5 bg-pink-50/70 dark:bg-pink-950/35 border-b border-pink-200 dark:border-pink-800/60 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-pink-600 dark:text-pink-400" />
                <h3 className="text-xs font-black text-pink-900 dark:text-pink-200">
                  تاريخ عيديات وتسويات العميل عبر جميع المواسم
                </h3>
              </div>
              {historyLoading && <Loader2 className="w-4 h-4 animate-spin text-pink-600" />}
            </div>

            <div className="p-4 space-y-4">
              {!eidCustomerId ? (
                <div className="py-10 text-center space-y-2">
                  <History className="w-9 h-9 mx-auto text-slate-300 dark:text-[#5f6368]" />
                  <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                    اختر عميلاً لعرض مقارنة فورية بعيدياته في المواسم السابقة والحالية
                  </p>
                </div>
              ) : historyError ? (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 text-xs font-bold">
                  {historyError}
                </div>
              ) : historyData ? (
                <>
                  {/* Customer Totals Across All Seasons */}
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-xl bg-pink-50/70 dark:bg-pink-950/30 border border-pink-200/80 dark:border-pink-800/50 p-3">
                      <span className="block text-[10px] font-black text-pink-700 dark:text-pink-300">
                        إجمالي العيديات (كل المواسم)
                      </span>
                      <span
                        className="text-lg font-black font-mono text-pink-900 dark:text-pink-200"
                        dir="ltr"
                      >
                        {formatMoney(historyData.totals.total_eid_bonus)}
                      </span>
                    </div>
                    <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3">
                      <span className="block text-[10px] font-black text-slate-600 dark:text-[#c4c7c5]">
                        إجمالي كل التسويات ({formatInt(historyData.totals.count)})
                      </span>
                      <span
                        className="text-lg font-black font-mono text-slate-900 dark:text-[#e3e3e3]"
                        dir="ltr"
                      >
                        {formatMoney(historyData.totals.total_all)}
                      </span>
                    </div>
                  </div>

                  {/* Eid Bonuses By Season (Primary Comparison) */}
                  <div className="space-y-2">
                    <h4 className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                      مقارنة العيديات والحوافز حسب الموسم:
                    </h4>
                    {historyData.eid_bonuses_by_season.length === 0 ? (
                      <div className="p-4 rounded-xl bg-slate-50 dark:bg-[#28292c] text-center text-xs font-bold text-slate-400">
                        لم تُسجل أي عيديات سابقة للعميل {selectedEidCustomer?.name || ''}
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-60 overflow-y-auto">
                        {historyData.eid_bonuses_by_season.map((s) => (
                          <div
                            key={s.season_id}
                            className="rounded-xl border border-pink-200/80 dark:border-pink-800/50 bg-pink-50/35 dark:bg-pink-950/20 p-3 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                                {s.season_name}
                                {s.is_current && (
                                  <span className="mr-1.5 px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 text-[9px]">
                                    الحالي
                                  </span>
                                )}
                              </span>
                              <span
                                className="font-mono font-black text-sm text-pink-700 dark:text-pink-300"
                                dir="ltr"
                              >
                                {formatMoney(s.total_amount)}
                              </span>
                            </div>
                            <div className="space-y-1">
                              {s.items.map((item) => (
                                <div
                                  key={item.id}
                                  className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]"
                                >
                                  <span className="truncate">
                                    <span dir="ltr" className="font-mono">
                                      #{formatInt(item.adjustment_number)}
                                    </span>{' '}
                                    • <span dir="ltr">{toLatinDigits(item.adjustment_date)}</span>
                                    {item.notes ? ` — ${item.notes}` : ''}
                                  </span>
                                  <span className="font-mono shrink-0" dir="ltr">
                                    {formatMoney(item.amount)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* All Adjustments By Season */}
                  {historyData.seasons.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]/70">
                      <h4 className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                        ملخص جميع التسويات بالموسم:
                      </h4>
                      <div className="space-y-1.5 max-h-48 overflow-y-auto">
                        {historyData.seasons.map((s) => (
                          <div
                            key={s.season_id}
                            className="rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c]/70 px-3 py-2 text-[11px]"
                          >
                            <div className="flex items-center justify-between font-black text-slate-800 dark:text-[#e3e3e3]">
                              <span>{s.season_name}</span>
                              <span className="font-mono" dir="ltr">
                                {formatMoney(s.total_amount)}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 flex-wrap text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                              {s.total_retroactive_discount > 0 && (
                                <span>
                                  أثر رجعي: <span dir="ltr" className="font-mono">{formatMoney(s.total_retroactive_discount)}</span>
                                </span>
                              )}
                              {s.total_clearance_break > 0 && (
                                <span>
                                  كسر موسم: <span dir="ltr" className="font-mono">{formatMoney(s.total_clearance_break)}</span>
                                </span>
                              )}
                              {s.total_eid_bonus > 0 && (
                                <span>
                                  عيدية: <span dir="ltr" className="font-mono">{formatMoney(s.total_eid_bonus)}</span>
                                </span>
                              )}
                              {s.total_other_credit > 0 && (
                                <span>
                                  أخرى: <span dir="ltr" className="font-mono">{formatMoney(s.total_other_credit)}</span>
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 4: ADJUSTMENTS LOG TABLE                                        */}
      {/* =================================================================== */}
      {activeTab === 'log' && (
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 shadow-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-4 relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(toLatinDigits(e.target.value))}
                  placeholder="بحث برقم الإشعار، العميل، الموديل، أو الملاحظات..."
                  className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                />
              </div>

              <div className="lg:col-span-3">
                <select
                  value={filterType}
                  onChange={(e) => setFilterType(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20]"
                >
                  <option value="">كل أنواع التسويات</option>
                  <option value="retroactive_discount">إشعار خصم بأثر رجعي</option>
                  <option value="clearance_break">كسر موسم / جرد بضاعة</option>
                  <option value="eid_bonus">عيدية / حافز موسمي</option>
                  <option value="other_credit">تسوية خصم أخرى</option>
                </select>
              </div>

              <div className="lg:col-span-3">
                <select
                  value={filterCustomerId}
                  onChange={(e) => setFilterCustomerId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20]"
                >
                  <option value="">كل العملاء</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-2">
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20]"
                >
                  <option value="">كل الحالات</option>
                  <option value="active">فعّال</option>
                  <option value="cancelled">ملغي</option>
                </select>
              </div>
            </div>
          </div>

          {/* Log Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] overflow-hidden shadow-xs">
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-slate-500" />
                <h2 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  سجل الإشعارات والتسويات ({formatInt(filteredAdjustments.length)})
                </h2>
              </div>
              {loadingLog && <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />}
            </div>

            {filteredAdjustments.length === 0 ? (
              <div className="p-12 text-center text-xs font-bold text-slate-400">
                لا توجد إشعارات خصم أو تسويات مطابقة للفلاتر الحالية في هذا الموسم
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-right min-w-[900px]">
                  <thead className="bg-slate-50/70 dark:bg-[#28292c]/80 text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                    <tr>
                      <th className="px-3 py-3 text-center">رقم الإشعار</th>
                      <th className="px-3 py-3 text-center">التاريخ</th>
                      <th className="px-3 py-3">العميل</th>
                      <th className="px-3 py-3 text-center">النوع</th>
                      <th className="px-3 py-3">التفاصيل والربط</th>
                      <th className="px-3 py-3 text-center">المبلغ (دائن −)</th>
                      <th className="px-3 py-3 text-center">الحالة</th>
                      <th className="px-3 py-3 text-center w-44">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {filteredAdjustments.map((adj) => {
                      const typeMeta =
                        ADJUSTMENT_TYPE_META[adj.adjustment_type] ||
                        ADJUSTMENT_TYPE_META.other_credit;
                      const isCancelled = adj.status === 'cancelled';

                      return (
                        <tr
                          key={adj.id}
                          className={`transition ${
                            isCancelled
                              ? 'opacity-65 bg-rose-50/20 dark:bg-rose-950/15'
                              : 'hover:bg-slate-50/70 dark:hover:bg-[#28292c]/70'
                          }`}
                        >
                          <td
                            className="px-3 py-3 text-center font-mono font-black text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap"
                            dir="ltr"
                          >
                            #{formatInt(adj.adjustment_number)}
                          </td>
                          <td
                            className="px-3 py-3 text-center font-mono font-bold text-slate-600 dark:text-[#c4c7c5] whitespace-nowrap"
                            dir="ltr"
                          >
                            {toLatinDigits(adj.adjustment_date)}
                          </td>
                          <td className="px-3 py-3 font-black text-slate-900 dark:text-[#e3e3e3]">
                            {adj.customer_name}
                          </td>
                          <td className="px-3 py-3 text-center whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full border text-[11px] font-black ${typeMeta.badgeCls}`}
                            >
                              {typeMeta.shortLabel}
                            </span>
                          </td>
                          <td className="px-3 py-3 text-slate-700 dark:text-[#e3e3e3]">
                            <div className="space-y-0.5">
                              {adj.old_discount_percentage !== null &&
                                adj.old_discount_percentage !== undefined &&
                                adj.new_discount_percentage !== null &&
                                adj.new_discount_percentage !== undefined && (
                                  <div className="text-[11px] font-mono font-black text-fuchsia-700 dark:text-fuchsia-300" dir="ltr">
                                    {formatPercent(adj.old_discount_percentage)} →{' '}
                                    {formatPercent(adj.new_discount_percentage)}
                                  </div>
                                )}
                              {adj.related_invoice_numbers.length > 0 && (
                                <div className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                                  فواتير:{' '}
                                  <span dir="ltr" className="font-mono">
                                    {adj.related_invoice_numbers
                                      .slice(0, 5)
                                      .map((n) => `#${formatInt(n)}`)
                                      .join(', ')}
                                    {adj.related_invoice_numbers.length > 5
                                      ? ` (+${formatInt(adj.related_invoice_numbers.length - 5)})`
                                      : ''}
                                  </span>
                                </div>
                              )}
                              {adj.items_breakdown.length > 0 && (
                                <div className="text-[10px] font-bold text-orange-700 dark:text-orange-300">
                                  جرد {formatInt(adj.items_breakdown.length)} موديل
                                </div>
                              )}
                              {adj.notes && (
                                <div className="text-[11px] text-slate-500 dark:text-[#9aa0a6] truncate max-w-[260px]">
                                  {toLatinDigits(adj.notes)}
                                </div>
                              )}
                            </div>
                          </td>
                          <td
                            className={`px-3 py-3 text-center font-mono font-black text-sm whitespace-nowrap ${
                              isCancelled
                                ? 'line-through text-slate-400'
                                : 'text-emerald-700 dark:text-emerald-300'
                            }`}
                            dir="ltr"
                          >
                            {formatMoney(adj.amount)}
                          </td>
                          <td className="px-3 py-3 text-center whitespace-nowrap">
                            {isCancelled ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[10px] font-black">
                                ملغي
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black">
                                فعّال
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <div className="flex items-center justify-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => setDetailModalAdj(adj)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[11px] font-black cursor-pointer transition"
                                title="عرض التفاصيل"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>تفاصيل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  printCustomerAdjustment({
                                    adjustment: adj,
                                    siteName: printSiteName,
                                    siteLogo: printSiteLogo
                                  })
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-600 hover:text-white text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black cursor-pointer transition"
                                title="طباعة الإشعار A4"
                              >
                                <Printer className="w-3.5 h-3.5" />
                              </button>
                              {canCancel && !isCancelled && !isClosedSeason && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCancelTarget(adj);
                                    setCancelReason('');
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 hover:text-white text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black cursor-pointer transition"
                                  title="إلغاء الإشعار"
                                >
                                  <XCircle className="w-3.5 h-3.5" />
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
            )}
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* DETAIL MODAL                                                        */}
      {/* =================================================================== */}
      {detailModalAdj && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 overflow-y-auto"
          onClick={() => setDetailModalAdj(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[92vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-lg flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                  تفاصيل إشعار التسوية{' '}
                  <span dir="ltr" className="font-mono">
                    #{formatInt(detailModalAdj.adjustment_number)}
                  </span>
                </h3>
                <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  {detailModalAdj.customer_name} • {detailModalAdj.adjustment_type_label} •{' '}
                  <span dir="ltr">{toLatinDigits(detailModalAdj.adjustment_date)}</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    printCustomerAdjustment({
                      adjustment: detailModalAdj,
                      siteName: printSiteName,
                      siteLogo: printSiteLogo
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer transition"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة (A4)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailModalAdj(null)}
                  className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {detailModalAdj.status === 'cancelled' && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black">
                  هذا الإشعار ملغي{' '}
                  {detailModalAdj.cancel_reason
                    ? `— السبب: ${detailModalAdj.cancel_reason}`
                    : ''}
                  {detailModalAdj.cancelled_by_name
                    ? ` (بواسطة ${detailModalAdj.cancelled_by_name})`
                    : ''}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/60">
                  <span className="block text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                    صافي قيمة الإشعار
                  </span>
                  <span
                    className="text-lg font-black font-mono text-emerald-900 dark:text-emerald-200"
                    dir="ltr"
                  >
                    {formatMoney(detailModalAdj.amount)}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    المبلغ الأساسي
                  </span>
                  <span
                    className="text-sm font-black font-mono text-slate-900 dark:text-[#e3e3e3]"
                    dir="ltr"
                  >
                    {formatMoney(detailModalAdj.base_amount)}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    الموسم المالي
                  </span>
                  <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                    {detailModalAdj.season_name || '—'}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                  <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    بواسطة / التاريخ
                  </span>
                  <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                    {detailModalAdj.created_by_name || 'النظام'}
                  </span>
                </div>
              </div>

              {detailModalAdj.related_invoices.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                    الفواتير المشمولة (بقيت سليمة بدون تعديل):
                  </h4>
                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#3c4043]">
                    <table className="w-full text-xs text-right">
                      <thead className="bg-slate-50 dark:bg-[#28292c] font-black text-slate-600 dark:text-[#c4c7c5]">
                        <tr>
                          <th className="px-3 py-2 text-center">رقم الفاتورة</th>
                          <th className="px-3 py-2 text-center">التاريخ</th>
                          <th className="px-3 py-2 text-center">قبل الخصم</th>
                          <th className="px-3 py-2 text-center">الخصم الأصلي %</th>
                          <th className="px-3 py-2 text-center">الصافي الأصلي</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                        {detailModalAdj.related_invoices.map((inv) => (
                          <tr key={inv.id}>
                            <td className="px-3 py-2 text-center font-mono font-black" dir="ltr">
                              #{formatInt(inv.invoice_number)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono" dir="ltr">
                              {toLatinDigits(inv.invoice_date)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono" dir="ltr">
                              {formatMoney(inv.subtotal)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono" dir="ltr">
                              {formatPercent(inv.discount_percentage)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono font-black" dir="ltr">
                              {formatMoney(inv.total_amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {detailModalAdj.items_breakdown.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                    تفاصيل الموديلات وجرد مخزن العميل:
                  </h4>
                  <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#3c4043]">
                    <table className="w-full text-xs text-right">
                      <thead className="bg-slate-50 dark:bg-[#28292c] font-black text-slate-600 dark:text-[#c4c7c5]">
                        <tr>
                          <th className="px-3 py-2">كود الموديل</th>
                          <th className="px-3 py-2">الوصف</th>
                          <th className="px-3 py-2 text-center">الكمية</th>
                          <th className="px-3 py-2 text-center">سعر القطعة</th>
                          <th className="px-3 py-2 text-center">الخصم الأصلي</th>
                          <th className="px-3 py-2 text-center">نسبة التسوية</th>
                          <th className="px-3 py-2 text-center">قيمة الخصم</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                        {detailModalAdj.items_breakdown.map((it, idx) => (
                          <tr key={`${it.model_code}-${idx}`}>
                            <td className="px-3 py-2 font-mono font-black" dir="ltr">
                              {toLatinDigits(it.model_code || '—')}
                            </td>
                            <td className="px-3 py-2 font-bold">{it.description || '—'}</td>
                            <td className="px-3 py-2 text-center font-mono font-black" dir="ltr">
                              {formatInt(it.quantity_pieces)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono" dir="ltr">
                              {formatMoney(it.unit_price)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono" dir="ltr">
                              {formatPercent(it.original_discount_pct)}
                            </td>
                            <td className="px-3 py-2 text-center font-mono font-black" dir="ltr">
                              {formatPercent(it.applied_discount_pct)}
                            </td>
                            <td
                              className="px-3 py-2 text-center font-mono font-black text-emerald-700 dark:text-emerald-300"
                              dir="ltr"
                            >
                              {formatMoney(it.line_discount_amount)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {detailModalAdj.notes && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
                  <span className="text-slate-500 dark:text-[#9aa0a6]">ملاحظات: </span>
                  {toLatinDigits(detailModalAdj.notes)}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* CANCEL CONFIRMATION MODAL                                           */}
      {/* =================================================================== */}
      {cancelTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !cancelling && setCancelTarget(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-5 space-y-4 shadow-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <XCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  تأكيد إلغاء إشعار التسوية #{formatInt(cancelTarget.adjustment_number)}
                </h3>
                <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  العميل: {cancelTarget.customer_name} • المبلغ:{' '}
                  <span dir="ltr" className="font-mono">
                    {formatMoney(cancelTarget.amount)}
                  </span>
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                سبب الإلغاء
              </label>
              <textarea
                rows={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="اكتب سبب إلغاء الإشعار..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-rose-500 resize-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-black cursor-pointer"
              >
                تراجع
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={handleConfirmCancel}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
              >
                {cancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>تأكيد الإلغاء</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
