import type { Fabric, FabricColor, FabricIntendedPart, GarmentPart, Supplier } from '../types';

const PART_DEFINITE_AR: Record<'shirt' | 'pants' | 'jacket', string> = {
  shirt: 'التيشيرت',
  pants: 'البنطلون',
  jacket: 'الجاكيت'
};

export const INTENDED_PART_BADGE_SHORT: Record<FabricIntendedPart, { label: string; emoji: string }> = {
  all: { label: 'عام / مشترك', emoji: '🧵' },
  shirt: { label: 'تيشيرت', emoji: '👕' },
  pants: { label: 'بنطلون', emoji: '👖' },
  jacket: { label: 'جاكيت', emoji: '🧥' }
};

/**
 * يرجع تنبيهاً لطيفاً غير مانع (Soft Warning) عند اختيار خامة مصنّفة لقطعة مختلفة عن القطعة المستهدفة،
 * أو null عند التطابق أو عند كون الخامة عامة ('all') أو القطعة ('single').
 */
export function getFabricPartMismatchWarning(
  fabric: Fabric | undefined | null,
  targetPart: GarmentPart
): string | null {
  if (!fabric) return null;
  const intended = (fabric.intended_part || 'all') as FabricIntendedPart;
  if (intended === 'all' || targetPart === 'single') return null;
  if (intended === targetPart) return null;

  const intendedName = PART_DEFINITE_AR[intended];
  const targetName = PART_DEFINITE_AR[targetPart];
  return `تنبيه: خامة «${fabric.name}» مصنّفة عادةً لـ${intendedName} وأنت مختارها لـ${targetName} — تأكد أنها تطعيم وليست خطأ في الاختيار.`;
}

/**
 * يحدد اسم المورد الفعلي للون القماش (مورد اللون أولاً إن وُجد، وإلا مورد الخامة الأب).
 */
export function resolveFabricColorSupplierName(
  color: FabricColor | undefined | null,
  fabric: Fabric | undefined | null,
  suppliers: Supplier[]
): string {
  if (!color && !fabric) return '';
  const colorSupId = String(color?.own_supplier_id || color?.supplier_id || '').trim();
  if (colorSupId) {
    const matched = suppliers.find((s) => s.id === colorSupId);
    if (matched?.name) return matched.name;
  }
  if (color?.supplier_name?.trim()) {
    return color.supplier_name.trim();
  }
  const fabSupId = String(fabric?.supplier_id || '').trim();
  if (fabSupId) {
    const matched = suppliers.find((s) => s.id === fabSupId);
    if (matched?.name) return matched.name;
  }
  return '';
}

/**
 * يحسب لون النص المناسب (داكن أو أبيض) فوق خلفية Hex لضمان وضوح القراءة على أي درجة لون.
 */
export function getContrastTextForHex(hex?: string | null): {
  isLight: boolean;
  textColor: string;
  subTextColor: string;
  pillBg: string;
  borderColor: string;
} {
  const raw = String(hex || '').trim().replace(/^#/, '');
  let r = 100;
  let g = 116;
  let b = 139;
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  } else if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
  }
  const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
  const isLight = luminance > 158;
  return isLight
    ? {
        isLight: true,
        textColor: '#0f172a',
        subTextColor: 'rgba(15, 23, 42, 0.78)',
        pillBg: 'rgba(15, 23, 42, 0.10)',
        borderColor: 'rgba(15, 23, 42, 0.18)'
      }
    : {
        isLight: false,
        textColor: '#ffffff',
        subTextColor: 'rgba(255, 255, 255, 0.86)',
        pillBg: 'rgba(255, 255, 255, 0.18)',
        borderColor: 'rgba(255, 255, 255, 0.26)'
      };
}
