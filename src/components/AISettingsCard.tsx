import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  Loader2,
  RefreshCw,
  Sparkles,
  Wifi,
  XCircle
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import type { AiStatusResponse, AiTestConnectionResponse } from '../types';
import { toLatinDigits } from '../utils/latinDigits';

const AI_MODEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'gemini-2.5-flash-lite', label: 'gemini-2.5-flash-lite (الافتراضي)' },
  { value: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite' },
  { value: 'gemini-2.5-flash', label: 'gemini-2.5-flash' }
];

export const AISettingsCard: React.FC = () => {
  const { addFlashMessage } = useApp();

  const [statusData, setStatusData] = useState<AiStatusResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>('');
  const [savingToggle, setSavingToggle] = useState<boolean>(false);
  const [savingModel, setSavingModel] = useState<boolean>(false);
  const [testing, setTesting] = useState<boolean>(false);
  const [testResult, setTestResult] = useState<AiTestConnectionResponse | null>(null);

  const loadStatus = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setLoadError('');
    try {
      const data = await api.getAiStatus();
      setStatusData(data);
    } catch (err: any) {
      setLoadError(err?.message || 'تعذر تحميل حالة خدمة الذكاء الاصطناعي.');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  const modelOptions = useMemo(() => {
    const current = (statusData?.model || '').trim();
    if (!current || AI_MODEL_OPTIONS.some((opt) => opt.value === current)) {
      return AI_MODEL_OPTIONS;
    }
    return [...AI_MODEL_OPTIONS, { value: current, label: `${current} (مخصص)` }];
  }, [statusData?.model]);

  const handleToggleEnabled = async () => {
    if (!statusData || savingToggle) return;
    const nextEnabled = !statusData.enabled;
    setSavingToggle(true);
    try {
      const updated = await api.updateAiSettings({ ai_enabled: nextEnabled });
      setStatusData(updated);
      addFlashMessage(
        nextEnabled
          ? 'تم تفعيل ميزات الذكاء الاصطناعي في النظام بنجاح'
          : 'تم تعطيل ميزات الذكاء الاصطناعي مؤقتاً',
        'success'
      );
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحديث حالة الذكاء الاصطناعي.', 'danger');
    } finally {
      setSavingToggle(false);
    }
  };

  const handleModelChange = async (nextModel: string) => {
    if (!statusData || savingModel || nextModel === statusData.model) return;
    setSavingModel(true);
    try {
      const updated = await api.updateAiSettings({ ai_model: nextModel });
      setStatusData(updated);
      setTestResult(null);
      addFlashMessage(`تم تحديث موديل الذكاء الاصطناعي إلى ${nextModel}`, 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ موديل الذكاء الاصطناعي.', 'danger');
    } finally {
      setSavingModel(false);
    }
  };

  const handleTestConnection = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testAiConnection();
      setTestResult(res);
      if (res.ok) {
        addFlashMessage(
          `تم الاتصال بنجاح (${toLatinDigits(res.latency_ms)} ms)`,
          'success'
        );
      } else {
        addFlashMessage(res.message || 'فشل اختبار الاتصال بـ Gemini AI.', 'warning');
      }
      void loadStatus(true);
    } catch (err: any) {
      const msg = err?.message || 'تعذر تنفيذ اختبار الاتصال بخدمة الذكاء الاصطناعي.';
      setTestResult({
        ok: false,
        model: statusData?.model || 'gemini-2.5-flash-lite',
        latency_ms: 0,
        message: msg
      });
      addFlashMessage(msg, 'danger');
    } finally {
      setTesting(false);
    }
  };

  const configured = Boolean(statusData?.configured);
  const enabled = Boolean(statusData?.enabled);
  const stats = statusData?.stats;
  const monthCalls = stats?.month_calls ?? 0;
  const monthSuccessCalls = stats?.month_success_calls ?? 0;
  const successRate =
    monthCalls > 0 ? Math.round((monthSuccessCalls / monthCalls) * 100) : 0;
  const avgLatencyMs = stats?.avg_latency_ms ?? 0;

  return (
    <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs p-4 sm:p-6 space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-[#3c4043] pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 rounded-2xl bg-violet-50 dark:bg-violet-950/40 text-violet-600 dark:text-violet-300 border border-violet-200 dark:border-violet-800/60 shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-[#e3e3e3]">
              الذكاء الاصطناعي (Gemini AI)
            </h3>
            <p className="text-xs text-slate-500 dark:text-[#c4c7c5] mt-0.5">
              إدارة تكامل Google Gemini API للميزات الذكية، اختيار الموديل، واختبار الاتصال من السيرفر.
            </p>
          </div>
        </div>

        {/* Status Badge */}
        <div className="flex items-center gap-2 shrink-0">
          {loading ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] text-xs font-bold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>جارٍ الفحص...</span>
            </span>
          ) : !statusData ? (
            <button
              type="button"
              onClick={() => void loadStatus(false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold hover:bg-slate-200 dark:hover:bg-[#333538] transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          ) : !configured ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-xs font-black">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>المفتاح غير مضاف في السيرفر</span>
            </span>
          ) : enabled ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-xs font-black">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>متصل ومفعل</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] text-xs font-black">
              <span className="w-2 h-2 rounded-full bg-slate-400" />
              <span>معطّل</span>
            </span>
          )}
        </div>
      </div>

      {loadError && (
        <div className="rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 px-4 py-3 text-xs font-bold text-rose-700 dark:text-rose-300">
          {loadError}
        </div>
      )}

      {!loading && statusData && (
        <>
          {/* Missing API Key Hint */}
          {!configured && (
            <div className="rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 px-4 py-3 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <p className="text-xs font-bold text-amber-900 dark:text-amber-200 leading-relaxed">
                مفتاح <code dir="ltr" className="px-1.5 py-0.5 rounded bg-amber-100/80 dark:bg-amber-900/50 font-mono text-[11px]">GEMINI_API_KEY</code> غير مضبوط حالياً: أضف <code dir="ltr" className="px-1.5 py-0.5 rounded bg-amber-100/80 dark:bg-amber-900/50 font-mono text-[11px]">GEMINI_API_KEY</code> في Coolify ثم أعد التشغيل.
              </p>
            </div>
          )}

          {/* Controls Grid: Enable Toggle + Model Selector */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Enable/Disable Toggle */}
            <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-4 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                  تفعيل ميزات الذكاء الاصطناعي
                </div>
                <p className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5] mt-1 leading-relaxed">
                  عند التعطيل تختفي أزرار الذكاء الاصطناعي مؤقتاً عن جميع المستخدمين دون حذف مفتاح السيرفر.
                </p>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="تفعيل أو تعطيل ميزات الذكاء الاصطناعي"
                disabled={savingToggle}
                onClick={handleToggleEnabled}
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-60 ${
                  enabled
                    ? 'bg-emerald-600 dark:bg-emerald-500'
                    : 'bg-slate-300 dark:bg-[#4b4e52]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                    enabled ? '-translate-x-6' : '-translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Model Selector */}
            <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-4 space-y-2">
              <label
                htmlFor="gemini-ai-model-select"
                className="flex items-center justify-between gap-2 text-xs font-black text-slate-900 dark:text-[#e3e3e3]"
              >
                <span className="flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400" />
                  <span>الموديل النشط (Gemini Model)</span>
                </span>
                {savingModel && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-violet-600 dark:text-violet-300">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>جارٍ الحفظ...</span>
                  </span>
                )}
              </label>

              <select
                id="gemini-ai-model-select"
                dir="ltr"
                value={statusData.model}
                disabled={savingModel}
                onChange={(e) => void handleModelChange(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:ring-2 focus:ring-violet-500 dark:focus:ring-violet-400 focus:outline-hidden disabled:opacity-60 cursor-pointer"
              >
                {modelOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Connection Test Action + Result */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl bg-slate-50/70 dark:bg-[#28292c]/70 border border-slate-200/80 dark:border-[#3c4043] p-4">
            <div className="flex items-center gap-3 flex-wrap min-w-0">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testing}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-xs font-black shadow-sm transition cursor-pointer shrink-0"
              >
                {testing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Wifi className="w-4 h-4" />
                )}
                <span>{testing ? 'جارٍ اختبار الاتصال...' : 'اختبار الاتصال'}</span>
              </button>

              {testResult ? (
                <div
                  className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl border text-xs font-bold ${
                    testResult.ok
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200'
                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200'
                  }`}
                >
                  {testResult.ok ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                  )}
                  <span>{testResult.message}</span>
                  {testResult.latency_ms > 0 && (
                    <span
                      dir="ltr"
                      className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-[#1e1f20]/80 border border-current/15 font-mono text-[11px] font-black shrink-0"
                    >
                      {toLatinDigits(testResult.latency_ms)} ms
                    </span>
                  )}
                </div>
              ) : (
                <span className="text-[11px] font-semibold text-slate-500 dark:text-[#c4c7c5]">
                  يرسل طلباً خفيفاً للتأكد من صلاحية المفتاح واستجابة الموديل المحدد.
                </span>
              )}
            </div>
          </div>

          {/* Compact Monthly Usage Stats Bar */}
          {stats && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] px-4 py-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Activity className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8] shrink-0" />
                  <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] truncate">
                    طلبات الشهر الحالي
                  </span>
                </div>
                <span dir="ltr" className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
                  {toLatinDigits(monthCalls)}
                </span>
              </div>

              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] px-4 py-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] truncate">
                    نسبة النجاح
                  </span>
                </div>
                <span dir="ltr" className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
                  {toLatinDigits(successRate)}%
                </span>
              </div>

              <div className="rounded-2xl bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] px-4 py-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Gauge className="w-4 h-4 text-violet-600 dark:text-violet-400 shrink-0" />
                  <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] truncate">
                    متوسط السرعة
                  </span>
                </div>
                <span dir="ltr" className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] font-mono">
                  {toLatinDigits(avgLatencyMs)} ms
                </span>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};
