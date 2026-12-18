import React, { useMemo, useState } from 'react';
import {
  Bell,
  CheckSquare,
  ChevronDown,
  Clock,
  Layers,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  X,
  Zap
} from 'lucide-react';
import {
  ALL_NOTIFICATION_PERMISSION_KEYS,
  NOTIFICATION_PERMISSION_CATEGORIES,
  NotificationPermissionCategoryDef,
  NotificationPermissionKey,
  NotificationPermissionsMap,
  countEnabledNotifications,
  deriveDefaultNotificationsFromRolePerms
} from '../utils/notificationPermissionsCatalog';
import { normalizeArabicSearch } from './PermissionsMatrixEditor';
import { toLatinDigits } from '../utils/latinDigits';

interface NotificationPermissionsMatrixEditorProps {
  value: NotificationPermissionsMap;
  onChange: (next: NotificationPermissionsMap) => void;
  /** Role or user permissions dict used for one-click "⚡ مزامنة تلقائية مع صلاحيات الأقسام المختارة". */
  linkedPermissions?: Record<string, any> | null;
  disabled?: boolean;
  /** Optional subtitle banner (e.g. showing role inheritance state for individual employees). */
  helperNote?: string;
}

const CATEGORY_ICON_MAP: Record<NotificationPermissionCategoryDef['id'], any> = {
  workshop_delays: Clock,
  warehouse_stock: Layers,
  daily_operations: Sparkles,
  governance_tasks: ShieldAlert
};

const CATEGORY_ACCENT_MAP: Record<NotificationPermissionCategoryDef['tone'], string> = {
  amber:
    'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-500/30',
  blue:
    'bg-blue-50 dark:bg-[#8ab4f8]/15 text-blue-700 dark:text-[#8ab4f8] border-blue-200 dark:border-[#8ab4f8]/30',
  emerald:
    'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30',
  rose:
    'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30'
};

export const NotificationPermissionsMatrixEditor: React.FC<
  NotificationPermissionsMatrixEditorProps
> = ({ value, onChange, linkedPermissions, disabled = false, helperNote }) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});

  const totalCount = ALL_NOTIFICATION_PERMISSION_KEYS.length;
  const activeCount = useMemo(() => countEnabledNotifications(value), [value]);

  const normalizedQuery = useMemo(() => normalizeArabicSearch(searchQuery), [searchQuery]);

  const filteredCategories = useMemo(() => {
    if (!normalizedQuery) return NOTIFICATION_PERMISSION_CATEGORIES;
    return NOTIFICATION_PERMISSION_CATEGORIES.map((cat) => {
      const catMatches = normalizeArabicSearch(`${cat.title} ${cat.subtitle}`).includes(
        normalizedQuery
      );
      const items = catMatches
        ? cat.items
        : cat.items.filter((item) =>
            normalizeArabicSearch(`${item.label} ${item.subtitle} ${item.keywords}`).includes(
              normalizedQuery
            )
          );
      return { ...cat, items };
    }).filter((cat) => cat.items.length > 0);
  }, [normalizedQuery]);

  const toggleSingle = (key: NotificationPermissionKey) => {
    if (disabled) return;
    onChange({
      ...value,
      [key]: !value[key]
    });
  };

  const setAll = (enabled: boolean) => {
    if (disabled) return;
    const next = { ...value };
    ALL_NOTIFICATION_PERMISSION_KEYS.forEach((key) => {
      next[key] = enabled;
    });
    onChange(next);
  };

  const setGroup = (keys: NotificationPermissionKey[], enabled: boolean) => {
    if (disabled) return;
    const next = { ...value };
    keys.forEach((key) => {
      next[key] = enabled;
    });
    onChange(next);
  };

  const handleAutoSyncFromPermissions = () => {
    if (disabled) return;
    onChange(deriveDefaultNotificationsFromRolePerms(linkedPermissions || {}));
  };

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="space-y-3.5">
      {/* Top Toolbar: Summary + Quick Actions + Search */}
      <div className="bg-slate-50 dark:bg-[#28292c] rounded-2xl p-3.5 border border-slate-200/80 dark:border-[#3c4043] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="p-1.5 rounded-xl bg-indigo-600/10 dark:bg-[#8ab4f8]/15 text-indigo-600 dark:text-[#8ab4f8] shrink-0">
              <Bell className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                  قنوات الإشعارات والتنبيهات المفعّلة
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black font-mono tabular-nums bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30">
                  {toLatinDigits(activeCount)} / {toLatinDigits(totalCount)}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                تحكّم دقيق في التنبيهات التي تصل في جرس النظام وإشعارات الموبايل (مستقل تماماً عن صلاحيات فتح الشاشات).
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={disabled}
              onClick={() => setAll(true)}
              className="px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold bg-white dark:bg-[#1e1f20] hover:bg-emerald-50 dark:hover:bg-[#323438] text-emerald-700 dark:text-emerald-300 border border-slate-200 dark:border-[#3c4043] transition cursor-pointer disabled:opacity-50"
            >
              تحديد الكل
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => setAll(false)}
              className="px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold bg-white dark:bg-[#1e1f20] hover:bg-rose-50 dark:hover:bg-[#323438] text-rose-700 dark:text-rose-300 border border-slate-200 dark:border-[#3c4043] transition cursor-pointer disabled:opacity-50"
            >
              إلغاء الكل
            </button>
            {linkedPermissions && (
              <button
                type="button"
                disabled={disabled}
                onClick={handleAutoSyncFromPermissions}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-black bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8] dark:hover:bg-[#aecbfa] text-white dark:text-[#131314] shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>⚡ مزامنة تلقائية مع صلاحيات الأقسام المختارة</span>
              </button>
            )}
          </div>
        </div>

        {helperNote && (
          <div className="text-[11px] font-bold text-indigo-700 dark:text-[#8ab4f8] bg-indigo-50/70 dark:bg-[#1e1f20] border border-indigo-200/80 dark:border-[#3c4043] rounded-xl px-3 py-2">
            {helperNote}
          </div>
        )}

        {/* Search Input */}
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="ابحث داخل قنوات الإشعارات (مثال: مطابع، قماش، رقابة، إنتاج يومي)..."
            className="w-full ps-9 pe-8 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-hidden focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] cursor-pointer"
              aria-label="مسح البحث"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 4 Category Groups */}
      {filteredCategories.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] p-6 text-center text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
          لا توجد قنوات إشعارات مطابقة لكلمة البحث.
        </div>
      ) : (
        <div className="space-y-3">
          {filteredCategories.map((cat) => {
            const Icon = CATEGORY_ICON_MAP[cat.id] || Bell;
            const accent = CATEGORY_ACCENT_MAP[cat.tone];
            const catKeys = cat.items.map((i) => i.key);
            const enabledInCat = catKeys.filter((k) => Boolean(value[k])).length;
            const allInCat = enabledInCat === catKeys.length && catKeys.length > 0;
            const isCollapsed = Boolean(collapsedIds[cat.id]) && !normalizedQuery;

            return (
              <div
                key={cat.id}
                className="rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] overflow-hidden shadow-2xs"
              >
                {/* Group Header */}
                <div className="px-3.5 py-2.5 bg-slate-50/80 dark:bg-[#28292c] border-b border-slate-200/80 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => toggleCollapse(cat.id)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-start cursor-pointer"
                  >
                    <span className={`p-1.5 rounded-xl border shrink-0 ${accent}`}>
                      <Icon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                          {cat.title}
                        </h4>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-black font-mono tabular-nums border ${
                            enabledInCat > 0
                              ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30'
                              : 'bg-slate-100 dark:bg-[#323438] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          {toLatinDigits(enabledInCat)} / {toLatinDigits(catKeys.length)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] truncate">
                        {cat.subtitle}
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => setGroup(catKeys, !allInCat)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-extrabold border transition cursor-pointer disabled:opacity-50 ${
                        allInCat
                          ? 'bg-indigo-600 dark:bg-[#8ab4f8] text-white dark:text-[#131314] border-indigo-600 dark:border-[#8ab4f8]'
                          : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
                      }`}
                    >
                      {allInCat ? (
                        <CheckSquare className="w-3.5 h-3.5" />
                      ) : (
                        <Square className="w-3.5 h-3.5" />
                      )}
                      <span>{allInCat ? 'إلغاء المجموعة' : 'تحديد المجموعة'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleCollapse(cat.id)}
                      className="p-1.5 rounded-lg text-slate-400 dark:text-[#9aa0a6] hover:bg-slate-200/70 dark:hover:bg-[#323438] cursor-pointer"
                      aria-label={isCollapsed ? 'توسيع المجموعة' : 'طي المجموعة'}
                    >
                      <ChevronDown
                        className={`w-4 h-4 transition-transform ${isCollapsed ? 'rotate-180' : ''}`}
                      />
                    </button>
                  </div>
                </div>

                {/* Group Items */}
                {!isCollapsed && (
                  <div className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                    {cat.items.map((item) => {
                      const checked = Boolean(value[item.key]);
                      return (
                        <button
                          key={item.key}
                          type="button"
                          disabled={disabled}
                          onClick={() => toggleSingle(item.key)}
                          className={`w-full px-3.5 py-2.5 flex items-start justify-between gap-3 text-start transition cursor-pointer disabled:cursor-not-allowed ${
                            checked
                              ? 'bg-indigo-50/40 dark:bg-[#8ab4f8]/5 hover:bg-indigo-50/70 dark:hover:bg-[#8ab4f8]/10'
                              : 'hover:bg-slate-50 dark:hover:bg-[#28292c]/60'
                          }`}
                        >
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="text-xs font-extrabold text-slate-900 dark:text-[#e3e3e3] leading-snug">
                              {item.label}
                            </div>
                            <div className="text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6] leading-relaxed">
                              {item.subtitle}
                            </div>
                          </div>

                          {/* Pill Toggle Switch */}
                          <span
                            role="switch"
                            aria-checked={checked}
                            className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                              checked
                                ? 'bg-indigo-600 dark:bg-[#8ab4f8] border-indigo-600 dark:border-[#8ab4f8]'
                                : 'bg-slate-200 dark:bg-[#323438] border-slate-300 dark:border-[#3c4043]'
                            }`}
                          >
                            <span
                              className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white dark:bg-[#131314] shadow-xs transition-transform ${
                                checked ? '-translate-x-4' : '-translate-x-0.5'
                              }`}
                            />
                          </span>
                        </button>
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
