import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check, Settings } from 'lucide-react';
import {
  SettingsCategoryGroup,
  SettingsSectionItem,
  SettingsTabId
} from '../utils/settingsCatalog';
import { toLatinDigits } from '../utils/latinDigits';

interface SettingsSectionSwitcherProps {
  groups: SettingsCategoryGroup[];
  activeTab: SettingsTabId;
  onSelect: (tabId: SettingsTabId) => void;
  compact?: boolean;
}

export const SettingsSectionSwitcher: React.FC<SettingsSectionSwitcherProps> = ({
  groups,
  activeTab,
  onSelect,
  compact = false
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  let currentSection: SettingsSectionItem | undefined;
  for (const g of groups) {
    const found = g.items.find((it) => it.id === activeTab);
    if (found) {
      currentSection = found;
      break;
    }
  }

  const CurrentIcon = currentSection?.icon || Settings;

  return (
    <div ref={containerRef} className="relative inline-block min-w-0 max-w-full">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`inline-flex items-center gap-2 rounded-xl border transition cursor-pointer max-w-full ${
          compact ? 'px-3 py-1.5 text-xs' : 'px-3.5 py-2 text-xs sm:text-sm'
        } font-black bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] text-slate-900 dark:text-[#e3e3e3] hover:border-indigo-400 dark:hover:border-[#8ab4f8] shadow-2xs`}
      >
        <CurrentIcon
          className={`w-4 h-4 shrink-0 ${
            currentSection?.iconColor || 'text-indigo-600 dark:text-[#8ab4f8]'
          }`}
        />
        <span className="truncate">{currentSection?.label || 'الإعدادات'}</span>
        {typeof currentSection?.badgeCount === 'number' && currentSection.badgeCount > 0 && (
          <span
            className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums font-black shrink-0 ${
              currentSection.badgeTone === 'danger'
                ? 'bg-rose-600 text-white'
                : currentSection.badgeTone === 'amber'
                ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                : 'bg-slate-200 dark:bg-[#323438] text-slate-800 dark:text-[#e3e3e3]'
            }`}
          >
            {toLatinDigits(currentSection.badgeCount)}
          </span>
        )}
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute start-0 mt-2 w-72 sm:w-80 max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-2xl p-2 z-50 space-y-2 animate-in fade-in zoom-in-95 duration-150"
        >
          {groups.map((group, groupIndex) => (
            <div
              key={group.id}
              className={
                groupIndex > 0 ? 'pt-2 border-t border-slate-100 dark:border-[#3c4043]' : ''
              }
            >
              <div className="px-2.5 pb-1 text-[10px] font-black text-slate-400 dark:text-[#9aa0a6] tracking-wide">
                {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = item.id === activeTab;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onClick={() => {
                        onSelect(item.id);
                        setOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-bold transition cursor-pointer text-start border ${
                        isActive
                          ? 'bg-indigo-600 text-white border-transparent dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30'
                          : 'text-slate-700 dark:text-[#e3e3e3] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-white dark:text-[#8ab4f8]' : item.iconColor
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {typeof item.badgeCount === 'number' &&
                          (item.badgeCount > 0 || item.id === 'accessory_groups') && (
                            <span
                              className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums font-black ${
                                isActive
                                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/25 dark:text-[#8ab4f8]'
                                  : item.badgeTone === 'danger'
                                  ? 'bg-rose-600 text-white'
                                  : item.badgeTone === 'amber'
                                  ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                  : 'bg-slate-200 dark:bg-[#323438] text-slate-800 dark:text-[#e3e3e3]'
                              }`}
                            >
                              {toLatinDigits(item.badgeCount)}
                            </span>
                          )}
                        {isActive && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
