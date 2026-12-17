import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Image as ImageIcon,
  Loader2,
  Lock,
  Mic,
  ShieldAlert,
  Square,
  Upload,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { TaskAssigneeMultiPicker } from './TaskAssigneeMultiPicker';
import { TaskModelMultiPicker } from './TaskModelMultiPicker';
import { VoiceMessagePlayer } from './VoiceMessagePlayer';
import type {
  DelegatedTaskItem,
  ModelRoutingResponse,
  TaskAssigneeOption,
  TaskUrgencyMode
} from '../types';
import { toLatinDigits } from '../utils/latinDigits';
import { useModalBackHandler } from '../utils/mobileBackNav';

interface DelegatedTaskModalProps {
  isOpen: boolean;
  editingTask?: DelegatedTaskItem | null;
  assignees: TaskAssigneeOption[];
  onClose: () => void;
  onSaved: (task: DelegatedTaskItem) => void;
}

const MAX_VOICE_SEC = 120;

const LEGACY_STAGE_OPTIONS: Array<{ code: string; label: string }> = [
  { code: 'cutting', label: 'القص' },
  { code: 'printing', label: 'المطابع والتطريز' },
  { code: 'sewing', label: 'المكن والخياطة' },
  { code: 'finishing', label: 'التشطيب' },
  { code: 'ironing', label: 'المكواة' },
  { code: 'packing', label: 'التعبئة والتغليف' },
  { code: 'dozens', label: 'الدست' }
];

const ROUTING_STAGE_LABELS: Record<string, string> = {
  design: 'التصميم',
  cutting: 'القص',
  qc_before_print: 'عد قبل الطباعة',
  printing: 'المطابع / التطريز',
  qc_after_print: 'عد بعد الطباعة',
  sewing: 'المكن والخياطة',
  qc_after_sewing: 'عد بعد المكن',
  finishing: 'التشطيب',
  ironing: 'المكواة',
  packaging: 'التعبئة والتغليف',
  dozens: 'الدست'
};

function formatTimer(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return toLatinDigits(`${mm}:${ss}`);
}

export const DelegatedTaskModal: React.FC<DelegatedTaskModalProps> = ({
  isOpen,
  editingTask,
  assignees,
  onClose,
  onSaved
}) => {
  const { models, addFlashMessage, canRequireTaskApproval } = useApp();
  const allowRequireApproval = canRequireTaskApproval();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [selectedAssigneeIds, setSelectedAssigneeIds] = useState<string[]>([]);
  const [urgencyMode, setUrgencyMode] = useState<TaskUrgencyMode>('urgent');
  const [dueDate, setDueDate] = useState('');
  const [requiresAck, setRequiresAck] = useState(true);
  const [requiresManagerApproval, setRequiresManagerApproval] = useState(false);
  const [confirmApprovalOpen, setConfirmApprovalOpen] = useState(false);
  const [confirmStageGateOpen, setConfirmStageGateOpen] = useState(false);

  // Linked models & Stage Gate
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const [blocksModel, setBlocksModel] = useState(false);
  const [blockedStageCode, setBlockedStageCode] = useState('');
  const [blockedRoutingStepId, setBlockedRoutingStepId] = useState<number | null>(null);
  const [routingData, setRoutingData] = useState<ModelRoutingResponse | null>(null);
  const [loadingRouting, setLoadingRouting] = useState(false);

  // Attachments (R2 / local fallback)
  const [imageUrl, setImageUrl] = useState('');
  const [imageKey, setImageKey] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);

  const [audioUrl, setAudioUrl] = useState('');
  const [audioKey, setAudioKey] = useState('');
  const [audioDurationSec, setAudioDurationSec] = useState<number | null>(null);
  const [uploadingAudio, setUploadingAudio] = useState(false);

  // Voice Recorder
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);

  const [saving, setSaving] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useModalBackHandler(isOpen, () => {
    if (confirmStageGateOpen) {
      setConfirmStageGateOpen(false);
      return;
    }
    if (confirmApprovalOpen) {
      setConfirmApprovalOpen(false);
      return;
    }
    onClose();
  });

  const activeModels = useMemo(() => models.filter((m) => !m.is_deleted), [models]);

  const selectedModelsList = useMemo(
    () =>
      selectedModelIds
        .map((id) => activeModels.find((m) => m.id === id))
        .filter((m): m is NonNullable<typeof m> => Boolean(m)),
    [activeModels, selectedModelIds]
  );

  const selectedModelsLabel = useMemo(() => {
    const codes = selectedModelsList
      .map((m) => toLatinDigits(m.model_code || '').trim())
      .filter(Boolean);
    if (codes.length === 0) {
      return selectedModelIds.length > 1 ? 'الموديلات المحددة' : 'الموديل المحدد';
    }
    if (codes.length === 1) {
      return `الموديل (${codes[0]})`;
    }
    return `الموديلات (${codes.join('، ')})`;
  }, [selectedModelsList, selectedModelIds.length]);

  const singleSelectedModel = useMemo(
    () =>
      selectedModelIds.length === 1
        ? activeModels.find((m) => m.id === selectedModelIds[0]) || null
        : null,
    [activeModels, selectedModelIds]
  );

  const isSingleCustomRoutingModel = singleSelectedModel?.routing_mode === 'custom';

  const selectedStageLabel = useMemo(() => {
    if (!blocksModel) return '';
    if (
      selectedModelIds.length === 1 &&
      isSingleCustomRoutingModel &&
      blockedRoutingStepId &&
      routingData?.pieces?.length
    ) {
      for (const piece of routingData.pieces) {
        const matchedStep = (piece.steps || []).find((s) => s.id === blockedRoutingStepId);
        if (matchedStep) {
          const base =
            matchedStep.label ||
            ROUTING_STAGE_LABELS[matchedStep.stage_key] ||
            matchedStep.stage_key;
          return piece.name ? `${piece.name} — ${base}` : base;
        }
      }
    }
    if (!blockedStageCode) return '';
    const legacyMatch = LEGACY_STAGE_OPTIONS.find((opt) => opt.code === blockedStageCode);
    if (legacyMatch) return legacyMatch.label;
    return ROUTING_STAGE_LABELS[blockedStageCode] || blockedStageCode;
  }, [
    blocksModel,
    selectedModelIds.length,
    isSingleCustomRoutingModel,
    blockedRoutingStepId,
    routingData,
    blockedStageCode
  ]);

  const stopRecorderCleanup = () => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
    setIsRecording(false);
  };

  useEffect(() => {
    if (!isOpen) {
      stopRecorderCleanup();
      setConfirmApprovalOpen(false);
      setConfirmStageGateOpen(false);
      return;
    }
    setConfirmApprovalOpen(false);
    setConfirmStageGateOpen(false);

    if (editingTask) {
      setTitle(editingTask.title || '');
      setDescription(editingTask.description || '');

      // Resolve initial multi-assignees cleanly against available assignee options
      const rawAssigneeCandidates: string[] = [];
      if (Array.isArray(editingTask.assignee_ids) && editingTask.assignee_ids.length > 0) {
        rawAssigneeCandidates.push(...editingTask.assignee_ids);
      } else if (Array.isArray(editingTask.assignees) && editingTask.assignees.length > 0) {
        editingTask.assignees.forEach((a) => {
          if (a.id) rawAssigneeCandidates.push(a.id);
          else if (a.key) rawAssigneeCandidates.push(a.key);
        });
      } else if (editingTask.assignee_id || editingTask.assignee_key) {
        rawAssigneeCandidates.push(editingTask.assignee_id || editingTask.assignee_key);
      }

      const mappedAssignees: string[] = [];
      const seenAssignees = new Set<string>();
      rawAssigneeCandidates.forEach((cand) => {
        const clean = String(cand || '').trim();
        if (!clean) return;
        const matched = assignees.find(
          (u) => u.id === clean || u.user_key === clean || String(u.pk) === clean
        );
        const resolvedId = matched ? matched.id : clean;
        if (!seenAssignees.has(resolvedId)) {
          seenAssignees.add(resolvedId);
          mappedAssignees.push(resolvedId);
        }
      });
      setSelectedAssigneeIds(mappedAssignees);

      setUrgencyMode(editingTask.urgency_mode || 'not_urgent');
      setDueDate(editingTask.due_date || '');
      setRequiresAck(Boolean(editingTask.requires_ack));
      setRequiresManagerApproval(Boolean(editingTask.requires_manager_approval));

      // Resolve initial multi-models
      const rawModelIds: string[] = [];
      if (Array.isArray(editingTask.linked_model_ids) && editingTask.linked_model_ids.length > 0) {
        rawModelIds.push(...editingTask.linked_model_ids);
      } else if (Array.isArray(editingTask.linked_models) && editingTask.linked_models.length > 0) {
        editingTask.linked_models.forEach((m) => {
          if (m.id) rawModelIds.push(m.id);
        });
      } else if (editingTask.linked_model_id) {
        rawModelIds.push(editingTask.linked_model_id);
      }
      const uniqueModels = Array.from(new Set(rawModelIds.filter(Boolean)));
      setSelectedModelIds(uniqueModels);

      const isBlocking = Boolean(editingTask.blocks_model_progression && uniqueModels.length > 0);
      setBlocksModel(isBlocking);
      setBlockedStageCode(isBlocking ? editingTask.blocked_stage_code || 'sewing' : '');
      setBlockedRoutingStepId(
        isBlocking && uniqueModels.length === 1
          ? (editingTask.blocked_routing_step_id ?? null)
          : null
      );

      setImageUrl(editingTask.image_url || '');
      setImageKey(editingTask.image_key || '');
      setAudioUrl(editingTask.audio_url || '');
      setAudioKey(editingTask.audio_key || '');
      setAudioDurationSec(editingTask.audio_duration_sec ?? null);
    } else {
      setTitle('');
      setDescription('');
      setSelectedAssigneeIds([]);
      setUrgencyMode('urgent');
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      setDueDate(tomorrow.toISOString().slice(0, 10));
      setRequiresAck(true);
      // Strictly OFF by default on new tasks
      setRequiresManagerApproval(false);
      setSelectedModelIds([]);
      setBlocksModel(false);
      setBlockedStageCode('');
      setBlockedRoutingStepId(null);
      setImageUrl('');
      setImageKey('');
      setAudioUrl('');
      setAudioKey('');
      setAudioDurationSec(null);
    }
  }, [isOpen, editingTask, assignees]);

  // Fetch Dynamic Routing steps when exactly 1 custom-routing model is selected
  useEffect(() => {
    if (!isOpen || !singleSelectedModel || singleSelectedModel.routing_mode !== 'custom') {
      setRoutingData(null);
      return;
    }
    let cancelled = false;
    setLoadingRouting(true);
    api
      .getModelRouting(singleSelectedModel.id)
      .then((res) => {
        if (!cancelled) setRoutingData(res);
      })
      .catch(() => {
        if (!cancelled) setRoutingData(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingRouting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, singleSelectedModel]);

  const handleModelsChange = (nextIds: string[]) => {
    setSelectedModelIds(nextIds);
    if (nextIds.length === 0) {
      setBlocksModel(false);
      setBlockedStageCode('');
      setBlockedRoutingStepId(null);
    } else if (nextIds.length > 1) {
      setBlockedRoutingStepId(null);
      if (blocksModel && !blockedStageCode) {
        setBlockedStageCode('sewing');
      }
    } else if (nextIds[0] !== selectedModelIds[0]) {
      setBlockedRoutingStepId(null);
    }
  };

  const handleToggleBlocksModel = (checked: boolean) => {
    if (checked && !blocksModel) {
      // Mandatory explicit confirmation when turning ON (false -> true)
      setConfirmStageGateOpen(true);
      return;
    }
    // Turning OFF (true -> false) happens immediately without confirmation
    setBlocksModel(false);
    setBlockedStageCode('');
    setBlockedRoutingStepId(null);
  };

  const handleToggleRequiresApproval = (nextChecked: boolean) => {
    if (!allowRequireApproval) return;
    if (nextChecked && !requiresManagerApproval) {
      // Mandatory explicit confirmation when turning ON (false -> true)
      setConfirmApprovalOpen(true);
      return;
    }
    // Turning OFF (true -> false) happens immediately without confirmation
    setRequiresManagerApproval(false);
  };

  // Upload image helper (used by both File picker & Ctrl+V clipboard paste)
  const handleImageFile = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      addFlashMessage('يرجى اختيار ملف صورة صالح (JPG / PNG / WEBP).', 'warning');
      return;
    }
    setUploadingImage(true);
    try {
      const uploaded = await api.uploadTaskMedia(file, 'image');
      setImageUrl(uploaded.url);
      setImageKey(uploaded.key);
      addFlashMessage('تم رفع الصورة بنجاح.', 'success');
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر رفع الصورة.', 'danger');
    } finally {
      setUploadingImage(false);
    }
  };

  // Support Ctrl+V paste of screenshot/image directly inside the modal
  useEffect(() => {
    if (!isOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            handleImageFile(blob);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isOpen]);

  const startVoiceRecording = async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      addFlashMessage('متصفحك لا يدعم تسجيل الصوت مباشرة.', 'warning');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;
      recordStartRef.current = Date.now();
      setRecordingSec(0);
      setIsRecording(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const elapsed = Math.min(
          MAX_VOICE_SEC,
          Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000))
        );
        const chunks = audioChunksRef.current;
        stopRecorderCleanup();
        if (!chunks.length) return;
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        setUploadingAudio(true);
        try {
          const uploaded = await api.uploadTaskMedia(blob, 'voice', elapsed);
          setAudioUrl(uploaded.url);
          setAudioKey(uploaded.key);
          setAudioDurationSec(uploaded.audio_duration_sec ?? elapsed);
          addFlashMessage('تم رفع التسجيل الصوتي بنجاح.', 'success');
        } catch (err: any) {
          addFlashMessage(err?.message || 'تعذر رفع التسجيل الصوتي.', 'danger');
        } finally {
          setUploadingAudio(false);
        }
      };

      recorder.start();
      recordTimerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - recordStartRef.current) / 1000);
        setRecordingSec(sec);
        if (sec >= MAX_VOICE_SEC && mediaRecorderRef.current?.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
      }, 250);
    } catch {
      stopRecorderCleanup();
      addFlashMessage('يرجى السماح بالوصول للميكروفون لتسجيل الملاحظة الصوتية.', 'warning');
    }
  };

  const stopVoiceRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
    } else {
      stopRecorderCleanup();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      addFlashMessage('يرجى كتابة عنوان المهمة.', 'warning');
      return;
    }
    if (selectedAssigneeIds.length === 0) {
      addFlashMessage('يرجى اختيار موظف واحد على الأقل لتوكيل المهمة.', 'warning');
      return;
    }
    if (urgencyMode === 'deadline' && !dueDate) {
      addFlashMessage('يرجى تحديد تاريخ الاستحقاق.', 'warning');
      return;
    }
    if (blocksModel && selectedModelIds.length === 0) {
      addFlashMessage('يرجى اختيار موديل واحد على الأقل لتفعيل إيقاف المرحلة.', 'warning');
      return;
    }
    if (blocksModel && isSingleCustomRoutingModel && !blockedRoutingStepId && !blockedStageCode) {
      addFlashMessage('يرجى اختيار خطوة أو مرحلة لإيقاف الموديل عندها.', 'warning');
      return;
    }
    if (blocksModel && !isSingleCustomRoutingModel && !blockedStageCode) {
      addFlashMessage('يرجى اختيار المرحلة التي سيتوقف عندها الموديل.', 'warning');
      return;
    }

    setSaving(true);
    try {
      const effectiveBlocks = Boolean(selectedModelIds.length > 0 && blocksModel);
      const payload: Parameters<typeof api.createDelegatedTask>[0] = {
        title: cleanTitle,
        description: description.trim(),
        assignee_id: selectedAssigneeIds[0],
        assignee_ids: selectedAssigneeIds,
        urgency_mode: urgencyMode,
        due_date: urgencyMode === 'deadline' ? dueDate : null,
        requires_ack: requiresAck,
        linked_model_id: selectedModelIds[0] || null,
        linked_model_ids: selectedModelIds,
        blocks_model_progression: effectiveBlocks,
        blocked_stage_code: effectiveBlocks ? blockedStageCode : '',
        blocked_routing_step_id:
          effectiveBlocks && selectedModelIds.length === 1 && isSingleCustomRoutingModel
            ? blockedRoutingStepId
            : null,
        image_url: imageUrl,
        image_key: imageKey,
        audio_url: audioUrl,
        audio_key: audioKey,
        audio_duration_sec: audioUrl ? audioDurationSec : null
      };

      if (allowRequireApproval) {
        payload.requires_manager_approval = requiresManagerApproval;
      } else if (!editingTask) {
        payload.requires_manager_approval = false;
      }

      const saved = editingTask
        ? await api.updateDelegatedTask(editingTask.id, payload)
        : await api.createDelegatedTask(payload);

      addFlashMessage(
        editingTask ? 'تم تعديل المهمة الموكلة بنجاح.' : 'تم توكيل المهمة بنجاح.',
        'success'
      );
      onSaved(saved);
      onClose();
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ المهمة الموكلة.', 'danger');
    } finally {
      setSaving(false);
    }
  };

  if (!isOpen) return null;

  const showReadOnlyApprovalBadge =
    !allowRequireApproval && Boolean(editingTask?.requires_manager_approval);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        dir="rtl"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[92vh] bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] rounded-2xl shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-base font-black text-slate-900 dark:text-[#e3e3e3]">
              {editingTask ? 'تعديل المهمة الموكلة' : 'توكيل مهمة جديدة'}
            </h3>
            <p className="text-xs text-slate-500 dark:text-[#9aa0a6] mt-0.5">
              حدد الموظفين والأولوية والمرفقات أو اربطها بموديل أو أكثر مع إيقاف مرحلة محددة
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-500 dark:text-[#c4c7c5] hover:bg-slate-100 dark:hover:bg-[#28292c] transition cursor-pointer"
            aria-label="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Title & Description */}
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
                عنوان المهمة *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(toLatinDigits(e.target.value))}
                placeholder="مثال: مراجعة مقاسات عينة الموديل قبل دخول المكن"
                required
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-sm font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                التفاصيل والتعليمات (اختياري)
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(toLatinDigits(e.target.value))}
                placeholder="اكتب أي تفاصيل إضافية أو تعليمات تنفيذ..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#9aa0a6] focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
              />
            </div>
          </div>

          {/* Multi-Assignee Custom Picker */}
          <div>
            <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
              توكيل إلى (موظف واحد أو أكثر) *
            </label>
            <TaskAssigneeMultiPicker
              assignees={assignees}
              selectedIds={selectedAssigneeIds}
              onChange={setSelectedAssigneeIds}
              disabled={saving}
            />
          </div>

          {/* Urgency Mode (3 modes) */}
          <div className="space-y-2">
            <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3]">
              الأولوية / الموعد
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setUrgencyMode('urgent')}
                className={`p-3 rounded-xl border text-start transition cursor-pointer ${
                  urgencyMode === 'urgent'
                    ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-400 dark:border-rose-700 ring-1 ring-rose-400/50'
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] hover:border-slate-300 dark:hover:border-[#8ab4f8]/40'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-black text-rose-700 dark:text-rose-300">
                  <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
                  <span>عاجل — نفس اليوم</span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] mt-1">
                  تصعيد تلقائي غداً إذا لم تُنفَّذ اليوم
                </p>
              </button>

              <button
                type="button"
                onClick={() => setUrgencyMode('deadline')}
                className={`p-3 rounded-xl border text-start transition cursor-pointer ${
                  urgencyMode === 'deadline'
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 dark:border-amber-700 ring-1 ring-amber-400/50'
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] hover:border-slate-300 dark:hover:border-[#8ab4f8]/40'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-black text-amber-700 dark:text-amber-300">
                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                  <span>بتاريخ محدد</span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] mt-1">
                  تصعيد تلقائي بعد تجاوز الموعد
                </p>
              </button>

              <button
                type="button"
                onClick={() => setUrgencyMode('not_urgent')}
                className={`p-3 rounded-xl border text-start transition cursor-pointer ${
                  urgencyMode === 'not_urgent'
                    ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 border-indigo-400 dark:border-[#8ab4f8]/40 ring-1 ring-indigo-400/40'
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] hover:border-slate-300 dark:hover:border-[#8ab4f8]/40'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-black text-indigo-700 dark:text-[#8ab4f8]">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>غير عاجل — بدون موعد</span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#9aa0a6] mt-1">
                  يمكنك تعديلها وإضافة موعد لاحقاً
                </p>
              </button>
            </div>

            {urgencyMode === 'deadline' && (
              <div className="pt-1">
                <label className="block text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] mb-1">
                  تاريخ الاستحقاق المطلوب *
                </label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  required
                  dir="ltr"
                  className="px-3.5 py-2 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-mono font-bold text-slate-900 dark:text-[#e3e3e3]"
                />
              </div>
            )}
          </div>

          {/* Requires Ack Toggle */}
          <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] cursor-pointer">
            <div>
              <span className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                طلب تأكيد الاستلام (تأكيد العلم وبدء التنفيذ)
              </span>
              <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                يظهر للموظف زر «تأكيد الاستلام وبدء التنفيذ» ويُسجَّل التوقيت تلقائياً
              </span>
            </div>
            <input
              type="checkbox"
              checked={requiresAck}
              onChange={(e) => setRequiresAck(e.target.checked)}
              className="w-4 h-4 accent-indigo-600 cursor-pointer shrink-0"
            />
          </label>

          {/* Attachments: Image (Upload / Ctrl+V) + Voice Note Recorder (up to 2 min) */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                المرفقات (صورة + تسجيل صوتي)
              </span>
              <span className="text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                يمكنك لصق صورة مباشرة عبر Ctrl+V
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Image Upload / Preview */}
              <div className="p-3 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                    <ImageIcon className="w-3.5 h-3.5 text-indigo-600 dark:text-[#8ab4f8]" />
                    <span>صورة مرفقة</span>
                  </span>
                  {imageUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setImageUrl('');
                        setImageKey('');
                      }}
                      className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      حذف
                    </button>
                  )}
                </div>

                {imageUrl ? (
                  <img
                    src={imageUrl}
                    alt="مرفق المهمة"
                    loading="lazy"
                    decoding="async"
                    className="w-full h-28 object-cover rounded-xl border border-slate-200 dark:border-[#3c4043]"
                  />
                ) : (
                  <button
                    type="button"
                    disabled={uploadingImage}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full py-5 rounded-xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-[#8ab4f8] text-slate-500 dark:text-[#c4c7c5] flex flex-col items-center justify-center gap-1 text-[11px] font-bold transition cursor-pointer disabled:opacity-50"
                  >
                    {uploadingImage ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-indigo-600 dark:text-[#8ab4f8]" />
                        <span>جاري الرفع...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="w-4 h-4" />
                        <span>اختر صورة أو الصق (Ctrl+V)</span>
                      </>
                    )}
                  </button>
                )}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImageFile(f);
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Voice Note Recorder / Preview */}
              <div className="p-3 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                    <Mic className="w-3.5 h-3.5 text-indigo-600 dark:text-[#8ab4f8]" />
                    <span>تسجيل صوتي (حتى 2 دقيقة)</span>
                  </span>
                  {audioUrl && !isRecording && (
                    <button
                      type="button"
                      onClick={() => {
                        setAudioUrl('');
                        setAudioKey('');
                        setAudioDurationSec(null);
                      }}
                      className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      حذف
                    </button>
                  )}
                </div>

                {isRecording ? (
                  <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse" />
                      <span className="text-xs font-black font-mono text-rose-700 dark:text-rose-300 tabular-nums">
                        {formatTimer(recordingSec)} / 02:00
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={stopVoiceRecording}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-black cursor-pointer"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>إيقاف وحفظ</span>
                    </button>
                  </div>
                ) : uploadingAudio ? (
                  <div className="py-5 flex items-center justify-center gap-2 text-xs font-bold text-indigo-600 dark:text-[#8ab4f8]">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري رفع التسجيل الصوتي...</span>
                  </div>
                ) : audioUrl ? (
                  <div className="p-1.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043]">
                    <VoiceMessagePlayer src={audioUrl} durationSeconds={audioDurationSec} />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={startVoiceRecording}
                    className="w-full py-5 rounded-xl border-2 border-dashed border-slate-300 dark:border-[#3c4043] hover:border-indigo-400 dark:hover:border-[#8ab4f8] text-slate-500 dark:text-[#c4c7c5] flex flex-col items-center justify-center gap-1 text-[11px] font-bold transition cursor-pointer"
                  >
                    <Mic className="w-4 h-4 text-rose-500" />
                    <span>اضغط لتسجيل ملاحظة صوتية</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Rich Multi-Model Picker & Stage Gate */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                ربط بموديل أو أكثر (اختياري)
              </label>
              {selectedModelIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => handleModelsChange([])}
                  className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                >
                  إلغاء ربط الكل
                </button>
              )}
            </div>

            <TaskModelMultiPicker
              models={activeModels}
              selectedIds={selectedModelIds}
              onChange={handleModelsChange}
              disabled={saving}
            />

            {/* Model Stage Gate Blocker (appears when 1+ models selected) */}
            {selectedModelIds.length >= 1 && (
              <div className="pt-2 border-t border-slate-200 dark:border-[#3c4043] space-y-3">
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
                    <div>
                      <span className="block text-xs font-black text-rose-900 dark:text-rose-200">
                        إيقاف {selectedModelIds.length > 1 ? 'الموديلات المحددة' : 'الموديل'} لحين التنفيذ (Model Stage Gate)
                      </span>
                      <span className="block text-[10px] text-rose-700/80 dark:text-rose-300/80">
                        يمنع بدء أو تحويل {selectedModelIds.length > 1 ? 'الموديلات' : 'الموديل'} عند المرحلة المحددة حتى تُنفَّذ المهمة
                      </span>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={blocksModel}
                    onChange={(e) => handleToggleBlocksModel(e.target.checked)}
                    className="w-4 h-4 accent-rose-600 cursor-pointer shrink-0"
                  />
                </label>

                {blocksModel && (
                  <div className="p-3.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-rose-200/80 dark:border-rose-900/60 space-y-3">
                    {selectedModelIds.length === 1 && isSingleCustomRoutingModel ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                            اختر خطوة الإيقاف من خط السير الديناميكي:
                          </span>
                          <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400">
                            اضغط على الخطوة لوضع بوابة «إيقاف هنا»
                          </span>
                        </div>

                        {loadingRouting ? (
                          <div className="py-4 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-[#9aa0a6]">
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>جاري تحميل خط سير الموديل...</span>
                          </div>
                        ) : routingData?.pieces?.length ? (
                          <div className="space-y-2.5">
                            {routingData.pieces.map((piece) => (
                              <div
                                key={piece.id}
                                className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] space-y-2"
                              >
                                <div className="text-[11px] font-black text-slate-700 dark:text-[#e3e3e3]">
                                  🧩 {piece.name}
                                  {piece.group_name ? (
                                    <span className="text-[10px] font-bold text-slate-500 dark:text-[#9aa0a6] mr-1.5">
                                      (مجموعة: {piece.group_name})
                                    </span>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {(piece.steps || []).map((step, idx) => {
                                    const selected = blockedRoutingStepId === step.id;
                                    const stepTitle =
                                      step.label ||
                                      ROUTING_STAGE_LABELS[step.stage_key] ||
                                      step.stage_key;
                                    return (
                                      <React.Fragment key={step.id ?? `${piece.id}-${idx}`}>
                                        {idx > 0 && (
                                          <ArrowLeft className="w-3.5 h-3.5 text-slate-400 dark:text-[#9aa0a6] shrink-0" />
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setBlockedRoutingStepId(
                                              typeof step.id === 'number' ? step.id : null
                                            );
                                            setBlockedStageCode(step.stage_key);
                                          }}
                                          className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-black transition cursor-pointer flex items-center gap-1 ${
                                            selected
                                              ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                              : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:border-rose-400'
                                          }`}
                                        >
                                          <span className="font-mono text-[10px] opacity-80">
                                            #{toLatinDigits(step.step_index)}
                                          </span>
                                          <span>{stepTitle}</span>
                                          {selected && (
                                            <span className="px-1.5 py-0.2 rounded bg-white/20 text-[9px] font-black">
                                              ⛔ إيقاف هنا
                                            </span>
                                          )}
                                        </button>
                                      </React.Fragment>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-xs text-slate-500 dark:text-[#9aa0a6]">
                              لا توجد خطوات مترجمة — اختر المرحلة العامة أدناه:
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                              {LEGACY_STAGE_OPTIONS.map((opt) => {
                                const active = blockedStageCode === opt.code;
                                return (
                                  <button
                                    key={opt.code}
                                    type="button"
                                    onClick={() => setBlockedStageCode(opt.code)}
                                    className={`px-3 py-1.5 rounded-xl border text-xs font-black transition cursor-pointer ${
                                      active
                                        ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                        : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:border-rose-400'
                                    }`}
                                  >
                                    {active ? '⛔ ' : ''}
                                    {opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <label className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                          المرحلة التي {selectedModelIds.length > 1 ? 'تتوقف عندها الموديلات' : 'يتوقف عندها الموديل'}:
                        </label>
                        {selectedModelIds.length > 1 && (
                          <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-[11px] font-bold text-amber-900 dark:text-amber-200">
                            سيتم إيقاف جميع الموديلات المحددة (
                            <span className="font-mono font-black">
                              {toLatinDigits(selectedModelIds.length)}
                            </span>
                            ) عند هذه المرحلة لحين إتمام المهمة أو إغلاقها.
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          {LEGACY_STAGE_OPTIONS.map((opt) => {
                            const active = blockedStageCode === opt.code;
                            return (
                              <button
                                key={opt.code}
                                type="button"
                                onClick={() => setBlockedStageCode(opt.code)}
                                className={`px-3 py-1.5 rounded-xl border text-xs font-black transition cursor-pointer ${
                                  active
                                    ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                    : 'bg-slate-50 dark:bg-[#28292c] text-slate-700 dark:text-[#c4c7c5] border-slate-200 dark:border-[#3c4043] hover:border-rose-400'
                                }`}
                              >
                                {active ? '⛔ ' : ''}
                                {opt.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Prominent Active Stage Gate Warning Banner */}
                    {selectedStageLabel && (
                      <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-300 dark:border-rose-800/70 text-xs font-black text-rose-800 dark:text-rose-200 leading-relaxed">
                        ⛔ تنبيه نشط: سيتم إيقاف {selectedModelsLabel} مؤقتاً عند مرحلة [
                        {toLatinDigits(selectedStageLabel)}] ولن يسمح النظام بتمريره حتى تُنفَّذ هذه المهمة.
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Manager Approval Permission-Gated Control */}
            {allowRequireApproval && (
              <label className="flex items-center justify-between gap-3 pt-3 border-t border-slate-200 dark:border-[#3c4043] cursor-pointer">
                <div>
                  <span className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                    اشتراط اعتمادي بعد التنفيذ
                  </span>
                  <span className="block text-[10px] text-slate-500 dark:text-[#9aa0a6]">
                    {blocksModel
                      ? 'يبقى الموديل موقوفاً في حالة «بانتظار موافقة المدير» بعد تنفيذ الموظف حتى تعتمد الإغلاق يدوياً'
                      : 'عند تنفيذ الموظف للمهمة تنتقل إلى «بانتظار موافقتي» ولا تُغلق تلقائياً حتى تعتمدها يدوياً'}
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={requiresManagerApproval}
                  onChange={(e) => handleToggleRequiresApproval(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 cursor-pointer shrink-0"
                />
              </label>
            )}

            {/* Read-only badge if editing an existing task that already requires approval without permission */}
            {showReadOnlyApprovalBadge && (
              <div className="pt-3 border-t border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-bold text-slate-700 dark:text-[#c4c7c5]">
                  اشتراط الاعتماد بعد التنفيذ
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-800/70 text-amber-800 dark:text-amber-300 text-[11px] font-black">
                  <Lock className="w-3 h-3" />
                  <span>مفعّل بواسطة الإدارة العليا</span>
                </span>
              </div>
            )}
          </div>

          {/* Footer Buttons */}
          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving || uploadingImage || uploadingAudio || isRecording}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              )}
              <span>{editingTask ? 'حفظ التعديلات' : 'إرسال وتوكيل المهمة'}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Explicit Confirmation Dialog When Enabling Model Stage Gate (blocks_model_progression) */}
      {confirmStageGateOpen && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/65 dark:bg-black/80 backdrop-blur-xs flex items-center justify-center p-3"
          onClick={(e) => {
            e.stopPropagation();
            setConfirmStageGateOpen(false);
          }}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] border border-rose-300 dark:border-rose-800/80 rounded-2xl shadow-2xl p-5 space-y-4 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/70 text-rose-600 dark:text-rose-300 flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  ⚠️ تأكيد إيقاف الموديل لحين تنفيذ المهمة
                </h4>
                <p className="text-xs text-slate-600 dark:text-[#c4c7c5] mt-2 leading-relaxed">
                  هل أنت متأكد أنك تريد إيقاف{' '}
                  <strong className="text-slate-900 dark:text-[#e3e3e3]">
                    {selectedModelsLabel}
                  </strong>{' '}
                  ومنع دخوله/تحويله عند المرحلة التي ستحددها لحين إتمام هذه المهمة؟
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={() => {
                  setBlocksModel(false);
                  setConfirmStageGateOpen(false);
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
              >
                تراجع
              </button>
              <button
                type="button"
                onClick={() => {
                  setBlocksModel(true);
                  if (!blockedStageCode) {
                    setBlockedStageCode('sewing');
                  }
                  setConfirmStageGateOpen(false);
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shadow-xs transition cursor-pointer"
              >
                نعم، متأكد — تفعيل إيقاف الموديل
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Dialog When Enabling requires_manager_approval */}
      {confirmApprovalOpen && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/65 dark:bg-black/80 backdrop-blur-xs flex items-center justify-center p-3"
          onClick={(e) => {
            e.stopPropagation();
            setConfirmApprovalOpen(false);
          }}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white dark:bg-[#1e1f20] border border-amber-300 dark:border-amber-700/80 rounded-2xl shadow-2xl p-5 space-y-4 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3]">
                  ⚠️ تأكيد تفعيل اشتراط الاعتماد اليدوي
                </h4>
                <p className="text-xs text-slate-600 dark:text-[#c4c7c5] mt-2 leading-relaxed">
                  عند تفعيل هذا الخيار، لن تُغلق المهمة تلقائياً بعد تنفيذ الموظف لها (وسيظل أي موديل موقوفاً على هذه المهمة معلّقاً) لحين دخولك شخصياً واعتماد التنفيذ يدوياً. هل أنت متأكد أن هذه المهمة تستدعي اشتراط اعتمادك اليدوي؟
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#3c4043]">
              <button
                type="button"
                onClick={() => {
                  setRequiresManagerApproval(false);
                  setConfirmApprovalOpen(false);
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
              >
                تراجع (إغلاق تلقائي فور التنفيذ)
              </button>
              <button
                type="button"
                onClick={() => {
                  setRequiresManagerApproval(true);
                  setConfirmApprovalOpen(false);
                }}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-xs transition cursor-pointer"
              >
                نعم، تفعيل اشتراط الاعتماد
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
