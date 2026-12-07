import React from 'react';

export type MediaPlaceholderVariant = 'model' | 'accessory' | 'brand';

interface MediaPlaceholderProps {
  variant?: MediaPlaceholderVariant;
  className?: string;
  /** Compact mode for small icons/thumbnails (hides text label). */
  compact?: boolean;
  /** Optional custom Arabic caption shown in non-compact mode. */
  label?: string;
}

const DEFAULT_LABELS: Record<MediaPlaceholderVariant, string> = {
  model: 'بدون صورة',
  accessory: 'بدون صورة',
  brand: 'بدون شعار'
};

/**
 * Ultra-lightweight (< 1 KB) inline SVG placeholder for models, accessories, and brands.
 * Styled cleanly for Light Mode and Google Material Dark Mode (#28292c / #3c4043 / #8e918f).
 */
export const MediaPlaceholder: React.FC<MediaPlaceholderProps> = ({
  variant = 'model',
  className = 'w-full h-full',
  compact = false,
  label
}) => {
  const caption = label ?? DEFAULT_LABELS[variant];

  return (
    <div
      className={`flex flex-col items-center justify-center gap-1.5 select-none bg-slate-50 dark:bg-[#28292c] text-slate-400 dark:text-[#8e918f] ${className}`}
      role="img"
      aria-label={caption}
    >
      {variant === 'model' && (
        <svg
          viewBox="0 0 48 48"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={compact ? 'w-1/2 h-1/2 max-w-6 max-h-6' : 'w-11 h-11'}
          aria-hidden="true"
        >
          <path
            d="M17.5 10.5C19 13 21.3 14.5 24 14.5C26.7 14.5 29 13 30.5 10.5L38 14.5L35 21.5L31.5 20V37.5H16.5V20L13 21.5L10 14.5L17.5 10.5Z"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M21 10.8C22 12 23 12.6 24 12.6C25 12.6 26 12 27 10.8"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      )}

      {variant === 'accessory' && (
        <svg
          viewBox="0 0 48 48"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={compact ? 'w-1/2 h-1/2 max-w-6 max-h-6' : 'w-10 h-10'}
          aria-hidden="true"
        >
          <circle cx="24" cy="24" r="13.5" stroke="currentColor" strokeWidth="2.1" />
          <circle cx="24" cy="24" r="9.5" stroke="currentColor" strokeWidth="1.4" strokeDasharray="3 3" />
          <circle cx="20.5" cy="20.5" r="1.6" fill="currentColor" />
          <circle cx="27.5" cy="20.5" r="1.6" fill="currentColor" />
          <circle cx="20.5" cy="27.5" r="1.6" fill="currentColor" />
          <circle cx="27.5" cy="27.5" r="1.6" fill="currentColor" />
        </svg>
      )}

      {variant === 'brand' && (
        <svg
          viewBox="0 0 48 48"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className={compact ? 'w-1/2 h-1/2 max-w-6 max-h-6' : 'w-10 h-10'}
          aria-hidden="true"
        >
          <path
            d="M10 38V21L20 26V21L30 26V13H38V38H10Z"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinejoin="round"
          />
          <path d="M16 32H19M23 32H26M31 32H34" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      )}

      {!compact && (
        <span className="text-[11px] font-bold tracking-tight text-slate-400 dark:text-[#8e918f]">
          {caption}
        </span>
      )}
    </div>
  );
};

export default MediaPlaceholder;
