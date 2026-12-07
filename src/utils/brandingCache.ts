/**
 * White-Label Factory Branding Cache & Document Synchronizer.
 *
 * Keeps a lightweight copy of public branding in localStorage (`factory_erp_branding_cache`)
 * and in-memory so:
 *  - Page reloads have ZERO flash of "Joneer" before GET /api/branding/ resolves.
 *  - Standalone A4 print helpers (`printShared.ts`, invoices, statements, payroll, etc.)
 *    always resolve the live factory name, subtitle, logo, phone, and address.
 */

export interface PublicBranding {
  company_name: string;
  company_subtitle: string;
  company_logo_url: string;
  company_logo_light_url: string;
  company_logo_dark_url: string;
  company_phone: string;
  company_address: string;
}

export const BRANDING_STORAGE_KEY = 'factory_erp_branding_cache';

export const DEFAULT_PUBLIC_BRANDING: PublicBranding = {
  company_name: 'Joneer',
  company_subtitle: '',
  company_logo_url: '',
  company_logo_light_url: '',
  company_logo_dark_url: '',
  company_phone: '',
  company_address: ''
};

let memoryBranding: PublicBranding | null = null;

export const isValidLogoImageUrl = (raw?: string | null): boolean => {
  const val = String(raw || '').trim();
  if (!val) return false;
  return (
    val.startsWith('http://') ||
    val.startsWith('https://') ||
    val.startsWith('data:image/') ||
    (val.startsWith('/') && !val.startsWith('//') && val.length > 1)
  );
};

export const normalizePublicBranding = (raw?: Partial<PublicBranding> | null): PublicBranding => {
  const src = raw && typeof raw === 'object' ? raw : {};
  const company_name = String(src.company_name || '').trim() || DEFAULT_PUBLIC_BRANDING.company_name;
  const company_subtitle = String(src.company_subtitle || '').trim();
  const rawLight = String(src.company_logo_light_url ?? src.company_logo_url ?? '').trim();
  const rawDark = String(src.company_logo_dark_url ?? '').trim();
  const validLight = isValidLogoImageUrl(rawLight) ? rawLight : '';
  const validDark = isValidLogoImageUrl(rawDark) ? rawDark : '';
  const company_logo_light_url = validLight || validDark;
  const company_logo_dark_url = validDark || validLight;
  const company_logo_url = company_logo_light_url;
  const company_phone = String(src.company_phone || '').trim();
  const company_address = String(src.company_address || '').trim();
  return {
    company_name,
    company_subtitle,
    company_logo_url,
    company_logo_light_url,
    company_logo_dark_url,
    company_phone,
    company_address
  };
};

/** Returns the appropriate factory logo URL for the current UI theme with automatic single-logo fallback. */
export const getThemeLogoUrl = (branding: Partial<PublicBranding> | null | undefined, isDark: boolean): string => {
  if (!branding) return '';
  const light = isValidLogoImageUrl(branding.company_logo_light_url)
    ? String(branding.company_logo_light_url).trim()
    : isValidLogoImageUrl(branding.company_logo_url)
      ? String(branding.company_logo_url).trim()
      : '';
  const dark = isValidLogoImageUrl(branding.company_logo_dark_url)
    ? String(branding.company_logo_dark_url).trim()
    : '';
  return isDark ? dark || light : light || dark;
};

export const getCachedBranding = (): PublicBranding => {
  if (memoryBranding) return memoryBranding;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(BRANDING_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        memoryBranding = normalizePublicBranding(parsed);
        return memoryBranding;
      }
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_PUBLIC_BRANDING };
};

export const saveCachedBranding = (partial: Partial<PublicBranding>): PublicBranding => {
  const merged = normalizePublicBranding({
    ...getCachedBranding(),
    ...partial
  });
  memoryBranding = merged;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(BRANDING_STORAGE_KEY, JSON.stringify(merged));
    }
  } catch {
    // ignore storage errors
  }
  return merged;
};

export const applyBrandingToDocument = (branding: PublicBranding): void => {
  if (typeof document === 'undefined') return;
  const title = (branding.company_name || '').trim() || DEFAULT_PUBLIC_BRANDING.company_name;
  document.title = title;

  const iconHref = isValidLogoImageUrl(branding.company_logo_url)
    ? branding.company_logo_url
    : '/icons/icon-192.png';

  const upsertLink = (rel: string, href: string) => {
    let el = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
    if (!el) {
      el = document.createElement('link');
      el.rel = rel;
      document.head.appendChild(el);
    }
    el.href = href;
  };

  upsertLink('icon', iconHref);
  upsertLink('apple-touch-icon', iconHref);

  let appleTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  if (!appleTitle) {
    appleTitle = document.createElement('meta');
    appleTitle.name = 'apple-mobile-web-app-title';
    document.head.appendChild(appleTitle);
  }
  appleTitle.content = title;
};
