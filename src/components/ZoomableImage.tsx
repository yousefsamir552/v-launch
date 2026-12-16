import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X } from 'lucide-react';
import { useModalBackHandler } from '../utils/mobileBackNav';
import {
  getOriginalImageUrl,
  getThumbnailFallbackUrl,
  hasRealImageUrl,
  resolveThumbUrl
} from '../utils/mediaUrl';
import { MediaPlaceholder, type MediaPlaceholderVariant } from './MediaPlaceholder';

interface ZoomableImageProps {
  /** رابط الصورة الأصلي (100% دقة كاملة). */
  src?: string | null;
  /** رابط المصغّرة الصريح إن وُجد (وإلا يُشتق تلقائياً من R2). */
  thumbSrc?: string | null;
  /** نص بديل / اسم الموديل. */
  alt?: string;
  /** كلاسات الصورة المصغّرة كما هي في التصميم الحالي. */
  className?: string;
  /** اسم الملف عند تحميل الصورة (افتراضياً اسم الموديل). */
  downloadName?: string;
  /** نوع الأيقونة البديلة عند غياب الصورة أو فشل تحميلها. */
  placeholderVariant?: MediaPlaceholderVariant;
  /** وضع مضغوط للأيقونات الصغيرة (يخفي النص أسفل SVG). */
  compactPlaceholder?: boolean;
  /** تحميل فوري بدون lazy للصور الرئيسية فوق الطية إن لزم. */
  eager?: boolean;
}

interface ThumbImageProps {
  src?: string | null;
  thumbSrc?: string | null;
  alt?: string;
  className?: string;
  placeholderVariant?: MediaPlaceholderVariant;
  compactPlaceholder?: boolean;
  eager?: boolean;
}

interface FullscreenImageProps {
  src: string;
  alt?: string;
  downloadName?: string;
  onClose: () => void;
}

/**
 * Smart dual-resolution source cascade hook for fast card/grid previews:
 * 1) R2 direct sibling thumbnail (`.../thumbs/<key>.webp`) — ~35KB edge-cached
 * 2) Backend on-the-fly thumb endpoint (`/api/media/image/?key=<key>&variant=thumb`) — writes back to R2
 * 3) Original full-res URL
 * 4) Inline `<MediaPlaceholder />` if broken or empty
 */
function useThumbnailCascade(src?: string | null, thumbSrc?: string | null) {
  const originalUrl = getOriginalImageUrl(src);
  const directThumb = resolveThumbUrl(src, thumbSrc);
  const backendThumb = getThumbnailFallbackUrl(src);

  const [stage, setStage] = useState<'thumb' | 'backend' | 'original' | 'broken'>(() => {
    if (!originalUrl) return 'broken';
    if (directThumb && directThumb !== originalUrl) return 'thumb';
    return 'original';
  });

  useEffect(() => {
    if (!originalUrl) {
      setStage('broken');
    } else if (directThumb && directThumb !== originalUrl) {
      setStage('thumb');
    } else {
      setStage('original');
    }
  }, [originalUrl, directThumb]);

  const currentSrc =
    stage === 'thumb'
      ? directThumb
      : stage === 'backend'
        ? backendThumb
        : stage === 'original'
          ? originalUrl
          : '';

  const handleError = useCallback(() => {
    setStage((prev) => {
      if (prev === 'thumb') {
        return backendThumb ? 'backend' : 'original';
      }
      if (prev === 'backend') {
        return 'original';
      }
      return 'broken';
    });
  }, [backendThumb]);

  return {
    originalUrl,
    currentSrc,
    isBroken: stage === 'broken' || !currentSrc,
    handleError
  };
}

/**
 * Non-zoomable fast thumbnail image with dual-resolution cascade + inline SVG placeholder.
 */
export const ThumbImage: React.FC<ThumbImageProps> = ({
  src,
  thumbSrc,
  alt = '',
  className = '',
  placeholderVariant = 'model',
  compactPlaceholder = false,
  eager = false
}) => {
  const { currentSrc, isBroken, handleError } = useThumbnailCascade(src, thumbSrc);

  if (!hasRealImageUrl(src) || isBroken) {
    return (
      <MediaPlaceholder
        variant={placeholderVariant}
        compact={compactPlaceholder}
        className={className}
      />
    );
  }

  return (
    <img
      src={currentSrc}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      className={className}
      onError={handleError}
    />
  );
};

/**
 * عارض صورة بملء الشاشة — يعرض ويُحمّل دائماً النسخة الأصلية 100% بكامل الدقة (للمطابع والتفاصيل).
 */
const FullscreenImage: React.FC<FullscreenImageProps> = ({
  src,
  alt,
  downloadName,
  onClose
}) => {
  useModalBackHandler(true, onClose);

  // قفل تمرير الصفحة + الإغلاق بمفتاح Escape أثناء العرض.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  // الإغلاق فقط عند الضغط على الخلفية نفسها (وليس على الصورة أو الشريط العلوي).
  const closeOnBackdrop = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  const handleDownload = async () => {
    const fileName = downloadName || alt || 'model-image';
    try {
      const response = await fetch(src, { mode: 'cors' });
      if (!response.ok) throw new Error('download failed');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      const fallbackLink = document.createElement('a');
      fallbackLink.href = src;
      fallbackLink.target = '_blank';
      fallbackLink.rel = 'noopener noreferrer';
      fallbackLink.download = fileName;
      document.body.appendChild(fallbackLink);
      fallbackLink.click();
      fallbackLink.remove();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex flex-col bg-slate-950/95 backdrop-blur-xs animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-label={alt || 'عرض الصورة'}
      onClick={closeOnBackdrop}
    >
      {/* شريط علوي: اسم الموديل + زر التحميل + زر الإغلاق */}
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <span className="truncate text-sm font-black text-white/90">{alt}</span>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-white/25 cursor-pointer"
            title="تحميل الصورة الأصلية بكامل الدقة"
          >
            <Download className="h-4 w-4" />
            <span>تحميل الأصل</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-white/15 text-white transition hover:bg-white/25 cursor-pointer"
            title="إغلاق"
            aria-label="إغلاق"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* منطقة الصورة: <img> مباشر بالرابط الأصلي 100% */}
      <div
        className="flex min-h-0 flex-1 items-center justify-center p-4 sm:p-6"
        onClick={closeOnBackdrop}
      >
        <img
          src={src}
          alt={alt || 'صورة الموديل'}
          decoding="async"
          className="max-h-[92vh] max-w-[95vw] rounded-2xl bg-white dark:bg-[#1e1f20] object-contain shadow-2xl"
        />
      </div>
    </div>
  );
};

/**
 * صورة قابلة للتكبير بملء الشاشة بضغطة واحدة:
 * - تعرض المصغّرة السريعة (~35KB) مع `loading="lazy"` و`decoding="async"` داخل البطاقات.
 * - عند الضغط للتكبير أو التحميل، تعرض وتُحمّل دائماً الصورة الأصلية 100% بكامل الدقة.
 * - عند عدم وجود صورة أو تعذر التحميل، تعرض مكوّن `<MediaPlaceholder />` بدون أي روابط صور جاهزة.
 */
export const ZoomableImage: React.FC<ZoomableImageProps> = ({
  src,
  thumbSrc,
  alt = '',
  className = '',
  downloadName,
  placeholderVariant = 'model',
  compactPlaceholder,
  eager = false
}) => {
  const [open, setOpen] = useState(false);
  const { originalUrl, currentSrc, isBroken, handleError } = useThumbnailCascade(src, thumbSrc);

  const close = useCallback(() => setOpen(false), []);

  // Auto-detect compact mode for tiny avatar/table thumbnails if caller didn't specify
  const isCompact =
    compactPlaceholder ?? /\b(w-(?:6|7|8|9|10|11|12|14|16)|h-(?:6|7|8|9|10|11|12|14|16))\b/.test(className);

  if (!hasRealImageUrl(src) || isBroken) {
    return (
      <MediaPlaceholder
        variant={placeholderVariant}
        compact={isCompact}
        className={className}
      />
    );
  }

  const fullscreen =
    open && typeof document !== 'undefined'
      ? createPortal(
          <FullscreenImage
            src={originalUrl}
            alt={alt}
            downloadName={downloadName}
            onClose={close}
          />,
          document.body
        )
      : null;

  return (
    <>
      <img
        src={currentSrc}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        className={`${className} cursor-zoom-in`}
        title="اضغط لتكبير الصورة الأصلية"
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
        onError={handleError}
      />
      {fullscreen}
    </>
  );
};

export default ZoomableImage;
