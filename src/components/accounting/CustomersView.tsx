import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  UserCheck,
  Plus,
  Search,
  RefreshCw,
  Edit3,
  X,
  Check,
  Phone,
  MapPin,
  Percent,
  Receipt,
  ArrowUpDown,
  Filter
} from 'lucide-react';
import { api } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { toLatinDigits } from '../../utils/latinDigits';
import { useModalBackHandler } from '../../utils/mobileBackNav';
import type { AccountingCustomer } from '../../types';

const formatMoney = (val: number | null | undefined): string =>
  toLatinDigits(
    Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })
  );

const formatPercent = (val: number | null | undefined): string =>
  toLatinDigits(
    `${Number(val || 0).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    })}%`
  );

type DiscountFilter = 'all' | 'with_discount' | 'no_discount';
type CustomerSortKey =
  | 'total_desc'
  | 'total_asc'
  | 'discount_desc'
  | 'discount_asc'
  | 'newest'
  | 'oldest'
  | 'name_asc';

export const CustomersView: React.FC = () => {
  const { addFlashMessage } = useApp();

  const [customers, setCustomers] = useState<AccountingCustomer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Search, filter & sort
  const [searchTerm, setSearchTerm] = useState('');
  const [discountFilter, setDiscountFilter] = useState<DiscountFilter>('all');
  const [sortBy, setSortBy] = useState<CustomerSortKey>('total_desc');

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<AccountingCustomer | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [discountInput, setDiscountInput] = useState('0');
  const [phoneInput, setPhoneInput] = useState('');
  const [addressInput, setAddressInput] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  useModalBackHandler(modalOpen, () => setModalOpen(false));

  const fetchCustomers = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const data = await api.getAccountingCustomers({ sort: 'total_desc' });
      setCustomers(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setError(err?.message || 'تعذر تحميل حسابات العملاء');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomers();
  }, [fetchCustomers]);

  const openCreateModal = () => {
    setEditingCustomer(null);
    setNameInput('');
    setDiscountInput('0');
    setPhoneInput('');
    setAddressInput('');
    setFormError('');
    setModalOpen(true);
  };

  const openEditModal = (customer: AccountingCustomer) => {
    setEditingCustomer(customer);
    setNameInput(customer.name || '');
    setDiscountInput(toLatinDigits(String(customer.discount_percentage ?? 0)));
    setPhoneInput(customer.phone || '');
    setAddressInput(customer.address || '');
    setFormError('');
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const cleanName = nameInput.trim();
    if (!cleanName) {
      setFormError('اسم العميل إجباري.');
      return;
    }

    const cleanDiscStr = toLatinDigits(discountInput).trim();
    if (cleanDiscStr === '') {
      setFormError('نسبة الخصم % إجبارية (أدخل 0 إذا لم يوجد خصم).');
      return;
    }
    const parsedDisc = Number(cleanDiscStr);
    if (!Number.isFinite(parsedDisc) || parsedDisc < 0 || parsedDisc > 100) {
      setFormError('نسبة الخصم % يجب أن تكون رقماً بين 0 و 100.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: cleanName,
        discount_percentage: Number(parsedDisc.toFixed(2)),
        phone: toLatinDigits(phoneInput).trim(),
        address: addressInput.trim()
      };

      if (editingCustomer) {
        const updated = await api.updateAccountingCustomer(editingCustomer.id, payload);
        setCustomers((prev) =>
          prev.map((c) => (c.id === editingCustomer.id ? updated : c))
        );
        addFlashMessage(`تم تحديث بيانات العميل «${updated.name}» بنجاح`, 'success');
      } else {
        const created = await api.createAccountingCustomer(payload);
        setCustomers((prev) => [created, ...prev]);
        addFlashMessage(`تم إنشاء حساب العميل «${created.name}» بنجاح`, 'success');
      }
      setModalOpen(false);
    } catch (err: any) {
      setFormError(err?.message || 'تعذر حفظ بيانات العميل');
    } finally {
      setSaving(false);
    }
  };

  const filteredAndSorted = useMemo(() => {
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const list = customers.filter((c) => {
      if (discountFilter === 'with_discount' && Number(c.discount_percentage || 0) <= 0) {
        return false;
      }
      if (discountFilter === 'no_discount' && Number(c.discount_percentage || 0) > 0) {
        return false;
      }
      if (!q) return true;
      const haystack = `${c.name} ${toLatinDigits(c.phone || '')} ${c.address || ''}`.toLowerCase();
      return haystack.includes(q);
    });

    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'total_desc':
          return (b.total_invoiced_amount || 0) - (a.total_invoiced_amount || 0);
        case 'total_asc':
          return (a.total_invoiced_amount || 0) - (b.total_invoiced_amount || 0);
        case 'discount_desc':
          return (b.discount_percentage || 0) - (a.discount_percentage || 0);
        case 'discount_asc':
          return (a.discount_percentage || 0) - (b.discount_percentage || 0);
        case 'newest':
          return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        case 'oldest':
          return String(a.created_at || '').localeCompare(String(b.created_at || ''));
        case 'name_asc':
          return (a.name || '').localeCompare(b.name || '', 'ar');
        default:
          return 0;
      }
    });
  }, [customers, searchTerm, discountFilter, sortBy]);

  const stats = useMemo(() => {
    const totalCustomers = customers.length;
    const withDiscountCount = customers.filter(
      (c) => Number(c.discount_percentage || 0) > 0
    ).length;
    const totalInvoicesAmount = customers.reduce(
      (acc, c) => acc + Number(c.total_invoiced_amount || 0),
      0
    );
    const totalInvoicesCount = customers.reduce(
      (acc, c) => acc + Number(c.invoices_count || 0),
      0
    );
    return {
      totalCustomers,
      withDiscountCount,
      totalInvoicesAmount,
      totalInvoicesCount
    };
  }, [customers]);

  return (
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
            <UserCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight">
              حسابات العملاء
            </h1>
            <p className="text-xs font-bold text-slate-500 mt-0.5">
              إدارة عملاء قسم الحسابات ونسب الخصم الخاصة بكل عميل ومتابعة إجمالي الفواتير الفعّالة
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => fetchCustomers()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>تحديث</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>➕ إنشاء عميل</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold text-slate-500">إجمالي العملاء</p>
          <p className="text-2xl font-black text-slate-900 mt-1" dir="ltr">
            {toLatinDigits(stats.totalCustomers.toLocaleString('en-US'))}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-emerald-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold text-emerald-700">عملاء بنسبة خصم</p>
          <p className="text-2xl font-black text-emerald-700 mt-1" dir="ltr">
            {toLatinDigits(stats.withDiscountCount.toLocaleString('en-US'))}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold text-slate-500">إجمالي الفواتير الفعّالة</p>
          <p className="text-2xl font-black text-slate-900 mt-1" dir="ltr">
            {toLatinDigits(stats.totalInvoicesCount.toLocaleString('en-US'))}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-indigo-200/80 p-4 shadow-2xs">
          <p className="text-[11px] font-bold text-indigo-700">إجمالي مبيعات العملاء (صافي)</p>
          <p className="text-2xl font-black text-indigo-700 mt-1" dir="ltr">
            {formatMoney(stats.totalInvoicesAmount)}
          </p>
        </div>
      </div>

      {/* Search, Filter & Sort Toolbar */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs p-4 flex flex-col lg:flex-row items-stretch lg:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="ابحث باسم العميل أو رقم التليفون أو العنوان..."
            className="w-full pr-10 pl-4 py-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 focus:bg-white focus:border-emerald-400 focus:ring-2 focus:ring-emerald-100 text-xs font-bold text-slate-800 outline-none transition"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-2xl">
            <Filter className="w-3.5 h-3.5 text-slate-500 mr-1.5" />
            {(
              [
                { key: 'all', label: 'الكل' },
                { key: 'with_discount', label: 'بخصم' },
                { key: 'no_discount', label: 'بدون خصم' }
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setDiscountFilter(opt.key)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-bold transition cursor-pointer ${
                  discountFilter === opt.key
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-2xl px-3 py-1.5">
            <ArrowUpDown className="w-3.5 h-3.5 text-slate-500" />
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as CustomerSortKey)}
              className="bg-transparent text-xs font-bold text-slate-700 outline-none cursor-pointer"
            >
              <option value="total_desc">إجمالي الفواتير: الأعلى للأقل</option>
              <option value="total_asc">إجمالي الفواتير: الأقل للأعلى</option>
              <option value="discount_desc">نسبة الخصم: الأعلى للأقل</option>
              <option value="discount_asc">نسبة الخصم: الأقل للأعلى</option>
              <option value="newest">الأحدث إضافة</option>
              <option value="oldest">الأقدم إضافة</option>
              <option value="name_asc">الاسم (أ - ي)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Customers Table */}
      <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs overflow-hidden">
        {error ? (
          <div className="p-8 text-center text-rose-600 text-xs font-bold">{error}</div>
        ) : loading ? (
          <div className="p-10 text-center text-slate-400 text-xs font-bold">
            جاري تحميل حسابات العملاء...
          </div>
        ) : filteredAndSorted.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <UserCheck className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-black text-slate-600">
              {customers.length === 0
                ? 'لا يوجد عملاء مسجّلون بعد'
                : 'لا توجد نتائج مطابقة للبحث أو الفلتر'}
            </p>
            {customers.length === 0 && (
              <button
                type="button"
                onClick={openCreateModal}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إنشاء أول عميل</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right min-w-[780px]">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-black">
                <tr>
                  <th className="px-4 py-3.5 text-center w-12">م</th>
                  <th className="px-4 py-3.5">اسم العميل</th>
                  <th className="px-4 py-3.5 text-center">نسبة الخصم %</th>
                  <th className="px-4 py-3.5">رقم التليفون</th>
                  <th className="px-4 py-3.5">العنوان</th>
                  <th className="px-4 py-3.5 text-center">عدد الفواتير الفعّالة</th>
                  <th className="px-4 py-3.5 text-center">إجمالي الفواتير</th>
                  <th className="px-4 py-3.5 text-center w-28">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredAndSorted.map((customer, idx) => {
                  const hasDiscount = Number(customer.discount_percentage || 0) > 0;
                  return (
                    <tr key={customer.id} className="hover:bg-slate-50/70 transition">
                      <td className="px-4 py-3.5 text-center font-mono font-bold text-slate-400" dir="ltr">
                        {toLatinDigits(String(idx + 1))}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-black text-slate-900 text-sm">{customer.name}</div>
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span
                          dir="ltr"
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-mono font-black text-[11px] border ${
                            hasDiscount
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {formatPercent(customer.discount_percentage)}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        {customer.phone ? (
                          <span className="inline-flex items-center gap-1.5 font-mono font-bold text-slate-700" dir="ltr">
                            <Phone className="w-3.5 h-3.5 text-slate-400" />
                            {toLatinDigits(customer.phone)}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 max-w-[220px]">
                        {customer.address ? (
                          <span className="inline-flex items-center gap-1 text-slate-600 font-semibold line-clamp-2">
                            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span>{customer.address}</span>
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <span
                          dir="ltr"
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-mono font-black text-[11px]"
                        >
                          <Receipt className="w-3 h-3 text-slate-500" />
                          {toLatinDigits(String(customer.invoices_count || 0))}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-center font-mono font-black text-indigo-700 text-sm" dir="ltr">
                        {formatMoney(customer.total_invoiced_amount)}
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <button
                          type="button"
                          onClick={() => openEditModal(customer)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-emerald-600 hover:text-white text-slate-700 font-bold text-[11px] transition cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>تعديل</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create / Edit Customer Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !saving && setModalOpen(false)}
        >
          <div
            className="w-full max-w-lg bg-white rounded-3xl border border-slate-200 shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-black text-slate-900">
                    {editingCustomer ? `تعديل بيانات العميل — ${editingCustomer.name}` : 'إنشاء عميل جديد'}
                  </h2>
                  <p className="text-[11px] font-bold text-slate-500">
                    نسبة الخصم تُسحب تلقائياً عند إنشاء فواتير هذا العميل
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !saving && setModalOpen(false)}
                className="w-8 h-8 rounded-xl hover:bg-slate-200/70 flex items-center justify-center text-slate-500 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-6 space-y-4">
              {formError && (
                <div className="p-3 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-xs font-black text-slate-700 mb-1.5">
                  اسم العميل <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="مثال: شركة الأندلس للتجارة"
                  className="w-full px-3.5 py-2.5 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 text-xs font-bold text-slate-900 outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 mb-1.5">
                  نسبة الخصم % <span className="text-rose-600">*</span>
                </label>
                <div className="relative">
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    dir="ltr"
                    value={discountInput}
                    onChange={(e) => setDiscountInput(toLatinDigits(e.target.value))}
                    placeholder="0"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 text-xs font-mono font-black text-slate-900 outline-none text-left"
                  />
                  <Percent className="w-4 h-4 text-emerald-600 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>
                <p className="text-[11px] font-semibold text-slate-400 mt-1">
                  أدخل قيمة من 0 إلى 100 (القيمة الافتراضية 0 بدون خصم)
                </p>
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 mb-1.5">
                  رقم التليفون <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(toLatinDigits(e.target.value))}
                  placeholder="010xxxxxxxx"
                  className="w-full px-3.5 py-2.5 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 text-xs font-mono font-bold text-slate-900 outline-none text-left"
                />
              </div>

              <div>
                <label className="block text-xs font-black text-slate-700 mb-1.5">
                  العنوان <span className="text-slate-400 font-semibold">(اختياري)</span>
                </label>
                <textarea
                  rows={2}
                  value={addressInput}
                  onChange={(e) => setAddressInput(e.target.value)}
                  placeholder="العنوان بالتفصيل..."
                  className="w-full px-3.5 py-2.5 rounded-2xl border border-slate-200 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 text-xs font-bold text-slate-900 outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setModalOpen(false)}
                  className="px-5 py-2.5 rounded-2xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
                >
                  <Check className="w-4 h-4" />
                  <span>{saving ? 'جاري الحفظ...' : editingCustomer ? 'حفظ التعديلات' : 'إنشاء العميل'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
