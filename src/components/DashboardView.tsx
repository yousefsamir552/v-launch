import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpLeft,
  Bell,
  BellOff,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Clock,
  ListTodo,
  Loader2,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import type {
  AppNotification,
  DelegatedTaskItem,
  DelegatedTaskStatus,
  PersonalTaskItem,
  TaskAssigneeOption
} from '../types';
import {
  formatLatinDate,
  formatLatinDateTime,
  formatLatinTime,
  toLatinDigits
} from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  fetchWithCache,
  getCached,
  invalidateCache,
  isCacheStale,
  setCached
} from '../utils/viewDataCache';
import { DelegatedTaskModal } from './DelegatedTaskModal';
import { UserAvatar } from './UserAvatar';

interface DashboardViewProps {
  onNavigate: (tab: string, modelId?: string) => void;
}

type DelegatedMiniTab = 'assigned_to_me' | 'delegated_by_me';

const DASHBOARD_SWR_TTL_MS = 30_000;
const DELEGATED_ALL_CACHE_KEY = 'tasks:delegated:all';
const PERSONAL_ACTIVE_CACHE_KEY = 'tasks:personal:active';
const ASSIGNEES_CACHE_KEY = 'tasks:assignees';
const MAX_VISIBLE_NOTIFICATIONS = 4;
const MAX_VISIBLE_DELEGATED = 6;
const MAX_VISIBLE_PERSONAL = 8;

function shortDisplayName(raw?: string | null): string {
  const clean = String(raw || '').trim();
  if (!clean) return 'مستخدم';
  const parts = clean.split(/\s+/);
  if (parts.length <= 2) return clean;
  return `${parts[0]} ${parts[1]}`;
}

function parseTimestamp(value?: string | null): number {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

function formatNotificationTime(notif: AppNotification): string {
  const raw = notif.created_at || notif.expected_date;
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return toLatinDigits(
      formatLatinDate(`${raw.trim()}T00:00:00`, { day: 'numeric', month: 'short' })
    );
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return toLatinDigits(raw);
  const now = new Date();
  const isSameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (isSameDay) {
    return toLatinDigits(formatLatinTime(d, { hour: '2-digit', minute: '2-digit' }));
  }
  return toLatinDigits(formatLatinDate(d, { day: 'numeric', month: 'short' }));
}

function formatTaskDue(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return toLatinDigits(formatLatinDate(`${trimmed}T00:00:00`, { day: 'numeric', month: 'short' }));
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return toLatinDigits(trimmed);
  return toLatinDigits(
    formatLatinDateTime(d, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  );
}

function getDelegatedStatusMeta(status: DelegatedTaskStatus, fallbackLabel?: string): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'in_progress':
      return {
        label: fallbackLabel || 'قيد التنفيذ',
        className:
          'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-800/60'
      };
    case 'pending_approval':
      return {
        label: fallbackLabel || 'بانتظار الاعتماد',
        className:
          'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200/80 dark:border-amber-800/60'
      };
    case 'open':
    default:
      return {
        label: fallbackLabel || 'مفتوحة',
        className:
          'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200/80 dark:border-[#3c4043]'
      };
  }
}

function getNotificationAccent(urgency: AppNotification['urgency']): {
  dot: string;
  iconColor: string;
} {
  switch (urgency) {
    case 'critical':
      return { dot: 'bg-purple-600 dark:bg-purple-400', iconColor: 'text-purple-600 dark:text-purple-400' };
    case 'overdue':
      return { dot: 'bg-rose-500 dark:bg-rose-400', iconColor: 'text-rose-600 dark:text-rose-400' };
    case 'today':
      return { dot: 'bg-amber-500 dark:bg-amber-400', iconColor: 'text-amber-600 dark:text-amber-400' };
    default:
      return { dot: 'bg-indigo-500 dark:bg-indigo-400', iconColor: 'text-indigo-600 dark:text-indigo-400' };
  }
}

export const DashboardView: React.FC<DashboardViewProps> = ({ onNavigate }) => {
  const {
    currentUser,
    users,
    onlineUsers,
    appNotifications,
    markNotificationRead,
    dismissNotification,
    dismissAllNotifications,
    addFlashMessage,
    isCurrentUserSudo,
    canManagePermissions,
    canAccessTasksHub,
    canAccessTasksPersonal,
    canAccessTasksDelegated,
    canDelegateTasks,
    refreshTasksSummary,
    syncDelegatedTaskHoldInModels,
    updateLocalTasksBadgeCounts,
    isInitialStateLoading,
    isStateLoaded,
    stateLoadError,
    refreshState
  } = useApp();

  const allowPersonal = canAccessTasksPersonal();
  const allowDelegate = canDelegateTasks();
  const allowDelegated = canAccessTasksDelegated() || allowDelegate;
  const allowTasksHub = canAccessTasksHub();
  const isSudo = isCurrentUserSudo();
  const hasManagePerms = canManagePermissions();

  const myUserId = currentUser?.id ? String(currentUser.id) : '';
  const myUserKey = isSudo ? 'user-sudo' : myUserId;

  // Quick Task Action Menu (Header)
  const [newTaskMenuOpen, setNewTaskMenuOpen] = useState(false);
  const newTaskMenuRef = useRef<HTMLDivElement | null>(null);

  // Quick Personal Task Modal (triggered from Header button)
  const [personalModalOpen, setPersonalModalOpen] = useState(false);
  const [modalPersonalTitle, setModalPersonalTitle] = useState('');
  const [modalPersonalDue, setModalPersonalDue] = useState('');
  const [modalPersonalNotes, setModalPersonalNotes] = useState('');
  const [savingModalPersonal, setSavingModalPersonal] = useState(false);

  // Delegated Task Modal (triggered from Header button when user can delegate)
  const [delegatedModalOpen, setDelegatedModalOpen] = useState(false);
  const [assignees, setAssignees] = useState<TaskAssigneeOption[]>(
    () => getCached<TaskAssigneeOption[]>(ASSIGNEES_CACHE_KEY)?.data ?? []
  );

  // All Notifications Modal (when > 4 notifications)
  const [allNotifsModalOpen, setAllNotifsModalOpen] = useState(false);

  // Delegated Tasks State
  const [delegatedTab, setDelegatedTab] = useState<DelegatedMiniTab>('assigned_to_me');
  const initialDelegatedCache = getCached<DelegatedTaskItem[]>(DELEGATED_ALL_CACHE_KEY)?.data;
  const [delegatedTasks, setDelegatedTasks] = useState<DelegatedTaskItem[]>(
    () => initialDelegatedCache ?? []
  );
  const [loadingDelegated, setLoadingDelegated] = useState<boolean>(
    () => allowDelegated && !initialDelegatedCache
  );

  // Personal Tasks State (active only)
  const initialPersonalActive = getCached<PersonalTaskItem[]>(PERSONAL_ACTIVE_CACHE_KEY)?.data;
  const [personalTasks, setPersonalTasks] = useState<PersonalTaskItem[]>(
    () => initialPersonalActive ?? []
  );
  const personalTasksRef = useRef<PersonalTaskItem[]>(personalTasks);
  personalTasksRef.current = personalTasks;
  const [loadingPersonal, setLoadingPersonal] = useState<boolean>(
    () => allowPersonal && !initialPersonalActive
  );
  const [quickPersonalTitle, setQuickPersonalTitle] = useState('');
  const [addingQuickPersonal, setAddingQuickPersonal] = useState(false);
  const [togglingPersonalId, setTogglingPersonalId] = useState<number | null>(null);

  useModalBackHandler(personalModalOpen, () => setPersonalModalOpen(false));
  useModalBackHandler(allNotifsModalOpen, () => setAllNotifsModalOpen(false));

  // Close "+ مهمة جديدة" dropdown on outside click or Escape
  useEffect(() => {
    if (!newTaskMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (newTaskMenuRef.current && !newTaskMenuRef.current.contains(e.target as Node)) {
        setNewTaskMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNewTaskMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [newTaskMenuOpen]);

  // Users lookup map for avatars
  const usersById = useMemo(() => {
    const map = new Map<string, (typeof users)[number]>();
    for (const u of users) {
      if (u?.id) map.set(String(u.id), u);
    }
    return map;
  }, [users]);

  const usersByName = useMemo(() => {
    const map = new Map<string, (typeof users)[number]>();
    for (const u of users) {
      const name = String(u?.real_name || '').trim();
      if (name) map.set(name, u);
    }
    return map;
  }, [users]);

  const isTaskAssignedToMe = useCallback(
    (task: DelegatedTaskItem): boolean => {
      const isMultiAssignee =
        (Array.isArray(task.assignees) &&
          task.assignees.some(
            (a) =>
              (a.key && a.key === myUserKey) ||
              (a.id && Boolean(myUserId) && String(a.id) === myUserId)
          )) ||
        (Array.isArray(task.assignee_ids) &&
          Boolean(myUserId) &&
          task.assignee_ids.includes(myUserId));
      return (
        isMultiAssignee ||
        (Boolean(task.assignee_key) && task.assignee_key === myUserKey) ||
        (Boolean(task.assignee_id) && Boolean(myUserId) && String(task.assignee_id) === myUserId)
      );
    },
    [myUserId, myUserKey]
  );

  const isTaskDelegatedByMe = useCallback(
    (task: DelegatedTaskItem): boolean => {
      const delegatorKey = task.created_by_key || '';
      const delegatorId = task.created_by_id || '';
      return (
        (Boolean(delegatorKey) && delegatorKey === myUserKey) ||
        (Boolean(delegatorId) && Boolean(myUserId) && String(delegatorId) === myUserId)
      );
    },
    [myUserId, myUserKey]
  );

  // Fetch delegated tasks (when permitted)
  const loadDelegatedTasks = useCallback(
    async (opts?: { force?: boolean }) => {
      if (!allowDelegated) {
        setDelegatedTasks([]);
        setLoadingDelegated(false);
        return;
      }
      const cached = getCached<DelegatedTaskItem[]>(DELEGATED_ALL_CACHE_KEY);
      if (cached) {
        setDelegatedTasks(cached.data);
        setLoadingDelegated(false);
        if (!opts?.force && !isCacheStale(DELEGATED_ALL_CACHE_KEY, DASHBOARD_SWR_TTL_MS)) {
          return;
        }
      } else {
        setLoadingDelegated(true);
      }

      try {
        const list = await fetchWithCache<DelegatedTaskItem[]>(
          DELEGATED_ALL_CACHE_KEY,
          async () => {
            const res = await api.getDelegatedTasks({ scope: 'all' });
            return Array.isArray(res?.results) ? res.results : [];
          },
          { force: Boolean(opts?.force) }
        );
        setDelegatedTasks(list);
      } catch {
        // Silent graceful fallback on dashboard
      } finally {
        setLoadingDelegated(false);
      }
    },
    [allowDelegated]
  );

  // Fetch personal active tasks (when permitted)
  const loadPersonalTasks = useCallback(
    async (opts?: { force?: boolean }) => {
      if (!allowPersonal) {
        setPersonalTasks([]);
        setLoadingPersonal(false);
        return;
      }
      const cached = getCached<PersonalTaskItem[]>(PERSONAL_ACTIVE_CACHE_KEY);
      if (cached) {
        setPersonalTasks(cached.data);
        setLoadingPersonal(false);
        if (!opts?.force && !isCacheStale(PERSONAL_ACTIVE_CACHE_KEY, DASHBOARD_SWR_TTL_MS)) {
          return;
        }
      } else {
        setLoadingPersonal(true);
      }

      try {
        const list = await fetchWithCache<PersonalTaskItem[]>(
          PERSONAL_ACTIVE_CACHE_KEY,
          async () => {
            const res = await api.getPersonalTasks('active');
            const items = Array.isArray(res?.results) ? res.results : [];
            return items.filter((t) => !t.is_completed);
          },
          { force: Boolean(opts?.force) }
        );
        setPersonalTasks(list);
      } catch {
        // Silent graceful fallback on dashboard
      } finally {
        setLoadingPersonal(false);
      }
    },
    [allowPersonal]
  );

  const ensureAssigneesLoaded = useCallback(async () => {
    if (!allowDelegate) return;
    const cached = getCached<TaskAssigneeOption[]>(ASSIGNEES_CACHE_KEY);
    if (cached && !isCacheStale(ASSIGNEES_CACHE_KEY, 120_000)) {
      setAssignees(cached.data);
      return;
    }
    try {
      const list = await fetchWithCache<TaskAssigneeOption[]>(
        ASSIGNEES_CACHE_KEY,
        async () => (await api.getTaskAssignees()).assignees || []
      );
      setAssignees(list);
    } catch {
      // ignore
    }
  }, [allowDelegate]);

  useEffect(() => {
    if (!currentUser?.id) return;
    if (allowDelegated) {
      loadDelegatedTasks();
    } else {
      setDelegatedTasks([]);
      setLoadingDelegated(false);
    }
    if (allowPersonal) {
      loadPersonalTasks();
    } else {
      setPersonalTasks([]);
      setLoadingPersonal(false);
    }
  }, [currentUser?.id, allowDelegated, allowPersonal, loadDelegatedTasks, loadPersonalTasks]);

  // Formatted today's date in Arabic with English digits
  const todayLabel = useMemo(
    () =>
      toLatinDigits(
        formatLatinDate(new Date(), {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
          year: 'numeric'
        })
      ),
    []
  );

  // Notifications sorted newest -> oldest, capped at 4 on the dashboard
  const sortedNotifications = useMemo(() => {
    return [...appNotifications].sort((a, b) => {
      const timeB = parseTimestamp(b.created_at) || parseTimestamp(b.expected_date);
      const timeA = parseTimestamp(a.created_at) || parseTimestamp(a.expected_date);
      return timeB - timeA;
    });
  }, [appNotifications]);

  const topNotifications = useMemo(
    () => sortedNotifications.slice(0, MAX_VISIBLE_NOTIFICATIONS),
    [sortedNotifications]
  );

  // Active delegated tasks partitioned into "مطلوبة مني" and "موكّلة مني"
  const { assignedToMeTasks, delegatedByMeTasks } = useMemo(() => {
    const isAdminScope = isSudo || hasManagePerms;
    const assigned: DelegatedTaskItem[] = [];
    const byMe: DelegatedTaskItem[] = [];

    for (const task of delegatedTasks) {
      if (task.status === 'completed' || task.status === 'cancelled') continue;
      if (isTaskAssignedToMe(task)) {
        assigned.push(task);
      }
      if (allowDelegate && (isAdminScope || isTaskDelegatedByMe(task))) {
        byMe.push(task);
      } else if (!allowDelegate && isTaskDelegatedByMe(task)) {
        byMe.push(task);
      }
    }

    const sortTasks = (list: DelegatedTaskItem[]) =>
      list.sort((a, b) => {
        if (a.is_overdue !== b.is_overdue) return a.is_overdue ? -1 : 1;
        if ((a.urgency_mode === 'urgent') !== (b.urgency_mode === 'urgent')) {
          return a.urgency_mode === 'urgent' ? -1 : 1;
        }
        return parseTimestamp(b.created_at) - parseTimestamp(a.created_at);
      });

    return {
      assignedToMeTasks: sortTasks(assigned),
      delegatedByMeTasks: sortTasks(byMe)
    };
  }, [delegatedTasks, allowDelegate, isSudo, hasManagePerms, isTaskAssignedToMe, isTaskDelegatedByMe]);

  const activeDelegatedList =
    delegatedTab === 'assigned_to_me' ? assignedToMeTasks : delegatedByMeTasks;
  const visibleDelegatedList = activeDelegatedList.slice(0, MAX_VISIBLE_DELEGATED);

  const visiblePersonalList = personalTasks.slice(0, MAX_VISIBLE_PERSONAL);

  // Navigate when clicking a notification row
  const handleNotificationClick = useCallback(
    (notif: AppNotification) => {
      markNotificationRead(notif.id);
      if (notif.kind === 'material_anomaly' || notif.stage === 'material_anomaly') {
        onNavigate('settings');
        window.setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('joneer:open-settings-tab', {
              detail: { tab: 'material_anomalies' }
            })
          );
        }, 50);
      } else if (notif.kind === 'cheque_due' || notif.stage === 'accounting_cheques') {
        onNavigate('accounting_cheques');
      } else if (notif.kind === 'task' || notif.stage === 'tasks') {
        onNavigate('tasks');
      } else if (notif.kind === 'material' || notif.stage === 'materials') {
        onNavigate('packaging_materials');
      } else if (notif.stage === 'finishing') {
        onNavigate('finishing');
      } else if (notif.stage === 'ironing') {
        onNavigate('ironing');
      } else if (notif.stage === 'packaging') {
        onNavigate('packing');
      } else if (notif.stage === 'dest') {
        onNavigate('dozens');
      } else if (notif.stage === 'sewing') {
        onNavigate('sewing');
      } else if (notif.stage === 'printing') {
        onNavigate('printing');
      } else if (notif.link_tab) {
        onNavigate(notif.link_tab);
      } else {
        onNavigate('qc');
      }
      setAllNotifsModalOpen(false);
    },
    [markNotificationRead, onNavigate]
  );

  // Create personal task (shared helper for both inline quick-add and modal)
  const createPersonalTaskItem = useCallback(
    async (payload: { title: string; notes?: string; due_at?: string | null }) => {
      const created = await api.createPersonalTask(payload);
      const next = [created, ...personalTasksRef.current.filter((item) => item.id !== created.id)];
      invalidateCache('tasks:personal');
      setCached(PERSONAL_ACTIVE_CACHE_KEY, next);
      setPersonalTasks(next);
      updateLocalTasksBadgeCounts({ personalOpenCount: next.length });
      return created;
    },
    [updateLocalTasksBadgeCounts]
  );

  const handleQuickAddPersonal = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickPersonalTitle.trim();
    if (!clean || addingQuickPersonal || !allowPersonal) return;
    setAddingQuickPersonal(true);
    try {
      await createPersonalTaskItem({ title: clean });
      setQuickPersonalTitle('');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إضافة المهمة الشخصية.', 'danger');
    } finally {
      setAddingQuickPersonal(false);
    }
  };

  const handleModalAddPersonal = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = modalPersonalTitle.trim();
    if (!clean || savingModalPersonal || !allowPersonal) return;
    setSavingModalPersonal(true);
    try {
      await createPersonalTaskItem({
        title: clean,
        notes: modalPersonalNotes.trim() || undefined,
        due_at: modalPersonalDue ? new Date(modalPersonalDue).toISOString() : null
      });
      setModalPersonalTitle('');
      setModalPersonalDue('');
      setModalPersonalNotes('');
      setPersonalModalOpen(false);
      addFlashMessage('تمت إضافة المهمة الشخصية بنجاح.', 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إضافة المهمة الشخصية.', 'danger');
    } finally {
      setSavingModalPersonal(false);
    }
  };

  const handleTogglePersonal = async (task: PersonalTaskItem) => {
    if (!allowPersonal || togglingPersonalId === task.id) return;
    setTogglingPersonalId(task.id);
    try {
      const updated = await api.togglePersonalTask(task.id);
      const next = updated.is_completed
        ? personalTasksRef.current.filter((item) => item.id !== task.id)
        : personalTasksRef.current.map((item) => (item.id === task.id ? updated : item));
      invalidateCache('tasks:personal');
      setCached(PERSONAL_ACTIVE_CACHE_KEY, next);
      setPersonalTasks(next);
      updateLocalTasksBadgeCounts({ personalOpenCount: next.length });
      if (updated.is_completed) {
        addFlashMessage('تم إنجاز المهمة الشخصية.', 'success');
      }
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحديث حالة المهمة.', 'danger');
    } finally {
      setTogglingPersonalId(null);
    }
  };

  const handleOpenDelegatedModal = () => {
    setNewTaskMenuOpen(false);
    if (allowDelegate) {
      ensureAssigneesLoaded();
      setDelegatedModalOpen(true);
    } else if (allowTasksHub) {
      onNavigate('tasks');
    }
  };

  const handleDelegatedSaved = (saved: DelegatedTaskItem) => {
    setDelegatedTasks((prev) => {
      const exists = prev.some((item) => item.id === saved.id);
      const next = exists
        ? prev.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...prev];
      setCached(DELEGATED_ALL_CACHE_KEY, next);
      return next;
    });
    syncDelegatedTaskHoldInModels(saved);
    refreshTasksSummary().catch(() => {});
    setDelegatedTab('delegated_by_me');
  };

  const canShowNewTaskButton = allowPersonal || allowDelegate || allowTasksHub;
  const greetingName = currentUser?.real_name?.trim() || currentUser?.username || 'بك';

  const renderNotificationRow = (notif: AppNotification) => {
    const accent = getNotificationAccent(notif.urgency);
    const timeLabel = formatNotificationTime(notif);
    return (
      <div
        key={notif.id}
        onClick={() => handleNotificationClick(notif)}
        className="px-4 py-2.5 flex items-center gap-3 hover:bg-slate-50/90 dark:hover:bg-[#28292c]/70 transition cursor-pointer group"
      >
        <span
          className={`w-2 h-2 rounded-full shrink-0 ${accent.dot}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-slate-600 dark:text-[#c4c7c5] line-clamp-1 leading-relaxed">
            <span className="font-bold text-slate-900 dark:text-[#e3e3e3]">
              {toLatinDigits(notif.title)}
            </span>
            {notif.message && (
              <>
                <span className="mx-1.5 text-slate-300 dark:text-[#5f6368]">·</span>
                <span>{toLatinDigits(notif.message)}</span>
              </>
            )}
          </p>
        </div>
        {timeLabel && (
          <span className="text-[11px] font-mono tabular-nums text-slate-400 dark:text-[#9aa0a6] shrink-0 whitespace-nowrap">
            {timeLabel}
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            dismissNotification(notif.id);
          }}
          title="تجاهل / مسح الإشعار"
          aria-label="تجاهل الإشعار"
          className="p-1 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  return (
    <div dir="rtl" className="max-w-7xl mx-auto space-y-5 animate-in fade-in duration-200">
      {/* 1. Simple Welcome Header + Single Primary Task Action */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-[26px] font-extrabold tracking-tight text-slate-900 dark:text-[#e3e3e3] truncate">
            أهلاً، {greetingName}
          </h1>
          <div className="mt-1 flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
            <Calendar className="w-3.5 h-3.5 shrink-0 text-slate-400 dark:text-[#9aa0a6]" />
            <span>{todayLabel}</span>
          </div>
        </div>

        {canShowNewTaskButton && (
          <div ref={newTaskMenuRef} className="relative self-start sm:self-auto shrink-0">
            <button
              type="button"
              onClick={() => setNewTaskMenuOpen((prev) => !prev)}
              aria-expanded={newTaskMenuOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white text-xs font-bold shadow-xs transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>مهمة جديدة</span>
              <ChevronDown
                className={`w-3.5 h-3.5 opacity-80 transition-transform ${
                  newTaskMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {newTaskMenuOpen && (
              <div
                role="menu"
                className="absolute end-0 mt-2 w-64 rounded-2xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shadow-xl p-1.5 z-40 animate-in fade-in zoom-in-95 duration-150"
              >
                {allowPersonal && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setNewTaskMenuOpen(false);
                      setPersonalModalOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-start hover:bg-slate-50 dark:hover:bg-[#28292c] transition cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                      <ListTodo className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-[#e3e3e3]">
                        إضافة مهمة شخصية
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] truncate">
                        قائمة مهامك الخاصة وتذكير سريع
                      </p>
                    </div>
                  </button>
                )}

                {(allowDelegate || allowTasksHub) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleOpenDelegatedModal}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-start hover:bg-slate-50 dark:hover:bg-[#28292c] transition cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                      <UserPlus className="w-4 h-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 dark:text-[#e3e3e3]">
                        {allowDelegate ? 'توكيل مهمة لموظف' : 'فتح مركز المهام'}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] truncate">
                        {allowDelegate
                          ? 'توجيه مهمة ومتابعة حالة التنفيذ'
                          : 'الانتقال المباشر لإدارة المهام'}
                      </p>
                    </div>
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      {isInitialStateLoading && !isStateLoaded && (
        <div className="bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-800/60 rounded-2xl px-4 py-3 flex items-center gap-3 text-indigo-800 dark:text-indigo-200 text-xs font-bold shadow-2xs">
          <Loader2 className="w-4 h-4 animate-spin shrink-0 text-indigo-600 dark:text-indigo-400" />
          <span>جارٍ تحميل البيانات من السيرفر...</span>
        </div>
      )}

      {!isInitialStateLoading && stateLoadError && !isStateLoaded && (
        <div className="bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/70 rounded-2xl px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-extrabold text-rose-900 dark:text-rose-200">
                تعذر تحميل بيانات النظام من السيرفر
              </p>
              <p className="text-xs text-rose-700 dark:text-rose-300 mt-0.5">{stateLoadError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void refreshState()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      )}

      {/* 2. Compact Online Strip */}
      <section
        aria-label="المتصلون الآن"
        className="bg-white dark:bg-[#1e1f20] border border-slate-200/80 dark:border-[#3c4043] rounded-2xl px-4 py-2.5 shadow-2xs"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-2 shrink-0 pe-3 sm:border-e border-slate-200/80 dark:border-[#3c4043]">
            <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
              المتصلون الآن
            </span>
            <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60">
              {toLatinDigits(onlineUsers.length)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
            {onlineUsers.length > 0 ? (
              onlineUsers.map((u) => {
                const fullName = u.real_name?.trim() || u.username;
                const roleLabel = u.role?.trim() || 'موظف تشغيل';
                return (
                  <div
                    key={u.id}
                    title={`${fullName} — ${roleLabel}`}
                    className="inline-flex items-center gap-1.5 ps-1 pe-2.5 py-0.5 rounded-full bg-slate-50 dark:bg-[#28292c] border border-slate-200/80 dark:border-[#3c4043] hover:border-emerald-300 dark:hover:border-emerald-700/70 transition max-w-[165px]"
                  >
                    <div className="relative shrink-0">
                      <UserAvatar
                        src={u.avatar}
                        name={u.real_name}
                        username={u.username}
                        sizeClass="w-5 h-5 text-[10px]"
                        fallbackClassName="bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 font-bold"
                      />
                      <span
                        className="absolute -bottom-0.5 -end-0.5 w-2 h-2 rounded-full bg-emerald-500 ring-1 ring-white dark:ring-[#28292c]"
                        aria-hidden="true"
                      />
                    </div>
                    <span className="text-[11px] font-semibold text-slate-700 dark:text-[#e3e3e3] truncate">
                      {shortDisplayName(fullName)}
                    </span>
                  </div>
                );
              })
            ) : isInitialStateLoading ? (
              <div className="flex items-center gap-2">
                <span className="h-5 w-24 rounded-full bg-slate-100 dark:bg-[#28292c] animate-pulse" />
                <span className="h-5 w-20 rounded-full bg-slate-100 dark:bg-[#28292c] animate-pulse" />
              </div>
            ) : (
              <span className="text-xs text-slate-400 dark:text-[#9aa0a6]">
                لا يوجد متصلون حالياً
              </span>
            )}
          </div>
        </div>
      </section>

      {/* 3. Real Compact Notifications Section (Max 4 Slim Rows) */}
      <section
        aria-label="التنبيهات والإشعارات"
        className="bg-white dark:bg-[#1e1f20] border border-slate-200/80 dark:border-[#3c4043] rounded-2xl shadow-2xs overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-100 dark:border-[#3c4043]/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Bell className="w-4 h-4 text-slate-600 dark:text-[#c4c7c5] shrink-0" />
            <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
              التنبيهات والإشعارات
            </h2>
            <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200/80 dark:border-[#3c4043]">
              {toLatinDigits(sortedNotifications.length)}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {sortedNotifications.length > MAX_VISIBLE_NOTIFICATIONS && (
              <button
                type="button"
                onClick={() => setAllNotifsModalOpen(true)}
                className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition cursor-pointer"
              >
                عرض الكل ({toLatinDigits(sortedNotifications.length)})
              </button>
            )}
            {sortedNotifications.length > 0 && (
              <button
                type="button"
                onClick={dismissAllNotifications}
                title="مسح جميع الإشعارات"
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/60 border border-rose-200/70 dark:border-rose-800/50 transition cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>مسح الكل</span>
              </button>
            )}
          </div>
        </div>

        {topNotifications.length > 0 ? (
          <div className="divide-y divide-slate-100 dark:divide-[#3c4043]/60">
            {topNotifications.map((notif) => renderNotificationRow(notif))}
          </div>
        ) : isInitialStateLoading ? (
          <div className="p-4 space-y-2">
            <div className="h-8 rounded-xl bg-slate-100/80 dark:bg-[#28292c] animate-pulse" />
            <div className="h-8 rounded-xl bg-slate-100/80 dark:bg-[#28292c] animate-pulse" />
          </div>
        ) : (
          <div className="px-4 py-5 flex items-center justify-center gap-2 text-xs text-slate-400 dark:text-[#9aa0a6]">
            <BellOff className="w-4 h-4 opacity-70" />
            <span>لا توجد تنبيهات جديدة حالياً</span>
          </div>
        )}
      </section>

      {/* 4. Balanced 2-Column Tasks Grid (Delegated + Personal) */}
      <section
        aria-label="المهام اليومية"
        className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start"
      >
        {/* Card 1: Delegated Tasks (مطلوبة مني / موكّلة مني) */}
        <div className="bg-white dark:bg-[#1e1f20] border border-slate-200/80 dark:border-[#3c4043] rounded-2xl shadow-2xs overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-[#3c4043]/80 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
              <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                المهام المطلوبة والموكّلة
              </h2>
            </div>

            {allowTasksHub && (
              <button
                type="button"
                onClick={() => onNavigate('tasks')}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition cursor-pointer"
              >
                <span>فتح مركز المهام</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {allowDelegated ? (
            <>
              {/* Lightweight scope toggle */}
              <div className="px-4 pt-3 pb-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDelegatedTab('assigned_to_me')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                    delegatedTab === 'assigned_to_me'
                      ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/60'
                      : 'text-slate-600 dark:text-[#9aa0a6] hover:bg-slate-100 dark:hover:bg-[#28292c] border border-transparent'
                  }`}
                >
                  <span>مطلوبة مني</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-80">
                    {toLatinDigits(assignedToMeTasks.length)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setDelegatedTab('delegated_by_me')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                    delegatedTab === 'delegated_by_me'
                      ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800/60'
                      : 'text-slate-600 dark:text-[#9aa0a6] hover:bg-slate-100 dark:hover:bg-[#28292c] border border-transparent'
                  }`}
                >
                  <span>موكّلة مني</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-80">
                    {toLatinDigits(delegatedByMeTasks.length)}
                  </span>
                </button>
              </div>

              {loadingDelegated ? (
                <div className="p-4 space-y-2.5">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="h-12 rounded-xl bg-slate-100/80 dark:bg-[#28292c] animate-pulse"
                    />
                  ))}
                </div>
              ) : visibleDelegatedList.length === 0 ? (
                <div className="px-4 py-10 text-center space-y-2">
                  <CheckCircle2 className="w-7 h-7 mx-auto text-slate-300 dark:text-[#5f6368]" />
                  <p className="text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    {delegatedTab === 'assigned_to_me'
                      ? 'لا توجد مهام نشطة مطلوبة منك حالياً'
                      : 'لا توجد مهام نشطة موكّلة منك حالياً'}
                  </p>
                  {delegatedTab === 'delegated_by_me' && allowDelegate && (
                    <button
                      type="button"
                      onClick={handleOpenDelegatedModal}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>توكيل مهمة جديدة</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#3c4043]/60">
                  {visibleDelegatedList.map((task) => {
                    const statusMeta = getDelegatedStatusMeta(task.status, task.status_label);
                    const isAssignedTab = delegatedTab === 'assigned_to_me';

                    // Resolve counterpart (sender for assigned_to_me, assignee for delegated_by_me)
                    const firstAssignee =
                      Array.isArray(task.assignees) && task.assignees.length > 0
                        ? task.assignees[0]
                        : null;
                    const extraAssigneesCount =
                      Array.isArray(task.assignees) && task.assignees.length > 1
                        ? task.assignees.length - 1
                        : 0;

                    const senderUser =
                      (task.created_by_id ? usersById.get(String(task.created_by_id)) : undefined) ||
                      (task.created_by_name ? usersByName.get(task.created_by_name.trim()) : undefined);
                    const assigneeUser =
                      (firstAssignee?.id ? usersById.get(String(firstAssignee.id)) : undefined) ||
                      (task.assignee_id ? usersById.get(String(task.assignee_id)) : undefined) ||
                      (task.assignee_name ? usersByName.get(task.assignee_name.trim()) : undefined);

                    const personName = isAssignedTab
                      ? task.created_by_name || senderUser?.real_name || 'إدارة النظام'
                      : firstAssignee?.real_name ||
                        task.assignee_name ||
                        assigneeUser?.real_name ||
                        'موظف';
                    const personAvatar = isAssignedTab
                      ? senderUser?.avatar
                      : firstAssignee?.avatar || assigneeUser?.avatar;
                    const personUsername = isAssignedTab
                      ? senderUser?.username
                      : firstAssignee?.username || assigneeUser?.username;

                    const dueLabel = formatTaskDue(task.due_date);

                    return (
                      <div
                        key={task.id}
                        onClick={() => {
                          if (allowTasksHub) onNavigate('tasks');
                        }}
                        className={`px-4 py-3 flex items-center gap-3 transition ${
                          allowTasksHub
                            ? 'hover:bg-slate-50/90 dark:hover:bg-[#28292c]/70 cursor-pointer'
                            : ''
                        }`}
                      >
                        <UserAvatar
                          src={personAvatar}
                          name={personName}
                          username={personUsername}
                          sizeClass="w-8 h-8 text-xs"
                          fallbackClassName="bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-bold"
                        />

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-xs sm:text-[13px] font-bold text-slate-900 dark:text-[#e3e3e3] truncate">
                              {toLatinDigits(task.title)}
                            </p>
                            {task.urgency_mode === 'urgent' && (
                              <span className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200/70 dark:border-rose-800/60">
                                عاجل
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                            <span className="truncate max-w-[170px]">
                              {isAssignedTab ? 'من: ' : 'إلى: '}
                              <span className="font-medium text-slate-700 dark:text-[#c4c7c5]">
                                {shortDisplayName(personName)}
                              </span>
                              {!isAssignedTab && extraAssigneesCount > 0 && (
                                <span className="ms-1 font-mono text-[10px] text-indigo-600 dark:text-indigo-400">
                                  +{toLatinDigits(extraAssigneesCount)}
                                </span>
                              )}
                            </span>
                            {task.linked_model_code && (
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]">
                                {toLatinDigits(task.linked_model_code)}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${statusMeta.className}`}
                          >
                            {statusMeta.label}
                          </span>
                          {dueLabel && (
                            <span
                              className={`inline-flex items-center gap-1 text-[10px] font-mono tabular-nums ${
                                task.is_overdue
                                  ? 'text-rose-600 dark:text-rose-400 font-bold'
                                  : 'text-slate-400 dark:text-[#9aa0a6]'
                              }`}
                            >
                              {task.is_overdue ? (
                                <AlertCircle className="w-3 h-3" />
                              ) : (
                                <Clock className="w-3 h-3" />
                              )}
                              <span>{dueLabel}</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {activeDelegatedList.length > MAX_VISIBLE_DELEGATED && allowTasksHub && (
                <div className="px-4 py-2.5 border-t border-slate-100 dark:border-[#3c4043]/70 bg-slate-50/50 dark:bg-[#28292c]/30 text-center">
                  <button
                    type="button"
                    onClick={() => onNavigate('tasks')}
                    className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    عرض باقي المهام (+{toLatinDigits(activeDelegatedList.length - MAX_VISIBLE_DELEGATED)})
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="px-4 py-10 text-center text-xs text-slate-400 dark:text-[#9aa0a6]">
              لا تتوفر صلاحية عرض المهام الموكّلة حالياً
            </div>
          )}
        </div>

        {/* Card 2: Personal Tasks (مهامك الشخصية) */}
        <div className="bg-white dark:bg-[#1e1f20] border border-slate-200/80 dark:border-[#3c4043] rounded-2xl shadow-2xs overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-[#3c4043]/80 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ListTodo className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <h2 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                مهامك الشخصية
              </h2>
              {allowPersonal && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200/80 dark:border-[#3c4043]">
                  {toLatinDigits(personalTasks.length)}
                </span>
              )}
            </div>

            {allowTasksHub && (
              <button
                type="button"
                onClick={() => onNavigate('tasks')}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition cursor-pointer"
              >
                <span>مركز المهام</span>
                <ArrowUpLeft className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {allowPersonal ? (
            <>
              {/* Quick inline add bar */}
              <form
                onSubmit={handleQuickAddPersonal}
                className="px-4 py-2.5 border-b border-slate-100 dark:border-[#3c4043]/70 bg-slate-50/50 dark:bg-[#28292c]/30 flex items-center gap-2"
              >
                <input
                  type="text"
                  value={quickPersonalTitle}
                  onChange={(e) => setQuickPersonalTitle(e.target.value)}
                  placeholder="أضف مهمة شخصية سريعة واضغط Enter..."
                  disabled={addingQuickPersonal}
                  className="flex-1 min-w-0 bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-xl px-3 py-1.5 text-xs text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 transition"
                />
                <button
                  type="submit"
                  disabled={!quickPersonalTitle.trim() || addingQuickPersonal}
                  title="إضافة سريعة"
                  aria-label="إضافة مهمة شخصية سريعة"
                  className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed text-white transition cursor-pointer shrink-0"
                >
                  {addingQuickPersonal ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                </button>
              </form>

              {loadingPersonal ? (
                <div className="p-4 space-y-2.5">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      className="h-11 rounded-xl bg-slate-100/80 dark:bg-[#28292c] animate-pulse"
                    />
                  ))}
                </div>
              ) : visiblePersonalList.length === 0 ? (
                <div className="px-4 py-10 text-center space-y-1.5">
                  <CheckCircle2 className="w-7 h-7 mx-auto text-emerald-500/60" />
                  <p className="text-xs font-medium text-slate-500 dark:text-[#9aa0a6]">
                    لا توجد مهام شخصية معلّقة — يومك منظّم!
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-[#3c4043]/60">
                  {visiblePersonalList.map((task) => {
                    const isBusy = togglingPersonalId === task.id;
                    const dueLabel = formatTaskDue(task.due_at);
                    const isDuePast = Boolean(task.due_at && parseTimestamp(task.due_at) < Date.now());

                    return (
                      <div
                        key={task.id}
                        className="px-4 py-2.5 flex items-center gap-3 hover:bg-slate-50/80 dark:hover:bg-[#28292c]/60 transition group"
                      >
                        <button
                          type="button"
                          onClick={() => handleTogglePersonal(task)}
                          disabled={isBusy}
                          title="تعليم كمكتملة"
                          aria-label={`تعليم المهمة "${task.title}" كمكتملة`}
                          className="w-5 h-5 rounded-full border-2 border-slate-300 dark:border-[#5f6368] hover:border-emerald-500 dark:hover:border-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 flex items-center justify-center transition cursor-pointer shrink-0 disabled:opacity-50"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                          )}
                        </button>

                        <div className="min-w-0 flex-1">
                          <p className="text-xs sm:text-[13px] font-semibold text-slate-800 dark:text-[#e3e3e3] truncate">
                            {toLatinDigits(task.title)}
                          </p>
                          {task.notes && (
                            <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] line-clamp-1">
                              {toLatinDigits(task.notes)}
                            </p>
                          )}
                        </div>

                        {dueLabel && (
                          <span
                            className={`inline-flex items-center gap-1 text-[10px] font-mono tabular-nums shrink-0 whitespace-nowrap ${
                              isDuePast
                                ? 'text-rose-600 dark:text-rose-400 font-bold'
                                : 'text-slate-400 dark:text-[#9aa0a6]'
                            }`}
                          >
                            <Clock className="w-3 h-3" />
                            <span>{dueLabel}</span>
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {personalTasks.length > MAX_VISIBLE_PERSONAL && allowTasksHub && (
                <div className="px-4 py-2.5 border-t border-slate-100 dark:border-[#3c4043]/70 bg-slate-50/50 dark:bg-[#28292c]/30 text-center">
                  <button
                    type="button"
                    onClick={() => onNavigate('tasks')}
                    className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    عرض باقي المهام الشخصية (+{toLatinDigits(personalTasks.length - MAX_VISIBLE_PERSONAL)})
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="px-4 py-10 text-center text-xs text-slate-400 dark:text-[#9aa0a6]">
              لا تتوفر صلاحية المهام الشخصية حالياً
            </div>
          )}
        </div>
      </section>

      {/* Lightweight Modal: Add Personal Task (from Header "+ مهمة جديدة") */}
      {personalModalOpen && allowPersonal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPersonalModalOpen(false)}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ListTodo className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                  إضافة مهمة شخصية
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPersonalModalOpen(false)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleModalAddPersonal} className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                  عنوان المهمة *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={modalPersonalTitle}
                  onChange={(e) => setModalPersonalTitle(e.target.value)}
                  placeholder="مثال: مراجعة تسليمات المطبعة اليوم"
                  className="w-full rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3 py-2 text-xs text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                  موعد التذكير (اختياري)
                </label>
                <input
                  type="datetime-local"
                  value={modalPersonalDue}
                  onChange={(e) => setModalPersonalDue(e.target.value)}
                  className="w-full rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3 py-2 text-xs font-mono text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-[#c4c7c5] mb-1">
                  ملاحظات (اختياري)
                </label>
                <textarea
                  rows={2}
                  value={modalPersonalNotes}
                  onChange={(e) => setModalPersonalNotes(e.target.value)}
                  placeholder="تفاصيل إضافية مختصرة..."
                  className="w-full rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] px-3 py-2 text-xs text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500 resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPersonalModalOpen(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={!modalPersonalTitle.trim() || savingModalPersonal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition cursor-pointer"
                >
                  {savingModalPersonal ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>حفظ المهمة</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delegated Task Creation Modal (mounted only when open) */}
      {delegatedModalOpen && allowDelegate && (
        <DelegatedTaskModal
          isOpen={delegatedModalOpen}
          editingTask={null}
          assignees={assignees}
          onClose={() => setDelegatedModalOpen(false)}
          onSaved={handleDelegatedSaved}
        />
      )}

      {/* All Notifications Compact Modal */}
      {allNotifsModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setAllNotifsModalOpen(false)}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl max-h-[80vh] bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-2xl overflow-hidden flex flex-col animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="px-4 py-3 border-b border-slate-100 dark:border-[#3c4043] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-slate-600 dark:text-[#c4c7c5]" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-[#e3e3e3]">
                  جميع التنبيهات والإشعارات
                </h3>
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-mono font-bold tabular-nums bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5]">
                  {toLatinDigits(sortedNotifications.length)}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {sortedNotifications.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      dismissAllNotifications();
                      setAllNotifsModalOpen(false);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-rose-600 dark:text-rose-400 bg-rose-50/70 dark:bg-rose-950/30 hover:bg-rose-100 dark:hover:bg-rose-950/60 border border-rose-200/70 dark:border-rose-800/50 transition cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>مسح الكل</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAllNotifsModalOpen(false)}
                  aria-label="إغلاق"
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-[#e3e3e3] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto divide-y divide-slate-100 dark:divide-[#3c4043]/60">
              {sortedNotifications.length > 0 ? (
                sortedNotifications.map((notif) => renderNotificationRow(notif))
              ) : (
                <div className="px-4 py-8 flex items-center justify-center gap-2 text-xs text-slate-400 dark:text-[#9aa0a6]">
                  <BellOff className="w-4 h-4 opacity-70" />
                  <span>لا توجد تنبيهات جديدة حالياً</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
