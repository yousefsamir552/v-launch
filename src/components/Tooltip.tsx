import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type TooltipPlacement = 'top' | 'bottom' | 'left' | 'right';

interface TooltipProps {
  label: string;
  placement?: TooltipPlacement;
  delayMs?: number;
  className?: string;
  children: React.ReactNode;
}

export const Tooltip: React.FC<TooltipProps> = ({
  label,
  placement = 'top',
  delayMs = 160,
  className = 'inline-flex',
  children
}) => {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  const computeCoords = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const gap = 8;
    let top = rect.top - gap;
    let left = rect.left + rect.width / 2;
    if (placement === 'bottom') {
      top = rect.bottom + gap;
      left = rect.left + rect.width / 2;
    } else if (placement === 'right') {
      top = rect.top + rect.height / 2;
      left = rect.right + gap;
    } else if (placement === 'left') {
      top = rect.top + rect.height / 2;
      left = rect.left - gap;
    }
    // Keep tooltip comfortably within viewport bounds horizontally
    const margin = 12;
    if (placement === 'top' || placement === 'bottom') {
      left = Math.max(margin + 40, Math.min(window.innerWidth - margin - 40, left));
    }
    setCoords({ top, left });
  }, [placement]);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleOpen = () => {
    if (!label) return;
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      computeCoords();
      setVisible(true);
    }, delayMs);
  };

  const handleClose = () => {
    clearTimer();
    setVisible(false);
  };

  useEffect(() => {
    return () => clearTimer();
  }, []);

  const transformClass =
    placement === 'top'
      ? '-translate-x-1/2 -translate-y-full'
      : placement === 'bottom'
      ? '-translate-x-1/2'
      : placement === 'right'
      ? '-translate-y-1/2'
      : '-translate-x-full -translate-y-1/2';

  return (
    <>
      <span
        ref={triggerRef}
        className={className}
        onMouseEnter={handleOpen}
        onMouseLeave={handleClose}
        onFocus={handleOpen}
        onBlur={handleClose}
        onMouseDown={handleClose}
      >
        {children}
      </span>
      {visible &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="tooltip"
            style={{ top: coords.top, left: coords.left }}
            className={`no-print fixed z-[90] pointer-events-none px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-[#28292c] text-white dark:text-[#e3e3e3] border border-slate-700/70 dark:border-[#3c4043] text-[11px] font-bold shadow-lg whitespace-nowrap transition-opacity duration-150 ${transformClass}`}
          >
            {label}
          </div>,
          document.body
        )}
    </>
  );
};
