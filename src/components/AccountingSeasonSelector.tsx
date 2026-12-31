import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CalendarRange,
  Lock,
  CheckCircle2,
  RotateCcw,
  Archive,
  RefreshCw,
  Settings2
} from 'lucide-react';
import { api } from '../api/client';
import { toLatinDigits } from '../utils/latinDigits';
import type { AccountingSeason } from '../types';

export interface AccountingSeasonSelectorProps {
  /** معرف الموسم المختار حالياً (اختياري للتحكم الخارجي) */
  selectedSeasonId?: string;
  /** يُستدعى عند تغيير الموسم المختار أو تحميل الموسم الافتراضي */
  onSelectSeason: (season: AccountingSeason | null) => void;
  /** لفتح شاشة إدارة المواسم مباشرةً (اختياري) */
  onOpenSeasonsPage?: () => void;
  /** عدّاد لإعادة تحميل قائمة المواسم عند الحاجة */
  refreshKey?: number;
}

export const AccountingSeasonSelector: React.FC<AccountingSeasonSelectorProps> = ({
  selectedSeasonId,
  onSelectSeason,
  onOpenSeasonsPage,
  refreshKey = 0
}) => {
  const [seasons, setSeasons] = useState<AccountingSeason[]>([]);
  const [loading, setLoading] = useState(true);
  const [internalId, setInternalId] = useState<string>(selectedSeasonId || '');

  const fetchSeasons = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.getAccountingSeasons();
      const safeList = Array.isArray(list) ? list : [];
      setSeasons(safeList);
    } catch {
      // keep previous seasons if request fails transiently
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSeasons();
  }, [fetchSeasons, refreshKey]);

  useEffect(() => {
    if (selectedSeasonId !== undefined) {
      setInternalId(selectedSeasonId);
    }
  }, [selectedSeasonId]);

  const currentSeason = useMemo(
    () => seasons.find((s) => s.is_current) || seasons.find((s) => s.status === 'open') || seasons[0] || null,
    [seasons]
  );

  const activeSeason = useMemo(() => {
    if (seasons.length === 0) return null;
    const effectiveId = selectedSeasonId || internalId;
    if (effectiveId) {
      const matched = seasons.find(
        (s) => s.id === effectiveId || String(s.db_id ?? '') === effectiveId
      );
      if (matched) return matched;
    }
    return currentSeason;
  }, [seasons, selectedSeasonId, internalId, currentSeason]);

  // إبلاغ المكوّن الأب فور تحديد الموسم النشط
  useEffect(() => {
    if (activeSeason) {
      onSelectSeason(activeSeason);
    }
  }, [activeSeason, onSelectSeason]);

  const handleChange = (nextId: string) => {
    setInternalId(nextId);
    const found = seasons.find((s) => s.id === nextId) || null;
    onSelectSeason(found);
  };

  const handleBackToCurrent = () => {
    if (!currentSeason) return;
    setInternalId(currentSeason.id);
    onSelectSeason(currentSeason);
  };

  const isClosed = activeSeason?.status === 'closed';
  const isViewingNonCurrent = Boolean(
    activeSeason && currentSeason && activeSeason.id !== currentSeason.id
  );

  return (
    <div className="space-y-2.5">
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              isClosed
                ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-700 dark:text-amber-300'
                : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {isClosed ? <Archive className="w-4 h-4" /> : <CalendarRange className="w-4 h-4" />}
          </div>

          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="text-xs font-black text-slate-600 dark:text-[#c4c7c5] whitespace-nowrap">
              الموسم المالي:
            </span>

            <select
              value={activeSeason?.id || ''}
              onChange={(e) => handleChange(e.target.value)}
              disabled={loading && seasons.length === 0}
              aria-label="اختيار الموسم المالي"
              className="min-w-[200px] max-w-full px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-black text-slate-900 dark:text-[#e3e3e3] outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 dark:focus:ring-indigo-900/40 cursor-pointer dark:[&>option]:bg-[#1e1f20] dark:[&>option]:text-[#e3e3e3]"
            >
              {seasons.length === 0 ? (
                <option value="">جاري تحميل المواسم...</option>
              ) : (
                seasons.map((season) => (
                  <option key={season.id} value={season.id}>
                    {season.is_current
                      ? `● ${season.name} (الموسم الحالي)`
                      : season.status === 'closed'
                      ? `🔒 ${season.name} (مُقفل / أرشيف)`
                      : `○ ${season.name} (مفتوح)`}
                  </option>
                ))
              )}
            </select>

            {activeSeason && (
              <div className="flex items-center gap-2 flex-wrap">
                {activeSeason.status === 'closed' ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[11px] font-black">
                    <Lock className="w-3 h-3" />
                    <span>مُقفل للقراءة فقط</span>
                  </span>
                ) : activeSeason.is_current ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>موسم حالي نشط</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-black">
                    <span>موسم مفتوح</span>
                  </span>
                )}

                <span
                  className="text-[11px] font-mono font-bold text-slate-500 dark:text-[#9aa0a6]"
                  dir="ltr"
                >
                  {toLatinDigits(activeSeason.start_date || '—')}
                  {activeSeason.end_date ? ` → ${toLatinDigits(activeSeason.end_date)}` : ' → الآن'}
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          {isViewingNonCurrent && currentSeason && (
            <button
              type="button"
              onClick={handleBackToCurrent}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-black transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>العودة للموسم الحالي</span>
            </button>
          )}
          {onOpenSeasonsPage && (
            <button
              type="button"
              onClick={onOpenSeasonsPage}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[11px] font-bold transition cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>إدارة المواسم</span>
            </button>
          )}
          <button
            type="button"
            onClick={fetchSeasons}
            disabled={loading}
            title="تحديث قائمة المواسم"
            className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-600 dark:text-[#c4c7c5] flex items-center justify-center transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* شريط تنبيه هادئ وواضح عند استعراض موسم مقفل */}
      {isClosed && activeSeason && (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-800/60 bg-amber-50/80 dark:bg-amber-950/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 text-amber-900 dark:text-amber-200">
            <Lock className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
            <p className="text-xs font-black leading-relaxed">
              أنت تستعرض أرشيف موسم {activeSeason.name} — للقراءة فقط
              {activeSeason.closed_at_display && (
                <span className="font-semibold text-amber-700 dark:text-amber-300 mr-2">
                  (تم التقفيل في{' '}
                  <span className="font-mono" dir="ltr">
                    {toLatinDigits(activeSeason.closed_at_display)}
                  </span>
                  )
                </span>
              )}
            </p>
          </div>
          {currentSeason && currentSeason.id !== activeSeason.id && (
            <button
              type="button"
              onClick={handleBackToCurrent}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 text-[11px] font-black transition cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>الانتقال إلى {currentSeason.name}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
