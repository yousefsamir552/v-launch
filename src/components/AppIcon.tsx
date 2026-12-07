import React from 'react';
import { useCustomIcons } from '../context/CustomIconsContext';

interface AppIconProps {
  iconKey: string;
  fallback: React.ComponentType<{ className?: string }>;
  className?: string;
}

/**
 * مكوّن موحّد لعرض أيقونة القسم/الزر:
 * - إن وُجدت أيقونة SVG مخصصة ومعقّمة لهذا المفتاح، تُعرض مباشرة بدقة كاملة وتكيّف تلقائي مع الثيم.
 * - وإلا تُعرض أيقونة Lucide الافتراضية دون أي حمل إضافي.
 */
export const AppIcon: React.FC<AppIconProps> = ({ iconKey, fallback: Fallback, className = '' }) => {
  const { icons } = useCustomIcons();
  const custom = icons[iconKey];

  if (custom?.svg) {
    return (
      <span
        aria-hidden="true"
        className={`inline-flex items-center justify-center shrink-0 [&>svg]:w-full [&>svg]:h-full ${className}`}
        dangerouslySetInnerHTML={{ __html: custom.svg }}
      />
    );
  }

  return <Fallback className={className} />;
};
