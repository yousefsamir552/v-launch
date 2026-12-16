/**
 * Dual-resolution media URL helpers & legacy stock placeholder filtering.
 *
 * Invariants:
 * - Original uploaded images (100% untouched resolution) are ALWAYS used for
 *   Zoom / Lightbox, Download, Printshop sharing, and Print sheets.
 * - Card grids & list previews use fast 420px WebP thumbnails (~25-55 KB)
 *   stored alongside originals in Cloudflare R2 (`thumbs/<key>.webp`), with an
 *   automatic backend fallback (`/api/media/image/?key=<key>&variant=thumb`)
 *   that generates + writes back thumbnails on the fly for older R2 images.
 * - Legacy stock placeholder URLs (bearded man on models, flower on accessories)
 *   are treated as empty so they are NEVER fetched or rendered.
 */

import { BASE_URL } from '../api/client';

const STOCK_PLACEHOLDER_PATTERNS = [
  'photo-1521572267360-ee0c2909d518',
  'photo-1579783900882-c0d3dad7b119',
  'images.unsplash.com'
];

const PUBLIC_R2_KEY_RE =
  /^\/((?:models|accessories|fabrics|factories|settings|avatars|hr|model-accessories|purchase-requests|general)\/\d{4}\/\d{2}\/[a-zA-Z0-9._-]+)$/;

/** True when `url` is one of the removed stock placeholder URLs. */
export function isStockPlaceholderUrl(url?: string | null): boolean {
  if (!url) return false;
  const lower = String(url).trim().toLowerCase();
  if (!lower) return false;
  return STOCK_PLACEHOLDER_PATTERNS.some((pat) => lower.includes(pat));
}

/** True when `url` is a real non-empty image URL (not a removed stock placeholder). */
export function hasRealImageUrl(url?: string | null): boolean {
  const clean = String(url || '').trim();
  return Boolean(clean) && !isStockPlaceholderUrl(clean);
}

/** Returns the 100% full original image URL (never a thumbnail, never a stock placeholder). */
export function getOriginalImageUrl(url?: string | null): string {
  const clean = String(url || '').trim();
  if (!clean || isStockPlaceholderUrl(clean)) return '';
  try {
    const parsed = new URL(clean);
    if (parsed.pathname.startsWith('/thumbs/') && parsed.pathname.endsWith('.webp')) {
      const restored = parsed.pathname.slice('/thumbs'.length, -'.webp'.length);
      return `${parsed.origin}${restored}`;
    }
  } catch {
    // relative or data URL
  }
  return clean;
}

/** Extracts the R2 object key from a public R2 image URL when it matches known public folders. */
export function extractPublicR2Key(url?: string | null): { origin: string; key: string } | null {
  const orig = getOriginalImageUrl(url);
  if (!orig || !/^https?:\/\//i.test(orig)) return null;
  try {
    const parsed = new URL(orig);
    const match = PUBLIC_R2_KEY_RE.exec(parsed.pathname);
    if (!match) return null;
    return { origin: parsed.origin, key: match[1] };
  } catch {
    return null;
  }
}

/**
 * Resolves the fast 420px WebP thumbnail URL for card/grid previews while keeping
 * `data:`, `blob:`, and non-matching external URLs intact:
 * - If `explicitThumbUrl` is provided and valid, returns it.
 * - If `originalUrl` is a public R2 image URL, derives `<origin>/thumbs/<key>.webp`
 *   (matching backend `thumb_url_for_image_url`).
 * - If `originalUrl` is a `/api/media/image/?key=...` URL, ensures `variant=thumb`.
 * - Otherwise returns `originalUrl` unchanged.
 */
export function resolveThumbUrl(
  originalUrl?: string | null,
  explicitThumbUrl?: string | null
): string {
  if (explicitThumbUrl && hasRealImageUrl(explicitThumbUrl)) {
    return String(explicitThumbUrl).trim();
  }
  if (!hasRealImageUrl(originalUrl)) return '';
  const raw = String(originalUrl).trim();
  if (raw.startsWith('data:') || raw.startsWith('blob:')) {
    return raw;
  }
  const orig = getOriginalImageUrl(raw);
  const r2 = extractPublicR2Key(orig);
  if (r2) {
    return `${r2.origin}/thumbs/${r2.key}.webp`;
  }
  // Handle relative or absolute backend proxy URLs: /api/media/image/?key=<public_key>
  if (orig.includes('/api/media/image')) {
    try {
      const parsed = new URL(
        orig,
        typeof window !== 'undefined' ? window.location.origin : 'https://localhost'
      );
      const key = (parsed.searchParams.get('key') || '').trim().replace(/^\/+/, '');
      if (key && PUBLIC_R2_KEY_RE.test(`/${key}`)) {
        parsed.searchParams.set('variant', 'thumb');
        return /^https?:\/\//i.test(orig)
          ? parsed.toString()
          : `${parsed.pathname}${parsed.search}`;
      }
    } catch {
      // keep original
    }
  }
  return orig;
}

/**
 * Returns the fast R2 thumbnail URL (`<origin>/thumbs/<key>.webp`) for card previews,
 * falling back to `explicitThumbUrl` or the original URL for non-R2 images.
 */
export function getThumbnailUrl(url?: string | null, explicitThumbUrl?: string | null): string {
  return resolveThumbUrl(url, explicitThumbUrl);
}

/**
 * Backend fallback thumbnail URL for existing R2 images that don't have a sibling
 * thumbnail stored yet. Hitting this endpoint generates the 420px WebP thumbnail
 * on the fly AND writes it back to R2 so future requests hit R2 CDN directly.
 */
export function getThumbnailFallbackUrl(url?: string | null): string {
  const r2 = extractPublicR2Key(url);
  if (!r2) return '';
  return `${BASE_URL}/media/image/?key=${encodeURIComponent(r2.key)}&variant=thumb`;
}
