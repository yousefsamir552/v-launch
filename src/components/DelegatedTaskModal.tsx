import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Image as ImageIcon,
  Loader2,
  Mic,
  Search,
  ShieldAlert,
  Square,
  Upload,
  X
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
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
  const { models, addFlashMessage } = useApp();
  useModalBackHandler(isOpen, onClose);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [urgencyMode, setUrgencyMode] = useState<TaskUrgencyMode>('urgent');
  const [dueDate, setDueDate] = useState('');
  const [requiresAck, setRequiresAck] = useState(true);
  const [requiresManagerApproval, setRequiresManagerApproval] = useState(false);

  // Linked model & Stage Gate
  const [modelSearch, setModelSearch] = useState('');
  const [linkedModelId, setLinkedModelId] = useState<string>('');
  const [blocksModel, setBlocksModel] = useState(false);
  const [blockedStageCode, setBlockedStageCode] = useState('sewing');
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

  const activeModels = useMemo(() => models.filter((m) => !m.is_deleted), [models]);

  const filteredModels = useMemo(() => {
    const q = toLatinDigits(modelSearch).trim().toLowerCase();
    if (!q) return activeModels.slice(0, 40);
    return activeModels
      .filter(
        (m) =>
          (m.model_code || '').toLowerCase().includes(q) ||
          (m.model_type || '').toLowerCase().includes(q) ||
          (m.factory_name || '').toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [activeModels, modelSearch]);

  const selectedModel = useMemo(
    () => activeModels.find((m) => m.id === linkedModelId) || null,
    [activeModels, linkedModelId]
  );

  const isCustomRoutingModel = selectedModel?.routing_mode === 'custom';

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
      return;
    }
    if (editingTask) {
      setTitle(editingTask.title || '');
      setDescription(editingTask.description || '');
      setAssigneeId(editingTask.assignee_id || editingTask.assignee_key || '');
      setUrgencyMode(editingTask.urgency_mode || 'not_urgent');
      setDueDate(editingTask.due_date || '');
      setRequiresAck(Boolean(editingTask.requires_ack));
      setRequiresManagerApproval(Boolean(editingTask.requires_manager_approval));
      setLinkedModelId(editingTask.linked_model_id || '');
      setBlocksModel(Boolean(editingTask.blocks_model_progression));
      setBlockedStageCode(editingTask.blocked_stage_code || 'sewing');
      setBlockedRoutingStepId(editingTask.blocked_routing_step_id ?? null);
      setImageUrl(editingTask.image_url || '');
      setImageKey(editingTask.image_key || '');
      setAudioUrl(editingTask.audio_url || '');
      setAudioKey(editingTask.audio_key || '');
      setAudioDurationSec(editingTask.audio_duration_sec ?? null);
      setModelSearch('');
    } else {
      setTitle('');
      setDescription('');
      setAssigneeId(assignees[0]?.id || assignees[0]?.user_key || '');
      setUrgencyMode('urgent');
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      setDueDate(tomorrow.toISOString().slice(0, 10));
      setRequiresAck(true);
      setRequiresManagerApproval(false);
      setLinkedModelId('');
      setBlocksModel(false);
      setBlockedStageCode('sewing');
      setBlockedRoutingStepId(null);
      setImageUrl('');
      setImageKey('');
      setAudioUrl('');
      setAudioKey('');
      setAudioDurationSec(null);
      setModelSearch('');
    }
  }, [isOpen, editingTask, assignees]);

  // Fetch Dynamic Routing steps when a custom-routing model is selected
  useEffect(() => {
    if (!isOpen || !selectedModel || selectedModel.routing_mode !== 'custom') {
      setRoutingData(null);
      return;
    }
    let cancelled = false;
    setLoadingRouting(true);
    api
      .getModelRouting(selectedModel.id)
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
  }, [isOpen, selectedModel]);

  // Flatten all routing steps for accessible dropdown fallback
  const flatRoutingSteps = useMemo(() => {
    if (!routingData?.pieces?.length) return [];
    const out: Array<{
      id: number;
      pieceName: string;
      stageKey: string;
      label: string;
      stepIndex: number;
      cycleNumber: number;
    }> = [];
    routingData.pieces.forEach((piece) => {
      (piece.steps || []).forEach((st) => {
        if (typeof st.id !== 'number') return;
        const baseLabel = st.label || ROUTING_STAGE_LABELS[st.stage_key] || st.stage_key;
        const cycleSuffix = (st.cycle_number || 1) > 1 ? ` (دورة ${toLatinDigits(st.cycle_number)})` : '';
        out.push({
          id: st.id,
          pieceName: piece.name,
          stageKey: st.stage_key,
          label: `${piece.name} — #${toLatinDigits(st.step_index)} ${baseLabel}${cycleSuffix}`,
          stepIndex: st.step_index,
          cycleNumber: st.cycle_number || 1
        });
      });
    });
    return out;
  }, [routingData]);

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
    if (!assigneeId) {
      addFlashMessage('يرجى اختيار الموظف الموكل إليه.', 'warning');
      return;
    }
    if (urgencyMode === 'deadline' && !dueDate) {
      addFlashMessage('يرجى تحديد تاريخ الاستحقاق.', 'warning');
      return;
    }
    if (blocksModel && !linkedModelId) {
      addFlashMessage('يرجى اختيار الموديل لتفعيل إيقاف المرحلة.', 'warning');
      return;
    }
    if (blocksModel && isCustomRoutingModel && !blockedRoutingStepId && !blockedStageCode) {
      addFlashMessage('يرجى اختيار خطوة أو مرحلة لإيقاف الموديل عندها.', 'warning');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        title: cleanTitle,
        description: description.trim(),
        assignee_id: assigneeId,
        urgency_mode: urgencyMode,
        due_date: urgencyMode === 'deadline' ? dueDate : null,
        requires_ack: requiresAck,
        requires_manager_approval: requiresManagerApproval,
        linked_model_id: linkedModelId || null,
        blocks_model_progression: Boolean(linkedModelId && blocksModel),
        blocked_stage_code: linkedModelId && blocksModel ? blockedStageCode : '',
        blocked_routing_step_id:
          linkedModelId && blocksModel && isCustomRoutingModel ? blockedRoutingStepId : null,
        image_url: imageUrl,
        image_key: imageKey,
        audio_url: audioUrl,
        audio_key: audioKey,
        audio_duration_sec: audioUrl ? audioDurationSec : null
      };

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
            <p className="text-xs text-slate-500 dark:text-[#8e918f] mt-0.5">
              حدد الموظف والأولوية والمرفقات أو اربطها بإيقاف مرحلة لموديل معين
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
                onChange={(e) => setTitle(e.target.value)}
                placeholder="مثال: مراجعة مقاسات عينة الموديل قبل دخول المكن"
                required
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-sm font-bold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-[#c4c7c5] mb-1.5">
                التفاصيل والتعليمات (اختياري)
              </label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="اكتب أي تفاصيل إضافية أو تعليمات تنفيذ..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
              />
            </div>
          </div>

          {/* Assignee */}
          <div>
            <label className="block text-xs font-black text-slate-700 dark:text-[#e3e3e3] mb-1.5">
              توكيل إلى (الموظف المستهدف) *
            </label>
            <select
              value={assigneeId}
              onChange={(e) => setAssigneeId(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3] focus:outline-none focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8]"
            >
              <option value="">— اختر الموظف —</option>
              {assignees.map((u) => (
                <option key={u.user_key} value={u.id}>
                  {u.real_name} {u.role_title ? `(${u.role_title})` : `(@${u.username})`}
                </option>
              ))}
            </select>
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
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-black text-rose-700 dark:text-rose-300">
                  <AlertOctagon className="w-3.5 h-3.5 shrink-0" />
                  <span>عاجل — نفس اليوم</span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#8e918f] mt-1">
                  تصعيد تلقائي غداً إذا لم تُنفَّذ اليوم
                </p>
              </button>

              <button
                type="button"
                onClick={() => setUrgencyMode('deadline')}
                className={`p-3 rounded-xl border text-start transition cursor-pointer ${
                  urgencyMode === 'deadline'
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-400 dark:border-amber-700 ring-1 ring-amber-400/50'
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-black text-amber-700 dark:text-amber-300">
                  <Calendar className="w-3.5 h-3.5 shrink-0" />
                  <span>بتاريخ محدد</span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#8e918f] mt-1">
                  تصعيد تلقائي بعد تجاوز الموعد
                </p>
              </button>

              <button
                type="button"
                onClick={() => setUrgencyMode('not_urgent')}
                className={`p-3 rounded-xl border text-start transition cursor-pointer ${
                  urgencyMode === 'not_urgent'
                    ? 'bg-indigo-50 dark:bg-[#8ab4f8]/15 border-indigo-400 dark:border-[#8ab4f8]/40 ring-1 ring-indigo-400/40'
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] hover:border-slate-300'
                }`}
              >
                <div className="flex items-center gap-1.5 text-xs font-black text-indigo-700 dark:text-[#8ab4f8]">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>غير عاجل — بدون موعد</span>
                </div>
                <p className="text-[10px] text-slate-500 dark:text-[#8e918f] mt-1">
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
              <span className="block text-[10px] text-slate-500 dark:text-[#8e918f]">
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
              <span className="text-[10px] text-slate-500 dark:text-[#8e918f]">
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
                        <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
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

          {/* Linked Model Picker */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                ربط بموديل (اختياري)
              </label>
              {linkedModelId && (
                <button
                  type="button"
                  onClick={() => {
                    setLinkedModelId('');
                    setBlocksModel(false);
                    setBlockedRoutingStepId(null);
                  }}
                  className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                >
                  إلغاء الربط
                </button>
              )}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
                placeholder="ابحث بكود الموديل أو النوع أو البراند..."
                className="w-full pr-9 pl-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3]"
              />
            </div>

            <select
              value={linkedModelId}
              onChange={(e) => {
                const val = e.target.value;
                setLinkedModelId(val);
                setBlockedRoutingStepId(null);
                if (!val) setBlocksModel(false);
              }}
              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3]"
            >
              <option value="">— بدون ربط بموديل —</option>
              {filteredModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {toLatinDigits(m.model_code)} — {m.model_type || 'موديل'} ({m.status})
                  {m.routing_mode === 'custom' ? ' [خط سير ديناميكي]' : ''}
                </option>
              ))}
            </select>

            {/* Model Stage Gate Blocker (appears when linked_model is selected) */}
            {selectedModel && (
              <div className="pt-2 border-t border-slate-200 dark:border-[#3c4043] space-y-3">
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 cursor-pointer">
                  <div className="flex items-center gap-2.5">
                    <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
                    <div>
                      <span className="block text-xs font-black text-rose-900 dark:text-rose-200">
                        إيقاف الموديل لحين التنفيذ (Model Stage Gate)
                      </span>
                      <span className="block text-[10px] text-rose-700/80 dark:text-rose-300/80">
                        يمنع بدء أو تحويل الموديل عند المرحلة المحددة حتى تُنفَّذ المهمة
                      </span>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={blocksModel}
                    onChange={(e) => setBlocksModel(e.target.checked)}
                    className="w-4 h-4 accent-rose-600 cursor-pointer shrink-0"
                  />
                </label>

                {blocksModel && (
                  <div className="p-3.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-rose-200/80 dark:border-rose-900/60 space-y-3">
                    {isCustomRoutingModel ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                            اختر خطوة الإيقاف من خط السير الديناميكي:
                          </span>
                          <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400">
                            اضغط على الخطوة لوضع بوابة «إيقاف هنا»
                          </span>
                        </div>

                        {loadingRouting ? (
                          <div className="py-4 flex items-center justify-center gap-2 text-xs text-slate-500">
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
                                    <span className="text-[10px] font-bold text-slate-500 dark:text-[#8e918f] mr-1.5">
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
                                          <ArrowLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setBlockedRoutingStepId(typeof step.id === 'number' ? step.id : null);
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

                            {/* Accessible Dropdown Fallback */}
                            <div>
                              <label className="block text-[10px] font-bold text-slate-500 dark:text-[#8e918f] mb-1">
                                أو اختر الخطوة من القائمة المنسدلة:
                              </label>
                              <select
                                value={blockedRoutingStepId ?? ''}
                                onChange={(e) => {
                                  const raw = e.target.value;
                                  if (!raw) {
                                    setBlockedRoutingStepId(null);
                                    return;
                                  }
                                  const stepId = Number(raw);
                                  setBlockedRoutingStepId(stepId);
                                  const matched = flatRoutingSteps.find((s) => s.id === stepId);
                                  if (matched) setBlockedStageCode(matched.stageKey);
                                }}
                                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#28292c] border border-slate-300 dark:border-[#3c4043] text-xs font-bold text-slate-900 dark:text-[#e3e3e3]"
                              >
                                <option value="">— اختر خطوة خط السير —</option>
                                {flatRoutingSteps.map((st) => (
                                  <option key={st.id} value={st.id}>
                                    {st.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        ) : (
                          <div className="text-xs text-slate-500">
                            لا توجد خطوات مترجمة — اختر المرحلة العامة أدناه:
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <label className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                          المرحلة التي يتوقف عندها الموديل:
                        </label>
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

                    {/* Manager Approval Checkbox */}
                    <label className="flex items-start gap-2.5 pt-2 border-t border-slate-100 dark:border-[#3c4043] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requiresManagerApproval}
                        onChange={(e) => setRequiresManagerApproval(e.target.checked)}
                        className="w-4 h-4 mt-0.5 accent-indigo-600 cursor-pointer shrink-0"
                      />
                      <div>
                        <span className="block text-xs font-black text-slate-800 dark:text-[#e3e3e3]">
                          يتطلب موافقتي لفك الإيقاف حتى بعد إتمام الموظف للمهمة
                        </span>
                        <span className="block text-[10px] text-slate-500 dark:text-[#8e918f]">
                          يبقى الموديل متوقفاً في حالة «بانتظار موافقة المدير» حتى تضغط اعتماد وإغلاق
                        </span>
                      </div>
                    </label>
                  </div>
                )}
              </div>
            )}

            {/* Standalone Manager Approval option when not blocking a model */}
            {(!selectedModel || !blocksModel) && (
              <label className="flex items-center justify-between gap-3 pt-2 border-t border-slate-200 dark:border-[#3c4043] cursor-pointer">
                <div>
                  <span className="block text-xs font-bold text-slate-700 dark:text-[#e3e3e3]">
                    تتطلب موافقة المدير قبل الإغلاق النهائي
                  </span>
                  <span className="block text-[10px] text-slate-500 dark:text-[#8e918f]">
                    عند إتمام الموظف للمهمة تنتقل إلى «بانتظار موافقتي» لمراجعتها واعتمادها
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={requiresManagerApproval}
                  onChange={(e) => setRequiresManagerApproval(e.target.checked)}
                  className="w-4 h-4 accent-indigo-600 cursor-pointer shrink-0"
                />
              </label>
            )}
          </div>

          {/* Footer Buttons */}
          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold transition cursor-pointer"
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
    </div>
  );
};
