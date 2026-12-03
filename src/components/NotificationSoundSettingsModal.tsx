import React from 'react';
import { createPortal } from 'react-dom';
import { Bell, X } from 'lucide-react';
import { useNotificationCenter } from '../context/NotificationCenterContext';
import { NotificationSoundSettingsPanel } from './NotificationSoundSettingsPanel';
import { useModalBackHandler } from '../utils/mobileBackNav';

export const NotificationSoundSettingsModal: React.FC = () => {
  const { settingsModalOpen, closeNotificationSettings } = useNotificationCenter();

  useModalBackHandler(settingsModalOpen, closeNotificationSettings);

  if (!settingsModalOpen) return null;

  const modal = (
    <div
      className="no-print fixed inset-0 z-[200] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label="إعدادات الإشعارات والأصوات"
      onClick={closeNotificationSettings}
      dir="rtl"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl max-h-[90vh] flex flex-col bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150"
      >
        <div className="px-4 sm:px-5 py-3.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/60 flex items-center justify-center shrink-0">
              <Bell className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 truncate">
                إعدادات الإشعارات والأصوات
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                إشعارات الدفع الحقيقية + مركز النغمات ومستوى الصوت
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={closeNotificationSettings}
            aria-label="إغلاق"
            className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-5 overflow-y-auto flex-1">
          <NotificationSoundSettingsPanel compact />
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modal, document.body);
  }
  return modal;
};
