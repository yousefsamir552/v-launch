import { auditContextHeaders } from '../utils/completedModels';
import { clearCachedPermissions } from '../utils/authSessionCache';
import type {
  ModelsReportResponse,
  ProductionDepartmentsResponse,
  QualityShortageResponse,
  ModelStageWaterfallResponse,
  DepartmentTargetsResponse,
  DepartmentTargetsMap,
  WorkshopEvaluation,
  WorkshopEvaluationsReportResponse,
  VelocityMonitorAnalytics,
  PinnedVelocityMonitor,
  VelocityDepartmentKey,
  VelocityUnitKey,
  VelocityPeriodKey,
  VelocityGranularityKey,
  ProductionSpeedDepartmentKey,
  ProductionSpeedUnitKey,
  ProductionSpeedPeriodKey,
  ProductionSpeedGranularityKey,
  ProductionSpeedResponse,
  SavedProductionSpeedMonitor,
  ReportMilestoneKey,
  FactoryBrand,
  DozensDashboardResponse,
  DozenProductionRunItem,
  FinishedGoodsStockItem,
  AccountingCustomer,
  AccountingCustomerOption,
  AccountingCustomerPayment,
  AccountingCustomerStatement,
  AccountingInvoice,
  AccountingModelLookupResult,
  AccountingReturnModelLookupResult,
  AccountingSalesReturn,
  CustomerPaymentMethod,
  HRUnmatchedCodesResponse,
  ExecutiveDashboardPayload,
  DashboardAlertActionType,
  DashboardAlertCategory,
  ModelCostingReportPayload,
  ChatContact,
  ChatConversation,
  ChatConversationMediaResponse,
  ChatMessage,
  ChatMessageAckEntry,
  ChatMessagePendingAckUser,
  ChatMessageReactionGroup,
  ChatModelCardSnapshot,
  ChatReactionEmoji,
  ChatSavedMessageItem,
  ChatDeletedAuditMessage,
  ChatPulseResponse,
  ChatMediaUploadResponse,
  ChatMessageType,
  ChatTypingMode,
  ChatBotAlertTopic,
  GlobalSearchResponse,
  ModelRoutingPayload,
  ModelRoutingResponse,
  RoutingConversionPreviewResponse,
  RoutingConversionExecutePayload,
  ModelChatterItem,
  ModelChatterResponse,
  DuplicateModelResponse,
  PersonalTaskItem,
  PersonalReminderCheckResponse,
  DelegatedTaskItem,
  TaskAssigneeOption,
  TasksSummaryResponse,
  TaskMediaUploadResponse,
  TaskUrgencyMode,
  UserNotificationPreference,
  CustomSoundSlot,
  CustomSoundUploadResponse,
  CustomSoundDeleteResponse,
  CustomUiIconItem,
  CustomUiIconsResponse,
  WebPushConfigResponse,
  WebPushSubscribeResponse,
  WebPushUnsubscribeResponse,
  WebPushTestResponse,
  AccessoryGroupUsageResponse,
  AccessoryGroupResolveDeleteResponse,
  AccessoryGroupResolutionAction,
  BackupCenterStatusResponse,
  BackupSnapshotCreateResponse,
  BackupDownloadMode,
  BackupDownloadTicketResponse,
  AccountingSeason,
  SeasonClosingPreview,
  SeasonCloseResult,
  AccountingCheque,
  ChequeStatus,
  ChequeManualCollectionStatus,
  ChequeDrawerCheckResult,
  BadChequeDrawerItem,
  ChequeManualWarningRecord,
  ChequeAlertSettingsResponse,
  AccountingPaymentCustomerOption,
  AccountingPaymentCollectionBatch,
  CreatePaymentBatchPayload,
  AccountingCustomerAdjustment,
  AccountingAdjustmentCustomerOption,
  CustomerAdjustmentType,
  CustomerAdjustmentBreakdownItem,
  SimulateDiscountResponse,
  ApplyDiscountResponse,
  CustomerAdjustmentHistoryResponse,
  CustomerPurchasedModelsResponse,
  AiStatusResponse,
  AiSettingsUpdatePayload,
  AiTestConnectionResponse,
  AiScanModelFabricsResponse
} from '../types';

/**
 * يُعيد ترويسات سياق التدقيق (X-Audit-Context / X-Audit-Section) لكي تُمرَّر
 * مع أي طلب تعديل/إجراء يتم على موديل منتهٍ. الباك إند يستخدمها لتسجيل
 * السجل بعلامة "[تعديل على موديل منتهي]" مع اسم القسم.
 */
export { auditContextHeaders };

/**
 * حماية شاملة لترويسات fetch:
 * المتصفح يرفض أي قيمة ترويسة تحتوي حرفاً خارج نطاق ISO-8859-1 (مثل العربية)
 * ويرمي الخطأ "String contains non ISO-8859-1 code point" قبل إرسال الطلب.
 * لذلك نرمّز أي قيمة كهذه بـ encodeURIComponent حتى لا ينهار fetch في أي قسم.
 * (القيم المُرمَّزة مسبقاً ASCII فقط، فلا يحدث ترميز مزدوج.)
 */
const NON_ISO_8859_1 = /[^\x00-\xFF]/;

const sanitizeHeaderValue = (value: string): string =>
  NON_ISO_8859_1.test(value) ? encodeURIComponent(value) : value;

const sanitizeHeaders = (headers?: Record<string, string>): Record<string, string> => {
  const clean: Record<string, string> = {};
  if (!headers) return clean;
  Object.entries(headers).forEach(([key, value]) => {
    clean[key] = sanitizeHeaderValue(String(value ?? ''));
  });
  return clean;
};

const getBaseUrl = (): string => {
  const envUrl = String((import.meta as any).env?.VITE_API_URL || '').trim();
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const { hostname, port } = window.location;
    if (port === '5173' || port === '4173' || port === '3000') {
      return `http://${hostname}:8000/api`;
    }
    if (hostname.endsWith('.vercel.app')) {
      return 'https://erb-v-4-new.onrender.com/api';
    }
    return '/api';
  }
  return '/api';
};

export const BASE_URL = getBaseUrl();

/**
 * Resolves a backend-relative streaming URL (e.g. `/api/settings/backups/stream/?ticket=...`)
 * into a browser-navigable URL matching the active API origin (dev `:8000` or same-origin `/api`).
 */
export function resolveApiStreamUrl(pathOrUrl: string): string {
  const raw = String(pathOrUrl || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  const clean = raw.startsWith('/') ? raw : `/${raw}`;
  if (BASE_URL.startsWith('http://') || BASE_URL.startsWith('https://')) {
    const origin = BASE_URL.replace(/\/api\/?$/, '');
    return `${origin}${clean}`;
  }
  return clean;
}

/**
 * طابور تحديثات خطة الموديل (update_plan) لكل موديل.
 * يضمن وصول الطلبات بنفس ترتيب إرسالها حتى لا يكتب طلب قديم (مثلاً حفظ العدد
 * المستهدف عند مغادرة الحقل) فوق طلب أحدث (مثلاً مطابقة المقصوص الفعلي).
 */
const modelPlanQueues = new Map<string, Promise<unknown>>();

/**
 * Client-side conditional-GET ETag cache (ETag / 304 Not Modified).
 * Reduces Neon egress to 0 bytes on unchanged `/state/`, `/notifications/`,
 * and `/tasks/summary/` polls, and invalidates immediately on any write or logout.
 */
const apiEtagCache = new Map<string, { etag: string; data: any }>();

export function clearApiEtagCache(): void {
  apiEtagCache.clear();
}

export function invalidateStateEtagCache(): void {
  deleteCachedEtagsBySuffix(['/state/', '/state/archived/']);
}

function deleteCachedEtagsBySuffix(suffixes: string[]): void {
  if (apiEtagCache.size === 0 || suffixes.length === 0) return;
  for (const key of Array.from(apiEtagCache.keys())) {
    if (suffixes.some((suffix) => key.endsWith(`:${suffix}`))) {
      apiEtagCache.delete(key);
    }
  }
}

function invalidateEtagCacheForMutation(endpoint: string): void {
  const cleanPath = String(endpoint || '').split('?')[0];
  if (cleanPath.startsWith('/auth/login') || cleanPath.startsWith('/auth/logout')) {
    clearApiEtagCache();
    return;
  }
  if (
    cleanPath.startsWith('/chat/') ||
    cleanPath.startsWith('/push/') ||
    cleanPath.startsWith('/audit-logs/client-action/') ||
    cleanPath.startsWith('/auth/heartbeat/') ||
    cleanPath.startsWith('/reports/velocity-monitors/') ||
    cleanPath.startsWith('/upload-image/') ||
    cleanPath.startsWith('/tasks/upload-media/') ||
    cleanPath.startsWith('/settings/backups/') ||
    cleanPath.startsWith('/settings/database-backup/') ||
    cleanPath.startsWith('/ai/')
  ) {
    return;
  }
  if (cleanPath.startsWith('/notifications/')) {
    deleteCachedEtagsBySuffix(['/notifications/']);
    return;
  }
  if (
    (cleanPath.startsWith('/finishing-records/') || cleanPath.startsWith('/assembly-records/')) &&
    (cleanPath.endsWith('/daily-logs/') || cleanPath.endsWith('/toggle-reminder/'))
  ) {
    // Daily worker production log saves and reminder toggles must NEVER clear /state/ ETag.
    deleteCachedEtagsBySuffix(['/notifications/']);
    return;
  }
  if (cleanPath.startsWith('/tasks/personal/')) {
    deleteCachedEtagsBySuffix(['/tasks/summary/', '/notifications/']);
    return;
  }
  if (cleanPath.startsWith('/tasks/delegated/')) {
    // Never invalidate /state/ by default on delegated task mutations (especially acknowledge or non-blocking tasks).
    // Callers invoke invalidateStateEtagCache() ONLY when blocks_model_progression was or is true.
    deleteCachedEtagsBySuffix(['/tasks/summary/', '/notifications/']);
    return;
  }
  if (cleanPath.startsWith('/hr-') || cleanPath.startsWith('/accounting/')) {
    deleteCachedEtagsBySuffix(['/tasks/summary/', '/notifications/']);
    return;
  }
  if (cleanPath.startsWith('/branding/')) {
    deleteCachedEtagsBySuffix(['/branding/', '/state/', '/state/archived/']);
    return;
  }
  if (cleanPath.startsWith('/settings/custom-icons/')) {
    deleteCachedEtagsBySuffix(['/settings/custom-icons/']);
    return;
  }
  deleteCachedEtagsBySuffix(['/state/', '/state/archived/', '/notifications/', '/tasks/summary/']);
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TRANSIENT_GATEWAY_STATUSES = new Set([502, 503, 504]);
const GET_RETRY_DELAYS_MS = [400, 1000] as const;
const BACKGROUND_POLL_TIMEOUT_MS = 15000;
const NETWORK_DISCONNECT_MESSAGE =
  'تعذر الاتصال بالسيرفر — يرجى التحقق من شبكة المصنع وإعادة المحاولة';

type RequestOptions = RequestInit & {
  /** مهلة اختيارية بالمللي ثانية عبر AbortController (تُفعّل تلقائياً لطلبات الخلفية الدورية). */
  timeoutMs?: number;
};

function isBackgroundPollEndpoint(endpoint: string, method: string): boolean {
  if (method !== 'GET') return false;
  const cleanPath = String(endpoint || '').split('?')[0];
  return (
    cleanPath === '/auth/heartbeat/' ||
    cleanPath === '/chat/pulse/' ||
    cleanPath === '/tasks/summary/' ||
    cleanPath === '/notifications/' ||
    cleanPath === '/material-anomalies/'
  );
}

function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      ((err as any).name === 'AbortError' || (err as any).code === 20)
  );
}

function isTransientNetworkError(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (err instanceof TypeError) return true;
  const msg = String((err as any)?.message || '').toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed') ||
    msg.includes('network request failed')
  );
}

const waitMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchWithOptionalTimeout(
  url: string,
  init: RequestInit,
  timeoutMs?: number
): Promise<Response> {
  if (!timeoutMs || timeoutMs <= 0 || typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal
    });
  } catch (err) {
    if (timedOut && isAbortError(err)) {
      const timeoutErr = new Error(NETWORK_DISCONNECT_MESSAGE) as Error & {
        isTimeout?: boolean;
        isNetworkError?: boolean;
      };
      timeoutErr.isTimeout = true;
      timeoutErr.isNetworkError = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timerId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * تنفيذ fetch مع إعادة محاولة ذكية لطلبات GET فقط (400ms ثم 1000ms)
 * عند أخطاء الشبكة المؤقتة أو بوابات 502/503/504.
 * طلبات التعديل (POST/PUT/PATCH/DELETE) لا تُعاد تلقائياً لمنع تكرار الحفظ،
 * وتُرجع رسالة عربية واضحة عند انقطاع الاتصال.
 */
async function executeFetch(
  endpoint: string,
  init: RequestInit,
  method: string,
  explicitTimeoutMs?: number
): Promise<Response> {
  const url = `${BASE_URL}${endpoint}`;
  const effectiveTimeoutMs =
    explicitTimeoutMs ??
    (isBackgroundPollEndpoint(endpoint, method) ? BACKGROUND_POLL_TIMEOUT_MS : undefined);

  if (method !== 'GET') {
    try {
      return await fetchWithOptionalTimeout(url, init, effectiveTimeoutMs);
    } catch (err) {
      if (isTransientNetworkError(err)) {
        const netErr = new Error(NETWORK_DISCONNECT_MESSAGE) as Error & {
          isNetworkError?: boolean;
        };
        netErr.isNetworkError = true;
        throw netErr;
      }
      throw err;
    }
  }

  const maxAttempts = GET_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const res = await fetchWithOptionalTimeout(url, init, effectiveTimeoutMs);
      if (TRANSIENT_GATEWAY_STATUSES.has(res.status) && attempt < maxAttempts - 1) {
        await waitMs(GET_RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return res;
    } catch (err) {
      if (isAbortError(err) || (err as any)?.isTimeout) {
        throw err;
      }
      if (isTransientNetworkError(err)) {
        if (attempt < maxAttempts - 1) {
          await waitMs(GET_RETRY_DELAYS_MS[attempt]);
          continue;
        }
        const netErr = new Error(NETWORK_DISCONNECT_MESSAGE) as Error & {
          isNetworkError?: boolean;
        };
        netErr.isNetworkError = true;
        throw netErr;
      }
      throw err;
    }
  }

  const fallbackErr = new Error(NETWORK_DISCONNECT_MESSAGE) as Error & {
    isNetworkError?: boolean;
  };
  fallbackErr.isNetworkError = true;
  throw fallbackErr;
}

async function request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const token = localStorage.getItem('factory_erp_auth_token') || '';
  const { timeoutMs, ...fetchOptions } = options;
  const method = String(fetchOptions.method || 'GET').toUpperCase();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...(token ? { Authorization: `Bearer ${token}`, 'X-Auth-Token': token } : {}),
    ...sanitizeHeaders(fetchOptions.headers as Record<string, string> | undefined)
  };

  const res = await executeFetch(
    endpoint,
    {
      ...fetchOptions,
      method,
      headers
    },
    method,
    timeoutMs
  );

  if (!res.ok) {
    if (res.status === 401 && !endpoint.startsWith('/auth/login')) {
      clearCachedPermissions();
      clearApiEtagCache();
    }
    const errData = await res.json().catch(() => ({}));
    const err = new Error(
      errData.detail || errData.error || errData.message || `خطأ في الاتصال بالسيرفر (${res.status})`
    ) as Error & { data?: any; status?: number };
    err.data = errData;
    err.status = res.status;
    throw err;
  }

  if (MUTATING_METHODS.has(method)) {
    invalidateEtagCacheForMutation(endpoint);
  }

  if (res.status === 204) {
    return {} as T;
  }

  return await res.json();
}

/**
 * Conditional GET with ETag / If-None-Match -> 304 Not Modified (0 bytes).
 * Returns the cached response object reference when the server replies 304.
 */
async function requestWithEtag<T>(
  endpoint: string,
  options: { timeoutMs?: number } = {}
): Promise<T> {
  const token = localStorage.getItem('factory_erp_auth_token') || '';
  const cacheKey = `${token ? token.slice(0, 12) : 'anon'}:${endpoint}`;
  const cached = apiEtagCache.get(cacheKey);

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(token ? { Authorization: `Bearer ${token}`, 'X-Auth-Token': token } : {}),
    ...(cached?.etag ? { 'If-None-Match': cached.etag } : {})
  };

  const res = await executeFetch(
    endpoint,
    {
      method: 'GET',
      headers,
      cache: 'no-store'
    },
    'GET',
    options.timeoutMs
  );

  if (res.status === 304 && cached) {
    const refreshedEtag = res.headers.get('ETag') || res.headers.get('etag');
    if (refreshedEtag && refreshedEtag !== cached.etag) {
      apiEtagCache.set(cacheKey, { etag: refreshedEtag, data: cached.data });
    }
    return cached.data as T;
  }

  if (!res.ok) {
    if (res.status === 401 && !endpoint.startsWith('/auth/login')) {
      clearCachedPermissions();
      clearApiEtagCache();
    }
    const errData = await res.json().catch(() => ({}));
    const err = new Error(
      errData.detail || errData.error || errData.message || `خطأ في الاتصال بالسيرفر (${res.status})`
    ) as Error & { data?: any; status?: number };
    err.data = errData;
    err.status = res.status;
    throw err;
  }

  const data = (await res.json()) as T;
  const etag = res.headers.get('ETag') || res.headers.get('etag');
  if (etag) {
    apiEtagCache.set(cacheKey, { etag, data });
  }
  return data;
}

function buildAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = localStorage.getItem('factory_erp_auth_token') || '';
  return {
    Accept: 'application/json',
    ...(token ? { Authorization: `Bearer ${token}`, 'X-Auth-Token': token } : {}),
    ...sanitizeHeaders(extra)
  };
}

async function readErrorMessage(res: Response): Promise<string> {
  const errData = await res.json().catch(() => ({} as any));
  return (
    errData?.detail ||
    errData?.error ||
    errData?.message ||
    `خطأ في الاتصال بالسيرفر (${res.status})`
  );
}

/** تنزيل ملف (Blob) من السيرفر بنفس ترويسات المصادقة. */
async function requestBlob(endpoint: string): Promise<Blob> {
  const res = await fetch(`${BASE_URL}${endpoint}`, { headers: buildAuthHeaders() });
  if (!res.ok) {
    if (res.status === 401) {
      clearCachedPermissions();
      clearApiEtagCache();
    }
    throw new Error(await readErrorMessage(res));
  }
  return await res.blob();
}

/** رفع ملف بصيغة multipart/form-data (بدون تعيين Content-Type يدوياً). */
async function requestForm<T>(endpoint: string, form: FormData): Promise<T> {
  const send = () =>
    fetch(`${BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: buildAuthHeaders(),
      body: form
    });

  let res: Response;
  try {
    res = await send();
  } catch (error: any) {
    // "Failed to fetch" غالباً اضطراب شبكة مؤقت (Render cold start / انقطاع لحظي)،
    // لذلك نعيد المحاولة مرة واحدة فقط بعد 800ms قبل إظهار الخطأ للمستخدم.
    if (!isTransientNetworkError(error)) {
      throw new Error(error?.message || NETWORK_DISCONNECT_MESSAGE);
    }
    await waitMs(800);
    try {
      res = await send();
    } catch {
      throw new Error(NETWORK_DISCONNECT_MESSAGE);
    }
  }

  if (!res.ok) {
    if (res.status === 401) {
      clearCachedPermissions();
      clearApiEtagCache();
    }
    throw new Error(await readErrorMessage(res));
  }
  invalidateEtagCacheForMutation(endpoint);
  if (res.status === 204) {
    return {} as T;
  }
  return (await res.json()) as T;
}

/** يبني Query String من قيم اختيارية مع تجاهل القيم الفارغة. */
function buildQuery(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && String(value) !== '') {
      search.set(key, String(value));
    }
  });
  const suffix = search.toString();
  return suffix ? `?${suffix}` : '';
}

/**
 * رفع الصور الأصلية بدون أي ضغط مفقِد (100% Full Original Quality):
 * يضمن وصول صور الموديلات للمطابع (Printshops) بكامل الدقة الأصلية لفحص أدق تفاصيل الطباعة والتطريز،
 * بينما يولّد الباك إند تلقائياً نسخة مصغّرة سريعة (420px WebP) لعرض البطاقات والقوائم.
 */

export const api = {
  // المصادقة والجلسات (Authentication)
  login: (username: string, password: string) =>
    request<{ token: string; user: any }>('/auth/login/', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }),
  getMe: () => request<{ user: any }>('/auth/me/'),
  updateMyProfile: async (data: {
    real_name?: string;
    phone?: string;
    avatar?: string;
    current_password?: string;
    new_password?: string;
    ui_preferences?: {
      nav_mode?: 'sidebar' | 'cards';
      sidebar_collapsed?: boolean;
      accordion_mode?: boolean;
      cards_layout?: any;
      settings_layout_mode?: 'auto' | 'sidebar_swap' | 'card_hub';
      production_speed_monitors?: SavedProductionSpeedMonitor[];
    };
  }) => {
    const res = await request<{ user: any; token?: string }>('/auth/update_profile/', {
      method: 'POST',
      body: JSON.stringify(data)
    });
    if (res?.token && typeof window !== 'undefined') {
      try {
        localStorage.setItem('factory_erp_auth_token', res.token);
      } catch {
        // ignore storage errors
      }
    }
    return res;
  },
  heartbeat: () => request<{ onlineUsers: any[] }>('/auth/heartbeat/'),
  logout: () => request<{ status: string }>('/auth/logout/', { method: 'POST' }),

  // جلب الحالة الكاملة للنظام من قاعدة البيانات المركزية (مع دعم ETag / 304 Not Modified)
  getState: () => requestWithEtag<any>('/state/'),
  // جلب أرشيف الموديلات المكتملة الأقدم من 30 يوماً عند الطلب فقط (مع دعم ETag / 304 Not Modified)
  getArchivedState: () => requestWithEtag<any>('/state/archived/'),

  // رفع الصورة الأصلية 100% بدون أي ضغط مفقِد إلى Cloudflare R2 (ويولّد السيرفر مصغّرة 420px تلقائياً)
  uploadImage: async (file: File, folder: string = 'general') => {
    const form = new FormData();
    form.append('file', file);
    form.append('folder', folder);
    return requestForm<{
      url: string;
      key: string;
      size: number;
      content_type: string;
      thumb_url?: string;
      thumb_key?: string;
      thumb_size?: number;
    }>('/upload-image/', form);
  },

  // هوية المصنع (White-Label Public Branding)
  getPublicBranding: () =>
    requestWithEtag<{
      company_name: string;
      company_subtitle: string;
      company_logo_url: string;
      company_logo_light_url: string;
      company_logo_dark_url: string;
      company_phone: string;
      company_address: string;
    }>('/branding/'),
  updateBranding: (data: {
    company_name?: string;
    company_subtitle?: string;
    company_phone?: string;
    company_address?: string;
    company_logo?: string;
    company_logo_dark?: string;
    footer_title?: string;
    copyright_text?: string;
  }) =>
    request<{
      company_name: string;
      company_subtitle: string;
      company_logo_url: string;
      company_logo_light_url: string;
      company_logo_dark_url: string;
      company_phone: string;
      company_address: string;
    }>('/branding/', {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  uploadBrandingLogo: async (file: File, variant: 'light' | 'dark' = 'light') => {
    const form = new FormData();
    form.append('file', file);
    form.append('variant', variant);
    const res = await requestForm<{
      company_name: string;
      company_subtitle: string;
      company_logo_url: string;
      company_logo_light_url: string;
      company_logo_dark_url: string;
      company_phone: string;
      company_address: string;
      variant?: 'light' | 'dark';
      company_logo_key?: string;
      company_logo_dark_key?: string;
    }>('/branding/logo/', form);
    return res;
  },
  deleteBrandingLogo: (variant: 'light' | 'dark' = 'light') =>
    request<{
      company_name: string;
      company_subtitle: string;
      company_logo_url: string;
      company_logo_light_url: string;
      company_logo_dark_url: string;
      company_phone: string;
      company_address: string;
      variant?: 'light' | 'dark';
    }>(`/branding/logo/?variant=${encodeURIComponent(variant)}`, {
      method: 'DELETE'
    }),

  // الإعدادات العامة للموقع (Global Settings)
  getGlobalSettings: () => request<any>('/global-settings/'),
  updateGlobalSettings: (data: any) =>
    request<any>('/global-settings/update_settings/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // الأدوار والصلاحيات (Roles)
  getRoles: () => request<any[]>('/roles/'),
  createRole: (data: any) =>
    request<any>('/roles/', { method: 'POST', body: JSON.stringify(data) }),
  updateRole: (id: string, data: any) =>
    request<any>(`/roles/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteRole: (id: string) =>
    request<any>(`/roles/${encodeURIComponent(id)}/`, { method: 'DELETE' }),

  // المستخدمين والحسابات (Users)
  getUsers: () => request<any[]>('/users/'),
  createUser: (data: any) =>
    request<any>('/users/', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: (id: string, data: any) =>
    request<any>(`/users/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteUser: (id: string, cascade = false) =>
    request<any>(`/users/${encodeURIComponent(id)}/`, {
      method: 'DELETE',
      body: JSON.stringify({ cascade })
    }),
  toggleUserActive: (id: string, cascade = false) =>
    request<any>(`/users/${encodeURIComponent(id)}/toggle_active/`, {
      method: 'POST',
      body: JSON.stringify({ cascade })
    }),

  // المقاسات والموردين (Sizes & Suppliers)
  getSizeDefs: () => request<any[]>('/sizes/'),
  createSizeDef: (data: any) =>
    request<any>('/sizes/', { method: 'POST', body: JSON.stringify(data) }),
  updateSizeDef: (id: string, data: any) =>
    request<any>(`/sizes/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteSizeDef: (id: string) =>
    request<any>(`/sizes/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getSuppliers: () => request<any[]>('/suppliers/'),
  createSupplier: (data: any) =>
    request<any>('/suppliers/', { method: 'POST', body: JSON.stringify(data) }),
  updateSupplier: (id: string, data: any) =>
    request<any>(`/suppliers/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteSupplier: (id: string) =>
    request<any>(`/suppliers/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getWorkshops: () => request<any[]>('/workshops/'),
  createWorkshop: (data: any) =>
    request<any>('/workshops/', { method: 'POST', body: JSON.stringify(data) }),
  updateWorkshop: (id: string, data: any) =>
    request<any>(`/workshops/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteWorkshop: (id: string) =>
    request<any>(`/workshops/${encodeURIComponent(id)}/`, { method: 'DELETE' }),

  // الأقمشة والألوان وحركات المخزن (Fabrics & Colors)
  getFabrics: () => request<any[]>('/fabrics/'),
  getFabricColors: () => request<any[]>('/fabric-colors/'),
  getFabricTransactions: () => request<any[]>('/fabric-transactions/'),
  addFabricOrColor: (data: any) =>
    request<{ fabric: any; color: any }>('/fabrics/add_fabric_or_color/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  recordFabricTransaction: (data: any) =>
    request<{ color: any; transaction: any }>('/fabric-colors/record_transaction/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateColorPrice: (colorId: string, price: number) =>
    request<any>(`/fabric-colors/${encodeURIComponent(colorId)}/`, {
      method: 'PUT',
      body: JSON.stringify({ price_per_unit: price })
    }),
  updateFabric: (
    fabricId: string,
    data: {
      name?: string;
      description?: string;
      unit?: string;
      supplier_id?: string;
      intended_part?: 'all' | 'shirt' | 'pants' | 'jacket';
    }
  ) =>
    request<any>(`/fabrics/${encodeURIComponent(fabricId)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  updateFabricColor: (
    colorId: string,
    data: {
      color_code?: string;
      color_name?: string;
      hex_code?: string;
      price_per_unit?: number;
      supplier_id?: string;
    }
  ) =>
    request<any>(`/fabric-colors/${encodeURIComponent(colorId)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  getFabricCycleCounts: () =>
    request<import('../types').FabricCycleCountSession[]>('/fabric-cycle-counts/', {
      cache: 'no-store'
    }),
  createFabricCycleCount: (payload: import('../types').FabricCycleCountCreatePayload) =>
    request<import('../types').FabricCycleCountSession>('/fabric-cycle-counts/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  // الإكسسوارات والتصنيفات ومجموعات الإكسسوارات وحركات الصرف (Accessories)
  getAccessoryTransactions: () => request<any[]>('/accessory-transactions/'),
  getAccessoryCycleCounts: () =>
    request<import('../types').AccessoryCycleCountSession[]>('/accessory-cycle-counts/', {
      cache: 'no-store'
    }),
  createAccessoryCycleCount: (payload: import('../types').AccessoryCycleCountCreatePayload) =>
    request<import('../types').AccessoryCycleCountSession>('/accessory-cycle-counts/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getAccessoryTypes: () => request<any[]>('/accessory-types/'),
  createAccessoryType: (data: any) =>
    request<any>('/accessory-types/', { method: 'POST', body: JSON.stringify(data) }),
  getAccessoryGroupUsage: (groupId: string) =>
    request<AccessoryGroupUsageResponse>(
      `/accessory-groups/${encodeURIComponent(groupId)}/usage/`
    ),
  deleteAccessoryGroup: (groupId: string) =>
    request<AccessoryGroupResolveDeleteResponse>(
      `/accessory-groups/${encodeURIComponent(groupId)}/`,
      { method: 'DELETE' }
    ),
  resolveAndDeleteAccessoryGroup: (
    groupId: string,
    resolutions: Array<{ model_id: string; action: AccessoryGroupResolutionAction }>
  ) =>
    request<AccessoryGroupResolveDeleteResponse>(
      `/accessory-groups/${encodeURIComponent(groupId)}/resolve-and-delete/`,
      {
        method: 'POST',
        body: JSON.stringify({ resolutions })
      }
    ),
  getAccessories: () => request<any[]>('/accessories/'),
  createAccessory: (data: any) =>
    request<any>('/accessories/', { method: 'POST', body: JSON.stringify(data) }),
  updateAccessory: (id: string, data: any) =>
    request<any>(`/accessories/${encodeURIComponent(id)}/`, {
      method: 'PUT',
      body: JSON.stringify(data)
    }),
  deleteAccessory: (id: string) =>
    request<any>(`/accessories/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  recordAccessoryTransaction: (data: any) =>
    request<{ accessory: any; transaction: any }>('/accessories/record_transaction/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  markAccessoryWithdrawn: (id: string) =>
    request<any>(`/accessories/${encodeURIComponent(id)}/mark_withdrawn/`, { method: 'POST' }),
  getAccessoryAlerts: () => request<any>('/accessories/alerts/'),

  // طلبات الشراء والمشتريات (Purchase Requests)
  getPurchaseRequests: () => request<any[]>('/purchase-requests/'),
  createPurchaseRequest: (data: any) =>
    request<any>('/purchase-requests/', { method: 'POST', body: JSON.stringify(data) }),
  updatePurchaseRequest: (id: string, data: any) =>
    request<any>(`/purchase-requests/${encodeURIComponent(id)}/`, {
      method: 'PUT',
      body: JSON.stringify(data)
    }),
  deletePurchaseRequest: (id: string) =>
    request<any>(`/purchase-requests/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  markPurchaseRequestPurchased: (id: string, data: any) =>
    request<any>(`/purchase-requests/${encodeURIComponent(id)}/mark_purchased/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // الموديلات ومتطلبات التصميم ومراحل الإنتاج (Models & Lifecycle)
  getModels: () => request<any[]>('/models/'),
  createModel: (data: any) =>
    request<any>('/models/', { method: 'POST', body: JSON.stringify(data) }),
  updateModel: (id: string, data: any, auditHeaders?: Record<string, string>) =>
    request<any>(`/models/${encodeURIComponent(id)}/`, {
      method: 'PUT',
      body: JSON.stringify(data),
      ...(auditHeaders ? { headers: auditHeaders } : {})
    }),
  deleteModel: (id: string, confirmPostCutting = false) =>
    request<any>(
      `/models/${encodeURIComponent(id)}/${confirmPostCutting ? '?confirm_post_cutting=1' : ''}`,
      { method: 'DELETE' }
    ),
  // فحص واسترداد خامات وإكسسوارات الموديلات المحذوفة سابقاً (sudo / مدير النظام / رقابة الخامات)
  refundDeletedInventory: () =>
    request<{
      status: string;
      total_deleted_models: number;
      total_models_refunded: number;
      total_fabric_quantity: number;
      total_accessories_quantity: number;
      total_packaging_quantity?: number;
      refunded_models: any[];
    }>('/models/refund_deleted_inventory/', { method: 'POST' }),
  // رقابة الخامات والانحرافات (Material Anomaly & Tampering Monitor)
  getMaterialAnomalies: (params?: { status?: string; anomaly_type?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.anomaly_type && params.anomaly_type !== 'all') qs.set('anomaly_type', params.anomaly_type);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<import('../types').MaterialAnomalyListResponse>(`/material-anomalies/${suffix}`);
  },
  ignoreMaterialAnomaly: (id: number, resolutionNote?: string) =>
    request<import('../types').MaterialAnomalyEventItem>(`/material-anomalies/${id}/ignore/`, {
      method: 'POST',
      body: JSON.stringify({ resolution_note: resolutionNote || '' })
    }),
  revertMaterialAnomaly: (id: number, resolutionNote?: string) =>
    request<import('../types').MaterialAnomalyEventItem>(`/material-anomalies/${id}/revert/`, {
      method: 'POST',
      body: JSON.stringify({ resolution_note: resolutionNote || '' })
    }),
  correctMaterialAnomaly: (id: number, correctedValue: number | string, resolutionNote?: string) =>
    request<import('../types').MaterialAnomalyEventItem>(`/material-anomalies/${id}/correct/`, {
      method: 'POST',
      body: JSON.stringify({
        corrected_value: correctedValue,
        resolution_note: resolutionNote || ''
      })
    }),
  bulkApproveMaterialAnomalies: (payload: {
    anomaly_ids?: number[];
    anomaly_type?: string;
    search?: string;
    include_critical?: boolean;
    resolution_note?: string;
  }) =>
    request<import('../types').MaterialAnomalyBulkApproveResponse>(
      '/material-anomalies/bulk-approve/',
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  promoteMaterialAnomalyConsumable: (id: number, resolutionNote?: string) =>
    request<import('../types').MaterialAnomalyPromoteConsumableResponse>(
      `/material-anomalies/${id}/promote-consumable/`,
      {
        method: 'POST',
        body: JSON.stringify({ resolution_note: resolutionNote || '' })
      }
    ),
  getFabricAudit: () =>
    request<import('../types').FabricAuditResponse>('/material-anomalies/fabric-audit/', {
      cache: 'no-store'
    }),
  reconcileFabricAudit: (payload: {
    model_id: string | number;
    fabric_color_id: string | number;
    mode: 'sync_to_planned' | 'sync_to_actual_cut';
    note?: string;
  }) =>
    request<any>('/material-anomalies/fabric-audit/reconcile/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  reconcileFabricAuditBatch: (payload: {
    items: import('../types').FabricAuditBatchReconcileItemInput[];
    mode: import('../types').FabricReconcileMode;
    note?: string;
  }) =>
    request<import('../types').FabricAuditBatchReconcileResult>(
      '/material-anomalies/fabric-audit/reconcile-batch/',
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  updateModelPlan: (modelId: string, data: any, auditHeaders?: Record<string, string>) => {
    const send = () =>
      request<any>(`/models/${encodeURIComponent(modelId)}/update_plan/`, {
        method: 'POST',
        body: JSON.stringify(data),
        ...(auditHeaders ? { headers: auditHeaders } : {})
      });
    const previous = modelPlanQueues.get(modelId) || Promise.resolve();
    const queued = previous.catch(() => undefined).then(send);
    modelPlanQueues.set(modelId, queued);
    queued
      .catch(() => undefined)
      .then(() => {
        if (modelPlanQueues.get(modelId) === queued) modelPlanQueues.delete(modelId);
      });
    return queued;
  },
  createModelRequirement: (data: any) =>
    request<any>('/model-requirements/', { method: 'POST', body: JSON.stringify(data) }),
  updateModelRequirement: (id: string, data: any, auditHeaders?: Record<string, string>) =>
    request<any>(`/model-requirements/${encodeURIComponent(id)}/`, {
      method: 'PUT',
      body: JSON.stringify(data),
      ...(auditHeaders ? { headers: auditHeaders } : {})
    }),
  deleteModelRequirement: (id: string) =>
    request<any>(`/model-requirements/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  createModelAccessory: (data: any) =>
    request<any>('/model-accessories/', { method: 'POST', body: JSON.stringify(data) }),
  updateModelAccessory: (id: string, data: any, auditHeaders?: Record<string, string>) =>
    request<any>(`/model-accessories/${encodeURIComponent(id)}/`, {
      method: 'PUT',
      body: JSON.stringify(data),
      ...(auditHeaders ? { headers: auditHeaders } : {})
    }),
  deleteModelAccessory: (id: string) =>
    request<any>(`/model-accessories/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  issueFabricToCutting: (
    modelId: string,
    userName?: string,
    extraData?: { reqQuantities?: Record<string, number>; accQuantities?: Record<string, number> }
  ) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/issue_fabric_to_cutting/`, {
      method: 'POST',
      body: JSON.stringify({ user_name: userName, ...(extraData || {}) })
    }),
  issueAccessories: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/issue_accessories/`, {
      method: 'POST',
      body: JSON.stringify(data || {})
    }),
  returnFabricFromCutting: (
    modelId: string,
    requirementId: string,
    quantity: number,
    userName?: string,
    notes?: string,
    defectQuantity?: number
  ) =>
    request<{
      message: string;
      model: any;
      requirement: any;
      color: any;
      transaction: any;
      defect_transaction?: any;
    }>(
      `/models/${encodeURIComponent(modelId)}/return_fabric_to_warehouse/`,
      {
        method: 'POST',
        body: JSON.stringify({
          requirement_id: requirementId,
          quantity,
          defect_quantity: defectQuantity || 0,
          user_name: userName,
          notes
        }),
        // تسجيل الحركة في سجل تدقيق قسم القص بدلاً من قسم التصميم.
        headers: { 'X-Audit-Section': 'القص' }
      }
    ),
  closeCuttingFabricSurplus: (
    modelId: string,
    payload: {
      fabric_color_id: string | number;
      disposition_type: import('../types').CuttingFabricDispositionType;
      weight_kg: number;
      note?: string;
    }
  ) =>
    request<{
      message: string;
      disposition: import('../types').CuttingFabricDispositionItem;
      ledger: {
        trims_details_kg: number;
        cutting_waste_kg: number;
        closed_disposition_kg: number;
        returnable_surplus_kg: number;
        dispositions: import('../types').CuttingFabricDispositionItem[];
      };
      requirements: import('../types').ModelRequirement[];
    }>(`/models/${encodeURIComponent(modelId)}/close-fabric-surplus/`, {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: { 'X-Audit-Section': 'القص' }
    }),
  deleteCuttingFabricDisposition: (modelId: string, dispositionId: number) =>
    request<{
      message: string;
      deleted_disposition_id: number;
      ledger: {
        trims_details_kg: number;
        cutting_waste_kg: number;
        closed_disposition_kg: number;
        returnable_surplus_kg: number;
        dispositions: import('../types').CuttingFabricDispositionItem[];
      };
      requirements: import('../types').ModelRequirement[];
    }>(
      `/models/${encodeURIComponent(modelId)}/close-fabric-surplus/${encodeURIComponent(String(dispositionId))}/`,
      {
        method: 'DELETE',
        headers: { 'X-Audit-Section': 'القص' }
      }
    ),
  finishCuttingToQC: (
    modelId: string,
    userName?: string,
    notes?: string,
    parts?: string[],
    routingTarget?: { routingGroupId?: number | null; routingPieceId?: number | null }
  ) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/finish_cutting/`, {
      method: 'POST',
      body: JSON.stringify({
        user_name: userName,
        notes,
        parts,
        ...(routingTarget?.routingGroupId ? { routing_group_id: routingTarget.routingGroupId } : {}),
        ...(routingTarget?.routingPieceId ? { routing_piece_id: routingTarget.routingPieceId } : {})
      })
    }),
  recordQCStageCount: (modelId: string, data: any) =>
    request<{ model: any; qcRecord?: any; qcRecords?: any[] }>(`/models/${encodeURIComponent(modelId)}/record_qc_count/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  finishQCApproval: (modelId: string, userName?: string) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/finish_qc_approval/`, {
      method: 'POST',
      body: JSON.stringify({ user_name: userName })
    }),
  dispatchModelToSewing: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/dispatch_to_sewing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  toggleAccessoriesReady: (modelId: string, ready?: boolean) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/toggle-accessories-ready/`, {
      method: 'POST',
      body: JSON.stringify(ready === undefined ? {} : { ready })
    }),
  finishSewingToQC: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/finish_sewing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  finishQCToProduction: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/finish_qc_to_production/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  addModelTimeline: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/add_timeline/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // المتطلبات الثانوية للموديلات (التصوير / ورق التصوير / الباركود / الكروت)
  getModelSecondaryRequirements: (params?: { search?: string; model_id?: string }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.model_id) qs.set('model_id', params.model_id);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<any[]>(`/model-secondary-requirements/${suffix}`);
  },
  getModelSecondaryRequirement: (modelId: string) =>
    request<any>(`/model-secondary-requirements/${encodeURIComponent(modelId)}/`),
  updateModelSecondaryRequirement: (modelId: string, data: any) =>
    request<any>(`/model-secondary-requirements/${encodeURIComponent(modelId)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),

  // الأسمبلي والأمبالاج (Assembly & Packaging)
  getPackagingRequirement: (modelId: string) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/packaging_requirement/`),
  setPackagingStep: (modelId: string, data: any, auditHeaders?: Record<string, string>) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/set_packaging_step/`, {
      method: 'POST',
      body: JSON.stringify(data),
      ...(auditHeaders ? { headers: auditHeaders } : {})
    }),
  startFinishing: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/start_finishing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  receiveFinishing: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/receive_finishing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  skipFinishing: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/skip_finishing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getFinishingWorkers: () =>
    request<import('../types').FinishingWorkerOption[]>('/finishing-records/workers/'),
  getFinishingDailyLogs: (recordId: string) =>
    request<import('../types').FinishingDailyLogsResponse>(
      `/finishing-records/${encodeURIComponent(recordId)}/daily-logs/`
    ),
  saveFinishingDailyLogs: (
    recordId: string,
    workDate: string,
    entries: Array<{
      employee_id?: number | null;
      worker_name: string;
      color_name?: string;
      size_name?: string;
      quantity?: number;
      is_quantity_manual?: boolean;
      stage_task?: string;
      notes?: string;
    }>
  ) =>
    request<{
      finishing_record_id: string;
      work_date: string;
      entries: import('../types').FinishingDailyLogEntry[];
      logged_days_count: number;
      total_logged_entries: number;
    }>(`/finishing-records/${encodeURIComponent(recordId)}/daily-logs/`, {
      method: 'PUT',
      body: JSON.stringify({ work_date: workDate, entries })
    }),
  toggleFinishingDailyReminder: (recordId: string, enabled?: boolean) =>
    request<{ id: string; daily_log_reminder_enabled: boolean }>(
      `/finishing-records/${encodeURIComponent(recordId)}/toggle-reminder/`,
      {
        method: 'POST',
        body: JSON.stringify(enabled === undefined ? {} : { enabled })
      }
    ),
  updateFinishingDefects: (
    recordId: string,
    defectsMatrix: import('../types').FinishingDefectsMatrix
  ) =>
    request<{
      finishingRecord: import('../types').FinishingRecord;
      defects_matrix: import('../types').FinishingDefectsMatrix;
      total_repairs: number;
      total_scrap: number;
      total_shortages: number;
    }>(`/finishing-records/${encodeURIComponent(recordId)}/defects/`, {
      method: 'PUT',
      body: JSON.stringify({ defects_matrix: defectsMatrix })
    }),
  getAssemblyWorkers: (stage?: 'ironing' | 'packing' | 'packaging') =>
    request<import('../types').FinishingWorkerOption[]>(
      `/assembly-records/workers/${stage ? `?stage=${encodeURIComponent(stage)}` : ''}`
    ),
  getAssemblyDailyLogs: (recordId: string) =>
    request<import('../types').FinishingDailyLogsResponse>(
      `/assembly-records/${encodeURIComponent(recordId)}/daily-logs/`
    ),
  saveAssemblyDailyLogs: (
    recordId: string,
    workDate: string,
    entries: Array<{
      employee_id?: number | null;
      worker_name: string;
      color_name?: string;
      size_name?: string;
      quantity?: number;
      is_quantity_manual?: boolean;
      stage_task?: string;
      notes?: string;
    }>
  ) =>
    request<{
      assembly_record_id: string;
      work_date: string;
      entries: import('../types').FinishingDailyLogEntry[];
      logged_days_count: number;
      total_logged_entries: number;
    }>(`/assembly-records/${encodeURIComponent(recordId)}/daily-logs/`, {
      method: 'PUT',
      body: JSON.stringify({ work_date: workDate, entries })
    }),
  toggleAssemblyDailyReminder: (recordId: string, enabled?: boolean) =>
    request<{ id: string; daily_log_reminder_enabled: boolean }>(
      `/assembly-records/${encodeURIComponent(recordId)}/toggle-reminder/`,
      {
        method: 'POST',
        body: JSON.stringify(enabled === undefined ? {} : { enabled })
      }
    ),
  getPackagingVariance: (recordId: string) =>
    request<import('../types').PackagingVarianceResponse>(
      `/assembly-stages/${encodeURIComponent(recordId)}/packaging-variance/`
    ),
  updatePackagingVariance: (
    recordId: string,
    packagingVarianceMatrix: import('../types').PackagingVarianceMatrix
  ) =>
    request<import('../types').PackagingVarianceResponse>(
      `/assembly-stages/${encodeURIComponent(recordId)}/packaging-variance/`,
      {
        method: 'PUT',
        body: JSON.stringify({ packaging_variance_matrix: packagingVarianceMatrix })
      }
    ),
  getModelPackagingExpected: (modelId: string) =>
    request<import('../types').PackagingVarianceResponse>(
      `/models/${encodeURIComponent(modelId)}/packaging-expected/`
    ),
  startIroning: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/start_ironing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  receiveIroning: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/receive_ironing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  skipIroning: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/skip_ironing/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getPartStages: (modelId: string) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/part_stages/`),
  startAssemblyStage: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/start_assembly_stage/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  receiveAssemblyStage: (modelId: string, data: any) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/receive_assembly_stage/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // سجل المراحل والتراجع للموديلات (History / Undo)
  getModelRollbackPreview: (modelId: string) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/rollback-preview/`),
  rollbackModelStage: (
    modelId: string,
    data: {
      target_stage?: string;
      target_step_index?: number;
      scope?: 'model' | 'piece';
      routing_piece_id?: number;
      part_type?: string;
      reason: string;
    }
  ) =>
    request<any>(`/models/${encodeURIComponent(modelId)}/rollback-stage/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getModelStageRollbacks: (params?: { q?: string; model_code?: string }) =>
    request<any[]>(
      `/model-stage-rollbacks/${buildQuery({
        q: params?.q,
        model_code: params?.model_code
      })}`
    ),

  // خامات التشغيل والأمبالاج (Packaging & Operating Materials MRP)
  getPackagingMaterialRules: () => request<any[]>('/packaging-material-rules/'),
  savePackagingMaterialRule: (data: any) =>
    request<any>('/packaging-material-rules/', { method: 'POST', body: JSON.stringify(data) }),
  updatePackagingMaterialRule: (id: string, data: any) =>
    request<any>(`/packaging-material-rules/${encodeURIComponent(id)}/`, {
      method: 'PUT',
      body: JSON.stringify(data)
    }),
  deletePackagingMaterialRule: (id: string) =>
    request<any>(`/packaging-material-rules/${encodeURIComponent(id)}/`, {
      method: 'DELETE'
    }),
  recordPackagingMaterialTransaction: (data: any) =>
    request<{ sizeRule: any; transaction: any }>('/packaging-material-transactions/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // سجلات القص، الفرز، المطابع، والمكن
  getCuttingRecords: () => request<any[]>('/cutting-records/'),
  createCuttingRecord: (data: any) =>
    request<any>('/cutting-records/', { method: 'POST', body: JSON.stringify(data) }),
  updateCuttingRecord: (id: string, data: any, headers?: Record<string, string>) =>
    request<any>(`/cutting-records/${encodeURIComponent(id)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data),
      ...(headers ? { headers } : {})
    }),
  deleteCuttingRecord: (id: string, headers?: Record<string, string>) =>
    request<any>(`/cutting-records/${encodeURIComponent(id)}/`, {
      method: 'DELETE',
      ...(headers ? { headers } : {})
    }),
  getQCRecords: () => request<any[]>('/qc-records/'),
  createQCRecord: (data: any) =>
    request<any>('/qc-records/', { method: 'POST', body: JSON.stringify(data) }),
  saveQCMatrix: (data: any) =>
    request<{ model: any; qcRecords: any[] }>('/qc-records/save_matrix/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getDispatches: () => request<any[]>('/dispatches/'),
  createPrintDispatch: (data: any) =>
    request<any>('/dispatches/', { method: 'POST', body: JSON.stringify(data) }),
  updatePrintDispatchStatus: (
    id: string,
    status: string,
    userName?: string,
    auditHeaders?: Record<string, string>,
    receivedQty?: number,
    notes?: string,
    quickReceive?: boolean
  ) =>
    request<any>(`/dispatches/${encodeURIComponent(id)}/update_status/`, {
      method: 'POST',
      body: JSON.stringify({
        status,
        user_name: userName,
        ...(quickReceive ? { quick_receive: true } : { received_qty: receivedQty }),
        notes
      }),
      ...(auditHeaders ? { headers: auditHeaders } : {})
    }),
  skipPrintToSewing: (
    modelId: string,
    pieceType: string,
    userName?: string,
    routingPieceId?: number | null
  ) =>
    request<any>('/dispatches/skip_print/', {
      method: 'POST',
      body: JSON.stringify({
        model_id: modelId,
        piece_type: pieceType,
        user_name: userName,
        ...(routingPieceId ? { routing_piece_id: routingPieceId } : {})
      })
    }),
  getSewingDispatches: () => request<any[]>('/sewing-dispatches/'),
  receiveFromSewing: (
    id: string,
    userName?: string,
    notes?: string,
    receivedQty?: number,
    quickReceive?: boolean
  ) =>
    request<any>(`/sewing-dispatches/${encodeURIComponent(id)}/receive/`, {
      method: 'POST',
      body: JSON.stringify({
        user_name: userName,
        notes,
        ...(quickReceive ? { quick_receive: true } : { received_qty: receivedQty })
      })
    }),

  // التنبيهات، الرسائل الداخلية، وسجل المراقبة
  getNotifications: () => requestWithEtag<any>('/notifications/'),
  getNotificationPreferences: () =>
    request<{ readIds: string[]; dismissedIds?: string[]; snoozed: Record<string, string> }>(
      '/notifications/preferences/'
    ),
  markNotificationRead: (notificationKey: string, meta?: Record<string, any>) =>
    request<{ readIds: string[]; dismissedIds?: string[]; snoozed: Record<string, string> }>(
      '/notifications/mark-read/',
      {
        method: 'POST',
        body: JSON.stringify({ notification_key: notificationKey, ...(meta || {}) })
      }
    ),
  dismissNotification: (notificationKey: string) =>
    request<{
      ok: boolean;
      readIds: string[];
      dismissedIds: string[];
      snoozed: Record<string, string>;
    }>(`/notifications/${encodeURIComponent(notificationKey)}/dismiss/`, {
      method: 'POST',
      body: JSON.stringify({ notification_key: notificationKey })
    }),
  dismissAllNotifications: (keys?: string[]) =>
    request<{
      ok: boolean;
      dismissed_count: number;
      readIds: string[];
      dismissedIds: string[];
      snoozed: Record<string, string>;
    }>('/notifications/dismiss-all/', {
      method: 'POST',
      body: JSON.stringify({ keys: Array.isArray(keys) ? keys : [] })
    }),
  snoozeNotification: (notificationKey: string, hours: number) =>
    request<{ readIds: string[]; dismissedIds?: string[]; snoozed: Record<string, string> }>(
      '/notifications/snooze/',
      {
        method: 'POST',
        body: JSON.stringify({ notification_key: notificationKey, hours })
      }
    ),
  clearSnoozedNotifications: () =>
    request<{ readIds: string[]; dismissedIds?: string[]; snoozed: Record<string, string> }>(
      '/notifications/clear-snoozed/',
      {
        method: 'POST'
      }
    ),
  getInternalMessages: () => request<any[]>('/internal-messages/'),
  sendInternalMessage: (data: any) =>
    request<any>('/internal-messages/', { method: 'POST', body: JSON.stringify(data) }),
  markMessageRead: (id: string) =>
    request<any>(`/internal-messages/${encodeURIComponent(id)}/mark_read/`, { method: 'POST' }),
  getAuditLogs: (params: Record<string, string | number | undefined> = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && String(value).trim() !== '') {
        query.append(key, String(value));
      }
    });
    const qs = query.toString();
    return request<any>(`/audit-logs/${qs ? `?${qs}` : ''}`);
  },
  getAuditLogFilters: () => request<any>('/audit-logs/filters/'),
  logClientAction: (data: {
    section: string;
    action_type?: 'export' | 'print' | 'custom';
    action?: string;
    target_name?: string;
    details: string;
  }) =>
    request<any>('/audit-logs/client-action/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // تصفير بيانات المصنع الانتقائي (sudo فقط)
  factoryReset: (sections: string[], confirmation: string) =>
    request<{
      status: string;
      summary: Record<string, number>;
      total: number;
      sections: string[];
      notes: string[];
    }>('/factory-reset/', {
      method: 'POST',
      body: JSON.stringify({ sections, confirmation })
    }),

  // الموارد البشرية (HR)
  getHRJobTitles: () => request<any[]>('/hr-job-titles/'),
  createHRJobTitle: (data: any) =>
    request<any>('/hr-job-titles/', { method: 'POST', body: JSON.stringify(data) }),
  updateHRJobTitle: (id: string, data: any) =>
    request<any>(`/hr-job-titles/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteHRJobTitle: (id: string) =>
    request<any>(`/hr-job-titles/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getHREmployees: () => request<any[]>('/hr-employees/'),
  createHREmployee: (data: any) =>
    request<any>('/hr-employees/', { method: 'POST', body: JSON.stringify(data) }),
  updateHREmployee: (id: string, data: any) =>
    request<any>(`/hr-employees/${encodeURIComponent(id)}/`, { method: 'PUT', body: JSON.stringify(data) }),
  patchHREmployee: (id: string, data: any) =>
    request<any>(`/hr-employees/${encodeURIComponent(id)}/`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteHREmployee: (id: string) =>
    request<any>(`/hr-employees/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  downloadHREmployeeImportTemplate: () =>
    requestBlob('/hr-employees/import-template/'),
  bulkImportHREmployees: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return requestForm<any>('/hr-employees/bulk-import/', form);
  },
  dismissIncompleteHREmployees: (employeeIds?: Array<string | number>) =>
    request<any>('/hr-employees/dismiss-incomplete/', {
      method: 'POST',
      body: JSON.stringify(employeeIds && employeeIds.length > 0 ? { employee_ids: employeeIds } : {})
    }),
  bulkDeleteIncompleteHREmployees: (employeeIds: Array<string | number>, confirm = true) =>
    request<any>('/hr-employees/bulk-delete-incomplete/', {
      method: 'POST',
      body: JSON.stringify({ employee_ids: employeeIds, confirm })
    }),
  getHRAttendanceSettings: () => request<any>('/hr-attendance-settings/'),
  updateHRAttendanceSettings: (data: any) =>
    request<any>('/hr-attendance-settings/update_settings/', { method: 'POST', body: JSON.stringify(data) }),
  getHRAttendanceRecords: (params?: { month?: string; includePrevWeek?: boolean; employeeId?: string }) => {
    const search = new URLSearchParams();
    if (params?.month) search.set('month', params.month);
    if (params?.includePrevWeek) search.set('include_prev_week', '1');
    if (params?.employeeId) search.set('employee_id', params.employeeId);
    const qs = search.toString();
    return request<any[]>(`/hr-attendance-records/${qs ? `?${qs}` : ''}`);
  },
  createHRAttendanceRecord: (data: any) =>
    request<any>('/hr-attendance-records/', { method: 'POST', body: JSON.stringify(data) }),
  updateHRAttendanceRecord: (id: string, data: any) =>
    request<any>(`/hr-attendance-records/${encodeURIComponent(id)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  deleteHRAttendanceRecord: (id: string) =>
    request<any>(`/hr-attendance-records/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getHRAttendanceStats: (month?: string) =>
    request<any>(`/hr-attendance-records/stats/${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  downloadHRAttendanceTemplate: (month?: string) =>
    requestBlob(`/hr-attendance/import-template/${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  uploadHRAttendanceSheet: (file: File, month?: string) => {
    const form = new FormData();
    form.append('file', file);
    if (month) {
      form.append('month', month);
    }
    return requestForm<any>('/hr-attendance-records/upload-sheet/', form);
  },
  getHRUnmatchedAttendanceCodes: (month?: string) =>
    request<HRUnmatchedCodesResponse>(
      `/hr-attendance/unmatched/${month ? `?month=${encodeURIComponent(month)}` : ''}`
    ),
  resolveHRUnmatchedAttendanceCode: (payload: {
    biometric_code: string;
    employee_id: string;
    update_employee_code?: boolean;
    month?: string;
  }) =>
    request<{
      biometric_code: string;
      employee_id: string;
      employee_name: string;
      employee_code: string;
      employee_code_updated: boolean;
      imported: number;
      updated: number;
      resolved_punches: number;
      locked_skipped: number;
      months: string[];
      remaining_codes: number;
    }>('/hr-attendance/unmatched/resolve/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  dismissHRUnmatchedAttendanceCodes: (payload: {
    biometric_code?: string;
    biometric_codes?: string[];
    dismiss_all?: boolean;
    month?: string;
  }) =>
    request<{
      dismissed_codes: string[];
      dismissed_codes_count: number;
      deleted_punches_count: number;
      remaining_codes: number;
    }>('/hr-attendance/unmatched/dismiss/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  reapplyHRAttendanceRules: (month?: string, preserveDecisions = true) =>
    request<any>(`/hr-attendance-records/reapply-rules/${month ? `?month=${encodeURIComponent(month)}` : ''}`, {
      method: 'POST',
      body: JSON.stringify({ preserve_decisions: preserveDecisions })
    }),
  getHRPayrollSnapshot: (month: string) =>
    request<{ is_locked: boolean; month: string; snapshot: any | null }>(
      `/hr-payroll-snapshots/for-month/?month=${encodeURIComponent(month)}`
    ),
  getHRPayrollPreview: (month: string, asOf?: 'today') =>
    request<{
      is_locked: boolean;
      month: string;
      snapshot: any | null;
      rows: any[];
      totals: any;
      settings_snapshot: any;
    }>(
      `/hr-payroll-snapshots/preview/?month=${encodeURIComponent(month)}${asOf ? `&as_of=${encodeURIComponent(asOf)}` : ''}`
    ),
  lockHRPayroll: (month: string, notes = '') =>
    request<{ is_locked: boolean; month: string; snapshot: any }>('/hr-payroll-snapshots/lock/', {
      method: 'POST',
      body: JSON.stringify({ month, notes })
    }),
  unlockHRPayroll: (month: string) =>
    request<{ is_locked: boolean; month: string; status: string }>('/hr-payroll-snapshots/unlock/', {
      method: 'POST',
      body: JSON.stringify({ month })
    }),
  getHRPenalties: (month?: string) =>
    request<any[]>(`/hr-penalties/${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  createHRPenalty: (data: any) =>
    request<any>('/hr-penalties/', { method: 'POST', body: JSON.stringify(data) }),
  updateHRPenalty: (id: string, data: any) =>
    request<any>(`/hr-penalties/${encodeURIComponent(id)}/`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteHRPenalty: (id: string) =>
    request<any>(`/hr-penalties/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getHRLoans: (month?: string) =>
    request<any[]>(`/hr-loans/${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  createHRLoan: (data: any) =>
    request<any>('/hr-loans/', { method: 'POST', body: JSON.stringify(data) }),
  updateHRLoan: (id: string, data: any) =>
    request<any>(`/hr-loans/${encodeURIComponent(id)}/`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteHRLoan: (id: string) =>
    request<any>(`/hr-loans/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  splitHRLoanInstallments: (id: string, installments_count: number) =>
    request<any>(`/hr-loans/${encodeURIComponent(id)}/split-installments/`, {
      method: 'POST',
      body: JSON.stringify({ installments_count })
    }),
  getHRBonusPlans: () => request<any[]>('/hr-bonus-plans/'),
  createHRBonusPlan: (data: any) =>
    request<any>('/hr-bonus-plans/', { method: 'POST', body: JSON.stringify(data) }),
  updateHRBonusPlan: (id: string, data: any) =>
    request<any>(`/hr-bonus-plans/${encodeURIComponent(id)}/`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteHRBonusPlan: (id: string) =>
    request<any>(`/hr-bonus-plans/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getHRDirectBonuses: (month?: string) =>
    request<any[]>(`/hr-direct-bonuses/${month ? `?month=${encodeURIComponent(month)}` : ''}`),
  createHRDirectBonus: (data: any) =>
    request<any>('/hr-direct-bonuses/', { method: 'POST', body: JSON.stringify(data) }),
  updateHRDirectBonus: (id: string, data: any) =>
    request<any>(`/hr-direct-bonuses/${encodeURIComponent(id)}/`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteHRDirectBonus: (id: string) =>
    request<any>(`/hr-direct-bonuses/${encodeURIComponent(id)}/`, { method: 'DELETE' }),
  getHRReports: (params?: { year?: number; from?: string; to?: string }) => {
    const search = new URLSearchParams();
    if (params?.year) search.set('year', String(params.year));
    if (params?.from) search.set('from', params.from);
    if (params?.to) search.set('to', params.to);
    const suffix = search.toString();
    return request<any>(`/hr-reports/${suffix ? `?${suffix}` : ''}`);
  },

  // التقارير والإحصائيات (Reports & Statistics v3)
  getModelsReport: (params?: {
    metric?: 'models' | 'pieces';
    period?: 'all' | 'this_month' | '30d' | 'custom';
    date_from?: string;
    date_to?: string;
    brand_id?: string;
    composition?: string;
    model_type?: string;
    stage?: string;
    milestone?: ReportMilestoneKey;
    size_id?: string;
    gender?: 'boys' | 'girls';
  }) =>
    request<ModelsReportResponse>(
      `/reports/models/${buildQuery({
        metric: params?.metric,
        period: params?.period,
        date_from: params?.date_from,
        date_to: params?.date_to,
        brand_id: params?.brand_id,
        composition: params?.composition,
        model_type: params?.model_type,
        stage: params?.stage,
        milestone: params?.milestone,
        size_id: params?.size_id,
        gender: params?.gender
      })}`
    ),
  getProductionReport: (params?: { period?: string; date_from?: string; date_to?: string }) =>
    request<ProductionDepartmentsResponse>(
      `/reports/production/${buildQuery({
        period: params?.period,
        date_from: params?.date_from,
        date_to: params?.date_to
      })}`
    ),
  getVelocityMonitor: (params?: {
    department?: VelocityDepartmentKey;
    unit?: VelocityUnitKey;
    period?: VelocityPeriodKey;
    granularity?: VelocityGranularityKey;
    date_from?: string;
    date_to?: string;
    brand_id?: string;
  }) =>
    request<VelocityMonitorAnalytics>(
      `/reports/velocity-monitor/${buildQuery({
        department: params?.department,
        unit: params?.unit,
        period: params?.period,
        granularity: params?.granularity,
        date_from: params?.date_from,
        date_to: params?.date_to,
        brand_id: params?.brand_id
      })}`
    ),
  getVelocityMonitors: (includeData = true) =>
    request<{ monitors: PinnedVelocityMonitor[] }>(
      `/reports/velocity-monitors/${buildQuery({ include_data: includeData ? '1' : '0' })}`
    ),
  createVelocityMonitor: (data: {
    title?: string;
    department: VelocityDepartmentKey;
    unit: VelocityUnitKey;
    period: VelocityPeriodKey;
    granularity: VelocityGranularityKey;
    brand_id?: string;
    custom_date_from?: string;
    custom_date_to?: string;
    sort_order?: number;
  }) =>
    request<PinnedVelocityMonitor>('/reports/velocity-monitors/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateVelocityMonitor: (
    id: number,
    data: Partial<{
      title: string;
      department: VelocityDepartmentKey;
      unit: VelocityUnitKey;
      period: VelocityPeriodKey;
      granularity: VelocityGranularityKey;
      brand_id: string;
      custom_date_from: string;
      custom_date_to: string;
      sort_order: number;
    }>
  ) =>
    request<PinnedVelocityMonitor>(`/reports/velocity-monitors/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  deleteVelocityMonitor: (id: number) =>
    request<{ deleted: boolean; id: number }>(`/reports/velocity-monitors/${id}/`, {
      method: 'DELETE'
    }),
  getProductionSpeedReport: (params?: {
    departments?: ProductionSpeedDepartmentKey[] | string;
    period?: ProductionSpeedPeriodKey;
    date_from?: string;
    date_to?: string;
    granularity?: ProductionSpeedGranularityKey;
    unit?: ProductionSpeedUnitKey;
    brand?: string;
    workers?: string[];
    stage_tasks?: string[];
  }) => {
    const deptsParam = Array.isArray(params?.departments)
      ? params?.departments.join(',')
      : params?.departments;
    const workersParam = params?.workers?.length ? params.workers.join(',') : undefined;
    const tasksParam = params?.stage_tasks?.length ? params.stage_tasks.join(',') : undefined;
    return request<ProductionSpeedResponse>(
      `/reports/production-speed/${buildQuery({
        departments: deptsParam || undefined,
        period: params?.period,
        date_from: params?.date_from,
        date_to: params?.date_to,
        granularity: params?.granularity,
        unit: params?.unit,
        brand: params?.brand || undefined,
        workers: workersParam,
        stage_tasks: tasksParam
      })}`
    );
  },
  getQualityReport: (params?: {
    search?: string;
    sort?: string;
    date_from?: string;
    date_to?: string;
  }) =>
    request<QualityShortageResponse>(
      `/reports/quality/${buildQuery({
        search: params?.search,
        sort: params?.sort,
        date_from: params?.date_from,
        date_to: params?.date_to
      })}`
    ),
  getModelStageWaterfall: (modelId: number | string) =>
    request<ModelStageWaterfallResponse>(
      `/reports/quality/stages/${buildQuery({ model_id: modelId })}`
    ),
  getDepartmentTargets: () => request<DepartmentTargetsResponse>('/reports/targets/'),
  saveDepartmentTargets: (targets: DepartmentTargetsMap) =>
    request<DepartmentTargetsResponse>('/reports/targets/', {
      method: 'POST',
      body: JSON.stringify({ targets })
    }),

  // تقييم الورش (Workshop Evaluations)
  getWorkshopEvaluations: () => request<WorkshopEvaluation[]>('/workshop-evaluations/'),
  submitWorkshopEvaluation: (data: {
    workshop_id?: string;
    workshop_name: string;
    stage: import('../types').WorkshopEvaluationStage;
    model_id: string;
    print_dispatch_id?: string;
    sewing_dispatch_id?: string;
    finishing_record_id?: string;
    assembly_stage_record_id?: string;
    delivery_timeliness: number;
    work_quality: number;
    finishing_quality: number;
    criteria_scores?: Record<string, number>;
    notes?: string;
    evaluated_by?: string;
  }) =>
    request<WorkshopEvaluation>('/workshop-evaluations/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getWorkshopEvaluationsReport: (params?: {
    category?: string;
    search?: string;
    sort?: string;
    date_from?: string;
    date_to?: string;
  }) =>
    request<WorkshopEvaluationsReportResponse>(
      `/reports/workshop-evaluations/${buildQuery({
        category: params?.category,
        search: params?.search,
        sort: params?.sort,
        date_from: params?.date_from,
        date_to: params?.date_to
      })}`
    ),

  // المصانع / البراندات (Factories / Brands)
  getFactories: () => request<FactoryBrand[]>('/factories/'),
  createFactory: (data: {
    name: string;
    subtitle?: string;
    phone?: string;
    address?: string;
    invoice_note?: string;
    logo_url?: string;
    is_active?: boolean;
  }) =>
    request<FactoryBrand>('/factories/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateFactory: (
    id: string,
    data: {
      name?: string;
      subtitle?: string;
      phone?: string;
      address?: string;
      invoice_note?: string;
      logo_url?: string;
      is_active?: boolean;
    }
  ) =>
    request<FactoryBrand>(`/factories/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  deleteFactory: (id: string) =>
    request<void>(`/factories/${id}/`, {
      method: 'DELETE'
    }),

  // قسم الدست (Dozens Packing)
  getDozens: () => request<DozensDashboardResponse>('/dozens/'),
  startDozenRun: (modelId: string) =>
    request<DozenProductionRunItem>('/dozens/start/', {
      method: 'POST',
      body: JSON.stringify({ model_id: modelId })
    }),
  recordDozenBatch: (
    runId: string,
    data: { dozens_count: number; extra_pieces?: number; notes?: string }
  ) =>
    request<
      DozenProductionRunItem & {
        finished_goods_stock?: FinishedGoodsStockItem;
      }
    >(`/dozens/${runId}/record-batch/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  toggleDozenShelve: (runId: string, data: { shelved: boolean; note?: string }) =>
    request<DozenProductionRunItem>(`/dozens/${runId}/toggle-shelve/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // مخزن الإنتاج التام (Finished Goods Warehouse)
  getFinishedGoods: (params?: { factory?: string; farsha?: string; search?: string }) =>
    request<FinishedGoodsStockItem[]>(
      `/finished-goods/${buildQuery({
        factory: params?.factory,
        farsha: params?.farsha,
        search: params?.search
      })}`
    ),
  updateFinishedGoods: (
    id: string,
    data: { farsha_number?: string; unit_price?: number; description?: string }
  ) =>
    request<FinishedGoodsStockItem>(`/finished-goods/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),

  // قسم الحسابات: المواسم المالية وتقفيل المواسم وترحيل الأرصدة
  getAccountingSeasons: () =>
    request<AccountingSeason[]>('/accounting/seasons/'),
  createAccountingSeason: (data: {
    name: string;
    start_date?: string;
    end_date?: string | null;
    notes?: string;
    set_as_current?: boolean;
  }) =>
    request<AccountingSeason>('/accounting/seasons/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  setCurrentAccountingSeason: (id: string) =>
    request<AccountingSeason>(`/accounting/seasons/${encodeURIComponent(id)}/set-current/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  getAccountingSeasonClosingPreview: (id: string) =>
    request<SeasonClosingPreview>(
      `/accounting/seasons/${encodeURIComponent(id)}/closing-preview/`
    ),
  closeAccountingSeason: (
    id: string,
    data: {
      next_season_id?: string;
      next_season_name?: string;
      next_season_start_date?: string;
      next_season_notes?: string;
      end_date?: string;
      settled_customers?: string[];
      settlement_method?: CustomerPaymentMethod;
    }
  ) =>
    request<SeasonCloseResult>(`/accounting/seasons/${encodeURIComponent(id)}/close/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // قسم الحسابات: محفظة الشيكات الكاملة (Cheques Portfolio)
  getAccountingCheques: (params?: {
    season_id?: string;
    status?: ChequeStatus | '';
    customer_id?: string;
    search?: string;
    due_soon?: boolean;
  }) =>
    request<AccountingCheque[]>(
      `/accounting/cheques/${buildQuery({
        season_id: params?.season_id,
        status: params?.status,
        customer_id: params?.customer_id,
        search: params?.search,
        due_soon: params?.due_soon ? '1' : undefined
      })}`
    ),
  getAccountingChequeCustomers: () =>
    request<Array<{ id: string; db_id?: number; name: string; phone: string }>>(
      '/accounting/cheques/customers/'
    ),
  createAccountingCheque: (data: {
    received_from_customer_id: string;
    drawer_name: string;
    cheque_number: string;
    bank_name?: string;
    amount: number;
    received_date?: string;
    due_date: string;
    image_url?: string;
    notes?: string;
    season_id?: string;
  }) =>
    request<AccountingCheque>('/accounting/cheques/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateAccountingCheque: (
    id: string,
    data: {
      drawer_name?: string;
      cheque_number?: string;
      bank_name?: string;
      received_date?: string;
      due_date?: string;
      image_url?: string;
      notes?: string;
    }
  ) =>
    request<AccountingCheque>(`/accounting/cheques/${encodeURIComponent(id)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),
  endorseAccountingCheque: (
    id: string,
    data: {
      endorsed_to_name: string;
      endorsed_date?: string;
      endorsed_notes?: string;
    }
  ) =>
    request<AccountingCheque>(`/accounting/cheques/${encodeURIComponent(id)}/endorse/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateAccountingChequeStatus: (
    id: string,
    status: 'in_portfolio' | 'deposited' | 'collected'
  ) =>
    request<AccountingCheque>(`/accounting/cheques/${encodeURIComponent(id)}/status/`, {
      method: 'POST',
      body: JSON.stringify({ status })
    }),
  markAccountingChequeBounced: (
    id: string,
    data: {
      bounced_date?: string;
      bounce_reason?: string;
    }
  ) =>
    request<AccountingCheque>(`/accounting/cheques/${encodeURIComponent(id)}/mark-bounced/`, {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateAccountingChequeManualCollection: (
    id: string,
    data: {
      manual_collection_status?: ChequeManualCollectionStatus;
      manual_collected_amount?: number;
      manual_collected_date?: string | null;
      manual_collection_notes?: string;
    }
  ) =>
    request<AccountingCheque>(
      `/accounting/cheques/${encodeURIComponent(id)}/manual-collection/`,
      {
        method: 'POST',
        body: JSON.stringify(data)
      }
    ),
  checkChequeDrawer: (name: string) =>
    request<ChequeDrawerCheckResult>(
      `/accounting/cheques/check-drawer/${buildQuery({ name })}`
    ),
  getBadChequeDrawers: () =>
    request<BadChequeDrawerItem[]>('/accounting/cheques/bad-drawers/'),
  addBadChequeDrawer: (data: { drawer_name: string; risk_note?: string }) =>
    request<ChequeManualWarningRecord>('/accounting/cheques/bad-drawers/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  deleteBadChequeDrawer: (id: string) =>
    request<{ detail: string; deleted_id: string }>(
      `/accounting/cheques/bad-drawers/${encodeURIComponent(id)}/`,
      { method: 'DELETE' }
    ),
  getChequeAlertSettings: (season_id?: string) =>
    request<ChequeAlertSettingsResponse>(
      `/accounting/cheques/alert-settings/${buildQuery({ season_id })}`
    ),
  updateChequeAlertSettings: (cheque_alert_days_before: number) =>
    request<ChequeAlertSettingsResponse>('/accounting/cheques/alert-settings/', {
      method: 'PATCH',
      body: JSON.stringify({ cheque_alert_days_before })
    }),

  // قسم الحسابات: حسابات العملاء (Accounting Customers)
  getAccountingCustomers: (params?: {
    search?: string;
    discount_filter?: string;
    sort?: string;
    is_active?: string;
    season_id?: string;
  }) =>
    request<AccountingCustomer[]>(
      `/accounting/customers/${buildQuery({
        search: params?.search,
        discount_filter: params?.discount_filter,
        sort: params?.sort,
        is_active: params?.is_active,
        season_id: params?.season_id
      })}`
    ),
  createAccountingCustomer: (data: {
    name: string;
    discount_percentage: number;
    phone?: string;
    address?: string;
    is_active?: boolean;
  }) =>
    request<AccountingCustomer>('/accounting/customers/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  updateAccountingCustomer: (
    id: string,
    data: {
      name?: string;
      discount_percentage?: number;
      phone?: string;
      address?: string;
      is_active?: boolean;
    }
  ) =>
    request<AccountingCustomer>(`/accounting/customers/${encodeURIComponent(id)}/`, {
      method: 'PATCH',
      body: JSON.stringify(data)
    }),

  // قسم الحسابات: الفواتير (Accounting Invoices)
  getAccountingInvoices: (params?: {
    search?: string;
    status?: string;
    customer?: string;
    date_from?: string;
    date_to?: string;
    sort?: string;
    season_id?: string;
  }) =>
    request<AccountingInvoice[]>(
      `/accounting/invoices/${buildQuery({
        search: params?.search,
        status: params?.status,
        customer: params?.customer,
        date_from: params?.date_from,
        date_to: params?.date_to,
        sort: params?.sort,
        season_id: params?.season_id
      })}`
    ),
  getAccountingInvoice: (id: string) =>
    request<AccountingInvoice>(`/accounting/invoices/${encodeURIComponent(id)}/`),
  getAccountingInvoiceCustomers: () =>
    request<AccountingCustomerOption[]>('/accounting/invoices/customers/'),
  getNextInvoiceNumber: () =>
    request<{ next_invoice_number: number }>('/accounting/invoices/next-number/'),
  lookupInvoiceModel: (code: string) =>
    request<AccountingModelLookupResult>(
      `/accounting/invoices/lookup-model/${buildQuery({ code })}`
    ),
  createAccountingInvoice: (data: {
    customer_id: string;
    season_id?: string;
    factory_id?: string | null;
    invoice_date?: string;
    notes?: string;
    items: Array<{
      model_id?: string;
      model_code: string;
      quantity_pieces: number;
      description?: string;
    }>;
  }) =>
    request<AccountingInvoice>('/accounting/invoices/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  cancelAccountingInvoice: (id: string, cancel_reason?: string) =>
    request<AccountingInvoice>(`/accounting/invoices/${encodeURIComponent(id)}/cancel/`, {
      method: 'POST',
      body: JSON.stringify({ cancel_reason: cancel_reason || '' })
    }),

  // قسم الحسابات: كشف حساب العميل والدفعات والتحصيلات
  getAccountingCustomerStatement: (customerId: string, seasonId?: string) =>
    request<AccountingCustomerStatement>(
      `/accounting/customers/${encodeURIComponent(customerId)}/statement/${buildQuery({
        season_id: seasonId
      })}`
    ),
  getAccountingPayments: (params?: {
    customer_id?: string;
    batch_id?: string;
    status?: string;
    payment_method?: string;
    date_from?: string;
    date_to?: string;
    search?: string;
    season_id?: string;
  }) =>
    request<AccountingCustomerPayment[]>(
      `/accounting/payments/${buildQuery({
        customer_id: params?.customer_id,
        batch_id: params?.batch_id,
        status: params?.status,
        payment_method: params?.payment_method,
        date_from: params?.date_from,
        date_to: params?.date_to,
        search: params?.search,
        season_id: params?.season_id
      })}`
    ),
  getAccountingPaymentCustomers: (season_id?: string) =>
    request<AccountingPaymentCustomerOption[]>(
      `/accounting/payments/customers/${buildQuery({ season_id })}`
    ),
  createAccountingPaymentBatch: (data: CreatePaymentBatchPayload) =>
    request<AccountingPaymentCollectionBatch>('/accounting/payments/batch/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getAccountingPaymentBatches: (params?: {
    season_id?: string;
    date_from?: string;
    date_to?: string;
    search?: string;
  }) =>
    request<AccountingPaymentCollectionBatch[]>(
      `/accounting/payments/batches/${buildQuery({
        season_id: params?.season_id,
        date_from: params?.date_from,
        date_to: params?.date_to,
        search: params?.search
      })}`
    ),
  createAccountingPayment: (data: {
    customer_id: string;
    season_id?: string;
    amount: number;
    payment_date?: string;
    payment_method: CustomerPaymentMethod;
    reference_number?: string;
    cheque_due_date?: string | null;
    drawer_name?: string;
    cheque_number?: string;
    bank_name?: string;
    due_date?: string | null;
    notes?: string;
  }) =>
    request<AccountingCustomerPayment>('/accounting/payments/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  cancelAccountingPayment: (id: string, cancel_reason?: string) =>
    request<AccountingCustomerPayment>(
      `/accounting/payments/${encodeURIComponent(id)}/cancel/`,
      {
        method: 'POST',
        body: JSON.stringify({ cancel_reason: cancel_reason || '' })
      }
    ),

  // قسم الحسابات: الخصومات والتسويات (Discounts & Adjustments)
  getAccountingAdjustments: (params?: {
    season_id?: string;
    customer_id?: string;
    adjustment_type?: CustomerAdjustmentType | '';
    status?: string;
    date_from?: string;
    date_to?: string;
    search?: string;
  }) =>
    request<AccountingCustomerAdjustment[]>(
      `/accounting/adjustments/${buildQuery({
        season_id: params?.season_id,
        customer_id: params?.customer_id,
        adjustment_type: params?.adjustment_type,
        status: params?.status,
        date_from: params?.date_from,
        date_to: params?.date_to,
        search: params?.search
      })}`
    ),
  getAccountingAdjustmentCustomers: (season_id?: string) =>
    request<AccountingAdjustmentCustomerOption[]>(
      `/accounting/adjustments/customers/${buildQuery({ season_id })}`
    ),
  createAccountingAdjustment: (data: {
    customer_id: string;
    season_id?: string;
    adjustment_type: CustomerAdjustmentType;
    adjustment_date?: string;
    amount?: number;
    old_discount_percentage?: number | null;
    new_discount_percentage?: number | null;
    base_amount?: number;
    related_invoice_ids?: string[];
    items_breakdown?: CustomerAdjustmentBreakdownItem[];
    notes?: string;
  }) =>
    request<AccountingCustomerAdjustment>('/accounting/adjustments/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  cancelAccountingAdjustment: (id: string, cancel_reason?: string) =>
    request<AccountingCustomerAdjustment>(
      `/accounting/adjustments/${encodeURIComponent(id)}/cancel/`,
      {
        method: 'POST',
        body: JSON.stringify({ cancel_reason: cancel_reason || '' })
      }
    ),
  simulateAccountingDiscount: (data: {
    customer_id: string;
    season_id?: string;
    test_percentages: number[];
    invoice_ids?: string[];
  }) =>
    request<SimulateDiscountResponse>('/accounting/adjustments/simulate-discount/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  applyAccountingDiscount: (data: {
    customer_id: string;
    season_id?: string;
    new_discount_percentage: number;
    scope: 'future_only' | 'retroactive_credit_note';
    update_customer_default?: boolean;
    invoice_ids?: string[];
    items_breakdown?: CustomerAdjustmentBreakdownItem[];
    adjustment_date?: string;
    notes?: string;
  }) =>
    request<ApplyDiscountResponse>('/accounting/adjustments/apply-discount/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  getAccountingAdjustmentCustomerHistory: (customer_id: string) =>
    request<CustomerAdjustmentHistoryResponse>(
      `/accounting/adjustments/customer-history/${buildQuery({ customer_id })}`
    ),
  getAccountingAdjustmentPurchasedModels: (customer_id: string, season_id?: string) =>
    request<CustomerPurchasedModelsResponse>(
      `/accounting/adjustments/customer-purchased-models/${buildQuery({
        customer_id,
        season_id
      })}`
    ),

  // قسم الحسابات: فواتير مرتجع المبيعات (Accounting Sales Returns)
  getAccountingReturns: (params?: {
    search?: string;
    status?: string;
    customer?: string;
    date_from?: string;
    date_to?: string;
    sort?: string;
    season_id?: string;
  }) =>
    request<AccountingSalesReturn[]>(
      `/accounting/returns/${buildQuery({
        search: params?.search,
        status: params?.status,
        customer: params?.customer,
        date_from: params?.date_from,
        date_to: params?.date_to,
        sort: params?.sort,
        season_id: params?.season_id
      })}`
    ),
  getAccountingReturn: (id: string) =>
    request<AccountingSalesReturn>(`/accounting/returns/${encodeURIComponent(id)}/`),
  getNextSalesReturnNumber: () =>
    request<{ next_return_number: number }>('/accounting/returns/next-number/'),
  lookupReturnCustomerModel: (customerId: string, code: string) =>
    request<AccountingReturnModelLookupResult>(
      `/accounting/returns/lookup-customer-model/${buildQuery({
        customer_id: customerId,
        code
      })}`
    ),
  createAccountingReturn: (data: {
    customer_id: string;
    season_id?: string;
    factory_id?: string | null;
    return_date?: string;
    discount_percentage?: number;
    reason?: string;
    notes?: string;
    items: Array<{
      model_id?: string;
      model_code: string;
      quantity_pieces: number;
      description?: string;
    }>;
  }) =>
    request<AccountingSalesReturn>('/accounting/returns/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),
  cancelAccountingReturn: (id: string, cancel_reason?: string) =>
    request<AccountingSalesReturn>(
      `/accounting/returns/${encodeURIComponent(id)}/cancel/`,
      {
        method: 'POST',
        body: JSON.stringify({ cancel_reason: cancel_reason || '' })
      }
    ),

  // لوحة المتابعة الصباحية للإدارة (Executive Dashboard + Dismiss / Snooze)
  getExecutiveDashboard: () =>
    request<ExecutiveDashboardPayload>('/executive-dashboard/'),
  executiveDashboardAlertAction: (data: {
    alert_key: string;
    category?: DashboardAlertCategory;
    action: DashboardAlertActionType;
    snooze_days?: number;
    snooze_until?: string;
    note?: string;
  }) =>
    request<{ ok: boolean; state: Record<string, any> }>('/executive-dashboard/alert-action/', {
      method: 'POST',
      body: JSON.stringify(data)
    }),

  // تقرير التكلفة والربحية لكل موديل (صلاحية عليا: view_model_costing_profitability)
  getModelCostingReport: (params?: {
    factory_id?: string;
    search?: string;
    pricing_status?: string;
    sort?: string;
  }) =>
    request<ModelCostingReportPayload>(
      `/reports/model-costing/${buildQuery({
        factory_id: params?.factory_id,
        search: params?.search,
        pricing_status: params?.pricing_status,
        sort: params?.sort
      })}`
    ),

  // -------------------------------------------------------------------------
  // نظام الرسائل والشات الداخلي المتكامل للمصنع
  // -------------------------------------------------------------------------
  getChatContacts: () =>
    request<{ contacts: ChatContact[] }>('/chat/contacts/'),

  getChatConversations: () =>
    request<{
      conversations: ChatConversation[];
      total_unread_count: number;
      unread_mentions_count?: number;
    }>('/chat/conversations/'),

  createDirectConversation: (target_user_id: string) =>
    request<ChatConversation>('/chat/conversations/', {
      method: 'POST',
      body: JSON.stringify({ conversation_type: 'direct', target_user_id })
    }),

  createGroupConversation: (title: string, member_ids: string[]) =>
    request<ChatConversation>('/chat/conversations/', {
      method: 'POST',
      body: JSON.stringify({ conversation_type: 'group', title, member_ids })
    }),

  renameGroupConversation: (conversationId: number, title: string) =>
    request<ChatConversation>(`/chat/conversations/${conversationId}/`, {
      method: 'PATCH',
      body: JSON.stringify({ title })
    }),

  addGroupMembers: (conversationId: number, user_ids: string[]) =>
    request<ChatConversation & { added_count: number }>(
      `/chat/conversations/${conversationId}/members/`,
      {
        method: 'POST',
        body: JSON.stringify({ user_ids })
      }
    ),

  removeGroupMember: (conversationId: number, userKey: string) =>
    request<ChatConversation & { removed_user_key: string }>(
      `/chat/conversations/${conversationId}/members/${encodeURIComponent(userKey)}/`,
      { method: 'DELETE' }
    ),

  leaveGroupConversation: (conversationId: number) =>
    request<ChatConversation>(`/chat/conversations/${conversationId}/leave/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  getChatMessages: (
    conversationId: number,
    params?: { after_id?: number; before_id?: number; limit?: number; search?: string }
  ) =>
    request<{
      conversation_id: number;
      messages: ChatMessage[];
      pinned_messages?: ChatMessage[];
      has_more: boolean;
      search?: string;
    }>(
      `/chat/conversations/${conversationId}/messages/${buildQuery({
        after_id: params?.after_id,
        before_id: params?.before_id,
        limit: params?.limit,
        search: params?.search
      })}`
    ),

  sendChatMessage: (
    conversationId: number,
    payload: {
      message_type: ChatMessageType;
      content?: string;
      media_url?: string;
      media_storage_key?: string;
      audio_duration_seconds?: number;
      attached_model_id?: string;
      attached_model_snapshot?: Partial<ChatModelCardSnapshot>;
      reply_to_id?: number | null;
      mentioned_user_keys?: string[];
      mentions_all?: boolean;
      require_ack?: boolean;
    }
  ) =>
    request<ChatMessage>(`/chat/conversations/${conversationId}/messages/`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  getChatConversationMedia: (conversationId: number) =>
    request<ChatConversationMediaResponse>(`/chat/conversations/${conversationId}/media/`),

  toggleChatConversationMute: (conversationId: number, is_muted?: boolean) =>
    request<{ conversation_id: number; is_muted: boolean }>(
      `/chat/conversations/${conversationId}/toggle-mute/`,
      {
        method: 'POST',
        body: JSON.stringify(is_muted !== undefined ? { is_muted } : {})
      }
    ),

  updateChatBotAlerts: (conversationId: number, auto_alert_topics: ChatBotAlertTopic[]) =>
    request<ChatConversation>(`/chat/conversations/${conversationId}/bot-alerts/`, {
      method: 'PATCH',
      body: JSON.stringify({ auto_alert_topics })
    }),

  // حزمة A: البحث الشامل السريع (Cmd+K / Ctrl+K)
  globalSearch: (q: string, limit = 8) =>
    request<GlobalSearchResponse>(`/global-search/${buildQuery({ q, limit })}`),

  // حزمة A: ملاحظات وتايم لاين الموديل (Odoo Chatter)
  getModelChatter: (modelId: string, filter: 'all' | 'notes' | 'system' = 'all') =>
    request<ModelChatterResponse>(
      `/models/${encodeURIComponent(modelId)}/chatter/${buildQuery({ filter })}`
    ),

  postModelChatter: (
    modelId: string,
    payload: {
      body: string;
      mentioned_user_keys?: string[];
      attachment_url?: string;
    }
  ) =>
    request<ModelChatterItem>(`/models/${encodeURIComponent(modelId)}/chatter/`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  // حزمة A: نسخ كموديل جديد (Duplicate Model)
  duplicateModel: (
    modelId: string,
    payload: {
      new_model_code: string;
      copy_fabrics?: boolean;
      copy_accessories?: boolean;
      copy_sizes?: boolean;
    }
  ) =>
    request<DuplicateModelResponse>(`/models/${encodeURIComponent(modelId)}/duplicate/`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  // خط سير الموديل الديناميكي (Visual Node-Based Production Routing)
  getModelRouting: (modelId: string) =>
    request<ModelRoutingResponse>(`/models/${encodeURIComponent(modelId)}/routing/`),
  saveModelRouting: (modelId: string, payload: ModelRoutingPayload) =>
    request<ModelRoutingResponse>(`/models/${encodeURIComponent(modelId)}/routing/`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  previewRoutingConversion: (modelId: string, payload: ModelRoutingPayload) =>
    request<RoutingConversionPreviewResponse>(
      `/models/${encodeURIComponent(modelId)}/routing-conversion-preview/`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  convertToDynamicRouting: (modelId: string, payload: RoutingConversionExecutePayload) =>
    request<ModelRoutingResponse & { conversion_mode?: string; refund_summary?: any }>(
      `/models/${encodeURIComponent(modelId)}/convert-to-dynamic-routing/`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),

  forwardChatMessage: (messageId: number, target_conversation_ids: number[]) =>
    request<{
      source_message_id: number;
      forwarded_count: number;
      forwarded_messages: ChatMessage[];
    }>(`/chat/messages/${messageId}/forward/`, {
      method: 'POST',
      body: JSON.stringify({ target_conversation_ids })
    }),

  togglePinChatMessage: (messageId: number) =>
    request<ChatMessage>(`/chat/messages/${messageId}/toggle-pin/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  reactToChatMessage: (messageId: number, emoji: ChatReactionEmoji) =>
    request<{
      message_id: number;
      emoji: ChatReactionEmoji;
      action: 'added' | 'removed';
      reactions: ChatMessageReactionGroup[];
      message: ChatMessage;
    }>(`/chat/messages/${messageId}/react/`, {
      method: 'POST',
      body: JSON.stringify({ emoji })
    }),

  acknowledgeChatMessage: (messageId: number) =>
    request<{
      message_id: number;
      require_ack: boolean;
      ack_count: number;
      total_recipients: number;
      has_acked: boolean;
      acked_by: ChatMessageAckEntry[];
      acked_names: string[];
      pending_by: ChatMessagePendingAckUser[];
      pending_names: string[];
      message: ChatMessage;
    }>(`/chat/messages/${messageId}/acknowledge/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  toggleSaveChatMessage: (messageId: number) =>
    request<{ message_id: number; is_saved: boolean }>(`/chat/messages/${messageId}/toggle-save/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  getChatSavedMessages: () =>
    request<{ count: number; saved_messages: ChatSavedMessageItem[] }>('/chat/saved/'),

  markChatConversationRead: (conversationId: number) =>
    request<{ conversation_id: number; unread_count: number; total_unread_count: number }>(
      `/chat/conversations/${conversationId}/mark-read/`,
      {
        method: 'POST',
        body: JSON.stringify({})
      }
    ),

  deleteChatMessage: (messageId: number, hardDelete = false) =>
    request<ChatMessage & { deleted?: boolean; hard_deleted?: boolean }>(
      `/chat/messages/${messageId}/${hardDelete ? '?hard_delete=true' : ''}`,
      { method: 'DELETE' }
    ),

  getChatDeletedAudit: () =>
    request<{
      count: number;
      retention_hours: number;
      deleted_messages: ChatDeletedAuditMessage[];
    }>('/chat/deleted-audit/'),

  uploadChatMedia: (
    file: File | Blob,
    mediaType: 'image' | 'voice',
    audioDurationSeconds?: number
  ) => {
    const form = new FormData();
    const filename =
      file instanceof File
        ? file.name
        : mediaType === 'voice'
          ? 'voice-note.webm'
          : 'chat-image.jpg';
    form.append('file', file, filename);
    form.append('media_type', mediaType);
    if (audioDurationSeconds !== undefined) {
      form.append('audio_duration_seconds', String(Math.round(audioDurationSeconds)));
    }
    return requestForm<ChatMediaUploadResponse>('/chat/upload-media/', form);
  },

  sendChatRing: (payload: { target_user_id?: string; conversation_id?: number }) =>
    request<{
      id: number;
      conversation_id: number | null;
      cooldown_seconds: number;
      expires_at: string;
    }>('/chat/ring/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  dismissChatRing: (ringId: number) =>
    request<{ id: number; is_dismissed: boolean }>(`/chat/ring/${ringId}/dismiss/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  sendChatTyping: (conversation_id: number | null, mode: ChatTypingMode) =>
    request<{ ok: boolean }>('/chat/typing/', {
      method: 'POST',
      body: JSON.stringify({ conversation_id, mode })
    }),

  getChatPulse: () => request<ChatPulseResponse>('/chat/pulse/'),

  // -------------------------------------------------------------------------
  // Unified Tasks Hub (قائمة المهام — شخصية + موكلة + توقيف مراحل الموديلات)
  // -------------------------------------------------------------------------
  getTasksSummary: () => requestWithEtag<TasksSummaryResponse>('/tasks/summary/'),

  checkPersonalTaskReminders: () =>
    request<PersonalReminderCheckResponse>('/tasks/personal/check-reminders/'),

  getTaskAssignees: () => request<{ assignees: TaskAssigneeOption[] }>('/tasks/assignees/'),

  getPersonalTasks: (statusFilter?: 'active' | 'completed') => {
    const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
    return request<{ results: PersonalTaskItem[]; active_count: number; completed_count: number }>(
      `/tasks/personal/${qs}`
    );
  },

  createPersonalTask: (payload: { title: string; notes?: string; due_at?: string | null }) =>
    request<PersonalTaskItem>('/tasks/personal/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  updatePersonalTask: (
    id: number,
    payload: Partial<{ title: string; notes: string; due_at: string | null; is_completed: boolean }>
  ) =>
    request<PersonalTaskItem>(`/tasks/personal/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    }),

  deletePersonalTask: (id: number) =>
    request<void>(`/tasks/personal/${id}/`, { method: 'DELETE' }),

  togglePersonalTask: (id: number) =>
    request<PersonalTaskItem>(`/tasks/personal/${id}/toggle/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  getDelegatedTasks: (params?: {
    scope?: 'assigned_to_me' | 'delegated_by_me' | 'pending_approval' | 'completed' | 'all';
    model_id?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.scope) sp.set('scope', params.scope);
    if (params?.model_id) sp.set('model_id', params.model_id);
    const qs = sp.toString() ? `?${sp.toString()}` : '';
    return request<{
      results: DelegatedTaskItem[];
      counts: {
        assigned_to_me: number;
        delegated_by_me: number;
        pending_approval: number;
        completed: number;
      };
    }>(`/tasks/delegated/${qs}`);
  },

  createDelegatedTask: (payload: {
    title: string;
    description?: string;
    assignee_id?: string;
    assignee_ids?: string[];
    urgency_mode: TaskUrgencyMode;
    due_date?: string | null;
    requires_ack?: boolean;
    requires_manager_approval?: boolean;
    linked_model_id?: string | null;
    linked_model_ids?: string[];
    blocks_model_progression?: boolean;
    blocked_stage_code?: string;
    blocked_routing_step_id?: number | null;
    image_url?: string;
    image_key?: string;
    audio_url?: string;
    audio_key?: string;
    audio_duration_sec?: number | null;
  }) =>
    request<DelegatedTaskItem>('/tasks/delegated/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  updateDelegatedTask: (
    id: number,
    payload: Partial<{
      title: string;
      description: string;
      assignee_id: string;
      assignee_ids: string[];
      urgency_mode: TaskUrgencyMode;
      due_date: string | null;
      requires_ack: boolean;
      requires_manager_approval: boolean;
      linked_model_id: string | null;
      linked_model_ids: string[];
      blocks_model_progression: boolean;
      blocked_stage_code: string;
      blocked_routing_step_id: number | null;
      image_url: string;
      image_key: string;
      audio_url: string;
      audio_key: string;
      audio_duration_sec: number | null;
    }>
  ) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    }),

  deleteDelegatedTask: (id: number) =>
    request<{ ok: boolean; task: DelegatedTaskItem }>(`/tasks/delegated/${id}/`, {
      method: 'DELETE'
    }),

  acknowledgeDelegatedTask: (id: number) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/acknowledge/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  completeDelegatedTask: (id: number, completion_note?: string) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/complete/`, {
      method: 'POST',
      body: JSON.stringify({ completion_note: completion_note || '' })
    }),

  approveDelegatedTask: (id: number) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/approve/`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  closeDelegatedTaskByDelegator: (id: number, note?: string) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/close-by-delegator/`, {
      method: 'POST',
      body: JSON.stringify({ note: note || '' })
    }),

  rejectDelegatedTask: (id: number, rejection_note: string) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/reject/`, {
      method: 'POST',
      body: JSON.stringify({ rejection_note })
    }),

  overrideDelegatedTaskGate: (id: number, reason?: string) =>
    request<DelegatedTaskItem>(`/tasks/delegated/${id}/override-gate/`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || '' })
    }),

  uploadTaskMedia: (
    file: File | Blob,
    mediaType: 'image' | 'voice',
    audioDurationSec?: number
  ) => {
    const form = new FormData();
    const filename =
      file instanceof File
        ? file.name
        : mediaType === 'voice'
          ? 'task-voice-note.webm'
          : 'task-image.jpg';
    form.append('file', file, filename);
    form.append('media_type', mediaType);
    if (audioDurationSec !== undefined) {
      form.append('audio_duration_sec', String(Math.round(audioDurationSec)));
    }
    return requestForm<TaskMediaUploadResponse>('/tasks/upload-media/', form);
  },

  // -------------------------------------------------------------------------
  // Web Push (VAPID) + User Notification & Sound Preferences
  // -------------------------------------------------------------------------
  getPushConfig: () => request<WebPushConfigResponse>('/push/config/'),

  subscribeWebPush: (payload: {
    endpoint: string;
    p256dh?: string;
    auth?: string;
    keys?: { p256dh: string; auth: string };
    user_agent?: string;
  }) =>
    request<WebPushSubscribeResponse>('/push/subscribe/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  unsubscribeWebPush: (payload: { endpoint?: string; all?: boolean }) =>
    request<WebPushUnsubscribeResponse>('/push/unsubscribe/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  sendTestWebPush: () =>
    request<WebPushTestResponse>('/push/test/', {
      method: 'POST',
      body: JSON.stringify({})
    }),

  getPushPreferences: () => request<UserNotificationPreference>('/push/preferences/'),

  updatePushPreferences: (patch: Partial<UserNotificationPreference>) =>
    request<UserNotificationPreference>('/push/preferences/', {
      method: 'PATCH',
      body: JSON.stringify(patch)
    }),

  uploadCustomNotificationSound: (slot: CustomSoundSlot, file: File, durationSec?: number) => {
    const form = new FormData();
    form.append('slot', slot);
    form.append('file', file, file.name);
    if (durationSec !== undefined && Number.isFinite(durationSec)) {
      form.append('duration_sec', String(Number(durationSec.toFixed(2))));
    }
    return requestForm<CustomSoundUploadResponse>('/push/preferences/upload-sound/', form);
  },

  deleteCustomNotificationSound: (slot: CustomSoundSlot) =>
    request<CustomSoundDeleteResponse>(`/push/preferences/delete-sound/${slot}/`, {
      method: 'DELETE'
    }),

  fetchCustomNotificationSoundBlob: (slot: CustomSoundSlot) =>
    requestBlob(`/push/preferences/sound/${slot}/`),

  // -------------------------------------------------------------------------
  // Sudo-Only Backup & Restore Center (Streaming Tickets) + Custom SVG Icons
  // -------------------------------------------------------------------------
  getBackupCenterStatus: () =>
    request<BackupCenterStatusResponse>('/settings/backups/status/', {
      cache: 'no-store'
    }),

  createBackupSnapshot: (payload: {
    include_media?: boolean;
    include_trash?: boolean;
    label?: string;
  } = {}) =>
    request<BackupSnapshotCreateResponse>('/settings/backups/snapshot/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  createBackupDownloadTicket: (payload: {
    mode: BackupDownloadMode;
    filename?: string;
    include_trash?: boolean;
  }) =>
    request<BackupDownloadTicketResponse>('/settings/backups/download-ticket/', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),

  downloadDatabaseBackup: async (): Promise<{
    blob: Blob;
    filename: string;
    format: string;
  }> => {
    const res = await fetch(`${BASE_URL}/settings/database-backup/`, {
      method: 'GET',
      headers: buildAuthHeaders({ Accept: '*/*' })
    });
    if (!res.ok) {
      throw new Error(await readErrorMessage(res));
    }
    const blob = await res.blob();
    const disp = res.headers.get('Content-Disposition') || res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="?([^";\n]+)"?/i);
    const format = res.headers.get('X-Backup-Format') || res.headers.get('x-backup-format') || '';
    const fallbackName = format === 'pg-custom-dump' ? 'joneer_db_backup.dump' : 'joneer_db_backup.json.gz';
    return {
      blob,
      filename: match?.[1]?.trim() || fallbackName,
      format
    };
  },

  getCustomIcons: () => requestWithEtag<CustomUiIconsResponse>('/settings/custom-icons/'),

  uploadCustomIcon: (iconKey: string, file: File, useCurrentColor = true) => {
    const form = new FormData();
    form.append('file', file, file.name);
    form.append('use_current_color', useCurrentColor ? 'true' : 'false');
    return requestForm<CustomUiIconItem & { icon_key: string }>(
      `/settings/custom-icons/${encodeURIComponent(iconKey)}/`,
      form
    );
  },

  deleteCustomIcon: (iconKey: string) =>
    request<{ ok: boolean; icon_key: string; deleted: boolean }>(
      `/settings/custom-icons/${encodeURIComponent(iconKey)}/`,
      { method: 'DELETE' }
    ),

  resetAllCustomIcons: () =>
    request<{ ok: boolean; deleted_count: number; icons: Record<string, never> }>(
      '/settings/custom-icons/reset-all/',
      {
        method: 'POST',
        body: JSON.stringify({})
      }
    ),

  // -------------------------------------------------------------------------
  // Centralized Google Gemini AI Integration
  // -------------------------------------------------------------------------
  getAiStatus: () =>
    request<AiStatusResponse>('/ai/status/', {
      cache: 'no-store'
    }),

  updateAiSettings: (payload: AiSettingsUpdatePayload) =>
    request<AiStatusResponse>('/ai/settings/', {
      method: 'PATCH',
      body: JSON.stringify(payload)
    }),

  testAiConnection: () =>
    request<AiTestConnectionResponse>('/ai/test-connection/', {
      method: 'POST',
      body: JSON.stringify({})
    }),

  scanModelFabrics: (params: { imageFile?: File | null; modelId?: string | null }) => {
    if (params.imageFile) {
      const form = new FormData();
      form.append('image', params.imageFile, params.imageFile.name || 'model-image.jpg');
      return requestForm<AiScanModelFabricsResponse>('/ai/scan-model-fabrics/', form);
    }
    return request<AiScanModelFabricsResponse>('/ai/scan-model-fabrics/', {
      method: 'POST',
      body: JSON.stringify({ model_id: params.modelId || '' })
    });
  }
};
