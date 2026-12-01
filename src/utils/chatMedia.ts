import { BASE_URL } from '../api/client';
import { formatLatinTime, toLatinDigits } from './latinDigits';

/**
 * يحوّل رابط الوسائط المحلي `/api/...` إلى رابط كامل يشير لأصل السيرفر (BASE_URL)،
 * بينما يترك روابط Cloudflare R2 (https://...) كما هي.
 */
export function resolveChatMediaUrl(url: string | null | undefined): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (
    raw.startsWith('http://') ||
    raw.startsWith('https://') ||
    raw.startsWith('blob:') ||
    raw.startsWith('data:')
  ) {
    return raw;
  }
  if (raw.startsWith('/api/')) {
    const origin = BASE_URL.replace(/\/api\/?$/, '');
    return `${origin}${raw}`;
  }
  return raw;
}

/** تنسيق مدة الريكورد بصيغة MM:SS بأرقام إنجليزية (0-9) فقط. */
export function formatDurationMMSS(seconds: number | null | undefined): string {
  const safe = Math.max(0, Math.floor(Number(seconds || 0)));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return toLatinDigits(`${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`);
}

/** تنسيق آخر ظهور للمستخدم بالعربية مع أرقام إنجليزية (0-9) فقط. */
export function formatLastSeenArabic(iso: string | null | undefined): string {
  if (!iso) return 'غير متصل';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'غير متصل';
  const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 60) return 'متصل الآن';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return toLatinDigits(`آخر ظهور منذ ${diffMin} د`);
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return toLatinDigits(`آخر ظهور منذ ${diffHours} س`);
  return `آخر ظهور ${formatLatinTime(dt, { hour: '2-digit', minute: '2-digit' })}`;
}

/**
 * ضغط الصورة في المتصفح قبل رفعها إلى الشات:
 * - أقصى بُعد: 1280px
 * - أقصى حجم مستهدف: 500KB
 */
export async function compressChatImage(
  file: File | Blob,
  maxDimension = 1280,
  maxBytes = 500 * 1024
): Promise<File> {
  const originalName = file instanceof File && file.name ? file.name : `screenshot-${Date.now()}.jpg`;

  // إذا كانت الصورة صغيرة بالفعل (<= 500KB) نتحقق من أبعادها فقط قبل إعادة الترميز.
  const img = await loadImageFromBlob(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;

  if (file.size <= maxBytes && Math.max(srcW, srcH) <= maxDimension) {
    return file instanceof File ? file : new File([file], originalName, { type: file.type || 'image/jpeg' });
  }

  let targetW = srcW;
  let targetH = srcH;
  if (Math.max(srcW, srcH) > maxDimension) {
    const ratio = maxDimension / Math.max(srcW, srcH);
    targetW = Math.max(1, Math.round(srcW * ratio));
    targetH = Math.max(1, Math.round(srcH * ratio));
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return file instanceof File ? file : new File([file], originalName, { type: file.type || 'image/jpeg' });
  }

  const qualities = [0.85, 0.74, 0.62, 0.5];
  let bestBlob: Blob | null = null;

  for (let scaleStep = 0; scaleStep < 3; scaleStep++) {
    const w = Math.max(320, Math.round(targetW * Math.pow(0.82, scaleStep)));
    const h = Math.max(320, Math.round(targetH * Math.pow(0.82, scaleStep)));
    canvas.width = w;
    canvas.height = h;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    for (const q of qualities) {
      const blob = await canvasToBlob(canvas, 'image/jpeg', q);
      if (blob) {
        bestBlob = blob;
        if (blob.size <= maxBytes) {
          const baseName = originalName.replace(/\.[^.]+$/, '');
          return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
        }
      }
    }
  }

  if (bestBlob) {
    const baseName = originalName.replace(/\.[^.]+$/, '');
    return new File([bestBlob], `${baseName}.jpg`, { type: 'image/jpeg' });
  }
  return file instanceof File ? file : new File([file], originalName, { type: file.type || 'image/jpeg' });
}

function loadImageFromBlob(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(objectUrl);
      reject(err);
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}
