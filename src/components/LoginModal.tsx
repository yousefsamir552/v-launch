import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { useBranding } from '../context/BrandingContext';
import { useTheme } from '../context/ThemeContext';
import { getThemeLogoUrl } from '../utils/brandingCache';
import { Lock, User, Loader2, Factory, QrCode, Phone, MapPin } from 'lucide-react';
import { toLatinDigits } from '../utils/latinDigits';

interface LoginModalProps {
  onSuccess: () => void;
  hasPendingModelDeepLink?: boolean;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  onSuccess,
  hasPendingModelDeepLink = false
}) => {
  const { login } = useApp();
  const { branding } = useBranding();
  const { isDark } = useTheme();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const companyName = branding.company_name || 'Joneer';
  const companySubtitle = branding.company_subtitle || '';
  const companyLogoUrl = getThemeLogoUrl(branding, isDark);
  const companyPhone = branding.company_phone || '';
  const companyAddress = branding.company_address || '';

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
    <div
      className="min-h-screen w-full overflow-x-hidden bg-slate-50 dark:bg-[#131314] flex items-center justify-center p-3 sm:p-4"
      dir="rtl"
    >
      <div className="bg-white dark:bg-[#1e1f20] rounded-2xl p-5 sm:p-8 max-w-md w-full shadow-sm border border-slate-200 dark:border-[#3c4043] text-center animate-in fade-in zoom-in-95 duration-200">
        {/* Dynamic White-Label Factory Logo or Clean Emblem */}
        <div
          className={`w-20 h-20 rounded-2xl mx-auto mb-4 flex items-center justify-center shadow-sm overflow-hidden border ${
            companyLogoUrl
              ? 'bg-white dark:bg-[#28292c] border-slate-200 dark:border-[#3c4043] p-2'
              : 'bg-indigo-600 dark:bg-[#28292c] border-indigo-600 dark:border-[#3c4043] text-white dark:text-[#8ab4f8]'
          }`}
        >
          {companyLogoUrl ? (
            <img
              src={companyLogoUrl}
              alt={companyName}
              className="w-full h-full object-contain"
            />
          ) : (
            <Factory className="w-9 h-9" />
          )}
        </div>

        <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-[#e3e3e3] tracking-tight mb-1">
          {companyName}
        </h1>
        {companySubtitle ? (
          <p className="text-slate-600 dark:text-[#c4c7c5] text-xs font-semibold mb-2">
            {companySubtitle}
          </p>
        ) : null}
        <p className="text-slate-400 dark:text-[#8e918f] text-[11px] font-bold mb-5">
          تسجيل الدخول إلى النظام
        </p>

        {hasPendingModelDeepLink && (
          <div className="mb-4 px-3 py-2.5 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/10 border border-indigo-200 dark:border-[#8ab4f8]/30 text-indigo-800 dark:text-[#8ab4f8] text-xs font-bold flex items-center justify-center gap-2">
            <QrCode className="w-4 h-4 shrink-0" />
            <span>سجّل الدخول للانتقال مباشرةً إلى بطاقة الموديل المطلوبة</span>
          </div>
        )}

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
              className="w-full px-4 py-3 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden pe-10 disabled:opacity-60 text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] bg-white dark:bg-[#28292c]"
            />
            <User className="w-4 h-4 text-slate-400 dark:text-[#8e918f] absolute end-3.5 top-1/2 -translate-y-1/2" />
          </div>

          <div className="relative">
            <input
              type="password"
              required
              disabled={isSubmitting}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="كلمة المرور"
              className="w-full px-4 py-3 rounded-xl border border-slate-300 dark:border-[#3c4043] text-sm focus:ring-2 focus:ring-indigo-500 dark:focus:ring-[#8ab4f8] focus:outline-hidden pe-10 disabled:opacity-60 text-slate-900 dark:text-[#e3e3e3] placeholder:text-slate-400 dark:placeholder:text-[#8e918f] bg-white dark:bg-[#28292c]"
            />
            <Lock className="w-4 h-4 text-slate-400 dark:text-[#8e918f] absolute end-3.5 top-1/2 -translate-y-1/2" />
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

        {(companyPhone || companyAddress) && (
          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-[#3c4043] flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] font-semibold text-slate-500 dark:text-[#8e918f]">
            {companyPhone && (
              <span className="inline-flex items-center gap-1" dir="ltr">
                <Phone className="w-3 h-3 shrink-0" />
                <span>{toLatinDigits(companyPhone)}</span>
              </span>
            )}
            {companyAddress && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3 h-3 shrink-0" />
                <span>{companyAddress}</span>
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
