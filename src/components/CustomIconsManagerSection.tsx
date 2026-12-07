import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  Loader2,
  Lock,
  Palette,
  RotateCcw,
  Sparkles,
  Upload
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useCustomIcons } from '../context/CustomIconsContext';
import { CUSTOM_ICON_CATEGORIES } from '../utils/customIconCatalog';
import { AppIcon } from './AppIcon';
import { toLatinDigits } from '../utils/latinDigits';

const MAX_SVG_BYTES = 100 * 1024; // 100 KB

export const CustomIconsManagerSection: React.FC = () => {
  const { addFlashMessage, canEditHeaderSettings, canManagePermissions, currentUser } = useApp();
  const { icons, uploadIcon, resetIcon, resetAllIcons } = useCustomIcons();

  const isSudo =
    currentUser?.username?.toLowerCase() === 'sudo' || Boolean(currentUser?.is_sudo);
  const canEdit = isSudo || canEditHeaderSettings() || canManagePermissions();

  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [openCategories, setOpenCategories] = useState<Record<string, boolean>>({
    general: true,
    warehouses: true,
    manufacturing: false,
    admin_tools: false
  });
  const [currentColorDrafts, setCurrentColorDrafts] = useState<Record<string, boolean>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [resettingAll, setResettingAll] = useState<boolean>(false);

  const customizedCount = useMemo(() => Object.keys(icons).length, [icons]);

  const getUseCurrentColor = (iconKey: string): boolean => {
    if (iconKey in currentColorDrafts) {
      return currentColorDrafts[iconKey];
    }
    if (icons[iconKey]) {
      return Boolean(icons[iconKey].use_current_color);
    }
    return true;
  };

  const toggleCategory = (catId: string) => {
    setOpenCategories((prev) => ({ ...prev, [catId]: !prev[catId] }));
  };

  const handleUploadSvg = async (
    iconKey: string,
    label: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !canEdit) return;

    const lowerName = (file.name || '').toLowerCase();
    if (!lowerName.endsWith('.svg') && file.type !== 'image/svg+xml') {
      addFlashMessage('يُسمح فقط برفع ملفات SVG (.svg) مصممة للأيقونات.', 'warning');
      return;
    }
    if (file.size > MAX_SVG_BYTES) {
      addFlashMessage('حجم ملف الأيقونة (SVG) يتجاوز الحد الأقصى المسموح (100 كيلوبايت).', 'warning');
      return;
    }

    setBusyKey(iconKey);
    try {
      const useCurrentColor = getUseCurrentColor(iconKey);
      await uploadIcon(iconKey, file, useCurrentColor);
      addFlashMessage(`تم تخصيص أيقونة «${label}» بنجاح`, 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر رفع ملف الأيقونة (SVG).', 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  const handleResetOne = async (iconKey: string, label: string) => {
    if (!canEdit) return;
    setBusyKey(iconKey);
    try {
      await resetIcon(iconKey);
      addFlashMessage(`تمت استعادة الأيقونة الافتراضية لـ «${label}»`, 'info');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر استعادة الأيقونة الافتراضية.', 'danger');
    } finally {
      setBusyKey(null);
    }
  };

  const handleResetAll = async () => {
    if (!canEdit || customizedCount === 0) return;
    const ok = window.confirm(
      `هل أنت متأكد من استعادة جميع الأيقونات المخصصة (${toLatinDigits(customizedCount)} أيقونة) إلى أيقونات النظام الافتراضية؟`
    );
    if (!ok) return;

    setResettingAll(true);
    try {
      const deleted = await resetAllIcons();
      addFlashMessage(
        `تمت استعادة جميع الأيقونات الافتراضية بنجاح (${toLatinDigits(deleted)} أيقونة)`,
        'success'
      );
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر استعادة الأيقونات الافتراضية.', 'danger');
    } finally {
      setResettingAll(false);
    }
  };

  return (
    <div
      className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/90 dark:border-[#3c4043] shadow-xs overflow-hidden"
      dir="rtl"
    >
      {/* Collapsible Header */}
      <div className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-[#28292c]/60 border-b border-slate-200/80 dark:border-[#3c4043]">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          className="flex items-center gap-3 text-start min-w-0 flex-1 cursor-pointer"
        >
          <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <Palette className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                تخصيص أيقونات الموقع (SVG)
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black bg-indigo-100 dark:bg-[#8ab4f8]/15 text-indigo-800 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30">
                {toLatinDigits(customizedCount)} مخصصة
              </span>
              {!canEdit && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                  <Lock className="w-3 h-3" />
                  للعرض فقط
                </span>
              )}
            </div>
            <p className="text-xs text-slate-600 dark:text-[#c4c7c5] mt-0.5">
              ارفع أيقونات Illustrator بصيغة <code className="font-mono">.svg</code> (حتى 100 KB) مع تعقيم أمني تلقائي وتكيّف فوري مع الوضع الليلي والنهاري.
            </p>
          </div>
          <ChevronDown
            className={`w-5 h-5 text-slate-400 shrink-0 transition-transform duration-200 ${
              isExpanded ? 'rotate-180' : ''
            }`}
          />
        </button>

        {canEdit && customizedCount > 0 && (
          <button
            type="button"
            disabled={resettingAll}
            onClick={handleResetAll}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-black transition cursor-pointer disabled:opacity-50 shrink-0"
          >
            {resettingAll ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RotateCcw className="w-3.5 h-3.5" />
            )}
            <span>استعادة كل الأيقونات الافتراضية</span>
          </button>
        )}
      </div>

      {/* Categorized Body */}
      {isExpanded && (
        <div className="p-4 sm:p-5 space-y-4">
          {CUSTOM_ICON_CATEGORIES.map((category) => {
            const catOpen = Boolean(openCategories[category.id]);
            const catCustomized = category.icons.filter((ic) => Boolean(icons[ic.key])).length;

            return (
              <div
                key={category.id}
                className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/60 dark:bg-[#131314]/60 overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleCategory(category.id)}
                  className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-slate-100/80 dark:hover:bg-[#28292c]/70 transition cursor-pointer text-start"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                        {category.title}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                        {toLatinDigits(category.icons.length)} أيقونة
                      </span>
                      {catCustomized > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black text-emerald-700 dark:text-emerald-300">
                          {toLatinDigits(catCustomized)} مخصصة
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-[#8e918f] mt-0.5">
                      {category.subtitle}
                    </p>
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200 ${
                      catOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {catOpen && (
                  <div className="p-3 pt-1 grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                    {category.icons.map((def) => {
                      const customEntry = icons[def.key];
                      const isCustomized = Boolean(customEntry);
                      const isRowBusy = busyKey === def.key;
                      const useCurrentColor = getUseCurrentColor(def.key);

                      return (
                        <div
                          key={def.key}
                          className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition ${
                            isCustomized
                              ? 'bg-indigo-50/40 dark:bg-[#8ab4f8]/10 border-indigo-200 dark:border-[#8ab4f8]/30'
                              : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          {/* Preview + Label */}
                          <div className="flex items-center gap-3 min-w-0">
                            <div
                              className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] flex items-center justify-center shrink-0"
                              title="معاينة حية بالثيم الحالي"
                            >
                              <AppIcon
                                iconKey={def.key}
                                fallback={def.fallback}
                                className="w-5 h-5"
                              />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                                  {def.label}
                                </span>
                                {isCustomized && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded-full bg-indigo-100 dark:bg-[#8ab4f8]/20 text-indigo-700 dark:text-[#8ab4f8] text-[9px] font-black">
                                    <Sparkles className="w-2.5 h-2.5" />
                                    مخصصة
                                  </span>
                                )}
                              </div>
                              <span className="block text-[10px] font-mono text-slate-400 dark:text-[#8e918f]">
                                {def.key}
                              </span>
                            </div>
                          </div>

                          {/* Controls */}
                          {canEdit && (
                            <div className="flex items-center flex-wrap gap-2 shrink-0">
                              <label
                                className="inline-flex items-center gap-1.5 px-2 py-1.5 rounded-lg bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#c4c7c5] cursor-pointer select-none"
                                title="تحويل ألوان الأيقونة إلى currentColor لتتكيف تلقائياً مع الوضع الليلي والنهاري"
                              >
                                <input
                                  type="checkbox"
                                  checked={useCurrentColor}
                                  onChange={(e) =>
                                    setCurrentColorDrafts((prev) => ({
                                      ...prev,
                                      [def.key]: e.target.checked
                                    }))
                                  }
                                  className="w-3.5 h-3.5 accent-indigo-600 rounded cursor-pointer"
                                />
                                <span>تكييف اللون مع الثيم</span>
                              </label>

                              <label
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-black text-white transition cursor-pointer ${
                                  isRowBusy
                                    ? 'bg-slate-400 dark:bg-slate-600 cursor-wait'
                                    : 'bg-indigo-600 hover:bg-indigo-700'
                                }`}
                              >
                                {isRowBusy ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Upload className="w-3.5 h-3.5" />
                                )}
                                <span>رفع SVG</span>
                                <input
                                  type="file"
                                  accept=".svg,image/svg+xml"
                                  disabled={isRowBusy}
                                  onChange={(e) => handleUploadSvg(def.key, def.label, e)}
                                  className="hidden"
                                />
                              </label>

                              {isCustomized && (
                                <button
                                  type="button"
                                  disabled={isRowBusy}
                                  onClick={() => handleResetOne(def.key, def.label)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                                  title="استعادة الأيقونة الافتراضية"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  <span>استعادة</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
