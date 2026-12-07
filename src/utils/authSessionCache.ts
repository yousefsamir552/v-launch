import type { CustomRole, RolePermissions, User } from '../types';

/**
 * Instant Permissions Boot Cache (`joneer_perm_cache_v1`).
 *
 * Strictly a UI layout-continuity cache for the first ~2 seconds of cold boot
 * before `/api/state/` resolves. Every API endpoint and `/api/state/` remain
 * the sole authoritative source of truth and immediately overwrite this cache.
 */

export const AUTH_PERM_CACHE_KEY = 'joneer_perm_cache_v1';
export const AUTH_PERM_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface CachedProfileSnapshot {
  id: string;
  username: string;
  real_name: string;
  role: string;
  role_id?: string;
  rank_level?: number;
  avatar?: string;
  ui_preferences?: User['ui_preferences'];
  delegatable_permissions?: string[];
}

export interface CachedPermissionsPayload {
  profileSnapshot: CachedProfileSnapshot;
  permissions: Partial<RolePermissions> & Record<string, any>;
  roleSnapshot?: CustomRole | null;
  isSudo: boolean;
}

export interface CachedPermissionsEntry extends CachedPermissionsPayload {
  userKey: string;
  cachedAt: number;
}

/**
 * Lightweight non-reversible FNV-1a 32-bit fingerprint so raw auth tokens
 * are never duplicated into the permissions cache entry.
 */
function fingerprintToken(token: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Derives a stable, collision-resistant cache key bound to BOTH the user ID
 * and the current session token fingerprint.
 */
export function buildAuthSessionUserKey(
  userId?: string | null,
  token?: string | null
): string {
  const cleanId = String(userId || '').trim();
  const cleanToken = String(token || '').trim();
  if (!cleanId || !cleanToken) return '';
  return `${cleanId}:${fingerprintToken(cleanToken)}`;
}

export function clearCachedPermissions(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(AUTH_PERM_CACHE_KEY);
    }
  } catch {
    // Ignore storage errors (private browsing / restricted storage)
  }
}

export function readCachedPermissions(userKey: string): CachedPermissionsEntry | null {
  if (!userKey) return null;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(AUTH_PERM_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedPermissionsEntry> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.userKey !== 'string' ||
      typeof parsed.cachedAt !== 'number' ||
      !Number.isFinite(parsed.cachedAt) ||
      !parsed.permissions ||
      typeof parsed.permissions !== 'object' ||
      !parsed.profileSnapshot ||
      typeof parsed.profileSnapshot !== 'object'
    ) {
      clearCachedPermissions();
      return null;
    }

    // Strict user/session key match — never leak another user's cached permissions.
    if (parsed.userKey !== userKey) {
      return null;
    }

    const ageMs = Date.now() - parsed.cachedAt;
    if (ageMs > AUTH_PERM_CACHE_TTL_MS || ageMs < -60_000) {
      clearCachedPermissions();
      return null;
    }

    return {
      userKey: parsed.userKey,
      profileSnapshot: parsed.profileSnapshot,
      permissions: parsed.permissions,
      roleSnapshot: parsed.roleSnapshot ?? null,
      isSudo: Boolean(parsed.isSudo),
      cachedAt: parsed.cachedAt
    };
  } catch {
    clearCachedPermissions();
    return null;
  }
}

export function writeCachedPermissions(
  userKey: string,
  data: CachedPermissionsPayload
): void {
  if (!userKey) return;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const entry: CachedPermissionsEntry = {
      userKey,
      profileSnapshot: data.profileSnapshot,
      permissions: data.permissions || {},
      roleSnapshot: data.roleSnapshot ?? null,
      isSudo: Boolean(data.isSudo),
      cachedAt: Date.now()
    };
    window.localStorage.setItem(AUTH_PERM_CACHE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore quota / storage errors
  }
}
