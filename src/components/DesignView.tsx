import React, { useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useBranding } from '../context/BrandingContext';
import { api } from '../api/client';
import {
  Palette,
  Search,
  Plus,
  ChevronRight,
  ChevronLeft,
  X,
  Upload,
  Image as ImageIcon,
  FileText,
  Lock,
  Layers,
  Ruler,
  Building2,
  GitBranch,
  Copy,
  Pencil,
  Trash2,
  ExternalLink,
  Loader2,
  AlertTriangle,
  RefreshCw
} from 'lucide-react';
import { ZoomableImage } from './ZoomableImage';
import { EditModelModal } from './EditModelModal';
import { DuplicateModelModal } from './DuplicateModelModal';
import { ModelRoutingBuilderModal } from './ModelRoutingBuilderModal';
import {
  AIModelFabricScanner,
  AiMatchedFabricSelection,
  resolveGarmentPartFromAi
} from './AIModelFabricScanner';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';
import { toLatinDigits } from '../utils/latinDigits';
import { ViewModeToggle, usePersistedViewMode } from './ViewModeToggle';

import {
  DesignModel,
  GarmentPart,
  GARMENT_COMPOSITION_LABELS,
  DEFAULT_GARMENT_COMPOSITION,
  ModelRoutingPayload,
  getPartLabel
} from '../types';
import { CompletedModelsToggle, EndedModelBadge } from './CompletedModelsToggle';
import { currentStageLabel } from '../utils/completedModels';

type DesignSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const DESIGN_SORT_OPTIONS: { value: DesignSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية المستهدفة (الأكثر)' },
  { value: 'qty_asc', label: 'الكمية المستهدفة (الأقل)' }
];

interface DesignViewProps {
  onOpenModelDetails: (modelId: string) => void;
}

export const DesignView: React.FC<DesignViewProps> = ({ onOpenModelDetails }) => {
  const {
    models,
    sizeDefs,
    factories,
    requirements,
    accessories,
    getModelSizeList,
    addDesignModel,
    cloneDesignModel,
    deleteDesignModel,
    hasPermission,
    canAddDesignNotes,
    canViewPreviousModels,
    exportDesignModelsCsv,
    addFlashMessage,
    isInitialStateLoading,
    stateLoadError,
    refreshState
  } = useApp();
  const { branding } = useBranding();
  const mainFactoryName = branding.company_name || 'Joneer';
  const canEdit = hasPermission('design', true);
  const canWriteNotes = canAddDesignNotes();

  const [viewMode, setViewMode] = usePersistedViewMode('design_models', 'cards');
  const [routingTargetModel, setRoutingTargetModel] = useState<DesignModel | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<DesignSortKey>('newest');
  const [currentPage, setCurrentPage] = useState(1);
  const [showCompleted, setShowCompleted] = useState(false);
  const effectiveShowCompleted = showCompleted && canViewPreviousModels();
  const itemsPerPage = 12;

  // Add Model Modal State
  const [showAddModal, setShowAddModal] = useState(false);
  const [editModel, setEditModel] = useState<DesignModel | null>(null);
  const [duplicateTargetModel, setDuplicateTargetModel] = useState<DesignModel | null>(null);
  const [modelCode, setModelCode] = useState('');
  const [modelType, setModelType] = useState('أولادي');
  const [factoryId, setFactoryId] = useState('');
  const [sizeCategoryId, setSizeCategoryId] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [selectedImageFile, setSelectedImageFile] = useState<File | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [imageError, setImageError] = useState('');
  const [addFormError, setAddFormError] = useState('');
  const [draftScannedFabrics, setDraftScannedFabrics] = useState<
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
  const [targetCutQuantity, setTargetCutQuantity] = useState<number>(500);
  const [designNotes, setDesignNotes] = useState('');
  const [draftRoutingPayload, setDraftRoutingPayload] = useState<ModelRoutingPayload | null>(null);
  const [showDraftRoutingBuilder, setShowDraftRoutingBuilder] = useState(false);
  const routingButtonRef = useRef<HTMLButtonElement | null>(null);

  // Clone Model Modal State
  const [cloneSourceId, setCloneSourceId] = useState('');
  const [cloneCode, setCloneCode] = useState('');
  const [cloneTargetQty, setCloneTargetQty] = useState<number>(500);
  const [cloning, setCloning] = useState(false);
  const cloneSource = models.find((m) => m.id === cloneSourceId && !m.is_deleted);
  const cloneSourceReqCount = requirements.filter((r) => r.model_id === cloneSourceId).length;
  const cloneSourceAccCount = accessories.filter((a) => a.model_id === cloneSourceId).length;

  const openCloneModal = (sourceId: string, sourceCode: string, sourceQty?: number) => {
    setCloneSourceId(sourceId);
    setCloneCode(`${sourceCode}-COPY`);
    setCloneTargetQty(Number(sourceQty) || 500);
  };

  const closeCloneModal = () => {
    setCloneSourceId('');
    setCloneCode('');
    setCloneTargetQty(500);
  };

  useModalBackHandler(showAddModal, () => setShowAddModal(false));
  useModalBackHandler(Boolean(cloneSourceId), closeCloneModal);

  const handleCloneSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloneSource || !cloneCode.trim() || cloning) return;
    setCloning(true);
    try {
      const res = await cloneDesignModel(
        cloneSource.id,
        cloneCode,
        Number(cloneTargetQty) || undefined
      );
      if (res.success) {
        closeCloneModal();
        setCloning(false);
        if (res.modelId) {
          onOpenModelDetails(res.modelId);
        }
      }
    } finally {
      setCloning(false);
    }
  };

  const sortDesignModels = (list: DesignModel[]): DesignModel[] =>
    [...list].sort((a, b) => {
      if (sortBy === 'code_asc') return compareNatural(a.model_code, b.model_code);
      if (sortBy === 'code_desc') return compareNatural(b.model_code, a.model_code);
      if (sortBy === 'qty_desc') return Number(b.target_cut_quantity || 0) - Number(a.target_cut_quantity || 0);
      if (sortBy === 'qty_asc') return Number(a.target_cut_quantity || 0) - Number(b.target_cut_quantity || 0);
      if (sortBy === 'oldest') return toTimestamp(a.created_at) - toTimestamp(b.created_at);
      return toTimestamp(b.created_at) - toTimestamp(a.created_at);
    });

  // Filter models (Only display models in design stage)
  const filteredModels = useMemo(() => {
    const q = toLatinDigits(searchQuery).toLowerCase().trim();
    const list = models
      .filter((m) => !m.is_deleted && (m.status === 'مرحلة التصميم' || m.status === 'تصميم'))
      .filter((m) => {
        if (!q) return true;
        const sizeList = getModelSizeList(m.id).join(' ').toLowerCase();
        return (
          m.model_code.toLowerCase().includes(q) ||
          (m.model_type && m.model_type.toLowerCase().includes(q)) ||
          (m.factory_name && m.factory_name.toLowerCase().includes(q)) ||
          sizeList.includes(q)
        );
      });
    return sortDesignModels(list);
  }, [models, searchQuery, sortBy, sizeDefs]);

  // الموديلات التي تجاوزت قسم التصميم (منتهية من هذا القسم).
  const endedModels = useMemo(() => {
    const q = toLatinDigits(searchQuery).toLowerCase().trim();
    const list = models
      .filter((m) => !m.is_deleted && m.status !== 'مرحلة التصميم' && m.status !== 'تصميم')
      .filter((m) => {
        if (!q) return true;
        const sizeList = getModelSizeList(m.id).join(' ').toLowerCase();
        return (
          m.model_code.toLowerCase().includes(q) ||
          (m.model_type && m.model_type.toLowerCase().includes(q)) ||
          (m.factory_name && m.factory_name.toLowerCase().includes(q)) ||
          sizeList.includes(q)
        );
      });
    return sortDesignModels(list);
  }, [models, searchQuery, sortBy, sizeDefs]);

  const activeList = effectiveShowCompleted ? endedModels : filteredModels;
  const totalPages = Math.ceil(activeList.length / itemsPerPage) || 1;
  const paginatedModels = activeList.slice(
    (currentPage - 1) * itemsPerPage,
    currentPage * itemsPerPage
  );

  const getModelCardMeta = (model: DesignModel) => {
    const sizes = getModelSizeList(model.id);
    const sizeDef = sizeDefs.find((s) => s.id === model.size_category_id);
    const modelReqs = requirements.filter((r) => r.model_id === model.id);
    const modelAccs = accessories.filter((a) => a.model_id === model.id);
    const distinctColorsCount = new Set(modelReqs.map((r) => r.color_id).filter(Boolean)).size;
    return {
      sizes,
      sizeDefName: sizeDef?.name || '',
      distinctColorsCount,
      reqCount: modelReqs.length,
      accCount: modelAccs.length
    };
  };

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
      setImageUrl('');
      setImagePreview(null);
      setSelectedImageFile(null);
      setImageError(err?.message || 'فشل رفع صورة الموديل. يرجى المحاولة مرة أخرى.');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleApplyAiScannedFabrics = (items: AiMatchedFabricSelection[]) => {
    setDraftScannedFabrics((prev) => {
      const next = [...prev];
      items.forEach((item) => {
        const mappedPart = resolveGarmentPartFromAi(item.intended_part, item.part_type);
        const alreadyExists = next.some(
          (row) => row.fabric_color_id === item.fabric_color_id && row.part === mappedPart
        );
        if (!alreadyExists) {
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
      `تمت تعبئة ${toLatinDigits(items.length)} قماش للمراجعة قبل حفظ الموديل`,
      'success'
    );
  };

  const handleAddSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!modelCode.trim()) return;
    setAddFormError('');

    if (!draftRoutingPayload || !draftRoutingPayload.pieces || draftRoutingPayload.pieces.length === 0) {
      const msg = 'مطلوب تحديد قطع وخط سير الموديل قبل الحفظ';
      setAddFormError(msg);
      addFlashMessage(msg, 'danger');
      routingButtonRef.current?.focus();
      return;
    }

    const res = addDesignModel({
      modelCode: modelCode.trim(),
      modelType,
      factoryId: factoryId || undefined,
      sizeCategoryId: sizeCategoryId || undefined,
      imageUrl: imageUrl || undefined,
      targetCutQuantity: Number(targetCutQuantity) || 500,
      designNotes: canWriteNotes ? designNotes.trim() : '',
      routingPayload: draftRoutingPayload,
      initialRequirements:
        draftScannedFabrics.length > 0
          ? draftScannedFabrics.map((row) => ({
              color_id: row.fabric_color_id,
              part_name: getPartLabel(row.part),
              planned_quantity: Math.max(0, parseFloat(toLatinDigits(row.planned_quantity)) || 0)
            }))
          : undefined
    });

    if (res.success) {
      setShowAddModal(false);
      setAddFormError('');
      setModelCode('');
      setModelType('أولادي');
      setFactoryId('');
      setSizeCategoryId('');
      setImageUrl('');
      setImagePreview(null);
      setSelectedImageFile(null);
      setDraftScannedFabrics([]);
      setDesignNotes('');
      setDraftRoutingPayload(null);
      if (res.modelId) {
        onOpenModelDetails(res.modelId);
      }
    } else if (res.message) {
      setAddFormError(res.message);
    }
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'تصميم':
        return 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60';
      case 'في القص':
        return 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60';
      case 'فرز وكنترول':
        return 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60';
      case 'جاهز للطباعة / التجميع':
        return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60';
      default:
        return 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-300 dark:border-[#3c4043]';
    }
  };

  return (
    <div className="space-y-6 min-w-0 overflow-x-hidden animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight flex items-center gap-2">
            <span>🎨 قسم التصميم والموديلات</span>
          </h2>
          <p className="text-slate-600 dark:text-[#9aa0a6] text-sm mt-0.5">إدارة الموديلات الجديدة وتجهيزها للقص</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
          <CompletedModelsToggle
            enabled={effectiveShowCompleted}
            count={endedModels.length}
            onChange={(next) => {
              setShowCompleted(next);
              setCurrentPage(1);
            }}
            tone="slate"
          />
          <button
            type="button"
            onClick={exportDesignModelsCsv}
            className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
          >
            <span>📊 تصدير Excel</span>
          </button>
          {canEdit && (
            <button
              onClick={() => setShowAddModal(true)}
              className="flex items-center gap-2 px-5 py-2.5 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>+ إضافة موديل جديد</span>
            </button>
          )}
        </div>
      </div>

      {/* Search, Sort & View Mode Bar */}
      <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 shadow-xs flex flex-wrap items-center gap-2.5 min-w-0">
        <div className="relative flex-1 min-w-0 sm:min-w-[200px]">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            placeholder="ابحث بكود الموديل أو النوع أو المقاس..."
            className="w-full min-w-0 px-4 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] text-xs sm:text-sm font-semibold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden pe-10"
          />
          <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute end-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        </div>
        <SortBySelect
          value={sortBy}
          onChange={(v) => {
            setSortBy(v as DesignSortKey);
            setCurrentPage(1);
          }}
          options={DESIGN_SORT_OPTIONS}
          compact
        />
        <ViewModeToggle value={viewMode} onChange={setViewMode} size="sm" />
        {searchQuery && (
          <button
            type="button"
            onClick={() => {
              setSearchQuery('');
              setCurrentPage(1);
            }}
            className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-[#3c4043] bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer shrink-0"
          >
            مسح
          </button>
        )}
      </div>

      {/* Table Mode (Shared across Active & Previous/Completed Models) */}
      {viewMode === 'table' ? (
        <div className="space-y-3">
          {effectiveShowCompleted && (
            <div className="flex items-center gap-3">
              <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
              <h3 className="text-sm font-black text-slate-700 dark:text-[#c4c7c5] whitespace-nowrap">
                الموديلات السابقة / المنتهية من قسم التصميم ({toLatinDigits(endedModels.length)})
              </h3>
              <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
            </div>
          )}

          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden shadow-xs">
            {paginatedModels.length === 0 ? (
              isInitialStateLoading && models.length === 0 ? (
                <div className="py-12 px-6 space-y-4">
                  <div className="flex items-center justify-center gap-2.5 text-indigo-700 dark:text-indigo-300 font-bold text-sm">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>جارٍ تحميل البيانات...</span>
                  </div>
                  <div className="space-y-2.5 max-w-3xl mx-auto">
                    {[0, 1, 2, 3].map((idx) => (
                      <div
                        key={idx}
                        className="h-12 rounded-xl bg-slate-100 dark:bg-[#28292c] animate-pulse"
                      />
                    ))}
                  </div>
                </div>
              ) : stateLoadError && models.length === 0 ? (
                <div className="py-14 text-center p-6 bg-rose-50/60 dark:bg-rose-950/25">
                  <AlertTriangle className="w-11 h-11 mx-auto mb-2.5 text-rose-500 dark:text-rose-400" />
                  <p className="font-extrabold text-rose-900 dark:text-rose-200 text-base">
                    تعذر تحميل الموديلات من السيرفر
                  </p>
                  <p className="text-xs text-rose-700 dark:text-rose-300 mt-1 max-w-md mx-auto">
                    {stateLoadError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void refreshState()}
                    className="mt-4 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>إعادة المحاولة</span>
                  </button>
                </div>
              ) : (
                <div className="py-14 text-center p-6 text-slate-400 dark:text-[#9aa0a6]">
                  <Palette className="w-11 h-11 mx-auto mb-2 text-slate-300 dark:text-[#5f6368]" />
                  <p className="font-bold text-slate-600 dark:text-[#c4c7c5] text-sm">
                    {effectiveShowCompleted
                      ? 'لا توجد موديلات منتهية من قسم التصميم حالياً.'
                      : 'لا توجد موديلات مسجلة مطابقة للبحث حالياً.'}
                  </p>
                </div>
              )
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-start border-collapse">
                  <thead className="bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-b border-slate-200 dark:border-[#3c4043] font-black">
                    <tr>
                      <th className="py-3 px-2.5 text-center w-14">الصورة</th>
                      <th className="py-3 px-3 text-start whitespace-nowrap">كود الموديل</th>
                      <th className="py-3 px-3 text-start whitespace-nowrap">النوع</th>
                      <th className="py-3 px-3 text-start whitespace-nowrap">المصنع / البراند</th>
                      <th className="py-3 px-3 text-start min-w-[140px]">فئة المقاسات</th>
                      <th className="py-3 px-3 text-center whitespace-nowrap">المستهدف للقص</th>
                      <th className="py-3 px-3 text-center whitespace-nowrap">الخامات</th>
                      <th className="py-3 px-3 text-center whitespace-nowrap">خط السير / الحالة</th>
                      <th className="py-3 px-3 text-center whitespace-nowrap">الإجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]">
                    {paginatedModels.map((model) => {
                      const { sizes, sizeDefName, distinctColorsCount, reqCount, accCount } = getModelCardMeta(model);
                      const isCustomRouting = model.routing_mode === 'custom';
                      return (
                        <tr
                          key={model.id}
                          className="hover:bg-slate-50/90 dark:hover:bg-[#28292c]/70 transition"
                        >
                          {/* 40x40 Thumbnail */}
                          <td className="py-2.5 px-2.5 text-center">
                            <div className="w-10 h-10 rounded-xl overflow-hidden bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] mx-auto shrink-0">
                              <ZoomableImage
                                src={model.image}
                                thumbSrc={model.image_thumb}
                                alt={model.model_code}
                                downloadName={`${model.model_code}.jpg`}
                                placeholderVariant="model"
                                className="w-10 h-10 object-contain bg-white dark:bg-[#1e1f20] p-0.5"
                              />
                            </div>
                          </td>

                          {/* Model Code */}
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => onOpenModelDetails(model.id)}
                              className="font-mono font-black text-sm text-indigo-700 dark:text-[#8ab4f8] hover:underline cursor-pointer"
                            >
                              {toLatinDigits(model.model_code)}
                            </button>
                          </td>

                          {/* Model Type */}
                          <td className="py-2.5 px-3 whitespace-nowrap font-bold text-slate-800 dark:text-[#e3e3e3]">
                            {model.model_type || 'أولادي'}
                          </td>

                          {/* Factory / Brand */}
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 dark:bg-[#28292c] text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200/80 dark:border-[#3c4043]">
                              <Building2 className="w-3 h-3 shrink-0" />
                              <span>{model.factory_name || mainFactoryName}</span>
                            </span>
                          </td>

                          {/* Size Category */}
                          <td className="py-2.5 px-3">
                            <div className="flex flex-col gap-1">
                              {sizeDefName && (
                                <span className="text-[11px] font-extrabold text-slate-700 dark:text-[#e3e3e3]">
                                  {sizeDefName}
                                </span>
                              )}
                              <div className="flex flex-wrap gap-1">
                                {sizes.slice(0, 6).map((sz) => (
                                  <span
                                    key={sz}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-700 dark:text-[#c4c7c5] font-mono"
                                  >
                                    {toLatinDigits(sz)}
                                  </span>
                                ))}
                                {sizes.length > 6 && (
                                  <span className="text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6]">
                                    +{toLatinDigits(sizes.length - 6)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>

                          {/* Target Cut Qty */}
                          <td className="py-2.5 px-3 text-center whitespace-nowrap font-mono font-black text-slate-900 dark:text-[#e3e3e3] tabular-nums">
                            {toLatinDigits(Number(model.target_cut_quantity || 0).toLocaleString('en-US'))}{' '}
                            <span className="text-[10px] font-sans font-bold text-slate-500 dark:text-[#9aa0a6]">ق</span>
                          </td>

                          {/* Materials (Fabrics + Accessories) */}
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            <div className="inline-flex flex-wrap items-center justify-center gap-1">
                              <span
                                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60 tabular-nums"
                                title={`متطلبات القماش: ${toLatinDigits(reqCount)} (${toLatinDigits(distinctColorsCount)} لون)`}
                              >
                                {toLatinDigits(reqCount)} قماش
                              </span>
                              <span
                                className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border border-pink-200 dark:border-pink-800/60 tabular-nums"
                                title={`بنود الإكسسوارات: ${toLatinDigits(accCount)}`}
                              >
                                {toLatinDigits(accCount)} إكسسوار
                              </span>
                            </div>
                          </td>

                          {/* Routing / Status */}
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            <div className="flex flex-col items-center gap-1">
                              <span
                                className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border ${getStatusBadge(
                                  model.status
                                )}`}
                              >
                                {effectiveShowCompleted ? currentStageLabel(model) : model.status}
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 text-[10px] font-bold ${
                                  isCustomRouting
                                    ? 'text-emerald-700 dark:text-emerald-300'
                                    : 'text-slate-500 dark:text-[#9aa0a6]'
                                }`}
                              >
                                <GitBranch className="w-3 h-3" />
                                <span>{isCustomRouting ? 'خط سير ديناميكي' : 'قياسي'}</span>
                              </span>
                            </div>
                          </td>

                          {/* Actions */}
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() => onOpenModelDetails(model.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-extrabold transition cursor-pointer"
                                title="فتح تفاصيل وخطة الموديل"
                              >
                                <ExternalLink className="w-3 h-3" />
                                <span>التفاصيل</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setRoutingTargetModel(model)}
                                className="p-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 transition cursor-pointer"
                                title="خط السير"
                              >
                                <GitBranch className="w-3.5 h-3.5" />
                              </button>
                              {canEdit && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setDuplicateTargetModel(model)}
                                    className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-[#8ab4f8] border border-indigo-200 dark:border-indigo-800/60 transition cursor-pointer"
                                    title="نسخ الموديل"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditModel(model)}
                                    className="p-1.5 rounded-lg bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] transition cursor-pointer"
                                    title="تعديل أساسي"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const isPostCut =
                                        model.status !== 'مرحلة التصميم' && model.status !== 'تصميم';
                                      if (
                                        window.confirm(
                                          `هل أنت متأكد من حذف الموديل "${model.model_code}"؟`
                                        )
                                      ) {
                                        deleteDesignModel(model.id, isPostCut);
                                      }
                                    }}
                                    className="p-1.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 text-rose-600 dark:text-rose-400 hover:text-white border border-rose-200 dark:border-rose-800/60 transition cursor-pointer"
                                    title="حذف الموديل"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
      <>
      {/* Active Models Grid — hidden exclusively when viewing previous/completed models */}
      {!effectiveShowCompleted && (
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
        {paginatedModels.length > 0 ? (
          paginatedModels.map((model) => {
            const { sizes, sizeDefName, distinctColorsCount } = getModelCardMeta(model);
            return (
            <div
              key={model.id}
              className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm hover:shadow-md hover:border-indigo-300 dark:hover:border-indigo-500/50 transition-all duration-200 overflow-hidden flex flex-col justify-between group"
            >
              {/* Model Image */}
              <div className="h-60 w-full overflow-hidden bg-slate-50 dark:bg-[#28292c] relative">
                <ZoomableImage
                  src={model.image}
                  thumbSrc={model.image_thumb}
                  alt={model.model_code}
                  downloadName={`${model.model_code}.jpg`}
                  placeholderVariant="model"
                  className="w-full h-full object-contain bg-white dark:bg-[#28292c] group-hover:scale-105 transition-transform duration-300"
                />
                <div className="absolute top-3 end-3 flex flex-col items-end gap-1">
                  <span className="px-3 py-1 rounded-full text-xs font-bold bg-white/90 dark:bg-[#1e1f20]/90 backdrop-blur-xs text-slate-800 dark:text-[#e3e3e3] border border-slate-200/70 dark:border-[#3c4043] shadow-xs">
                    {model.model_type || 'أولادي'}
                  </span>
                  {model.factory_name && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-black bg-indigo-600/95 text-white shadow-xs">
                      <Building2 className="w-3 h-3" />
                      <span>{model.factory_name}</span>
                    </span>
                  )}
                </div>
              </div>

              {/* Card Body */}
              <div className="p-5 text-center flex flex-col justify-between flex-grow">
                <div>
                  <h3 className="text-xl font-extrabold text-slate-900 dark:text-[#e3e3e3] mb-2">{model.model_code}</h3>
                  <div className="mb-2.5 flex items-center justify-center flex-wrap gap-1.5">
                    <span
                      className={`inline-block px-3 py-0.5 rounded-full text-[11px] font-extrabold border ${getStatusBadge(
                        model.status
                      )}`}
                    >
                      {model.status}
                    </span>
                    <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60">
                      {Number(model.target_cut_quantity || 0).toLocaleString('en-US')} ق
                    </span>
                    <span className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800/60">
                      {distinctColorsCount} {distinctColorsCount === 1 ? 'لون' : 'ألوان'}
                    </span>
                  </div>

                  {/* Sizes clearly displayed alongside colors & quantities */}
                  <div className="mb-3 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-2.5 py-2 text-start">
                    <div className="flex items-center justify-between gap-1 text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                      <span className="inline-flex items-center gap-1">
                        <Ruler className="w-3 h-3 text-indigo-600 dark:text-indigo-400" />
                        <span>المقاسات{sizeDefName ? ` (${sizeDefName})` : ''}:</span>
                      </span>
                      <span className="text-slate-400 dark:text-[#9aa0a6]">{sizes.length} مقاس</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {sizes.map((sz) => (
                        <span
                          key={sz}
                          className="px-2 py-0.5 rounded-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] text-[10px] font-black"
                        >
                          {sz}
                        </span>
                      ))}
                    </div>
                  </div>

                  {(model.design_notes || model.notes_shirt || model.notes_pants || model.notes_jacket) && (
                    <p className="text-[11px] text-slate-600 dark:text-[#c4c7c5] line-clamp-1 mb-3 bg-slate-50 dark:bg-[#28292c] px-2.5 py-1 rounded-lg border border-slate-200 dark:border-[#3c4043]">
                      📝 {model.design_notes || model.notes_shirt || model.notes_pants || model.notes_jacket}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => onOpenModelDetails(model.id)}
                    className="flex-grow py-2.5 px-4 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition shadow-xs cursor-pointer"
                  >
                    التفاصيل والتلوين
                  </button>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setEditModel(model)}
                      title="تعديل الصورة والكود والنوع والمقاسات وتكوين القطع والعدد المستهدف والملاحظات"
                      className="shrink-0 py-2.5 px-3 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] font-bold text-xs transition shadow-xs cursor-pointer"
                    >
                      ✏️ تعديل
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => setDuplicateTargetModel(model)}
                      title="نسخ كموديل جديد في مرحلة التصميم مع خطة الأقمشة والإكسسوارات بدون خصم من المخزن"
                      className="shrink-0 py-2.5 px-3 rounded-full border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-600 hover:text-white dark:hover:bg-indigo-600 dark:hover:text-white font-bold text-xs transition shadow-xs cursor-pointer"
                    >
                      📋 نسخ كموديل جديد
                    </button>
                  )}
                </div>
              </div>
            </div>
            );
          })
        ) : isInitialStateLoading && models.length === 0 ? (
          <>
            <div className="col-span-full flex items-center justify-center gap-2.5 py-4 text-indigo-700 dark:text-indigo-300 font-bold text-sm">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>جارٍ تحميل البيانات...</span>
            </div>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden p-4 space-y-3 animate-pulse"
              >
                <div className="h-52 rounded-xl bg-slate-100 dark:bg-[#28292c]" />
                <div className="h-5 w-1/2 mx-auto rounded-lg bg-slate-100 dark:bg-[#28292c]" />
                <div className="h-4 w-3/4 mx-auto rounded-lg bg-slate-100 dark:bg-[#28292c]" />
                <div className="h-9 w-full rounded-full bg-slate-100 dark:bg-[#28292c]" />
              </div>
            ))}
          </>
        ) : stateLoadError && models.length === 0 ? (
          <div className="col-span-full py-16 text-center bg-rose-50/70 dark:bg-rose-950/30 rounded-2xl border border-rose-200 dark:border-rose-800/60 shadow-sm p-8">
            <AlertTriangle className="w-12 h-12 mx-auto mb-2.5 text-rose-500 dark:text-rose-400" />
            <p className="font-extrabold text-rose-900 dark:text-rose-200 text-base">
              تعذر تحميل الموديلات من السيرفر
            </p>
            <p className="text-xs text-rose-700 dark:text-rose-300 mt-1 max-w-md mx-auto">
              {stateLoadError}
            </p>
            <button
              type="button"
              onClick={() => void refreshState()}
              className="mt-4 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-sm transition cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        ) : (
          <div className="col-span-full py-16 text-center bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm p-8 text-slate-400">
            <Palette className="w-12 h-12 mx-auto mb-2 text-slate-300 dark:text-[#8e918f]" />
            <p className="font-bold text-slate-600 dark:text-[#c4c7c5] text-base">لا توجد موديلات مسجلة حالياً.</p>
            <p className="text-xs text-slate-400 dark:text-[#9aa0a6] mt-1">
              {searchQuery ? 'جرب البحث بكلمة أخرى أو إلغاء فلتر البحث.' : 'اضغط على "+ إضافة موديل جديد" للبدء.'}
            </p>
          </div>
        )}
      </div>
      )}

      {/* Ended models in this section (exclusive view when "الموديلات السابقة" is ON) */}
      {effectiveShowCompleted && (
        <div className="space-y-4 pt-1">
          <div className="flex items-center gap-3">
            <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
            <h3 className="text-sm font-black text-slate-700 dark:text-[#c4c7c5] whitespace-nowrap">
              الموديلات السابقة / المنتهية من قسم التصميم ({endedModels.length})
            </h3>
            <span className="h-px flex-grow bg-slate-200 dark:bg-[#28292c]" />
          </div>

          {paginatedModels.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6">
              {paginatedModels.map((model) => {
                const { sizes, sizeDefName, distinctColorsCount } = getModelCardMeta(model);
                return (
                <div
                  key={model.id}
                  className="bg-slate-50/90 dark:bg-[#1e1f20]/70 rounded-2xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] shadow-sm overflow-hidden flex flex-col justify-between"
                >
                  <div className="h-44 w-full overflow-hidden bg-slate-100 dark:bg-[#28292c] relative">
                    <ZoomableImage
                      src={model.image}
                      thumbSrc={model.image_thumb}
                      alt={model.model_code}
                      downloadName={`${model.model_code}.jpg`}
                      placeholderVariant="model"
                      className="w-full h-full object-contain bg-white dark:bg-[#28292c] grayscale-[55%] opacity-90"
                    />
                    <span className="absolute top-3 start-3 px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-700 dark:bg-[#28292c] text-white dark:text-[#e3e3e3] border border-slate-600 dark:border-[#3c4043]">
                      {model.status}
                    </span>
                  </div>
                  <div className="p-4 space-y-2">
                    <EndedModelBadge currentStage={currentStageLabel(model)} />
                    <h3 className="text-lg font-extrabold text-slate-900 dark:text-[#e3e3e3]">{model.model_code}</h3>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 dark:text-[#9aa0a6] font-semibold">
                      <span>{model.model_type || 'غير محدد'}</span>
                      <span>•</span>
                      <span>{Number(model.target_cut_quantity || 0).toLocaleString('en-US')} ق</span>
                      <span>•</span>
                      <span>{distinctColorsCount} ألوان</span>
                    </div>
                    <div className="rounded-xl bg-white dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-2.5 py-1.5">
                      <div className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mb-1 flex items-center gap-1">
                        <Ruler className="w-3 h-3 text-slate-400 dark:text-[#9aa0a6]" />
                        <span>المقاسات{sizeDefName ? ` (${sizeDefName})` : ''}:</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {sizes.map((sz) => (
                          <span
                            key={sz}
                            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] text-[10px] font-bold"
                          >
                            {sz}
                          </span>
                        ))}
                      </div>
                    </div>
                    <button
                      onClick={() => onOpenModelDetails(model.id)}
                      className="w-full py-2 px-4 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] font-bold text-xs transition cursor-pointer"
                    >
                      التفاصيل والتعديل
                    </button>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => setEditModel(model)}
                        className="w-full py-2 px-4 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] font-bold text-xs transition cursor-pointer"
                      >
                        ✏️ تعديل البيانات الأساسية
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => setDuplicateTargetModel(model)}
                        className="w-full py-2 px-4 rounded-full border border-indigo-200 dark:border-indigo-800/60 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-600 hover:text-white dark:hover:bg-indigo-600 dark:hover:text-white font-bold text-xs transition cursor-pointer"
                      >
                        📋 نسخ كموديل جديد
                      </button>
                    )}
                  </div>
                </div>
                );
              })}
            </div>
          ) : isInitialStateLoading && models.length === 0 ? (
            <div className="py-10 flex items-center justify-center gap-2.5 bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] text-indigo-700 dark:text-indigo-300 text-sm font-bold">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span>جارٍ تحميل البيانات...</span>
            </div>
          ) : stateLoadError && models.length === 0 ? (
            <div className="py-10 text-center bg-rose-50/70 dark:bg-rose-950/30 rounded-2xl border border-rose-200 dark:border-rose-800/60 p-6">
              <p className="font-bold text-rose-900 dark:text-rose-200 text-sm">{stateLoadError}</p>
              <button
                type="button"
                onClick={() => void refreshState()}
                className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>إعادة المحاولة</span>
              </button>
            </div>
          ) : (
            <div className="py-8 text-center bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] text-slate-400 dark:text-[#9aa0a6] text-sm font-bold">
              لا توجد موديلات منتهية من قسم التصميم حالياً.
            </div>
          )}
        </div>
      )}
      </>
      )}

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 pt-4">
          <button
            disabled={currentPage <= 1}
            onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            className="flex items-center gap-1 px-4 py-2 rounded-full border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-[#28292c] transition"
          >
            <ChevronRight className="w-4 h-4" />
            <span>السابق</span>
          </button>

          <span className="text-xs font-extrabold text-slate-800 dark:text-[#e3e3e3] px-4">
            صفحة {currentPage} من {totalPages}
          </span>

          <button
            disabled={currentPage >= totalPages}
            onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            className="flex items-center gap-1 px-4 py-2 rounded-full border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 dark:hover:bg-[#28292c] transition"
          >
            <span>التالي</span>
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Edit Model Basic Info Modal */}
      {editModel && (
        <EditModelModal key={editModel.id} model={editModel} onClose={() => setEditModel(null)} />
      )}

      {/* Duplicate Model Modal (POST /api/models/<id>/duplicate/) */}
      <DuplicateModelModal
        sourceModel={duplicateTargetModel}
        onClose={() => setDuplicateTargetModel(null)}
        onDuplicated={(created) => {
          if (created?.id) {
            onOpenModelDetails(created.id);
          }
        }}
      />

      {/* Clone Model Modal */}
      {cloneSourceId && cloneSource && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150 my-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
              <div>
                <h3 className="font-extrabold text-lg text-slate-900 dark:text-[#e3e3e3]">📋 نسخ الموديل</h3>
                <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6] mt-0.5">
                  إنشاء موديل جديد بنفس التصميم والأقمشة والإكسسوارات
                </p>
              </div>
              <button
                type="button"
                disabled={cloning}
                onClick={closeCloneModal}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCloneSubmit} className="space-y-4 mt-4">
              <div className="rounded-xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60 p-3.5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-indigo-900 dark:text-indigo-300">الموديل المصدر</span>
                  <span className="text-sm font-black text-indigo-950 dark:text-indigo-100">{cloneSource.model_code}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold text-indigo-800 dark:text-indigo-300">
                  <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-indigo-200 dark:border-indigo-800/60">
                    النوع: {cloneSource.model_type || 'غير محدد'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-indigo-200 dark:border-indigo-800/60">
                    التكوين: {GARMENT_COMPOSITION_LABELS[cloneSource.garment_composition || DEFAULT_GARMENT_COMPOSITION]}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-indigo-200 dark:border-indigo-800/60">
                    {cloneSourceReqCount} قماش/لون
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-indigo-200 dark:border-indigo-800/60">
                    {cloneSourceAccCount} إكسسوار
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-white dark:bg-[#1e1f20] border border-indigo-200 dark:border-indigo-800/60">
                    المقاسات: {getModelSizeList(cloneSource.id).join('، ')}
                  </span>
                </div>
                <p className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80 leading-relaxed">
                  تُنسخ الأقمشة والألوان والملاحظات والماركرات كما هي، وتُعاد كميات الإكسسوارات
                  حسابياً حسب العدد المستهدف الجديد.
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  كود الموديل الجديد *
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  disabled={cloning}
                  value={cloneCode}
                  onChange={(e) => setCloneCode(e.target.value.toUpperCase())}
                  placeholder="مثال: MODEL-2026-B"
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-sm font-bold text-left focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  العدد المستهدف للقص (الكمية) *
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min={1}
                    required
                    disabled={cloning}
                    value={cloneTargetQty}
                    onChange={(e) => setCloneTargetQty(Number(e.target.value))}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-sm font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50"
                  />
                  <span className="absolute end-4 top-1/2 -translate-y-1/2 text-xs font-black text-slate-400 dark:text-[#9aa0a6] pointer-events-none">
                    قطعة
                  </span>
                </div>
              </div>

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="submit"
                  disabled={cloning || !cloneCode.trim()}
                  className="flex-grow py-3 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm transition shadow-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {cloning ? 'جارٍ نسخ الموديل...' : '📋 نسخ الموديل الآن'}
                </button>
                <button
                  type="button"
                  disabled={cloning}
                  onClick={closeCloneModal}
                  className="px-5 py-3 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-sm transition cursor-pointer disabled:opacity-50"
                >
                  إلغاء
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Model Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[95vw] sm:w-full max-w-lg max-h-[90vh] overflow-y-auto p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] animate-in fade-in zoom-in-95 duration-150 my-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
              <h3 className="font-extrabold text-lg text-slate-900 dark:text-[#e3e3e3]">إضافة موديل جديد</h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="space-y-4 mt-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  كود الموديل *
                </label>
                <input
                  type="text"
                  required
                  value={modelCode}
                  onChange={(e) => setModelCode(e.target.value)}
                  placeholder="كود الموديل (مثال: M-101)"
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  صورة الموديل
                </label>
                <div className="border-2 border-dashed border-slate-300 dark:border-[#3c4043] rounded-xl p-4 text-center hover:bg-slate-50 dark:hover:bg-[#28292c]/80 transition cursor-pointer relative">
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleImageFileChange}
                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  />
                  {uploadingImage ? (
                    <div className="flex flex-col items-center">
                      <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">جارٍ رفع الصورة...</span>
                    </div>
                  ) : imagePreview ? (
                    <img
                      src={imagePreview}
                      alt="Preview"
                      loading="lazy"
                      decoding="async"
                      className="w-24 h-24 object-contain bg-white dark:bg-[#28292c] mx-auto rounded-xl border border-slate-200 dark:border-[#3c4043] p-1"
                    />
                  ) : (
                    <div className="flex flex-col items-center">
                      <Upload className="w-6 h-6 text-slate-400 dark:text-[#9aa0a6] mb-1" />
                      <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                        اضغط لرفع صورة الموديل من جهازك
                      </span>
                      <span className="text-[10px] text-slate-400 dark:text-[#9aa0a6] mt-0.5">PNG, JPG حتى 10 ميجابايت</span>
                    </div>
                  )}
                </div>
                {imageError && (
                  <p className="text-[10px] font-bold text-rose-600 dark:text-rose-400 mt-1">{imageError}</p>
                )}

                {selectedImageFile && (
                  <div className="mt-2.5">
                    <AIModelFabricScanner
                      imageFile={selectedImageFile}
                      hasImage={Boolean(selectedImageFile)}
                      disabled={uploadingImage}
                      onApplySelection={handleApplyAiScannedFabrics}
                    />
                  </div>
                )}

                {draftScannedFabrics.length > 0 && (
                  <div className="mt-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/60 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-emerald-900 dark:text-emerald-200">
                        الأقمشة المختارة للموديل ({toLatinDigits(draftScannedFabrics.length)}) — تُحفظ مع الموديل
                      </span>
                      <button
                        type="button"
                        onClick={() => setDraftScannedFabrics([])}
                        className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                      >
                        مسح الكل
                      </button>
                    </div>
                    <div className="space-y-1.5 max-h-48 overflow-y-auto">
                      {draftScannedFabrics.map((row, idx) => (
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
                          </span>
                          <select
                            value={row.part}
                            onChange={(e) => {
                              const nextPart = e.target.value as GarmentPart;
                              setDraftScannedFabrics((prev) =>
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
                              setDraftScannedFabrics((prev) =>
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
                              setDraftScannedFabrics((prev) => prev.filter((_, i) => i !== idx))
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

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">النوع</label>
                  <select
                    value={modelType}
                    onChange={(e) => setModelType(e.target.value)}
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  >
                    <option value="أولادي">أولادي</option>
                    <option value="بناتي">بناتي</option>
                    <option value="رجالي">رجالي</option>
                    <option value="حريمي">حريمي</option>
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
                    value={targetCutQuantity}
                    onChange={(e) => setTargetCutQuantity(Number(e.target.value) || 0)}
                    placeholder="مثال: 500"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-sm font-bold focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>المصنع / البراند (اختياري)</span>
                </label>
                <select
                  value={factoryId}
                  onChange={(e) => setFactoryId(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                >
                  <option value="">المصنع الأساسي ({mainFactoryName}) — الافتراضي</option>
                  {factories
                    .filter((f) => f.is_active)
                    .map((fac) => (
                      <option key={fac.id} value={fac.id}>
                        مصنع تابع: {fac.name}
                      </option>
                    ))}
                </select>
              </div>

              {/* خط سير الموديل الديناميكي الإلزامي (يحل محل تكوين قطع الموديل) */}
              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1.5 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                  <span>قطع وخط سير الموديل الديناميكي *</span>
                </label>

                {draftRoutingPayload && draftRoutingPayload.pieces.length > 0 ? (
                  <div className="rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-300 dark:border-emerald-700/70 p-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <span className="inline-flex items-center gap-1.5 text-xs font-black text-emerald-900 dark:text-emerald-200">
                        <span>
                          تم تحديد خط السير:{' '}
                          {draftRoutingPayload.groups.length > 0
                            ? `${toLatinDigits(draftRoutingPayload.groups.length)} مجموعة (${draftRoutingPayload.groups
                                .map((g) => g.name)
                                .join('، ')}) • `
                            : ''}
                          {toLatinDigits(draftRoutingPayload.pieces.length)}{' '}
                          {draftRoutingPayload.pieces.length === 1 ? 'قطعة' : 'قطع'}
                        </span>
                      </span>
                      <span className="block text-[10px] font-bold text-emerald-700 dark:text-emerald-300/90 truncate">
                        القطع: {draftRoutingPayload.pieces.map((p) => p.name).join(' • ')}
                      </span>
                    </div>
                    <button
                      ref={routingButtonRef}
                      type="button"
                      onClick={() => setShowDraftRoutingBuilder(true)}
                      className="px-3.5 py-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-xs transition cursor-pointer shrink-0"
                    >
                      تعديل خط السير
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl bg-amber-50/85 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-700/70 p-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-extrabold text-amber-900 dark:text-amber-200 block">
                        مطلوب تحديد قطع وخط سير الموديل قبل الحفظ
                      </span>
                      <span className="text-[10px] font-bold text-amber-800/85 dark:text-amber-300/80">
                        اضغط لإنشاء القطع والمجموعات واختيار مراحل كل قطعة
                      </span>
                    </div>
                    <button
                      ref={routingButtonRef}
                      type="button"
                      onClick={() => {
                        setAddFormError('');
                        setShowDraftRoutingBuilder(true);
                      }}
                      className="px-3.5 py-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-extrabold shadow-xs transition cursor-pointer shrink-0"
                    >
                      🔀 رسم خط سير الموديل
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  فئة المقاسات المتاحة للموديل *
                </label>
                <select
                  required
                  value={sizeCategoryId}
                  onChange={(e) => setSizeCategoryId(e.target.value)}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                >
                  <option value="">-- اختر فئة المقاسات (بيبي، وسط..) --</option>
                  {sizeDefs.map((sc) => (
                    <option key={sc.id} value={sc.id}>
                      {sc.name} ({sc.values})
                    </option>
                  ))}
                </select>
              </div>

              {/* Optional Design Notes Field gated by canAddDesignNotes() (Task 4) */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3] flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>ملاحظات قسم التصميم (اختياري)</span>
                  </label>
                  {!canWriteNotes && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold">
                      <Lock className="w-3 h-3" />
                      يتطلب صلاحية ملاحظات التصميم
                    </span>
                  )}
                </div>
                <textarea
                  rows={2}
                  disabled={!canWriteNotes}
                  value={designNotes}
                  onChange={(e) => setDesignNotes(e.target.value)}
                  placeholder={
                    canWriteNotes
                      ? 'أدخل أي ملاحظات فنية أو توجيهات خاصة بتصميم الموديل (اختياري)...'
                      : 'ليس لديك صلاحية كتابة ملاحظات التصميم'
                  }
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-hidden disabled:bg-slate-100 dark:disabled:bg-[#28292c]/50 disabled:text-slate-400 dark:disabled:text-[#8e918f]"
                />
              </div>

              {addFormError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 text-xs font-bold flex items-center justify-between gap-2"
                >
                  <span>{addFormError}</span>
                  <button
                    type="button"
                    onClick={() => setAddFormError('')}
                    className="p-0.5 rounded hover:bg-rose-200/60 dark:hover:bg-rose-900/60 cursor-pointer"
                    aria-label="إغلاق رسالة الخطأ"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={uploadingImage}
                  className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-sm transition shadow-sm cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {uploadingImage ? 'جارٍ رفع الصورة...' : 'حفظ الموديل'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDraftRoutingBuilder && (
        <ModelRoutingBuilderModal
          modelCode={modelCode.trim().toUpperCase() || 'موديل جديد'}
          initialPayload={draftRoutingPayload}
          onSaveDraft={(payload) => setDraftRoutingPayload(payload)}
          onClose={() => setShowDraftRoutingBuilder(false)}
        />
      )}

      {routingTargetModel && (
        <ModelRoutingBuilderModal
          modelId={routingTargetModel.id}
          modelCode={routingTargetModel.model_code}
          readOnly={!canEdit}
          onClose={() => setRoutingTargetModel(null)}
        />
      )}
    </div>
  );
};
