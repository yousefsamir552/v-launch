/**
 * Platform-aware keyboard shortcut utilities & Windows/Arabic Ctrl+K support.
 */

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.platform || '';
  const ua = navigator.userAgent || '';
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Macintosh|Mac OS X|iPhone|iPad/i.test(ua);
}

export function getQuickSearchShortcutLabel(): string {
  return isMacPlatform() ? '⌘K' : 'Ctrl + K';
}

export function getQuickSearchSecondaryShortcutLabel(): string {
  return isMacPlatform() ? '⌘/' : 'Ctrl + /';
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (target.closest?.('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
    return true;
  }
  return false;
}

export type QuickSearchTriggerKind = 'toggle' | 'open' | null;

/**
 * Detects global Quick Search keyboard triggers across English & Arabic layouts
 * on Windows, Linux, and macOS:
 * - Ctrl+K / Cmd+K (matches physical `e.code === 'KeyK'` + Arabic 'ن' fallback) -> 'toggle'
 * - Ctrl+/ / Cmd+/ (matches `e.code === 'Slash'`, '/', Arabic 'ظ') -> 'toggle'
 * - Bare '/' when focus is NOT in an editable element -> 'open'
 */
export function matchQuickSearchShortcut(e: KeyboardEvent): QuickSearchTriggerKind {
  const hasPrimaryModifier = e.ctrlKey || e.metaKey;
  const lowerKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';

  // Primary: Ctrl+K / Cmd+K (physical KeyK works on Arabic, English, CapsLock, etc.)
  if (hasPrimaryModifier && !e.altKey && !e.shiftKey) {
    if (e.code === 'KeyK' || lowerKey === 'k' || e.key === 'ن') {
      return 'toggle';
    }
    if (e.code === 'Slash' || e.key === '/' || e.key === 'ظ') {
      return 'toggle';
    }
  }

  // Secondary: Bare '/' when not typing in an editable control
  if (!hasPrimaryModifier && !e.altKey && !e.shiftKey && !isEditableTarget(e.target)) {
    if (e.key === '/') {
      return 'open';
    }
  }

  return null;
}
