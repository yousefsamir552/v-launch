import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { makeIdempotentRequestId } from '../context/appContextTypes';
import { toLatinDigits } from '../utils/latinDigits';
import {
  Package,
  Plus,
  FileSpreadsheet,
  ArrowUpDown,
  History,
  X,
  AlertTriangle,
  Phone,
  Coins,
  BellRing,
  ShoppingCart,
  MessageCircle,
  Copy,
  Check,
  SlidersHorizontal,
  Boxes,
  Sparkles,
  Layers,
  Printer,
  Search,
  Filter,
  Palette,
  RotateCcw,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Pencil,
  ClipboardList,
  Scissors,
  Shirt,
  Ruler,
  Tag,
  Scale,
  RefreshCw,
  ScrollText
} from 'lucide-react';
import {
  DesignModel,
  Fabric,
  FabricColor,
  FabricIntendedPart,
  FABRIC_INTENDED_PART_LABELS,
  FabricTransaction,
  ModelRequirement,
  Supplier
} from '../types';
import { INTENDED_PART_BADGE_SHORT } from '../utils/fabricMismatch';
import { api } from '../api/client';
import { FabricCycleCountModal } from './FabricCycleCountModal';
import {
  buildPrintDocumentHtml,
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  UnifiedPrintDocumentOptions
} from '../utils/printShared';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { ViewModeToggle, usePersistedViewMode } from './ViewModeToggle';
import { ExportPrintMenu, ExportPrintMenuItem } from './ExportPrintMenu';
import { ZoomableImage } from './ZoomableImage';

type FabricViewSubTab = 'inventory' | 'ledger' | 'alerts' | 'audit';
type InventorySortKey = 'code_asc' | 'code_desc' | 'avail_desc' | 'avail_asc' | 'qty_desc' | 'qty_asc';
type AuditSortKey = 'code_asc' | 'code_desc' | 'consumed_desc' | 'consumed_asc' | 'received_desc' | 'remaining_desc' | 'remaining_asc';
type HistorySortKey = 'newest' | 'oldest' | 'amount_desc' | 'amount_asc' | 'code_asc';
type MovementFilterKey = 'all' | 'add' | 'deduct' | 'return' | 'defect';
type PeriodFilterKey = 'all' | 'today' | '7d' | '30d' | 'this_month' | 'custom';

const INVENTORY_SORT_OPTIONS: { value: InventorySortKey; label: string }[] = [
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'avail_desc', label: 'المتاح (الأكثر أولاً)' },
  { value: 'avail_asc', label: 'المتاح (الأقل أولاً)' },
  { value: 'qty_desc', label: 'الرصيد الفعلي (الأكثر)' },
  { value: 'qty_asc', label: 'الرصيد الفعلي (الأقل)' }
];

const AUDIT_SORT_OPTIONS: { value: AuditSortKey; label: string }[] = [
  { value: 'consumed_desc', label: 'المستهلك (الأكثر أولاً)' },
  { value: 'consumed_asc', label: 'المستهلك (الأقل أولاً)' },
  { value: 'received_desc', label: 'الوارد (الأكثر أولاً)' },
  { value: 'remaining_desc', label: 'المتبقي (الأكثر أولاً)' },
  { value: 'remaining_asc', label: 'المتبقي (الأقل أولاً)' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' }
];

const HISTORY_SORT_OPTIONS: { value: HistorySortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'amount_desc', label: 'الكمية (الأكثر أولاً)' },
  { value: 'amount_asc', label: 'الكمية (الأقل أولاً)' },
  { value: 'code_asc', label: 'كود اللون (تصاعدي)' }
];

const isReturnTransaction = (t: FabricTransaction): boolean => {
  if (t.operation !== 'add') return false;
  const n = t.notes || '';
  return n.includes('إرجاع فائض') || n.includes('استرداد') || n.includes('إرجاع فرق');
};

const transactionMatchesMovement = (t: FabricTransaction, movement: MovementFilterKey): boolean => {
  if (movement === 'all') return true;
  if (movement === 'return') return isReturnTransaction(t);
  if (movement === 'add') return t.operation === 'add' && !isReturnTransaction(t);
  if (movement === 'deduct') return t.operation === 'deduct';
  if (movement === 'defect') return t.operation === 'defect';
  return true;
};

const transactionMatchesPeriod = (
  t: FabricTransaction,
  period: PeriodFilterKey,
  dateFrom?: string,
  dateTo?: string
): boolean => {
  if (period === 'all') return true;
  const ts = toTimestamp(t.timestamp);
  if (!ts) return false;
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (period === 'today') return ts >= startOfToday;
  if (period === '7d') return ts >= startOfToday - 6 * 24 * 60 * 60 * 1000;
  if (period === '30d') return ts >= startOfToday - 29 * 24 * 60 * 60 * 1000;
  if (period === 'this_month') {
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    return ts >= startOfMonth;
  }
  if (period === 'custom') {
    if (dateFrom) {
      const fromTs = new Date(`${dateFrom}T00:00:00`).getTime();
      if (!Number.isNaN(fromTs) && ts < fromTs) return false;
    }
    if (dateTo) {
      const toTs = new Date(`${dateTo}T23:59:59`).getTime();
      if (!Number.isNaN(toTs) && ts > toTs) return false;
    }
    return true;
  }
  return true;
};

type FabricUsageBreakdownItem = {
  label: string;
  quantity: number;
  percent: number;
};

/** صف جرد واحد لكل لون: الوارد الكلي مقابل المستهلك والمتبقي + توزيع الاستهلاك. */
type FabricAuditRow = {
  fabricId: string;
  fabricName: string;
  unit: string;
  colorId: string;
  colorCode: string;
  colorName: string;
  hexCode: string;
  supplierId: string;
  supplierName: string;
  totalReceived: number;
  totalConsumed: number;
  totalReturned: number;
  /** إجمالي عيوب القماش المسجلة (لا تُضاف للرصيد ولا تُحسب استهلاكاً). */
  totalDefect: number;
  remaining: number;
  reserved: number;
  available: number;
  sizeBreakdown: FabricUsageBreakdownItem[];
  typeBreakdown: FabricUsageBreakdownItem[];
  modelUsage: { code: string; modelType: string; quantity: number }[];
  modelCodes: string[];
  unlinkedConsumed: number;
  matchedTransactions: FabricTransaction[];
};

/** بطاقة إحصائية صغيرة تُستخدم داخل تبويب جرد القماش. */
const AuditStatCard: React.FC<{
  label: string;
  value: number;
  unit: string;
  tone: 'emerald' | 'rose' | 'sky' | 'amber' | 'slate';
}> = ({ label, value, unit, tone }) => {
  const tones: Record<string, string> = {
    emerald: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200',
    rose: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-900 dark:text-rose-200',
    sky: 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/60 text-sky-900 dark:text-sky-200',
    amber: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200',
    slate: 'bg-slate-50 dark:bg-[#28292c]/80 border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3]'
  };
  return (
    <div className={`rounded-2xl border px-3 py-2 ${tones[tone] || tones.slate}`}>
      <span className="block text-[10px] font-bold opacity-70">{label}</span>
      <strong className="text-base font-black font-mono">{value}</strong>
      <span className="text-[10px] font-bold opacity-70 ms-1">{unit}</span>
    </div>
  );
};

/** شريط توزيع استهلاك (فئات المقاسات / أنواع الموديلات). */
const AuditBreakdownChips: React.FC<{
  label: string;
  icon: React.ReactNode;
  items: FabricUsageBreakdownItem[];
  unit: string;
  tone: 'blue' | 'violet';
}> = ({ label, icon, items, unit, tone }) => {
  if (items.length === 0) return null;
  const toneClass =
    tone === 'blue'
      ? 'bg-blue-50 dark:bg-blue-950/40 border-blue-200 dark:border-blue-800/60 text-blue-900 dark:text-blue-200'
      : 'bg-violet-50 dark:bg-violet-950/40 border-violet-200 dark:border-violet-800/60 text-violet-900 dark:text-violet-200';
  return (
    <div className="space-y-1.5">
      <span className="text-[11px] font-black text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1.5">
        {icon}
        {label}
      </span>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <span
            key={`${label}-${item.label}`}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold ${toneClass}`}
          >
            <span>{item.label}</span>
            <strong className="font-mono">
              {item.quantity} {unit}
            </strong>
            <span className="opacity-70">({item.percent}%)</span>
          </span>
        ))}
      </div>
    </div>
  );
};

export const WarehouseView: React.FC = () => {
  const {
    fabrics,
    fabricColors,
    fabricTransactions,
    suppliers,
    models,
    requirements,
    sizeDefs,
    addFabricOrColor,
    recordTransaction,
    exportWarehouseInventoryCsv,
    exportFabricTransactionsCsv,
    updateColorPrice,
    updateFabricColorDetails,
    updateFabricDetails,
    hasPermission,
    canViewFabricPrices,
    canEditFabricPrices,
    canPerformFabricCycleCount,
    canSendWhatsApp,
    formatSupplierWhatsappMessage,
    openWhatsAppOrder,
    addFlashMessage,
    globalSettings,
    updateGlobalSettings
  } = useApp();

  const [showPrintInventoryModal, setShowPrintInventoryModal] = useState(false);
  const [showCycleCountModal, setShowCycleCountModal] = useState(false);
  const [cycleCountTargetColorId, setCycleCountTargetColorId] = useState<string | null>(null);

  const openCycleCountModal = (colorId: string | null = null) => {
    setCycleCountTargetColorId(colorId);
    setShowCycleCountModal(true);
  };

  const canEdit = hasPermission('fabric_warehouse', true);
  const canCycleCount = canPerformFabricCycleCount();

  // Persisted view mode: cards vs compact executive table (no pagination on fabrics)
  const [viewMode, setViewMode] = usePersistedViewMode('fabric_warehouse', 'cards');

  // Sub-view inside Fabric Warehouse: 'inventory' (مخزون الأقمشة), 'ledger' (سجل الحركات), 'alerts', 'audit'
  const [fabricSubView, setFabricSubView] = useState<FabricViewSubTab>('inventory');
  const [ledgerPage, setLedgerPage] = useState<number>(1);
  const [ledgerShowAll, setLedgerShowAll] = useState<boolean>(false);
  const LEDGER_PER_PAGE = 50;

  // Selected Fabric ID ('all' means display colors across all fabrics, or specific fabric id)
  const [selectedFabricId, setSelectedFabricId] = useState<string>(() =>
    fabrics.length > 0 ? fabrics[0].id : ''
  );

  // Advanced Search Filters (Task 1.1)
  const [colorSearchFilter, setColorSearchFilter] = useState<string>('');
  const [maxAvailableQtyFilter, setMaxAvailableQtyFilter] = useState<string>('');
  const [supplierFilter, setSupplierFilter] = useState<string>('');
  const [searchAllFabrics, setSearchAllFabrics] = useState<boolean>(false);
  const [inventorySortBy, setInventorySortBy] = useState<InventorySortKey>('code_asc');

  // Audit (توزيع استهلاك القماش والحركات) Search & Filter states
  const [auditSearch, setAuditSearch] = useState<string>('');
  const [auditMovementFilter, setAuditMovementFilter] = useState<MovementFilterKey>('all');
  const [auditPeriodFilter, setAuditPeriodFilter] = useState<PeriodFilterKey>('all');
  const [auditDateFrom, setAuditDateFrom] = useState<string>('');
  const [auditDateTo, setAuditDateTo] = useState<string>('');
  const [auditSupplierFilter, setAuditSupplierFilter] = useState<string>('');
  const [auditModelFilter, setAuditModelFilter] = useState<string>('');
  const [auditSortBy, setAuditSortBy] = useState<AuditSortKey>('consumed_desc');
  const [expandedAuditMovements, setExpandedAuditMovements] = useState<Record<string, boolean>>({});

  // History modal filters
  const [historySearch, setHistorySearch] = useState<string>('');
  const [historyMovementFilter, setHistoryMovementFilter] = useState<MovementFilterKey>('all');
  const [historyPeriodFilter, setHistoryPeriodFilter] = useState<PeriodFilterKey>('all');
  const [historySupplierFilter, setHistorySupplierFilter] = useState<string>('');
  const [historyModelFilter, setHistoryModelFilter] = useState<string>('');
  const [historySortBy, setHistorySortBy] = useState<HistorySortKey>('newest');

  const hasActiveAdvancedFilters =
    colorSearchFilter.trim() !== '' ||
    maxAvailableQtyFilter.trim() !== '' ||
    supplierFilter.trim() !== '';

  // Fallback if selected fabric was removed or not set
  const currentFabricId =
    selectedFabricId === 'all'
      ? 'all'
      : selectedFabricId || (fabrics.length > 0 ? fabrics[0].id : '');
  const selectedFabric =
    currentFabricId === 'all'
      ? undefined
      : fabrics.find((f) => f.id === currentFabricId) || fabrics[0];

  /**
   * تحديد المورد المرتبط بلون القماش بترتيب الأولوية:
   * 1) مورد اللون المسجل مباشرة (color.own_supplier_id / color.supplier_id)
   * 2) مورد الخامة المسجل (fabric.supplier_id)
   * 3) الاسم النصي القديم للخامة (fabric.supplier)
   * 4) أحدث حركة توريد (add) مسجلة على هذا اللون (supplier_id / supplier_name)
   */
  const resolveColorSupplier = (color: FabricColor): { id: string; name: string } | null => {
    const colorSupplierId = String(color.own_supplier_id || color.supplier_id || '').trim();
    if (colorSupplierId) {
      const registered = suppliers.find((s) => s.id === colorSupplierId);
      if (registered) return { id: registered.id, name: registered.name };
      if (color.supplier_name?.trim()) {
        return { id: colorSupplierId, name: color.supplier_name.trim() };
      }
    } else if (color.supplier_name?.trim()) {
      const registered = suppliers.find(
        (s) => s.name.trim().toLowerCase() === color.supplier_name!.trim().toLowerCase()
      );
      return { id: registered?.id || '', name: registered?.name || color.supplier_name.trim() };
    }

    const fabric = fabrics.find((f) => f.id === color.fabric_id);
    const fabricSupplierId = String(fabric?.supplier_id || '').trim();
    if (fabricSupplierId) {
      const registered = suppliers.find((s) => s.id === fabricSupplierId);
      if (registered) return { id: registered.id, name: registered.name };
    }

    const legacyFabricSupplier = String(
      (fabric as (Fabric & { supplier?: string }) | undefined)?.supplier || ''
    ).trim();
    if (legacyFabricSupplier) {
      const registered = suppliers.find(
        (s) => s.name.trim().toLowerCase() === legacyFabricSupplier.toLowerCase()
      );
      return { id: registered?.id || '', name: registered?.name || legacyFabricSupplier };
    }

    // fabricTransactions مرتبة من الأحدث للأقدم، لذا أول حركة توريد مطابقة هي الأحدث.
    const receipt = fabricTransactions.find((t) => {
      if (t.color_id !== color.id || t.operation !== 'add') return false;
      const legacyName = String(
        (t as FabricTransaction & { supplier_name?: string }).supplier_name || ''
      ).trim();
      return Boolean(String(t.supplier_id || '').trim()) || Boolean(legacyName);
    });
    if (!receipt) return null;

    const receiptSupplierId = String(receipt.supplier_id || '').trim();
    if (receiptSupplierId) {
      const registered = suppliers.find((s) => s.id === receiptSupplierId);
      if (registered) return { id: registered.id, name: registered.name };
    }
    const receiptSupplierName = String(
      (receipt as FabricTransaction & { supplier_name?: string }).supplier_name || ''
    ).trim();
    if (!receiptSupplierName) return null;
    const registered = suppliers.find(
      (s) => s.name.trim().toLowerCase() === receiptSupplierName.toLowerCase()
    );
    return { id: registered?.id || '', name: registered?.name || receiptSupplierName };
  };

  const selectedSupplierOption = suppliers.find((s) => s.id === supplierFilter) || null;

  const colorMatchesSupplierFilter = (color: FabricColor): boolean => {
    if (!supplierFilter.trim() || !selectedSupplierOption) return true;
    const supplier = resolveColorSupplier(color);
    if (!supplier) return false;
    if (supplier.id && supplier.id === selectedSupplierOption.id) return true;
    return supplier.name.trim().toLowerCase() === selectedSupplierOption.name.trim().toLowerCase();
  };

  // Base colors before advanced filters (if user searches across all fabrics or selected "all", include all fabrics)
  const baseColorsForView =
    currentFabricId === 'all' || (hasActiveAdvancedFilters && searchAllFabrics)
      ? fabricColors
      : fabricColors.filter((c) => c.fabric_id === selectedFabric?.id);

  // Colors belonging to selected fabric (unfiltered, for top summary stats)
  const colorsForSelected =
    currentFabricId === 'all'
      ? fabricColors
      : fabricColors.filter((c) => c.fabric_id === selectedFabric?.id);

  // Apply Advanced Filters:
  // 1. Filter by Available Quantity less than user-specified number
  // 2. Search by Color (name/code/hex) + Fabric name + Supplier name/code
  // 3. Filter by Supplier
  const filteredColorsForDisplay = baseColorsForView.filter((c) => {
    const availableQty = Number((c.quantity - c.reserved_quantity).toFixed(3));

    // Filter 1: Available quantity less than specified number
    if (maxAvailableQtyFilter.trim() !== '') {
      const limitNum = parseFloat(maxAvailableQtyFilter);
      if (!Number.isNaN(limitNum)) {
        if (!(availableQty < limitNum)) {
          return false;
        }
      }
    }

    // Filter 2: Supplier filter (موديل/مورد)
    if (!colorMatchesSupplierFilter(c)) {
      return false;
    }

    // Filter 3: Text search across color, fabric and supplier data
    if (colorSearchFilter.trim() !== '') {
      const q = colorSearchFilter.trim().toLowerCase();
      const qNoHash = q.replace(/^#/, '');
      const nameMatch = (c.color_name || '').toLowerCase().includes(q);
      const codeMatch = (c.color_code || '').toLowerCase().includes(q);
      const hexRaw = (c.hex_code || '').toLowerCase();
      const hexNoHash = hexRaw.replace(/^#/, '');
      const hexMatch = hexRaw.includes(q) || (qNoHash !== '' && hexNoHash.includes(qNoHash));
      const fabric = fabrics.find((f) => f.id === c.fabric_id);
      const fabricNameMatch = (fabric?.name || '').toLowerCase().includes(q);
      const supplier = resolveColorSupplier(c);
      const supplierNameMatch = (supplier?.name || '').toLowerCase().includes(q);

      if (!nameMatch && !codeMatch && !hexMatch && !fabricNameMatch && !supplierNameMatch) {
        return false;
      }
    }

    return true;
  }).sort((a, b) => {
    const availA = Number((a.quantity - a.reserved_quantity).toFixed(3));
    const availB = Number((b.quantity - b.reserved_quantity).toFixed(3));
    if (inventorySortBy === 'code_desc') return compareNatural(b.color_code, a.color_code);
    if (inventorySortBy === 'avail_desc') return availB - availA;
    if (inventorySortBy === 'avail_asc') return availA - availB;
    if (inventorySortBy === 'qty_desc') return Number(b.quantity || 0) - Number(a.quantity || 0);
    if (inventorySortBy === 'qty_asc') return Number(a.quantity || 0) - Number(b.quantity || 0);
    return compareNatural(a.color_code, b.color_code);
  });

  // Modals state
  const [showAddModal, setShowAddModal] = useState(false);
  const [showTransactionModal, setShowTransactionModal] = useState(false);

  // Automatic Alert System State — persisted in DB via globalSettings.fabric_alert_threshold
  const dbThreshold =
    typeof globalSettings?.fabric_alert_threshold === 'number' &&
    !Number.isNaN(globalSettings.fabric_alert_threshold) &&
    globalSettings.fabric_alert_threshold >= 0
      ? globalSettings.fabric_alert_threshold
      : 25;
  const [minThreshold, setMinThreshold] = useState<number>(dbThreshold);
  const [thresholdInput, setThresholdInput] = useState<string>(() => String(dbThreshold));
  const [fabricDropdownOpen, setFabricDropdownOpen] = useState<boolean>(false);

  useEffect(() => {
    setMinThreshold(dbThreshold);
    setThresholdInput(String(dbThreshold));
  }, [dbThreshold]);

  const handleConfirmAlertThreshold = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const parsed = parseFloat(thresholdInput);
    if (Number.isNaN(parsed) || parsed < 0) {
      addFlashMessage('يرجى إدخال رقم صحيح للكمية (0 أو أكبر)', 'warning');
      return;
    }
    setMinThreshold(parsed);
    setThresholdInput(String(parsed));
    updateGlobalSettings({ fabric_alert_threshold: parsed });
    addFlashMessage(`تم تأكيد وحفظ حد التنبيه: يتم الآن عرض الأقمشة التي تقل كميتها عن (${parsed})`, 'info');
  };

  // Reorder Modal State
  const [reorderModalItem, setReorderModalItem] = useState<{
    color: FabricColor;
    fabric: Fabric;
    supplier?: Supplier;
    available: number;
  } | null>(null);
  const [reorderQty, setReorderQty] = useState<number>(50);
  const [reorderNotes, setReorderNotes] = useState<string>('');
  const [copiedOrder, setCopiedOrder] = useState<boolean>(false);

  // Add Modal Form State
  const [addForm, setAddForm] = useState({
    fabricId: '',
    newFabricName: '',
    unit: 'كيلو' as 'توب' | 'كيلو' | 'متر',
    intendedPart: 'all' as FabricIntendedPart,
    colorCode: '',
    colorName: '',
    hexCode: '#3b82f6',
    quantity: 10,
    supplierId: ''
  });

  // Transaction Modal Form State
  const [activeColorId, setActiveColorId] = useState<string>('');
  const [transForm, setTransForm] = useState({
    operation: 'deduct' as 'add' | 'deduct',
    modelCodeRef: '',
    amount: 1,
    notes: ''
  });

  // Edit Color Details Modal State (تعديل كود/اسم/درجة/مورد/سعر اللون)
  const [editingColor, setEditingColor] = useState<FabricColor | null>(null);
  const [editColorForm, setEditColorForm] = useState({
    color_code: '',
    color_name: '',
    hex_code: '#64748b',
    price_per_unit: '0',
    supplier_id: ''
  });

  useModalBackHandler(showAddModal, () => setShowAddModal(false));
  useModalBackHandler(showTransactionModal, () => setShowTransactionModal(false));
  useModalBackHandler(Boolean(editingColor), () => setEditingColor(null));
  useModalBackHandler(Boolean(reorderModalItem), () => setReorderModalItem(null));
  useModalBackHandler(showPrintInventoryModal, () => setShowPrintInventoryModal(false));

  // Automatic low stock calculation across all warehouse fabrics (Strictly < minThreshold as requested: "تقل كميتها عن هذا الرقم")
  const lowStockColors = fabricColors
    .map((c) => {
      const f = fabrics.find((fab) => fab.id === c.fabric_id);
      const resolvedSup = resolveColorSupplier(c);
      const sup =
        suppliers.find((s) => Boolean(resolvedSup?.id) && s.id === resolvedSup?.id) ||
        suppliers.find((s) => s.id === f?.supplier_id);
      const available = Number((c.quantity - c.reserved_quantity).toFixed(3));
      return {
        ...c,
        fabric: f || ({ id: c.fabric_id, name: 'خامة غير محددة', unit: 'كيلو' } as Fabric),
        fabricName: f?.name || 'غير محددة',
        unit: f?.unit || 'كيلو',
        supplier: sup,
        available
      };
    })
    .filter((c) => c.available < minThreshold);

  // Number of distinct fabrics that contain at least one low-stock color
  const lowStockFabricsCount = fabrics.filter((f) =>
    fabricColors.some(
      (c) => c.fabric_id === f.id && Number((c.quantity - c.reserved_quantity).toFixed(3)) < minThreshold
    )
  ).length;

  const activeColor = fabricColors.find((c) => c.id === activeColorId);
  const activeColorFabric = activeColor
    ? fabrics.find((f) => f.id === activeColor.fabric_id)
    : undefined;
  const submitLockRef = React.useRef(false);
  const pendingTransReqIdRef = React.useRef<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleOpenReorder = (item: {
    color: FabricColor;
    fabric: Fabric;
    supplier?: Supplier;
    available: number;
  }) => {
    setReorderModalItem(item);
    setReorderQty(50);
    setReorderNotes('');
    setCopiedOrder(false);
  };

  const handleConfirmReorderReceive = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reorderModalItem) return;

    const amount = Number(reorderQty);
    if (amount <= 0) return;

    const res = recordTransaction({
      colorId: reorderModalItem.color.id,
      operation: 'add',
      amount,
      modelCodeRef: 'إعادة توريد',
      notes: `طلبية إعادة توريد عاجلة - المورد: ${reorderModalItem.supplier?.name || 'غير محدد'}. ${reorderNotes}`
    });

    if (res.success) {
      setReorderModalItem(null);
    }
  };

  const handleCopyWhatsappText = () => {
    if (!reorderModalItem) return;
    const supplierName = reorderModalItem.supplier?.name || 'حضرة المورد';
    const text = formatSupplierWhatsappMessage({
      supplierName,
      itemName: reorderModalItem.fabric.name,
      code: `${reorderModalItem.color.color_code} (${reorderModalItem.color.color_name || 'بدون اسم'})`,
      quantity: reorderQty,
      unit: reorderModalItem.fabric.unit,
      available: reorderModalItem.available
    });

    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedOrder(true);
      setTimeout(() => setCopiedOrder(false), 3000);
    }

    openWhatsAppOrder(
      reorderModalItem.supplier?.phone,
      reorderModalItem.supplier?.whatsapp_group_link,
      text
    );
  };

  const handleOpenTransaction = (colorId: string, defaultOp: 'add' | 'deduct' = 'deduct') => {
    setActiveColorId(colorId);
    setTransForm({
      operation: defaultOp,
      modelCodeRef: '',
      amount: 1,
      notes: ''
    });
    setShowTransactionModal(true);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current || isSubmitting) return;
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = addFabricOrColor({
        fabricId: addForm.fabricId || undefined,
        newFabricName: addForm.newFabricName || undefined,
        unit: addForm.unit,
        intendedPart: addForm.intendedPart,
        colorCode: addForm.colorCode,
        colorName: addForm.colorName,
        hexCode: addForm.hexCode,
        quantity: Number(addForm.quantity) || 0,
        supplierId: addForm.supplierId || undefined
      });

      if (res.success) {
        const savedOk = res.promise ? await res.promise : true;
        if (savedOk) {
          if (res.fabricId) {
            setSelectedFabricId(res.fabricId);
          }
          setShowAddModal(false);
          setAddForm({
            fabricId: '',
            newFabricName: '',
            unit: 'كيلو',
            intendedPart: 'all',
            colorCode: '',
            colorName: '',
            hexCode: '#3b82f6',
            quantity: 10,
            supplierId: ''
          });
        }
      }
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleTransSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeColorId || submitLockRef.current || isSubmitting) return;
    if (!pendingTransReqIdRef.current) {
      pendingTransReqIdRef.current = makeIdempotentRequestId('tr');
    }
    const reqId = pendingTransReqIdRef.current;
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = recordTransaction({
        colorId: activeColorId,
        operation: transForm.operation,
        amount: Number(transForm.amount) || 0,
        modelCodeRef: transForm.modelCodeRef,
        notes: transForm.notes,
        clientId: reqId
      });

      if (res.success) {
        const savedOk = res.promise ? await res.promise : true;
        if (savedOk) {
          pendingTransReqIdRef.current = null;
          setShowTransactionModal(false);
        }
      }
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleClearAdvancedFilters = () => {
    setColorSearchFilter('');
    setMaxAvailableQtyFilter('');
    setSupplierFilter('');
  };

  const handleOpenEditColor = (color: FabricColor) => {
    setEditingColor(color);
    setEditColorForm({
      color_code: color.color_code || '',
      color_name: color.color_name || '',
      hex_code: /^#[0-9A-Fa-f]{6}$/.test(color.hex_code || '') ? color.hex_code : '#64748b',
      // عند غياب صلاحية رؤية السعر تكون القيمة null: نتركها فارغة حتى لا نُصفّر السعر بالخطأ عند حفظ التعديل.
      price_per_unit:
        color.price_per_unit !== null && color.price_per_unit !== undefined
          ? String(color.price_per_unit)
          : '',
      supplier_id: color.own_supplier_id || ''
    });
  };

  const handleEditColorSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingColor) return;

    const updates: {
      color_code?: string;
      color_name?: string;
      hex_code?: string;
      price_per_unit?: number;
      supplier_id?: string;
    } = {
      color_code: editColorForm.color_code,
      color_name: editColorForm.color_name,
      hex_code: editColorForm.hex_code,
      supplier_id: editColorForm.supplier_id
    };

    // السعر يُعدّل فقط لمن يملك صلاحية تعديل أسعار الأقمشة وفقط عند إدخال قيمة فعلية (لا نُصفّر السعر المخفي).
    if (canEditFabricPrices() && String(editColorForm.price_per_unit ?? '').trim() !== '') {
      const parsedPrice = parseFloat(editColorForm.price_per_unit);
      if (!Number.isNaN(parsedPrice) && parsedPrice >= 0) {
        updates.price_per_unit = parsedPrice;
      }
    }

    const res = updateFabricColorDetails(editingColor.id, updates);
    if (res.success) {
      setEditingColor(null);
    } else {
      addFlashMessage(res.message, 'danger');
    }
  };

  // سجل حركات القماش الكامل غير المقتطع (لجرد القماش الشامل وسجل الحركات والطباعة الدقيقة).
  const [fullFabricTransactions, setFullFabricTransactions] = useState<FabricTransaction[] | null>(null);
  const [fabricLedgerLoading, setFabricLedgerLoading] = useState<boolean>(false);
  const [fabricLedgerHydrated, setFabricLedgerHydrated] = useState<boolean>(false);

  const fetchFullFabricLedger = useCallback(async () => {
    setFabricLedgerLoading(true);
    try {
      const rows = await api.getFabricTransactions();
      if (Array.isArray(rows)) {
        setFullFabricTransactions(rows as FabricTransaction[]);
      }
      setFabricLedgerHydrated(true);
    } catch {
      // Fall back gracefully to cached state transactions
    } finally {
      setFabricLedgerLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchFullFabricLedger();
  }, [fabricSubView, fabricTransactions.length, fetchFullFabricLedger]);

  const auditFabricTransactions = useMemo<FabricTransaction[]>(() => {
    const byId = new Map<string, FabricTransaction>();
    for (const tr of fullFabricTransactions || []) {
      byId.set(tr.id, tr);
    }
    for (const tr of fabricTransactions) {
      byId.set(tr.id, tr);
    }
    return Array.from(byId.values());
  }, [fullFabricTransactions, fabricTransactions]);

  useEffect(() => {
    setLedgerPage(1);
  }, [historySearch, historyMovementFilter, historyPeriodFilter, historySupplierFilter, historyModelFilter, historySortBy]);

  const formatFabricQty3 = (val: unknown): string => {
    const n = Number(val);
    if (!Number.isFinite(n)) return '0';
    const rounded = Math.round(n * 1000) / 1000;
    return toLatinDigits(
      rounded.toLocaleString('en-US', {
        minimumFractionDigits: Number.isInteger(rounded) ? 0 : 1,
        maximumFractionDigits: 3
      })
    );
  };

  // ============================================================
  // جرد القماش الشامل (وارد / مستهلك / متبقي + توزيع الاستهلاك)
  // ============================================================
  const roundQty = (value: number) => Math.round((Number(value) || 0) * 1000) / 1000;

  const modelById = new Map<string, DesignModel>();
  models.forEach((model) => modelById.set(model.id, model));
  const modelByCode = new Map<string, DesignModel>();
  models.forEach((model) => {
    const code = (model.model_code || '').trim().toUpperCase();
    if (code) modelByCode.set(code, model);
  });

  const fabricAuditRows: FabricAuditRow[] = [];

  const buildAuditRowForColor = (fabric: Fabric, color: FabricColor) => {
    const colorTransactions = auditFabricTransactions.filter((t) => t.color_id === color.id);
    const deductTransactions = colorTransactions.filter((t) => t.operation === 'deduct');
    const returnTransactions = colorTransactions.filter((t) => {
      if (t.operation !== 'add') return false;
      const n = t.notes || '';
      return n.includes('إرجاع فائض') || n.includes('استرداد') || n.includes('إرجاع فرق');
    });
    const defectTransactions = colorTransactions.filter((t) => t.operation === 'defect');

    const totalDeducted = roundQty(
      deductTransactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
    );
    const totalReturned = roundQty(
      returnTransactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
    );
    const totalDefect = roundQty(
      defectTransactions.reduce((sum, t) => sum + (Number(t.amount) || 0), 0)
    );
    // المستهلك الصافي = إجمالي الصرف − مرتجعات الفائض/الاسترداد − عيوب القماش
    const totalConsumed = roundQty(Math.max(0, totalDeducted - totalReturned - totalDefect));
    // الرصيد الحالي هو المتبقي، وبالتالي إجمالي الوارد = المتبقي + المستهلك الصافي + العيوب
    const totalReceived = roundQty(color.quantity + totalConsumed + totalDefect);

    const colorRequirements = requirements.filter((req) => req.color_id === color.id);
    const requirementModelIds = Array.from(
      new Set(colorRequirements.map((req) => req.model_id).filter(Boolean))
    );

    const usageByModelId = new Map<string, number>();
    const usageByModelCode = new Map<string, number>();
    let unlinkedConsumed = 0;

    const attributeUsage = (transaction: FabricTransaction, signedAmount: number) => {
      const modelCode = (transaction.model_code_ref || '').trim();
      const model = modelCode ? modelByCode.get(modelCode.toUpperCase()) : undefined;

      if (model) {
        usageByModelId.set(model.id, (usageByModelId.get(model.id) || 0) + signedAmount);
        return;
      }

      // لو الحركة غير مربوطة بكود موديل معروف: نوزعها على موديلات متطلبات هذا اللون.
      if (requirementModelIds.length === 1) {
        const modelId = requirementModelIds[0];
        usageByModelId.set(modelId, (usageByModelId.get(modelId) || 0) + signedAmount);
        return;
      }
      if (requirementModelIds.length > 1) {
        const weights = requirementModelIds.map((modelId) => ({
          modelId,
          planned: colorRequirements
            .filter((req) => req.model_id === modelId)
            .reduce((sum, req) => sum + (Number(req.planned_quantity) || 0), 0)
        }));
        const totalPlanned = weights.reduce((sum, item) => sum + item.planned, 0);
        weights.forEach(({ modelId, planned }) => {
          const share = totalPlanned > 0 ? planned / totalPlanned : 1 / weights.length;
          usageByModelId.set(modelId, (usageByModelId.get(modelId) || 0) + signedAmount * share);
        });
        return;
      }

      if (modelCode) {
        usageByModelCode.set(modelCode, (usageByModelCode.get(modelCode) || 0) + signedAmount);
      } else {
        unlinkedConsumed += signedAmount;
      }
    };

    deductTransactions.forEach((t) => attributeUsage(t, Number(t.amount) || 0));
    returnTransactions.forEach((t) => attributeUsage(t, -(Number(t.amount) || 0)));

    // تقسيم الاستهلاك على فئات المقاسات وأنواع الموديلات وأكواد الموديلات.
    const sizeCategoryLabel = (model?: DesignModel) =>
      (model?.size_category_id
        ? sizeDefs.find((def) => def.id === model.size_category_id)?.name
        : '') || 'فئة مقاس غير محددة';

    const sizeTotals = new Map<string, number>();
    const typeTotals = new Map<string, number>();
    const usedModelCodes = new Set<string>();
    let attributedConsumed = 0;

    usageByModelId.forEach((rawQty, modelId) => {
      const qty = roundQty(Math.max(0, rawQty));
      if (qty <= 0) return;
      const model = modelById.get(modelId);
      attributedConsumed += qty;
      if (model?.model_code) usedModelCodes.add(model.model_code);
      const sizeLabel = sizeCategoryLabel(model);
      const typeLabel = (model?.model_type || '').trim() || 'نوع موديل غير محدد';
      sizeTotals.set(sizeLabel, (sizeTotals.get(sizeLabel) || 0) + qty);
      typeTotals.set(typeLabel, (typeTotals.get(typeLabel) || 0) + qty);
    });

    usageByModelCode.forEach((rawQty, code) => {
      const qty = roundQty(Math.max(0, rawQty));
      if (qty <= 0) return;
      attributedConsumed += qty;
      usedModelCodes.add(code);
      sizeTotals.set('فئة مقاس غير محددة', (sizeTotals.get('فئة مقاس غير محددة') || 0) + qty);
      typeTotals.set('نوع موديل غير محدد', (typeTotals.get('نوع موديل غير محدد') || 0) + qty);
    });

    const unlinkedQty = roundQty(Math.max(0, unlinkedConsumed));
    if (unlinkedQty > 0) {
      sizeTotals.set('غير مرتبط بموديل', (sizeTotals.get('غير مرتبط بموديل') || 0) + unlinkedQty);
      typeTotals.set('غير مرتبط بموديل', (typeTotals.get('غير مرتبط بموديل') || 0) + unlinkedQty);
    }

    // إظهار أكواد موديلات المتطلبات المرتبطة باللون حتى لو لم تُصرف كمياتها بعد.
    requirementModelIds.forEach((modelId) => {
      const code = modelById.get(modelId)?.model_code;
      if (code) usedModelCodes.add(code);
    });

    const denominator = totalConsumed > 0 ? totalConsumed : attributedConsumed + unlinkedQty;
    const toBreakdown = (totals: Map<string, number>): FabricUsageBreakdownItem[] =>
      Array.from(totals.entries())
        .map(([label, quantity]) => ({
          label,
          quantity: roundQty(quantity),
          percent: denominator > 0 ? Math.round((quantity / denominator) * 1000) / 10 : 0
        }))
        .sort((a, b) => b.quantity - a.quantity);

    const resolvedSupplier = resolveColorSupplier(color);

    const modelUsageMap = new Map<string, { code: string; modelType: string; quantity: number }>();
    usageByModelId.forEach((rawQty, mId) => {
      const qty = roundQty(Math.max(0, rawQty));
      if (qty <= 0) return;
      const m = modelById.get(mId);
      const code = m?.model_code || mId;
      const prev = modelUsageMap.get(code);
      modelUsageMap.set(code, {
        code,
        modelType: m?.model_type || '',
        quantity: roundQty((prev?.quantity || 0) + qty)
      });
    });
    usageByModelCode.forEach((rawQty, code) => {
      const qty = roundQty(Math.max(0, rawQty));
      if (qty <= 0) return;
      const prev = modelUsageMap.get(code);
      modelUsageMap.set(code, {
        code,
        modelType: prev?.modelType || '',
        quantity: roundQty((prev?.quantity || 0) + qty)
      });
    });
    const modelUsage = Array.from(modelUsageMap.values()).sort((a, b) => b.quantity - a.quantity);

    fabricAuditRows.push({
      fabricId: fabric.id,
      fabricName: fabric.name,
      unit: fabric.unit || 'كيلو',
      colorId: color.id,
      colorCode: color.color_code,
      colorName: color.color_name || '',
      hexCode: color.hex_code || '#64748b',
      supplierId: resolvedSupplier?.id || '',
      supplierName: resolvedSupplier?.name || 'غير محدد',
      totalReceived,
      totalConsumed,
      totalReturned,
      totalDefect,
      remaining: roundQty(color.quantity),
      reserved: roundQty(color.reserved_quantity),
      available: roundQty(color.quantity - color.reserved_quantity),
      sizeBreakdown: toBreakdown(sizeTotals),
      typeBreakdown: toBreakdown(typeTotals),
      modelUsage,
      modelCodes: Array.from(usedModelCodes).sort(),
      unlinkedConsumed: unlinkedQty,
      matchedTransactions: colorTransactions
    });
  };

  fabrics.forEach((fabric) => {
    fabricColors
      .filter((color) => color.fabric_id === fabric.id)
      .forEach((color) => buildAuditRowForColor(fabric, color));
  });

  // ألوان مرتبطة بخامة غير موجودة (بيانات قديمة/محذوفة) حتى لا تختفي من الجرد.
  const registeredFabricIds = new Set(fabrics.map((f) => f.id));
  fabricColors
    .filter((color) => !registeredFabricIds.has(color.fabric_id))
    .forEach((color) =>
      buildAuditRowForColor(
        { id: color.fabric_id, name: 'خامة غير محددة', description: '', unit: 'كيلو' } as Fabric,
        color
      )
    );

  const auditRowsByColorId = new Map(fabricAuditRows.map((row) => [row.colorId, row]));

  const auditFabricOrder: { id: string; name: string; unit: string }[] = [];
  fabricAuditRows.forEach((row) => {
    if (!auditFabricOrder.some((f) => f.id === row.fabricId)) {
      auditFabricOrder.push({ id: row.fabricId, name: row.fabricName, unit: row.unit });
    }
  });

  const fabricAuditGroups = auditFabricOrder.map((fabric) => ({
    fabric,
    rows: fabricAuditRows.filter((row) => row.fabricId === fabric.id)
  }));

  const auditTotals = {
    totalReceived: roundQty(fabricAuditRows.reduce((sum, row) => sum + row.totalReceived, 0)),
    totalConsumed: roundQty(fabricAuditRows.reduce((sum, row) => sum + row.totalConsumed, 0)),
    totalDefect: roundQty(fabricAuditRows.reduce((sum, row) => sum + row.totalDefect, 0)),
    totalRemaining: roundQty(fabricAuditRows.reduce((sum, row) => sum + row.remaining, 0)),
    totalAvailable: roundQty(fabricAuditRows.reduce((sum, row) => sum + row.available, 0))
  };

  // قائمة الموديلات المتاحة للفلترة في توزيع الاستهلاك وسجل الحركات
  const auditModelOptions = useMemo(() => {
    const codes = new Set<string>();
    models.forEach((m) => {
      if (!m.is_deleted && m.model_code) codes.add(m.model_code);
    });
    auditFabricTransactions.forEach((t) => {
      if (t.model_code_ref) codes.add(t.model_code_ref.trim());
    });
    return Array.from(codes).sort(compareNatural);
  }, [models, auditFabricTransactions]);

  const hasActiveAuditFilters =
    auditSearch.trim() !== '' ||
    auditMovementFilter !== 'all' ||
    auditPeriodFilter !== 'all' ||
    auditSupplierFilter !== '' ||
    auditModelFilter !== '';

  const filteredAuditRows = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    const selSup = suppliers.find((s) => s.id === auditSupplierFilter);
    const hasTxFilter = auditMovementFilter !== 'all' || auditPeriodFilter !== 'all';

    const list = fabricAuditRows
      .map((row) => {
        const filteredTxs = row.matchedTransactions.filter((t) => {
          if (!transactionMatchesMovement(t, auditMovementFilter)) return false;
          if (!transactionMatchesPeriod(t, auditPeriodFilter, auditDateFrom, auditDateTo)) return false;
          if (auditModelFilter && (t.model_code_ref || '').trim().toUpperCase() !== auditModelFilter.toUpperCase()) {
            return false;
          }
          return true;
        });
        return { ...row, matchedTransactions: filteredTxs };
      })
      .filter((row) => {
        if (selSup) {
          const matchesSup =
            (row.supplierId && row.supplierId === selSup.id) ||
            row.supplierName.trim().toLowerCase() === selSup.name.trim().toLowerCase();
          if (!matchesSup) return false;
        }
        if (auditModelFilter) {
          const matchesModel =
            row.modelCodes.some((c) => c.toUpperCase() === auditModelFilter.toUpperCase()) ||
            row.matchedTransactions.length > 0;
          if (!matchesModel) return false;
        }
        if (hasTxFilter && row.matchedTransactions.length === 0) {
          return false;
        }
        if (q) {
          const modelNames = row.modelUsage
            .map((mu) => `${mu.code} ${mu.modelType}`)
            .join(' ')
            .toLowerCase();
          const txNotes = row.matchedTransactions
            .map((t) => `${t.notes || ''} ${t.model_code_ref || ''} ${t.operation}`)
            .join(' ')
            .toLowerCase();
          const hay = [
            row.fabricName,
            row.colorCode,
            row.colorName,
            row.supplierName,
            row.modelCodes.join(' '),
            modelNames,
            txNotes
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    return [...list].sort((a, b) => {
      if (auditSortBy === 'code_asc') return compareNatural(a.colorCode, b.colorCode);
      if (auditSortBy === 'code_desc') return compareNatural(b.colorCode, a.colorCode);
      if (auditSortBy === 'consumed_asc') return a.totalConsumed - b.totalConsumed;
      if (auditSortBy === 'received_desc') return b.totalReceived - a.totalReceived;
      if (auditSortBy === 'remaining_desc') return b.remaining - a.remaining;
      if (auditSortBy === 'remaining_asc') return a.remaining - b.remaining;
      return b.totalConsumed - a.totalConsumed;
    });
  }, [
    fabricAuditRows,
    auditSearch,
    auditMovementFilter,
    auditPeriodFilter,
    auditDateFrom,
    auditDateTo,
    auditSupplierFilter,
    auditModelFilter,
    auditSortBy,
    suppliers
  ]);

  const filteredAuditGroups = useMemo(() => {
    const order: { id: string; name: string; unit: string }[] = [];
    filteredAuditRows.forEach((row) => {
      if (!order.some((f) => f.id === row.fabricId)) {
        order.push({ id: row.fabricId, name: row.fabricName, unit: row.unit });
      }
    });
    return order.map((fabric) => ({
      fabric,
      rows: filteredAuditRows.filter((row) => row.fabricId === fabric.id)
    }));
  }, [filteredAuditRows]);

  const filteredAuditTotals = useMemo(
    () => ({
      totalReceived: roundQty(filteredAuditRows.reduce((sum, row) => sum + row.totalReceived, 0)),
      totalConsumed: roundQty(filteredAuditRows.reduce((sum, row) => sum + row.totalConsumed, 0)),
      totalDefect: roundQty(filteredAuditRows.reduce((sum, row) => sum + row.totalDefect, 0)),
      totalRemaining: roundQty(filteredAuditRows.reduce((sum, row) => sum + row.remaining, 0)),
      totalAvailable: roundQty(filteredAuditRows.reduce((sum, row) => sum + row.available, 0))
    }),
    [filteredAuditRows]
  );

  // سجل حركات المخزن المفلتر والمرتب (داخل Modal 3)
  const filteredHistoryTransactions = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    const selSup = suppliers.find((s) => s.id === historySupplierFilter);
    const list = auditFabricTransactions.filter((tr) => {
      if (!transactionMatchesMovement(tr, historyMovementFilter)) return false;
      if (!transactionMatchesPeriod(tr, historyPeriodFilter)) return false;
      const color = fabricColors.find((c) => c.id === tr.color_id);
      const fab = color ? fabrics.find((f) => f.id === color.fabric_id) : undefined;
      const sup = color ? resolveColorSupplier(color) : null;
      if (selSup) {
        const matchesSup =
          tr.supplier_id === selSup.id ||
          (sup?.id && sup.id === selSup.id) ||
          (sup?.name && sup.name.trim().toLowerCase() === selSup.name.trim().toLowerCase());
        if (!matchesSup) return false;
      }
      if (historyModelFilter) {
        if ((tr.model_code_ref || '').trim().toUpperCase() !== historyModelFilter.toUpperCase()) {
          return false;
        }
      }
      if (q) {
        const hay = [
          tr.model_code_ref || '',
          tr.notes || '',
          tr.timestamp || '',
          color?.color_code || '',
          color?.color_name || '',
          fab?.name || '',
          sup?.name || '',
          tr.operation === 'defect' ? 'عيوب قماش' : isReturnTransaction(tr) ? 'مرتجع إرجاع' : tr.operation === 'add' ? 'إضافة وارد' : 'صرف للمقص'
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (historySortBy === 'oldest') return toTimestamp(a.timestamp) - toTimestamp(b.timestamp);
      if (historySortBy === 'amount_desc') return Number(b.amount || 0) - Number(a.amount || 0);
      if (historySortBy === 'amount_asc') return Number(a.amount || 0) - Number(b.amount || 0);
      if (historySortBy === 'code_asc') {
        const ca = fabricColors.find((c) => c.id === a.color_id)?.color_code || '';
        const cb = fabricColors.find((c) => c.id === b.color_id)?.color_code || '';
        return compareNatural(ca, cb);
      }
      return toTimestamp(b.timestamp) - toTimestamp(a.timestamp);
    });
  }, [
    auditFabricTransactions,
    historySearch,
    historyMovementFilter,
    historyPeriodFilter,
    historySupplierFilter,
    historyModelFilter,
    historySortBy,
    fabricColors,
    fabrics,
    suppliers
  ]);

  const buildFabricInventoryPrintOptions = (): UnifiedPrintDocumentOptions => {
    const showPrices = canViewFabricPrices();
    const totalActualQty = fabricColors.reduce((sum, c) => sum + Number(c.quantity || 0), 0);
    const totalReservedQty = fabricColors.reduce((sum, c) => sum + Number(c.reserved_quantity || 0), 0);
    const totalEstValue = fabricColors.reduce(
      (sum, c) => sum + (Number(c.price_per_unit || 0) * Number(c.quantity || 0)),
      0
    );

    const rowsHtml = fabricColors
      .map((color, idx) => {
        const fab = fabrics.find((f) => f.id === color.fabric_id);
        const avail = Number((color.quantity - color.reserved_quantity).toFixed(3));
        const totalVal = (color.price_per_unit || 0) * color.quantity;
        const auditRow = auditRowsByColorId.get(color.id);
        const swatchHex = /^#[0-9a-fA-F]{3,8}$/.test(String(color.hex_code || ''))
          ? color.hex_code
          : '#94a3b8';

        return `<tr>
          <td class="num muted">${idx + 1}</td>
          <td><span class="swatch" style="background:${escapeHtml(swatchHex)};"></span></td>
          <td class="text-right"><strong>${escapeHtml(fab?.name || 'خامة')}</strong></td>
          <td class="mono"><strong>${escapeHtml(color.color_code)}</strong></td>
          <td class="text-right">${escapeHtml(color.color_name || '—')}</td>
          <td class="text-right">${escapeHtml(auditRow?.supplierName || '—')}</td>
          <td class="num"><strong>${color.quantity}</strong></td>
          <td class="num ok">${auditRow ? auditRow.totalReceived : color.quantity}</td>
          <td class="num bad">${auditRow ? auditRow.totalConsumed : 0}</td>
          <td class="num warn">${auditRow ? auditRow.totalDefect : 0}</td>
          <td class="num">${color.reserved_quantity}</td>
          <td class="num"><strong>${avail}</strong></td>
          <td>${escapeHtml(fab?.unit || 'كيلو')}</td>
          ${
            showPrices
              ? `<td class="num">${Number(color.price_per_unit || 0).toLocaleString('en-US')} ج.م</td>
                 <td class="num"><strong>${Math.round(totalVal).toLocaleString('en-US')} ج.م</strong></td>`
              : ''
          }
        </tr>`;
      })
      .join('');

    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">عدد أصناف الأقمشة</span><span class="p-kpi-val">${fabrics.length.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الألوان</span><span class="p-kpi-val">${fabricColors.length.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الوارد</span><span class="p-kpi-val ok">${auditTotals.totalReceived}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي المستهلك</span><span class="p-kpi-val bad">${auditTotals.totalConsumed}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">عيوب القماش</span><span class="p-kpi-val warn">${auditTotals.totalDefect}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">الرصيد الفعلي</span><span class="p-kpi-val">${totalActualQty.toFixed(1)}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">الرصيد المحجوز</span><span class="p-kpi-val">${totalReservedQty.toFixed(1)}</span></div>
      </div>

      <table class="inv-table">
        <thead>
          <tr>
            <th style="width:3%">#</th>
            <th style="width:4%">اللون</th>
            <th class="text-right">الخامة الأساسية</th>
            <th>كود اللون</th>
            <th class="text-right">اسم اللون</th>
            <th class="text-right">المورد</th>
            <th>الرصيد الفعلي</th>
            <th>الوارد</th>
            <th>المستهلك</th>
            <th>العيوب</th>
            <th>المحجوز</th>
            <th>المتاح</th>
            <th>الوحدة</th>
            ${showPrices ? '<th>سعر الوحدة</th><th>القيمة التقديرية</th>' : ''}
          </tr>
        </thead>
        <tbody>${rowsHtml || `<tr><td colspan="${showPrices ? 15 : 13}" class="muted">لا توجد أقمشة مسجلة.</td></tr>`}</tbody>
        <tfoot>
          <tr class="total">
            <td colspan="6" class="text-right">الإجمالي العام</td>
            <td class="num">${totalActualQty.toFixed(1)}</td>
            <td class="num">${auditTotals.totalReceived}</td>
            <td class="num">${auditTotals.totalConsumed}</td>
            <td class="num">${auditTotals.totalDefect}</td>
            <td class="num">${totalReservedQty.toFixed(1)}</td>
            <td class="num">${auditTotals.totalAvailable}</td>
            <td>—</td>
            ${showPrices ? `<td>—</td><td class="num">${Math.round(totalEstValue).toLocaleString('en-US')} ج.م</td>` : ''}
          </tr>
        </tfoot>
      </table>

      ${renderSignatureBar(['مسؤول الجرد / أمين المخزن', 'المراجعة والحسابات', 'اعتماد مدير المصنع'], true)}
    `;

    return {
      documentTitle: 'تقرير جرد مخزن الأقمشة والخامات',
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name,
        logo: globalSettings?.logo,
        title: 'تقرير جرد مخزن الأقمشة والخامات',
        subtitle: 'كشف جرد تفصيلي لجميع الخامات والألوان (الوارد، المستهلك، العيوب، المحجوز، والمتاح)',
        metaItems: [`إجمالي الألوان: ${fabricColors.length.toLocaleString('en-US')}`]
      },
      bodyHtml,
      extraCss: `
        .swatch { display: inline-block; width: 14px; height: 14px; border-radius: 3px; border: 1px solid #475569; vertical-align: middle; } table.inv-table { font-size: ${showPrices ? '8.6px' : '9.2px'}; }
        table.inv-table th, table.inv-table td { padding: 3.5px 4px; }
      `,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة تقرير جرد المخزن.'
    };
  };

  const handlePrintFabricInventory = () => {
    logClientPrintAction('مخزن القماش', 'طباعة تقرير جرد مخزن الأقمشة والخامات', 'جرد مخزن القماش');
    openUnifiedPrintWindow(buildFabricInventoryPrintOptions());
  };

  const handlePrintFabricAudit = () => {
    logClientPrintAction('مخزن القماش', 'طباعة تقرير جرد القماش والاستهلاك التفصيلي', 'جرد واستهلاك القماش');

    const groupBlocks = fabricAuditGroups
      .map((group) => {
        const rowsHtml = group.rows
          .map((row) => {
            const swatchHex = /^#[0-9a-fA-F]{3,8}$/.test(String(row.hexCode || ''))
              ? row.hexCode
              : '#94a3b8';
            const sizesText =
              row.sizeBreakdown.map((b) => `${b.label}: ${b.quantity} (${b.percent}%)`).join(' • ') || '—';
            const typesText =
              row.typeBreakdown.map((b) => `${b.label}: ${b.quantity} (${b.percent}%)`).join(' • ') || '—';
            const modelsText = row.modelCodes.join('، ') || '—';
            return `<tr>
              <td><span class="swatch" style="background:${escapeHtml(swatchHex)};"></span></td>
              <td class="mono"><strong>${escapeHtml(row.colorCode)}</strong></td>
              <td class="text-right">${escapeHtml(row.colorName || '—')}</td>
              <td class="text-right">${escapeHtml(row.supplierName || '—')}</td>
              <td class="num ok">${row.totalReceived}</td>
              <td class="num bad">${row.totalConsumed}</td>
              <td class="num warn">${row.totalDefect}</td>
              <td class="num"><strong>${row.remaining}</strong></td>
              <td class="num">${row.available}</td>
              <td class="text-right">${escapeHtml(sizesText)}</td>
              <td class="text-right">${escapeHtml(typesText)}</td>
              <td class="text-right">${escapeHtml(modelsText)}</td>
            </tr>`;
          })
          .join('');
        return `<div class="p-sec">${escapeHtml(group.fabric.name)} — الوحدة: ${escapeHtml(group.fabric.unit)} (${group.rows.length} لون)</div>
          <table class="audit-table">
            <thead>
              <tr>
                <th style="width:3%">عينة</th>
                <th style="width:7%">الكود</th>
                <th class="text-right" style="width:9%">اسم اللون</th>
                <th class="text-right" style="width:9%">المورد</th>
                <th style="width:6%">الوارد</th>
                <th style="width:6%">المستهلك</th>
                <th style="width:5%">العيوب</th>
                <th style="width:6%">المتبقي</th>
                <th style="width:6%">المتاح</th>
                <th class="text-right" style="width:15%">توزيع المقاسات</th>
                <th class="text-right" style="width:13%">نوع الموديل</th>
                <th class="text-right" style="width:15%">الموديلات المستخدمة</th>
              </tr>
            </thead>
            <tbody>${rowsHtml || '<tr><td colspan="12" class="muted">لا توجد ألوان</td></tr>'}</tbody>
          </table>`;
      })
      .join('');

    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الوارد</span><span class="p-kpi-val ok">${auditTotals.totalReceived}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي المستهلك</span><span class="p-kpi-val bad">${auditTotals.totalConsumed}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">عيوب القماش</span><span class="p-kpi-val warn">${auditTotals.totalDefect}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">المتبقي بالمخزن</span><span class="p-kpi-val">${auditTotals.totalRemaining}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">المتاح للتصميم</span><span class="p-kpi-val">${auditTotals.totalAvailable}</span></div>
      </div>
      ${groupBlocks || '<p class="muted text-center">لا توجد بيانات جرد واستهلاك لعرضها.</p>'}
      ${renderSignatureBar(['مسؤول الجرد والمخزن', 'مراقبة الإنتاج', 'اعتماد مدير المصنع'], true)}
    `;

    openUnifiedPrintWindow({
      documentTitle: 'تقرير جرد القماش والاستهلاك التفصيلي',
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name,
        logo: globalSettings?.logo,
        title: 'تقرير جرد القماش والاستهلاك التفصيلي',
        subtitle: 'الوارد مقابل المستهلك والمتبقي وتوزيع الاستهلاك على المقاسات والموديلات',
        metaItems: [`عدد الخامات: ${fabricAuditGroups.length.toLocaleString('en-US')}`]
      },
      bodyHtml,
      extraCss: `
        .swatch { display: inline-block; width: 13px; height: 13px; border-radius: 3px; border: 1px solid #475569; vertical-align: middle; } table.audit-table { font-size: 8.8px; } table.audit-table th, table.audit-table td { padding: 3px 4px; }
      `,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة تقرير الجرد والاستهلاك.'
    });
  };

  // Edge case: matching fabrics that currently have 0 registered colors so they never vanish in table mode
  const emptyMatchingFabrics = useMemo(() => {
    if (maxAvailableQtyFilter.trim() !== '') return [];
    const scopeFabrics =
      currentFabricId === 'all' || (hasActiveAdvancedFilters && searchAllFabrics)
        ? fabrics
        : selectedFabric
        ? [selectedFabric]
        : [];
    const colorCounts = new Map<string, number>();
    for (const c of fabricColors) {
      colorCounts.set(c.fabric_id, (colorCounts.get(c.fabric_id) || 0) + 1);
    }
    const q = toLatinDigits(colorSearchFilter).trim().toLowerCase();
    return scopeFabrics.filter((f) => {
      if ((colorCounts.get(f.id) || 0) > 0) return false;
      if (supplierFilter && String(f.supplier_id || '') !== supplierFilter) return false;
      if (q) {
        const supName = suppliers.find((s) => s.id === f.supplier_id)?.name || '';
        const hay = `${f.name || ''} ${f.description || ''} ${supName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    fabrics,
    fabricColors,
    currentFabricId,
    selectedFabric,
    hasActiveAdvancedFilters,
    searchAllFabrics,
    colorSearchFilter,
    maxAvailableQtyFilter,
    supplierFilter,
    suppliers
  ]);

  const fabricExportPrintItems = useMemo<ExportPrintMenuItem[]>(
    () => [
      {
        key: 'print-fabric-inv',
        label: 'طباعة تقرير جرد المخزن',
        sublabel: 'كشف A4 أفقي للأقمشة والألوان',
        group: 'print',
        icon: <Printer className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />,
        onClick: () => setShowPrintInventoryModal(true)
      },
      {
        key: 'print-fabric-audit',
        label: 'طباعة جرد القماش والاستهلاك',
        sublabel: 'الوارد مقابل المستهلك والمتبقي',
        group: 'print',
        icon: <ClipboardList className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />,
        onClick: () => handlePrintFabricAudit()
      },
      {
        key: 'export-fabric-inv',
        label: 'تصدير Excel (جرد المخزن)',
        sublabel: 'ملف CSV كامل بجميع الألوان',
        group: 'export',
        icon: <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
        onClick: () => exportWarehouseInventoryCsv()
      },
      {
        key: 'export-fabric-tx',
        label: 'تصدير Excel (سجل الحركات)',
        sublabel: 'تصدير السجل الكامل غير المقتطع',
        group: 'export',
        icon: <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
        onClick: () => exportFabricTransactionsCsv()
      }
    ],
    [exportWarehouseInventoryCsv, exportFabricTransactionsCsv, handlePrintFabricAudit]
  );

  const ledgerTotalPages = Math.max(1, Math.ceil(filteredHistoryTransactions.length / LEDGER_PER_PAGE));
  const safeLedgerPage = Math.min(ledgerPage, ledgerTotalPages);
  const displayedFabricLedgerRows = ledgerShowAll
    ? filteredHistoryTransactions
    : filteredHistoryTransactions.slice(
        (safeLedgerPage - 1) * LEDGER_PER_PAGE,
        safeLedgerPage * LEDGER_PER_PAGE
      );
  const ledgerRangeStart =
    filteredHistoryTransactions.length === 0
      ? 0
      : ledgerShowAll
      ? 1
      : (safeLedgerPage - 1) * LEDGER_PER_PAGE + 1;
  const ledgerRangeEnd = ledgerShowAll
    ? filteredHistoryTransactions.length
    : Math.min(safeLedgerPage * LEDGER_PER_PAGE, filteredHistoryTransactions.length);

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* Main Top Segmented Tabs: مخزون الأقمشة | سجل الحركات | التنبيهات | جرد الاستهلاك */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white dark:bg-[#1e1f20] rounded-2xl p-1.5 border border-slate-200/80 dark:border-[#3c4043] shadow-xs w-full sm:w-fit max-w-full">
        <button
          type="button"
          onClick={() => setFabricSubView('inventory')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
            fabricSubView === 'inventory'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <Layers className="w-4 h-4 shrink-0" />
          <span>مخزون الأقمشة</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono tabular-nums ${
              fabricSubView === 'inventory'
                ? 'bg-white/20 text-white'
                : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
            }`}
          >
            {toLatinDigits(fabricColors.length)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFabricSubView('ledger')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
            fabricSubView === 'ledger'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <ScrollText className="w-4 h-4 shrink-0" />
          <span>سجل الحركات</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-mono tabular-nums ${
              fabricSubView === 'ledger'
                ? 'bg-white/20 text-white'
                : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
            }`}
          >
            {toLatinDigits(auditFabricTransactions.length)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFabricSubView('alerts')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
            fabricSubView === 'alerts'
              ? 'bg-amber-500 text-white shadow-xs'
              : 'text-amber-800 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40'
          }`}
          title="فتح صفحة التنبيهات الخاصة بالقماش"
        >
          <BellRing className="w-4 h-4 shrink-0" />
          <span>التنبيهات</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-black font-mono tabular-nums ${
              fabricSubView === 'alerts'
                ? 'bg-white/20 text-white'
                : 'bg-amber-200/80 dark:bg-amber-900/70 text-amber-950 dark:text-amber-200'
            }`}
          >
            {toLatinDigits(lowStockColors.length)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFabricSubView('audit')}
          className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer whitespace-nowrap ${
            fabricSubView === 'audit'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
          title="جرد شامل: إجمالي الوارد مقابل المستهلك والمتبقي + توزيع الاستهلاك"
        >
          <ClipboardList className="w-4 h-4 shrink-0" />
          <span>جرد الاستهلاك</span>
        </button>
      </div>

      {/* Fabric Warehouse Content */}
      <div className="space-y-6">
          {/* Executive Decluttered Header Bar (Max 3 Action Controls) */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-4 sm:p-5 border border-slate-200/80 dark:border-[#3c4043] shadow-xs flex flex-wrap items-center justify-between gap-3 min-w-0">
            {/* Fabric Filter – Custom Dropdown (with yellow low-stock indicators) */}
            <div className="relative w-full sm:w-auto sm:min-w-[240px] lg:max-w-sm flex-1">
              <button
                type="button"
                onClick={() => setFabricDropdownOpen((v) => !v)}
                className={`w-full flex items-center justify-between gap-2 px-4 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition-all shadow-xs cursor-pointer border ${
                  currentFabricId === 'all' && fabricSubView === 'inventory'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-slate-50 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
                }`}
                title="تصفية حسب القماش"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <Layers className="w-4 h-4 opacity-80 shrink-0" />
                  <span className="truncate">
                    {selectedFabric ? selectedFabric.name : 'كل الأقمشة'}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono font-black shrink-0 ${
                      currentFabricId === 'all' && fabricSubView === 'inventory'
                        ? 'bg-white/20 text-white'
                        : 'bg-white dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]'
                    }`}
                  >
                    {toLatinDigits(fabrics.length)} خامة • {toLatinDigits(fabricColors.length)} لون
                  </span>
                  {lowStockFabricsCount > 0 && (
                    <span
                      className="relative flex h-2.5 w-2.5 shrink-0"
                      title={`${toLatinDigits(lowStockFabricsCount)} خامة بها ألوان منخفضة المخزون`}
                    >
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-500 ring-1 ring-amber-300 dark:ring-amber-800/60" />
                    </span>
                  )}
                </span>
                <ChevronDown
                  className={`w-4 h-4 shrink-0 transition-transform ${fabricDropdownOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {fabricDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setFabricDropdownOpen(false)}
                  />
                  <div className="absolute z-30 mt-2 w-full min-w-[16rem] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-xl p-2 space-y-1 max-h-80 overflow-y-auto">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFabricId('all');
                        setFabricSubView('inventory');
                        setFabricDropdownOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold text-right transition cursor-pointer ${
                        currentFabricId === 'all' && fabricSubView === 'inventory'
                          ? 'bg-indigo-600 text-white'
                          : 'text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c]'
                      }`}
                    >
                      <span>كل الأقمشة</span>
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-black font-mono ${
                          currentFabricId === 'all' && fabricSubView === 'inventory'
                            ? 'bg-white/20 text-white'
                            : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                        }`}
                      >
                        {toLatinDigits(fabricColors.length)}
                      </span>
                    </button>

                    {fabrics.map((f) => {
                const isSelected = currentFabricId === f.id && fabricSubView === 'inventory';
                const lowColorsInFabric = fabricColors.filter(
                  (c) => c.fabric_id === f.id && c.quantity - c.reserved_quantity < minThreshold
                ).length;

                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setSelectedFabricId(f.id);
                      setFabricSubView('inventory');
                      setFabricDropdownOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-xs font-bold text-right transition cursor-pointer ${
                      isSelected ? 'bg-indigo-600 text-white' : 'text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c]'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {lowColorsInFabric > 0 && (
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            isSelected ? 'bg-amber-300 ring-2 ring-indigo-700' : 'bg-amber-500 ring-1 ring-amber-200 dark:ring-amber-800/60'
                          }`}
                          title="توجد ألوان منخفضة المخزون بهذه الخامة"
                        />
                      )}
                      <span className="truncate">{f.name}</span>
                    </span>
                    {lowColorsInFabric > 0 && (
                      <span
                        className={`px-1.5 py-0.2 rounded-full text-[10px] font-black font-mono shrink-0 ${
                          isSelected ? 'bg-white/20 text-amber-200' : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {toLatinDigits(lowColorsInFabric)}
                      </span>
                    )}
                  </button>
                );
              })}
                  </div>
                </>
              )}
            </div>

            {/* Clean Top Header Actions (Maximum 3 Controls) */}
            <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
              <ExportPrintMenu items={fabricExportPrintItems} size="sm" />

              {canCycleCount && (
                <button
                  type="button"
                  onClick={() => openCycleCountModal(null)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1e1f20] hover:bg-emerald-50 dark:hover:bg-[#28292c] text-emerald-700 dark:text-emerald-400 border border-emerald-300 dark:border-emerald-700/60 text-xs font-extrabold transition shadow-xs cursor-pointer whitespace-nowrap"
                  title="الجرد الفعلي الدوري وتسوية الميزان لمخزن القماش"
                >
                  <Scale className="w-4 h-4 shrink-0" />
                  <span>⚖️ الجرد الفعلي (الميزان)</span>
                </button>
              )}

              {canEdit && (
                <button
                  type="button"
                  onClick={() => {
                    setAddForm((prev) => ({ ...prev, fabricId: selectedFabric?.id || '' }));
                    setShowAddModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold transition shadow-xs cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-4 h-4 shrink-0" />
                  <span>إضافة قماش / لون</span>
                </button>
              )}
            </div>
          </div>

          {/* SUB-VIEW 0: FULL FABRIC MOVEMENT LEDGER TAB (سجل الحركات) */}
          {fabricSubView === 'ledger' && (
            <div className="space-y-4 min-w-0 animate-in fade-in duration-150">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-5 border border-slate-200/80 dark:border-[#3c4043] shadow-xs space-y-4 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="p-2 rounded-2xl bg-indigo-100 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] shrink-0">
                        <History className="w-5 h-5" />
                      </span>
                      <h2 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                        سجل حركات مخزن الأقمشة
                      </h2>
                      <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold font-mono tabular-nums">
                        {toLatinDigits(filteredHistoryTransactions.length)} حركة
                      </span>
                      {fabricLedgerLoading ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/40 text-[11px] font-bold">
                          <RefreshCw className="w-3 h-3 animate-spin" />
                          <span>جارٍ تحميل السجل الكامل...</span>
                        </span>
                      ) : fabricLedgerHydrated ? (
                        <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-bold">
                          ✓ السجل الكامل محمّل
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-1">
                      سجل كامل غير مقتطع لجميع حركات الوارد والمنصرف والمرتجعات وعيوب الأقمشة بدقة 3 خانات عشرية.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={fabricLedgerLoading}
                      onClick={() => void fetchFullFabricLedger()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-extrabold transition disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${fabricLedgerLoading ? 'animate-spin' : ''}`} />
                      <span>تحديث</span>
                    </button>
                    <button
                      type="button"
                      onClick={exportFabricTransactionsCsv}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#28292c] hover:bg-slate-50 dark:hover:bg-[#323438] text-slate-800 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] text-xs font-extrabold transition cursor-pointer"
                    >
                      <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span>تصدير Excel (الحركات)</span>
                    </button>
                  </div>
                </div>

                {/* History Search, Operation Pills & Filters */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 pt-3 border-t border-slate-100 dark:border-[#3c4043] min-w-0">
                  <div className="relative sm:col-span-2 min-w-0">
                    <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      placeholder="بحث بالموديل، اللون، القماش، المورد، أو الملاحظات..."
                      className="w-full min-w-0 ps-8 pe-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/30 text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6]"
                    />
                  </div>
                  <select
                    value={historyMovementFilter}
                    onChange={(e) => setHistoryMovementFilter(e.target.value as MovementFilterKey)}
                    className="w-full min-w-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                  >
                    <option value="all">كل الحركات</option>
                    <option value="add">وارد / إضافة</option>
                    <option value="deduct">منصرف / صرف للمقص</option>
                    <option value="return">مرتجع / استرداد</option>
                    <option value="defect">عيوب قماش</option>
                  </select>
                  <select
                    value={historyPeriodFilter}
                    onChange={(e) => setHistoryPeriodFilter(e.target.value as PeriodFilterKey)}
                    className="w-full min-w-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                  >
                    <option value="all">كل الفترات</option>
                    <option value="today">اليوم</option>
                    <option value="7d">آخر 7 أيام</option>
                    <option value="30d">آخر 30 يوم</option>
                    <option value="this_month">هذا الشهر</option>
                  </select>
                  <select
                    value={historySupplierFilter}
                    onChange={(e) => setHistorySupplierFilter(e.target.value)}
                    className="w-full min-w-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                  >
                    <option value="">كل الموردين</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={historyModelFilter}
                    onChange={(e) => setHistoryModelFilter(e.target.value)}
                    className="w-full min-w-0 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                  >
                    <option value="">كل الموديلات</option>
                    {auditModelOptions.map((code) => (
                      <option key={code} value={code}>
                        {toLatinDigits(code)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <SortBySelect
                      value={historySortBy}
                      onChange={(v) => setHistorySortBy(v as HistorySortKey)}
                      options={HISTORY_SORT_OPTIONS}
                      compact
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setLedgerShowAll((prev) => !prev);
                        setLedgerPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-black transition border cursor-pointer ${
                        ledgerShowAll
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#323438]'
                      }`}
                    >
                      {ledgerShowAll ? 'تفعيل الصفحات (50)' : 'عرض الكل'}
                    </button>
                  </div>
                  {(historySearch || historyMovementFilter !== 'all' || historyPeriodFilter !== 'all' || historySupplierFilter || historyModelFilter) && (
                    <button
                      type="button"
                      onClick={() => {
                        setHistorySearch('');
                        setHistoryMovementFilter('all');
                        setHistoryPeriodFilter('all');
                        setHistorySupplierFilter('');
                        setHistoryModelFilter('');
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-bold cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>مسح الفلاتر</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden shadow-xs">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-start border-collapse">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                      <tr>
                        <th className="px-3.5 py-3 whitespace-nowrap">التاريخ والوقت</th>
                        <th className="px-3.5 py-3 text-center whitespace-nowrap">النوع</th>
                        <th className="px-3.5 py-3 min-w-[160px]">الخامة / اللون</th>
                        <th className="px-3.5 py-3 text-center whitespace-nowrap">الكمية</th>
                        <th className="px-3.5 py-3 text-center whitespace-nowrap">المرجع</th>
                        {canViewFabricPrices() && (
                          <>
                            <th className="px-3.5 py-3 text-center whitespace-nowrap">سعر الوحدة</th>
                            <th className="px-3.5 py-3 text-center whitespace-nowrap">قيمة الحركة</th>
                          </>
                        )}
                        <th className="px-3.5 py-3 min-w-[180px]">ملاحظات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]">
                      {displayedFabricLedgerRows.length > 0 ? (
                        displayedFabricLedgerRows.map((tr) => {
                          const color = fabricColors.find((c) => c.id === tr.color_id);
                          const fab = color ? fabrics.find((f) => f.id === color.fabric_id) : undefined;
                          const isRet = isReturnTransaction(tr);
                          const isAdd = tr.operation === 'add' && !isRet;
                          const isDefect = tr.operation === 'defect';
                          const badgeClass = isDefect
                            ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                            : isRet
                              ? 'bg-sky-100 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
                              : isAdd
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                : 'bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60';
                          const badgeLabel = isDefect
                            ? '⚠️ عيوب قماش'
                            : isRet
                              ? '↩️ مرتجع / استرداد'
                              : isAdd
                                ? '+ وارد / إضافة'
                                : '− منصرف / صرف';
                          const hasSnapshot =
                            tr.unit_price_snapshot !== null && tr.unit_price_snapshot !== undefined;
                          const snapPrice = Number(tr.unit_price_snapshot || 0);
                          const lineVal = Number((snapPrice * Number(tr.amount || 0)).toFixed(2));

                          return (
                            <tr key={tr.id} className="hover:bg-slate-50/90 dark:hover:bg-[#28292c]/70 transition">
                              <td className="px-3.5 py-2.5 text-slate-600 dark:text-[#c4c7c5] font-mono text-[11px] whitespace-nowrap tabular-nums">
                                {toLatinDigits(tr.timestamp)}
                              </td>
                              <td className="px-3.5 py-2.5 text-center whitespace-nowrap">
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${badgeClass}`}>
                                  {badgeLabel}
                                </span>
                              </td>
                              <td className="px-3.5 py-2.5">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="w-4 h-4 rounded-full border border-slate-300 dark:border-[#3c4043] shrink-0"
                                    style={{ backgroundColor: color?.hex_code || '#94a3b8' }}
                                  />
                                  <div className="min-w-0">
                                    <div className="font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                                      {toLatinDigits(color?.color_code || 'غير معروف')}
                                      {color?.color_name ? (
                                        <span className="font-normal text-slate-500 dark:text-[#9aa0a6] ms-1">
                                          ({color.color_name})
                                        </span>
                                      ) : null}
                                    </div>
                                    {fab && (
                                      <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-bold">
                                        {fab.name}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                              <td className="px-3.5 py-2.5 text-center font-mono font-black text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap tabular-nums">
                                {formatFabricQty3(tr.amount)}{' '}
                                <span className="text-[10px] font-sans font-bold text-slate-500 dark:text-[#9aa0a6]">
                                  {fab?.unit || ''}
                                </span>
                              </td>
                              <td className="px-3.5 py-2.5 text-center font-mono font-bold text-indigo-700 dark:text-[#8ab4f8] whitespace-nowrap">
                                {toLatinDigits(tr.model_code_ref || '—')}
                              </td>
                              {canViewFabricPrices() && (
                                <>
                                  <td className="px-3.5 py-2.5 text-center font-mono font-bold text-slate-800 dark:text-[#e3e3e3] whitespace-nowrap tabular-nums">
                                    {hasSnapshot
                                      ? `${toLatinDigits(snapPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))} ج.م`
                                      : '—'}
                                  </td>
                                  <td className="px-3.5 py-2.5 text-center font-mono font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap tabular-nums">
                                    {hasSnapshot
                                      ? `${toLatinDigits(lineVal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))} ج.م`
                                      : '—'}
                                  </td>
                                </>
                              )}
                              <td className="px-3.5 py-2.5 text-slate-600 dark:text-[#c4c7c5]">
                                {toLatinDigits(tr.notes || '—')}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={canViewFabricPrices() ? 8 : 6} className="text-center py-12 text-slate-400 dark:text-[#9aa0a6] font-bold">
                            لا توجد حركات مطابقة للفلاتر المحددة.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {!ledgerShowAll && ledgerTotalPages > 1 && (
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] px-4 py-3 shadow-xs flex flex-wrap items-center justify-between gap-3">
                  <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5] tabular-nums">
                    عرض{' '}
                    <strong className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
                      {toLatinDigits(ledgerRangeStart)}–{toLatinDigits(ledgerRangeEnd)}
                    </strong>{' '}
                    من أصل{' '}
                    <strong className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
                      {toLatinDigits(filteredHistoryTransactions.length)}
                    </strong>{' '}
                    حركة
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safeLedgerPage <= 1}
                      onClick={() => setLedgerPage((p) => Math.max(1, p - 1))}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
                    >
                      <ChevronRight className="w-4 h-4" />
                      <span>السابق</span>
                    </button>
                    <span className="px-3 py-1.5 text-xs font-black font-mono text-slate-800 dark:text-[#e3e3e3] tabular-nums">
                      {toLatinDigits(safeLedgerPage)} / {toLatinDigits(ledgerTotalPages)}
                    </span>
                    <button
                      type="button"
                      disabled={safeLedgerPage >= ledgerTotalPages}
                      onClick={() => setLedgerPage((p) => Math.min(ledgerTotalPages, p + 1))}
                      className="flex items-center gap-1 px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
                    >
                      <span>التالي</span>
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SUB-VIEW 1: DEDICATED FABRIC ALERTS PAGE (صفحة التنبيهات الخاصة بالقماش - Task 1.2) */}
          {fabricSubView === 'alerts' && (
            <div className="bg-gradient-to-b from-amber-50 dark:from-amber-950/40 via-white dark:via-[#1e1f20] to-amber-50/40 dark:to-amber-950/40 rounded-3xl p-6 border-2 border-amber-300 dark:border-amber-800/60 shadow-sm space-y-6 animate-in fade-in duration-150">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-amber-200 dark:border-amber-800/60 pb-5">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500 text-white flex items-center justify-center font-bold shadow-xs shrink-0">
                    <BellRing className="w-6 h-6 animate-bounce" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">
                        صفحة التنبيهات الخاصة بالقماش
                      </h2>
                      <span className="px-3 py-0.5 rounded-full bg-amber-500 text-white font-black text-xs">
                        {lowStockColors.length} أقمشة أقل من ({minThreshold})
                      </span>
                    </div>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-[#c4c7c5] mt-1">
                      اكتب الرقم المطلوب في حقل الإدخال واضغط تأكيد لعرض كل الأقمشة التي تقل كميتها المتاحة عن هذا الرقم.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setFabricSubView('inventory')}
                  className="px-5 py-2.5 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-xs font-bold transition cursor-pointer self-start md:self-auto"
                >
                  ← العودة لعرض بطاقات المخزن
                </button>
              </div>

              {/* Single Input Field for Alert Quantity Threshold + Confirm Button */}
              <form
                onSubmit={handleConfirmAlertThreshold}
                className="bg-amber-100/80 dark:bg-amber-950/50 p-5 rounded-2xl border border-amber-300 dark:border-amber-800/60 flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-4"
              >
                <div className="flex-1 max-w-md">
                  <label className="block text-xs font-black text-amber-950 dark:text-amber-200 mb-1.5 flex items-center gap-1.5">
                    <SlidersHorizontal className="w-4 h-4 text-amber-700 dark:text-amber-300" />
                    <span>حد التنبيه للكمية المتاحة (اعرض الأقمشة التي تقل كميتها عن):</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.001"
                      min="0"
                      value={thresholdInput}
                      onChange={(e) => setThresholdInput(toLatinDigits(e.target.value))}
                      placeholder="اكتب الرقم المطلوب (مثال: 20)..."
                      className="w-full px-4 py-2.5 rounded-xl border-2 border-amber-400 bg-white dark:bg-[#28292c] text-sm font-black text-slate-900 dark:text-[#e3e3e3] focus:ring-2 focus:ring-amber-600 focus:outline-hidden"
                    />
                    <button
                      type="submit"
                      className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs transition shadow-sm shrink-0 cursor-pointer flex items-center gap-1.5"
                    >
                      <Check className="w-4 h-4" />
                      <span>تأكيد الرقم</span>
                    </button>
                  </div>
                </div>

                <div className="text-xs font-bold text-amber-950 dark:text-amber-200 bg-white/90 dark:bg-[#1e1f20]/90 px-4 py-3 rounded-xl border border-amber-200 dark:border-amber-800/60 flex items-center gap-3">
                  <div>
                    <span className="text-slate-500 dark:text-[#9aa0a6] block text-[10px]">الرقم المؤكد حالياً</span>
                    <strong className="text-base font-black text-amber-900 dark:text-amber-200">أقل من {minThreshold} وحدة</strong>
                  </div>
                  <div className="border-s border-amber-200 dark:border-amber-800/60 ps-3">
                    <span className="text-slate-500 dark:text-[#9aa0a6] block text-[10px]">الأقمشة المطابقة</span>
                    <strong className="text-base font-black text-rose-700 dark:text-rose-300">{lowStockColors.length} صنف / لون</strong>
                  </div>
                </div>
              </form>

              {/* Alert Fabrics Grid */}
              {lowStockColors.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {lowStockColors.map((item) => (
                    <div
                      key={item.id}
                      className="bg-white dark:bg-[#1e1f20] p-4 rounded-2xl border-2 border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700 shadow-xs transition flex flex-col justify-between gap-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div
                          onClick={() => {
                            setSelectedFabricId(item.fabric_id);
                            setFabricSubView('inventory');
                          }}
                          className="flex items-center gap-3 cursor-pointer group"
                          title="فتح هذه الخامة في المخزن"
                        >
                          <div
                            className="w-10 h-10 rounded-xl border border-slate-300 dark:border-[#3c4043] shrink-0 shadow-2xs group-hover:scale-105 transition-transform"
                            style={{ backgroundColor: item.hex_code }}
                          />
                          <div>
                            <h4 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] group-hover:text-blue-600 transition">
                              {item.fabricName} - {item.color_code}
                            </h4>
                            <span className="text-xs text-slate-500 dark:text-[#9aa0a6] block">
                              {item.color_name || 'بدون اسم لون'} • <span className="font-mono">{item.hex_code}</span>
                            </span>
                          </div>
                        </div>

                        <span className="px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 font-black text-xs shrink-0">
                          متاح: {item.available} {item.unit}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 bg-slate-50 dark:bg-[#28292c]/80 p-2.5 rounded-xl border border-slate-100 dark:border-[#3c4043] text-xs">
                        <div>
                          <span className="text-slate-400 block text-[10px]">المخزون الفعلي الكلي</span>
                          <strong className="text-slate-800 dark:text-[#e3e3e3] font-black">{item.quantity} {item.unit}</strong>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">المحجوز للتصميم</span>
                          <strong className="text-amber-700 dark:text-amber-300 font-black">{item.reserved_quantity} {item.unit}</strong>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-100 dark:border-[#3c4043] flex items-center justify-between gap-2">
                        {item.supplier ? (
                          <a
                            href={`tel:${item.supplier.phone}`}
                            className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 hover:underline font-bold truncate"
                          >
                            <Phone className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                            <span className="truncate">{item.supplier.name}</span>
                          </a>
                        ) : (
                          <span className="text-xs text-slate-400">مورد غير محدد</span>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            handleOpenReorder({
                              color: item,
                              fabric: item.fabric,
                              supplier: item.supplier,
                              available: item.available
                            })
                          }
                          className="px-3.5 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-xs flex items-center gap-1.5 shadow-2xs transition shrink-0 cursor-pointer"
                        >
                          <ShoppingCart className="w-3.5 h-3.5" />
                          <span>إعادة طلب توريد</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-8 rounded-2xl bg-white dark:bg-[#1e1f20] border border-emerald-200 dark:border-emerald-800/60 text-center space-y-2">
                  <Check className="w-10 h-10 text-emerald-600 dark:text-emerald-400 mx-auto" />
                  <p className="text-base font-black text-emerald-900 dark:text-emerald-200">
                    لا توجد أي أقمشة تقل كميتها المتاحة عن ({minThreshold})!
                  </p>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                    جميع الأقمشة والألوان في المخزن كمياتها المتاحة أكبر من أو تساوي {minThreshold}.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* SUB-VIEW 3: COMPREHENSIVE FABRIC AUDIT (جرد القماش والاستهلاك) */}
          {fabricSubView === 'audit' && (
            <div className="space-y-6 animate-in fade-in duration-150">
              {/* Audit Header + Warehouse Totals */}
              <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-6 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 dark:border-[#3c4043] pb-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                      <ClipboardList className="w-6 h-6" />
                    </div>
                    <div>
                      <h2 className="text-lg sm:text-xl font-black text-slate-900 dark:text-[#e3e3e3]">جرد القماش والاستهلاك</h2>
                      <p className="text-xs text-slate-600 dark:text-[#9aa0a6] mt-0.5 max-w-2xl">
                        مقارنة إجمالي الوارد بالمستهلك الفعلي والمتبقي، مع توزيع الاستهلاك حسب فئة المقاس ونوع
                        الموديل وأكواد الموديلات المستخدمة في كل لون.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handlePrintFabricAudit}
                    className="flex items-center gap-2 px-4 py-2 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-black transition shadow-xs cursor-pointer shrink-0"
                  >
                    <Printer className="w-4 h-4" />
                    <span>🖨️ طباعة تقرير الجرد والاستهلاك</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 mt-4">
                  {[
                    {
                      label: 'إجمالي الوارد',
                      value: filteredAuditTotals.totalReceived,
                      card: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60',
                      cls: 'text-emerald-700 dark:text-emerald-300'
                    },
                    {
                      label: 'إجمالي المستهلك',
                      value: filteredAuditTotals.totalConsumed,
                      card: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60',
                      cls: 'text-rose-700 dark:text-rose-300'
                    },
                    {
                      label: 'عيوب القماش',
                      value: filteredAuditTotals.totalDefect,
                      card: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60',
                      cls: 'text-amber-700 dark:text-amber-300'
                    },
                    {
                      label: 'المتبقي بالمخزن',
                      value: filteredAuditTotals.totalRemaining,
                      card: 'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800/60',
                      cls: 'text-sky-700 dark:text-sky-300'
                    },
                    {
                      label: 'المتاح للتصميم',
                      value: filteredAuditTotals.totalAvailable,
                      card: 'bg-indigo-50 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800/60',
                      cls: 'text-indigo-700 dark:text-indigo-300'
                    }
                  ].map((item) => (
                    <div
                      key={item.label}
                      className={`border rounded-2xl px-3.5 py-2.5 ${item.card}`}
                    >
                      <span className="block text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">{item.label}</span>
                      <strong className={`text-xl font-black font-mono ${item.cls}`}>{item.value}</strong>
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] ms-1">كجم / وحدة</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Search, Filters & Sort for Fabric Usage & Movements */}
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/90 dark:border-[#3c4043] p-4 sm:p-5 shadow-xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Filter className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <h3 className="text-xs sm:text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                      بحث وفلترة توزيع استهلاك القماش والحركات
                    </h3>
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                      {filteredAuditRows.length} لون مطابق
                    </span>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <SortBySelect
                      value={auditSortBy}
                      onChange={(v) => setAuditSortBy(v as AuditSortKey)}
                      options={AUDIT_SORT_OPTIONS}
                    />
                    {hasActiveAuditFilters && (
                      <button
                        type="button"
                        onClick={() => {
                          setAuditSearch('');
                          setAuditMovementFilter('all');
                          setAuditPeriodFilter('all');
                          setAuditDateFrom('');
                          setAuditDateTo('');
                          setAuditSupplierFilter('');
                          setAuditModelFilter('');
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-bold transition cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>إعادة ضبط</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
                  <div className="relative sm:col-span-2 lg:col-span-2">
                    <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder="بحث بكود الموديل، اسم القماش/اللون، المورد، أو ملاحظات الحركة..."
                      className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 text-slate-900 dark:text-[#e3e3e3]"
                    />
                  </div>
                  <select
                    value={auditMovementFilter}
                    onChange={(e) => setAuditMovementFilter(e.target.value as MovementFilterKey)}
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 cursor-pointer"
                  >
                    <option value="all">كل أنواع الحركات</option>
                    <option value="add">توريد / إضافة فقط</option>
                    <option value="deduct">صرف للمقص فقط</option>
                    <option value="return">مرتجع / استرداد فقط</option>
                    <option value="defect">عيوب قماش فقط</option>
                  </select>
                  <select
                    value={auditPeriodFilter}
                    onChange={(e) => setAuditPeriodFilter(e.target.value as PeriodFilterKey)}
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 cursor-pointer"
                  >
                    <option value="all">كل الفترات</option>
                    <option value="today">اليوم</option>
                    <option value="7d">آخر 7 أيام</option>
                    <option value="30d">آخر 30 يوم</option>
                    <option value="this_month">هذا الشهر</option>
                    <option value="custom">فترة مخصصة...</option>
                  </select>
                  <select
                    value={auditSupplierFilter}
                    onChange={(e) => setAuditSupplierFilter(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 cursor-pointer"
                  >
                    <option value="">كل الموردين</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    value={auditModelFilter}
                    onChange={(e) => setAuditModelFilter(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 cursor-pointer min-w-[180px]"
                  >
                    <option value="">كل الموديلات</option>
                    {auditModelOptions.map((code) => (
                      <option key={code} value={code}>
                        موديل {code}
                      </option>
                    ))}
                  </select>

                  {auditPeriodFilter === 'custom' && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <label className="font-bold text-slate-500 dark:text-[#9aa0a6]">من:</label>
                      <input
                        type="date"
                        value={auditDateFrom}
                        onChange={(e) => setAuditDateFrom(e.target.value)}
                        className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3]"
                      />
                      <label className="font-bold text-slate-500 dark:text-[#9aa0a6]">إلى:</label>
                      <input
                        type="date"
                        value={auditDateTo}
                        onChange={(e) => setAuditDateTo(e.target.value)}
                        className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3]"
                      />
                    </div>
                  )}
                </div>
              </div>

              {filteredAuditGroups.length === 0 ? (
                <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] p-12 text-center text-slate-400">
                  <ClipboardList className="w-12 h-12 mx-auto mb-2 text-slate-300" />
                  <p className="font-semibold text-slate-600 dark:text-[#c4c7c5]">
                    {hasActiveAuditFilters
                      ? 'لا توجد ألوان أو حركات مطابقة لفلاتر البحث المحددة.'
                      : 'لا توجد ألوان مسجلة بالمخزن لعرض الجرد.'}
                  </p>
                </div>
              ) : (
                filteredAuditGroups.map((group) => {
                  const groupReceived = roundQty(
                    group.rows.reduce((sum, row) => sum + row.totalReceived, 0)
                  );
                  const groupConsumed = roundQty(
                    group.rows.reduce((sum, row) => sum + row.totalConsumed, 0)
                  );
                  const groupRemaining = roundQty(
                    group.rows.reduce((sum, row) => sum + row.remaining, 0)
                  );

                  return (
                    <div
                      key={group.fabric.id}
                      className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/90 dark:border-[#3c4043] shadow-xs overflow-hidden"
                    >
                      {/* رأس مجموعة الخامة: الإجماليات وعدد الألوان */}
                      <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#28292c]/80 border-b border-slate-200 dark:border-[#3c4043] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                          <h3 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3]">{group.fabric.name}</h3>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]">
                            {group.rows.length} لون • الوحدة: {group.fabric.unit}
                          </span>
                        </div>
                        <div className="flex items-center gap-4 text-[11px] font-black">
                          <span className="text-emerald-700 dark:text-emerald-300">وارد: {groupReceived}</span>
                          <span className="text-rose-700 dark:text-rose-300">مستهلك: {groupConsumed}</span>
                          <span className="text-blue-700 dark:text-blue-300">متبقي: {groupRemaining}</span>
                        </div>
                      </div>

                      <div className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                        {group.rows.map((row) => (
                          <div key={row.colorId} className="p-4 sm:p-5 space-y-3">
                            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                              <div className="flex items-center gap-2.5 min-w-0">
                                <span
                                  className="w-9 h-9 rounded-xl border border-slate-300 dark:border-[#3c4043] shrink-0 shadow-2xs"
                                  style={{ backgroundColor: row.hexCode }}
                                  title={row.hexCode}
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <strong className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                                      {row.colorCode}
                                    </strong>
                                    {row.colorName && (
                                      <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">({row.colorName})</span>
                                    )}
                                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-100 dark:border-indigo-800/60">
                                      <Tag className="w-3 h-3" />
                                      {row.supplierName}
                                    </span>
                                  </div>
                                  <span className="block text-[10px] font-mono text-slate-400 mt-0.5">
                                    {row.hexCode}
                                  </span>
                                </div>
                              </div>

                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                                <AuditStatCard
                                  label="إجمالي الوارد"
                                  value={row.totalReceived}
                                  unit={group.fabric.unit}
                                  tone="emerald"
                                />
                                <AuditStatCard
                                  label="إجمالي المستهلك"
                                  value={row.totalConsumed}
                                  unit={group.fabric.unit}
                                  tone="rose"
                                />
                                <AuditStatCard
                                  label="عيوب القماش"
                                  value={row.totalDefect}
                                  unit={group.fabric.unit}
                                  tone="amber"
                                />
                                <AuditStatCard
                                  label="المتبقي الفعلي"
                                  value={row.remaining}
                                  unit={group.fabric.unit}
                                  tone="sky"
                                />
                                <AuditStatCard
                                  label="المتاح بعد الحجز"
                                  value={row.available}
                                  unit={group.fabric.unit}
                                  tone="slate"
                                />
                              </div>
                            </div>

                            {/* Consumption Breakdown */}
                            {row.totalConsumed > 0 ? (
                              <div className="space-y-2.5 bg-slate-50/70 dark:bg-[#28292c] border border-slate-100 dark:border-[#3c4043] rounded-2xl p-3">
                                <AuditBreakdownChips
                                  label="توزيع الاستهلاك حسب فئة المقاس"
                                  icon={<Ruler className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />}
                                  items={row.sizeBreakdown}
                                  unit={group.fabric.unit}
                                  tone="blue"
                                />
                                <AuditBreakdownChips
                                  label="توزيع الاستهلاك حسب نوع الموديل"
                                  icon={<Shirt className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />}
                                  items={row.typeBreakdown}
                                  unit={group.fabric.unit}
                                  tone="violet"
                                />
                                <div className="space-y-1.5">
                                  <span className="text-[11px] font-black text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1.5">
                                    <Scissors className="w-3.5 h-3.5 text-slate-500 dark:text-[#9aa0a6]" />
                                    الموديلات المستهلكة لهذا اللون (الكمية لكل موديل)
                                  </span>
                                  {row.modelUsage.length > 0 ? (
                                    <div className="flex flex-wrap gap-1.5">
                                      {row.modelUsage.map((mu) => (
                                        <button
                                          key={`${row.colorId}-${mu.code}`}
                                          type="button"
                                          onClick={() => setAuditModelFilter(auditModelFilter === mu.code ? '' : mu.code)}
                                          title="اضغط للفلترة بهذا الموديل"
                                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-bold transition cursor-pointer ${
                                            auditModelFilter.toUpperCase() === mu.code.toUpperCase()
                                              ? 'bg-indigo-600 text-white border-indigo-600'
                                              : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:border-indigo-400 dark:hover:border-indigo-700'
                                          }`}
                                        >
                                          <Boxes className="w-3 h-3 opacity-70" />
                                          <span className="font-mono">{mu.code}</span>
                                          <span className="font-mono font-black">
                                            ({mu.quantity} {group.fabric.unit})
                                          </span>
                                        </button>
                                      ))}
                                    </div>
                                  ) : row.modelCodes.length > 0 ? (
                                    <div className="flex flex-wrap gap-1.5">
                                      {row.modelCodes.map((code) => (
                                        <span
                                          key={`${row.colorId}-${code}`}
                                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] font-mono"
                                        >
                                          <Boxes className="w-3 h-3 text-slate-400" />
                                          {code}
                                        </span>
                                      ))}
                                    </div>
                                  ) : (
                                    <span className="text-[11px] text-slate-400 font-semibold">
                                      لا توجد أكواد موديلات مرتبطة
                                    </span>
                                  )}
                                </div>
                                {row.unlinkedConsumed > 0 && (
                                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                                    <AlertTriangle className="w-3 h-3" />
                                    استهلاك غير مرتبط بموديل: {row.unlinkedConsumed} {group.fabric.unit}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-400">
                                <Scissors className="w-3.5 h-3.5" />
                                لا يوجد استهلاك مسجل على هذا اللون حتى الآن
                              </span>
                            )}

                            {/* Expandable matching movements breakdown for this color */}
                            {row.matchedTransactions.length > 0 && (
                              <div className="pt-1">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedAuditMovements((prev) => ({
                                      ...prev,
                                      [row.colorId]: !prev[row.colorId]
                                    }))
                                  }
                                  className="inline-flex items-center gap-1.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300 hover:text-indigo-900 dark:hover:text-indigo-300 cursor-pointer"
                                >
                                  <History className="w-3.5 h-3.5" />
                                  <span>
                                    {expandedAuditMovements[row.colorId]
                                      ? `إخفاء سجل الحركات (${row.matchedTransactions.length})`
                                      : `عرض سجل الحركات (${row.matchedTransactions.length} حركة)`}
                                  </span>
                                </button>
                                {expandedAuditMovements[row.colorId] && (
                                  <div className="mt-2 rounded-xl border border-slate-200 dark:border-[#3c4043] overflow-x-auto">
                                    <table className="w-full text-[11px] text-start">
                                      <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                                        <tr>
                                          <th className="px-3 py-2">التاريخ</th>
                                          <th className="px-3 py-2">النوع</th>
                                          <th className="px-3 py-2">الكمية</th>
                                          <th className="px-3 py-2">الموديل</th>
                                          <th className="px-3 py-2">ملاحظات</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                                        {row.matchedTransactions.map((tr) => {
                                          const isRet = isReturnTransaction(tr);
                                          const isDef = tr.operation === 'defect';
                                          const isAdd = tr.operation === 'add' && !isRet;
                                          return (
                                            <tr key={tr.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                                              <td className="px-3 py-1.5 font-mono text-slate-500 dark:text-[#9aa0a6]">{tr.timestamp}</td>
                                              <td className="px-3 py-1.5">
                                                <span
                                                  className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                                                    isDef
                                                      ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
                                                      : isRet
                                                      ? 'bg-sky-100 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                                                      : isAdd
                                                      ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                                                      : 'bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300'
                                                  }`}
                                                >
                                                  {isDef ? 'عيوب قماش' : isRet ? 'مرتجع' : isAdd ? '+ توريد' : '- صرف'}
                                                </span>
                                              </td>
                                              <td className="px-3 py-1.5 font-mono font-black text-slate-800 dark:text-[#e3e3e3]">
                                                {tr.amount} {group.fabric.unit}
                                              </td>
                                              <td className="px-3 py-1.5 font-bold text-indigo-700 dark:text-indigo-300 font-mono">
                                                {tr.model_code_ref || '—'}
                                              </td>
                                              <td className="px-3 py-1.5 text-slate-500 dark:text-[#9aa0a6] max-w-xs truncate">
                                                {tr.notes || '—'}
                                              </td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* SUB-VIEW 2: MAIN FABRIC INVENTORY & ADVANCED FILTERS */}
          {fabricSubView === 'inventory' && (
            <>
              {/* Advanced Search & Filters Bar (Task 1.1) */}
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-5 border border-slate-200/90 dark:border-[#3c4043] shadow-xs space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-[#3c4043] pb-3">
                  <div className="flex items-center gap-2">
                    <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400">
                      <Filter className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3]">
                        فلاتر البحث المتقدمة في مخزن القماش
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                        ابحث باللون (اسم اللون، كود اللون، أو Hex Code) أو باسم الخامة أو اسم المورد، وفلتر حسب المورد أو حسب الكمية المتاحة
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <SortBySelect
                      value={inventorySortBy}
                      onChange={(v) => setInventorySortBy(v as InventorySortKey)}
                      options={INVENTORY_SORT_OPTIONS}
                      compact
                    />
                    <ViewModeToggle value={viewMode} onChange={setViewMode} size="sm" />
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-[#e3e3e3] cursor-pointer bg-slate-50 dark:bg-[#28292c]/80 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-[#3c4043]">
                      <input
                        type="checkbox"
                        checked={searchAllFabrics || currentFabricId === 'all'}
                        disabled={currentFabricId === 'all'}
                        onChange={(e) => setSearchAllFabrics(e.target.checked)}
                        className="rounded text-blue-600 dark:text-blue-400 focus:ring-blue-500"
                      />
                      <span>البحث في جميع الخامات</span>
                    </label>

                    {hasActiveAdvancedFilters && (
                      <button
                        type="button"
                        onClick={handleClearAdvancedFilters}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-bold transition cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>إلغاء الفلاتر</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  {/* Filter 1: Search by Color Name, Color Code, or Hex Code (now the widest, most prominent bar) */}
                  <div className="lg:col-span-2">
                    <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5 flex items-center gap-1.5">
                      <Palette className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      <span>فلتر البحث باللون (اسم اللون / كود اللون / Hex Code / اسم الخامة / اسم المورد):</span>
                    </label>
                    <div className="relative flex items-center gap-2">
                      <div className="relative flex-grow">
                        <input
                          type="text"
                          value={colorSearchFilter}
                          onChange={(e) => setColorSearchFilter(e.target.value)}
                          placeholder="اكتب اسم اللون (مثال: أسود، كحلي) أو الكود (C-101) أو Hex (#3b82f6) أو اسم المورد..."
                          className="w-full ps-11 pe-9 py-3 rounded-2xl border-2 border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-semibold text-slate-800 dark:text-[#e3e3e3] shadow-xs placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:border-blue-400 focus:ring-2 focus:ring-blue-500/40 focus:outline-hidden"
                        />
                        <Search className="w-5 h-5 text-blue-500 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        {colorSearchFilter && (
                          <button
                            type="button"
                            onClick={() => setColorSearchFilter('')}
                            className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      <input
                        type="color"
                        value={
                          /^#[0-9A-Fa-f]{6}$/.test(colorSearchFilter.trim())
                            ? colorSearchFilter.trim()
                            : '#3b82f6'
                        }
                        onChange={(e) => setColorSearchFilter(e.target.value)}
                        title="اختر درجة اللون للبحث بـ Hex Code"
                        className="w-12 h-12 p-1 rounded-2xl border-2 border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] cursor-pointer shrink-0 shadow-xs text-slate-900 dark:text-[#e3e3e3]"
                      />
                    </div>
                  </div>

                  {/* Filter 2: Available Quantity Less Than User-Specified Number */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5 flex items-center gap-1.5">
                      <SlidersHorizontal className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>فلتر الأقمشة التي كميتها المتاحة أقل من رقم محدد:</span>
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        step="0.001"
                        min="0"
                        value={maxAvailableQtyFilter}
                        onChange={(e) => setMaxAvailableQtyFilter(toLatinDigits(e.target.value))}
                        placeholder="مثال: 50"
                        className="w-full px-4 py-3 rounded-2xl border-2 border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-bold text-slate-800 dark:text-[#e3e3e3] shadow-xs placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:border-amber-400 focus:ring-2 focus:ring-amber-500/40 focus:outline-hidden pe-10"
                      />
                      {maxAvailableQtyFilter && (
                        <button
                          type="button"
                          onClick={() => setMaxAvailableQtyFilter('')}
                          className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Filter 3: Supplier (المورد) */}
                  <div>
                    <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1.5 flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>فلتر حسب المورد:</span>
                    </label>
                    <div className="relative">
                      <select
                        value={supplierFilter}
                        onChange={(e) => setSupplierFilter(e.target.value)}
                        className="w-full appearance-none px-4 py-3 rounded-2xl border-2 border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-sm font-bold text-slate-800 dark:text-[#e3e3e3] shadow-xs focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/40 focus:outline-hidden pe-10 cursor-pointer"
                      >
                        <option value="">كل الموردين</option>
                        {suppliers.map((supplier) => (
                          <option key={supplier.id} value={supplier.id}>
                            {supplier.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="w-4 h-4 text-slate-400 absolute end-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>
                </div>

                {hasActiveAdvancedFilters && (
                  <div className="flex items-center justify-between bg-blue-50/80 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 px-4 py-2 rounded-xl text-xs font-bold text-blue-900 dark:text-blue-200 gap-3 flex-wrap">
                    <span>
                      نتائج الفلترة الحالية: تم العثور على ({filteredColorsForDisplay.length}) لون/قماش مطابق
                    </span>
                    <span className="flex items-center gap-3 text-[11px] text-blue-700 dark:text-blue-300">
                      {selectedSupplierOption && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-indigo-200 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-300">
                          <Tag className="w-3 h-3" />
                          المورد: {selectedSupplierOption.name}
                        </span>
                      )}
                      <span>
                        {currentFabricId === 'all' || searchAllFabrics
                          ? 'نطاق البحث: جميع الخامات بالمخزن'
                          : `نطاق البحث: خامة ${selectedFabric?.name || ''}`}
                      </span>
                    </span>
                  </div>
                )}
              </div>

              {/* Main Content Layout */}
              <div className="flex flex-col lg:flex-row gap-6 items-start">
                {/* Main Warehouse Area */}
                <div className="flex-1 min-w-0 space-y-6 w-full">
                  {/* Selected Fabric Header Card */}
                  {currentFabricId === 'all' || (hasActiveAdvancedFilters && searchAllFabrics) ? (
                    <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-3">
                          <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">
                            عرض شامل لألوان الأقمشة بالمخزن
                          </h2>
                          <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043]">
                            {fabrics.length} خامات
                          </span>
                        </div>
                        <p className="text-slate-500 dark:text-[#9aa0a6] text-xs sm:text-sm mt-1">
                          يتم عرض الألوان عبر كافة خامات المصنع {hasActiveAdvancedFilters ? 'حسب فلاتر البحث المحددة' : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-4 text-xs font-bold text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c]/80 px-4 py-2.5 rounded-2xl border border-slate-200 dark:border-[#3c4043]">
                        <div>
                          <span className="text-slate-400 block text-[10px]">الألوان المعروضة</span>
                          <span className="text-base text-slate-900 dark:text-[#e3e3e3] font-extrabold">
                            {filteredColorsForDisplay.length}
                          </span>
                        </div>
                        <div className="border-s border-slate-200 dark:border-[#3c4043] ps-4">
                          <span className="text-slate-400 block text-[10px]">إجمالي الرصيد الفعلي</span>
                          <span className="text-base text-blue-600 dark:text-blue-400 font-extrabold">
                            {filteredColorsForDisplay.reduce((sum, c) => sum + c.quantity, 0).toFixed(1)}
                          </span>
                        </div>
                        <div className="border-s border-slate-200 dark:border-[#3c4043] ps-4">
                          <span className="text-slate-400 block text-[10px]">المحجوز للتصميم</span>
                          <span className="text-base text-amber-600 dark:text-amber-400 font-extrabold">
                            {filteredColorsForDisplay.reduce((sum, c) => sum + c.reserved_quantity, 0).toFixed(1)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : selectedFabric ? (
                    <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs flex flex-wrap items-center justify-between gap-4">
                      <div className="min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">{selectedFabric.name}</h2>
                          <span className="px-3 py-1 rounded-full text-xs font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                            الوحدة: {selectedFabric.unit}
                          </span>
                          {canEdit ? (
                            <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-50/80 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-200 border border-indigo-200 dark:border-indigo-800/60">
                              <span className="text-[11px] font-black shrink-0">الاستخدام الغالب:</span>
                              <select
                                value={selectedFabric.intended_part || 'all'}
                                onChange={(e) =>
                                  void updateFabricDetails(selectedFabric.id, {
                                    intended_part: e.target.value as FabricIntendedPart
                                  })
                                }
                                aria-label="الاستخدام الغالب للخامة"
                                className="bg-transparent text-xs font-black text-indigo-900 dark:text-indigo-200 focus:outline-hidden cursor-pointer"
                              >
                                {(Object.keys(FABRIC_INTENDED_PART_LABELS) as FabricIntendedPart[]).map((key) => (
                                  <option key={key} value={key} className="bg-white dark:bg-[#1e1f20] text-slate-900 dark:text-[#e3e3e3]">
                                    {INTENDED_PART_BADGE_SHORT[key].emoji} {FABRIC_INTENDED_PART_LABELS[key]}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : (
                            <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043]">
                              {INTENDED_PART_BADGE_SHORT[(selectedFabric.intended_part || 'all') as FabricIntendedPart].emoji}{' '}
                              {FABRIC_INTENDED_PART_LABELS[(selectedFabric.intended_part || 'all') as FabricIntendedPart]}
                            </span>
                          )}
                        </div>
                        {selectedFabric.description && (
                          <p className="text-slate-500 dark:text-[#9aa0a6] text-sm">{selectedFabric.description}</p>
                        )}
                      </div>

                      <div className="flex items-center gap-4 text-xs font-bold text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c]/80 px-4 py-2.5 rounded-2xl border border-slate-200 dark:border-[#3c4043]">
                        <div>
                          <span className="text-slate-400 block text-[10px]">عدد الألوان المسجلة</span>
                          <span className="text-base text-slate-900 dark:text-[#e3e3e3] font-extrabold">{colorsForSelected.length}</span>
                        </div>
                        <div className="border-s border-slate-200 dark:border-[#3c4043] ps-4">
                          <span className="text-slate-400 block text-[10px]">إجمالي الرصيد الفعلي</span>
                          <span className="text-base text-blue-600 dark:text-blue-400 font-extrabold">
                            {colorsForSelected.reduce((sum, c) => sum + c.quantity, 0).toFixed(1)}{' '}
                            {selectedFabric.unit}
                          </span>
                        </div>
                        <div className="border-s border-slate-200 dark:border-[#3c4043] ps-4">
                          <span className="text-slate-400 block text-[10px]">المحجوز للتصميم</span>
                          <span className="text-base text-amber-600 dark:text-amber-400 font-extrabold">
                            {colorsForSelected.reduce((sum, c) => sum + c.reserved_quantity, 0).toFixed(1)}{' '}
                            {selectedFabric.unit}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-8 text-center text-slate-500 dark:text-[#9aa0a6] border border-slate-200 dark:border-[#3c4043]">
                      لم يتم تسجيل أي خامات بالمخزن بعد.
                    </div>
                  )}

                  {/* Fabric Colors Display: Cards Grid OR Executive Compact Table (No Pagination) */}
                  {viewMode === 'table' ? (
                    <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden shadow-xs">
                      {filteredColorsForDisplay.length === 0 && emptyMatchingFabrics.length === 0 ? (
                        <div className="py-12 text-center p-6 text-slate-400 dark:text-[#9aa0a6]">
                          <Package className="w-12 h-12 mx-auto mb-2 text-slate-300 dark:text-[#5f6368]" />
                          {hasActiveAdvancedFilters ? (
                            <>
                              <p className="font-semibold text-slate-600 dark:text-[#c4c7c5]">
                                لا توجد أقمشة أو ألوان مطابقة لفلاتر البحث المحددة.
                              </p>
                              <button
                                type="button"
                                onClick={handleClearAdvancedFilters}
                                className="mt-3 px-4 py-2 rounded-full bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 transition cursor-pointer"
                              >
                                إعادة ضبط الفلاتر
                              </button>
                            </>
                          ) : (
                            <p className="font-semibold text-slate-600 dark:text-[#c4c7c5]">
                              لا توجد ألوان مسجلة لهذه الخامة حالياً.
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs text-start border-collapse">
                            <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-black">
                              <tr>
                                <th className="py-3 px-3 text-start min-w-[200px]">الخامة</th>
                                <th className="py-3 px-3 text-start min-w-[160px]">اللون</th>
                                <th className="py-3 px-3 text-center whitespace-nowrap">الرصيد الفعلي</th>
                                <th className="py-3 px-3 text-center whitespace-nowrap">المحجوز للتصميم</th>
                                <th className="py-3 px-3 text-center whitespace-nowrap">المتاح للتصميم</th>
                                <th className="py-3 px-3 text-center whitespace-nowrap">الحالة</th>
                                {canViewFabricPrices() && (
                                  <>
                                    <th className="py-3 px-3 text-center whitespace-nowrap">سعر الوحدة</th>
                                    <th className="py-3 px-3 text-center whitespace-nowrap">إجمالي القيمة</th>
                                  </>
                                )}
                                <th className="py-3 px-3 text-center whitespace-nowrap">الإجراءات</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]">
                              {filteredColorsForDisplay.map((color) => {
                                const colorFabric =
                                  fabrics.find((f) => f.id === color.fabric_id) ||
                                  selectedFabric ||
                                  ({ id: color.fabric_id, name: 'خامة', unit: 'كيلو', description: '' } as Fabric);
                                const availableQty = Number((color.quantity - color.reserved_quantity).toFixed(3));
                                const isLow = availableQty <= minThreshold;
                                const resolvedSupplier = resolveColorSupplier(color);
                                const currentSupplier =
                                  suppliers.find(
                                    (s) =>
                                      (Boolean(resolvedSupplier?.id) && s.id === resolvedSupplier?.id) ||
                                      (Boolean(resolvedSupplier?.name) &&
                                        s.name.trim().toLowerCase() ===
                                          (resolvedSupplier?.name || '').trim().toLowerCase())
                                  ) || undefined;
                                const unitPrice = Number(color.price_per_unit || 0);
                                const totalValue = Number((unitPrice * Number(color.quantity || 0)).toFixed(2));

                                return (
                                  <tr
                                    key={color.id}
                                    className={`transition hover:bg-slate-50/90 dark:hover:bg-[#28292c]/70 ${
                                      isLow ? 'bg-amber-50/30 dark:bg-amber-950/15' : ''
                                    }`}
                                  >
                                    {/* Fabric Column: 36x36 Image + Name + Supplier + "+ لون" Quick Button */}
                                    <td className="py-2.5 px-3">
                                      <div className="flex items-center gap-2.5 min-w-0">
                                        <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shrink-0">
                                          <ZoomableImage
                                            src={colorFabric.image}
                                            thumbSrc={colorFabric.image_thumb}
                                            alt={colorFabric.name}
                                            placeholderVariant="accessory"
                                            className="w-9 h-9 object-contain bg-white dark:bg-[#1e1f20] p-0.5"
                                          />
                                        </div>
                                        <div className="min-w-0 flex-1">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="font-extrabold text-slate-900 dark:text-[#e3e3e3] truncate">
                                              {colorFabric.name}
                                            </span>
                                            {canEdit && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setAddForm((prev) => ({
                                                    ...prev,
                                                    fabricId: colorFabric.id,
                                                    newFabricName: ''
                                                  }));
                                                  setShowAddModal(true);
                                                }}
                                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-[#28292c] hover:bg-indigo-100 dark:hover:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043] text-[10px] font-black transition cursor-pointer shrink-0"
                                                title={`إضافة لون جديد على خامة ${colorFabric.name}`}
                                              >
                                                <Plus className="w-2.5 h-2.5" />
                                                <span>لون</span>
                                              </button>
                                            )}
                                          </div>
                                          <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                            <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] truncate">
                                              {resolvedSupplier?.name || 'مورد غير محدد'}
                                            </span>
                                            {canEdit ? (
                                              <select
                                                value={colorFabric.intended_part || 'all'}
                                                onChange={(e) =>
                                                  void updateFabricDetails(colorFabric.id, {
                                                    intended_part: e.target.value as FabricIntendedPart
                                                  })
                                                }
                                                title="تصنيف الاستخدام الغالب للخامة"
                                                aria-label={`تصنيف خامة ${colorFabric.name}`}
                                                className="px-1.5 py-0.5 rounded-md text-[9.5px] font-black border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] hover:border-indigo-400 cursor-pointer focus:outline-hidden"
                                              >
                                                {(Object.keys(FABRIC_INTENDED_PART_LABELS) as FabricIntendedPart[]).map((partKey) => (
                                                  <option key={partKey} value={partKey}>
                                                    {INTENDED_PART_BADGE_SHORT[partKey].emoji} {INTENDED_PART_BADGE_SHORT[partKey].label}
                                                  </option>
                                                ))}
                                              </select>
                                            ) : (
                                              colorFabric.intended_part &&
                                              colorFabric.intended_part !== 'all' && (
                                                <span className="px-1.5 py-0.5 rounded-md text-[9.5px] font-black bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60">
                                                  {INTENDED_PART_BADGE_SHORT[colorFabric.intended_part].emoji}{' '}
                                                  {INTENDED_PART_BADGE_SHORT[colorFabric.intended_part].label}
                                                </span>
                                              )
                                            )}
                                          </div>
                                        </div>
                                      </div>
                                    </td>

                                    {/* Color Swatch + Code + Name */}
                                    <td className="py-2.5 px-3">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span
                                          className="w-6 h-6 rounded-full border-2 border-white dark:border-[#3c4043] ring-1 ring-slate-300 dark:ring-[#5f6368] shrink-0 shadow-2xs"
                                          style={{ backgroundColor: color.hex_code || '#94a3b8' }}
                                          title={color.hex_code || ''}
                                        />
                                        <div className="min-w-0">
                                          <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3] block leading-tight">
                                            {toLatinDigits(color.color_code)}
                                          </span>
                                          <span className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6] block truncate">
                                            {color.color_name || 'بدون اسم لون'}
                                          </span>
                                        </div>
                                      </div>
                                    </td>

                                    {/* Actual Quantity */}
                                    <td className="py-2.5 px-3 text-center font-mono font-black text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap tabular-nums">
                                      {formatFabricQty3(color.quantity)}{' '}
                                      <span className="text-[10px] font-sans font-bold text-slate-500 dark:text-[#9aa0a6]">
                                        {colorFabric.unit || 'كيلو'}
                                      </span>
                                    </td>

                                    {/* Reserved */}
                                    <td className="py-2.5 px-3 text-center font-mono font-bold text-amber-700 dark:text-amber-300 whitespace-nowrap tabular-nums">
                                      {formatFabricQty3(color.reserved_quantity)}
                                    </td>

                                    {/* Available */}
                                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                      <span
                                        className={`inline-flex items-center px-2 py-0.5 rounded-lg font-mono font-black tabular-nums ${
                                          isLow
                                            ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60'
                                            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                                        }`}
                                      >
                                        {formatFabricQty3(availableQty)}
                                      </span>
                                    </td>

                                    {/* Status */}
                                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                      {isLow ? (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60">
                                          <AlertTriangle className="w-3 h-3 shrink-0" />
                                          <span>رصيد منخفض</span>
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50">
                                          متوفر
                                        </span>
                                      )}
                                    </td>

                                    {/* Optional Prices */}
                                    {canViewFabricPrices() && (
                                      <>
                                        <td className="py-2.5 px-3 text-center font-mono font-bold text-slate-800 dark:text-[#e3e3e3] whitespace-nowrap tabular-nums">
                                          {toLatinDigits(unitPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))} ج.م
                                        </td>
                                        <td className="py-2.5 px-3 text-center font-mono font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap tabular-nums">
                                          {toLatinDigits(totalValue.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))} ج.م
                                        </td>
                                      </>
                                    )}

                                    {/* Actions */}
                                    <td className="py-2.5 px-3 whitespace-nowrap">
                                      <div className="flex items-center justify-center gap-1">
                                        {canEdit && (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => handleOpenTransaction(color.id, 'add')}
                                              className="px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black transition cursor-pointer"
                                              title="تسجيل وارد / إضافة للرصيد"
                                            >
                                              + وارد
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleOpenTransaction(color.id, 'deduct')}
                                              className="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black transition cursor-pointer"
                                              title="تسجيل صرف / خصم من الرصيد"
                                            >
                                              - صرف
                                            </button>
                                          </>
                                        )}
                                        {canCycleCount && (
                                          <button
                                            type="button"
                                            onClick={() => openCycleCountModal(color.id)}
                                            className="p-1.5 rounded-lg bg-white dark:bg-[#28292c] hover:bg-emerald-50 dark:hover:bg-[#323438] text-emerald-700 dark:text-emerald-400 border border-slate-200 dark:border-[#3c4043] transition cursor-pointer"
                                            title="جرد فعلي بالميزان لهذا اللون"
                                          >
                                            <Scale className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            handleOpenReorder({
                                              color,
                                              fabric: colorFabric,
                                              supplier: currentSupplier,
                                              available: availableQty
                                            })
                                          }
                                          className={`p-1.5 rounded-lg text-white transition cursor-pointer ${
                                            canSendWhatsApp()
                                              ? 'bg-emerald-600 hover:bg-emerald-700'
                                              : 'bg-amber-500 hover:bg-amber-600'
                                          }`}
                                          title={canSendWhatsApp() ? 'طلب توريد / واتساب للمورد' : 'إعادة طلب توريد'}
                                        >
                                          {canSendWhatsApp() ? (
                                            <MessageCircle className="w-3.5 h-3.5" />
                                          ) : (
                                            <ShoppingCart className="w-3.5 h-3.5" />
                                          )}
                                        </button>
                                        {canEdit && (
                                          <button
                                            type="button"
                                            onClick={() => handleOpenEditColor(color)}
                                            className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] transition cursor-pointer"
                                            title="تعديل بيانات اللون"
                                          >
                                            <Pencil className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                      </div>
                                    </td>
                                  </tr>
                                );
                              })}

                              {/* Edge Case: Fabrics with 0 registered colors still appear cleanly */}
                              {emptyMatchingFabrics.map((emptyFabric) => {
                                const emptySup = suppliers.find((s) => s.id === emptyFabric.supplier_id);
                                return (
                                  <tr
                                    key={`empty-fabric-${emptyFabric.id}`}
                                    className="bg-slate-50/60 dark:bg-[#28292c]/40 hover:bg-slate-100/70 dark:hover:bg-[#28292c]/70 transition"
                                  >
                                    <td className="py-2.5 px-3">
                                      <div className="flex items-center gap-2.5">
                                        <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shrink-0">
                                          <ZoomableImage
                                            src={emptyFabric.image}
                                            thumbSrc={emptyFabric.image_thumb}
                                            alt={emptyFabric.name}
                                            placeholderVariant="accessory"
                                            className="w-9 h-9 object-contain bg-white dark:bg-[#1e1f20] p-0.5"
                                          />
                                        </div>
                                        <div className="min-w-0">
                                          <span className="font-extrabold text-slate-900 dark:text-[#e3e3e3] block truncate">
                                            {emptyFabric.name}
                                          </span>
                                          <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                            {emptySup?.name || 'مورد غير محدد'} • {emptyFabric.unit}
                                          </span>
                                        </div>
                                      </div>
                                    </td>
                                    <td
                                      colSpan={canViewFabricPrices() ? 7 : 5}
                                      className="py-2.5 px-3 text-slate-500 dark:text-[#9aa0a6] italic font-bold"
                                    >
                                      بدون ألوان مسجلة بعد
                                    </td>
                                    <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                      {canEdit && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setAddForm((prev) => ({
                                              ...prev,
                                              fabricId: emptyFabric.id,
                                              newFabricName: ''
                                            }));
                                            setShowAddModal(true);
                                          }}
                                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-extrabold transition cursor-pointer"
                                        >
                                          <Plus className="w-3.5 h-3.5" />
                                          <span>إضافة لون</span>
                                        </button>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-6">
                    {filteredColorsForDisplay.length > 0 ? (
                      filteredColorsForDisplay.map((color) => {
                        const colorFabric =
                          fabrics.find((f) => f.id === color.fabric_id) ||
                          selectedFabric ||
                          ({ id: color.fabric_id, name: 'خامة', unit: 'كيلو' } as Fabric);
                        const availableQty = Number((color.quantity - color.reserved_quantity).toFixed(3));
                        const isLow = availableQty < minThreshold;
                        const resolvedSupplier = resolveColorSupplier(color);
                        const currentSupplier =
                          suppliers.find(
                            (s) =>
                              (Boolean(resolvedSupplier?.id) && s.id === resolvedSupplier?.id) ||
                              (Boolean(resolvedSupplier?.name) &&
                                s.name.trim().toLowerCase() ===
                                  (resolvedSupplier?.name || '').trim().toLowerCase())
                          ) || undefined;

                        return (
                          <div
                            key={color.id}
                            className={`rounded-3xl transition overflow-hidden text-center flex flex-col justify-between relative ${
                              isLow
                                ? 'bg-white dark:bg-[#1e1f20] border-2 border-amber-300 dark:border-amber-800/60 border-s-8 border-s-amber-500 shadow-md hover:shadow-lg ring-2 ring-amber-400/20'
                                : 'bg-white dark:bg-[#1e1f20] border border-slate-200/80 dark:border-[#3c4043] shadow-xs hover:shadow-md'
                            }`}
                          >
                            {/* Visual Warning Banner on Card Top */}
                            {isLow && (
                              <div className="bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border-b border-amber-200 dark:border-amber-800/60 font-extrabold px-3 py-1.5 text-xs flex items-center justify-between shadow-2xs">
                                <span className="flex items-center gap-1.5">
                                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                  <span>تحذير: رصيد منخفض ({availableQty} {colorFabric?.unit})</span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleOpenReorder({
                                      color,
                                      fabric: colorFabric,
                                      supplier: currentSupplier,
                                      available: availableQty
                                    })
                                  }
                                  className="bg-amber-500 hover:bg-amber-600 text-white text-[10px] font-black px-2.5 py-0.5 rounded-full transition cursor-pointer"
                                >
                                  طلب
                                </button>
                              </div>
                            )}

                            {/* Color Swatch Header */}
                            <div
                              className="h-28 w-full border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-center relative shadow-inner"
                              style={{ backgroundColor: color.hex_code || '#f1f5f9' }}
                            >
                              <span className="bg-black/40 backdrop-blur-xs text-white text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full">
                                {color.hex_code || '#N/A'}
                              </span>
                              {(currentFabricId === 'all' || (hasActiveAdvancedFilters && searchAllFabrics)) && (
                                <span className="absolute top-2.5 start-2.5 bg-white/90 dark:bg-[#1e1f20]/90 text-slate-900 dark:text-[#e3e3e3] text-[10px] font-black px-2.5 py-0.5 rounded-full shadow-2xs">
                                  {colorFabric?.name}
                                </span>
                              )}
                              {(canCycleCount || canEdit) && (
                                <div className="absolute top-2 end-2 flex items-center gap-1.5">
                                  {canCycleCount && (
                                    <button
                                      type="button"
                                      onClick={() => openCycleCountModal(color.id)}
                                      className="w-7 h-7 rounded-full bg-white/90 dark:bg-[#1e1f20]/90 hover:bg-emerald-50 dark:hover:bg-[#28292c] text-emerald-700 dark:text-emerald-400 shadow-sm flex items-center justify-center transition cursor-pointer"
                                      title="جرد فعلي بالميزان لهذا اللون"
                                      aria-label={`جرد فعلي بالميزان للون ${color.color_code}`}
                                    >
                                      <Scale className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {canEdit && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenEditColor(color)}
                                      className="w-7 h-7 rounded-full bg-white/90 dark:bg-[#1e1f20]/90 hover:bg-white dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] shadow-sm flex items-center justify-center transition cursor-pointer"
                                      title="تعديل بيانات اللون (الكود / الاسم / الدرجة / السعر)"
                                      aria-label={`تعديل بيانات اللون ${color.color_code}`}
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Card Body */}
                            <div className="p-5 flex flex-col justify-between flex-grow">
                              <div>
                                <h4 className="font-extrabold text-lg text-slate-900 dark:text-[#e3e3e3] mb-1 flex items-center justify-center gap-2">
                                  <span>{color.color_code}</span>
                                  {color.color_name && (
                                    <span className="text-xs font-semibold text-slate-500 dark:text-[#9aa0a6]">
                                      ({color.color_name})
                                    </span>
                                  )}
                                </h4>

                                {/* Total Quantity */}
                                <div className="my-2">
                                  <span className="text-3xl font-black text-blue-600 dark:text-blue-400 tracking-tight tabular-nums">
                                    {toLatinDigits(Number(color.quantity || 0).toLocaleString('en-US', { maximumFractionDigits: 3 }))}
                                  </span>
                                  <span className="text-xs text-slate-500 dark:text-[#9aa0a6] ms-1 font-bold">
                                    {colorFabric?.unit || 'كيلو'} (فعلي كلي)
                                  </span>
                                </div>

                                {/* Available for design badge */}
                                <div className="mb-4">
                                  <span
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-extrabold border tabular-nums ${
                                      isLow
                                        ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-950 dark:text-amber-200 border-amber-300 dark:border-amber-800/60 font-black'
                                        : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                    }`}
                                  >
                                    {isLow && <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />}
                                    <span>
                                      متاح للتصميم: {toLatinDigits(availableQty.toLocaleString('en-US', { maximumFractionDigits: 3 }))} {colorFabric?.unit || 'كيلو'}
                                    </span>
                                  </span>
                                  {color.reserved_quantity > 0 && (
                                    <span className="block text-[11px] text-amber-600 dark:text-amber-400 mt-1 font-medium tabular-nums">
                                      (محجوز لموديلات بالتصميم: {toLatinDigits(Number(color.reserved_quantity || 0).toLocaleString('en-US', { maximumFractionDigits: 3 }))} {colorFabric?.unit})
                                    </span>
                                  )}
                                </div>

                                {/* Supplier Badge (المورد المرتبط بالخامة/حركة التوريد) */}
                                <div className="mb-3 flex items-center justify-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] bg-indigo-50/60 dark:bg-indigo-950/40 py-1.5 px-3 rounded-xl border border-indigo-100 dark:border-indigo-800/60">
                                  <Tag className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                                  <span className="truncate">
                                    المورد:{' '}
                                    <strong className={resolvedSupplier?.name ? 'text-indigo-900 dark:text-indigo-200' : 'text-slate-400'}>
                                      {resolvedSupplier?.name || 'غير محدد'}
                                    </strong>
                                  </span>
                                </div>

                                {/* Price per unit - Restricted by Permission */}
                                {canViewFabricPrices() && (
                                  <div className="mb-4 flex items-center justify-center gap-1.5 text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold bg-slate-50 dark:bg-[#28292c]/80 py-1.5 px-3 rounded-xl border border-slate-200 dark:border-[#3c4043]">
                                    <Coins className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                    <span>
                                      السعر:{' '}
                                      <strong className="text-slate-800 dark:text-[#e3e3e3]">{color.price_per_unit || 0}</strong>{' '}
                                      ج.م / {colorFabric?.unit}
                                    </span>
                                    {canEditFabricPrices() && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const p = prompt(
                                            `أدخل سعر الوحدة (ج.م) للون ${color.color_code}:`,
                                            (color.price_per_unit || 0).toString()
                                          );
                                          if (p !== null) {
                                            updateColorPrice(color.id, parseFloat(p) || 0);
                                          }
                                        }}
                                        className="text-[10px] text-blue-600 dark:text-blue-400 hover:underline ms-1 font-bold cursor-pointer"
                                      >
                                        تعديل
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Action Buttons Row with Reorder Button */}
                              {isLow ? (
                                <div className="flex items-center gap-2 mt-2">
                                  {canEdit && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenTransaction(color.id)}
                                      className="flex-1 py-2 px-3 rounded-full border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] font-bold text-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
                                    >
                                      <ArrowUpDown className="w-3.5 h-3.5" />
                                      <span>صرف / إضافة</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenReorder({
                                        color,
                                        fabric: colorFabric,
                                        supplier: currentSupplier,
                                        available: availableQty
                                      })
                                    }
                                    className="flex-1 py-2 px-3 rounded-full bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white font-black text-xs transition shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                                    title="إعادة طلب توريد عاجل"
                                  >
                                    <ShoppingCart className="w-3.5 h-3.5" />
                                    <span>إعادة طلب</span>
                                  </button>
                                </div>
                              ) : (
                                canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenTransaction(color.id)}
                                    className="w-full py-2.5 px-4 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition flex items-center justify-center gap-2 cursor-pointer"
                                  >
                                    <ArrowUpDown className="w-3.5 h-3.5" />
                                    <span>صرف / إضافة</span>
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div className="col-span-full py-12 text-center bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] p-6 text-slate-400">
                        <Package className="w-12 h-12 mx-auto mb-2 text-slate-300" />
                        {hasActiveAdvancedFilters ? (
                          <>
                            <p className="font-semibold text-slate-600 dark:text-[#c4c7c5]">
                              لا توجد أقمشة أو ألوان مطابقة لفلاتر البحث المحددة.
                            </p>
                            <button
                              type="button"
                              onClick={handleClearAdvancedFilters}
                              className="mt-3 px-4 py-2 rounded-full bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 transition cursor-pointer"
                            >
                              إعادة ضبط الفلاتر
                            </button>
                          </>
                        ) : (
                          <>
                            <p className="font-semibold text-slate-600 dark:text-[#c4c7c5]">لا توجد ألوان مسجلة لهذه الخامة حالياً.</p>
                            <p className="text-xs text-slate-400 mt-1">
                              اضغط على زر "+ استلام قماش" لإضافة رولات وألوان جديدة.
                            </p>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  )}
                </div>

              </div>
            </>
          )}

          {/* Modal 1: Add Fabric / Receive Fabric (addModal) */}
          {showAddModal && (
            <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-100 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#3c4043]">
                  <h3 className="font-extrabold text-lg text-slate-900 dark:text-[#e3e3e3]">إضافة خامة / استلام قماش</h3>
                  <button
                    onClick={() => setShowAddModal(false)}
                    className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-[#28292c]"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <form onSubmit={handleAddSubmit} className="space-y-4 mt-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">الخامة</label>
                    <select
                      value={addForm.fabricId}
                      onChange={(e) => setAddForm({ ...addForm, fabricId: e.target.value })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    >
                      <option value="">-- اختر خامة موجودة أو اتركها فارغة لكتابة اسم جديد --</option>
                      {fabrics.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name} ({f.unit})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      أو اكتب اسم خامة جديدة (لو مش في القائمة)
                    </label>
                    <input
                      type="text"
                      value={addForm.newFabricName}
                      onChange={(e) => setAddForm({ ...addForm, newFabricName: e.target.value })}
                      placeholder="مثال: قطن تمشيط 100%"
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                        الوحدة (للخامات الجديدة فقط)
                      </label>
                      <select
                        value={addForm.unit}
                        onChange={(e) =>
                          setAddForm({ ...addForm, unit: e.target.value as 'توب' | 'كيلو' | 'متر' })
                        }
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      >
                        <option value="كيلو">كيلو</option>
                        <option value="متر">متر</option>
                        <option value="توب">توب</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">المورد</label>
                      <select
                        value={addForm.supplierId}
                        onChange={(e) => setAddForm({ ...addForm, supplierId: e.target.value })}
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      >
                        <option value="">-- اختر المورد (اختياري) --</option>
                        {suppliers.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {!addForm.fabricId && (
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                        الاستخدام الغالب للخامة (للخامات الجديدة)
                      </label>
                      <select
                        value={addForm.intendedPart}
                        onChange={(e) =>
                          setAddForm({ ...addForm, intendedPart: e.target.value as FabricIntendedPart })
                        }
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      >
                        {(Object.keys(FABRIC_INTENDED_PART_LABELS) as FabricIntendedPart[]).map((key) => (
                          <option key={key} value={key}>
                            {INTENDED_PART_BADGE_SHORT[key].emoji} {FABRIC_INTENDED_PART_LABELS[key]}
                          </option>
                        ))}
                      </select>
                      <p className="text-[10.5px] font-semibold text-slate-500 dark:text-[#9aa0a6] mt-1">
                        يساعد في ترتيب الخامات وتنبيه التصميم عند اختيار خامة لقطعة مختلفة (مع السماح بالتطعيمات دائماً).
                      </p>
                    </div>
                  )}

                  <hr className="border-slate-100 dark:border-[#3c4043]" />

                  <div className="grid grid-cols-12 gap-3">
                    <div className="col-span-5">
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">كود اللون *</label>
                      <input
                        type="text"
                        required
                        value={addForm.colorCode}
                        onChange={(e) => setAddForm({ ...addForm, colorCode: e.target.value })}
                        placeholder="مثال: C-101"
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      />
                    </div>
                    <div className="col-span-5">
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">اسم اللون</label>
                      <input
                        type="text"
                        value={addForm.colorName}
                        onChange={(e) => setAddForm({ ...addForm, colorName: e.target.value })}
                        placeholder="مثال: أسود كربوني"
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">اللون</label>
                      <input
                        type="color"
                        value={addForm.hexCode}
                        onChange={(e) => setAddForm({ ...addForm, hexCode: e.target.value })}
                        className="w-full h-10 p-1 rounded-xl border border-slate-300 dark:border-[#3c4043] cursor-pointer text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                        title="اختر درجة اللون"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      الكمية المستلمة *
                    </label>
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      required
                      value={addForm.quantity}
                      onChange={(e) => setAddForm({ ...addForm, quantity: parseFloat(toLatinDigits(e.target.value)) || 0 })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      placeholder="الكمية المستلمة"
                    />
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm transition shadow-lg shadow-indigo-500/20 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {isSubmitting ? 'جاري الحفظ...' : 'حفظ الاستلام'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Modal 2: Stock Deduct / Add (transactionModal) */}
          {showTransactionModal && activeColor && (
            <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-100 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#3c4043]">
                  <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">
                    تحديث الكمية للون:{' '}
                    <span className="text-blue-600 dark:text-blue-400">{activeColor.color_code}</span>
                    {activeColor.color_name && <small className="text-slate-400 ms-1">({activeColor.color_name})</small>}
                  </h3>
                  <button
                    onClick={() => setShowTransactionModal(false)}
                    className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-[#28292c]"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <form onSubmit={handleTransSubmit} className="space-y-4 mt-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">نوع الحركة</label>
                    <select
                      value={transForm.operation}
                      onChange={(e) =>
                        setTransForm({ ...transForm, operation: e.target.value as 'add' | 'deduct' })
                      }
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    >
                      <option value="deduct">صرف للمقص / استعواض (-)</option>
                      <option value="add">إضافة / مرتجع (+)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      كود الموديل (رايح / جاي لمين؟)
                    </label>
                    <input
                      type="text"
                      value={transForm.modelCodeRef}
                      onChange={(e) => setTransForm({ ...transForm, modelCodeRef: e.target.value })}
                      placeholder="مثال: M-101 أو إذن صيانة"
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      الكمية ({activeColorFabric?.unit || selectedFabric?.unit || 'كيلو'})
                    </label>
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      required
                      value={transForm.amount}
                      onChange={(e) => setTransForm({ ...transForm, amount: parseFloat(toLatinDigits(e.target.value)) || 0 })}
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      placeholder="أدخل الكمية"
                    />
                    {transForm.operation === 'deduct' && (
                      <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-1 block">
                        الرصيد الفعلي الحالي بالمخزن: {activeColor.quantity} {activeColorFabric?.unit || selectedFabric?.unit || 'كيلو'}
                      </span>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      ملاحظات أو سبب الحركة
                    </label>
                    <textarea
                      rows={2}
                      value={transForm.notes}
                      onChange={(e) => setTransForm({ ...transForm, notes: e.target.value })}
                      placeholder="اكتب أسباب الصرف أو المرتجع..."
                      className="w-full px-4 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    ></textarea>
                  </div>

                  <div className="pt-2">
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-3 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm transition shadow-lg shadow-emerald-500/20 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {isSubmitting ? 'جاري التنفيذ...' : 'تنفيذ الحركة'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Modal: Edit Fabric Color Details (تعديل كود/اسم/درجة/سعر اللون) */}
          {editingColor && (
            <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-100 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150">
                <div className="flex items-center justify-between pb-4 border-b border-slate-100 dark:border-[#3c4043]">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400">
                      <Pencil className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">تعديل بيانات اللون</h3>
                      <span className="block text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                        الخامة:{' '}
                        {fabrics.find((f) => f.id === editingColor.fabric_id)?.name || 'خامة غير محددة'}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingColor(null)}
                    className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
                    aria-label="إغلاق"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                <form onSubmit={handleEditColorSubmit} className="space-y-4 mt-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">كود اللون *</label>
                      <input
                        type="text"
                        required
                        value={editColorForm.color_code}
                        onChange={(e) =>
                          setEditColorForm({ ...editColorForm, color_code: e.target.value })
                        }
                        placeholder="مثال: C-101"
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">اسم اللون</label>
                      <input
                        type="text"
                        value={editColorForm.color_name}
                        onChange={(e) =>
                          setEditColorForm({ ...editColorForm, color_name: e.target.value })
                        }
                        placeholder="مثال: كحلي"
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      درجة اللون (Hex Code)
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={
                          /^#[0-9A-Fa-f]{6}$/.test(editColorForm.hex_code)
                            ? editColorForm.hex_code
                            : '#64748b'
                        }
                        onChange={(e) =>
                          setEditColorForm({ ...editColorForm, hex_code: e.target.value })
                        }
                        title="اختر درجة اللون"
                        className="w-12 h-11 p-1 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] cursor-pointer shrink-0 text-slate-900 dark:text-[#e3e3e3]"
                      />
                      <input
                        type="text"
                        required
                        pattern="^#[0-9A-Fa-f]{6}$"
                        title="اكتب كود اللون بصيغة Hex مثل #3b82f6"
                        value={editColorForm.hex_code}
                        onChange={(e) =>
                          setEditColorForm({ ...editColorForm, hex_code: e.target.value })
                        }
                        placeholder="#3b82f6"
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-mono font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                      />
                    </div>
                    {/* معاينة حية للدرجة */}
                    <div className="mt-2 flex items-center gap-2">
                      <span
                        className="w-full h-9 rounded-xl border border-slate-300 dark:border-[#3c4043] shadow-inner"
                        style={{
                          backgroundColor: /^#[0-9A-Fa-f]{6}$/.test(editColorForm.hex_code)
                            ? editColorForm.hex_code
                            : '#e2e8f0'
                        }}
                      />
                      <span className="text-[11px] font-mono font-bold text-slate-500 dark:text-[#9aa0a6] shrink-0">
                        {/^#[0-9A-Fa-f]{6}$/.test(editColorForm.hex_code)
                          ? editColorForm.hex_code
                          : '#N/A'}
                      </span>
                    </div>
                  </div>

                  {/* مورد هذا اللون (اختياري — يتجاوز مورد الخامة الأب أو يعود للافتراضي) */}
                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      مورد اللون
                    </label>
                    {(() => {
                      const parentFab = fabrics.find((f) => f.id === editingColor.fabric_id);
                      const parentSupName =
                        suppliers.find((s) => s.id === parentFab?.supplier_id)?.name || '';
                      return (
                        <select
                          value={editColorForm.supplier_id}
                          onChange={(e) =>
                            setEditColorForm({ ...editColorForm, supplier_id: e.target.value })
                          }
                          className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                        >
                          <option value="">
                            {parentSupName
                              ? `مورد الخامة الافتراضي (${parentSupName})`
                              : 'مورد الخامة الافتراضي / بدون مورد'}
                          </option>
                          {suppliers.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                            </option>
                          ))}
                        </select>
                      );
                    })()}
                  </div>

                  {/* السعر متاح فقط لمن يملك صلاحية تعديل أسعار الأقمشة */}
                  {canEditFabricPrices() && (
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                        سعر الوحدة (ج.م /{' '}
                        {fabrics.find((f) => f.id === editingColor.fabric_id)?.unit || 'كيلو'})
                      </label>
                      <div className="relative">
                        <Coins className="w-4 h-4 text-amber-600 dark:text-amber-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={editColorForm.price_per_unit}
                          onChange={(e) =>
                            setEditColorForm({ ...editColorForm, price_per_unit: e.target.value })
                          }
                          className="w-full ps-10 pe-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-bold focus:ring-2 focus:ring-blue-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                          placeholder="0.00"
                        />
                      </div>
                    </div>
                  )}

                  {canCycleCount && (
                    <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-[#28292c] border border-emerald-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="block text-xs font-black text-emerald-900 dark:text-[#e3e3e3]">
                          مطابقة الرصيد الفعلي على الميزان
                        </span>
                        <span className="block text-[10px] font-bold text-emerald-700 dark:text-[#c4c7c5]">
                          جرد وتسوية رصيد هذا اللون فقط مع توثيق الفرق
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const targetId = editingColor.id;
                          setEditingColor(null);
                          openCycleCountModal(targetId);
                        }}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
                      >
                        <span>⚖️ الجرد الفعلي بالميزان لهذا اللون</span>
                      </button>
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-2">
                    <button
                      type="submit"
                      className="flex-1 py-3 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm transition shadow-lg shadow-indigo-500/20 cursor-pointer"
                    >
                      حفظ التعديلات
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingColor(null)}
                      className="px-5 py-3 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-sm transition cursor-pointer"
                    >
                      إلغاء
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Modal 4: Reorder Fabric Modal */}
          {reorderModalItem && (
            <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-amber-300 dark:border-amber-800/60 animate-in fade-in zoom-in-95 duration-150 space-y-4">
                {/* Header */}
                <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-[#3c4043]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center font-bold shadow-xs">
                      <ShoppingCart className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">إعادة طلب توريد قماش</h3>
                      <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">طلب دفعة جديدة لتغطية حد الأمان بالمخزن</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReorderModalItem(null)}
                    className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Item Quick Summary */}
                <div className="bg-amber-50/80 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-2xl p-4 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span
                      className="w-8 h-8 rounded-full border-2 border-white dark:border-[#3c4043] shadow-xs shrink-0"
                      style={{ backgroundColor: reorderModalItem.color.hex_code }}
                    />
                    <div>
                      <h4 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3]">
                        {reorderModalItem.fabric.name} - لون {reorderModalItem.color.color_code}
                      </h4>
                      <span className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                        {reorderModalItem.color.color_name || 'بدون اسم'}
                      </span>
                    </div>
                  </div>

                  <div className="text-end">
                    <span className="text-xs text-slate-500 dark:text-[#9aa0a6] block">الرصيد المتاح حالياً</span>
                    <span className="font-black text-rose-700 dark:text-rose-300 text-base">
                      {reorderModalItem.available} {reorderModalItem.fabric.unit}
                    </span>
                    <span className="text-[10px] text-amber-800 dark:text-amber-300 block">
                      (حد التنبيه: {minThreshold} {reorderModalItem.fabric.unit})
                    </span>
                  </div>
                </div>

                {/* Supplier Contact Section */}
                <div className="bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">المورد المعتمد للخامة:</span>
                    <span className="text-xs font-extrabold text-slate-900 dark:text-[#e3e3e3]">
                      {reorderModalItem.supplier?.name || 'مورد عام'}
                    </span>
                  </div>

                  {reorderModalItem.supplier && (
                    <div className="flex items-center justify-between pt-1 gap-2 flex-wrap">
                      <span className="text-xs font-mono font-bold text-slate-700 dark:text-[#e3e3e3]">
                        {reorderModalItem.supplier.phone}
                      </span>
                      <div className="flex items-center gap-2">
                        <a
                          href={`tel:${reorderModalItem.supplier.phone}`}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-700 dark:text-blue-300 text-xs font-bold hover:bg-blue-100 dark:hover:bg-blue-950/70 transition"
                        >
                          <Phone className="w-3.5 h-3.5" />
                          <span>اتصال مباشر</span>
                        </a>
                        {canSendWhatsApp() && (
                          <button
                            type="button"
                            onClick={handleCopyWhatsappText}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300 text-xs font-bold hover:bg-emerald-100 dark:hover:bg-emerald-950/70 transition cursor-pointer"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>إرسال واتساب</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Reorder Form */}
                <form onSubmit={handleConfirmReorderReceive} className="space-y-4">
                  <div className={`grid ${canViewFabricPrices() ? 'grid-cols-2' : 'grid-cols-1'} gap-3`}>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                        الكمية المطلوبة ({reorderModalItem.fabric.unit}) *
                      </label>
                      <input
                        type="number"
                        min="0.001"
                        step="0.001"
                        value={reorderQty}
                        onChange={(e) => setReorderQty(parseFloat(toLatinDigits(e.target.value)) || 0)}
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-bold focus:ring-2 focus:ring-amber-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                        required
                      />
                    </div>

                    {canViewFabricPrices() && (
                      <div>
                        <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                          سعر الوحدة التقديري (ج.م)
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          value={reorderModalItem.color.price_per_unit || 0}
                          readOnly
                          className="w-full px-4 py-2.5 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] text-sm font-bold text-slate-600 dark:text-[#c4c7c5]"
                        />
                      </div>
                    )}
                  </div>

                  {/* Calculated Cost Preview */}
                  {canViewFabricPrices() && (
                    <div className="p-3 bg-amber-50 dark:bg-amber-950/40 rounded-xl border border-amber-200 dark:border-amber-800/60 flex items-center justify-between text-xs">
                      <span className="font-bold text-amber-900 dark:text-amber-200">إجمالي التكلفة التقديرية للطلبية:</span>
                      <span className="font-extrabold text-amber-950 dark:text-amber-200 text-sm font-mono">
                        {(Number(reorderQty) * (reorderModalItem.color.price_per_unit || 0)).toLocaleString('en-US')} ج.م
                      </span>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      ملاحظات أو رقم إذن الطلبية
                    </label>
                    <input
                      type="text"
                      value={reorderNotes}
                      onChange={(e) => setReorderNotes(e.target.value)}
                      placeholder="مثال: توريد دفعة إضافية - استلام عاجل"
                      className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-amber-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                    />
                  </div>

                  {/* Action Buttons */}
                  <div className="pt-3 border-t border-slate-100 dark:border-[#3c4043] flex flex-col sm:flex-row gap-2">
                    {canEdit && (
                      <button
                        type="submit"
                        className="flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold text-xs transition shadow-md shadow-emerald-500/20 flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Check className="w-4 h-4" />
                        <span>تأكيد استلام الطلبية وإضافتها للرصيد (+)</span>
                      </button>
                    )}

                    {canSendWhatsApp() && (
                      <button
                        type="button"
                        onClick={handleCopyWhatsappText}
                        className="py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white font-black text-xs transition flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                      >
                        {copiedOrder ? (
                          <>
                            <Check className="w-4 h-4" />
                            <span>تم نسخ نص الطلبية!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-4 h-4" />
                            <span>نسخ رسالة الطلبية للمورد</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* PRINT INVENTORY REPORT MODAL — exact A4 final print sheet preview */}
          {showPrintInventoryModal && (
            <div
              className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in duration-150"
              onClick={() => setShowPrintInventoryModal(false)}
            >
              <div
                className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[96vw] sm:w-full max-w-6xl h-[92vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 no-print bg-slate-50 dark:bg-[#28292c]/80 shrink-0">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-2xl bg-indigo-600 text-white shadow-xs">
                      <Printer className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-[#e3e3e3]">
                        معاينة تقرير جرد مخزن الأقمشة والخامات (مطابق للطباعة النهائية A4)
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                        نفس تنسيق ورقة الطباعة النهائية بالضبط قبل إرسالها للطابعة
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handlePrintFabricInventory}
                      className="px-5 py-2.5 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer"
                    >
                      <Printer className="w-4 h-4" />
                      <span>طباعة التقرير (A4 أفقي)</span>
                    </button>
                    <button
                      onClick={() => setShowPrintInventoryModal(false)}
                      className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-200/50 dark:hover:bg-[#323438] transition cursor-pointer"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                </div>

                {/* Exact final A4 print layout rendered inside iframe */}
                <iframe
                  title="معاينة تقرير جرد مخزن القماش"
                  srcDoc={buildPrintDocumentHtml({
                    ...buildFabricInventoryPrintOptions(),
                    autoPrint: false
                  })}
                  className="w-full flex-1 border-0 bg-slate-200/70 dark:bg-[#323438]"
                />
              </div>
            </div>
          )}

          {canCycleCount && (
            <FabricCycleCountModal
              open={showCycleCountModal}
              targetColorId={cycleCountTargetColorId}
              onClose={() => {
                setShowCycleCountModal(false);
                setCycleCountTargetColorId(null);
              }}
            />
          )}
      </div>
    </div>
  );
};