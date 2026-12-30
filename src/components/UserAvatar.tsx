import React, { useEffect, useMemo, useState } from 'react';
import { getOriginalImageUrl, hasRealImageUrl, resolveThumbUrl } from '../utils/mediaUrl';

interface UserAvatarProps {
  src?: string | null;
  name?: string | null;
  username?: string | null;
  /** Tailwind width/height/font-size classes, e.g. "w-7 h-7 text-xs" */
  sizeClass?: string;
  /** Border radius class, defaults to "rounded-full" */
  roundedClass?: string;
  /** Fallback styling when no avatar image is available or loading fails */
  fallbackClassName?: string;
  /** Extra classes for the <img> element */
  imgClassName?: string;
  /** Use fast 420px WebP thumbnail first (falls back to original then initial letter) */
  useThumb?: boolean;
  alt?: string;
}

/**
 * مكوّن موحّد لعرض الصورة الشخصية (Avatar) للموظف مع fallback آمن تلقائي:
 * 1) يحاول عرض النسخة المصغّرة (أو الأصلية عند useThumb=false).
 * 2) عند فشل تحميل المصغّرة يجرب الرابط الأصلي تلقائياً.
 * 3) عند غياب الصورة أو فشل تحميلها يعرض الحرف الأول من اسم الموظف داخل الدائرة.
 */
export const UserAvatar: React.FC<UserAvatarProps> = ({
  src,
  name,
  username,
  sizeClass = 'w-7 h-7 text-xs',
  roundedClass = 'rounded-full',
  fallbackClassName = 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300 font-bold',
  imgClassName = 'border border-slate-200 dark:border-[#3c4043] bg-white dark:bg-[#1e1f20]',
  useThumb = true,
  alt
}) => {
  const [errorStage, setErrorStage] = useState<0 | 1 | 2>(0);

  const originalSrc = useMemo(() => (hasRealImageUrl(src) ? getOriginalImageUrl(src) : ''), [src]);
  const thumbSrc = useMemo(
    () => (useThumb && originalSrc ? resolveThumbUrl(originalSrc) : originalSrc),
    [useThumb, originalSrc]
  );

  useEffect(() => {
    setErrorStage(0);
  }, [originalSrc, thumbSrc]);

  const activeSrc = useMemo(() => {
    if (!originalSrc) return '';
    if (errorStage === 0) return thumbSrc || originalSrc;
    if (errorStage === 1 && thumbSrc && thumbSrc !== originalSrc) return originalSrc;
    return '';
  }, [originalSrc, thumbSrc, errorStage]);

  const initial = useMemo(() => {
    const clean = String(name || username || 'U').trim();
    return clean ? clean.charAt(0).toUpperCase() : 'U';
  }, [name, username]);

  const handleError = () => {
    if (errorStage === 0 && thumbSrc && thumbSrc !== originalSrc) {
      setErrorStage(1);
    } else {
      setErrorStage(2);
    }
  };

  if (activeSrc) {
    return (
      <img
        src={activeSrc}
        alt={alt || name || username || 'avatar'}
        loading="lazy"
        decoding="async"
        onError={handleError}
        className={`${sizeClass} ${roundedClass} object-cover shrink-0 ${imgClassName}`}
      />
    );
  }

  return (
    <div
      className={`${sizeClass} ${roundedClass} ${fallbackClassName} flex items-center justify-center shrink-0 select-none`}
      aria-label={alt || name || username || 'avatar'}
    >
      {initial}
    </div>
  );
};
