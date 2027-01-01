import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  Ban,
  Bell,
  Building2,
  CalendarClock,
  CheckCircle2,
  CreditCard,
  Download,
  FileCheck2,
  HandCoins,
  Image as ImageIcon,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  Upload,
  UserPlus,
  Wallet,
  X,
  ZoomIn
} from 'lucide-react';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { AccountingSeasonSelector } from '../AccountingSeasonSelector';
import { toLatinDigits } from '../../utils/latinDigits';
import { getOriginalImageUrl, hasRealImageUrl, resolveThumbUrl } from '../../utils/mediaUrl';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import type {
  AccountingCheque,
  AccountingSeason,
  BadChequeDrawerItem,
  ChequeDrawerCheckResult,
  ChequeManualCollectionStatus,
  ChequeStatus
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

const todayIsoDate = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

type InternalTab = 'portfolio' | 'alerts' | 'bounced' | 'bad_drawers';

interface CustomerOption {
  id: string;
  db_id?: number;
  name: string;
  phone: string;
}

export interface ChequesViewProps {
  selectedSeasonId?: string;
  onSelectSeasonId?: (seasonId: string) => void;
  onOpenSeasonsPage?: () => void;
}

const STATUS_BADGE_MAP: Record<
  ChequeStatus,
  { label: string; cls: string }
> = {
  in_portfolio: {
    label: 'في الحافظة',
    cls: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
  },
  deposited: {
    label: 'في البنك للتحصيل',
    cls: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
  },
  collected: {
    label: 'تم التحصيل',
    cls: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
  },
  endorsed: {
    label: 'مُظهَّر / خرج',
    cls: 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/60'
  },
  bounced: {
    label: 'مرتد',
    cls: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
  },
  cancelled: {
    label: 'ملغى',
    cls: 'bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043] line-through'
  }
};

const MANUAL_STATUS_BADGE_MAP: Record<
  ChequeManualCollectionStatus,
  { label: string; cls: string }
> = {
  pending: {
    label: 'قيد المتابعة اليدوية',
    cls: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
  },
  collected_manually: {
    label: 'تم التحصيل اليدوي',
    cls: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
  },
  written_off: {
    label: 'تسوية / إغلاق',
    cls: 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
  }
};

export const ChequesView: React.FC<ChequesViewProps> = ({
  selectedSeasonId,
  onSelectSeasonId,
  onOpenSeasonsPage
}) => {
  const { addFlashMessage, refreshChequeAlerts, canManageAccountingAdmin } = useApp();
  const canAdminCheques = canManageAccountingAdmin();

  const [activeSeason, setActiveSeason] = useState<AccountingSeason | null>(null);
  const [internalTab, setInternalTab] = useState<InternalTab>('portfolio');

  const [cheques, setCheques] = useState<AccountingCheque[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [badDrawers, setBadDrawers] = useState<BadChequeDrawerItem[]>([]);
  const [alertDaysBefore, setAlertDaysBefore] = useState<number>(5);
  const [alertDaysDraft, setAlertDaysDraft] = useState<string>('5');
  const [savingAlertDays, setSavingAlertDays] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadingBadDrawers, setLoadingBadDrawers] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string>('');

  // Portfolio filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ChequeStatus | ''>('');

  // Lightbox image preview
  const [lightboxImage, setLightboxImage] = useState<{
    url: string;
    title: string;
  } | null>(null);

  // Receive New Cheque Modal
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [rxCustomerId, setRxCustomerId] = useState('');
  const [rxDrawerName, setRxDrawerName] = useState('');
  const [rxChequeNumber, setRxChequeNumber] = useState('');
  const [rxBankName, setRxBankName] = useState('');
  const [rxAmount, setRxAmount] = useState('');
  const [rxReceivedDate, setRxReceivedDate] = useState(todayIsoDate());
  const [rxDueDate, setRxDueDate] = useState('');
  const [rxNotes, setRxNotes] = useState('');
  const [rxImageUrl, setRxImageUrl] = useState('');
  const [rxImageUploading, setRxImageUploading] = useState(false);
  const [rxError, setRxError] = useState('');
  const [rxSubmitting, setRxSubmitting] = useState(false);
  const [drawerCheckLoading, setDrawerCheckLoading] = useState(false);
  const [drawerCheckResult, setDrawerCheckResult] = useState<ChequeDrawerCheckResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Endorse Modal
  const [endorseTarget, setEndorseTarget] = useState<AccountingCheque | null>(null);
  const [endorseToName, setEndorseToName] = useState('');
  const [endorseDate, setEndorseDate] = useState(todayIsoDate());
  const [endorseNotes, setEndorseNotes] = useState('');
  const [endorseError, setEndorseError] = useState('');
  const [endorseSubmitting, setEndorseSubmitting] = useState(false);

  // Mark Bounced Modal
  const [bounceTarget, setBounceTarget] = useState<AccountingCheque | null>(null);
  const [bounceDate, setBounceDate] = useState(todayIsoDate());
  const [bounceReason, setBounceReason] = useState('');
  const [bounceError, setBounceError] = useState('');
  const [bounceSubmitting, setBounceSubmitting] = useState(false);

  // Manual Collection Modal
  const [manualTarget, setManualTarget] = useState<AccountingCheque | null>(null);
  const [manualStatus, setManualStatus] = useState<ChequeManualCollectionStatus>('collected_manually');
  const [manualAmount, setManualAmount] = useState('');
  const [manualDate, setManualDate] = useState(todayIsoDate());
  const [manualNotes, setManualNotes] = useState('');
  const [manualError, setManualError] = useState('');
  const [manualSubmitting, setManualSubmitting] = useState(false);

  // Add Manual Bad Drawer Modal
  const [addBadOpen, setAddBadOpen] = useState(false);
  const [badName, setBadName] = useState('');
  const [badRiskNote, setBadRiskNote] = useState('');
  const [badError, setBadError] = useState('');
  const [badSubmitting, setBadSubmitting] = useState(false);

  const isClosedSeason = activeSeason?.status === 'closed';

  useModalBackHandler(Boolean(lightboxImage), () => setLightboxImage(null));
  useModalBackHandler(receiveOpen, () => setReceiveOpen(false));
  useModalBackHandler(Boolean(endorseTarget), () => setEndorseTarget(null));
  useModalBackHandler(Boolean(bounceTarget), () => setBounceTarget(null));
  useModalBackHandler(Boolean(manualTarget), () => setManualTarget(null));
  useModalBackHandler(addBadOpen, () => setAddBadOpen(false));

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

  const fetchChequesAndSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const seasonParam = activeSeason?.id || selectedSeasonId || undefined;
      const [list, settingsRes] = await Promise.all([
        api.getAccountingCheques({ season_id: seasonParam }),
        api.getChequeAlertSettings(seasonParam)
      ]);
      setCheques(Array.isArray(list) ? list : []);
      if (settingsRes && typeof settingsRes.cheque_alert_days_before === 'number') {
        setAlertDaysBefore(settingsRes.cheque_alert_days_before);
        setAlertDaysDraft(String(settingsRes.cheque_alert_days_before));
      }
    } catch (err: any) {
      setError(err?.message || 'تعذّر تحميل بيانات محفظة الشيكات.');
    } finally {
      setLoading(false);
    }
  }, [activeSeason?.id, selectedSeasonId]);

  const fetchBadDrawers = useCallback(async () => {
    setLoadingBadDrawers(true);
    try {
      const rows = await api.getBadChequeDrawers();
      setBadDrawers(Array.isArray(rows) ? rows : []);
    } catch {
      // ignore transient error
    } finally {
      setLoadingBadDrawers(false);
    }
  }, []);

  const fetchCustomers = useCallback(async () => {
    try {
      const list = await api.getAccountingChequeCustomers();
      setCustomers(Array.isArray(list) ? list : []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    fetchChequesAndSettings();
  }, [fetchChequesAndSettings]);

  useEffect(() => {
    fetchCustomers();
    fetchBadDrawers();
  }, [fetchCustomers, fetchBadDrawers]);

  // Instant debounced check-drawer when typing drawer name in Receive Cheque modal
  useEffect(() => {
    if (!receiveOpen) {
      setDrawerCheckResult(null);
      setDrawerCheckLoading(false);
      return;
    }
    const trimmed = rxDrawerName.trim();
    if (trimmed.length < 2) {
      setDrawerCheckResult(null);
      setDrawerCheckLoading(false);
      return;
    }
    let cancelled = false;
    setDrawerCheckLoading(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.checkChequeDrawer(trimmed);
        if (!cancelled) {
          setDrawerCheckResult(res);
        }
      } catch {
        if (!cancelled) setDrawerCheckResult(null);
      } finally {
        if (!cancelled) setDrawerCheckLoading(false);
      }
    }, 320);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [rxDrawerName, receiveOpen]);

  // Computed summary stats
  const summary = useMemo(() => {
    let inPortfolioCount = 0;
    let inPortfolioTotal = 0;
    let dueSoonCount = 0;
    let dueSoonTotal = 0;
    let overdueCount = 0;
    let endorsedCount = 0;
    let endorsedTotal = 0;
    let collectedCount = 0;
    let collectedTotal = 0;
    let bouncedPendingCount = 0;
    let bouncedPendingRemaining = 0;
    let bouncedAllCount = 0;

    cheques.forEach((c) => {
      const amt = Number(c.amount || 0);
      if (c.status === 'in_portfolio' || c.status === 'deposited') {
        inPortfolioCount += 1;
        inPortfolioTotal += amt;
        if (c.is_due_soon) {
          dueSoonCount += 1;
          dueSoonTotal += amt;
        }
        if (c.is_overdue) {
          overdueCount += 1;
        }
      } else if (c.status === 'endorsed') {
        endorsedCount += 1;
        endorsedTotal += amt;
      } else if (c.status === 'collected') {
        collectedCount += 1;
        collectedTotal += amt;
      } else if (c.status === 'bounced') {
        bouncedAllCount += 1;
        if (c.manual_collection_status === 'pending') {
          bouncedPendingCount += 1;
          bouncedPendingRemaining += Number(c.manual_remaining_amount ?? amt);
        }
      }
    });

    return {
      inPortfolioCount,
      inPortfolioTotal,
      dueSoonCount,
      dueSoonTotal,
      overdueCount,
      endorsedCount,
      endorsedTotal,
      collectedCount,
      collectedTotal,
      bouncedPendingCount,
      bouncedPendingRemaining,
      bouncedAllCount
    };
  }, [cheques]);

  const filteredPortfolioCheques = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const latinQ = toLatinDigits(q);
    return cheques.filter((c) => {
      if (statusFilter && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        (c.cheque_number || '').toLowerCase().includes(latinQ) ||
        (c.drawer_name || '').toLowerCase().includes(q) ||
        (c.received_from_customer_name || '').toLowerCase().includes(q) ||
        (c.bank_name || '').toLowerCase().includes(q) ||
        (c.endorsed_to_name || '').toLowerCase().includes(q) ||
        (c.notes || '').toLowerCase().includes(q)
      );
    });
  }, [cheques, searchQuery, statusFilter]);

  const dueSoonList = useMemo(() => {
    return cheques
      .filter((c) => (c.status === 'in_portfolio' || c.status === 'deposited') && c.is_due_soon)
      .sort((a, b) => (a.due_date || '').localeCompare(b.due_date || ''));
  }, [cheques]);

  const bouncedList = useMemo(() => {
    return cheques
      .filter((c) => c.status === 'bounced')
      .sort((a, b) => {
        if (a.manual_collection_status === 'pending' && b.manual_collection_status !== 'pending') {
          return -1;
        }
        if (a.manual_collection_status !== 'pending' && b.manual_collection_status === 'pending') {
          return 1;
        }
        return (b.bounced_date || b.due_date || '').localeCompare(a.bounced_date || a.due_date || '');
      });
  }, [cheques]);

  // Actions
  const openReceiveModal = () => {
    if (isClosedSeason) return;
    setRxCustomerId('');
    setRxDrawerName('');
    setRxChequeNumber('');
    setRxBankName('');
    setRxAmount('');
    setRxReceivedDate(todayIsoDate());
    setRxDueDate('');
    setRxNotes('');
    setRxImageUrl('');
    setRxError('');
    setDrawerCheckResult(null);
    setReceiveOpen(true);
  };

  const handleImageFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRxImageUploading(true);
    setRxError('');
    try {
      const uploaded = await api.uploadImage(file, 'cheques');
      setRxImageUrl(uploaded.url || '');
    } catch (err: any) {
      setRxError(err?.message || 'تعذّر رفع صورة الشيك. يرجى التأكد من صيغة وحجم الصورة.');
    } finally {
      setRxImageUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCreateCheque = async (e: React.FormEvent) => {
    e.preventDefault();
    setRxError('');
    if (!rxCustomerId) {
      setRxError('يرجى اختيار العميل الوارد منه الشيك.');
      return;
    }
    if (!rxDrawerName.trim()) {
      setRxError('اسم صاحب الشيك (الساحب) مطلوب.');
      return;
    }
    if (!rxChequeNumber.trim()) {
      setRxError('رقم الشيك مطلوب.');
      return;
    }
    const parsedAmount = Number(toLatinDigits(rxAmount).replace(/,/g, '').trim());
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setRxError('يرجى إدخال مبلغ صحيح أكبر من صفر.');
      return;
    }
    if (!rxDueDate) {
      setRxError('تاريخ استحقاق الشيك مطلوب.');
      return;
    }

    setRxSubmitting(true);
    try {
      const created = await api.createAccountingCheque({
        received_from_customer_id: rxCustomerId,
        drawer_name: rxDrawerName.trim(),
        cheque_number: toLatinDigits(rxChequeNumber).trim(),
        bank_name: rxBankName.trim(),
        amount: parsedAmount,
        received_date: rxReceivedDate || todayIsoDate(),
        due_date: rxDueDate,
        image_url: rxImageUrl || undefined,
        notes: rxNotes.trim(),
        season_id: activeSeason?.id
      });
      setReceiveOpen(false);
      addFlashMessage(
        `تم استلام الشيك #${toLatinDigits(created.cheque_number)} وخصم ${formatMoney(created.amount)} ج.م فوراً من حساب العميل (دفعة #${toLatinDigits(created.linked_payment_number || '')}).`,
        'success'
      );
      await Promise.all([fetchChequesAndSettings(), refreshChequeAlerts()]);
    } catch (err: any) {
      setRxError(err?.message || 'حدث خطأ أثناء تسجيل الشيك.');
    } finally {
      setRxSubmitting(false);
    }
  };

  const handleQuickStatusChange = async (
    cheque: AccountingCheque,
    nextStatus: 'in_portfolio' | 'deposited' | 'collected'
  ) => {
    if (cheque.status === 'cancelled') return;
    setBusyId(cheque.id);
    try {
      const updated = await api.updateAccountingChequeStatus(cheque.id, nextStatus);
      addFlashMessage(
        `تم تحديث حالة الشيك #${toLatinDigits(updated.cheque_number)} إلى «${updated.status_label}».`,
        'success'
      );
      await Promise.all([fetchChequesAndSettings(), refreshChequeAlerts()]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذّر تحديث حالة الشيك.', 'danger');
    } finally {
      setBusyId('');
    }
  };

  const openEndorseModal = (cheque: AccountingCheque) => {
    if (cheque.status === 'cancelled') return;
    setEndorseTarget(cheque);
    setEndorseToName(cheque.endorsed_to_name || '');
    setEndorseDate(cheque.endorsed_date || todayIsoDate());
    setEndorseNotes(cheque.endorsed_notes || '');
    setEndorseError('');
  };

  const handleSubmitEndorse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!endorseTarget) return;
    setEndorseError('');
    if (!endorseToName.trim()) {
      setEndorseError('يرجى كتابة اسم الطرف المُظهَّر إليه الشيك.');
      return;
    }
    setEndorseSubmitting(true);
    try {
      const updated = await api.endorseAccountingCheque(endorseTarget.id, {
        endorsed_to_name: endorseToName.trim(),
        endorsed_date: endorseDate || todayIsoDate(),
        endorsed_notes: endorseNotes.trim()
      });
      setEndorseTarget(null);
      addFlashMessage(
        `تم تسجيل تظهير الشيك #${toLatinDigits(updated.cheque_number)} إلى «${updated.endorsed_to_name}» وإزالة تنبيه استحقاقه تلقائياً.`,
        'success'
      );
      await Promise.all([fetchChequesAndSettings(), refreshChequeAlerts()]);
    } catch (err: any) {
      setEndorseError(err?.message || 'تعذّر تسجيل التظهير.');
    } finally {
      setEndorseSubmitting(false);
    }
  };

  const openBounceModal = (cheque: AccountingCheque) => {
    if (cheque.status === 'cancelled' || cheque.status === 'collected') return;
    setBounceTarget(cheque);
    setBounceDate(todayIsoDate());
    setBounceReason('');
    setBounceError('');
  };

  const handleSubmitBounce = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bounceTarget) return;
    setBounceError('');
    setBounceSubmitting(true);
    try {
      const updated = await api.markAccountingChequeBounced(bounceTarget.id, {
        bounced_date: bounceDate || todayIsoDate(),
        bounce_reason: bounceReason.trim()
      });
      setBounceTarget(null);
      addFlashMessage(
        `تم تسجيل الشيك #${toLatinDigits(updated.cheque_number)} كمرتد ونقله لمتابعة التحصيل اليدوي بدون تعديل رصيد العميل.`,
        'warning'
      );
      await Promise.all([fetchChequesAndSettings(), fetchBadDrawers(), refreshChequeAlerts()]);
    } catch (err: any) {
      setBounceError(err?.message || 'تعذّر تسجيل الشيك كمرتد.');
    } finally {
      setBounceSubmitting(false);
    }
  };

  const openManualModal = (cheque: AccountingCheque) => {
    if (cheque.status !== 'bounced') return;
    setManualTarget(cheque);
    setManualStatus(
      cheque.manual_collection_status === 'pending'
        ? 'collected_manually'
        : cheque.manual_collection_status
    );
    setManualAmount(
      cheque.manual_collected_amount > 0
        ? String(cheque.manual_collected_amount)
        : String(cheque.amount)
    );
    setManualDate(cheque.manual_collected_date || todayIsoDate());
    setManualNotes(cheque.manual_collection_notes || '');
    setManualError('');
  };

  const handleSubmitManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTarget) return;
    setManualError('');
    const parsedAmt =
      manualAmount.trim() === ''
        ? 0
        : Number(toLatinDigits(manualAmount).replace(/,/g, '').trim());
    if (!Number.isFinite(parsedAmt) || parsedAmt < 0) {
      setManualError('يرجى إدخال مبلغ محصّل صحيح (0 أو أكبر).');
      return;
    }
    if (parsedAmt > Number(manualTarget.amount || 0) + 0.0001) {
      setManualError(
        `المبلغ المحصّل يدوياً لا يمكن أن يتجاوز قيمة الشيك (${formatMoney(manualTarget.amount)} ج.م).`
      );
      return;
    }
    setManualSubmitting(true);
    try {
      const updated = await api.updateAccountingChequeManualCollection(manualTarget.id, {
        manual_collection_status: manualStatus,
        manual_collected_amount: parsedAmt,
        manual_collected_date: manualDate || null,
        manual_collection_notes: manualNotes.trim()
      });
      setManualTarget(null);
      addFlashMessage(
        `تم تحديث متابعة التحصيل اليدوي للشيك المرتد #${toLatinDigits(updated.cheque_number)}.`,
        'success'
      );
      await fetchChequesAndSettings();
    } catch (err: any) {
      setManualError(err?.message || 'تعذّر حفظ بيانات التحصيل اليدوي.');
    } finally {
      setManualSubmitting(false);
    }
  };

  const handleSaveAlertDays = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAdminCheques) return;
    const parsed = parseInt(toLatinDigits(alertDaysDraft).trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 60) {
      addFlashMessage('عدد أيام التنبيه يجب أن يكون بين 1 و 60 يوماً.', 'danger');
      return;
    }
    setSavingAlertDays(true);
    try {
      const res = await api.updateChequeAlertSettings(parsed);
      setAlertDaysBefore(res.cheque_alert_days_before);
      setAlertDaysDraft(String(res.cheque_alert_days_before));
      addFlashMessage(
        `تم حفظ إعداد التنبيه قبل الاستحقاق بـ ${toLatinDigits(res.cheque_alert_days_before)} يوم.`,
        'success'
      );
      const seasonParam = activeSeason?.id || selectedSeasonId || undefined;
      const [freshList] = await Promise.all([
        api.getAccountingCheques({ season_id: seasonParam }),
        refreshChequeAlerts()
      ]);
      setCheques(Array.isArray(freshList) ? freshList : []);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذّر حفظ عدد أيام التنبيه.', 'danger');
    } finally {
      setSavingAlertDays(false);
    }
  };

  const handleAddManualBadDrawer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBadError('');
    if (!badName.trim()) {
      setBadError('اسم صاحب الشيك مطلوب.');
      return;
    }
    setBadSubmitting(true);
    try {
      await api.addBadChequeDrawer({
        drawer_name: badName.trim(),
        risk_note: badRiskNote.trim()
      });
      setAddBadOpen(false);
      setBadName('');
      setBadRiskNote('');
      addFlashMessage('تمت إضافة الاسم إلى قائمة التحذير لأصحاب الشيكات السيئة.', 'success');
      await fetchBadDrawers();
    } catch (err: any) {
      setBadError(err?.message || 'تعذّر إضافة الاسم للقائمة التحذيرية.');
    } finally {
      setBadSubmitting(false);
    }
  };

  const handleDeleteManualBadDrawer = async (item: BadChequeDrawerItem) => {
    if (!canAdminCheques || !item.manual_id) return;
    setBusyId(item.manual_id);
    try {
      await api.deleteBadChequeDrawer(item.manual_id);
      addFlashMessage(`تمت إزالة «${item.drawer_name}» من القائمة التحذيرية اليدوية.`, 'success');
      await fetchBadDrawers();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذّر إزالة الاسم من القائمة التحذيرية.', 'danger');
    } finally {
      setBusyId('');
    }
  };

  const renderDueBadge = (c: AccountingCheque) => {
    if (c.status !== 'in_portfolio' && c.status !== 'deposited') return null;
    if (c.days_until_due === null || c.days_until_due === undefined) return null;
    if (c.days_until_due < 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
          متأخر {formatInt(Math.abs(c.days_until_due))} يوم
        </span>
      );
    }
    if (c.days_until_due === 0) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
          مستحق اليوم
        </span>
      );
    }
    if (c.is_due_soon) {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60">
          بعد {formatInt(c.days_until_due)} يوم
        </span>
      );
    }
    return null;
  };

  const renderChequeThumb = (c: AccountingCheque) => {
    if (!hasRealImageUrl(c.image_url)) {
      return (
        <div className="w-12 h-9 rounded-lg bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] flex items-center justify-center text-slate-400 dark:text-[#7f868d] shrink-0">
          <ImageIcon className="w-4 h-4" />
        </div>
      );
    }
    const thumb = resolveThumbUrl(c.image_url, c.image_thumb_url) || c.image_url;
    const orig = getOriginalImageUrl(c.image_url) || c.image_url;
    return (
      <button
        type="button"
        onClick={() =>
          setLightboxImage({
            url: orig,
            title: `شيك #${toLatinDigits(c.cheque_number)} — ${c.drawer_name}`
          })
        }
        title="عرض صورة الشيك بالحجم الكامل"
        className="group relative w-12 h-9 rounded-lg overflow-hidden border border-slate-200 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] shrink-0 cursor-pointer"
      >
        <img
          src={thumb}
          alt={`شيك ${c.cheque_number}`}
          className="w-full h-full object-cover"
          onError={(e) => {
            const target = e.currentTarget;
            if (target.src !== orig) target.src = orig;
          }}
        />
        <span className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white">
          <ZoomIn className="w-3.5 h-3.5" />
        </span>
      </button>
    );
  };

  const renderQuickActions = (c: AccountingCheque) => {
    const isBusy = busyId === c.id;

    if (c.status === 'cancelled') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-400 dark:text-[#8e918f]">
          <Ban className="w-3.5 h-3.5" />
          ملغى (تم إلغاء الدفعة)
        </span>
      );
    }

    if (c.status === 'bounced') {
      return (
        <button
          type="button"
          onClick={() => openManualModal(c)}
          disabled={isBusy}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
        >
          <HandCoins className="w-3.5 h-3.5" />
          <span>تحصيل يدوي</span>
        </button>
      );
    }

    if (c.status === 'collected') {
      return (
        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
          <CheckCircle2 className="w-3.5 h-3.5" />
          محصّل
        </span>
      );
    }

    return (
      <div className="flex items-center gap-1.5 flex-wrap">
        {c.status === 'in_portfolio' && (
          <button
            type="button"
            onClick={() => handleQuickStatusChange(c, 'deposited')}
            disabled={isBusy}
            title="إيداع الشيك في البنك للتحصيل"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
          >
            <Building2 className="w-3 h-3" />
            <span>إيداع بالبنك</span>
          </button>
        )}
        {(c.status === 'in_portfolio' || c.status === 'deposited') && (
          <>
            <button
              type="button"
              onClick={() => handleQuickStatusChange(c, 'collected')}
              disabled={isBusy}
              title="تأكيد تحصيل الشيك"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-3 h-3" />
              <span>تم التحصيل</span>
            </button>
            <button
              type="button"
              onClick={() => openEndorseModal(c)}
              disabled={isBusy}
              title="تظهير / إخراج الشيك لطرف تاني"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3 h-3" />
              <span>تظهير / خرج</span>
            </button>
          </>
        )}
        {c.status === 'endorsed' && (
          <button
            type="button"
            onClick={() => openEndorseModal(c)}
            disabled={isBusy}
            title="تعديل بيانات التظهير"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-violet-50 dark:bg-violet-950/40 hover:bg-violet-100 dark:hover:bg-violet-900/50 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
          >
            <ArrowUpRight className="w-3 h-3" />
            <span>تعديل التظهير</span>
          </button>
        )}
        <button
          type="button"
          onClick={() => openBounceModal(c)}
          disabled={isBusy}
          title="تسجيل الشيك كمرتد"
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
        >
          <Ban className="w-3 h-3" />
          <span>مرتد</span>
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-5 pb-10">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-600 text-white dark:bg-emerald-500/20 dark:text-emerald-300 dark:border dark:border-emerald-500/30 flex items-center justify-center shadow-sm">
            <CreditCard className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">
              محفظة الشيكات
            </h1>
            <p className="text-xs font-semibold text-slate-500 dark:text-[#9aa0a6]">
              استلام الشيكات مع الخصم الفوري من العميل، التظهير، تنبيهات الاستحقاق، الشيكات المرتدة وقائمة التحذير
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => {
              fetchChequesAndSettings();
              fetchBadDrawers();
              refreshChequeAlerts();
            }}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
          <button
            type="button"
            onClick={openReceiveModal}
            disabled={isClosedSeason}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Plus className="w-4 h-4" />
            <span>استلام شيك جديد</span>
          </button>
        </div>
      </div>

      {/* Season Selector */}
      <AccountingSeasonSelector
        selectedSeasonId={selectedSeasonId}
        onSelectSeason={handleSelectSeason}
        onOpenSeasonsPage={onOpenSeasonsPage}
      />

      {/* Top 5 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-black text-slate-500 dark:text-[#9aa0a6]">
              إجمالي في الحافظة
            </span>
            <Wallet className="w-4 h-4 text-sky-600 dark:text-sky-400" />
          </div>
          <div className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] font-mono" dir="ltr">
            {formatMoney(summary.inPortfolioTotal)}{' '}
            <span className="text-[11px] font-sans font-bold text-slate-500 dark:text-[#9aa0a6]">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-sky-700 dark:text-sky-300 mt-1">
            {formatInt(summary.inPortfolioCount)} شيك (في الحافظة / بالبنك)
          </div>
        </div>

        <button
          type="button"
          onClick={() => setInternalTab('alerts')}
          className="text-start bg-white dark:bg-[#1e1f20] rounded-2xl border border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-600 p-4 shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-black text-amber-700 dark:text-amber-300">
              قريب الاستحقاق ({formatInt(alertDaysBefore)} يوم)
            </span>
            <Bell className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          </div>
          <div className="text-lg font-black text-amber-800 dark:text-amber-200 font-mono" dir="ltr">
            {formatMoney(summary.dueSoonTotal)}{' '}
            <span className="text-[11px] font-sans font-bold">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-amber-700 dark:text-amber-300 mt-1">
            {formatInt(summary.dueSoonCount)} شيك
            {summary.overdueCount > 0 && (
              <span className="mr-1.5 text-rose-600 dark:text-rose-400">
                (منها {formatInt(summary.overdueCount)} متأخر)
              </span>
            )}
          </div>
        </button>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-black text-slate-500 dark:text-[#9aa0a6]">
              مُظهَّر (خرج لطرف تاني)
            </span>
            <Send className="w-4 h-4 text-violet-600 dark:text-violet-400" />
          </div>
          <div className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] font-mono" dir="ltr">
            {formatMoney(summary.endorsedTotal)}{' '}
            <span className="text-[11px] font-sans font-bold text-slate-500 dark:text-[#9aa0a6]">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-violet-700 dark:text-violet-300 mt-1">
            {formatInt(summary.endorsedCount)} شيك مُظهَّر
          </div>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-black text-slate-500 dark:text-[#9aa0a6]">
              تم التحصيل
            </span>
            <FileCheck2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div className="text-lg font-black text-emerald-700 dark:text-emerald-300 font-mono" dir="ltr">
            {formatMoney(summary.collectedTotal)}{' '}
            <span className="text-[11px] font-sans font-bold">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {formatInt(summary.collectedCount)} شيك محصّل
          </div>
        </div>

        <button
          type="button"
          onClick={() => setInternalTab('bounced')}
          className="text-start bg-white dark:bg-[#1e1f20] rounded-2xl border border-rose-200 dark:border-rose-800/60 hover:border-rose-400 dark:hover:border-rose-600 p-4 shadow-sm transition cursor-pointer"
        >
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11px] font-black text-rose-700 dark:text-rose-300">
              مرتد قيد المتابعة
            </span>
            <AlertOctagon className="w-4 h-4 text-rose-600 dark:text-rose-400" />
          </div>
          <div className="text-lg font-black text-rose-700 dark:text-rose-300 font-mono" dir="ltr">
            {formatMoney(summary.bouncedPendingRemaining)}{' '}
            <span className="text-[11px] font-sans font-bold">ج.م</span>
          </div>
          <div className="text-[11px] font-bold text-rose-600 dark:text-rose-400 mt-1">
            {formatInt(summary.bouncedPendingCount)} قيد المتابعة (إجمالي {formatInt(summary.bouncedAllCount)})
          </div>
        </button>
      </div>

      {/* 4 Internal Tabs */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-1.5 flex items-center gap-1.5 overflow-x-auto shadow-sm">
        <button
          type="button"
          onClick={() => setInternalTab('portfolio')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black whitespace-nowrap transition cursor-pointer ${
            internalTab === 'portfolio'
              ? 'bg-emerald-600 text-white shadow-xs dark:bg-emerald-500/20 dark:text-emerald-300 dark:border dark:border-emerald-500/40'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <Wallet className="w-4 h-4" />
          <span>حافظة الشيكات</span>
          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-black/10 dark:bg-white/10">
            {formatInt(cheques.length)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setInternalTab('alerts')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black whitespace-nowrap transition cursor-pointer ${
            internalTab === 'alerts'
              ? 'bg-amber-600 text-white shadow-xs dark:bg-amber-500/20 dark:text-amber-300 dark:border dark:border-amber-500/40'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <CalendarClock className="w-4 h-4" />
          <span>تنبيهات الاستحقاق</span>
          {summary.dueSoonCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-rose-600 text-white">
              {formatInt(summary.dueSoonCount)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setInternalTab('bounced')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black whitespace-nowrap transition cursor-pointer ${
            internalTab === 'bounced'
              ? 'bg-rose-600 text-white shadow-xs dark:bg-rose-500/20 dark:text-rose-300 dark:border dark:border-rose-500/40'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <HandCoins className="w-4 h-4" />
          <span>الشيكات المرتدة (متابعة التحصيل اليدوي)</span>
          {summary.bouncedAllCount > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-rose-500/20 text-rose-700 dark:text-rose-300">
              {formatInt(summary.bouncedAllCount)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setInternalTab('bad_drawers')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black whitespace-nowrap transition cursor-pointer ${
            internalTab === 'bad_drawers'
              ? 'bg-red-700 text-white shadow-xs dark:bg-red-500/20 dark:text-red-300 dark:border dark:border-red-500/40'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <ShieldAlert className="w-4 h-4" />
          <span>أصحاب الشيكات السيئة (قائمة التحذير)</span>
          {badDrawers.length > 0 && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-black/10 dark:bg-white/10">
              {formatInt(badDrawers.length)}
            </span>
          )}
        </button>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/35 px-4 py-3 text-xs font-bold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* TAB 1: PORTFOLIO */}
      {internalTab === 'portfolio' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث برقم الشيك، اسم الساحب، العميل، البنك، أو المُظهَّر إليه..."
                className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: '', label: 'الكل' },
                  { id: 'in_portfolio', label: 'في الحافظة' },
                  { id: 'deposited', label: 'في البنك' },
                  { id: 'collected', label: 'تم التحصيل' },
                  { id: 'endorsed', label: 'مُظهَّر / خرج' },
                  { id: 'bounced', label: 'مرتد' },
                  { id: 'cancelled', label: 'ملغى' }
                ] as Array<{ id: ChequeStatus | ''; label: string }>
              ).map((opt) => (
                <button
                  key={opt.id || 'all'}
                  type="button"
                  onClick={() => setStatusFilter(opt.id)}
                  className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer border ${
                    statusFilter === opt.id
                      ? 'bg-emerald-600 text-white border-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/40'
                      : 'bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
            {loading ? (
              <div className="py-14 flex flex-col items-center justify-center gap-2 text-slate-500 dark:text-[#9aa0a6]">
                <Loader2 className="w-6 h-6 animate-spin" />
                <span className="text-xs font-bold">جاري تحميل حافظة الشيكات...</span>
              </div>
            ) : filteredPortfolioCheques.length === 0 ? (
              <div className="py-14 text-center space-y-2">
                <CreditCard className="w-10 h-10 text-slate-300 dark:text-[#5f6368] mx-auto" />
                <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
                  لا توجد شيكات مطابقة للعرض حالياً
                </p>
                <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                  اضغط «استلام شيك جديد» لتسجيل شيك في الحافظة وخصمه فوراً من حساب العميل.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#c4c7c5]">
                      <th className="py-3 px-3">صورة / رقم الشيك</th>
                      <th className="py-3 px-3">الساحب والعميل</th>
                      <th className="py-3 px-3">البنك</th>
                      <th className="py-3 px-3">المبلغ</th>
                      <th className="py-3 px-3">الاستلام / الاستحقاق</th>
                      <th className="py-3 px-3">الحالة</th>
                      <th className="py-3 px-3">إجراءات سريعة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2e3033] text-xs">
                    {filteredPortfolioCheques.map((c) => {
                      const badge = STATUS_BADGE_MAP[c.status] || STATUS_BADGE_MAP.in_portfolio;
                      return (
                        <tr
                          key={c.id}
                          className="hover:bg-slate-50/70 dark:hover:bg-[#252629] transition"
                        >
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2.5">
                              {renderChequeThumb(c)}
                              <div className="min-w-0">
                                <div className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                                  #{toLatinDigits(c.cheque_number)}
                                </div>
                                {c.linked_payment_number && (
                                  <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400">
                                    دفعة عميل #{formatInt(c.linked_payment_number)}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-black text-slate-900 dark:text-[#e3e3e3]">
                              {c.drawer_name}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                              وارد من: {c.received_from_customer_name}
                            </div>
                          </td>
                          <td className="py-3 px-3 font-bold text-slate-700 dark:text-[#c4c7c5]">
                            {c.bank_name || '—'}
                          </td>
                          <td className="py-3 px-3 font-mono font-black text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap" dir="ltr">
                            {formatMoney(c.amount)}{' '}
                            <span className="text-[10px] font-sans font-bold text-slate-500">ج.م</span>
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <div className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                              {toLatinDigits(c.due_date)}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500 dark:text-[#9aa0a6]" dir="ltr">
                              استلام: {toLatinDigits(c.received_date)}
                            </div>
                            <div className="mt-1">{renderDueBadge(c)}</div>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`inline-flex items-center px-2.5 py-1 rounded-full border text-[11px] font-black whitespace-nowrap ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            {c.status === 'endorsed' && c.endorsed_to_name && (
                              <div className="text-[10px] font-bold text-violet-700 dark:text-violet-300 mt-1">
                                خرج إلى: {c.endorsed_to_name}
                                {c.endorsed_date ? ` (${toLatinDigits(c.endorsed_date)})` : ''}
                              </div>
                            )}
                            {c.status === 'bounced' && c.bounce_reason && (
                              <div className="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-1 max-w-[180px] truncate" title={c.bounce_reason}>
                                السبب: {c.bounce_reason}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3">{renderQuickActions(c)}</td>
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

      {/* TAB 2: DUE ALERTS */}
      {internalTab === 'alerts' && (
        <div className="space-y-4">
          <form
            onSubmit={handleSaveAlertDays}
            className="bg-amber-50/80 dark:bg-amber-950/30 rounded-2xl border border-amber-200 dark:border-amber-800/60 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-black text-amber-950 dark:text-amber-100">
                  إعداد تنبيهات استحقاق الشيكات
                </h2>
                <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                  تظهر هنا الشيكات الموجودة في الحافظة أو بالبنك فقط (تختفي تلقائياً فور التظهير أو التحصيل).
                </p>
              </div>
            </div>

            {canAdminCheques ? (
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs font-black text-amber-900 dark:text-amber-200 whitespace-nowrap">
                  التنبيه قبل الموعد بـ:
                </label>
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={alertDaysDraft}
                  onChange={(e) => setAlertDaysDraft(toLatinDigits(e.target.value))}
                  dir="ltr"
                  className="w-20 px-3 py-1.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-[#1e1f20] text-center font-mono text-sm font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:ring-2 focus:ring-amber-400"
                />
                <span className="text-xs font-bold text-amber-900 dark:text-amber-200">يوم</span>
                <button
                  type="submit"
                  disabled={savingAlertDays}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                >
                  {savingAlertDays && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>حفظ</span>
                </button>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/70 dark:bg-[#1e1f20]/70 border border-amber-200 dark:border-amber-800/60 text-xs font-black text-amber-900 dark:text-amber-200 shrink-0">
                <span>نافذة التنبيه الحالية:</span>
                <span className="font-mono" dir="ltr">
                  {formatInt(alertDaysBefore)}
                </span>
                <span>يوم</span>
              </div>
            )}
          </form>

          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
            {dueSoonList.length === 0 ? (
              <div className="py-14 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <p className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                  لا توجد شيكات قريبة من الاستحقاق أو متأخرة حالياً
                </p>
                <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                  نافذة التنبيه الحالية: {formatInt(alertDaysBefore)} يوم قبل تاريخ الاستحقاق.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-[#2e3033]">
                {dueSoonList.map((c) => {
                  const isOverdue = Boolean(c.is_overdue);
                  return (
                    <div
                      key={c.id}
                      className={`p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 ${
                        isOverdue ? 'bg-rose-50/40 dark:bg-rose-950/20' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {renderChequeThumb(c)}
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-black text-sm text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                              #{toLatinDigits(c.cheque_number)}
                            </span>
                            <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                              {c.drawer_name}
                            </span>
                            {renderDueBadge(c)}
                            <span
                              className={`px-2 py-0.5 rounded-full border text-[10px] font-black ${
                                STATUS_BADGE_MAP[c.status].cls
                              }`}
                            >
                              {STATUS_BADGE_MAP[c.status].label}
                            </span>
                          </div>
                          <div className="text-xs font-semibold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-3 flex-wrap">
                            <span>العميل: {c.received_from_customer_name}</span>
                            {c.bank_name && <span>البنك: {c.bank_name}</span>}
                            <span className="font-mono" dir="ltr">
                              تاريخ الاستحقاق: {toLatinDigits(c.due_date)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between lg:justify-end gap-4 shrink-0">
                        <div className="font-mono font-black text-base text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                          {formatMoney(c.amount)}{' '}
                          <span className="text-xs font-sans font-bold text-slate-500">ج.م</span>
                        </div>
                        {renderQuickActions(c)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: BOUNCED CHEQUES (MANUAL COLLECTION) */}
      {internalTab === 'bounced' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-rose-200 dark:border-rose-800/60 bg-rose-50/80 dark:bg-rose-950/30 p-4 flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <div>
              <h2 className="text-xs font-black text-rose-900 dark:text-rose-200">
                مخصوم من العميل عند الاستلام — يُحصّل يدوياً
              </h2>
              <p className="text-xs font-semibold text-rose-800 dark:text-rose-300 mt-0.5 leading-relaxed">
                عند تسجيل شيك كمرتد لا يتم إلغاء دفعة العميل أو عكس رصيده تلقائياً؛ يبقى الخصم كما هو في حساب العميل، وتُتابع تحصيل قيمة الشيك المرتد يدوياً من هذه الصفحة.
              </p>
            </div>
          </div>

          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
            {bouncedList.length === 0 ? (
              <div className="py-14 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <p className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                  لا توجد شيكات مرتدة في هذا الموسم
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#c4c7c5]">
                      <th className="py-3 px-3">الشيك</th>
                      <th className="py-3 px-3">الساحب والعميل</th>
                      <th className="py-3 px-3">قيمة الشيك</th>
                      <th className="py-3 px-3">الارتداد والسبب</th>
                      <th className="py-3 px-3">التحصيل اليدوي</th>
                      <th className="py-3 px-3">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2e3033] text-xs">
                    {bouncedList.map((c) => {
                      const mBadge =
                        MANUAL_STATUS_BADGE_MAP[c.manual_collection_status] ||
                        MANUAL_STATUS_BADGE_MAP.pending;
                      return (
                        <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-[#252629]">
                          <td className="py-3 px-3">
                            <div className="flex items-center gap-2.5">
                              {renderChequeThumb(c)}
                              <div>
                                <div className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                                  #{toLatinDigits(c.cheque_number)}
                                </div>
                                <div className="text-[10px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                                  {c.bank_name || '—'}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-black text-slate-900 dark:text-[#e3e3e3]">
                              {c.drawer_name}
                            </div>
                            <div className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                              العميل: {c.received_from_customer_name}
                            </div>
                            <span className="inline-block mt-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                              مخصوم من العميل عند الاستلام — يُحصّل يدوياً
                            </span>
                          </td>
                          <td className="py-3 px-3 font-mono font-black text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap" dir="ltr">
                            {formatMoney(c.amount)}{' '}
                            <span className="text-[10px] font-sans font-bold text-slate-500">ج.م</span>
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-mono font-bold text-rose-700 dark:text-rose-300" dir="ltr">
                              {toLatinDigits(c.bounced_date || '—')}
                            </div>
                            <div className="text-[11px] text-slate-600 dark:text-[#c4c7c5] max-w-[200px]">
                              {c.bounce_reason || 'بدون سبب مسجل'}
                            </div>
                          </td>
                          <td className="py-3 px-3 space-y-1">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full border text-[10px] font-black ${mBadge.cls}`}
                            >
                              {mBadge.label}
                            </span>
                            <div className="text-[11px] font-mono font-bold text-emerald-700 dark:text-emerald-400" dir="ltr">
                              محصّل: {formatMoney(c.manual_collected_amount)}
                            </div>
                            {c.manual_remaining_amount > 0 && c.manual_collection_status === 'pending' && (
                              <div className="text-[11px] font-mono font-bold text-rose-600 dark:text-rose-400" dir="ltr">
                                متبقي: {formatMoney(c.manual_remaining_amount)}
                              </div>
                            )}
                            {c.manual_collection_notes && (
                              <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] max-w-[200px]">
                                {c.manual_collection_notes}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3">
                            <button
                              type="button"
                              onClick={() => openManualModal(c)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-black transition cursor-pointer disabled:opacity-50"
                            >
                              <HandCoins className="w-3.5 h-3.5" />
                              <span>تسجيل تحصيل يدوي</span>
                            </button>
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

      {/* TAB 4: BAD CHEQUE DRAWERS (WARNING LIST) */}
      {internalTab === 'bad_drawers' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
            <div>
              <h2 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                سجل أصحاب الشيكات السيئة (قائمة التحذير التلقائي واليدوي)
              </h2>
              <p className="text-xs font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5">
                يُجمع تلقائياً كل صاحب شيك ارتد له شيك أو أكثر (مع تمييز أحمر بارز لـ 2+ ارتداد)، ويظهر إنذار فوري عند محاولة استلام شيك جديد باسمه.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setBadName('');
                setBadRiskNote('');
                setBadError('');
                setAddBadOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black transition cursor-pointer shrink-0"
            >
              <UserPlus className="w-4 h-4" />
              <span>إضافة اسم للقائمة التحذيرية يدوياً</span>
            </button>
          </div>

          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
            {loadingBadDrawers ? (
              <div className="py-12 flex items-center justify-center gap-2 text-slate-500">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="text-xs font-bold">جاري تحميل قائمة التحذير...</span>
              </div>
            ) : badDrawers.length === 0 ? (
              <div className="py-14 text-center space-y-2">
                <ShieldAlert className="w-10 h-10 text-slate-300 dark:text-[#5f6368] mx-auto" />
                <p className="text-sm font-black text-slate-800 dark:text-[#e3e3e3]">
                  قائمة التحذير نظيفة حالياً
                </p>
                <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                  سيُضاف أي صاحب شيك مرتد تلقائياً هنا، أو يمكنك إضافة اسم تحذيري يدوياً.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#c4c7c5]">
                      <th className="py-3 px-3">اسم صاحب الشيك (الساحب)</th>
                      <th className="py-3 px-3">درجة الخطورة</th>
                      <th className="py-3 px-3">عدد مرات الارتداد</th>
                      <th className="py-3 px-3">إجمالي الشيكات المرتدة</th>
                      <th className="py-3 px-3">آخر تاريخ ارتداد</th>
                      <th className="py-3 px-3">ملاحظة التحذير اليدوي</th>
                      <th className="py-3 px-3">إجراء</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2e3033] text-xs">
                    {badDrawers.map((item) => (
                      <tr
                        key={item.drawer_name_normalized}
                        className={
                          item.is_high_risk
                            ? 'bg-rose-50/60 dark:bg-rose-950/25'
                            : 'hover:bg-slate-50/70 dark:hover:bg-[#252629]'
                        }
                      >
                        <td className="py-3 px-3 font-black text-slate-900 dark:text-[#e3e3e3]">
                          {item.drawer_name}
                        </td>
                        <td className="py-3 px-3">
                          {item.is_high_risk ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-600 text-white text-[10px] font-black">
                              <AlertOctagon className="w-3 h-3" />
                              {item.bounced_count >= 2 ? 'خطر مرتفع (2+ ارتداد)' : 'تحذير يدوي مفعّل'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-[10px] font-black">
                              <AlertTriangle className="w-3 h-3" />
                              تنبيه (ارتداد سابق)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono font-black text-rose-700 dark:text-rose-300" dir="ltr">
                          {formatInt(item.bounced_count)}
                        </td>
                        <td className="py-3 px-3 font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                          {formatMoney(item.bounced_total_amount)}{' '}
                          <span className="text-[10px] font-sans font-bold text-slate-500">ج.م</span>
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-600 dark:text-[#c4c7c5]" dir="ltr">
                          {item.last_bounced_date ? toLatinDigits(item.last_bounced_date) : '—'}
                        </td>
                        <td className="py-3 px-3 text-slate-700 dark:text-[#c4c7c5]">
                          {item.is_manual ? (
                            <div>
                              <span className="font-bold">{item.risk_note || 'مضاف يدوياً للقائمة التحذيرية'}</span>
                              {item.manual_created_by_name && (
                                <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  بواسطة: {item.manual_created_by_name}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">تلقائي من الشيكات المرتدة</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {item.is_manual && item.manual_id ? (
                            canAdminCheques ? (
                              <button
                                type="button"
                                onClick={() => handleDeleteManualBadDrawer(item)}
                                disabled={busyId === item.manual_id}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-rose-100 dark:hover:bg-rose-950/50 text-rose-700 dark:text-rose-300 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>إزالة اليدوي</span>
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">تحذير يدوي (للإدارة)</span>
                            )
                          ) : (
                            <span className="text-[11px] text-slate-400">سجل تلقائي</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 1: RECEIVE NEW CHEQUE */}
      {receiveOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
                  <CreditCard className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                    استلام شيك جديد
                  </h3>
                  <p className="text-[11px] font-semibold text-slate-500 dark:text-[#9aa0a6]">
                    يُسجّل في المحفظة ويُخصم مبلغه فوراً من رصيد العميل كدفعة شيك
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReceiveOpen(false)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-[#28292c] flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateCheque} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {/* Instant Red Drawer Risk Alert */}
              {drawerCheckResult?.has_warning && (
                <div className="rounded-2xl border-2 border-rose-500 bg-rose-50 dark:bg-rose-950/50 p-4 flex items-start gap-3 animate-pulse-once">
                  <AlertOctagon className="w-6 h-6 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-1 text-xs">
                    <div className="font-black text-rose-800 dark:text-rose-200 text-sm">
                      {drawerCheckResult.bounced_count > 0
                        ? `تحذير: صاحب الشيك ارتد له ${formatInt(drawerCheckResult.bounced_count)} ${
                            drawerCheckResult.bounced_count === 1 ? 'شيك' : 'شيكات'
                          } سابقاً بإجمالي ${formatMoney(drawerCheckResult.bounced_total_amount)} ج.م — راجع قبل الاستلام!`
                        : `تحذير: صاحب الشيك «${drawerCheckResult.drawer_name}» مسجل في قائمة التحذير لأصحاب الشيكات السيئة — راجع قبل الاستلام!`}
                    </div>
                    {drawerCheckResult.last_bounced_date && (
                      <div className="font-bold text-rose-700 dark:text-rose-300">
                        آخر تاريخ ارتداد:{' '}
                        <span className="font-mono" dir="ltr">
                          {toLatinDigits(drawerCheckResult.last_bounced_date)}
                        </span>
                      </div>
                    )}
                    {drawerCheckResult.manual_warning && (
                      <div className="font-bold text-rose-700 dark:text-rose-300">
                        ملاحظة القائمة التحذيرية:{' '}
                        {drawerCheckResult.manual_warning.risk_note || 'مسجل يدوياً كصاحب شيكات سيئة'}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {rxError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300">
                  {rxError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    العميل (وارد من مين) *
                  </label>
                  <select
                    value={rxCustomerId}
                    onChange={(e) => setRxCustomerId(e.target.value)}
                    required
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                  >
                    <option value="">-- اختر العميل --</option>
                    {customers.map((cust) => (
                      <option key={cust.id} value={cust.id}>
                        {cust.name} {cust.phone ? `(${toLatinDigits(cust.phone)})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="flex items-center justify-between text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    <span>اسم صاحب الشيك (الساحب) *</span>
                    {drawerCheckLoading && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-400">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        فحص السجل...
                      </span>
                    )}
                  </label>
                  <input
                    type="text"
                    value={rxDrawerName}
                    onChange={(e) => setRxDrawerName(e.target.value)}
                    placeholder="اكتب اسم صاحب الشيك المكتوب عليه..."
                    required
                    className={`w-full px-3 py-2 rounded-xl border text-xs font-bold outline-none transition ${
                      drawerCheckResult?.has_warning
                        ? 'border-rose-500 bg-rose-50/40 dark:bg-rose-950/30 text-rose-900 dark:text-rose-100'
                        : 'border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:border-emerald-500'
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    رقم الشيك *
                  </label>
                  <input
                    type="text"
                    value={rxChequeNumber}
                    onChange={(e) => setRxChequeNumber(toLatinDigits(e.target.value))}
                    dir="ltr"
                    placeholder="مثال: 1004582"
                    required
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    اسم البنك
                  </label>
                  <input
                    type="text"
                    value={rxBankName}
                    onChange={(e) => setRxBankName(e.target.value)}
                    placeholder="مثال: البنك الأهلي / CIB / بنك مصر"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    مبلغ الشيك (ج.م) *
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={rxAmount}
                    onChange={(e) => setRxAmount(toLatinDigits(e.target.value))}
                    dir="ltr"
                    placeholder="0.00"
                    required
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                      تاريخ الاستلام
                    </label>
                    <input
                      type="date"
                      value={rxReceivedDate}
                      onChange={(e) => setRxReceivedDate(e.target.value)}
                      dir="ltr"
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                      تاريخ الاستحقاق *
                    </label>
                    <input
                      type="date"
                      value={rxDueDate}
                      onChange={(e) => setRxDueDate(e.target.value)}
                      dir="ltr"
                      required
                      className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {/* Cheque Image Upload + Preview */}
              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  صورة الشيك (اختياري)
                </label>
                <div className="flex items-center gap-3 flex-wrap">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageFileSelect}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={rxImageUploading}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-dashed border-slate-300 dark:border-[#3c4043] hover:border-emerald-500 bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer disabled:opacity-50"
                  >
                    {rxImageUploading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Upload className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    )}
                    <span>{rxImageUrl ? 'تغيير صورة الشيك' : 'رفع صورة الشيك'}</span>
                  </button>

                  {rxImageUrl && (
                    <div className="flex items-center gap-2">
                      <img
                        src={resolveThumbUrl(rxImageUrl) || rxImageUrl}
                        alt="معاينة الشيك"
                        className="w-16 h-11 rounded-lg object-cover border border-slate-200 dark:border-[#3c4043]"
                      />
                      <button
                        type="button"
                        onClick={() => setRxImageUrl('')}
                        className="text-[11px] font-bold text-rose-600 hover:underline cursor-pointer"
                      >
                        حذف الصورة
                      </button>
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  ملاحظات
                </label>
                <textarea
                  rows={2}
                  value={rxNotes}
                  onChange={(e) => setRxNotes(e.target.value)}
                  placeholder="ملاحظات إضافية عن الشيك..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-[#3c4043]">
                <button
                  type="button"
                  onClick={() => setReceiveOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-xs font-black text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={rxSubmitting || rxImageUploading}
                  className={`inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-white text-xs font-black transition cursor-pointer disabled:opacity-50 ${
                    drawerCheckResult?.has_warning
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  {rxSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {drawerCheckResult?.has_warning
                      ? 'استلام الشيك رغم التحذير وخصمه من العميل'
                      : 'تأكيد الاستلام والخصم من العميل'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: ENDORSE CHEQUE */}
      {endorseTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                تظهير / خروج شيك #{toLatinDigits(endorseTarget.cheque_number)}
              </h3>
              <button
                type="button"
                onClick={() => setEndorseTarget(null)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-[#28292c] flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitEndorse} className="p-5 space-y-3.5">
              <div className="rounded-xl bg-violet-50 dark:bg-violet-950/35 border border-violet-200 dark:border-violet-800/60 p-3 text-xs font-bold text-violet-900 dark:text-violet-200">
                المبلغ:{' '}
                <span className="font-mono" dir="ltr">
                  {formatMoney(endorseTarget.amount)}
                </span>{' '}
                ج.م — الساحب: {endorseTarget.drawer_name}
              </div>

              {endorseError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300">
                  {endorseError}
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  خرج إلى مين (المُظهَّر إليه / المورد / الطرف الثاني) *
                </label>
                <input
                  type="text"
                  value={endorseToName}
                  onChange={(e) => setEndorseToName(e.target.value)}
                  placeholder="اسم المورد أو التاجر أو الجهة..."
                  required
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-violet-500"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  تاريخ التظهير / الخروج
                </label>
                <input
                  type="date"
                  value={endorseDate}
                  onChange={(e) => setEndorseDate(e.target.value)}
                  dir="ltr"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-violet-500"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  ملاحظات التظهير
                </label>
                <textarea
                  rows={2}
                  value={endorseNotes}
                  onChange={(e) => setEndorseNotes(e.target.value)}
                  placeholder="مثال: سداد فاتورة قماش أو إكسسوارات..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-violet-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEndorseTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-xs font-black text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={endorseSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  {endorseSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>تأكيد التظهير</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 3: MARK BOUNCED */}
      {bounceTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <h3 className="text-sm font-black text-rose-700 dark:text-rose-300">
                تسجيل شيك #{toLatinDigits(bounceTarget.cheque_number)} كمرتد
              </h3>
              <button
                type="button"
                onClick={() => setBounceTarget(null)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-[#28292c] flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitBounce} className="p-5 space-y-3.5">
              <div className="rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 p-3 text-xs font-bold text-amber-900 dark:text-amber-200 leading-relaxed">
                تنبيه محاسبي: لن يتم إلغاء دفعة العميل أو عكس رصيده. سينتقل الشيك إلى صفحة «الشيكات المرتدة» للمتابعة والتحصيل اليدوي، وسيُسجل الساحب «{bounceTarget.drawer_name}» في سجل التحذير تلقائياً.
              </div>

              {bounceError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300">
                  {bounceError}
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  تاريخ الارتداد
                </label>
                <input
                  type="date"
                  value={bounceDate}
                  onChange={(e) => setBounceDate(e.target.value)}
                  dir="ltr"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-rose-500"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  سبب الارتداد
                </label>
                <textarea
                  rows={2}
                  value={bounceReason}
                  onChange={(e) => setBounceReason(e.target.value)}
                  placeholder="مثال: عدم كفاية الرصيد / اختلاف التوقيع / حساب مغلق..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-rose-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBounceTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-xs font-black text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={bounceSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  {bounceSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>تأكيد تسجيله كمرتد</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 4: MANUAL COLLECTION FOR BOUNCED CHEQUE */}
      {manualTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                تسجيل تحصيل يدوي — شيك #{toLatinDigits(manualTarget.cheque_number)}
              </h3>
              <button
                type="button"
                onClick={() => setManualTarget(null)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-[#28292c] flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitManual} className="p-5 space-y-3.5">
              <div className="rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 text-xs font-bold text-slate-700 dark:text-[#c4c7c5] flex items-center justify-between">
                <span>قيمة الشيك الأصلية:</span>
                <span className="font-mono font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                  {formatMoney(manualTarget.amount)} ج.م
                </span>
              </div>

              {manualError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300">
                  {manualError}
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  حالة التحصيل اليدوي
                </label>
                <select
                  value={manualStatus}
                  onChange={(e) => setManualStatus(e.target.value as ChequeManualCollectionStatus)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-amber-500"
                >
                  <option value="pending">قيد المتابعة اليدوية</option>
                  <option value="collected_manually">تم التحصيل اليدوي</option>
                  <option value="written_off">تسوية / إغلاق</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    المبلغ المحصّل يدوياً (ج.م)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={manualAmount}
                    onChange={(e) => setManualAmount(toLatinDigits(e.target.value))}
                    dir="ltr"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                    تاريخ التحصيل اليدوي
                  </label>
                  <input
                    type="date"
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    dir="ltr"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] font-mono text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-amber-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  ملاحظات التحصيل اليدوي
                </label>
                <textarea
                  rows={2}
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="مثال: تم استلام المبلغ كاش من العميل / تحصيل على دفعتين..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-amber-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setManualTarget(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-xs font-black text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={manualSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  {manualSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>حفظ التحصيل اليدوي</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 5: ADD MANUAL BAD DRAWER */}
      {addBadOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between">
              <h3 className="text-sm font-black text-rose-700 dark:text-rose-300">
                إضافة اسم للقائمة التحذيرية يدوياً
              </h3>
              <button
                type="button"
                onClick={() => setAddBadOpen(false)}
                className="w-8 h-8 rounded-lg hover:bg-slate-100 dark:hover:bg-[#28292c] flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAddManualBadDrawer} className="p-5 space-y-3.5">
              {badError && (
                <div className="rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs font-bold text-rose-700 dark:text-rose-300">
                  {badError}
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  اسم صاحب الشيك (الساحب) *
                </label>
                <input
                  type="text"
                  value={badName}
                  onChange={(e) => setBadName(e.target.value)}
                  placeholder="الاسم الكامل لصاحب الشيك..."
                  required
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-rose-500"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-[#c4c7c5] mb-1.5">
                  سبب التحذير
                </label>
                <textarea
                  rows={3}
                  value={badRiskNote}
                  onChange={(e) => setBadRiskNote(e.target.value)}
                  placeholder="مثال: تعثر متكرر في السوق / شيكات بدون رصيد سابقة..."
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-rose-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddBadOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-xs font-black text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={badSubmitting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer disabled:opacity-50"
                >
                  {badSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>حفظ في قائمة التحذير</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* LIGHTBOX FOR CHEQUE IMAGE */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="relative max-w-4xl w-full bg-slate-900 rounded-2xl overflow-hidden border border-slate-700 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between text-white">
              <span className="text-xs font-black truncate">{lightboxImage.title}</span>
              <div className="flex items-center gap-2">
                <a
                  href={lightboxImage.url}
                  download
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>تحميل</span>
                </a>
                <button
                  type="button"
                  onClick={() => setLightboxImage(null)}
                  className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-3 bg-black flex items-center justify-center max-h-[80vh]">
              <img
                src={lightboxImage.url}
                alt={lightboxImage.title}
                className="max-h-[75vh] max-w-full object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
