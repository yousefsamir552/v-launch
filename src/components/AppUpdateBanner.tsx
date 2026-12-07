import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, Sparkles, Clock } from 'lucide-react';

const POLL_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
const VISIBILITY_DEBOUNCE_MS = 60 * 1000; // 60 seconds
const LONG_IDLE_RELOAD_MS = 45 * 60 * 1000; // 45 minutes
const DISMISS_SNOOZE_MS = 15 * 60 * 1000; // 15 minutes
const AUTO_RELOAD_GUARD_KEY = 'joneer_auto_reload_build_id';

const LOCAL_BUILD_ID =
  typeof __APP_BUILD_ID__ === 'string'
    ? __APP_BUILD_ID__.trim()
    : typeof import.meta !== 'undefined' && typeof import.meta.env?.VITE_APP_BUILD_ID === 'string'
      ? import.meta.env.VITE_APP_BUILD_ID.trim()
      : '';

const IS_UPDATE_DETECTOR_ACTIVE = Boolean(
  typeof import.meta !== 'undefined' && import.meta.env?.PROD && LOCAL_BUILD_ID
);

function isVisibleElement(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function hasOpenModalOrDialog(): boolean {
  if (typeof document === 'undefined') return true;
  const candidates = document.querySelectorAll('[role="dialog"], [aria-modal="true"], .fixed.inset-0');
  for (let i = 0; i < candidates.length; i += 1) {
    if (isVisibleElement(candidates[i])) {
      return true;
    }
  }
  return false;
}

function hasFocusedOrDirtyFormField(dirtyElements: Set<HTMLElement>): boolean {
  if (typeof document === 'undefined') return true;

  // 1) Check currently focused editable element
  const active = document.activeElement as HTMLElement | null;
  if (active) {
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable) {
      return true;
    }
  }

  // 2) Check tracked dirty inputs/textareas/selects still mounted in DOM
  for (const el of Array.from(dirtyElements)) {
    if (!el.isConnected) {
      dirtyElements.delete(el);
      continue;
    }
    return true;
  }

  // 3) Defensive scan of mounted textareas and text-like inputs with unsaved edits
  const fields = document.querySelectorAll('textarea, input');
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i];
    if (field instanceof HTMLTextAreaElement) {
      if (field.value !== field.defaultValue && field.value.trim().length > 0) {
        return true;
      }
    } else if (field instanceof HTMLInputElement) {
      const type = (field.type || 'text').toLowerCase();
      if (
        type === 'hidden' ||
        type === 'button' ||
        type === 'submit' ||
        type === 'reset' ||
        type === 'checkbox' ||
        type === 'radio' ||
        type === 'file'
      ) {
        continue;
      }
      if (field.value !== field.defaultValue && field.value.trim().length > 0) {
        return true;
      }
    }
  }

  return false;
}

async function reloadWithFreshCache(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const cacheKeys = await window.caches.keys();
      await Promise.all(cacheKeys.map((key) => window.caches.delete(key)));
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.update().catch(() => undefined)));
    }
  } catch {
    // Never block reload if Cache Storage or SW API fails
  }
  window.location.reload();
}

/**
 * Automatic Frontend New-Version Detector (`/version.json` on Vercel CDN).
 *
 * - Zero Neon / Render load: fetches only static `/version.json` with `cache: 'no-store'`.
 * - Active only in production builds where `__APP_BUILD_ID__` is defined.
 * - Case A: Quietly reloads after >= 45m idle tab return ONLY when no modal is open
 *   and no form input is focused or dirty.
 * - Case B: Shows a sleek, non-intrusive top-layer banner (z-[9995]) with manual
 *   "تحديث الآن" and 15-minute snooze "لاحقاً".
 */
export const AppUpdateBanner: React.FC = () => {
  const [availableBuildId, setAvailableBuildId] = useState<string | null>(null);
  const [dismissedUntil, setDismissedUntil] = useState<number>(0);
  const [isReloading, setIsReloading] = useState<boolean>(false);

  const hiddenSinceRef = useRef<number | null>(
    typeof document !== 'undefined' && document.hidden ? Date.now() : null
  );
  const lastCheckAtRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const availableBuildIdRef = useRef<string | null>(null);
  const dirtyFieldsRef = useRef<Set<HTMLElement>>(new Set());
  const snoozeTimerRef = useRef<number | null>(null);

  availableBuildIdRef.current = availableBuildId;

  useEffect(() => {
    if (!IS_UPDATE_DETECTOR_ACTIVE) return;

    const dirtySet = dirtyFieldsRef.current;

    const onFieldEdited = (event: Event) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        dirtySet.add(target);
      }
    };

    const onFormSubmittedOrReset = (event: Event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      for (const el of Array.from(dirtySet)) {
        if (!el.isConnected || form.contains(el)) {
          dirtySet.delete(el);
        }
      }
    };

    document.addEventListener('input', onFieldEdited, true);
    document.addEventListener('change', onFieldEdited, true);
    document.addEventListener('submit', onFormSubmittedOrReset, true);
    document.addEventListener('reset', onFormSubmittedOrReset, true);

    const tryQuietReload = (remoteBuildId: string, idleDurationMs: number): boolean => {
      if (idleDurationMs < LONG_IDLE_RELOAD_MS) return false;
      if (hasOpenModalOrDialog()) return false;
      if (hasFocusedOrDirtyFormField(dirtySet)) return false;

      // Infinite-reload guard: never auto-reload more than once for the same buildId per tab session.
      try {
        if (window.sessionStorage.getItem(AUTO_RELOAD_GUARD_KEY) === remoteBuildId) {
          return false;
        }
        window.sessionStorage.setItem(AUTO_RELOAD_GUARD_KEY, remoteBuildId);
      } catch {
        // Ignore sessionStorage errors
      }

      void reloadWithFreshCache();
      return true;
    };

    const checkVersion = async (idleDurationMs: number) => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      lastCheckAtRef.current = Date.now();

      try {
        const res = await fetch(`/version.json?t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' }
        });
        if (!res.ok) return;
        const contentType = res.headers.get('content-type') || '';
        if (contentType && !contentType.includes('json') && !contentType.includes('text/plain')) {
          return;
        }
        const data = (await res.json()) as { buildId?: unknown; builtAt?: unknown } | null;
        const remoteBuildId =
          data && typeof data.buildId === 'string' ? data.buildId.trim() : '';
        if (!remoteBuildId || remoteBuildId === LOCAL_BUILD_ID) {
          return;
        }

        if (tryQuietReload(remoteBuildId, idleDurationMs)) {
          return;
        }

        setAvailableBuildId(remoteBuildId);
      } catch {
        // Silently ignore transient network/offline errors
      } finally {
        inFlightRef.current = false;
      }
    };

    const intervalId = window.setInterval(() => {
      if (document.hidden) return;
      void checkVersion(0);
    }, POLL_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.hidden) {
        hiddenSinceRef.current = Date.now();
        return;
      }

      const idleDurationMs = hiddenSinceRef.current
        ? Date.now() - hiddenSinceRef.current
        : 0;
      hiddenSinceRef.current = null;

      // If a newer build was already detected earlier and the user was idle >= 45m,
      // check immediately whether we can perform a safe quiet reload.
      if (
        availableBuildIdRef.current &&
        tryQuietReload(availableBuildIdRef.current, idleDurationMs)
      ) {
        return;
      }

      if (Date.now() - lastCheckAtRef.current >= VISIBILITY_DEBOUNCE_MS) {
        void checkVersion(idleDurationMs);
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('input', onFieldEdited, true);
      document.removeEventListener('change', onFieldEdited, true);
      document.removeEventListener('submit', onFormSubmittedOrReset, true);
      document.removeEventListener('reset', onFormSubmittedOrReset, true);
      if (snoozeTimerRef.current !== null) {
        window.clearTimeout(snoozeTimerRef.current);
      }
    };
  }, []);

  if (!IS_UPDATE_DETECTOR_ACTIVE || !availableBuildId) return null;
  if (dismissedUntil > Date.now()) return null;

  const handleReloadNow = () => {
    if (isReloading) return;
    setIsReloading(true);
    void reloadWithFreshCache();
  };

  const handleDismissLater = () => {
    const until = Date.now() + DISMISS_SNOOZE_MS;
    setDismissedUntil(until);
    if (snoozeTimerRef.current !== null) {
      window.clearTimeout(snoozeTimerRef.current);
    }
    snoozeTimerRef.current = window.setTimeout(() => {
      setDismissedUntil(0);
    }, DISMISS_SNOOZE_MS + 200);
  };

  const banner = (
    <div
      className="no-print fixed top-4 left-1/2 -translate-x-1/2 z-[9995] w-[calc(100vw-1.5rem)] max-w-xl pointer-events-none px-1"
      role="status"
      aria-live="polite"
      dir="rtl"
    >
      <div className="pointer-events-auto w-full flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-white dark:bg-[#1e1f20] border border-indigo-200/90 dark:border-[#8ab4f8]/40 text-slate-900 dark:text-[#e3e3e3] shadow-2xl ring-1 ring-black/5 dark:ring-white/10 animate-in fade-in slide-in-from-top-3 duration-200">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-[#8ab4f8]/15 border border-indigo-200/80 dark:border-[#8ab4f8]/30 text-indigo-600 dark:text-[#8ab4f8] flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <p className="font-bold text-xs sm:text-sm leading-relaxed text-slate-900 dark:text-[#e3e3e3]">
            يتوفر تحديث جديد للنظام بميزات وتحسينات جديدة
          </p>
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDismissLater}
            disabled={isReloading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 dark:bg-[#28292c] hover:bg-slate-200 dark:hover:bg-[#333539] text-slate-700 dark:text-[#c4c7c5] border border-slate-200/80 dark:border-[#3c4043] transition cursor-pointer disabled:opacity-60"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>لاحقاً</span>
          </button>
          <button
            type="button"
            onClick={handleReloadNow}
            disabled={isReloading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-black bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition cursor-pointer disabled:opacity-75"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isReloading ? 'animate-spin' : ''}`} />
            <span>{isReloading ? 'جاري التحديث...' : 'تحديث الآن'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(banner, document.body);
  }
  return banner;
};
