import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  BellRing,
  Calendar,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  Edit2,
  ExternalLink,
  Image as ImageIcon,
  ListTodo,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldOff,
  Sparkles,
  Trash2,
  UserCheck,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { DelegatedTaskModal } from './DelegatedTaskModal';
import { ExecutiveDashboardView } from './ExecutiveDashboardView';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';
import type {
  DelegatedTaskItem,
  PersonalTaskItem,
  TaskAssigneeOption,
  TasksSummaryResponse
} from '../types';
import {
  formatLatinDate,
  formatLatinDateTime,
  formatLatinNumber,
  toLatinDigits
} from '../utils/latinDigits';
import { resolveChatMediaUrl } from '../utils/chatMedia';
import {
  fetchWithCache,
  getCached,
  invalidateCache,
  isCacheStale,
  setCached
} from '../utils/viewDataCache';

const TASKS_SWR_TTL_MS = 30_000;

interface DelegatedScopePayload {
  results: DelegatedTaskItem[];
  counts: {
    assigned_to_me: number;
    delegated_by_me: number;
    pending_approval: number;
    completed: number;
  };
}

interface TasksHubViewProps {
  onNavigate: (tab: string, modelId?: string) => void;
  initialSubTab?: MainTab;
  subTabTrigger?: number;
}

type MainTab = 'delegated' | 'automated' | 'personal';
type DelegatedScope = 'assigned_to_me' | 'delegated_by_me' | 'pending_approval' | 'completed';

/** تحويل تاريخ ISO إلى صيغة محلية (YYYY-MM-DDTHH:mm) لحقل datetime-local بدون انزياح منطقة زمنية. */
function toLocalDateTimeInputValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** عرض صورة مرفق المهمة (تدعم روابط R2 المباشرة وأيضاً /api/tasks/local-media/ بمصادقة). */
const TaskImageThumb: React.FC<{ src: string; alt: string; onZoom: (resolved: string) => void }> = ({
  src,
  alt,
  onZoom
}) => {
  const resolved = resolveChatMediaUrl(src);
  const needsAuth = resolved.includes('/api/tasks/local-media/');
  const [effectiveUrl, setEffectiveUrl] = useState<string>(needsAuth ? '' : resolved);

  useEffect(() => {
    if (!resolved) {
      setEffectiveUrl('');
      return;
    }
    if (!needsAuth) {
      setEffectiveUrl(resolved);
      return;
    }
    let cancelled = false;
    let blobUrl = '';
    const token =
      typeof window !== 'undefined' ? localStorage.getItem('factory_erp_auth_token') || '' : '';
    fetch(resolved, {
      headers: token ? { Authorization: `Bearer ${token}`, 'X-Auth-Token': token } : {}
    })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        blobUrl = URL.createObjectURL(blob);
        setEffectiveUrl(blobUrl);
      })
      .catch(() => {
        if (!cancelled) setEffectiveUrl('');
      });
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [resolved, needsAuth]);

  if (!effectiveUrl) return null;

  return (
    <button
      type="button"
      onClick={() => onZoom(effectiveUrl)}
      className="group relative rounded-xl overflow-hidden border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] w-24 h-20 shrink-0 cursor-pointer"
      title="اضغط لتكبير الصورة"
    >
      <img src={effectiveUrl} alt={alt} className="w-full h-full object-cover" />
      <span className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition flex items-center justify-center">
        <ImageIcon className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition" />
      </span>
    </button>
  );
};

export const TasksHubView: React.FC<TasksHubViewProps> = ({
  onNavigate,
  initialSubTab,
  subTabTrigger
}) => {
  const {
    currentUser,
    canAccessTasksPersonal,
    canAccessTasksAutomated,
    canAccessTasksDelegated,
    canDelegateTasks,
    addFlashMessage,
    refreshState,
    refreshTasksSummary
  } = useApp();

  const allowDelegated = canAccessTasksDelegated() || canDelegateTasks();
  const allowDelegate = canDelegateTasks();
  const allowAutomated = canAccessTasksAutomated();
  const allowPersonal = canAccessTasksPersonal();
  const isSudo =
    Boolean(currentUser?.is_sudo) || currentUser?.username?.toLowerCase() === 'sudo';
  const myUserKey = isSudo ? 'user-sudo' : String(currentUser?.id || '');

  const availableTabs = useMemo<MainTab[]>(() => {
    const tabs: MainTab[] = [];
    if (allowDelegated) tabs.push('delegated');
    if (allowAutomated) tabs.push('automated');
    if (allowPersonal) tabs.push('personal');
    return tabs;
  }, [allowDelegated, allowAutomated, allowPersonal]);

  const [mainTab, setMainTab] = useState<MainTab>(() =>
    initialSubTab && availableTabs.includes(initialSubTab)
      ? initialSubTab
      : availableTabs[0] || 'personal'
  );
  useEffect(() => {
    if (availableTabs.length > 0 && !availableTabs.includes(mainTab)) {
      setMainTab(availableTabs[0]);
    }
  }, [availableTabs, mainTab]);

  useEffect(() => {
    if (initialSubTab && availableTabs.includes(initialSubTab)) {
      setMainTab(initialSubTab);
    }
  }, [initialSubTab, subTabTrigger, availableTabs]);

  // Summary counts (hydrated synchronously from SWR cache for 0ms tab switching)
  const [summary, setSummary] = useState<TasksSummaryResponse | null>(
    () => getCached<TasksSummaryResponse>('tasks:summary')?.data ?? null
  );

  // Delegated state
  const [delegatedScope, setDelegatedScope] = useState<DelegatedScope>('assigned_to_me');
  const initialDelegatedCache = getCached<DelegatedScopePayload>('tasks:delegated:assigned_to_me')?.data;
  const [delegatedTasks, setDelegatedTasks] = useState<DelegatedTaskItem[]>(
    () => initialDelegatedCache?.results ?? []
  );
  const [delegatedCounts, setDelegatedCounts] = useState(
    () =>
      initialDelegatedCache?.counts ?? {
        assigned_to_me: 0,
        delegated_by_me: 0,
        pending_approval: 0,
        completed: 0
      }
  );
  const [delegatedSearch, setDelegatedSearch] = useState('');
  const [loadingDelegated, setLoadingDelegated] = useState<boolean>(() => !initialDelegatedCache);
  const [revalidatingDelegated, setRevalidatingDelegated] = useState<boolean>(false);
  const [assignees, setAssignees] = useState<TaskAssigneeOption[]>(
    () => getCached<TaskAssigneeOption[]>('tasks:assignees')?.data ?? []
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<DelegatedTaskItem | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<number | null>(null);

  // Action prompts (complete note / reject note / override gate reason)
  const [promptState, setPromptState] = useState<{
    kind: 'complete' | 'reject' | 'override';
    task: DelegatedTaskItem;
  } | null>(null);
  const [promptText, setPromptText] = useState('');
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);

  // Personal state (hydrated synchronously from SWR cache)
  const initialPersonalCache = getCached<PersonalTaskItem[]>('tasks:personal')?.data;
  const [personalTasks, setPersonalTasks] = useState<PersonalTaskItem[]>(
    () => initialPersonalCache ?? []
  );
  const [personalFilter, setPersonalFilter] = useState<'active' | 'completed'>('active');
  const [loadingPersonal, setLoadingPersonal] = useState<boolean>(() => !initialPersonalCache);
  const [revalidatingPersonal, setRevalidatingPersonal] = useState<boolean>(false);
  const [automatedRefreshTick, setAutomatedRefreshTick] = useState<number>(0);
  const [newPersonalTitle, setNewPersonalTitle] = useState('');
  const [newPersonalDue, setNewPersonalDue] = useState('');
  const [newPersonalNotes, setNewPersonalNotes] = useState('');
  const [addingPersonal, setAddingPersonal] = useState(false);
  const [editingPersonalId, setEditingPersonalId] = useState<number | null>(null);
  const [editPersonalTitle, setEditPersonalTitle] = useState('');
  const [editPersonalNotes, setEditPersonalNotes] = useState('');
  const [editPersonalDue, setEditPersonalDue] = useState('');

  const loadSummary = useCallback(
    async (opts?: { force?: boolean }) => {
      const cacheKey = 'tasks:summary';
      const cached = getCached<TasksSummaryResponse>(cacheKey);
      if (cached) {
        setSummary(cached.data);
        if (!opts?.force && !isCacheStale(cacheKey, TASKS_SWR_TTL_MS)) {
          return;
        }
      }
      try {
        const res = await fetchWithCache(cacheKey, () => api.getTasksSummary(), {
          force: Boolean(opts?.force)
        });
        setSummary(res);
      } catch {
        // ignore
      }
      if (opts?.force) {
        refreshTasksSummary();
      }
    },
    [refreshTasksSummary]
  );

  const loadDelegated = useCallback(
    async (scope: DelegatedScope = delegatedScope, opts?: { force?: boolean }) => {
      if (!allowDelegated) return;
      const cacheKey = `tasks:delegated:${scope}`;
      const cached = getCached<DelegatedScopePayload>(cacheKey);

      if (cached) {
        // Instant 0ms render from cache — NO loading spinner!
        setDelegatedTasks(cached.data.results);
        setDelegatedCounts(cached.data.counts);
        setLoadingDelegated(false);
        if (!opts?.force && !isCacheStale(cacheKey, TASKS_SWR_TTL_MS)) {
          return;
        }
        setRevalidatingDelegated(true);
      } else {
        // True cold first load only
        setLoadingDelegated(true);
      }

      try {
        const res = await fetchWithCache<DelegatedScopePayload>(
          cacheKey,
          async () => {
            const raw = await api.getDelegatedTasks({ scope });
            return {
              results: raw.results || [],
              counts: raw.counts || {
                assigned_to_me: 0,
                delegated_by_me: 0,
                pending_approval: 0,
                completed: 0
              }
            };
          },
          { force: Boolean(opts?.force) }
        );
        setDelegatedTasks(res.results);
        setDelegatedCounts(res.counts);
      } catch (err: any) {
        if (!cached) {
          addFlashMessage(err?.message || 'تعذر تحميل المهام الموكلة.', 'danger');
        }
      } finally {
        setLoadingDelegated(false);
        setRevalidatingDelegated(false);
      }
    },
    [allowDelegated, delegatedScope, addFlashMessage]
  );

  const loadAssignees = useCallback(
    async (opts?: { force?: boolean }) => {
      if (!allowDelegate) return;
      const cacheKey = 'tasks:assignees';
      const cached = getCached<TaskAssigneeOption[]>(cacheKey);
      if (cached) {
        setAssignees(cached.data);
        if (!opts?.force && !isCacheStale(cacheKey, 120_000)) return;
      }
      try {
        const list = await fetchWithCache(
          cacheKey,
          async () => (await api.getTaskAssignees()).assignees || [],
          { force: Boolean(opts?.force) }
        );
        setAssignees(list);
      } catch {
        // ignore
      }
    },
    [allowDelegate]
  );

  const loadPersonal = useCallback(
    async (opts?: { force?: boolean }) => {
      if (!allowPersonal) return;
      const cacheKey = 'tasks:personal';
      const cached = getCached<PersonalTaskItem[]>(cacheKey);
      if (cached) {
        // Instant 0ms render from cache — NO loading spinner!
        setPersonalTasks(cached.data);
        setLoadingPersonal(false);
        if (!opts?.force && !isCacheStale(cacheKey, TASKS_SWR_TTL_MS)) {
          return;
        }
        setRevalidatingPersonal(true);
      } else {
        setLoadingPersonal(true);
      }
      try {
        const list = await fetchWithCache(
          cacheKey,
          async () => (await api.getPersonalTasks()).results || [],
          { force: Boolean(opts?.force) }
        );
        setPersonalTasks(list);
      } catch (err: any) {
        if (!cached) {
          addFlashMessage(err?.message || 'تعذر تحميل المهام الشخصية.', 'danger');
        }
      } finally {
        setLoadingPersonal(false);
        setRevalidatingPersonal(false);
      }
    },
    [allowPersonal, addFlashMessage]
  );

  useEffect(() => {
    loadSummary();
    if (allowDelegated) {
      loadDelegated(delegatedScope);
      loadAssignees();
    }
    if (allowPersonal) {
      loadPersonal();
    }
  }, [loadSummary, allowDelegated, allowPersonal, loadAssignees, loadPersonal]);

  useEffect(() => {
    if (allowDelegated && mainTab === 'delegated') {
      loadDelegated(delegatedScope);
    } else if (allowPersonal && mainTab === 'personal') {
      loadPersonal();
    }
  }, [delegatedScope, mainTab, allowDelegated, allowPersonal, loadDelegated, loadPersonal]);

  // Live sync when the 30s background reminder checker fires personal reminders
  useEffect(() => {
    if (!allowPersonal || typeof window === 'undefined') return;
    const onRemindersFired = (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      const fired: Array<{ id: number; reminded_at?: string | null }> = Array.isArray(
        detail?.reminders
      )
        ? detail.reminders
        : [];
      if (fired.length === 0) return;
      const byId = new Map<number, string | null>();
      for (const r of fired) {
        if (r && typeof r.id === 'number') {
          byId.set(r.id, r.reminded_at ?? new Date().toISOString());
        }
      }
      if (byId.size === 0) return;
      setPersonalTasks((prev) => {
        const next = prev.map((t) =>
          byId.has(t.id) ? { ...t, reminded_at: byId.get(t.id) ?? t.reminded_at } : t
        );
        setCached('tasks:personal', next);
        return next;
      });
    };
    window.addEventListener('joneer:personal-reminders-fired', onRemindersFired);
    return () => {
      window.removeEventListener('joneer:personal-reminders-fired', onRemindersFired);
    };
  }, [allowPersonal]);

  // Filtered Delegated Tasks
  const filteredDelegated = useMemo(() => {
    const q = toLatinDigits(delegatedSearch).trim().toLowerCase();
    if (!q) return delegatedTasks;
    return delegatedTasks.filter(
      (t) =>
        (t.title || '').toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (t.assignee_name || '').toLowerCase().includes(q) ||
        (t.created_by_name || '').toLowerCase().includes(q) ||
        (t.linked_model_code || '').toLowerCase().includes(q)
    );
  }, [delegatedTasks, delegatedSearch]);

  // Delegated actions — immediately invalidate SWR cache after every local write
  const handleAcknowledge = async (task: DelegatedTaskItem) => {
    setBusyTaskId(task.id);
    try {
      await api.acknowledgeDelegatedTask(task.id);
      invalidateCache('tasks:delegated:');
      invalidateCache('tasks:summary');
      addFlashMessage('تم تأكيد استلام المهمة وبدء التنفيذ.', 'success');
      await Promise.all([
        loadDelegated(delegatedScope, { force: true }),
        loadSummary({ force: true })
      ]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تأكيد استلام المهمة.', 'danger');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleApprove = async (task: DelegatedTaskItem) => {
    setBusyTaskId(task.id);
    try {
      await api.approveDelegatedTask(task.id);
      invalidateCache('tasks:delegated:');
      invalidateCache('tasks:summary');
      addFlashMessage('تمت الموافقة وإغلاق المهمة وفك أي إيقاف مرتبط بها.', 'success');
      await Promise.all([
        loadDelegated(delegatedScope, { force: true }),
        loadSummary({ force: true }),
        refreshState()
      ]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر اعتماد المهمة.', 'danger');
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleConfirmPrompt = async () => {
    if (!promptState) return;
    const { kind, task } = promptState;
    setBusyTaskId(task.id);
    try {
      if (kind === 'complete') {
        const updated = await api.completeDelegatedTask(task.id, promptText.trim());
        addFlashMessage(
          updated.status === 'pending_approval'
            ? 'تم تسليم المهمة وبانتظار موافقة المدير لفك الإيقاف والإغلاق.'
            : 'تم إتمام وإغلاق المهمة بنجاح.',
          'success'
        );
      } else if (kind === 'reject') {
        await api.rejectDelegatedTask(task.id, promptText.trim());
        addFlashMessage('تم إرجاع المهمة للموظف للتعديل.', 'info');
      } else if (kind === 'override') {
        await api.overrideDelegatedTaskGate(task.id, promptText.trim());
        addFlashMessage('تم فك إيقاف الموديل اضطرارياً وتسجيل الإجراء في سجل التدقيق.', 'warning');
      }
      invalidateCache('tasks:delegated:');
      invalidateCache('tasks:summary');
      setPromptState(null);
      setPromptText('');
      await Promise.all([
        loadDelegated(delegatedScope, { force: true }),
        loadSummary({ force: true }),
        refreshState()
      ]);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ الإجراء.', 'danger');
    } finally {
      setBusyTaskId(null);
    }
  };

  // Personal actions — immediately update/invalidate SWR cache after every local write
  const handleAddPersonal = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPersonalTitle.trim();
    if (!clean) return;
    setAddingPersonal(true);
    try {
      const created = await api.createPersonalTask({
        title: clean,
        notes: newPersonalNotes.trim(),
        due_at: newPersonalDue ? new Date(newPersonalDue).toISOString() : null
      });
      setPersonalTasks((prev) => {
        const next = [created, ...prev];
        setCached('tasks:personal', next);
        return next;
      });
      invalidateCache('tasks:summary');
      setNewPersonalTitle('');
      setNewPersonalNotes('');
      setNewPersonalDue('');
      loadSummary({ force: true });
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر إضافة المهمة الشخصية.', 'danger');
    } finally {
      setAddingPersonal(false);
    }
  };

  const handleTogglePersonal = async (task: PersonalTaskItem) => {
    try {
      const updated = await api.togglePersonalTask(task.id);
      setPersonalTasks((prev) => {
        const next = prev.map((t) => (t.id === task.id ? updated : t));
        setCached('tasks:personal', next);
        return next;
      });
      invalidateCache('tasks:summary');
      loadSummary({ force: true });
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تحديث المهمة.', 'danger');
    }
  };

  const handleSaveEditPersonal = async (taskId: number) => {
    const clean = editPersonalTitle.trim();
    if (!clean) return;
    try {
      const updated = await api.updatePersonalTask(taskId, {
        title: clean,
        notes: editPersonalNotes.trim(),
        due_at: editPersonalDue ? new Date(editPersonalDue).toISOString() : null
      });
      setPersonalTasks((prev) => {
        const next = prev.map((t) => (t.id === taskId ? updated : t));
        setCached('tasks:personal', next);
        return next;
      });
      setEditingPersonalId(null);
      addFlashMessage('تم تعديل المهمة الشخصية.', 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ التعديل.', 'danger');
    }
  };

  const handleDeletePersonal = async (taskId: number) => {
    try {
      await api.deletePersonalTask(taskId);
      setPersonalTasks((prev) => {
        const next = prev.filter((t) => t.id !== taskId);
        setCached('tasks:personal', next);
        return next;
      });
      invalidateCache('tasks:summary');
      loadSummary({ force: true });
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حذف المهمة.', 'danger');
    }
  };

  const activePersonalList = useMemo(
    () => personalTasks.filter((t) => !t.is_completed),
    [personalTasks]
  );
  const completedPersonalList = useMemo(
    () => personalTasks.filter((t) => t.is_completed),
    [personalTasks]
  );
  const displayedPersonal = personalFilter === 'active' ? activePersonalList : completedPersonalList;

  const delegatedBadgeCount =
    (summary?.delegated_assigned_open_count ?? delegatedCounts.assigned_to_me) +
    (summary?.delegated_pending_approval_count ?? delegatedCounts.pending_approval);
  const automatedBadgeCount = summary?.automated_open_count ?? 0;
  const personalBadgeCount = summary?.personal_open_count ?? activePersonalList.length;

  return (
    <div className="min-w-0 overflow-x-hidden space-y-5">
      {/* Row 1: Calm Two-Row Page Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <ListTodo className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-slate-100 truncate">
              قائمة المهام
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
              مركز موحّد للمهام الموكلة وتوقيف مراحل الموديلات، التنبيهات التلقائية للمصنع، ومهامك الشخصية
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
          {allowDelegate && (
            <button
              type="button"
              onClick={() => {
                setEditingTask(null);
                setModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>توكيل مهمة جديدة</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              invalidateCache('tasks:');
              loadSummary({ force: true });
              if (mainTab === 'delegated') loadDelegated(delegatedScope, { force: true });
              if (mainTab === 'personal') loadPersonal({ force: true });
              if (mainTab === 'automated') setAutomatedRefreshTick((t) => t + 1);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                revalidatingDelegated || revalidatingPersonal ? 'animate-spin' : ''
              }`}
            />
            <span>تحديث</span>
          </button>
        </div>
      </div>

      {/* Full-Width 3-Tab Segmented Control */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-1.5 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-1.5">
        {allowDelegated && (
          <button
            type="button"
            onClick={() => setMainTab('delegated')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
              mainTab === 'delegated'
                ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                : 'text-slate-600 dark:text-slate-300 border-transparent hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Send className="w-4 h-4 shrink-0" />
            <span>المهام الموكلة</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
                mainTab === 'delegated'
                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8]'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              {formatLatinNumber(delegatedBadgeCount)}
            </span>
          </button>
        )}

        {allowAutomated && (
          <button
            type="button"
            onClick={() => setMainTab('automated')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
              mainTab === 'automated'
                ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                : 'text-slate-600 dark:text-slate-300 border-transparent hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span>المهام التلقائية</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
                mainTab === 'automated'
                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8]'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              {formatLatinNumber(automatedBadgeCount)}
            </span>
          </button>
        )}

        {allowPersonal && (
          <button
            type="button"
            onClick={() => setMainTab('personal')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
              mainTab === 'personal'
                ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                : 'text-slate-600 dark:text-slate-300 border-transparent hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <CheckSquare className="w-4 h-4 shrink-0" />
            <span>المهام الشخصية</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
                mainTab === 'personal'
                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8]'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
              }`}
            >
              {formatLatinNumber(personalBadgeCount)}
            </span>
          </button>
        )}
      </div>

      {/* ================================================================= */}
      {/* TAB A: المهام الموكلة (Delegated Tasks)                           */}
      {/* ================================================================= */}
      {mainTab === 'delegated' && allowDelegated && (
        <div className="space-y-4">
          {/* Sub-filter pills + Search bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDelegatedScope('assigned_to_me')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                  delegatedScope === 'assigned_to_me'
                    ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <span>مطلوبة مني</span>
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums bg-black/10 dark:bg-white/10">
                  {formatLatinNumber(delegatedCounts.assigned_to_me)}
                </span>
              </button>

              {allowDelegate && (
                <button
                  type="button"
                  onClick={() => setDelegatedScope('delegated_by_me')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                    delegatedScope === 'delegated_by_me'
                      ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  <span>أنا وكلتها</span>
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums bg-black/10 dark:bg-white/10">
                    {formatLatinNumber(delegatedCounts.delegated_by_me)}
                  </span>
                </button>
              )}

              {allowDelegate && (
                <button
                  type="button"
                  onClick={() => setDelegatedScope('pending_approval')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                    delegatedScope === 'pending_approval'
                      ? 'bg-amber-500 text-white border-amber-500'
                      : delegatedCounts.pending_approval > 0
                      ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  <span>بانتظار موافقتي</span>
                  <span
                    className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-black tabular-nums ${
                      delegatedCounts.pending_approval > 0 && delegatedScope !== 'pending_approval'
                        ? 'bg-amber-500 text-white'
                        : 'bg-black/10 dark:bg-white/10'
                    }`}
                  >
                    {formatLatinNumber(delegatedCounts.pending_approval)}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setDelegatedScope('completed')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                  delegatedScope === 'completed'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}
              >
                <span>المكتملة</span>
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono tabular-nums bg-black/10 dark:bg-white/10">
                  {formatLatinNumber(delegatedCounts.completed)}
                </span>
              </button>
            </div>

            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={delegatedSearch}
                onChange={(e) => setDelegatedSearch(toLatinDigits(e.target.value))}
                placeholder="بحث بالعنوان، الموظف، أو كود الموديل..."
                className="w-full pr-9 pl-3 py-2 rounded-xl bg-white dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          {/* Delegated Task Cards */}
          {loadingDelegated ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
              <span>جاري تحميل المهام الموكلة...</span>
            </div>
          ) : filteredDelegated.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500 opacity-80" />
              <p className="text-sm font-black text-slate-700 dark:text-slate-200">
                لا توجد مهام في هذا القسم حالياً
              </p>
              {allowDelegate && delegatedScope !== 'completed' && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingTask(null);
                    setModalOpen(true);
                  }}
                  className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>توكيل مهمة جديدة</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {filteredDelegated.map((task) => {
                const isCreatorOrSudo =
                  isSudo || (Boolean(task.created_by_key) && task.created_by_key === myUserKey);
                const isAssigneeOrSudo =
                  isSudo || (Boolean(task.assignee_key) && task.assignee_key === myUserKey);
                const isOpenOrProgress =
                  task.status === 'open' || task.status === 'in_progress';
                const busy = busyTaskId === task.id;

                return (
                  <div
                    key={task.id}
                    className={`bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-xs space-y-3 transition ${
                      task.is_gate_active
                        ? 'border-rose-300 dark:border-rose-800/80'
                        : task.status === 'pending_approval'
                        ? 'border-amber-300 dark:border-amber-800/80'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {/* Top Row: Badges + Title + Meta */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {/* Urgency badge */}
                          {task.urgency_mode === 'urgent' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-[10px] font-black">
                              <AlertOctagon className="w-3 h-3" />
                              عاجل — نفس اليوم
                            </span>
                          )}
                          {task.urgency_mode === 'deadline' && (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border font-mono ${
                                task.is_overdue
                                  ? 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border-rose-300 dark:border-rose-800'
                                  : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60'
                              }`}
                            >
                              <Calendar className="w-3 h-3" />
                              موعد: {task.due_date ? formatLatinDate(task.due_date) : '—'}
                            </span>
                          )}
                          {task.urgency_mode === 'not_urgent' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-[10px] font-bold">
                              <Clock className="w-3 h-3" />
                              غير عاجل
                            </span>
                          )}

                          {/* Status pill */}
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${
                              task.status === 'completed'
                                ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60'
                                : task.status === 'pending_approval'
                                ? 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                                : task.status === 'in_progress'
                                ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] border-indigo-200 dark:border-[#8ab4f8]/30'
                                : task.status === 'cancelled'
                                ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 border-slate-200 dark:border-slate-700'
                                : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-800/60'
                            }`}
                          >
                            {task.status_label}
                          </span>

                          {/* Escalation indicator */}
                          {task.escalated_at && isOpenOrProgress && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-black">
                              <BellRing className="w-3 h-3" />
                              مُصعَّدة (تجاوزت الموعد)
                            </span>
                          )}
                        </div>

                        <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                          {task.title}
                        </h3>
                        {task.description && (
                          <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                            {task.description}
                          </p>
                        )}
                      </div>

                      {/* Creator/Sudo Edit Button on non-completed tasks */}
                      {allowDelegate && isCreatorOrSudo && task.status !== 'completed' && task.status !== 'cancelled' && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTask(task);
                            setModalOpen(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold transition cursor-pointer shrink-0"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                          <span>تعديل</span>
                        </button>
                      )}
                    </div>

                    {/* Metadata Line: Assignee, Delegator, Ack, Timestamps */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>
                        الموكَّل إليه:{' '}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {task.assignee_name || '—'}
                        </strong>
                      </span>
                      <span>
                        بطلب من:{' '}
                        <strong className="text-slate-800 dark:text-slate-200">
                          {task.created_by_name || '—'}
                        </strong>
                      </span>
                      {task.created_at && (
                        <span className="font-mono">
                          أُنشئت: {formatLatinDateTime(task.created_at)}
                        </span>
                      )}
                      {task.acknowledged_at && (
                        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-bold">
                          <UserCheck className="w-3.5 h-3.5" />
                          استُلمت: <span className="font-mono">{formatLatinDateTime(task.acknowledged_at)}</span>
                        </span>
                      )}
                    </div>

                    {/* Linked Model & Stage Gate Blocker Banner */}
                    {task.linked_model_code && (
                      <div
                        className={`p-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
                          task.is_gate_active
                            ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-200'
                            : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          {task.is_gate_active ? (
                            <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                          ) : (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                          )}
                          <span className="font-black font-mono">
                            موديل {toLatinDigits(task.linked_model_code)}
                          </span>
                          {task.blocks_model_progression && (
                            <span className="font-bold">
                              {task.is_gate_active
                                ? `⛔ موقوف عند: [${task.display_gate_label}]`
                                : task.gate_overridden_at
                                ? `🔓 تم فك الإيقاف اضطرارياً بواسطة ${task.gate_overridden_by_name}`
                                : `✅ تم فك الإيقاف عند [${task.display_gate_label}]`}
                            </span>
                          )}
                          {task.requires_manager_approval && task.is_gate_active && (
                            <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-slate-900 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[10px] font-black">
                              يتطلب موافقة المدير لفك الإيقاف
                            </span>
                          )}
                        </div>
                        {task.linked_model_id && (
                          <button
                            type="button"
                            onClick={() => onNavigate('unified_model_cards', task.linked_model_id!)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-indigo-700 dark:text-[#8ab4f8] text-[11px] font-bold hover:bg-indigo-50 dark:hover:bg-slate-800 transition cursor-pointer shrink-0"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>فتح بطاقة الموديل</span>
                          </button>
                        )}
                      </div>
                    )}

                    {/* Rejection / Completion / Override notes */}
                    {task.rejection_note && (
                      <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200">
                        <strong className="ml-1">ملاحظة إرجاع للتعديل:</strong>
                        {task.rejection_note}
                      </div>
                    )}
                    {task.completion_note && (
                      <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-900 dark:text-emerald-200">
                        <strong className="ml-1">ملاحظة التنفيذ:</strong>
                        {task.completion_note}
                      </div>
                    )}
                    {task.gate_override_reason && (
                      <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300">
                        <strong className="ml-1">سبب فك الإيقاف الاضطراري:</strong>
                        {task.gate_override_reason}
                      </div>
                    )}

                    {/* Attachments Row (Image + Voice Player) */}
                    {(task.image_url || task.audio_url) && (
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        {task.image_url && (
                          <TaskImageThumb
                            src={task.image_url}
                            alt={task.title}
                            onZoom={(url) => setLightboxImage(url)}
                          />
                        )}
                        {task.audio_url && (
                          <div className="p-2 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700">
                            <VoiceMessagePlayer
                              src={task.audio_url}
                              durationSeconds={task.audio_duration_sec}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Action Bar */}
                    {task.status !== 'completed' && task.status !== 'cancelled' && (
                      <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
                        {/* Assignee: Acknowledge */}
                        {isAssigneeOrSudo &&
                          task.status === 'open' &&
                          (task.requires_ack || !task.acknowledged_at) && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleAcknowledge(task)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>تأكيد الاستلام وبدء التنفيذ</span>
                            </button>
                          )}

                        {/* Assignee: Mark Complete */}
                        {isAssigneeOrSudo && isOpenOrProgress && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setPromptText('');
                              setPromptState({ kind: 'complete', task });
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>تم التنفيذ</span>
                          </button>
                        )}

                        {/* Manager: Approve / Request Changes */}
                        {allowDelegate && isCreatorOrSudo && task.status === 'pending_approval' && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleApprove(task)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                            >
                              <Check className="w-4 h-4" />
                              <span>موافقة وإغلاق (Approve)</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setPromptText('');
                                setPromptState({ kind: 'reject', task });
                              }}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>إرجاع للتعديل (Request Changes)</span>
                            </button>
                          </>
                        )}

                        {/* Manager: Emergency Override Gate */}
                        {allowDelegate && isCreatorOrSudo && task.is_gate_active && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setPromptText('');
                              setPromptState({ kind: 'override', task });
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-black transition cursor-pointer mr-auto disabled:opacity-50"
                          >
                            <ShieldOff className="w-3.5 h-3.5" />
                            <span>فك الإيقاف اضطرارياً</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================= */}
      {/* TAB B: المهام التلقائية (Automated Factory Alerts)                */}
      {/* ================================================================= */}
      {mainTab === 'automated' && allowAutomated && (
        <ExecutiveDashboardView
          embedded
          refreshTick={automatedRefreshTick}
          onNavigate={onNavigate}
          onAlertChanged={() => {
            invalidateCache('tasks:summary');
            loadSummary({ force: true });
          }}
        />
      )}

      {/* ================================================================= */}
      {/* TAB C: المهام الشخصية (Private Personal To-Do)                    */}
      {/* ================================================================= */}
      {mainTab === 'personal' && allowPersonal && (
        <div className="space-y-4">
          {/* Quick-Add Bar */}
          <form
            onSubmit={handleAddPersonal}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm space-y-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={newPersonalTitle}
                onChange={(e) => setNewPersonalTitle(e.target.value)}
                placeholder="أضف مهمة شخصية سريعة..."
                className="flex-1 min-w-[220px] px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <input
                type="datetime-local"
                value={newPersonalDue}
                onChange={(e) => setNewPersonalDue(e.target.value)}
                dir="ltr"
                title="تاريخ ووقت تذكير (اختياري)"
                className="px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 text-xs font-mono font-bold text-slate-800 dark:text-slate-200"
              />
              <button
                type="submit"
                disabled={addingPersonal || !newPersonalTitle.trim()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {addingPersonal ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                <span>إضافة</span>
              </button>
            </div>
            <input
              type="text"
              value={newPersonalNotes}
              onChange={(e) => setNewPersonalNotes(e.target.value)}
              placeholder="ملاحظة إضافية (اختياري)..."
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/80 text-[11px] font-semibold text-slate-700 dark:text-slate-300"
            />
          </form>

          {/* Filter Pills (Active | Completed) */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPersonalFilter('active')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                  personalFilter === 'active'
                    ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                <span>النشطة</span>
                <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/10">
                  {formatLatinNumber(activePersonalList.length)}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setPersonalFilter('completed')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                  personalFilter === 'completed'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                }`}
              >
                <span>المكتملة</span>
                <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/10">
                  {formatLatinNumber(completedPersonalList.length)}
                </span>
              </button>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              🔒 قائمة خاصة بك وحدك ولا يراها أي مستخدم آخر
            </span>
          </div>

          {/* Personal List */}
          {loadingPersonal ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-indigo-600" />
              <span>جاري تحميل مهامك الشخصية...</span>
            </div>
          ) : displayedPersonal.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-10 text-center space-y-1.5">
              <CheckCircle2 className="w-9 h-9 mx-auto text-emerald-500 opacity-75" />
              <p className="text-sm font-black text-slate-700 dark:text-slate-200">
                {personalFilter === 'active'
                  ? 'لا توجد مهام شخصية نشطة — يومك منظم!'
                  : 'لا توجد مهام مكتملة بعد'}
              </p>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800 shadow-sm">
              {displayedPersonal.map((item) => {
                const isEditing = editingPersonalId === item.id;
                return (
                  <div key={item.id} className="p-3.5 flex items-start gap-3">
                    <button
                      type="button"
                      onClick={() => handleTogglePersonal(item)}
                      aria-label={item.is_completed ? 'إلغاء الإتمام' : 'تحديد كمكتملة'}
                      className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition cursor-pointer ${
                        item.is_completed
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'border-slate-300 dark:border-slate-600 hover:border-indigo-500'
                      }`}
                    >
                      {item.is_completed && <Check className="w-3.5 h-3.5" />}
                    </button>

                    {isEditing ? (
                      <div className="flex-1 space-y-2">
                        <input
                          type="text"
                          value={editPersonalTitle}
                          onChange={(e) => setEditPersonalTitle(e.target.value)}
                          className="w-full px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-900 dark:text-slate-100"
                        />
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            value={editPersonalNotes}
                            onChange={(e) => setEditPersonalNotes(e.target.value)}
                            placeholder="ملاحظة..."
                            className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] text-slate-800 dark:text-slate-200"
                          />
                          <input
                            type="datetime-local"
                            value={editPersonalDue}
                            onChange={(e) => setEditPersonalDue(e.target.value)}
                            dir="ltr"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-[11px] font-mono text-slate-800 dark:text-slate-200"
                          />
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSaveEditPersonal(item.id)}
                            className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-black cursor-pointer"
                          >
                            حفظ
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPersonalId(null)}
                            className="px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[11px] font-bold cursor-pointer"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex-1 min-w-0">
                        <p
                          className={`text-xs font-black ${
                            item.is_completed
                              ? 'line-through text-slate-400 dark:text-slate-500'
                              : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {item.title}
                        </p>
                        {item.notes && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            {item.notes}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2 mt-1.5 text-[10px] text-slate-400">
                          {item.due_at && !item.is_completed && item.reminded_at && (
                            <>
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-[10px] font-black"
                                title={`تم إرسال التذكير: ${formatLatinDateTime(item.reminded_at)}`}
                              >
                                <BellRing className="w-3 h-3" />
                                <span>تم التذكير</span>
                              </span>
                              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                                <Clock className="w-3 h-3" />
                                {formatLatinDateTime(item.due_at)}
                              </span>
                            </>
                          )}
                          {item.due_at && !item.is_completed && !item.reminded_at && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60 text-[10px] font-bold font-mono tabular-nums">
                              <Clock className="w-3 h-3" />
                              <span>تذكير: {formatLatinDateTime(item.due_at)}</span>
                            </span>
                          )}
                          {item.due_at && item.is_completed && (
                            <span className="inline-flex items-center gap-1 text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                              <Clock className="w-3 h-3" />
                              تذكير: {formatLatinDateTime(item.due_at)}
                            </span>
                          )}
                          {item.completed_at && (
                            <span className="text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                              أُتمّت: {formatLatinDateTime(item.completed_at)}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {!isEditing && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingPersonalId(item.id);
                            setEditPersonalTitle(item.title);
                            setEditPersonalNotes(item.notes || '');
                            setEditPersonalDue(toLocalDateTimeInputValue(item.due_at));
                          }}
                          className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
                          title="تعديل"
                        >
                          <Edit2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePersonal(item.id)}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                          title="حذف"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Creation / Edit Delegated Task Modal */}
      <DelegatedTaskModal
        isOpen={modalOpen}
        editingTask={editingTask}
        assignees={assignees}
        onClose={() => {
          setModalOpen(false);
          setEditingTask(null);
        }}
        onSaved={() => {
          invalidateCache('tasks:delegated:');
          invalidateCache('tasks:summary');
          loadDelegated(delegatedScope, { force: true });
          loadSummary({ force: true });
          refreshState();
        }}
      />

      {/* Action Note Modal (Complete / Reject / Override Gate) */}
      {promptState && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-3"
          onClick={() => setPromptState(null)}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                {promptState.kind === 'complete'
                  ? 'تأكيد إتمام المهمة'
                  : promptState.kind === 'reject'
                  ? 'إرجاع المهمة للتعديل'
                  : 'فك إيقاف الموديل اضطرارياً'}
              </h3>
              <button
                type="button"
                onClick={() => setPromptState(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-[#28292c] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-[#c4c7c5]">
              المهمة: <strong className="text-slate-900 dark:text-[#e3e3e3]">{promptState.task.title}</strong>
            </p>

            {promptState.kind === 'override' && (
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>
                  سيتم فك إيقاف الموديل فوراً ليتمكن خط الإنتاج من المتابعة، وسيُسجَّل الإجراء في سجل التدقيق الدائم.
                </span>
              </div>
            )}

            <textarea
              rows={3}
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              placeholder={
                promptState.kind === 'complete'
                  ? 'ملاحظة التنفيذ (اختياري)...'
                  : promptState.kind === 'reject'
                  ? 'اذكر التعديلات المطلوبة من الموظف...'
                  : 'سبب فك الإيقاف الاضطراري (اختياري، مثل: الموظف في إجازة)...'
              }
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3]"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPromptState(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={busyTaskId === promptState.task.id}
                onClick={handleConfirmPrompt}
                className={`px-4 py-2 rounded-xl text-white text-xs font-black cursor-pointer disabled:opacity-50 ${
                  promptState.kind === 'complete'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : promptState.kind === 'reject'
                    ? 'bg-amber-500 hover:bg-amber-600'
                    : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {promptState.kind === 'complete'
                  ? 'تأكيد الإتمام'
                  : promptState.kind === 'reject'
                  ? 'إرسال الإرجاع'
                  : 'تأكيد فك الإيقاف'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Image Lightbox */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[70] bg-black/85 flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            className="absolute top-4 left-4 p-2 rounded-full bg-white/15 hover:bg-white/25 text-white cursor-pointer"
            aria-label="إغلاق المعاينة"
          >
            <X className="w-6 h-6" />
          </button>
          <img
            src={lightboxImage}
            alt="معاينة الصورة المرفقة"
            className="max-w-full max-h-[88vh] rounded-2xl shadow-2xl object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
