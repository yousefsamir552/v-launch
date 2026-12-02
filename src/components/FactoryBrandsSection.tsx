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
  Lock
} from 'lucide-react';
import type { FactoryBrand } from '../types';

/**
 * قسم إدارة المصانع / البراندات داخل الإعدادات (البيانات العامة):
 * إنشاء مصنع جديد بالاسم + رفع لوجو اختياري عبر R2، تعديل الاسم أو الشعار، وتعطيل/تفعيل.
 */
export const FactoryBrandsSection: React.FC = () => {
  const { factories, addFactory, updateFactory, canManageFactories } = useApp();
  const canEdit = canManageFactories();

  // Create form state
  const [newName, setNewName] = useState('');
  const [newLogoUrl, setNewLogoUrl] = useState('');
  const [uploadingNew, setUploadingNew] = useState(false);
  const [submittingNew, setSubmittingNew] = useState(false);
  const [newError, setNewError] = useState('');

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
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
      setNewError(err?.message || 'فشل رفع شعار المصنع. يرجى المحاولة مرة أخرى.');
    } finally {
      setUploadingNew(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit || submittingNew || uploadingNew) return;
    const clean = newName.trim();
    if (!clean) {
      setNewError('اسم المصنع / البراند مطلوب');
      return;
    }
    setNewError('');
    setSubmittingNew(true);
    try {
      const res = await addFactory({
        name: clean,
        logo_url: newLogoUrl.trim(),
        is_active: true
      });
      if (res.success) {
        setNewName('');
        setNewLogoUrl('');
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
    setEditLogoUrl(fac.logo_url || '');
    setEditError('');
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditName('');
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
      setEditError(err?.message || 'فشل رفع شعار المصنع.');
    } finally {
      setUploadingEdit(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    if (!canEdit || savingEdit || uploadingEdit) return;
    const clean = editName.trim();
    if (!clean) {
      setEditError('اسم المصنع / البراند مطلوب');
      return;
    }
    setEditError('');
    setSavingEdit(true);
    try {
      const res = await updateFactory(id, {
        name: clean,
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

  return (
    <div className="bg-white dark:bg-slate-900 rounded-3xl p-4 sm:p-6 border border-slate-200/80 dark:border-slate-800 shadow-xs space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2.5 rounded-2xl bg-indigo-600 text-white shadow-xs shrink-0">
            <Building2 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-slate-100">
              المصانع / البراندات (Factories &amp; Brands)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              تسجيل المصانع والبراندات المعتمدة وشعاراتها لربطها بالموديلات في التصميم وورقة الدست ومخزن الإنتاج التام والفواتير.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="px-3 py-1 rounded-full bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-xs font-black">
            إجمالي: {factories.length}
          </span>
          {!canEdit && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
              <Lock className="w-3 h-3" />
              للعرض فقط
            </span>
          )}
        </div>
      </div>

      {/* Add Factory Form */}
      {canEdit && (
        <form
          onSubmit={handleCreate}
          className="bg-slate-50/80 dark:bg-slate-800/50 rounded-2xl p-4 border border-slate-200/80 dark:border-slate-800 space-y-3"
        >
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                اسم المصنع / البراند *
              </label>
              <input
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="مثال: براند جونيور، مصنع النخبة..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-xs font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="md:col-span-5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
                شعار المصنع (اختياري — يُرفع تلقائياً إلى R2)
              </label>
              <div className="flex items-center gap-2">
                <div className="w-10 h-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 flex items-center justify-center shrink-0 overflow-hidden">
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
                      ? 'bg-slate-200 dark:bg-slate-700 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-slate-700 cursor-wait'
                      : 'bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploadingNew ? 'جارٍ رفع الشعار...' : newLogoUrl ? 'تغيير الشعار' : 'رفع شعار (Logo)'}</span>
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

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={submittingNew || uploadingNew || !newName.trim()}
                className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black text-xs shadow-xs transition flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{submittingNew ? 'جارٍ الحفظ...' : 'إضافة'}</span>
              </button>
            </div>
          </div>

          {newError && (
            <p className="text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-2">
              {newError}
            </p>
          )}
        </form>
      )}

      {/* Factories List */}
      {factories.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center">
          <Building2 className="w-9 h-9 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
            لا توجد مصانع أو براندات مسجلة حتى الآن.
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            أضف أول مصنع / براند من النموذج أعلاه ليظهر في خيارات التصميم والفواتير.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-xs text-right">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-2.5 w-16 text-center">الشعار</th>
                <th className="px-4 py-2.5">اسم المصنع / البراند</th>
                <th className="px-4 py-2.5 text-center w-28">الحالة</th>
                {canEdit && <th className="px-4 py-2.5 text-center w-52">إجراءات</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {factories.map((fac) => {
                const isEditing = editingId === fac.id;
                return (
                  <tr
                    key={fac.id}
                    className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/60 transition ${
                      !fac.is_active ? 'bg-slate-50/60 dark:bg-slate-800/50 opacity-75' : ''
                    }`}
                  >
                    <td className="px-4 py-2.5 text-center">
                      <div className="w-10 h-10 mx-auto rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center overflow-hidden">
                        {(isEditing ? editLogoUrl : fac.logo_url) ? (
                          <img
                            src={isEditing ? editLogoUrl : fac.logo_url}
                            alt={fac.name}
                            className="w-full h-full object-contain p-0.5"
                          />
                        ) : (
                          <Building2 className="w-4 h-4 text-slate-400" />
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-2.5">
                      {isEditing ? (
                        <div className="space-y-2">
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full px-3 py-1.5 rounded-lg border border-indigo-300 dark:border-indigo-800/60 text-xs font-bold focus:ring-2 focus:ring-indigo-400 focus:outline-hidden text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-800/80"
                          />
                          <div className="flex items-center gap-2 flex-wrap">
                            <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[11px] font-bold cursor-pointer hover:bg-indigo-100 dark:hover:bg-indigo-950/70">
                              <Upload className="w-3 h-3" />
                              <span>{uploadingEdit ? 'جارٍ الرفع...' : 'رفع / تغيير الشعار'}</span>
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
                                className="px-2 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-400 text-[10px] font-bold border border-rose-200 dark:border-rose-800/60 cursor-pointer"
                              >
                                مسح الشعار
                              </button>
                            )}
                          </div>
                          {editError && (
                            <p className="text-[11px] font-bold text-rose-600 dark:text-rose-400">{editError}</p>
                          )}
                        </div>
                      ) : (
                        <span className="font-extrabold text-slate-900 dark:text-slate-100 text-sm">{fac.name}</span>
                      )}
                    </td>

                    <td className="px-4 py-2.5 text-center">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-black border ${
                          fac.is_active
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                            : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        {fac.is_active ? 'نشط' : 'معطّل'}
                      </span>
                    </td>

                    {canEdit && (
                      <td className="px-4 py-2.5 text-center">
                        {isEditing ? (
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              disabled={savingEdit || uploadingEdit}
                              onClick={() => handleSaveEdit(fac.id)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>حفظ</span>
                            </button>
                            <button
                              type="button"
                              onClick={cancelEdit}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>إلغاء</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => startEdit(fac)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[11px] font-bold cursor-pointer"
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
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
