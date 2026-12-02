import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Lock, User, Loader2 } from 'lucide-react';

interface LoginModalProps {
  onSuccess: () => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({ onSuccess }) => {
  const { login, globalSettings } = useApp();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const siteLogo = globalSettings?.logo || '🏭';
  const isImageLogo =
    siteLogo.startsWith('http://') ||
    siteLogo.startsWith('https://') ||
    siteLogo.startsWith('data:image/') ||
    siteLogo.startsWith('/');
  const siteName = globalSettings?.site_name || 'نظام إدارة المصنع';

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const cleanUser = username.trim();

    if (!cleanUser || !password) {
      setError('يرجى إدخال اسم المستخدم وكلمة المرور');
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await login(cleanUser, password);
      if (!result.success) {
        setError(result.message || 'اسم المستخدم أو كلمة المرور غير صحيحة');
        return;
      }
      onSuccess();
    } catch (err: any) {
      setError(err?.message || 'تعذر الاتصال بخادم الباك إند، يرجى التأكد من تشغيل السيرفر');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl p-5 sm:p-8 max-w-md w-full shadow-sm border border-slate-200 dark:border-slate-800 text-center animate-in fade-in zoom-in-95 duration-200">
        <div className="w-16 h-16 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mx-auto mb-4 text-3xl shadow-sm overflow-hidden p-1.5">
          {isImageLogo ? (
            <img
              src={siteLogo}
              alt={siteName}
              className="w-full h-full object-contain rounded-xl bg-white"
            />
          ) : (
            <span>{siteLogo}</span>
          )}
        </div>

        <h2 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 tracking-tight mb-1">
          تسجيل الدخول
        </h2>
        <p className="text-slate-500 dark:text-slate-400 text-xs mb-6">{siteName}</p>

        {error && (
          <div className="mb-4 p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300 text-xs font-bold">
            {error}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div className="relative">
            <input
              type="text"
              required
              disabled={isSubmitting}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="اسم المستخدم"
              className="w-full px-4 py-3 rounded-xl border border-slate-300 dark:border-slate-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden pe-10 disabled:opacity-60 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-white dark:bg-slate-800/80"
            />
            <User className="w-4 h-4 text-slate-400 absolute end-3.5 top-1/2 -translate-y-1/2" />
          </div>

          <div className="relative">
            <input
              type="password"
              required
              disabled={isSubmitting}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="كلمة المرور"
              className="w-full px-4 py-3 rounded-xl border border-slate-300 dark:border-slate-700 text-sm focus:ring-2 focus:ring-indigo-500 focus:outline-hidden pe-10 disabled:opacity-60 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-white dark:bg-slate-800/80"
            />
            <Lock className="w-4 h-4 text-slate-400 absolute end-3.5 top-1/2 -translate-y-1/2" />
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 text-white font-extrabold text-sm transition shadow-sm cursor-pointer flex items-center justify-center gap-2"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>جاري التحقق من الحساب...</span>
              </>
            ) : (
              <span>دخول للنظام</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
};