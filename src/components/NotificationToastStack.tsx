import React from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  BellRing,
  CheckSquare,
  MessageSquare,
  X
} from 'lucide-react';
import { useNotificationCenter } from '../context/NotificationCenterContext';
import { useChat } from '../context/ChatContext';
import type { InAppNotificationToast, InAppToastCategory } from '../types';

interface NotificationToastStackProps {
  onNavigate: (tab: string, subTab?: string) => void;
}

function categoryVisuals(category: InAppToastCategory) {
  switch (category) {
    case 'chat':
      return {
        accentBar: 'bg-emerald-500 dark:bg-emerald-400',
        iconBg: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/60',
        badge: 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300',
        label: 'الشات الداخلي',
        Icon: MessageSquare
      };
    case 'escalation':
      return {
        accentBar: 'bg-rose-600 dark:bg-rose-500',
        iconBg: 'bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400 border-rose-200 dark:border-rose-800/60',
        badge: 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300',
        label: 'تصعيد عاجل',
        Icon: AlertTriangle
      };
    case 'buzz':
      return {
        accentBar: 'bg-amber-500 dark:bg-amber-400',
        iconBg: 'bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800/60',
        badge: 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300',
        label: 'رنة استدعاء',
        Icon: BellRing
      };
    case 'task':
    default:
      return {
        accentBar: 'bg-indigo-600 dark:bg-indigo-400',
        iconBg: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400 border-indigo-200 dark:border-indigo-800/60',
        badge: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300',
        label: 'قائمة المهام',
        Icon: CheckSquare
      };
  }
}

export const NotificationToastStack: React.FC<NotificationToastStackProps> = ({ onNavigate }) => {
  const { toasts, dismissToast } = useNotificationCenter();
  const { openChatModal } = useChat();

  if (toasts.length === 0) return null;

  const handleClick = (toast: InAppNotificationToast) => {
    dismissToast(toast.id);
    if (toast.conversationId != null) {
      openChatModal(toast.conversationId);
      return;
    }
    if (toast.category === 'chat' || toast.category === 'buzz') {
      openChatModal();
      return;
    }
    if (toast.targetTab) {
      onNavigate(toast.targetTab, toast.targetSubTab);
      return;
    }
    onNavigate('tasks', toast.targetSubTab);
  };

  const stack = (
    <div
      className="no-print fixed top-3 sm:top-4 left-1/2 -translate-x-1/2 sm:left-4 sm:translate-x-0 z-[9990] w-[calc(100vw-1.5rem)] sm:w-[24rem] max-w-full flex flex-col gap-2.5 pointer-events-none"
      role="region"
      aria-label="إشعارات فورية داخل النظام"
      dir="rtl"
    >
      {toasts.map((toast) => {
        const { accentBar, iconBg, badge, label, Icon } = categoryVisuals(toast.category);
        return (
          <div
            key={toast.id}
            role="status"
            onClick={() => handleClick(toast)}
            className="pointer-events-auto group relative overflow-hidden rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl hover:border-indigo-300 dark:hover:border-indigo-500/60 transition-all duration-200 cursor-pointer animate-in fade-in slide-in-from-top-3"
          >
            {/* Accent strip on right edge (RTL start) */}
            <div className={`absolute top-0 bottom-0 right-0 w-1.5 ${accentBar}`} />

            <div className="p-3.5 pr-4 flex items-start gap-3">
              <div
                className={`w-9 h-9 rounded-xl border flex items-center justify-center shrink-0 mt-0.5 ${iconBg}`}
              >
                <Icon className="w-4 h-4" />
              </div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-black ${badge}`}
                  >
                    {label}
                  </span>
                  {toast.sticky && (
                    <span className="text-[10px] font-bold text-rose-600 dark:text-rose-400">
                      مهم
                    </span>
                  )}
                </div>
                <p className="text-xs font-black text-slate-900 dark:text-slate-100 leading-snug line-clamp-1">
                  {toast.title}
                </p>
                <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 leading-relaxed line-clamp-2">
                  {toast.body}
                </p>
              </div>

              <button
                type="button"
                aria-label="إغلاق الإشعار"
                onClick={(e) => {
                  e.stopPropagation();
                  dismissToast(toast.id);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(stack, document.body);
  }
  return stack;
};
