import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  Plus,
  RefreshCw,
  Lock,
  CheckCircle2,
  Archive,
  Users,
  Receipt,
  RotateCcw,
  Banknote,
  BadgePercent,
  ArrowLeftRight,
  X,
  Check,
  AlertTriangle,
  Search,
  Sparkles,
  ExternalLink
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import type {
  AccountingSeason,
  CustomerPaymentMethod,
  SeasonClosingPreview
} from '../types';

const formatMoney = (val: number | null | undefined): string =>
  toLatinDigits(
    Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );

const formatInt = (val: number | null | undefined): string =>
  toLatinDigits(Number(val || 0).toLocaleString('en-US'));

const todayIsoDate = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const SETTLEMENT_METHODS: Array<{ value: CustomerPaymentMethod; label: string }> = [
  { value: 'cash', label: 'نقدي' },
  { value: 'bank_transfer', label: 'تحويل بنكي' },
  { value: 'cheque', label: 'شيك' },
  { value: 'other', label: 'أخرى' }
];

export interface AccountingSeasonsViewProps {
  onBrowseSeasonInCustomers?: (seasonId: string) => void;
  onBrowseSeasonInInvoices?: (seasonId: string) => void;
}

export const AccountingSeasonsView: React.FC<AccountingSeasonsViewProps> = ({
  onBrowseSeasonInCustomers,
  onBrowseSeasonInInvoices
}) => {
  const {
    addFlashMessage,
    canAccessAccountingCustomers,
    canAccessAccountingInvoices,
    canManageAccountingAdmin
  } = useApp();
  const canAdminSeasons = canManageAccountingAdmin();

  const [seasons, setSeasons] = useState<AccountingSeason[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busySeasonId, setBusySeasonId] = useState<string>('');

  // Create new season modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newStartDate, setNewStartDate] = useState(todayIsoDate());
  const [newEndDate, setNewEndDate] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [newSetCurrent, setNewSetCurrent] = useState(false);
  const [createError, setCreateError] = useState('');
  const [creating, setCreating] = useState(false);

  // Close season & carry-forward wizard modal
  const [closeTarget, setCloseTarget] = useState<AccountingSeason | null>(null);
  const [preview, setPreview] = useState<SeasonClosingPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [targetMode, setTargetMode] = useState<'new' | 'existing'>('new');
  const [nextSeasonName, setNextSeasonName] = useState('');
  const [nextSeasonStartDate, setNextSeasonStartDate] = useState(todayIsoDate());
  const [nextSeasonNotes, setNextSeasonNotes] = useState('');
  const [nextSeasonId, setNextSeasonId] = useState('');
  const [closeEndDate, setCloseEndDate] = useState(todayIsoDate());
  const [settlementMethod, setSettlementMethod] = useState<CustomerPaymentMethod>('cash');
  const [settledIds, setSettledIds] = useState<Record<string, boolean>>({});
  const [wizardSearch, setWizardSearch] = useState('');
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState('');

  useModalBackHandler(createOpen, () => !creating && setCreateOpen(false));
  useModalBackHandler(Boolean(closeTarget), () => !closing && setCloseTarget(null));

  const fetchSeasons = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const list = await api.getAccountingSeasons();
      setSeasons(Array.isArray(list) ? list : []);
    } catch (err: any) {
      setError(err?.message || 'تعذر تحميل قائمة المواسم المالية');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSeasons();
  }, [fetchSeasons]);

  const openSeasons = useMemo(
    () => seasons.filter((s) => s.status === 'open'),
    [seasons]
  );
  const closedSeasons = useMemo(
    () => seasons.filter((s) => s.status === 'closed'),
    [seasons]
  );
  const currentSeason = useMemo(
    () => seasons.find((s) => s.is_current) || openSeasons[0] || null,
    [seasons, openSeasons]
  );

  const openCreateModal = () => {
    if (!canAdminSeasons) return;
    setNewName('');
    setNewStartDate(todayIsoDate());
    setNewEndDate('');
    setNewNotes('');
    setNewSetCurrent(openSeasons.length === 0);
    setCreateError('');
    setCreateOpen(true);
  };

  const handleCreateSeason = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    const cleanName = newName.trim();
    if (!cleanName) {
      setCreateError('يرجى إدخال اسم الموسم المالي (مثال: شتاء 2026).');
      return;
    }

    setCreating(true);
    try {
      const created = await api.createAccountingSeason({
        name: cleanName,
        start_date: newStartDate || todayIsoDate(),
        end_date: newEndDate || null,
        notes: newNotes.trim(),
        set_as_current: newSetCurrent
      });
      addFlashMessage(`تم فتح الموسم المالي «${created.name}» بنجاح`, 'success');
      setCreateOpen(false);
      await fetchSeasons(true);
    } catch (err: any) {
      setCreateError(err?.message || 'تعذر إنشاء الموسم الجديد');
    } finally {
      setCreating(false);
    }
  };

  const handleSetCurrent = async (season: AccountingSeason) => {
    if (!canAdminSeasons) return;
    setBusySeasonId(season.id);
    try {
      await api.setCurrentAccountingSeason(season.id);
      addFlashMessage(`تم تعيين «${season.name}» كموسم حالي نشط`, 'success');
      await fetchSeasons(true);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تعيين الموسم الحالي', 'danger');
    } finally {
      setBusySeasonId('');
    }
  };

  const openCloseWizard = async (season: AccountingSeason) => {
    if (!canAdminSeasons) return;
    setCloseTarget(season);
    setPreview(null);
    setPreviewError('');
    setCloseError('');
    setPreviewLoading(true);
    setTargetMode('new');
    setNextSeasonName('');
    setNextSeasonStartDate(todayIsoDate());
    setNextSeasonNotes('');
    setNextSeasonId('');
    setCloseEndDate(todayIsoDate());
    setSettlementMethod('cash');
    setSettledIds({});
    setWizardSearch('');

    try {
      const res = await api.getAccountingSeasonClosingPreview(season.id);
      setPreview(res);
      if (res.open_target_seasons && res.open_target_seasons.length > 0) {
        setNextSeasonId(res.open_target_seasons[0].id);
      }
    } catch (err: any) {
      setPreviewError(err?.message || 'تعذر تحميل معاينة تقفيل الموسم');
    } finally {
      setPreviewLoading(false);
    }
  };

  const toggleCustomerMode = (customerId: string, settle: boolean) => {
    setSettledIds((prev) => ({
      ...prev,
      [customerId]: settle
    }));
  };

  const setAllCustomersMode = (settle: boolean) => {
    if (!preview) return;
    const next: Record<string, boolean> = {};
    preview.customers.forEach((c) => {
      if (c.closing_balance !== 0) {
        next[c.customer_id] = settle;
      }
    });
    setSettledIds(next);
  };

  const filteredPreviewCustomers = useMemo(() => {
    if (!preview) return [];
    const q = toLatinDigits(wizardSearch).trim().toLowerCase();
    if (!q) return preview.customers;
    return preview.customers.filter((c) => {
      const text = `${c.customer_name} ${toLatinDigits(c.customer_phone || '')}`.toLowerCase();
      return text.includes(q);
    });
  }, [preview, wizardSearch]);

  const wizardLiveTotals = useMemo(() => {
    if (!preview) {
      return {
        carriedCount: 0,
        carriedDebit: 0,
        carriedCredit: 0,
        carriedNet: 0,
        settledCount: 0,
        settledDebit: 0,
        settledCredit: 0,
        settledNet: 0,
        alreadyZeroCount: 0
      };
    }

    let carriedCount = 0;
    let carriedDebit = 0;
    let carriedCredit = 0;
    let settledCount = 0;
    let settledDebit = 0;
    let settledCredit = 0;
    let alreadyZeroCount = 0;

    preview.customers.forEach((c) => {
      const bal = Number(c.closing_balance || 0);
      if (Math.abs(bal) < 0.005) {
        alreadyZeroCount += 1;
        return;
      }
      if (settledIds[c.customer_id]) {
        settledCount += 1;
        if (bal > 0) settledDebit += bal;
        else settledCredit += Math.abs(bal);
      } else {
        carriedCount += 1;
        if (bal > 0) carriedDebit += bal;
        else carriedCredit += Math.abs(bal);
      }
    });

    return {
      carriedCount,
      carriedDebit: Math.round(carriedDebit * 100) / 100,
      carriedCredit: Math.round(carriedCredit * 100) / 100,
      carriedNet: Math.round((carriedDebit - carriedCredit) * 100) / 100,
      settledCount,
      settledDebit: Math.round(settledDebit * 100) / 100,
      settledCredit: Math.round(settledCredit * 100) / 100,
      settledNet: Math.round((settledDebit - settledCredit) * 100) / 100,
      alreadyZeroCount
    };
  }, [preview, settledIds]);

  const handleConfirmCloseSeason = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closeTarget || !preview) return;
    setCloseError('');

    if (targetMode === 'new' && !nextSeasonName.trim()) {
      setCloseError('يرجى إدخال اسم الموسم الجديد الذي ستُرحّل إليه الأرصدة.');
      return;
    }
    if (targetMode === 'existing' && !nextSeasonId) {
      setCloseError('يرجى اختيار موسم مفتوح جاهز لترحيل الأرصدة إليه.');
      return;
    }

    const settledCustomerIds = preview.customers
      .filter((c) => Math.abs(c.closing_balance) >= 0.005 && settledIds[c.customer_id])
      .map((c) => c.customer_id);

    setClosing(true);
    try {
      const payload =
        targetMode === 'existing'
          ? {
              next_season_id: nextSeasonId,
              end_date: closeEndDate || todayIsoDate(),
              settled_customers: settledCustomerIds,
              settlement_method: settlementMethod
            }
          : {
              next_season_name: nextSeasonName.trim(),
              next_season_start_date: nextSeasonStartDate || todayIsoDate(),
              next_season_notes: nextSeasonNotes.trim(),
              end_date: closeEndDate || todayIsoDate(),
              settled_customers: settledCustomerIds,
              settlement_method: settlementMethod
            };

      const res = await api.closeAccountingSeason(closeTarget.id, payload);
      addFlashMessage(
        `تم تقفيل موسم «${res.closed_season.name}» وتفعيل «${res.next_season.name}» — ترحيل ${formatInt(
          res.summary.carried_customers_count
        )} عميل وتصفية ${formatInt(res.summary.settled_customers_count)} عميل`,
        'success'
      );
      setCloseTarget(null);
      setPreview(null);
      await fetchSeasons(true);
    } catch (err: any) {
      setCloseError(err?.message || 'تعذر تنفيذ تقفيل الموسم');
    } finally {
      setClosing(false);
    }
  };

  const renderSeasonCard = (season: AccountingSeason) => {
    const isClosed = season.status === 'closed';
    const isCurrent = season.is_current;
    const netBal = Number(season.net_balances || 0);
    const openBal = Number(season.total_opening_balance || 0);

    return (
      <div
        key={season.id}
        className={`rounded-2xl border shadow-sm overflow-hidden transition bg-white dark:bg-[#1e1f20] ${
          isCurrent
            ? 'border-emerald-300 dark:border-emerald-700/80 ring-1 ring-emerald-200/70 dark:ring-emerald-900/50'
            : isClosed
            ? 'border-slate-200 dark:border-[#3c4043]'
            : 'border-indigo-200 dark:border-indigo-800/60'
        }`}
      >
        {/* Card Header */}
        <div
          className={`px-5 py-4 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            isCurrent
              ? 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800/60'
              : isClosed
              ? 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
              : 'bg-indigo-50/50 dark:bg-indigo-950/30 border-indigo-200 dark:border-indigo-800/60'
          }`}
        >
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border ${
                isCurrent
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : isClosed
                  ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                  : 'bg-indigo-600 text-white border-indigo-600'
              }`}
            >
              {isClosed ? <Archive className="w-5 h-5" /> : <CalendarRange className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                  {season.name}
                </h3>
                {isCurrent && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>الموسم الحالي النشط</span>
                  </span>
                )}
                {!isCurrent && !isClosed && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-black">
                    <span>مفتوح</span>
                  </span>
                )}
                {isClosed && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                    <Lock className="w-3 h-3" />
                    <span>مُقفل ومؤرشف</span>
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 flex-wrap text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-1">
                <span className="font-mono" dir="ltr">
                  {toLatinDigits(season.start_date || '—')}
                  {season.end_date ? ` → ${toLatinDigits(season.end_date)}` : ' → مستمر'}
                </span>
                {isClosed && season.closed_at_display && (
                  <>
                    <span>•</span>
                    <span>
                      تاريخ التقفيل:{' '}
                      <span className="font-mono" dir="ltr">
                        {toLatinDigits(season.closed_at_display)}
                      </span>
                    </span>
                  </>
                )}
                {isClosed && season.closed_by_name && (
                  <>
                    <span>•</span>
                    <span>بواسطة: {season.closed_by_name}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Primary Actions */}
          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {canAccessAccountingCustomers() && onBrowseSeasonInCustomers && (
              <button
                type="button"
                onClick={() => onBrowseSeasonInCustomers(season.id)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#323438] text-slate-800 dark:text-[#e3e3e3] text-xs font-black transition cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>استعراض في حسابات العملاء</span>
              </button>
            )}
            {canAccessAccountingInvoices() && onBrowseSeasonInInvoices && (
              <button
                type="button"
                onClick={() => onBrowseSeasonInInvoices(season.id)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
              >
                <Receipt className="w-3.5 h-3.5" />
                <span>الفواتير</span>
              </button>
            )}
            {canAdminSeasons && !isClosed && !isCurrent && (
              <button
                type="button"
                disabled={busySeasonId === season.id}
                onClick={() => handleSetCurrent(season)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-60"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>تعيين كموسم حالي</span>
              </button>
            )}
            {canAdminSeasons && !isClosed && (
              <button
                type="button"
                onClick={() => openCloseWizard(season)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-sm transition cursor-pointer"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>تقفيل الموسم وترحيل الأرصدة</span>
              </button>
            )}
          </div>
        </div>

        {/* Stats Grid */}
        <div className="p-5 space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                <Users className="w-3.5 h-3.5" />
                <span>العملاء النشطون</span>
              </div>
              <p className="text-lg font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-1" dir="ltr">
                {formatInt(season.active_customers_count)}
              </p>
              {Math.abs(openBal) >= 0.005 && (
                <p className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5" dir="ltr">
                  أول مدة: {formatMoney(openBal)}
                </p>
              )}
            </div>

            <div className="rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/50 p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                <Receipt className="w-3.5 h-3.5" />
                <span>إجمالي الفواتير</span>
              </div>
              <p className="text-lg font-black font-mono text-indigo-800 dark:text-indigo-200 mt-1" dir="ltr">
                {formatMoney(season.total_invoices)}
              </p>
              <p className="text-[10px] font-bold text-indigo-600 dark:text-indigo-400 mt-0.5">
                {formatInt(season.invoices_count)} فاتورة
              </p>
            </div>

            <div className="rounded-xl bg-amber-50/50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                <RotateCcw className="w-3.5 h-3.5" />
                <span>المرتجعات</span>
              </div>
              <p className="text-lg font-black font-mono text-amber-800 dark:text-amber-200 mt-1" dir="ltr">
                {formatMoney(season.total_returns)}
              </p>
              <p className="text-[10px] font-bold text-amber-700 dark:text-amber-400 mt-0.5">
                {formatInt(season.returns_count)} مرتجع
              </p>
            </div>

            <div className="rounded-xl bg-emerald-50/50 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/50 p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                <Banknote className="w-3.5 h-3.5" />
                <span>الدفعات والتحصيلات</span>
              </div>
              <p className="text-lg font-black font-mono text-emerald-800 dark:text-emerald-200 mt-1" dir="ltr">
                {formatMoney(season.total_payments)}
              </p>
              <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">
                {formatInt(season.payments_count)} دفعة
              </p>
            </div>

            <div className="rounded-xl bg-fuchsia-50/50 dark:bg-fuchsia-950/30 border border-fuchsia-200/80 dark:border-fuchsia-800/50 p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-bold text-fuchsia-700 dark:text-fuchsia-300">
                <BadgePercent className="w-3.5 h-3.5" />
                <span>الخصومات والتسويات</span>
              </div>
              <p className="text-lg font-black font-mono text-fuchsia-800 dark:text-fuchsia-200 mt-1" dir="ltr">
                {formatMoney(season.total_adjustments ?? 0)}
              </p>
              <p className="text-[10px] font-bold text-fuchsia-700 dark:text-fuchsia-400 mt-0.5">
                {formatInt(season.adjustments_count ?? 0)} إشعار تسوية
              </p>
            </div>

            <div
              className={`rounded-xl border p-3 col-span-2 sm:col-span-1 ${
                netBal > 0
                  ? 'bg-rose-50/60 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800/60'
                  : netBal < 0
                  ? 'bg-blue-50/60 dark:bg-blue-950/35 border-blue-200 dark:border-blue-800/60'
                  : 'bg-emerald-50/60 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/60'
              }`}
            >
              <div className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                صافي الأرصدة
              </div>
              <p
                dir="ltr"
                className={`text-lg font-black font-mono mt-1 ${
                  netBal > 0
                    ? 'text-rose-700 dark:text-rose-300'
                    : netBal < 0
                    ? 'text-blue-700 dark:text-blue-300'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {formatMoney(netBal)}
              </p>
              <p className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                {netBal > 0 ? 'مستحق على العملاء' : netBal < 0 ? 'رصيد دائن للعملاء' : 'أرصدة متصفرة'}
              </p>
            </div>
          </div>

          {season.notes && (
            <p className="text-xs font-semibold text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c] rounded-xl px-3.5 py-2 border border-slate-100 dark:border-[#3c4043]">
              {toLatinDigits(season.notes)}
            </p>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center text-emerald-700 dark:text-emerald-300 shrink-0">
            <CalendarRange className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight">
              المواسم وتقفيل الأرصدة
            </h1>
            <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
              إدارة المواسم المالية، تقفيل الموسم وأرشفته للقراءة فقط، وترحيل أرصدة العملاء أو تصفيتها نهائياً
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => fetchSeasons()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
          {canAdminSeasons && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>فتح موسم جديد</span>
            </button>
          )}
        </div>
      </div>

      {/* Top KPI Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
          <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">إجمالي المواسم</p>
          <p className="text-2xl font-black font-mono text-slate-900 dark:text-[#e3e3e3] mt-1" dir="ltr">
            {formatInt(seasons.length)}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-emerald-200 dark:border-emerald-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">الموسم الحالي النشط</p>
          <p className="text-base font-black text-emerald-800 dark:text-emerald-200 mt-1.5 truncate">
            {currentSeason ? currentSeason.name : 'لا يوجد موسم نشط'}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-amber-200 dark:border-amber-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-amber-800 dark:text-amber-300">المواسم المُقفلة (الأرشيف)</p>
          <p className="text-2xl font-black font-mono text-amber-700 dark:text-amber-300 mt-1" dir="ltr">
            {formatInt(closedSeasons.length)}
          </p>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-indigo-200 dark:border-indigo-800/60 p-4 shadow-sm">
          <p className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">صافي أرصدة الموسم الحالي</p>
          <p className="text-2xl font-black font-mono text-indigo-700 dark:text-indigo-300 mt-1" dir="ltr">
            {formatMoney(currentSeason?.net_balances ?? 0)}
          </p>
        </div>
      </div>

      {/* Main Content */}
      {error ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-rose-200 dark:border-rose-800/60 p-8 text-center text-rose-600 dark:text-rose-400 text-xs font-bold">
          {error}
        </div>
      ) : loading ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-12 text-center text-slate-400 text-xs font-bold">
          جاري تحميل المواسم المالية وإحصائياتها...
        </div>
      ) : (
        <div className="space-y-6">
          {/* Open Seasons */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <h2 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                المواسم المفتوحة ({formatInt(openSeasons.length)})
              </h2>
            </div>
            {openSeasons.length === 0 ? (
              <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-8 text-center space-y-3">
                <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                  لا توجد مواسم مفتوحة حالياً. افتح موسماً جديداً للبدء في إصدار الفواتير والدفعات.
                </p>
                {canAdminSeasons && (
                  <button
                    type="button"
                    onClick={openCreateModal}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>فتح موسم جديد</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-4">{openSeasons.map(renderSeasonCard)}</div>
            )}
          </div>

          {/* Archived / Closed Seasons */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Archive className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              <h2 className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                أرشيف المواسم المُقفلة ({formatInt(closedSeasons.length)})
              </h2>
            </div>
            {closedSeasons.length === 0 ? (
              <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-8 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
                لا توجد مواسم مُقفلة بعد. عند تقفيل أي موسم سيُحفظ هنا كأرشيف للقراءة فقط.
              </div>
            ) : (
              <div className="space-y-4">{closedSeasons.map(renderSeasonCard)}</div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* CREATE NEW SEASON MODAL                                           */}
      {/* ================================================================= */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !creating && setCreateOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-100 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 flex items-center justify-center">
                  <CalendarRange className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                    فتح موسم مالي جديد
                  </h2>
                  <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    يمكنك إنشاء موسم جديد مباشرة أو الترحيل إليه لاحقاً عند تقفيل الموسم الحالي
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] flex items-center justify-center text-slate-600 dark:text-[#c4c7c5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateSeason} className="p-6 space-y-4">
              {createError && (
                <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{createError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  اسم الموسم <span className="text-rose-600 dark:text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(toLatinDigits(e.target.value))}
                  placeholder="مثال: صيف 2026 أو شتاء 2026"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    تاريخ البداية <span className="text-rose-600 dark:text-rose-400">*</span>
                  </label>
                  <input
                    type="date"
                    dir="ltr"
                    required
                    value={newStartDate}
                    onChange={(e) => setNewStartDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                    تاريخ النهاية المتوقع <span className="text-slate-400 font-semibold">(اختياري)</span>
                  </label>
                  <input
                    type="date"
                    dir="ltr"
                    value={newEndDate}
                    onChange={(e) => setNewEndDate(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                  ملاحظات <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <textarea
                  rows={2}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="وصف أو ملاحظات عن هذا الموسم..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] outline-none resize-none focus:border-indigo-500"
                />
              </div>

              <label className="flex items-center gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] cursor-pointer">
                <input
                  type="checkbox"
                  checked={newSetCurrent}
                  onChange={(e) => setNewSetCurrent(e.target.checked)}
                  className="w-4 h-4 rounded text-indigo-600 accent-indigo-600"
                />
                <span className="text-xs font-bold text-slate-800 dark:text-[#e3e3e3]">
                  تعيين هذا الموسم كموسم حالي نشط فوراً (لربط الفواتير والدفعات الجديدة به)
                </span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm cursor-pointer disabled:opacity-60"
                >
                  <Check className="w-4 h-4" />
                  <span>{creating ? 'جاري الإنشاء...' : 'فتح الموسم'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* CLOSE SEASON & CARRY-FORWARD WIZARD MODAL                         */}
      {/* ================================================================= */}
      {closeTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/65 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
          onClick={() => !closing && setCloseTarget(null)}
        >
          <div
            className="w-full max-w-6xl max-h-[94vh] bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Wizard Header */}
            <div className="px-5 sm:px-6 py-4 bg-amber-50/70 dark:bg-amber-950/35 border-b border-amber-200 dark:border-amber-800/60 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-11 h-11 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
                  <ArrowLeftRight className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                    معالج تقفيل الموسم وترحيل الأرصدة — {closeTarget.name}
                  </h2>
                  <p className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                    راجع رصيد كل عميل واختر بين ترحيله كرصيد أول مدة للموسم الجديد أو تصفيته نهائياً على 0
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={closing}
                onClick={() => setCloseTarget(null)}
                className="w-9 h-9 rounded-xl bg-white/80 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Wizard Body */}
            <form onSubmit={handleConfirmCloseSeason} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
              {previewLoading ? (
                <div className="p-12 text-center text-slate-500 dark:text-[#9aa0a6] text-xs font-bold">
                  جاري حساب معاينة أرصدة جميع العملاء في الموسم...
                </div>
              ) : previewError ? (
                <div className="p-6 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black text-center">
                  {previewError}
                </div>
              ) : preview ? (
                <>
                  {closeError && (
                    <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-xs font-black flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{closeError}</span>
                    </div>
                  )}

                  {/* Section 1: Next Season Setup */}
                  <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] p-4 sm:p-5 space-y-4">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                        1. إعداد الموسم الجديد المستقبِل للأرصدة المرحّلة
                      </h3>
                      {preview.open_target_seasons.length > 0 && (
                        <div className="inline-flex items-center gap-1 bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-1 rounded-xl">
                          <button
                            type="button"
                            onClick={() => setTargetMode('new')}
                            className={`px-3 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
                              targetMode === 'new'
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-600 dark:text-[#c4c7c5]'
                            }`}
                          >
                            إنشاء موسم جديد
                          </button>
                          <button
                            type="button"
                            onClick={() => setTargetMode('existing')}
                            className={`px-3 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
                              targetMode === 'existing'
                                ? 'bg-indigo-600 text-white'
                                : 'text-slate-600 dark:text-[#c4c7c5]'
                            }`}
                          >
                            موسم مفتوح جاهز ({formatInt(preview.open_target_seasons.length)})
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      {targetMode === 'new' ? (
                        <>
                          <div className="sm:col-span-2">
                            <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                              اسم الموسم الجديد <span className="text-rose-600 dark:text-rose-400">*</span>
                            </label>
                            <input
                              type="text"
                              required
                              value={nextSeasonName}
                              onChange={(e) => setNextSeasonName(toLatinDigits(e.target.value))}
                              placeholder="مثال: شتاء 2026 / صيف 2027"
                              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                              تاريخ بداية الموسم الجديد
                            </label>
                            <input
                              type="date"
                              dir="ltr"
                              value={nextSeasonStartDate}
                              onChange={(e) => setNextSeasonStartDate(e.target.value)}
                              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500"
                            />
                          </div>
                        </>
                      ) : (
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                            اختر الموسم المفتوح للترحيل إليه <span className="text-rose-600 dark:text-rose-400">*</span>
                          </label>
                          <select
                            value={nextSeasonId}
                            onChange={(e) => setNextSeasonId(e.target.value)}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
                          >
                            {preview.open_target_seasons.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} ({toLatinDigits(s.start_date)})
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div>
                        <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                          تاريخ إقفال الموسم الحالي
                        </label>
                        <input
                          type="date"
                          dir="ltr"
                          value={closeEndDate}
                          onChange={(e) => setCloseEndDate(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500"
                        />
                      </div>

                      {wizardLiveTotals.settledCount > 0 && (
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                            طريقة التصفية للعملاء المُصفّين على 0
                          </label>
                          <select
                            value={settlementMethod}
                            onChange={(e) =>
                              setSettlementMethod(e.target.value as CustomerPaymentMethod)
                            }
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
                          >
                            {SETTLEMENT_METHODS.map((m) => (
                              <option key={m.value} value={m.value}>
                                {m.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {targetMode === 'new' && (
                        <div className={wizardLiveTotals.settledCount > 0 ? 'sm:col-span-2' : 'sm:col-span-4'}>
                          <label className="block text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                            ملاحظات الموسم الجديد <span className="text-slate-400 font-semibold">(اختياري)</span>
                          </label>
                          <input
                            type="text"
                            value={nextSeasonNotes}
                            onChange={(e) => setNextSeasonNotes(e.target.value)}
                            placeholder="ملاحظة اختيارية..."
                            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Section 2: Customers Closing Preview Table */}
                  <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden bg-white dark:bg-[#1e1f20]">
                    <div className="px-4 py-3 bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] flex flex-col md:flex-row md:items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                          2. معاينة أرصدة العملاء وتحديد الترحيل أو التصفية ({formatInt(preview.customers.length)} عميل)
                        </h3>
                        <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                          الافتراضي هو ترحيل الرصيد (سواء مدين أو دائن) كرصيد أول مدة في الموسم الجديد
                        </p>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            type="text"
                            value={wizardSearch}
                            onChange={(e) => setWizardSearch(e.target.value)}
                            placeholder="بحث عن عميل..."
                            className="pr-8 pl-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none w-44"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setAllCustomersMode(false)}
                          className="px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black cursor-pointer"
                        >
                          ترحيل الجميع
                        </button>
                        <button
                          type="button"
                          onClick={() => setAllCustomersMode(true)}
                          className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black cursor-pointer"
                        >
                          تصفية الجميع على 0
                        </button>
                      </div>
                    </div>

                    {filteredPreviewCustomers.length === 0 ? (
                      <div className="p-8 text-center text-xs font-bold text-slate-400">
                        لا يوجد عملاء بحركات أو أرصدة في هذا الموسم.
                      </div>
                    ) : (
                      <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                        <table className="w-full text-xs text-right min-w-[920px]">
                          <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-black border-b border-slate-200 dark:border-[#3c4043] sticky top-0 z-10">
                            <tr>
                              <th className="px-3 py-3">العميل</th>
                              <th className="px-3 py-3 text-center">أول المدة</th>
                              <th className="px-3 py-3 text-center">الفواتير (+)</th>
                              <th className="px-3 py-3 text-center">المرتجعات (−)</th>
                              <th className="px-3 py-3 text-center">الدفعات (−)</th>
                              <th className="px-3 py-3 text-center">الخصومات والتسويات (−)</th>
                              <th className="px-3 py-3 text-center">الرصيد الختامي</th>
                              <th className="px-3 py-3 text-center">الإجراء عند التقفيل</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                            {filteredPreviewCustomers.map((c) => {
                              const bal = Number(c.closing_balance || 0);
                              const isZero = Math.abs(bal) < 0.005;
                              const isSettledChoice = Boolean(settledIds[c.customer_id]);
                              return (
                                <tr
                                  key={c.customer_id}
                                  className="hover:bg-slate-50/70 dark:hover:bg-[#28292c]/60 transition"
                                >
                                  <td className="px-3 py-3">
                                    <div className="font-black text-slate-900 dark:text-[#e3e3e3]">
                                      {c.customer_name}
                                    </div>
                                    {c.customer_phone && (
                                      <div className="text-[10px] font-mono text-slate-400" dir="ltr">
                                        {toLatinDigits(c.customer_phone)}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-3 py-3 text-center font-mono font-bold text-slate-600 dark:text-[#c4c7c5]" dir="ltr">
                                    {formatMoney(c.opening_balance)}
                                  </td>
                                  <td className="px-3 py-3 text-center font-mono font-bold text-indigo-700 dark:text-indigo-300" dir="ltr">
                                    {formatMoney(c.total_invoices)}
                                  </td>
                                  <td className="px-3 py-3 text-center font-mono font-bold text-amber-700 dark:text-amber-300" dir="ltr">
                                    {formatMoney(c.total_returns)}
                                  </td>
                                  <td className="px-3 py-3 text-center font-mono font-bold text-emerald-700 dark:text-emerald-300" dir="ltr">
                                    {formatMoney(c.total_payments)}
                                  </td>
                                  <td className="px-3 py-3 text-center font-mono font-bold text-fuchsia-700 dark:text-fuchsia-300" dir="ltr">
                                    {formatMoney(c.total_adjustments ?? 0)}
                                  </td>
                                  <td className="px-3 py-3 text-center">
                                    <div className="inline-flex flex-col items-center gap-0.5">
                                      <span
                                        dir="ltr"
                                        className={`font-mono font-black text-xs ${
                                          bal > 0
                                            ? 'text-rose-700 dark:text-rose-300'
                                            : bal < 0
                                            ? 'text-blue-700 dark:text-blue-300'
                                            : 'text-emerald-700 dark:text-emerald-300'
                                        }`}
                                      >
                                        {formatMoney(bal)}
                                      </span>
                                      <span
                                        className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                                          bal > 0
                                            ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                            : bal < 0
                                            ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                                            : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                        }`}
                                      >
                                        {c.balance_status_label}
                                      </span>
                                    </div>
                                  </td>
                                  <td className="px-3 py-3 text-center">
                                    {isZero ? (
                                      <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] text-[10px] font-bold">
                                        متصفر (0.00)
                                      </span>
                                    ) : (
                                      <div className="inline-flex items-center gap-1 bg-slate-100 dark:bg-[#28292c] p-1 rounded-xl border border-slate-200 dark:border-[#3c4043]">
                                        <button
                                          type="button"
                                          onClick={() => toggleCustomerMode(c.customer_id, false)}
                                          className={`px-2.5 py-1 rounded-lg text-[10px] font-black transition cursor-pointer ${
                                            !isSettledChoice
                                              ? 'bg-indigo-600 text-white shadow-sm'
                                              : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                                          }`}
                                        >
                                          ترحيل كرصيد أول مدة
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => toggleCustomerMode(c.customer_id, true)}
                                          className={`px-2.5 py-1 rounded-lg text-[10px] font-black transition cursor-pointer ${
                                            isSettledChoice
                                              ? 'bg-amber-600 text-white shadow-sm'
                                              : 'text-slate-600 dark:text-[#c4c7c5] hover:text-slate-900 dark:hover:text-[#e3e3e3]'
                                          }`}
                                        >
                                          تصفية نهائية (إغلاق على 0)
                                        </button>
                                      </div>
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

                  {/* Section 3: Final Pre-Confirmation Summary */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/50 dark:bg-indigo-950/35 p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-black text-indigo-800 dark:text-indigo-200">
                          الأرصدة المرحّلة للموسم الجديد
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full bg-indigo-600 text-white font-mono text-[11px] font-black" dir="ltr">
                          {formatInt(wizardLiveTotals.carriedCount)} عميل
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center pt-1">
                        <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20] p-2 border border-indigo-100 dark:border-indigo-900/50">
                          <div className="text-[10px] font-bold text-rose-600 dark:text-rose-400">مدين مرحّل</div>
                          <div className="font-mono font-black text-xs text-rose-700 dark:text-rose-300 mt-0.5" dir="ltr">
                            {formatMoney(wizardLiveTotals.carriedDebit)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20] p-2 border border-indigo-100 dark:border-indigo-900/50">
                          <div className="text-[10px] font-bold text-blue-600 dark:text-blue-400">دائن مرحّل</div>
                          <div className="font-mono font-black text-xs text-blue-700 dark:text-blue-300 mt-0.5" dir="ltr">
                            {formatMoney(wizardLiveTotals.carriedCredit)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20] p-2 border border-indigo-100 dark:border-indigo-900/50">
                          <div className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">الصافي المرحّل</div>
                          <div className="font-mono font-black text-xs text-indigo-800 dark:text-indigo-200 mt-0.5" dir="ltr">
                            {formatMoney(wizardLiveTotals.carriedNet)}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/50 dark:bg-amber-950/35 p-4 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-black text-amber-900 dark:text-amber-200">
                          الأرصدة المُصفّاة نهائياً (إغلاق على 0)
                        </span>
                        <span className="px-2.5 py-0.5 rounded-full bg-amber-600 text-white font-mono text-[11px] font-black" dir="ltr">
                          {formatInt(wizardLiveTotals.settledCount)} عميل
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center pt-1">
                        <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20] p-2 border border-amber-100 dark:border-amber-900/50">
                          <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">تحصيل مدين</div>
                          <div className="font-mono font-black text-xs text-emerald-700 dark:text-emerald-300 mt-0.5" dir="ltr">
                            {formatMoney(wizardLiveTotals.settledDebit)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20] p-2 border border-amber-100 dark:border-amber-900/50">
                          <div className="text-[10px] font-bold text-blue-600 dark:text-blue-400">رد دائن للعميل</div>
                          <div className="font-mono font-black text-xs text-blue-700 dark:text-blue-300 mt-0.5" dir="ltr">
                            {formatMoney(wizardLiveTotals.settledCredit)}
                          </div>
                        </div>
                        <div className="rounded-xl bg-white/80 dark:bg-[#1e1f20] p-2 border border-amber-100 dark:border-amber-900/50">
                          <div className="text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">متصفر مسبقاً</div>
                          <div className="font-mono font-black text-xs text-slate-700 dark:text-[#e3e3e3] mt-0.5" dir="ltr">
                            {formatInt(wizardLiveTotals.alreadyZeroCount)} عميل
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Warning & Confirm Footer */}
                  <div className="rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/50 dark:bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5 text-rose-900 dark:text-rose-200">
                      <Lock className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                      <p className="text-xs font-bold leading-relaxed">
                        تنبيه: بعد تأكيد التقفيل سيصبح موسم <strong>«{closeTarget.name}»</strong> مُقفلاً ومؤرشفاً للقراءة فقط ولا يمكن إضافة أو إلغاء أي فواتير أو مرتجعات أو دفعات بداخله، وسيُفعَّل الموسم الجديد تلقائياً.
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={closing}
                        onClick={() => setCloseTarget(null)}
                        className="px-4 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
                      >
                        تراجع
                      </button>
                      <button
                        type="submit"
                        disabled={closing}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
                      >
                        <Lock className="w-4 h-4" />
                        <span>
                          {closing ? 'جاري التقفيل والترحيل...' : 'تأكيد تقفيل الموسم وترحيل الأرصدة'}
                        </span>
                      </button>
                    </div>
                  </div>
                </>
              ) : null}
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
