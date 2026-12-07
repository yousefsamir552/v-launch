import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { api } from '../api/client';
import {
  AlertTriangle,
  Check,
  Layers,
  Loader2,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Star,
  Trash2,
  Unlink,
  X
} from 'lucide-react';
import {
  AccessoryGroup,
  AccessoryGroupItem,
  AccessoryGroupResolutionAction,
  AccessoryGroupUsageResponse,
  AccessoryItem
} from '../types';
import { ThumbImage } from './ZoomableImage';
import { toLatinDigits } from '../utils/latinDigits';

interface AccessoryGroupsManagerProps {
  /** هل المودال مفتوح؟ */
  open: boolean;
  /** إغلاق المودال. */
  onClose: () => void;
  /** وضع العرض: نافذة منبثقة (الافتراضي) أو مضمّن داخل تبويب الإعدادات. */
  mode?: 'modal' | 'inline';
}

type ManagerTab = 'groups' | 'favorites';

/** تنسيق رقمي مختصر (بدون أصفار زائدة). */
const fmtNum = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  return String(Number(value.toFixed(2)));
};

/** بحث موحّد بكود الإكسسوار أو اسمه أو تصنيفه أو كود الموديل المخصص. */
const accessoryMatches = (item: AccessoryItem, term: string): boolean => {
  const q = term.trim().toLowerCase();
  if (!q) return true;
  return [item.name, item.code, item.type_name, item.custom_model_code || '']
    .join(' ')
    .toLowerCase()
    .includes(q);
};

/** صورة مصغّرة للإكسسوار أو أيقونة احتياطية SVG عند غياب الصورة. */
const ItemThumb: React.FC<{ item?: AccessoryItem; size?: string }> = ({
  item,
  size = 'w-9 h-9'
}) => (
  <ThumbImage
    src={item?.image}
    alt={item?.name || 'إكسسوار'}
    placeholderVariant="accessory"
    compactPlaceholder
    className={`${size} rounded-xl object-cover border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0`}
  />
);

/** شارات الرصيد: المتاح للتصميم (بعد الحجز) والرصيد الفعلي بالمخزن. */
const StockBadges: React.FC<{ item: AccessoryItem }> = ({ item }) => {
  const available = Number((item.quantity - item.reserved_quantity).toFixed(2));
  return (
    <span className="flex items-center gap-1.5 flex-wrap">
      <span
        className={`px-1.5 py-0.5 rounded-full border text-[9px] font-black ${
          available > 0
            ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
            : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800/60 text-rose-700 dark:text-rose-300'
        }`}
        title="المتاح للتصميم (الرصيد بعد الحجز)"
      >
        متاح للتصميم: {fmtNum(available)} {item.unit}
      </span>
      <span className="text-[9px] font-bold text-slate-400" title="الرصيد الفعلي بالمخزن">
        الفعلي: {fmtNum(item.quantity)} {item.unit}
      </span>
    </span>
  );
};

/**
 * مدير الأدوات العامة: مجموعات الإكسسوارات الجاهزة + الإكسسوارات المفضلة (الأزرار السريعة).
 * يُفتح من شاشة الإعدادات ومن شاشة تفاصيل الموديل، ويحفظ النتيجة في إعدادات الموقع العامة.
 */
export const AccessoryGroupsManager: React.FC<AccessoryGroupsManagerProps> = ({
  open,
  onClose,
  mode = 'modal'
}) => {
  const isInline = mode === 'inline';
  const {
    globalSettings,
    accessoryItems,
    updateGlobalSettings,
    refreshState,
    addFlashMessage,
    canEditHeaderSettings,
    canEditMessageTemplates
  } = useApp();

  const [tab, setTab] = useState<ManagerTab>('groups');
  const [groups, setGroups] = useState<AccessoryGroup[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  // حالة الحذف الآمن لمجموعات الإكسسوارات (فحص الاستخدام + نافذة التأكيد / نافذة حل التعارض متعدد الموديلات)
  const [checkingGroupId, setCheckingGroupId] = useState<string | null>(null);
  const [simpleDeleteTarget, setSimpleDeleteTarget] = useState<AccessoryGroup | null>(null);
  const [resolutionUsage, setResolutionUsage] = useState<AccessoryGroupUsageResponse | null>(null);
  const [modelResolutions, setModelResolutions] = useState<
    Record<string, AccessoryGroupResolutionAction>
  >({});
  const [deletingGroup, setDeletingGroup] = useState(false);

  const [searchTerm, setSearchTerm] = useState('');
  const [favoritesSearch, setFavoritesSearch] = useState('');

  // محرّر المجموعة (إنشاء/تعديل)
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [draftDescription, setDraftDescription] = useState('');
  const [draftItems, setDraftItems] = useState<AccessoryGroupItem[]>([]);
  const [itemSearch, setItemSearch] = useState('');
  const [splitTotal, setSplitTotal] = useState('1');

  const canSave = canEditHeaderSettings() || canEditMessageTemplates();

  const persistedGroupIds = useMemo(() => {
    const raw = Array.isArray(globalSettings.accessory_groups)
      ? globalSettings.accessory_groups
      : [];
    return new Set(raw.map((g) => g.id));
  }, [globalSettings.accessory_groups]);

  const accById = useMemo(() => {
    const map = new Map<string, AccessoryItem>();
    accessoryItems.forEach((item) => map.set(item.id, item));
    return map;
  }, [accessoryItems]);

  // مزامنة الحالة المحلية مع الإعدادات عند فتح المودال (مع حماية من بيانات قديمة غير مصفوفية).
  useEffect(() => {
    if (!open) return;
    setGroups(Array.isArray(globalSettings.accessory_groups) ? globalSettings.accessory_groups : []);
    setFavoriteIds(
      Array.isArray(globalSettings.favorite_accessory_ids)
        ? globalSettings.favorite_accessory_ids
        : []
    );
  }, [open, globalSettings]);

  // إغلاق المودال بمفتاح Escape (يغلق نافذة الحذف/التعارض الفرعية أولاً قبل إغلاق المدير).
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || deletingGroup) return;
      if (resolutionUsage) {
        setResolutionUsage(null);
        setModelResolutions({});
        return;
      }
      if (simpleDeleteTarget) {
        setSimpleDeleteTarget(null);
        return;
      }
      if (!isInline) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose, isInline, resolutionUsage, simpleDeleteTarget, deletingGroup]);

  const pickerItems = useMemo(
    () => accessoryItems.filter((item) => accessoryMatches(item, itemSearch)),
    [accessoryItems, itemSearch]
  );

  const favoriteItems = useMemo(
    () => accessoryItems.filter((item) => accessoryMatches(item, favoritesSearch)),
    [accessoryItems, favoritesSearch]
  );

  const filteredGroups = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    if (!term) return groups;
    return groups.filter((group) => {
      if ((group.name || '').toLowerCase().includes(term)) return true;
      if ((group.description || '').toLowerCase().includes(term)) return true;
      return group.items.some((entry) => {
        const item = accById.get(entry.accessory_id);
        return item ? accessoryMatches(item, term) : false;
      });
    });
  }, [groups, searchTerm, accById]);


  const openCreateEditor = () => {
    setEditingId(null);
    setDraftName('');
    setDraftDescription('');
    setDraftItems([]);
    setItemSearch('');
    setSplitTotal('1');
    setEditorOpen(true);
  };

  const openEditEditor = (group: AccessoryGroup) => {
    setEditingId(group.id);
    setDraftName(group.name);
    setDraftDescription(group.description || '');
    setDraftItems(group.items.map((entry) => ({ ...entry })));
    setItemSearch('');
    setSplitTotal('1');
    setEditorOpen(true);
  };

  const closeEditor = () => {
    setEditorOpen(false);
    setEditingId(null);
  };

  const addAccessoryToDraft = (item: AccessoryItem) => {
    setDraftItems((prev) =>
      prev.some((entry) => entry.accessory_id === item.id)
        ? prev
        : [...prev, { accessory_id: item.id, piece_consumption: 1 }]
    );
  };

  const removeAccessoryFromDraft = (accessoryId: string) => {
    setDraftItems((prev) => prev.filter((entry) => entry.accessory_id !== accessoryId));
  };

  const updateDraftConsumption = (accessoryId: string, raw: string) => {
    const value = Math.max(0, Number(raw) || 0);
    setDraftItems((prev) =>
      prev.map((entry) =>
        entry.accessory_id === accessoryId ? { ...entry, piece_consumption: value } : entry
      )
    );
  };

  /** توزيع إجمالي الاستهلاك المُدخل بالتساوي على كل عناصر المجموعة. */
  const distributeEvenly = () => {
    const count = draftItems.length;
    if (count === 0) return;
    const total = Math.max(0, Number(splitTotal) || 0);
    const per = Number((total / count).toFixed(4));
    setDraftItems((prev) => prev.map((entry) => ({ ...entry, piece_consumption: per })));
  };

  const applyEditor = () => {
    const name = draftName.trim();
    if (!name) {
      addFlashMessage('يرجى إدخال اسم المجموعة', 'danger');
      return;
    }
    if (draftItems.length === 0) {
      addFlashMessage('أضف عنصراً واحداً على الأقل إلى المجموعة', 'danger');
      return;
    }
    const cleanItems: AccessoryGroupItem[] = draftItems.map((entry) => ({
      accessory_id: entry.accessory_id,
      piece_consumption: Math.max(0, Number(entry.piece_consumption) || 0)
    }));
    const description = draftDescription.trim() || undefined;

    if (editingId) {
      setGroups((prev) =>
        prev.map((group) =>
          group.id === editingId ? { ...group, name, description, items: cleanItems } : group
        )
      );
    } else {
      setGroups((prev) => [
        ...prev,
        {
          id:
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? `ag-${crypto.randomUUID().slice(0, 12)}`
              : `ag-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name,
          description,
          items: cleanItems
        }
      ]);
    }
    closeEditor();
  };

  const openResolutionModal = (usage: AccessoryGroupUsageResponse) => {
    const initial: Record<string, AccessoryGroupResolutionAction> = {};
    (usage.models || []).forEach((m) => {
      initial[m.model_id] = 'detach_keep_accessories';
    });
    setSimpleDeleteTarget(null);
    setModelResolutions(initial);
    setResolutionUsage(usage);
  };

  const applyActionToAllModels = (action: AccessoryGroupResolutionAction) => {
    if (!resolutionUsage) return;
    const next: Record<string, AccessoryGroupResolutionAction> = {};
    resolutionUsage.models.forEach((m) => {
      next[m.model_id] = action;
    });
    setModelResolutions(next);
  };

  /**
   * فحص استخدام المجموعة من السيرفر قبل أي حذف (ممنوع الإزالة التفاؤلية قبل تأكيد الباك إند).
   */
  const initiateGroupDelete = async (group: AccessoryGroup) => {
    if (checkingGroupId || deletingGroup) return;
    if (!canSave) {
      addFlashMessage('ليس لديك صلاحية حذف مجموعات الإكسسوارات.', 'danger');
      return;
    }
    // مجموعة مسودة محلية لم تُحفظ بعد في السيرفر
    if (!persistedGroupIds.has(group.id)) {
      setSimpleDeleteTarget(group);
      return;
    }

    setCheckingGroupId(group.id);
    try {
      const usage = await api.getAccessoryGroupUsage(group.id);
      if (usage?.is_in_use && Array.isArray(usage.models) && usage.models.length > 0) {
        openResolutionModal(usage);
      } else {
        setSimpleDeleteTarget(group);
      }
    } catch (err: any) {
      addFlashMessage(
        err?.message || 'تعذّر فحص ارتباطات مجموعة الإكسسوارات. يرجى المحاولة مرة أخرى.',
        'danger'
      );
    } finally {
      setCheckingGroupId(null);
    }
  };

  /** تأكيد حذف مجموعة غير مستخدمة نهائياً من الباك إند (بدون حذف تفاؤلي). */
  const confirmSimpleDelete = async () => {
    if (!simpleDeleteTarget || deletingGroup) return;
    const target = simpleDeleteTarget;

    if (!persistedGroupIds.has(target.id)) {
      setGroups((prev) => prev.filter((g) => g.id !== target.id));
      setSimpleDeleteTarget(null);
      addFlashMessage(`تمت إزالة المسودة «${target.name}» بنجاح`, 'success');
      return;
    }

    setDeletingGroup(true);
    try {
      const res = await api.deleteAccessoryGroup(target.id);
      if (Array.isArray(res?.accessory_groups)) {
        setGroups(res.accessory_groups);
      } else {
        setGroups((prev) => prev.filter((g) => g.id !== target.id));
      }
      setSimpleDeleteTarget(null);
      await refreshState();
      addFlashMessage(`تم حذف مجموعة الإكسسوارات «${target.name}» نهائياً بنجاح`, 'success');
    } catch (err: any) {
      if (err?.status === 409 && err?.data?.is_in_use && Array.isArray(err?.data?.models)) {
        openResolutionModal(err.data as AccessoryGroupUsageResponse);
        addFlashMessage(
          err?.message || 'هذه المجموعة أصبحت مستخدمة في موديلات؛ يرجى تحديد الإجراء لكل موديل.',
          'warning'
        );
      } else {
        addFlashMessage(err?.message || 'تعذّر حذف مجموعة الإكسسوارات من الخادم.', 'danger');
      }
    } finally {
      setDeletingGroup(false);
    }
  };

  /** تنفيذ قرارات كل موديل (فك الربط أو الإزالة وإرجاع المخزون ذرياً) ثم حذف المجموعة. */
  const confirmResolveAndDelete = async () => {
    if (!resolutionUsage || deletingGroup) return;
    const missing = resolutionUsage.models.filter((m) => !modelResolutions[m.model_id]);
    if (missing.length > 0) {
      addFlashMessage('يرجى تحديد إجراء لكل موديل متأثر قبل إتمام الحذف.', 'warning');
      return;
    }

    setDeletingGroup(true);
    try {
      const resolutions = resolutionUsage.models.map((m) => ({
        model_id: m.model_id,
        action: modelResolutions[m.model_id]
      }));
      const res = await api.resolveAndDeleteAccessoryGroup(
        resolutionUsage.group_id,
        resolutions
      );
      if (Array.isArray(res?.accessory_groups)) {
        setGroups(res.accessory_groups);
      } else {
        setGroups((prev) => prev.filter((g) => g.id !== resolutionUsage.group_id));
      }
      const detachedCount = Array.isArray(res?.detached_models) ? res.detached_models.length : 0;
      const removedCount = Array.isArray(res?.removed_models) ? res.removed_models.length : 0;
      const refundedTotal = Number(res?.total_refunded_quantity || 0);
      const summaryParts: string[] = [];
      if (detachedCount > 0) {
        summaryParts.push(`إبقاء إكسسوارات ${toLatinDigits(detachedCount)} موديل منفصلة`);
      }
      if (removedCount > 0) {
        summaryParts.push(
          refundedTotal > 0
            ? `إزالة من ${toLatinDigits(removedCount)} موديل وإرجاع ${toLatinDigits(fmtNum(refundedTotal))} للمخزن`
            : `إزالة الإكسسوارات من ${toLatinDigits(removedCount)} موديل`
        );
      }
      setResolutionUsage(null);
      setModelResolutions({});
      await refreshState();
      addFlashMessage(
        `تم حذف مجموعة «${res?.group_name || resolutionUsage.group_name}» بنجاح` +
          (summaryParts.length > 0 ? ` (${summaryParts.join(' • ')})` : ''),
        'success'
      );
    } catch (err: any) {
      addFlashMessage(
        err?.message || 'تعذّر تنفيذ الحذف الآمن للمجموعة. لم يتم تعديل أي بيانات.',
        'danger'
      );
    } finally {
      setDeletingGroup(false);
    }
  };

  const toggleFavorite = (accessoryId: string) => {
    setFavoriteIds((prev) =>
      prev.includes(accessoryId)
        ? prev.filter((id) => id !== accessoryId)
        : [...prev, accessoryId]
    );
  };

  const handleSave = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      // updateGlobalSettings يعرض رسالة النجاح/الفشل بنفسه ويحدّث الإعدادات محلياً.
      const ok = await updateGlobalSettings({
        accessory_groups: groups,
        favorite_accessory_ids: favoriteIds
      });
      if (ok && !isInline) onClose();
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div
      className={
        isInline
          ? 'animate-in fade-in duration-150'
          : 'fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in'
      }
    >
      <div
        className={
          isInline
            ? 'bg-white dark:bg-[#1e1f20] rounded-3xl w-full flex flex-col shadow-xs border border-slate-200/80 dark:border-[#3c4043] overflow-hidden'
            : 'bg-white dark:bg-slate-900 rounded-3xl w-[95vw] sm:w-full max-w-5xl max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden'
        }
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-black text-sm sm:text-base text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Layers className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <span>إدارة مجموعات الإكسسوارات والأدوات السريعة</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              أنشئ مجموعات جاهزة (مثل تيكتات بيبي مقاسات 2-5) تُضاف بضغطة واحدة في شاشة
              التصميم، وحدد الإكسسوارات المفضلة كأزرار فردية سريعة.
            </p>
          </div>
          {!isInline && (
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-500 dark:text-slate-400 cursor-pointer shrink-0"
              title="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Tabs */}
        <div className="px-4 sm:px-5 pt-3 flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setTab('groups')}
            className={`px-3.5 py-1.5 rounded-full text-xs font-black border transition cursor-pointer ${
              tab === 'groups'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            📦 مجموعات الإكسسوارات ({groups.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('favorites')}
            className={`px-3.5 py-1.5 rounded-full text-xs font-black border transition cursor-pointer ${
              tab === 'favorites'
                ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
            }`}
          >
            ⭐ الأدوات الفردية السريعة ({favoriteIds.length})
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {tab === 'groups' ? (
            editorOpen ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-black text-sm text-slate-900 dark:text-slate-100">
                    {editingId ? '✏️ تعديل المجموعة' : '➕ إنشاء مجموعة جديدة'}
                  </h4>
                  <button
                    type="button"
                    onClick={closeEditor}
                    className="px-3 py-1.5 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold cursor-pointer"
                  >
                    رجوع للقائمة
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-slate-200 mb-1">
                      اسم المجموعة *
                    </label>
                    <input
                      type="text"
                      value={draftName}
                      onChange={(e) => setDraftName(e.target.value)}
                      placeholder="مثال: تيكتات بيبي (مقاسات 2-5)"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-bold focus:ring-2 focus:ring-indigo-400 focus:outline-hidden text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-black text-slate-700 dark:text-slate-200 mb-1">
                      وصف اختياري
                    </label>
                    <input
                      type="text"
                      value={draftDescription}
                      onChange={(e) => setDraftDescription(e.target.value)}
                      placeholder="مثال: طقم تيكتات بأربع مقاسات يُضاف معاً"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-bold focus:ring-2 focus:ring-indigo-400 focus:outline-hidden text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/50 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-xs font-black text-slate-800 dark:text-slate-100">
                      العناصر المختارة ({draftItems.length})
                    </span>
                    <div
                      className="flex items-center gap-1.5"
                      title="أدخل إجمالي الاستهلاك للطقم ثم وزّعه بالتساوي على العناصر"
                    >
                      <input
                        type="number"
                        min="0"
                        step="0.25"
                        value={splitTotal}
                        onChange={(e) => setSplitTotal(e.target.value)}
                        className="w-16 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-center text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                      />
                      <button
                        type="button"
                        onClick={distributeEvenly}
                        disabled={draftItems.length === 0}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-800/60 text-[10px] font-black disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                      >
                        توزيع متساوٍ
                      </button>
                    </div>
                  </div>

                  {draftItems.length === 0 ? (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 text-center py-2">
                      لم تُضف عناصر بعد. اختر من قائمة الإكسسوارات بالأسفل.
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {draftItems.map((entry) => {
                        const item = accById.get(entry.accessory_id);
                        return (
                          <li
                            key={entry.accessory_id}
                            className="flex flex-col sm:flex-row sm:items-center gap-2 bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-2.5"
                          >
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              <ItemThumb item={item} />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono text-[10px] font-black px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                                    {item?.code || '—'}
                                  </span>
                                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                    {item?.name || 'صنف محذوف من المخزن'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                                    {item?.type_name || '—'}
                                  </span>
                                  {item && <StockBadges item={item} />}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center justify-between sm:justify-end gap-2 pt-1 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-slate-800 shrink-0">
                              <label className="flex items-center gap-1.5 shrink-0">
                                <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                                  استهلاك/قطعة
                                </span>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.25"
                                  value={entry.piece_consumption}
                                  onChange={(e) =>
                                    updateDraftConsumption(entry.accessory_id, e.target.value)
                                  }
                                  className="w-16 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-bold text-center text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => removeAccessoryFromDraft(entry.accessory_id)}
                                className="w-8 h-8 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/70 flex items-center justify-center shrink-0 cursor-pointer"
                                title="إزالة"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-2.5" />
                    <input
                      type="text"
                      value={itemSearch}
                      onChange={(e) => setItemSearch(e.target.value)}
                      placeholder="ابحث بكود الإكسسوار أو اسمه أو تصنيفه لإضافته..."
                      className="w-full ps-8 pe-2 py-2 text-[11px] font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 focus:outline-hidden focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-100 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800">
                    {pickerItems.length === 0 ? (
                      <p className="text-[11px] text-slate-400 text-center py-4">
                        لا توجد إكسسوارات مطابقة لبحثك.
                      </p>
                    ) : (
                      pickerItems.map((item) => {
                        const added = draftItems.some(
                          (entry) => entry.accessory_id === item.id
                        );
                        return (
                          <div
                            key={item.id}
                            className={`flex items-center gap-2 p-2 ${
                              added ? 'bg-emerald-50/50 dark:bg-emerald-950/40' : ''
                            }`}
                          >
                            <ItemThumb item={item} />
                            <div className="min-w-0 flex-grow">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono text-[10px] font-black px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                                  {item.code}
                                </span>
                                <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                                  {item.name}
                                </span>
                                <span className="text-[9px] font-bold text-slate-400">
                                  {item.type_name}
                                </span>
                              </div>
                              <div className="mt-0.5">
                                <StockBadges item={item} />
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                added
                                  ? removeAccessoryFromDraft(item.id)
                                  : addAccessoryToDraft(item)
                              }
                              className={`px-2.5 py-1 rounded-full text-[10px] font-black border flex items-center gap-1 shrink-0 cursor-pointer ${
                                added
                                  ? 'bg-emerald-100 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
                                  : 'bg-indigo-600 border-indigo-600 text-white hover:bg-indigo-700'
                              }`}
                            >
                              {added ? (
                                <>
                                  <Check className="w-3 h-3" /> مضاف
                                </>
                              ) : (
                                <>
                                  <Plus className="w-3 h-3" /> إضافة
                                </>
                              )}
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={closeEditor}
                    className="px-4 py-2 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="button"
                    onClick={applyEditor}
                    className="px-5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    {editingId ? 'تحديث المجموعة' : 'إضافة المجموعة'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="relative flex-1 min-w-0 w-full sm:max-w-xs">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-2.5" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="ابحث في المجموعات أو عناصرها..."
                      className="w-full ps-8 pe-2 py-2 text-[11px] font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 focus:outline-hidden focus:ring-2 focus:ring-indigo-400 text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={openCreateEditor}
                    className="w-full sm:w-auto justify-center px-4 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> مجموعة جديدة
                  </button>
                </div>

                {filteredGroups.length === 0 ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-6 text-center">
                    <p className="text-xs font-bold text-slate-600 dark:text-slate-300">لا توجد مجموعات بعد.</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      أنشئ أول مجموعة مثل «تيكتات بيبي (مقاسات 2-5)» لتظهر كزر إضافة سريع في
                      شاشة التصميم.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">

                    {filteredGroups.map((group) => (
                      <div
                        key={group.id}
                        className="rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50/40 dark:bg-indigo-950/40 p-3 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h5 className="font-black text-sm text-indigo-950 dark:text-indigo-200 flex items-center gap-1.5">
                              <Package className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                              <span className="truncate">{group.name}</span>
                            </h5>
                            {group.description && (
                              <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">
                                {group.description}
                              </p>
                            )}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => openEditEditor(group)}
                              className="w-7 h-7 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 flex items-center justify-center cursor-pointer"
                              title="تعديل"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={checkingGroupId === group.id || deletingGroup}
                              onClick={() => initiateGroupDelete(group)}
                              className="w-7 h-7 rounded-lg bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-800/60 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/70 flex items-center justify-center cursor-pointer disabled:opacity-50"
                              title="حذف"
                            >
                              {checkingGroupId === group.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-1">
                          {group.items.map((entry) => {
                            const item = accById.get(entry.accessory_id);
                            return (
                              <span
                                key={entry.accessory_id}
                                className="px-1.5 py-0.5 rounded-full bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800/60 text-[9px] font-bold text-slate-700 dark:text-slate-200"
                              >
                                {item
                                  ? `${item.code} · ${fmtNum(entry.piece_consumption)}`
                                  : 'صنف محذوف'}
                              </span>
                            );
                          })}
                        </div>

                        <span className="text-[10px] font-black text-indigo-800 dark:text-indigo-300">
                          {group.items.length} عنصر
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="space-y-3">
              <div className="relative max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-2.5" />
                <input
                  type="text"
                  value={favoritesSearch}
                  onChange={(e) => setFavoritesSearch(e.target.value)}
                  placeholder="ابحث عن إكسسوار لتحديده كأداة سريعة..."
                  className="w-full ps-8 pe-2 py-2 text-[11px] font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 focus:outline-hidden focus:ring-2 focus:ring-amber-400 text-slate-900 dark:text-slate-100"
                />
              </div>

              {favoriteItems.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 text-center">
                  لا توجد إكسسوارات مسجلة في مخزن الإكسسوارات حالياً. أضف أصنافاً في مخزن
                  الإكسسوارات أولاً لتحديد المفضّل منها.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[52vh] overflow-y-auto p-1">
                  {favoriteItems.map((item) => {
                    const isFav = favoriteIds.includes(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => toggleFavorite(item.id)}
                        className={`flex items-center gap-2 p-2.5 rounded-2xl border text-start transition cursor-pointer ${
                          isFav
                            ? 'bg-amber-500/15 border-amber-500 ring-2 ring-amber-400/30'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <ItemThumb item={item} />
                        <div className="min-w-0 flex-grow">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-[10px] font-black px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200">
                              {item.code}
                            </span>
                            <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                              {item.name}
                            </span>
                          </div>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400 block mt-0.5">
                            {item.type_name}
                          </span>
                          <div className="mt-0.5">
                            <StockBadges item={item} />
                          </div>
                        </div>
                        <span
                          className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border ${
                            isFav
                              ? 'bg-amber-500 border-amber-600 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-transparent'
                          }`}
                        >
                          <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-white' : ''}`} />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3 sm:p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {canSave
              ? 'سيتم تطبيق المجموعات والأدوات المفضلة على شاشة التصميم فور الحفظ.'
              : 'لا تملك صلاحية تعديل الإعدادات العامة، لذلك لا يمكن الحفظ.'}
          </p>
          <div className="flex items-center justify-end gap-2 flex-wrap w-full sm:w-auto">
            {!isInline && (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs cursor-pointer"
              >
                إلغاء
              </button>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={!canSave || saving}
              className="px-5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <Save className="w-4 h-4" />
              {saving ? 'جارٍ الحفظ...' : 'حفظ وتطبيق'}
            </button>
          </div>
        </div>
      </div>

      {/* Confirmation Modal for Unused Accessory Group Deletion */}
      {simpleDeleteTarget && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-4 bg-slate-900/70 dark:bg-black/75 backdrop-blur-xs animate-in fade-in"
          onClick={() => !deletingGroup && setSimpleDeleteTarget(null)}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-md border border-slate-200 dark:border-[#3c4043] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
            dir="rtl"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="font-black text-sm text-slate-900 dark:text-[#e3e3e3]">
                  حذف المجموعة نهائياً؟
                </h4>
                <p className="text-xs text-slate-600 dark:text-[#c4c7c5] mt-1 leading-relaxed">
                  هل أنت متأكد من حذف مجموعة{' '}
                  <strong className="text-slate-900 dark:text-[#e3e3e3]">
                    «{simpleDeleteTarget.name}»
                  </strong>{' '}
                  ({toLatinDigits(simpleDeleteTarget.items.length)} عنصر)؟ هذه المجموعة غير
                  مرتبطة بأي موديل نشط حالياً.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
              <button
                type="button"
                disabled={deletingGroup}
                onClick={() => setSimpleDeleteTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={deletingGroup}
                onClick={confirmSimpleDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deletingGroup ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>جارٍ الحذف...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>حذف المجموعة نهائياً</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Per-Model Resolution Modal for In-Use Accessory Group Deletion */}
      {resolutionUsage && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center p-2 sm:p-4 bg-slate-900/70 dark:bg-black/75 backdrop-blur-xs animate-in fade-in"
          onClick={() => {
            if (!deletingGroup) {
              setResolutionUsage(null);
              setModelResolutions({});
            }
          }}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-3xl max-h-[88vh] flex flex-col border border-slate-200 dark:border-[#3c4043] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
            dir="rtl"
          >
            {/* Header */}
            <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-[#3c4043] bg-amber-50/80 dark:bg-[#28292c] flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-700/60 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5 text-amber-700 dark:text-amber-300" />
                </div>
                <div className="min-w-0">
                  <h4 className="font-black text-sm sm:text-base text-slate-900 dark:text-[#e3e3e3]">
                    هذه المجموعة مستخدمة في {toLatinDigits(resolutionUsage.models.length)} موديل
                  </h4>
                  <p className="text-xs text-slate-600 dark:text-[#c4c7c5] mt-0.5 leading-relaxed">
                    مجموعة{' '}
                    <strong className="text-slate-900 dark:text-[#e3e3e3]">
                      «{resolutionUsage.group_name}»
                    </strong>{' '}
                    مرتبطة بالموديلات التالية. حدد الإجراء المناسب لكل موديل قبل حذف المجموعة.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={deletingGroup}
                onClick={() => {
                  setResolutionUsage(null);
                  setModelResolutions({});
                }}
                className="w-8 h-8 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-500 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#333539] flex items-center justify-center cursor-pointer shrink-0 disabled:opacity-50"
                title="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Bulk Quick Selector */}
            <div className="px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#131314] flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
                تطبيق على جميع الموديلات:
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={deletingGroup}
                  onClick={() => applyActionToAllModels('detach_keep_accessories')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-indigo-300 dark:border-[#8ab4f8]/50 text-indigo-700 dark:text-[#8ab4f8] hover:bg-indigo-50 dark:hover:bg-[#333539] text-[11px] font-black transition cursor-pointer disabled:opacity-50"
                >
                  <Unlink className="w-3.5 h-3.5" />
                  <span>إبقاء الإكسسوارات منفصلة للجميع</span>
                </button>
                <button
                  type="button"
                  disabled={deletingGroup}
                  onClick={() => applyActionToAllModels('remove_and_refund')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-rose-300 dark:border-rose-700/70 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11px] font-black transition cursor-pointer disabled:opacity-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>إزالة وإرجاع المستهلك للمخزن للجميع</span>
                </button>
              </div>
            </div>

            {/* Affected Models List */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
              {resolutionUsage.models.map((mod) => {
                const selected = modelResolutions[mod.model_id];
                return (
                  <div
                    key={mod.model_id}
                    className="rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50/70 dark:bg-[#28292c] p-3.5 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <span className="font-mono text-xs font-black px-2 py-0.5 rounded-lg bg-indigo-100 dark:bg-[#8ab4f8]/15 text-indigo-800 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30">
                          {toLatinDigits(mod.model_code)}
                        </span>
                        <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                          {mod.model_name}
                        </span>
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5]">
                          {mod.stage}
                        </span>
                        <span className="text-[10px] font-bold font-mono text-slate-500 dark:text-[#8e918f]">
                          ({toLatinDigits(mod.accessories_count)} إكسسوار)
                        </span>
                      </div>

                      {mod.has_issued_stock ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700/70">
                          <AlertTriangle className="w-3 h-3" />
                          <span>تم صرف رصيد فعلي من المخزن</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 dark:bg-[#1e1f20] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]">
                          محجوز فقط (لم يُصرف بعد)
                        </span>
                      )}
                    </div>

                    {/* Linked accessories summary chips */}
                    <div className="flex flex-wrap gap-1.5">
                      {mod.accessories.map((acc) => (
                        <span
                          key={acc.id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#c4c7c5]"
                        >
                          <span>{acc.accessory_name}</span>
                          <span className="font-mono text-slate-400">·</span>
                          <span className="font-mono text-indigo-700 dark:text-[#8ab4f8]">
                            {toLatinDigits(fmtNum(acc.quantity_per_piece))}/قطعة
                          </span>
                          {acc.is_issued && acc.issued_quantity > 0 && (
                            <span className="font-mono text-amber-700 dark:text-amber-300">
                              (مصروف: {toLatinDigits(fmtNum(acc.issued_quantity))} {acc.unit})
                            </span>
                          )}
                        </span>
                      ))}
                    </div>

                    {/* Per-model 2-option choice */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={deletingGroup}
                        onClick={() =>
                          setModelResolutions((prev) => ({
                            ...prev,
                            [mod.model_id]: 'detach_keep_accessories'
                          }))
                        }
                        className={`p-2.5 rounded-xl border text-start transition cursor-pointer flex items-start gap-2.5 ${
                          selected === 'detach_keep_accessories'
                            ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 border-indigo-500 dark:border-[#8ab4f8] ring-1 ring-indigo-500/30 dark:ring-[#8ab4f8]/30'
                            : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:border-slate-300 dark:hover:border-slate-600'
                        }`}
                      >
                        <span
                          className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            selected === 'detach_keep_accessories'
                              ? 'border-indigo-600 dark:border-[#8ab4f8]'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {selected === 'detach_keep_accessories' && (
                            <span className="w-2 h-2 rounded-full bg-indigo-600 dark:bg-[#8ab4f8]" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                            إبقاء الإكسسوارات في الموديل كإكسسوارات منفصلة
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-[#8e918f] mt-0.5">
                            فك ارتباطها بالمجموعة فقط دون أي تعديل على مخزن الإكسسوارات.
                          </p>
                        </div>
                      </button>

                      <button
                        type="button"
                        disabled={deletingGroup}
                        onClick={() =>
                          setModelResolutions((prev) => ({
                            ...prev,
                            [mod.model_id]: 'remove_and_refund'
                          }))
                        }
                        className={`p-2.5 rounded-xl border text-start transition cursor-pointer flex items-start gap-2.5 ${
                          selected === 'remove_and_refund'
                            ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-500 dark:border-rose-500 ring-1 ring-rose-500/30'
                            : 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:border-slate-300 dark:hover:border-slate-600'
                        }`}
                      >
                        <span
                          className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                            selected === 'remove_and_refund'
                              ? 'border-rose-600 dark:border-rose-400'
                              : 'border-slate-300 dark:border-slate-600'
                          }`}
                        >
                          {selected === 'remove_and_refund' && (
                            <span className="w-2 h-2 rounded-full bg-rose-600 dark:bg-rose-400" />
                          )}
                        </span>
                        <div className="min-w-0">
                          <p className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                            إزالة الإكسسوارات من الموديل وإرجاع المستهلك للمخزن
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-[#8e918f] mt-0.5">
                            {mod.has_issued_stock
                              ? 'يحذفها من الموديل ويعيد الكميات المصروفة ذرياً لمخزن الإكسسوارات مع سجل حركة.'
                              : 'يحذفها من الموديل ويحرّر الكميات المحجوزة تلقائياً.'}
                          </p>
                        </div>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer */}
            <div className="p-4 border-t border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#131314] flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingGroup}
                onClick={() => {
                  setResolutionUsage(null);
                  setModelResolutions({});
                }}
                className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                إلغاء (إبقاء المجموعة)
              </button>
              <button
                type="button"
                disabled={
                  deletingGroup ||
                  resolutionUsage.models.some((m) => !modelResolutions[m.model_id])
                }
                onClick={confirmResolveAndDelete}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black inline-flex items-center justify-center gap-2 shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {deletingGroup ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جارٍ التنفيذ وحذف المجموعة...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>تنفيذ وحذف المجموعة</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

