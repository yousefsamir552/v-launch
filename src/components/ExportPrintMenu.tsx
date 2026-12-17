import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Download, FileSpreadsheet, Printer } from 'lucide-react';

export interface ExportPrintMenuItem {
  key: string;
  label: string;
  sublabel?: string;
  group?: 'print' | 'export';
  icon?: React.ReactNode;
  onClick: () => void;
  hidden?: boolean;
  disabled?: boolean;
}

export interface ExportPrintMenuProps {
  items: ExportPrintMenuItem[];
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Executive RTL dropdown consolidating print & Excel/CSV actions into a single control.
 */
export const ExportPrintMenu: React.FC<ExportPrintMenuProps> = ({
  items,
  label = 'تصدير وطباعة',
  size = 'md',
  className = ''
}) => {
  const [open, setOpen] = useState(false);
  const [alignSide, setAlignSide] = useState<'end' | 'start'>('end');
  const containerRef = useRef<HTMLDivElement | null>(null);

  const visibleItems = useMemo(
    () => (items || []).filter((item) => !item.hidden),
    [items]
  );

  const printItems = useMemo(
    () => visibleItems.filter((item) => item.group === 'print'),
    [visibleItems]
  );
  const exportItems = useMemo(
    () => visibleItems.filter((item) => item.group === 'export'),
    [visibleItems]
  );
  const otherItems = useMemo(
    () => visibleItems.filter((item) => item.group !== 'print' && item.group !== 'export'),
    [visibleItems]
  );

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  // Prevent viewport edge clipping in RTL/LTR layouts
  useLayoutEffect(() => {
    if (!open || !containerRef.current || typeof window === 'undefined') return;
    const rect = containerRef.current.getBoundingClientRect();
    const menuWidth = 264;
    const isRtl =
      window.getComputedStyle(containerRef.current).direction === 'rtl' ||
      document.documentElement.dir === 'rtl';

    if (isRtl) {
      // In RTL, end-0 aligns menu left edge with button left edge (menu grows rightward).
      // start-0 aligns menu right edge with button right edge (menu grows leftward).
      const spaceToRight = window.innerWidth - rect.left;
      const spaceToLeft = rect.right;
      if (spaceToRight >= menuWidth) {
        setAlignSide('end');
      } else if (spaceToLeft >= menuWidth) {
        setAlignSide('start');
      } else {
        setAlignSide(spaceToRight >= spaceToLeft ? 'end' : 'start');
      }
    } else {
      const spaceToLeft = rect.right;
      const spaceToRight = window.innerWidth - rect.left;
      setAlignSide(spaceToLeft >= menuWidth || spaceToLeft >= spaceToRight ? 'end' : 'start');
    }
  }, [open]);

  if (visibleItems.length === 0) return null;

  const isSm = size === 'sm';
  const triggerCls = isSm
    ? 'px-3 py-1.5 text-xs rounded-xl gap-1.5'
    : 'px-3.5 py-2.5 text-xs sm:text-sm rounded-xl gap-2';

  const renderItem = (item: ExportPrintMenuItem) => {
    const defaultIcon =
      item.group === 'print' ? (
        <Printer className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8] shrink-0" />
      ) : (
        <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
      );

    return (
      <button
        key={item.key}
        type="button"
        disabled={item.disabled}
        onClick={() => {
          if (item.disabled) return;
          setOpen(false);
          item.onClick();
        }}
        className={`w-full flex items-start gap-2.5 px-3 py-2.5 rounded-xl text-start transition ${
          item.disabled
            ? 'opacity-50 cursor-not-allowed text-slate-400 dark:text-[#9aa0a6]'
            : 'text-slate-800 dark:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer'
        }`}
      >
        <span className="mt-0.5 shrink-0">{item.icon ?? defaultIcon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-extrabold leading-snug">{item.label}</span>
          {item.sublabel && (
            <span className="block text-[11px] font-medium text-slate-500 dark:text-[#9aa0a6] leading-snug mt-0.5">
              {item.sublabel}
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <div ref={containerRef} className={`relative inline-flex shrink-0 ${className}`}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className={`inline-flex items-center font-extrabold bg-white dark:bg-[#1e1f20] hover:bg-slate-50 dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3] border border-slate-300 dark:border-[#3c4043] shadow-xs transition cursor-pointer whitespace-nowrap ${triggerCls}`}
      >
        {printItems.length > 0 ? (
          <Printer className="w-4 h-4 text-indigo-600 dark:text-[#8ab4f8] shrink-0" />
        ) : (
          <Download className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
        )}
        <span>{label}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-500 dark:text-[#9aa0a6] transition-transform duration-150 shrink-0 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className={`absolute top-full mt-2 z-50 w-64 max-w-[calc(100vw-1.5rem)] rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-xl p-1.5 space-y-1 animate-in fade-in zoom-in-95 duration-100 ${
            alignSide === 'end' ? 'end-0' : 'start-0'
          }`}
        >
          {printItems.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-3 pt-1.5 pb-1 text-[10px] font-black tracking-wide text-slate-400 dark:text-[#9aa0a6] flex items-center gap-1.5">
                <Printer className="w-3 h-3" />
                <span>الطباعة والتقارير</span>
              </div>
              {printItems.map(renderItem)}
            </div>
          )}

          {printItems.length > 0 && exportItems.length > 0 && (
            <div className="my-1 border-t border-slate-100 dark:border-[#3c4043]" />
          )}

          {exportItems.length > 0 && (
            <div className="space-y-0.5">
              <div className="px-3 pt-1.5 pb-1 text-[10px] font-black tracking-wide text-slate-400 dark:text-[#9aa0a6] flex items-center gap-1.5">
                <FileSpreadsheet className="w-3 h-3" />
                <span>تصدير Excel</span>
              </div>
              {exportItems.map(renderItem)}
            </div>
          )}

          {otherItems.length > 0 && (
            <>
              {(printItems.length > 0 || exportItems.length > 0) && (
                <div className="my-1 border-t border-slate-100 dark:border-[#3c4043]" />
              )}
              <div className="space-y-0.5">{otherItems.map(renderItem)}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default ExportPrintMenu;
