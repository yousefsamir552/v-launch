import React from 'react';
import { createPortal } from 'react-dom';
import { BellRing, MessageSquare, BellOff } from 'lucide-react';
import { useChat } from '../context/ChatContext';

/**
 * نافذة استقبال الرنة (Incoming Ring Overlay) تظهر فوق جميع صفحات النظام
 * مع صوت رنة متكرر عبر Web Audio API وزرين فقط: «💬 فتح الشات» و«🔕 كتم / إغلاق».
 */
export const IncomingRingOverlay: React.FC = () => {
  const { activeRing, dismissRing, openChatModal } = useChat();

  if (!activeRing) return null;

  const handleOpenChat = async () => {
    const convId = activeRing.conversation_id;
    await dismissRing(activeRing.id);
    openChatModal(convId);
  };

  const handleDismiss = async () => {
    await dismissRing(activeRing.id);
  };

  const overlay = (
    <div
      className="fixed inset-0 z-[220] bg-slate-950/60 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
      role="alertdialog"
      aria-modal="true"
      aria-label="رنة واردة من الشات الداخلي"
    >
      <div className="bg-white dark:bg-[#1e1f20] rounded-3xl shadow-2xl border-2 border-amber-400 dark:border-amber-500/70 w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
        <div className="bg-gradient-to-l from-amber-500 via-orange-500 to-rose-500 p-6 text-white text-center relative">
          <div className="w-16 h-16 mx-auto rounded-full bg-white/20 backdrop-blur-xs flex items-center justify-center mb-3 shadow-lg animate-bounce">
            <BellRing className="w-8 h-8 text-white" />
          </div>
          <h3 className="text-lg sm:text-xl font-black tracking-tight">
            🔔 {activeRing.sender_name || 'زميلك'} بيرن عليك!
          </h3>
          <p className="text-xs text-white/90 font-semibold mt-1">
            يطلب انتباهك الفوري في المراسلات الداخلية للمصنع
          </p>
        </div>

        <div className="p-5 bg-white dark:bg-[#1e1f20] flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <button
            type="button"
            onClick={handleOpenChat}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-sm shadow-md transition cursor-pointer"
          >
            <MessageSquare className="w-4 h-4" />
            <span>💬 فتح الشات</span>
          </button>

          <button
            type="button"
            onClick={handleDismiss}
            className="flex-1 flex items-center justify-center gap-2 px-4 py-3 rounded-2xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white border border-rose-200 dark:border-rose-800/60 hover:border-rose-600 font-black text-sm transition cursor-pointer"
          >
            <BellOff className="w-4 h-4" />
            <span>🔕 كتم / إغلاق</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(overlay, document.body);
  }
  return overlay;
};
