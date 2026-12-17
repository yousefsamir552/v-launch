import React, { useCallback, useEffect, useState } from 'react';
import { LayoutGrid, Table2 } from 'lucide-react';

export type ViewMode = 'cards' | 'table';

const STORAGE_PREFIX = 'joneer_view_mode_';

const readStoredViewMode = (storageKey: string, defaultMode: ViewMode): ViewMode => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return defaultMode;
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${storageKey}`);
    if (raw === 'cards' || raw === 'table') return raw;
  } catch {
    // Ignore storage access errors (private mode / quota / SSR)
  }
  return defaultMode;
};

/**
 * Persists the user's preferred cards/table view mode per screen in localStorage
 * with safe try/catch fallback.
 */
export function usePersistedViewMode(
  storageKey: string,
  defaultMode: ViewMode = 'cards'
): [ViewMode, (mode: ViewMode) => void] {
  const [mode, setModeState] = useState<ViewMode>(() =>
    readStoredViewMode(storageKey, defaultMode)
  );

  useEffect(() => {
    setModeState(readStoredViewMode(storageKey, defaultMode));
  }, [storageKey, defaultMode]);

  const setMode = useCallback(
    (next: ViewMode) => {
      setModeState(next);
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(`${STORAGE_PREFIX}${storageKey}`, next);
        }
      } catch {
        // Ignore storage write errors
      }
    },
    [storageKey]
  );

  return [mode, setMode];
}

export interface ViewModeToggleProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Compact segmented pill switcher: [ ⊞ كروت | ☰ جدول ]
 */
export const ViewModeToggle: React.FC<ViewModeToggleProps> = ({
  value,
  onChange,
  size = 'md',
  className = ''
}) => {
  const isSm = size === 'sm';
  const btnPadding = isSm ? 'px-2.5 py-1 text-[11px]' : 'px-3 py-1.5 text-xs';
  const iconCls = isSm ? 'w-3.5 h-3.5' : 'w-3.5 h-3.5';

  return (
    <div
      role="group"
      aria-label="طريقة العرض"
      className={`inline-flex items-center p-0.5 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] shrink-0 ${className}`}
    >
      <button
        type="button"
        onClick={() => onChange('cards')}
        aria-pressed={value === 'cards'}
        title="عرض الكروت"
        className={`inline-flex items-center gap-1.5 rounded-lg font-extrabold transition cursor-pointer whitespace-nowrap ${btnPadding} ${
          value === 'cards'
            ? 'bg-white dark:bg-[#1e1f20] text-indigo-600 dark:text-[#8ab4f8] shadow-xs border border-slate-200/80 dark:border-[#3c4043]'
            : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3] border border-transparent'
        }`}
      >
        <LayoutGrid className={iconCls} aria-hidden="true" />
        <span>كروت</span>
      </button>
      <button
        type="button"
        onClick={() => onChange('table')}
        aria-pressed={value === 'table'}
        title="عرض الجدول"
        className={`inline-flex items-center gap-1.5 rounded-lg font-extrabold transition cursor-pointer whitespace-nowrap ${btnPadding} ${
          value === 'table'
            ? 'bg-white dark:bg-[#1e1f20] text-indigo-600 dark:text-[#8ab4f8] shadow-xs border border-slate-200/80 dark:border-[#3c4043]'
            : 'text-slate-600 dark:text-[#9aa0a6] hover:text-slate-900 dark:hover:text-[#e3e3e3] border border-transparent'
        }`}
      >
        <Table2 className={iconCls} aria-hidden="true" />
        <span>جدول</span>
      </button>
    </div>
  );
};

export default ViewModeToggle;
