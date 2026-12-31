import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Banknote,
  Ban,
  Building2,
  Calendar,
  CheckCircle2,
  CreditCard,
  Eraser,
  Eye,
  FileSpreadsheet,
  Filter,
  History,
  Keyboard,
  Landmark,
  Loader2,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Trash2,
  User,
  Wallet,
  X
} from 'lucide-react';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { useBranding } from '../../context/BrandingContext';
import { AccountingSeasonSelector } from '../AccountingSeasonSelector';
import { toLatinDigits } from '../../utils/latinDigits';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import { printPaymentCollectionBatch } from '../../utils/printPaymentCollectionBatch';
import type {
  AccountingCustomerPayment,
  AccountingPaymentCollectionBatch,
  AccountingPaymentCustomerOption,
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

const formatInt = (val: number | null | undefined): string =>
  toLatinDigits(Number(val || 0).toLocaleString('en-US'));

const todayIsoDate = (): string => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const normalizeSearch = (val: string): string =>
  toLatinDigits(val || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '');

const parsePositiveInputAmount = (raw: string): number => {
  const cleaned = toLatinDigits(raw || '').replace(/,/g, '').trim();
  if (!cleaned) return 0;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100) / 100;
};

type MainTab = 'batch' | 'log';
type LogSubTab = 'all_payments' | 'batches';

interface BatchRowDraft {
  uid: string;
  customerId: string;
  customerQuery: string;
  amount: string;
  paymentMethod: CustomerPaymentMethod;
  referenceNumber: string;
  notes: string;
  // Cheque wallet fields (when paymentMethod === 'cheque')
  drawerName: string;
  chequeNumber: string;
  bankName: string;
  dueDate: string;
  drawerCheck?: ChequeDrawerCheckResult | null;
  drawerCheckLoading?: boolean;
}

let rowSeq = 1;
const createEmptyRow = (): BatchRowDraft => ({
  uid: `prow-${Date.now()}-${rowSeq++}`,
  customerId: '',
  customerQuery: '',
  amount: '',
  paymentMethod: 'cash',
  referenceNumber: '',
  notes: '',
  drawerName: '',
  chequeNumber: '',
  bankName: '',
  dueDate: '',
  drawerCheck: null,
  drawerCheckLoading: false
});

const createInitialRows = (count = 5): BatchRowDraft[] =>
  Array.from({ length: count }, () => createEmptyRow());

const isRowCompletelyEmpty = (row: BatchRowDraft): boolean =>
  !row.customerId &&
  !row.customerQuery.trim() &&
  !row.amount.trim() &&
  !row.referenceNumber.trim() &&
  !row.notes.trim() &&
  !row.drawerName.trim() &&
  !row.chequeNumber.trim() &&
  !row.bankName.trim() &&
  !row.dueDate.trim();

const METHOD_META: Record<
  CustomerPaymentMethod,
  { label: string; badgeCls: string }
> = {
  cash: {
    label: 'نقدي',
    badgeCls:
      'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
  },
  bank_transfer: {
    label: 'تحويل بنكي',
    badgeCls:
      'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60'
  },
  cheque: {
    label: 'شيك',
    badgeCls:
      'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-800/60'
  },
  other: {
    label: 'أخرى',
    badgeCls:
      'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
  }
};

export interface PaymentsViewProps {
  selectedSeasonId?: string;
  onSelectSeasonId?: (seasonId: string) => void;
  onOpenSeasonsPage?: () => void;
}

export const PaymentsView: React.FC<PaymentsViewProps> = ({
  selectedSeasonId,
  onSelectSeasonId,
  onOpenSeasonsPage
}) => {
  const { addFlashMessage, canCancelAccountingInvoice, refreshChequeAlerts } = useApp();
  const { branding } = useBranding();

  const [activeSeason, setActiveSeason] = useState<AccountingSeason | null>(null);
  const [mainTab, setMainTab] = useState<MainTab>('batch');
  const [logSubTab, setLogSubTab] = useState<LogSubTab>('all_payments');

  // Customers with balances for quick search
  const [customers, setCustomers] = useState<AccountingPaymentCustomerOption[]>([]);
  const [loadingCustomers, setLoadingCustomers] = useState(false);

  // Batch header state
  const [collectionDate, setCollectionDate] = useState<string>(todayIsoDate());
  const [collectorName, setCollectorName] = useState<string>('');
  const [batchNotes, setBatchNotes] = useState<string>('');
  const [rows, setRows] = useState<BatchRowDraft[]>(() => createInitialRows(5));
  const [submittingBatch, setSubmittingBatch] = useState(false);
  const [batchError, setBatchError] = useState<string>('');
  const [errorRowUid, setErrorRowUid] = useState<string>('');
  const [lastCreatedBatch, setLastCreatedBatch] =
    useState<AccountingPaymentCollectionBatch | null>(null);

  // Customer combobox open state per row
  const [openDropdownUid, setOpenDropdownUid] = useState<string | null>(null);
  const [highlightedIdx, setHighlightedIdx] = useState<number>(0);

  // Input refs map for keyboard navigation: `${uid}:${field}`
  const inputRefs = useRef<Record<string, HTMLInputElement | HTMLSelectElement | null>>({});
  const drawerCheckTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const drawerCheckSeq = useRef<Record<string, number>>({});

  // Log & Batches state
  const [payments, setPayments] = useState<AccountingCustomerPayment[]>([]);
  const [batches, setBatches] = useState<AccountingPaymentCollectionBatch[]>([]);
  const [loadingLog, setLoadingLog] = useState(false);
  const [logError, setLogError] = useState<string>('');

  // Payments log filters
  const [filterCustomerId, setFilterCustomerId] = useState<string>('');
  const [filterMethod, setFilterMethod] = useState<string>('');
  const [filterStatus, setFilterStatus] = useState<string>('');
  const [filterDateFrom, setFilterDateFrom] = useState<string>('');
  const [filterDateTo, setFilterDateTo] = useState<string>('');
  const [filterSearch, setFilterSearch] = useState<string>('');

  // Batches filters
  const [batchDateFrom, setBatchDateFrom] = useState<string>('');
  const [batchDateTo, setBatchDateTo] = useState<string>('');
  const [batchSearch, setBatchSearch] = useState<string>('');

  // Modals
  const [selectedBatchModal, setSelectedBatchModal] =
    useState<AccountingPaymentCollectionBatch | null>(null);
  const [cancelTarget, setCancelTarget] = useState<AccountingCustomerPayment | null>(null);
  const [cancelReason, setCancelReason] = useState<string>('');
  const [cancelling, setCancelling] = useState(false);

  const isClosedSeason = activeSeason?.status === 'closed';
  const effectiveSeasonId = activeSeason?.id || selectedSeasonId || undefined;
  const canCancel = canCancelAccountingInvoice();

  useModalBackHandler(Boolean(selectedBatchModal), () => setSelectedBatchModal(null));
  useModalBackHandler(Boolean(cancelTarget), () => {
    if (!cancelling) {
      setCancelTarget(null);
      setCancelReason('');
    }
  });

  // Cleanup debounce timers on unmount
  useEffect(() => {
    const timers = drawerCheckTimers.current;
    return () => {
      Object.values(timers).forEach((t) => clearTimeout(t));
    };
  }, []);

  // Automatically switch to read-only log tab when viewing a closed season
  useEffect(() => {
    if (isClosedSeason && mainTab === 'batch') {
      setMainTab('log');
    }
  }, [isClosedSeason, mainTab]);

  const handleSelectSeason = useCallback(
    (season: AccountingSeason | null) => {
      setActiveSeason(season);
      if (season && onSelectSeasonId && season.id !== selectedSeasonId) {
        onSelectSeasonId(season.id);
      }
    },
    [onSelectSeasonId, selectedSeasonId]
  );

  const customersById = useMemo(() => {
    const map = new Map<string, AccountingPaymentCustomerOption>();
    customers.forEach((c) => map.set(c.id, c));
    return map;
  }, [customers]);

  const fetchCustomers = useCallback(async () => {
    setLoadingCustomers(true);
    try {
      const list = await api.getAccountingPaymentCustomers(effectiveSeasonId);
      setCustomers(Array.isArray(list) ? list : []);
    } catch {
      // keep existing customers list if transient failure
    } finally {
      setLoadingCustomers(false);
    }
  }, [effectiveSeasonId]);

  const fetchPaymentsLog = useCallback(async () => {
    setLoadingLog(true);
    setLogError('');
    try {
      const list = await api.getAccountingPayments({
        season_id: effectiveSeasonId,
        customer_id: filterCustomerId || undefined,
        payment_method: filterMethod || undefined,
        status: filterStatus || undefined,
        date_from: filterDateFrom || undefined,
        date_to: filterDateTo || undefined,
        search: filterSearch.trim() || undefined
      });
      setPayments(Array.isArray(list) ? list : []);
    } catch (err: any) {
      setLogError(err?.message || 'تعذّر تحميل سجل الدفعات.');
    } finally {
      setLoadingLog(false);
    }
  }, [
    effectiveSeasonId,
    filterCustomerId,
    filterMethod,
    filterStatus,
    filterDateFrom,
    filterDateTo,
    filterSearch
  ]);

  const fetchBatchesLog = useCallback(async () => {
    setLoadingLog(true);
    setLogError('');
    try {
      const list = await api.getAccountingPaymentBatches({
        season_id: effectiveSeasonId,
        date_from: batchDateFrom || undefined,
        date_to: batchDateTo || undefined,
        search: batchSearch.trim() || undefined
      });
      setBatches(Array.isArray(list) ? list : []);
    } catch (err: any) {
      setLogError(err?.message || 'تعذّر تحميل كشوف التحصيل الجماعية.');
    } finally {
      setLoadingLog(false);
    }
  }, [effectiveSeasonId, batchDateFrom, batchDateTo, batchSearch]);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  useEffect(() => {
    if (mainTab === 'log') {
      if (logSubTab === 'all_payments') {
        fetchPaymentsLog();
      } else {
        fetchBatchesLog();
      }
    }
  }, [mainTab, logSubTab, fetchPaymentsLog, fetchBatchesLog]);

  // Helper to focus any cell by uid + field
  const focusCell = useCallback((uid: string, field: string) => {
    requestAnimationFrame(() => {
      const el = inputRefs.current[`${uid}:${field}`];
      if (el) {
        el.focus();
        if (el instanceof HTMLInputElement && el.type !== 'date') {
          el.select?.();
        }
      }
    });
  }, []);

  const scheduleDrawerCheck = useCallback((uid: string, rawName: string) => {
    if (drawerCheckTimers.current[uid]) {
      clearTimeout(drawerCheckTimers.current[uid]);
    }
    const trimmed = rawName.trim();
    if (trimmed.length < 2) {
      setRows((prev) =>
        prev.map((r) =>
          r.uid === uid ? { ...r, drawerCheck: null, drawerCheckLoading: false } : r
        )
      );
      return;
    }

    const nextSeq = (drawerCheckSeq.current[uid] || 0) + 1;
    drawerCheckSeq.current[uid] = nextSeq;
    setRows((prev) =>
      prev.map((r) => (r.uid === uid ? { ...r, drawerCheckLoading: true } : r))
    );

    drawerCheckTimers.current[uid] = setTimeout(async () => {
      try {
        const res = await api.checkChequeDrawer(trimmed);
        if (drawerCheckSeq.current[uid] !== nextSeq) return;
        setRows((prev) =>
          prev.map((r) =>
            r.uid === uid ? { ...r, drawerCheck: res, drawerCheckLoading: false } : r
          )
        );
      } catch {
        if (drawerCheckSeq.current[uid] !== nextSeq) return;
        setRows((prev) =>
          prev.map((r) => (r.uid === uid ? { ...r, drawerCheckLoading: false } : r))
        );
      }
    }, 320);
  }, []);

  const updateRow = useCallback(
    (uid: string, patch: Partial<BatchRowDraft>) => {
      setRows((prev) => prev.map((r) => (r.uid === uid ? { ...r, ...patch } : r)));
      if (errorRowUid === uid) {
        setErrorRowUid('');
      }
    },
    [errorRowUid]
  );

  const selectCustomerForRow = useCallback(
    (uid: string, cust: AccountingPaymentCustomerOption) => {
      setRows((prev) =>
        prev.map((r) => {
          if (r.uid !== uid) return r;
          const nextDrawer =
            r.paymentMethod === 'cheque' && !r.drawerName.trim()
              ? cust.name
              : r.drawerName;
          return {
            ...r,
            customerId: cust.id,
            customerQuery: cust.name,
            drawerName: nextDrawer
          };
        })
      );
      setOpenDropdownUid(null);
      setHighlightedIdx(0);
      if (errorRowUid === uid) setErrorRowUid('');
      focusCell(uid, 'amount');
    },
    [errorRowUid, focusCell]
  );

  const handleMethodChange = useCallback(
    (uid: string, nextMethod: CustomerPaymentMethod) => {
      let autoDrawerToCheck = '';
      setRows((prev) =>
        prev.map((r) => {
          if (r.uid !== uid) return r;
          const selectedCust = r.customerId ? customersById.get(r.customerId) : undefined;
          const nextDrawer =
            nextMethod === 'cheque' && !r.drawerName.trim() && selectedCust
              ? selectedCust.name
              : r.drawerName;
          const nextChequeNum =
            nextMethod === 'cheque' && !r.chequeNumber.trim() && r.referenceNumber.trim()
              ? r.referenceNumber.trim()
              : r.chequeNumber;
          if (nextMethod === 'cheque' && nextDrawer.trim().length >= 2 && nextDrawer !== r.drawerName) {
            autoDrawerToCheck = nextDrawer;
          }
          return {
            ...r,
            paymentMethod: nextMethod,
            drawerName: nextDrawer,
            chequeNumber: nextChequeNum
          };
        })
      );
      if (autoDrawerToCheck) {
        scheduleDrawerCheck(uid, autoDrawerToCheck);
      }
      if (nextMethod === 'cheque') {
        focusCell(uid, 'drawerName');
      }
    },
    [customersById, focusCell, scheduleDrawerCheck]
  );

  const appendRows = useCallback((count: number, focusFirstNew = false) => {
    const created = Array.from({ length: count }, () => createEmptyRow());
    setRows((prev) => [...prev, ...created]);
    if (focusFirstNew && created[0]) {
      focusCell(created[0].uid, 'customer');
    }
  }, [focusCell]);

  const removeRow = useCallback((uid: string) => {
    setRows((prev) => {
      if (prev.length <= 1) return [createEmptyRow()];
      return prev.filter((r) => r.uid !== uid);
    });
  }, []);

  const clearEmptyRows = useCallback(() => {
    setRows((prev) => {
      const nonEmpty = prev.filter((r) => !isRowCompletelyEmpty(r));
      return nonEmpty.length > 0 ? nonEmpty : [createEmptyRow()];
    });
  }, []);

  const advanceToNextRow = useCallback(
    (currentIndex: number) => {
      if (currentIndex + 1 < rows.length) {
        focusCell(rows[currentIndex + 1].uid, 'customer');
      } else {
        appendRows(1, true);
      }
    },
    [rows, focusCell, appendRows]
  );

  const getFilteredCustomers = useCallback(
    (query: string): AccountingPaymentCustomerOption[] => {
      const norm = normalizeSearch(query);
      if (!norm) return customers.slice(0, 25);
      return customers
        .filter((c) => {
          const hay = normalizeSearch(`${c.name} ${c.phone || ''}`);
          return hay.includes(norm);
        })
        .slice(0, 25);
    },
    [customers]
  );

  // Live Reconciliation Summary
  const batchSummary = useMemo(() => {
    let cashTotal = 0;
    let bankTotal = 0;
    let chequeTotal = 0;
    let otherTotal = 0;
    let validRowsCount = 0;
    let nonEmptyRowsCount = 0;
    let chequeRowsCount = 0;
    let riskyChequesCount = 0;
    const uniqueCustomers = new Set<string>();

    for (const r of rows) {
      if (!isRowCompletelyEmpty(r)) {
        nonEmptyRowsCount += 1;
      }
      const amt = parsePositiveInputAmount(r.amount);
      if (r.customerId && amt > 0) {
        validRowsCount += 1;
        uniqueCustomers.add(r.customerId);
        if (r.paymentMethod === 'cash') cashTotal += amt;
        else if (r.paymentMethod === 'bank_transfer') bankTotal += amt;
        else if (r.paymentMethod === 'cheque') {
          chequeTotal += amt;
          chequeRowsCount += 1;
          if (
            r.drawerCheck &&
            (r.drawerCheck.is_high_risk ||
              r.drawerCheck.bounced_count > 0 ||
              Boolean(r.drawerCheck.manual_warning))
          ) {
            riskyChequesCount += 1;
          }
        } else otherTotal += amt;
      }
    }

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const grandTotal = round2(cashTotal + bankTotal + chequeTotal + otherTotal);

    return {
      cashTotal: round2(cashTotal),
      bankTotal: round2(bankTotal),
      chequeTotal: round2(chequeTotal),
      otherTotal: round2(otherTotal),
      grandTotal,
      validRowsCount,
      nonEmptyRowsCount,
      uniqueCustomersCount: uniqueCustomers.size,
      chequeRowsCount,
      riskyChequesCount
    };
  }, [rows]);

  // Filtered log summary
  const filteredPaymentsSummary = useMemo(() => {
    let activeCount = 0;
    let activeTotal = 0;
    let cashTotal = 0;
    let bankTotal = 0;
    let chequeTotal = 0;

    for (const p of payments) {
      if (p.status === 'active') {
        activeCount += 1;
        const amt = Number(p.amount || 0);
        activeTotal += amt;
        if (p.payment_method === 'cash') cashTotal += amt;
        else if (p.payment_method === 'bank_transfer') bankTotal += amt;
        else if (p.payment_method === 'cheque') chequeTotal += amt;
      }
    }
    return {
      totalCount: payments.length,
      activeCount,
      activeTotal,
      cashTotal,
      bankTotal,
      chequeTotal
    };
  }, [payments]);

  const handleSubmitBatch = async () => {
    if (isClosedSeason || submittingBatch) return;
    setBatchError('');
    setErrorRowUid('');

    const filledRows = rows.filter((r) => !isRowCompletelyEmpty(r));
    if (filledRows.length === 0) {
      setBatchError('يرجى إدخال سطر واحد على الأقل لترحيل كشف التحصيل الجماعي.');
      return;
    }

    // Client-side validation with row highlighting
    const payloadEntries = [];
    for (let i = 0; i < filledRows.length; i += 1) {
      const r = filledRows[i];
      const displayIdx = rows.findIndex((x) => x.uid === r.uid) + 1;
      if (!r.customerId) {
        setErrorRowUid(r.uid);
        setBatchError(`السطر رقم #${formatInt(displayIdx)}: يرجى اختيار العميل من القائمة.`);
        focusCell(r.uid, 'customer');
        return;
      }
      const parsedAmount = parsePositiveInputAmount(r.amount);
      if (parsedAmount <= 0) {
        setErrorRowUid(r.uid);
        setBatchError(`السطر رقم #${formatInt(displayIdx)}: يرجى إدخال مبلغ صحيح أكبر من صفر.`);
        focusCell(r.uid, 'amount');
        return;
      }

      if (r.paymentMethod === 'cheque') {
        if (!r.drawerName.trim()) {
          setErrorRowUid(r.uid);
          setBatchError(
            `السطر رقم #${formatInt(displayIdx)}: يرجى إدخال اسم صاحب الشيك (الساحب) لربطه بمحفظة الشيكات.`
          );
          focusCell(r.uid, 'drawerName');
          return;
        }
        const chqNum = toLatinDigits(r.chequeNumber || r.referenceNumber || '').trim();
        if (!chqNum) {
          setErrorRowUid(r.uid);
          setBatchError(`السطر رقم #${formatInt(displayIdx)}: يرجى إدخال رقم الشيك.`);
          focusCell(r.uid, 'chequeNumber');
          return;
        }
        if (!r.dueDate.trim()) {
          setErrorRowUid(r.uid);
          setBatchError(`السطر رقم #${formatInt(displayIdx)}: يرجى تحديد تاريخ استحقاق الشيك.`);
          focusCell(r.uid, 'dueDate');
          return;
        }
        payloadEntries.push({
          customer_id: r.customerId,
          amount: parsedAmount,
          payment_method: 'cheque' as CustomerPaymentMethod,
          reference_number: chqNum,
          drawer_name: r.drawerName.trim(),
          cheque_number: chqNum,
          bank_name: r.bankName.trim(),
          due_date: r.dueDate.trim(),
          notes: r.notes.trim()
        });
      } else {
        payloadEntries.push({
          customer_id: r.customerId,
          amount: parsedAmount,
          payment_method: r.paymentMethod,
          reference_number: toLatinDigits(r.referenceNumber || '').trim(),
          notes: r.notes.trim()
        });
      }
    }

    setSubmittingBatch(true);
    try {
      const created = await api.createAccountingPaymentBatch({
        collection_date: collectionDate || todayIsoDate(),
        collector_name: collectorName.trim(),
        notes: batchNotes.trim(),
        season_id: effectiveSeasonId,
        entries: payloadEntries
      });

      setLastCreatedBatch(created);
      setRows(createInitialRows(5));
      setCollectorName('');
      setBatchNotes('');
      setBatchError('');
      setErrorRowUid('');

      const chequesCount = created.method_counts?.cheque || 0;
      addFlashMessage(
        `تم حفظ وترحيل كشف التحصيل #${formatInt(created.batch_number)} (${formatInt(
          created.total_count
        )} دفعة بإجمالي ${formatMoney(created.total_amount)})${
          chequesCount > 0 ? ` — وتم ربط ${formatInt(chequesCount)} شيك بمحفظة الشيكات` : ''
        }`,
        'success'
      );

      // Refresh customer balances & cheque alerts
      fetchCustomers();
      if (chequesCount > 0) {
        refreshChequeAlerts?.();
      }
    } catch (err: any) {
      const msg = err?.message || 'حدث خطأ أثناء ترحيل كشف التحصيل الجماعي.';
      setBatchError(msg);
      if (typeof err?.data?.row_index === 'number') {
        const offending = filledRows[err.data.row_index];
        if (offending) setErrorRowUid(offending.uid);
      }
    } finally {
      setSubmittingBatch(false);
    }
  };

  const handleOpenBatchById = useCallback(
    async (batchId: string) => {
      const existing = batches.find((b) => b.id === batchId);
      if (existing) {
        setSelectedBatchModal(existing);
        return;
      }
      try {
        const list = await api.getAccountingPaymentBatches({
          season_id: effectiveSeasonId
        });
        const safeList = Array.isArray(list) ? list : [];
        setBatches(safeList);
        const found = safeList.find((b) => b.id === batchId);
        if (found) {
          setSelectedBatchModal(found);
        }
      } catch {
        addFlashMessage('تعذّر تحميل تفاصيل كشف التحصيل.', 'danger');
      }
    },
    [batches, effectiveSeasonId, addFlashMessage]
  );

  const handleConfirmCancelPayment = async () => {
    if (!cancelTarget || cancelling) return;
    setCancelling(true);
    try {
      await api.cancelAccountingPayment(cancelTarget.id, cancelReason.trim());
      addFlashMessage(
        `تم إلغاء الدفعة #${formatInt(cancelTarget.payment_number)} بنجاح`,
        'success'
      );
      setCancelTarget(null);
      setCancelReason('');
      fetchCustomers();
      refreshChequeAlerts?.();
      if (logSubTab === 'all_payments') {
        fetchPaymentsLog();
      } else {
        fetchBatchesLog();
      }
      if (selectedBatchModal) {
        const updatedList = await api.getAccountingPaymentBatches({
          season_id: effectiveSeasonId
        });
        const safeList = Array.isArray(updatedList) ? updatedList : [];
        setBatches(safeList);
        const refreshed = safeList.find((b) => b.id === selectedBatchModal.id);
        if (refreshed) setSelectedBatchModal(refreshed);
      }
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذّر إلغاء الدفعة.', 'danger');
    } finally {
      setCancelling(false);
    }
  };

  const handlePrintBatch = useCallback(
    (batch: AccountingPaymentCollectionBatch) => {
      printPaymentCollectionBatch({
        batch,
        siteName: branding?.company_name,
        siteLogo: branding?.company_logo_url
      });
    },
    [branding]
  );

  return (
    <div className="space-y-4 pb-24" dir="rtl">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/60 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
            <Banknote className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3]">
              الدفعات والتحصيلات الجماعية
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-[#9aa0a6]">
              إدخال سريع بالكيبورد لكشوف التحصيل اليومية، ربط تلقائي بمحفظة الشيكات، وسجل الدفعات والكشوف
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            fetchCustomers();
            if (mainTab === 'log') {
              if (logSubTab === 'all_payments') fetchPaymentsLog();
              else fetchBatchesLog();
            }
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#28292c] transition-colors self-start sm:self-auto"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loadingCustomers || loadingLog ? 'animate-spin' : ''}`}
          />
          تحديث البيانات
        </button>
      </div>

      {/* Season Selector */}
      <AccountingSeasonSelector
        selectedSeasonId={selectedSeasonId}
        onSelectSeason={handleSelectSeason}
        onOpenSeasonsPage={onOpenSeasonsPage}
      />

      {/* Main 2-Tab Navigation */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-1.5 flex flex-wrap gap-1.5 shadow-sm">
        <button
          type="button"
          disabled={isClosedSeason}
          onClick={() => !isClosedSeason && setMainTab('batch')}
          className={`flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-black transition-all ${
            mainTab === 'batch' && !isClosedSeason
              ? 'bg-emerald-600 text-white shadow-sm'
              : isClosedSeason
              ? 'text-slate-400 dark:text-[#6e7378] cursor-not-allowed bg-slate-50 dark:bg-[#18191b]'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          {isClosedSeason ? (
            <Lock className="w-4 h-4" />
          ) : (
            <FileSpreadsheet className="w-4 h-4" />
          )}
          <span>تسجيل دفعات جماعية (كشف تحصيل)</span>
        </button>

        <button
          type="button"
          onClick={() => setMainTab('log')}
          className={`flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-black transition-all ${
            mainTab === 'log'
              ? 'bg-slate-900 dark:bg-emerald-600 text-white shadow-sm'
              : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
          }`}
        >
          <History className="w-4 h-4" />
          <span>سجل الدفعات وكشوف التحصيل</span>
        </button>
      </div>

      {/* ================================================================= */}
      {/* TAB 1: FAST BATCH PAYMENTS ENTRY (كشف تحصيل جماعي)                 */}
      {/* ================================================================= */}
      {mainTab === 'batch' && !isClosedSeason && (
        <div className="space-y-4">
          {/* Post-save quick confirmation banner */}
          {lastCreatedBatch && (
            <div className="bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-sm">
                  <div className="font-black text-emerald-900 dark:text-emerald-200">
                    تم ترحيل كشف التحصيل رقم #{formatInt(lastCreatedBatch.batch_number)} بنجاح!
                  </div>
                  <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      عدد الدفعات: <strong dir="ltr">{formatInt(lastCreatedBatch.total_count)}</strong>
                    </span>
                    <span>
                      الإجمالي: <strong dir="ltr">{formatMoney(lastCreatedBatch.total_amount)}</strong>
                    </span>
                    {(lastCreatedBatch.method_counts?.cheque || 0) > 0 && (
                      <span>
                        شيكات مُضافة للمحفظة:{' '}
                        <strong dir="ltr">{formatInt(lastCreatedBatch.method_counts.cheque)}</strong>
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handlePrintBatch(lastCreatedBatch)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                >
                  <Printer className="w-3.5 h-3.5" />
                  طباعة كشف التحصيل (A4)
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedBatchModal(lastCreatedBatch)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white dark:bg-[#1e1f20] border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/50 dark:hover:bg-emerald-900/30 transition-colors"
                >
                  <Eye className="w-3.5 h-3.5" />
                  عرض التفاصيل
                </button>
                <button
                  type="button"
                  onClick={() => setLastCreatedBatch(null)}
                  className="p-1.5 rounded-lg text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
                  aria-label="إغلاق"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Batch Header Card */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-black text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                  تاريخ التحصيل
                </label>
                <div className="relative">
                  <Calendar className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="date"
                    value={collectionDate}
                    onChange={(e) => setCollectionDate(e.target.value)}
                    dir="ltr"
                    className="w-full pr-9 pl-3 py-2 rounded-xl text-sm font-bold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 text-right"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                  اسم المحصّل <span className="font-normal text-slate-400">(اختياري)</span>
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={collectorName}
                    onChange={(e) => setCollectorName(e.target.value)}
                    placeholder="مثال: أحمد محمد — خط الصعيد"
                    className="w-full pr-9 pl-3 py-2 rounded-xl text-sm font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                  ملاحظة الكشف <span className="font-normal text-slate-400">(اختياري)</span>
                </label>
                <input
                  type="text"
                  value={batchNotes}
                  onChange={(e) => setBatchNotes(e.target.value)}
                  placeholder="مثال: تحصيلات يوم الخميس — وردية مسائية"
                  className="w-full px-3 py-2 rounded-xl text-sm font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                />
              </div>
            </div>
          </div>

          {/* Error banner */}
          {batchError && (
            <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 rounded-2xl px-4 py-3 text-sm font-bold flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{batchError}</span>
              </div>
              <button
                type="button"
                onClick={() => setBatchError('')}
                className="p-1 rounded-lg hover:bg-rose-100 dark:hover:bg-rose-900/40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Fast Entry Table Card */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-visible">
            {/* Table Toolbar */}
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                <Keyboard className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>
                  إدخال سريع بالكيبورد — اضغط <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] font-mono text-[11px]">Enter</kbd> للتنقل وإضافة سطر جديد تلقائياً
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => appendRows(1, true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  + سطر
                </button>
                <button
                  type="button"
                  onClick={() => appendRows(5, false)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-black bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] hover:bg-slate-200 dark:hover:bg-[#333538] transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  + {formatInt(5)} أسطر
                </button>
                <button
                  type="button"
                  onClick={clearEmptyRows}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-[#131314] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c] transition-colors"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  مسح الفارغ
                </button>
              </div>
            </div>

            {/* Responsive Grid Table */}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[920px] border-collapse">
                <thead>
                  <tr className="bg-slate-50 dark:bg-[#18191b] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#9aa0a6]">
                    <th className="py-2.5 px-2.5 text-center w-11">#</th>
                    <th className="py-2.5 px-2.5 text-right w-[290px]">
                      اسم العميل (بحث سريع + الرصيد الحالي)
                    </th>
                    <th className="py-2.5 px-2.5 text-right w-[135px]">المبلغ</th>
                    <th className="py-2.5 px-2.5 text-right w-[140px]">طريقة الدفع</th>
                    <th className="py-2.5 px-2.5 text-right w-[180px]">المرجع / الشيك</th>
                    <th className="py-2.5 px-2.5 text-right">ملاحظات</th>
                    <th className="py-2.5 px-2.5 text-center w-12">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#2c2d30]">
                  {rows.map((row, idx) => {
                    const selectedCustomer = row.customerId
                      ? customersById.get(row.customerId)
                      : undefined;
                    const isDropdownOpen = openDropdownUid === row.uid;
                    const matchingCustomers = isDropdownOpen
                      ? getFilteredCustomers(row.customerQuery)
                      : [];
                    const isCheque = row.paymentMethod === 'cheque';
                    const hasRowError = errorRowUid === row.uid;
                    const enteredAmount = parsePositiveInputAmount(row.amount);
                    const hasDrawerRisk = Boolean(
                      row.drawerCheck &&
                        (row.drawerCheck.is_high_risk ||
                          row.drawerCheck.bounced_count > 0 ||
                          Boolean(row.drawerCheck.manual_warning))
                    );

                    return (
                      <React.Fragment key={row.uid}>
                        <tr
                          className={`transition-colors ${
                            hasRowError
                              ? 'bg-rose-50/70 dark:bg-rose-950/25'
                              : isCheque
                              ? 'bg-violet-50/25 dark:bg-violet-950/10'
                              : 'hover:bg-slate-50/70 dark:hover:bg-[#232427]'
                          }`}
                        >
                          {/* # */}
                          <td className="py-2 px-2.5 text-center align-top pt-3.5">
                            <span
                              dir="ltr"
                              className="inline-flex items-center justify-center w-6 h-6 rounded-lg text-xs font-black bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]"
                            >
                              {formatInt(idx + 1)}
                            </span>
                          </td>

                          {/* Customer Quick-Search Combobox */}
                          <td className="py-2 px-2 align-top">
                            <div className="relative">
                              <div className="relative">
                                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                  ref={(el) => {
                                    inputRefs.current[`${row.uid}:customer`] = el;
                                  }}
                                  type="text"
                                  value={row.customerQuery}
                                  placeholder="ابحث باسم العميل أو الهاتف..."
                                  onFocus={() => {
                                    setOpenDropdownUid(row.uid);
                                    setHighlightedIdx(0);
                                  }}
                                  onBlur={() => {
                                    setTimeout(() => {
                                      setOpenDropdownUid((cur) =>
                                        cur === row.uid ? null : cur
                                      );
                                    }, 160);
                                  }}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    updateRow(row.uid, {
                                      customerQuery: val,
                                      customerId: ''
                                    });
                                    setOpenDropdownUid(row.uid);
                                    setHighlightedIdx(0);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'ArrowDown') {
                                      e.preventDefault();
                                      setOpenDropdownUid(row.uid);
                                      setHighlightedIdx((prev) =>
                                        matchingCustomers.length > 0
                                          ? (prev + 1) % matchingCustomers.length
                                          : 0
                                      );
                                    } else if (e.key === 'ArrowUp') {
                                      e.preventDefault();
                                      setOpenDropdownUid(row.uid);
                                      setHighlightedIdx((prev) =>
                                        matchingCustomers.length > 0
                                          ? (prev - 1 + matchingCustomers.length) %
                                            matchingCustomers.length
                                          : 0
                                      );
                                    } else if (e.key === 'Enter') {
                                      e.preventDefault();
                                      if (row.customerId) {
                                        setOpenDropdownUid(null);
                                        focusCell(row.uid, 'amount');
                                      } else if (matchingCustomers.length > 0) {
                                        const picked =
                                          matchingCustomers[highlightedIdx] ||
                                          matchingCustomers[0];
                                        if (picked) {
                                          selectCustomerForRow(row.uid, picked);
                                        }
                                      }
                                    } else if (e.key === 'Escape') {
                                      setOpenDropdownUid(null);
                                    }
                                  }}
                                  className={`w-full pr-8 pl-7 py-2 rounded-xl text-xs font-bold border transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500/40 ${
                                    selectedCustomer
                                      ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-700/70 text-slate-900 dark:text-[#e3e3e3]'
                                      : 'bg-slate-50 dark:bg-[#131314] border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3]'
                                  }`}
                                />
                                {row.customerQuery && (
                                  <button
                                    type="button"
                                    tabIndex={-1}
                                    onClick={() => {
                                      updateRow(row.uid, {
                                        customerId: '',
                                        customerQuery: ''
                                      });
                                      focusCell(row.uid, 'customer');
                                    }}
                                    className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>

                              {/* Selected Customer Balance Badge */}
                              {selectedCustomer && (
                                <div className="mt-1 flex items-center justify-between gap-2 text-[11px] px-1">
                                  <span
                                    className={`font-black ${
                                      selectedCustomer.current_balance > 0
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : selectedCustomer.current_balance < 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-slate-500 dark:text-[#9aa0a6]'
                                    }`}
                                  >
                                    الرصيد:{' '}
                                    <span dir="ltr">
                                      {formatMoney(selectedCustomer.current_balance)}
                                    </span>
                                  </span>
                                  {enteredAmount > 0 && (
                                    <span className="text-slate-500 dark:text-[#9aa0a6] font-semibold">
                                      بعد الدفع:{' '}
                                      <strong dir="ltr" className="text-slate-800 dark:text-[#e3e3e3]">
                                        {formatMoney(
                                          selectedCustomer.current_balance - enteredAmount
                                        )}
                                      </strong>
                                    </span>
                                  )}
                                </div>
                              )}

                              {/* Dropdown Options */}
                              {isDropdownOpen && (
                                <div className="absolute z-40 right-0 left-0 mt-1 max-h-60 overflow-y-auto rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-xl py-1">
                                  {matchingCustomers.length === 0 ? (
                                    <div className="px-3 py-3 text-center text-xs text-slate-500 dark:text-[#9aa0a6]">
                                      لا يوجد عميل مطابق
                                    </div>
                                  ) : (
                                    matchingCustomers.map((c, cIdx) => {
                                      const active = cIdx === highlightedIdx;
                                      return (
                                        <button
                                          key={c.id}
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            selectCustomerForRow(row.uid, c);
                                          }}
                                          onMouseEnter={() => setHighlightedIdx(cIdx)}
                                          className={`w-full px-3 py-2 text-right flex items-center justify-between gap-2 text-xs transition-colors ${
                                            active
                                              ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200'
                                              : 'text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#28292c]'
                                          }`}
                                        >
                                          <div className="min-w-0">
                                            <div className="font-black truncate">{c.name}</div>
                                            {c.phone && (
                                              <div
                                                dir="ltr"
                                                className="text-[10px] text-slate-500 dark:text-[#9aa0a6] text-right"
                                              >
                                                {toLatinDigits(c.phone)}
                                              </div>
                                            )}
                                          </div>
                                          <span
                                            dir="ltr"
                                            className={`shrink-0 px-2 py-0.5 rounded-lg text-[11px] font-black border ${
                                              c.current_balance > 0
                                                ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
                                                : c.current_balance < 0
                                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                                : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                                            }`}
                                          >
                                            {formatMoney(c.current_balance)}
                                          </span>
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                              )}
                            </div>
                          </td>

                          {/* Amount */}
                          <td className="py-2 px-2 align-top">
                            <input
                              ref={(el) => {
                                inputRefs.current[`${row.uid}:amount`] = el;
                              }}
                              type="text"
                              inputMode="decimal"
                              dir="ltr"
                              value={row.amount}
                              placeholder="0.00"
                              onChange={(e) => {
                                const v = toLatinDigits(e.target.value).replace(/[^0-9.]/g, '');
                                updateRow(row.uid, { amount: v });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  focusCell(row.uid, 'method');
                                }
                              }}
                              className="w-full px-3 py-2 rounded-xl text-sm font-black text-left bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 tabular-nums"
                            />
                          </td>

                          {/* Payment Method */}
                          <td className="py-2 px-2 align-top">
                            <select
                              ref={(el) => {
                                inputRefs.current[`${row.uid}:method`] = el;
                              }}
                              value={row.paymentMethod}
                              onChange={(e) =>
                                handleMethodChange(
                                  row.uid,
                                  e.target.value as CustomerPaymentMethod
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  if (row.paymentMethod === 'cheque') {
                                    focusCell(row.uid, 'drawerName');
                                  } else {
                                    focusCell(row.uid, 'reference');
                                  }
                                }
                              }}
                              className="w-full px-2.5 py-2 rounded-xl text-xs font-black bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                            >
                              <option value="cash">نقدي</option>
                              <option value="bank_transfer">تحويل بنكي</option>
                              <option value="cheque">شيك (ربط بالمحفظة)</option>
                              <option value="other">أخرى</option>
                            </select>
                          </td>

                          {/* Reference / Cheque Indicator */}
                          <td className="py-2 px-2 align-top">
                            {isCheque ? (
                              <div className="px-2.5 py-2 rounded-xl text-[11px] font-black bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 flex items-center gap-1.5">
                                <CreditCard className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate">
                                  {row.chequeNumber
                                    ? `شيك #${toLatinDigits(row.chequeNumber)}`
                                    : 'أدخل بيانات الشيك أدناه'}
                                </span>
                              </div>
                            ) : (
                              <input
                                ref={(el) => {
                                  inputRefs.current[`${row.uid}:reference`] = el;
                                }}
                                type="text"
                                dir="ltr"
                                value={row.referenceNumber}
                                placeholder={
                                  row.paymentMethod === 'bank_transfer'
                                    ? 'رقم التحويل...'
                                    : 'رقم مرجع (اختياري)'
                                }
                                onChange={(e) =>
                                  updateRow(row.uid, {
                                    referenceNumber: toLatinDigits(e.target.value)
                                  })
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    focusCell(row.uid, 'notes');
                                  }
                                }}
                                className="w-full px-2.5 py-2 rounded-xl text-xs font-semibold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                              />
                            )}
                          </td>

                          {/* Notes */}
                          <td className="py-2 px-2 align-top">
                            <input
                              ref={(el) => {
                                inputRefs.current[`${row.uid}:notes`] = el;
                              }}
                              type="text"
                              value={row.notes}
                              placeholder="ملاحظة السطر (Enter للسطر التالي)"
                              onChange={(e) => updateRow(row.uid, { notes: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  advanceToNextRow(idx);
                                }
                              }}
                              className="w-full px-2.5 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                            />
                          </td>

                          {/* Delete Row */}
                          <td className="py-2 px-2 text-center align-top pt-2.5">
                            <button
                              type="button"
                              tabIndex={-1}
                              onClick={() => removeRow(row.uid)}
                              title="حذف السطر"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>

                        {/* Compact Inline Cheque Wallet Strip when paymentMethod === 'cheque' */}
                        {isCheque && (
                          <tr className="bg-violet-50/50 dark:bg-violet-950/20">
                            <td />
                            <td colSpan={6} className="pb-3 pt-1 px-2">
                              <div className="rounded-xl border border-violet-200 dark:border-violet-800/60 bg-white dark:bg-[#18191b] p-3 space-y-2.5">
                                <div className="flex items-center justify-between gap-2 text-[11px] font-black text-violet-700 dark:text-violet-300">
                                  <span className="inline-flex items-center gap-1.5">
                                    <CreditCard className="w-3.5 h-3.5" />
                                    بيانات الشيك — سيُضاف تلقائياً إلى محفظة الشيكات بدون خصم مزدوج
                                  </span>
                                  {row.drawerCheckLoading && (
                                    <span className="inline-flex items-center gap-1 text-slate-500 dark:text-[#9aa0a6]">
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                      جاري فحص سجل صاحب الشيك...
                                    </span>
                                  )}
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                                  <div>
                                    <label className="block text-[10px] font-black text-slate-600 dark:text-[#c4c7c5] mb-1">
                                      اسم صاحب الشيك (الساحب) *
                                    </label>
                                    <input
                                      ref={(el) => {
                                        inputRefs.current[`${row.uid}:drawerName`] = el;
                                      }}
                                      type="text"
                                      value={row.drawerName}
                                      placeholder="الاسم المكتوب على الشيك..."
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        updateRow(row.uid, { drawerName: val });
                                        scheduleDrawerCheck(row.uid, val);
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          focusCell(row.uid, 'chequeNumber');
                                        }
                                      }}
                                      className={`w-full px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-50 dark:bg-[#131314] border focus:outline-none focus:ring-2 ${
                                        hasDrawerRisk
                                          ? 'border-rose-400 dark:border-rose-600 focus:ring-rose-500/30 text-rose-900 dark:text-rose-200'
                                          : 'border-slate-200 dark:border-[#3c4043] focus:ring-violet-500/30 text-slate-900 dark:text-[#e3e3e3]'
                                      }`}
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-black text-slate-600 dark:text-[#c4c7c5] mb-1">
                                      رقم الشيك *
                                    </label>
                                    <input
                                      ref={(el) => {
                                        inputRefs.current[`${row.uid}:chequeNumber`] = el;
                                      }}
                                      type="text"
                                      dir="ltr"
                                      value={row.chequeNumber}
                                      placeholder="CHQ-10025"
                                      onChange={(e) =>
                                        updateRow(row.uid, {
                                          chequeNumber: toLatinDigits(e.target.value)
                                        })
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          focusCell(row.uid, 'bankName');
                                        }
                                      }}
                                      className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                                    />
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-black text-slate-600 dark:text-[#c4c7c5] mb-1">
                                      اسم البنك <span className="font-normal text-slate-400">(اختياري)</span>
                                    </label>
                                    <div className="relative">
                                      <Building2 className="w-3.5 h-3.5 text-slate-400 absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                                      <input
                                        ref={(el) => {
                                          inputRefs.current[`${row.uid}:bankName`] = el;
                                        }}
                                        type="text"
                                        value={row.bankName}
                                        placeholder="مثال: البنك الأهلي / CIB"
                                        onChange={(e) =>
                                          updateRow(row.uid, { bankName: e.target.value })
                                        }
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            focusCell(row.uid, 'dueDate');
                                          }
                                        }}
                                        className="w-full pr-7 pl-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                                      />
                                    </div>
                                  </div>

                                  <div>
                                    <label className="block text-[10px] font-black text-slate-600 dark:text-[#c4c7c5] mb-1">
                                      تاريخ الاستحقاق *
                                    </label>
                                    <input
                                      ref={(el) => {
                                        inputRefs.current[`${row.uid}:dueDate`] = el;
                                      }}
                                      type="date"
                                      dir="ltr"
                                      value={row.dueDate}
                                      onChange={(e) =>
                                        updateRow(row.uid, { dueDate: e.target.value })
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          focusCell(row.uid, 'notes');
                                        }
                                      }}
                                      className="w-full px-2.5 py-1.5 rounded-lg text-xs font-bold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-violet-500/30"
                                    />
                                  </div>
                                </div>

                                {/* Instant Red Risk Warning Banner from check-drawer */}
                                {hasDrawerRisk && row.drawerCheck && (
                                  <div className="rounded-xl bg-rose-50 dark:bg-rose-950/50 border-2 border-rose-400 dark:border-rose-700 px-3 py-2 flex items-start gap-2.5 text-rose-900 dark:text-rose-200">
                                    <AlertOctagon className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                                    <div className="text-xs leading-relaxed">
                                      <span className="font-black">
                                        تحذير فوري على صاحب الشيك «{row.drawerName.trim()}»:
                                      </span>{' '}
                                      {row.drawerCheck.bounced_count > 0 && (
                                        <span>
                                          ارتدّت له{' '}
                                          <strong dir="ltr">
                                            {formatInt(row.drawerCheck.bounced_count)}
                                          </strong>{' '}
                                          شيكات سابقة بإجمالي{' '}
                                          <strong dir="ltr">
                                            {formatMoney(row.drawerCheck.bounced_total_amount)}
                                          </strong>
                                          .{' '}
                                        </span>
                                      )}
                                      {row.drawerCheck.manual_warning && (
                                        <span>
                                          مُدرج في قائمة التحذير اليدوية
                                          {row.drawerCheck.manual_warning.risk_note
                                            ? ` (${row.drawerCheck.manual_warning.risk_note})`
                                            : ''}
                                          .
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Sticky Bottom Reconciliation Summary Bar */}
          <div className="sticky bottom-2 z-30 bg-white/95 dark:bg-[#1e1f20]/95 backdrop-blur-md rounded-2xl border-2 border-emerald-500/40 dark:border-emerald-600/50 shadow-lg px-4 py-3">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 flex-1">
                <div className="rounded-xl bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] px-3 py-2">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    السطور / العملاء
                  </div>
                  <div className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums" dir="ltr">
                    {formatInt(batchSummary.validRowsCount)} / {formatInt(batchSummary.uniqueCustomersCount)}
                  </div>
                </div>

                <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 px-3 py-2">
                  <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                    <Wallet className="w-3 h-3" />
                    إجمالي النقدي
                  </div>
                  <div className="text-sm font-black text-emerald-800 dark:text-emerald-200 tabular-nums" dir="ltr">
                    {formatMoney(batchSummary.cashTotal)}
                  </div>
                </div>

                <div className="rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/50 px-3 py-2">
                  <div className="text-[10px] font-bold text-sky-700 dark:text-sky-300 flex items-center gap-1">
                    <Landmark className="w-3 h-3" />
                    إجمالي التحويلات
                  </div>
                  <div className="text-sm font-black text-sky-800 dark:text-sky-200 tabular-nums" dir="ltr">
                    {formatMoney(batchSummary.bankTotal)}
                  </div>
                </div>

                <div className="rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800/50 px-3 py-2">
                  <div className="text-[10px] font-bold text-violet-700 dark:text-violet-300 flex items-center gap-1">
                    <CreditCard className="w-3 h-3" />
                    إجمالي الشيكات ({formatInt(batchSummary.chequeRowsCount)})
                  </div>
                  <div className="text-sm font-black text-violet-800 dark:text-violet-200 tabular-nums" dir="ltr">
                    {formatMoney(batchSummary.chequeTotal)}
                  </div>
                </div>

                <div className="col-span-2 sm:col-span-1 rounded-xl bg-slate-900 dark:bg-emerald-900/50 border border-slate-900 dark:border-emerald-500/60 px-3 py-2">
                  <div className="text-[10px] font-bold text-slate-300 dark:text-emerald-200">
                    الإجمالي الكلي للكشف
                  </div>
                  <div
                    className="text-base font-black text-white tabular-nums"
                    dir="ltr"
                  >
                    {formatMoney(batchSummary.grandTotal)}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {batchSummary.otherTotal > 0 && (
                  <div className="hidden xl:block text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] px-2">
                    أخرى: <span dir="ltr">{formatMoney(batchSummary.otherTotal)}</span>
                  </div>
                )}
                <button
                  type="button"
                  disabled={submittingBatch || batchSummary.nonEmptyRowsCount === 0}
                  onClick={handleSubmitBatch}
                  className="w-full lg:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-black bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-sm transition-all"
                >
                  {submittingBatch ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  <span>حفظ وترحيل الكل</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB 2: PAYMENTS LOG & COLLECTION BATCHES                           */}
      {/* ================================================================= */}
      {mainTab === 'log' && (
        <div className="space-y-4">
          {/* Sub-tab Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center bg-white dark:bg-[#1e1f20] rounded-xl border border-slate-200 dark:border-[#3c4043] p-1 gap-1">
              <button
                type="button"
                onClick={() => setLogSubTab('all_payments')}
                className={`px-4 py-2 rounded-lg text-xs font-black transition-colors ${
                  logSubTab === 'all_payments'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
                }`}
              >
                كل الدفعات
              </button>
              <button
                type="button"
                onClick={() => setLogSubTab('batches')}
                className={`px-4 py-2 rounded-lg text-xs font-black transition-colors ${
                  logSubTab === 'batches'
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c]'
                }`}
              >
                كشوف التحصيل الجماعية
              </button>
            </div>
          </div>

          {logError && (
            <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 rounded-2xl px-4 py-3 text-sm font-bold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{logError}</span>
            </div>
          )}

          {/* SUB-TAB A: ALL PAYMENTS */}
          {logSubTab === 'all_payments' && (
            <div className="space-y-4">
              {/* Filters Card */}
              <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-1.5 text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
                    <Filter className="w-3.5 h-3.5 text-emerald-600" />
                    تصفية سجل الدفعات
                  </div>
                  {(filterCustomerId ||
                    filterMethod ||
                    filterStatus ||
                    filterDateFrom ||
                    filterDateTo ||
                    filterSearch) && (
                    <button
                      type="button"
                      onClick={() => {
                        setFilterCustomerId('');
                        setFilterMethod('');
                        setFilterStatus('');
                        setFilterDateFrom('');
                        setFilterDateTo('');
                        setFilterSearch('');
                      }}
                      className="text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline"
                    >
                      مسح الفلاتر
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
                  <div className="lg:col-span-2 relative">
                    <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={filterSearch}
                      onChange={(e) => setFilterSearch(e.target.value)}
                      placeholder="بحث برقم الإيصال، العميل، المرجع، المحصّل..."
                      className="w-full pr-9 pl-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    />
                  </div>

                  <select
                    value={filterCustomerId}
                    onChange={(e) => setFilterCustomerId(e.target.value)}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  >
                    <option value="">كل العملاء</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>

                  <select
                    value={filterMethod}
                    onChange={(e) => setFilterMethod(e.target.value)}
                    className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  >
                    <option value="">كل طرق الدفع</option>
                    <option value="cash">نقدي</option>
                    <option value="bank_transfer">تحويل بنكي</option>
                    <option value="cheque">شيك</option>
                    <option value="other">أخرى</option>
                  </select>

                  <input
                    type="date"
                    dir="ltr"
                    value={filterDateFrom}
                    onChange={(e) => setFilterDateFrom(e.target.value)}
                    title="من تاريخ"
                    className="px-3 py-2 rounded-xl text-xs font-bold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />

                  <input
                    type="date"
                    dir="ltr"
                    value={filterDateTo}
                    onChange={(e) => setFilterDateTo(e.target.value)}
                    title="إلى تاريخ"
                    className="px-3 py-2 rounded-xl text-xs font-bold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  />
                </div>
              </div>

              {/* Filtered Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-3">
                  <div className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    عدد الدفعات (الفعّالة)
                  </div>
                  <div className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums" dir="ltr">
                    {formatInt(filteredPaymentsSummary.activeCount)} /{' '}
                    {formatInt(filteredPaymentsSummary.totalCount)}
                  </div>
                </div>
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-emerald-200 dark:border-emerald-800/50 p-3">
                  <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                    إجمالي النقدي
                  </div>
                  <div className="text-lg font-black text-emerald-700 dark:text-emerald-300 tabular-nums" dir="ltr">
                    {formatMoney(filteredPaymentsSummary.cashTotal)}
                  </div>
                </div>
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-sky-200 dark:border-sky-800/50 p-3">
                  <div className="text-[11px] font-bold text-sky-700 dark:text-sky-300">
                    إجمالي التحويلات
                  </div>
                  <div className="text-lg font-black text-sky-700 dark:text-sky-300 tabular-nums" dir="ltr">
                    {formatMoney(filteredPaymentsSummary.bankTotal)}
                  </div>
                </div>
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-violet-200 dark:border-violet-800/50 p-3">
                  <div className="text-[11px] font-bold text-violet-700 dark:text-violet-300">
                    إجمالي الشيكات
                  </div>
                  <div className="text-lg font-black text-violet-700 dark:text-violet-300 tabular-nums" dir="ltr">
                    {formatMoney(filteredPaymentsSummary.chequeTotal)}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1 bg-slate-900 dark:bg-emerald-950/60 rounded-2xl border border-slate-900 dark:border-emerald-700/60 p-3">
                  <div className="text-[11px] font-bold text-slate-300 dark:text-emerald-200">
                    إجمالي التحصيلات الفعّالة
                  </div>
                  <div className="text-lg font-black text-white tabular-nums" dir="ltr">
                    {formatMoney(filteredPaymentsSummary.activeTotal)}
                  </div>
                </div>
              </div>

              {/* Payments Table */}
              <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden">
                {loadingLog ? (
                  <div className="py-14 flex items-center justify-center gap-2 text-sm font-bold text-slate-500 dark:text-[#9aa0a6]">
                    <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                    جاري تحميل سجل الدفعات...
                  </div>
                ) : payments.length === 0 ? (
                  <div className="py-14 text-center text-sm font-bold text-slate-500 dark:text-[#9aa0a6]">
                    لا توجد دفعات مطابقة لمعايير التصفية الحالية.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[880px] border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-[#18191b] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#9aa0a6]">
                          <th className="py-3 px-3 text-center">رقم الإيصال</th>
                          <th className="py-3 px-3 text-center">التاريخ</th>
                          <th className="py-3 px-3 text-right">العميل</th>
                          <th className="py-3 px-3 text-center">المبلغ</th>
                          <th className="py-3 px-3 text-center">الطريقة</th>
                          <th className="py-3 px-3 text-right">المرجع / الشيك</th>
                          <th className="py-3 px-3 text-center">كشف التحصيل</th>
                          <th className="py-3 px-3 text-right">ملاحظات</th>
                          <th className="py-3 px-3 text-center">الحالة</th>
                          {canCancel && !isClosedSeason && (
                            <th className="py-3 px-3 text-center">إجراء</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-[#2c2d30]">
                        {payments.map((p) => {
                          const methodInfo = METHOD_META[p.payment_method] || METHOD_META.other;
                          const isCancelled = p.status === 'cancelled';
                          return (
                            <tr
                              key={p.id}
                              className={`transition-colors ${
                                isCancelled
                                  ? 'bg-slate-50/70 dark:bg-[#17181a] opacity-65'
                                  : 'hover:bg-slate-50 dark:hover:bg-[#232427]'
                              }`}
                            >
                              <td className="py-2.5 px-3 text-center font-black tabular-nums text-slate-800 dark:text-[#e3e3e3]" dir="ltr">
                                #{formatInt(p.payment_number)}
                              </td>
                              <td className="py-2.5 px-3 text-center font-semibold tabular-nums text-slate-600 dark:text-[#c4c7c5]" dir="ltr">
                                {toLatinDigits(p.payment_date || '—')}
                              </td>
                              <td className="py-2.5 px-3 font-black text-slate-900 dark:text-[#e3e3e3]">
                                {p.customer_name}
                              </td>
                              <td
                                dir="ltr"
                                className={`py-2.5 px-3 text-center font-black tabular-nums text-sm ${
                                  isCancelled
                                    ? 'line-through text-slate-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {formatMoney(p.amount)}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                <span
                                  className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-black border ${methodInfo.badgeCls}`}
                                >
                                  {p.payment_method_label || methodInfo.label}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 text-slate-700 dark:text-[#c4c7c5]">
                                {p.cheque_id ? (
                                  <div className="space-y-0.5">
                                    <div className="font-black text-violet-700 dark:text-violet-300" dir="ltr">
                                      #{toLatinDigits(p.cheque_number || p.reference_number)}
                                    </div>
                                    <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                      {p.cheque_drawer_name}
                                      {p.cheque_due_date
                                        ? ` • استحقاق ${toLatinDigits(p.cheque_due_date)}`
                                        : ''}
                                    </div>
                                  </div>
                                ) : p.reference_number ? (
                                  <span dir="ltr" className="font-bold">
                                    {toLatinDigits(p.reference_number)}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {p.collection_batch_id && p.collection_batch_number ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleOpenBatchById(p.collection_batch_id as string)
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
                                    dir="ltr"
                                  >
                                    #{formatInt(p.collection_batch_number)}
                                  </button>
                                ) : (
                                  <span className="text-slate-400">فردية</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600 dark:text-[#9aa0a6] max-w-[200px] truncate" title={p.notes}>
                                {p.notes || '—'}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {isCancelled ? (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                                    ملغاة
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                                    فعّالة
                                  </span>
                                )}
                              </td>
                              {canCancel && !isClosedSeason && (
                                <td className="py-2.5 px-3 text-center">
                                  {!isCancelled ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setCancelTarget(p);
                                        setCancelReason('');
                                      }}
                                      title="إلغاء الدفعة"
                                      className="p-1.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                                    >
                                      <Ban className="w-3.5 h-3.5" />
                                    </button>
                                  ) : (
                                    <span className="text-slate-400">—</span>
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
            </div>
          )}

          {/* SUB-TAB B: COLLECTION BATCHES */}
          {logSubTab === 'batches' && (
            <div className="space-y-4">
              {/* Batch Filters */}
              <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                  <div className="sm:col-span-2 relative">
                    <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={batchSearch}
                      onChange={(e) => setBatchSearch(e.target.value)}
                      placeholder="بحث برقم الكشف، اسم المحصّل، اسم العميل، الملاحظات..."
                      className="w-full pr-9 pl-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                    />
                  </div>
                  <input
                    type="date"
                    dir="ltr"
                    value={batchDateFrom}
                    onChange={(e) => setBatchDateFrom(e.target.value)}
                    title="من تاريخ"
                    className="px-3 py-2 rounded-xl text-xs font-bold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3]"
                  />
                  <input
                    type="date"
                    dir="ltr"
                    value={batchDateTo}
                    onChange={(e) => setBatchDateTo(e.target.value)}
                    title="إلى تاريخ"
                    className="px-3 py-2 rounded-xl text-xs font-bold text-right bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3]"
                  />
                </div>
              </div>

              {/* Batches List */}
              {loadingLog ? (
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] py-14 flex items-center justify-center gap-2 text-sm font-bold text-slate-500 dark:text-[#9aa0a6]">
                  <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
                  جاري تحميل كشوف التحصيل الجماعية...
                </div>
              ) : batches.length === 0 ? (
                <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] py-14 text-center text-sm font-bold text-slate-500 dark:text-[#9aa0a6]">
                  لا توجد كشوف تحصيل جماعية مسجلة في هذا الموسم حتى الآن.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3">
                  {batches.map((b) => (
                    <div
                      key={b.id}
                      className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm hover:border-emerald-300 dark:hover:border-emerald-700/70 transition-colors"
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              dir="ltr"
                              className="px-2.5 py-1 rounded-xl text-xs font-black bg-emerald-600 text-white"
                            >
                              كشف #{formatInt(b.batch_number)}
                            </span>
                            <span
                              dir="ltr"
                              className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]"
                            >
                              {toLatinDigits(b.collection_date)}
                            </span>
                            {b.collector_name && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-bold bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3]">
                                <User className="w-3 h-3 text-slate-500" />
                                {b.collector_name}
                              </span>
                            )}
                            <span className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
                              ({formatInt(b.total_count)} دفعة)
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                            <span className="px-2 py-0.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50">
                              نقدي: <strong dir="ltr">{formatMoney(b.cash_total)}</strong>
                            </span>
                            <span className="px-2 py-0.5 rounded-lg bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800/50">
                              تحويلات: <strong dir="ltr">{formatMoney(b.bank_transfer_total)}</strong>
                            </span>
                            <span className="px-2 py-0.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-800/50">
                              شيكات: <strong dir="ltr">{formatMoney(b.cheque_total)}</strong>
                            </span>
                            {b.other_total > 0 && (
                              <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]">
                                أخرى: <strong dir="ltr">{formatMoney(b.other_total)}</strong>
                              </span>
                            )}
                          </div>

                          {b.notes && (
                            <p className="text-xs text-slate-500 dark:text-[#9aa0a6] truncate">
                              {b.notes}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0 border-t lg:border-t-0 border-slate-100 dark:border-[#2c2d30] pt-3 lg:pt-0">
                          <div className="text-right lg:text-left">
                            <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                              إجمالي الكشف
                            </div>
                            <div
                              dir="ltr"
                              className="text-lg font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums"
                            >
                              {formatMoney(
                                b.cancelled_count > 0 ? b.active_total_amount : b.total_amount
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setSelectedBatchModal(b)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333538] text-slate-800 dark:text-[#e3e3e3] transition-colors"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              التفاصيل
                            </button>
                            <button
                              type="button"
                              onClick={() => handlePrintBatch(b)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              طباعة A4
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* BATCH DETAILS MODAL                                                */}
      {/* ================================================================= */}
      {selectedBatchModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
          onClick={() => setSelectedBatchModal(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
                  تفاصيل كشف التحصيل #{formatInt(selectedBatchModal.batch_number)}
                </h2>
                <div className="text-xs font-semibold text-slate-500 dark:text-[#9aa0a6] mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span dir="ltr">{toLatinDigits(selectedBatchModal.collection_date)}</span>
                  {selectedBatchModal.collector_name && (
                    <span>المحصّل: {selectedBatchModal.collector_name}</span>
                  )}
                  <span>الموسم: {selectedBatchModal.season_name || '—'}</span>
                  <span>سُجّل بواسطة: {selectedBatchModal.created_by_name || 'النظام'}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handlePrintBatch(selectedBatchModal)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white transition-colors"
                >
                  <Printer className="w-4 h-4" />
                  طباعة A4
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedBatchModal(null)}
                  className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-[#28292c]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-4">
              {selectedBatchModal.notes && (
                <div className="rounded-xl bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] px-3.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-[#c4c7c5]">
                  <strong className="text-slate-900 dark:text-[#e3e3e3]">ملاحظة الكشف: </strong>
                  {selectedBatchModal.notes}
                </div>
              )}

              {/* Breakdown Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/50 p-3 text-center">
                  <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                    نقدي ({formatInt(selectedBatchModal.method_counts?.cash || 0)})
                  </div>
                  <div className="text-base font-black text-emerald-800 dark:text-emerald-200 tabular-nums mt-0.5" dir="ltr">
                    {formatMoney(selectedBatchModal.cash_total)}
                  </div>
                </div>
                <div className="rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/50 p-3 text-center">
                  <div className="text-[11px] font-bold text-sky-700 dark:text-sky-300">
                    تحويلات ({formatInt(selectedBatchModal.method_counts?.bank_transfer || 0)})
                  </div>
                  <div className="text-base font-black text-sky-800 dark:text-sky-200 tabular-nums mt-0.5" dir="ltr">
                    {formatMoney(selectedBatchModal.bank_transfer_total)}
                  </div>
                </div>
                <div className="rounded-xl bg-violet-50 dark:bg-violet-950/30 border border-violet-200 dark:border-violet-800/50 p-3 text-center">
                  <div className="text-[11px] font-bold text-violet-700 dark:text-violet-300">
                    شيكات ({formatInt(selectedBatchModal.method_counts?.cheque || 0)})
                  </div>
                  <div className="text-base font-black text-violet-800 dark:text-violet-200 tabular-nums mt-0.5" dir="ltr">
                    {formatMoney(selectedBatchModal.cheque_total)}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-3 text-center">
                  <div className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                    أخرى ({formatInt(selectedBatchModal.method_counts?.other || 0)})
                  </div>
                  <div className="text-base font-black text-slate-800 dark:text-[#e3e3e3] tabular-nums mt-0.5" dir="ltr">
                    {formatMoney(selectedBatchModal.other_total)}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1 rounded-xl bg-slate-900 dark:bg-emerald-900/50 border border-slate-900 dark:border-emerald-600 p-3 text-center">
                  <div className="text-[11px] font-bold text-slate-300 dark:text-emerald-200">
                    الإجمالي ({formatInt(selectedBatchModal.active_count)} فعّالة)
                  </div>
                  <div className="text-base font-black text-white tabular-nums mt-0.5" dir="ltr">
                    {formatMoney(
                      selectedBatchModal.cancelled_count > 0
                        ? selectedBatchModal.active_total_amount
                        : selectedBatchModal.total_amount
                    )}
                  </div>
                </div>
              </div>

              {/* Payments Inside Batch */}
              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-[#3c4043]">
                <table className="w-full min-w-[700px] border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-[#18191b] border-b border-slate-200 dark:border-[#3c4043] text-[11px] font-black text-slate-600 dark:text-[#9aa0a6]">
                      <th className="py-2.5 px-3 text-center">#</th>
                      <th className="py-2.5 px-3 text-center">الإيصال</th>
                      <th className="py-2.5 px-3 text-right">العميل</th>
                      <th className="py-2.5 px-3 text-center">طريقة الدفع</th>
                      <th className="py-2.5 px-3 text-right">المرجع / تفاصيل الشيك</th>
                      <th className="py-2.5 px-3 text-right">ملاحظات</th>
                      <th className="py-2.5 px-3 text-center">المبلغ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#2c2d30]">
                    {(selectedBatchModal.payments || []).map((p, pIdx) => {
                      const methodInfo = METHOD_META[p.payment_method] || METHOD_META.other;
                      const isCancelled = p.status === 'cancelled';
                      return (
                        <tr
                          key={p.id}
                          className={
                            isCancelled ? 'opacity-60 bg-slate-50 dark:bg-[#17181a]' : ''
                          }
                        >
                          <td className="py-2.5 px-3 text-center font-bold" dir="ltr">
                            {formatInt(pIdx + 1)}
                          </td>
                          <td className="py-2.5 px-3 text-center font-black tabular-nums" dir="ltr">
                            #{formatInt(p.payment_number)}
                          </td>
                          <td className="py-2.5 px-3 font-black text-slate-900 dark:text-[#e3e3e3]">
                            {p.customer_name}
                            {isCancelled && (
                              <span className="mr-1.5 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[10px]">
                                ملغاة
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-black border ${methodInfo.badgeCls}`}
                            >
                              {p.payment_method_label || methodInfo.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 dark:text-[#c4c7c5]">
                            {p.cheque_id ? (
                              <div>
                                <div className="font-black text-violet-700 dark:text-violet-300" dir="ltr">
                                  شيك #{toLatinDigits(p.cheque_number || p.reference_number)}
                                </div>
                                <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                                  الساحب: {p.cheque_drawer_name}
                                  {p.cheque_bank_name ? ` • ${p.cheque_bank_name}` : ''}
                                  {p.cheque_due_date
                                    ? ` • استحقاق ${toLatinDigits(p.cheque_due_date)}`
                                    : ''}
                                </div>
                              </div>
                            ) : (
                              <span dir="ltr">{toLatinDigits(p.reference_number || '—')}</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 dark:text-[#9aa0a6]">
                            {p.notes || '—'}
                          </td>
                          <td
                            dir="ltr"
                            className={`py-2.5 px-3 text-center font-black tabular-nums ${
                              isCancelled
                                ? 'line-through text-slate-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            {formatMoney(p.amount)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* CANCEL PAYMENT CONFIRMATION MODAL                                  */}
      {/* ================================================================= */}
      {cancelTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !cancelling && setCancelTarget(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-2xl w-full max-w-md p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 text-rose-700 dark:text-rose-400">
              <Ban className="w-5 h-5" />
              <h3 className="text-base font-black">
                إلغاء الدفعة #{formatInt(cancelTarget.payment_number)}
              </h3>
            </div>
            <p className="text-xs font-semibold text-slate-600 dark:text-[#c4c7c5] leading-relaxed">
              هل أنت متأكد من إلغاء دفعة العميل <strong>{cancelTarget.customer_name}</strong> بمبلغ{' '}
              <strong dir="ltr">{formatMoney(cancelTarget.amount)}</strong>؟ سيتم عكس أثر الدفعة على رصيد العميل مع حفظها كملغاة في السجل.
            </p>
            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1">
                سبب الإلغاء (اختياري)
              </label>
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="مثال: إدخال خاطئ للمبلغ أو العميل"
                className="w-full px-3 py-2 rounded-xl text-xs font-semibold bg-slate-50 dark:bg-[#131314] border border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3]"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3]"
              >
                تراجع
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={handleConfirmCancelPayment}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-black bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-50"
              >
                {cancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                تأكيد الإلغاء
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
