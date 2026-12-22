import React, { useEffect, useState } from 'react';
import { BASE_URL } from '../../api/client';
import { resolveChatMediaUrl } from '../../utils/chatMedia';

export interface ChatAuthImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  onClick?: React.MouseEventHandler<HTMLImageElement>;
  loading?: 'lazy' | 'eager';
}

function isAuthProtectedChatMediaUrl(resolvedUrl: string): boolean {
  if (!resolvedUrl) return false;
  const cleanBase = BASE_URL.replace(/\/+$/, '');
  return (
    resolvedUrl.startsWith('/api/chat/local-media/') ||
    resolvedUrl.startsWith(`${cleanBase}/chat/local-media/`) ||
    resolvedUrl.includes('/api/chat/local-media/') ||
    resolvedUrl.startsWith('/api/tasks/local-media/') ||
    resolvedUrl.startsWith(`${cleanBase}/tasks/local-media/`) ||
    resolvedUrl.includes('/api/tasks/local-media/')
  );
}

/**
 * Renders chat images cleanly across both S3/R2 public URLs and auth-protected
 * local storage endpoints (`/api/chat/local-media/...`):
 * - For `/api/chat/local-media/...`, fetches with `Authorization` + `X-Auth-Token`
 *   headers into an object `Blob` URL and revokes it cleanly on unmount.
 * - For standard URLs (`https://...`, `/media/...`, `blob:`, `data:`), renders
 *   a normal `<img>` with zero extra overhead.
 */
export const ChatAuthImage: React.FC<ChatAuthImageProps> = ({
  src,
  alt,
  className,
  onClick,
  loading = 'lazy'
}) => {
  const resolved = resolveChatMediaUrl(src);
  const needsAuth = isAuthProtectedChatMediaUrl(resolved);
  const [effectiveUrl, setEffectiveUrl] = useState<string>(() => (needsAuth ? '' : resolved));

  useEffect(() => {
    if (!resolved) {
      setEffectiveUrl('');
      return;
    }
    if (!needsAuth) {
      setEffectiveUrl(resolved);
      return;
    }

    let cancelled = false;
    let blobUrl = '';
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const token =
      typeof window !== 'undefined' ? localStorage.getItem('factory_erp_auth_token') || '' : '';

    setEffectiveUrl('');

    fetch(resolved, {
      headers: token ? { Authorization: `Bearer ${token}`, 'X-Auth-Token': token } : {},
      signal: controller?.signal
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        blobUrl = URL.createObjectURL(blob);
        setEffectiveUrl(blobUrl);
      })
      .catch(() => {
        if (!cancelled) setEffectiveUrl('');
      });

    return () => {
      cancelled = true;
      controller?.abort();
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [resolved, needsAuth]);

  if (!effectiveUrl) {
    return null;
  }

  return (
    <img
      src={effectiveUrl}
      alt={alt}
      className={className}
      onClick={onClick}
      loading={loading}
    />
  );
};
