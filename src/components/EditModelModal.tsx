import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useBranding } from '../context/BrandingContext';
import { api } from '../api/client';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { ModelRoutingBuilderModal } from './ModelRoutingBuilderModal';
import { getOriginalImageUrl } from '../utils/mediaUrl';
import { ThumbImage } from './ZoomableImage';
import {
  AIModelFabricScanner,
  AiMatchedFabricSelection,
  resolveGarmentPartFromAi
} from './AIModelFabricScanner';
import { X, Upload, Layers, FileText, Lock, Image as ImageIcon, Building2 } from 'lucide-react';
import { toLatinDigits } from '../utils/latinDigits';
import {
  DesignModel,
  GarmentComposition,
  GarmentPart,
  GARMENT_COMPOSITION_LABELS,
  DEFAULT_GARMENT_COMPOSITION,
  getPartLabel
} from '../types';

interface EditModelModalProps {
  model: DesignModel;
  onClose: () => void;
}

/**
 * نافذة تعديل البيانات الأساسية للموديل من قسم التصميم.
 * تتيح تغيير الصورة والكود والنوع وفئة المقاسات وتكوين القطع والعدد المستهدف
 * وملاحظات التصميم، ثم تحفظها عبر `updateDesignModelBasicInfo`.
 */
export const EditModelModal: React.FC<EditModelModalProps> = ({ model, onClose }) => {
  useModalBackHandler(true, onClose);
  const {
    models,
    sizeDefs,
    factories,
    requirements,
    updateDesignModelBasicInfo,
    addModelRequirement,
    addFlashMessage,
    canAddDesignNotes
  } = useApp();
  const liveModel = models.find((m) => m.id === model.id) || model;
  const isCustomRouting = liveModel.routing_mode === 'custom';
  const { branding } = useBranding();
  const mainFactoryName = branding.company_name || 'Joneer';
  const canWriteNotes = canAddDesignNotes();

  const [modelCode, setModelCode] = useState(model.model_code || '');
  const [modelType, setModelType] = useState(model.model_type || 'أولادي');
  const [factoryId, setFactoryId] = useState(model.factory_id || model.factory || '');
  const [sizeCategoryId, setSizeCategoryId] = useState(model.size_category_id || '');
  const initialCleanImage = getOriginalImageUrl(model.image);
  const [imageUrl, setImageUrl] = useState(initialCleanImage);
  const [imagePreview, setImagePreview] = useState<string | null>(initialCleanImage || null);
  const [selectedImageFile, setSelectedImageFile] = useState<File | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [imageError, setImageError] = useState('');
  const [pendingFabrics, setPendingFabrics] = useState<
    Array<{
      fabric_color_id: string;
      fabric_color_code: string;
      fabric_color_name: string;
      fabric_color_hex: string;
      fabric_name: string;
      fabric_unit: string;
      part: GarmentPart;
      planned_quantity: string;
    }>
  >([]);
  const [targetCutQuantity, setTargetCutQuantity] = useState<number>(
    model.target_cut_quantity || 500
  );
  const [designNotes, setDesignNotes] = useState(model.design_notes || '');
  const [garmentComposition, setGarmentComposition] = useState<GarmentComposition>(
    (model.garment_composition as GarmentComposition) || DEFAULT_GARMENT_COMPOSITION
  );
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [showRoutingBuilder, setShowRoutingBuilder] = useState(false);

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // اسمح بإعادة اختيار نفس الملف مرة أخرى.
    e.target.value = '';
    if (!file) return;

    setImageError('');
    setSelectedImageFile(file);
    setUploadingImage(true);
    try {
      const uploaded = await api.uploadImage(file, 'models');
      setImageUrl(uploaded.url);
      setImagePreview(uploaded.url);
    } catch (err: any) {
      // لا نمسح الصورة الحالية عند فشل الرفع.
      setSelectedImageFile(null);
      setImageError(err?.message || 'فشل رفع صورة الموديل. يرجى المحاولة مرة أخرى.');
    } finally {
      setUploadingImage(false);
    }
  };

  const existingColorIds = new Set(
    requirements.filter((r) => r.model_id === model.id).map((r) => r.color_id)
  );

  const handleApplyAiScannedFabrics = (items: AiMatchedFabricSelection[]) => {
    setPendingFabrics((prev) => {
      const next = [...prev];
      items.forEach((item) => {
        const mappedPart = resolveGarmentPartFromAi(item.intended_part, item.part_type);
        const alreadyQueued = next.some(
          (row) => row.fabric_color_id === item.fabric_color_id && row.part === mappedPart
        );
        if (!alreadyQueued) {
          next.push({
            fabric_color_id: item.fabric_color_id,
            fabric_color_code: item.fabric_color_code,
            fabric_color_name: item.fabric_color_name,
            fabric_color_hex: item.fabric_color_hex,
            fabric_name: item.fabric_name,
            fabric_unit: item.fabric_unit,
            part: mappedPart,
            planned_quantity: '0'
          });
        }
      });
      return next;
    });
    addFlashMessage(
      `تمت تعبئة ${toLatinDigits(items.length)} قماش للمراجعة قبل حفظ تعديلات الموديل`,
      'success'
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || uploadingImage) return;

    if (!modelCode.trim()) {
      setFormError('كود الموديل مطلوب ولا يمكن أن يكون فارغاً.');
      return;
    }
    if (!targetCutQuantity || targetCutQuantity < 1) {
      setFormError('العدد المستهدف للقص يجب أن يكون 1 على الأقل.');
      return;
    }

    setFormError('');
    setSaving(true);
    try {
      const updates: Parameters<typeof updateDesignModelBasicInfo>[1] = {
        model_code: modelCode.trim(),
        model_type: modelType,
        factory_id: factoryId || null,
        size_category_id: sizeCategoryId,
        ...(isCustomRouting ? {} : { garment_composition: garmentComposition }),
        target_cut_quantity: Math.max(1, Number(targetCutQuantity) || 1),
        design_notes: designNotes
      };
      // لا نرسل الصورة إلا إذا تم تغييرها فعلاً (لتجنّب حفظ الصورة الافتراضية).
      if (imageUrl !== (model.image || '')) {
        updates.image = imageUrl || '';
      }

      const res = await updateDesignModelBasicInfo(model.id, updates);
      if (res.success) {
        if (pendingFabrics.length > 0) {
          let addedCount = 0;
          pendingFabrics.forEach((row) => {
            const qty = Math.max(0, parseFloat(toLatinDigits(row.planned_quantity)) || 0);
            const reqRes = addModelRequirement(model.id, row.fabric_color_id, getPartLabel(row.part), qty);
            if (reqRes.success) {
              addedCount += 1;
            }
          });
          if (addedCount > 0) {
            addFlashMessage(
              `تم ربط ${toLatinDigits(addedCount)} قماش بالموديل بنجاح`,
              'success'
            );
          }
        }
        onClose();
      } else {
        setFormError(res.message || 'فشل تحديث بيانات الموديل');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150 my-auto">
        <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
          <div>
            <h3 className="font-extrabold text-lg text-slate-900 dark:text-[#e3e3e3]">✏️ تعديل بيانات الموديل</h3>
            <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-0.5">
              الموديل الحالي: <span className="font-bold text-slate-700 dark:text-[#e3e3e3]">{model.model_code}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer disabled:opacity-40"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 mt-4">
          {/* 1) صورة الموديل */}
          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">صورة الموديل</label>
            <div className="border-2 border-dashed border-slate-300 dark:border-[#3c4043] rounded-xl p-4 text-center hover:bg-slate-50 dark:hover:bg-[#28292c]/80 transition cursor-pointer relative">
              <input
                type="file"
                accept="image/*"
                disabled={saving || uploadingImage}
                onChange={handleImageFileChange}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-not-allowed"
              />
              {uploadingImage ? (
                <div className="flex flex-col items-center">
                  <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">جارٍ رفع الصورة...</span>
                </div>
              ) : imagePreview ? (
                <div className="flex flex-col items-center gap-1">
                  <ThumbImage
                    src={imagePreview}
                    alt={model.model_code}
                    placeholderVariant="model"
                    className="w-28 h-28 object-contain bg-white dark:bg-[#28292c] mx-auto rounded-xl border border-slate-200 dark:border-[#3c4043] p-1"
                  />
                  <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                    اضغط لتغيير الصورة الحالية
                  </span>
                </div>
              ) : (
                <div className="flex flex-col items-center">
                  <ImageIcon className="w-7 h-7 text-slate-400 dark:text-[#9aa0a6] mb-1" />
                  <Upload className="w-5 h-5 text-slate-400 dark:text-[#9aa0a6] mb-1" />
                  <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                    اضغط لرفع صورة الموديل من جهازك
                  </span>
                  <span className="text-[10px] text-slate-400 dark:text-[#9aa0a6] mt-0.5">PNG, JPG حتى 10 ميجابايت</span>
                </div>
              )}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              {imageError ? (
                <p className="text-[10px] font-bold text-rose-600 dark:text-rose-400">{imageError}</p>
              ) : (
                <span />
              )}
              {imagePreview && (
                <button
                  type="button"
                  disabled={saving || uploadingImage}
                  onClick={() => {
                    setImageUrl('');
                    setImagePreview(null);
                    setSelectedImageFile(null);
                  }}
                  className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer disabled:opacity-40"
                >
                  إزالة الصورة
                </button>
              )}
            </div>

            {Boolean(selectedImageFile || imagePreview) && (
              <div className="mt-2.5">
                <AIModelFabricScanner
                  imageFile={selectedImageFile}
                  modelId={!selectedImageFile && imagePreview ? model.id : null}
                  hasImage={Boolean(selectedImageFile || imagePreview)}
                  disabled={saving || uploadingImage}
                  onApplySelection={handleApplyAiScannedFabrics}
                />
              </div>
            )}

            {pendingFabrics.length > 0 && (
              <div className="mt-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/60 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                    أقمشة مضافة من المسح ({toLatinDigits(pendingFabrics.length)}) — تُحفظ عند الضغط على «حفظ تعديلات الموديل»
                  </span>
                  <button
                    type="button"
                    onClick={() => setPendingFabrics([])}
                    className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                  >
                    مسح الكل
                  </button>
                </div>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {pendingFabrics.map((row, idx) => (
                    <div
                      key={`${row.fabric_color_id}-${row.part}-${idx}`}
                      className="flex flex-wrap items-center gap-2 rounded-lg bg-white dark:bg-[#1e1f20] border border-emerald-200/80 dark:border-[#3c4043] p-2"
                    >
                      <span
                        className="w-3.5 h-3.5 rounded border border-slate-300 dark:border-[#5f6368] shrink-0"
                        style={{ backgroundColor: row.fabric_color_hex }}
                      />
                      <span dir="ltr" className="font-mono text-[11px] font-black text-slate-900 dark:text-[#e3e3e3]">
                        {toLatinDigits(row.fabric_color_code)}
                      </span>
                      <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] truncate flex-1 min-w-[90px]">
                        {row.fabric_name}
                        {row.fabric_color_name ? ` (${row.fabric_color_name})` : ''}
                        {existingColorIds.has(row.fabric_color_id) && (
                          <span className="ms-1 text-[10px] text-amber-600 dark:text-amber-400">
                            (مربوط مسبقاً)
                          </span>
                        )}
                      </span>
                      <select
                        value={row.part}
                        onChange={(e) => {
                          const nextPart = e.target.value as GarmentPart;
                          setPendingFabrics((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, part: nextPart } : item))
                          );
                        }}
                        className="px-2 py-1 rounded-lg border border-slate-300 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-[11px] font-bold text-slate-800 dark:text-[#e3e3e3]"
                      >
                        <option value="shirt">تيشرت / علوي</option>
                        <option value="pants">بنطلون / سفلي</option>
                        <option value="jacket">جاكيت</option>
                        <option value="single">قطعة واحدة</option>
                      </select>
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        dir="ltr"
                        value={row.planned_quantity}
                        onChange={(e) => {
                          const val = toLatinDigits(e.target.value);
                          setPendingFabrics((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, planned_quantity: val } : item
                            )
                          );
                        }}
                        title={`الكمية المخططة (${row.fabric_unit})`}
                        placeholder="0"
                        className="w-16 px-2 py-1 text-center font-mono text-[11px] font-bold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setPendingFabrics((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-1 text-rose-500 hover:text-rose-700 cursor-pointer"
                        aria-label="حذف القماش من القائمة"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* 2) كود الموديل */}
          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">كود الموديل *</label>
            <input
              type="text"
              required
              dir="ltr"
              maxLength={100}
              disabled={saving}
              value={modelCode}
              onChange={(e) => setModelCode(e.target.value.toUpperCase())}
              placeholder="مثال: M-101"
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-sm font-bold text-left focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
            />
          </div>

          {/* 3) نوع الموديل + العدد المستهدف */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">نوع الموديل</label>
              <select
                value={modelType}
                disabled={saving}
                onChange={(e) => setModelType(e.target.value)}
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
              >
                <option value="أولادي">أولادي</option>
                <option value="بناتي">بناتي</option>
                <option value="رجالي">رجالي</option>
                <option value="حريمي">حريمي</option>
                {modelType &&
                  !['أولادي', 'بناتي', 'رجالي', 'حريمي'].includes(modelType) && (
                    <option value={modelType}>{modelType}</option>
                  )}
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                العدد المستهدف للقص *
              </label>
              <input
                type="number"
                min="1"
                required
                disabled={saving}
                value={targetCutQuantity}
                onChange={(e) => setTargetCutQuantity(Number(e.target.value) || 0)}
                placeholder="مثال: 500"
                className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-sm font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
              />
            </div>
          </div>

          {/* 3.5) المصنع / البراند */}
          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1 flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>المصنع / البراند (اختياري)</span>
            </label>
            <select
              value={factoryId}
              disabled={saving}
              onChange={(e) => setFactoryId(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
            >
              <option value="">المصنع الأساسي ({mainFactoryName}) — الافتراضي</option>
              {factories
                .filter((f) => f.is_active || f.id === factoryId)
                .map((fac) => (
                  <option key={fac.id} value={fac.id}>
                    مصنع تابع: {fac.name}
                    {!fac.is_active ? ' (معطّل)' : ''}
                  </option>
                ))}
            </select>
          </div>

          {/* 4) فئة المقاسات */}
          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
              فئة المقاسات المعتمدة
            </label>
            <select
              value={sizeCategoryId}
              disabled={saving}
              onChange={(e) => setSizeCategoryId(e.target.value)}
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
            >
              <option value="">-- بدون فئة مقاسات محددة --</option>
              {sizeDefs.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name} ({sc.values})
                </option>
              ))}
            </select>
          </div>

          {/* 5) خط سير الموديل / النظام التقليدي */}
          {isCustomRouting ? (
            <div className="rounded-xl bg-emerald-50/75 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-xs font-extrabold text-emerald-950 dark:text-emerald-200">
                    🔀 خط سير الموديل الديناميكي
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black">
                    مسار مخصص
                  </span>
                </div>
                <span className="text-[11px] font-bold text-emerald-800/85 dark:text-emerald-300/85 block">
                  {toLatinDigits((liveModel.routing_groups || []).length)} مجموعة •{' '}
                  {toLatinDigits((liveModel.routing_pieces_summary || []).length)} قطعة
                </span>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setShowRoutingBuilder(true)}
                className="px-3.5 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                🔀 تعديل خط سير الموديل
              </button>
            </div>
          ) : (
            <div className="rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 p-3.5 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 text-[11px] font-black">
                    يعمل بالنظام التقليدي (Legacy)
                  </span>
                  <span className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5]">
                    ({GARMENT_COMPOSITION_LABELS[garmentComposition]})
                  </span>
                </div>
                <span className="text-[10px] font-bold text-amber-800/85 dark:text-amber-300/85 block">
                  يمكنك الترقية والتحويل إلى خط سير الموديل الديناميكي مع خيار حفظ الخامات أو استردادها
                </span>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setShowRoutingBuilder(true)}
                className="px-3.5 py-1.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition cursor-pointer disabled:opacity-50 shrink-0"
              >
                🔀 خط سير الموديل
              </button>
            </div>
          )}

          {/* 6) ملاحظات التصميم */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>ملاحظات قسم التصميم</span>
              </label>
              {!canWriteNotes && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold">
                  <Lock className="w-3 h-3" />
                  يتطلب صلاحية ملاحظات التصميم
                </span>
              )}
            </div>
            <textarea
              rows={3}
              disabled={saving || !canWriteNotes}
              value={designNotes}
              onChange={(e) => setDesignNotes(e.target.value)}
              placeholder={
                canWriteNotes
                  ? 'أدخل أي ملاحظات فنية أو توجيهات خاصة بتصميم الموديل...'
                  : 'ليس لديك صلاحية كتابة ملاحظات التصميم'
              }
              className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
            />
          </div>

          {formError && (
            <p className="text-[11px] font-bold text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-2">
              {formError}
            </p>
          )}

          <div className="pt-2 flex flex-wrap items-center gap-2 sm:gap-3">
            <button
              type="submit"
              disabled={saving || uploadingImage}
              className="flex-grow py-3 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm transition shadow-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {saving ? 'جارٍ حفظ التعديلات...' : 'حفظ تعديلات الموديل'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="px-5 py-3 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-sm transition cursor-pointer disabled:opacity-50"
            >
              إلغاء
            </button>
          </div>
        </form>
      </div>

      {showRoutingBuilder && (
        <ModelRoutingBuilderModal
          modelId={model.id}
          modelCode={model.model_code}
          onClose={() => setShowRoutingBuilder(false)}
        />
      )}
    </div>
  );
};
