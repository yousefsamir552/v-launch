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
  Shirt,
  Sparkles,
  Trash2,
  UserCheck,
  X
} from 'lucide-react';
import { api, invalidateStateEtagCache } from '../api/client';
import { useApp } from '../context/AppContext';
import { DelegatedTaskModal } from './DelegatedTaskModal';
import { ExecutiveDashboardView } from './ExecutiveDashboardView';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';
import { UserAvatar } from './UserAvatar';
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
import { getThumbnailFallbackUrl, resolveThumbUrl } from '../utils/mediaUrl';
import {
  fetchWithCache,
  getCached,
  invalidateCache,
  isCacheStale,
  setCached
} from '../utils/viewDataCache';

const TASKS_SWR_TTL_MS = 30_000;
const DELEGATED_ALL_CACHE_KEY = 'tasks:delegated:all';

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

/** صورة مصغّرة لموديل مرتبط بالمهمة مع تحميل كسول وبديل أيقونة نظيف. */
const LinkedModelThumb: React.FC<{
  image?: string | null;
  imageThumb?: string | null;
  code: string;
}> = ({ image, imageThumb, code }) => {
  const primary = useMemo(() => resolveThumbUrl(image, imageThumb), [image, imageThumb]);
  const fallback = useMemo(() => getThumbnailFallbackUrl(image), [image]);
  const [src, setSrc] = useState(primary);
  const [failed, setFailed] = useState(!primary);

  useEffect(() => {
    setSrc(primary);
    setFailed(!primary);
  }, [primary]);

  if (failed || !src) {
    return (
      <span className="w-7 h-7 rounded-lg border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] text-slate-400 dark:text-[#9aa0a6] flex items-center justify-center shrink-0">
        <Shirt className="w-3.5 h-3.5" />
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={`موديل ${toLatinDigits(code)}`}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (fallback && src !== fallback) {
          setSrc(fallback);
        } else {
          setFailed(true);
        }
      }}
      className="w-7 h-7 rounded-lg object-cover border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] shrink-0"
    />
  );
};

export const TasksHubView: React.FC<TasksHubViewProps> = ({
  onNavigate,
  initialSubTab,
  subTabTrigger
}) => {
  const {
    currentUser,
    isCurrentUserSudo,
    canManagePermissions,
    canAccessTasksPersonal,
    canAccessTasksAutomated,
    canAccessTasksDelegated,
    canDelegateTasks,
    addFlashMessage,
    refreshTasksSummary,
    syncDelegatedTaskHoldInModels,
    updateLocalTasksBadgeCounts
  } = useApp();

  const allowDelegated = canAccessTasksDelegated() || canDelegateTasks();
  const allowDelegate = canDelegateTasks();
  const allowAutomated = canAccessTasksAutomated();
  const allowPersonal = canAccessTasksPersonal();
  const isSudo = isCurrentUserSudo();
  const hasManagePerms = canManagePermissions();
  const myUserId = currentUser?.id ? String(currentUser.id) : '';
  const myUserKey = isSudo ? 'user-sudo' : myUserId;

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

  // Delegated state (single 'all' fetch cached in viewDataCache -> 0ms sub-tab switching!)
  const [delegatedScope, setDelegatedScope] = useState<DelegatedScope>('assigned_to_me');
  const initialDelegatedAll = getCached<DelegatedTaskItem[]>(DELEGATED_ALL_CACHE_KEY)?.data;
  const [allDelegatedTasks, setAllDelegatedTasks] = useState<DelegatedTaskItem[]>(
    () => initialDelegatedAll ?? []
  );
  const [delegatedSearch, setDelegatedSearch] = useState('');
  const [loadingDelegated, setLoadingDelegated] = useState<boolean>(() => !initialDelegatedAll);
  const [revalidatingDelegated, setRevalidatingDelegated] = useState<boolean>(false);
  const [assignees, setAssignees] = useState<TaskAssigneeOption[]>(
    () => getCached<TaskAssigneeOption[]>('tasks:assignees')?.data ?? []
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<DelegatedTaskItem | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<number | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Action prompts (complete note / reject note / override gate reason / close by delegator)
  const [promptState, setPromptState] = useState<{
    kind: 'complete' | 'reject' | 'override' | 'close_by_delegator';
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

  const isTaskDelegatedByMe = useCallback(
    (task: DelegatedTaskItem): boolean => {
      const delegatorKey = task.created_by_key || (task as any).delegator_key || '';
      const delegatorId = task.created_by_id || (task as any).delegator_id || '';
      return (
        (Boolean(delegatorKey) && delegatorKey === myUserKey) ||
        (Boolean(delegatorId) && Boolean(myUserId) && String(delegatorId) === myUserId)
      );
    },
    [myUserKey, myUserId]
  );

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
    [myUserKey, myUserId]
  );

  const computeDelegatedBadgeCounts = useCallback(
    (tasksList: DelegatedTaskItem[]) => {
      const isAdminScope = isSudo || hasManagePerms;
      let assignedOpen = 0;
      let delegatedByMeOpen = 0;
      let pendingApproval = 0;

      for (const t of tasksList) {
        if (t.status === 'completed' || t.status === 'cancelled') continue;
        const assigned = isTaskAssignedToMe(t);
        const createdByMe = isTaskDelegatedByMe(t);
        if (assigned && (t.status === 'open' || t.status === 'in_progress')) {
          assignedOpen += 1;
        }
        if (allowDelegate && (isAdminScope || createdByMe)) {
          delegatedByMeOpen += 1;
          if (t.status === 'pending_approval') {
            pendingApproval += 1;
          }
        }
      }
      return {
        assignedOpen,
        delegatedByMeOpen,
        pendingApproval,
        delegatedAttention: assignedOpen + pendingApproval
      };
    },
    [allowDelegate, hasManagePerms, isSudo, isTaskAssignedToMe, isTaskDelegatedByMe]
  );

  const syncLocalSummaryFromDelegated = useCallback(
    (tasksList: DelegatedTaskItem[]) => {
      const { assignedOpen, delegatedByMeOpen, pendingApproval, delegatedAttention } =
        computeDelegatedBadgeCounts(tasksList);
      setSummary((prev) => {
        if (!prev) return prev;
        const personalOpen = prev.personal_open_count ?? 0;
        const automatedOpen = prev.automated_open_count ?? 0;
        const next: TasksSummaryResponse = {
          ...prev,
          delegated_assigned_open_count: assignedOpen,
          delegated_by_me_open_count: delegatedByMeOpen,
          delegated_pending_approval_count: pendingApproval,
          delegated_open_count: delegatedAttention,
          actionable_open_count: personalOpen + delegatedAttention,
          total_open_count: personalOpen + delegatedAttention + automatedOpen
        };
        setCached('tasks:summary', next);
        return next;
      });
      updateLocalTasksBadgeCounts({ delegatedOpenCount: delegatedAttention });
    },
    [computeDelegatedBadgeCounts, updateLocalTasksBadgeCounts]
  );

  const syncLocalSummaryFromPersonal = useCallback(
    (tasksList: PersonalTaskItem[]) => {
      const activeCount = tasksList.filter((t) => !t.is_completed).length;
      setSummary((prev) => {
        if (!prev) return prev;
        const delegatedOpen = prev.delegated_open_count ?? 0;
        const automatedOpen = prev.automated_open_count ?? 0;
        const next: TasksSummaryResponse = {
          ...prev,
          personal_open_count: activeCount,
          actionable_open_count: activeCount + delegatedOpen,
          total_open_count: activeCount + delegatedOpen + automatedOpen
        };
        setCached('tasks:summary', next);
        return next;
      });
      updateLocalTasksBadgeCounts({ personalOpenCount: activeCount });
    },
    [updateLocalTasksBadgeCounts]
  );

  const patchDelegatedTaskInPlace = useCallback(
    (
      saved: DelegatedTaskItem,
      options?: {
        prevTask?: DelegatedTaskItem | null;
        deleted?: boolean;
        skipStateEtagInvalidation?: boolean;
      }
    ) => {
      setAllDelegatedTasks((prev) => {
        let next: DelegatedTaskItem[];
        if (options?.deleted) {
          next = prev.filter((t) => t.id !== saved.id);
        } else if (prev.some((t) => t.id === saved.id)) {
          next = prev.map((t) => (t.id === saved.id ? saved : t));
        } else {
          next = [saved, ...prev];
        }
        setCached(DELEGATED_ALL_CACHE_KEY, next);
        syncLocalSummaryFromDelegated(next);
        return next;
      });

      const touchesStageHold = Boolean(
        options?.prevTask?.blocks_model_progression || saved.blocks_model_progression
      );
      if (touchesStageHold) {
        syncDelegatedTaskHoldInModels(saved, { deleted: options?.deleted });
        if (!options?.skipStateEtagInvalidation) {
          invalidateStateEtagCache();
        }
      }
    },
    [syncDelegatedTaskHoldInModels, syncLocalSummaryFromDelegated]
  );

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
    async (opts?: { force?: boolean }) => {
      if (!allowDelegated) return;
      const cached = getCached<DelegatedTaskItem[]>(DELEGATED_ALL_CACHE_KEY);

      if (cached) {
        // Instant 0ms render from cache — NO loading spinner!
        setAllDelegatedTasks(cached.data);
        setLoadingDelegated(false);
        if (!opts?.force && !isCacheStale(DELEGATED_ALL_CACHE_KEY, TASKS_SWR_TTL_MS)) {
          return;
        }
        setRevalidatingDelegated(true);
      } else {
        // True cold first load only
        setLoadingDelegated(true);
      }

      try {
        const list = await fetchWithCache<DelegatedTaskItem[]>(
          DELEGATED_ALL_CACHE_KEY,
          async () => {
            const raw = await api.getDelegatedTasks({ scope: 'all' });
            return Array.isArray(raw?.results) ? raw.results : [];
          },
          { force: Boolean(opts?.force) }
        );
        setAllDelegatedTasks(list);
        syncLocalSummaryFromDelegated(list);
      } catch (err: any) {
        if (!cached) {
          addFlashMessage(err?.message || 'تعذر تحميل المهام الموكلة.', 'danger');
        }
      } finally {
        setLoadingDelegated(false);
        setRevalidatingDelegated(false);
      }
    },
    [allowDelegated, addFlashMessage, syncLocalSummaryFromDelegated]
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
      loadDelegated();
      loadAssignees();
    }
    if (allowPersonal) {
      loadPersonal();
    }
  }, [loadSummary, allowDelegated, allowPersonal, loadDelegated, loadAssignees, loadPersonal]);

  // Client-side scoped lists and badge counts (0ms tab switching — ZERO network calls!)
  const scopedDelegated = useMemo(() => {
    const isAdminScope = isSudo || hasManagePerms;
    const assigned_to_me: DelegatedTaskItem[] = [];
    const delegated_by_me: DelegatedTaskItem[] = [];
    const pending_approval: DelegatedTaskItem[] = [];
    const completed: DelegatedTaskItem[] = [];
    let assignedOpenCount = 0;

    for (const t of allDelegatedTasks) {
      if (t.status === 'completed' || t.status === 'cancelled') {
        completed.push(t);
        continue;
      }
      const assigned = isTaskAssignedToMe(t);
      const createdByMe = isTaskDelegatedByMe(t);

      if (assigned) {
        assigned_to_me.push(t);
        if (t.status === 'open' || t.status === 'in_progress') {
          assignedOpenCount += 1;
        }
      }
      if (allowDelegate && (isAdminScope || createdByMe)) {
        delegated_by_me.push(t);
        if (t.status === 'pending_approval') {
          pending_approval.push(t);
        }
      }
    }

    return {
      lists: {
        assigned_to_me,
        delegated_by_me,
        pending_approval,
        completed
      },
      counts: {
        assigned_to_me: assigned_to_me.length,
        delegated_by_me: delegated_by_me.length,
        pending_approval: pending_approval.length,
        completed: completed.length
      },
      assignedOpenCount,
      delegatedAttentionCount: assignedOpenCount + pending_approval.length
    };
  }, [allDelegatedTasks, allowDelegate, hasManagePerms, isSudo, isTaskAssignedToMe, isTaskDelegatedByMe]);

  const delegatedCounts = scopedDelegated.counts;
  const activeScopeTasks = scopedDelegated.lists[delegatedScope];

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

  // Filtered Delegated Tasks (purely client-side — 0ms search & sub-tab switching)
  const filteredDelegated = useMemo(() => {
    const q = toLatinDigits(delegatedSearch).trim().toLowerCase();
    if (!q) return activeScopeTasks;
    return activeScopeTasks.filter((t) => {
      const assigneesText = Array.isArray(t.assignees)
        ? t.assignees.map((a) => `${a.real_name || ''} ${a.username || ''}`).join(' ')
        : '';
      const modelsText = Array.isArray(t.linked_models)
        ? t.linked_models
            .map((m) => `${m.model_code || ''} ${m.model_type || ''} ${m.factory_name || ''}`)
            .join(' ')
        : '';
      return (
        toLatinDigits(t.title || '').toLowerCase().includes(q) ||
        toLatinDigits(t.description || '').toLowerCase().includes(q) ||
        toLatinDigits(t.assignee_name || '').toLowerCase().includes(q) ||
        toLatinDigits(assigneesText).toLowerCase().includes(q) ||
        toLatinDigits(t.created_by_name || '').toLowerCase().includes(q) ||
        toLatinDigits(t.linked_model_code || '').toLowerCase().includes(q) ||
        toLatinDigits(modelsText).toLowerCase().includes(q)
      );
    });
  }, [activeScopeTasks, delegatedSearch]);

  // Delegated actions — 0ms in-place optimistic patching, ZERO full list reloads, ZERO /api/state/ calls!
  const handleAcknowledge = async (task: DelegatedTaskItem) => {
    setBusyTaskId(task.id);
    setBusyAction('ack');
    try {
      const updated = await api.acknowledgeDelegatedTask(task.id);
      patchDelegatedTaskInPlace(updated, {
        prevTask: task,
        skipStateEtagInvalidation: true
      });
      addFlashMessage('تم تأكيد استلام المهمة وبدء التنفيذ.', 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تأكيد استلام المهمة.', 'danger');
    } finally {
      setBusyTaskId(null);
      setBusyAction(null);
    }
  };

  const handleApprove = async (task: DelegatedTaskItem) => {
    setBusyTaskId(task.id);
    setBusyAction('approve');
    try {
      const updated = await api.approveDelegatedTask(task.id);
      patchDelegatedTaskInPlace(updated, { prevTask: task });
      addFlashMessage('تمت الموافقة وإغلاق المهمة وفك أي إيقاف مرتبط بها.', 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر اعتماد المهمة.', 'danger');
    } finally {
      setBusyTaskId(null);
      setBusyAction(null);
    }
  };

  const handleConfirmPrompt = async () => {
    if (!promptState) return;
    const { kind, task } = promptState;
    setBusyTaskId(task.id);
    setBusyAction(kind);
    try {
      let updated: DelegatedTaskItem;
      if (kind === 'complete') {
        updated = await api.completeDelegatedTask(task.id, promptText.trim());
        addFlashMessage(
          updated.status === 'pending_approval'
            ? 'تم تسليم المهمة وبانتظار موافقة المدير لفك الإيقاف والإغلاق.'
            : 'تم إتمام وإغلاق المهمة بنجاح.',
          'success'
        );
      } else if (kind === 'reject') {
        updated = await api.rejectDelegatedTask(task.id, promptText.trim());
        addFlashMessage('تم إرجاع المهمة للموظف للتعديل.', 'info');
      } else if (kind === 'override') {
        updated = await api.overrideDelegatedTaskGate(task.id, promptText.trim());
        addFlashMessage('تم فك إيقاف الموديل اضطرارياً وتسجيل الإجراء في سجل التدقيق.', 'warning');
      } else {
        updated = await api.closeDelegatedTaskByDelegator(task.id, promptText.trim());
        addFlashMessage('تم إغلاق المهمة من طرفك وفك أي إيقاف مرتبط بها بنجاح.', 'success');
      }
      patchDelegatedTaskInPlace(updated, { prevTask: task });
      setPromptState(null);
      setPromptText('');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر تنفيذ الإجراء.', 'danger');
    } finally {
      setBusyTaskId(null);
      setBusyAction(null);
    }
  };

  // Personal actions — in-place state & local badge sync without redundant summary reloads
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
        syncLocalSummaryFromPersonal(next);
        return next;
      });
      setNewPersonalTitle('');
      setNewPersonalNotes('');
      setNewPersonalDue('');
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
        syncLocalSummaryFromPersonal(next);
        return next;
      });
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
        syncLocalSummaryFromPersonal(next);
        return next;
      });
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
    allDelegatedTasks.length > 0 || !loadingDelegated
      ? scopedDelegated.delegatedAttentionCount
      : (summary?.delegated_assigned_open_count ?? delegatedCounts.assigned_to_me) +
        (summary?.delegated_pending_approval_count ?? delegatedCounts.pending_approval);
  const automatedBadgeCount = summary?.automated_open_count ?? 0;
  const personalBadgeCount = !loadingPersonal
    ? activePersonalList.length
    : (summary?.personal_open_count ?? activePersonalList.length);

  return (
    <div className="min-w-0 overflow-x-hidden space-y-5">
      {/* Row 1: Calm Two-Row Page Header */}
      <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-4 sm:p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <ListTodo className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-xl font-black text-slate-900 dark:text-[#e3e3e3] truncate">
              قائمة المهام
            </h1>
            <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-0.5 truncate">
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
              // Background re-sync without wiping out visible cards or cache
              loadSummary({ force: true });
              if (mainTab === 'delegated') loadDelegated({ force: true });
              if (mainTab === 'personal') loadPersonal({ force: true });
              if (mainTab === 'automated') setAutomatedRefreshTick((t) => t + 1);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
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
      <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-1.5 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-1.5">
        {allowDelegated && (
          <button
            type="button"
            onClick={() => setMainTab('delegated')}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-black transition cursor-pointer border ${
              mainTab === 'delegated'
                ? 'bg-indigo-600 text-white border-transparent shadow-xs dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30 dark:shadow-none'
                : 'text-slate-600 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
            }`}
          >
            <Send className="w-4 h-4 shrink-0" />
            <span>المهام الموكلة</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
                mainTab === 'delegated'
                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8]'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]'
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
                : 'text-slate-600 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
            }`}
          >
            <Sparkles className="w-4 h-4 shrink-0" />
            <span>المهام التلقائية</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
                mainTab === 'automated'
                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8]'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]'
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
                : 'text-slate-600 dark:text-[#c4c7c5] border-transparent hover:bg-slate-100 dark:hover:bg-[#28292c]'
            }`}
          >
            <CheckSquare className="w-4 h-4 shrink-0" />
            <span>المهام الشخصية</span>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-black tabular-nums ${
                mainTab === 'personal'
                  ? 'bg-white/20 text-white dark:bg-[#8ab4f8]/20 dark:text-[#8ab4f8]'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5]'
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
          <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDelegatedScope('assigned_to_me')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black transition cursor-pointer border ${
                  delegatedScope === 'assigned_to_me'
                    ? 'bg-indigo-600 text-white border-indigo-600 dark:bg-[#8ab4f8]/15 dark:text-[#8ab4f8] dark:border-[#8ab4f8]/30'
                    : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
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
                      : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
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
                      : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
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
                    : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:bg-slate-100 dark:hover:bg-[#323438]'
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
                className="w-full pr-9 pl-3 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3]"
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
            <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-10 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 mx-auto text-emerald-500 opacity-80" />
              <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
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
                const isDelegatedByMe = isTaskDelegatedByMe(task);
                const isAssignedToMe = isTaskAssignedToMe(task);
                const isAssigneeOrSudo = isSudo || isAssignedToMe;

                const myAssigneeEntry = Array.isArray(task.assignees)
                  ? task.assignees.find(
                      (a) =>
                        (a.key && a.key === myUserKey) ||
                        (a.id && Boolean(myUserId) && String(a.id) === myUserId)
                    )
                  : undefined;
                const hasMyAck = myAssigneeEntry
                  ? Boolean(myAssigneeEntry.acknowledged_at)
                  : Boolean(task.acknowledged_at);

                const isActiveTask =
                  task.status !== 'completed' && task.status !== 'cancelled';
                const isOpenOrProgress =
                  task.status === 'open' || task.status === 'in_progress';
                const busy = busyTaskId === task.id;

                // Strict Task 1 visibility rules:
                // - NEVER render "إغلاق من طرفي" inside "مطلوبة مني" (assigned_to_me).
                // - Do NOT grant "إغلاق من طرفي" / "تعديل" merely because a user holds manage_permissions
                //   on a task delegated to them by someone else.
                const isDelegatorViewTab =
                  delegatedScope === 'delegated_by_me' || delegatedScope === 'pending_approval';
                const canCloseFromMySide =
                  isActiveTask &&
                  delegatedScope !== 'assigned_to_me' &&
                  (isSudo ||
                    (isDelegatedByMe && (!isAssignedToMe || isDelegatorViewTab)));
                const canEditTask =
                  isActiveTask &&
                  delegatedScope !== 'assigned_to_me' &&
                  (isSudo || (isDelegatedByMe && isDelegatorViewTab));
                const canApproveOrReject =
                  delegatedScope !== 'assigned_to_me' &&
                  task.status === 'pending_approval' &&
                  (isSudo || isDelegatedByMe || (hasManagePerms && !isAssignedToMe));
                const canOverrideGate =
                  delegatedScope !== 'assigned_to_me' &&
                  task.is_gate_active &&
                  (isSudo || isDelegatedByMe || (hasManagePerms && !isAssignedToMe));

                const assigneesList =
                  Array.isArray(task.assignees) && task.assignees.length > 0
                    ? task.assignees
                    : [];

                const linkedModelsList =
                  Array.isArray(task.linked_models) && task.linked_models.length > 0
                    ? task.linked_models
                    : task.linked_model_code
                    ? [
                        {
                          id: task.linked_model_id || '',
                          model_code: task.linked_model_code,
                          model_type: '',
                          factory_name: '',
                          status: '',
                          image: task.linked_model_image,
                          image_thumb: task.linked_model_image_thumb
                        }
                      ]
                    : [];

                return (
                  <div
                    key={task.id}
                    className={`bg-white dark:bg-[#1e1f20] rounded-2xl border p-4 shadow-xs space-y-3 transition ${
                      task.is_gate_active
                        ? 'border-rose-300 dark:border-rose-800/80'
                        : task.status === 'pending_approval'
                        ? 'border-amber-300 dark:border-amber-800/80'
                        : 'border-slate-200 dark:border-[#3c4043]'
                    }`}
                  >
                    {/* Top Row: Badges + Title + Edit & Close-By-Delegator Actions */}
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
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] border border-slate-200 dark:border-[#3c4043] text-[10px] font-bold">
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
                                ? 'bg-slate-100 dark:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] border-slate-200 dark:border-[#3c4043]'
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

                        <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                          {toLatinDigits(task.title)}
                        </h3>
                        {task.description && (
                          <p className="text-xs text-slate-600 dark:text-[#c4c7c5] whitespace-pre-wrap leading-relaxed">
                            {toLatinDigits(task.description)}
                          </p>
                        )}
                      </div>

                      {/* Delegator (outside assigned_to_me) / Sudo: Close From My Side + Edit Buttons */}
                      {(canCloseFromMySide || canEditTask) && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {canCloseFromMySide && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setPromptText('');
                                setPromptState({ kind: 'close_by_delegator', task });
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black shadow-xs transition cursor-pointer disabled:opacity-50"
                            >
                              {busy && busyAction === 'close_by_delegator' ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              <span>إغلاق من طرفي</span>
                            </button>
                          )}

                          {canEditTask && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setEditingTask(task);
                                setModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                              <span>تعديل</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Metadata Line: Multi-Assignees, Delegator, Ack, Timestamps */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-slate-500 dark:text-[#9aa0a6]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span>موكلة إلى:</span>
                        {assigneesList.length > 0 ? (
                          assigneesList.map((a) => (
                            <span
                              key={a.key || a.id || a.username}
                              className="inline-flex items-center gap-1.5 ps-1 pe-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-slate-800 dark:text-[#e3e3e3] text-[11px] font-bold"
                            >
                              <UserAvatar
                                src={a.avatar}
                                name={a.real_name}
                                username={a.username}
                                sizeClass="w-4 h-4 text-[9px]"
                                fallbackClassName="bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-black"
                              />
                              <span>{a.real_name || a.username}</span>
                              {a.acknowledged_at && (
                                <UserCheck
                                  className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0"
                                  aria-label="تم تأكيد الاستلام"
                                />
                              )}
                            </span>
                          ))
                        ) : (
                          <strong className="text-slate-800 dark:text-[#e3e3e3]">
                            {task.assignee_name || '—'}
                          </strong>
                        )}
                      </div>
                      <span>
                        بطلب من:{' '}
                        <strong className="text-slate-800 dark:text-[#e3e3e3]">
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
                          استُلمت:{' '}
                          <span className="font-mono">
                            {formatLatinDateTime(task.acknowledged_at)}
                          </span>
                        </span>
                      )}
                    </div>

                    {/* Clear Closure Attribution Badge on Completed Tasks */}
                    {task.status === 'completed' && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {task.closed_mode === 'delegator' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-800 dark:text-[#8ab4f8] text-[11px] font-black">
                            <span>
                              🔒 أُغلقت من طرف الموكِّل:{' '}
                              {task.closed_by_name || task.created_by_name || 'الموكِّل'}
                            </span>
                          </span>
                        ) : task.closed_mode === 'admin' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-purple-50 dark:bg-purple-950/45 border border-purple-200 dark:border-purple-800/70 text-purple-800 dark:text-purple-300 text-[11px] font-black">
                            <span>
                              🛡️ أُغلقت بواسطة الإدارة:{' '}
                              {task.closed_by_name || 'الإدارة العليا'}
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-300 text-[11px] font-black">
                            <span>
                              ✅ أنجزها الموكَّل إليه:{' '}
                              {task.closed_by_name || task.assignee_name || 'الموظف'}
                              {task.requires_manager_approval &&
                              (task.approved_by_name || task.created_by_name)
                                ? ` • اعتمدها: ${task.approved_by_name || task.created_by_name}`
                                : ''}
                            </span>
                          </span>
                        )}

                        {task.completed_at && (
                          <span className="text-[11px] font-mono text-slate-500 dark:text-[#9aa0a6]">
                            بتاريخ: {formatLatinDateTime(task.completed_at)}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Linked Models & Stage Gate Blocker Banner */}
                    {linkedModelsList.length > 0 && (
                      <div
                        className={`p-2.5 rounded-xl border space-y-2 text-xs ${
                          task.is_gate_active
                            ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800/70 text-rose-900 dark:text-rose-200'
                            : 'bg-slate-50 dark:bg-[#28292c]/80 border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3]'
                        }`}
                      >
                        {task.blocks_model_progression && (
                          <div className="flex flex-wrap items-center gap-2">
                            {task.is_gate_active ? (
                              <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                            ) : (
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                            )}
                            <span className="font-black">
                              {task.is_gate_active
                                ? `⛔ موقوف عند: [${task.display_gate_label}]`
                                : task.gate_overridden_at
                                ? `🔓 تم فك الإيقاف اضطرارياً بواسطة ${task.gate_overridden_by_name}`
                                : `✅ تم فك الإيقاف عند [${task.display_gate_label}]`}
                            </span>
                            {task.requires_manager_approval && task.is_gate_active && (
                              <span className="px-2 py-0.5 rounded-full bg-white/80 dark:bg-[#1e1f20] text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[10px] font-black">
                                يتطلب موافقة المدير لفك الإيقاف
                              </span>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          {linkedModelsList.map((m, idx) => (
                            <div
                              key={m.id || `${m.model_code}-${idx}`}
                              className="inline-flex items-center gap-2 ps-1.5 pe-2 py-1 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043]"
                            >
                              <LinkedModelThumb
                                image={m.image}
                                imageThumb={m.image_thumb}
                                code={m.model_code}
                              />
                              <span className="font-black font-mono text-slate-900 dark:text-[#e3e3e3]">
                                موديل {toLatinDigits(m.model_code)}
                              </span>
                              {m.model_type && (
                                <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6]">
                                  ({m.model_type})
                                </span>
                              )}
                              {m.id && (
                                <button
                                  type="button"
                                  onClick={() => onNavigate('unified_model_cards', m.id)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 dark:bg-[#8ab4f8]/15 text-indigo-700 dark:text-[#8ab4f8] text-[10px] font-black hover:bg-indigo-100 dark:hover:bg-[#8ab4f8]/25 transition cursor-pointer shrink-0"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>فتح</span>
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Rejection / Completion / Override notes */}
                    {task.rejection_note && (
                      <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200">
                        <strong className="ml-1">ملاحظة إرجاع للتعديل:</strong>
                        {toLatinDigits(task.rejection_note)}
                      </div>
                    )}
                    {task.completion_note && (
                      <div className="p-2.5 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-900 dark:text-emerald-200">
                        <strong className="ml-1">ملاحظة التنفيذ / الإغلاق:</strong>
                        {toLatinDigits(task.completion_note)}
                      </div>
                    )}
                    {task.gate_override_reason && (
                      <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] text-[11px] text-slate-600 dark:text-[#c4c7c5]">
                        <strong className="ml-1">سبب فك الإيقاف الاضطراري:</strong>
                        {toLatinDigits(task.gate_override_reason)}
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
                          <div className="p-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                            <VoiceMessagePlayer
                              src={task.audio_url}
                              durationSeconds={task.audio_duration_sec}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Action Bar */}
                    {isActiveTask && (
                      <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-slate-100 dark:border-[#3c4043]">
                        {/* Assignee: Acknowledge */}
                        {isAssigneeOrSudo &&
                          isOpenOrProgress &&
                          ((task.status === 'open' && (task.requires_ack || !task.acknowledged_at)) ||
                            (task.requires_ack && isAssignedToMe && !hasMyAck)) && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleAcknowledge(task)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                            >
                              {busy && busyAction === 'ack' ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <UserCheck className="w-3.5 h-3.5" />
                              )}
                              <span>تأكيد الاستلام وبدء التنفيذ</span>
                            </button>
                          )}

                        {/* Assignee or Sudo: Mark Complete */}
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
                            {busy && busyAction === 'complete' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            <span>تم التنفيذ</span>
                          </button>
                        )}

                        {/* Delegator / Sudo: Approve / Request Changes */}
                        {canApproveOrReject && (
                          <>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleApprove(task)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black transition cursor-pointer disabled:opacity-50"
                            >
                              {busy && busyAction === 'approve' ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <Check className="w-4 h-4" />
                              )}
                              <span>اعتماد وإغلاق (Approve)</span>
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
                              {busy && busyAction === 'reject' ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3.5 h-3.5" />
                              )}
                              <span>إرجاع للتعديل (Request Changes)</span>
                            </button>
                          </>
                        )}

                        {/* Delegator / Sudo: Emergency Override Gate */}
                        {canOverrideGate && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setPromptText('');
                              setPromptState({ kind: 'override', task });
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 text-xs font-black transition cursor-pointer mr-auto disabled:opacity-50"
                          >
                            {busy && busyAction === 'override' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ShieldOff className="w-3.5 h-3.5" />
                            )}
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
            className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-4 shadow-sm space-y-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={newPersonalTitle}
                onChange={(e) => setNewPersonalTitle(e.target.value)}
                placeholder="أضف مهمة شخصية سريعة..."
                className="flex-1 min-w-[220px] px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <input
                type="datetime-local"
                value={newPersonalDue}
                onChange={(e) => setNewPersonalDue(e.target.value)}
                dir="ltr"
                title="تاريخ ووقت تذكير (اختياري)"
                className="px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-mono font-bold text-slate-800 dark:text-[#e3e3e3]"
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
              className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c]/70 border border-slate-200 dark:border-[#3c4043]/80 text-[11px] font-semibold text-slate-700 dark:text-[#c4c7c5]"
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
                    : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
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
                    : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043]'
                }`}
              >
                <span>المكتملة</span>
                <span className="font-mono text-[10px] px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/10">
                  {formatLatinNumber(completedPersonalList.length)}
                </span>
              </button>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-[#9aa0a6]">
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
            <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl p-10 text-center space-y-1.5">
              <CheckCircle2 className="w-9 h-9 mx-auto text-emerald-500 opacity-75" />
              <p className="text-sm font-black text-slate-700 dark:text-[#e3e3e3]">
                {personalFilter === 'active'
                  ? 'لا توجد مهام شخصية نشطة — يومك منظم!'
                  : 'لا توجد مهام مكتملة بعد'}
              </p>
            </div>
          ) : (
            <div className="bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl divide-y divide-slate-100 dark:divide-[#3c4043]/70 shadow-sm">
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
                          : 'border-slate-300 dark:border-[#3c4043] hover:border-indigo-500'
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
                          className="w-full px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3]"
                        />
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            value={editPersonalNotes}
                            onChange={(e) => setEditPersonalNotes(e.target.value)}
                            placeholder="ملاحظة..."
                            className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-[11px] text-slate-800 dark:text-[#e3e3e3]"
                          />
                          <input
                            type="datetime-local"
                            value={editPersonalDue}
                            onChange={(e) => setEditPersonalDue(e.target.value)}
                            dir="ltr"
                            className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-[11px] font-mono text-slate-800 dark:text-[#e3e3e3]"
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
                            className="px-3 py-1 rounded-lg bg-slate-100 dark:bg-[#28292c] text-slate-600 dark:text-[#c4c7c5] text-[11px] font-bold cursor-pointer"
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
                              ? 'line-through text-slate-400 dark:text-[#9aa0a6]'
                              : 'text-slate-900 dark:text-[#e3e3e3]'
                          }`}
                        >
                          {item.title}
                        </p>
                        {item.notes && (
                          <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] mt-0.5">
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
                              <span className="inline-flex items-center gap-1 text-slate-500 dark:text-[#9aa0a6] font-mono tabular-nums">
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
                            <span className="inline-flex items-center gap-1 text-slate-400 dark:text-[#9aa0a6] font-mono tabular-nums">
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
                          className="p-1.5 rounded-lg text-slate-500 dark:text-[#9aa0a6] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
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
        onSaved={(saved) => {
          patchDelegatedTaskInPlace(saved, { prevTask: editingTask });
        }}
      />

      {/* Action Note Modal (Complete / Reject / Override Gate / Close By Delegator) */}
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
                  : promptState.kind === 'close_by_delegator'
                  ? 'إغلاق المهمة من طرفي'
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
              المهمة:{' '}
              <strong className="text-slate-900 dark:text-[#e3e3e3]">
                {toLatinDigits(promptState.task.title)}
              </strong>
            </p>

            {promptState.kind === 'close_by_delegator' && (
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-[11px] text-emerald-900 dark:text-emerald-200 flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                <span>
                  سيتم إغلاق هذه المهمة فوراً من طرفك وفك أي إيقاف مرتبط بها على الموديلات، مع تسجيل جهة الإغلاق بوضوح في تبويب «المكتملة».
                </span>
              </div>
            )}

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
              onChange={(e) => setPromptText(toLatinDigits(e.target.value))}
              placeholder={
                promptState.kind === 'complete'
                  ? 'ملاحظة التنفيذ (اختياري)...'
                  : promptState.kind === 'reject'
                  ? 'اذكر التعديلات المطلوبة من الموظف...'
                  : promptState.kind === 'close_by_delegator'
                  ? 'ملاحظة الإغلاق — اختياري...'
                  : 'سبب فك الإيقاف الاضطراري (اختياري، مثل: الموظف في إجازة)...'
              }
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6]"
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
                  promptState.kind === 'complete' || promptState.kind === 'close_by_delegator'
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
                  : promptState.kind === 'close_by_delegator'
                  ? 'تأكيد إغلاق المهمة وفك الإيقاف'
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
