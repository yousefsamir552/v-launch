import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api/client';
import { useApp } from './AppContext';
import type { CustomUiIconItem, CustomUiIconsMap } from '../types';

interface CustomIconsContextValue {
  icons: CustomUiIconsMap;
  isLoading: boolean;
  refreshIcons: () => Promise<void>;
  uploadIcon: (
    iconKey: string,
    file: File,
    useCurrentColor?: boolean
  ) => Promise<CustomUiIconItem & { icon_key: string }>;
  resetIcon: (iconKey: string) => Promise<void>;
  resetAllIcons: () => Promise<number>;
}

const CustomIconsContext = createContext<CustomIconsContextValue | null>(null);

export const CustomIconsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { currentUser } = useApp();
  const [icons, setIcons] = useState<CustomUiIconsMap>({});
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const refreshIcons = useCallback(async () => {
    if (!currentUser?.id) {
      setIcons({});
      return;
    }
    setIsLoading(true);
    try {
      const res = await api.getCustomIcons();
      setIcons(res?.icons && typeof res.icons === 'object' ? res.icons : {});
    } catch {
      // Keep existing icons on transient network errors
    } finally {
      setIsLoading(false);
    }
  }, [currentUser?.id]);

  useEffect(() => {
    if (!currentUser?.id) {
      setIcons({});
      return;
    }
    refreshIcons();
  }, [currentUser?.id, refreshIcons]);

  const uploadIcon = useCallback(
    async (iconKey: string, file: File, useCurrentColor = true) => {
      const saved = await api.uploadCustomIcon(iconKey, file, useCurrentColor);
      setIcons((prev) => ({
        ...prev,
        [saved.icon_key]: {
          svg: saved.svg,
          use_current_color: saved.use_current_color,
          updated_by_name: saved.updated_by_name,
          updated_at: saved.updated_at
        }
      }));
      return saved;
    },
    []
  );

  const resetIcon = useCallback(async (iconKey: string) => {
    await api.deleteCustomIcon(iconKey);
    setIcons((prev) => {
      if (!(iconKey in prev)) return prev;
      const next = { ...prev };
      delete next[iconKey];
      return next;
    });
  }, []);

  const resetAllIcons = useCallback(async () => {
    const res = await api.resetAllCustomIcons();
    setIcons({});
    return Number(res?.deleted_count || 0);
  }, []);

  const value = useMemo<CustomIconsContextValue>(
    () => ({
      icons,
      isLoading,
      refreshIcons,
      uploadIcon,
      resetIcon,
      resetAllIcons
    }),
    [icons, isLoading, refreshIcons, uploadIcon, resetIcon, resetAllIcons]
  );

  return <CustomIconsContext.Provider value={value}>{children}</CustomIconsContext.Provider>;
};

export const useCustomIcons = (): CustomIconsContextValue => {
  const ctx = useContext(CustomIconsContext);
  if (!ctx) {
    return {
      icons: {},
      isLoading: false,
      refreshIcons: async () => {},
      uploadIcon: async () => {
        throw new Error('CustomIconsProvider is not mounted');
      },
      resetIcon: async () => {},
      resetAllIcons: async () => 0
    };
  }
  return ctx;
};
