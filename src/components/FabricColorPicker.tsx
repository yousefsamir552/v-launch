import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import {
  Fabric,
  FabricColor,
  FabricIntendedPart,
  GarmentPart,
  Supplier
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import {
  INTENDED_PART_BADGE_SHORT,
  resolveFabricColorSupplierName
} from '../utils/fabricMismatch';

interface FabricColorPickerProps {
  colors: FabricColor[];
  fabrics: Fabric[];
  suppliers: Supplier[];
  /** معرّف اللون المختار حالياً. */
  value: string;
  onChange: (colorId: string) => void;
  /** القطعة المستهدفة (تيشيرت / بنطلون / جاكيت) لترتيب الخامات المطابقة أولاً. */
  targetPart?: GarmentPart;
  disabled?: boolean;
}

interface ColorGroup {
  key: string;
  fabric?: Fabric;
  supplierName: string;
  intendedPart: FabricIntendedPart;
  sortRank: number;
  items: FabricColor[];
}

function groupSortRankForTarget(
  intended: FabricIntendedPart,
  targetPart?: GarmentPart
): number {
  if (!targetPart || targetPart === 'single') {
    return intended === 'all' ? 0 : 1;
  }
  if (intended === targetPart) return 0; // خامات مطابقة للقطعة الحالية أولاً
  if (intended === 'all') return 1; // خامات عامة / مشتركة ثانياً
  return 2; // خامات مصنّفة لقطعة أخرى في النهاية
}

/**
 * قائمة منسدلة ذكية مريحة للموبايل والكمبيوتر لاختيار اللون والخامة من المخزن.
 * - بحث مباشر بكود اللون أو اسم اللون أو اسم الخامة أو المورد (على مستوى اللون أو الخامة).
 * - ترتيب ذكي للخامات بحيث تظهر الخامات المطابقة للقطعة الحالية أولاً ثم العامة ثم الباقي.
 * - مربع لون كبير وواضح + كود اللون + اسم الخامة + الرصيد المتاح بأرقام إنجليزية.
 */
export const FabricColorPicker: React.FC<FabricColorPickerProps> = ({
  colors,
  fabrics,
  suppliers,
  value,
  onChange,
  targetPart,
  disabled = false
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  const selectedColor = colors.find((color) => color.id === value);
  const selectedFabric = fabrics.find((fabric) => fabric.id === selectedColor?.fabric_id);
  const selectedSupplierName = useMemo(
    () => resolveFabricColorSupplierName(selectedColor, selectedFabric, suppliers),
    [selectedColor, selectedFabric, suppliers]
  );

  // إغلاق القائمة عند الضغط خارجها.
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen]);

  // تجميع الألوان حسب الخامة مع تطبيق فلتر البحث وترتيب الخامات حسب القطعة المستهدفة.
  const groups = useMemo<ColorGroup[]>(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    const map = new Map<string, ColorGroup>();

    colors.forEach((color) => {
      const fabric = fabrics.find((f) => f.id === color.fabric_id);
      const colorSupplierName = resolveFabricColorSupplierName(color, fabric, suppliers);
      const fabricSupplierName =
        suppliers.find((supplier) => supplier.id === fabric?.supplier_id)?.name || '';
      const intendedPart = (fabric?.intended_part || 'all') as FabricIntendedPart;
      const haystack = toLatinDigits(
        [
          color.color_code,
          color.color_name,
          fabric?.name,
          colorSupplierName,
          fabricSupplierName,
          INTENDED_PART_BADGE_SHORT[intendedPart]?.label
        ]
          .filter(Boolean)
          .join(' ')
      ).toLowerCase();

      if (term && !haystack.includes(term)) return;

      const key = fabric?.id || color.fabric_id || 'unknown-fabric';
      if (!map.has(key)) {
        map.set(key, {
          key,
          fabric,
          supplierName: fabricSupplierName,
          intendedPart,
          sortRank: groupSortRankForTarget(intendedPart, targetPart),
          items: []
        });
      }
      map.get(key)!.items.push(color);
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
      return (a.fabric?.name || '').localeCompare(b.fabric?.name || '', 'ar');
    });
  }, [colors, fabrics, suppliers, searchTerm, targetPart]);

  const handleSelect = (colorId: string) => {
    onChange(colorId);
    setIsOpen(false);
    setSearchTerm('');
  };

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        className={`w-full px-3 py-2.5 text-xs rounded-xl border bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2.5 text-start transition ${
          isOpen
            ? 'border-amber-400 ring-2 ring-amber-200 dark:ring-amber-800/60'
            : 'border-slate-300 dark:border-[#3c4043]'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-amber-300 dark:hover:border-amber-700'}`}
      >
        {selectedColor ? (
          <span className="flex items-center gap-2.5 min-w-0 flex-grow">
            <span
              className="w-7 h-7 rounded-lg border-2 border-white dark:border-[#1e1f20] ring-1 ring-slate-300 dark:ring-[#5f6368] shadow-xs shrink-0"
              style={{ backgroundColor: selectedColor.hex_code || '#ffffff' }}
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5 flex-wrap">
                <span className="font-mono font-black text-sm text-slate-900 dark:text-[#e3e3e3] shrink-0">
                  {toLatinDigits(selectedColor.color_code)}
                </span>
                <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5] truncate">
                  {selectedColor.color_name || 'بدون اسم'}
                </span>
              </span>
              <span className="block text-[10.5px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate">
                {selectedFabric?.name || 'خامة غير معروفة'}
                {selectedSupplierName ? ` • المورد: ${selectedSupplierName}` : ''}
              </span>
            </span>
          </span>
        ) : (
          <span className="text-slate-400 dark:text-[#9aa0a6] flex-grow truncate py-1">
            -- ابحث بكود اللون أو اسم اللون أو الخامة واختر --
          </span>
        )}
        <ChevronDown
          className={`w-4 h-4 shrink-0 text-slate-400 transition ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && !disabled && (
        <div className="absolute z-30 mt-1.5 w-full rounded-2xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          {/* حقل البحث المباشر */}
          <div className="p-2.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/90">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
              <input
                autoFocus
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="اكتب كود اللون (SM 26) أو اسم اللون أو الخامة أو المورد..."
                className="w-full ps-9 pe-3 py-2 text-xs font-bold rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] focus:outline-hidden focus:ring-2 focus:ring-amber-400 text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f]"
              />
            </div>
          </div>

          <div className="max-h-96 overflow-y-auto">
            {groups.length === 0 ? (
              <div className="p-5 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
                لا توجد خامات أو ألوان مطابقة لبحثك.
              </div>
            ) : (
              groups.map((group) => {
                const isExactMatchPart =
                  Boolean(targetPart) &&
                  targetPart !== 'single' &&
                  group.intendedPart === targetPart;
                const isMismatchPart =
                  Boolean(targetPart) &&
                  targetPart !== 'single' &&
                  group.intendedPart !== 'all' &&
                  group.intendedPart !== targetPart;
                const partBadge = INTENDED_PART_BADGE_SHORT[group.intendedPart];

                return (
                  <div key={group.key}>
                    {/* شريط عنوان الخامة (فاصل واضح لكل خامة) */}
                    <div className="sticky top-0 z-10 px-3 py-2 bg-slate-100/95 dark:bg-[#28292c]/95 backdrop-blur-xs text-slate-800 dark:text-[#e3e3e3] border-y border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-black truncate">
                          🧵 {group.fabric?.name || 'خامة غير معروفة'}
                        </span>
                        {group.intendedPart !== 'all' && (
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[9.5px] font-black border shrink-0 ${
                              isExactMatchPart
                                ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800'
                                : isMismatchPart
                                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-300 dark:border-amber-800'
                                  : 'bg-slate-200/80 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] border-slate-300 dark:border-[#3c4043]'
                            }`}
                          >
                            {partBadge.emoji} {partBadge.label}
                          </span>
                        )}
                      </span>
                      <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] shrink-0">
                        {[
                          group.fabric?.unit ? `الوحدة: ${group.fabric.unit}` : '',
                          group.supplierName ? `المورد: ${group.supplierName}` : ''
                        ]
                          .filter(Boolean)
                          .join(' • ')}
                      </span>
                    </div>

                    <ul className="divide-y divide-slate-100 dark:divide-[#3c4043]/70">
                      {group.items.map((color) => {
                        const availableForDesign = Number(
                          (color.quantity - color.reserved_quantity).toFixed(3)
                        );
                        const isSelected = color.id === value;
                        const colorSupplier = resolveFabricColorSupplierName(
                          color,
                          group.fabric,
                          suppliers
                        );
                        const showColorSpecificSupplier =
                          Boolean(colorSupplier) && colorSupplier !== group.supplierName;

                        return (
                          <li key={color.id}>
                            <button
                              type="button"
                              onClick={() => handleSelect(color.id)}
                              className={`w-full px-3 py-2.5 flex items-center gap-3 text-start transition cursor-pointer ${
                                isSelected
                                  ? 'bg-amber-100/80 dark:bg-amber-950/50'
                                  : 'hover:bg-amber-50/70 dark:hover:bg-[#28292c]/90'
                              }`}
                            >
                              {/* مربع لون كبير وواضح للموبايل */}
                              <span
                                className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl border-2 border-white dark:border-[#1e1f20] ring-1 ring-slate-300 dark:ring-[#5f6368] shadow-xs shrink-0"
                                style={{ backgroundColor: color.hex_code || '#ffffff' }}
                              />

                              <div className="min-w-0 flex-1 space-y-0.5">
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-mono text-sm font-black text-slate-900 dark:text-[#e3e3e3] shrink-0">
                                      {toLatinDigits(color.color_code)}
                                    </span>
                                    <span className="text-xs font-bold text-slate-600 dark:text-[#c4c7c5] truncate">
                                      {color.color_name || 'بدون اسم'}
                                    </span>
                                  </div>
                                  {isSelected && (
                                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                  )}
                                </div>

                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <span className="text-[10.5px] font-semibold text-slate-500 dark:text-[#9aa0a6] truncate">
                                    {group.fabric?.name || 'خامة غير معروفة'}
                                    {showColorSpecificSupplier ? ` • مورد اللون: ${colorSupplier}` : ''}
                                  </span>

                                  <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                                    <span
                                      className={`px-2 py-0.5 rounded-full border text-[10px] font-black font-mono ${
                                        availableForDesign > 0
                                          ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
                                          : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800/60 text-rose-700 dark:text-rose-300'
                                      }`}
                                      title="المتاح للتصميم"
                                    >
                                      متاح: {toLatinDigits(availableForDesign.toLocaleString('en-US', { maximumFractionDigits: 3 }))}{' '}
                                      {group.fabric?.unit || ''}
                                    </span>
                                    <span
                                      className="text-[10px] font-mono font-bold text-slate-400 dark:text-[#9aa0a6]"
                                      title="المخزون الفعلي الكلي"
                                    >
                                      فعلي: {toLatinDigits(Number(color.quantity || 0).toLocaleString('en-US', { maximumFractionDigits: 3 }))}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
