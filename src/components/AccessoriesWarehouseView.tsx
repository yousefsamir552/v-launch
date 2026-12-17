import React, { useEffect, useMemo, useState } from 'react';
import { toLatinDigits } from '../utils/latinDigits';
import { useApp } from '../context/AppContext';
import { makeIdempotentRequestId } from '../context/appContextTypes';
import { api } from '../api/client';
import {
  Sparkles,
  Plus,
  FileSpreadsheet,
  ArrowUpDown,
  X,
  AlertTriangle,
  ShoppingCart,
  MessageCircle,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Search,
  Image as ImageIcon,
  Upload,
  FolderPlus,
  Trash2,
  Printer,
  PackageCheck,
  Pencil,
  ClipboardList,
  CheckCircle2,
  Layers,
  Scale
} from 'lucide-react';
import { AccessoryItem, AccessoryUnit, AccessoryUsageType, DesignModel, ModelAccessory, Supplier } from '../types';
import {
  buildPrintDocumentHtml,
  escapeHtml,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar,
  safeImageSrc,
  UnifiedPrintDocumentOptions
} from '../utils/printShared';
import { printAccessoryIssueOrder } from '../utils/printAccessoryIssueOrder';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { ThumbImage, ZoomableImage } from './ZoomableImage';
import { AccessoryCycleCountModal } from './AccessoryCycleCountModal';

type AccSortKey = 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc' | 'avail_desc' | 'avail_asc';
type PermitSortKey = 'code_asc' | 'code_desc' | 'lines_desc' | 'lines_asc' | 'newest' | 'oldest';

const ACC_SORT_OPTIONS: { value: AccSortKey; label: string }[] = [
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الرصيد الفعلي (الأكثر)' },
  { value: 'qty_asc', label: 'الرصيد الفعلي (الأقل)' },
  { value: 'avail_desc', label: 'المتاح (الأكثر)' },
  { value: 'avail_asc', label: 'المتاح (الأقل)' }
];

const PERMIT_SORT_OPTIONS: { value: PermitSortKey; label: string }[] = [
  { value: 'code_asc', label: 'كود الموديل (تصاعدي)' },
  { value: 'code_desc', label: 'كود الموديل (تنازلي)' },
  { value: 'lines_desc', label: 'عدد البنود (الأكثر)' },
  { value: 'lines_asc', label: 'عدد البنود (الأقل)' },
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' }
];

type PermitGroup = { model: DesignModel; lines: ModelAccessory[] };

const PERMIT_PART_LABELS: Record<string, string> = {
  shirt: 'تيشرت',
  pants: 'بنطلون',
  jacket: 'جاكيت',
  single: 'قطعة واحدة'
};

const formatAccQty = (val: unknown): string => {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1000) / 1000;
  return Number.isInteger(rounded)
    ? rounded.toLocaleString('en-US', { maximumFractionDigits: 0 })
    : rounded.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
};

export const AccessoriesWarehouseView: React.FC = () => {
  const {
    accessoryTypes,
    accessoryItems,
    accessories,
    suppliers,
    hasPermission,
    canSendWhatsApp,
    openWhatsAppOrder,
    addAccessoryType,
    accessoryTransactions,
    models,
    currentUser,
    addAccessoryItem,
    updateAccessoryItem,
    deleteAccessoryItem,
    canViewAccessoryPrices,
    canEditAccessoryPrices,
    canPerformAccessoryCycleCount,
    recordAccessoryTransaction,
    issueModelAccessories,
    exportAccessoryInventoryCsv,
    exportAccessoryTransactionsCsv,
    markAccessoryWithdrawn,
    formatSupplierWhatsappMessage,
    globalSettings
  } = useApp();

  const canEdit = hasPermission('warehouse', true) || hasPermission('accessories_warehouse', true);
  const canAccessoryCycleCount = canPerformAccessoryCycleCount();

  // Filter & Search states
  const [selectedTypeId, setSelectedTypeId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showLowStockOnly, setShowLowStockOnly] = useState<boolean>(false);
  const [accSortBy, setAccSortBy] = useState<AccSortKey>('code_asc');
  const [permitSortBy, setPermitSortBy] = useState<PermitSortKey>('code_asc');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [showAllItems, setShowAllItems] = useState<boolean>(false);
  const ITEMS_PER_PAGE = 24;

  // إعادة التصفح تلقائياً للصفحة 1 عند تغيير البحث أو التصنيف أو فلتر النواقص أو الترتيب
  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, selectedTypeId, showLowStockOnly, accSortBy]);

  // Modals state
  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [showEditModal, setShowEditModal] = useState<boolean>(false);
  const [showAddTypeModal, setShowAddTypeModal] = useState<boolean>(false);
  const [showTransactionModal, setShowTransactionModal] = useState<boolean>(false);
  const [showPrintInventoryModal, setShowPrintInventoryModal] = useState<boolean>(false);
  const [showPrintAlertsModal, setShowPrintAlertsModal] = useState<boolean>(false);
  const [showHistoryModal, setShowHistoryModal] = useState<boolean>(false);
  const [showCycleCountModal, setShowCycleCountModal] = useState<boolean>(false);
  const [cycleCountTargetAccessoryId, setCycleCountTargetAccessoryId] = useState<string | null>(null);

  const openCycleCountModal = (accessoryId: string | null = null) => {
    setCycleCountTargetAccessoryId(accessoryId);
    setShowCycleCountModal(true);
  };

  // Accessory transaction history filters
  const [historyItemFilter, setHistoryItemFilter] = useState<string | null>(null);
  const [historySearch, setHistorySearch] = useState<string>('');

  // Print alerts modal tab state
  const [modalAlertTab, setModalAlertTab] = useState<'all' | 'stock' | 'custom_model'>('all');

  // Top-level tabs: inventory grid vs. model accessory issue permits (أذونات الصرف).
  const [activeTab, setActiveTab] = useState<'inventory' | 'permits'>('inventory');
  const [permitSearch, setPermitSearch] = useState<string>('');
  const [permitStatusFilter, setPermitStatusFilter] = useState<'pending' | 'issued'>('pending');
  const [permitBusy, setPermitBusy] = useState<string | null>(null);
  const [permitForms, setPermitForms] = useState<
    Record<string, { issuedTo: string; notes: string; quantities: Record<string, number> }>
  >({});

  // Transaction active item
  const [activeItem, setActiveItem] = useState<AccessoryItem | null>(null);
  const [transForm, setTransForm] = useState({
    operation: 'deduct' as 'add' | 'deduct',
    amount: 10,
    modelCodeRef: '',
    notes: ''
  });

  // Edit active item state
  const [editingItem, setEditingItem] = useState<AccessoryItem | null>(null);
  const [editForm, setEditForm] = useState({
    typeId: '',
    code: '',
    name: '',
    image: '',
    unit: 'قطعة' as AccessoryUnit,
    quantity: 0,
    supplierId: '',
    minThreshold: 10,
    usageType: 'stock' as AccessoryUsageType,
    customModelCode: '',
    targetQuantity: 100,
    pricePerUnit: '' as string | number
  });

  // Reorder modal state
  const [reorderItem, setReorderItem] = useState<{
    item: AccessoryItem;
    supplier?: Supplier;
    available: number;
    deficit?: number;
  } | null>(null);
  const [reorderQty, setReorderQty] = useState<number>(100);
  const [reorderNotes, setReorderNotes] = useState<string>('');
  const [copiedOrder, setCopiedOrder] = useState<boolean>(false);

  useModalBackHandler(showAddModal, () => setShowAddModal(false));
  useModalBackHandler(showEditModal, () => setShowEditModal(false));
  useModalBackHandler(showAddTypeModal, () => setShowAddTypeModal(false));
  useModalBackHandler(showTransactionModal, () => setShowTransactionModal(false));
  useModalBackHandler(showPrintInventoryModal, () => setShowPrintInventoryModal(false));
  useModalBackHandler(showPrintAlertsModal, () => setShowPrintAlertsModal(false));
  useModalBackHandler(showHistoryModal, () => setShowHistoryModal(false));
  useModalBackHandler(Boolean(reorderItem), () => setReorderItem(null));

  // New Accessory Form state (dynamic minThreshold + optional price for authorized users)
  const [addForm, setAddForm] = useState({
    typeId: accessoryTypes[0]?.id || '',
    newTypeName: '',
    code: '',
    name: '',
    image: '',
    unit: 'قطعة' as AccessoryUnit,
    quantity: 50,
    supplierId: suppliers[0]?.id || '',
    minThreshold: 10,
    usageType: 'stock' as AccessoryUsageType,
    customModelCode: '',
    targetQuantity: 100,
    pricePerUnit: 0,
    linkToModelAccessories: true,
    linkSection: 'shirt' as 'shirt' | 'pants' | 'jacket' | 'single',
    pieceConsumption: 1
  });

  // New Type Form state
  const [newTypeNameInput, setNewTypeNameInput] = useState<string>('');
  const [newTypeDescInput, setNewTypeDescInput] = useState<string>('');

  // Image upload (Cloudflare R2) state
  const [imageUploading, setImageUploading] = useState<boolean>(false);
  const [imageUploadError, setImageUploadError] = useState<string>('');

  // Calculate low stock / deficit items with custom per-item min_threshold
  const lowStockItems = accessoryItems
    .map((item) => {
      const sup = suppliers.find((s) => s.id === item.supplier_id);
      const available = Number((item.quantity - item.reserved_quantity).toFixed(3));

      // بضاعة الرصيد السابق / المرحّل تُصفّى فقط ولا تُحسب ضمن النواقص أبداً.
      if (item.usage_type === 'carryover') {
        return { item, supplier: sup, available, threshold: 0, deficit: 0, isLow: false };
      }

      if (item.usage_type === 'custom_model') {
        if (item.withdrawn_for_model) {
          return { item, supplier: sup, available, threshold: 0, deficit: 0, isLow: false };
        }
        const targetReq = item.target_quantity ?? item.min_threshold ?? 0;
        const supplied = item.delivered_quantity ?? item.quantity;
        const deficit = Math.max(0, targetReq - supplied);
        const isLow = deficit > 0;
        return {
          item,
          supplier: sup,
          available,
          threshold: targetReq,
          deficit,
          isLow
        };
      } else {
        const threshold = Number(item.min_threshold ?? 0);
        const deficit = Math.max(0, Number((threshold - available).toFixed(3)));
        // حد التنبيه = 0 يعني أن التنبيهات معطّلة لهذا الصنف؛ والنقص الفعلي عند available < threshold فقط.
        const isLow = threshold > 0 && available < threshold;
        return {
          item,
          supplier: sup,
          available,
          threshold,
          deficit,
          isLow
        };
      }
    })
    .filter((entry) => entry.isLow);

  const lowStockCount = lowStockItems.length;
  const stockDeficits = lowStockItems.filter((e) => e.item.usage_type === 'stock');
  const modelDeficits = lowStockItems.filter((e) => e.item.usage_type === 'custom_model');

  // Filtered & sorted accessories for the main list/grid
  const filteredAccessories = accessoryItems
    .filter((item) => {
      if (selectedTypeId !== 'all' && item.type_id !== selectedTypeId) return false;

      if (showLowStockOnly) {
        const isItemInLowList = lowStockItems.some((e) => e.item.id === item.id);
        if (!isItemInLowList) return false;
      }

      if (searchQuery.trim()) {
        const q = toLatinDigits(searchQuery).trim().toLowerCase();
        const matchName = item.name.toLowerCase().includes(q);
        const matchCode = item.code.toLowerCase().includes(q);
        const matchModel = item.custom_model_code?.toLowerCase().includes(q);
        return matchName || matchCode || matchModel;
      }

      return true;
    })
    .sort((a, b) => {
      const availA = Number((a.quantity - a.reserved_quantity).toFixed(3));
      const availB = Number((b.quantity - b.reserved_quantity).toFixed(3));
      if (accSortBy === 'code_desc') return compareNatural(b.code, a.code);
      if (accSortBy === 'qty_desc') return Number(b.quantity || 0) - Number(a.quantity || 0);
      if (accSortBy === 'qty_asc') return Number(a.quantity || 0) - Number(b.quantity || 0);
      if (accSortBy === 'avail_desc') return availB - availA;
      if (accSortBy === 'avail_asc') return availA - availB;
      return compareNatural(a.code, b.code);
    });

  const totalFilteredCount = filteredAccessories.length;
  const totalPages = Math.max(1, Math.ceil(totalFilteredCount / ITEMS_PER_PAGE));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const displayedAccessories = showAllItems
    ? filteredAccessories
    : filteredAccessories.slice(
        (safeCurrentPage - 1) * ITEMS_PER_PAGE,
        safeCurrentPage * ITEMS_PER_PAGE
      );
  const rangeStart =
    totalFilteredCount === 0
      ? 0
      : showAllItems
      ? 1
      : (safeCurrentPage - 1) * ITEMS_PER_PAGE + 1;
  const rangeEnd = showAllItems
    ? totalFilteredCount
    : Math.min(safeCurrentPage * ITEMS_PER_PAGE, totalFilteredCount);

  const visiblePageNumbers = useMemo<Array<number | 'ellipsis'>>(() => {
    if (totalPages <= 7) {
      return Array.from({ length: totalPages }, (_, idx) => idx + 1);
    }
    const pages: Array<number | 'ellipsis'> = [1];
    const start = Math.max(2, safeCurrentPage - 1);
    const end = Math.min(totalPages - 1, safeCurrentPage + 1);
    if (start > 2) pages.push('ellipsis');
    for (let p = start; p <= end; p += 1) {
      pages.push(p);
    }
    if (end < totalPages - 1) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [totalPages, safeCurrentPage]);

  const handleGoToPage = (page: number) => {
    const clamped = Math.max(1, Math.min(totalPages, page));
    setCurrentPage(clamped);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const totalItemsCount = accessoryItems.length;
  const totalQuantitySum = accessoryItems.reduce((acc, it) => acc + it.quantity, 0);

  // Active (non-deleted) models used for linking model-specific accessories.
  const activeModels = useMemo(() => models.filter((m) => !m.is_deleted), [models]);

  // Transaction history rows: filtered by the selected accessory + quick search, newest first.
  const historyTransactions = accessoryTransactions
    .filter((tx) => !historyItemFilter || tx.accessory_id === historyItemFilter)
    .filter((tx) => {
      const q = historySearch.trim().toLowerCase();
      if (!q) return true;
      return (
        (tx.accessory_code || '').toLowerCase().includes(q) ||
        (tx.accessory_name || '').toLowerCase().includes(q) ||
        (tx.model_code_ref || '').toLowerCase().includes(q) ||
        (tx.notes || '').toLowerCase().includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      const aTime = new Date(String(a.timestamp || '').replace(' ', 'T')).getTime();
      const bTime = new Date(String(b.timestamp || '').replace(' ', 'T')).getTime();
      if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) {
        return bTime - aTime;
      }
      return String(b.timestamp || '').localeCompare(String(a.timestamp || ''));
    });

  const historyFilterItem = historyItemFilter
    ? accessoryItems.find((item) => item.id === historyItemFilter)
    : null;

  // ---------------------------------------------------------------------------
  // أذونات صرف إكسسوارات الموديلات (Model Issue Permits)
  // الإكسسوار يبقى محجوزاً حتى يؤكّد أمين المخزن الصرف الفعلي من هذا التبويب.
  // ---------------------------------------------------------------------------
  const permitGroups = useMemo(() => {
    const pendingByModel: Record<string, PermitGroup> = {};
    const issuedByModel: Record<string, PermitGroup> = {};
    const modelById: Record<string, DesignModel> = {};
    activeModels.forEach((m) => {
      modelById[m.id] = m;
    });

    accessories.forEach((acc) => {
      // البنود غير المرتبطة بصنف بالمخزن لا يمكن صرفها من المخزن.
      if (!acc.accessory_id) return;
      const model = modelById[acc.model_id];
      if (!model) return;
      const bucket = acc.is_issued ? issuedByModel : pendingByModel;
      if (!bucket[model.id]) bucket[model.id] = { model, lines: [] };
      bucket[model.id].lines.push(acc);
    });

    const q = permitSearch.trim().toLowerCase();
    const matches = (group: PermitGroup) => {
      if (!q) return true;
      if (String(group.model.model_code || '').toLowerCase().includes(q)) return true;
      return group.lines.some(
        (line) =>
          String(line.accessory_name || '').toLowerCase().includes(q) ||
          String(line.accessory_code || '').toLowerCase().includes(q)
      );
    };

    const sortPermits = (a: PermitGroup, b: PermitGroup) => {
      if (permitSortBy === 'code_desc') return compareNatural(b.model.model_code, a.model.model_code);
      if (permitSortBy === 'lines_desc') return b.lines.length - a.lines.length;
      if (permitSortBy === 'lines_asc') return a.lines.length - b.lines.length;
      if (permitSortBy === 'newest') return toTimestamp(b.model.created_at) - toTimestamp(a.model.created_at);
      if (permitSortBy === 'oldest') return toTimestamp(a.model.created_at) - toTimestamp(b.model.created_at);
      return compareNatural(a.model.model_code, b.model.model_code);
    };

    return {
      pending: Object.values(pendingByModel).filter(matches).sort(sortPermits),
      issued: Object.values(issuedByModel).filter(matches).sort(sortPermits)
    };
  }, [accessories, activeModels, permitSearch, permitSortBy]);

  const pendingPermitsCount = permitGroups.pending.length;

  const getPermitForm = (modelId: string) =>
    permitForms[modelId] || { issuedTo: '', notes: '', quantities: {} };

  const setPermitFormField = (
    modelId: string,
    field: 'issuedTo' | 'notes',
    value: string
  ) => {
    setPermitForms((prev) => {
      const current = prev[modelId] || { issuedTo: '', notes: '', quantities: {} };
      return { ...prev, [modelId]: { ...current, [field]: value } };
    });
  };

  const setPermitQuantity = (modelId: string, lineId: string, value: number) => {
    setPermitForms((prev) => {
      const current = prev[modelId] || { issuedTo: '', notes: '', quantities: {} };
      return {
        ...prev,
        [modelId]: {
          ...current,
          quantities: { ...current.quantities, [lineId]: value }
        }
      };
    });
  };

  const resolvePermitQuantity = (modelId: string, line: ModelAccessory): number => {
    const form = getPermitForm(modelId);
    const raw = form.quantities[line.id];
    return raw === undefined ? Number(line.planned_quantity || 0) : Number(raw);
  };

  const handlePrintPermit = (group: PermitGroup, issuedMode: boolean) => {
    const form = getPermitForm(group.model.id);
    const firstLine = group.lines[0];
    printAccessoryIssueOrder({
      siteName: globalSettings?.site_name,
      logo: globalSettings?.logo,
      subBrand:
        group.model.factory_name || group.model.factory_logo_url
          ? {
              name: group.model.factory_name,
              logoUrl: group.model.factory_logo_url,
              subtitle: group.model.factory_subtitle,
              phone: group.model.factory_phone,
              address: group.model.factory_address
            }
          : null,
      modelId: group.model.id,
      targetTab: 'unified_cards',
      modelCode: group.model.model_code,
      modelType: group.model.model_type,
      targetQuantity: group.model.target_cut_quantity,
      issuedTo: form.issuedTo || (issuedMode ? firstLine?.issued_to || '' : ''),
      printedBy: currentUser?.real_name || currentUser?.username || '',
      date: issuedMode ? firstLine?.issued_at || undefined : undefined,
      lines: group.lines.map((line) => {
        const matchedItem = accessoryItems.find(
          (it) =>
            (line.accessory_id && it.id === line.accessory_id) ||
            (line.accessory_code && it.code === line.accessory_code) ||
            it.name === line.accessory_name
        );
        return {
          accessory_name: line.accessory_name,
          accessory_code: line.accessory_code,
          image: line.image || matchedItem?.image || '',
          target_type: line.target_type,
          quantity: issuedMode
            ? Number(line.issued_quantity ?? line.planned_quantity ?? 0)
            : resolvePermitQuantity(group.model.id, line),
          unit: line.unit
        };
      }),
      notes: form.notes
    });
  };

  const handleConfirmIssue = async (group: PermitGroup) => {
    const form = getPermitForm(group.model.id);
    const quantities: Record<string, number> = {};
    for (const line of group.lines) {
      quantities[line.id] = resolvePermitQuantity(group.model.id, line);
    }
    setPermitBusy(group.model.id);
    try {
      const res = await issueModelAccessories(group.model.id, {
        issuedTo: form.issuedTo,
        notes: form.notes,
        quantities
      });
      if (res.success) {
        setPermitForms((prev) => {
          const next = { ...prev };
          delete next[group.model.id];
          return next;
        });
      }
    } finally {
      setPermitBusy(null);
    }
  };

  const handleOpenTransaction = (item: AccessoryItem, op: 'add' | 'deduct' = 'deduct') => {
    setActiveItem(item);
    setTransForm({
      operation: op,
      amount: op === 'deduct' ? 10 : 50,
      modelCodeRef: item.custom_model_code || '',
      notes: ''
    });
    setShowTransactionModal(true);
  };

  const submitLockRef = React.useRef(false);
  const pendingTransReqIdRef = React.useRef<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleConfirmTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeItem || submitLockRef.current || isSubmitting) return;
    if (!pendingTransReqIdRef.current) {
      pendingTransReqIdRef.current = makeIdempotentRequestId('acc-tr');
    }
    const reqId = pendingTransReqIdRef.current;
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = recordAccessoryTransaction({
        accessoryId: activeItem.id,
        operation: transForm.operation,
        amount: Number(transForm.amount),
        modelCodeRef: transForm.modelCodeRef,
        notes: transForm.notes,
        clientId: reqId
      });

      if (res.success) {
        const savedOk = res.promise ? await res.promise : true;
        if (savedOk) {
          pendingTransReqIdRef.current = null;
          setShowTransactionModal(false);
          setActiveItem(null);
        }
      }
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleOpenEdit = (item: AccessoryItem) => {
    setEditingItem(item);
    setEditForm({
      typeId: item.type_id,
      code: item.code,
      name: item.name,
      image: item.image || '',
      unit: item.unit,
      quantity: item.quantity,
      supplierId: item.supplier_id || '',
      minThreshold: Number(item.min_threshold ?? 0),
      usageType: item.usage_type || 'stock',
      customModelCode: item.custom_model_code || '',
      targetQuantity: Number(item.target_quantity ?? item.min_threshold ?? 0),
      // عند غياب صلاحية رؤية السعر تكون القيمة null: نتركها فارغة حتى لا نُصفّر السعر بالخطأ.
      pricePerUnit:
        item.price_per_unit !== null && item.price_per_unit !== undefined
          ? String(item.price_per_unit)
          : ''
    });
    setShowEditModal(true);
  };

  const handleConfirmEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;

    const matchedType = accessoryTypes.find((t) => t.id === editForm.typeId);
    const isCustom = editForm.usageType === 'custom_model';
    const isCarryover = editForm.usageType === 'carryover';
    // الرصيد السابق/المرحّل: لا حد تنبيه ولا بيانات موديل مخصص.
    const nextThreshold = isCarryover ? 0 : Math.max(0, Number(editForm.minThreshold));
    const nextTarget = isCarryover
      ? 0
      : isCustom
      ? Math.max(0, Number(editForm.targetQuantity))
      : nextThreshold;
    const rawPriceStr = String(editForm.pricePerUnit ?? '').trim();
    const parsedPrice = rawPriceStr !== '' ? Number(rawPriceStr) : NaN;

    updateAccessoryItem(editingItem.id, {
      type_id: editForm.typeId,
      type_name: matchedType?.name || editingItem.type_name,
      code: editForm.code.trim().toUpperCase(),
      name: editForm.name.trim(),
      image: editForm.image,
      unit: editForm.unit,
      quantity: Math.max(0, Number(editForm.quantity)),
      supplier_id: editForm.supplierId,
      min_threshold: nextThreshold,
      usage_type: editForm.usageType,
      custom_model_code: isCarryover ? '' : isCustom ? editForm.customModelCode.trim() : '',
      target_quantity: nextTarget,
      ...(isCarryover ? { delivered_quantity: 0, withdrawn_for_model: false } : {}),
      ...(canEditAccessoryPrices() && Number.isFinite(parsedPrice) && parsedPrice >= 0
        ? { price_per_unit: parsedPrice }
        : {})
    });

    setShowEditModal(false);
    setEditingItem(null);
  };

  const handleOpenReorder = (item: AccessoryItem, suggestedDeficit?: number) => {
    const sup = suppliers.find((s) => s.id === item.supplier_id);
    const available = Number((item.quantity - item.reserved_quantity).toFixed(3));
    setReorderItem({ item, supplier: sup, available, deficit: suggestedDeficit });
    setReorderQty(suggestedDeficit && suggestedDeficit > 0 ? suggestedDeficit : 100);
    setReorderNotes('');
    setCopiedOrder(false);
  };

  const generateWhatsappText = (item: AccessoryItem, qty: number, supplierName?: string) => {
    const isCustom = item.usage_type === 'custom_model';
    return formatSupplierWhatsappMessage({
      supplierName: supplierName || 'حضرة المورد',
      itemName: `${item.type_name} - ${item.name}`,
      code: item.code,
      quantity: qty,
      unit: item.unit,
      available: item.quantity,
      modelCode: isCustom ? item.custom_model_code : undefined
    });
  };

  const handleCopyWhatsappText = () => {
    if (!reorderItem) return;
    const text = generateWhatsappText(reorderItem.item, reorderQty, reorderItem.supplier?.name);
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      setCopiedOrder(true);
      setTimeout(() => setCopiedOrder(false), 3000);
    }
    if (reorderItem.supplier) {
      openWhatsAppOrder(
        reorderItem.supplier.phone,
        reorderItem.supplier.whatsapp_group_link,
        text
      );
    }
  };

  const handleDirectWhatsapp = (item: AccessoryItem, qty: number, sup?: Supplier) => {
    const text = generateWhatsappText(item, qty, sup?.name);
    openWhatsAppOrder(sup?.phone, sup?.whatsapp_group_link, text);
  };

  const handleConfirmReorderReceive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reorderItem || submitLockRef.current || isSubmitting) return;

    const amount = Number(reorderQty);
    if (amount <= 0) return;

    if (!pendingTransReqIdRef.current) {
      pendingTransReqIdRef.current = makeIdempotentRequestId('acc-tr');
    }
    const reqId = pendingTransReqIdRef.current;
    submitLockRef.current = true;
    setIsSubmitting(true);
    try {
      const res = recordAccessoryTransaction({
        accessoryId: reorderItem.item.id,
        operation: 'add',
        amount,
        modelCodeRef: reorderItem.item.custom_model_code || 'إعادة توريد',
        notes: `طلبية توريد - المورد: ${reorderItem.supplier?.name || 'غير محدد'}. ${reorderNotes}`,
        clientId: reqId
      });

      if (res.success) {
        const savedOk = res.promise ? await res.promise : true;
        if (savedOk) {
          pendingTransReqIdRef.current = null;
          setReorderItem(null);
        }
      }
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCreateAccessory = (e: React.FormEvent) => {
    e.preventDefault();
    if (submitLockRef.current) return;

    let targetTypeId = addForm.typeId || accessoryTypes[0]?.id || 'type-1';
    const inlineNewTypeName = addForm.newTypeName.trim();
    if (inlineNewTypeName) {
      targetTypeId = addAccessoryType(inlineNewTypeName);
    }
    if (!targetTypeId) return;

    submitLockRef.current = true;
    try {
      const isCarryover = addForm.usageType === 'carryover';
      // الرصيد السابق/المرحّل: لا حد تنبيه ولا بيانات موديل مخصص.
      const minThresh = isCarryover ? 0 : Math.max(0, Number(addForm.minThreshold));
      const targetQty = isCarryover
        ? 0
        : addForm.usageType === 'custom_model'
        ? Math.max(0, Number(addForm.targetQuantity))
        : minThresh;
      const cleanModelCode = isCarryover ? '' : addForm.customModelCode.trim();
      const linkedModel =
        addForm.usageType === 'custom_model'
          ? activeModels.find((m) => m.model_code === cleanModelCode)
          : undefined;

      const res = addAccessoryItem({
        type_id: targetTypeId,
        ...(inlineNewTypeName ? { type_name: inlineNewTypeName } : {}),
        code: addForm.code,
        name: addForm.name,
        image: addForm.image,
        unit: addForm.unit,
        quantity: Number(addForm.quantity),
        price_per_unit: canEditAccessoryPrices()
          ? Math.max(0, Number(addForm.pricePerUnit) || 0)
          : 0,
        supplier_id: addForm.supplierId,
        min_threshold: minThresh,
        usage_type: addForm.usageType,
        custom_model_code: cleanModelCode,
        target_quantity: targetQty,
        delivered_quantity: isCarryover ? 0 : Number(addForm.quantity),
        // يرتبط الإكسسوار بجدول إكسسوارات الموديل بعد نجاح الإنشاء في الباك إند
        // (في AppContext) حتى يُلتقط سعر الوحدة وتُحدَّث الكميات المحجوزة بشكل صحيح.
        ...(addForm.usageType === 'custom_model' &&
        addForm.linkToModelAccessories &&
        linkedModel
          ? {
              link_model: {
                modelId: linkedModel.id,
                target_type: addForm.linkSection,
                piece_consumption: Math.max(0, Number(addForm.pieceConsumption) || 1),
                ...(targetQty > 0 ? { planned_quantity: Number(targetQty.toFixed(3)) } : {})
              }
            }
          : {})
      });

      if (res.success) {
        setShowAddModal(false);
        setAddForm({
          typeId: accessoryTypes[0]?.id || '',
          newTypeName: '',
          code: '',
          name: '',
          image: '',
          unit: 'قطعة',
          quantity: 50,
          supplierId: suppliers[0]?.id || '',
          minThreshold: 10,
          usageType: 'stock',
          customModelCode: '',
          targetQuantity: 100,
          pricePerUnit: 0,
          linkToModelAccessories: true,
          linkSection: 'shirt',
          pieceConsumption: 1
        });
      }
    } finally {
      window.setTimeout(() => {
        submitLockRef.current = false;
      }, 600);
    }
  };

  const handleCreateType = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTypeNameInput.trim()) return;
    addAccessoryType(newTypeNameInput.trim(), newTypeDescInput.trim());
    setNewTypeNameInput('');
    setNewTypeDescInput('');
    setShowAddTypeModal(false);
  };

  const handleImageFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    isEdit: boolean = false
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImageUploadError('');
    setImageUploading(true);
    try {
      const uploaded = await api.uploadImage(file, 'accessories');
      if (isEdit) {
        setEditForm((prev) => ({ ...prev, image: uploaded.url }));
      } else {
        setAddForm((prev) => ({ ...prev, image: uploaded.url }));
      }
    } catch (err: any) {
      setImageUploadError(err?.message || 'فشل رفع صورة الإكسسوار. يرجى المحاولة مرة أخرى.');
    } finally {
      setImageUploading(false);
    }
  };

  const visiblePermitGroups =
    permitStatusFilter === 'pending' ? permitGroups.pending : permitGroups.issued;
  const permitIssuedMode = permitStatusFilter === 'issued';

  const buildAccessoriesInventoryPrintOptions = (): UnifiedPrintDocumentOptions => {
    const showPrices = canViewAccessoryPrices();
    const totalQty = accessoryItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const totalReserved = accessoryItems.reduce((sum, item) => sum + Number(item.reserved_quantity || 0), 0);
    const totalAvailable = totalQty - totalReserved;
    const totalValue = accessoryItems.reduce(
      (sum, item) => sum + Number(item.price_per_unit || 0) * Number(item.quantity || 0),
      0
    );

    const rowsHtml = accessoryItems
      .map((item, idx) => {
        const imgSrc = safeImageSrc(item.image);
        const usageLabel =
          item.usage_type === 'custom_model'
            ? `خاص بموديل ${item.custom_model_code || ''}`
            : item.usage_type === 'carryover'
            ? 'رصيد سابق / مرحّل'
            : 'رصيد مستمر';
        const thresholdLabel =
          item.usage_type === 'custom_model'
            ? String(item.target_quantity ?? item.min_threshold ?? 0)
            : item.usage_type === 'carryover' || Number(item.min_threshold ?? 0) <= 0
            ? '0 (ملغي)'
            : String(item.min_threshold ?? 0);
        const avail = Number(item.quantity || 0) - Number(item.reserved_quantity || 0);
        const rowValue = Number((Number(item.price_per_unit || 0) * Number(item.quantity || 0)).toFixed(2));

        return `<tr>
          <td class="num muted">${idx + 1}</td>
          <td>${
            imgSrc
              ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.name)}" class="acc-thumb" onerror="this.style.display='none'" />`
              : '<span class="muted">—</span>'
          }</td>
          <td class="mono"><strong>${escapeHtml(item.code)}</strong></td>
          <td>${escapeHtml(item.type_name || '—')}</td>
          <td class="text-right"><strong>${escapeHtml(item.name)}</strong></td>
          <td class="text-right">${escapeHtml(usageLabel)}</td>
          <td class="num"><strong>${Number(item.quantity || 0).toLocaleString('en-US')}</strong></td>
          <td class="num">${Number(item.reserved_quantity || 0).toLocaleString('en-US')}</td>
          <td class="num ${avail <= 0 ? 'bad' : 'ok'}">${avail.toLocaleString('en-US')}</td>
          <td class="num">${escapeHtml(thresholdLabel)}</td>
          <td>${escapeHtml(item.unit || 'قطعة')}</td>
          ${
            showPrices
              ? `<td class="num">${Number(item.price_per_unit || 0).toLocaleString('en-US')}</td>
                 <td class="num ok">${rowValue.toLocaleString('en-US')}</td>`
              : ''
          }
        </tr>`;
      })
      .join('');

    const bodyHtml = `
      <div class="p-kpis">
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الأصناف</span><span class="p-kpi-val">${accessoryItems.length.toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي الرصيد الفعلي</span><span class="p-kpi-val">${Math.round(totalQty).toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي المحجوز</span><span class="p-kpi-val warn">${Math.round(totalReserved).toLocaleString('en-US')}</span></div>
        <div class="p-kpi"><span class="p-kpi-label">إجمالي المتاح</span><span class="p-kpi-val ok">${Math.round(totalAvailable).toLocaleString('en-US')}</span></div>
        ${
          showPrices
            ? `<div class="p-kpi"><span class="p-kpi-label">إجمالي قيمة المخزون</span><span class="p-kpi-val ok">${Math.round(totalValue).toLocaleString('en-US')} ج.م</span></div>`
            : ''
        }
      </div>

      <table class="acc-inv-table">
        <thead>
          <tr>
            <th style="width:3%">#</th>
            <th style="width:5%">الصورة</th>
            <th style="width:9%">الكود</th>
            <th style="width:9%">النوع</th>
            <th class="text-right" style="width:17%">اسم الصنف</th>
            <th class="text-right" style="width:13%">نوع الاستخدام</th>
            <th>الرصيد الفعلي</th>
            <th>المحجوز</th>
            <th>المتاح</th>
            <th>حد التنبيه / المطلوب</th>
            <th>الوحدة</th>
            ${showPrices ? '<th>سعر الوحدة</th><th>قيمة الرصيد</th>' : ''}
          </tr>
        </thead>
        <tbody>${rowsHtml || `<tr><td colspan="${showPrices ? 13 : 11}" class="muted">لا توجد أصناف إكسسوارات مسجلة.</td></tr>`}</tbody>
        <tfoot>
          <tr class="total">
            <td colspan="6" class="text-right">الإجمالي</td>
            <td class="num">${Math.round(totalQty).toLocaleString('en-US')}</td>
            <td class="num">${Math.round(totalReserved).toLocaleString('en-US')}</td>
            <td class="num">${Math.round(totalAvailable).toLocaleString('en-US')}</td>
            <td colspan="2"></td>
            ${showPrices ? `<td>—</td><td class="num">${Math.round(totalValue).toLocaleString('en-US')} ج.م</td>` : ''}
          </tr>
        </tfoot>
      </table>

      ${renderSignatureBar(['أمين مخزن الإكسسوارات', 'المراجعة والجرد', 'اعتماد مدير المصنع'], true)}
    `;

    return {
      documentTitle: 'كشف جرد مخزن الإكسسوارات والمستلزمات',
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name,
        logo: globalSettings?.logo,
        title: 'كشف جرد مخزن الإكسسوارات والمستلزمات',
        subtitle: 'جرد شامل لجميع أصناف الإكسسوارات والكميات الفعلية والمحجوزة والمتاحة',
        metaItems: [`عدد الأصناف: ${accessoryItems.length.toLocaleString('en-US')}`]
      },
      bodyHtml,
      extraCss: `
        .acc-thumb { width: 24px; height: 24px; object-fit: contain; border: 1px solid #cbd5e1; border-radius: 3px; background: #fff; display: block; margin: 0 auto; } table.acc-inv-table { font-size: ${showPrices ? '8.8px' : '9.3px'}; }
        table.acc-inv-table th, table.acc-inv-table td { padding: 3px 4px; }
      `,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة كشف جرد الإكسسوارات.'
    };
  };

  const handlePrintAccessoriesInventory = () => {
    logClientPrintAction(
      'مخزن الإكسسوارات',
      'طباعة تقرير جرد مخزن الإكسسوارات والمستلزمات',
      'جرد الإكسسوارات'
    );
    openUnifiedPrintWindow(buildAccessoriesInventoryPrintOptions());
  };

  const buildAccessoriesAlertsPrintOptions = (): UnifiedPrintDocumentOptions => {
    const scopeLabel =
      modalAlertTab === 'stock'
        ? 'إكسسوارات مستمرة (Stock)'
        : modalAlertTab === 'custom_model'
        ? 'إكسسوارات موديلات خاصة'
        : 'كافة النواقص المستمرة والمخصصة';

    const stockSection =
      modalAlertTab === 'all' || modalAlertTab === 'stock'
        ? `<div class="p-sec">أولاً: نواقص الإكسسوارات المستمرة (رصيد المخزن العام — ${stockDeficits.length} صنف دون حد التنبيه)</div>
          ${
            stockDeficits.length > 0
              ? `<table>
                  <thead>
                    <tr>
                      <th style="width:4%">م</th>
                      <th style="width:6%">الصورة</th>
                      <th style="width:10%">الكود</th>
                      <th class="text-right" style="width:20%">اسم الإكسسوار</th>
                      <th style="width:10%">التصنيف</th>
                      <th style="width:11%">الرصيد المتاح</th>
                      <th style="width:11%">حد التنبيه</th>
                      <th style="width:12%">العجز المطلوب شراؤه</th>
                      <th class="text-right" style="width:16%">المورد المقترح والهاتف</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${stockDeficits
                      .map(({ item, supplier, available, threshold, deficit }, idx) => {
                        const imgSrc = safeImageSrc(item.image);
                        return `<tr>
                          <td class="num muted">${idx + 1}</td>
                          <td>${
                            imgSrc
                              ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.name)}" class="acc-thumb" onerror="this.style.display='none'" />`
                              : '—'
                          }</td>
                          <td class="mono"><strong>${escapeHtml(item.code)}</strong></td>
                          <td class="text-right"><strong>${escapeHtml(item.name)}</strong></td>
                          <td>${escapeHtml(item.type_name || '—')}</td>
                          <td class="num">${available} ${escapeHtml(item.unit)}</td>
                          <td class="num"><strong>${threshold} ${escapeHtml(item.unit)}</strong></td>
                          <td class="num bad"><strong>${deficit} ${escapeHtml(item.unit)}</strong></td>
                          <td class="text-right">${escapeHtml(supplier?.name || 'مورد عام')}${
                            supplier?.phone ? ` (${escapeHtml(supplier.phone)})` : ''
                          }</td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>`
              : '<p class="muted">لا توجد نواقص في الإكسسوارات المستمرة.</p>'
          }`
        : '';

    const modelSection =
      modalAlertTab === 'all' || modalAlertTab === 'custom_model'
        ? `<div class="p-sec">ثانياً: نواقص إكسسوارات الموديلات المخصصة (Model-Specific — ${modelDeficits.length} صنف)</div>
          ${
            modelDeficits.length > 0
              ? `<table>
                  <thead>
                    <tr>
                      <th style="width:4%">م</th>
                      <th style="width:6%">الصورة</th>
                      <th style="width:10%">الكود</th>
                      <th class="text-right" style="width:20%">اسم الإكسسوار</th>
                      <th style="width:11%">الموديل المخصص</th>
                      <th style="width:10%">الكمية الموردة</th>
                      <th style="width:11%">الكمية المستهدفة</th>
                      <th style="width:12%">العجز المطلوب توريده</th>
                      <th class="text-right" style="width:16%">المورد ورقم الهاتف</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${modelDeficits
                      .map(({ item, supplier, threshold, deficit }, idx) => {
                        const imgSrc = safeImageSrc(item.image);
                        return `<tr>
                          <td class="num muted">${idx + 1}</td>
                          <td>${
                            imgSrc
                              ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.name)}" class="acc-thumb" onerror="this.style.display='none'" />`
                              : '—'
                          }</td>
                          <td class="mono"><strong>${escapeHtml(item.code)}</strong></td>
                          <td class="text-right"><strong>${escapeHtml(item.name)}</strong></td>
                          <td><strong>موديل ${escapeHtml(item.custom_model_code || 'خاص')}</strong></td>
                          <td class="num">${item.delivered_quantity ?? item.quantity} ${escapeHtml(item.unit)}</td>
                          <td class="num"><strong>${threshold} ${escapeHtml(item.unit)}</strong></td>
                          <td class="num bad"><strong>${deficit} ${escapeHtml(item.unit)}</strong></td>
                          <td class="text-right">${escapeHtml(supplier?.name || 'مورد عام')}${
                            supplier?.phone ? ` (${escapeHtml(supplier.phone)})` : ''
                          }</td>
                        </tr>`;
                      })
                      .join('')}
                  </tbody>
                </table>`
              : '<p class="muted">لا توجد نواقص في إكسسوارات الموديلات المخصصة.</p>'
          }`
        : '';

    const bodyHtml = `
      ${stockSection}
      ${modelSection}
      ${renderSignatureBar(['أمين مخزن الإكسسوارات', 'مسؤول المشتريات', 'اعتماد مدير الإنتاج'], true)}
    `;

    return {
      documentTitle: 'كشف طلبيات ونواقص الإكسسوارات العاجلة',
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings?.site_name,
        logo: globalSettings?.logo,
        title: 'كشف طلبيات ونواقص الإكسسوارات العاجلة (شراء وتوريد)',
        subtitle: `التصنيف: ${scopeLabel}`,
        metaItems: [`إجمالي النواقص: ${lowStockItems.length.toLocaleString('en-US')} صنف`]
      },
      bodyHtml,
      extraCss: `
        .acc-thumb { width: 24px; height: 24px; object-fit: contain; border: 1px solid #cbd5e1; border-radius: 3px; background: #fff; display: block; margin: 0 auto; }
      `,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة ورقة النواقص.'
    };
  };

  const handlePrintAccessoriesAlerts = () => {
    logClientPrintAction(
      'مخزن الإكسسوارات',
      'طباعة ورقة طلبيات نواقص الإكسسوارات للمشتريات',
      'نواقص الإكسسوارات'
    );
    openUnifiedPrintWindow(buildAccessoriesAlertsPrintOptions());
  };

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden">
      {/* Top Tabs: Inventory grid vs. Model Issue Permits (أذونات صرف الموديلات) */}
      <div className="flex items-center gap-2 bg-white dark:bg-[#1e1f20] rounded-2xl p-1.5 border border-slate-200/80 dark:border-[#3c4043] shadow-xs w-full sm:w-fit">
        <button
          type="button"
          onClick={() => setActiveTab('inventory')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
            activeTab === 'inventory'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>جرد المخزن</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
              activeTab === 'inventory'
                ? 'bg-white/20 text-white'
                : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
            }`}
          >
            {totalItemsCount}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('permits')}
          className={`flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-black transition cursor-pointer ${
            activeTab === 'permits'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <ClipboardList className="w-4 h-4" />
          <span>إذونات صرف الموديل</span>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
              activeTab === 'permits'
                ? 'bg-white/20 text-white'
                : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300'
            }`}
          >
            {pendingPermitsCount}
          </span>
        </button>
      </div>

      {activeTab === 'inventory' && (
        <>
      {/* Top Header & Overview Stats */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="p-2 bg-pink-100 dark:bg-pink-950/50 text-pink-700 dark:text-pink-300 rounded-2xl">
                <Sparkles className="w-5 h-5" />
              </span>
              <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">مخزن الإكسسوارات والمستلزمات</h2>
              <span className="text-xs font-bold px-2.5 py-0.5 bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] rounded-full border border-slate-200 dark:border-[#3c4043]">
                {totalItemsCount} صنف مسجل
              </span>
            </div>
            <p className="text-sm text-slate-500 dark:text-[#9aa0a6] mt-1">
              إدارة كميات وأنواع مستلزمات الإنتاج (بادجات، ورود، دانتيل، سوست، تيكت) بأصناف رصيد مستمر أو استخدام مخصص لموديل معين.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setHistoryItemFilter(null);
                setHistorySearch('');
                setShowHistoryModal(true);
              }}
              className="flex items-center gap-1.5 px-4 py-2 bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold rounded-full transition cursor-pointer"
              title="عرض سجل جميع حركات الإكسسوارات (توريد وصرف)"
            >
              <span>📜 سجل حركات الإكسسوارات</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPrintInventoryModal(true)}
              className="flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-bold rounded-full shadow-xs transition cursor-pointer"
              title="طباعة كشف جرد مفصل لمخزن الإكسسوارات"
            >
              <Printer className="w-4 h-4" />
              <span>🖨️ طباعة تقرير الجرد</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPrintAlertsModal(true)}
              className="flex items-center gap-1.5 px-4 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-bold rounded-full shadow-xs transition cursor-pointer"
              title="طباعة ورقة النواقص مفصلة للمشتريات"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>📋 طباعة ورقة النواقص</span>
            </button>

            <button
              type="button"
              onClick={exportAccessoryInventoryCsv}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-bold rounded-full transition shadow-xs cursor-pointer"
              title="تصدير شيت إكسيل"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>📊 تصدير Excel (الجرد)</span>
            </button>

            <button
              type="button"
              onClick={exportAccessoryTransactionsCsv}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-bold rounded-full transition shadow-xs cursor-pointer"
              title="تصدير حركات الإكسسوارات"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>📊 تصدير Excel (الحركات)</span>
            </button>

            {canAccessoryCycleCount && (
              <button
                type="button"
                onClick={() => openCycleCountModal(null)}
                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-full shadow-sm transition cursor-pointer"
                title="الجرد الفعلي الدوري وتسوية أرصدة مخزن الإكسسوارات"
              >
                <Scale className="w-4 h-4" />
                <span>الجرد الفعلي للإكسسوارات</span>
              </button>
            )}

            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => setShowAddTypeModal(true)}
                  className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold rounded-full transition cursor-pointer"
                >
                  <FolderPlus className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>إضافة تصنيف</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowAddModal(true)}
                  className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-full shadow-xs transition cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ إضافة إكسسوار</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="mt-6 pt-5 border-t border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 overflow-x-auto w-full sm:w-auto pb-1 sm:pb-0">
            <button
              type="button"
              onClick={() => setSelectedTypeId('all')}
              className={`px-3 py-1.5 rounded-full text-xs font-bold transition shrink-0 cursor-pointer ${
                selectedTypeId === 'all'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
              }`}
            >
              الكل ({accessoryItems.length})
            </button>
            {accessoryTypes.map((t) => {
              const count = accessoryItems.filter((i) => i.type_id === t.id).length;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedTypeId(t.id)}
                  className={`px-3 py-1.5 rounded-full text-xs font-bold transition shrink-0 cursor-pointer ${
                    selectedTypeId === t.id
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
                  }`}
                >
                  {t.name} ({count})
                </button>
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setShowLowStockOnly((prev) => !prev)}
              className={`px-3 py-1.5 rounded-full text-xs font-black transition shrink-0 border cursor-pointer ${
                showLowStockOnly
                  ? 'bg-amber-500 text-white border-amber-600 shadow-xs'
                  : 'bg-white dark:bg-[#1e1f20] text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-800/60 hover:bg-amber-50 dark:hover:bg-amber-950/50'
              }`}
              title="عرض الأصناف التي وصلت إلى حد التنبيه أو أقل فقط"
            >
              ⚠️ النواقص فقط ({lowStockCount})
            </button>

            <button
              type="button"
              onClick={() => {
                setShowAllItems((prev) => !prev);
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-full text-xs font-black transition shrink-0 border cursor-pointer ${
                showAllItems
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#323438]'
              }`}
              title={
                showAllItems
                  ? 'العودة لعرض الإكسسوارات مقسّمة على صفحات'
                  : 'عرض جميع الإكسسوارات في صفحة واحدة مستمرة بدون تقسيم'
              }
            >
              {showAllItems ? 'تفعيل الصفحات' : 'عرض الكل (بدون صفحات)'}
            </button>

            <SortBySelect
              value={accSortBy}
              onChange={(v) => setAccSortBy(v as AccSortKey)}
              options={ACC_SORT_OPTIONS}
            />

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute start-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="بحث بالاسم، الكود، أو الموديل..."
                className="w-full ps-9 pe-3 py-1.5 bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-full text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-slate-900 dark:text-[#e3e3e3]"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Range & Pagination Status Bar */}
      {totalFilteredCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
          <span className="tabular-nums">
            عرض{' '}
            <strong className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
              {rangeStart.toLocaleString('en-US')}–{rangeEnd.toLocaleString('en-US')}
            </strong>{' '}
            من أصل{' '}
            <strong className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
              {totalFilteredCount.toLocaleString('en-US')}
            </strong>{' '}
            إكسسوار
          </span>
          {showAllItems && totalFilteredCount > ITEMS_PER_PAGE && (
            <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-bold">
              وضع العرض الكامل مفعّل ({totalFilteredCount.toLocaleString('en-US')} صنف)
            </span>
          )}
        </div>
      )}

      {/* Main Accessories Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
        {displayedAccessories.map((item) => {
          const supplier = suppliers.find((s) => s.id === item.supplier_id);
          const available = Number((item.quantity - item.reserved_quantity).toFixed(3));
          const isCustom = item.usage_type === 'custom_model';
          const isCarryover = item.usage_type === 'carryover';
          const threshold = Number(item.min_threshold ?? 0);
          const isLow =
            !isCarryover &&
            (isCustom
              ? !item.withdrawn_for_model &&
                (item.target_quantity ?? threshold) > (item.delivered_quantity ?? item.quantity)
              : threshold > 0 && available < threshold);

          return (
            <div
              key={item.id}
              className={`bg-white dark:bg-[#1e1f20] rounded-3xl border transition overflow-hidden flex flex-col justify-between group ${
                isLow ? 'border-amber-300 dark:border-amber-800/60 ring-2 ring-amber-400/20' : 'border-slate-200 dark:border-[#3c4043] shadow-xs hover:shadow-md'
              }`}
            >
              <div>
                <div className="h-40 w-full overflow-hidden bg-slate-100 dark:bg-[#28292c] border-b border-slate-100 dark:border-[#3c4043] relative">
                  <ZoomableImage
                    src={item.image}
                    thumbSrc={item.image_thumb}
                    alt={item.name}
                    downloadName={`${item.code || item.name}.jpg`}
                    placeholderVariant="accessory"
                    className="w-full h-full object-contain bg-white dark:bg-[#1e1f20] p-2 group-hover:scale-105 transition-transform duration-300"
                  />

                  {/* Top Badges */}
                  <div className="absolute top-2 start-2 flex flex-col gap-1 items-start">
                    <span className="px-2 py-0.5 text-[10px] font-black bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] rounded-md font-mono shadow-2xs">
                      {item.code}
                    </span>
                    <span className="px-2 py-0.5 text-[10px] font-bold bg-pink-600/90 text-white rounded-md">
                      {item.type_name}
                    </span>
                    {isCustom && (
                      <span className="px-2 py-0.5 text-[10px] font-black bg-amber-500 text-white rounded-md shadow-2xs">
                        خاص بموديل {item.custom_model_code}
                      </span>
                    )}
                    {isCarryover && (
                      <span className="px-2 py-0.5 text-[10px] font-black bg-slate-500 text-white rounded-md shadow-2xs">
                        📦 رصيد سابق / مرحّل
                      </span>
                    )}
                  </div>

                  {(canAccessoryCycleCount || canEdit) && (
                    <div className="absolute top-2 end-2 flex items-center gap-1">
                      {canAccessoryCycleCount && (
                        <button
                          type="button"
                          onClick={() => openCycleCountModal(item.id)}
                          className="p-1.5 bg-white/95 dark:bg-[#28292c] hover:bg-emerald-50 dark:hover:bg-[#323438] text-emerald-700 dark:text-emerald-400 border border-slate-200 dark:border-[#3c4043] rounded-lg shadow-xs transition cursor-pointer"
                          title="جرد فعلي لهذا الصنف"
                          aria-label={`جرد فعلي للصنف ${item.code || item.name}`}
                        >
                          <Scale className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {canEdit && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(item)}
                            className="p-1.5 bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] rounded-lg shadow-xs transition cursor-pointer"
                            title="تعديل بيانات وحد التنبيه للصنف"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                window.confirm(
                                  `هل أنت متأكد من حذف الإكسسوار "${item.name}" (${item.code}) نهائياً من المخزن؟`
                                )
                              ) {
                                deleteAccessoryItem(item.id);
                              }
                            }}
                            className="p-1.5 bg-rose-600/90 text-white rounded-lg shadow-xs hover:bg-rose-700 transition cursor-pointer"
                            title="حذف الصنف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="p-4 space-y-2">
                  <h3 className="font-bold text-slate-900 dark:text-[#e3e3e3] text-sm line-clamp-1" title={item.name}>
                    {item.name}
                  </h3>

                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-[#9aa0a6]">
                    <span className="truncate">{supplier?.name || 'مورد عام'}</span>
                    {supplier?.phone && (
                      <span className="font-mono text-[11px] text-slate-600 dark:text-[#c4c7c5]">{supplier.phone}</span>
                    )}
                  </div>

                  <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-100 dark:border-[#3c4043] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <span className="text-[10px] text-slate-400 block">المتاح للتصميم:</span>
                        <strong className={`text-base font-black font-mono ${isLow ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-[#e3e3e3]'}`}>
                          {formatAccQty(available)} {item.unit}
                        </strong>
                      </div>

                      <div className="text-end">
                        <span className="text-[10px] text-slate-400 block">
                          {isCustom ? 'الكمية المستهدفة:' : 'حد التنبيه:'}
                        </span>
                        <div className="flex items-center gap-1 justify-end">
                          <span className="text-xs font-bold font-mono text-slate-700 dark:text-[#e3e3e3]">
                            {isCustom
                              ? `${formatAccQty(item.target_quantity ?? threshold)} ${item.unit}`
                              : isCarryover || threshold <= 0
                              ? 'ملغي (0)'
                              : `${formatAccQty(threshold)} ${item.unit}`}
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => handleOpenEdit(item)}
                              className="text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 p-0.5 rounded cursor-pointer"
                              title="تعديل حد التنبيه"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-slate-200/70 dark:border-[#3c4043] pt-1.5 text-[10px] font-bold">
                      <span className="text-slate-500 dark:text-[#9aa0a6]">
                        الرصيد الفعلي:{' '}
                        <strong className="text-slate-800 dark:text-[#e3e3e3] font-mono">{formatAccQty(item.quantity)} {item.unit}</strong>
                      </span>
                      <span className="text-slate-500 dark:text-[#9aa0a6]">
                        محجوز للموديلات:{' '}
                        <strong className="text-pink-700 dark:text-pink-300 font-mono">{formatAccQty(item.reserved_quantity)} {item.unit}</strong>
                      </span>
                    </div>
                  </div>

                  {canViewAccessoryPrices() && (
                    <div className="p-2.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-bold text-emerald-900 dark:text-emerald-200 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span>سعر الوحدة:</span>
                        <strong className="font-black">
                          {Number(item.price_per_unit || 0).toLocaleString('en-US')} ج.م
                        </strong>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>إجمالي قيمة الرصيد:</span>
                        <strong className="font-black">
                          {Number(
                            (
                              Number(item.price_per_unit || 0) * Number(item.quantity || 0)
                            ).toFixed(2)
                          ).toLocaleString('en-US')}{' '}
                          ج.م
                        </strong>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="p-3 border-t border-slate-100 dark:border-[#3c4043] grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => handleOpenTransaction(item, 'deduct')}
                  className="py-2 px-2 bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-800 dark:text-[#e3e3e3] text-xs font-bold rounded-xl transition flex items-center justify-center gap-1 cursor-pointer"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-slate-600 dark:text-[#c4c7c5]" />
                  <span>صرف / إضافة</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleOpenReorder(item)}
                  className="py-2 px-2 bg-amber-500 hover:bg-amber-600 text-white text-xs font-black rounded-xl transition flex items-center justify-center gap-1 shadow-xs cursor-pointer"
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>طلب توريد</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setHistoryItemFilter(item.id);
                    setHistorySearch('');
                    setShowHistoryModal(true);
                  }}
                  className="py-2 px-2 bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-xs font-bold rounded-xl transition flex items-center justify-center gap-1 cursor-pointer"
                  title="عرض سجل حركات هذا الصنف فقط"
                >
                  <span>📜 الحركات</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Pagination Controls */}
      {!showAllItems && totalPages > 1 && (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] px-4 py-3 shadow-xs flex flex-col sm:flex-row items-center justify-between gap-3">
          <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5] tabular-nums">
            عرض{' '}
            <strong className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
              {rangeStart.toLocaleString('en-US')}–{rangeEnd.toLocaleString('en-US')}
            </strong>{' '}
            من أصل{' '}
            <strong className="font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
              {totalFilteredCount.toLocaleString('en-US')}
            </strong>{' '}
            إكسسوار
          </span>

          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <button
              type="button"
              disabled={safeCurrentPage <= 1}
              onClick={() => handleGoToPage(safeCurrentPage - 1)}
              className="flex items-center gap-1 px-3.5 py-1.5 rounded-full border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
              <span>السابق</span>
            </button>

            {visiblePageNumbers.map((entry, idx) =>
              entry === 'ellipsis' ? (
                <span
                  key={`acc-ellipsis-${idx}`}
                  className="px-2 py-1 text-xs font-bold text-slate-400 dark:text-[#9aa0a6] select-none"
                >
                  …
                </span>
              ) : (
                <button
                  key={`acc-page-${entry}`}
                  type="button"
                  onClick={() => handleGoToPage(entry)}
                  className={`min-w-[34px] h-[34px] px-2.5 rounded-full text-xs font-black font-mono transition cursor-pointer ${
                    entry === safeCurrentPage
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438] border border-slate-200 dark:border-[#3c4043]'
                  }`}
                >
                  {entry.toLocaleString('en-US')}
                </button>
              )
            )}

            <button
              type="button"
              disabled={safeCurrentPage >= totalPages}
              onClick={() => handleGoToPage(safeCurrentPage + 1)}
              className="flex items-center gap-1 px-3.5 py-1.5 rounded-full border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-[#323438] transition cursor-pointer"
            >
              <span>التالي</span>
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
        </>
      )}

      {/* Model Issue Permits Tab (أذونات صرف الموديلات) */}
      {activeTab === 'permits' && (
        <div className="space-y-5">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-5 border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="p-2 bg-blue-100 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 rounded-2xl">
                    <ClipboardList className="w-5 h-5" />
                  </span>
                  <h2 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">أذونات صرف إكسسوارات الموديلات</h2>
                  <span className="text-xs font-bold px-2.5 py-0.5 bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 rounded-full border border-amber-200 dark:border-amber-800/60">
                    {permitGroups.pending.length} موديل بانتظار الصرف
                  </span>
                </div>
                <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-1 leading-relaxed">
                  الإكسسوار يبقى محجوزاً (خارج «المتاح للتصميم») حتى يؤكّد أمين المخزن الصرف الفعلي هنا.
                  يتم خصم الكميات من الرصيد الفعلي وإصدار إذن صرف A4 قابل للطباعة.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <div className="flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] rounded-xl p-1">
                  <button
                    type="button"
                    onClick={() => setPermitStatusFilter('pending')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      permitStatusFilter === 'pending'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                    }`}
                  >
                    بانتظار الصرف ({permitGroups.pending.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPermitStatusFilter('issued')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      permitStatusFilter === 'issued'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                    }`}
                  >
                    تم صرفها ({permitGroups.issued.length})
                  </button>
                </div>
                <SortBySelect
                  value={permitSortBy}
                  onChange={(v) => setPermitSortBy(v as PermitSortKey)}
                  options={PERMIT_SORT_OPTIONS}
                />
                <div className="relative w-full sm:w-60">
                  <Search className="w-4 h-4 text-slate-400 absolute start-3 top-2.5" />
                  <input
                    type="text"
                    value={permitSearch}
                    onChange={(e) => setPermitSearch(e.target.value)}
                    placeholder="بحث بكود الموديل أو اسم الإكسسوار..."
                    className="w-full ps-9 pe-3 py-1.5 bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-full text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-slate-900 dark:text-[#e3e3e3]"
                  />
                </div>
              </div>
            </div>
          </div>
          {visiblePermitGroups.length === 0 ? (
            <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-dashed border-slate-300 dark:border-[#3c4043] p-10 text-center">
              <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto mb-2" />
              <p className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                {permitIssuedMode
                  ? 'لا توجد أذونات صرف مؤكّدة بعد.'
                  : 'لا توجد إكسسوارات بانتظار الصرف حالياً.'}
              </p>
              <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-1">
                {permitIssuedMode
                  ? 'ستظهر هنا الموديلات التي تم تسليم إكسسواراتها من المخزن.'
                  : 'عند إضافة إكسسوارات لموديل في التصميم سيظهر إذن صرفه هنا تلقائياً.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              {visiblePermitGroups.map((group) => {
                const model = group.model;
                const form = getPermitForm(model.id);
                const busy = permitBusy === model.id;
                return (
                  <div
                    key={model.id}
                    className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200 dark:border-[#3c4043] shadow-xs overflow-hidden flex flex-col"
                  >
                    <div className="p-4 border-b border-slate-100 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-black bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 px-2 py-0.5 rounded-md">
                            {model.model_code}
                          </span>
                          <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                            {model.status || '—'}
                          </span>
                          <span
                            className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${
                              permitIssuedMode
                                ? 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                : 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                            }`}
                          >
                            {permitIssuedMode
                              ? 'تم الصرف'
                              : `${group.lines.length} صنف بانتظار الصرف`}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-1">
                          نوع الموديل:{' '}
                          <strong className="text-slate-700 dark:text-[#e3e3e3]">{model.model_type || '—'}</strong>
                          {' | '}العدد المستهدف:{' '}
                          <strong className="text-slate-700 dark:text-[#e3e3e3]">
                            {Number(model.target_cut_quantity || 0).toLocaleString('en-US')}
                          </strong>{' '}
                          قطعة
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handlePrintPermit(group, permitIssuedMode)}
                        className="shrink-0 flex items-center gap-1 px-2.5 py-1.5 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-[11px] font-bold rounded-lg transition cursor-pointer"
                        title="طباعة إذن الصرف A4"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>طباعة</span>
                      </button>
                    </div>

                    {!permitIssuedMode && (
                      <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 border-b border-slate-100 dark:border-[#3c4043]">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                            اسم المستلم (اختياري)
                          </label>
                          <input
                            type="text"
                            value={form.issuedTo}
                            onChange={(e) => setPermitFormField(model.id, 'issuedTo', e.target.value)}
                            placeholder="اسم من يستلم الإكسسوارات"
                            className="w-full px-3 py-1.5 bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-slate-900 dark:text-[#e3e3e3]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                            ملاحظات (اختياري)
                          </label>
                          <input
                            type="text"
                            value={form.notes}
                            onChange={(e) => setPermitFormField(model.id, 'notes', e.target.value)}
                            placeholder="ملاحظات تُطبع على الإذن"
                            className="w-full px-3 py-1.5 bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-slate-900 dark:text-[#e3e3e3]"
                          />
                        </div>
                      </div>
                    )}

                    {permitIssuedMode && (
                      <div className="px-4 py-2.5 bg-emerald-50/60 dark:bg-emerald-950/40 border-b border-emerald-100 dark:border-emerald-800/60 text-[11px] font-bold text-emerald-900 dark:text-emerald-200 flex flex-wrap gap-x-4 gap-y-1">
                        <span>المستلم: {group.lines[0]?.issued_to || '—'}</span>
                        <span>المنفّذ: {group.lines[0]?.issued_by || '—'}</span>
                        <span>التاريخ: {group.lines[0]?.issued_at || '—'}</span>
                      </div>
                    )}

                    <div className="p-4 space-y-2 flex-1">
                      <div className="grid grid-cols-12 gap-2 text-[10px] font-black text-slate-500 dark:text-[#9aa0a6] px-1">
                        <span className="col-span-5">الإكسسوار</span>
                        <span className="col-span-2 text-center">القسم</span>
                        <span className="col-span-2 text-center">المطلوب</span>
                        <span className="col-span-3 text-center">
                          {permitIssuedMode ? 'المصروف' : 'الكمية للصرف'}
                        </span>
                      </div>

                      {group.lines.map((line) => {
                        const stockItem = line.accessory_id
                          ? accessoryItems.find((it) => it.id === line.accessory_id)
                          : undefined;
                        const stockQty = Number(stockItem?.quantity ?? 0);
                        const required = resolvePermitQuantity(model.id, line);
                        const insufficient = !permitIssuedMode && required > stockQty;
                        const partLabel = PERMIT_PART_LABELS[line.target_type || ''] || 'تيشرت';
                        return (
                          <div
                            key={line.id}
                            className={`grid grid-cols-12 gap-2 items-center rounded-xl border px-2 py-1.5 ${
                              insufficient
                                ? 'border-rose-300 dark:border-rose-800/60 bg-rose-50/60 dark:bg-rose-950/40'
                                : 'border-slate-200 dark:border-[#3c4043] bg-slate-50/50 dark:bg-[#28292c]'
                            }`}
                          >
                            <div className="col-span-5 min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="font-mono text-[10px] bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] px-1 py-0.5 rounded shrink-0">
                                  {line.accessory_code || '—'}
                                </span>
                                <span
                                  className="text-xs font-bold text-slate-800 dark:text-[#e3e3e3] truncate"
                                  title={line.accessory_name}
                                >
                                  {line.accessory_name}
                                </span>
                              </div>
                              <span
                                className={`text-[10px] font-bold ${
                                  insufficient ? 'text-rose-700 dark:text-rose-300' : 'text-slate-500 dark:text-[#9aa0a6]'
                                }`}
                              >
                                رصيد المخزن: {stockQty} {line.unit || 'قطعة'}
                                {insufficient && ' — غير كافٍ'}
                              </span>
                            </div>
                            <div className="col-span-2 text-center">
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]">
                                {partLabel}
                              </span>
                            </div>
                            <div className="col-span-2 text-center text-xs font-black font-mono text-slate-700 dark:text-[#e3e3e3]">
                              {formatAccQty(line.planned_quantity || 0)}
                            </div>
                            <div className="col-span-3 flex justify-center">
                              {permitIssuedMode ? (
                                <span className="text-xs font-black font-mono text-emerald-700 dark:text-emerald-300">
                                  {formatAccQty(line.issued_quantity ?? line.planned_quantity ?? 0)}{' '}
                                  {line.unit || 'قطعة'}
                                </span>
                              ) : (
                                <input
                                  type="number"
                                  min={0}
                                  step="0.001"
                                  value={Number.isFinite(required) ? required : 0}
                                  onChange={(e) =>
                                    setPermitQuantity(
                                      model.id,
                                      line.id,
                                      Math.max(0, Number(e.target.value) || 0)
                                    )
                                  }
                                  className="w-20 px-2 py-1 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-lg text-xs text-center font-bold focus:outline-hidden focus:ring-2 focus:ring-blue-500 text-slate-900 dark:text-[#e3e3e3]"
                                />
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {!permitIssuedMode && (
                      <div className="p-3 border-t border-slate-100 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#28292c] flex items-center justify-between gap-2">
                        <div className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                          إجمالي القطع المطلوب صرفها:{' '}
                          <strong className="text-slate-900 dark:text-[#e3e3e3]">
                            {group.lines
                              .reduce(
                                (sum, line) => sum + resolvePermitQuantity(model.id, line),
                                0
                              )
                              .toLocaleString('en-US')}
                          </strong>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleConfirmIssue(group)}
                          className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-xs font-black rounded-xl shadow-xs transition cursor-pointer"
                        >
                          <PackageCheck className="w-4 h-4" />
                          <span>{busy ? 'جارٍ الصرف...' : 'تأكيد الصرف والخصم'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* MODAL 0: ADD ACCESSORY TYPE */}
      {showAddTypeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#3c4043] pb-3">
              <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">إضافة تصنيف إكسسوارات جديد</h3>
              <button onClick={() => setShowAddTypeModal(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateType} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">اسم التصنيف *</label>
                <input
                  type="text"
                  required
                  value={newTypeNameInput}
                  onChange={(e) => setNewTypeNameInput(e.target.value)}
                  placeholder="مثال: زراير، كباسين، كمر..."
                  className="w-full px-3 py-2 border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الوصف (اختياري)</label>
                <input
                  type="text"
                  value={newTypeDescInput}
                  onChange={(e) => setNewTypeDescInput(e.target.value)}
                  placeholder="وصف مختصر..."
                  className="w-full px-3 py-2 border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddTypeModal(false)}
                  className="px-4 py-2 text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] rounded-full cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-full cursor-pointer"
                >
                  حفظ التصنيف
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 1: ADD ACCESSORY ITEM (No price fields, dynamic minThreshold) */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
            <div className="p-5 border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-between bg-slate-50 dark:bg-[#28292c]/80">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-indigo-600 text-white rounded-xl">
                  <Plus className="w-5 h-5" />
                </div>
                <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">إضافة إكسسوار / مستلزم جديد</h3>
              </div>
              <button onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3]">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateAccessory} className="p-6 overflow-y-auto space-y-4">
              {/* Usage Type Selection */}
              <div className="p-3.5 bg-blue-50/70 dark:bg-blue-950/40 rounded-2xl border border-blue-200 dark:border-blue-800/60 space-y-2">
                <label className="block text-xs font-black text-blue-950 dark:text-blue-200">نوع استخدام الإكسسوار:</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex items-center gap-2 p-2.5 bg-white dark:bg-[#1e1f20] rounded-xl border border-blue-200 dark:border-blue-800/60 cursor-pointer">
                    <input
                      type="radio"
                      name="usageType"
                      checked={addForm.usageType === 'stock'}
                      onChange={() =>
                        setAddForm({
                          ...addForm,
                          usageType: 'stock',
                          minThreshold: addForm.minThreshold > 0 ? addForm.minThreshold : 10
                        })
                      }
                      className="text-blue-600 dark:text-blue-400"
                    />
                    <div>
                      <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3] block">رصيد مستمر (Stock)</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">صنف دائم يطلب عند انخفاض حد التنبيه</span>
                    </div>
                  </label>

                  <label className="flex items-center gap-2 p-2.5 bg-white dark:bg-[#1e1f20] rounded-xl border border-blue-200 dark:border-blue-800/60 cursor-pointer">
                    <input
                      type="radio"
                      name="usageType"
                      checked={addForm.usageType === 'custom_model'}
                      onChange={() => setAddForm({ ...addForm, usageType: 'custom_model' })}
                      className="text-blue-600 dark:text-blue-400"
                    />
                    <div>
                      <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3] block">استخدام واحد لموديل معين</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">ينتهي طلبه بمجرد توريد وسحب الكمية</span>
                    </div>
                  </label>

                  <label className="flex items-center gap-2 p-2.5 bg-white dark:bg-[#1e1f20] rounded-xl border border-blue-200 dark:border-blue-800/60 cursor-pointer">
                    <input
                      type="radio"
                      name="usageType"
                      checked={addForm.usageType === 'carryover'}
                      onChange={() =>
                        setAddForm({ ...addForm, usageType: 'carryover', minThreshold: 0 })
                      }
                      className="text-blue-600 dark:text-blue-400"
                    />
                    <div>
                      <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3] block">📦 رصيد سابق / مرحّل</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">بضاعة موسم سابق تُصفّى (بدون تنبيهات)</span>
                    </div>
                  </label>
                </div>

                {addForm.usageType === 'custom_model' && (
                  <div className="pt-2 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الموديل المخصص له *</label>
                        <select
                          required
                          value={addForm.customModelCode}
                          onChange={(e) => {
                            const selectedCode = e.target.value;
                            const selectedModel = activeModels.find(
                              (m) => m.model_code === selectedCode
                            );
                            setAddForm({
                              ...addForm,
                              customModelCode: selectedCode,
                              targetQuantity: selectedModel
                                ? selectedModel.target_cut_quantity || 100
                                : addForm.targetQuantity
                            });
                          }}
                          className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#28292c] rounded-xl border border-blue-300 dark:border-blue-800/60 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                        >
                          <option value="">-- اختر الموديل --</option>
                          {activeModels.map((m) => (
                            <option key={m.id} value={m.model_code}>
                              {m.model_code} ({m.model_type || 'موديل'} — الهدف:{' '}
                              {m.target_cut_quantity})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الكمية المطلوبة للموديل *</label>
                        <input
                          type="number"
                          min="0"
                          step="0.001"
                          required
                          value={addForm.targetQuantity}
                          onChange={(e) => setAddForm({ ...addForm, targetQuantity: Number(e.target.value) })}
                          className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#28292c] rounded-xl border border-blue-300 dark:border-blue-800/60 focus:outline-hidden font-bold text-slate-900 dark:text-[#e3e3e3]"
                        />
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-blue-200 dark:border-blue-800/60 space-y-2">
                      <label className="flex items-start gap-2 text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={addForm.linkToModelAccessories}
                          onChange={(e) =>
                            setAddForm({
                              ...addForm,
                              linkToModelAccessories: e.target.checked
                            })
                          }
                          className="mt-0.5 text-blue-600 dark:text-blue-400"
                        />
                        <span>
                          إضافة هذا الإكسسوار تلقائياً إلى جدول إكسسوارات الموديل في قسم التصميم
                        </span>
                      </label>

                      {addForm.linkToModelAccessories && (
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">القسم المستهدف</label>
                            <select
                              value={addForm.linkSection}
                              onChange={(e) =>
                                setAddForm({
                                  ...addForm,
                                  linkSection: e.target.value as 'shirt' | 'pants' | 'jacket' | 'single'
                                })
                              }
                              className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#28292c] rounded-xl border border-blue-300 dark:border-blue-800/60 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                            >
                              <option value="shirt">تيشرت</option>
                              <option value="pants">بنطلون</option>
                              <option value="jacket">جاكيت</option>
                              <option value="single">قطعة واحدة</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">استهلاك القطعة الواحدة</label>
                            <input
                              type="number"
                              min="0.001"
                              step="0.001"
                              value={addForm.pieceConsumption}
                              onChange={(e) =>
                                setAddForm({
                                  ...addForm,
                                  pieceConsumption: Number(e.target.value)
                                })
                              }
                              className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#28292c] rounded-xl border border-blue-300 dark:border-blue-800/60 focus:outline-hidden font-bold text-slate-900 dark:text-[#e3e3e3]"
                            />
                          </div>
                        </div>
                      )}

                      {!addForm.customModelCode.trim() && (
                        <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                          اختر الموديل أولاً ليتم ربط الإكسسوار بجدول إكسسوارات الموديل تلقائياً.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">تصنيف الإكسسوار *</label>
                  <select
                    value={addForm.typeId}
                    onChange={(e) => setAddForm({ ...addForm, typeId: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  >
                    {accessoryTypes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">كود الصنف الفريد *</label>
                  <input
                    type="text"
                    required
                    placeholder="مثال: BDG-99"
                    value={addForm.code}
                    onChange={(e) => setAddForm({ ...addForm, code: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] font-mono uppercase focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">اسم الإكسسوار ووصفه *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: بادج نسر مذهب مطرز صدر"
                  value={addForm.name}
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الوحدة</label>
                  <select
                    value={addForm.unit}
                    onChange={(e) => setAddForm({ ...addForm, unit: e.target.value as AccessoryUnit })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  >
                    <option value="قطعة">قطعة</option>
                    <option value="دستة">دستة</option>
                    <option value="متر">متر</option>
                    <option value="باكو">باكو</option>
                    <option value="كيس">كيس</option>
                    <option value="كيلو">كيلو</option>
                    <option value="بكرة">بكرة</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الرصيد المستلم حالياً</label>
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    value={addForm.quantity}
                    onChange={(e) => setAddForm({ ...addForm, quantity: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] font-bold focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-amber-800 dark:text-amber-300 mb-1">حد التنبيه (الأمان)</label>
                  {addForm.usageType === 'carryover' ? (
                    <div className="px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] font-black text-slate-500 dark:text-[#9aa0a6]">
                      ملغي (0)
                    </div>
                  ) : (
                    <input
                      type="number"
                      min="0"
                      step="0.001"
                      required
                      value={addForm.minThreshold}
                      onChange={(e) => setAddForm({ ...addForm, minThreshold: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/40 font-black text-amber-950 dark:text-amber-200 focus:outline-hidden"
                    />
                  )}
                </div>
              </div>

              {addForm.usageType === 'stock' && (
                <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 space-y-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Number(addForm.minThreshold) <= 0}
                      onChange={(e) =>
                        setAddForm({ ...addForm, minThreshold: e.target.checked ? 0 : 10 })
                      }
                      className="rounded text-amber-600 dark:text-amber-400"
                    />
                    <span className="text-xs font-bold text-amber-950 dark:text-amber-200">
                      إلغاء حد تنبيه الأمان (لا تنبهني عند نفاد هذا الصنف)
                    </span>
                  </label>
                  {Number(addForm.minThreshold) <= 0 && (
                    <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                      🔕 التنبيهات معطّلة لهذا الصنف لأن حد التنبيه = 0. اكتب رقماً أكبر من صفر لإعادة تفعيلها.
                    </p>
                  )}
                </div>
              )}

              {canEditAccessoryPrices() && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">سعر الوحدة (ج.م)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={addForm.pricePerUnit}
                    onChange={(e) =>
                      setAddForm({ ...addForm, pricePerUnit: Number(e.target.value) })
                    }
                    placeholder="مثال: 12.50"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-emerald-300 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/40 font-bold text-emerald-950 dark:text-emerald-200 focus:outline-hidden"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] mt-1">
                    يُستخدم لحساب قيمة المخزون وتكلفة الإكسسوار داخل الموديل.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">المورد المعتمد</label>
                <select
                  value={addForm.supplierId}
                  onChange={(e) => setAddForm({ ...addForm, supplierId: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                >
                  <option value="">-- اختر مورد --</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.phone})
                    </option>
                  ))}
                </select>
              </div>

              {/* Image upload / URL */}
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">صورة الإكسسوار</label>
                <div className="relative border-2 border-dashed border-slate-300 dark:border-[#3c4043] rounded-2xl p-4 text-center hover:bg-slate-50 dark:hover:bg-[#28292c]/80 hover:border-blue-400 dark:hover:border-blue-700 transition">
                  <input
                    type="file"
                    accept="image/*"
                    disabled={imageUploading}
                    onChange={(e) => handleImageFileUpload(e, false)}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                  />
                  {imageUploading ? (
                    <div className="flex flex-col items-center justify-center py-6 gap-1">
                      <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">جارٍ رفع الصورة...</span>
                    </div>
                  ) : addForm.image ? (
                    <div className="flex flex-col items-center gap-1">
                      <ThumbImage
                        src={addForm.image}
                        alt="معاينة صورة الإكسسوار"
                        placeholderVariant="accessory"
                        compactPlaceholder
                        className="w-28 h-28 object-contain bg-white dark:bg-[#1e1f20] rounded-xl border border-slate-200 dark:border-[#3c4043] p-1"
                      />
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">اضغط لتغيير الصورة</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center py-6">
                      <Upload className="w-7 h-7 text-slate-400 mb-1" />
                      <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                        اضغط لرفع صورة الإكسسوار من جهازك
                      </span>
                      <span className="text-[10px] text-slate-400 mt-0.5">PNG أو JPG</span>
                    </div>
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="text-[10px] font-bold text-rose-600 dark:text-rose-400">{imageUploadError}</p>
                  {addForm.image && !imageUploading && (
                    <button
                      type="button"
                      onClick={() => setAddForm((prev) => ({ ...prev, image: '' }))}
                      className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      إزالة الصورة
                    </button>
                  )}
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-[#3c4043] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] rounded-full cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={imageUploading}
                  className="px-6 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-full shadow-md shadow-indigo-500/20 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                >
                  {imageUploading ? 'جارٍ رفع الصورة...' : 'حفظ الصنف'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 1.5: EDIT ACCESSORY ITEM (Allows editing min_threshold and all non-price fields) */}
      {showEditModal && editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
            <div className="p-5 border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-between bg-slate-50 dark:bg-[#28292c]/80">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-indigo-600 text-white rounded-xl">
                  <Pencil className="w-5 h-5" />
                </div>
                <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">
                  تعديل بيانات وحد التنبيه: {editingItem.name}
                </h3>
              </div>
              <button onClick={() => setShowEditModal(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3]">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmEdit} className="p-6 overflow-y-auto space-y-4">
              <div className="p-3.5 bg-blue-50/70 dark:bg-blue-950/40 rounded-2xl border border-blue-200 dark:border-blue-800/60 space-y-2">
                <label className="block text-xs font-black text-blue-950 dark:text-blue-200">نوع استخدام الإكسسوار:</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex items-center gap-2 p-2.5 bg-white dark:bg-[#1e1f20] rounded-xl border border-blue-200 dark:border-blue-800/60 cursor-pointer">
                    <input
                      type="radio"
                      name="editUsageType"
                      checked={editForm.usageType === 'stock'}
                      onChange={() =>
                        setEditForm({
                          ...editForm,
                          usageType: 'stock',
                          minThreshold: editForm.minThreshold > 0 ? editForm.minThreshold : 10
                        })
                      }
                      className="text-blue-600 dark:text-blue-400"
                    />
                    <div>
                      <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3] block">رصيد مستمر (Stock)</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">صنف دائم يطلب عند انخفاض حد التنبيه</span>
                    </div>
                  </label>

                  <label className="flex items-center gap-2 p-2.5 bg-white dark:bg-[#1e1f20] rounded-xl border border-blue-200 dark:border-blue-800/60 cursor-pointer">
                    <input
                      type="radio"
                      name="editUsageType"
                      checked={editForm.usageType === 'custom_model'}
                      onChange={() => setEditForm({ ...editForm, usageType: 'custom_model' })}
                      className="text-blue-600 dark:text-blue-400"
                    />
                    <div>
                      <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3] block">استخدام واحد لموديل معين</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">ينتهي طلبه بمجرد توريد وسحب الكمية</span>
                    </div>
                  </label>

                  <label className="flex items-center gap-2 p-2.5 bg-white dark:bg-[#1e1f20] rounded-xl border border-blue-200 dark:border-blue-800/60 cursor-pointer">
                    <input
                      type="radio"
                      name="editUsageType"
                      checked={editForm.usageType === 'carryover'}
                      onChange={() =>
                        setEditForm({ ...editForm, usageType: 'carryover', minThreshold: 0 })
                      }
                      className="text-blue-600 dark:text-blue-400"
                    />
                    <div>
                      <span className="font-bold text-xs text-slate-900 dark:text-[#e3e3e3] block">📦 رصيد سابق / مرحّل</span>
                      <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">بضاعة موسم سابق تُصفّى (بدون تنبيهات)</span>
                    </div>
                  </label>
                </div>

                {editForm.usageType === 'custom_model' && (
                  <div className="pt-2 grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">كود الموديل المخصص له *</label>
                      <input
                        type="text"
                        required
                        value={editForm.customModelCode}
                        onChange={(e) => setEditForm({ ...editForm, customModelCode: e.target.value })}
                        className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#28292c] rounded-xl border border-blue-300 dark:border-blue-800/60 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الكمية المطلوبة للموديل *</label>
                      <input
                        type="number"
                        min="0"
                        step="0.001"
                        required
                        value={editForm.targetQuantity}
                        onChange={(e) => setEditForm({ ...editForm, targetQuantity: Number(e.target.value) })}
                        className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#28292c] rounded-xl border border-blue-300 dark:border-blue-800/60 focus:outline-hidden font-bold text-slate-900 dark:text-[#e3e3e3]"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">تصنيف الإكسسوار *</label>
                  <select
                    value={editForm.typeId}
                    onChange={(e) => setEditForm({ ...editForm, typeId: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  >
                    {accessoryTypes.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">كود الصنف *</label>
                  <input
                    type="text"
                    required
                    value={editForm.code}
                    onChange={(e) => setEditForm({ ...editForm, code: e.target.value })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] font-mono uppercase focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">اسم الإكسسوار ووصفه *</label>
                <input
                  type="text"
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الوحدة</label>
                  <select
                    value={editForm.unit}
                    onChange={(e) => setEditForm({ ...editForm, unit: e.target.value as AccessoryUnit })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  >
                    <option value="قطعة">قطعة</option>
                    <option value="دستة">دستة</option>
                    <option value="متر">متر</option>
                    <option value="باكو">باكو</option>
                    <option value="كيس">كيس</option>
                    <option value="كيلو">كيلو</option>
                    <option value="بكرة">بكرة</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الرصيد الفعلي الحالي</label>
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    value={editForm.quantity}
                    onChange={(e) => setEditForm({ ...editForm, quantity: Number(e.target.value) })}
                    className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] font-bold focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-amber-800 dark:text-amber-300 mb-1">حد التنبيه (الأمان)</label>
                  {editForm.usageType === 'carryover' ? (
                    <div className="px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] font-black text-slate-500 dark:text-[#9aa0a6]">
                      ملغي (0)
                    </div>
                  ) : (
                    <input
                      type="number"
                      min="0"
                      step="0.001"
                      required
                      value={editForm.minThreshold}
                      onChange={(e) => setEditForm({ ...editForm, minThreshold: Number(e.target.value) })}
                      className="w-full px-3 py-2 text-xs rounded-xl border border-amber-300 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/40 font-black text-amber-950 dark:text-amber-200 focus:outline-hidden"
                    />
                  )}
                </div>
              </div>

              {editForm.usageType === 'stock' && (
                <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 space-y-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Number(editForm.minThreshold) <= 0}
                      onChange={(e) =>
                        setEditForm({ ...editForm, minThreshold: e.target.checked ? 0 : 10 })
                      }
                      className="rounded text-amber-600 dark:text-amber-400"
                    />
                    <span className="text-xs font-bold text-amber-950 dark:text-amber-200">
                      إلغاء حد تنبيه الأمان (لا تنبهني عند نفاد هذا الصنف)
                    </span>
                  </label>
                  {Number(editForm.minThreshold) <= 0 && (
                    <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300">
                      🔕 التنبيهات معطّلة لهذا الصنف لأن حد التنبيه = 0. اكتب رقماً أكبر من صفر لإعادة تفعيلها.
                    </p>
                  )}
                </div>
              )}

              {canEditAccessoryPrices() && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">سعر الوحدة (ج.م)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={editForm.pricePerUnit}
                    onChange={(e) =>
                      setEditForm({ ...editForm, pricePerUnit: e.target.value })
                    }
                    placeholder="اتركه فارغاً للإبقاء على السعر الحالي"
                    className="w-full px-3 py-2 text-xs rounded-xl border border-emerald-300 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/40 font-bold text-emerald-950 dark:text-emerald-200 focus:outline-hidden"
                  />
                  <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] mt-1">
                    تحديث السعر يؤثر على تقييم قيمة المخزون والتقارير المالية فقط.
                  </p>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">المورد المعتمد</label>
                <select
                  value={editForm.supplierId}
                  onChange={(e) => setEditForm({ ...editForm, supplierId: e.target.value })}
                  className="w-full px-3 py-2 text-xs rounded-xl border border-slate-300 dark:border-[#3c4043] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                >
                  <option value="">-- اختر مورد --</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.phone})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">تحديث صورة الإكسسوار</label>
                <div className="relative border-2 border-dashed border-slate-300 dark:border-[#3c4043] rounded-2xl p-4 text-center hover:bg-slate-50 dark:hover:bg-[#28292c]/80 hover:border-blue-400 dark:hover:border-blue-700 transition">
                  <input
                    type="file"
                    accept="image/*"
                    disabled={imageUploading}
                    onChange={(e) => handleImageFileUpload(e, true)}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
                  />
                  {imageUploading ? (
                    <div className="flex flex-col items-center justify-center py-6 gap-1">
                      <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">جارٍ رفع الصورة...</span>
                    </div>
                  ) : editForm.image ? (
                    <div className="flex flex-col items-center gap-1">
                      <ThumbImage
                        src={editForm.image}
                        alt="معاينة صورة الإكسسوار"
                        placeholderVariant="accessory"
                        compactPlaceholder
                        className="w-28 h-28 object-contain bg-white dark:bg-[#1e1f20] rounded-xl border border-slate-200 dark:border-[#3c4043] p-1"
                      />
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">اضغط لتغيير الصورة</span>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center py-6">
                      <Upload className="w-7 h-7 text-slate-400 mb-1" />
                      <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                        اضغط لرفع صورة الإكسسوار من جهازك
                      </span>
                      <span className="text-[10px] text-slate-400 mt-0.5">PNG أو JPG</span>
                    </div>
                  )}
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <p className="text-[10px] font-bold text-rose-600 dark:text-rose-400">{imageUploadError}</p>
                  {editForm.image && !imageUploading && (
                    <button
                      type="button"
                      onClick={() => setEditForm((prev) => ({ ...prev, image: '' }))}
                      className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      إزالة الصورة
                    </button>
                  )}
                </div>
              </div>

              {canAccessoryCycleCount && (
                <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-[#28292c] border border-emerald-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="block text-xs font-black text-emerald-900 dark:text-[#e3e3e3]">
                      مطابقة الرصيد الفعلي للصنف
                    </span>
                    <span className="block text-[10px] font-bold text-emerald-700 dark:text-[#c4c7c5]">
                      جرد وتسوية رصيد هذا الصنف فقط وتوثيق الفرق في سجل الجرد
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = editingItem.id;
                      setShowEditModal(false);
                      setEditingItem(null);
                      openCycleCountModal(targetId);
                    }}
                    className="shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
                  >
                    <span>⚖️ الجرد الفعلي لهذا الصنف</span>
                  </button>
                </div>
              )}

              <div className="pt-3 border-t border-slate-100 dark:border-[#3c4043] flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] rounded-full cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={imageUploading}
                  className="px-6 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded-full shadow-md shadow-indigo-500/20 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                >
                  {imageUploading ? 'جارٍ رفع الصورة...' : 'حفظ التعديلات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 1B: ACCESSORY TRANSACTION HISTORY */}
      {showHistoryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
            <div className="p-5 border-b border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-3 bg-indigo-50 dark:bg-indigo-950/40">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-indigo-600 text-white rounded-xl">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base text-indigo-950 dark:text-indigo-200">📜 سجل حركات الإكسسوارات</h3>
                  <p className="text-xs text-indigo-800 dark:text-indigo-300 font-bold">
                    {historyFilterItem
                      ? `حركات الصنف: ${historyFilterItem.code} — ${historyFilterItem.name}`
                      : 'كل حركات التوريد والصرف المسجلة على مخزن الإكسسوارات'}
                    <span className="mx-1.5">•</span>
                    عدد الحركات: {historyTransactions.length}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => exportAccessoryTransactionsCsv()}
                  className="px-4 py-2 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs transition flex items-center gap-1.5 cursor-pointer"
                  title="تصدير سجل الحركات إلى ملف CSV"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>تصدير CSV</span>
                </button>
                <button
                  onClick={() => setShowHistoryModal(false)}
                  className="text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 cursor-pointer"
                  title="إغلاق"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-4 border-b border-slate-100 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/80 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute start-3 top-2.5" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="بحث بالكود، اسم الصنف، مرجع الموديل، أو الملاحظات..."
                  className="w-full ps-9 pe-3 py-2 bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-xl text-xs focus:outline-hidden focus:ring-2 focus:ring-indigo-500 text-slate-900 dark:text-[#e3e3e3]"
                />
              </div>

              {historyItemFilter && (
                <button
                  type="button"
                  onClick={() => setHistoryItemFilter(null)}
                  className="px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
                >
                  عرض حركات كل الأصناف
                </button>
              )}
            </div>

            <div className="flex-1 overflow-auto p-4">
              {historyTransactions.length === 0 ? (
                <div className="text-center py-12 space-y-2">
                  <p className="text-3xl">📭</p>
                  <p className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">لا توجد حركات مسجلة</p>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-bold">
                    لم يتم تسجيل أي توريد أو صرف مطابق للفلاتر الحالية.
                  </p>
                </div>
              ) : (
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-slate-100 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] font-black">
                    <tr>
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-start">التاريخ والوقت</th>
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-start">الكود</th>
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-start">الصنف</th>
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-center">نوع الحركة</th>
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-center">الكمية</th>
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-center">مرجع الموديل</th>
                      {canViewAccessoryPrices() && (
                        <>
                          <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-center">سعر الوحدة</th>
                          <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-center">قيمة الحركة</th>
                        </>
                      )}
                      <th className="border border-slate-200 dark:border-[#3c4043] p-2 text-start">ملاحظات</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyTransactions.map((tx) => {
                      const isAdd = tx.operation === 'add';
                      const snapshot = Number(tx.unit_price_snapshot || 0);
                      const hasSnapshot =
                        tx.unit_price_snapshot !== null && tx.unit_price_snapshot !== undefined;

                      return (
                        <tr key={tx.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                          <td className="border border-slate-200 dark:border-[#3c4043] p-2 font-mono text-[11px] text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                            {tx.timestamp}
                          </td>
                          <td className="border border-slate-200 dark:border-[#3c4043] p-2 font-mono font-bold text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap">
                            {tx.accessory_code}
                          </td>
                          <td className="border border-slate-200 dark:border-[#3c4043] p-2 font-bold text-slate-900 dark:text-[#e3e3e3]">
                            {tx.accessory_name}
                          </td>
                          <td className="border border-slate-200 dark:border-[#3c4043] p-2 text-center">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                                isAdd
                                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                              }`}
                            >
                              {isAdd ? 'توريد / إضافة' : 'صرف / خصم'}
                            </span>
                          </td>
                          <td
                            className={`border border-slate-200 dark:border-[#3c4043] p-2 text-center font-black ${
                              isAdd ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-700 dark:text-rose-300'
                            }`}
                          >
                            {isAdd ? '+' : '−'}
                            {formatAccQty(tx.amount || 0)}
                          </td>
                          <td className="border border-slate-200 dark:border-[#3c4043] p-2 text-center font-bold text-slate-700 dark:text-[#e3e3e3] whitespace-nowrap">
                            {tx.model_code_ref || '—'}
                          </td>
                          {canViewAccessoryPrices() && (
                            <>
                              <td className="border border-slate-200 dark:border-[#3c4043] p-2 text-center font-bold text-slate-900 dark:text-[#e3e3e3]">
                                {hasSnapshot
                                  ? `${snapshot.toLocaleString('en-US')} ج.م`
                                  : '—'}
                              </td>
                              <td className="border border-slate-200 dark:border-[#3c4043] p-2 text-center font-black text-emerald-800 dark:text-emerald-300">
                                {hasSnapshot
                                  ? `${Number(
                                      (snapshot * Number(tx.amount || 0)).toFixed(2)
                                    ).toLocaleString('en-US')} ج.م`
                                  : '—'}
                              </td>
                            </>
                          )}
                          <td className="border border-slate-200 dark:border-[#3c4043] p-2 text-slate-600 dark:text-[#c4c7c5]">
                            {tx.notes || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            <div className="p-4 border-t border-slate-100 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/80 flex justify-end">
              <button
                type="button"
                onClick={() => setShowHistoryModal(false)}
                className="px-6 py-2 text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] rounded-full cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: PRINT INVENTORY REPORT — exact A4 final print sheet preview */}
      {showPrintInventoryModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in"
          onClick={() => setShowPrintInventoryModal(false)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[96vw] sm:w-full max-w-6xl h-[92vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 no-print bg-slate-50 dark:bg-[#28292c]/80 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-indigo-600 text-white rounded-xl">
                  <Printer className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">
                    معاينة تقرير جرد مخزن الإكسسوارات والمستلزمات (مطابق للطباعة النهائية A4)
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                    نفس تنسيق ورقة الطباعة النهائية بالضبط قبل إرسالها للطابعة
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintAccessoriesInventory}
                  className="px-5 py-2 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة الكشف (A4 أفقي)</span>
                </button>
                <button
                  onClick={() => setShowPrintInventoryModal(false)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-200/50 dark:hover:bg-[#323438] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <iframe
              title="معاينة جرد مخزن الإكسسوارات"
              srcDoc={buildPrintDocumentHtml({
                ...buildAccessoriesInventoryPrintOptions(),
                autoPrint: false
              })}
              className="w-full flex-1 border-0 bg-slate-200/70 dark:bg-[#323438]"
            />
          </div>
        </div>
      )}

      {/* MODAL 3: PRINT DEFICIT SHEET FOR PROCUREMENT — exact A4 final print sheet preview */}
      {showPrintAlertsModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs animate-in fade-in"
          onClick={() => setShowPrintAlertsModal(false)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[96vw] sm:w-full max-w-6xl h-[92vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 no-print bg-amber-50 dark:bg-amber-950/40 shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 bg-amber-500 text-white rounded-xl">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base text-amber-950 dark:text-amber-200">
                    ورقة طلبيات النواقص لعامل المشتريات والموردين (مطابقة للطباعة النهائية A4)
                  </h3>
                  <p className="text-xs text-amber-800 dark:text-amber-300">
                    كشف حصر العجز المطلوب شراؤه فوراً طبقاً للكميات المستهدفة والحدود الدنيا
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintAccessoriesAlerts}
                  className="px-5 py-2 rounded-full bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة ورقة المشتريات (A4 أفقي)</span>
                </button>
                <button
                  onClick={() => setShowPrintAlertsModal(false)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Tabs Bar */}
            <div className="px-6 py-2.5 bg-slate-100 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center gap-2 no-print overflow-x-auto shrink-0">
              <span className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] ms-1">عرض وتصفية التقرير:</span>
              <button
                type="button"
                onClick={() => setModalAlertTab('all')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  modalAlertTab === 'all' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
                }`}
              >
                <span>جميع النواقص</span>
                <span className={`px-1.5 py-0.2 text-[10px] rounded-full font-bold ${modalAlertTab === 'all' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'}`}>{lowStockItems.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setModalAlertTab('stock')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  modalAlertTab === 'stock' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
                }`}
              >
                <span>نواقص الإكسسوارات المستمرة (Stock)</span>
                <span className={`px-1.5 py-0.2 text-[10px] rounded-full font-bold ${modalAlertTab === 'stock' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'}`}>{stockDeficits.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setModalAlertTab('custom_model')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                  modalAlertTab === 'custom_model' ? 'bg-indigo-600 text-white shadow-xs' : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
                }`}
              >
                <span>نواقص إكسسوارات الموديلات (Model-Specific)</span>
                <span className={`px-1.5 py-0.2 text-[10px] rounded-full font-bold ${modalAlertTab === 'custom_model' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'}`}>{modelDeficits.length}</span>
              </button>
            </div>

            <iframe
              title="معاينة كشف طلبيات نواقص الإكسسوارات"
              srcDoc={buildPrintDocumentHtml({
                ...buildAccessoriesAlertsPrintOptions(),
                autoPrint: false
              })}
              className="w-full flex-1 border-0 bg-slate-200/70 dark:bg-[#323438]"
            />
          </div>
        </div>
      )}

      {/* MODAL 4: TRANSACTION (DEDUCT / ADD) */}
      {showTransactionModal && activeItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#3c4043] pb-3">
              <h3 className="font-extrabold text-sm text-slate-900 dark:text-[#e3e3e3]">
                تسجيل حركة: {activeItem.name} ({activeItem.code})
              </h3>
              <button onClick={() => setShowTransactionModal(false)} className="text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmTransaction} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTransForm({ ...transForm, operation: 'deduct' })}
                  className={`py-2 text-xs font-bold rounded-xl border cursor-pointer ${
                    transForm.operation === 'deduct' ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-400 dark:border-rose-700 text-rose-700 dark:text-rose-300' : 'bg-slate-50 dark:bg-[#28292c]/80 border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
                  }`}
                >
                  صرف للتشغيل
                </button>
                <button
                  type="button"
                  onClick={() => setTransForm({ ...transForm, operation: 'add' })}
                  className={`py-2 text-xs font-bold rounded-xl border cursor-pointer ${
                    transForm.operation === 'add' ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-400 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300' : 'bg-slate-50 dark:bg-[#28292c]/80 border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
                  }`}
                >
                  إضافة / توريد (+)
                </button>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">الكمية ({activeItem.unit}) *</label>
                <input
                  type="number"
                  min="0.001"
                  step="0.001"
                  required
                  value={transForm.amount}
                  onChange={(e) => setTransForm({ ...transForm, amount: Number(e.target.value) })}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-[#3c4043] rounded-xl font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">رقم الموديل / إذن الصرف</label>
                <input
                  type="text"
                  placeholder="مثال: M-101"
                  value={transForm.modelCodeRef}
                  onChange={(e) => setTransForm({ ...transForm, modelCodeRef: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowTransactionModal(false)}
                  className="flex-1 py-2 text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] rounded-xl cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="flex-1 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-xs disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isSubmitting ? 'جاري التأكيد...' : 'تأكيد الحركة'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: REORDER / WHATSAPP ORDER MODAL */}
      {reorderItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-[#3c4043] pb-3">
              <h3 className="font-extrabold text-base text-slate-900 dark:text-[#e3e3e3]">
                طلب توريد: {reorderItem.item.name} ({reorderItem.item.code})
              </h3>
              <button onClick={() => setReorderItem(null)} className="text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-slate-50 dark:bg-[#28292c]/80 p-3 rounded-2xl border border-slate-200 dark:border-[#3c4043] text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-[#9aa0a6]">المورد المعتمد:</span>
                <strong className="text-slate-900 dark:text-[#e3e3e3]">{reorderItem.supplier?.name || 'مورد عام'}</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-[#9aa0a6]">الرصيد المتاح حالياً:</span>
                <strong className="text-rose-700 dark:text-rose-300 font-bold">{reorderItem.available} {reorderItem.item.unit}</strong>
              </div>
            </div>

            <form onSubmit={handleConfirmReorderReceive} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">
                  الكمية المطلوبة للتوريد ({reorderItem.item.unit}) *
                </label>
                <input
                  type="number"
                  min="0.001"
                  step="0.001"
                  required
                  value={reorderQty}
                  onChange={(e) => setReorderQty(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-[#3c4043] rounded-xl font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">ملاحظات الطلبية</label>
                <input
                  type="text"
                  placeholder="ملاحظات للمورد..."
                  value={reorderNotes}
                  onChange={(e) => setReorderNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="flex-1 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isSubmitting ? 'جاري التسجيل...' : 'تأكيد استلام التوريد وإضافته للرصيد (+)'}
                </button>

                {canSendWhatsApp() && (
                  <button
                    type="button"
                    onClick={handleCopyWhatsappText}
                    className="py-2.5 px-4 bg-amber-500 hover:bg-amber-600 text-white text-xs font-black rounded-xl shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <MessageCircle className="w-4 h-4" />
                    <span>{copiedOrder ? 'تم نسخ الرسالة!' : 'إرسال واتساب'}</span>
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {canAccessoryCycleCount && (
        <AccessoryCycleCountModal
          open={showCycleCountModal}
          targetAccessoryId={cycleCountTargetAccessoryId}
          onClose={() => {
            setShowCycleCountModal(false);
            setCycleCountTargetAccessoryId(null);
          }}
        />
      )}
    </div>
  );
};