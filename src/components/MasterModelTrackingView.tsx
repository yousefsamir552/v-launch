import React, { useEffect, useState } from 'react';
import { toLatinDigits } from '../utils/latinDigits';
import { useApp } from '../context/AppContext';
import {
  GitCommit,
  Search,
  Printer,
  Clock,
  Scissors,
  X,
  User,
  Shirt,
  Eye,
  Sparkles,
  Scale,
  Truck,
  CheckCircle2,
  Circle,
  ClipboardList,
  Flame,
  Package,
  PackageCheck,
  Rocket,
  History,
  Loader2
} from 'lucide-react';
import { ZoomableImage } from './ZoomableImage';
import {
  Model,
  CuttingRecord,
  QCRecord,
  PrintDispatch,
  SewingDispatch,
  ModelRequirement,
  ModelAccessory,
  Fabric,
  FabricColor,
  GarmentPart,
  GARMENT_COMPOSITION_LABELS,
  getPartLabel,
  partsForComposition,
  PACKAGING_STEP_ORDER,
  PACKAGING_STEP_LABELS
} from '../types';
import {
  escapeHtml,
  isImageLogo,
  logClientPrintAction,
  openUnifiedPrintWindow,
  renderSignatureBar
} from '../utils/printShared';
import { SortBySelect, compareNatural, toTimestamp } from './SortBySelect';
import { useModalBackHandler } from '../utils/mobileBackNav';

type MasterSortKey = 'newest' | 'oldest' | 'code_asc' | 'code_desc' | 'qty_desc' | 'qty_asc';

const MASTER_SORT_OPTIONS: { value: MasterSortKey; label: string }[] = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'oldest', label: 'الأقدم أولاً' },
  { value: 'code_asc', label: 'الكود (تصاعدي)' },
  { value: 'code_desc', label: 'الكود (تنازلي)' },
  { value: 'qty_desc', label: 'الكمية المقصوصة (الأكثر)' },
  { value: 'qty_asc', label: 'الكمية المقصوصة (الأقل)' }
];

/* ------------------------------------------------------------------ */
/* Canonical production stages (derived from real records, no dupes)  */
/* ------------------------------------------------------------------ */

type StageKey =
  | 'design'
  | 'cutting'
  | 'qc_pre_print'
  | 'printing'
  | 'qc_post_print'
  | 'sewing'
  | 'qc_post_sewing'
  | 'packaging_requirements'
  | 'finishing'
  | 'ironing'
  | 'packaging'
  | 'dest'
  | 'production_warehouse';

const STAGE_ORDER: StageKey[] = [
  'design',
  'cutting',
  'qc_pre_print',
  'printing',
  'qc_post_print',
  'sewing',
  'qc_post_sewing',
  'finishing',
  'ironing',
  'packaging',
  'dest',
  'production_warehouse'
];

/** ربط مرحلة التتبع بالقسم/التبويب الفعلي الذي تُدار منه. */
const STAGE_TAB_MAP: Record<StageKey, string> = {
  design: 'model_details',
  cutting: 'cutting_details',
  qc_pre_print: 'qc_details',
  printing: 'printing',
  qc_post_print: 'qc_details',
  sewing: 'sewing',
  qc_post_sewing: 'qc_details',
  packaging_requirements: 'assembly_packaging',
  finishing: 'assembly_packaging',
  ironing: 'assembly_packaging',
  packaging: 'assembly_packaging',
  dest: 'assembly_packaging',
  production_warehouse: 'production_warehouse'
};

interface MasterModelTrackingViewProps {
  onNavigateToStage?: (tab: string, modelId: string) => void;
}

interface StageMeta {
  title: string;
  subtitle: string;
  accent: string; // text color
  node: string; // node background
  badge: string; // badge classes
}

const STAGE_META: Record<StageKey, StageMeta> = {
  design: {
    title: 'قسم التصميم',
    subtitle: 'المواصفات، المقاسات المعتمدة، الخامات والإكسسوارات',
    accent: 'text-amber-700 dark:text-amber-400',
    node: 'bg-amber-500',
    badge: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
  },
  cutting: {
    title: 'قسم القص',
    subtitle: 'الفرشات، الراقات، وكميات القص لكل قطعة من الموديل',
    accent: 'text-blue-700 dark:text-blue-400',
    node: 'bg-blue-600',
    badge: 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
  },
  qc_pre_print: {
    title: 'قسم العد والفرز قبل الطباعة',
    subtitle: 'مصفوفة العد (اللون × المقاس) قبل الطباعة لكل قطعة',
    accent: 'text-purple-700 dark:text-purple-400',
    node: 'bg-purple-600',
    badge: 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60'
  },
  printing: {
    title: 'قسم المطابع والتطريز',
    subtitle: 'إرساليات الطباعة: نوع القطعة ومكان الطباعة والكميات',
    accent: 'text-indigo-700 dark:text-indigo-400',
    node: 'bg-indigo-600',
    badge: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60'
  },
  qc_post_print: {
    title: 'قسم العد والفرز بعد الطباعة',
    subtitle: 'نتائج العد بعد استلام المطبعة لكل قطعة',
    accent: 'text-fuchsia-700 dark:text-fuchsia-400',
    node: 'bg-fuchsia-600',
    badge: 'bg-fuchsia-50 dark:bg-fuchsia-950/40 text-fuchsia-800 dark:text-fuchsia-300 border-fuchsia-200 dark:border-fuchsia-800/60'
  },
  sewing: {
    title: 'قسم المكن والخياطة',
    subtitle: 'ورش الخياطة ونوع القطعة المرسلة لكل ورشة',
    accent: 'text-emerald-700 dark:text-emerald-400',
    node: 'bg-emerald-600',
    badge: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
  },
  qc_post_sewing: {
    title: 'قسم العد بعد المكن',
    subtitle: 'الفحص النهائي: السليم والهالك لكل قطعة من الموديل',
    accent: 'text-teal-700 dark:text-teal-400',
    node: 'bg-teal-600',
    badge: 'bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-800/60'
  },
  packaging_requirements: {
    title: 'متطلبات الأمبالاج',
    subtitle: 'التصوير وكروت/أكياس التعبئة: إرسال العينة، استلام الصور، الطباعة، استلام الورق',
    accent: 'text-amber-700 dark:text-amber-400',
    node: 'bg-amber-600',
    badge: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60'
  },
  finishing: {
    title: 'قسم التشطيب',
    subtitle: 'دخول وخروج كل قطعة (تيشرت / بنطلون / جاكيت) من التشطيب',
    accent: 'text-purple-700 dark:text-purple-400',
    node: 'bg-purple-600',
    badge: 'bg-purple-50 dark:bg-purple-950/40 text-purple-800 dark:text-purple-300 border-purple-200 dark:border-purple-800/60'
  },
  ironing: {
    title: 'قسم المكواة',
    subtitle: 'دخول وخروج الموديل من المكواة',
    accent: 'text-rose-700 dark:text-rose-400',
    node: 'bg-rose-600',
    badge: 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60'
  },
  packaging: {
    title: 'قسم التعبئة والتغليف',
    subtitle: 'دخول وخروج الموديل من التعبئة والتغليف',
    accent: 'text-emerald-700 dark:text-emerald-400',
    node: 'bg-emerald-700',
    badge: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800/60'
  },
  dest: {
    title: 'قسم الدَست',
    subtitle: 'التغليف النهائي والتجهيز للدَست (يشترط اكتمال متطلبات الأمبالاج)',
    accent: 'text-indigo-700 dark:text-indigo-400',
    node: 'bg-indigo-700',
    badge: 'bg-indigo-50 dark:bg-indigo-950/40 text-indigo-900 dark:text-indigo-200 border-indigo-300 dark:border-indigo-800/60'
  },
  production_warehouse: {
    title: 'مخزن الإنتاج التام',
    subtitle: 'الاستلام النهائي للبضاعة الجاهزة بعد اكتمال التشطيب والمكواة والتعبئة والدَست',
    accent: 'text-teal-700 dark:text-teal-400',
    node: 'bg-teal-600',
    badge: 'bg-teal-50 dark:bg-teal-950/40 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-800/60'
  }
};

const STAGE_ICONS: Record<StageKey, React.ReactNode> = {
  design: <Sparkles className="w-4 h-4" />,
  cutting: <Scissors className="w-4 h-4" />,
  qc_pre_print: <Scale className="w-4 h-4" />,
  printing: <Printer className="w-4 h-4" />,
  qc_post_print: <Scale className="w-4 h-4" />,
  sewing: <Truck className="w-4 h-4" />,
  qc_post_sewing: <CheckCircle2 className="w-4 h-4" />,
  packaging_requirements: <ClipboardList className="w-4 h-4" />,
  finishing: <Sparkles className="w-4 h-4" />,
  ironing: <Flame className="w-4 h-4" />,
  packaging: <Package className="w-4 h-4" />,
  dest: <PackageCheck className="w-4 h-4" />,
  production_warehouse: <Package className="w-4 h-4" />
};

/* ------------------------------------------------------------------ */
/* Small pure helpers                                                 */
/* ------------------------------------------------------------------ */

const splitSizes = (values?: string): string[] =>
  String(values || '')
    .split(/[,،|/]+/)
    .map((s) => s.trim())
    .filter(Boolean);

const sumByPart = (items: { part: string; qty: number }[]): Partial<Record<GarmentPart, number>> => {
  const map: Partial<Record<GarmentPart, number>> = {};
  items.forEach(({ part, qty }) => {
    const p = (part || 'shirt') as GarmentPart;
    map[p] = (map[p] || 0) + (Number(qty) || 0);
  });
  return map;
};

const formatPartsQty = (map: Partial<Record<GarmentPart, number>>): string => {
  const entries = Object.entries(map).filter(([, v]) => Number(v) > 0);
  if (!entries.length) return 'لا يوجد';
  return entries
    .map(([k, v]) => `${getPartLabel(k)}: ${Number(v).toLocaleString('en-US')}`)
    .join(' • ');
};

const partOf = (rec: { part_type?: GarmentPart | string; partType?: GarmentPart | string; part?: string }): GarmentPart =>
  (rec.part_type || rec.partType || (rec.part as GarmentPart) || 'shirt') as GarmentPart;

interface QcMatrix {
  colors: string[];
  sizes: string[];
  cell: Map<string, { good: number; defect: number }>;
  sizeTotals: { size: string; good: number; defect: number }[];
  grand: { good: number; defect: number };
}

const buildQcMatrix = (records: QCRecord[], sizeOrder: string[]): QcMatrix => {
  const colors: string[] = [];
  const cell = new Map<string, { good: number; defect: number }>();
  const sizeSet = new Set(sizeOrder.filter(Boolean));
  records.forEach((r) => {
    const c = r.color_name || 'بدون لون';
    if (!colors.includes(c)) colors.push(c);
    const s = r.size || '—';
    sizeSet.add(s);
    const k = `${c}||${s}`;
    const prev = cell.get(k) || { good: 0, defect: 0 };
    prev.good += Number(r.good_qty ?? r.counted_pieces ?? 0);
    prev.defect += Number(r.defect_qty ?? r.defect_pieces ?? 0);
    cell.set(k, prev);
  });
  const sizes = Array.from(sizeSet);
  const sizeTotals = sizes.map((s) => {
    let good = 0;
    let defect = 0;
    colors.forEach((c) => {
      const v = cell.get(`${c}||${s}`);
      if (v) {
        good += v.good;
        defect += v.defect;
      }
    });
    return { size: s, good, defect };
  });
  const grand = sizeTotals.reduce(
    (a, t) => ({ good: a.good + t.good, defect: a.defect + t.defect }),
    { good: 0, defect: 0 }
  );
  return { colors, sizes, cell, sizeTotals, grand };
};

/* ------------------------------------------------------------------ */
/* Presentational tables (one per stage — no cross-stage leakage)     */
/* ------------------------------------------------------------------ */

const AccessoriesTable: React.FC<{ accs: ModelAccessory[] }> = ({ accs }) => {
  if (!accs.length) {
    return <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">لا توجد إكسسوارات مربوطة بهذا الموديل.</p>;
  }
  return (
    <div className="border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden">
      <div className="bg-slate-100 dark:bg-[#28292c] px-4 py-2 font-black text-slate-800 dark:text-[#e3e3e3] text-xs">
        الإكسسوارات المربوطة بالموديل ({accs.length}):
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
            <tr>
              <th className="py-2 px-3">القطعة</th>
              <th className="py-2 px-3">اسم الإكسسوار</th>
              <th className="py-2 px-3">الكود</th>
              <th className="py-2 px-3 text-center">استهلاك القطعة</th>
              <th className="py-2 px-3 text-center">الكمية المخططة</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {accs.map((a) => (
              <tr key={a.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                <td className="py-2 px-3 font-bold text-slate-800 dark:text-[#e3e3e3]">
                  {getPartLabel(a.target_type)}
                </td>
                <td className="py-2 px-3 font-semibold text-slate-900 dark:text-[#e3e3e3]">{a.accessory_name}</td>
                <td className="py-2 px-3 font-mono text-slate-600 dark:text-[#c4c7c5]">{a.accessory_code || '-'}</td>
                <td className="py-2 px-3 text-center font-bold">{a.piece_consumption ?? '-'}</td>
                <td className="py-2 px-3 text-center font-black text-slate-900 dark:text-[#e3e3e3]">
                  {(a.planned_quantity || 0).toLocaleString('en-US')} {a.unit || ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const RequirementsTable: React.FC<{
  reqs: ModelRequirement[];
  fabrics: Fabric[];
  fabricColors: FabricColor[];
}> = ({ reqs, fabrics, fabricColors }) => {
  if (!reqs.length) {
    return <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">لا توجد خامات مخططة لهذا الموديل.</p>;
  }
  return (
    <div className="border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden">
      <div className="bg-slate-100 dark:bg-[#28292c] px-4 py-2 font-black text-slate-800 dark:text-[#e3e3e3] text-xs">
        الخامات المخططة للموديل ({reqs.length}):
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
            <tr>
              <th className="py-2 px-3">الخامة</th>
              <th className="py-2 px-3">اللون</th>
              <th className="py-2 px-3">البند / الجزء</th>
              <th className="py-2 px-3 text-center">الكمية المخططة</th>
              <th className="py-2 px-3 text-center">الكمية المطلوبة</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {reqs.map((r) => {
              const color = fabricColors.find((c) => c.id === r.color_id);
              const fabric = color ? fabrics.find((f) => f.id === color.fabric_id) : undefined;
              return (
                <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                  <td className="py-2 px-3 font-bold text-slate-900 dark:text-[#e3e3e3]">{fabric?.name || '-'}</td>
                  <td className="py-2 px-3 font-semibold text-slate-700 dark:text-[#e3e3e3]">
                    {color?.color_name || '-'}
                    {color?.color_code ? ` (${color.color_code})` : ''}
                  </td>
                  <td className="py-2 px-3 text-slate-600 dark:text-[#c4c7c5]">{r.part_name || '-'}</td>
                  <td className="py-2 px-3 text-center font-black text-slate-900 dark:text-[#e3e3e3]">
                    {(r.planned_quantity || 0).toLocaleString('en-US')}
                  </td>
                  <td className="py-2 px-3 text-center font-bold text-blue-700 dark:text-blue-300">
                    {r.required_quantity != null ? r.required_quantity.toLocaleString('en-US') : '-'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};


const CuttingSpreadsTable: React.FC<{ records: CuttingRecord[] }> = ({ records }) => {
  if (!records.length) {
    return <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">لا توجد فرشات قص مسجلة لهذا الموديل.</p>;
  }
  return (
    <div className="border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden">
      <div className="bg-blue-50 dark:bg-blue-950/40 px-4 py-2 font-black text-blue-950 dark:text-blue-200 text-xs">
        جدول فرشات القص التفصيلية ({records.length} فرشة):
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
            <tr>
              <th className="py-2 px-3">الفرشة</th>
              <th className="py-2 px-3">القطعة</th>
              <th className="py-2 px-3">الفَرّاش</th>
              <th className="py-2 px-3">الخامة واللون</th>
              <th className="py-2 px-3 text-center">الراقات</th>
              <th className="py-2 px-3 text-center">قطع / راق</th>
              <th className="py-2 px-3 text-center">وزن الراق</th>
              <th className="py-2 px-3 text-center">الكمية المقصوصة</th>
              <th className="py-2 px-3">المقصدار</th>
              <th className="py-2 px-3">ملاحظات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {records.map((rec, idx) => (
              <tr key={rec.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                <td className="py-2 px-3 font-black text-rose-700 dark:text-rose-300">
                  #{rec.spread_number || rec.spreadNumber || records.length - idx}
                </td>
                <td className="py-2 px-3">
                  <span className="px-2 py-0.5 rounded-md bg-indigo-600 text-white font-bold text-[10px]">
                    {getPartLabel(partOf(rec))}
                  </span>
                  {(rec.is_sub_cut ?? rec.isSubCut ?? false) && (
                    <span className="ms-1 px-2 py-0.5 rounded-md bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60 font-bold text-[10px]">
                      🧩 قصة فرعية
                      {(rec.sub_cut_label || rec.subCutLabel)
                        ? `: ${rec.sub_cut_label || rec.subCutLabel}`
                        : ''}
                    </span>
                  )}
                </td>
                <td className="py-2 px-3 font-semibold text-slate-800 dark:text-[#e3e3e3]">
                  {rec.spreader_name || rec.spreaderName || '-'}
                </td>
                <td className="py-2 px-3 font-bold text-slate-700 dark:text-[#e3e3e3]">
                  {rec.fabric_name ? `${rec.fabric_name} - ` : ''}
                  {rec.color_name || rec.colorName || '-'}
                  {rec.shade_degree ? ` (${rec.shade_degree})` : ''}
                </td>
                <td className="py-2 px-3 text-center font-bold text-blue-700 dark:text-blue-300">
                  {(rec.layers_count ?? rec.layersCount ?? 0).toLocaleString('en-US')}
                </td>
                <td className="py-2 px-3 text-center font-bold text-slate-700 dark:text-[#e3e3e3]">
                  {rec.pieces_per_layer ?? rec.piecesPerLayer ?? '-'}
                </td>
                <td className="py-2 px-3 text-center font-bold text-slate-700 dark:text-[#e3e3e3]">
                  {rec.layer_weight ?? rec.layerWeight ?? 0} كجم
                </td>
                <td className="py-2 px-3 text-center font-black text-slate-900 dark:text-[#e3e3e3]">
                  {(rec.pieces_count ?? rec.piecesCount ?? rec.cut_pieces ?? 0).toLocaleString('en-US')} ق
                </td>
                <td className="py-2 px-3 font-semibold text-emerald-800 dark:text-emerald-300">
                  {rec.cutter_name || rec.cutterName || '-'}
                </td>
                <td className="py-2 px-3 text-amber-800 dark:text-amber-300 font-medium">{rec.notes || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};


const PrintDispatchesTable: React.FC<{ records: PrintDispatch[] }> = ({ records }) => {
  if (!records.length) {
    return <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">لا توجد إرساليات مطابع مسجلة لهذا الموديل.</p>;
  }
  return (
    <div className="border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden">
      <div className="bg-indigo-50 dark:bg-indigo-950/40 px-4 py-2 font-black text-indigo-950 dark:text-indigo-200 text-xs">
        إرساليات المطابع والتطريز ({records.length}):
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
            <tr>
              <th className="py-2 px-3">المطبعة / الورشة</th>
              <th className="py-2 px-3">نوع القطعة</th>
              <th className="py-2 px-3">مكان / تفاصيل الطباعة</th>
              <th className="py-2 px-3">نوع التشغيل</th>
              <th className="py-2 px-3 text-center">تاريخ الإرسال</th>
              <th className="py-2 px-3 text-center">الاستلام المتوقع</th>
              <th className="py-2 px-3 text-center">المرسلة</th>
              <th className="py-2 px-3 text-center">المستلمة</th>
              <th className="py-2 px-3 text-center">الحالة</th>
              <th className="py-2 px-3">ملاحظات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {records.map((pr) => (
              <tr key={pr.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                <td className="py-2 px-3 font-bold text-slate-900 dark:text-[#e3e3e3]">{pr.shop_name}</td>
                <td className="py-2 px-3">
                  <span className="px-2 py-0.5 rounded-md bg-indigo-700 text-white font-bold text-[10px]">
                    {pr.piece_label || getPartLabel(pr.piece_type)}
                  </span>
                </td>
                <td className="py-2 px-3 text-slate-700 dark:text-[#e3e3e3] font-semibold">
                  {pr.print_location || '-'}
                  {pr.print_details ? (
                    <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">{pr.print_details}</span>
                  ) : null}
                </td>
                <td className="py-2 px-3 text-slate-700 dark:text-[#e3e3e3]">{pr.print_type}</td>
                <td className="py-2 px-3 text-center font-mono text-slate-600 dark:text-[#c4c7c5]">{pr.dispatched_at || '-'}</td>
                <td className="py-2 px-3 text-center font-mono text-slate-600 dark:text-[#c4c7c5]">
                  {pr.expected_delivery_date || '-'}
                </td>
                <td className="py-2 px-3 text-center font-black text-slate-900 dark:text-[#e3e3e3]">
                  {(pr.pieces_count || 0).toLocaleString('en-US')} ق
                </td>
                <td className="py-2 px-3 text-center font-bold text-emerald-700 dark:text-emerald-300">
                  {Number(pr.received_pieces ?? 0) > 0
                    ? `${Number(pr.received_pieces).toLocaleString('en-US')} ق`
                    : pr.status === 'تم الاستلام بالمصنع'
                    ? `${(pr.pieces_count || 0).toLocaleString('en-US')} ق`
                    : '-'}
                </td>
                <td className="py-2 px-3 text-center font-bold text-indigo-700 dark:text-indigo-300">{pr.status}</td>
                <td className="py-2 px-3 text-slate-600 dark:text-[#c4c7c5]">{pr.notes || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};


const SewingDispatchesTable: React.FC<{ records: SewingDispatch[] }> = ({ records }) => {
  if (!records.length) {
    return <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">لا توجد إرساليات ورش مكن مسجلة لهذا الموديل.</p>;
  }
  return (
    <div className="border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden">
      <div className="bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2 font-black text-emerald-950 dark:text-emerald-200 text-xs">
        تشغيلات ورش المكن والخياطة ({records.length}):
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-right text-xs">
          <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
            <tr>
              <th className="py-2 px-3">القطعة</th>
              <th className="py-2 px-3">اسم الورشة</th>
              <th className="py-2 px-3 text-center">تاريخ الخروج</th>
              <th className="py-2 px-3 text-center">الاستلام المتوقع</th>
              <th className="py-2 px-3 text-center">تاريخ الاستلام</th>
              <th className="py-2 px-3 text-center">العدد المسلّم</th>
              <th className="py-2 px-3 text-center">الحالة</th>
              <th className="py-2 px-3">ملاحظات المكن</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {records.map((sd) => (
              <tr key={sd.id} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                <td className="py-2 px-3">
                  <span className="px-2 py-0.5 rounded-md bg-emerald-700 text-white font-bold text-[10px]">
                    {sd.piece_label || getPartLabel(sd.piece_type)}
                  </span>
                </td>
                <td className="py-2 px-3 font-bold text-slate-900 dark:text-[#e3e3e3]">{sd.workshop_name}</td>
                <td className="py-2 px-3 text-center font-mono text-slate-600 dark:text-[#c4c7c5]">{sd.dispatched_at || '-'}</td>
                <td className="py-2 px-3 text-center font-mono text-slate-600 dark:text-[#c4c7c5]">
                  {sd.expected_delivery_date || '-'}
                </td>
                <td className="py-2 px-3 text-center font-mono text-emerald-700 dark:text-emerald-300">{sd.received_at || '-'}</td>
                <td className="py-2 px-3 text-center font-black text-slate-900 dark:text-[#e3e3e3]">
                  {(sd.pieces_count || 0).toLocaleString('en-US')} ق
                </td>
                <td className="py-2 px-3 text-center font-bold text-emerald-700 dark:text-emerald-300">{sd.status}</td>
                <td className="py-2 px-3 text-slate-600 dark:text-[#c4c7c5]">{sd.notes || '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};


/**
 * مصفوفة العد والفرز (اللون × المقاس) — تُعرض قطعةً قطعة (تيشرت / بنطلون / جاكيت)
 * بحيث لا تختلط بيانات قطع مختلفة في نفس الجدول.
 */
const QcMatrixTable: React.FC<{
  records: QCRecord[];
  parts: GarmentPart[];
  sizes: string[];
  stageLabel: string;
}> = ({ records, parts, sizes, stageLabel }) => {
  if (!records.length) {
    return (
      <p className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">
        لا توجد سجلات عد وفرز مسجلة في مرحلة «{stageLabel}» لهذا الموديل.
      </p>
    );
  }

  // نبني الأجزاء الفعلية = قطع الموديل + أي قطعة ظهرت في السجلات
  const partsWithData = parts.slice();
  records.forEach((r) => {
    const p = partOf(r);
    if (!partsWithData.includes(p)) partsWithData.push(p);
  });

  return (
    <div className="space-y-4">
      {partsWithData.map((part) => {
        const partRecords = records.filter((r) => partOf(r) === part);
        if (!partRecords.length) {
          return (
            <div
              key={part}
              className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold"
            >
              {getPartLabel(part)}: لا يوجد عد مسجل في هذه المرحلة.
            </div>
          );
        }
        const matrix = buildQcMatrix(partRecords, sizes);
        return (
          <div key={part} className="border border-slate-200 dark:border-[#3c4043] rounded-2xl overflow-hidden">
            <div className="bg-indigo-50 dark:bg-indigo-950/40 border-b border-indigo-200/70 dark:border-indigo-800/60 px-4 py-2 font-black text-indigo-950 dark:text-indigo-200 text-xs flex items-center justify-between">
              <span>مصفوفة العد — قطعة: {getPartLabel(part)}</span>
              <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                سليم: {matrix.grand.good.toLocaleString('en-US')} • هالك: {matrix.grand.defect.toLocaleString('en-US')}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
                  <tr>
                    <th className="py-2 px-3">اللون</th>
                    {matrix.sizes.map((s) => (
                      <th key={s} className="py-2 px-2 text-center whitespace-nowrap">
                        {s}
                      </th>
                    ))}
                    <th className="py-2 px-3 text-center bg-emerald-50 dark:bg-emerald-950/40">إجمالي السليم</th>
                    <th className="py-2 px-3 text-center bg-rose-50 dark:bg-rose-950/40">إجمالي الهالك</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                  {matrix.colors.map((c) => {
                    let rowGood = 0;
                    let rowDefect = 0;
                    matrix.sizes.forEach((s) => {
                      const v = matrix.cell.get(`${c}||${s}`);
                      if (v) {
                        rowGood += v.good;
                        rowDefect += v.defect;
                      }
                    });
                    return (
                      <tr key={c} className="hover:bg-slate-50 dark:hover:bg-[#28292c]/80">
                        <td className="py-2 px-3 font-bold text-slate-900 dark:text-[#e3e3e3]">{c}</td>
                        {matrix.sizes.map((s) => {
                          const v = matrix.cell.get(`${c}||${s}`);
                          return (
                            <td key={s} className="py-2 px-2 text-center">
                              {v ? (
                                <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                                  {v.good.toLocaleString('en-US')}
                                  {v.defect > 0 && (
                                    <span className="text-rose-600 dark:text-rose-400 font-black"> / {v.defect}</span>
                                  )}
                                </span>
                              ) : (
                                <span className="text-slate-300 dark:text-[#8e918f]">-</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="py-2 px-3 text-center font-black text-emerald-700 dark:text-emerald-300 bg-emerald-50/40 dark:bg-emerald-950/40">
                          {rowGood.toLocaleString('en-US')}
                        </td>
                        <td className="py-2 px-3 text-center font-black text-rose-700 dark:text-rose-300 bg-rose-50/40 dark:bg-rose-950/40">
                          {rowDefect.toLocaleString('en-US')}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-100 dark:bg-[#28292c] border-t border-slate-300 dark:border-[#3c4043] font-black text-slate-900 dark:text-[#e3e3e3]">
                  <tr>
                    <td className="py-2 px-3">الإجمالي</td>
                    {matrix.sizeTotals.map((t) => (
                      <td key={t.size} className="py-2 px-2 text-center">
                        {t.good.toLocaleString('en-US')}
                        {t.defect > 0 && <span className="text-rose-600 dark:text-rose-400"> / {t.defect}</span>}
                      </td>
                    ))}
                    <td className="py-2 px-3 text-center text-emerald-800 dark:text-emerald-300">
                      {matrix.grand.good.toLocaleString('en-US')}
                    </td>
                    <td className="py-2 px-3 text-center text-rose-800 dark:text-rose-300">
                      {matrix.grand.defect.toLocaleString('en-US')}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div className="px-4 py-1.5 bg-slate-50 dark:bg-[#28292c]/80 border-t border-slate-200 dark:border-[#3c4043] text-[10px] text-slate-500 dark:text-[#9aa0a6] font-semibold">
              الخلية تُقرأ: السليم / الهالك. الدرجة الثانية تُسجَّل حالياً ضمن خانة الهالك/التالف.
            </div>
          </div>
        );
      })}
    </div>
  );
};


/* ------------------------------------------------------------------ */
/* Main view                                                          */
/* ------------------------------------------------------------------ */

interface BuiltStage {
  key: StageKey;
  title: string;
  subtitle: string;
  done: boolean;
  isCurrent: boolean;
  timestamp?: string;
  user?: string;
  summary: string;
}

export const MasterModelTrackingView: React.FC<MasterModelTrackingViewProps> = ({
  onNavigateToStage
}) => {
  const {
    models,
    cuttingRecords,
    qcRecords,
    printDispatches,
    sewingDispatches,
    requirements,
    modelAccessories,
    fabrics,
    fabricColors,
    globalSettings,
    sizeDefs,
    packagingRequirements,
    finishingRecords,
    assemblyStageRecords,
    archivedModelsCount,
    isArchivedLoaded,
    isLoadingArchived,
    ensureArchivedModelsLoaded
  } = useApp();

  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<MasterSortKey>('newest');
  const [selectedStatusFilter, setSelectedStatusFilter] = useState<string>('all');
  const [activeModelForTimeline, setActiveModelForTimeline] = useState<Model | null>(null);
  const [selectedStage, setSelectedStage] = useState<{ model: Model; key: StageKey } | null>(null);
  const [showMasterPrintModal, setShowMasterPrintModal] = useState(false);

  useModalBackHandler(Boolean(selectedStage), () => setSelectedStage(null));
  useModalBackHandler(Boolean(activeModelForTimeline), () => setActiveModelForTimeline(null));
  useModalBackHandler(showMasterPrintModal, () => setShowMasterPrintModal(false));

  const activeModels = models.filter((m) => !m.is_deleted);

  /* ----------------------- model-based helpers ----------------------- */

  const getModelSizes = (model: Model): string[] => {
    if (!model.size_category_id) return [];
    const def = sizeDefs.find((s) => s.id === model.size_category_id);
    return splitSizes(def?.values);
  };

  const modelParts = (model: Model): GarmentPart[] => partsForComposition(model.garment_composition);

  const compositionLabel = (model: Model): string =>
    GARMENT_COMPOSITION_LABELS[model.garment_composition || 'two_pieces'] || 'غير محدد';

  const findTimelineEvent = (model: Model, phaseTypes: string[]) =>
    (model.timeline || []).find((e) => phaseTypes.includes(String((e.details as any)?.phase_type || '')));

  /** المرحلة الحالية الحقيقية للموديل (بدون تصنيف نصي هش) */
  const resolveCurrentStageKey = (model: Model): StageKey => {
    const s = model.status || '';
    if (s.includes('الدَست') || s.includes('دست')) return 'dest';
    if (s.includes('التشطيب') || s.includes('تشطيب')) return 'finishing';
    if (s.includes('المكواة') || s.includes('مكواة')) return 'ironing';
    if (s.includes('التعبئة') || s.includes('تغليف')) return 'packaging';
    if (s.includes('فرز وكنترول')) return 'qc_pre_print';
    if (s.includes('تصميم')) return 'design';
    if (s.includes('قص')) return 'cutting';
    if (s.includes('قبل الطباعة')) return 'qc_pre_print';
    if (s.includes('بعد الطباعة')) return 'qc_post_print';
    if (s.includes('بعد المكن')) return 'qc_post_sewing';
    if (s.includes('المكن') || s.includes('خياطة')) return 'sewing';
    if (
      s.includes('المطبعة') ||
      s.includes('طباعة') ||
      s.includes('تجميع') ||
      s.includes('جاهز')
    )
      return 'printing';
    if (s.includes('مكتمل') || s.includes('الإنتاج التام') || s.includes('مخزن'))
      return 'production_warehouse';
    return 'design';
  };


  /** الانتقال للقسم الذي تُدار منه المرحلة الحالية للموديل. */
  const navigateToCurrentStage = (model: Model, stageKey?: StageKey) => {
    if (!onNavigateToStage) return;
    const targetKey = stageKey || resolveCurrentStageKey(model);
    setActiveModelForTimeline(null);
    setSelectedStage(null);
    onNavigateToStage(STAGE_TAB_MAP[targetKey], model.id);
  };


  /**
   * بناء المراحل من السجلات الفعلية (وليست من نص التايم لاين).
   * كل مرحلة تعرض بياناتها الخاصة فقط، وبدون أي ازدواج للمراحل.
   */
  const buildStages = (model: Model): BuiltStage[] => {
    const sizes = getModelSizes(model);

    const cutRecs = cuttingRecords.filter((r) => r.model_id === model.id);
    const qcPre = qcRecords.filter((q) => q.model_id === model.id && q.stage === 'before_print');
    const qcPostPrint = qcRecords.filter((q) => q.model_id === model.id && q.stage === 'after_print');
    const qcPostSew = qcRecords.filter((q) => q.model_id === model.id && q.stage === 'after_sewing');
    const prints = printDispatches.filter((d) => d.model_id === model.id);
    const sews = sewingDispatches.filter((d) => d.model_id === model.id);
    const reqs = requirements.filter((r) => r.model_id === model.id);
    const accs = modelAccessories.filter((a) => a.model_id === model.id);

    const designEvent = findTimelineEvent(model, ['design']);
    const cutFinishEvent = findTimelineEvent(model, [
      'cutting_finished',
      'cutting_done',
      'design_to_cutting',
      'cutting'
    ]);
    const qcPreEvent = findTimelineEvent(model, ['qc_before_print']);
    const printEvent = findTimelineEvent(model, ['printing_dispatch', 'printing_received', 'printing_receive']);
    const qcPostPrintEvent = findTimelineEvent(model, ['qc_after_print']);
    const sewEvent = findTimelineEvent(model, [
      'sewing_finished',
      'sewing_receive',
      'sewing_dispatch',
      'sewing_sent'
    ]);
    const qcPostSewEvent = findTimelineEvent(model, ['qc_after_sewing']);

    const cutByPart = sumByPart(
      cutRecs
        .filter((r) => !(r.is_sub_cut ?? r.isSubCut ?? false))
        .map((r) => ({
          part: partOf(r),
          qty: Number(r.pieces_count ?? r.piecesCount ?? r.cut_pieces ?? 0)
        }))
    );
    const goodByPart = (recs: QCRecord[]) =>
      sumByPart(
        recs.map((q) => ({ part: partOf(q), qty: Number(q.good_qty ?? q.counted_pieces ?? 0) }))
      );
    const defectByPart = (recs: QCRecord[]) =>
      sumByPart(
        recs.map((q) => ({ part: partOf(q), qty: Number(q.defect_qty ?? q.defect_pieces ?? 0) }))
      );

    const printByPart = sumByPart(
      prints.map((p) => ({
        part: (p.piece_type || 'shirt') as string,
        qty: Number(p.pieces_count || 0)
      }))
    );
    const sewByPart = sumByPart(
      sews.map((s) => ({
        part: (s.piece_type || 'shirt') as string,
        qty: Number(s.pieces_count || 0)
      }))
    );
    const sewingWorkshops = sews
      .map((s) => `${getPartLabel(s.piece_type)} ← ${s.workshop_name}`)
      .filter((v, i, arr) => arr.indexOf(v) === i);

    // --- Assembly & Packaging (الأسمبلي والأمبالاج) ---
    const packReq = packagingRequirements.find((r) => r.model_id === model.id);
    const finishRecs = finishingRecords.filter((r) => r.model_id === model.id);
    const assemblyRec = (stage: 'ironing' | 'packaging' | 'dest') =>
      assemblyStageRecords.find((r) => r.model_id === model.id && r.stage === stage);
    const packReqEvent = findTimelineEvent(model, ['packaging_requirement_step']);
    const finishEvent = findTimelineEvent(model, ['finishing_start', 'finishing_receive']);
    const assemblyEvent = findTimelineEvent(model, [
      'assembly_stage_start',
      'assembly_stage_receive'
    ]);
    // لحظة الاستلام النهائي في مخزن الإنتاج التام (إما عبر اعتماد الجودة أو استلام الدَست).
    const prodWhEvent = (model.timeline || []).find((e) => {
      const d = (e.details as any) || {};
      return d.phase_type === 'production_warehouse' || d.next_status === 'مخزن الإنتاج التام';
    });
    const assemblySummary = (rec?: ReturnType<typeof assemblyRec>) =>
      rec
        ? `دخول: ${rec.entry_date || '—'} • متوقع: ${rec.expected_exit_date || '—'} • فعلي: ${
            rec.actual_exit_date || 'لم يُسجل'
          }`
        : 'لم تبدأ بعد';

    const currentKey = resolveCurrentStageKey(model);

    return [
      {
        key: 'design',
        ...STAGE_META.design,
        done: true,
        isCurrent: currentKey === 'design',
        timestamp: designEvent?.timestamp || model.created_at,
        user: designEvent?.user || designEvent?.user_name || 'قسم التصميم',
        summary: `${compositionLabel(model)} • المقاسات: ${
          sizes.length ? sizes.join(' / ') : 'غير محددة'
        } • ${reqs.length} خامة • ${accs.length} إكسسوار`
      },
      {
        key: 'cutting',
        ...STAGE_META.cutting,
        done: cutRecs.length > 0,
        isCurrent: currentKey === 'cutting',
        timestamp: cutFinishEvent?.timestamp,
        user: cutFinishEvent?.user || cutFinishEvent?.user_name || cutRecs[0]?.cutter_name,
        summary: cutRecs.length
          ? `${cutRecs.length} فرشة • المقصوص: ${formatPartsQty(cutByPart)}`
          : `لم يبدأ القص • المستهدف: ${(model.target_cut_quantity || 0).toLocaleString('en-US')} قطعة`
      },
      {
        key: 'qc_pre_print',
        ...STAGE_META.qc_pre_print,
        done: qcPre.length > 0,
        isCurrent: currentKey === 'qc_pre_print',
        timestamp: qcPreEvent?.timestamp,
        user: qcPreEvent?.user || qcPreEvent?.user_name,
        summary: qcPre.length
          ? `سليم: ${formatPartsQty(goodByPart(qcPre))} • هالك: ${formatPartsQty(defectByPart(qcPre))}`
          : 'لم يُسجل عد قبل الطباعة بعد'
      },
      {
        key: 'printing',
        ...STAGE_META.printing,
        done: prints.length > 0,
        isCurrent: currentKey === 'printing',
        timestamp: printEvent?.timestamp,
        user: printEvent?.user || printEvent?.user_name,
        summary: prints.length
          ? `${prints.length} إرسالية • ${formatPartsQty(printByPart)}`
          : 'لم يُرسل للمطبعة بعد'
      },
      {
        key: 'qc_post_print',
        ...STAGE_META.qc_post_print,
        done: qcPostPrint.length > 0,
        isCurrent: currentKey === 'qc_post_print',
        timestamp: qcPostPrintEvent?.timestamp,
        user: qcPostPrintEvent?.user || qcPostPrintEvent?.user_name,
        summary: qcPostPrint.length
          ? `سليم: ${formatPartsQty(goodByPart(qcPostPrint))} • هالك: ${formatPartsQty(defectByPart(qcPostPrint))}`
          : 'لم يُسجل عد بعد الطباعة بعد'
      },
      {
        key: 'sewing',
        ...STAGE_META.sewing,
        done: sews.length > 0,
        isCurrent: currentKey === 'sewing',
        timestamp: sewEvent?.timestamp,
        user: sewEvent?.user || sewEvent?.user_name,
        summary: sews.length
          ? `${sewingWorkshops.join(' • ')} • ${formatPartsQty(sewByPart)}`
          : 'لم تُرسل للورش بعد'
      },
      {
        key: 'qc_post_sewing',
        ...STAGE_META.qc_post_sewing,
        done: qcPostSew.length > 0,
        isCurrent: currentKey === 'qc_post_sewing',
        timestamp: qcPostSewEvent?.timestamp,
        user: qcPostSewEvent?.user || qcPostSewEvent?.user_name,
        summary: qcPostSew.length
          ? `سليم: ${formatPartsQty(goodByPart(qcPostSew))} • هالك: ${formatPartsQty(defectByPart(qcPostSew))}`
          : 'لم يُسجل العد النهائي بعد'
      },
      {
        key: 'finishing',
        ...STAGE_META.finishing,
        done: finishRecs.length > 0 && finishRecs.every((r) => r.is_received),
        isCurrent: currentKey === 'finishing',
        timestamp: finishEvent?.timestamp,
        user: finishEvent?.user || finishEvent?.user_name,
        summary: finishRecs.length
          ? finishRecs
              .map(
                (r) => `${r.piece_label || getPartLabel(r.part_type)} ${r.is_received ? '✔' : '⏳'}`
              )
              .join(' • ')
          : 'لم تُسجل قطع التشطيب بعد'
      },
      {
        key: 'ironing',
        ...STAGE_META.ironing,
        done: Boolean(assemblyRec('ironing')?.is_completed),
        isCurrent: currentKey === 'ironing',
        timestamp: assemblyRec('ironing')?.entry_date || assemblyEvent?.timestamp,
        user: assemblyEvent?.user || assemblyEvent?.user_name,
        summary: assemblySummary(assemblyRec('ironing'))
      },
      {
        key: 'packaging',
        ...STAGE_META.packaging,
        done: Boolean(assemblyRec('packaging')?.is_completed),
        isCurrent: currentKey === 'packaging',
        timestamp: assemblyRec('packaging')?.entry_date || assemblyEvent?.timestamp,
        user: assemblyEvent?.user || assemblyEvent?.user_name,
        summary: assemblySummary(assemblyRec('packaging'))
      },
      {
        key: 'dest',
        ...STAGE_META.dest,
        done: Boolean(assemblyRec('dest')?.is_completed),
        isCurrent: currentKey === 'dest',
        timestamp: assemblyRec('dest')?.entry_date || assemblyEvent?.timestamp,
        user: assemblyEvent?.user || assemblyEvent?.user_name,
        summary: `${assemblySummary(assemblyRec('dest'))}${
          packReq
            ? packReq.is_complete
              ? ' • متطلبات الأمبالاج مكتملة'
              : ` • متطلبات الأمبالاج ناقصة: ${(packReq.missing_steps || []).join(' / ')}`
            : ' • متطلبات الأمبالاج غير مسجلة'
        }`
      },
      {
        key: 'production_warehouse',
        ...STAGE_META.production_warehouse,
        done: model.status === 'مخزن الإنتاج التام' || model.status === 'مكتمل الإنتاج',
        isCurrent: currentKey === 'production_warehouse',
        timestamp: prodWhEvent?.timestamp || assemblyRec('dest')?.actual_exit_date || undefined,
        user: prodWhEvent?.user || prodWhEvent?.user_name || 'أمين مخزن الإنتاج التام',
        summary:
          model.status === 'مخزن الإنتاج التام' || model.status === 'مكتمل الإنتاج'
            ? 'البضاعة الجاهزة مُودَعة في مخزن الإنتاج التام'
            : 'لم يُستلم الموديل في مخزن الإنتاج التام بعد (بانتظار اكتمال الدَست)'
      }
    ];
  };


  /* ----------------------------- filtering ---------------------------- */

  const filteredModels = activeModels.filter((model) => {
    const printHouse = model.print_house || model.print_house_name || '';
    const workshops = sewingDispatches
      .filter((s) => s.model_id === model.id)
      .map((s) => s.workshop_name)
      .join(' ');
    const q = toLatinDigits(searchTerm).trim().toLowerCase();
    const matchesSearch =
      !q ||
      toLatinDigits(model.model_code).toLowerCase().includes(q) ||
      toLatinDigits(model.model_type || '').toLowerCase().includes(q) ||
      (model.cutter_name || '').toLowerCase().includes(q) ||
      printHouse.toLowerCase().includes(q) ||
      workshops.toLowerCase().includes(q);

    if (!matchesSearch) return false;

    if (selectedStatusFilter === 'all') return true;

    const currentKey = resolveCurrentStageKey(model);
    if (selectedStatusFilter === 'design') return currentKey === 'design';
    if (selectedStatusFilter === 'cutting') return currentKey === 'cutting';
    if (selectedStatusFilter === 'printing') return currentKey === 'printing';
    if (selectedStatusFilter === 'qc')
      return ['qc_pre_print', 'qc_post_print', 'qc_post_sewing'].includes(currentKey);
    if (selectedStatusFilter === 'sewing') return currentKey === 'sewing';
    if (selectedStatusFilter === 'assembly')
      return ['finishing', 'ironing', 'packaging', 'dest'].includes(currentKey);
    if (selectedStatusFilter === 'completed') return model.status.includes('مكتمل') || model.status.includes('الإنتاج التام');
    return true;
  }).sort((a, b) => {
    const qtyA = Number(a.total_cut_pieces || a.actual_cut_count || a.target_cut_quantity || 0);
    const qtyB = Number(b.total_cut_pieces || b.actual_cut_count || b.target_cut_quantity || 0);
    if (sortBy === 'code_asc') return compareNatural(a.model_code, b.model_code);
    if (sortBy === 'code_desc') return compareNatural(b.model_code, a.model_code);
    if (sortBy === 'qty_desc') return qtyB - qtyA;
    if (sortBy === 'qty_asc') return qtyA - qtyB;
    if (sortBy === 'oldest') return toTimestamp(a.created_at) - toTimestamp(b.created_at);
    return toTimestamp(b.created_at) - toTimestamp(a.created_at);
  });

  const countByStage = (key: StageKey) => activeModels.filter((m) => resolveCurrentStageKey(m) === key).length;
  const countDesign = countByStage('design');
  const countCutting = countByStage('cutting');
  const countPrinting = countByStage('printing');
  const countSewing = countByStage('sewing');
  const countAssembly = activeModels.filter((m) =>
    ['finishing', 'ironing', 'packaging', 'dest'].includes(resolveCurrentStageKey(m))
  ).length;
  const countCompleted = activeModels.filter(
    (m) => m.status.includes('مكتمل') || m.status.includes('الإنتاج التام')
  ).length;

  // تحميل أرشيف الموديلات الأقدم تلقائياً عند فتح تبويب المكتمل أو عند البحث بدون نتائج في النافذة النشطة
  useEffect(() => {
    if (archivedModelsCount <= 0 || isArchivedLoaded) return;
    if (
      selectedStatusFilter === 'completed' ||
      (searchTerm.trim().length > 0 && filteredModels.length === 0)
    ) {
      void ensureArchivedModelsLoaded();
    }
  }, [
    archivedModelsCount,
    isArchivedLoaded,
    selectedStatusFilter,
    searchTerm,
    filteredModels.length,
    ensureArchivedModelsLoaded
  ]);

  const getStatusBadgeColor = (status: string) => {
    const s = status || '';
    if (s.includes('دست') || s.includes('الدَست')) return 'bg-indigo-100 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200 border-indigo-300 dark:border-indigo-800/60';
    if (s.includes('التشطيب') || s.includes('تشطيب')) return 'bg-purple-100 dark:bg-purple-950/50 text-purple-800 dark:text-purple-300 border-purple-300 dark:border-purple-800/60';
    if (s.includes('المكواة') || s.includes('مكواة')) return 'bg-rose-100 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300 border-rose-300 dark:border-rose-800/60';
    if (s.includes('التعبئة') || s.includes('تغليف')) return 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800/60';
    if (s.includes('تصميم')) return 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800/60';
    if (s.includes('قص')) return 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800/60';
    if (s.includes('قبل الطباعة')) return 'bg-purple-100 dark:bg-purple-950/50 text-purple-800 dark:text-purple-300 border-purple-300 dark:border-purple-800/60';
    if (s.includes('بعد الطباعة')) return 'bg-fuchsia-100 dark:bg-fuchsia-950/50 text-fuchsia-800 dark:text-fuchsia-300 border-fuchsia-300 dark:border-fuchsia-800/60';
    if (s.includes('المطبعة') || s.includes('طباعة') || s.includes('تجميع'))
      return 'bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800/60';
    if (s.includes('بعد المكن')) return 'bg-teal-100 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 border-teal-300 dark:border-teal-800/60';
    if (s.includes('المكن') || s.includes('خياطة')) return 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800/60';
    if (s.includes('مكتمل') || s.includes('الإنتاج التام')) return 'bg-teal-100 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300 border-teal-300 dark:border-teal-800/60';
    return 'bg-slate-100 dark:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043]';
  };

  /** ورش الخياطة مقسمة لكل قطعة (تيشرت / بنطلون / جاكيت) */
  const getSewingWorkshopsByPart = (model: Model) => {
    const parts = modelParts(model);
    return parts.map((part) => {
      const recs = sewingDispatches.filter(
        (s) => s.model_id === model.id && (s.piece_type || 'shirt') === part
      );
      const names = recs.map((s) => s.workshop_name).filter((v, i, arr) => arr.indexOf(v) === i);
      return { part, names, count: recs.length };
    });
  };


  const handlePrintMasterTracking = () => {
    logClientPrintAction('حركة الموديلات', 'طباعة كشف جرد الموديلات الشامل', 'كشف جرد الموديلات');
    const rowsHtml = filteredModels
      .map((m, idx) => {
        const cutCount = m.total_cut_pieces || m.actual_cut_count || 0;
        const printHouse = m.print_house || m.print_house_name || '';
        const ownerParts = [
          m.cutter_name ? `مقصدار: ${m.cutter_name}` : '',
          printHouse ? `مطبعة: ${printHouse}` : ''
        ]
          .filter(Boolean)
          .join(' • ');
        return `<tr>
          <td class="num muted">${idx + 1}</td>
          <td class="text-right"><strong>${escapeHtml(m.model_code)}</strong></td>
          <td>${escapeHtml(GARMENT_COMPOSITION_LABELS[m.garment_composition || 'two_pieces'] || 'غير محدد')}</td>
          <td><strong>${escapeHtml(STAGE_META[resolveCurrentStageKey(m)].title)}</strong></td>
          <td class="num">${(m.target_cut_quantity || 0).toLocaleString('en-US')}</td>
          <td class="num"><strong>${cutCount.toLocaleString('en-US')}</strong></td>
          <td class="num">${m.count_after_print ? m.count_after_print.toLocaleString('en-US') : '—'}</td>
          <td class="num">${m.count_after_sewing ? m.count_after_sewing.toLocaleString('en-US') : '—'}</td>
          <td class="text-right">${escapeHtml(ownerParts || '—')}</td>
        </tr>`;
      })
      .join('');

    const bodyHtml = `
      <table>
        <thead>
          <tr>
            <th style="width:4%">#</th>
            <th class="text-right" style="width:12%">كود الموديل</th>
            <th style="width:12%">التكوين / القطع</th>
            <th style="width:18%">المرحلة والموقع الحالي</th>
            <th style="width:9%">المستهدف للقص</th>
            <th style="width:9%">المقصوص فعلياً</th>
            <th style="width:9%">بعد الطباعة</th>
            <th style="width:9%">بعد المكن</th>
            <th class="text-right" style="width:18%">المسؤول / الجهة</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="9" class="muted">لا توجد موديلات مطابقة للبحث.</td></tr>'}</tbody>
      </table>
      ${renderSignatureBar(['مسؤول المتابعة والمراقبة', 'مدير العمليات والتشغيل', 'اعتماد المدير العام'], true)}
    `;

    openUnifiedPrintWindow({
      documentTitle: 'كشف جرد وتتبع حركة الموديلات الشامل',
      mode: 'multi-page-table',
      orientation: 'landscape',
      header: {
        siteName: globalSettings.site_name,
        logo: globalSettings.logo,
        title: 'كشف جرد وتتبع حركة الموديلات الشامل',
        subtitle: 'متابعة جميع الموديلات عبر 12 مرحلة إنتاج',
        metaItems: [`إجمالي الموديلات: ${filteredModels.length.toLocaleString('en-US')}`]
      },
      bodyHtml,
      popupBlockedMessage: 'يرجى السماح بالنوافذ المنبثقة (Pop-ups) لطباعة كشف جرد الموديلات.'
    });
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight flex items-center gap-2">
            <GitCommit className="w-8 h-8 text-blue-600 dark:text-blue-400" />
            <span>حركة وتفاصيل الموديلات (سجل التتبع الشامل)</span>
          </h2>
          <p className="text-slate-500 dark:text-[#9aa0a6] text-sm mt-0.5">
            تتبع الموديل عبر 12 مرحلة إنتاج حقيقية: التصميم ← القص ← العد قبل الطباعة ← المطابع ← العد
            بعد الطباعة ← المكن ← العد بعد المكن ← التشطيب ← المكواة ← التعبئة والتغليف ← الدَست ←
            مخزن الإنتاج التام. كل مرحلة تعرض بياناتها الخاصة فقط.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {archivedModelsCount > 0 && !isArchivedLoaded && (
            <button
              type="button"
              onClick={() => void ensureArchivedModelsLoaded()}
              disabled={isLoadingArchived}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-[#28292c] border border-amber-300 dark:border-[#3c4043] text-amber-900 dark:text-[#8ab4f8] hover:bg-amber-100 dark:hover:bg-[#323438] font-black text-xs shadow-sm transition cursor-pointer disabled:opacity-60"
            >
              {isLoadingArchived ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <History className="w-4 h-4" />
              )}
              <span>
                {isLoadingArchived
                  ? 'جارٍ تحميل الأرشيف الأقدم...'
                  : `تحميل الأرشيف الأقدم (+${toLatinDigits(archivedModelsCount)} موديل)`}
              </span>
            </button>
          )}
          <button
            onClick={() => setShowMasterPrintModal(true)}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-sm shadow-sm transition cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>طباعة كشف جرد الموديلات الشامل</span>
          </button>
        </div>
      </div>

      {/* Top Stat Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">إجمالي الموديلات</p>
          <h4 className="text-2xl font-black text-slate-900 dark:text-[#e3e3e3] mt-0.5">{activeModels.length}</h4>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300">مرحلة التصميم</p>
          <h4 className="text-2xl font-black text-amber-800 dark:text-amber-300 mt-0.5">{countDesign}</h4>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-blue-700 dark:text-blue-300">جاري القص</p>
          <h4 className="text-2xl font-black text-blue-800 dark:text-blue-300 mt-0.5">{countCutting}</h4>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">المطابع والتطريز</p>
          <h4 className="text-2xl font-black text-indigo-800 dark:text-indigo-300 mt-0.5">{countPrinting}</h4>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">قسم المكن</p>
          <h4 className="text-2xl font-black text-emerald-800 dark:text-emerald-300 mt-0.5">{countSewing}</h4>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-orange-700 dark:text-orange-300">الأسمبلي والأمبالاج</p>
          <h4 className="text-2xl font-black text-orange-800 dark:text-orange-300 mt-0.5">{countAssembly}</h4>
        </div>
        <div className="bg-white dark:bg-[#1e1f20] p-4 rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs">
          <p className="text-[11px] font-bold text-teal-700 dark:text-teal-300">مكتمل الإنتاج</p>
          <h4 className="text-2xl font-black text-teal-800 dark:text-teal-300 mt-0.5">{countCompleted}</h4>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl p-4 border border-slate-200/80 dark:border-[#3c4043] shadow-xs flex flex-col md:flex-row items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5 w-full md:w-auto">
          {[
            { id: 'all', label: 'الكل' },
            { id: 'design', label: 'التصميم' },
            { id: 'cutting', label: 'القص' },
            { id: 'printing', label: 'المطابع' },
            { id: 'qc', label: 'الفرز' },
            { id: 'sewing', label: 'المكن' },
            { id: 'assembly', label: 'الأسمبلي والأمبالاج' },
            { id: 'completed', label: 'المكتمل' }
          ].map((pill) => (
            <button
              key={pill.id}
              onClick={() => setSelectedStatusFilter(pill.id)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                selectedStatusFilter === pill.id
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-200 dark:hover:bg-[#323438]'
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full md:w-auto min-w-0">
          <div className="relative flex-1 min-w-0 sm:min-w-[180px] md:max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="بحث برقم الموديل، المقصدار، المطبعة، ورشة الخياطة..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full ps-9 pe-4 py-2 bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition text-slate-900 dark:text-[#e3e3e3] dark:placeholder-[#8e918f]"
            />
          </div>
          <SortBySelect
            value={sortBy}
            onChange={(v) => setSortBy(v as MasterSortKey)}
            options={MASTER_SORT_OPTIONS}
          />
        </div>
      </div>


      {/* Models Table View */}
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl border border-slate-200/80 dark:border-[#3c4043] shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right text-xs">
            <thead className="bg-slate-50/80 dark:bg-[#28292c] border-b border-slate-200 dark:border-[#3c4043] text-slate-600 dark:text-[#c4c7c5] font-bold">
              <tr>
                <th className="py-3.5 px-4">الموديل والصورة</th>
                <th className="py-3.5 px-3">القطع والمقاسات المعتمدة</th>
                <th className="py-3.5 px-3">المرحلة الحالية</th>
                <th className="py-3.5 px-3 text-center">المستهدف للقص</th>
                <th className="py-3.5 px-3 text-center">المقصوص فعلياً</th>
                <th className="py-3.5 px-3 text-center">بعد الطباعة</th>
                <th className="py-3.5 px-3 text-center">بعد المكن</th>
                <th className="py-3.5 px-3">ورش الخياطة / المطبعة</th>
                <th className="py-3.5 px-4 text-center">سجل المراحل</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
              {filteredModels.length > 0 ? (
                filteredModels.map((model) => {
                  const cutPieces = model.total_cut_pieces || model.actual_cut_count || 0;
                  const printHouse = model.print_house || model.print_house_name || '';
                  const sizes = getModelSizes(model);
                  const modelCutRecs = cuttingRecords.filter((r) => r.model_id === model.id);
                  const cutByPart = sumByPart(
                    modelCutRecs
                      .filter((r) => !(r.is_sub_cut ?? r.isSubCut ?? false))
                      .map((r) => ({
                        part: partOf(r),
                        qty: Number(r.pieces_count ?? r.piecesCount ?? r.cut_pieces ?? 0)
                      }))
                  );
                  const workshopsByPart = getSewingWorkshopsByPart(model).filter((w) => w.count > 0);
                  const qcPostPrintRecs = qcRecords.filter(
                    (q) => q.model_id === model.id && q.stage === 'after_print'
                  );
                  const qcPostSewRecs = qcRecords.filter(
                    (q) => q.model_id === model.id && q.stage === 'after_sewing'
                  );
                  const postPrintByPart = sumByPart(
                    qcPostPrintRecs.map((q) => ({
                      part: partOf(q),
                      qty: Number(q.good_qty ?? q.counted_pieces ?? 0)
                    }))
                  );
                  const postSewByPart = sumByPart(
                    qcPostSewRecs.map((q) => ({
                      part: partOf(q),
                      qty: Number(q.good_qty ?? q.counted_pieces ?? 0)
                    }))
                  );
                  const postPrintTotal = Object.values(postPrintByPart).reduce(
                    (acc, v) => acc + Number(v || 0),
                    0
                  );
                  const postSewTotal = Object.values(postSewByPart).reduce(
                    (acc, v) => acc + Number(v || 0),
                    0
                  );
                  const postPrintShown = postPrintTotal || model.count_after_print || 0;
                  const postSewShown = postSewTotal || model.count_after_sewing || 0;

                  return (
                    <tr key={model.id} className="hover:bg-slate-50/80 dark:hover:bg-[#28292c]/80 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-[#28292c] overflow-hidden shrink-0 border border-slate-200/80 dark:border-[#3c4043]">
                            {model.image ? (
                              <ZoomableImage
                                src={model.image}
                                alt={model.model_code}
                                downloadName={`${model.model_code}.jpg`}
                                className="w-full h-full object-contain bg-white dark:bg-[#1e1f20]"
                              />
                            ) : (
                              <div className="w-full h-full flex items-center justify-center text-slate-400">
                                <Shirt className="w-5 h-5 opacity-40" />
                              </div>
                            )}
                          </div>
                          <div>
                            <span className="font-black text-slate-900 dark:text-[#e3e3e3] block text-sm">
                              {model.model_code}
                            </span>
                            <span className="text-[10px] text-slate-400 font-medium">
                              {model.created_at
                                ? new Date(model.created_at).toLocaleDateString('ar-EG-u-nu-latn')
                                : '-'}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <div className="font-bold text-slate-800 dark:text-[#e3e3e3]">{compositionLabel(model)}</div>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {sizes.length ? (
                            sizes.map((sz) => (
                              <span
                                key={sz}
                                className="px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-bold"
                              >
                                {sz}
                              </span>
                            ))
                          ) : (
                            <span className="text-[10px] text-slate-400">بدون مقاسات معتمدة</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <span
                          className={`px-2.5 py-1 rounded-full text-[11px] font-bold border inline-block ${getStatusBadgeColor(
                            model.status
                          )}`}
                        >
                          {model.status}
                        </span>
                      </td>


                      <td className="py-3 px-3 text-center font-bold text-slate-700 dark:text-[#e3e3e3]">
                        {(model.target_cut_quantity || 0).toLocaleString('en-US')}
                      </td>

                      <td className="py-3 px-3 text-center">
                        <div className="font-extrabold text-blue-700 dark:text-blue-300">
                          {cutPieces > 0 ? cutPieces.toLocaleString('en-US') : '-'}
                        </div>
                        {cutPieces > 0 && (
                          <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-0.5">
                            {formatPartsQty(cutByPart)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-center">
                        <div className="font-extrabold text-fuchsia-700 dark:text-fuchsia-300">
                          {postPrintShown ? postPrintShown.toLocaleString('en-US') : '-'}
                        </div>
                        {postPrintTotal > 0 && (
                          <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-0.5">
                            {formatPartsQty(postPrintByPart)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-center">
                        <div className="font-extrabold text-teal-700 dark:text-teal-300">
                          {postSewShown ? postSewShown.toLocaleString('en-US') : '-'}
                        </div>
                        {postSewTotal > 0 && (
                          <div className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-0.5">
                            {formatPartsQty(postSewByPart)}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 text-slate-600 dark:text-[#c4c7c5] font-medium space-y-0.5">
                        {workshopsByPart.length ? (
                          workshopsByPart.map((w) => (
                            <div key={w.part} className="text-[11px]">
                              <span className="font-bold text-emerald-800 dark:text-emerald-300">
                                🧵 {getPartLabel(w.part)}:
                              </span>{' '}
                              {w.names.join(' / ')}
                            </div>
                          ))
                        ) : (
                          <div className="text-[11px] text-slate-400">ورش الخياطة: لم تُحدد بعد</div>
                        )}
                        <div className="text-[11px]">
                          {printHouse ? (
                            <span className="text-indigo-700 dark:text-indigo-300 font-bold">🎨 {printHouse}</span>
                          ) : (
                            <span className="text-slate-400">المطبعة: لم تُحدد بعد</span>
                          )}
                        </div>
                        {(() => {
                          const prints = printDispatches.filter((d) => d.model_id === model.id);
                          if (!prints.length) return null;
                          const byPart = sumByPart(
                            prints.map((d) => ({
                              part: (d.piece_type || 'shirt') as string,
                              qty: Number(d.pieces_count || 0)
                            }))
                          );
                          return (
                            <div className="text-[10px] text-indigo-600 dark:text-indigo-400 font-bold">
                              📦 {formatPartsQty(byPart)}
                            </div>
                          );
                        })()}
                      </td>

                      <td className="py-3 px-4 text-center">
                        <div className="flex flex-col items-stretch gap-1.5 max-w-[190px] mx-auto">
                          <button
                            onClick={() => setActiveModelForTimeline(model)}
                            className="px-3.5 py-1.5 rounded-full bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-950/70 text-blue-700 dark:text-blue-300 font-bold text-xs border border-blue-200/80 dark:border-blue-800/60 transition flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <Clock className="w-3.5 h-3.5" />
                            <span>عرض المراحل (7)</span>
                          </button>
                          {onNavigateToStage && (
                            <button
                              onClick={() => navigateToCurrentStage(model)}
                              className="px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 font-bold text-[10px] border border-emerald-200/80 dark:border-emerald-800/60 transition flex items-center justify-center gap-1 cursor-pointer"
                              title={`الانتقال إلى قسم ${STAGE_META[resolveCurrentStageKey(model)].title}`}
                            >
                              <Rocket className="w-3 h-3 shrink-0" />
                              <span className="truncate">
                                🚀 الذهاب للقسم الحالي ({STAGE_META[resolveCurrentStageKey(model)].title})
                              </span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    <Search className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p className="font-bold text-slate-600 dark:text-[#c4c7c5] text-sm">
                      لا توجد موديلات مطابقة للبحث أو التصفية
                    </p>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>


      {/* TIMELINE DRAWER / MODAL */}
      {activeModelForTimeline && (() => {
        const model = activeModelForTimeline;
        const stages = buildStages(model);
        const sizes = getModelSizes(model);
        const currentKey = resolveCurrentStageKey(model);

        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
            <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-2xl p-4 sm:p-6 shadow-2xl border border-slate-100 dark:border-[#3c4043] flex flex-col max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-150">
              {/* Drawer Header */}
              <div className="flex items-start justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
                <div className="flex items-start gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-blue-100 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0">
                    <GitCommit className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-slate-900 dark:text-[#e3e3e3] text-lg">
                      مراحل تشغيل موديل: {model.model_code}
                    </h3>
                    <div className="flex flex-wrap items-center gap-2 mt-1">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${getStatusBadgeColor(
                          model.status
                        )}`}
                      >
                        {model.status}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">
                        النوع: {model.model_type || '-'}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-[#9aa0a6] font-semibold">
                        التكوين: {compositionLabel(model)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 mt-1.5">
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">المقاسات المعتمدة:</span>
                      {sizes.length ? (
                        sizes.map((sz) => (
                          <span
                            key={sz}
                            className="px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 text-[10px] font-bold"
                          >
                            {sz}
                          </span>
                        ))
                      ) : (
                        <span className="text-[10px] text-slate-400">غير محددة</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 mt-1">
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">القطع:</span>
                      {modelParts(model).map((p) => (
                        <span
                          key={p}
                          className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-[10px] font-bold"
                        >
                          {getPartLabel(p)}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <button
                  onClick={() => setActiveModelForTimeline(null)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] hover:text-slate-700 dark:hover:text-[#e3e3e3] transition flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>


              {/* Quick Stats Grid — بيانات حقيقية مقسمة لكل قطعة */}
              <div className="grid grid-cols-2 gap-2.5 p-3.5 bg-slate-50 dark:bg-[#28292c]/80 rounded-2xl border border-slate-100 dark:border-[#3c4043] mt-4 text-xs">
                <div>
                  <span className="text-slate-500 dark:text-[#9aa0a6] block">المستهدف للقص:</span>
                  <strong className="text-slate-900 dark:text-[#e3e3e3] text-sm font-black">
                    {(model.target_cut_quantity || 0).toLocaleString('en-US')} ق
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-[#9aa0a6] block">المقصوص فعلياً (لكل قطعة):</span>
                  <strong className="text-blue-700 dark:text-blue-300 text-xs font-black">
                    {formatPartsQty(
                      sumByPart(
                        cuttingRecords
                          .filter(
                            (r) =>
                              r.model_id === model.id &&
                              !(r.is_sub_cut ?? r.isSubCut ?? false)
                          )
                          .map((r) => ({
                            part: partOf(r),
                            qty: Number(r.pieces_count ?? r.piecesCount ?? r.cut_pieces ?? 0)
                          }))
                      )
                    )}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-[#9aa0a6] block">المطبعة / التطريز:</span>
                  <strong className="text-indigo-800 dark:text-indigo-300 text-xs font-black">
                    {model.print_house || model.print_house_name || 'غير محدد'}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-[#9aa0a6] block">ورش الخياطة (لكل قطعة):</span>
                  <div className="space-y-0.5 mt-0.5">
                    {(() => {
                      const rows = getSewingWorkshopsByPart(model).filter((w) => w.count > 0);
                      if (!rows.length) {
                        return (
                          <strong className="text-slate-500 dark:text-[#9aa0a6] text-xs font-bold">لم تُحدد بعد</strong>
                        );
                      }
                      return rows.map((w) => (
                        <strong
                          key={w.part}
                          className="text-emerald-800 dark:text-emerald-300 text-[11px] font-black block"
                        >
                          {getPartLabel(w.part)}: {w.names.join(' / ')}
                        </strong>
                      ));
                    })()}
                  </div>
                </div>
              </div>


              {/* السلسلة الزمنية للمراحل — كل مرحلة ببياناتها فقط */}
              <div className="flex-grow overflow-y-auto mt-4 pe-1">
                <div className="relative ps-11">
                  <div className="absolute top-4 bottom-4 start-[18px] w-0.5 bg-slate-200 dark:bg-[#323438] rounded-full" />
                  {stages.map((stage) => {
                    const meta = STAGE_META[stage.key];
                    const stateLabel = stage.done ? 'مكتملة' : stage.isCurrent ? 'جارية الآن' : 'لم تبدأ';
                    return (
                      <button
                        key={stage.key}
                        onClick={() => setSelectedStage({ model, key: stage.key })}
                        className={`w-full text-right relative mb-2 last:mb-0 p-3 rounded-2xl border transition cursor-pointer ${
                          stage.isCurrent
                            ? 'bg-blue-50/80 dark:bg-blue-950/40 border-blue-300 dark:border-blue-800/60 shadow-xs'
                            : stage.done
                            ? 'bg-white dark:bg-[#1e1f20] border-slate-200 dark:border-[#3c4043] hover:bg-slate-50 dark:hover:bg-[#28292c]/80'
                            : 'bg-slate-50/70 dark:bg-[#28292c] border-dashed border-slate-200 dark:border-[#3c4043] hover:bg-slate-100/70 dark:hover:bg-[#28292c]'
                        }`}
                      >
                        <span
                          className={`absolute -start-[38px] top-3 w-7 h-7 rounded-full flex items-center justify-center text-white ring-4 ring-white dark:ring-[#1e1f20] ${
                            stage.done ? meta.node : 'bg-slate-300 dark:bg-[#323438]'
                          }`}
                        >
                          {stage.done ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : (
                            <Circle className="w-4 h-4" />
                          )}
                        </span>

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className={meta.accent}>{STAGE_ICONS[stage.key]}</span>
                            <span className="font-black text-slate-900 dark:text-[#e3e3e3] text-xs">{stage.title}</span>
                          </div>
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${meta.badge}`}>
                            {stateLabel}
                          </span>
                        </div>

                        <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] font-semibold mt-0.5">{stage.subtitle}</p>

                        <p
                          className={`text-[11px] font-bold mt-1 ${
                            stage.done || stage.isCurrent ? 'text-slate-800 dark:text-[#e3e3e3]' : 'text-slate-400'
                          }`}
                        >
                          {stage.summary}
                        </p>

                        <div className="flex flex-wrap items-center gap-3 mt-1 text-[10px] text-slate-400 font-semibold">
                          <span className="flex items-center gap-1">
                            <Clock className="w-3 h-3" />
                            {stage.timestamp ? String(stage.timestamp).slice(0, 10) : 'بدون تاريخ مسجل'}
                          </span>
                          {stage.user ? (
                            <span className="flex items-center gap-1">
                              <User className="w-3 h-3" />
                              {stage.user}
                            </span>
                          ) : null}
                          <span className="flex items-center gap-1 text-blue-600 dark:text-blue-400 font-bold">
                            <Eye className="w-3 h-3" /> تفاصيل المرحلة
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-3 mt-2 border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                  المرحلة الحالية: {STAGE_META[currentKey].title}
                </span>
                <div className="flex items-center gap-2">
                  {onNavigateToStage && (
                    <button
                      onClick={() => navigateToCurrentStage(model)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs transition shadow-md shadow-emerald-600/20 cursor-pointer"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>🚀 الذهاب للقسم الحالي ({STAGE_META[currentKey].title})</span>
                    </button>
                  )}
                  <button
                    onClick={() => setActiveModelForTimeline(null)}
                    className="px-6 py-2 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition cursor-pointer"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}


      {/* STAGE DETAIL MODAL — كل مرحلة تعرض سجلاتها فقط */}
      {selectedStage &&
        (() => {
          const model = selectedStage.model;
          const key = selectedStage.key;
          const meta = STAGE_META[key];
          const sizes = getModelSizes(model);
          const parts = modelParts(model);
          const stage = buildStages(model).find((s) => s.key === key);
          const stageQc = (name: string) =>
            qcRecords.filter((q) => q.model_id === model.id && q.stage === name);
          const modelReqs = requirements.filter((r) => r.model_id === model.id);
          const modelAccs = modelAccessories.filter((a) => a.model_id === model.id);
          const modelCuts = cuttingRecords.filter((r) => r.model_id === model.id);
          const modelPrints = printDispatches.filter((d) => d.model_id === model.id);
          const modelSews = sewingDispatches.filter((d) => d.model_id === model.id);

          return (
            <div className="fixed inset-0 z-[60] bg-slate-900/70 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
              <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-5xl p-4 sm:p-6 shadow-2xl border border-slate-100 dark:border-[#3c4043] flex flex-col max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-150">
                <div className="flex items-start justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
                  <div className="flex items-start gap-3">
                    <div
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center text-white ${meta.node}`}
                    >
                      {STAGE_ICONS[key]}
                    </div>
                    <div>
                      <h3 className="font-extrabold text-slate-900 dark:text-[#e3e3e3] text-lg">
                        {meta.title} — موديل {model.model_code}
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold">{meta.subtitle}</p>
                      <div className="flex flex-wrap items-center gap-2 mt-1.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            stage?.done ? meta.badge : 'bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                          }`}
                        >
                          {stage?.done ? 'مكتملة' : stage?.isCurrent ? 'جارية الآن' : 'لم تبدأ'}
                        </span>
                        {stage?.timestamp ? (
                          <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                            آخر تحديث: {String(stage.timestamp).slice(0, 10)}
                          </span>
                        ) : null}
                        {stage?.user ? (
                          <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">بواسطة: {stage.user}</span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <button
                    onClick={() => setSelectedStage(null)}
                    className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] hover:text-slate-700 dark:hover:text-[#e3e3e3] transition flex items-center justify-center cursor-pointer shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>


                <div className="flex-grow overflow-y-auto mt-4 pe-1 space-y-4">
                  {key === 'design' && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                        <div className="p-3 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60">
                          <span className="text-amber-700 dark:text-amber-300 font-bold block text-[10px]">تكوين الموديل</span>
                          <strong className="text-amber-900 dark:text-amber-200 font-black">{compositionLabel(model)}</strong>
                        </div>
                        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                          <span className="text-slate-500 dark:text-[#9aa0a6] font-bold block text-[10px]">القطع</span>
                          <strong className="text-slate-900 dark:text-[#e3e3e3] font-black">
                            {parts.map((p) => getPartLabel(p)).join(' / ') || 'غير محدد'}
                          </strong>
                        </div>
                        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                          <span className="text-slate-500 dark:text-[#9aa0a6] font-bold block text-[10px]">المقاسات المعتمدة</span>
                          <strong className="text-slate-900 dark:text-[#e3e3e3] font-black">
                            {sizes.length ? sizes.join(' / ') : 'غير محددة'}
                          </strong>
                        </div>
                        <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                          <span className="text-slate-500 dark:text-[#9aa0a6] font-bold block text-[10px]">المستهدف للقص</span>
                          <strong className="text-slate-900 dark:text-[#e3e3e3] font-black">
                            {(model.target_cut_quantity || 0).toLocaleString('en-US')} قطعة
                          </strong>
                        </div>
                      </div>

                      <RequirementsTable reqs={modelReqs} fabrics={fabrics} fabricColors={fabricColors} />
                      <AccessoriesTable accs={modelAccs} />
                    </>
                  )}

                  {key === 'cutting' && <CuttingSpreadsTable records={modelCuts} />}

                  {key === 'qc_pre_print' && (
                    <QcMatrixTable
                      records={stageQc('before_print')}
                      parts={parts}
                      sizes={sizes}
                      stageLabel="العد قبل الطباعة"
                    />
                  )}

                  {key === 'printing' && <PrintDispatchesTable records={modelPrints} />}

                  {key === 'qc_post_print' && (
                    <QcMatrixTable
                      records={stageQc('after_print')}
                      parts={parts}
                      sizes={sizes}
                      stageLabel="العد بعد الطباعة"
                    />
                  )}

                  {key === 'sewing' && <SewingDispatchesTable records={modelSews} />}

                  {key === 'qc_post_sewing' && (
                    <QcMatrixTable
                      records={stageQc('after_sewing')}
                      parts={parts}
                      sizes={sizes}
                      stageLabel="الفحص النهائي بعد المكن"
                    />
                  )}

                  {(key === 'packaging_requirements' || key === 'dest') && (
                    <div className="space-y-2">
                      {PACKAGING_STEP_ORDER.map((step) => {
                        const req = packagingRequirements.find((r) => r.model_id === model.id);
                        const value = req?.steps?.[step];
                        return (
                          <div
                            key={step}
                            className={`flex items-center justify-between gap-2 p-3 rounded-2xl border text-xs ${
                              value
                                ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
                                : 'bg-slate-50 dark:bg-[#28292c]/80 border-slate-200 dark:border-[#3c4043]'
                            }`}
                          >
                            <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">
                              {PACKAGING_STEP_LABELS[step]}
                            </span>
                            <span className="font-mono font-black text-slate-700 dark:text-[#e3e3e3]">
                              {value ? String(value).slice(0, 10) : 'لم تُسجل'}
                            </span>
                          </div>
                        );
                      })}
                      {(() => {
                        const req = packagingRequirements.find((r) => r.model_id === model.id);
                        if (!req) return null;
                        return req.is_complete ? (
                          <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl px-3 py-2">
                            ✅ متطلبات الأمبالاج مكتملة — الدَست متاح.
                          </p>
                        ) : (
                          <p className="text-[11px] font-bold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-2">
                            ⚠️ متبقٍ: {(req.missing_steps || []).join(' / ')}
                          </p>
                        );
                      })()}
                    </div>
                  )}

                  {key === 'finishing' && (
                    <div className="space-y-2">
                      {finishingRecords.filter((r) => r.model_id === model.id).length === 0 ? (
                        <p className="text-xs font-bold text-slate-500 dark:text-[#9aa0a6] bg-slate-50 dark:bg-[#28292c]/80 border border-dashed border-slate-200 dark:border-[#3c4043] rounded-2xl p-4 text-center">
                          لم تُسجل قطع التشطيب بعد.
                        </p>
                      ) : (
                        finishingRecords
                          .filter((r) => r.model_id === model.id)
                          .map((rec) => (
                            <div
                              key={rec.id}
                              className={`p-3 rounded-2xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                                rec.is_received
                                  ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
                                  : 'bg-purple-50/60 dark:bg-purple-950/40 border-purple-200 dark:border-purple-800/60'
                              }`}
                            >
                              <strong className="text-slate-800 dark:text-[#e3e3e3]">
                                {rec.piece_label || getPartLabel(rec.part_type)}
                              </strong>
                              <span className="font-mono text-[11px] text-slate-600 dark:text-[#c4c7c5]">
                                دخول: {rec.entry_date || '—'} • متوقع: {rec.expected_exit_date || '—'} •
                                فعلي: {rec.actual_exit_date || '—'}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                                  rec.is_received
                                    ? 'bg-emerald-600 text-white border-emerald-600'
                                    : 'bg-white dark:bg-[#1e1f20] text-purple-800 dark:text-purple-300 border-purple-300 dark:border-purple-800/60'
                                }`}
                              >
                                {rec.is_received ? 'تم الاستلام' : 'في التشطيب'}
                              </span>
                            </div>
                          ))
                      )}
                    </div>
                  )}

                  {(key === 'ironing' || key === 'packaging' || key === 'dest') &&
                    (() => {
                      const stageKey = key as 'ironing' | 'packaging' | 'dest';
                      const rec = assemblyStageRecords.find(
                        (r) => r.model_id === model.id && r.stage === stageKey
                      );
                      const req = packagingRequirements.find((r) => r.model_id === model.id);
                      return (
                        <div className="space-y-3">
                          {stageKey === 'dest' && (
                            <div
                              className={`text-[11px] font-bold rounded-xl px-3 py-2 border ${
                                req?.is_complete
                                  ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60'
                                  : 'text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/60'
                              }`}
                            >
                              {req?.is_complete
                                ? '✅ متطلبات الأمبالاج مكتملة — الدَست مسموح.'
                                : `⚠️ لا يمكن بدء الدَست قبل اكتمال متطلبات الأمبالاج. المتبقي: ${(
                                    req?.missing_steps || ['كل الخطوات']
                                  ).join(' / ')}`}
                            </div>
                          )}
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                              <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                تاريخ الدخول
                              </span>
                              <strong className="text-slate-800 dark:text-[#e3e3e3] font-mono">
                                {rec?.entry_date || '—'}
                              </strong>
                            </div>
                            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                              <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                الخروج المتوقع
                              </span>
                              <strong className="text-slate-800 dark:text-[#e3e3e3] font-mono">
                                {rec?.expected_exit_date || '—'}
                              </strong>
                            </div>
                            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                              <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                الخروج الفعلي
                              </span>
                              <strong className="text-slate-800 dark:text-[#e3e3e3] font-mono">
                                {rec?.actual_exit_date || '—'}
                              </strong>
                            </div>
                          </div>
                          <p className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5]">
                            الحالة:{' '}
                            {rec ? (rec.is_completed ? 'مكتملة' : 'جارية الآن') : 'لم تبدأ بعد'}
                            {rec?.notes ? ` • ملاحظات: ${rec.notes}` : ''}
                          </p>
                        </div>
                      );
                    })()}

                  {key === 'production_warehouse' &&
                    (() => {
                      const isInWarehouse =
                        model.status === 'مخزن الإنتاج التام' || model.status === 'مكتمل الإنتاج';
                      const destRec = assemblyStageRecords.find(
                        (r) => r.model_id === model.id && r.stage === 'dest'
                      );
                      const packReq = packagingRequirements.find((r) => r.model_id === model.id);
                      const photoHold = Math.max(
                        0,
                        Number(model.photography_outstanding_qty ?? packReq?.photography_outstanding_qty ?? 0)
                      );
                      const setsCount =
                        model.finished_good_sets !== undefined && model.finished_good_sets !== null
                          ? Number(model.finished_good_sets)
                          : model.completed_sets !== undefined && model.completed_sets !== null
                          ? Number(model.completed_sets)
                          : Number(model.total_cut_pieces || 0);
                      return (
                        <div className="space-y-3">
                          <div
                            className={`rounded-2xl border p-4 text-xs font-bold ${
                              isInWarehouse
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800/60 text-emerald-900 dark:text-emerald-200'
                                : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
                            }`}
                          >
                            {isInWarehouse
                              ? '✅ تم إيداع البضاعة الجاهزة في مخزن الإنتاج التام بنجاح.'
                              : '⏳ لم يُستلم الموديل في مخزن الإنتاج التام بعد (بانتظار اكتمال الدَست أو الاعتماد النهائي).'}
                          </div>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                            <div className="p-3 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60">
                              <span className="block text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                                الأطقم الجاهزة بالمخزن
                              </span>
                              <strong className="text-base font-black text-emerald-900 dark:text-emerald-200">
                                {setsCount.toLocaleString('en-US')} طقم
                              </strong>
                            </div>
                            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                              <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                تاريخ الإيداع
                              </span>
                              <strong className="text-slate-900 dark:text-[#e3e3e3] font-mono">
                                {stage?.timestamp
                                  ? String(stage.timestamp).slice(0, 10)
                                  : destRec?.actual_exit_date || '—'}
                              </strong>
                            </div>
                            <div className="p-3 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
                              <span className="block text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                المسؤول
                              </span>
                              <strong className="text-slate-900 dark:text-[#e3e3e3]">
                                {stage?.user || 'أمين مخزن الإنتاج التام'}
                              </strong>
                            </div>
                            <div className="p-3 rounded-2xl bg-indigo-50/70 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/60">
                              <span className="block text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                                عينات بالتصوير
                              </span>
                              <strong className="text-indigo-900 dark:text-indigo-200 font-black">
                                {photoHold.toLocaleString('en-US')} قطعة
                              </strong>
                            </div>
                          </div>
                          <div className="rounded-2xl border border-slate-200 dark:border-[#3c4043] p-3 bg-slate-50/60 dark:bg-[#28292c]">
                            <p className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3] mb-2">
                              تفصيل القطع المعتمدة في المخزن:
                            </p>
                            <div className="flex flex-wrap gap-2">
                              {parts.map((part) => {
                                const qty = Number(
                                  model.qc_summary?.[part] ?? model.cut_summary?.[part] ?? 0
                                );
                                return (
                                  <span
                                    key={part}
                                    className="px-3 py-1 rounded-full bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] text-xs font-bold text-slate-800 dark:text-[#e3e3e3]"
                                  >
                                    {getPartLabel(part)}: {qty.toLocaleString('en-US')} قطعة
                                  </span>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                </div>

                <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
                  {onNavigateToStage ? (
                    <button
                      onClick={() => navigateToCurrentStage(model)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs transition shadow-md shadow-emerald-600/20 cursor-pointer"
                    >
                      <Rocket className="w-3.5 h-3.5" />
                      <span>
                        🚀 الذهاب للقسم الحالي ({STAGE_META[resolveCurrentStageKey(model)].title})
                      </span>
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    onClick={() => setSelectedStage(null)}
                    className="px-6 py-2 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition cursor-pointer"
                  >
                    إغلاق
                  </button>
                </div>
              </div>
            </div>
          );
        })()}


      {/* MASTER PRINT INVENTORY MODAL */}
      {showMasterPrintModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4">
          <div className="bg-white dark:bg-[#1e1f20] rounded-3xl w-[95vw] sm:w-full max-w-5xl p-4 sm:p-6 shadow-2xl border border-slate-200 dark:border-[#3c4043] flex flex-col max-h-[90vh] overflow-hidden">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-[#3c4043]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 flex items-center justify-center">
                  <Printer className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-extrabold text-slate-900 dark:text-[#e3e3e3] text-lg">كشف جرد الموديلات الشامل</h3>
                  <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                    كشف تفصيلي بجميع الموديلات ومواقعها الحالية في خط الإنتاج (12 مرحلة)
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrintMasterTracking}
                  className="px-4 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-50 dark:hover:bg-[#323438] font-bold text-xs shadow-xs transition flex items-center gap-2 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>طباعة فورية (A4 أفقي)</span>
                </button>
                <button
                  onClick={() => setShowMasterPrintModal(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-200 dark:hover:bg-[#323438] hover:text-slate-700 dark:hover:text-[#e3e3e3] transition flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Printable Content (Strict Print Protection: always #ffffff paper with #000000 ink) */}
            <div className="overflow-auto flex-grow my-3 rounded-2xl bg-slate-100 dark:bg-[#131314] p-3 sm:p-5 print:my-0 print:bg-white print:p-0">
              <div
                className="rounded-xl border border-slate-300 bg-white text-black p-4 sm:p-6 shadow-sm print:rounded-none print:border-0 print:p-0 print:shadow-none"
                style={{ backgroundColor: '#ffffff', color: '#000000' }}
              >
                <div className="text-center mb-6 border-b-[3px] border-double border-slate-800 pb-3">
                  <div className="flex items-center justify-center mb-1">
                    {isImageLogo(globalSettings?.logo) ? (
                      <img
                        src={globalSettings?.logo}
                        alt={globalSettings?.site_name || 'شعار المصنع'}
                        className="h-12 w-auto max-w-[170px] object-contain"
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.display = 'none';
                        }}
                      />
                    ) : (
                      <span className="text-3xl leading-none">{globalSettings?.logo || '🏭'}</span>
                    )}
                  </div>
                  <h1 className="text-xl font-black text-black">
                    {globalSettings.site_name || 'مصنع الملابس الجاهزة'}
                  </h1>
                  <h2 className="text-base font-bold text-slate-900 mt-1">
                    كشف جرد وتتبع حركة الموديلات الشامل
                  </h2>
                  <div className="text-xs text-slate-600 mt-1 flex justify-center gap-6">
                    <span>تاريخ التقرير: {new Date().toLocaleDateString('ar-EG-u-nu-latn')}</span>
                    <span>إجمالي الموديلات: {filteredModels.length}</span>
                  </div>
                </div>

                <table className="w-full text-right border-collapse text-xs text-black">
                  <thead>
                    <tr className="bg-slate-100 border-y border-slate-400 text-black font-bold">
                      <th className="py-2.5 px-3">#</th>
                      <th className="py-2.5 px-3">كود الموديل</th>
                      <th className="py-2.5 px-3">التكوين / القطع</th>
                      <th className="py-2.5 px-3">المرحلة والموقع الحالي</th>
                      <th className="py-2.5 px-3 text-center">المستهدف للقص</th>
                      <th className="py-2.5 px-3 text-center">المقصوص فعلياً</th>
                      <th className="py-2.5 px-3 text-center">بعد الطباعة</th>
                      <th className="py-2.5 px-3 text-center">بعد المكن</th>
                      <th className="py-2.5 px-3">المسؤول / الجهة</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {filteredModels.map((m, idx) => {
                      const cutCount = m.total_cut_pieces || m.actual_cut_count || 0;
                      const printHouse = m.print_house || m.print_house_name || '';
                      return (
                        <tr key={m.id}>
                          <td className="py-2 px-3 font-semibold text-slate-500">{idx + 1}</td>
                          <td className="py-2 px-3 font-black text-black">{m.model_code}</td>
                          <td className="py-2 px-3 text-slate-800">
                            {GARMENT_COMPOSITION_LABELS[m.garment_composition || 'two_pieces'] || 'غير محدد'}
                          </td>
                          <td className="py-2 px-3 font-bold text-slate-900">
                            {STAGE_META[resolveCurrentStageKey(m)].title}
                          </td>
                          <td className="py-2 px-3 text-center text-slate-700">
                            {(m.target_cut_quantity || 0).toLocaleString('en-US')}
                          </td>
                          <td className="py-2 px-3 text-center font-bold text-black">
                            {cutCount.toLocaleString('en-US')}
                          </td>
                          <td className="py-2 px-3 text-center text-slate-800">
                            {m.count_after_print ? m.count_after_print.toLocaleString('en-US') : '-'}
                          </td>
                          <td className="py-2 px-3 text-center text-slate-800">
                            {m.count_after_sewing ? m.count_after_sewing.toLocaleString('en-US') : '-'}
                          </td>
                          <td className="py-2 px-3 text-slate-700 text-[11px]">
                            {m.cutter_name ? `مقصدار: ${m.cutter_name} ` : ''}
                            {printHouse ? `مطبعة: ${printHouse}` : ''}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                <div className="mt-8 pt-6 border-t border-slate-400 flex justify-between items-center text-xs text-slate-800 font-bold px-4">
                  <div>مسؤول المتابعة والمراقبة: .......................................</div>
                  <div>مدير العمليات والتشغيل: .......................................</div>
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex justify-end">
              <button
                onClick={() => setShowMasterPrintModal(false)}
                className="px-6 py-2 rounded-full bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] font-bold text-xs transition cursor-pointer"
              >
                إغلاق
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

