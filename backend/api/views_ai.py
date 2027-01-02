from urllib.parse import parse_qs, urlparse

from rest_framework import status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from .audit_utils import log_action
from .models_auth import GlobalSettings
from .models_production import ModelItem
from .permissions import IsAuthenticatedProfile, _is_sudo_or_admin_profile
from .serializers import resolve_by_id
from .services import ensure_initial_seed
from .services_ai import (
    AIServiceError,
    get_ai_monthly_stats,
    get_ai_runtime_config,
    scan_model_fabrics_from_image,
    test_ai_connection,
    validate_ai_model_name,
)
from .storage_r2 import (
    clean_public_image_url,
    decode_embedded_image,
    extract_r2_key_from_url,
    fetch_or_generate_image_variant,
    is_embedded_image,
    is_valid_public_image_key,
)
from .views_common import resolve_request_user_profile

MAX_AI_SCAN_IMAGE_BYTES = 15 * 1024 * 1024  # 15 MB


def _can_scan_model_fabrics(profile) -> bool:
    """
    يُسمح بقراءة أكواد الأقمشة من صورة الموديل للمدير/Sudo أو من يملك صلاحية
    تعديل التصميم أو الموديلات أو مخزن الأقمشة أو القص.
    """
    if profile is None:
        return False
    if _is_sudo_or_admin_profile(profile):
        return True
    has_perm = getattr(profile, 'has_perm', None)
    if not callable(has_perm):
        return False
    return any(
        bool(has_perm(key))
        for key in (
            'design_edit',
            'models_tracking_edit',
            'fabric_warehouse_edit',
            'cutting_edit',
        )
    )


def _extract_model_image_storage_key(raw_image: str) -> str:
    raw = str(raw_image or '').strip()
    if not raw:
        return ''
    if is_valid_public_image_key(raw):
        return raw.lstrip('/')
    extracted = extract_r2_key_from_url(raw)
    if extracted and is_valid_public_image_key(extracted):
        return extracted
    try:
        parsed = urlparse(raw)
        if 'media/image' in (parsed.path or ''):
            qs = parse_qs(parsed.query or '')
            key_candidate = (qs.get('key') or [''])[0].strip().lstrip('/')
            if key_candidate and is_valid_public_image_key(key_candidate):
                return key_candidate
    except Exception:
        pass
    return ''


def _read_saved_model_image_bytes(model_item: ModelItem) -> bytes:
    raw_image = str(getattr(model_item, 'image', '') or '').strip()
    if not raw_image:
        raise AIServiceError(
            'هذا الموديل لا يحتوي على صورة محفوظة لمسحها.',
            error_code='missing_image',
            status_code=400,
        )

    if is_embedded_image(raw_image):
        try:
            decoded, _mime = decode_embedded_image(raw_image)
            return decoded
        except Exception:
            raise AIServiceError(
                'تعذر قراءة صورة الموديل المحفوظة.',
                error_code='invalid_image',
                status_code=400,
            )

    clean_url = clean_public_image_url(raw_image)
    if not clean_url:
        raise AIServiceError(
            'هذا الموديل لا يحتوي على صورة محفوظة صالحة لمسحها.',
            error_code='missing_image',
            status_code=400,
        )

    storage_key = _extract_model_image_storage_key(raw_image) or _extract_model_image_storage_key(clean_url)
    if not storage_key:
        raise AIServiceError(
            'تعذر تحديد مسار صورة الموديل المحفوظة على السيرفر. يرجى رفع الصورة مباشرة للمسح.',
            error_code='unsupported_image_source',
            status_code=400,
        )

    try:
        raw_bytes, _ct = fetch_or_generate_image_variant(storage_key, variant='original')
        return raw_bytes
    except FileNotFoundError:
        raise AIServiceError(
            'لم يتم العثور على ملف صورة الموديل في مساحة التخزين.',
            error_code='image_not_found',
            status_code=404,
        )
    except Exception:
        raise AIServiceError(
            'تعذر قراءة ملف صورة الموديل من مساحة التخزين.',
            error_code='image_read_failed',
            status_code=502,
        )


def _resolve_profile(request):
    return getattr(request, 'user_profile', None) or resolve_request_user_profile(request)


def _build_status_payload(*, include_stats: bool) -> dict:
    cfg = get_ai_runtime_config()
    configured = bool(cfg['configured'])
    enabled = bool(cfg['enabled'])
    payload = {
        'configured': configured,
        'enabled': enabled,
        'ready': bool(configured and enabled),
        'model': cfg['model'],
    }
    if include_stats:
        payload['stats'] = get_ai_monthly_stats()
    return payload


def _parse_strict_bool(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and value in (0, 1):
        return bool(value)
    if isinstance(value, str):
        cleaned = value.strip().lower()
        if cleaned in ('true', '1', 'yes', 'on'):
            return True
        if cleaned in ('false', '0', 'no', 'off'):
            return False
    return None


class AIStatusView(APIView):
    """
    GET /api/ai/status/
    - متاح لأي مستخدم مسجّل دخول: يرجع { configured, enabled, ready, model }.
    - للمدير (Admin / Sudo): يُضيف إحصائيات الاستخدام الشهري { stats }.
    """

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        ensure_initial_seed()
        profile = _resolve_profile(request)
        is_admin = _is_sudo_or_admin_profile(profile)
        return Response(_build_status_payload(include_stats=is_admin))


class AISettingsUpdateView(APIView):
    """
    PATCH /api/ai/settings/ (للمدير فقط)
    تعديل ai_enabled و ai_model في إعدادات النظام دون المساس بمفتاح البيئة.
    """

    permission_classes = [IsAuthenticatedProfile]

    def patch(self, request):
        ensure_initial_seed()
        profile = _resolve_profile(request)
        if not _is_sudo_or_admin_profile(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية تعديل إعدادات الذكاء الاصطناعي.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        gs = GlobalSettings.get_solo()
        update_fields = []
        changes = []

        if 'ai_enabled' in data:
            parsed_enabled = _parse_strict_bool(data.get('ai_enabled'))
            if parsed_enabled is None:
                return Response(
                    {'detail': 'قيمة تفعيل الذكاء الاصطناعي (ai_enabled) غير صالحة.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if gs.ai_enabled != parsed_enabled:
                gs.ai_enabled = parsed_enabled
                update_fields.append('ai_enabled')
                changes.append(f"تفعيل AI: {'مفعل' if parsed_enabled else 'معطّل'}")

        if 'ai_model' in data:
            try:
                clean_model = validate_ai_model_name(data.get('ai_model'))
            except AIServiceError as exc:
                return Response({'detail': exc.message}, status=status.HTTP_400_BAD_REQUEST)
            if gs.ai_model != clean_model:
                gs.ai_model = clean_model
                update_fields.append('ai_model')
                changes.append(f'الموديل: {clean_model}')

        if update_fields:
            if profile is not None:
                gs.updated_by = getattr(profile, 'real_name', '') or getattr(profile, 'username', '')
                update_fields.append('updated_by')
            update_fields.append('updated_at')
            gs.save(update_fields=update_fields)
            log_action(
                request,
                section='الإعدادات',
                action_type='settings',
                target_name='إعدادات الذكاء الاصطناعي (Gemini AI)',
                details=' | '.join(changes),
                user=profile,
            )

        return Response(_build_status_payload(include_stats=True))


class AITestConnectionView(APIView):
    """
    POST /api/ai/test-connection/ (للمدير فقط)
    اختبار سريع للاتصال بـ Google Gemini API وإرجاع الحالة وزمن الاستجابة.
    """

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        ensure_initial_seed()
        profile = _resolve_profile(request)
        if not _is_sudo_or_admin_profile(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية اختبار اتصال الذكاء الاصطناعي.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        result = test_ai_connection(user=profile)
        return Response(result, status=status.HTTP_200_OK)


class AIScanModelFabricsView(APIView):
    """
    POST /api/ai/scan-model-fabrics/
    استخراج أكواد الأقمشة المكتوبة بجانب القطع في صورة الموديل ومطابقتها
    مع مخزن الأقمشة (يدعم رفع صورة multipart باسم image حتى 15MB أو تمرير model_id).
    """

    permission_classes = [IsAuthenticatedProfile]
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request):
        ensure_initial_seed()
        profile = _resolve_profile(request)
        if not _can_scan_model_fabrics(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية استخدام ماسح أكواد الأقمشة بالذكاء الاصطناعي.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        uploaded_image = request.FILES.get('image')
        raw_model_id = str(request.data.get('model_id') or '').strip() if hasattr(request, 'data') else ''

        image_bytes = None
        if uploaded_image is not None:
            reported_size = getattr(uploaded_image, 'size', None)
            if reported_size and reported_size > MAX_AI_SCAN_IMAGE_BYTES:
                return Response(
                    {'detail': 'حجم الصورة يتجاوز الحد الأقصى المسموح به (15 ميجابايت).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            image_bytes = uploaded_image.read(MAX_AI_SCAN_IMAGE_BYTES + 1)
            if len(image_bytes) > MAX_AI_SCAN_IMAGE_BYTES:
                return Response(
                    {'detail': 'حجم الصورة يتجاوز الحد الأقصى المسموح به (15 ميجابايت).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not image_bytes:
                return Response(
                    {'detail': 'ملف الصورة المرفوع فارغ.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        elif raw_model_id:
            model_item = resolve_by_id(ModelItem, raw_model_id)
            if model_item is None or getattr(model_item, 'is_deleted', False):
                return Response(
                    {'detail': 'الموديل المطلوب غير موجود.'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            try:
                image_bytes = _read_saved_model_image_bytes(model_item)
            except AIServiceError as exc:
                return Response(
                    {'detail': exc.message, 'error_code': exc.error_code},
                    status=exc.status_code,
                )
        else:
            return Response(
                {'detail': 'يرجى رفع صورة الموديل (image) أو تحديد معرف الموديل (model_id).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            result = scan_model_fabrics_from_image(image_bytes, user=profile)
        except AIServiceError as exc:
            return Response(
                {'detail': exc.message, 'error_code': exc.error_code},
                status=exc.status_code,
            )

        return Response(result, status=status.HTTP_200_OK)
