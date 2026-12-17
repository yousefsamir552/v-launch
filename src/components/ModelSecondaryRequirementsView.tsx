import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  QrCode,
  Tag,
  Search,
  CheckCircle2,
  Clock,
  CircleDashed,
  X,
  Save,
  Image as ImageIcon,
  Filter,
  Sparkles,
  AlertTriangle,
  Printer,
  UserCheck
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../api/client';
import {
  DesignModel,
  ModelSecondaryRequirement,
  SecondaryReqStatus,
  SECONDARY_REQ_STATUS_LABELS
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { ThumbImage } from './ZoomableImage';
import {
  SecondaryRequirementSheetType,
  printSecondaryRequirementSheet
} from '../utils/printSecondaryRequirementSheet';

type ReqFilterKey = 'all' | 'missing_photo' | 'missing_barcode' | 'missing_cards' | 'complete';

const STATUS_OPTIONS: { value: SecondaryReqStatus; label: string }[] = [
  { value: 'not_started', label: 'لم يبدأ' },
  { value: 'in_progress', label: 'قيد التنفيذ' },
  { value: 'received', label: 'تم الاستلام' }
];

const statusBadgeStyle = (status: SecondaryReqStatus) => {
  if (status === 'received') {
    return 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800/60';
  }
  if (status === 'in_progress') {
    return 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60';
  }
  return 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]';
};

const StatusIcon: React.FC<{ status: SecondaryReqStatus; className?: string }> = ({
  status,
  className = 'w-3.5 h-3.5'
}) => {
  if (status === 'received') {
    return <CheckCircle2 className={`${className} text-emerald-600 dark:text-emerald-400`} />;
  }
  if (status === 'in_progress') {
    return <Clock className={`${className} text-amber-600 dark:text-amber-400`} />;
  }
  return <CircleDashed className={`${className} text-slate-400 dark:text-[#9aa0a6]`} />;
};

const fmtInt = (val: number): string =>
  toLatinDigits(Math.max(0, Math.round(Number(val) || 0)).toLocaleString('en-US'));

const getEffectiveModelQty = (model: DesignModel): number => {
  const candidates = [
    model.finished_good_sets,
    model.completed_sets,
    model.count_after_sewing,
    model.count_after_print,
    model.actual_cut_count,
    model.target_cut_quantity
  ];
  for (const val of candidates) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return 0;
};

const hasBarcodeData = (rec: ModelSecondaryRequirement): boolean =>
  Number(rec.barcode_requested_qty || 0) > 0 || Boolean((rec.barcode_notes || '').trim());

const barcodeSummaryLabel = (rec: ModelSecondaryRequirement): string => {
  const qty = Math.max(0, Math.floor(Number(rec.barcode_requested_qty) || 0));
  if (qty > 0) return `مسجل (${fmtInt(qty)})`;
  if ((rec.barcode_notes || '').trim()) return 'ملاحظة مسجلة';
  return 'غير مسجل';
};

const emptyRecordForModel = (model: DesignModel): ModelSecondaryRequirement => ({
  id: '',
  model_id: model.id,
  model_code: model.model_code,
  model_type: model.model_type || '',
  model_status: model.status || '',
  model_image: model.image || '',
  photo_status: 'not_started',
  photo_sent_qty: 0,
  photo_studio_name: '',
  photo_sent_date: null,
  photo_received_date: null,
  photo_received_qty: 0,
  photo_outstanding_qty: 0,
  photo_shortage: 0,
  photo_notes: '',
  photo_paper_status: 'not_started',
  photo_paper_printer_name: '',
  photo_paper_requested_qty: 0,
  photo_paper_sent_date: null,
  photo_paper_received_date: null,
  photo_paper_received_qty: 0,
  photo_paper_notes: '',
  barcode_status: 'not_started',
  barcode_requested_qty: 0,
  barcode_ordered_date: null,
  barcode_received_date: null,
  barcode_notes: '',
  cards_status: 'not_started',
  cards_printer_name: '',
  cards_employee_name: '',
  cards_requested_qty: 0,
  cards_ordered_date: null,
  cards_received_date: null,
  cards_received_qty: 0,
  cards_notes: '',
  is_all_complete: false
});

const inputCls =
  'w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] disabled:bg-slate-100 dark:disabled:bg-[#131314]/60 disabled:text-slate-500 dark:disabled:text-[#8e918f]';
const labelCls = 'block text-[11px] font-black text-slate-600 dark:text-[#c4c7c5] mb-1';
const printBtnCls =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60 text-[11px] font-black shadow-xs transition cursor-pointer';

export const ModelSecondaryRequirementsView: React.FC = () => {
  const {
    models,
    sizeDefs,
    globalSettings,
    modelSecondaryRequirements,
    packagingRequirements,
    getModelSizeList,
    updateModelSecondaryRequirement,
    canAccessModelSecondaryRequirements
  } = useApp();

  const canEdit = canAccessModelSecondaryRequirements(true);
  const [fetchedRecords, setFetchedRecords] = useState<ModelSecondaryRequirement[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [stageFilter, setStageFilter] = useState<string>('all');
  const [reqFilter, setReqFilter] = useState<ReqFilterKey>('all');
  const [selectedModel, setSelectedModel] = useState<DesignModel | null>(null);
  const [draft, setDraft] = useState<ModelSecondaryRequirement | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const handledDeepLinkRef = useRef(false);

  // جلب أحدث قائمة من الـ API عند فتح القسم (يضمن إنشاء سجلات للموديلات الجارية تلقائياً)
  useEffect(() => {
    let active = true;
    api
      .getModelSecondaryRequirements()
      .then((rows) => {
        if (active && Array.isArray(rows)) {
          setFetchedRecords(rows);
        }
      })
      .catch(() => {
        // fallback إلى البيانات المحملة من state تلقائياً
      });
    return () => {
      active = false;
    };
  }, []);

  const sizeDefById = useMemo(() => {
    const map = new Map<string, string>();
    sizeDefs.forEach((s) => map.set(s.id, s.name));
    return map;
  }, [sizeDefs]);

  const activeModels = useMemo(
    () =>
      models
        .filter((m) => !m.is_deleted)
        .sort(
          (a, b) =>
            (b.created_at || '').localeCompare(a.created_at || '') ||
            a.model_code.localeCompare(b.model_code, 'en', { numeric: true })
        ),
    [models]
  );

  // دمج سجلات المتطلبات الثانوية (السياق + الـ API + ترحيل تلقائي من PackagingRequirement للعرض)
  const recordByModelId = useMemo(() => {
    const map = new Map<string, ModelSecondaryRequirement>();
    fetchedRecords.forEach((r) => map.set(r.model_id, r));
    modelSecondaryRequirements.forEach((r) => map.set(r.model_id, r));
    const pkgByModel = new Map(packagingRequirements.map((p) => [p.model_id, p]));

    activeModels.forEach((model) => {
      if (!map.has(model.id)) {
        const base = emptyRecordForModel(model);
        const legacy = pkgByModel.get(model.id);
        if (legacy) {
          base.photo_status = legacy.received_from_photo_date
            ? 'received'
            : legacy.sent_to_photo_date || Number(legacy.photography_sent_qty || 0) > 0
            ? 'in_progress'
            : 'not_started';
          base.photo_sent_qty = Number(legacy.photography_sent_qty || 0);
          base.photo_received_qty = Number(legacy.photography_received_qty || 0);
          base.photo_sent_date = legacy.sent_to_photo_date || null;
          base.photo_received_date = legacy.received_from_photo_date || null;
          base.cards_status = legacy.received_printed_cards_date
            ? 'received'
            : legacy.sent_to_print_cards_date
            ? 'in_progress'
            : 'not_started';
          base.cards_ordered_date = legacy.sent_to_print_cards_date || null;
          base.cards_received_date = legacy.received_printed_cards_date || null;
        }
        map.set(model.id, base);
      }
    });
    return map;
  }, [activeModels, fetchedRecords, modelSecondaryRequirements, packagingRequirements]);

  // فتح الموديل تلقائياً عند مسح QR Code ورقة A3 (?tab=model_secondary_requirements&model_id=...)
  useEffect(() => {
    if (handledDeepLinkRef.current || activeModels.length === 0) return;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const targetId = (params.get('model_id') || '').trim();
    if (!targetId) return;
    const matched = activeModels.find(
      (m) =>
        String(m.id) === targetId ||
        toLatinDigits(m.model_code).toLowerCase() === toLatinDigits(targetId).toLowerCase()
    );
    if (matched) {
      handledDeepLinkRef.current = true;
      const current = recordByModelId.get(matched.id) || emptyRecordForModel(matched);
      setSelectedModel(matched);
      setDraft({ ...current });
    }
  }, [activeModels, recordByModelId]);

  const uniqueStages = useMemo(() => {
    const set = new Set<string>();
    activeModels.forEach((m) => {
      if (m.status) set.add(m.status);
    });
    return Array.from(set);
  }, [activeModels]);

  const rows = useMemo(
    () =>
      activeModels.map((model) => {
        const rec = recordByModelId.get(model.id) || emptyRecordForModel(model);
        // الاكتمال يعتمد فقط على التصوير + الكروت (بدون اشتراط ورق التصوير أو حالة الباركود)
        const isAllDone = rec.photo_status === 'received' && rec.cards_status === 'received';
        return { model, rec, isAllDone };
      }),
    [activeModels, recordByModelId]
  );

  const stats = useMemo(() => {
    let complete = 0;
    let missingPhoto = 0;
    let missingBarcode = 0;
    let missingCards = 0;
    rows.forEach(({ rec, isAllDone }) => {
      if (isAllDone) complete += 1;
      if (rec.photo_status !== 'received') missingPhoto += 1;
      if (!hasBarcodeData(rec)) missingBarcode += 1;
      if (rec.cards_status !== 'received') missingCards += 1;
    });
    return {
      total: rows.length,
      complete,
      missingPhoto,
      missingBarcode,
      missingCards
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = toLatinDigits(searchQuery).trim().toLowerCase();
    return rows.filter(({ model, rec, isAllDone }) => {
      if (stageFilter !== 'all' && model.status !== stageFilter) return false;
      if (reqFilter === 'missing_photo' && rec.photo_status === 'received') return false;
      if (reqFilter === 'missing_barcode' && hasBarcodeData(rec)) return false;
      if (reqFilter === 'missing_cards' && rec.cards_status === 'received') return false;
      if (reqFilter === 'complete' && !isAllDone) return false;
      if (q) {
        const code = toLatinDigits(model.model_code || '').toLowerCase();
        const type = String(model.model_type || '').toLowerCase();
        const studio = String(rec.photo_studio_name || '').toLowerCase();
        const employee = String(rec.cards_printer_name || rec.cards_employee_name || '').toLowerCase();
        const barcodeNotes = String(rec.barcode_notes || '').toLowerCase();
        if (
          !code.includes(q) &&
          !type.includes(q) &&
          !studio.includes(q) &&
          !employee.includes(q) &&
          !barcodeNotes.includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [rows, searchQuery, stageFilter, reqFilter]);

  const openModal = (model: DesignModel) => {
    const current = recordByModelId.get(model.id) || emptyRecordForModel(model);
    setSelectedModel(model);
    setDraft({
      ...current,
      cards_printer_name: current.cards_printer_name || current.cards_employee_name || ''
    });
  };

  const closeModal = () => {
    if (isSaving) return;
    setSelectedModel(null);
    setDraft(null);
  };

  const patchDraft = (patch: Partial<ModelSecondaryRequirement>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  };

  const handlePrintSheet = (sheetType: SecondaryRequirementSheetType) => {
    if (!selectedModel || !draft) return;
    const modelSizes = getModelSizeList(selectedModel.id);
    const sizeCategoryName =
      (selectedModel.size_category_id && sizeDefById.get(selectedModel.size_category_id)) || '';
    const subBrand =
      selectedModel.factory_name || selectedModel.factory_logo_url
        ? {
            name: selectedModel.factory_name,
            logoUrl: selectedModel.factory_logo_url,
            subtitle: selectedModel.factory_subtitle,
            phone: selectedModel.factory_phone,
            address: selectedModel.factory_address
          }
        : null;

    printSecondaryRequirementSheet({
      type: sheetType,
      siteName: globalSettings?.site_name,
      logo: globalSettings?.logo,
      subBrand,
      modelId: selectedModel.id,
      modelCode: selectedModel.model_code,
      modelType: selectedModel.model_type,
      sizes: modelSizes,
      sizeCategoryName,
      imageUrl: selectedModel.image,
      effectiveModelQty: getEffectiveModelQty(selectedModel),
      photoStudioName: draft.photo_studio_name,
      photoNotes: draft.photo_notes,
      barcodeRequestedQty: draft.barcode_requested_qty,
      barcodeNotes: draft.barcode_notes,
      cardsEmployeeName: draft.cards_printer_name,
      cardsNotes: draft.cards_notes
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedModel || !draft || !canEdit || isSaving) return;
    setIsSaving(true);
    try {
      const payload: Partial<ModelSecondaryRequirement> = {
        // 1. التصوير
        photo_status: draft.photo_status,
        photo_sent_qty: Math.max(0, Math.floor(Number(draft.photo_sent_qty) || 0)),
        photo_studio_name: (draft.photo_studio_name || '').trim(),
        photo_sent_date: draft.photo_sent_date || null,
        photo_received_date: draft.photo_received_date || null,
        photo_received_qty: Math.max(0, Math.floor(Number(draft.photo_received_qty) || 0)),
        photo_notes: (draft.photo_notes || '').trim(),

        // 2. الباركود (العدد المطلوب/المطبوع + الملاحظات فقط)
        barcode_requested_qty: Math.max(0, Math.floor(Number(draft.barcode_requested_qty) || 0)),
        barcode_notes: (draft.barcode_notes || '').trim(),

        // 3. الكروت (تجهيز ولصق الباركود — عمال)
        cards_status: draft.cards_status,
        cards_printer_name: (draft.cards_printer_name || '').trim(),
        cards_ordered_date: draft.cards_ordered_date || null,
        cards_received_date: draft.cards_received_date || null,
        cards_notes: (draft.cards_notes || '').trim()
      };
      const saved = await updateModelSecondaryRequirement(selectedModel.id, payload);
      if (saved) {
        setFetchedRecords((prev) => [
          saved,
          ...prev.filter((item) => item.model_id !== saved.model_id)
        ]);
        setSelectedModel(null);
        setDraft(null);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const photoOutstandingInDraft = draft
    ? Math.max(0, (Number(draft.photo_sent_qty) || 0) - (Number(draft.photo_received_qty) || 0))
    : 0;

  return (
    <div className="max-w-7xl mx-auto min-w-0 overflow-x-hidden space-y-5">
      {/* Header */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
              <Sparkles className="w-6 h-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-black text-slate-900 dark:text-[#e3e3e3]">
                المتطلبات الثانوية للموديلات
              </h2>
              <p className="text-[12px] text-slate-600 dark:text-[#c4c7c5] font-semibold mt-1 leading-relaxed">
                متابعة مستقلة لتجهيزات كل موديل: التصوير ← الباركود ← الكروت (عمال) مع استمارات تسليم A3
                <span className="block text-[11px] text-slate-400 dark:text-[#9aa0a6] mt-0.5">
                  اضغط على كارت أي موديل لتحديث التصوير والباركود والكروت أو طباعة أوراق الاستلام (A3) — يتزامن تلقائياً مع جاهزية الموديلات والدَست.
                </span>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center shrink-0">
            <div className="px-3 py-1.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
              <span className="block text-[10px] text-slate-600 dark:text-[#9aa0a6] font-bold">
                الإجمالي
              </span>
              <strong className="text-sm font-black font-mono text-slate-900 dark:text-[#e3e3e3]">
                {fmtInt(stats.total)}
              </strong>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60">
              <span className="block text-[10px] text-emerald-700 dark:text-emerald-300 font-bold">
                مكتمل
              </span>
              <strong className="text-sm font-black font-mono text-emerald-800 dark:text-emerald-200">
                {fmtInt(stats.complete)}
              </strong>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60">
              <span className="block text-[10px] text-amber-700 dark:text-amber-300 font-bold">
                ناقص تصوير
              </span>
              <strong className="text-sm font-black font-mono text-amber-800 dark:text-amber-200">
                {fmtInt(stats.missingPhoto)}
              </strong>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60">
              <span className="block text-[10px] text-purple-700 dark:text-purple-300 font-bold">
                بدون باركود
              </span>
              <strong className="text-sm font-black font-mono text-purple-800 dark:text-purple-200">
                {fmtInt(stats.missingBarcode)}
              </strong>
            </div>
            <div className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60">
              <span className="block text-[10px] text-amber-700 dark:text-amber-300 font-bold">
                ناقص كروت
              </span>
              <strong className="text-sm font-black font-mono text-amber-800 dark:text-amber-200">
                {fmtInt(stats.missingCards)}
              </strong>
            </div>
          </div>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-grow min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6] absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="بحث فوري بكود الموديل أو النوع أو اسم المصور أو اسم الموظف..."
              className="w-full ps-9 pe-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] placeholder-slate-400 dark:placeholder-[#8e918f] focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <Filter className="w-4 h-4 text-slate-400 dark:text-[#9aa0a6]" />
            <select
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#28292c] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
            >
              <option value="all">جميع المراحل ({fmtInt(activeModels.length)})</option>
              {uniqueStages.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {(
            [
              { key: 'all', label: 'الكل', count: stats.total },
              { key: 'missing_photo', label: 'ناقص تصوير', count: stats.missingPhoto },
              { key: 'missing_barcode', label: 'بدون باركود', count: stats.missingBarcode },
              { key: 'missing_cards', label: 'ناقص كروت', count: stats.missingCards },
              { key: 'complete', label: 'مكتمل بالكامل', count: stats.complete }
            ] as { key: ReqFilterKey; label: string; count: number }[]
          ).map((f) => {
            const active = reqFilter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setReqFilter(f.key)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[11px] font-black border transition cursor-pointer ${
                  active
                    ? 'bg-indigo-600 dark:bg-[#8ab4f8]/20 text-white dark:text-[#8ab4f8] border-indigo-600 dark:border-[#8ab4f8]/40 shadow-sm'
                    : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
                }`}
              >
                <span>{f.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-mono ${
                    active
                      ? 'bg-white/20 dark:bg-[#8ab4f8]/25 text-white dark:text-[#8ab4f8]'
                      : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043]'
                  }`}
                >
                  {fmtInt(f.count)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Cards Grid */}
      {filteredRows.length === 0 ? (
        <div className="bg-white dark:bg-[#1e1f20] rounded-2xl border border-dashed border-slate-300 dark:border-[#3c4043] p-12 text-center shadow-sm">
          <Camera className="w-10 h-10 text-slate-300 dark:text-[#8e918f] mx-auto mb-3" />
          <p className="text-sm font-black text-slate-700 dark:text-[#c4c7c5]">
            لا توجد موديلات مطابقة للبحث أو الفلتر المحدد
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {filteredRows.map(({ model, rec, isAllDone }) => {
            const photoOut = Math.max(
              0,
              Number(rec.photo_sent_qty || 0) - Number(rec.photo_received_qty || 0)
            );
            const barcodeRecorded = hasBarcodeData(rec);
            const cardsEmployee = (rec.cards_printer_name || rec.cards_employee_name || '').trim();

            return (
              <button
                key={model.id}
                type="button"
                onClick={() => openModal(model)}
                className={`group text-right bg-white dark:bg-[#1e1f20] rounded-2xl border overflow-hidden shadow-sm hover:shadow-md transition flex flex-col cursor-pointer ${
                  isAllDone
                    ? 'border-emerald-300 dark:border-emerald-700/70 hover:border-emerald-400 dark:hover:border-emerald-500'
                    : 'border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
                }`}
              >
                {/* Model Image */}
                <div className="relative h-44 w-full bg-slate-50 dark:bg-[#28292c] overflow-hidden flex items-center justify-center border-b border-slate-200 dark:border-[#3c4043]">
                  {model.image ? (
                    <ThumbImage
                      src={model.image}
                      thumbSrc={model.image_thumb}
                      alt={model.model_code}
                      placeholderVariant="model"
                      className="w-full h-full object-contain bg-white dark:bg-[#1e1f20] group-hover:scale-[1.02] transition-transform duration-200"
                    />
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-slate-400 dark:text-[#9aa0a6]">
                      <ImageIcon className="w-8 h-8 text-slate-300 dark:text-[#8e918f]" />
                      <span className="text-[10px] font-bold">بدون صورة</span>
                    </div>
                  )}

                  {/* Stage Badge */}
                  <span className="absolute top-2.5 start-2.5 px-2.5 py-1 rounded-full bg-white/95 dark:bg-[#1e1f20]/90 text-slate-800 dark:text-[#e3e3e3] border border-slate-200 dark:border-[#3c4043] text-[10px] font-black backdrop-blur-xs shadow-xs">
                    {model.status || 'مرحلة التصميم'}
                  </span>

                  {isAllDone && (
                    <span className="absolute top-2.5 end-2.5 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black">
                      مكتمل ✓
                    </span>
                  )}
                </div>

                {/* Model Info + 3 Streamlined Indicators */}
                <div className="p-3.5 flex-1 flex flex-col gap-3 w-full">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-black font-mono text-slate-900 dark:text-[#e3e3e3] truncate">
                        {toLatinDigits(model.model_code)}
                      </h3>
                      <p className="text-[11px] font-bold text-slate-600 dark:text-[#9aa0a6] truncate">
                        {model.model_type || 'نوع غير محدد'}
                      </p>
                    </div>
                    {photoOut > 0 && (
                      <span
                        className="shrink-0 px-2 py-0.5 rounded-full bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-800 dark:text-[#8ab4f8] text-[10px] font-black font-mono"
                        title="قطع خارجة للتصوير ولم تُستلم بعد"
                      >
                        📸 {fmtInt(photoOut)}
                      </span>
                    )}
                  </div>

                  {cardsEmployee && (
                    <div className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] rounded-lg px-2 py-1 truncate">
                      <UserCheck className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span className="truncate">موظف الكروت: {toLatinDigits(cardsEmployee)}</span>
                    </div>
                  )}

                  {/* 3 Streamlined Badges (التصوير / الكروت / الباركود) */}
                  <div className="space-y-1.5 mt-auto">
                    <div className="grid grid-cols-2 gap-1.5">
                      <div
                        className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded-xl border text-[10px] font-black ${statusBadgeStyle(
                          rec.photo_status
                        )}`}
                      >
                        <span className="inline-flex items-center gap-1 truncate">
                          <Camera className="w-3 h-3 shrink-0" />
                          التصوير
                        </span>
                        <StatusIcon status={rec.photo_status} className="w-3.5 h-3.5 shrink-0" />
                      </div>

                      <div
                        className={`flex items-center justify-between gap-1 px-2 py-1.5 rounded-xl border text-[10px] font-black ${statusBadgeStyle(
                          rec.cards_status
                        )}`}
                      >
                        <span className="inline-flex items-center gap-1 truncate">
                          <Tag className="w-3 h-3 shrink-0" />
                          الكروت
                        </span>
                        <StatusIcon status={rec.cards_status} className="w-3.5 h-3.5 shrink-0" />
                      </div>
                    </div>

                    <div
                      className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-xl border text-[10px] font-black ${
                        barcodeRecorded
                          ? 'bg-purple-50 dark:bg-purple-950/35 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60'
                          : 'bg-slate-50 dark:bg-[#28292c] text-slate-600 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <QrCode className="w-3 h-3 shrink-0" />
                        الباركود
                      </span>
                      <span className="font-mono truncate">{barcodeSummaryLabel(rec)}</span>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Detailed 3-Section Modal */}
      {selectedModel && draft && (
        <div
          className="fixed inset-0 z-50 bg-black/55 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
          onClick={closeModal}
        >
          <div
            className="bg-white dark:bg-[#1e1f20] rounded-2xl w-[96vw] max-w-4xl max-h-[92vh] flex flex-col shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden animate-in fade-in zoom-in-95"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {selectedModel.image ? (
                  <ThumbImage
                    src={selectedModel.image}
                    thumbSrc={selectedModel.image_thumb}
                    alt={selectedModel.model_code}
                    placeholderVariant="model"
                    compactPlaceholder
                    className="w-12 h-12 rounded-xl object-contain bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shrink-0"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
                    <Sparkles className="w-5 h-5" />
                  </div>
                )}
                <div className="min-w-0">
                  <h3 className="font-black text-slate-900 dark:text-[#e3e3e3] text-base truncate">
                    المتطلبات الثانوية — موديل{' '}
                    <span className="font-mono text-indigo-600 dark:text-[#8ab4f8]">
                      {toLatinDigits(selectedModel.model_code)}
                    </span>
                  </h3>
                  <p className="text-[11px] font-bold text-slate-600 dark:text-[#9aa0a6]">
                    {selectedModel.model_type || '—'} • المرحلة الحالية: {selectedModel.status}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#323438] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] flex items-center justify-center cursor-pointer shrink-0 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Form Body — 3 Streamlined Sections */}
            <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5 space-y-5">
              {/* Section 1: التصوير */}
              <section className="rounded-2xl border border-indigo-200 dark:border-[#3c4043] bg-indigo-50/40 dark:bg-[#28292c]/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200/70 dark:border-[#3c4043] pb-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                      <Camera className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-xs font-black text-indigo-950 dark:text-[#e3e3e3]">
                        1. التصوير (خروج العينات للتصوير)
                      </h4>
                      <p className="text-[10px] font-bold text-indigo-700 dark:text-[#c4c7c5]">
                        تتبع العينات الخارجة للاستوديو والمستلمة منه (تتزامن مع جاهزية الموديلات)
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handlePrintSheet('photography')}
                      className={printBtnCls}
                    >
                      <Printer className="w-3.5 h-3.5 text-indigo-600 dark:text-[#8ab4f8]" />
                      <span>طباعة ورقة التصوير (A3)</span>
                    </button>
                    <span
                      className={`px-2.5 py-1 rounded-full border text-[10px] font-black ${statusBadgeStyle(
                        draft.photo_status
                      )}`}
                    >
                      {SECONDARY_REQ_STATUS_LABELS[draft.photo_status]}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>الحالة</label>
                    <select
                      disabled={!canEdit}
                      value={draft.photo_status}
                      onChange={(e) =>
                        patchDraft({ photo_status: e.target.value as SecondaryReqStatus })
                      }
                      className={inputCls}
                    >
                      {STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>اسم المصور / الاستوديو</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      placeholder="مثال: استوديو النيل"
                      value={draft.photo_studio_name}
                      onChange={(e) => patchDraft({ photo_studio_name: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className={labelCls}>القطع الخارجة</label>
                      <input
                        type="number"
                        min={0}
                        disabled={!canEdit}
                        value={draft.photo_sent_qty}
                        onChange={(e) =>
                          patchDraft({
                            photo_sent_qty: Math.max(0, parseInt(e.target.value, 10) || 0)
                          })
                        }
                        className={`${inputCls} font-mono text-center`}
                      />
                    </div>
                    <div>
                      <label className={labelCls}>العدد المستلم</label>
                      <input
                        type="number"
                        min={0}
                        disabled={!canEdit}
                        value={draft.photo_received_qty}
                        onChange={(e) =>
                          patchDraft({
                            photo_received_qty: Math.max(0, parseInt(e.target.value, 10) || 0)
                          })
                        }
                        className={`${inputCls} font-mono text-center`}
                      />
                    </div>
                  </div>
                  <div>
                    <label className={labelCls}>تاريخ الخروج للتصوير</label>
                    <input
                      type="date"
                      disabled={!canEdit}
                      value={draft.photo_sent_date || ''}
                      onChange={(e) => patchDraft({ photo_sent_date: e.target.value || null })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>تاريخ الاستلام</label>
                    <input
                      type="date"
                      disabled={!canEdit}
                      value={draft.photo_received_date || ''}
                      onChange={(e) => patchDraft({ photo_received_date: e.target.value || null })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>ملاحظات التصوير</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      placeholder="أي ملاحظات على عينات التصوير..."
                      value={draft.photo_notes}
                      onChange={(e) => patchDraft({ photo_notes: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                </div>

                {photoOutstandingInDraft > 0 && (
                  <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-300 text-[11px] font-bold">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      يوجد{' '}
                      <strong className="font-mono">{fmtInt(photoOutstandingInDraft)}</strong> قطعة
                      لا تزال خارج الخط في التصوير (تُخصم مؤقتاً من الأطقم التامة حتى استلامها).
                    </span>
                  </div>
                )}
              </section>

              {/* Section 2: الباركود (العدد المطلوب/المطبوع + الملاحظات فقط) */}
              <section className="rounded-2xl border border-purple-200 dark:border-[#3c4043] bg-purple-50/40 dark:bg-[#28292c]/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-purple-200/70 dark:border-[#3c4043] pb-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-purple-600 text-white flex items-center justify-center shrink-0">
                      <QrCode className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-xs font-black text-purple-950 dark:text-[#e3e3e3]">
                        2. الباركود (طباعة وتسليم الباركود)
                      </h4>
                      <p className="text-[10px] font-bold text-purple-700 dark:text-[#c4c7c5]">
                        تسجيل عدد استيكرات الباركود والملاحظات وطباعة استمارة التسليم
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handlePrintSheet('barcode')}
                      className={printBtnCls}
                    >
                      <Printer className="w-3.5 h-3.5 text-purple-600 dark:text-purple-400" />
                      <span>طباعة ورقة الباركود (A3)</span>
                    </button>
                    <span
                      className={`px-2.5 py-1 rounded-full border text-[10px] font-black font-mono ${
                        hasBarcodeData(draft)
                          ? 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-300 dark:border-purple-800/60'
                          : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                      }`}
                    >
                      {barcodeSummaryLabel(draft)}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>العدد المطلوب / المطبوع</label>
                    <input
                      type="number"
                      min={0}
                      disabled={!canEdit}
                      value={draft.barcode_requested_qty}
                      onChange={(e) =>
                        patchDraft({
                          barcode_requested_qty: Math.max(0, parseInt(e.target.value, 10) || 0)
                        })
                      }
                      className={`${inputCls} font-mono text-center`}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>الملاحظات</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      placeholder="ملاحظات المقاسات أو الأكواد أو الطباعة..."
                      value={draft.barcode_notes}
                      onChange={(e) => patchDraft({ barcode_notes: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                </div>
              </section>

              {/* Section 3: الكروت (تجهيز ولصق الباركود على الكروت — عمال) */}
              <section className="rounded-2xl border border-amber-200 dark:border-[#3c4043] bg-amber-50/40 dark:bg-[#28292c]/60 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/70 dark:border-[#3c4043] pb-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
                      <Tag className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h4 className="text-xs font-black text-amber-950 dark:text-[#e3e3e3]">
                        3. الكروت (تجهيز ولصق الباركود على الكروت — عمال)
                      </h4>
                      <p className="text-[10px] font-bold text-amber-700 dark:text-[#c4c7c5]">
                        متابعة تسليم واستلام كروت الموديل من الموظف المسؤول (تتزامن مع جاهزية الموديلات)
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handlePrintSheet('cards')}
                      className={printBtnCls}
                    >
                      <Printer className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>طباعة ورقة الكروت (A3)</span>
                    </button>
                    <span
                      className={`px-2.5 py-1 rounded-full border text-[10px] font-black ${statusBadgeStyle(
                        draft.cards_status
                      )}`}
                    >
                      {SECONDARY_REQ_STATUS_LABELS[draft.cards_status]}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div>
                    <label className={labelCls}>الحالة</label>
                    <select
                      disabled={!canEdit}
                      value={draft.cards_status}
                      onChange={(e) =>
                        patchDraft({ cards_status: e.target.value as SecondaryReqStatus })
                      }
                      className={inputCls}
                    >
                      {STATUS_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelCls}>اسم الموظف</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      placeholder="اكتب اسم الموظف المسؤول عن الكروت..."
                      value={draft.cards_printer_name}
                      onChange={(e) => patchDraft({ cards_printer_name: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>تاريخ الطلب</label>
                    <input
                      type="date"
                      disabled={!canEdit}
                      value={draft.cards_ordered_date || ''}
                      onChange={(e) => patchDraft({ cards_ordered_date: e.target.value || null })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className={labelCls}>تاريخ الاستلام</label>
                    <input
                      type="date"
                      disabled={!canEdit}
                      value={draft.cards_received_date || ''}
                      onChange={(e) => patchDraft({ cards_received_date: e.target.value || null })}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className={labelCls}>الملاحظات</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      placeholder="ملاحظات تجهيز ولصق الكروت..."
                      value={draft.cards_notes}
                      onChange={(e) => patchDraft({ cards_notes: e.target.value })}
                      className={inputCls}
                    />
                  </div>
                </div>
              </section>

              {/* Footer Actions */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200 dark:border-[#3c4043]">
                <button
                  type="button"
                  onClick={closeModal}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-black transition cursor-pointer"
                >
                  إغلاق
                </button>
                {canEdit && (
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition cursor-pointer disabled:opacity-60"
                  >
                    <Save className="w-4 h-4" />
                    {isSaving ? 'جاري الحفظ...' : 'حفظ التحديثات'}
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default ModelSecondaryRequirementsView;
