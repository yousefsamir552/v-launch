import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, Users, X } from 'lucide-react';
import type { TaskAssigneeOption } from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { hasRealImageUrl, resolveThumbUrl } from '../utils/mediaUrl';

interface TaskAssigneeMultiPickerProps {
  assignees: TaskAssigneeOption[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}

const AVATAR_PALETTE = [
  'bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/35',
  'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70',
  'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70',
  'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70',
  'bg-sky-100 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/70',
  'bg-purple-100 text-purple-700 border-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:border-purple-800/70'
];

function getInitials(name: string, username: string): string {
  const clean = (name || username || '?').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[1][0] || ''}`;
  }
  return clean.slice(0, 2);
}

function getPaletteClass(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

const AssigneeAvatar: React.FC<{
  name: string;
  username: string;
  avatar?: string;
  size?: 'sm' | 'md';
}> = ({ name, username, avatar, size = 'md' }) => {
  const [failed, setFailed] = useState(false);
  const src = useMemo(
    () => (hasRealImageUrl(avatar) ? resolveThumbUrl(avatar) : ''),
    [avatar]
  );

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const dim = size === 'sm' ? 'w-5 h-5 text-[9px]' : 'w-8 h-8 text-[11px]';

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name || username}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className={`${dim} rounded-full object-cover border border-slate-200 dark:border-[#3c4043] shrink-0`}
      />
    );
  }

  return (
    <span
      className={`${dim} rounded-full border font-black flex items-center justify-center shrink-0 select-none ${getPaletteClass(
        username || name || 'u'
      )}`}
    >
      {getInitials(name, username)}
    </span>
  );
};

export const TaskAssigneeMultiPicker: React.FC<TaskAssigneeMultiPickerProps> = ({
  assignees,
  selectedIds,
  onChange,
  disabled = false
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const selectedAssignees = useMemo(() => {
    const byId = new Map<string, TaskAssigneeOption>();
    assignees.forEach((u) => byId.set(u.id, u));
    return selectedIds
      .map((id) => byId.get(id))
      .filter((u): u is TaskAssigneeOption => Boolean(u));
  }, [assignees, selectedIds]);

  const filteredAssignees = useMemo(() => {
    const term = toLatinDigits(searchTerm).trim().toLowerCase();
    if (!term) return assignees;
    return assignees.filter((u) => {
      const haystack = toLatinDigits(
        [u.real_name, u.username, u.role_title].filter(Boolean).join(' ')
      ).toLowerCase();
      return haystack.includes(term);
    });
  }, [assignees, searchTerm]);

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
        event.stopPropagation();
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

  const toggleAssignee = (id: string) => {
    if (disabled) return;
    if (selectedSet.has(id)) {
      onChange(selectedIds.filter((x) => x !== id));
    } else {
      onChange([...selectedIds, id]);
    }
  };

  const removeAssignee = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onChange(selectedIds.filter((x) => x !== id));
  };

  const handleClearAll = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onChange([]);
  };

  return (
    <div ref={rootRef} className="relative">
      {/* Trigger Field */}
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        aria-expanded={isOpen}
        aria-disabled={disabled}
        onClick={() => {
          if (disabled) return;
          if (isOpen) setSearchTerm('');
          setIsOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsOpen((prev) => !prev);
          }
        }}
        className={`w-full min-h-[44px] px-3 py-2 text-xs rounded-xl border bg-white dark:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3] flex items-center justify-between gap-2 text-start transition ${
          isOpen
            ? 'border-indigo-400 dark:border-[#8ab4f8] ring-2 ring-indigo-200/80 dark:ring-[#8ab4f8]/25'
            : 'border-slate-300 dark:border-[#3c4043]'
        } ${
          disabled
            ? 'opacity-60 cursor-not-allowed'
            : 'cursor-pointer hover:border-indigo-300 dark:hover:border-[#8ab4f8]/60'
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 flex-1">
          {selectedAssignees.length > 0 ? (
            selectedAssignees.map((u) => (
              <span
                key={u.id}
                className="inline-flex items-center gap-1.5 ps-1 pe-2 py-0.5 rounded-full bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/35 text-indigo-900 dark:text-[#e3e3e3] text-[11px] font-bold max-w-full"
              >
                <AssigneeAvatar
                  name={u.real_name}
                  username={u.username}
                  avatar={u.avatar}
                  size="sm"
                />
                <span className="truncate max-w-[140px]">{u.real_name || u.username}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={(e) => removeAssignee(u.id, e)}
                    aria-label={`إزالة ${u.real_name || u.username}`}
                    className="w-4 h-4 rounded-full hover:bg-indigo-200/80 dark:hover:bg-[#323438] text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center transition cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </span>
            ))
          ) : (
            <span className="inline-flex items-center gap-1.5 text-slate-400 dark:text-[#9aa0a6] font-semibold">
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span>اختر موظفاً أو أكثر لتوكيل المهمة...</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {selectedAssignees.length > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-indigo-600 dark:bg-[#8ab4f8]/20 text-white dark:text-[#8ab4f8] text-[10px] font-mono font-black tabular-nums">
              {toLatinDigits(selectedAssignees.length)}
            </span>
          )}
          <ChevronDown
            className={`w-4 h-4 text-slate-400 dark:text-[#9aa0a6] transition ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </div>
      </div>

      {/* Custom Dropdown Panel */}
      {isOpen && !disabled && (
        <div className="absolute z-40 mt-1.5 w-full rounded-2xl border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shadow-2xl overflow-hidden">
          {/* Sticky Search + Controls */}
          <div className="p-2.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] absolute top-1/2 -translate-y-1/2 start-2.5" />
              <input
                ref={searchInputRef}
                autoFocus
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(toLatinDigits(e.target.value))}
                placeholder="ابحث بالاسم أو اسم المستخدم أو الدور..."
                className="w-full ps-8 pe-8 py-1.5 text-[11px] font-bold rounded-lg border border-slate-300 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] focus:outline-hidden focus:ring-2 focus:ring-indigo-400 dark:focus:ring-[#8ab4f8] text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6]"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    searchInputRef.current?.focus();
                  }}
                  title="مسح البحث"
                  className="absolute top-1/2 -translate-y-1/2 end-2 w-5 h-5 rounded-full bg-slate-200 dark:bg-[#323438] hover:bg-slate-300 dark:hover:bg-[#3c4043] text-slate-600 dark:text-[#c4c7c5] flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 text-[10px]">
              <span className="font-bold text-slate-500 dark:text-[#9aa0a6]">
                المحدد:{' '}
                <strong className="font-mono text-slate-800 dark:text-[#e3e3e3]">
                  {toLatinDigits(selectedAssignees.length)}
                </strong>{' '}
                من{' '}
                <span className="font-mono">{toLatinDigits(assignees.length)}</span>
              </span>
              <div className="flex items-center gap-2">
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="px-2 py-0.5 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-black transition cursor-pointer"
                  >
                    مسح التحديد
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    setSearchTerm('');
                  }}
                  className="px-2.5 py-0.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 dark:bg-[#8ab4f8]/20 dark:hover:bg-[#8ab4f8]/30 text-white dark:text-[#8ab4f8] font-black transition cursor-pointer"
                >
                  تم
                </button>
              </div>
            </div>
          </div>

          {/* Employee List */}
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/70">
            {filteredAssignees.length === 0 ? (
              <div className="p-5 text-center text-[11px] font-bold text-slate-400 dark:text-[#9aa0a6]">
                لا يوجد موظفون مطابقون لبحثك.
              </div>
            ) : (
              filteredAssignees.map((u) => {
                const isSelected = selectedSet.has(u.id);
                return (
                  <button
                    key={u.user_key || u.id}
                    type="button"
                    onClick={() => toggleAssignee(u.id)}
                    className={`w-full px-3 py-2.5 flex items-center gap-2.5 text-start transition cursor-pointer ${
                      isSelected
                        ? 'bg-indigo-50/90 dark:bg-[#8ab4f8]/12 ring-1 ring-inset ring-indigo-300/70 dark:ring-[#8ab4f8]/30'
                        : 'hover:bg-slate-50 dark:hover:bg-[#28292c]'
                    }`}
                  >
                    <AssigneeAvatar
                      name={u.real_name}
                      username={u.username}
                      avatar={u.avatar}
                      size="md"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3] truncate">
                          {u.real_name || u.username}
                        </span>
                        {u.role_title && (
                          <span className="px-2 py-0.2 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold text-slate-600 dark:text-[#c4c7c5] shrink-0">
                            {u.role_title}
                          </span>
                        )}
                      </div>
                      <span
                        dir="ltr"
                        className="block text-[10px] font-mono text-slate-400 dark:text-[#9aa0a6] truncate"
                      >
                        @{u.username}
                      </span>
                    </div>

                    <span
                      className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition ${
                        isSelected
                          ? 'bg-indigo-600 border-indigo-600 dark:bg-[#8ab4f8] dark:border-[#8ab4f8] text-white dark:text-[#131314]'
                          : 'bg-white dark:bg-[#28292c] border-slate-300 dark:border-[#3c4043]'
                      }`}
                    >
                      {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
