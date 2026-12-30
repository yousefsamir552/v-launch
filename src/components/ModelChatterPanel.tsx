import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquareText,
  Send,
  Image as ImageIcon,
  AtSign,
  X,
  RefreshCw,
  Clock,
  Activity,
  Maximize2,
  Loader2,
  User
} from 'lucide-react';
import { api } from '../api/client';
import { useApp } from '../context/AppContext';
import { ModelChatterItem, ModelChatterResponse } from '../types';
import { compressChatImage, resolveChatMediaUrl } from '../utils/chatMedia';
import { toLatinDigits } from '../utils/latinDigits';
import { UserAvatar } from './UserAvatar';

interface ModelChatterPanelProps {
  modelId: string;
  modelCode: string;
  compact?: boolean;
}

type ChatterFilter = 'all' | 'notes' | 'system';

export const ModelChatterPanel: React.FC<ModelChatterPanelProps> = ({
  modelId,
  modelCode,
  compact = false
}) => {
  const { users, addFlashMessage } = useApp();

  const [filter, setFilter] = useState<ChatterFilter>('all');
  const [data, setData] = useState<ModelChatterResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [body, setBody] = useState('');
  const [mentionedKeys, setMentionedKeys] = useState<string[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');

  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [stagedPreview, setStagedPreview] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [fullscreenImg, setFullscreenImg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const mentionableUsers = useMemo(
    () =>
      (users || []).filter(
        (u) =>
          u.is_active !== false &&
          !u.is_sudo &&
          String(u.username || '').toLowerCase() !== 'sudo'
      ),
    [users]
  );

  const filteredMentions = useMemo(() => {
    const q = mentionQuery.trim().toLowerCase();
    if (!q) return mentionableUsers.slice(0, 8);
    return mentionableUsers
      .filter(
        (u) =>
          (u.real_name || '').toLowerCase().includes(q) ||
          (u.username || '').toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [mentionableUsers, mentionQuery]);

  const loadChatter = useCallback(
    async (nextFilter: ChatterFilter = filter) => {
      if (!modelId) return;
      setLoading(true);
      setError(null);
      try {
        const res = await api.getModelChatter(modelId, nextFilter);
        setData(res);
      } catch (err: any) {
        setError(err?.message || 'تعذر تحميل ملاحظات وتايم لاين الموديل');
      } finally {
        setLoading(false);
      }
    },
    [modelId, filter]
  );

  useEffect(() => {
    void loadChatter(filter);
  }, [loadChatter, filter]);

  useEffect(() => {
    return () => {
      if (stagedPreview) URL.revokeObjectURL(stagedPreview);
    };
  }, [stagedPreview]);

  const handleBodyChange = (val: string) => {
    setBody(val);
    const match = val.match(/(?:^|\s)@([^\s@]{0,24})$/);
    if (match) {
      setMentionOpen(true);
      setMentionQuery(match[1] || '');
    } else {
      setMentionOpen(false);
      setMentionQuery('');
    }
  };

  const insertMention = (u: { id: string; real_name?: string; username: string }) => {
    const displayName = (u.real_name || u.username || '').trim();
    const token = `@${displayName} `;
    setBody((prev) => {
      if (/(?:^|\s)@([^\s@]{0,24})$/.test(prev)) {
        return prev.replace(/@([^\s@]{0,24})$/, token);
      }
      return prev ? `${prev.trimEnd()} ${token}` : token;
    });
    setMentionedKeys((prev) => (prev.includes(u.id) ? prev : [...prev, u.id]));
    setMentionOpen(false);
    setMentionQuery('');
    setTimeout(() => textareaRef.current?.focus(), 10);
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      addFlashMessage('يرجى اختيار ملف صورة صالح فقط', 'warning');
      return;
    }
    try {
      const compressed = await compressChatImage(file, 1280, 500 * 1024);
      if (stagedPreview) URL.revokeObjectURL(stagedPreview);
      setStagedFile(compressed);
      setStagedPreview(URL.createObjectURL(compressed));
    } catch {
      if (stagedPreview) URL.revokeObjectURL(stagedPreview);
      setStagedFile(file);
      setStagedPreview(URL.createObjectURL(file));
    }
  };

  const clearStagedFile = () => {
    if (stagedPreview) URL.revokeObjectURL(stagedPreview);
    setStagedFile(null);
    setStagedPreview('');
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = body.trim();
    if (!trimmed && !stagedFile) return;
    if (submitting) return;

    setSubmitting(true);
    try {
      let attachmentUrl = '';
      if (stagedFile) {
        const uploaded = await api.uploadImage(stagedFile, 'chatter');
        attachmentUrl = uploaded.url;
      }
      await api.postModelChatter(modelId, {
        body: trimmed,
        mentioned_user_keys: mentionedKeys,
        attachment_url: attachmentUrl
      });
      setBody('');
      setMentionedKeys([]);
      clearStagedFile();
      addFlashMessage(`تمت إضافة الملاحظة على الموديل ${toLatinDigits(modelCode)}`, 'success');
      await loadChatter(filter);
    } catch (err: any) {
      addFlashMessage(err?.message || 'تعذر حفظ الملاحظة', 'danger');
    } finally {
      setSubmitting(false);
    }
  };

  const renderHighlightedBody = (text: string) => {
    const normalized = toLatinDigits(text);
    const parts = normalized.split(/(@[\u0600-\u06FF\w.-]+)/g);
    return parts.map((part, idx) =>
      part.startsWith('@') ? (
        <span
          key={idx}
          className="inline-block px-1.5 py-0.2 rounded-md bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 font-black"
        >
          {part}
        </span>
      ) : (
        <React.Fragment key={idx}>{part}</React.Fragment>
      )
    );
  };

  const items: ModelChatterItem[] = data?.items || [];

  return (
    <div
      className={`bg-white dark:bg-[#1e1f20] rounded-2xl border border-slate-200 dark:border-[#3c4043] shadow-sm overflow-hidden ${
        compact ? 'p-4' : 'p-5 sm:p-6'
      } space-y-4`}
      dir="rtl"
    >
      {/* Header & Filter Pills */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <MessageSquareText className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-[#e3e3e3] flex items-center gap-2">
              <span>ملاحظات وتايم لاين الموديل (Chatter)</span>
              <span className="text-[11px] font-mono font-black px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3]">
                {toLatinDigits(modelCode)}
              </span>
            </h3>
            <p className="text-[11px] text-slate-600 dark:text-[#9aa0a6]">
              خط زمني موحّد يجمع حركات المراحل التلقائية وملاحظات الفريق والصور
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              { key: 'all', label: 'الكل', count: data?.total_count ?? 0 },
              { key: 'notes', label: 'الملاحظات فقط', count: data?.notes_count ?? 0 },
              { key: 'system', label: 'أحداث النظام فقط', count: data?.system_count ?? 0 }
            ] as Array<{ key: ChatterFilter; label: string; count: number }>
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              className={`px-3 py-1.5 rounded-xl text-[11px] font-black transition cursor-pointer flex items-center gap-1.5 ${
                filter === tab.key
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
              }`}
            >
              <span>{tab.label}</span>
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] tabular-nums ${
                  filter === tab.key
                    ? 'bg-white/20 text-white'
                    : 'bg-white dark:bg-[#1e1f20] text-slate-700 dark:text-[#e3e3e3]'
                }`}
              >
                {toLatinDigits(String(tab.count))}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => void loadChatter(filter)}
            title="تحديث"
            className="p-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-700 dark:text-[#e3e3e3] transition cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Quick Composer */}
      <form
        onSubmit={handleSubmit}
        className="relative rounded-2xl border border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c] p-3 space-y-2.5 focus-within:border-indigo-400 dark:focus-within:border-indigo-500 focus-within:bg-white dark:focus-within:bg-[#1e1f20] transition"
      >
        <textarea
          ref={textareaRef}
          rows={compact ? 2 : 3}
          value={body}
          onChange={(e) => handleBodyChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            }
          }}
          placeholder="اكتب ملاحظة سريعة للفريق على هذا الموديل... استخدم @ للإشارة إلى زميل"
          className="w-full bg-transparent text-xs font-semibold text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] focus:outline-none resize-none"
        />

        {/* Mention Dropdown */}
        {mentionOpen && filteredMentions.length > 0 && (
          <div className="rounded-2xl border border-indigo-200 dark:border-indigo-800/60 bg-white dark:bg-[#1e1f20] shadow-lg p-1.5 max-h-44 overflow-y-auto space-y-0.5">
            <div className="px-2.5 py-1 text-[10px] font-black text-indigo-600 dark:text-indigo-400">
              اختر مستخدماً للإشارة (@منشن):
            </div>
            {filteredMentions.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => insertMention(u)}
                className="w-full text-right px-2.5 py-1.5 rounded-xl hover:bg-indigo-50 dark:hover:bg-indigo-950/50 text-xs font-bold text-slate-800 dark:text-[#e3e3e3] flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <UserAvatar
                    src={u.avatar}
                    name={u.real_name}
                    username={u.username}
                    sizeClass="w-5 h-5 text-[10px]"
                    fallbackClassName="bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-black"
                  />
                  <span className="truncate">{u.real_name || u.username}</span>
                </span>
                <span className="text-[10px] text-slate-400 dark:text-[#9aa0a6] font-mono shrink-0">
                  @{u.username}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Staged Attachment Preview */}
        {stagedPreview && (
          <div className="relative inline-flex items-center gap-2 p-1.5 rounded-xl bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043]">
            <img
              src={stagedPreview}
              alt="معاينة المرفق"
              className="w-14 h-14 rounded-lg object-cover"
            />
            <div className="text-[11px] font-bold text-slate-600 dark:text-[#c4c7c5] max-w-[160px] truncate">
              {stagedFile?.name || 'صورة مرفقة'}
            </div>
            <button
              type="button"
              onClick={clearStagedFile}
              className="p-1 rounded-full bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 text-rose-600 dark:text-rose-400 hover:text-white transition cursor-pointer"
              title="إزالة الصورة"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200 dark:border-[#3c4043]">
          <div className="flex items-center gap-1.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFilePicked}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-[#323438] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] hover:text-indigo-700 dark:hover:text-indigo-300 transition cursor-pointer"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>إرفاق صورة</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMentionOpen((prev) => !prev);
                setMentionQuery('');
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-[#323438] border border-slate-200 dark:border-[#3c4043] text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3] hover:text-indigo-700 dark:hover:text-indigo-300 transition cursor-pointer"
            >
              <AtSign className="w-3.5 h-3.5" />
              <span>منشن</span>
            </button>
          </div>

          <button
            type="submit"
            disabled={submitting || (!body.trim() && !stagedFile)}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black shadow-sm transition disabled:opacity-50 cursor-pointer"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>{submitting ? 'جارٍ الإرسال...' : 'إضافة ملاحظة'}</span>
          </button>
        </div>
      </form>

      {/* Error */}
      {error && (
        <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-xs font-bold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Unified Chronological Feed */}
      <div className={`space-y-2.5 ${compact ? 'max-h-[380px]' : 'max-h-[520px]'} overflow-y-auto pe-1`}>
        {loading && items.length === 0 ? (
          <div className="py-8 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
            جارٍ تحميل الخط الزمني والملاحظات...
          </div>
        ) : items.length === 0 ? (
          <div className="py-8 text-center text-xs font-bold text-slate-400 dark:text-[#9aa0a6]">
            لا توجد سجلات أو ملاحظات في هذا الفلتر بعد.
          </div>
        ) : (
          items.map((item) => {
            const isNote = item.entry_type === 'note';
            const imgUrl = item.attachment_url ? resolveChatMediaUrl(item.attachment_url) : '';
            return (
              <div
                key={item.id}
                className={`rounded-2xl p-3.5 border transition ${
                  isNote
                    ? 'bg-indigo-50/50 dark:bg-indigo-950/30 border-indigo-200/80 dark:border-indigo-800/60'
                    : 'bg-slate-50 dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
                }`}
              >
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 ${
                        isNote
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-200 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
                      }`}
                    >
                      {isNote ? <User className="w-3.5 h-3.5" /> : <Activity className="w-3.5 h-3.5" />}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-black text-slate-900 dark:text-[#e3e3e3]">
                          {item.author_name || 'النظام'}
                        </span>
                        <span
                          className={`text-[10px] font-black px-2 py-0.5 rounded-full ${
                            isNote
                              ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300'
                              : 'bg-slate-200/80 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
                          }`}
                        >
                          {isNote ? 'ملاحظة فريق' : item.stage || 'حدث نظام'}
                        </span>
                      </div>
                      {!isNote && item.title && (
                        <div className="text-[11px] font-bold text-slate-700 dark:text-[#c4c7c5] mt-0.5">
                          {toLatinDigits(item.title)}
                        </div>
                      )}
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-400 dark:text-[#9aa0a6] tabular-nums shrink-0">
                    <Clock className="w-3 h-3" />
                    {toLatinDigits(item.timestamp_str || '')}
                  </span>
                </div>

                {item.body && (
                  <p className="mt-2 text-xs font-semibold text-slate-800 dark:text-[#e3e3e3] leading-relaxed whitespace-pre-wrap break-words">
                    {renderHighlightedBody(item.body)}
                  </p>
                )}

                {imgUrl && (
                  <div className="mt-2.5">
                    <button
                      type="button"
                      onClick={() => setFullscreenImg(imgUrl)}
                      className="relative group inline-block rounded-xl overflow-hidden border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] cursor-pointer"
                    >
                      <img
                        src={imgUrl}
                        alt="مرفق الملاحظة"
                        className="max-h-48 w-auto object-contain"
                      />
                      <span className="absolute top-1.5 end-1.5 p-1.5 rounded-full bg-slate-900/65 text-white opacity-0 group-hover:opacity-100 transition">
                        <Maximize2 className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Fullscreen Image Lightbox */}
      {fullscreenImg && (
        <div
          className="fixed inset-0 z-[120] bg-slate-950/90 flex items-center justify-center p-4"
          onClick={() => setFullscreenImg(null)}
        >
          <button
            type="button"
            onClick={() => setFullscreenImg(null)}
            className="absolute top-4 end-4 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white transition cursor-pointer"
            title="إغلاق"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={fullscreenImg}
            alt="عرض الصورة بملء الشاشة"
            className="max-w-[95vw] max-h-[90vh] object-contain rounded-2xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
