import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { api } from '../api/client';
import {
  Building2,
  Upload,
  Plus,
  Edit3,
  Check,
  X,
  Power,
  Image as ImageIcon,
  Lock,
  Phone,
  MapPin,
  FileText,
  ChevronUp
} from 'lucide-react';
import type { FactoryBrand } from '../types';
import { ThumbImage } from './ZoomableImage';
import { toLatinDigits } from '../utils/latinDigits';

interface FactoryBrandsSectionProps {
  /** عند التفعيل يُعرض كقسم فرعي مدمج داخل كارت هوية المصنع الموحد. */
  embedded?: boolean;
}

/**
 * قسم المصانع التابعة / البراندات الفرعية (Sub-Brands) داخل هوية المصنع الموحدة:
 * - إنشاء مصنع تابع بالاسم، الوصف، الهاتف، العنوان، ملاحظة الفواتير، ورفع الشعار عبر R2.
 * - تعديل كامل البيانات والشعار، وتفعيل/تعطيل المصنع التابع.
 */
export const FactoryBrandsSection: React.FC<FactoryBrandsSectionProps> = ({ embedded = false }) => {
  const { factories, addFactory, updateFactory, canManageFactories } = useApp();
  const canEdit = canManageFactories();

  // Collapsible create form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newSubtitle, setNewSubtitle] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newInvoiceNote, setNewInvoiceNote] = useState('');
  const [newLogoUrl, setNewLogoUrl] = useState('');
  const [uploadingNew, setUploadingNew] = useState(false);
  const [submittingNew, setSubmittingNew] = useState(false);
  const [newError, setNewError] = useState('');

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editSubtitle, setEditSubtitle] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editInvoiceNote, setEditInvoiceNote] = useState('');
  const [editLogoUrl, setEditLogoUrl] = useState('');
  const [uploadingEdit, setUploadingEdit] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  const handleUploadNewLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setNewError('');
    setUploadingNew(true);
    try {
      const uploaded = await api.uploadImage(file, 'factories');
      setNewLogoUrl(uploaded.url);
    } catch (err: any) {
      setNewError(err?.message || 'فشل رفع شعار المصنع التابع. يرجى المحاولة مرة أخرى.');
    } finally {
      setUploadingNew(false);
    }
  };

  const resetCreateForm = () => {
    setNewName('');
    setNewSubtitle('');
    setNewPhone('');
    setNewAddress('');
    setNewInvoiceNote('');
    setNewLogoUrl('');
    setNewError('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || submittingNew || uploadingNew) return;
    const clean = newName.trim();
    if (!clean) {
      setNewError('اسم المصنع التابع / البراند مطلوب');
      return;
    }
    setNewError('');
    setSubmittingNew(true);
    try {
      const res = await addFactory({
        name: clean,
        subtitle: newSubtitle.trim(),
        phone: toLatinDigits(newPhone).trim(),
        address: newAddress.trim(),
        invoice_note: newInvoiceNote.trim(),
        logo_url: newLogoUrl.trim(),
        is_active: true
      });
      if (res.success) {
        resetCreateForm();
        setShowCreateForm(false);
      } else {
        setNewError(res.message);
      }
    } finally {
      setSubmittingNew(false);
    }
  };

  const startEdit = (fac: FactoryBrand) => {
    setEditingId(fac.id);
    setEditName(fac.name);
    setEditSubtitle(fac.subtitle || '');
    setEditPhone(fac.phone || '');
    setEditAddress(fac.address || '');
    setEditInvoiceNote(fac.invoice_note || '');
    setEditLogoUrl(fac.logo_url || '');
    setEditError('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName('');
    setEditSubtitle('');
    setEditPhone('');
    setEditAddress('');
    setEditInvoiceNote('');
    setEditLogoUrl('');
    setEditError('');
  };

  const handleUploadEditLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setEditError('');
    setUploadingEdit(true);
    try {
      const uploaded = await api.uploadImage(file, 'factories');
      setEditLogoUrl(uploaded.url);
    } catch (err: any) {
      setEditError(err?.message || 'فشل رفع شعار المصنع التابع.');
    } finally {
      setUploadingEdit(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    if (!canEdit || savingEdit || uploadingEdit) return;
    const clean = editName.trim();
    if (!clean) {
      setEditError('اسم المصنع التابع / البراند مطلوب');
      return;
    }
    setEditError('');
    setSavingEdit(true);
    try {
      const res = await updateFactory(id, {
        name: clean,
        subtitle: editSubtitle.trim(),
        phone: toLatinDigits(editPhone).trim(),
        address: editAddress.trim(),
        invoice_note: editInvoiceNote.trim(),
        logo_url: editLogoUrl.trim()
      });
      if (res.success) {
        cancelEdit();
      } else {
        setEditError(res.message);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleActive = async (fac: FactoryBrand) => {
    if (!canEdit) return;
    await updateFactory(fac.id, { is_active: !fac.is_active });
  };

  const wrapperClass = embedded
    ? 'pt-5 border-t border-slate-200 dark:border-[#3c4043] space-y-4'
    : 'bg-white dark:bg-[#1e1f20] rounded-3xl p-4 sm:p-6 border border-slate-200/80 dark:border-[#3c4043] shadow-xs space-y-5';

  return (
    <div className={wrapperClass}>
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="p-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-indigo-600 dark:text-[#8ab4f8] border border-slate-200 dark:border-[#3c4043] shrink-0">
            <Building2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm sm:text-base font-black text-slate-900 dark:text-[#e3e3e3]">
                المصانع التابعة / البراندات الفرعية (Sub-Brands)
              </h4>
              <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30 text-[11px] font-black tabular-nums">
                {toLatinDigits(factories.length)}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-[#c4c7c5] mt-0.5 leading-relaxed">
              تُستخدم المصانع التابعة في الموديلات والفواتير والمطبوعات الخاصة بها، بينما يبقى المصنع الأساسي هو هوية الموقع الرئيسية.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {canEdit ? (
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="w-full sm:w-auto justify-center px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer"
            >
              {showCreateForm ? (
                <>
                  <ChevronUp className="w-4 h-4" />
                  <span>إخفاء النموذج</span>
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  <span>إضافة مصنع تابع / صب براند</span>
                </>
              )}
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
              <Lock className="w-3 h-3" />
              للعرض فقط
            </span>
          )}
        </div>
      </div>

      {/* Collapsible Add Sub-Brand Form */}
      {canEdit && showCreateForm && (
        <form
          onSubmit={handleCreate}
          className="bg-slate-50 dark:bg-[#28292c] rounded-2xl p-4 border border-slate-200 dark:border-[#3c4043] space-y-4 animate-in fade-in duration-150"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">
                اسم المصنع التابع / البراند *
              </label>
              <input
                type="text"
                required
                maxLength={150}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="مثال: براند النخبة، كيدز لاين..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-bold focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">
                الوصف المختصر (اختياري)
              </label>
              <input
                type="text"
                maxLength={160}
                value={newSubtitle}
                onChange={(e) => setNewSubtitle(e.target.value)}
                placeholder="مثال: خط ملابس الأطفال القطنية"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-semibold focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1 flex items-center gap-1">
                <Phone className="w-3 h-3 text-slate-400 dark:text-[#8e918f]" />
                <span>رقم الهاتف (للفواتير والمطبوعات)</span>
              </label>
              <input
                type="text"
                dir="ltr"
                maxLength={60}
                value={newPhone}
                onChange={(e) => setNewPhone(toLatinDigits(e.target.value))}
                placeholder="01001234567"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-semibold text-start focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1 flex items-center gap-1">
                <MapPin className="w-3 h-3 text-slate-400 dark:text-[#8e918f]" />
                <span>العنوان</span>
              </label>
              <input
                type="text"
                maxLength={240}
                value={newAddress}
                onChange={(e) => setNewAddress(e.target.value)}
                placeholder="يُستخدم في مطبوعات البراند (أو يرث عنوان المصنع الأساسي)"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-semibold focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1 flex items-center gap-1">
                <FileText className="w-3 h-3 text-slate-400 dark:text-[#8e918f]" />
                <span>ملاحظة الفواتير (اختياري)</span>
              </label>
              <input
                type="text"
                maxLength={240}
                value={newInvoiceNote}
                onChange={(e) => setNewInvoiceNote(e.target.value)}
                placeholder="مثال: البضاعة ترد وتستبدل خلال 14 يوماً"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-xs font-semibold focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f]"
              />
            </div>

            <div className="min-w-0">
              <label className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3] mb-1">
                شعار البراند (R2 — اختياري)
              </label>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-xl bg-white border border-slate-300 dark:border-[#3c4043] flex items-center justify-center shrink-0 overflow-hidden">
                  {newLogoUrl ? (
                    <img
                      src={newLogoUrl}
                      alt="معاينة الشعار"
                      className="w-full h-full object-contain p-0.5"
                    />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-slate-400" />
                  )}
                </div>
                <label
                  className={`flex-1 justify-center px-3 py-2.5 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 border transition ${
                    uploadingNew
                      ? 'bg-slate-200 dark:bg-[#3c4043] text-slate-500 dark:text-[#8e918f] border-slate-300 dark:border-[#3c4043] cursor-wait'
                      : 'bg-white dark:bg-[#1e1f20] hover:bg-indigo-50 dark:hover:bg-[#8ab4f8]/10 text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/30'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingNew ? 'جارٍ الرفع...' : newLogoUrl ? 'تغيير الشعار' : 'رفع شعار'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleUploadNewLogo}
                    disabled={uploadingNew}
                    className="hidden"
                  />
                </label>
                {newLogoUrl && (
                  <button
                    type="button"
                    onClick={() => setNewLogoUrl('')}
                    className="p-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/70 border border-rose-200 dark:border-rose-800/60 cursor-pointer"
                    title="إزالة الشعار"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {newError && (
            <p className="text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-2">
              {newError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                resetCreateForm();
                setShowCreateForm(false);
              }}
              className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#1e1f20] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] text-xs font-bold cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={submittingNew || uploadingNew || !newName.trim()}
              className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{submittingNew ? 'جارٍ الحفظ...' : 'حفظ المصنع التابع'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Sub-Brands List */}
      {factories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-6 text-center bg-slate-50/50 dark:bg-[#28292c]/40">
          <Building2 className="w-8 h-8 text-slate-300 dark:text-[#8e918f] mx-auto mb-2" />
          <p className="text-xs font-bold text-slate-600 dark:text-[#e3e3e3]">
            لا توجد مصانع تابعة أو براندات فرعية مضافة حالياً.
          </p>
          <p className="text-[11px] text-slate-400 dark:text-[#8e918f] mt-1">
            جميع الموديلات والفواتير تستخدم هوية المصنع الأساسي تلقائياً حتى تضيف براند فرعي.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {factories.map((fac) => {
            const isEditing = editingId === fac.id;
            return (
              <div
                key={fac.id}
                className={`rounded-2xl border p-3.5 transition ${
                  isEditing
                    ? 'bg-slate-50 dark:bg-[#28292c] border-indigo-300 dark:border-[#8ab4f8]/50'
                    : !fac.is_active
                      ? 'bg-slate-50/70 dark:bg-[#28292c]/50 border-slate-200 dark:border-[#3c4043] opacity-75'
                      : 'bg-white dark:bg-[#28292c]/70 border-slate-200 dark:border-[#3c4043]'
                }`}
              >
                {isEditing ? (
                  <div className="space-y-3">
                    <div className="flex items-center gap-3">
                      <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 dark:border-[#3c4043] flex items-center justify-center overflow-hidden shrink-0">
                        <ThumbImage
                          src={editLogoUrl}
                          alt={editName || fac.name}
                          placeholderVariant="brand"
                          compactPlaceholder
                          className="w-full h-full object-contain p-1"
                        />
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <label className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-[#8ab4f8]/30 text-[11px] font-bold cursor-pointer">
                          <Upload className="w-3 h-3" />
                          <span>{uploadingEdit ? 'جارٍ الرفع...' : 'تغيير الشعار'}</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={handleUploadEditLogo}
                            disabled={uploadingEdit}
                            className="hidden"
                          />
                        </label>
                        {editLogoUrl && (
                          <button
                            type="button"
                            onClick={() => setEditLogoUrl('')}
                            className="px-2 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 text-[10px] font-bold border border-rose-200 dark:border-rose-800/60 cursor-pointer"
                          >
                            إزالة الشعار
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder="اسم المصنع التابع *"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20]"
                      />
                      <input
                        type="text"
                        value={editSubtitle}
                        onChange={(e) => setEditSubtitle(e.target.value)}
                        placeholder="الوصف المختصر"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20]"
                      />
                      <input
                        type="text"
                        dir="ltr"
                        value={editPhone}
                        onChange={(e) => setEditPhone(toLatinDigits(e.target.value))}
                        placeholder="رقم الهاتف"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-start text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20]"
                      />
                      <input
                        type="text"
                        value={editAddress}
                        onChange={(e) => setEditAddress(e.target.value)}
                        placeholder="العنوان"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20]"
                      />
                      <input
                        type="text"
                        value={editInvoiceNote}
                        onChange={(e) => setEditInvoiceNote(e.target.value)}
                        placeholder="ملاحظة الفواتير"
                        className="sm:col-span-2 w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] bg-white dark:bg-[#1e1f20]"
                      />
                    </div>

                    {editError && (
                      <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">
                        {editError}
                      </p>
                    )}

                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={cancelEdit}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-[#1e1f20] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#c4c7c5] text-[11px] font-bold cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>إلغاء</span>
                      </button>
                      <button
                        type="button"
                        disabled={savingEdit || uploadingEdit}
                        onClick={() => handleSaveEdit(fac.id)}
                        className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{savingEdit ? 'جارٍ الحفظ...' : 'حفظ التعديلات'}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-12 h-12 rounded-xl bg-white border border-slate-200 dark:border-[#3c4043] flex items-center justify-center overflow-hidden shrink-0">
                        <ThumbImage
                          src={fac.logo_url}
                          alt={fac.name}
                          placeholderVariant="brand"
                          compactPlaceholder
                          className="w-full h-full object-contain p-1"
                        />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-extrabold text-slate-900 dark:text-[#e3e3e3] text-sm truncate">
                            {fac.name}
                          </span>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-black border ${
                              fac.is_active
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                : 'bg-slate-100 dark:bg-[#1e1f20] text-slate-500 dark:text-[#8e918f] border-slate-200 dark:border-[#3c4043]'
                            }`}
                          >
                            {fac.is_active ? 'نشط' : 'معطّل'}
                          </span>
                        </div>
                        {fac.subtitle && (
                          <p className="text-[11px] font-semibold text-slate-600 dark:text-[#c4c7c5] truncate">
                            {fac.subtitle}
                          </p>
                        )}
                        {(fac.phone || fac.address) && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-semibold text-slate-500 dark:text-[#8e918f]">
                            {fac.phone && (
                              <span className="inline-flex items-center gap-1" dir="ltr">
                                <Phone className="w-2.5 h-2.5 shrink-0" />
                                {toLatinDigits(fac.phone)}
                              </span>
                            )}
                            {fac.address && (
                              <span className="inline-flex items-center gap-1 truncate">
                                <MapPin className="w-2.5 h-2.5 shrink-0" />
                                {fac.address}
                              </span>
                            )}
                          </div>
                        )}
                        {fac.invoice_note && (
                          <p className="text-[10px] text-slate-500 dark:text-[#8e918f] line-clamp-1">
                            ملاحظة الفواتير: {fac.invoice_note}
                          </p>
                        )}
                      </div>
                    </div>

                    {canEdit && (
                      <div className="flex flex-col sm:flex-row items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEdit(fac)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-[#1e1f20] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>تعديل</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleActive(fac)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                            fac.is_active
                              ? 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-950/70 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                              : 'bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                          }`}
                        >
                          <Power className="w-3.5 h-3.5" />
                          <span>{fac.is_active ? 'تعطيل' : 'تفعيل'}</span>
                        </button>
                      </div>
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
};
