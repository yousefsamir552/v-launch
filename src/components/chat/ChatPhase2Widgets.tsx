import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Factory,
  Forward,
  Image as ImageIcon,
  Layers,
  Mic,
  Search,
  Send,
  Tag,
  Users,
  X
} from 'lucide-react';
import type {
  ChatConversation,
  ChatConversationMediaResponse,
  ChatMessage,
  ChatModelCardSnapshot,
  DesignModel
} from '../../types';
import { VoiceMessagePlayer } from '../VoiceMessagePlayer';
import { resolveChatMediaUrl } from '../../utils/chatMedia';
import { ChatAuthImage } from './ChatAuthImage';
import { formatLatinDateTime, formatLatinTime, toLatinDigits } from '../../utils/latinDigits';

// ---------------------------------------------------------------------------
// Highlight @mentions (@الكل / @username / @name) inside message text
// ---------------------------------------------------------------------------
export function renderTextWithMentions(
  content: string,
  isMine: boolean,
  memberNames: string[] = []
): React.ReactNode {
  if (!content) return null;
  const escapedNames = memberNames
    .filter((n) => n && n.trim().length > 0)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  const patternParts = ['@الكل', '@all'];
  for (const nm of escapedNames) {
    patternParts.push(`@${nm}`);
  }
  patternParts.push('@[\\p{L}\\p{N}_.-]+');

  const regex = new RegExp(`(${patternParts.join('|')})`, 'giu');
  const parts = content.split(regex);

  return parts.map((part, idx) => {
    if (part.startsWith('@') && part.length > 1) {
      const isAll = part === '@الكل' || part.toLowerCase() === '@all';
      return (
        <span
          key={idx}
          className={`inline-block px-1.5 py-0.2 rounded-md font-black mx-0.5 ${
            isMine
              ? isAll
                ? 'bg-amber-300 text-slate-950'
                : 'bg-white/25 text-white'
              : isAll
                ? 'bg-amber-100 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800/60'
                : 'bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60'
          }`}
        >
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

// ---------------------------------------------------------------------------
// Model Card Bubble inside Chat
// ---------------------------------------------------------------------------
interface ChatModelCardBubbleProps {
  snapshot: ChatModelCardSnapshot;
  isMine: boolean;
  onOpenModel: (snapshot: ChatModelCardSnapshot) => void;
}

export const ChatModelCardBubble: React.FC<ChatModelCardBubbleProps> = ({
  snapshot,
  isMine,
  onOpenModel
}) => {
  const imgUrl = snapshot.image ? resolveChatMediaUrl(snapshot.image) : '';

  return (
    <button
      type="button"
      onClick={() => onOpenModel(snapshot)}
      className={`w-full min-w-[230px] max-w-[300px] text-start rounded-2xl overflow-hidden border transition shadow-2xs cursor-pointer group ${
        isMine
          ? 'bg-white/15 hover:bg-white/25 border-white/25 text-white'
          : 'bg-slate-50 dark:bg-[#1e1f20]/80 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/50 border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-600 text-slate-900 dark:text-[#e3e3e3]'
      }`}
    >
      <div className="flex items-stretch gap-2.5 p-2.5">
        <div
          className={`w-16 h-16 rounded-xl overflow-hidden shrink-0 flex items-center justify-center border ${
            isMine ? 'bg-white/15 border-white/25' : 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043]'
          }`}
        >
          {imgUrl ? (
            <img
              src={imgUrl}
              alt={snapshot.model_code}
              className="w-full h-full object-cover group-hover:scale-105 transition"
            />
          ) : (
            <Tag className={`w-6 h-6 ${isMine ? 'text-indigo-200' : 'text-indigo-500'}`} />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center justify-between gap-1">
            <span
              className={`text-xs font-black truncate tabular-nums ${
                isMine ? 'text-white' : 'text-indigo-900 dark:text-indigo-200'
              }`}
            >
              🏷️ {toLatinDigits(snapshot.model_code || 'موديل')}
            </span>
            <ExternalLink
              className={`w-3.5 h-3.5 shrink-0 opacity-75 group-hover:opacity-100 ${
                isMine ? 'text-indigo-100' : 'text-indigo-600 dark:text-indigo-400'
              }`}
            />
          </div>

          {snapshot.factory_name && (
            <p
              className={`text-[10px] font-bold truncate flex items-center gap-1 ${
                isMine ? 'text-indigo-100' : 'text-slate-600 dark:text-[#c4c7c5]'
              }`}
            >
              <Factory className="w-3 h-3 shrink-0" />
              <span className="truncate">{snapshot.factory_name}</span>
            </p>
          )}

          {snapshot.status && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black ${
                isMine
                  ? 'bg-white/20 text-white'
                  : 'bg-indigo-100 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60'
              }`}
            >
              <Layers className="w-2.5 h-2.5" />
              <span>{snapshot.status}</span>
            </span>
          )}
        </div>
      </div>

      {snapshot.description && (
        <div
          className={`px-2.5 pb-2 text-[10px] font-medium line-clamp-2 ${
            isMine ? 'text-indigo-100/90' : 'text-slate-500 dark:text-[#9aa0a6]'
          }`}
        >
          {snapshot.description}
        </div>
      )}

      <div
        className={`px-2.5 py-1.5 text-[10px] font-black flex items-center justify-between border-t ${
          isMine
            ? 'border-white/20 bg-black/15 text-indigo-100'
            : 'border-slate-200/80 dark:border-[#3c4043] bg-white/80 dark:bg-[#1e1f20]/90 text-indigo-700 dark:text-indigo-300'
        }`}
      >
        <span>اضغط لفتح بطاقة الموديل</span>
        <span>↗</span>
      </div>
    </button>
  );
};

// ---------------------------------------------------------------------------
// Quick Searchable Model Picker Modal
// ---------------------------------------------------------------------------
interface ChatModelPickerModalProps {
  models: DesignModel[];
  onSelect: (model: DesignModel) => void;
  onClose: () => void;
}

export const ChatModelPickerModal: React.FC<ChatModelPickerModalProps> = ({
  models,
  onSelect,
  onClose
}) => {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = models || [];
    if (!q) return list.slice(0, 40);
    return list
      .filter((m) => {
        const code = (m.model_code || '').toLowerCase();
        const type = (m.model_type || '').toLowerCase();
        const fac = (m.factory_name || '').toLowerCase();
        const st = (m.status || '').toLowerCase();
        return code.includes(q) || type.includes(q) || fac.includes(q) || st.includes(q);
      })
      .slice(0, 40);
  }, [models, query]);

  return (
    <div
      className="fixed inset-0 z-[150] bg-slate-950/60 dark:bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-lg shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/80 flex items-center justify-between">
          <h4 className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm flex items-center gap-2">
            <Tag className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>إرفاق كارت موديل في المحادثة</span>
          </h4>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-500 dark:text-[#9aa0a6] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3.5 border-b border-slate-100 dark:border-[#3c4043]">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ابحث بكود الموديل، المصنع، النوع، أو المرحلة..."
              className="w-full ps-9 pe-3 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-bold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 focus:bg-white dark:focus:bg-[#28292c] text-slate-900 dark:text-[#e3e3e3]"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0">
          {filtered.length === 0 ? (
            <p className="text-center text-xs text-slate-400 py-8">
              لا توجد موديلات مطابقة للبحث.
            </p>
          ) : (
            filtered.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onSelect(m)}
                className="w-full text-start p-2.5 rounded-2xl bg-slate-50/80 dark:bg-[#28292c] hover:bg-indigo-50 dark:hover:bg-indigo-950/50 border border-slate-200 dark:border-[#3c4043] hover:border-indigo-300 dark:hover:border-indigo-700 transition flex items-center gap-3 cursor-pointer"
              >
                <div className="w-12 h-12 rounded-xl overflow-hidden bg-white dark:bg-[#1e1f20] border border-slate-200 dark:border-[#3c4043] shrink-0 flex items-center justify-center">
                  {m.image ? (
                    <img
                      src={resolveChatMediaUrl(m.image)}
                      alt={m.model_code}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Tag className="w-5 h-5 text-indigo-400" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-black text-xs text-slate-900 dark:text-[#e3e3e3] tabular-nums truncate">
                      {toLatinDigits(m.model_code)}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-[10px] font-black shrink-0">
                      {m.status}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-[#9aa0a6] font-semibold truncate mt-0.5">
                    {m.factory_name ? `🏭 ${m.factory_name}` : 'بدون مصنع محدد'}
                    {m.model_type ? ` • ${m.model_type}` : ''}
                  </p>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Forward Message Modal (multi-select conversations)
// ---------------------------------------------------------------------------
interface ChatForwardModalProps {
  message: ChatMessage;
  conversations: ChatConversation[];
  submitting: boolean;
  onConfirm: (targetIds: number[]) => void;
  onClose: () => void;
}

export const ChatForwardModal: React.FC<ChatForwardModalProps> = ({
  message,
  conversations,
  submitting,
  onConfirm,
  onClose
}) => {
  const [query, setQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        (c.display_name || '').toLowerCase().includes(q) ||
        (c.title || '').toLowerCase().includes(q)
    );
  }, [conversations, query]);

  const toggleId = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div
      className="fixed inset-0 z-[150] bg-slate-950/60 dark:bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-md shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/80 flex items-center justify-between">
          <h4 className="font-black text-slate-900 dark:text-[#e3e3e3] text-sm flex items-center gap-2">
            <Forward className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>تحويل الرسالة إلى...</span>
          </h4>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full hover:bg-slate-200 dark:hover:bg-[#323438] text-slate-500 dark:text-[#9aa0a6] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-2.5 bg-indigo-50/70 dark:bg-indigo-950/40 border-b border-indigo-100 dark:border-indigo-800/60 text-[11px] text-indigo-900 dark:text-indigo-200 font-bold truncate">
          {message.message_type === 'model_card'
            ? `🏷️ كارت موديل: ${toLatinDigits(message.attached_model_snapshot?.model_code || '')}`
            : message.message_type === 'image'
              ? `🖼️ صورة${message.content ? ` — ${message.content}` : ''}`
              : message.message_type === 'voice'
                ? '🎤 رسالة صوتية'
                : message.content}
        </div>

        <div className="p-3 border-b border-slate-100 dark:border-[#3c4043]">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ابحث عن محادثة أو جروب..."
            className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#28292c] border border-slate-200 dark:border-[#3c4043] text-xs font-semibold focus:outline-hidden focus:ring-2 focus:ring-indigo-500/20 text-slate-900 dark:text-[#e3e3e3]"
          />
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-1.5 min-h-0">
          {filtered.map((conv) => {
            const checked = selectedIds.includes(conv.id);
            return (
              <button
                key={conv.id}
                type="button"
                onClick={() => toggleId(conv.id)}
                className={`w-full flex items-center justify-between p-2.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  checked
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-50 dark:bg-[#28292c]/80 hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-800 dark:text-[#e3e3e3]'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {conv.conversation_type === 'group' ? (
                    <Users className="w-4 h-4 shrink-0" />
                  ) : (
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black shrink-0 ${
                        checked ? 'bg-white/20 text-white' : 'bg-slate-200/80 dark:bg-[#323438] text-slate-700 dark:text-[#e3e3e3]'
                      }`}
                    >
                      {conv.display_name.charAt(0)}
                    </span>
                  )}
                  <span className="truncate">{conv.display_name}</span>
                </div>
                {checked && <Check className="w-4 h-4 shrink-0" />}
              </button>
            );
          })}
        </div>

        <div className="px-4 py-3 border-t border-slate-200 dark:border-[#3c4043] bg-slate-50 dark:bg-[#28292c]/80 flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#9aa0a6] tabular-nums">
            محدد: {toLatinDigits(selectedIds.length)}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#323438] border border-slate-200 dark:border-[#3c4043] text-slate-700 dark:text-[#e3e3e3] text-xs font-bold cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="button"
              disabled={submitting || selectedIds.length === 0}
              onClick={() => onConfirm(selectedIds)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-black cursor-pointer"
            >
              <Send className="w-3.5 h-3.5 rtl:-scale-x-100" />
              <span>{submitting ? 'جاري التحويل...' : 'تحويل'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Acknowledge Details Modal (who confirmed vs who is pending)
// ---------------------------------------------------------------------------
interface ChatAckDetailsModalProps {
  message: ChatMessage;
  onClose: () => void;
}

export const ChatAckDetailsModal: React.FC<ChatAckDetailsModalProps> = ({ message, onClose }) => {
  const acked = message.acked_by || [];
  const pending = message.pending_by || [];

  return (
    <div
      className="fixed inset-0 z-[150] bg-slate-950/60 dark:bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-md shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden flex flex-col max-h-[80vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#3c4043] bg-emerald-50/70 dark:bg-emerald-950/40 flex items-center justify-between">
          <div>
            <h4 className="font-black text-emerald-950 dark:text-emerald-200 text-sm flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>تفاصيل تأكيد العلم والتنفيذ</span>
            </h4>
            <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 tabular-nums mt-0.5">
              أكّده: {toLatinDigits(message.ack_count || 0)} / {toLatinDigits(message.total_recipients || 0)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full hover:bg-emerald-100 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4 min-h-0">
          <div className="space-y-1.5">
            <h5 className="text-xs font-black text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>أكّدوا العلم والتنفيذ ({toLatinDigits(acked.length)})</span>
            </h5>
            {acked.length === 0 ? (
              <p className="text-[11px] text-slate-400 bg-slate-50 dark:bg-[#28292c]/80 rounded-xl p-2.5">
                لم يؤكد أي عضو بعد.
              </p>
            ) : (
              <div className="space-y-1">
                {acked.map((item) => (
                  <div
                    key={item.user_key}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/60 text-xs"
                  >
                    <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">{item.user_name}</span>
                    <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
                      {item.acknowledged_at ? formatLatinDateTime(item.acknowledged_at) : '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <h5 className="text-xs font-black text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" />
              <span>لم يؤكدوا بعد ({toLatinDigits(pending.length)})</span>
            </h5>
            {pending.length === 0 ? (
              <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 rounded-xl p-2.5">
                🎉 جميع أعضاء المحادثة أكّدوا العلم والتنفيذ!
              </p>
            ) : (
              <div className="space-y-1">
                {pending.map((item) => (
                  <div
                    key={item.user_key}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-50/70 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 text-xs"
                  >
                    <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">{item.user_name}</span>
                    <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300">بانتظار التأكيد</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Media & Models Drawer (Images | Voices | Model Cards)
// ---------------------------------------------------------------------------
interface ChatMediaDrawerProps {
  media: ChatConversationMediaResponse | null;
  loading: boolean;
  onOpenImage: (url: string) => void;
  onOpenModel: (snapshot: ChatModelCardSnapshot) => void;
  onClose: () => void;
}

export const ChatMediaDrawer: React.FC<ChatMediaDrawerProps> = ({
  media,
  loading,
  onOpenImage,
  onOpenModel,
  onClose
}) => {
  const [tab, setTab] = useState<'images' | 'voices' | 'model_cards'>('images');

  const images = media?.images || [];
  const voices = media?.voices || [];
  const modelCards = media?.model_cards || [];

  return (
    <div className="border-b border-slate-200 dark:border-[#3c4043] bg-slate-50/95 dark:bg-[#28292c] shrink-0 max-h-72 flex flex-col">
      <div className="px-3.5 py-2 border-b border-slate-200 dark:border-[#3c4043] flex items-center justify-between gap-2 bg-white dark:bg-[#1e1f20]">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setTab('images')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
              tab === 'images'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
            }`}
          >
            <ImageIcon className="w-3.5 h-3.5" />
            <span>صور ({toLatinDigits(images.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('voices')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
              tab === 'voices'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
            }`}
          >
            <Mic className="w-3.5 h-3.5" />
            <span>ريكوردات ({toLatinDigits(voices.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('model_cards')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-black transition cursor-pointer ${
              tab === 'model_cards'
                ? 'bg-indigo-600 text-white'
                : 'bg-slate-100 dark:bg-[#28292c] text-slate-700 dark:text-[#e3e3e3] hover:bg-slate-200 dark:hover:bg-[#323438]'
            }`}
          >
            <Tag className="w-3.5 h-3.5" />
            <span>موديلات ({toLatinDigits(modelCards.length)})</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-lg hover:bg-slate-100 dark:hover:bg-[#28292c] text-slate-500 dark:text-[#9aa0a6] cursor-pointer"
          title="إغلاق الدرج"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 min-h-0">
        {loading ? (
          <p className="text-center text-xs text-slate-400 py-6">جاري تحميل الوسائط...</p>
        ) : tab === 'images' ? (
          images.length === 0 ? (
            <p className="text-center text-xs text-slate-400 py-6">لا توجد صور في هذه المحادثة.</p>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
              {images.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onOpenImage(resolveChatMediaUrl(m.media_url))}
                  className="aspect-square rounded-xl overflow-hidden border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20] hover:ring-2 hover:ring-indigo-500 transition cursor-pointer"
                >
                  <ChatAuthImage
                    src={m.media_url}
                    alt="صورة"
                    className="w-full h-full object-cover"
                  />
                </button>
              ))}
            </div>
          )
        ) : tab === 'voices' ? (
          voices.length === 0 ? (
            <p className="text-center text-xs text-slate-400 py-6">
              لا توجد تسجيلات صوتية في هذه المحادثة.
            </p>
          ) : (
            <div className="space-y-2">
              {voices.map((m) => (
                <div
                  key={m.id}
                  className="bg-white dark:bg-[#1e1f20] rounded-xl border border-slate-200 dark:border-[#3c4043] p-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="text-[11px] font-bold text-slate-700 dark:text-[#e3e3e3]">
                    <span>{m.sender_name}</span>
                    <span className="text-slate-400 mx-1.5">•</span>
                    <span className="tabular-nums text-slate-500 dark:text-[#9aa0a6]">
                      {formatLatinTime(m.created_at, { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <VoiceMessagePlayer
                    src={m.media_url}
                    durationSeconds={m.audio_duration_seconds}
                    isMine={false}
                  />
                </div>
              ))}
            </div>
          )
        ) : modelCards.length === 0 ? (
          <p className="text-center text-xs text-slate-400 py-6">
            لا توجد كروت موديلات مرسلة في هذه المحادثة.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {modelCards.map(
              (m) =>
                m.attached_model_snapshot && (
                  <ChatModelCardBubble
                    key={m.id}
                    snapshot={m.attached_model_snapshot}
                    isMine={false}
                    onOpenModel={onOpenModel}
                  />
                )
            )}
          </div>
        )}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Fallback Read-Only Model Quick Preview Modal (if user lacks full page permission)
// ---------------------------------------------------------------------------
interface ChatModelQuickPreviewModalProps {
  snapshot: ChatModelCardSnapshot;
  onClose: () => void;
}

export const ChatModelQuickPreviewModal: React.FC<ChatModelQuickPreviewModalProps> = ({
  snapshot,
  onClose
}) => {
  return (
    <div
      className="fixed inset-0 z-[160] bg-slate-950/65 dark:bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#1e1f20] rounded-3xl w-full max-w-sm shadow-2xl border border-slate-200 dark:border-[#3c4043] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-[#3c4043] bg-indigo-50/70 dark:bg-indigo-950/40 flex items-center justify-between">
          <h4 className="font-black text-indigo-950 dark:text-indigo-200 text-sm tabular-nums">
            🏷️ بطاقة موديل {toLatinDigits(snapshot.model_code)}
          </h4>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full hover:bg-indigo-100 dark:hover:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3">
          {snapshot.image && (
            <img
              src={resolveChatMediaUrl(snapshot.image)}
              alt={snapshot.model_code}
              className="w-full max-h-56 object-contain rounded-2xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]"
            />
          )}
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
              <span className="text-[10px] font-bold text-slate-400 block">المصنع / البراند</span>
              <span className="font-black text-slate-800 dark:text-[#e3e3e3]">{snapshot.factory_name || '—'}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043]">
              <span className="text-[10px] font-bold text-slate-400 block">المرحلة الحالية</span>
              <span className="font-black text-indigo-700 dark:text-indigo-300">{snapshot.status || '—'}</span>
            </div>
          </div>
          {snapshot.model_type && (
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] text-xs">
              <span className="text-[10px] font-bold text-slate-400 block">النوع</span>
              <span className="font-bold text-slate-800 dark:text-[#e3e3e3]">{snapshot.model_type}</span>
            </div>
          )}
          {snapshot.description && (
            <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#28292c]/80 border border-slate-200 dark:border-[#3c4043] text-xs">
              <span className="text-[10px] font-bold text-slate-400 block">الوصف / الملاحظات</span>
              <p className="font-semibold text-slate-700 dark:text-[#e3e3e3] whitespace-pre-wrap mt-0.5">
                {snapshot.description}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
