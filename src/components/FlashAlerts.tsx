import React from 'react';
import { useApp } from '../context/AppContext';
import { X, CheckCircle, AlertTriangle, AlertCircle, Info } from 'lucide-react';

export const FlashAlerts: React.FC = () => {
  const { flashMessages, removeFlashMessage } = useApp();

  if (flashMessages.length === 0) return null;

  return (
    <div className="fixed top-20 start-6 z-50 flex flex-col gap-2 max-w-md w-full pointer-events-none">
      {flashMessages.map((msg) => {
        let bg =
          'bg-emerald-50 dark:bg-emerald-950/90 border-emerald-300 dark:border-emerald-700 text-emerald-900 dark:text-emerald-100';
        let icon = <CheckCircle className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />;

        if (msg.type === 'danger') {
          bg =
            'bg-rose-50 dark:bg-rose-950/90 border-rose-300 dark:border-rose-700 text-rose-900 dark:text-rose-100';
          icon = <AlertCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />;
        } else if (msg.type === 'warning') {
          bg =
            'bg-amber-50 dark:bg-amber-950/90 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-100';
          icon = <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />;
        } else if (msg.type === 'info') {
          bg =
            'bg-blue-50 dark:bg-blue-950/90 border-blue-300 dark:border-blue-700 text-blue-900 dark:text-blue-100';
          icon = <Info className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0" />;
        }

        return (
          <div
            key={msg.id}
            className={`pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border shadow-lg backdrop-blur-md transition-all transform duration-200 animate-in fade-in slide-in-from-top-2 ${bg}`}
          >
            <div className="flex items-center gap-2">
              {icon}
              <span className="font-semibold text-sm leading-relaxed">{msg.text}</span>
            </div>
            <button
              onClick={() => removeFlashMessage(msg.id)}
              className="p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10 text-current opacity-70 hover:opacity-100 transition cursor-pointer"
              title="إغلاق"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
