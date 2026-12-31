import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Receipt,
  Plus,
  Search,
  RefreshCw,
  Eye,
  Printer,
  XCircle,
  X,
  Check,
  Trash2,
  AlertTriangle,
  ArrowUpDown,
  Filter,
  Building2,
  Keyboard,
  RotateCcw
} from 'lucide-react';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { useBranding } from '../../context/BrandingContext';
import { toLatinDigits } from '../../utils/latinDigits';
import { printInvoice } from '../../utils/printInvoice';
import { printSalesReturnInvoice } from '../../utils/printSalesReturnInvoice';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import { CreateSalesReturnModal, SalesReturnDetailsModal } from './SalesReturnModal';
import { AccountingSeasonSelector } from '../AccountingSeasonSelector';
import type {
  AccountingCustomerOption,
  AccountingInvoice,
  AccountingSalesReturn,
  AccountingSeason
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

interface DraftInvoiceRow {
  rowId: string;
  modelCodeInput: string;
  quantityInput: string;
  modelId: string;
  resolvedCode: string;
  description: string;
  unitPrice: number;
  availablePieces: number;
  factoryId: string | null;
  factoryName: string;
  factoryLogoUrl: string;
  lookupStatus: 'idle' | 'loading' | 'found' | 'error';
  rowError: string;
}

const createEmptyRow = (): DraftInvoiceRow => ({
  rowId: `row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  modelCodeInput: '',
  quantityInput: '',
  modelId: '',
  resolvedCode: '',
  description: '',
  unitPrice: 0,
  availablePieces: 0,
  factoryId: null,
  factoryName: '',
  factoryLogoUrl: '',
  lookupStatus: 'idle',
  rowError: ''
});

type StatusFilter = 'all' | 'active' | 'cancelled';
type DocTypeFilter = 'all' | 'sales' | 'returns';
type InvoiceSortKey = 'number_desc' | 'number_asc' | 'amount_desc' | 'amount_asc' | 'date_desc' | 'date_asc';

type UnifiedAccountingDoc =
  | { kind: 'sale'; doc: AccountingInvoice; number: number; date: string; total_amount: number; created_at: string }
  | { kind: 'return'; doc: AccountingSalesReturn; number: number; date: string; total_amount: number; created_at: string };

export interface InvoicesViewProps {
  selectedSeasonId?: string;
  onSelectSeasonId?: (seasonId: string) => void;
  onOpenSeasonsPage?: () => void;
}

export const InvoicesView: React.FC<InvoicesViewProps> = ({
  selectedSeasonId,
  onSelectSeasonId,
  onOpenSeasonsPage
}) => {
  const {
    factories,
    globalSettings,
    canCancelAccountingInvoice,
    addFlashMessage
  } = useApp();
  const { branding } = useBranding();

  const [activeSeason, setActiveSeason] = useState<AccountingSeason | null>(null);
  const [invoices, setInvoices] = useState<AccountingInvoice[]>([]);
  const [salesReturns, setSalesReturns] = useState<AccountingSalesReturn[]>([]);
  const [customers, setCustomers] = useState<AccountingCustomerOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Log search, filter, sort
  const [searchTerm, setSearchTerm] = useState('');
  const [docTypeFilter, setDocTypeFilter] = useState<DocTypeFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [customerFilter, setCustomerFilter] = useState('');
  const [sortBy, setSortBy] = useState<InvoiceSortKey>('date_desc');

  // Create invoice modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createReturnOpen, setCreateReturnOpen] = useState(false);
  const [nextInvoiceNumber, setNextInvoiceNumber] = useState<number>(1001);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [selectedFactoryId, setSelectedFactoryId] = useState<string>('');
  const [invoiceDate, setInvoiceDate] = useState<string>(todayIsoDate());
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [rows, setRows] = useState<DraftInvoiceRow[]>([createEmptyRow()]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Refs for Cashier-Style Enter navigation
  const codeInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const qtyInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // View details modal state
  const [detailsInvoice, setDetailsInvoice] = useState<AccountingInvoice | null>(null);
  const [detailsReturn, setDetailsReturn] = useState<AccountingSalesReturn | null>(null);

  // Cancel modal state (supports both sale invoice & sales return)
  const [cancelTarget, setCancelTarget] = useState<
    | { kind: 'sale'; doc: AccountingInvoice }
    | { kind: 'return'; doc: AccountingSalesReturn }
    | null
  >(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);

  const isClosedSeason = activeSeason?.status === 'closed';
  const effectiveSeasonId = activeSeason?.id || selectedSeasonId || undefined;

  const handleSelectSeason = useCallback(
    (season: AccountingSeason | null) => {
      setActiveSeason((prev) => {
        if (prev?.id === season?.id && prev?.status === season?.status) return prev;
        return season;
      });
      if (season && onSelectSeasonId && season.id !== selectedSeasonId) {
        onSelectSeasonId(season.id);
      }
    },
    [onSelectSeasonId, selectedSeasonId]
  );

  useModalBackHandler(createOpen, () => !submitting && setCreateOpen(false));
  useModalBackHandler(Boolean(detailsInvoice), () => setDetailsInvoice(null));
  useModalBackHandler(Boolean(cancelTarget), () => !cancelling && setCancelTarget(null));

  const fetchData = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError('');
      try {
        const [invList, retList, custList] = await Promise.all([
          api.getAccountingInvoices({ season_id: effectiveSeasonId }),
          api
            .getAccountingReturns({ season_id: effectiveSeasonId })
            .catch(() => [] as AccountingSalesReturn[]),
          api.getAccountingInvoiceCustomers().catch(() => [] as AccountingCustomerOption[])
        ]);
        setInvoices(Array.isArray(invList) ? invList : []);
        setSalesReturns(Array.isArray(retList) ? retList : []);
        setCustomers(Array.isArray(custList) ? custList : []);
      } catch (err: any) {
        setError(err?.message || 'تعذر تحميل سجل الفواتير');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [effectiveSeasonId]
  );

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const openCreateModal = async () => {
    const firstRow = createEmptyRow();
    setRows([firstRow]);
    setSelectedCustomerId('');
    setSelectedFactoryId('');
    setInvoiceDate(todayIsoDate());
    setInvoiceNotes('');
    setFormError('');
    setCreateOpen(true);

    try {
      const [numRes, custRes] = await Promise.all([
        api.getNextInvoiceNumber(),
        api.getAccountingInvoiceCustomers().catch(() => customers)
      ]);
      if (numRes?.next_invoice_number) {
        setNextInvoiceNumber(numRes.next_invoice_number);
      }
      if (Array.isArray(custRes)) {
        setCustomers(custRes);
      }
    } catch {
      // ignore preview error
    }
  };

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) || null,
    [customers, selectedCustomerId]
  );

  // Active factory preview for the invoice header (selected override OR first looked-up model's factory)
  const resolvedHeaderFactory = useMemo(() => {
    if (selectedFactoryId) {
      const match = (factories || []).find((f) => f.id === selectedFactoryId);
      if (match) {
        return {
          id: match.id,
          name: match.name,
          logo_url: match.logo_url || ''
        };
      }
    }
    const rowWithFactory = rows.find((r) => r.factoryId || r.factoryLogoUrl || r.factoryName);
    if (rowWithFactory) {
      return {
        id: rowWithFactory.factoryId || '',
        name: rowWithFactory.factoryName || '',
        logo_url: rowWithFactory.factoryLogoUrl || ''
      };
    }
    return {
      id: '',
      name: branding.company_name || globalSettings?.company_name || globalSettings?.site_name || 'Joneer',
      logo_url:
        branding.company_logo_light_url ||
        branding.company_logo_url ||
        (globalSettings?.logo &&
        (globalSettings.logo.startsWith('http://') ||
          globalSettings.logo.startsWith('https://') ||
          globalSettings.logo.startsWith('data:image/') ||
          globalSettings.logo.startsWith('/'))
          ? globalSettings.logo
          : '')
    };
  }, [selectedFactoryId, factories, rows, globalSettings, branding]);

  const focusInput = (refMap: React.MutableRefObject<Record<string, HTMLInputElement | null>>, rowId: string) => {
    window.setTimeout(() => {
      const el = refMap.current[rowId];
      if (el) {
        el.focus();
        el.select();
      }
    }, 20);
  };

  /** حساب إجمالي الكمية المطلوبة لموديل معيّن عبر كل صفوف الفاتورة (للتنبيه عند تكرار الموديل). */
  const getCumulativeQtyForModel = (
    draftRows: DraftInvoiceRow[],
    modelId: string,
    overrideRowId?: string,
    overrideQty?: number
  ): number => {
    if (!modelId) return 0;
    return draftRows.reduce((sum, r) => {
      if (r.modelId !== modelId) return sum;
      if (overrideRowId && r.rowId === overrideRowId) {
        return sum + (overrideQty || 0);
      }
      const q = parseInt(toLatinDigits(r.quantityInput).trim(), 10);
      return sum + (Number.isFinite(q) && q > 0 ? q : 0);
    }, 0);
  };

  const lookupRowModel = async (rowId: string, rawCode: string, autoFocusQty: boolean) => {
    const cleanCode = toLatinDigits(rawCode).trim();
    if (!cleanCode) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                modelId: '',
                resolvedCode: '',
                description: '',
                unitPrice: 0,
                availablePieces: 0,
                lookupStatus: 'idle',
                rowError: ''
              }
            : r
        )
      );
      return;
    }

    setRows((prev) =>
      prev.map((r) =>
        r.rowId === rowId ? { ...r, lookupStatus: 'loading', rowError: '' } : r
      )
    );

    try {
      const res = await api.lookupInvoiceModel(cleanCode);
      let rowError = '';
      if (!res.is_available || res.available_pieces <= 0) {
        rowError = res.warning || `الرصيد المتاح للموديل (${res.model_code}) هو 0 قطعة في مخزن الإنتاج التام.`;
      } else if (!res.has_valid_price || res.unit_price <= 0) {
        rowError =
          res.warning ||
          `سعر القطعة للموديل (${res.model_code}) يساوي 0 — يرجى تسجيل السعر في مخزن الإنتاج التام أولاً.`;
      }

      setRows((prev) =>
        prev.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                modelCodeInput: res.model_code,
                modelId: res.model_id,
                resolvedCode: res.model_code,
                description: res.description || res.model_code,
                unitPrice: Number(res.unit_price || 0),
                availablePieces: Number(res.available_pieces || 0),
                factoryId: res.factory_id || null,
                factoryName: res.factory_name || '',
                factoryLogoUrl: res.factory_logo_url || '',
                lookupStatus: rowError ? 'error' : 'found',
                rowError
              }
            : r
        )
      );

      // سحب المصنع تلقائياً من أول موديل إذا لم يكن المستخدم قد اختار مصنعاً يدوياً
      if (res.factory_id && !selectedFactoryId) {
        setSelectedFactoryId(res.factory_id);
      }

      if (autoFocusQty && !rowError) {
        focusInput(qtyInputRefs, rowId);
      }
    } catch (err: any) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                modelId: '',
                resolvedCode: '',
                description: '',
                unitPrice: 0,
                availablePieces: 0,
                factoryId: null,
                factoryName: '',
                factoryLogoUrl: '',
                lookupStatus: 'error',
                rowError: err?.message || `الموديل (${cleanCode}) غير موجود في مخزن الإنتاج التام.`
              }
            : r
        )
      );
    }
  };

  const handleCodeChange = (rowId: string, val: string) => {
    const latin = toLatinDigits(val);
    setRows((prev) =>
      prev.map((r) => {
        if (r.rowId !== rowId) return r;
        const codeChanged = latin.trim().toLowerCase() !== (r.resolvedCode || '').toLowerCase();
        return {
          ...r,
          modelCodeInput: latin,
          ...(codeChanged
            ? {
                modelId: '',
                resolvedCode: '',
                description: '',
                unitPrice: 0,
                availablePieces: 0,
                lookupStatus: 'idle' as const,
                rowError: ''
              }
            : {})
        };
      })
    );
  };

  const handleCodeKeyDown = async (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: DraftInvoiceRow
  ) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const clean = toLatinDigits(row.modelCodeInput).trim();
    if (!clean) return;
    if (
      row.lookupStatus === 'found' &&
      row.modelId &&
      clean.toLowerCase() === row.resolvedCode.toLowerCase()
    ) {
      focusInput(qtyInputRefs, row.rowId);
      return;
    }
    await lookupRowModel(row.rowId, clean, true);
  };

  const handleQuantityChange = (rowId: string, val: string) => {
    const digitsOnly = toLatinDigits(val).replace(/[^0-9]/g, '');
    setRows((prev) => {
      const target = prev.find((r) => r.rowId === rowId);
      if (!target) return prev;
      const qty = parseInt(digitsOnly, 10);
      let rowError = '';
      if (target.modelId) {
        if (target.availablePieces <= 0) {
          rowError = `الموديل (${target.resolvedCode}) رصيده المتاح 0 قطعة.`;
        } else if (target.unitPrice <= 0) {
          rowError = `سعر القطعة للموديل (${target.resolvedCode}) يساوي 0.`;
        } else if (Number.isFinite(qty) && qty > 0) {
          const cum = getCumulativeQtyForModel(prev, target.modelId, rowId, qty);
          if (cum > target.availablePieces) {
            rowError = `إجمالي الكمية المطلوبة للموديل (${target.resolvedCode}) هو ${formatInt(cum)} قطعة، والمتاح في المخزن التام ${formatInt(target.availablePieces)} قطعة فقط.`;
          }
        }
      }
      return prev.map((r) =>
        r.rowId === rowId ? { ...r, quantityInput: digitsOnly, rowError } : r
      );
    });
  };

  const handleQuantityKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: DraftInvoiceRow,
    rowIndex: number
  ) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();

    if (!row.modelId) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === row.rowId
            ? { ...r, rowError: 'يرجى إدخال كود موديل صحيح والضغط على Enter أولاً.' }
            : r
        )
      );
      focusInput(codeInputRefs, row.rowId);
      return;
    }

    const qty = parseInt(toLatinDigits(row.quantityInput).trim(), 10);
    if (!Number.isFinite(qty) || qty <= 0) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === row.rowId
            ? { ...r, rowError: 'يرجى إدخال كمية صحيحة أكبر من صفر.' }
            : r
        )
      );
      return;
    }

    if (row.unitPrice <= 0) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === row.rowId
            ? {
                ...r,
                rowError: `سعر القطعة للموديل (${row.resolvedCode}) يساوي 0 — لا يمكن إضافته للفاتورة.`
              }
            : r
        )
      );
      return;
    }

    const cumulative = getCumulativeQtyForModel(rows, row.modelId, row.rowId, qty);
    if (cumulative > row.availablePieces) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === row.rowId
            ? {
                ...r,
                rowError: `إجمالي الكمية المطلوبة (${formatInt(cumulative)}) يتجاوز المتاح في مخزن الإنتاج التام (${formatInt(row.availablePieces)} قطعة).`
              }
            : r
        )
      );
      return;
    }

    // السطر صحيح: نفتح سطراً جديداً تلقائياً وننقل المؤشر لكود الموديل فيه
    if (rowIndex === rows.length - 1) {
      const nextRow = createEmptyRow();
      setRows((prev) => [
        ...prev.map((r) => (r.rowId === row.rowId ? { ...r, rowError: '' } : r)),
        nextRow
      ]);
      focusInput(codeInputRefs, nextRow.rowId);
    } else {
      const nextRowId = rows[rowIndex + 1].rowId;
      setRows((prev) =>
        prev.map((r) => (r.rowId === row.rowId ? { ...r, rowError: '' } : r))
      );
      focusInput(codeInputRefs, nextRowId);
    }
  };

  const handleRemoveRow = (rowId: string) => {
    setRows((prev) => {
      const next = prev.filter((r) => r.rowId !== rowId);
      return next.length > 0 ? next : [createEmptyRow()];
    });
  };

  const handleAddRowManual = () => {
    const nextRow = createEmptyRow();
    setRows((prev) => [...prev, nextRow]);
    focusInput(codeInputRefs, nextRow.rowId);
  };

  // Live invoice totals calculation
  const draftSummary = useMemo(() => {
    const validRows = rows.filter((r) => {
      const qty = parseInt(toLatinDigits(r.quantityInput).trim(), 10);
      return Boolean(r.modelId && r.unitPrice > 0 && Number.isFinite(qty) && qty > 0);
    });
    const totalItems = validRows.length;
    const totalPieces = validRows.reduce(
      (sum, r) => sum + (parseInt(toLatinDigits(r.quantityInput).trim(), 10) || 0),
      0
    );
    const subtotal = validRows.reduce((sum, r) => {
      const qty = parseInt(toLatinDigits(r.quantityInput).trim(), 10) || 0;
      return sum + Math.round(qty * r.unitPrice * 100) / 100;
    }, 0);
    const discountPct = Number(selectedCustomer?.discount_percentage || 0);
    const discountAmount = Math.round(((subtotal * discountPct) / 100) * 100) / 100;
    const totalAfterDiscount = Math.round((subtotal - discountAmount) * 100) / 100;

    return {
      totalItems,
      totalPieces,
      subtotal,
      discountPct,
      discountAmount,
      totalAfterDiscount
    };
  }, [rows, selectedCustomer]);

  const handleSubmitInvoice = async () => {
    setFormError('');

    if (!selectedCustomerId) {
      setFormError('يرجى اختيار العميل أولاً.');
      return;
    }

    // استبعاد الصفوف الفارغة تماماً فقط (كود فارغ وكمية فارغة)
    const nonEmptyRows = rows.filter(
      (r) => r.modelCodeInput.trim() !== '' || r.quantityInput.trim() !== ''
    );

    if (nonEmptyRows.length === 0) {
      setFormError('يجب إضافة صنف واحد على الأقل داخل الفاتورة.');
      return;
    }

    // التحقق من عدم وجود أخطاء أو موديلات غير مؤكدة
    const cumulativeByModel: Record<string, number> = {};
    const payloadItems: Array<{
      model_id: string;
      model_code: string;
      quantity_pieces: number;
      description: string;
    }> = [];

    for (let i = 0; i < nonEmptyRows.length; i += 1) {
      const r = nonEmptyRows[i];
      if (!r.modelId || r.lookupStatus === 'error') {
        setFormError(
          r.rowError ||
            `السطر رقم ${i + 1}: يرجى الضغط على Enter في خانة كود الموديل للتحقق من الموديل في مخزن الإنتاج التام.`
        );
        return;
      }
      if (r.unitPrice <= 0) {
        setFormError(
          `الموديل (${r.resolvedCode}) سعر القطعة له يساوي 0 في مخزن الإنتاج التام — يرجى تسجيل السعر أولاً.`
        );
        return;
      }
      const qty = parseInt(toLatinDigits(r.quantityInput).trim(), 10);
      if (!Number.isFinite(qty) || qty <= 0) {
        setFormError(`يرجى إدخال كمية صحيحة أكبر من صفر للموديل (${r.resolvedCode}).`);
        return;
      }
      cumulativeByModel[r.modelId] = (cumulativeByModel[r.modelId] || 0) + qty;
      if (cumulativeByModel[r.modelId] > r.availablePieces) {
        setFormError(
          `إجمالي الكمية المطلوبة للموديل (${r.resolvedCode}) هو ${formatInt(cumulativeByModel[r.modelId])} قطعة، والمتاح في مخزن الإنتاج التام ${formatInt(r.availablePieces)} قطعة فقط.`
        );
        return;
      }
      payloadItems.push({
        model_id: r.modelId,
        model_code: r.resolvedCode,
        quantity_pieces: qty,
        description: r.description
      });
    }

    setSubmitting(true);
    try {
      const created = await api.createAccountingInvoice({
        customer_id: selectedCustomerId,
        season_id: effectiveSeasonId,
        factory_id: selectedFactoryId || null,
        invoice_date: invoiceDate || todayIsoDate(),
        notes: invoiceNotes.trim(),
        items: payloadItems
      });

      setInvoices((prev) => [created, ...prev]);
      setCreateOpen(false);
      addFlashMessage(
        `تم تنفيذ وحفظ الفاتورة رقم #${toLatinDigits(String(created.invoice_number))} وخصم المخزن التام بنجاح`,
        'success'
      );

      // طباعة الفاتورة تلقائياً فور الحفظ
      printInvoice({
        invoice: created,
        siteName: globalSettings?.site_name,
        siteLogo: globalSettings?.logo
      });
    } catch (err: any) {
      setFormError(err?.message || 'تعذر حفظ الفاتورة');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      if (cancelTarget.kind === 'sale') {
        const updated = await api.cancelAccountingInvoice(
          cancelTarget.doc.id,
          cancelReason.trim()
        );
        setInvoices((prev) => prev.map((inv) => (inv.id === updated.id ? updated : inv)));
        if (detailsInvoice?.id === updated.id) {
          setDetailsInvoice(updated);
        }
        setCancelTarget(null);
        setCancelReason('');
        addFlashMessage(
          `تم إلغاء الفاتورة #${toLatinDigits(String(updated.invoice_number))} وإرجاع (${formatInt(updated.total_pieces_count)}) قطعة إلى مخزن الإنتاج التام`,
          'success'
        );
      } else {
        const updated = await api.cancelAccountingReturn(
          cancelTarget.doc.id,
          cancelReason.trim()
        );
        setSalesReturns((prev) => prev.map((ret) => (ret.id === updated.id ? updated : ret)));
        if (detailsReturn?.id === updated.id) {
          setDetailsReturn(updated);
        }
        setCancelTarget(null);
        setCancelReason('');
        addFlashMessage(
          `تم إلغاء فاتورة المرتجع #${toLatinDigits(String(updated.return_number))} وإعادة خصم (${formatInt(updated.total_pieces_count)}) قطعة من مخزن الإنتاج التام`,
          'success'
        );
      }
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ الإلغاء', 'danger');
    } finally {
      setCancelling(false);
    }
  };

  const filteredDocuments = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const unified: UnifiedAccountingDoc[] = [];

    if (docTypeFilter === 'all' || docTypeFilter === 'sales') {
      invoices.forEach((inv) => {
        unified.push({
          kind: 'sale',
          doc: inv,
          number: inv.invoice_number,
          date: inv.invoice_date || '',
          total_amount: Number(inv.total_amount || 0),
          created_at: inv.created_at || ''
        });
      });
    }

    if (docTypeFilter === 'all' || docTypeFilter === 'returns') {
      salesReturns.forEach((ret) => {
        unified.push({
          kind: 'return',
          doc: ret,
          number: ret.return_number,
          date: ret.return_date || '',
          total_amount: Number(ret.total_amount || 0),
          created_at: ret.created_at || ''
        });
      });
    }

    const filtered = unified.filter((entry) => {
      const d = entry.doc;
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (customerFilter && d.customer_id !== customerFilter) return false;
      if (!q) return true;
      const codes = (d.items || []).map((i) => i.model_code).join(' ');
      const extraText = entry.kind === 'return' ? entry.doc.reason || '' : '';
      const haystack = `${entry.number} ${d.customer_name} ${codes} ${d.notes || ''} ${extraText}`.toLowerCase();
      return haystack.includes(q);
    });

    return [...filtered].sort((a, b) => {
      switch (sortBy) {
        case 'number_desc':
          return b.number - a.number;
        case 'number_asc':
          return a.number - b.number;
        case 'amount_desc':
          return b.total_amount - a.total_amount;
        case 'amount_asc':
          return a.total_amount - b.total_amount;
        case 'date_desc':
          return (
            String(b.date).localeCompare(String(a.date)) ||
            String(b.created_at).localeCompare(String(a.created_at)) ||
            b.number - a.number
          );
        case 'date_asc':
          return (
            String(a.date).localeCompare(String(b.date)) ||
            String(a.created_at).localeCompare(String(b.created_at)) ||
            a.number - b.number
          );
        default:
          return 0;
      }
    });
  }, [invoices, salesReturns, docTypeFilter, searchTerm, statusFilter, customerFilter, sortBy]);

  const stats = useMemo(() => {
    const activeSales = invoices.filter((i) => i.status === 'active');
    const activeReturns = salesReturns.filter((r) => r.status === 'active');
    const totalSales = activeSales.reduce((acc, i) => acc + Number(i.total_amount || 0), 0);
    const totalReturns = activeReturns.reduce((acc, r) => acc + Number(r.total_amount || 0), 0);
    const totalSalesPieces = activeSales.reduce(
      (acc, i) => acc + Number(i.total_pieces_count || 0),
      0
    );
    const totalReturnPieces = activeReturns.reduce(
      (acc, r) => acc + Number(r.total_pieces_count || 0),
      0
    );
    return {
      activeSalesCount: activeSales.length,
      activeReturnsCount: activeReturns.length,
      totalSales,
      totalReturns,
      netSales: Math.round((totalSales - totalReturns) * 100) / 100,
      totalSalesPieces,
      totalReturnPieces
    };
  }, [invoices, salesReturns]);

  const allowCancel = canCancelAccountingInvoice() && !isClosedSeason;

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Season Switcher */}
      <AccountingSeasonSelector
        selectedSeasonId={selectedSeasonId}
        onSelectSeason={handleSelectSeason}
        onOpenSeasonsPage={onOpenSeasonsPage}
      />

      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-center text-indigo-700 dark:text-indigo-300 shrink-0">
            <Receipt className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">
              الفواتير
            </h1>
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
              إصدار فواتير المبيعات بالكيبورد السريع، الخصم الذري من مخزن الإنتاج التام، والطباعة الفورية
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => fetchData()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
          {!isClosedSeason && (
            <>
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>➕ فاتورة بيع</span>
              </button>
              <button
                type="button"
                onClick={() => setCreateReturnOpen(true)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm transition cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>↩️ فاتورة مرتجع مبيعات</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-emerald-200 dark:border-emerald-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">فواتير البيع الفعّالة</p>
          <p className="text-2xl font-black text-emerald-700 dark:text-emerald-300 mt-1" dir="ltr">
            {formatInt(stats.activeSalesCount)}
          </p>
          <p className="text-[10px] font-bold text-slate-400 mt-0.5">
            {formatInt(stats.totalSalesPieces)} قطعة مباعة
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-amber-200 dark:border-amber-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">فواتير المرتجع الفعّالة</p>
          <p className="text-2xl font-black text-amber-700 dark:text-amber-300 mt-1" dir="ltr">
            {formatInt(stats.activeReturnsCount)}
          </p>
          <p className="text-[10px] font-bold text-slate-400 mt-0.5">
            {formatInt(stats.totalReturnPieces)} قطعة مرتجعة ({formatMoney(stats.totalReturns)})
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-indigo-200 dark:border-indigo-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">إجمالي المبيعات الفعّالة</p>
          <p className="text-2xl font-black text-indigo-700 dark:text-indigo-300 mt-1" dir="ltr">
            {formatMoney(stats.totalSales)}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
          <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">صافي المبيعات بعد المرتجعات</p>
          <p className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] mt-1" dir="ltr">
            {formatMoney(stats.netSales)}
          </p>
        </div>
      </div>

      {/* Invoices Log Toolbar */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-4 space-y-3">
        {/* Quick Document Type Tabs */}
        <div className="flex items-center justify-between gap-2 flex-wrap border-b border-slate-100 dark:border-[#3c4043] pb-3">
          <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-1 rounded-xl">
            {(
              [
                {
                  key: 'all',
                  label: `الكل (${formatInt(invoices.length + salesReturns.length)})`
                },
                {
                  key: 'sales',
                  label: `فواتير البيع (${formatInt(invoices.length)})`
                },
                {
                  key: 'returns',
                  label: `فواتير المرتجع (${formatInt(salesReturns.length)})`
                }
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setDocTypeFilter(tab.key)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-black transition cursor-pointer ${
                  docTypeFilter === tab.key
                    ? tab.key === 'returns'
                      ? 'bg-amber-500 text-white shadow-sm'
                      : 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-1 rounded-xl">
            <Filter className="w-3.5 h-3.5 text-slate-500 dark:text-[#9aa0a6] mr-1.5" />
            {(
              [
                { key: 'all', label: 'كل الحالات' },
                { key: 'active', label: 'فعّالة' },
                { key: 'cancelled', label: 'ملغاة' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setStatusFilter(opt.key)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  statusFilter === opt.key
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col xl:flex-row items-stretch xl:items-center gap-3 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="ابحث برقم الفاتورة / المرتجع أو اسم العميل أو كود الموديل..."
              className="w-full min-w-0 max-w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none transition"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <select
              value={customerFilter}
              onChange={(e) => setCustomerFilter(e.target.value)}
              className="min-w-0 max-w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
            >
              <option value="">كل العملاء</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            <div className="inline-flex items-center gap-1.5 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-xl px-3 py-2 min-w-0 max-w-full">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-500 dark:text-[#9aa0a6] shrink-0" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as InvoiceSortKey)}
                className="min-w-0 max-w-full bg-transparent text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
              >
                <option value="date_desc">التاريخ: الأحدث أولاً</option>
                <option value="date_asc">التاريخ: الأقدم أولاً</option>
                <option value="number_desc">رقم المستند: الأعلى للأقل</option>
                <option value="number_asc">رقم المستند: الأقل للأعلى</option>
                <option value="amount_desc">الإجمالي الصافي: الأعلى للأقل</option>
                <option value="amount_asc">الإجمالي الصافي: الأقل للأعلى</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Unified Invoices & Returns Log Table */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
        {error ? (
          <div className="p-8 text-center text-rose-600 dark:text-rose-400 text-xs font-bold">{error}</div>
        ) : loading ? (
          <div className="p-10 text-center text-slate-400 text-xs font-bold">
            جاري تحميل سجل الفواتير والمرتجعات...
          </div>
        ) : filteredDocuments.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <Receipt className="w-10 h-10 text-slate-300 dark:text-[#8e918f] mx-auto" />
            <p className="text-sm font-black text-slate-600 dark:text-[#c4c7c5]">
              {invoices.length === 0 && salesReturns.length === 0
                ? 'لم يتم إصدار أي فواتير أو مرتجعات بعد'
                : 'لا توجد مستندات مطابقة للبحث أو الفلتر'}
            </p>
            {invoices.length === 0 && salesReturns.length === 0 && !isClosedSeason && (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إنشاء أول فاتورة بيع</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right min-w-[980px]">
              <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-black">
                <tr>
                  <th className="px-4 py-3.5 text-center">النوع</th>
                  <th className="px-4 py-3.5 text-center">رقم المستند</th>
                  <th className="px-4 py-3.5">اسم العميل</th>
                  <th className="px-4 py-3.5 text-center">التاريخ</th>
                  <th className="px-4 py-3.5 text-center">الأصناف والقطع</th>
                  <th className="px-4 py-3.5 text-center">الإجمالي الصافي</th>
                  <th className="px-4 py-3.5 text-center">الحالة</th>
                  <th className="px-4 py-3.5 text-center">الإجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                {filteredDocuments.map((entry) => {
                  const isReturn = entry.kind === 'return';
                  const doc = entry.doc;
                  const isCancelled = doc.status === 'cancelled';

                  return (
                    <tr
                      key={`${entry.kind}-${doc.id}`}
                      className={`hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 transition ${
                        isCancelled
                          ? 'bg-rose-50/30 dark:bg-rose-950/40'
                          : isReturn
                          ? 'bg-amber-50/20 dark:bg-amber-950/40'
                          : ''
                      }`}
                    >
                      <td className="px-4 py-3.5 text-center whitespace-nowrap">
                        {isReturn ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800/60 font-black text-[11px]">
                            <RotateCcw className="w-3 h-3" />
                            <span>مرتجع مبيعات</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-black text-[11px]">
                            <Receipt className="w-3 h-3" />
                            <span>فاتورة بيع</span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span
                          dir="ltr"
                          className={`inline-block px-3 py-1 rounded-xl font-mono font-black text-xs border ${
                            isReturn
                              ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                              : 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                          }`}
                        >
                          #{toLatinDigits(String(entry.number))}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm">
                          {doc.customer_name}
                        </div>
                        {doc.factory_name && (
                          <div className="text-[11px] font-bold text-slate-400 mt-0.5">
                            {doc.factory_name}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center font-mono font-bold text-slate-600 dark:text-[#c4c7c5]" dir="ltr">
                        {toLatinDigits(entry.date)}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-bold text-[11px]">
                          <span>{formatInt(doc.total_items_count)} صنف</span>
                          <span className="text-slate-300 dark:text-[#8e918f]">•</span>
                          <span>{formatInt(doc.total_pieces_count)} قطعة</span>
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <div
                          dir="ltr"
                          className={`font-mono font-black text-sm ${
                            isCancelled
                              ? 'line-through text-slate-400'
                              : isReturn
                              ? 'text-amber-800 dark:text-amber-300'
                              : 'text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {isReturn ? `- ${formatMoney(doc.total_amount)}` : formatMoney(doc.total_amount)}
                        </div>
                        {Number(doc.discount_percentage || 0) > 0 && (
                          <div className="text-[10px] font-bold text-slate-400" dir="ltr">
                            خصم {formatPercent(doc.discount_percentage)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        {isCancelled ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-100 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 font-black text-[11px]">
                            ملغاة
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-black text-[11px]">
                            فعّالة
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() =>
                              isReturn
                                ? setDetailsReturn(entry.doc)
                                : setDetailsInvoice(entry.doc)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-[11px] transition cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>التفاصيل</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (isReturn) {
                                printSalesReturnInvoice({
                                  salesReturn: entry.doc,
                                  siteName: globalSettings?.site_name,
                                  siteLogo: globalSettings?.logo
                                });
                              } else {
                                printInvoice({
                                  invoice: entry.doc,
                                  siteName: globalSettings?.site_name,
                                  siteLogo: globalSettings?.logo
                                });
                              }
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-[11px] transition cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>طباعة</span>
                          </button>
                          {allowCancel && !isCancelled && (
                            <button
                              type="button"
                              onClick={() => {
                                setCancelTarget(
                                  isReturn
                                    ? { kind: 'return', doc: entry.doc }
                                    : { kind: 'sale', doc: entry.doc }
                                );
                                setCancelReason('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 hover:text-white text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 font-bold text-[11px] transition cursor-pointer"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>إلغاء</span>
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

      {/* ================================================================= */}
      {/* CREATE INVOICE MODAL (Cashier-Style Keyboard-First Flow)          */}
      {/* ================================================================= */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
          onClick={() => !submitting && setCreateOpen(false)}
        >
          <div
            className="w-full max-w-5xl max-h-[94vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Invoice Top Header (RTL: Right = Invoice Info, Left = Factory Logo) */}
            <div className="px-5 sm:px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-4 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Receipt className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                      إنشاء فاتورة جديدة
                    </h2>
                    <span
                      dir="ltr"
                      className="px-2.5 py-0.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-mono font-black text-xs"
                    >
                      #{toLatinDigits(String(nextInvoiceNumber))}
                    </span>
                  </div>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1 mt-0.5">
                    <Keyboard className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>
                      اكتب كود الموديل واضغط Enter ← ثم الكمية واضغط Enter لفتح سطر جديد تلقائياً
                    </span>
                  </p>
                </div>
              </div>

              {/* Factory Logo on Top-Left (Left side in RTL) + Close Button */}
              <div className="flex items-center gap-3 shrink-0">
                <div className="hidden sm:flex items-center gap-2.5 bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-xl px-3 py-1.5 shadow-sm">
                  <div className="text-left">
                    <div className="text-[10px] font-bold text-slate-400">المصنع / البراند</div>
                    <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] max-w-[140px] truncate">
                      {resolvedHeaderFactory.name || '—'}
                    </div>
                  </div>
                  <div className="w-11 h-11 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex items-center justify-center overflow-hidden shrink-0">
                    {resolvedHeaderFactory.logo_url ? (
                      <img
                        src={resolvedHeaderFactory.logo_url}
                        alt={resolvedHeaderFactory.name}
                        className="w-full h-full object-contain p-0.5"
                      />
                    ) : (
                      <Building2 className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setCreateOpen(false)}
                  className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center text-slate-600 dark:text-[#c4c7c5] transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
              {formError && (
                <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Invoice Header Controls: Customer, Date, Factory */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    العميل <span className="text-rose-600 dark:text-rose-400">*</span>
                  </label>
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none bg-white dark:bg-[#28292c] dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
                  >
                    <option value="">— اختر العميل —</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {Number(c.discount_percentage || 0) > 0
                          ? ` (خصم ${formatPercent(c.discount_percentage)})`
                          : ''}
                      </option>
                    ))}
                  </select>
                  {selectedCustomer && (
                    <div className="mt-1.5 flex items-center gap-2 text-[11px] font-bold">
                      <span
                        className={`px-2 py-0.5 rounded-full border ${
                          Number(selectedCustomer.discount_percentage || 0) > 0
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                        }`}
                      >
                        نسبة خصم العميل:{' '}
                        <span dir="ltr">{formatPercent(selectedCustomer.discount_percentage)}</span>
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    تاريخ الفاتورة
                  </label>
                  <input
                    type="date"
                    dir="ltr"
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none bg-white dark:bg-[#28292c]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    المصنع / اللوجو على الفاتورة
                  </label>
                  <select
                    value={selectedFactoryId}
                    onChange={(e) => setSelectedFactoryId(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none bg-white dark:bg-[#28292c] dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
                  >
                    <option value="">
                      المصنع الأساسي ({branding.company_name || 'Joneer'}) / تلقائي من الموديل
                    </option>
                    {(factories || []).map((fac) => (
                      <option key={fac.id} value={fac.id}>
                        مصنع تابع: {fac.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Cashier-Style Items Table */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-center min-w-[780px]">
                    <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                      <tr>
                        <th className="px-2.5 py-3 w-12">م</th>
                        <th className="px-2.5 py-3 w-36">كود الموديل</th>
                        <th className="px-2.5 py-3 w-36">الكمية (بالقطعة)</th>
                        <th className="px-3 py-3 text-right">الوصف</th>
                        <th className="px-2.5 py-3 w-28">سعر القطعة</th>
                        <th className="px-2.5 py-3 w-32">الإجمالي</th>
                        <th className="px-2 py-3 w-14">حذف</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {rows.map((row, idx) => {
                        const qtyNum = parseInt(toLatinDigits(row.quantityInput).trim(), 10) || 0;
                        const lineTotal =
                          row.modelId && row.unitPrice > 0 && qtyNum > 0
                            ? Math.round(qtyNum * row.unitPrice * 100) / 100
                            : 0;
                        return (
                          <React.Fragment key={row.rowId}>
                            <tr
                              className={`transition ${
                                row.rowError ? 'bg-rose-50/60 dark:bg-rose-950/40' : 'hover:bg-slate-50/70 dark:hover:bg-[#28292c]/80'
                              }`}
                            >
                              <td className="px-2.5 py-2.5 font-mono font-black text-slate-400" dir="ltr">
                                {toLatinDigits(String(idx + 1))}
                              </td>
                              <td className="px-2.5 py-2">
                                <input
                                  ref={(el) => {
                                    codeInputRefs.current[row.rowId] = el;
                                  }}
                                  type="text"
                                  dir="ltr"
                                  autoFocus={idx === 0}
                                  value={row.modelCodeInput}
                                  onChange={(e) => handleCodeChange(row.rowId, e.target.value)}
                                  onKeyDown={(e) => handleCodeKeyDown(e, row)}
                                  onBlur={() => {
                                    const clean = toLatinDigits(row.modelCodeInput).trim();
                                    if (
                                      clean &&
                                      row.lookupStatus === 'idle' &&
                                      clean.toLowerCase() !== (row.resolvedCode || '').toLowerCase()
                                    ) {
                                      lookupRowModel(row.rowId, clean, false);
                                    }
                                  }}
                                  placeholder="كود + Enter"
                                  className={`w-full px-2.5 py-2 rounded-xl border text-center font-mono font-black text-xs outline-none transition placeholder:text-slate-400 dark:placeholder:text-[#8e918f] ${
                                    row.lookupStatus === 'found'
                                      ? 'border-emerald-300 dark:border-emerald-800/60 bg-emerald-50/40 dark:bg-emerald-950/40 text-slate-900 dark:text-[#e3e3e3] focus:border-emerald-500'
                                      : row.lookupStatus === 'error'
                                      ? 'border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 focus:border-rose-500'
                                      : 'border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40'
                                  }`}
                                />
                              </td>
                              <td className="px-2.5 py-2">
                                <input
                                  ref={(el) => {
                                    qtyInputRefs.current[row.rowId] = el;
                                  }}
                                  type="text"
                                  inputMode="numeric"
                                  dir="ltr"
                                  value={row.quantityInput}
                                  onChange={(e) => handleQuantityChange(row.rowId, e.target.value)}
                                  onKeyDown={(e) => handleQuantityKeyDown(e, row, idx)}
                                  placeholder="الكمية + Enter"
                                  className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-center font-mono font-black text-xs text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 outline-none"
                                />
                              </td>
                              <td className="px-3 py-2 text-right">
                                {row.lookupStatus === 'loading' ? (
                                  <span className="text-[11px] font-bold text-slate-400">
                                    جاري البحث في المخزن التام...
                                  </span>
                                ) : row.modelId ? (
                                  <div>
                                    <div className="font-bold text-slate-800 dark:text-[#e3e3e3]">{row.description}</div>
                                    <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                                      المتاح في المخزن التام:{' '}
                                      <span dir="ltr" className="font-mono font-black">
                                        {formatInt(row.availablePieces)}
                                      </span>{' '}
                                      قطعة
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="px-2.5 py-2 font-mono font-black text-slate-800 dark:text-[#e3e3e3]" dir="ltr">
                                {row.modelId ? formatMoney(row.unitPrice) : '—'}
                              </td>
                              <td className="px-2.5 py-2 font-mono font-black text-emerald-700 dark:text-emerald-300 text-sm" dir="ltr">
                                {lineTotal > 0 ? formatMoney(lineTotal) : '—'}
                              </td>
                              <td className="px-2 py-2">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveRow(row.rowId)}
                                  title="حذف السطر"
                                  className="w-8 h-8 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-700 dark:hover:text-rose-300 inline-flex items-center justify-center transition cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            </tr>
                            {row.rowError && (
                              <tr className="bg-rose-50 dark:bg-rose-950/40">
                                <td colSpan={7} className="px-4 py-1.5 text-right text-[11px] font-black text-rose-700 dark:text-rose-300">
                                  ⚠️ {row.rowError}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
                  <button
                    type="button"
                    onClick={handleAddRowManual}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-slate-300 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-700 text-indigo-700 dark:text-indigo-300 font-bold text-xs transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>إضافة سطر جديد</span>
                  </button>
                  <span className="text-[11px] font-bold text-slate-400">
                    اختصار سريع: Enter بعد الكمية يفتح سطراً جديداً تلقائياً
                  </span>
                </div>
              </div>

              {/* Notes + Invoice Summary */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    ملاحظات الفاتورة <span className="text-slate-400 font-semibold">(اختياري)</span>
                  </label>
                  <textarea
                    rows={3}
                    value={invoiceNotes}
                    onChange={(e) => setInvoiceNotes(e.target.value)}
                    placeholder="أي ملاحظات إضافية تُطبع أسفل الفاتورة..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none resize-none bg-white dark:bg-[#28292c]"
                  />
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/80 dark:bg-[#28292c] p-4 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                    <span>إجمالي الأصناف</span>
                    <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                      {formatInt(draftSummary.totalItems)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                    <span>إجمالي عدد القطع</span>
                    <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                      {formatInt(draftSummary.totalPieces)} قطعة
                    </span>
                  </div>
                  <div className="border-t border-slate-200 dark:border-[#3c4043] pt-2.5 space-y-2">
                    {draftSummary.discountPct > 0 ? (
                      <>
                        <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
                          <span>إجمالي السعر</span>
                          <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                            {formatMoney(draftSummary.subtotal)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs font-bold text-amber-700 dark:text-amber-300">
                          <span>
                            نسبة الخصم ({formatPercent(draftSummary.discountPct)})
                          </span>
                          <span className="font-mono font-black" dir="ltr">
                            - {formatMoney(draftSummary.discountAmount)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-sm font-black text-emerald-700 dark:text-emerald-300 border-t border-slate-300 dark:border-[#3c4043] pt-2">
                          <span>إجمالي السعر بعد الخصم</span>
                          <span className="font-mono text-base" dir="ltr">
                            {formatMoney(draftSummary.totalAfterDiscount)}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-between text-sm font-black text-emerald-700 dark:text-emerald-300">
                        <span>إجمالي السعر</span>
                        <span className="font-mono text-base" dir="ltr">
                          {formatMoney(draftSummary.subtotal)}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Modal Footer Actions */}
            <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setCreateOpen(false)}
                className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleSubmitInvoice}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>{submitting ? 'جاري التنفيذ والحفظ...' : '✅ تنفيذ وحفظ'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* INVOICE DETAILS MODAL                                             */}
      {/* ================================================================= */}
      {detailsInvoice && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
          onClick={() => setDetailsInvoice(null)}
        >
          <div
            className="w-full max-w-4xl max-h-[92vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-4 shrink-0">
              <div className="flex items-center gap-3">
                <span
                  dir="ltr"
                  className="px-3 py-1 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-mono font-black text-sm"
                >
                  #{toLatinDigits(String(detailsInvoice.invoice_number))}
                </span>
                <div>
                  <h2 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                    تفاصيل الفاتورة — {detailsInvoice.customer_name}
                  </h2>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    التاريخ: <span dir="ltr">{toLatinDigits(detailsInvoice.invoice_date)}</span>
                    {detailsInvoice.created_by_name ? ` • بواسطة: ${detailsInvoice.created_by_name}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {detailsInvoice.factory_logo_url && (
                  <img
                    src={detailsInvoice.factory_logo_url}
                    alt={detailsInvoice.factory_name}
                    className="w-10 h-10 rounded-xl border border-slate-200 dark:border-[#3c4043] object-contain bg-white dark:bg-[#1e1f20] p-0.5"
                  />
                )}
                <button
                  type="button"
                  onClick={() => setDetailsInvoice(null)}
                  className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center text-slate-600 dark:text-[#c4c7c5] transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {detailsInvoice.status === 'cancelled' && (
                <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-bold space-y-1">
                  <div className="font-black">❌ هذه الفاتورة ملغاة وتم إرجاع كمياتها إلى مخزن الإنتاج التام</div>
                  {detailsInvoice.cancel_reason && (
                    <div>سبب الإلغاء: {detailsInvoice.cancel_reason}</div>
                  )}
                  {detailsInvoice.cancelled_by_name && (
                    <div className="text-[11px] text-rose-600 dark:text-rose-400">
                      أُلغيت بواسطة: {detailsInvoice.cancelled_by_name}
                      {detailsInvoice.cancelled_at_display ? ` (${toLatinDigits(detailsInvoice.cancelled_at_display)})` : ''}
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
                <table className="w-full text-xs text-center">
                  <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                    <tr>
                      <th className="px-3 py-2.5 w-12">م</th>
                      <th className="px-3 py-2.5">كود الموديل</th>
                      <th className="px-3 py-2.5">الكمية</th>
                      <th className="px-3 py-2.5 text-right">الوصف</th>
                      <th className="px-3 py-2.5">سعر القطعة</th>
                      <th className="px-3 py-2.5">الإجمالي</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {(detailsInvoice.items || []).map((item, idx) => (
                      <tr key={item.id || idx}>
                        <td className="px-3 py-2.5 font-mono text-slate-400" dir="ltr">
                          {formatInt(item.line_number || idx + 1)}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                          {toLatinDigits(item.model_code)}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-slate-800 dark:text-[#e3e3e3]" dir="ltr">
                          {formatInt(item.quantity_pieces)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-bold text-slate-700 dark:text-[#e3e3e3]">
                          {item.description || '—'}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-bold text-slate-800 dark:text-[#e3e3e3]" dir="ltr">
                          {formatMoney(item.unit_price)}
                        </td>
                        <td className="px-3 py-2.5 font-mono font-black text-emerald-700 dark:text-emerald-300" dir="ltr">
                          {formatMoney(item.line_total)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] p-4 space-y-2 text-xs font-bold">
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-[#9aa0a6]">إجمالي الأصناف</span>
                    <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                      {formatInt(detailsInvoice.total_items_count)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 dark:text-[#9aa0a6]">إجمالي عدد القطع</span>
                    <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                      {formatInt(detailsInvoice.total_pieces_count)} قطعة
                    </span>
                  </div>
                  {detailsInvoice.notes && (
                    <div className="pt-2 border-t border-slate-100 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]">
                      ملاحظات: {detailsInvoice.notes}
                    </div>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-4 space-y-2 text-xs font-bold">
                  {Number(detailsInvoice.discount_percentage || 0) > 0 ? (
                    <>
                      <div className="flex justify-between">
                        <span className="text-slate-600 dark:text-[#c4c7c5]">إجمالي السعر</span>
                        <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                          {formatMoney(detailsInvoice.subtotal)}
                        </span>
                      </div>
                      <div className="flex justify-between text-amber-700 dark:text-amber-300">
                        <span>
                          نسبة الخصم ({formatPercent(detailsInvoice.discount_percentage)})
                        </span>
                        <span className="font-mono font-black" dir="ltr">
                          - {formatMoney(detailsInvoice.discount_amount)}
                        </span>
                      </div>
                      <div className="flex justify-between text-sm font-black text-emerald-700 dark:text-emerald-300 border-t border-slate-200 dark:border-[#3c4043] pt-2">
                        <span>إجمالي السعر بعد الخصم</span>
                        <span className="font-mono" dir="ltr">
                          {formatMoney(detailsInvoice.total_amount)}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="flex justify-between text-sm font-black text-emerald-700 dark:text-emerald-300">
                      <span>إجمالي السعر</span>
                      <span className="font-mono" dir="ltr">
                        {formatMoney(detailsInvoice.total_amount)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 shrink-0">
              <div>
                {allowCancel && detailsInvoice.status === 'active' && (
                  <button
                    type="button"
                    onClick={() => {
                      setCancelTarget({ kind: 'sale', doc: detailsInvoice });
                      setCancelReason('');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 hover:text-white text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 text-xs font-black transition cursor-pointer"
                  >
                    <XCircle className="w-4 h-4" />
                    <span>إلغاء الفاتورة</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    printInvoice({
                      invoice: detailsInvoice,
                      siteName: globalSettings?.site_name,
                      siteLogo: globalSettings?.logo
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-black transition cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة الفاتورة</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailsInvoice(null)}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
                >
                  إغلاق
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* CREATE & DETAILS MODALS FOR SALES RETURNS                         */}
      {/* ================================================================= */}
      <CreateSalesReturnModal
        open={createReturnOpen && !isClosedSeason}
        onClose={() => setCreateReturnOpen(false)}
        customers={customers}
        factories={factories || []}
        seasonId={effectiveSeasonId}
        siteName={globalSettings?.site_name}
        siteLogo={globalSettings?.logo}
        onCreated={(created) => {
          setSalesReturns((prev) => [created, ...prev]);
          addFlashMessage(
            `تم تنفيذ وحفظ فاتورة المرتجع #${toLatinDigits(String(created.return_number))} وإعادة (${formatInt(created.total_pieces_count)}) قطعة إلى مخزن الإنتاج التام`,
            'success'
          );
        }}
      />

      <SalesReturnDetailsModal
        salesReturn={detailsReturn}
        onClose={() => setDetailsReturn(null)}
        allowCancel={allowCancel}
        onRequestCancel={(ret) => {
          setCancelTarget({ kind: 'return', doc: ret });
          setCancelReason('');
        }}
        siteName={globalSettings?.site_name}
        siteLogo={globalSettings?.logo}
      />

      {/* ================================================================= */}
      {/* CANCEL INVOICE / SALES RETURN CONFIRMATION MODAL                  */}
      {/* ================================================================= */}
      {cancelTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !cancelling && setCancelTarget(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-800/60 flex items-center justify-between">
              <div className="flex items-center gap-2 text-rose-800 dark:text-rose-300">
                <XCircle className="w-5 h-5" />
                <h3 className="text-sm font-black">
                  {cancelTarget.kind === 'sale'
                    ? `تأكيد إلغاء الفاتورة #${toLatinDigits(String(cancelTarget.doc.invoice_number))}`
                    : `تأكيد إلغاء فاتورة المرتجع #${toLatinDigits(String(cancelTarget.doc.return_number))}`}
                </h3>
              </div>
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
                className="w-8 h-8 rounded-xl hover:bg-rose-100 dark:hover:bg-rose-950/70 flex items-center justify-center text-rose-600 dark:text-rose-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmCancel} className="p-6 space-y-4">
              {cancelTarget.kind === 'sale' ? (
                <p className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] leading-relaxed">
                  سيتم تحويل الفاتورة الخاصة بالعميل{' '}
                  <strong className="text-slate-900 dark:text-[#e3e3e3]">«{cancelTarget.doc.customer_name}»</strong> إلى حالة{' '}
                  <strong className="text-rose-700 dark:text-rose-300">ملغاة</strong> دون حذفها، وسيتم إرجاع{' '}
                  <strong className="text-emerald-700 dark:text-emerald-300" dir="ltr">
                    {formatInt(cancelTarget.doc.total_pieces_count)}
                  </strong>{' '}
                  قطعة تلقائياً إلى مخزن الإنتاج التام.
                </p>
              ) : (
                <p className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] leading-relaxed">
                  سيتم تحويل فاتورة المرتجع الخاصة بالعميل{' '}
                  <strong className="text-slate-900 dark:text-[#e3e3e3]">«{cancelTarget.doc.customer_name}»</strong> إلى حالة{' '}
                  <strong className="text-rose-700 dark:text-rose-300">ملغاة</strong> دون حذفها، وسيتم إعادة خصم{' '}
                  <strong className="text-amber-800 dark:text-amber-300" dir="ltr">
                    {formatInt(cancelTarget.doc.total_pieces_count)}
                  </strong>{' '}
                  قطعة من مخزن الإنتاج التام وإعادة المبلغ لحساب العميل.
                </p>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  سبب الإلغاء
                </label>
                <textarea
                  rows={3}
                  required
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="اذكر سبب الإلغاء..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-rose-400 focus:ring-2 focus:ring-rose-100 dark:focus:ring-rose-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none resize-none bg-white dark:bg-[#28292c]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => setCancelTarget(null)}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
                >
                  تراجع
                </button>
                <button
                  type="submit"
                  disabled={cancelling}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
                >
                  <XCircle className="w-4 h-4" />
                  <span>
                    {cancelling
                      ? 'جاري الإلغاء...'
                      : cancelTarget.kind === 'sale'
                      ? 'تأكيد إلغاء الفاتورة'
                      : 'تأكيد إلغاء المرتجع'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
