import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  X,
  CornerDownLeft,
  ArrowUp,
  ArrowDown,
  Shirt,
  Users,
  UserCheck,
  Receipt,
  Layers,
  Sparkles,
  Compass,
  Loader2,
  ShieldCheck
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { GlobalSearchResponse } from '../types';
import { getAuthorizedNavSections } from '../utils/navCatalog';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { ThumbImage } from './ZoomableImage';
import {
  getQuickSearchSecondaryShortcutLabel,
  getQuickSearchShortcutLabel
} from '../utils/keyboardShortcuts';

interface GlobalSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tab: string, modelId?: string) => void;
  onOpenModel: (modelId: string) => boolean;
}

interface SearchActionItem {
  key: string;
  category: 'pages' | 'models' | 'employees' | 'customers' | 'invoices' | 'fabrics' | 'accessories';
  categoryLabel: string;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: string;
  image?: string;
  icon?: any;
  onSelect: () => void;
}

const PAGE_SYNONYMS: Record<string, string[]> = {
  dozens: ['الدست', 'الدَست', 'دستة', 'تعبئة دست', 'تقفيل دست'],
  accounting_invoices: ['الفواتير', 'فاتورة', 'فواتير المبيعات', 'مبيعات'],
  accounting_customers: ['العملاء', 'عميل', 'حسابات العملاء', 'كشف حساب'],
  accounting_payments: ['الدفعات', 'التحصيلات', 'الدفعات والتحصيلات', 'كشف تحصيل', 'دفعة', 'تحصيل', 'محصل', 'دفعات جماعية'],
  accounting_cheques: ['الشيكات', 'شيك', 'شيكات', 'محفظة الشيكات', 'حافظة الشيكات', 'تظهير', 'شيكات مرتدة', 'شيك مرتد'],
  accounting_discounts: ['الخصومات', 'التسويات', 'الخصومات والتسويات', 'كسر موسم', 'جرد بضاعة', 'عيدية', 'عيديات', 'حوافز', 'أثر رجعي', 'محاكاة', 'خصم'],
  accounting_seasons: ['المواسم', 'الموسم', 'تقفيل الموسم', 'ترحيل الأرصدة', 'أرشيف المواسم'],
  hr_payroll: ['المرتبات', 'الرواتب', 'مرتب', 'كشف مرتبات'],
  hr_employees: ['الموظفين', 'الموظفون', 'موظف', 'بصمة'],
  hr_attendance: ['الحضور', 'الانصراف', 'بصمة', 'غياب', 'تأخير'],
  finished_goods: ['المخزن التام', 'مخزن الإنتاج التام', 'مخزن تام', 'الإنتاج التام'],
  warehouse: ['القماش', 'مخزن الأقمشة', 'خامات', 'الأقمشة'],
  accessories_warehouse: ['الإكسسوارات', 'اكسسوارات', 'مخزن الإكسسوارات'],
  design: ['التصميم', 'موديل جديد', 'نسخ موديل'],
  cutting: ['القص', 'فرشة قص'],
  qc: ['الفرز', 'الجودة', 'العد', 'الكنترول'],
  printing: ['المطابع', 'الطباعة', 'التطريز'],
  sewing: ['المكن', 'الخياطة', 'ورش المكن'],
  tasks: ['قائمة المهام', 'المهام', 'مهامي', 'المهام الموكلة', 'المهام الشخصية', 'توكيل', 'لوحة المتابعة', 'الصباحية', 'العجوزات', 'الإدارة'],
  executive_dashboard: ['لوحة المتابعة', 'الصباحية', 'العجوزات', 'الإدارة'],
  reports: ['التقارير', 'تقييم الورش', 'تقييم المطابع', 'مقارنة'],
  settings: ['الإعدادات', 'الصلاحيات', 'المستخدمين', 'دليل البحث', 'الاختصارات'],
  model_costing: ['التكلفة', 'الربحية', 'تكلفة الموديل'],
  unified_model_cards: ['بطاقة الموديل', 'الكروت الشاملة', 'شيت الموديلات']
};

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  isOpen,
  onClose,
  onNavigate,
  onOpenModel
}) => {
  const {
    currentUser,
    hasPermission,
    hasAssemblyPackagingAccess,
    canAccessReadinessStage,
    canManageHR,
    canAccessHRSection,
    canAccessSettings,
    canViewAuditLogs,
    canRollbackModelStage,
    canAccessModelSecondaryRequirements,
    canAccessDozensPacking,
    canAccessFinishedGoodsWarehouse,
    canAccessAccountingCustomers,
    canAccessAccountingInvoices,
    canAccessAccounting,
    canAccessExecutiveDashboard,
    canAccessTasksHub,
    canViewModelCostingProfitability
  } = useApp();

  const [query, setQuery] = useState('');
  const [liveData, setLiveData] = useState<GlobalSearchResponse | null>(null);
  const [isLoadingLive, setIsLoadingLive] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useModalBackHandler(isOpen, onClose);

  const isSudo =
    currentUser?.username?.toLowerCase() === 'sudo' || Boolean(currentUser?.is_sudo);

  const authorizedPages = useMemo(() => {
    if (!currentUser) return [];
    return getAuthorizedNavSections({
      isSudo,
      hasPermission,
      hasAssemblyPackagingAccess,
      canAccessReadinessStage,
      canManageHR,
      canAccessHRSection,
      canAccessSettings,
      canViewAuditLogs,
      canRollbackModelStage,
      canAccessModelSecondaryRequirements,
      canAccessDozensPacking,
      canAccessFinishedGoodsWarehouse,
      canAccessAccountingCustomers,
      canAccessAccountingInvoices,
      canAccessAccounting,
      canAccessExecutiveDashboard,
      canAccessTasksHub,
      canViewModelCostingProfitability
    });
  }, [
    currentUser,
    isSudo,
    hasPermission,
    hasAssemblyPackagingAccess,
    canAccessReadinessStage,
    canManageHR,
    canAccessHRSection,
    canAccessSettings,
    canViewAuditLogs,
    canRollbackModelStage,
    canAccessModelSecondaryRequirements,
    canAccessDozensPacking,
    canAccessFinishedGoodsWarehouse,
    canAccessAccountingCustomers,
    canAccessAccountingInvoices,
    canAccessAccounting,
    canAccessExecutiveDashboard,
    canAccessTasksHub,
    canViewModelCostingProfitability
  ]);

  // Reset & focus on open
  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setLiveData(null);
      setActiveIndex(0);
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [isOpen]);

  // Debounced live backend search (200ms)
  useEffect(() => {
    if (!isOpen) return;
    const clean = toLatinDigits(query).trim();
    if (!clean) {
      setLiveData(null);
      setIsLoadingLive(false);
      return;
    }

    let cancelled = false;
    setIsLoadingLive(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.globalSearch(clean, 8);
        if (!cancelled) {
          setLiveData(res);
        }
      } catch {
        if (!cancelled) {
          setLiveData(null);
        }
      } finally {
        if (!cancelled) {
          setIsLoadingLive(false);
        }
      }
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, isOpen]);

  // Instant 0ms local page filter + live backend results
  const flatItems = useMemo<SearchActionItem[]>(() => {
    const clean = toLatinDigits(query).trim().toLowerCase();
    const out: SearchActionItem[] = [];

    // 1) Instant local pages
    const matchedPages = clean
      ? authorizedPages.filter((p) => {
          const syn = (PAGE_SYNONYMS[p.id] || []).join(' ');
          const haystack = `${p.label} ${p.subtitle} ${p.defaultGroupTitle} ${p.id} ${syn}`.toLowerCase();
          return haystack.includes(clean);
        })
      : authorizedPages.slice(0, 8);

    matchedPages.slice(0, clean ? 8 : 8).forEach((p) => {
      out.push({
        key: `page-${p.id}`,
        category: 'pages',
        categoryLabel: 'صفحات وأقسام النظام',
        title: p.label,
        subtitle: p.subtitle,
        badge: p.defaultGroupTitle,
        badgeTone: 'bg-slate-100 text-slate-600 dark:bg-[#28292c] dark:text-[#c4c7c5]',
        icon: p.icon || Compass,
        onSelect: () => {
          onNavigate(p.id);
          onClose();
        }
      });
    });

    if (!clean || !liveData) {
      return out;
    }

    // 2) Models
    liveData.models.forEach((m) => {
      out.push({
        key: `model-${m.id}`,
        category: 'models',
        categoryLabel: 'الموديلات',
        title: toLatinDigits(m.model_code),
        subtitle: [m.description || m.model_type, m.factory_name].filter(Boolean).join(' • '),
        badge: m.status,
        badgeTone: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300',
        image: m.image,
        icon: Shirt,
        onSelect: () => {
          const opened = onOpenModel(m.id);
          if (!opened) {
            onNavigate('unified_model_cards', m.id);
          }
          onClose();
        }
      });
    });

    // 3) Employees (HR only + rank-scoped)
    liveData.employees.forEach((e) => {
      out.push({
        key: `emp-${e.id}`,
        category: 'employees',
        categoryLabel: 'الموظفون (HR)',
        title: e.name,
        subtitle: [
          e.employee_code ? `كود البصمة: ${toLatinDigits(e.employee_code)}` : '',
          e.job_title,
          e.department_label
        ]
          .filter(Boolean)
          .join(' • '),
        badge: e.is_active ? 'نشط' : 'غير نشط',
        badgeTone: e.is_active
          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
          : 'bg-slate-100 text-slate-500 dark:bg-[#28292c] dark:text-[#9aa0a6]',
        icon: Users,
        onSelect: () => {
          onNavigate('hr_employees');
          onClose();
        }
      });
    });

    // 4) Customers (Accounting Customers only)
    liveData.customers.forEach((c) => {
      out.push({
        key: `cust-${c.id}`,
        category: 'customers',
        categoryLabel: 'العملاء',
        title: c.name,
        subtitle: [
          c.phone ? toLatinDigits(c.phone) : '',
          c.discount_percentage ? `خصم ${toLatinDigits(String(c.discount_percentage))}%` : ''
        ]
          .filter(Boolean)
          .join(' • '),
        badge: 'حساب عميل',
        badgeTone: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
        icon: UserCheck,
        onSelect: () => {
          onNavigate('accounting_customers');
          onClose();
        }
      });
    });

    // 5) Invoices (Accounting Invoices only)
    liveData.invoices.forEach((inv) => {
      out.push({
        key: `inv-${inv.id}`,
        category: 'invoices',
        categoryLabel: 'الفواتير',
        title: `فاتورة #${toLatinDigits(String(inv.invoice_number))} — ${inv.customer_name}`,
        subtitle: [
          inv.invoice_date ? toLatinDigits(inv.invoice_date) : '',
          `الصافي: ${toLatinDigits(inv.total_amount.toFixed(2))} ج.م`
        ]
          .filter(Boolean)
          .join(' • '),
        badge: inv.status === 'cancelled' ? 'ملغاة' : 'فعّالة',
        badgeTone:
          inv.status === 'cancelled'
            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
        icon: Receipt,
        onSelect: () => {
          onNavigate('accounting_invoices');
          onClose();
        }
      });
    });

    // 6) Fabrics
    liveData.fabrics.forEach((f) => {
      out.push({
        key: `fab-${f.id}`,
        category: 'fabrics',
        categoryLabel: 'الأقمشة',
        title: f.name,
        subtitle: [f.supplier, f.description].filter(Boolean).join(' • '),
        badge: f.unit,
        badgeTone: 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300',
        image: f.image,
        icon: Layers,
        onSelect: () => {
          onNavigate('warehouse');
          onClose();
        }
      });
    });

    // 7) Accessories
    liveData.accessories.forEach((a) => {
      out.push({
        key: `acc-${a.id}`,
        category: 'accessories',
        categoryLabel: 'الإكسسوارات',
        title: a.code ? `${a.name} (${toLatinDigits(a.code)})` : a.name,
        subtitle: [
          a.type_name,
          `الرصيد: ${toLatinDigits(String(a.current_stock))} ${a.unit}`
        ]
          .filter(Boolean)
          .join(' • '),
        badge: a.current_stock <= a.min_threshold && a.min_threshold > 0 ? 'نقص رصيد' : 'متاح',
        badgeTone:
          a.current_stock <= a.min_threshold && a.min_threshold > 0
            ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
            : 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
        image: a.image,
        icon: Sparkles,
        onSelect: () => {
          onNavigate('accessories_warehouse');
          onClose();
        }
      });
    });

    return out;
  }, [query, authorizedPages, liveData, onNavigate, onOpenModel, onClose]);

  useEffect(() => {
    setActiveIndex(0);
  }, [flatItems.length, query]);

  useEffect(() => {
    const active = flatItems[activeIndex];
    if (active) {
      itemRefs.current[active.key]?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, flatItems]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (flatItems.length ? (prev + 1) % flatItems.length : 0));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          flatItems.length ? (prev - 1 + flatItems.length) % flatItems.length : 0
        );
        return;
      }
      if (e.key === 'Enter' && flatItems[activeIndex]) {
        e.preventDefault();
        flatItems[activeIndex].onSelect();
      }
    },
    [flatItems, activeIndex, onClose]
  );

  if (!isOpen) return null;

  // Group flatItems by category preserving index
  const grouped: Array<{
    category: string;
    label: string;
    entries: Array<{ item: SearchActionItem; index: number }>;
  }> = [];
  const groupMap = new Map<string, number>();

  flatItems.forEach((item, index) => {
    let gIdx = groupMap.get(item.category);
    if (gIdx === undefined) {
      gIdx = grouped.length;
      groupMap.set(item.category, gIdx);
      grouped.push({ category: item.category, label: item.categoryLabel, entries: [] });
    }
    grouped[gIdx].entries.push({ item, index });
  });

  const quickSearchShortcut = getQuickSearchShortcutLabel();
  const quickSearchSecondary = getQuickSearchSecondaryShortcutLabel();

  return (
    <div
      className="fixed inset-0 z-[100] bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-start justify-center pt-[8vh] px-3 sm:px-4"
      onClick={onClose}
      dir="rtl"
    >
      <div
        className="w-full max-w-2xl bg-white dark:bg-[#1e1f20] rounded-2xl shadow-2xl border border-slate-200/90 dark:border-[#3c4043] overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* Search Input Header */}
        <div className="flex items-center gap-3 px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c]">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0 shadow-xs">
            {isLoadingLive ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
          </div>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(toLatinDigits(e.target.value))}
            placeholder="ابحث فوراً عن صفحة، كود موديل، كود بصمة، عميل، فاتورة، قماش أو إكسسوار..."
            className="flex-1 bg-transparent text-sm font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="p-1.5 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-200/60 dark:hover:bg-[#323438]/70 transition cursor-pointer"
              title="مسح البحث"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <kbd className="hidden sm:inline-flex items-center px-2 py-1 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-black text-slate-500 dark:text-[#9aa0a6] shadow-2xs">
            ESC
          </kbd>
        </div>

        {/* Results Body */}
        <div className="max-h-[60vh] overflow-y-auto p-2.5 sm:p-3 space-y-3">
          {!query.trim() && (
            <div className="px-3 py-2 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-100 dark:border-indigo-900/60 flex items-center justify-between gap-2 text-[11px] text-indigo-900 dark:text-indigo-200">
              <span className="font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                البحث السريع يحترم صلاحياتك بالكامل — اكتب كود موديل، رقم فاتورة، كود بصمة، أو اسم قسم
              </span>
              <span
                className="hidden sm:inline-block font-mono text-[10px] font-black bg-white dark:bg-[#1e1f20] px-2 py-0.5 rounded-md border border-indigo-200 dark:border-[#3c4043] text-indigo-700 dark:text-[#8ab4f8] shrink-0"
                dir="ltr"
              >
                {quickSearchShortcut}
              </span>
            </div>
          )}

          {grouped.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-[#28292c] text-slate-400 dark:text-[#9aa0a6] flex items-center justify-center mx-auto">
                <Search className="w-6 h-6" />
              </div>
              <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
                {isLoadingLive ? 'جارٍ البحث في سجلات النظام...' : 'لا توجد نتائج مطابقة'}
              </p>
              <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                تأكد من الكود أو الكلمة المفتاحية، أو جرّب البحث باسم قسم آخر مصرح لك به.
              </p>
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.category} className="space-y-1">
                <div className="px-3 pt-1 pb-0.5 flex items-center justify-between">
                  <span className="text-[11px] font-black text-slate-400 dark:text-[#9aa0a6] tracking-wide">
                    {group.label}
                  </span>
                  <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6] tabular-nums">
                    {toLatinDigits(String(group.entries.length))}
                  </span>
                </div>
                <div className="space-y-1">
                  {group.entries.map(({ item, index }) => {
                    const isActive = index === activeIndex;
                    const IconComp = item.icon || Compass;
                    return (
                      <button
                        key={item.key}
                        ref={(el) => {
                          itemRefs.current[item.key] = el;
                        }}
                        type="button"
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={item.onSelect}
                        className={`w-full text-right flex items-center gap-3 px-3 py-2.5 rounded-xl transition cursor-pointer ${
                          isActive
                            ? 'bg-indigo-600 text-white shadow-sm'
                            : 'hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3]'
                        }`}
                      >
                        {item.image ? (
                          <ThumbImage
                            src={item.image}
                            alt={item.title}
                            compactPlaceholder
                            className="w-9 h-9 rounded-xl object-cover border border-slate-200/60 dark:border-[#3c4043] shrink-0 bg-white dark:bg-[#28292c]"
                          />
                        ) : (
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                              isActive
                                ? 'bg-white/20 text-white'
                                : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]'
                            }`}
                          >
                            <IconComp className="w-4 h-4" />
                          </div>
                        )}

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="text-xs sm:text-sm font-black truncate">
                              {item.title}
                            </span>
                            {item.badge && (
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                                  isActive
                                    ? 'bg-white/20 text-white'
                                    : item.badgeTone || 'bg-slate-100 text-slate-600 dark:bg-[#28292c] dark:text-[#c4c7c5]'
                                }`}
                              >
                                {item.badge}
                              </span>
                            )}
                          </div>
                          {item.subtitle && (
                            <p
                              className={`text-[11px] truncate mt-0.5 ${
                                isActive ? 'text-indigo-100' : 'text-slate-500 dark:text-[#9aa0a6]'
                              }`}
                            >
                              {item.subtitle}
                            </p>
                          )}
                        </div>

                        {isActive && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-white/20 px-2 py-1 rounded-lg shrink-0">
                            <CornerDownLeft className="w-3 h-3" />
                            فتح
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#28292c] border-t border-slate-200 dark:border-[#3c4043] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-[#9aa0a6]">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1 font-semibold">
              <ArrowUp className="w-3 h-3" />
              <ArrowDown className="w-3 h-3" />
              للتنقل
            </span>
            <span className="inline-flex items-center gap-1 font-semibold">
              <CornerDownLeft className="w-3 h-3" />
              Enter للفتح الفوري
            </span>
            <span className="font-semibold">Esc للإغلاق</span>
          </div>
          <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6]">
            البحث الشامل السريع ({quickSearchShortcut} • {quickSearchSecondary} • /)
          </span>
        </div>
      </div>
    </div>
  );
};
