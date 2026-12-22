import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  FolderArchive,
  HardDrive,
  History,
  Loader2,
  Package,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  Wrench,
  X
} from 'lucide-react';
import { api, resolveApiStreamUrl } from '../api/client';
import { useApp } from '../context/AppContext';
import { useModalBackHandler } from '../utils/mobileBackNav';
import type { BackupCenterStatusResponse, BackupSnapshotItem } from '../types';
import { formatLatinDateTime, toLatinDigits } from '../utils/latinDigits';

function formatBytesLatin(bytes: number | null | undefined): string {
  const safe = Math.max(0, Number(bytes || 0));
  if (safe < 1024) return `${toLatinDigits(Math.round(safe))} B`;
  const kb = safe / 1024;
  if (kb < 1024) return `${toLatinDigits(kb.toFixed(1))} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${toLatinDigits(mb.toFixed(1))} MB`;
  const gb = mb / 1024;
  return `${toLatinDigits(gb.toFixed(2))} GB`;
}

function formatGbLatin(bytes: number | null | undefined): string {
  const safe = Math.max(0, Number(bytes || 0));
  const gb = safe / (1024 * 1024 * 1024);
  return `${toLatinDigits(gb.toFixed(gb >= 100 ? 1 : 2))} GB`;
}

function formatSnapshotKind(snapshot: BackupSnapshotItem): { label: string; tone: string } {
  if (snapshot.format === 'full_tar_gz' || snapshot.category === 'bundles') {
    return {
      label: 'حزمة شاملة (.tar.gz)',
      tone: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
    };
  }
  if (snapshot.category === 'pre_restore_safety') {
    return {
      label: 'أمان قبل الاسترجاع',
      tone: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
    };
  }
  if (snapshot.format === 'pg_custom') {
    return {
      label: 'قاعدة بيانات (.dump)',
      tone: 'bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#3c4043]'
    };
  }
  return {
    label: 'قاعدة بيانات (.json.gz)',
    tone: 'bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#3c4043]'
  };
}

function formatRowCountsSummary(rowCounts: BackupSnapshotItem['row_counts']): string {
  if (!rowCounts || typeof rowCounts !== 'object') return '—';
  const parts: string[] = [];
  if (typeof rowCounts.models === 'number') parts.push(`موديلات ${toLatinDigits(rowCounts.models)}`);
  if (typeof rowCounts.fabrics === 'number') parts.push(`أقمشة ${toLatinDigits(rowCounts.fabrics)}`);
  if (typeof rowCounts.accessories === 'number') parts.push(`إكسسوارات ${toLatinDigits(rowCounts.accessories)}`);
  if (typeof rowCounts.invoices === 'number') parts.push(`فواتير ${toLatinDigits(rowCounts.invoices)}`);
  if (typeof rowCounts.users === 'number') parts.push(`مستخدمون ${toLatinDigits(rowCounts.users)}`);
  return parts.length > 0 ? parts.join(' • ') : '—';
}

function triggerNativeBrowserDownload(downloadUrl: string): void {
  const fullUrl = resolveApiStreamUrl(downloadUrl);
  if (!fullUrl) return;
  const a = document.createElement('a');
  a.href = fullUrl;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => a.remove(), 2000);
}

export const BackupRestoreCenterSection: React.FC = () => {
  const { addFlashMessage } = useApp();

  const [statusData, setStatusData] = useState<BackupCenterStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>('');

  const [includeTrash, setIncludeTrash] = useState<boolean>(false);
  const [downloadingKey, setDownloadingKey] = useState<string>('');
  const [creatingSnapshot, setCreatingSnapshot] = useState<boolean>(false);

  const [restoreTarget, setRestoreTarget] = useState<BackupSnapshotItem | null>(null);
  const [copiedCommandKey, setCopiedCommandKey] = useState<string>('');

  useModalBackHandler(Boolean(restoreTarget), () => setRestoreTarget(null));

  const fetchStatus = useCallback(async (silent = false) => {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError('');
    try {
      const data = await api.getBackupCenterStatus();
      setStatusData(data);
    } catch (err: any) {
      setLoadError(err?.message || 'تعذر تحميل حالة مركز النسخ الاحتياطي والاسترجاع.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus(false);
  }, [fetchStatus]);

  const handleDirectDownload = async (
    key: string,
    payload: {
      mode: 'fresh_db' | 'fresh_full_bundle' | 'existing_snapshot';
      filename?: string;
      include_trash?: boolean;
    },
    successNotice: string
  ) => {
    if (downloadingKey) return;
    setDownloadingKey(key);
    try {
      const ticketRes = await api.createBackupDownloadTicket(payload);
      triggerNativeBrowserDownload(ticketRes.download_url);
      addFlashMessage(successNotice, 'success');
      if (payload.mode !== 'existing_snapshot') {
        window.setTimeout(() => {
          fetchStatus(true);
        }, 2500);
      }
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر بدء تحميل النسخة الاحتياطية على جهازك.', 'danger');
    } finally {
      setDownloadingKey('');
    }
  };

  const handleCreateSnapshot = async () => {
    if (creatingSnapshot) return;
    setCreatingSnapshot(true);
    try {
      const res = await api.createBackupSnapshot({
        include_media: false,
        include_trash: false,
        label: 'manual_panel'
      });
      addFlashMessage(
        `تم حفظ نقطة النسخ الاحتياطي على السيرفر بنجاح (${res.snapshot.filename} • ${formatBytesLatin(res.snapshot.size_bytes)})`,
        'success'
      );
      await fetchStatus(true);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ نقطة النسخ الفورية على السيرفر.', 'danger');
    } finally {
      setCreatingSnapshot(false);
    }
  };

  const handleCopyCommand = async (cmd: string, key: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCommandKey(key);
      addFlashMessage('تم نسخ أمر الاسترجاع إلى الحافظة بنجاح', 'success');
      window.setTimeout(() => {
        setCopiedCommandKey((prev) => (prev === key ? '' : prev));
      }, 2500);
    } catch {
      addFlashMessage('تعذر النسخ التلقائي — يمكنك تحديد الأمر ونسخه يدوياً', 'warning');
    }
  };

  const diskTotal = statusData?.disk_usage?.total_bytes || 0;
  const diskUsed = statusData?.disk_usage?.used_bytes || 0;
  const diskFree = statusData?.disk_usage?.free_bytes || 0;
  const diskUsedPercent = diskTotal > 0 ? Math.min(100, Math.max(0, (diskUsed / diskTotal) * 100)) : 0;

  const activeMediaFiles =
    (statusData?.media_stats?.public_files_count || 0) +
    (statusData?.media_stats?.private_files_count || 0);
  const trashFiles = statusData?.media_stats?.trash_files_count || 0;
  const activeMediaBytes =
    statusData?.media_stats?.active_media_bytes ??
    statusData?.media_stats?.total_media_bytes ??
    0;

  const snapshots = statusData?.snapshots || [];
  const latestSnapshot = snapshots[0] || null;
  const scheduleSlots = statusData?.schedule_slots_cairo || [
    '10:00',
    '12:00',
    '14:00',
    '16:00',
    '18:00',
    '00:00'
  ];

  const buildRestoreCommands = (snap: BackupSnapshotItem) => {
    const pathArg = snap.full_path || `${statusData?.backup_root || 'backups'}/${snap.relative_path}`;
    const isBundle = snap.format === 'full_tar_gz' || snap.category === 'bundles';
    if (isBundle) {
      return {
        live: `python manage.py restore_factory_backup --bundle-file "${pathArg}" --restore-media --yes`,
        dryRun: `python manage.py restore_factory_backup --bundle-file "${pathArg}" --dry-run`
      };
    }
    return {
      live: `python manage.py restore_factory_backup --db-file "${pathArg}" --yes`,
      dryRun: `python manage.py restore_factory_backup --db-file "${pathArg}" --dry-run`
    };
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-gray-200 dark:border-[#3c4043] shadow-xs p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] flex items-center justify-center shrink-0">
              <HardDrive className="w-6 h-6 text-indigo-600 dark:text-[#8ab4f8]" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base sm:text-lg font-black text-gray-900 dark:text-[#e3e3e3]">
                  النسخ الاحتياطي والاسترجاع
                </h2>
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-black bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>حصرية لحساب sudo • عدم المسح مفعّل</span>
                </span>
              </div>
              <p className="text-xs text-gray-600 dark:text-[#c4c7c5] mt-1 leading-relaxed">
                بث مباشر للنسخ الاحتياطية إلى جهاز الماك بدون استهلاك الذاكرة (Zero RAM Spikes)، مع حفظ نقاط أمان محلية
                وملفات التحقق <span className="font-mono">SHA-256</span> لكل لقطة.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchStatus(true)}
            disabled={refreshing || loading}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-gray-100 dark:bg-[#28292c] hover:bg-gray-200 dark:hover:bg-[#323438] text-gray-800 dark:text-[#e3e3e3] border border-gray-200 dark:border-[#3c4043] text-xs font-black transition disabled:opacity-60 cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>تحديث الحالة</span>
          </button>
        </div>
      </div>

      {loadError && (
        <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-4 py-3 text-xs font-bold text-rose-700 dark:text-rose-300">
          {loadError}
        </div>
      )}

      {loading && !statusData ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-gray-200 dark:border-[#3c4043] p-12 flex flex-col items-center justify-center gap-3 text-gray-500 dark:text-[#9aa0a6]">
          <Loader2 className="w-7 h-7 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
          <span className="text-xs font-bold">جارٍ قراءة مساحة القرص والنسخ المحفوظة على السيرفر...</span>
        </div>
      ) : (
        <>
          {/* 4 Status KPI Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            {/* KPI 1: Server Free Space */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-gray-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[11px] font-bold text-gray-500 dark:text-[#9aa0a6]">مساحة السيرفر المتاحة</p>
                  <p className="text-lg font-black text-gray-900 dark:text-[#e3e3e3] mt-1 font-mono tabular-nums" dir="ltr">
                    {formatGbLatin(diskFree)}
                  </p>
                </div>
                <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-[#28292c] border border-indigo-200/70 dark:border-[#3c4043] flex items-center justify-center text-indigo-600 dark:text-[#8ab4f8]">
                  <HardDrive className="w-4 h-4" />
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="h-2 rounded-full bg-gray-100 dark:bg-[#28292c] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${
                      diskUsedPercent > 85
                        ? 'bg-rose-500'
                        : diskUsedPercent > 70
                        ? 'bg-amber-500'
                        : 'bg-indigo-600 dark:bg-[#8ab4f8]'
                    }`}
                    style={{ width: `${Math.round(diskUsedPercent)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-semibold text-gray-500 dark:text-[#9aa0a6] tabular-nums">
                  <span>المستخدم: {toLatinDigits(Math.round(diskUsedPercent))}%</span>
                  <span dir="ltr">الإجمالي {formatGbLatin(diskTotal)}</span>
                </div>
              </div>
            </div>

            {/* KPI 2: Media Vault */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-gray-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[11px] font-bold text-gray-500 dark:text-[#9aa0a6]">خزنة الصور والملفات</p>
                  <p className="text-lg font-black text-gray-900 dark:text-[#e3e3e3] mt-1 font-mono tabular-nums" dir="ltr">
                    {formatBytesLatin(activeMediaBytes)}
                  </p>
                </div>
                <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/70 dark:border-emerald-800/60 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                  <FolderArchive className="w-4 h-4" />
                </div>
              </div>
              <div className="space-y-1.5">
                <p className="text-[11px] font-bold text-gray-600 dark:text-[#c4c7c5] tabular-nums">
                  ملفات نشطة: <span className="font-mono">{toLatinDigits(activeMediaFiles)}</span> ملف (
                  {statusData?.active_storage_backend === 'local' ? 'تخزين محلي' : 'تخزين S3 / R2'})
                </p>
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>حماية عدم المسح مفعّلة • _trash: {toLatinDigits(trashFiles)}</span>
                </div>
              </div>
            </div>

            {/* KPI 3: Saved Server Snapshots */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-gray-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[11px] font-bold text-gray-500 dark:text-[#9aa0a6]">النسخ المحفوظة على السيرفر</p>
                  <p className="text-lg font-black text-gray-900 dark:text-[#e3e3e3] mt-1 font-mono tabular-nums">
                    {toLatinDigits(snapshots.length)} <span className="text-xs font-bold">نسخة</span>
                  </p>
                </div>
                <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/60 flex items-center justify-center text-amber-600 dark:text-amber-400">
                  <History className="w-4 h-4" />
                </div>
              </div>
              <div className="text-[11px] font-semibold text-gray-500 dark:text-[#9aa0a6] space-y-0.5">
                <p>آخر نقطة حفظ (توقيت القاهرة):</p>
                <p className="font-mono font-bold text-gray-800 dark:text-[#e3e3e3] tabular-nums" dir="ltr">
                  {latestSnapshot
                    ? formatLatinDateTime(latestSnapshot.created_at, {
                        timeZone: 'Africa/Cairo',
                        year: 'numeric',
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit'
                      })
                    : 'لا توجد نسخ محفوظة بعد'}
                </p>
              </div>
            </div>

            {/* KPI 4: Google Drive Sync */}
            <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-gray-200 dark:border-[#3c4043] p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-bold text-gray-500 dark:text-[#9aa0a6]">
                    مزامنة Google Drive ({toLatinDigits(6)} مرات يومياً)
                  </p>
                  {(() => {
                    const sync = statusData?.last_remote_sync;
                    if (!sync) {
                      return (
                        <p className="text-xs font-black text-gray-900 dark:text-[#e3e3e3] mt-1.5 leading-snug">
                          جاهز للربط عند التشغيل على السيرفر المحلي
                        </p>
                      );
                    }
                    if (sync.status === 'offline_pending_retry' || sync.pending_sync) {
                      return (
                        <div className="mt-1.5 space-y-1">
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-black">
                            بانتظار عودة الإنترنت لإعادة المزامنة تلقائياً
                          </span>
                          {(sync.synced_at_cairo || sync.synced_at) && (
                            <p className="text-[10px] font-mono text-gray-500 dark:text-[#9aa0a6] tabular-nums" dir="ltr">
                              آخر رفع: {sync.synced_at_cairo || sync.synced_at}
                            </p>
                          )}
                        </div>
                      );
                    }
                    if (sync.status === 'not_configured') {
                      return (
                        <p className="text-xs font-black text-gray-700 dark:text-[#c4c7c5] mt-1.5 leading-snug">
                          غير مربوط بعد — جاهز لإعداد rclone
                        </p>
                      );
                    }
                    return (
                      <p className="text-xs font-black text-emerald-700 dark:text-emerald-300 mt-1.5 leading-snug font-mono tabular-nums" dir="ltr">
                        {sync.synced_at_cairo || sync.synced_at || 'تمت المزامنة بنجاح'}
                      </p>
                    );
                  })()}
                </div>
                <div className="w-9 h-9 rounded-xl bg-sky-50 dark:bg-[#28292c] border border-sky-200/70 dark:border-[#3c4043] flex items-center justify-center text-sky-600 dark:text-[#8ab4f8] shrink-0">
                  <Cloud className="w-4 h-4" />
                </div>
              </div>
              <div className="flex flex-wrap gap-1" dir="ltr">
                {scheduleSlots.map((slot) => (
                  <span
                    key={slot}
                    className="px-2 py-0.5 rounded-md bg-gray-100 dark:bg-[#28292c] border border-gray-200 dark:border-[#3c4043] text-[10px] font-mono font-bold text-gray-700 dark:text-[#c4c7c5] tabular-nums"
                  >
                    {toLatinDigits(slot)}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* 3 Direct Action Buttons (Mac Direct Streaming via Signed Tickets) */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-gray-200 dark:border-[#3c4043] shadow-xs p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 dark:border-[#3c4043] pb-3.5">
              <div>
                <h3 className="text-sm sm:text-base font-black text-gray-900 dark:text-[#e3e3e3]">
                  التحميل المباشر على الماك ونقاط الحفظ الفورية
                </h3>
                <p className="text-xs text-gray-500 dark:text-[#9aa0a6] mt-0.5">
                  تتم جميع التنزيلات عبر تذكرة بث موقّعة أحادية الاستخدام ({toLatinDigits(180)} ثانية) مباشرة إلى مجلد
                  التنزيلات <span className="font-mono">~/Downloads</span>.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-gray-50 dark:bg-[#28292c] border border-gray-200 dark:border-[#3c4043] text-xs font-bold text-gray-700 dark:text-[#c4c7c5] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeTrash}
                  onChange={(e) => setIncludeTrash(e.target.checked)}
                  className="w-4 h-4 rounded accent-indigo-600 cursor-pointer"
                />
                <span>تضمين أرشيف المحذوفات _trash</span>
              </label>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
              {/* Primary: Fresh DB to Mac */}
              <button
                type="button"
                onClick={() =>
                  handleDirectDownload(
                    'fresh_db',
                    { mode: 'fresh_db' },
                    'بدأ البث المباشر لنسخة قاعدة البيانات إلى جهاز الماك (~/Downloads)'
                  )
                }
                disabled={Boolean(downloadingKey)}
                className="flex items-center justify-center gap-2.5 px-4 py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8] dark:hover:bg-[#aecbfa] text-white dark:text-[#131314] text-xs sm:text-sm font-black shadow-sm transition disabled:opacity-60 cursor-pointer"
              >
                {downloadingKey === 'fresh_db' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <Download className="w-4 h-4 shrink-0" />
                )}
                <span>⬇ تحميل الداتابيز الآن على الماك (.dump)</span>
              </button>

              {/* Emerald/Indigo: Fresh Full Bundle to Mac */}
              <button
                type="button"
                onClick={() =>
                  handleDirectDownload(
                    'fresh_full_bundle',
                    { mode: 'fresh_full_bundle', include_trash: includeTrash },
                    'بدأ البث المباشر للنسخة الشاملة (الداتابيز + الصور .tar.gz) إلى جهاز الماك'
                  )
                }
                disabled={Boolean(downloadingKey)}
                className="flex items-center justify-center gap-2.5 px-4 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-black shadow-sm transition disabled:opacity-60 cursor-pointer"
              >
                {downloadingKey === 'fresh_full_bundle' ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <Package className="w-4 h-4 shrink-0" />
                )}
                <span>📦 تحميل نسخة شاملة على الماك (الداتابيز + الصور .tar.gz)</span>
              </button>

              {/* Secondary Outline: Save Server Snapshot */}
              <button
                type="button"
                onClick={handleCreateSnapshot}
                disabled={creatingSnapshot}
                className="flex items-center justify-center gap-2.5 px-4 py-3.5 rounded-2xl bg-white dark:bg-[#28292c] hover:bg-gray-50 dark:hover:bg-[#323438] text-gray-900 dark:text-[#e3e3e3] border border-gray-300 dark:border-[#3c4043] text-xs sm:text-sm font-black transition disabled:opacity-60 cursor-pointer"
              >
                {creatingSnapshot ? (
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                ) : (
                  <Save className="w-4 h-4 shrink-0" />
                )}
                <span>💾 حفظ نقطة نسخ فورية على السيرفر</span>
              </button>
            </div>
          </div>

          {/* Saved Server Snapshots Table */}
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-gray-200 dark:border-[#3c4043] shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Database className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8]" />
                <h3 className="text-sm font-black text-gray-900 dark:text-[#e3e3e3]">
                  النسخ المحفوظة على السيرفر ({toLatinDigits(snapshots.length)})
                </h3>
              </div>
              <span className="text-[11px] font-mono text-gray-500 dark:text-[#9aa0a6] truncate max-w-full" dir="ltr">
                {statusData?.backup_root}
              </span>
            </div>

            {snapshots.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-black text-gray-700 dark:text-[#e3e3e3]">
                  لا توجد نسخ محفوظة على السيرفر حتى الآن
                </p>
                <p className="text-xs text-gray-500 dark:text-[#9aa0a6]">
                  اضغط على «حفظ نقطة نسخ فورية على السيرفر» لإنشاء أول لقطة موثقة ببصمة SHA-256.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="bg-gray-50 dark:bg-[#28292c] border-b border-gray-200 dark:border-[#3c4043] text-[11px] font-black text-gray-600 dark:text-[#c4c7c5]">
                    <tr>
                      <th className="py-3 px-4 whitespace-nowrap">التاريخ والوقت</th>
                      <th className="py-3 px-4 whitespace-nowrap">النوع</th>
                      <th className="py-3 px-4 whitespace-nowrap">التسمية</th>
                      <th className="py-3 px-4 whitespace-nowrap">الحجم</th>
                      <th className="py-3 px-4 whitespace-nowrap">ملخص الجداول</th>
                      <th className="py-3 px-4 whitespace-nowrap">SHA-256 مختصر</th>
                      <th className="py-3 px-4 whitespace-nowrap text-center">الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-[#3c4043]">
                    {snapshots.map((snap) => {
                      const kind = formatSnapshotKind(snap);
                      const dlKey = `snap:${snap.relative_path}`;
                      return (
                        <tr
                          key={snap.relative_path}
                          className="hover:bg-gray-50/70 dark:hover:bg-[#28292c]/60 transition-colors"
                        >
                          <td className="py-3 px-4 whitespace-nowrap font-mono font-bold text-gray-800 dark:text-[#e3e3e3] tabular-nums" dir="ltr">
                            {formatLatinDateTime(snap.created_at, {
                              timeZone: 'Africa/Cairo',
                              year: 'numeric',
                              month: '2-digit',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black border ${kind.tone}`}
                            >
                              {kind.label}
                            </span>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-bold text-gray-800 dark:text-[#e3e3e3]">{snap.label}</div>
                            <div className="text-[10px] font-mono text-gray-500 dark:text-[#9aa0a6] truncate max-w-[220px]" dir="ltr">
                              {snap.filename}
                            </div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono font-bold text-gray-800 dark:text-[#e3e3e3] tabular-nums" dir="ltr">
                            {formatBytesLatin(snap.size_bytes)}
                          </td>
                          <td className="py-3 px-4 text-[11px] font-semibold text-gray-600 dark:text-[#c4c7c5] min-w-[200px] tabular-nums">
                            {formatRowCountsSummary(snap.row_counts)}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-gray-600 dark:text-[#9aa0a6]" dir="ltr">
                            {snap.sha256 ? `${snap.sha256.slice(0, 12)}…` : '—'}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="flex items-center justify-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  handleDirectDownload(
                                    dlKey,
                                    { mode: 'existing_snapshot', filename: snap.relative_path },
                                    `بدأ البث المباشر للملف ${snap.filename} إلى جهاز الماك`
                                  )
                                }
                                disabled={Boolean(downloadingKey)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-50 dark:bg-[#28292c] hover:bg-indigo-100 dark:hover:bg-[#323438] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#3c4043] text-[11px] font-black transition disabled:opacity-60 cursor-pointer"
                              >
                                {downloadingKey === dlKey ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                                <span>⬇ تحميل للماك</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => setRestoreTarget(snap)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 dark:bg-[#28292c] hover:bg-gray-200 dark:hover:bg-[#323438] text-gray-800 dark:text-[#e3e3e3] border border-gray-200 dark:border-[#3c4043] text-[11px] font-black transition cursor-pointer"
                              >
                                <Wrench className="w-3.5 h-3.5" />
                                <span>🛠 خطوات الاسترجاع</span>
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
        </>
      )}

      {/* Restore Command Helper Modal */}
      {restoreTarget && (() => {
        const cmds = buildRestoreCommands(restoreTarget);
        return (
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
            onClick={() => setRestoreTarget(null)}
          >
            <div
              className="w-full max-w-2xl bg-white dark:bg-[#1e1f20] rounded-3xl border border-gray-200 dark:border-[#3c4043] shadow-2xl overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-5 py-4 border-b border-gray-100 dark:border-[#3c4043] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-[#28292c] border border-indigo-200 dark:border-[#3c4043] flex items-center justify-center text-indigo-600 dark:text-[#8ab4f8] shrink-0">
                    <Terminal className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-sm font-black text-gray-900 dark:text-[#e3e3e3] truncate">
                      خطوات استرجاع النسخة الاحتياطية بأمان
                    </h4>
                    <p className="text-[11px] font-mono text-gray-500 dark:text-[#9aa0a6] truncate" dir="ltr">
                      {restoreTarget.filename}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setRestoreTarget(null)}
                  className="p-2 rounded-xl text-gray-500 dark:text-[#9aa0a6] hover:bg-gray-100 dark:hover:bg-[#28292c] transition cursor-pointer"
                  aria-label="إغلاق"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-5 space-y-4">
                <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 p-3.5 flex items-start gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200 leading-relaxed">
                    حماية تلقائية مدمجة: يقوم هذا الأمر تلقائياً بإنشاء{' '}
                    <span className="font-mono">pre_restore_safety</span> لقاعدة البيانات الحالية قبل تنفيذ الاسترجاع،
                    كما ينقل أي ملفات وسائط مختلفة إلى <span className="font-mono">_trash/pre_restore_.../</span> دون
                    مسح أي ملف نهائياً.
                  </p>
                </div>

                {/* Live Restore Command */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black text-gray-800 dark:text-[#e3e3e3]">
                      1. أمر الاسترجاع الفعلي (انسخ وشغّل داخل مجلد backend):
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyCommand(cmds.live, 'live')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8] dark:hover:bg-[#aecbfa] text-white dark:text-[#131314] text-xs font-black transition cursor-pointer"
                    >
                      {copiedCommandKey === 'live' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>تم النسخ</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>نسخ الأمر</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre
                    dir="ltr"
                    className="p-3.5 rounded-2xl bg-gray-950 dark:bg-[#131314] border border-gray-800 dark:border-[#3c4043] text-[11px] font-mono text-emerald-300 overflow-x-auto whitespace-pre-wrap break-all select-all"
                  >
                    {cmds.live}
                  </pre>
                </div>

                {/* Dry-run verification command */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-gray-600 dark:text-[#c4c7c5]">
                      2. (اختياري) فحص السلامة وبصمة SHA-256 أولاً بدون أي تعديل:
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyCommand(cmds.dryRun, 'dry')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-gray-100 dark:bg-[#28292c] hover:bg-gray-200 dark:hover:bg-[#323438] text-gray-800 dark:text-[#e3e3e3] border border-gray-200 dark:border-[#3c4043] text-[11px] font-black transition cursor-pointer"
                    >
                      {copiedCommandKey === 'dry' ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          <span>تم النسخ</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>نسخ أمر الفحص</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre
                    dir="ltr"
                    className="p-3 rounded-2xl bg-gray-900 dark:bg-[#131314] border border-gray-800 dark:border-[#3c4043] text-[11px] font-mono text-sky-300 overflow-x-auto whitespace-pre-wrap break-all select-all"
                  >
                    {cmds.dryRun}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};
