import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  RotateCcw,
  X,
  Check,
  Plus,
  Trash2,
  AlertTriangle,
  Building2,
  Keyboard,
  Printer,
  XCircle
} from 'lucide-react';
import { api } from '../../api/client';
import { toLatinDigits } from '../../utils/latinDigits';
import { printSalesReturnInvoice } from '../../utils/printSalesReturnInvoice';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import type {
  AccountingCustomerOption,
  AccountingSalesReturn,
  FactoryBrand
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

interface DraftReturnRow {
  rowId: string;
  modelCodeInput: string;
  quantityInput: string;
  modelId: string;
  resolvedCode: string;
  description: string;
  unitPrice: number;
  discountPercentage: number;
  returnablePieces: number;
  totalPurchasedPieces: number;
  factoryId: string | null;
  factoryName: string;
  factoryLogoUrl: string;
  lookupStatus: 'idle' | 'loading' | 'found' | 'error';
  rowError: string;
}

const createEmptyReturnRow = (): DraftReturnRow => ({
  rowId: `ret-row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  modelCodeInput: '',
  quantityInput: '',
  modelId: '',
  resolvedCode: '',
  description: '',
  unitPrice: 0,
  discountPercentage: 0,
  returnablePieces: 0,
  totalPurchasedPieces: 0,
  factoryId: null,
  factoryName: '',
  factoryLogoUrl: '',
  lookupStatus: 'idle',
  rowError: ''
});

interface CreateSalesReturnModalProps {
  open: boolean;
  onClose: () => void;
  customers: AccountingCustomerOption[];
  factories: FactoryBrand[];
  seasonId?: string;
  siteName?: string;
  siteLogo?: string;
  onCreated: (created: AccountingSalesReturn) => void;
}

export const CreateSalesReturnModal: React.FC<CreateSalesReturnModalProps> = ({
  open,
  onClose,
  customers,
  factories,
  seasonId,
  siteName,
  siteLogo,
  onCreated
}) => {
  const [nextReturnNumber, setNextReturnNumber] = useState<number>(2001);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [selectedFactoryId, setSelectedFactoryId] = useState('');
  const [returnDate, setReturnDate] = useState<string>(todayIsoDate());
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [rows, setRows] = useState<DraftReturnRow[]>([createEmptyReturnRow()]);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const codeInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const qtyInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useModalBackHandler(open, () => !submitting && onClose());

  useEffect(() => {
    if (!open) return;
    setRows([createEmptyReturnRow()]);
    setSelectedCustomerId('');
    setSelectedFactoryId('');
    setReturnDate(todayIsoDate());
    setReason('');
    setNotes('');
    setFormError('');

    api
      .getNextSalesReturnNumber()
      .then((res) => {
        if (res?.next_return_number) {
          setNextReturnNumber(res.next_return_number);
        }
      })
      .catch(() => {});
  }, [open]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === selectedCustomerId) || null,
    [customers, selectedCustomerId]
  );

  const resolvedHeaderFactory = useMemo(() => {
    if (selectedFactoryId) {
      const match = (factories || []).find((f) => f.id === selectedFactoryId);
      if (match) {
        return { id: match.id, name: match.name, logo_url: match.logo_url || '' };
      }
    }
    const rowWithFac = rows.find((r) => r.factoryId || r.factoryLogoUrl || r.factoryName);
    if (rowWithFac) {
      return {
        id: rowWithFac.factoryId || '',
        name: rowWithFac.factoryName || '',
        logo_url: rowWithFac.factoryLogoUrl || ''
      };
    }
    return {
      id: '',
      name: siteName || 'نظام إدارة المصنع',
      logo_url:
        siteLogo &&
        (siteLogo.startsWith('http://') ||
          siteLogo.startsWith('https://') ||
          siteLogo.startsWith('data:image/') ||
          siteLogo.startsWith('/'))
          ? siteLogo
          : ''
    };
  }, [selectedFactoryId, factories, rows, siteName, siteLogo]);

  const focusInput = (
    refMap: React.MutableRefObject<Record<string, HTMLInputElement | null>>,
    rowId: string
  ) => {
    window.setTimeout(() => {
      const el = refMap.current[rowId];
      if (el) {
        el.focus();
        el.select();
      }
    }, 20);
  };

  const getCumulativeQtyForModel = (
    draftRows: DraftReturnRow[],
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

  const handleCustomerChange = (newCustomerId: string) => {
    setSelectedCustomerId(newCustomerId);
    setFormError('');
    // عند تغيير العميل نفرّغ الصفوف حتى يتم التحقق من مشتريات العميل الجديد بدقة
    const freshRow = createEmptyReturnRow();
    setRows([freshRow]);
    if (newCustomerId) {
      focusInput(codeInputRefs, freshRow.rowId);
    }
  };

  const lookupCustomerModel = async (rowId: string, rawCode: string, autoFocusQty: boolean) => {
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
                discountPercentage: 0,
                returnablePieces: 0,
                totalPurchasedPieces: 0,
                lookupStatus: 'idle',
                rowError: ''
              }
            : r
        )
      );
      return;
    }

    if (!selectedCustomerId) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                lookupStatus: 'error',
                rowError: 'يرجى اختيار العميل أولاً قبل إدخال كود الموديل.'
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
      const res = await api.lookupReturnCustomerModel(selectedCustomerId, cleanCode);
      const incomingDiscount = Number(res.discount_percentage || 0);
      const existingConflict = rows.find(
        (r) =>
          r.rowId !== rowId &&
          r.lookupStatus === 'found' &&
          Boolean(r.modelId) &&
          Math.abs(Number(r.discountPercentage || 0) - incomingDiscount) > 0.001
      );
      let hadDiscountConflict = Boolean(existingConflict);

      setRows((prev) => {
        const conflictRow = prev.find(
          (r) =>
            r.rowId !== rowId &&
            r.lookupStatus === 'found' &&
            Boolean(r.modelId) &&
            Math.abs(Number(r.discountPercentage || 0) - incomingDiscount) > 0.001
        );
        if (conflictRow) {
          hadDiscountConflict = true;
          return prev.map((r) =>
            r.rowId === rowId
              ? {
                  ...r,
                  modelCodeInput: res.model_code,
                  modelId: '',
                  resolvedCode: '',
                  description: '',
                  unitPrice: 0,
                  discountPercentage: incomingDiscount,
                  returnablePieces: 0,
                  totalPurchasedPieces: 0,
                  factoryId: null,
                  factoryName: '',
                  factoryLogoUrl: '',
                  lookupStatus: 'error',
                  rowError: `لا يمكن دمج هذا الموديل (خصم الفاتورة الأصلية ${formatPercent(res.discount_percentage)}) مع أصناف أخرى بنسبة خصم مختلفة (${formatPercent(conflictRow.discountPercentage)}) في فاتورة مرتجع واحدة — يرجى إصدار فاتورة مرتجع مستقلة لكل نسبة خصم.`
                }
              : r
          );
        }
        return prev.map((r) =>
          r.rowId === rowId
            ? {
                ...r,
                modelCodeInput: res.model_code,
                modelId: res.model_id,
                resolvedCode: res.model_code,
                description: res.description || res.model_code,
                unitPrice: Number(res.unit_price || 0),
                discountPercentage: incomingDiscount,
                returnablePieces: Number(res.returnable_pieces || 0),
                totalPurchasedPieces: Number(res.total_purchased_pieces || 0),
                factoryId: res.factory_id || null,
                factoryName: res.factory_name || '',
                factoryLogoUrl: res.factory_logo_url || '',
                lookupStatus: 'found',
                rowError: ''
              }
            : r
        );
      });

      if (!hadDiscountConflict) {
        if (res.factory_id && !selectedFactoryId) {
          setSelectedFactoryId(res.factory_id);
        }

        if (autoFocusQty) {
          focusInput(qtyInputRefs, rowId);
        }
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
                discountPercentage: 0,
                returnablePieces: 0,
                totalPurchasedPieces: 0,
                factoryId: null,
                factoryName: '',
                factoryLogoUrl: '',
                lookupStatus: 'error',
                rowError: err?.message || 'هذا العميل لم يشترِ هذا الموديل من قبل.'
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
                returnablePieces: 0,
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
    row: DraftReturnRow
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
    await lookupCustomerModel(row.rowId, clean, true);
  };

  const handleQuantityChange = (rowId: string, val: string) => {
    const digitsOnly = toLatinDigits(val).replace(/[^0-9]/g, '');
    setRows((prev) => {
      const target = prev.find((r) => r.rowId === rowId);
      if (!target) return prev;
      const qty = parseInt(digitsOnly, 10);
      let rowError = '';
      if (target.modelId && Number.isFinite(qty) && qty > 0) {
        const cum = getCumulativeQtyForModel(prev, target.modelId, rowId, qty);
        if (cum > target.returnablePieces) {
          rowError = `إجمالي الكمية المرتجعة للموديل (${target.resolvedCode}) هو ${formatInt(cum)} قطعة، بينما المتاح للإرجاع لهذا العميل هو ${formatInt(target.returnablePieces)} قطعة فقط.`;
        }
      }
      return prev.map((r) =>
        r.rowId === rowId ? { ...r, quantityInput: digitsOnly, rowError } : r
      );
    });
  };

  const handleQuantityKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    row: DraftReturnRow,
    rowIndex: number
  ) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();

    if (!row.modelId) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === row.rowId
            ? { ...r, rowError: 'يرجى إدخال كود موديل مشتراه العميل والضغط على Enter أولاً.' }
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
            ? { ...r, rowError: 'يرجى إدخال كمية مرتجعة صحيحة أكبر من صفر.' }
            : r
        )
      );
      return;
    }

    const cumulative = getCumulativeQtyForModel(rows, row.modelId, row.rowId, qty);
    if (cumulative > row.returnablePieces) {
      setRows((prev) =>
        prev.map((r) =>
          r.rowId === row.rowId
            ? {
                ...r,
                rowError: `إجمالي الكمية المرتجعة (${formatInt(cumulative)}) يتجاوز أقصى كمية متاحة للإرجاع (${formatInt(row.returnablePieces)} قطعة).`
              }
            : r
        )
      );
      return;
    }

    if (rowIndex === rows.length - 1) {
      const nextRow = createEmptyReturnRow();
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
      return next.length > 0 ? next : [createEmptyReturnRow()];
    });
  };

  const handleAddRowManual = () => {
    const nextRow = createEmptyReturnRow();
    setRows((prev) => [...prev, nextRow]);
    focusInput(codeInputRefs, nextRow.rowId);
  };

  const draftSummary = useMemo(() => {
    const validRows = rows.filter((r) => {
      const qty = parseInt(toLatinDigits(r.quantityInput).trim(), 10);
      return Boolean(r.modelId && Number.isFinite(qty) && qty > 0);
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
    const firstFoundRow = rows.find((r) => r.lookupStatus === 'found' && r.modelId);
    const discountPct = firstFoundRow
      ? Number(firstFoundRow.discountPercentage || 0)
      : Number(selectedCustomer?.discount_percentage || 0);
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

  const handleSubmitReturn = async () => {
    setFormError('');

    if (!selectedCustomerId) {
      setFormError('يرجى اختيار العميل أولاً للتحقق من مشترياته.');
      return;
    }

    const nonEmptyRows = rows.filter(
      (r) => r.modelCodeInput.trim() !== '' || r.quantityInput.trim() !== ''
    );
    if (nonEmptyRows.length === 0) {
      setFormError('يجب إضافة صنف واحد على الأقل داخل فاتورة المرتجع.');
      return;
    }

    const cumulativeByModel: Record<string, number> = {};
    const payloadItems: Array<{
      model_id: string;
      model_code: string;
      quantity_pieces: number;
      description: string;
    }> = [];

    let expectedDiscountPct: number | null = null;
    for (let i = 0; i < nonEmptyRows.length; i += 1) {
      const r = nonEmptyRows[i];
      if (!r.modelId || r.lookupStatus === 'error') {
        setFormError(
          r.rowError ||
            `السطر رقم ${i + 1}: يرجى الضغط على Enter في خانة كود الموديل للتحقق من شراء العميل له.`
        );
        return;
      }
      const rowDiscountPct = Number(r.discountPercentage || 0);
      if (expectedDiscountPct === null) {
        expectedDiscountPct = rowDiscountPct;
      } else if (Math.abs(rowDiscountPct - expectedDiscountPct) > 0.001) {
        setFormError(
          `لا يمكن دمج هذا الموديل (خصم الفاتورة الأصلية ${formatPercent(rowDiscountPct)}) مع أصناف أخرى بنسبة خصم مختلفة (${formatPercent(expectedDiscountPct)}) في فاتورة مرتجع واحدة — يرجى إصدار فاتورة مرتجع مستقلة لكل نسبة خصم.`
        );
        return;
      }
      const qty = parseInt(toLatinDigits(r.quantityInput).trim(), 10);
      if (!Number.isFinite(qty) || qty <= 0) {
        setFormError(`يرجى إدخال كمية مرتجعة صحيحة أكبر من صفر للموديل (${r.resolvedCode}).`);
        return;
      }
      cumulativeByModel[r.modelId] = (cumulativeByModel[r.modelId] || 0) + qty;
      if (cumulativeByModel[r.modelId] > r.returnablePieces) {
        setFormError(
          `إجمالي الكمية المرتجعة للموديل (${r.resolvedCode}) هو ${formatInt(cumulativeByModel[r.modelId])} قطعة، وأقصى كمية متاحة للإرجاع ${formatInt(r.returnablePieces)} قطعة فقط.`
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
      const created = await api.createAccountingReturn({
        customer_id: selectedCustomerId,
        season_id: seasonId,
        factory_id: selectedFactoryId || null,
        return_date: returnDate || todayIsoDate(),
        reason: reason.trim(),
        notes: notes.trim(),
        items: payloadItems
      });

      onCreated(created);
      onClose();

      printSalesReturnInvoice({
        salesReturn: created,
        siteName,
        siteLogo
      });
    } catch (err: any) {
      setFormError(err?.message || 'تعذر حفظ فاتورة المرتجع');
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
      onClick={() => !submitting && onClose()}
    >
      <div
        className="w-full max-w-5xl max-h-[94vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 sm:px-6 py-4 bg-amber-50/70 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-sm">
              <RotateCcw className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                  إنشاء فاتورة مرتجع مبيعات
                </h2>
                <span
                  dir="ltr"
                  className="px-2.5 py-0.5 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-mono font-black text-xs"
                >
                  #{toLatinDigits(String(nextReturnNumber))}
                </span>
              </div>
              <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] flex items-center gap-1 mt-0.5">
                <Keyboard className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300" />
                <span>
                  اختر العميل أولاً ← اكتب كود الموديل واضغط Enter للتحقق من مشترياته ← ثم الكمية و Enter
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden sm:flex items-center gap-2.5 bg-white dark:bg-[#1e1f20] border border-amber-200 dark:border-amber-800/60 rounded-xl px-3 py-1.5 shadow-sm">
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
              onClick={onClose}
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

          {/* Header Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                العميل (إجباري أولاً) <span className="text-rose-600 dark:text-rose-400">*</span>
              </label>
              <select
                value={selectedCustomerId}
                onChange={(e) => handleCustomerChange(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-amber-300 dark:border-amber-700 focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none bg-white dark:bg-[#28292c] dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100"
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
            </div>

            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                تاريخ المرتجع
              </label>
              <input
                type="date"
                dir="ltr"
                value={returnDate}
                onChange={(e) => setReturnDate(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40 text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none bg-white dark:bg-[#28292c]"
              />
            </div>

            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                المصنع / اللوجو على الفاتورة
              </label>
              <select
                value={selectedFactoryId}
                onChange={(e) => setSelectedFactoryId(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none bg-white dark:bg-[#28292c] dark:[&>option]:bg-slate-900 dark:[&>option]:text-slate-100"
              >
                <option value="">
                  المصنع الأساسي ({siteName || 'Joneer'}) / تلقائي من الموديل
                </option>
                {(factories || []).map((fac) => (
                  <option key={fac.id} value={fac.id}>
                    مصنع تابع: {fac.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!selectedCustomerId && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-xs font-bold">
              💡 اختر العميل أولاً حتى يتحقق النظام تلقائياً من الموديلات التي اشتراها العميل وأقصى كمية مسموح بإرجاعها.
            </div>
          )}

          {/* Cashier-Style Return Items Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-center min-w-[780px]">
                <thead className="bg-amber-50/80 dark:bg-amber-950/40 text-slate-700 dark:text-[#e3e3e3] font-black border-b border-amber-200 dark:border-amber-800/60">
                  <tr>
                    <th className="px-2.5 py-3 w-12">م</th>
                    <th className="px-2.5 py-3 w-36">كود الموديل</th>
                    <th className="px-2.5 py-3 w-36">الكمية المرتجعة</th>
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
                      row.modelId && qtyNum > 0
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
                              disabled={!selectedCustomerId}
                              value={row.modelCodeInput}
                              onChange={(e) => handleCodeChange(row.rowId, e.target.value)}
                              onKeyDown={(e) => handleCodeKeyDown(e, row)}
                              onBlur={() => {
                                const clean = toLatinDigits(row.modelCodeInput).trim();
                                if (
                                  selectedCustomerId &&
                                  clean &&
                                  row.lookupStatus === 'idle' &&
                                  clean.toLowerCase() !== (row.resolvedCode || '').toLowerCase()
                                ) {
                                  lookupCustomerModel(row.rowId, clean, false);
                                }
                              }}
                              placeholder={selectedCustomerId ? 'كود + Enter' : 'اختر العميل أولاً'}
                              className={`w-full px-2.5 py-2 rounded-xl border text-center font-mono font-black text-xs outline-none transition placeholder:text-slate-400 dark:placeholder:text-[#8e918f] disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f] ${
                                row.lookupStatus === 'found'
                                  ? 'border-amber-400 dark:border-amber-700 bg-amber-50/40 dark:bg-amber-950/40 text-slate-900 dark:text-[#e3e3e3] focus:border-amber-500'
                                  : row.lookupStatus === 'error'
                                  ? 'border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 focus:border-rose-500'
                                  : 'border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40'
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
                              disabled={!selectedCustomerId}
                              value={row.quantityInput}
                              onChange={(e) => handleQuantityChange(row.rowId, e.target.value)}
                              onKeyDown={(e) => handleQuantityKeyDown(e, row, idx)}
                              placeholder="الكمية + Enter"
                              className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-center font-mono font-black text-xs text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40 outline-none disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                            />
                          </td>
                          <td className="px-3 py-2 text-right">
                            {row.lookupStatus === 'loading' ? (
                              <span className="text-[11px] font-bold text-slate-400">
                                جاري التحقق من مشتريات العميل...
                              </span>
                            ) : row.modelId ? (
                              <div>
                                <div className="font-bold text-slate-800 dark:text-[#e3e3e3]">{row.description}</div>
                                <div className="text-[10px] font-black text-amber-800 dark:text-amber-300 mt-0.5">
                                  متاح للإرجاع:{' '}
                                  <span dir="ltr" className="font-mono">
                                    {formatInt(row.returnablePieces)}
                                  </span>{' '}
                                  قطعة{' '}
                                  <span className="text-slate-400 font-bold">
                                    (من أصل {formatInt(row.totalPurchasedPieces)} مشتراة)
                                  </span>
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-2.5 py-2 font-mono font-black text-slate-800 dark:text-[#e3e3e3]" dir="ltr">
                            {row.modelId ? formatMoney(row.unitPrice) : '—'}
                          </td>
                          <td className="px-2.5 py-2 font-mono font-black text-amber-700 dark:text-amber-300 text-sm" dir="ltr">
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
                disabled={!selectedCustomerId}
                onClick={handleAddRowManual}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#28292c] hover:bg-amber-50 dark:hover:bg-amber-950/50 border border-slate-300 dark:border-[#3c4043] hover:border-amber-300 dark:hover:border-amber-700 text-amber-800 dark:text-amber-300 font-bold text-xs transition cursor-pointer disabled:opacity-50"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>إضافة سطر جديد</span>
              </button>
              <span className="text-[11px] font-bold text-slate-400">
                Enter بعد الكمية يفتح سطراً جديداً تلقائياً
              </span>
            </div>
          </div>

          {/* Reason / Notes + Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  سبب المرتجع <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="مثال: مقاسات غير مطابقة / تعديل كمية..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none bg-white dark:bg-[#28292c]"
                />
              </div>
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  ملاحظات إضافية <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="أي ملاحظات تُطبع أسفل فاتورة المرتجع..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-amber-500 focus:ring-2 focus:ring-amber-100 dark:focus:ring-amber-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none resize-none bg-white dark:bg-[#28292c]"
                />
              </div>
            </div>

            <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/40 p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                <span>إجمالي الأصناف المرتجعة</span>
                <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                  {formatInt(draftSummary.totalItems)}
                </span>
              </div>
              <div className="flex items-center justify-between text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                <span>إجمالي القطع (تُعاد للمخزن التام فوراً)</span>
                <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                  {formatInt(draftSummary.totalPieces)} قطعة
                </span>
              </div>
              <div className="border-t border-amber-200 dark:border-amber-800/60 pt-2.5 space-y-2">
                {draftSummary.discountPct > 0 ? (
                  <>
                    <div className="flex items-center justify-between text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
                      <span>إجمالي المرتجع قبل الخصم</span>
                      <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                        {formatMoney(draftSummary.subtotal)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs font-bold text-amber-800 dark:text-amber-300">
                      <span>نسبة الخصم ({formatPercent(draftSummary.discountPct)})</span>
                      <span className="font-mono font-black" dir="ltr">
                        - {formatMoney(draftSummary.discountAmount)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-sm font-black text-amber-900 dark:text-amber-200 border-t border-amber-300 dark:border-amber-800/60 pt-2">
                      <span>صافي المرتجع (يُخصم من رصيد العميل)</span>
                      <span className="font-mono text-base" dir="ltr">
                        {formatMoney(draftSummary.totalAfterDiscount)}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between text-sm font-black text-amber-900 dark:text-amber-200">
                    <span>صافي المرتجع (يُخصم من رصيد العميل)</span>
                    <span className="font-mono text-base" dir="ltr">
                      {formatMoney(draftSummary.subtotal)}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
          >
            إلغاء
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmitReturn}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
          >
            <Check className="w-4 h-4" />
            <span>
              {submitting
                ? 'جاري التنفيذ والحفظ...'
                : '✅ تنفيذ وحفظ وطباعة فاتورة المرتجع'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface SalesReturnDetailsModalProps {
  salesReturn: AccountingSalesReturn | null;
  onClose: () => void;
  allowCancel: boolean;
  onRequestCancel: (ret: AccountingSalesReturn) => void;
  siteName?: string;
  siteLogo?: string;
}

export const SalesReturnDetailsModal: React.FC<SalesReturnDetailsModalProps> = ({
  salesReturn,
  onClose,
  allowCancel,
  onRequestCancel,
  siteName,
  siteLogo
}) => {
  useModalBackHandler(Boolean(salesReturn), onClose);
  if (!salesReturn) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-amber-50/70 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3">
            <span
              dir="ltr"
              className="px-3 py-1 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-mono font-black text-sm"
            >
              #{toLatinDigits(String(salesReturn.return_number))}
            </span>
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                تفاصيل فاتورة مرتجع مبيعات — {salesReturn.customer_name}
              </h2>
              <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                التاريخ: <span dir="ltr">{toLatinDigits(salesReturn.return_date)}</span>
                {salesReturn.created_by_name ? ` • بواسطة: ${salesReturn.created_by_name}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {salesReturn.factory_logo_url && (
              <img
                src={salesReturn.factory_logo_url}
                alt={salesReturn.factory_name}
                className="w-10 h-10 rounded-xl border border-slate-200 dark:border-[#3c4043] object-contain bg-white dark:bg-[#1e1f20] p-0.5"
              />
            )}
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center text-slate-600 dark:text-[#c4c7c5] transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {salesReturn.status === 'cancelled' && (
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-bold space-y-1">
              <div className="font-black">
                ❌ فاتورة المرتجع ملغاة وتم إعادة خصم كمياتها من مخزن الإنتاج التام
              </div>
              {salesReturn.cancel_reason && <div>سبب الإلغاء: {salesReturn.cancel_reason}</div>}
              {salesReturn.cancelled_by_name && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400">
                  أُلغيت بواسطة: {salesReturn.cancelled_by_name}
                  {salesReturn.cancelled_at_display
                    ? ` (${toLatinDigits(salesReturn.cancelled_at_display)})`
                    : ''}
                </div>
              )}
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden">
            <table className="w-full text-xs text-center">
              <thead className="bg-amber-50/70 dark:bg-amber-950/40 text-slate-700 dark:text-[#e3e3e3] font-black border-b border-amber-200 dark:border-amber-800/60">
                <tr>
                  <th className="px-3 py-2.5 w-12">م</th>
                  <th className="px-3 py-2.5">كود الموديل</th>
                  <th className="px-3 py-2.5">الكمية المرتجعة</th>
                  <th className="px-3 py-2.5 text-right">الوصف</th>
                  <th className="px-3 py-2.5">سعر القطعة</th>
                  <th className="px-3 py-2.5">الإجمالي</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                {(salesReturn.items || []).map((item, idx) => (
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
                    <td className="px-3 py-2.5 font-mono font-black text-amber-800 dark:text-amber-300" dir="ltr">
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
                  {formatInt(salesReturn.total_items_count)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-[#9aa0a6]">إجمالي القطع المرتجعة</span>
                <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                  {formatInt(salesReturn.total_pieces_count)} قطعة
                </span>
              </div>
              {salesReturn.reason && (
                <div className="pt-2 border-t border-slate-100 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]">
                  سبب المرتجع: {salesReturn.reason}
                </div>
              )}
              {salesReturn.notes && (
                <div className="pt-1 text-slate-600 dark:text-[#c4c7c5]">ملاحظات: {salesReturn.notes}</div>
              )}
            </div>

            <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/40 dark:bg-amber-950/40 p-4 space-y-2 text-xs font-bold">
              {Number(salesReturn.discount_percentage || 0) > 0 ? (
                <>
                  <div className="flex justify-between">
                    <span className="text-slate-600 dark:text-[#c4c7c5]">إجمالي المرتجع قبل الخصم</span>
                    <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                      {formatMoney(salesReturn.subtotal)}
                    </span>
                  </div>
                  <div className="flex justify-between text-amber-800 dark:text-amber-300">
                    <span>نسبة الخصم ({formatPercent(salesReturn.discount_percentage)})</span>
                    <span className="font-mono font-black" dir="ltr">
                      - {formatMoney(salesReturn.discount_amount)}
                    </span>
                  </div>
                  <div className="flex justify-between text-sm font-black text-amber-900 dark:text-amber-200 border-t border-amber-200 dark:border-amber-800/60 pt-2">
                    <span>صافي قيمة المرتجع</span>
                    <span className="font-mono" dir="ltr">
                      {formatMoney(salesReturn.total_amount)}
                    </span>
                  </div>
                </>
              ) : (
                <div className="flex justify-between text-sm font-black text-amber-900 dark:text-amber-200">
                  <span>صافي قيمة المرتجع</span>
                  <span className="font-mono" dir="ltr">
                    {formatMoney(salesReturn.total_amount)}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 shrink-0">
          <div>
            {allowCancel && salesReturn.status === 'active' && (
              <button
                type="button"
                onClick={() => onRequestCancel(salesReturn)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 hover:text-white text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-800/60 text-xs font-black transition cursor-pointer"
              >
                <XCircle className="w-4 h-4" />
                <span>إلغاء المرتجع</span>
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                printSalesReturnInvoice({
                  salesReturn,
                  siteName,
                  siteLogo
                })
              }
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-black transition cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>طباعة فاتورة المرتجع</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
            >
              إغلاق
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
