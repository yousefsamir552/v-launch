import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  UserCheck,
  Plus,
  Search,
  RefreshCw,
  Edit3,
  X,
  Check,
  Phone,
  MapPin,
  Percent,
  Receipt,
  ArrowUpDown,
  Filter,
  Wallet,
  Printer,
  Banknote,
  Building,
  FileText,
  XCircle,
  AlertTriangle,
  AlertOctagon,
  Loader2,
  Lock
} from 'lucide-react';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { toLatinDigits } from '../../utils/latinDigits';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import { printCustomerStatement } from '../../utils/printCustomerStatement';
import { AccountingSeasonSelector } from '../AccountingSeasonSelector';
import type {
  AccountingCustomer,
  AccountingCustomerPayment,
  AccountingCustomerStatement,
  AccountingSeason,
  ChequeDrawerCheckResult,
  CustomerPaymentMethod
} from '../../types';

const formatMoney = (val: number | null | undefined): string =>
  toLatinDigits(
    Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );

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

type DiscountFilter = 'all' | 'with_discount' | 'no_discount';
type CustomerSortKey =
  | 'balance_desc'
  | 'balance_asc'
  | 'total_desc'
  | 'total_asc'
  | 'discount_desc'
  | 'discount_asc'
  | 'newest'
  | 'oldest'
  | 'name_asc';

const PAYMENT_METHOD_OPTIONS: Array<{ value: CustomerPaymentMethod; label: string }> = [
  { value: 'cash', label: 'نقدي' },
  { value: 'bank_transfer', label: 'تحويل بنكي' },
  { value: 'cheque', label: 'شيك' },
  { value: 'other', label: 'أخرى' }
];

export interface CustomersViewProps {
  selectedSeasonId?: string;
  onSelectSeasonId?: (seasonId: string) => void;
  onOpenSeasonsPage?: () => void;
}

export const CustomersView: React.FC<CustomersViewProps> = ({
  selectedSeasonId,
  onSelectSeasonId,
  onOpenSeasonsPage
}) => {
  const { addFlashMessage, globalSettings, canCancelAccountingInvoice, refreshChequeAlerts } = useApp();

  const [activeSeason, setActiveSeason] = useState<AccountingSeason | null>(null);
  const [customers, setCustomers] = useState<AccountingCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Search, filter & sort
  const [searchTerm, setSearchTerm] = useState('');
  const [discountFilter, setDiscountFilter] = useState<DiscountFilter>('all');
  const [sortBy, setSortBy] = useState<CustomerSortKey>('balance_desc');

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<AccountingCustomer | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [discountInput, setDiscountInput] = useState('0');
  const [phoneInput, setPhoneInput] = useState('');
  const [addressInput, setAddressInput] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // Customer Account / Statement modal state
  const [accountCustomer, setAccountCustomer] = useState<AccountingCustomer | null>(null);
  const [statement, setStatement] = useState<AccountingCustomerStatement | null>(null);
  const [statementLoading, setStatementLoading] = useState(false);
  const [statementError, setStatementError] = useState('');

  // New Payment Form state
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(todayIsoDate());
  const [payMethod, setPayMethod] = useState<CustomerPaymentMethod>('cash');
  const [payReference, setPayReference] = useState('');
  const [payDrawerName, setPayDrawerName] = useState('');
  const [payBankName, setPayBankName] = useState('');
  const [payChequeDueDate, setPayChequeDueDate] = useState('');
  const [payDrawerCheck, setPayDrawerCheck] = useState<ChequeDrawerCheckResult | null>(null);
  const [payDrawerChecking, setPayDrawerChecking] = useState(false);
  const [payNotes, setPayNotes] = useState('');
  const [payFormError, setPayFormError] = useState('');
  const [paySaving, setPaySaving] = useState(false);

  // Cancel payment modal state
  const [cancelPayTarget, setCancelPayTarget] = useState<AccountingCustomerPayment | null>(null);
  const [cancelPayReason, setCancelPayReason] = useState('');
  const [cancellingPay, setCancellingPay] = useState(false);

  const isClosedSeason = activeSeason?.status === 'closed';
  const effectiveSeasonId = activeSeason?.id || selectedSeasonId || undefined;
  const allowCancel = canCancelAccountingInvoice() && !isClosedSeason;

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

  useModalBackHandler(modalOpen, () => !saving && setModalOpen(false));
  useModalBackHandler(Boolean(accountCustomer) && !cancelPayTarget, () => setAccountCustomer(null));
  useModalBackHandler(Boolean(cancelPayTarget), () => !cancellingPay && setCancelPayTarget(null));

  const fetchCustomers = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      setError('');
      try {
        const data = await api.getAccountingCustomers({
          sort: 'balance_desc',
          season_id: effectiveSeasonId
        });
        setCustomers(Array.isArray(data) ? data : []);
      } catch (err: any) {
        setError(err?.message || 'تعذر تحميل حسابات العملاء');
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [effectiveSeasonId]
  );

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const loadCustomerStatement = useCallback(
    async (customerId: string, silent = false) => {
      if (!silent) setStatementLoading(true);
      setStatementError('');
      try {
        const res = await api.getAccountingCustomerStatement(customerId, effectiveSeasonId);
        setStatement(res);
        // تحديث بيانات العميل في الجدول الرئيسي فوراً بدقة
        if (res?.customer) {
          setAccountCustomer(res.customer);
          setCustomers((prev) =>
            prev.map((c) => (c.id === res.customer.id ? res.customer : c))
          );
        }
      } catch (err: any) {
        setStatementError(err?.message || 'تعذر تحميل كشف حساب العميل');
      } finally {
        if (!silent) setStatementLoading(false);
      }
    },
    [effectiveSeasonId]
  );

  // Instant debounced check-drawer when recording a cheque payment from customer account
  useEffect(() => {
    if (!accountCustomer || payMethod !== 'cheque') {
      setPayDrawerCheck(null);
      setPayDrawerChecking(false);
      return;
    }
    const trimmed = payDrawerName.trim();
    if (trimmed.length < 2) {
      setPayDrawerCheck(null);
      setPayDrawerChecking(false);
      return;
    }
    let cancelled = false;
    setPayDrawerChecking(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.checkChequeDrawer(trimmed);
        if (!cancelled) setPayDrawerCheck(res);
      } catch {
        if (!cancelled) setPayDrawerCheck(null);
      } finally {
        if (!cancelled) setPayDrawerChecking(false);
      }
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [accountCustomer, payMethod, payDrawerName]);

  const openCustomerAccount = (customer: AccountingCustomer) => {
    setAccountCustomer(customer);
    setStatement(null);
    setStatementError('');
    setPayAmount('');
    setPayDate(todayIsoDate());
    setPayMethod('cash');
    setPayReference('');
    setPayDrawerName('');
    setPayBankName('');
    setPayChequeDueDate('');
    setPayDrawerCheck(null);
    setPayDrawerChecking(false);
    setPayNotes('');
    setPayFormError('');
    loadCustomerStatement(customer.id);
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountCustomer) return;
    setPayFormError('');

    const cleanAmtStr = toLatinDigits(payAmount).replace(/,/g, '').trim();
    const parsedAmt = Number(cleanAmtStr);
    if (!cleanAmtStr || !Number.isFinite(parsedAmt) || parsedAmt <= 0) {
      setPayFormError('يرجى إدخال مبلغ صحيح أكبر من صفر.');
      return;
    }

    const cleanRef = toLatinDigits(payReference).trim();
    if (payMethod === 'cheque') {
      if (!payDrawerName.trim()) {
        setPayFormError('اسم صاحب الشيك (الساحب) مطلوب لربط الشيك بمحفظة الشيكات.');
        return;
      }
      if (!cleanRef) {
        setPayFormError('رقم الشيك مطلوب لربط الشيك بمحفظة الشيكات.');
        return;
      }
      if (!payChequeDueDate) {
        setPayFormError('تاريخ استحقاق الشيك مطلوب لربط الشيك بمحفظة الشيكات.');
        return;
      }
    }

    setPaySaving(true);
    try {
      const created = await api.createAccountingPayment({
        customer_id: accountCustomer.id,
        season_id: effectiveSeasonId,
        amount: Number(parsedAmt.toFixed(2)),
        payment_date: payDate || todayIsoDate(),
        payment_method: payMethod,
        reference_number:
          payMethod === 'cheque' || payMethod === 'bank_transfer' ? cleanRef : '',
        ...(payMethod === 'cheque'
          ? {
              drawer_name: payDrawerName.trim(),
              cheque_number: cleanRef,
              bank_name: payBankName.trim(),
              due_date: payChequeDueDate,
              cheque_due_date: payChequeDueDate
            }
          : { cheque_due_date: null }),
        notes: payNotes.trim()
      });

      const wasCheque = payMethod === 'cheque';
      setPayAmount('');
      setPayReference('');
      setPayDrawerName(wasCheque ? accountCustomer.name : '');
      setPayBankName('');
      setPayChequeDueDate('');
      setPayDrawerCheck(null);
      setPayNotes('');
      addFlashMessage(
        wasCheque
          ? `تم تسجيل الدفعة #${toLatinDigits(String(created.payment_number))} بمبلغ ${formatMoney(created.amount)} وربط الشيك تلقائياً بمحفظة الشيكات`
          : `تم تسجيل الدفعة #${toLatinDigits(String(created.payment_number))} بمبلغ ${formatMoney(created.amount)} بنجاح`,
        'success'
      );
      await loadCustomerStatement(accountCustomer.id, true);
      if (wasCheque) {
        refreshChequeAlerts?.();
      }
    } catch (err: any) {
      setPayFormError(err?.message || 'تعذر تسجيل الدفعة');
    } finally {
      setPaySaving(false);
    }
  };

  const handleConfirmCancelPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelPayTarget || !accountCustomer) return;
    setCancellingPay(true);
    try {
      const updated = await api.cancelAccountingPayment(
        cancelPayTarget.id,
        cancelPayReason.trim()
      );
      setCancelPayTarget(null);
      setCancelPayReason('');
      addFlashMessage(
        `تم إلغاء الدفعة #${toLatinDigits(String(updated.payment_number))} وتحديث رصيد العميل`,
        'success'
      );
      await loadCustomerStatement(accountCustomer.id, true);
      refreshChequeAlerts?.();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إلغاء الدفعة', 'danger');
    } finally {
      setCancellingPay(false);
    }
  };

  const openCreateModal = () => {
    setEditingCustomer(null);
    setNameInput('');
    setDiscountInput('0');
    setPhoneInput('');
    setAddressInput('');
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (customer: AccountingCustomer) => {
    setEditingCustomer(customer);
    setNameInput(customer.name || '');
    setDiscountInput(toLatinDigits(String(customer.discount_percentage ?? 0)));
    setPhoneInput(customer.phone || '');
    setAddressInput(customer.address || '');
    setFormError('');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const cleanName = nameInput.trim();
    if (!cleanName) {
      setFormError('اسم العميل إجباري.');
      return;
    }

    const cleanDiscStr = toLatinDigits(discountInput).trim();
    if (cleanDiscStr === '') {
      setFormError('نسبة الخصم % إجبارية (أدخل 0 إذا لم يوجد خصم).');
      return;
    }
    const parsedDisc = Number(cleanDiscStr);
    if (!Number.isFinite(parsedDisc) || parsedDisc < 0 || parsedDisc > 100) {
      setFormError('نسبة الخصم % يجب أن تكون رقماً بين 0 و 100.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: cleanName,
        discount_percentage: Number(parsedDisc.toFixed(2)),
        phone: toLatinDigits(phoneInput).trim(),
        address: addressInput.trim()
      };

      if (editingCustomer) {
        const updated = await api.updateAccountingCustomer(editingCustomer.id, payload);
        setCustomers((prev) =>
          prev.map((c) => (c.id === editingCustomer.id ? updated : c))
        );
        addFlashMessage(`تم تحديث بيانات العميل «${updated.name}» بنجاح`, 'success');
      } else {
        const created = await api.createAccountingCustomer(payload);
        setCustomers((prev) => [created, ...prev]);
        addFlashMessage(`تم إنشاء حساب العميل «${created.name}» بنجاح`, 'success');
      }
      setModalOpen(false);
    } catch (err: any) {
      setFormError(err?.message || 'تعذر حفظ بيانات العميل');
    } finally {
      setSaving(false);
    }
  };

  const filteredAndSorted = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = customers.filter((c) => {
      if (discountFilter === 'with_discount' && Number(c.discount_percentage || 0) <= 0) {
        return false;
      }
      if (discountFilter === 'no_discount' && Number(c.discount_percentage || 0) > 0) {
        return false;
      }
      if (!q) return true;
      const haystack = `${c.name} ${toLatinDigits(c.phone || '')} ${c.address || ''}`.toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'balance_desc':
          return (b.current_balance || 0) - (a.current_balance || 0);
        case 'balance_asc':
          return (a.current_balance || 0) - (b.current_balance || 0);
        case 'total_desc':
          return (b.total_sales ?? b.total_invoiced_amount ?? 0) - (a.total_sales ?? a.total_invoiced_amount ?? 0);
        case 'total_asc':
          return (a.total_sales ?? a.total_invoiced_amount ?? 0) - (b.total_sales ?? b.total_invoiced_amount ?? 0);
        case 'discount_desc':
          return (b.discount_percentage || 0) - (a.discount_percentage || 0);
        case 'discount_asc':
          return (a.discount_percentage || 0) - (b.discount_percentage || 0);
        case 'newest':
          return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        case 'oldest':
          return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        case 'name_asc':
          return (a.name || '').localeCompare(b.name || '', 'ar');
        default:
          return 0;
      }
    });
  }, [customers, searchTerm, discountFilter, sortBy]);

  const stats = useMemo(() => {
    const totalCustomers = customers.length;
    const totalSales = customers.reduce(
      (acc, c) => acc + Number(c.total_sales ?? c.total_invoiced_amount ?? 0),
      0
    );
    const totalPayments = customers.reduce(
      (acc, c) => acc + Number(c.total_payments || 0),
      0
    );
    const totalReceivables = customers.reduce(
      (acc, c) => acc + Number(c.current_balance || 0),
      0
    );
    return {
      totalCustomers,
      totalSales,
      totalPayments,
      totalReceivables
    };
  }, [customers]);

  const paymentsById = useMemo(() => {
    const map: Record<string, AccountingCustomerPayment> = {};
    (statement?.payments || []).forEach((p) => {
      map[p.id] = p;
    });
    return map;
  }, [statement]);

  const renderBalanceCell = (balanceVal: number) => {
    const bal = Number(balanceVal || 0);
    if (bal > 0) {
      return (
        <div className="inline-flex flex-col items-center gap-0.5">
          <span className="font-mono font-black text-rose-700 dark:text-rose-300 text-sm" dir="ltr">
            {formatMoney(bal)}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[10px] font-black">
            عليه فلوس
          </span>
        </div>
      );
    }
    if (bal < 0) {
      return (
        <div className="inline-flex flex-col items-center gap-0.5">
          <span className="font-mono font-black text-blue-700 dark:text-blue-300 text-sm" dir="ltr">
            {formatMoney(bal)}
          </span>
          <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60 text-[10px] font-black">
            دائن (له رصيد)
          </span>
        </div>
      );
    }
    return (
      <div className="inline-flex flex-col items-center gap-0.5">
        <span className="font-mono font-black text-emerald-700 dark:text-emerald-300 text-sm" dir="ltr">
          0.00
        </span>
        <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black">
          خالص
        </span>
      </div>
    );
  };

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
            <UserCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">
              حسابات العملاء
            </h1>
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
              إدارة العملاء، نسب الخصم، الأرصدة الحالية، تسجيل الدفعات والتحصيلات، وكشف الحساب التفصيلي
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => fetchCustomers()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>➕ إنشاء عميل</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
          <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">إجمالي العملاء</p>
          <p className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] mt-1" dir="ltr">
            {toLatinDigits(stats.totalCustomers.toLocaleString('en-US'))}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-indigo-200 dark:border-indigo-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">إجمالي مبيعات العملاء (صافي)</p>
          <p className="text-2xl font-black text-indigo-700 dark:text-indigo-300 mt-1" dir="ltr">
            {formatMoney(stats.totalSales)}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-emerald-200 dark:border-emerald-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">إجمالي التحصيلات والدفعات</p>
          <p className="text-2xl font-black text-emerald-700 dark:text-emerald-300 mt-1" dir="ltr">
            {formatMoney(stats.totalPayments)}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-rose-200 dark:border-rose-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-rose-700 dark:text-rose-300">صافي الأرصدة الحالية للعملاء</p>
          <p className="text-2xl font-black text-rose-700 dark:text-rose-300 mt-1" dir="ltr">
            {formatMoney(stats.totalReceivables)}
          </p>
        </div>
      </div>

      {/* Search, Filter & Sort Toolbar */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-4 flex flex-col lg:flex-row items-stretch lg:items-center gap-3 min-w-0 overflow-hidden">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="ابحث باسم العميل أو رقم التليفون أو العنوان..."
            className="w-full min-w-0 max-w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none transition"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-1 rounded-xl max-w-full overflow-x-auto">
            <Filter className="w-3.5 h-3.5 text-slate-500 dark:text-[#9aa0a6] mr-1.5" />
            {(
              [
                { key: 'all', label: 'الكل' },
                { key: 'with_discount', label: 'بخصم' },
                { key: 'no_discount', label: 'بدون خصم' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setDiscountFilter(opt.key)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                  discountFilter === opt.key
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1.5 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-xl px-3 py-2">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-500 dark:text-[#9aa0a6]" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as CustomerSortKey)}
              className="bg-transparent text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
            >
              <option value="balance_desc">الرصيد الحالي: الأعلى للأقل</option>
              <option value="balance_asc">الرصيد الحالي: الأقل للأعلى</option>
              <option value="total_desc">إجمالي المبيعات: الأعلى للأقل</option>
              <option value="total_asc">إجمالي المبيعات: الأقل للأعلى</option>
              <option value="discount_desc">نسبة الخصم: الأعلى للأقل</option>
              <option value="discount_asc">نسبة الخصم: الأقل للأعلى</option>
              <option value="newest">الأحدث إضافة</option>
              <option value="oldest">الأقدم إضافة</option>
              <option value="name_asc">الاسم (أ - ي)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Customers Table */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
        {error ? (
          <div className="p-8 text-center text-rose-600 dark:text-rose-400 text-xs font-bold">{error}</div>
        ) : loading ? (
          <div className="p-10 text-center text-slate-400 text-xs font-bold">
            جاري تحميل حسابات العملاء...
          </div>
        ) : filteredAndSorted.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <UserCheck className="w-10 h-10 text-slate-300 dark:text-[#8e918f] mx-auto" />
            <p className="text-sm font-black text-slate-600 dark:text-[#c4c7c5]">
              {customers.length === 0
                ? 'لا يوجد عملاء مسجّلون بعد'
                : 'لا توجد نتائج مطابقة للبحث أو الفلتر'}
            </p>
            {customers.length === 0 && (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إنشاء أول عميل</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right min-w-[960px]">
              <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-black">
                <tr>
                  <th className="px-4 py-3.5 text-center w-12">م</th>
                  <th className="px-4 py-3.5">اسم العميل</th>
                  <th className="px-4 py-3.5 text-center">نسبة الخصم %</th>
                  <th className="px-4 py-3.5">رقم التليفون</th>
                  <th className="px-4 py-3.5 text-center">الفواتير</th>
                  <th className="px-4 py-3.5 text-center">إجمالي المبيعات</th>
                  <th className="px-4 py-3.5 text-center">التحصيلات / المرتجعات / التسويات</th>
                  <th className="px-4 py-3.5 text-center">الرصيد الحالي</th>
                  <th className="px-4 py-3.5 text-center w-48">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                {filteredAndSorted.map((customer, idx) => {
                  const hasDiscount = Number(customer.discount_percentage || 0) > 0;
                  const totalSales = Number(
                    customer.total_sales ?? customer.total_invoiced_amount ?? 0
                  );
                  const totalPayments = Number(customer.total_payments || 0);
                  const totalReturns = Number(customer.total_returns || 0);
                  const totalAdjustments = Number(customer.total_adjustments || 0);
                  return (
                    <tr key={customer.id} className="hover:bg-slate-50/70 dark:hover:bg-[#28292c]/80 transition">
                      <td className="px-4 py-3.5 text-center font-mono font-bold text-slate-400" dir="ltr">
                        {toLatinDigits(String(idx + 1))}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm">{customer.name}</div>
                        {customer.address && (
                          <div className="inline-flex items-center gap-1 text-[11px] text-slate-400 font-semibold mt-0.5 max-w-[220px] truncate">
                            <MapPin className="w-3 h-3 shrink-0" />
                            <span className="truncate">{customer.address}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span
                          dir="ltr"
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-mono font-black text-[11px] border ${
                            hasDiscount
                              ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                              : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          {formatPercent(customer.discount_percentage)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        {customer.phone ? (
                          <span className="inline-flex items-center gap-1.5 font-mono font-bold text-slate-700 dark:text-[#e3e3e3]" dir="ltr">
                            <Phone className="w-3.5 h-3.5 text-slate-400" />
                            {toLatinDigits(customer.phone)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span
                          dir="ltr"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] font-mono font-black text-[11px]"
                        >
                          <Receipt className="w-3 h-3 text-slate-500 dark:text-[#9aa0a6]" />
                          {toLatinDigits(String(customer.invoices_count || 0))}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <div className="font-mono font-black text-indigo-700 dark:text-indigo-300 text-sm" dir="ltr">
                          {formatMoney(totalSales)}
                        </div>
                        {Math.abs(Number(customer.opening_balance || 0)) >= 0.005 && (
                          <div className="text-[10px] font-bold text-violet-700 dark:text-violet-300" dir="ltr">
                            أول مدة: {formatMoney(customer.opening_balance)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <div className="font-mono font-bold text-emerald-700 dark:text-emerald-300 text-xs" dir="ltr">
                          {formatMoney(totalPayments)}
                        </div>
                        {totalReturns > 0 && (
                          <div className="text-[10px] font-bold text-amber-700 dark:text-amber-300" dir="ltr">
                            مرتجع: {formatMoney(totalReturns)}
                          </div>
                        )}
                        {totalAdjustments > 0 && (
                          <div className="text-[10px] font-bold text-fuchsia-700 dark:text-fuchsia-300" dir="ltr">
                            خصومات/تسويات: {formatMoney(totalAdjustments)}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        {renderBalanceCell(customer.current_balance)}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => openCustomerAccount(customer)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[11px] shadow-sm transition cursor-pointer"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            <span>💰 حساب العميل</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(customer)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-[11px] transition cursor-pointer"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>تعديل</span>
                          </button>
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
      {/* CUSTOMER ACCOUNT & STATEMENT MODAL                                */}
      {/* ================================================================= */}
      {accountCustomer && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
          onClick={() => setAccountCustomer(null)}
        >
          <div
            className="w-full max-w-6xl max-h-[94vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-5 sm:px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                  <Wallet className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                    حساب العميل — {accountCustomer.name}
                  </h2>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-2 flex-wrap">
                    {activeSeason && (
                      <>
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-black">
                          الموسم: {activeSeason.name}
                        </span>
                        <span>•</span>
                      </>
                    )}
                    <span>نسبة الخصم: <span dir="ltr">{formatPercent(accountCustomer.discount_percentage)}</span></span>
                    {accountCustomer.phone && (
                      <>
                        <span>•</span>
                        <span dir="ltr">{toLatinDigits(accountCustomer.phone)}</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={!statement || statementLoading}
                  onClick={() => {
                    if (statement) {
                      printCustomerStatement({
                        statement,
                        siteName: globalSettings?.site_name,
                        siteLogo: globalSettings?.logo
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50"
                >
                  <Printer className="w-4 h-4" />
                  <span>🖨️ طباعة كشف حساب العميل</span>
                </button>
                <button
                  type="button"
                  disabled={statementLoading}
                  onClick={() => loadCustomerStatement(accountCustomer.id)}
                  className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] flex items-center justify-center transition cursor-pointer"
                  title="تحديث كشف الحساب"
                >
                  <RefreshCw className={`w-4 h-4 ${statementLoading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setAccountCustomer(null)}
                  className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] flex items-center justify-center transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
              {/* 5 Financial Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/50 dark:bg-indigo-950/40 p-4">
                  <p className="text-[11px] font-black text-indigo-700 dark:text-indigo-300">إجمالي المبيعات (مدين +)</p>
                  <p className="text-xl font-black font-mono text-indigo-900 dark:text-indigo-200 mt-1" dir="ltr">
                    {formatMoney(statement?.summary.total_sales ?? accountCustomer.total_sales)}
                  </p>
                  <p className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 mt-0.5">
                    {toLatinDigits(String(statement?.summary.active_invoices_count ?? accountCustomer.invoices_count ?? 0))} فاتورة بيع فعّالة
                  </p>
                </div>

                <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/50 dark:bg-amber-950/40 p-4">
                  <p className="text-[11px] font-black text-amber-800 dark:text-amber-300">إجمالي المرتجعات (دائن −)</p>
                  <p className="text-xl font-black font-mono text-amber-900 dark:text-amber-200 mt-1" dir="ltr">
                    {formatMoney(statement?.summary.total_returns ?? accountCustomer.total_returns)}
                  </p>
                  <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300 mt-0.5">
                    {toLatinDigits(String(statement?.summary.active_returns_count ?? 0))} فاتورة مرتجع فعّالة
                  </p>
                </div>

                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/50 dark:bg-emerald-950/40 p-4">
                  <p className="text-[11px] font-black text-emerald-700 dark:text-emerald-300">إجمالي التحصيلات (دائن −)</p>
                  <p className="text-xl font-black font-mono text-emerald-900 dark:text-emerald-200 mt-1" dir="ltr">
                    {formatMoney(statement?.summary.total_payments ?? accountCustomer.total_payments)}
                  </p>
                  <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                    {toLatinDigits(String(statement?.summary.active_payments_count ?? 0))} دفعة / تحصيل فعّال
                  </p>
                </div>

                <div className="rounded-2xl border border-fuchsia-200 dark:border-fuchsia-800/60 bg-fuchsia-50/50 dark:bg-fuchsia-950/35 p-4">
                  <p className="text-[11px] font-black text-fuchsia-800 dark:text-fuchsia-300">الخصومات والتسويات (دائن −)</p>
                  <p className="text-xl font-black font-mono text-fuchsia-900 dark:text-fuchsia-200 mt-1" dir="ltr">
                    {formatMoney(statement?.summary.total_adjustments ?? accountCustomer.total_adjustments ?? 0)}
                  </p>
                  <p className="text-[10px] font-bold text-fuchsia-700 dark:text-fuchsia-300 mt-0.5">
                    {toLatinDigits(String(statement?.summary.active_adjustments_count ?? 0))} إشعار خصم / كسر / عيدية
                  </p>
                </div>

                {(() => {
                  const bal = Number(
                    statement?.summary.current_balance ?? accountCustomer.current_balance ?? 0
                  );
                  const cls =
                    bal > 0
                      ? 'border-rose-300 dark:border-rose-800/70 bg-rose-50/80 dark:bg-rose-950/40 text-rose-900 dark:text-rose-200'
                      : bal < 0
                      ? 'border-blue-300 dark:border-blue-800/70 bg-blue-50/80 dark:bg-blue-950/40 text-blue-900 dark:text-blue-200'
                      : 'border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/80 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200';
                  const sub =
                    bal > 0
                      ? 'مستحق على العميل'
                      : bal < 0
                      ? 'دائن — رصيد لصالح العميل'
                      : 'الحساب خالص تماماً';
                  return (
                    <div className={`rounded-2xl border-2 p-4 ${cls}`}>
                      <p className="text-[11px] font-black">الرصيد المتبقي الحالي</p>
                      <p className="text-2xl font-black font-mono mt-1" dir="ltr">
                        {formatMoney(bal)}
                      </p>
                      <p className="text-[10px] font-black mt-0.5">{sub}</p>
                    </div>
                  );
                })()}
              </div>

              {/* Record New Payment / Collection Form (disabled/hidden in closed seasons) */}
              {isClosedSeason ? (
                <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/35 px-4 py-3.5 flex items-center gap-2.5 text-amber-900 dark:text-amber-200 text-xs font-black">
                  <Lock className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                  <span>
                    أنت تستعرض أرشيف موسم {activeSeason?.name} — للقراءة فقط (لا يمكن تسجيل أو إلغاء دفعات في موسم مُقفل).
                  </span>
                </div>
              ) : (
              <form
                onSubmit={handleRecordPayment}
                className="rounded-2xl border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/30 dark:bg-emerald-950/30 p-4 sm:p-5 space-y-4"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center">
                      <Banknote className="w-4 h-4" />
                    </div>
                    <div>
                      <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                        تسجيل دفعة / تحصيل جديد من العميل
                      </h3>
                      <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                        تُخصم الدفعة فوراً من رصيد العميل وتُضاف لكشف الحساب برقم إيصال تسلسلي
                      </p>
                    </div>
                  </div>
                </div>

                {payFormError && (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{payFormError}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                      المبلغ <span className="text-rose-600 dark:text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      dir="ltr"
                      required
                      value={payAmount}
                      onChange={(e) => setPayAmount(toLatinDigits(e.target.value))}
                      placeholder="0.00"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-mono font-black text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none text-left"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                      تاريخ الدفعة
                    </label>
                    <input
                      type="date"
                      dir="ltr"
                      value={payDate}
                      onChange={(e) => setPayDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                      طريقة الدفع <span className="text-rose-600 dark:text-rose-400">*</span>
                    </label>
                    <select
                      value={payMethod}
                      onChange={(e) => {
                        const next = e.target.value as CustomerPaymentMethod;
                        setPayMethod(next);
                        if (next === 'cheque' && !payDrawerName.trim() && accountCustomer) {
                          setPayDrawerName(accountCustomer.name);
                        }
                      }}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none cursor-pointer dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
                    >
                      {PAYMENT_METHOD_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {payMethod === 'cheque' && (
                    <div>
                      <label className="flex items-center justify-between text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                        <span>
                          اسم صاحب الشيك (الساحب) <span className="text-rose-600 dark:text-rose-400">*</span>
                        </span>
                        {payDrawerChecking && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-400">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            فحص...
                          </span>
                        )}
                      </label>
                      <input
                        type="text"
                        required
                        value={payDrawerName}
                        onChange={(e) => setPayDrawerName(e.target.value)}
                        placeholder="اسم صاحب الشيك المكتوب عليه..."
                        className={`w-full px-3.5 py-2.5 rounded-xl border text-xs font-bold outline-none transition ${
                          payDrawerCheck?.has_warning
                            ? 'border-rose-500 bg-rose-50/50 dark:bg-rose-950/35 text-rose-900 dark:text-rose-100'
                            : 'border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40'
                        }`}
                      />
                    </div>
                  )}

                  {(payMethod === 'cheque' || payMethod === 'bank_transfer') && (
                    <div>
                      <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                        {payMethod === 'cheque' ? (
                          <>
                            رقم الشيك <span className="text-rose-600 dark:text-rose-400">*</span>
                          </>
                        ) : (
                          'رقم التحويل البنكي'
                        )}
                      </label>
                      <input
                        type="text"
                        dir="ltr"
                        required={payMethod === 'cheque'}
                        value={payReference}
                        onChange={(e) => setPayReference(toLatinDigits(e.target.value))}
                        placeholder={payMethod === 'cheque' ? 'مثال: CHQ-1045' : 'رقم المرجع / التحويل'}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none text-left"
                      />
                    </div>
                  )}

                  {payMethod === 'cheque' && (
                    <>
                      <div>
                        <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                          اسم البنك <span className="text-slate-400 font-semibold">(اختياري)</span>
                        </label>
                        <input
                          type="text"
                          value={payBankName}
                          onChange={(e) => setPayBankName(e.target.value)}
                          placeholder="مثال: البنك الأهلي / CIB"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                          تاريخ استحقاق الشيك <span className="text-rose-600 dark:text-rose-400">*</span>
                        </label>
                        <input
                          type="date"
                          dir="ltr"
                          required
                          value={payChequeDueDate}
                          onChange={(e) => setPayChequeDueDate(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none"
                        />
                      </div>
                    </>
                  )}

                  <div className={payMethod === 'cheque' ? 'sm:col-span-2 lg:col-span-2' : payMethod === 'bank_transfer' ? 'sm:col-span-2 lg:col-span-3' : 'sm:col-span-2 lg:col-span-1'}>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                      ملاحظات <span className="text-slate-400 font-semibold">(اختياري)</span>
                    </label>
                    <input
                      type="text"
                      value={payNotes}
                      onChange={(e) => setPayNotes(e.target.value)}
                      placeholder="ملاحظة عن الدفعة..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 dark:focus:ring-emerald-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none"
                    />
                  </div>
                </div>

                {payMethod === 'cheque' && payDrawerCheck?.has_warning && (
                  <div className="rounded-xl border-2 border-rose-500 bg-rose-50 dark:bg-rose-950/50 p-3 flex items-start gap-2.5 text-xs">
                    <AlertOctagon className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-black text-rose-800 dark:text-rose-200">
                        {payDrawerCheck.bounced_count > 0
                          ? `تحذير فوري: صاحب الشيك ارتد له ${toLatinDigits(String(payDrawerCheck.bounced_count))} شيك سابقاً بإجمالي ${formatMoney(payDrawerCheck.bounced_total_amount)} ج.م — راجع قبل الاستلام!`
                          : `تحذير فوري: صاحب الشيك «${payDrawerCheck.drawer_name}» مسجل في قائمة التحذير لأصحاب الشيكات السيئة!`}
                      </div>
                      {payDrawerCheck.manual_warning?.risk_note && (
                        <div className="font-bold text-rose-700 dark:text-rose-300">
                          ملاحظة القائمة السوداء: {payDrawerCheck.manual_warning.risk_note}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={paySaving}
                    className={`inline-flex items-center gap-2 px-6 py-2.5 rounded-xl text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60 ${
                      payMethod === 'cheque' && payDrawerCheck?.has_warning
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    <Check className="w-4 h-4" />
                    <span>
                      {paySaving
                        ? 'جاري تسجيل الدفعة...'
                        : payMethod === 'cheque'
                        ? payDrawerCheck?.has_warning
                          ? 'استلام الشيك رغم التحذير وربطه بالمحفظة'
                          : '✅ حفظ الدفعة وربط الشيك بالمحفظة'
                        : '✅ حفظ وتسجيل الدفعة'}
                    </span>
                  </button>
                </div>
              </form>
              )}

              {/* Chronological Account Statement Table */}
              <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden bg-white dark:bg-[#1e1f20] shadow-sm">
                <div className="px-5 py-3.5 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-slate-600 dark:text-[#c4c7c5]" />
                    <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                      كشف الحساب الزمني التفصيلي
                    </h3>
                    {statement && (
                      <span className="px-2.5 py-0.5 rounded-full bg-slate-200/80 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-mono font-black text-[11px]" dir="ltr">
                        {toLatinDigits(String(statement.entries.length))} حركة
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    مدين (+) = مبيعات • دائن (−) = مرتجعات وتحصيلات وخصومات وتسويات
                  </div>
                </div>

                {statementError ? (
                  <div className="p-8 text-center text-rose-600 dark:text-rose-400 text-xs font-bold">
                    {statementError}
                  </div>
                ) : statementLoading && !statement ? (
                  <div className="p-10 text-center text-slate-400 text-xs font-bold">
                    جاري تحميل كشف حساب العميل...
                  </div>
                ) : !statement || (statement.entries.length === 0 && !statement.opening_balance_detail) ? (
                  <div className="p-10 text-center text-slate-400 text-xs font-bold">
                    لا توجد حركات فعّالة (فواتير أو مرتجعات أو دفعات) مسجّلة على حساب هذا العميل في هذا الموسم.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-right min-w-[820px]">
                      <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043]">
                        <tr>
                          <th className="px-3 py-3 text-center">التاريخ</th>
                          <th className="px-3 py-3 text-center">نوع الحركة</th>
                          <th className="px-3 py-3 text-center">رقم المستند</th>
                          <th className="px-3 py-3">التفاصيل / طريقة الدفع</th>
                          <th className="px-3 py-3 text-center">مدين (+)</th>
                          <th className="px-3 py-3 text-center">دائن (−)</th>
                          <th className="px-3 py-3 text-center">الرصيد التراكمي</th>
                          {allowCancel && <th className="px-3 py-3 text-center w-24">إجراء</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                        {statement.opening_balance_detail && (
                          <tr className="bg-violet-50/70 dark:bg-violet-950/35 font-bold">
                            <td className="px-3 py-3 text-center font-mono font-bold text-violet-700 dark:text-violet-300 whitespace-nowrap" dir="ltr">
                              {toLatinDigits(statement.opening_balance_detail.date || '—')}
                            </td>
                            <td className="px-3 py-3 text-center whitespace-nowrap">
                              <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-violet-100 dark:bg-violet-900/50 text-violet-800 dark:text-violet-200 border border-violet-200 dark:border-violet-700/60 font-black text-[11px]">
                                رصيد أول المدة
                              </span>
                            </td>
                            <td className="px-3 py-3 text-center font-mono font-black text-slate-500 dark:text-[#9aa0a6]">
                              —
                            </td>
                            <td className="px-3 py-3 text-violet-950 dark:text-violet-100 font-bold">
                              <span>
                                {statement.opening_balance_detail.carried_from_season_name
                                  ? `مرحّل من موسم ${statement.opening_balance_detail.carried_from_season_name}`
                                  : statement.opening_balance_detail.notes || 'رصيد افتتاحي للموسم'}
                              </span>
                              <span
                                className={`mr-2 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black border ${
                                  statement.opening_balance_detail.balance_status === 'debit'
                                    ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                    : 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                }`}
                              >
                                {statement.opening_balance_detail.balance_status_label}
                              </span>
                            </td>
                            <td className="px-3 py-3 text-center font-mono font-black text-rose-700 dark:text-rose-300 whitespace-nowrap" dir="ltr">
                              {statement.opening_balance_detail.debit > 0
                                ? formatMoney(statement.opening_balance_detail.debit)
                                : '—'}
                            </td>
                            <td className="px-3 py-3 text-center font-mono font-black text-blue-700 dark:text-blue-300 whitespace-nowrap" dir="ltr">
                              {statement.opening_balance_detail.credit > 0
                                ? formatMoney(statement.opening_balance_detail.credit)
                                : '—'}
                            </td>
                            <td
                              className={`px-3 py-3 text-center font-mono font-black whitespace-nowrap ${
                                statement.opening_balance_detail.amount > 0
                                  ? 'text-rose-700 dark:text-rose-300'
                                  : 'text-blue-700 dark:text-blue-300'
                              }`}
                              dir="ltr"
                            >
                              {formatMoney(statement.opening_balance_detail.amount)}
                            </td>
                            {allowCancel && (
                              <td className="px-3 py-3 text-center">
                                <span className="text-slate-300 dark:text-[#8e918f]">—</span>
                              </td>
                            )}
                          </tr>
                        )}
                        {statement.entries.map((entry) => {
                          const isInvoice = entry.entry_type === 'invoice';
                          const isReturn = entry.entry_type === 'sales_return';
                          const isPayment = entry.entry_type === 'payment';
                          const isAdjustment = entry.entry_type === 'adjustment';
                          const paymentObj = isPayment ? paymentsById[entry.id] : undefined;

                          return (
                            <tr
                              key={`${entry.entry_type}-${entry.id}`}
                              className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 transition"
                            >
                              <td className="px-3 py-3 text-center font-mono font-bold text-slate-600 dark:text-[#c4c7c5] whitespace-nowrap" dir="ltr">
                                {toLatinDigits(entry.date)}
                              </td>
                              <td className="px-3 py-3 text-center whitespace-nowrap">
                                {isInvoice ? (
                                  <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-black text-[11px]">
                                    فاتورة بيع
                                  </span>
                                ) : isReturn ? (
                                  <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 font-black text-[11px]">
                                    مرتجع مبيعات
                                  </span>
                                ) : isAdjustment ? (
                                  <span
                                    className={`inline-flex items-center px-2.5 py-1 rounded-full border font-black text-[11px] ${
                                      entry.adjustment_type === 'eid_bonus'
                                        ? 'bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border-pink-200 dark:border-pink-800/60'
                                        : entry.adjustment_type === 'clearance_break'
                                        ? 'bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 border-orange-200 dark:border-orange-800/60'
                                        : 'bg-fuchsia-50 dark:bg-fuchsia-950/40 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800/60'
                                    }`}
                                  >
                                    {entry.entry_type_label || 'خصم / تسوية'}
                                  </span>
                                ) : (
                                  <span
                                    className={`inline-flex items-center px-2.5 py-1 rounded-full border font-black text-[11px] ${
                                      entry.debit > 0
                                        ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                        : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                    }`}
                                  >
                                    {entry.entry_type_label || 'دفعة / تحصيل'}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-center font-mono font-black text-slate-800 dark:text-[#e3e3e3] whitespace-nowrap" dir="ltr">
                                {toLatinDigits(entry.document_label)}
                              </td>
                              <td className="px-3 py-3 text-slate-700 dark:text-[#e3e3e3] font-semibold">
                                {toLatinDigits(entry.description || '—')}
                              </td>
                              <td className="px-3 py-3 text-center font-mono font-black text-indigo-700 dark:text-indigo-300 whitespace-nowrap" dir="ltr">
                                {entry.debit > 0 ? formatMoney(entry.debit) : '—'}
                              </td>
                              <td className="px-3 py-3 text-center font-mono font-black text-emerald-700 dark:text-emerald-300 whitespace-nowrap" dir="ltr">
                                {entry.credit > 0 ? formatMoney(entry.credit) : '—'}
                              </td>
                              <td
                                className={`px-3 py-3 text-center font-mono font-black whitespace-nowrap ${
                                  entry.running_balance > 0
                                    ? 'text-rose-700 dark:text-rose-300'
                                    : entry.running_balance < 0
                                    ? 'text-blue-700 dark:text-blue-300'
                                    : 'text-emerald-700 dark:text-emerald-300'
                                }`}
                                dir="ltr"
                              >
                                {formatMoney(entry.running_balance)}
                              </td>
                              {allowCancel && (
                                <td className="px-3 py-3 text-center">
                                  {isPayment && paymentObj && paymentObj.status === 'active' ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setCancelPayTarget(paymentObj);
                                        setCancelPayReason('');
                                      }}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 hover:text-white text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[10px] font-black transition cursor-pointer"
                                    >
                                      <XCircle className="w-3 h-3" />
                                      <span>إلغاء</span>
                                    </button>
                                  ) : (
                                    <span className="text-slate-300 dark:text-[#8e918f]">—</span>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Cancelled Payments Log (if any) */}
              {statement && statement.payments.some((p) => p.status === 'cancelled') && (
                <div className="rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/40 dark:bg-rose-950/40 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-xs font-black text-rose-800 dark:text-rose-300">
                    <Building className="w-4 h-4" />
                    <span>الدفعات الملغاة (لا تدخل في الرصيد)</span>
                  </div>
                  <div className="space-y-1.5">
                    {statement.payments
                      .filter((p) => p.status === 'cancelled')
                      .map((p) => (
                        <div
                          key={p.id}
                          className="flex items-center justify-between gap-2 text-[11px] font-bold text-rose-700 dark:text-rose-300 bg-white/80 dark:bg-[#1e1f20]/80 border border-rose-200/70 dark:border-rose-800/60 rounded-xl px-3 py-2 flex-wrap"
                        >
                          <div>
                            <span className="font-mono font-black" dir="ltr">
                              #{toLatinDigits(String(p.payment_number))}
                            </span>{' '}
                            • <span dir="ltr">{toLatinDigits(p.payment_date)}</span> •{' '}
                            {p.payment_method_label}
                            {p.cancel_reason ? ` — سبب الإلغاء: ${p.cancel_reason}` : ''}
                          </div>
                          <div className="font-mono font-black line-through" dir="ltr">
                            {formatMoney(p.amount)}
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cancel Payment Confirmation Modal */}
      {cancelPayTarget && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !cancellingPay && setCancelPayTarget(null)}
        >
          <div
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-800/60 flex items-center justify-between">
              <div className="flex items-center gap-2 text-rose-800 dark:text-rose-300">
                <XCircle className="w-5 h-5" />
                <h3 className="text-sm font-black">
                  تأكيد إلغاء الدفعة #{toLatinDigits(String(cancelPayTarget.payment_number))}
                </h3>
              </div>
              <button
                type="button"
                disabled={cancellingPay}
                onClick={() => setCancelPayTarget(null)}
                className="w-8 h-8 rounded-xl hover:bg-rose-100 dark:hover:bg-rose-950/70 flex items-center justify-center text-rose-600 dark:text-rose-400 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmCancelPayment} className="p-6 space-y-4">
              <p className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] leading-relaxed">
                سيتم تحويل الدفعة بمبلغ{' '}
                <strong className="font-mono text-rose-700 dark:text-rose-300" dir="ltr">
                  {formatMoney(cancelPayTarget.amount)}
                </strong>{' '}
                إلى حالة <strong>ملغاة</strong> دون حذفها، وسيُعاد احتساب رصيد العميل تلقائياً.
              </p>
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  سبب الإلغاء
                </label>
                <textarea
                  rows={2}
                  required
                  value={cancelPayReason}
                  onChange={(e) => setCancelPayReason(e.target.value)}
                  placeholder="اذكر سبب إلغاء الدفعة..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-rose-400 focus:ring-2 focus:ring-rose-100 dark:focus:ring-rose-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none resize-none bg-white dark:bg-[#28292c]"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={cancellingPay}
                  onClick={() => setCancelPayTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
                >
                  تراجع
                </button>
                <button
                  type="submit"
                  disabled={cancellingPay}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-60"
                >
                  <XCircle className="w-4 h-4" />
                  <span>{cancellingPay ? 'جاري الإلغاء...' : 'تأكيد إلغاء الدفعة'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create / Edit Customer Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 flex items-center justify-center">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                    {editingCustomer ? `تعديل بيانات العميل — ${editingCustomer.name}` : 'إنشاء عميل جديد'}
                  </h2>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    نسبة الخصم تُسحب تلقائياً عند إنشاء فواتير هذا العميل
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !saving && setModalOpen(false)}
                className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center text-slate-600 dark:text-[#c4c7c5] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-6 space-y-4">
              {formError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-bold">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  اسم العميل <span className="text-rose-600 dark:text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="مثال: شركة الأندلس للتجارة"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none bg-white dark:bg-[#28292c]"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  نسبة الخصم % <span className="text-rose-600 dark:text-rose-400">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    dir="ltr"
                    value={discountInput}
                    onChange={(e) => setDiscountInput(toLatinDigits(e.target.value))}
                    placeholder="0"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-mono font-black text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none text-left bg-white dark:bg-[#28292c]"
                  />
                  <Percent className="w-4 h-4 text-indigo-600 dark:text-indigo-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                <p className="text-[11px] font-semibold text-slate-400 mt-1">
                  أدخل قيمة من 0 إلى 100 (القيمة الافتراضية 0 بدون خصم)
                </p>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  رقم التليفون <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(toLatinDigits(e.target.value))}
                  placeholder="010xxxxxxxx"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none text-left bg-white dark:bg-[#28292c]"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  العنوان <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <textarea
                  rows={2}
                  value={addressInput}
                  onChange={(e) => setAddressInput(e.target.value)}
                  placeholder="العنوان بالتفصيل..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none resize-none bg-white dark:bg-[#28292c]"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
                >
                  <Check className="w-4 h-4" />
                  <span>{saving ? 'جاري الحفظ...' : editingCustomer ? 'حفظ التعديلات' : 'إنشاء العميل'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
