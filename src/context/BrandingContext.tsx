import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api/client';
import {
  PublicBranding,
  applyBrandingToDocument,
  getCachedBranding,
  isValidLogoImageUrl,
  saveCachedBranding
} from '../utils/brandingCache';
import type { GlobalSiteSettings } from '../types';

export type { PublicBranding };

interface BrandingUpdatePayload extends Partial<PublicBranding> {
  footer_title?: string;
  copyright_text?: string;
}

interface BrandingContextValue {
  branding: PublicBranding;
  loading: boolean;
  refreshBranding: () => Promise<PublicBranding>;
  updateBranding: (patch: BrandingUpdatePayload) => Promise<PublicBranding>;
  uploadBrandingLogo: (file: File, variant?: 'light' | 'dark') => Promise<PublicBranding>;
  removeBrandingLogo: (variant?: 'light' | 'dark') => Promise<PublicBranding>;
  syncBrandingFromGlobalSettings: (settings?: Partial<GlobalSiteSettings> | null) => void;
}

const BrandingContext = createContext<BrandingContextValue | null>(null);

export const BrandingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [branding, setBranding] = useState<PublicBranding>(() => getCachedBranding());
  const [loading, setLoading] = useState<boolean>(true);

  const commitBranding = useCallback((next: Partial<PublicBranding>): PublicBranding => {
    const saved = saveCachedBranding(next);
    setBranding(saved);
    return saved;
  }, []);

  const refreshBranding = useCallback(async (): Promise<PublicBranding> => {
    try {
      const data = await api.getPublicBranding();
      if (data && typeof data === 'object') {
        return commitBranding(data);
      }
    } catch {
      // Keep cached/fallback branding if backend is momentarily unreachable
    } finally {
      setLoading(false);
    }
    return getCachedBranding();
  }, [commitBranding]);

  useEffect(() => {
    applyBrandingToDocument(branding);
  }, [branding]);

  useEffect(() => {
    void refreshBranding();
  }, [refreshBranding]);

  const updateBranding = useCallback(
    async (patch: BrandingUpdatePayload): Promise<PublicBranding> => {
      const updated = await api.updateBranding(patch);
      return commitBranding(updated);
    },
    [commitBranding]
  );

  const uploadBrandingLogo = useCallback(
    async (file: File, variant: 'light' | 'dark' = 'light'): Promise<PublicBranding> => {
      const updated = await api.uploadBrandingLogo(file, variant);
      return commitBranding(updated);
    },
    [commitBranding]
  );

  const removeBrandingLogo = useCallback(
    async (variant: 'light' | 'dark' = 'light'): Promise<PublicBranding> => {
      const updated = await api.deleteBrandingLogo(variant);
      return commitBranding(updated);
    },
    [commitBranding]
  );

  const syncBrandingFromGlobalSettings = useCallback(
    (settings?: Partial<GlobalSiteSettings> | null) => {
      if (!settings) return;
      const lightCandidate =
        (settings.company_logo_light_url && isValidLogoImageUrl(settings.company_logo_light_url)
          ? settings.company_logo_light_url
          : '') ||
        (settings.company_logo_url && isValidLogoImageUrl(settings.company_logo_url)
          ? settings.company_logo_url
          : '') ||
        (settings.logo && isValidLogoImageUrl(settings.logo) ? settings.logo : '');
      const darkCandidate =
        settings.company_logo_dark_url && isValidLogoImageUrl(settings.company_logo_dark_url)
          ? settings.company_logo_dark_url
          : '';
      const nameCandidate =
        String(settings.company_name || '').trim() ||
        String(settings.site_name || '').trim();
      if (
        !nameCandidate &&
        !lightCandidate &&
        !darkCandidate &&
        !settings.company_subtitle &&
        !settings.company_phone &&
        !settings.company_address
      ) {
        return;
      }
      commitBranding({
        ...(nameCandidate ? { company_name: nameCandidate } : {}),
        company_subtitle: String(settings.company_subtitle ?? '').trim(),
        company_logo_url: lightCandidate || darkCandidate,
        company_logo_light_url: lightCandidate || darkCandidate,
        company_logo_dark_url: darkCandidate || lightCandidate,
        company_phone: String(settings.company_phone ?? '').trim(),
        company_address: String(settings.company_address ?? '').trim()
      });
    },
    [commitBranding]
  );

  return (
    <BrandingContext.Provider
      value={{
        branding,
        loading,
        refreshBranding,
        updateBranding,
        uploadBrandingLogo,
        removeBrandingLogo,
        syncBrandingFromGlobalSettings
      }}
    >
      {children}
    </BrandingContext.Provider>
  );
};

export const useBranding = (): BrandingContextValue => {
  const ctx = useContext(BrandingContext);
  if (!ctx) {
    throw new Error('useBranding must be used within a BrandingProvider');
  }
  return ctx;
};
