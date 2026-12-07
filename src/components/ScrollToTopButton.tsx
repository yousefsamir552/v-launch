import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';

interface ScrollToTopButtonProps {
  /** Threshold in pixels before showing the floating button */
  threshold?: number;
  /** Optional key (e.g. active tab) to re-evaluate scroll visibility on navigation */
  resetKey?: string;
}

const isInsideModalOverlay = (el: HTMLElement): boolean => {
  return Boolean(
    el.closest('[role="dialog"], [aria-modal="true"], .fixed.inset-0')
  );
};

const isPrimaryScrollableContainer = (el: HTMLElement): boolean => {
  if (el === document.documentElement || el === document.body) return false;
  if (isInsideModalOverlay(el)) return false;
  if (el.tagName === 'MAIN') return true;
  if (el.scrollHeight <= el.clientHeight + 20) return false;
  // Ignore small tables, dropdowns, and compact inner panels
  return el.clientHeight >= window.innerHeight * 0.45;
};

export const ScrollToTopButton: React.FC<ScrollToTopButtonProps> = ({
  threshold = 300,
  resetKey
}) => {
  const [visible, setVisible] = useState(false);
  const activeContainerRef = useRef<HTMLElement | null>(null);

  const evaluateVisibility = useCallback(() => {
    const winScroll =
      window.scrollY ||
      document.documentElement.scrollTop ||
      document.body.scrollTop ||
      0;
    const mainEl = document.querySelector<HTMLElement>('main');
    const mainScroll = mainEl ? mainEl.scrollTop : 0;
    const trackedEl = activeContainerRef.current;
    const trackedScroll =
      trackedEl && document.body.contains(trackedEl) ? trackedEl.scrollTop : 0;

    if (trackedEl && !document.body.contains(trackedEl)) {
      activeContainerRef.current = null;
    }

    setVisible(Math.max(winScroll, mainScroll, trackedScroll) > threshold);
  }, [threshold]);

  useEffect(() => {
    const handleWindowScroll = () => {
      evaluateVisibility();
    };

    const handleCapturedScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof HTMLElement && isPrimaryScrollableContainer(target)) {
        activeContainerRef.current = target;
        evaluateVisibility();
      }
    };

    evaluateVisibility();
    window.addEventListener('scroll', handleWindowScroll, { passive: true });
    window.addEventListener('resize', handleWindowScroll, { passive: true });
    document.addEventListener('scroll', handleCapturedScroll, {
      capture: true,
      passive: true
    });

    return () => {
      window.removeEventListener('scroll', handleWindowScroll);
      window.removeEventListener('resize', handleWindowScroll);
      document.removeEventListener('scroll', handleCapturedScroll, true);
    };
  }, [evaluateVisibility]);

  useEffect(() => {
    activeContainerRef.current = null;
    evaluateVisibility();
  }, [resetKey, evaluateVisibility]);

  const handleScrollToTop = () => {
    try {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      window.scrollTo(0, 0);
    }

    const mainEl = document.querySelector<HTMLElement>('main');
    if (mainEl && mainEl.scrollTop > 0) {
      try {
        mainEl.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {
        mainEl.scrollTop = 0;
      }
    }

    const trackedEl = activeContainerRef.current;
    if (trackedEl && trackedEl !== mainEl && document.body.contains(trackedEl) && trackedEl.scrollTop > 0) {
      try {
        trackedEl.scrollTo({ top: 0, behavior: 'smooth' });
      } catch {
        trackedEl.scrollTop = 0;
      }
    }
  };

  return (
    <div
      className={`no-print fixed bottom-5 right-5 z-40 transition-all duration-200 ease-out ${
        visible
          ? 'opacity-100 scale-100 translate-y-0 pointer-events-auto'
          : 'opacity-0 scale-75 translate-y-3 pointer-events-none'
      }`}
      style={{
        bottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))',
        right: 'calc(1.25rem + env(safe-area-inset-right, 0px))'
      }}
    >
      <div className="relative group">
        <button
          type="button"
          onClick={handleScrollToTop}
          title="العودة للأعلى"
          aria-label="العودة للأعلى"
          tabIndex={visible ? 0 : -1}
          className="w-11 h-11 rounded-full flex items-center justify-center bg-white/95 dark:bg-[#28292c]/95 text-slate-700 dark:text-[#8ab4f8] border border-slate-200/90 dark:border-[#3c4043] shadow-lg hover:shadow-xl hover:bg-indigo-600 hover:text-white hover:border-indigo-600 dark:hover:bg-[#1a73e8] dark:hover:text-white dark:hover:border-[#1a73e8] active:scale-95 transition-all duration-150 cursor-pointer backdrop-blur-xs"
        >
          <ArrowUp className="w-5 h-5" />
        </button>

        {/* Subtle Hover Tooltip */}
        <span
          role="tooltip"
          className="pointer-events-none hidden sm:block absolute bottom-full right-0 mb-2 px-2.5 py-1 rounded-lg bg-slate-900 dark:bg-[#1e1f20] text-white dark:text-[#e3e3e3] border border-slate-700/60 dark:border-[#3c4043] text-[11px] font-bold whitespace-nowrap shadow-md opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-150"
        >
          العودة للأعلى
        </span>
      </div>
    </div>
  );
};

export default ScrollToTopButton;
