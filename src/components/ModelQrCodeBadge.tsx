import React, { useMemo } from 'react';
import { buildModelQrUrl, generateQrSvgMarkup } from '../utils/qrCode';
import { toLatinDigits } from '../utils/latinDigits';

interface ModelQrCodeBadgeProps {
  modelId: number | string;
  modelCode: string;
  size?: number;
  showCaption?: boolean;
  className?: string;
}

/**
 * Crisp, scannable Model QR badge rendered inside a dedicated pure-white (#ffffff)
 * quiet-zone container so phone cameras scan reliably in both Light and Night Mode.
 */
export const ModelQrCodeBadge: React.FC<ModelQrCodeBadgeProps> = ({
  modelId,
  modelCode,
  size = 88,
  showCaption = true,
  className = ''
}) => {
  const qrUrl = useMemo(() => buildModelQrUrl(modelId), [modelId]);
  const svgMarkup = useMemo(() => generateQrSvgMarkup(qrUrl, size), [qrUrl, size]);
  const cleanCode = toLatinDigits(modelCode || '');

  return (
    <div
      className={`inline-flex flex-col items-center justify-center rounded-xl border border-slate-300 dark:border-[#3c4043] bg-white p-2 shadow-2xs shrink-0 ${className}`}
      style={{ backgroundColor: '#ffffff', color: '#000000' }}
      title={`QR بطاقة الموديل ${cleanCode}`}
    >
      <div
        className="overflow-hidden rounded-md"
        style={{ width: size, height: size, backgroundColor: '#ffffff' }}
        dangerouslySetInnerHTML={{ __html: svgMarkup }}
      />
      {showCaption && (
        <span
          className="mt-1 text-[10px] font-black tracking-tight tabular-nums leading-none"
          dir="ltr"
          style={{ color: '#000000' }}
        >
          {cleanCode}
        </span>
      )}
    </div>
  );
};
