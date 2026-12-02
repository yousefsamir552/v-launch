import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BellRing,
  CheckCircle2,
  Clock,
  ExternalLink,
  Factory,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  Slash,
  Sunrise,
  Timer,
  Users,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import type {
  DashboardAlertActionType,
  ExecutiveAlertItem,
  ExecutiveDashboardPayload,
  ExecutiveDelayedAlert,
  ExecutiveHRPendingAlert,
  ExecutiveLowStockAlert,
  ExecutiveShortageAlert
} from '../types';
import {
  formatLatinDate,
  formatLatinDateTime,
  formatLatinNumber,
  toLatinDigits
} from '../utils/latinDigits';

interface ExecutiveDashboardViewProps {
  onNavigate: (tab: string, modelId?: string) => void;
}

type SectionTab = 'shortages' | 'delayed' | 'low_stock' | 'hr_pending' | 'archived';
type ArchiveSubTab = 'snoozed' | 'dismissed' | 'resolved';

interface ActionModalState {
  item: ExecutiveAlertItem;
  mode: 'resolve' | 'snooze' | 'dismiss';
}

const RESOLVE_PRESET_NOTES = [
  'هنكمل ونعوض العجز',
  'تمت المراجعة والتوجيه للمسؤول',
  'تم التواصل مع الورشة وتأكيد الموعد',
  'تم رفع طلب شراء وتعويض الرصيد'
];

export const ExecutiveDashboardView: React.FC<ExecutiveDashboardViewProps> = ({ onNavigate }) => {
  const { addFlashMessage } = useApp();

  const [data, setData] = useState<ExecutiveDashboardPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  const [activeTab, setActiveTab] = useState<SectionTab>('shortages');
  const [archiveSubTab, setArchiveSubTab] = useState<ArchiveSubTab>('snoozed');
  const [shortageSourceFilter, setShortageSourceFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [actionModal, setActionModal] = useState<ActionModalState | null>(null);
  const [modalNote, setModalNote] = useState<string>('');
  const [snoozeMode, setSnoozeMode] = useState<'days' | 'date'>('days');
  const [snoozeDays, setSnoozeDays] = useState<number>(1);
  const [snoozeCustomDate, setSnoozeCustomDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 2);
    return d.toISOString().slice(0, 10);
  });
  const [submittingKey, setSubmittingKey] = useState<string>('');

  const loadDashboard = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const res = await api.getExecutiveDashboard();
        setData(res);
      } catch (err: any) {
        const msg = err?.message || 'تعذر تحميل بيانات لوحة المتابعة الصباحية.';
        setError(msg);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    loadDashboard(false);
  }, [loadDashboard]);

  const openActionModal = (item: ExecutiveAlertItem, mode: 'resolve' | 'snooze' | 'dismiss') => {
    setActionModal({ item, mode });
    setModalNote(item.action_note || '');
    setSnoozeMode('days');
    setSnoozeDays(1);
  };

  const closeActionModal = () => {
    setActionModal(null);
    setModalNote('');
  };

  const executeAlertAction = async (
    item: ExecutiveAlertItem,
    action: DashboardAlertActionType,
    opts?: {
      note?: string;
      snooze_days?: number;
      snooze_until?: string;
      navigateAfter?: boolean;
    }
  ) => {
    setSubmittingKey(item.alert_key);
    try {
      await api.executiveDashboardAlertAction({
        alert_key: item.alert_key,
        category: item.category,
        action,
        snooze_days: opts?.snooze_days,
        snooze_until: opts?.snooze_until,
        note: opts?.note
      });

      const msgMap: Record<DashboardAlertActionType, string> = {
        resolve: 'تم حفظ قرار الاستكمال وإغلاق التنبيه بنجاح.',
        snooze: 'تم تأجيل التنبيه وسيعود للتذكير تلقائياً في الموعد المحدد.',
        dismiss: 'تم تجاهل التنبيه نهائياً ونقله إلى قسم المؤجلة والمُتجاهلة.',
        reopen: 'تمت إعادة تفعيل التنبيه بنجاح.'
      };
      addFlashMessage(msgMap[action], 'success');
      closeActionModal();

      if (opts?.navigateAfter && item.target_tab) {
        const modelId = 'model_id' in item ? item.model_id : undefined;
        onNavigate(item.target_tab, modelId);
        return;
      }

      await loadDashboard(true);
    } catch (err: any) {
      addFlashMessage(err?.message || 'حدث خطأ أثناء تنفيذ الإجراء على التنبيه.', 'danger');
    } finally {
      setSubmittingKey('');
    }
  };

  const handleConfirmModal = async (navigateAfter = false) => {
    if (!actionModal) return;
    const { item, mode } = actionModal;
    if (mode === 'snooze') {
      if (snoozeMode === 'date') {
        if (!snoozeCustomDate) {
          addFlashMessage('يرجى اختيار تاريخ التذكير أولاً.', 'warning');
          return;
        }
        await executeAlertAction(item, 'snooze', {
          snooze_until: snoozeCustomDate,
          note: modalNote.trim()
        });
      } else {
        await executeAlertAction(item, 'snooze', {
          snooze_days: snoozeDays,
          note: modalNote.trim()
        });
      }
      return;
    }

    if (mode === 'dismiss') {
      await executeAlertAction(item, 'dismiss', { note: modalNote.trim() });
      return;
    }

    await executeAlertAction(item, 'resolve', {
      note: modalNote.trim(),
      navigateAfter
    });
  };

  const normalizedSearch = toLatinDigits(searchQuery).trim().toLowerCase();

  const filteredShortages = useMemo(() => {
    const list = data?.shortages || [];
    return list.filter((it) => {
      if (shortageSourceFilter !== 'all' && it.source !== shortageSourceFilter) return false;
      if (!normalizedSearch) return true;
      return (
        (it.model_code || '').toLowerCase().includes(normalizedSearch) ||
        (it.factory_name || '').toLowerCase().includes(normalizedSearch) ||
        (it.part_label || '').toLowerCase().includes(normalizedSearch) ||
        (it.stage_label || '').toLowerCase().includes(normalizedSearch) ||
        (it.workshop_name || '').toLowerCase().includes(normalizedSearch) ||
        (it.details || '').toLowerCase().includes(normalizedSearch)
      );
    });
  }, [data?.shortages, shortageSourceFilter, normalizedSearch]);

  const filteredDelayed = useMemo(() => {
    const list = data?.delayed_production || [];
    if (!normalizedSearch) return list;
    return list.filter(
      (it) =>
        (it.model_code || '').toLowerCase().includes(normalizedSearch) ||
        (it.factory_name || '').toLowerCase().includes(normalizedSearch) ||
        (it.workshop_name || '').toLowerCase().includes(normalizedSearch) ||
        (it.details || '').toLowerCase().includes(normalizedSearch)
    );
  }, [data?.delayed_production, normalizedSearch]);

  const filteredLowStock = useMemo(() => {
    const list = data?.low_stock || [];
    if (!normalizedSearch) return list;
    return list.filter(
      (it) =>
        (it.item_name || '').toLowerCase().includes(normalizedSearch) ||
        (it.item_code || '').toLowerCase().includes(normalizedSearch) ||
        (it.source_label || '').toLowerCase().includes(normalizedSearch)
    );
  }, [data?.low_stock, normalizedSearch]);

  const filteredHrPending = useMemo(() => {
    const list = data?.hr_pending || [];
    if (!normalizedSearch) return list;
    return list.filter(
      (it) =>
        (it.title || '').toLowerCase().includes(normalizedSearch) ||
        (it.details || '').toLowerCase().includes(normalizedSearch)
    );
  }, [data?.hr_pending, normalizedSearch]);

  const summary = data?.summary;
  const archivedTotal =
    (summary?.snoozed_count || 0) + (summary?.dismissed_count || 0);

  const renderActionBar = (item: ExecutiveAlertItem, allowOpenTarget = true) => {
    const busy = submittingKey === item.alert_key;
    const targetModelId = 'model_id' in item ? item.model_id : undefined;

    return (
      <div className="flex flex-wrap items-center gap-1.5 pt-2.5 mt-2.5 border-t border-slate-100 dark:border-slate-800">
        <button
          type="button"
          disabled={busy}
          onClick={() => openActionModal(item, 'resolve')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black shadow-2xs transition cursor-pointer disabled:opacity-50"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>اتخاذ إجراء / استكمال</span>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => openActionModal(item, 'snooze')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
        >
          <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
          <span>ذكرني بعد...</span>
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => openActionModal(item, 'dismiss')}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-700 dark:hover:text-rose-300 hover:border-rose-200 dark:hover:border-rose-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
        >
          <Slash className="w-3.5 h-3.5" />
          <span>تجاهل نهائياً</span>
        </button>

        {allowOpenTarget && item.target_tab && (
          <button
            type="button"
            onClick={() => onNavigate(item.target_tab, targetModelId)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-bold transition cursor-pointer mr-auto"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>فتح القسم</span>
          </button>
        )}
      </div>
    );
  };

  const renderWokenBadge = (item: ExecutiveAlertItem) => {
    if (!item.woken_up) return null;
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500 text-white text-[10px] font-black shadow-2xs animate-pulse">
        <BellRing className="w-3 h-3" />
        <span>🔔 حان وقت التذكير</span>
      </span>
    );
  };

  const renderShortageCard = (item: ExecutiveShortageAlert) => (
    <div
      key={item.alert_key}
      className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-2xs transition hover:shadow-sm ${
        item.woken_up
          ? 'border-amber-400 ring-2 ring-amber-200/70 dark:ring-amber-500/30'
          : 'border-rose-200/80 dark:border-rose-800/60'
      }`}
    >
      <div className="flex items-start gap-3">
        {item.model_image ? (
          <img
            src={item.model_image}
            alt={item.model_code}
            className="w-16 h-16 rounded-2xl object-cover border border-slate-200 dark:border-slate-800 shrink-0 bg-slate-50 dark:bg-slate-800/70"
          />
        ) : (
          <div className="w-16 h-16 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center text-rose-600 dark:text-rose-400 font-black text-xs shrink-0">
            {item.model_code}
          </div>
        )}

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              <span className="text-sm font-black text-slate-900 dark:text-slate-100 font-mono">
                موديل {toLatinDigits(item.model_code)}
              </span>
              {item.factory_name && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-bold">
                  <Factory className="w-3 h-3 text-slate-500 dark:text-slate-400" />
                  {item.factory_name}
                </span>
              )}
              {item.part_label && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30 text-[10px] font-black">
                  القطعة: {item.part_label}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[10px] font-black">
                {item.stage_label}
              </span>
              {renderWokenBadge(item)}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="px-2.5 py-1 rounded-xl bg-rose-600 text-white text-xs font-black font-mono shadow-2xs">
                عجز: {formatLatinNumber(item.shortage_qty)} قطعة
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-2.5 text-[11px]">
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-800 px-2.5 py-1.5">
              <div className="text-[10px] text-slate-500 dark:text-slate-400 font-bold">المتوقع</div>
              <div className="font-black text-slate-900 dark:text-slate-100 font-mono">
                {formatLatinNumber(item.expected_qty)}
              </div>
            </div>
            <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/60 px-2.5 py-1.5">
              <div className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold">الفعلي السليم</div>
              <div className="font-black text-emerald-800 dark:text-emerald-300 font-mono">
                {formatLatinNumber(item.actual_qty)}
              </div>
            </div>
            <div className="rounded-xl bg-rose-50/80 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 px-2.5 py-1.5">
              <div className="text-[10px] text-rose-700 dark:text-rose-300 font-bold">مقدار العجز</div>
              <div className="font-black text-rose-700 dark:text-rose-300 font-mono">
                {formatLatinNumber(item.shortage_qty)}
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-800 px-2.5 py-1.5 col-span-3 sm:col-span-1">
              <div className="text-[10px] text-slate-500 dark:text-slate-400 font-bold">التاريخ</div>
              <div className="font-bold text-slate-700 dark:text-slate-200 font-mono">
                {formatLatinDate(item.date)}
              </div>
            </div>
          </div>

          {item.action_note && (
            <div className="mt-2 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200 font-bold">
              ملاحظة سابقة: {toLatinDigits(item.action_note)}
            </div>
          )}

          {renderActionBar(item)}
        </div>
      </div>
    </div>
  );

  const renderDelayedCard = (item: ExecutiveDelayedAlert) => (
    <div
      key={item.alert_key}
      className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-2xs transition hover:shadow-sm ${
        item.woken_up
          ? 'border-amber-400 ring-2 ring-amber-200/70 dark:ring-amber-500/30'
          : 'border-amber-200/80 dark:border-amber-800/60'
      }`}
    >
      <div className="flex items-start gap-3">
        {item.model_image ? (
          <img
            src={item.model_image}
            alt={item.model_code}
            className="w-14 h-14 rounded-2xl object-cover border border-slate-200 dark:border-slate-800 shrink-0 bg-slate-50 dark:bg-slate-800/70"
          />
        ) : (
          <div className="w-14 h-14 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center text-amber-700 dark:text-amber-300 font-black text-xs shrink-0">
            {item.model_code}
          </div>
        )}
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-black text-slate-900 dark:text-slate-100 font-mono">
                موديل {toLatinDigits(item.model_code)}
              </span>
              {item.factory_name && (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-bold">
                  {item.factory_name}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                {item.stage_label}
              </span>
              {renderWokenBadge(item)}
            </div>
            <span className="px-2.5 py-1 rounded-xl bg-amber-600 text-white text-xs font-black font-mono">
              متأخر {formatLatinNumber(item.days_delayed)} يوم
            </span>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 font-medium">
            {toLatinDigits(item.details)} — الموعد المتوقع:{' '}
            <strong className="font-mono text-slate-900 dark:text-slate-100">
              {formatLatinDate(item.expected_delivery_date)}
            </strong>
          </p>

          {item.action_note && (
            <div className="mt-2 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200 font-bold">
              ملاحظة سابقة: {toLatinDigits(item.action_note)}
            </div>
          )}

          {renderActionBar(item)}
        </div>
      </div>
    </div>
  );

  const renderLowStockCard = (item: ExecutiveLowStockAlert) => (
    <div
      key={item.alert_key}
      className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-2xs transition hover:shadow-sm ${
        item.woken_up
          ? 'border-amber-400 ring-2 ring-amber-200/70 dark:ring-amber-500/30'
          : 'border-blue-200/80 dark:border-blue-800/60'
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 flex items-center justify-center shrink-0">
          {item.hex_code ? (
            <span
              className="w-7 h-7 rounded-full border-2 border-white dark:border-slate-800 shadow-sm"
              style={{ backgroundColor: item.hex_code }}
            />
          ) : (
            <Package className="w-5 h-5 text-blue-600 dark:text-blue-400" />
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                {toLatinDigits(item.item_name)}
              </span>
              {item.item_code && (
                <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px] font-mono font-bold">
                  {toLatinDigits(item.item_code)}
                </span>
              )}
              <span className="px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60 text-[10px] font-black">
                {item.source_label}
              </span>
              {renderWokenBadge(item)}
            </div>
            <span className="px-2.5 py-1 rounded-xl bg-blue-600 text-white text-xs font-black font-mono">
              المتاح: {formatLatinNumber(item.available_stock)} {item.unit}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs text-slate-600 dark:text-slate-300">
            <span>
              حد الأمان:{' '}
              <strong className="font-mono text-slate-900 dark:text-slate-100">
                {formatLatinNumber(item.min_threshold)} {item.unit}
              </strong>
            </span>
            <span>
              المطلوب للتعويض:{' '}
              <strong className="font-mono text-rose-600 dark:text-rose-400">
                {formatLatinNumber(item.deficit)} {item.unit}
              </strong>
            </span>
          </div>

          {item.action_note && (
            <div className="mt-2 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200 font-bold">
              ملاحظة سابقة: {toLatinDigits(item.action_note)}
            </div>
          )}

          {renderActionBar(item)}
        </div>
      </div>
    </div>
  );

  const renderHrCard = (item: ExecutiveHRPendingAlert) => (
    <div
      key={item.alert_key}
      className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-2xs transition hover:shadow-sm ${
        item.woken_up
          ? 'border-amber-400 ring-2 ring-amber-200/70 dark:ring-amber-500/30'
          : 'border-purple-200/80 dark:border-purple-800/60'
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="w-12 h-12 rounded-2xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60 flex items-center justify-center shrink-0">
          <Users className="w-5 h-5 text-purple-600 dark:text-purple-400" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-black text-slate-900 dark:text-slate-100">
                {toLatinDigits(item.title)}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 text-[10px] font-black">
                {item.source_label}
              </span>
              {renderWokenBadge(item)}
            </div>
            <span className="px-2.5 py-1 rounded-xl bg-purple-600 text-white text-xs font-black font-mono">
              {formatLatinNumber(item.count)} معلّق
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-1.5 font-medium">
            {toLatinDigits(item.details)}
          </p>
          {item.action_note && (
            <div className="mt-2 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200 font-bold">
              ملاحظة سابقة: {toLatinDigits(item.action_note)}
            </div>
          )}
          {renderActionBar(item)}
        </div>
      </div>
    </div>
  );

  const renderArchivedCard = (item: ExecutiveAlertItem) => {
    const busy = submittingKey === item.alert_key;
    return (
      <div
        key={item.alert_key}
        className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-black text-slate-900 dark:text-slate-100">
              {toLatinDigits(item.title)}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10px] font-bold">
              {item.source_label}
            </span>
            {item.state_status === 'snoozed' && item.snooze_until && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold font-mono">
                <Timer className="w-3 h-3" />
                يعود: {formatLatinDateTime(item.snooze_until)}
              </span>
            )}
            {item.state_status === 'dismissed' && (
              <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-black">
                متجاهل نهائياً
              </span>
            )}
            {item.state_status === 'resolved' && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black">
                تم اتخاذ إجراء
              </span>
            )}
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-300">{toLatinDigits(item.details)}</p>
          {item.action_note && (
            <p className="text-[11px] text-slate-800 dark:text-slate-100 font-bold bg-slate-50 dark:bg-slate-800/70 px-2.5 py-1 rounded-lg border border-slate-200/80 dark:border-slate-800 inline-block">
              ملاحظة القرار: {toLatinDigits(item.action_note)}
            </p>
          )}
          <div className="text-[10px] text-slate-400 font-mono">
            {item.updated_by_name ? `بواسطة: ${item.updated_by_name}` : ''}
            {item.updated_at ? ` — ${formatLatinDateTime(item.updated_at)}` : ''}
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => executeAlertAction(item, 'reopen')}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer shrink-0 disabled:opacity-50"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>إعادة تفعيل</span>
        </button>
      </div>
    );
  };

  if (loading && !data) {
    return (
      <div className="p-6 lg:p-10 flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <RefreshCw className="w-8 h-8 text-amber-600 dark:text-amber-400 animate-spin" />
        <p className="text-sm font-black text-slate-700 dark:text-slate-200">
          جارٍ تجهيز لوحة المتابعة الصباحية للإدارة...
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 lg:p-6 max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 lg:p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center shrink-0">
            <Sunrise className="w-6 h-6 text-amber-600 dark:text-amber-400" />
          </div>
          <div>
            <h1 className="text-xl lg:text-2xl font-black tracking-tight text-slate-900 dark:text-slate-100">
              لوحة المتابعة الصباحية للإدارة
            </h1>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
              ملخص حيّ للعجوزات والمتأخرات ونواقص الخامات مع نظام قرارات فوري (استكمال / تذكير / تجاهل)
            </p>
            {data?.generated_at && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1 font-mono font-bold">
                آخر تحديث: {toLatinDigits(data.generated_at)}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => loadDashboard(true)}
          disabled={refreshing}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer self-start md:self-auto disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          <span>تحديث البيانات</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-bold flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadDashboard(false)}
            className="px-3 py-1 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black transition cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      )}

      {/* Auto-wake notification banner */}
      {(summary?.woken_up_count || 0) > 0 && (
        <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800/60 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-amber-950 dark:text-amber-200 text-xs font-black">
            <BellRing className="w-5 h-5 text-amber-600 dark:text-amber-400 animate-bounce shrink-0" />
            <span>
              🔔 حان وقت التذكير: عاد{' '}
              <span className="font-mono px-1.5 py-0.5 rounded-lg bg-amber-500 text-white">
                {formatLatinNumber(summary?.woken_up_count || 0)}
              </span>{' '}
              تنبيه مؤجل تلقائياً إلى القائمة النشطة للمتابعة!
            </span>
          </div>
        </div>
      )}

      {/* Top Quick Counter Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <button
          type="button"
          onClick={() => setActiveTab('shortages')}
          className={`text-start p-4 rounded-2xl border transition cursor-pointer ${
            activeTab === 'shortages'
              ? 'bg-rose-600 text-white border-rose-600 shadow-md'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-rose-200 dark:border-rose-800/60 hover:border-rose-400 dark:hover:border-rose-700'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-xs font-black ${
                activeTab === 'shortages' ? 'text-rose-100' : 'text-rose-700 dark:text-rose-300'
              }`}
            >
              العجوزات النشطة
            </span>
            <AlertTriangle
              className={`w-4 h-4 ${
                activeTab === 'shortages' ? 'text-white' : 'text-rose-600 dark:text-rose-400'
              }`}
            />
          </div>
          <div className="text-2xl font-black font-mono mt-1.5">
            {formatLatinNumber(summary?.shortages_count || 0)}
          </div>
          <div
            className={`text-[11px] font-bold mt-0.5 font-mono ${
              activeTab === 'shortages' ? 'text-rose-100' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            إجمالي {formatLatinNumber(summary?.total_shortage_pieces || 0)} قطعة عجز
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('delayed')}
          className={`text-start p-4 rounded-2xl border transition cursor-pointer ${
            activeTab === 'delayed'
              ? 'bg-amber-500 text-white border-amber-500 shadow-md'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-amber-200 dark:border-amber-800/60 hover:border-amber-400 dark:hover:border-amber-700'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-xs font-black ${
                activeTab === 'delayed' ? 'text-amber-50' : 'text-amber-700 dark:text-amber-300'
              }`}
            >
              متأخرات المطابع والمكن
            </span>
            <Clock
              className={`w-4 h-4 ${
                activeTab === 'delayed' ? 'text-white' : 'text-amber-600 dark:text-amber-400'
              }`}
            />
          </div>
          <div className="text-2xl font-black font-mono mt-1.5">
            {formatLatinNumber(summary?.delayed_production_count || 0)}
          </div>
          <div
            className={`text-[11px] font-bold mt-0.5 ${
              activeTab === 'delayed' ? 'text-amber-50' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            تجاوزت موعد التسليم
          </div>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('low_stock')}
          className={`text-start p-4 rounded-2xl border transition cursor-pointer ${
            activeTab === 'low_stock'
              ? 'bg-blue-600 text-white border-blue-600 shadow-md'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-blue-200 dark:border-blue-800/60 hover:border-blue-400 dark:hover:border-blue-700'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-xs font-black ${
                activeTab === 'low_stock' ? 'text-blue-100' : 'text-blue-700 dark:text-blue-300'
              }`}
            >
              خامات تحت حد الأمان
            </span>
            <Package
              className={`w-4 h-4 ${
                activeTab === 'low_stock' ? 'text-white' : 'text-blue-600 dark:text-blue-400'
              }`}
            />
          </div>
          <div className="text-2xl font-black font-mono mt-1.5">
            {formatLatinNumber(summary?.low_stock_count || 0)}
          </div>
          <div
            className={`text-[11px] font-bold mt-0.5 ${
              activeTab === 'low_stock' ? 'text-blue-100' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            قماش، إكسسوارات، تغليف
          </div>
        </button>

        {summary?.can_view_hr && (
          <button
            type="button"
            onClick={() => setActiveTab('hr_pending')}
            className={`text-start p-4 rounded-2xl border transition cursor-pointer ${
              activeTab === 'hr_pending'
                ? 'bg-purple-600 text-white border-purple-600 shadow-md'
                : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-purple-200 dark:border-purple-800/60 hover:border-purple-400 dark:hover:border-purple-700'
            }`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`text-xs font-black ${
                  activeTab === 'hr_pending' ? 'text-purple-100' : 'text-purple-700 dark:text-purple-300'
                }`}
              >
                معلّقات الموارد البشرية
              </span>
              <Users
                className={`w-4 h-4 ${
                  activeTab === 'hr_pending' ? 'text-white' : 'text-purple-600 dark:text-purple-400'
                }`}
              />
            </div>
            <div className="text-2xl font-black font-mono mt-1.5">
              {formatLatinNumber(summary?.hr_pending_count || 0)}
            </div>
            <div
              className={`text-[11px] font-bold mt-0.5 ${
                activeTab === 'hr_pending' ? 'text-purple-100' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              بصمات، أكواد، نواقص ملفات
            </div>
          </button>
        )}

        <button
          type="button"
          onClick={() => setActiveTab('archived')}
          className={`text-start p-4 rounded-2xl border transition cursor-pointer ${
            activeTab === 'archived'
              ? 'bg-indigo-600 text-white border-indigo-600 shadow-md'
              : 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600'
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-xs font-black ${
                activeTab === 'archived' ? 'text-indigo-100' : 'text-slate-700 dark:text-slate-200'
              }`}
            >
              المؤجلة والمُتجاهلة
            </span>
            <Archive
              className={`w-4 h-4 ${
                activeTab === 'archived' ? 'text-white' : 'text-slate-600 dark:text-slate-300'
              }`}
            />
          </div>
          <div className="text-2xl font-black font-mono mt-1.5">
            {formatLatinNumber(archivedTotal)}
          </div>
          <div
            className={`text-[11px] font-bold mt-0.5 font-mono ${
              activeTab === 'archived' ? 'text-indigo-100' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            مؤجل: {formatLatinNumber(summary?.snoozed_count || 0)} | متجاهل:{' '}
            {formatLatinNumber(summary?.dismissed_count || 0)}
          </div>
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(toLatinDigits(e.target.value))}
            placeholder="بحث بكود الموديل، المصنع، الورشة، أو اسم الخامة..."
            className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-slate-100 dark:placeholder-slate-500 bg-white dark:bg-slate-800/80"
          />
        </div>

        {activeTab === 'shortages' && (
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { key: 'all', label: 'الكل' },
              { key: 'qc', label: 'الفرز والعد' },
              { key: 'print', label: 'المطابع' },
              { key: 'sewing', label: 'ورش المكن' },
              { key: 'dozen', label: 'قسم الدست' }
            ].map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setShortageSourceFilter(opt.key)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer ${
                  shortageSourceFilter === opt.key
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        {activeTab === 'archived' && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setArchiveSubTab('snoozed')}
              className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer font-mono ${
                archiveSubTab === 'snoozed'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              المؤجلة للتذكير ({formatLatinNumber(data?.snoozed_items?.length || 0)})
            </button>
            <button
              type="button"
              onClick={() => setArchiveSubTab('dismissed')}
              className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer font-mono ${
                archiveSubTab === 'dismissed'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              المُتجاهلة نهائياً ({formatLatinNumber(data?.dismissed_items?.length || 0)})
            </button>
            <button
              type="button"
              onClick={() => setArchiveSubTab('resolved')}
              className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer font-mono ${
                archiveSubTab === 'resolved'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              تم اتخاذ إجراء ({formatLatinNumber(data?.resolved_items?.length || 0)})
            </button>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      <div className="space-y-3">
        {activeTab === 'shortages' && (
          <>
            {filteredShortages.length > 0 ? (
              filteredShortages.map(renderShortageCard)
            ) : (
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-emerald-200 dark:border-emerald-800/60 p-10 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  لا توجد عجوزات نشطة حالياً
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  كل الموديلات في الفرز والمطابع والمكن والدست مكتملة أو تمت معالجة تنبيهاتها.
                </p>
              </div>
            )}
          </>
        )}

        {activeTab === 'delayed' && (
          <>
            {filteredDelayed.length > 0 ? (
              filteredDelayed.map(renderDelayedCard)
            ) : (
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-emerald-200 dark:border-emerald-800/60 p-10 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  لا توجد تشغيلات متأخرة في المطابع أو ورش المكن
                </h3>
              </div>
            )}
          </>
        )}

        {activeTab === 'low_stock' && (
          <>
            {filteredLowStock.length > 0 ? (
              filteredLowStock.map(renderLowStockCard)
            ) : (
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-emerald-200 dark:border-emerald-800/60 p-10 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  جميع أرصدة القماش والإكسسوارات والتغليف فوق حد الأمان
                </h3>
              </div>
            )}
          </>
        )}

        {activeTab === 'hr_pending' && summary?.can_view_hr && (
          <>
            {filteredHrPending.length > 0 ? (
              filteredHrPending.map(renderHrCard)
            ) : (
              <div className="bg-white dark:bg-slate-900 rounded-3xl border border-emerald-200 dark:border-emerald-800/60 p-10 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  لا توجد معلّقات موارد بشرية تحتاج قرار المشرف
                </h3>
              </div>
            )}
          </>
        )}

        {activeTab === 'archived' && (
          <>
            {(() => {
              const list =
                archiveSubTab === 'snoozed'
                  ? data?.snoozed_items || []
                  : archiveSubTab === 'dismissed'
                  ? data?.dismissed_items || []
                  : data?.resolved_items || [];
              if (list.length === 0) {
                return (
                  <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2">
                    <Archive className="w-10 h-10 text-slate-400 mx-auto" />
                    <h3 className="text-sm font-black text-slate-700 dark:text-slate-200">
                      لا توجد عناصر في هذه القائمة حالياً
                    </h3>
                  </div>
                );
              }
              return list.map(renderArchivedCard);
            })()}
          </>
        )}
      </div>

      {/* Action Modal (Resolve / Snooze / Dismiss) */}
      {actionModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                {actionModal.mode === 'resolve'
                  ? '✅ اتخاذ إجراء / استكمال التنبيه'
                  : actionModal.mode === 'snooze'
                  ? '⏰ تأجيل وتذكير لاحقاً'
                  : '🚫 تجاهل التنبيه نهائياً'}
              </h3>
              <button
                type="button"
                onClick={closeActionModal}
                className="p-1.5 rounded-xl text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="p-3 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-800 text-xs">
                <div className="font-black text-slate-900 dark:text-slate-100">
                  {toLatinDigits(actionModal.item.title)}
                </div>
                <div className="text-slate-600 dark:text-slate-300 mt-0.5">
                  {toLatinDigits(actionModal.item.details)}
                </div>
              </div>

              {actionModal.mode === 'snooze' && (
                <div className="space-y-2.5">
                  <label className="block text-xs font-black text-slate-700 dark:text-slate-200">
                    متى نذكّرك بهذا التنبيه؟
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { days: 1, label: 'بعد يوم (1)' },
                      { days: 3, label: 'بعد 3 أيام' },
                      { days: 7, label: 'بعد أسبوع (7)' }
                    ].map((opt) => (
                      <button
                        key={opt.days}
                        type="button"
                        onClick={() => {
                          setSnoozeMode('days');
                          setSnoozeDays(opt.days);
                        }}
                        className={`px-3 py-2 rounded-xl text-xs font-black border transition cursor-pointer ${
                          snoozeMode === 'days' && snoozeDays === opt.days
                            ? 'bg-amber-500 text-white border-amber-500'
                            : 'bg-white dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-amber-50 dark:hover:bg-amber-950/50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSnoozeMode('date')}
                      className={`px-3 py-2 rounded-xl text-xs font-black border transition cursor-pointer ${
                        snoozeMode === 'date'
                          ? 'bg-amber-500 text-white border-amber-500'
                          : 'bg-white dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-amber-50 dark:hover:bg-amber-950/50'
                      }`}
                    >
                      تاريخ محدد
                    </button>
                  </div>

                  {snoozeMode === 'date' && (
                    <input
                      type="date"
                      value={snoozeCustomDate}
                      onChange={(e) => setSnoozeCustomDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-amber-400 text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                    />
                  )}
                </div>
              )}

              {actionModal.mode === 'resolve' && (
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    اختيارات سريعة للملاحظة:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {RESOLVE_PRESET_NOTES.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setModalNote(preset)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-bold cursor-pointer"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 dark:text-slate-200 mb-1">
                  ملاحظة القرار (اختيارية)
                </label>
                <textarea
                  rows={2}
                  value={modalNote}
                  onChange={(e) => setModalNote(toLatinDigits(e.target.value))}
                  placeholder={
                    actionModal.mode === 'resolve'
                      ? 'مثال: هنكمل ونعوض العجز أو تمت المراجعة...'
                      : actionModal.mode === 'snooze'
                      ? 'مثال: نتابع مع الورشة بعد الاستلام...'
                      : 'مثال: عجز مقبول وتمت تسويته...'
                  }
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-slate-100 dark:placeholder-slate-500 bg-white dark:bg-slate-800/80"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800/70 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeActionModal}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
              >
                إلغاء
              </button>

              {actionModal.mode === 'resolve' && actionModal.item.target_tab && (
                <button
                  type="button"
                  disabled={Boolean(submittingKey)}
                  onClick={() => handleConfirmModal(true)}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                >
                  حفظ وفتح القسم
                </button>
              )}

              <button
                type="button"
                disabled={Boolean(submittingKey)}
                onClick={() => handleConfirmModal(false)}
                className={`px-4 py-2 rounded-xl text-white text-xs font-black transition cursor-pointer disabled:opacity-50 ${
                  actionModal.mode === 'resolve'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : actionModal.mode === 'snooze'
                    ? 'bg-amber-500 hover:bg-amber-600'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {actionModal.mode === 'resolve'
                  ? 'تأكيد وإغلاق التنبيه'
                  : actionModal.mode === 'snooze'
                  ? 'حفظ التذكير'
                  : 'تأكيد التجاهل النهائي'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
