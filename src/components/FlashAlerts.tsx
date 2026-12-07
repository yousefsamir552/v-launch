import React from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../context/AppContext';
import { X, CheckCircle, AlertTriangle, AlertCircle, Info } from 'lucide-react';

/**
 * Global Top-Layer Error / Success / Warning / Info Portal (z-[9999]).
 *
 * Rendered directly into `document.body` via `createPortal` so alerts ALWAYS float
 * cleanly above every modal, drawer, backdrop, dropdown, and lightbox across the app.
 */
export const FlashAlerts: React.FC = () => {
  const { flashMessages, removeFlashMessage } = useApp();

  if (flashMessages.length === 0) return null;

  const content = (
    <div
      className="no-print fixed top-4 left-1/2 -translate-x-1/2 z-[9999] flex flex-col items-center gap-2.5 w-[calc(100vw-1.5rem)] max-w-lg pointer-events-none px-1"
      role="region"
      aria-label="تنبيهات النظام"
      aria-live="assertive"
      dir="rtl"
    >
      {flashMessages.map((msg) => {
        let cardClasses =
          'bg-emerald-600 dark:bg-[#14291f] border-emerald-700 dark:border-emerald-500/70 text-white dark:text-emerald-100 shadow-emerald-950/25';
        let icon = (
          <CheckCircle className="w-5 h-5 text-white dark:text-emerald-400 shrink-0" />
        );

        if (msg.type === 'danger') {
          cardClasses =
            'bg-rose-600 dark:bg-[#2d1619] border-rose-700 dark:border-rose-500/75 text-white dark:text-rose-100 shadow-rose-950/30';
          icon = (
            <AlertCircle className="w-5 h-5 text-white dark:text-rose-400 shrink-0" />
          );
        } else if (msg.type === 'warning') {
          cardClasses =
            'bg-amber-50 dark:bg-[#2b2213] border-amber-400 dark:border-amber-500/70 text-amber-950 dark:text-amber-100 shadow-amber-950/20';
          icon = (
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />
          );
        } else if (msg.type === 'info') {
          cardClasses =
            'bg-slate-900 dark:bg-[#1e1f20] border-slate-700 dark:border-[#8ab4f8]/60 text-white dark:text-[#e3e3e3] shadow-slate-950/30';
          icon = (
            <Info className="w-5 h-5 text-sky-300 dark:text-[#8ab4f8] shrink-0" />
          );
        }

        return (
          <div
            key={msg.id}
            role={msg.type === 'danger' ? 'alert' : 'status'}
            className={`pointer-events-auto w-full flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border shadow-2xl ring-1 ring-black/5 dark:ring-white/10 transition-all transform duration-200 animate-in fade-in slide-in-from-top-3 ${cardClasses}`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {icon}
              <span className="font-bold text-xs sm:text-sm leading-relaxed break-words">
                {msg.text}
              </span>
            </div>
            <button
              type="button"
              onClick={() => removeFlashMessage(msg.id)}
              className="p-1.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 text-current opacity-85 hover:opacity-100 transition cursor-pointer shrink-0"
              title="إغلاق"
              aria-label="إغلاق التنبيه"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(content, document.body);
  }
  return content;
};
