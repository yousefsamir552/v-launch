import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Package, Search, X } from 'lucide-react';
import { AccessoryItem, AccessoryType } from '../types';

interface AccessoryPickerProps {
  /** أصناف مخزن الإكسسوارات المتاحة للاختيار. */
  items: AccessoryItem[];
  /** تصنيفات الإكسسوارات (تحكم ترتيب المجموعات والأسماء البديلة). */
  types: AccessoryType[];
  /** معرّف الإكسسوار المختار حالياً. */
  value: string;
  onChange: (accessoryId: string) => void;
  disabled?: boolean;
}

interface AccessoryGroup {
  key: string;
  typeName: string;
  items: AccessoryItem[];
}

/** صورة مصغرة للإكسسوار أو أيقونة افتراضية أنيقة عند غياب الصورة. */
const AccessoryThumbnail: React.FC<{ item: AccessoryItem }> = ({ item }) =>
  item.image ? (
    <img
      src={item.image}
      alt={item.name}
      className="w-6 h-6 rounded-md object-cover border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shrink-0"
    />
  ) : (
    <span className="w-6 h-6 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0">
      <Package className="w-3.5 h-3.5 text-slate-400" />
    </span>
  );

/**
 * قائمة منسدلة ذكية قابلة للبحث لاختيار الإكسسوار من المخزن.
 * - بحث مباشر بكود الإكسسوار أو اسمه أو اسم التصنيف أو كود الموديل المخصص له.
 * - مجموعات مفصولة لكل تصنيف، ولكل مجموعة شريط عنوان داكن (اسم التصنيف + عدد الأصناف).
 * - إغلاق عند الاختيار أو الضغط خارج القائمة أو زر Escape.
 */
export const AccessoryPicker: React.FC<AccessoryPickerProps> = ({
  items,
  types,
  value,
  onChange,
  disabled = false
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedItem = items.find((item) => item.id === value);

  const typeNameById = useMemo(() => {
    const map = new Map<string, string>();
    types.forEach((type) => map.set(type.id, type.name));
    return map;
  }, [types]);

  // إغلاق القائمة عند الضغط خارجها أو الضغط على Escape.
  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setSearchTerm('');
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        setSearchTerm('');
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  // تجميع الإكسسوارات حسب التصنيف مع تطبيق فلتر البحث.
  const groups = useMemo<AccessoryGroup[]>(() => {
    const term = searchTerm.trim().toLowerCase();
    const map = new Map<string, AccessoryGroup>();

    items.forEach((item) => {
      const typeName =
        item.type_name || typeNameById.get(item.type_id) || 'غير مصنف';
      const haystack = [
        item.name,
        item.code,
        typeName,
        item.custom_model_code || ''
      ]
        .join(' ')
        .toLowerCase();

      if (term && !haystack.includes(term)) return;

      const key = item.type_id || typeName;
      if (!map.has(key)) {
        map.set(key, { key, typeName, items: [] });
      }
      map.get(key)!.items.push(item);
    });

    // ترتيب المجموعات حسب ترتيب التصنيفات المعرّفة، وغير المعرّف في النهاية.
    const orderById = new Map<string, number>();
    types.forEach((type, index) => orderById.set(type.id, index));

    return Array.from(map.values()).sort((a, b) => {
      const aIndex = orderById.has(a.key) ? orderById.get(a.key)! : Number.MAX_SAFE_INTEGER;
      const bIndex = orderById.has(b.key) ? orderById.get(b.key)! : Number.MAX_SAFE_INTEGER;
      return aIndex - bIndex;
    });
  }, [items, types, typeNameById, searchTerm]);

  const handleSelect = (accessoryId: string) => {
    onChange(accessoryId);
    setIsOpen(false);
    setSearchTerm('');
  };

  const selectedAvailable = selectedItem
    ? Number((selectedItem.quantity - selectedItem.reserved_quantity).toFixed(2))
    : 0;


  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (isOpen) setSearchTerm('');
          setIsOpen((prev) => !prev);
        }}
        className={`w-full px-3 py-2 text-xs rounded-xl border bg-white dark:bg-slate-800/80 text-slate-900 dark:text-slate-100 flex items-center gap-2 text-start transition ${
          isOpen ? 'border-pink-400 ring-2 ring-pink-200 dark:ring-pink-800/60' : 'border-slate-300 dark:border-slate-700'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer hover:border-pink-300 dark:hover:border-pink-700'}`}
      >
        {selectedItem ? (
          <span className="flex items-center gap-2 min-w-0 flex-grow">
            <AccessoryThumbnail item={selectedItem} />
            <span className="font-black text-slate-900 dark:text-slate-100 shrink-0 font-mono">
              {selectedItem.code}
            </span>
            <span className="text-slate-600 dark:text-slate-300 truncate">{selectedItem.name}</span>
            <span className="text-slate-300 dark:text-slate-600 shrink-0">|</span>
            <span
              className={`font-bold shrink-0 ${
                selectedAvailable > 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              متاح: {selectedAvailable} {selectedItem.unit}
            </span>
          </span>
        ) : (
          <span className="text-slate-400 dark:text-slate-500 flex-grow truncate">
            -- ابحث بكود الإكسسوار أو اسمه أو تصنيفه واختر --
          </span>
        )}
        <ChevronDown
          className={`w-4 h-4 shrink-0 text-slate-400 transition ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && !disabled && (
        <div className="absolute z-30 mt-1 w-full rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
          {/* حقل البحث المباشر */}
          <div className="p-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/70">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 start-2.5" />
              <input
                ref={searchInputRef}
                autoFocus
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="اكتب كود الإكسسوار أو اسمه أو التصنيف أو كود الموديل..."
                className="w-full ps-8 pe-8 py-1.5 text-[11px] font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800/80 focus:outline-hidden focus:ring-2 focus:ring-pink-400 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    searchInputRef.current?.focus();
                  }}
                  className="absolute top-1/2 -translate-y-1/2 end-2 w-5 h-5 rounded-full bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
                  title="مسح البحث"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>


          <div className="max-h-80 overflow-y-auto">
            {groups.length === 0 ? (
              <div className="p-4 text-center text-[11px] font-bold text-slate-400 dark:text-slate-500">
                لا توجد إكسسوارات مطابقة لبحثك.
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.key}>
                  {/* شريط عنوان التصنيف (فاصل واضح لكل تصنيف) */}
                  <div className="sticky top-0 px-3 py-1.5 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border-y border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-black truncate">
                      🏷️ {group.typeName}
                    </span>
                    <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                      {group.items.length} صنف
                    </span>
                  </div>

                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {group.items.map((item) => {
                      const available = Number(
                        (item.quantity - item.reserved_quantity).toFixed(2)
                      );
                      const isSelected = item.id === value;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => handleSelect(item.id)}
                            className={`w-full px-3 py-2 flex items-start gap-2 text-start transition cursor-pointer ${
                              isSelected ? 'bg-pink-100/80 dark:bg-pink-950/50' : 'hover:bg-pink-50 dark:hover:bg-pink-950/50'
                            }`}
                          >
                            <AccessoryThumbnail item={item} />
                            <span className="min-w-0 flex-grow">
                              <span className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[11px] font-black text-slate-900 dark:text-slate-100 font-mono shrink-0">
                                  {item.code}
                                </span>
                                <span className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                                  {item.name}
                                </span>
                                {item.usage_type === 'custom_model' && (
                                  <span
                                    className="px-1.5 py-0.5 rounded-full border text-[9px] font-black shrink-0 bg-pink-50 dark:bg-pink-950/40 border-pink-300 dark:border-pink-800/60 text-pink-800 dark:text-pink-300"
                                    title="خاص بموديل"
                                  >
                                    خاص بموديل {item.custom_model_code || '—'}
                                  </span>
                                )}
                                {item.usage_type === 'carryover' && (
                                  <span
                                    className="px-1.5 py-0.5 rounded-full border text-[9px] font-black shrink-0 bg-indigo-50 dark:bg-indigo-950/40 border-indigo-300 dark:border-indigo-800/60 text-indigo-800 dark:text-indigo-300"
                                    title="رصيد سابق / مرحّل"
                                  >
                                    رصيد سابق / مرحّل
                                  </span>
                                )}
                              </span>
                              <span className="flex items-center gap-1.5 flex-wrap mt-0.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded-full border text-[9px] font-black ${
                                    available > 0
                                      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300'
                                      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800/60 text-rose-700 dark:text-rose-300'
                                  }`}
                                  title="المتاح للتصميم"
                                >
                                  متاح للتصميم: {available} {item.unit}
                                </span>
                                <span
                                  className="text-[9px] font-bold text-slate-400"
                                  title="الرصيد الفعلي"
                                >
                                  الفعلي: {item.quantity} {item.unit}
                                </span>
                              </span>
                            </span>
                            {isSelected && (
                              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

