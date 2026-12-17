import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Boxes,
  Search,
  RefreshCw,
  Building2,
  Edit3,
  Check,
  X,
  Tag,
  Layers,
  DollarSign,
  Lock
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { ZoomableImage } from './ZoomableImage';
import { toLatinDigits } from '../utils/latinDigits';
import { formatDozensLabel } from '../utils/printDozenSheet';
import { useModalBackHandler } from '../utils/mobileBackNav';
import type { FinishedGoodsStockItem } from '../types';

const QUICK_FARSHA_NUMBERS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];

const formatMoney = (val: number | null | undefined): string => {
  if (val === null || val === undefined) return '—';
  return toLatinDigits(
    Number(val).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );
};

export const FinishedGoodsWarehouseView: React.FC = () => {
  const {
    factories,
    canViewFinishedGoodsPrices,
    canManageFinishedGoodsPrices,
    addFlashMessage
  } = useApp();

  const [items, setItems] = useState<FinishedGoodsStockItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Instant search & filters
  const [searchTerm, setSearchTerm] = useState('');
  const [factoryFilter, setFactoryFilter] = useState('');
  const [farshaFilter, setFarshaFilter] = useState('');

  // Farsha modal state
  const [farshaModalItem, setFarshaModalItem] = useState<FinishedGoodsStockItem | null>(null);
  const [farshaInput, setFarshaInput] = useState('');
  const [savingFarsha, setSavingFarsha] = useState(false);

  // Price inline edit state
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState('');
  const [savingPrice, setSavingPrice] = useState(false);

  // Description inline edit state
  const [editingDescId, setEditingDescId] = useState<string | null>(null);
  const [descDraft, setDescDraft] = useState('');
  const [savingDesc, setSavingDesc] = useState(false);

  useModalBackHandler(Boolean(farshaModalItem), () => setFarshaModalItem(null));

  const fetchItems = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await api.getFinishedGoods();
      setItems(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err?.message || 'تعذر تحميل بيانات مخزن الإنتاج التام');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const showPrices = useMemo(() => {
    if (items.length > 0) return items.some((i) => i.can_view_prices);
    return canViewFinishedGoodsPrices();
  }, [items, canViewFinishedGoodsPrices]);

  const canEditPrices = useMemo(() => {
    if (items.length > 0) return items.some((i) => i.can_manage_prices);
    return canManageFinishedGoodsPrices();
  }, [items, canManageFinishedGoodsPrices]);

  const distinctFarshas = useMemo(() => {
    const set = new Set<string>();
    items.forEach((i) => {
      if (i.farsha_number && i.farsha_number.trim()) set.add(i.farsha_number.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    return items.filter((item) => {
      if (factoryFilter) {
        if (factoryFilter === '__none__') {
          if (item.factory_id) return false;
        } else if (item.factory_id !== factoryFilter) {
          return false;
        }
      }
      if (farshaFilter) {
        if (farshaFilter === '__unassigned__') {
          if (item.farsha_number && item.farsha_number.trim()) return false;
        } else if ((item.farsha_number || '').trim() !== farshaFilter) {
          return false;
        }
      }
      if (!q) return true;
      return (
        (item.model_code || '').toLowerCase().includes(q) ||
        (item.factory_name || '').toLowerCase().includes(q) ||
        (item.description || '').toLowerCase().includes(q) ||
        (item.farsha_number || '').toLowerCase().includes(q)
      );
    });
  }, [items, searchTerm, factoryFilter, farshaFilter]);

  const summary = useMemo(() => {
    const totalModels = filteredItems.length;
    const totalAvailablePieces = filteredItems.reduce(
      (sum, i) => sum + Number(i.available_pieces || 0),
      0
    );
    const totalDozens = Math.floor(totalAvailablePieces / 12);
    const totalRemainder = totalAvailablePieces % 12;
    const totalValue = filteredItems.reduce(
      (sum, i) => sum + Number(i.total_value || 0),
      0
    );
    const assignedFarshaCount = filteredItems.filter((i) => Boolean(i.farsha_number)).length;
    return {
      totalModels,
      totalAvailablePieces,
      totalDozens,
      totalRemainder,
      totalValue,
      assignedFarshaCount
    };
  }, [filteredItems]);

  const openFarshaModal = (item: FinishedGoodsStockItem) => {
    setFarshaModalItem(item);
    setFarshaInput(item.farsha_number || '');
  };

  const handleSaveFarsha = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!farshaModalItem || savingFarsha) return;
    setSavingFarsha(true);
    try {
      const cleanFarsha = toLatinDigits(farshaInput).trim();
      const updated = await api.updateFinishedGoods(farshaModalItem.id, {
        farsha_number: cleanFarsha
      });
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      addFlashMessage(
        cleanFarsha
          ? `تم تسجيل الموديل ${farshaModalItem.model_code} على فرشة #${cleanFarsha}`
          : `تم مسح رقم الفرشة للموديل ${farshaModalItem.model_code}`
      );
      setFarshaModalItem(null);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحديث رقم الفرشة', 'danger');
    } finally {
      setSavingFarsha(false);
    }
  };

  const handleSavePrice = async (item: FinishedGoodsStockItem) => {
    if (savingPrice) return;
    const parsed = Number(toLatinDigits(priceDraft || '0'));
    if (!Number.isFinite(parsed) || parsed < 0) {
      addFlashMessage('يرجى إدخال سعر قطعة صالح غير سالب', 'warning');
      return;
    }
    setSavingPrice(true);
    try {
      const updated = await api.updateFinishedGoods(item.id, {
        unit_price: Math.round(parsed * 100) / 100
      });
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      setEditingPriceId(null);
      addFlashMessage(`تم تحديث سعر القطعة للموديل ${item.model_code}`);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحديث سعر القطعة', 'danger');
    } finally {
      setSavingPrice(false);
    }
  };

  const handleSaveDesc = async (item: FinishedGoodsStockItem) => {
    if (savingDesc) return;
    setSavingDesc(true);
    try {
      const updated = await api.updateFinishedGoods(item.id, {
        description: descDraft.trim()
      });
      setItems((prev) => prev.map((it) => (it.id === updated.id ? updated : it)));
      setEditingDescId(null);
      addFlashMessage(`تم تحديث وصف الموديل ${item.model_code}`);
    } catch (err: any) {
      addFlashMessage(err?.message || 'فشل تحديث الوصف', 'danger');
    } finally {
      setSavingDesc(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto space-y-5 min-w-0 overflow-x-hidden">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-6 border border-slate-200 dark:border-[#3c4043] shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Boxes className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">مخزن الإنتاج التام</h2>
              <p className="text-[12px] text-slate-600 dark:text-[#9aa0a6] font-semibold mt-1 leading-relaxed">
                يتغذى تلقائياً وفوراً من قسم الدست عند تقفيل أول دستة، مع إدارة أسعار القطع وتسجيل وتعديل أرقام الفَرَش.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => fetchItems()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-black transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث الأرصدة</span>
          </button>
        </div>
      </div>

      {/* Top KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-2xs">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <Boxes className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
            عدد الموديلات بالمخزن
          </span>
          <div className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] mt-1" dir="ltr">
            {toLatinDigits(summary.totalModels.toLocaleString('en-US'))}
          </div>
          <span className="text-[10px] font-semibold text-slate-400">
            مسجلة على فرشة: {toLatinDigits(summary.assignedFarshaCount)}
          </span>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-2xs">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            إجمالي القطع المتاحة
          </span>
          <div className="text-2xl font-black text-emerald-700 dark:text-emerald-300 mt-1" dir="ltr">
            {toLatinDigits(summary.totalAvailablePieces.toLocaleString('en-US'))}
          </div>
          <span className="text-[10px] font-semibold text-slate-400">قطعة جاهزة للتسليم</span>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-2xs">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <Tag className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
            الإجمالي بالدستة
          </span>
          <div className="text-lg font-black text-indigo-800 dark:text-indigo-300 mt-1.5">
            {formatDozensLabel(summary.totalDozens, summary.totalRemainder)}
          </div>
          <span className="text-[10px] font-semibold text-slate-400">كل دستة = 12 قطعة</span>
        </div>

        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-2xs">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] flex items-center gap-1">
            <DollarSign className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            إجمالي قيمة المخزن
          </span>
          {showPrices ? (
            <>
              <div className="text-2xl font-black text-amber-700 dark:text-amber-300 mt-1" dir="ltr">
                {formatMoney(summary.totalValue)}
              </div>
              <span className="text-[10px] font-semibold text-slate-400">ج.م (المتاح × سعر القطعة)</span>
            </>
          ) : (
            <div className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-slate-400">
              <Lock className="w-3.5 h-3.5" />
              <span>محجوب (صلاحية الأسعار)</span>
            </div>
          )}
        </div>
      </div>

      {/* Filters Bar */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] p-4 shadow-xs min-w-0 overflow-hidden">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 min-w-0">
          <div className="md:col-span-6 relative min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="بحث فوري بكود الموديل، المصنع، الوصف، أو رقم الفرشة..."
              className="w-full min-w-0 max-w-full ps-9 pe-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-teal-300 text-slate-900 dark:text-[#e3e3e3]"
            />
          </div>

          <div className="md:col-span-3 min-w-0">
            <select
              value={factoryFilter}
              onChange={(e) => setFactoryFilter(e.target.value)}
              className="w-full min-w-0 max-w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold focus:outline-none focus:ring-2 focus:ring-teal-300 text-slate-900 dark:text-[#e3e3e3] truncate"
            >
              <option value="">كل المصانع / البراندات</option>
              <option value="__none__">بدون مصنع محدد</option>
              {factories.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-3 min-w-0">
            <select
              value={farshaFilter}
              onChange={(e) => setFarshaFilter(e.target.value)}
              className="w-full min-w-0 max-w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold focus:outline-none focus:ring-2 focus:ring-teal-300 text-slate-900 dark:text-[#e3e3e3] truncate"
            >
              <option value="">كل الفَرَش</option>
              <option value="__unassigned__">لم تُسجّل على فرشة بعد</option>
              {distinctFarshas.map((fn) => (
                <option key={fn} value={fn}>
                  فرشة #{toLatinDigits(fn)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 rounded-2xl p-4 text-xs font-bold">
          {error}
        </div>
      )}

      {/* Main Stock Table */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/90 dark:border-[#3c4043] shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-xs font-bold text-slate-500 dark:text-[#9aa0a6]">
            جارٍ تحميل أرصدة مخزن الإنتاج التام...
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <Boxes className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
              لا توجد موديلات في مخزن الإنتاج التام مطابقة للبحث
            </p>
            <p className="text-xs text-slate-400 font-semibold">
              يظهر الموديل هنا تلقائياً فور تسجيل أول دفعة دست له من قسم الدست.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] font-bold border-b border-slate-200 dark:border-[#3c4043]">
                <tr>
                  <th className="px-3 py-3">رقم الموديل</th>
                  <th className="px-3 py-3">المصنع</th>
                  <th className="px-3 py-3">وصف الموديل</th>
                  <th className="px-3 py-3 text-center">الكمية بالقطعة</th>
                  <th className="px-3 py-3 text-center">الكمية بالدستة</th>
                  {showPrices && <th className="px-3 py-3 text-center">سعر القطعة</th>}
                  {showPrices && <th className="px-3 py-3 text-center">الإجمالي</th>}
                  <th className="px-3 py-3 text-center">رقم الفرشة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                {filteredItems.map((item) => {
                  const isEditingPrice = editingPriceId === item.id;
                  const isEditingDesc = editingDescId === item.id;
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/70 dark:hover:bg-[#28292c]/80 align-middle">
                      {/* 1. Model Code + Thumbnail */}
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-2.5">
                          <ZoomableImage
                            src={item.model_image}
                            alt={item.model_code}
                            className="w-11 h-11 rounded-xl object-contain bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] p-0.5 shrink-0"
                          />
                          <span className="font-black text-sm text-slate-900 dark:text-[#e3e3e3] whitespace-nowrap">
                            {item.model_code}
                          </span>
                        </div>
                      </td>

                      {/* 2. Factory */}
                      <td className="px-3 py-3">
                        {item.factory_name ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-bold text-[11px] whitespace-nowrap">
                            <Building2 className="w-3 h-3" />
                            {item.factory_name}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      {/* 3. Description */}
                      <td className="px-3 py-3 max-w-[220px]">
                        {isEditingDesc ? (
                          <div className="flex items-center gap-1">
                            <input
                              type="text"
                              value={descDraft}
                              onChange={(e) => setDescDraft(e.target.value)}
                              className="w-full px-2 py-1 rounded-lg border border-teal-400 text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                            />
                            <button
                              type="button"
                              disabled={savingDesc}
                              onClick={() => handleSaveDesc(item)}
                              className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingDescId(null)}
                              className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 group">
                            <span className="font-semibold text-slate-700 dark:text-[#e3e3e3] truncate">
                              {item.description || '—'}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDescId(item.id);
                                setDescDraft(item.description || '');
                              }}
                              title="تعديل الوصف"
                              className="opacity-60 group-hover:opacity-100 p-1 rounded text-slate-400 hover:text-teal-700 dark:hover:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/50 cursor-pointer shrink-0"
                            >
                              <Edit3 className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </td>

                      {/* 4. Quantity in pieces (Available + Received / Sold) */}
                      <td className="px-3 py-3 text-center whitespace-nowrap">
                        <div className="font-black text-sm text-emerald-700 dark:text-emerald-300" dir="ltr">
                          {toLatinDigits(item.available_pieces.toLocaleString('en-US'))} قطعة
                        </div>
                        <div className="text-[10px] font-semibold text-slate-400" dir="ltr">
                          وارد: {toLatinDigits(item.total_received_pieces)} • مباع:{' '}
                          {toLatinDigits(item.total_sold_pieces)}
                        </div>
                      </td>

                      {/* 5. Quantity in dozens */}
                      <td className="px-3 py-3 text-center whitespace-nowrap">
                        <span className="inline-block px-2.5 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 font-black text-[11px]">
                          {formatDozensLabel(item.available_dozens, item.available_remainder_pieces)}
                        </span>
                      </td>

                      {/* 6. Unit Price */}
                      {showPrices && (
                        <td className="px-3 py-3 text-center whitespace-nowrap">
                          {isEditingPrice ? (
                            <div className="flex items-center justify-center gap-1">
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                value={priceDraft}
                                onChange={(e) => setPriceDraft(e.target.value)}
                                className="w-24 px-2 py-1 rounded-lg border border-amber-400 text-xs font-black text-center text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
                                dir="ltr"
                              />
                              <button
                                type="button"
                                disabled={savingPrice}
                                onClick={() => handleSavePrice(item)}
                                className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingPriceId(null)}
                                className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1.5">
                              <span className="font-black text-slate-900 dark:text-[#e3e3e3]" dir="ltr">
                                {formatMoney(item.unit_price)}
                              </span>
                              {canEditPrices && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingPriceId(item.id);
                                    setPriceDraft(String(item.unit_price ?? 0));
                                  }}
                                  title="تعديل سعر القطعة"
                                  className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[10px] font-black cursor-pointer"
                                >
                                  تعديل
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      )}

                      {/* 7. Total Value */}
                      {showPrices && (
                        <td className="px-3 py-3 text-center whitespace-nowrap font-black text-amber-800 dark:text-amber-300" dir="ltr">
                          {formatMoney(item.total_value)} ج.م
                        </td>
                      )}

                      {/* 8. Farsha Number */}
                      <td className="px-3 py-3 text-center whitespace-nowrap">
                        {item.farsha_number ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="px-2.5 py-1 rounded-full bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 border border-teal-300 dark:border-teal-800/60 font-black text-[11px]">
                              فرشة #{toLatinDigits(item.farsha_number)}
                            </span>
                            <button
                              type="button"
                              onClick={() => openFarshaModal(item)}
                              className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-[10px] cursor-pointer"
                            >
                              تعديل
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => openFarshaModal(item)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-[11px] shadow-2xs transition cursor-pointer"
                          >
                            <span>تسجيل دخول الفرشة</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Assign / Edit Farsha Number */}
      {farshaModalItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3">
          <form
            onSubmit={handleSaveFarsha}
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-full max-w-md p-5 shadow-2xl border border-slate-200 dark:border-[#3c4043] space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#3c4043] pb-3">
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  {farshaModalItem.farsha_number ? '✏️ تعديل رقم الفرشة' : '📥 تسجيل دخول الفرشة'}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-0.5">
                  الموديل: <strong className="text-slate-800 dark:text-[#e3e3e3]">{farshaModalItem.model_code}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFarshaModalItem(null)}
                className="p-1 rounded-full text-slate-400 hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
                اختر رقم الفرشة السريع:
              </label>
              <div className="grid grid-cols-5 gap-2">
                {QUICK_FARSHA_NUMBERS.map((num) => {
                  const selected = farshaInput.trim() === num;
                  return (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setFarshaInput(num)}
                      className={`py-2 rounded-xl text-xs font-black border transition cursor-pointer ${
                        selected
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-slate-50 dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-slate-800 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      #{num}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">
                أو أدخل رقم الفرشة يدوياً:
              </label>
              <input
                type="text"
                dir="ltr"
                value={farshaInput}
                onChange={(e) => setFarshaInput(e.target.value)}
                placeholder="مثال: 1 أو 2 أو A-12"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm font-black text-center focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#28292c]"
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              {farshaModalItem.farsha_number ? (
                <button
                  type="button"
                  onClick={() => setFarshaInput('')}
                  className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 text-xs font-bold cursor-pointer"
                >
                  مسح الرقم
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFarshaModalItem(null)}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={savingFarsha}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs cursor-pointer"
                >
                  {savingFarsha ? 'جارٍ الحفظ...' : 'حفظ رقم الفرشة'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default FinishedGoodsWarehouseView;
