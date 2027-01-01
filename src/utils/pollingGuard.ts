/**
 * Centralized polling guard & visibility-aware adaptive scheduler.
 *
 * Guarantees:
 * 1. Never allows overlapping in-flight requests for the same endpoint (`inFlight`).
 * 2. Enforces a strict minimum cooldown (`minCooldownMs`) so re-renders, remounts,
 *    or rapid visibility/focus toggles can NEVER trigger a polling storm.
 * 3. Supports two visibility policies:
 *    - Background-throttled (`pauseWhenHidden: false`): e.g. 60s active / 120s hidden
 *      (keeps notification & chat sounds working in background tabs with minimal load).
 *    - Pause-when-hidden (`pauseWhenHidden: true`): e.g. 75-90s active / completely
 *      stopped while `document.hidden === true`.
 *    - On `visibilitychange` -> visible: performs at most ONE immediate refresh if
 *      at least `visibilityCooldownMs` (>= 10s) has elapsed since the last attempt.
 */

export interface GuardedRunnerOptions {
  /** Minimum milliseconds between automatic (non-forced) invocations. */
  minCooldownMs: number;
  /** Async function that executes the actual network fetch. */
  task: () => Promise<void>;
}

export interface GuardedRunner {
  run: (options?: { force?: boolean }) => Promise<void>;
  getLastAttemptAt: () => number;
  reset: () => void;
}

export function createGuardedRunner(options: GuardedRunnerOptions): GuardedRunner {
  let inFlight: Promise<void> | null = null;
  let lastAttemptAt = 0;

  const run = async (runOpts?: { force?: boolean }): Promise<void> => {
    const force = Boolean(runOpts?.force);
    const now = Date.now();

    if (inFlight) {
      return inFlight;
    }

    if (!force && lastAttemptAt > 0 && now - lastAttemptAt < options.minCooldownMs) {
      return;
    }

    lastAttemptAt = now;
    const promise = (async () => {
      try {
        await options.task();
      } finally {
        inFlight = null;
      }
    })();
    inFlight = promise;
    return promise;
  };

  return {
    run,
    getLastAttemptAt: () => lastAttemptAt,
    reset: () => {
      lastAttemptAt = 0;
    }
  };
}

export interface AdaptivePollOptions {
  /** Active tab polling interval in milliseconds. */
  activeIntervalMs: number;
  /** Background tab polling interval in milliseconds (ignored when pauseWhenHidden is true). */
  backgroundIntervalMs?: number;
  /** If true, polling stops completely while `document.hidden === true`. */
  pauseWhenHidden: boolean;
  /** Minimum cooldown (ms) before triggering an immediate refresh on tab return. */
  visibilityCooldownMs: number;
  /** Whether to trigger an initial poll immediately on start (respecting hidden policy). */
  runImmediately?: boolean;
  /** Guarded runner executing the poll. */
  runner: GuardedRunner;
}

/**
 * Starts a self-scheduling visibility-aware polling loop and returns a cleanup function.
 */
export function startAdaptivePoll(options: AdaptivePollOptions): () => void {
  const {
    activeIntervalMs,
    backgroundIntervalMs = activeIntervalMs,
    pauseWhenHidden,
    visibilityCooldownMs,
    runImmediately = true,
    runner
  } = options;

  let cancelled = false;
  let timerId: number | null = null;

  const clearTimer = () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const isHidden = () => typeof document !== 'undefined' && Boolean(document.hidden);

  const scheduleNext = (overrideDelayMs?: number) => {
    if (cancelled) return;
    clearTimer();

    const hidden = isHidden();
    if (hidden && pauseWhenHidden) {
      return;
    }

    const baseInterval = hidden ? backgroundIntervalMs : activeIntervalMs;
    const delayMs = Math.max(1000, overrideDelayMs ?? baseInterval);

    timerId = window.setTimeout(async () => {
      timerId = null;
      if (cancelled) return;
      if (isHidden() && pauseWhenHidden) {
        return;
      }
      await runner.run({ force: false });
      scheduleNext();
    }, delayMs);
  };

  const handleVisibilityChange = () => {
    if (cancelled) return;
    const hidden = isHidden();
    const lastAt = runner.getLastAttemptAt();
    const elapsed = lastAt > 0 ? Date.now() - lastAt : Number.POSITIVE_INFINITY;

    if (!hidden) {
      clearTimer();
      if (elapsed >= visibilityCooldownMs) {
        void runner.run({ force: false }).finally(() => {
          scheduleNext();
        });
      } else {
        const remaining = Math.max(1000, activeIntervalMs - elapsed);
        scheduleNext(remaining);
      }
      return;
    }

    // Tab moved to background
    clearTimer();
    if (pauseWhenHidden) {
      return;
    }
    const remainingBg =
      elapsed >= backgroundIntervalMs
        ? backgroundIntervalMs
        : Math.max(visibilityCooldownMs, backgroundIntervalMs - elapsed);
    scheduleNext(remainingBg);
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  if (runImmediately && !(isHidden() && pauseWhenHidden)) {
    void runner.run({ force: false }).finally(() => {
      scheduleNext();
    });
  } else {
    scheduleNext();
  }

  return () => {
    cancelled = true;
    clearTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
  };
}
