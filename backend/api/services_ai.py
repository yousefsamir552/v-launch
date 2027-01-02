from __future__ import annotations

import base64
import io
import json
import logging
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, Optional, Tuple

from django.conf import settings
from django.db.models import Avg, Count, Q, Sum
from django.utils import timezone
from PIL import Image, ImageOps

from .models_auth import AIUsageLog, GlobalSettings, UserProfile
from .models_warehouse import FabricColor

logger = logging.getLogger(__name__)

GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models'
DEFAULT_AI_MODEL = 'gemini-2.5-flash-lite'
SUPPORTED_AI_MODELS = (
    'gemini-2.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
)
_MODEL_NAME_RE = re.compile(r'^[a-zA-Z0-9][a-zA-Z0-9._-]{1,99}$')


class AIServiceError(Exception):
    """Unified, user-safe error raised by the centralized AI service."""

    def __init__(
        self,
        message: str,
        *,
        error_code: str = 'ai_error',
        status_code: int = 502,
        latency_ms: int = 0,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.error_code = error_code
        self.status_code = status_code
        self.latency_ms = int(latency_ms or 0)


def _scrub_secret(text: Any, secret: str) -> str:
    raw = str(text or '')
    if secret and secret in raw:
        raw = raw.replace(secret, '[REDACTED]')
    return raw


def _get_api_key() -> str:
    return str(getattr(settings, 'GEMINI_API_KEY', '') or '').strip()


def _get_default_model() -> str:
    return str(getattr(settings, 'GEMINI_DEFAULT_MODEL', DEFAULT_AI_MODEL) or '').strip() or DEFAULT_AI_MODEL


def _get_timeout_seconds() -> int:
    try:
        val = int(getattr(settings, 'GEMINI_TIMEOUT_SECONDS', 25) or 25)
    except (TypeError, ValueError):
        val = 25
    return max(1, val)


def validate_ai_model_name(raw_model: Any) -> str:
    """Validates and normalizes a Gemini model name (non-empty, safe characters only)."""
    cleaned = str(raw_model or '').strip()
    if not cleaned:
        raise AIServiceError(
            'يرجى تحديد اسم موديل صالح للذكاء الاصطناعي.',
            error_code='invalid_model',
            status_code=400,
        )
    if not _MODEL_NAME_RE.match(cleaned):
        raise AIServiceError(
            'اسم موديل الذكاء الاصطناعي يحتوي على رموز غير مسموح بها.',
            error_code='invalid_model',
            status_code=400,
        )
    return cleaned


def _resolve_user_fk(user: Any) -> Optional[UserProfile]:
    if user is None:
        return None
    if hasattr(user, 'user_profile'):
        user = getattr(user, 'user_profile', None)
    if isinstance(user, UserProfile) and getattr(user, 'pk', None):
        return user
    return None


def _record_usage_log(
    *,
    feature: str,
    model_name: str,
    user: Any,
    success: bool,
    latency_ms: int,
    input_tokens: int = 0,
    output_tokens: int = 0,
    error_code: str = '',
) -> None:
    try:
        AIUsageLog.objects.create(
            feature=str(feature or 'general')[:80],
            model_name=str(model_name or _get_default_model())[:100],
            user=_resolve_user_fk(user),
            success=bool(success),
            latency_ms=max(0, int(latency_ms or 0)),
            input_tokens=max(0, int(input_tokens or 0)),
            output_tokens=max(0, int(output_tokens or 0)),
            error_code=str(error_code or '')[:80],
        )
    except Exception:
        logger.warning('Failed to persist AIUsageLog for feature=%s', feature, exc_info=False)


def get_ai_runtime_config() -> Dict[str, Any]:
    """
    Returns non-secret runtime AI configuration merged from environment settings
    and GlobalSettings singleton. Never returns GEMINI_API_KEY.
    """
    api_key = _get_api_key()
    default_model = _get_default_model()
    timeout_seconds = _get_timeout_seconds()

    enabled = True
    model_name = default_model
    try:
        gs = GlobalSettings.get_solo()
        enabled = bool(getattr(gs, 'ai_enabled', True))
        db_model = str(getattr(gs, 'ai_model', '') or '').strip()
        if db_model:
            model_name = db_model
    except Exception:
        # Keep safe defaults if DB is not migrated yet during early startup.
        pass

    return {
        'configured': bool(api_key),
        'enabled': enabled,
        'model': model_name,
        'timeout_seconds': timeout_seconds,
    }


def get_ai_monthly_stats() -> Dict[str, int]:
    """Returns lightweight current-month AI usage statistics in local Cairo timezone."""
    local_now = timezone.localtime(timezone.now())
    month_start = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    agg = AIUsageLog.objects.filter(created_at__gte=month_start).aggregate(
        month_calls=Count('id'),
        month_success_calls=Count('id', filter=Q(success=True)),
        month_input_tokens=Sum('input_tokens'),
        month_output_tokens=Sum('output_tokens'),
        avg_latency_ms=Avg('latency_ms'),
    )
    return {
        'month_calls': int(agg.get('month_calls') or 0),
        'month_success_calls': int(agg.get('month_success_calls') or 0),
        'month_input_tokens': int(agg.get('month_input_tokens') or 0),
        'month_output_tokens': int(agg.get('month_output_tokens') or 0),
        'avg_latency_ms': int(round(agg.get('avg_latency_ms') or 0)),
    }


def prepare_image_for_ai(image_bytes: bytes, max_dimension: int = 1600) -> bytes:
    """
    Downscales large images proportionally (preserving aspect ratio and EXIF
    orientation), converts to RGB, and re-encodes as JPEG (quality=88) to
    reduce token cost and speed up multimodal API responses.
    """
    if not isinstance(image_bytes, (bytes, bytearray, memoryview)) or len(image_bytes) == 0:
        raise AIServiceError(
            'بيانات الصورة فارغة أو غير صالحة.',
            error_code='invalid_image',
            status_code=400,
        )

    max_dim = max(64, int(max_dimension or 1600))
    try:
        with Image.open(io.BytesIO(bytes(image_bytes))) as raw_img:
            img = ImageOps.exif_transpose(raw_img)

            # Composite transparency onto a clean white background before JPEG encoding.
            if img.mode in ('RGBA', 'LA') or (img.mode == 'P' and 'transparency' in img.info):
                rgba = img.convert('RGBA')
                bg = Image.new('RGB', rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.split()[-1])
                img = bg
            elif img.mode != 'RGB':
                img = img.convert('RGB')

            if img.width > max_dim or img.height > max_dim:
                resample = getattr(getattr(Image, 'Resampling', Image), 'LANCZOS', Image.LANCZOS)
                img.thumbnail((max_dim, max_dim), resample)

            out = io.BytesIO()
            img.save(out, format='JPEG', quality=88, optimize=True)
            return out.getvalue()
    except AIServiceError:
        raise
    except Exception:
        raise AIServiceError(
            'تعذر قراءة الصورة أو معالجتها. يرجى التأكد من رفع صورة صالحة.',
            error_code='invalid_image',
            status_code=400,
        )


def _extract_json_text(raw_text: str) -> str:
    text = str(raw_text or '').strip()
    if text.startswith('```'):
        lines = text.splitlines()
        if lines and lines[0].startswith('```'):
            lines = lines[1:]
        if lines and lines[-1].strip() == '```':
            lines = lines[:-1]
        text = '\n'.join(lines).strip()
    return text


class BaseAIProvider:
    """Provider-ready base interface so additional AI providers can be plugged in later."""

    provider_name = 'base'

    def generate_structured_json(
        self,
        *,
        api_key: str,
        model_name: str,
        timeout_seconds: int,
        prompt: str,
        response_schema: Dict[str, Any],
        image_bytes: Optional[bytes] = None,
        image_mime: str = 'image/jpeg',
        temperature: float = 0.0,
    ) -> Tuple[Any, int, int]:
        raise NotImplementedError


class GeminiAIProvider(BaseAIProvider):
    """Google Gemini REST API provider built exclusively on Python's stdlib."""

    provider_name = 'gemini'

    def _build_url(self, model_name: str) -> str:
        safe_model = urllib.parse.quote(model_name, safe='.-_')
        return f'{GEMINI_API_BASE_URL}/{safe_model}:generateContent'

    def generate_structured_json(
        self,
        *,
        api_key: str,
        model_name: str,
        timeout_seconds: int,
        prompt: str,
        response_schema: Dict[str, Any],
        image_bytes: Optional[bytes] = None,
        image_mime: str = 'image/jpeg',
        temperature: float = 0.0,
    ) -> Tuple[Any, int, int]:
        parts = [{'text': str(prompt or '')}]
        if image_bytes is not None:
            b64_data = base64.b64encode(bytes(image_bytes)).decode('ascii')
            parts.append({
                'inline_data': {
                    'mime_type': str(image_mime or 'image/jpeg'),
                    'data': b64_data,
                }
            })

        payload = {
            'contents': [
                {
                    'role': 'user',
                    'parts': parts,
                }
            ],
            'generationConfig': {
                'temperature': float(temperature),
                'responseMimeType': 'application/json',
                'responseSchema': response_schema,
            },
        }

        body_bytes = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        url = self._build_url(model_name)
        req = urllib.request.Request(
            url=url,
            data=body_bytes,
            headers={
                'Content-Type': 'application/json; charset=utf-8',
                'x-goog-api-key': api_key,
            },
            method='POST',
        )

        try:
            with urllib.request.urlopen(req, timeout=timeout_seconds) as resp:
                raw_response_bytes = resp.read()
        except urllib.error.HTTPError as exc:
            code = getattr(exc, 'code', 0)
            if code in (401, 403):
                raise AIServiceError(
                    'مفتاح Google Gemini API غير صالح أو غير مخوّل للوصول (401/403). يرجى مراجعة المفتاح في إعدادات السيرفر.',
                    error_code='invalid_api_key',
                    status_code=502,
                )
            if code == 429:
                raise AIServiceError(
                    'تم تجاوز حد الطلبات المسموح به لخدمة Gemini AI (429). يرجى الانتظار قليلاً ثم إعادة المحاولة.',
                    error_code='rate_limited',
                    status_code=429,
                )
            if code == 404:
                raise AIServiceError(
                    f'الموديل المحدد ({model_name}) غير موجود أو غير متاح حالياً في Gemini API (404).',
                    error_code='model_not_found',
                    status_code=502,
                )
            if code == 400:
                raise AIServiceError(
                    'رفضت خدمة Gemini API الطلب بسبب تنسيق أو بيانات غير صالحة (400).',
                    error_code='bad_request',
                    status_code=400,
                )
            if 500 <= int(code or 0) < 600:
                raise AIServiceError(
                    f'خدمة Google Gemini غير متاحة مؤقتاً (خطأ {code}). يرجى المحاولة لاحقاً.',
                    error_code='provider_unavailable',
                    status_code=503,
                )
            raise AIServiceError(
                f'حدث خطأ غير متوقع من خدمة Gemini API (رمز {code}).',
                error_code=f'http_{code}',
                status_code=502,
            )
        except (socket.timeout, TimeoutError):
            raise AIServiceError(
                'انتهت مهلة الاتصال بخدمة الذكاء الاصطناعي (Timeout). يرجى المحاولة مرة أخرى.',
                error_code='timeout',
                status_code=504,
            )
        except urllib.error.URLError as exc:
            reason = getattr(exc, 'reason', None)
            if isinstance(reason, (socket.timeout, TimeoutError)) or 'timed out' in str(reason or '').lower():
                raise AIServiceError(
                    'انتهت مهلة الاتصال بخدمة الذكاء الاصطناعي (Timeout). يرجى المحاولة مرة أخرى.',
                    error_code='timeout',
                    status_code=504,
                )
            logger.warning(
                'Gemini network error for model=%s: %s',
                model_name,
                _scrub_secret(reason or exc, api_key),
            )
            raise AIServiceError(
                'تعذر الاتصال بخدمة Google Gemini API بسبب خطأ في الشبكة. تأكد من اتصال السيرفر بالإنترنت.',
                error_code='network_error',
                status_code=503,
            )
        except Exception as exc:
            logger.warning(
                'Unexpected Gemini request error for model=%s: %s',
                model_name,
                _scrub_secret(exc, api_key),
            )
            raise AIServiceError(
                'تعذر إتمام الاتصال بخدمة الذكاء الاصطناعي.',
                error_code='network_error',
                status_code=502,
            )

        try:
            envelope = json.loads(raw_response_bytes.decode('utf-8'))
        except Exception:
            raise AIServiceError(
                'تم استلام استجابة غير صالحة (JSON غير صحيح) من خدمة Gemini API.',
                error_code='invalid_json',
                status_code=502,
            )

        if not isinstance(envelope, dict):
            raise AIServiceError(
                'تم استلام استجابة غير متوقعة من خدمة Gemini API.',
                error_code='invalid_json',
                status_code=502,
            )

        usage = envelope.get('usageMetadata') if isinstance(envelope.get('usageMetadata'), dict) else {}
        input_tokens = int(usage.get('promptTokenCount') or 0)
        output_tokens = int(usage.get('candidatesTokenCount') or 0)

        candidates = envelope.get('candidates')
        if not isinstance(candidates, list) or not candidates:
            raise AIServiceError(
                'لم تُرجع خدمة الذكاء الاصطناعي أي نتيجة قابلة للقراءة.',
                error_code='empty_response',
                status_code=502,
            )

        first = candidates[0] if isinstance(candidates[0], dict) else {}
        content = first.get('content') if isinstance(first.get('content'), dict) else {}
        resp_parts = content.get('parts') if isinstance(content.get('parts'), list) else []
        text_chunks = [
            str(part.get('text'))
            for part in resp_parts
            if isinstance(part, dict) and part.get('text') is not None
        ]
        joined_text = _extract_json_text(''.join(text_chunks))
        if not joined_text:
            raise AIServiceError(
                'استجابة الذكاء الاصطناعي فارغة ولم تتضمن بيانات JSON.',
                error_code='empty_response',
                status_code=502,
            )

        try:
            parsed = json.loads(joined_text)
        except Exception:
            raise AIServiceError(
                'تعذر تحليل استجابة الذكاء الاصطناعي كـ JSON صالح.',
                error_code='invalid_json',
                status_code=502,
            )

        return parsed, input_tokens, output_tokens


def get_ai_provider() -> BaseAIProvider:
    """Factory hook returning the active AI provider (Gemini by default)."""
    return GeminiAIProvider()


def generate_structured_json(
    prompt: str,
    response_schema: Dict[str, Any],
    *,
    image_bytes: Optional[bytes] = None,
    image_mime: str = 'image/jpeg',
    feature: str = 'general',
    user: Any = None,
    model: Optional[str] = None,
    temperature: float = 0.0,
    allow_when_disabled: bool = False,
) -> Any:
    """
    Central entry point for requesting schema-constrained JSON output from Gemini.
    Automatically records every attempt in AIUsageLog and raises AIServiceError
    with clear Arabic messages on any failure without ever leaking GEMINI_API_KEY.
    """
    started = time.monotonic()
    config = get_ai_runtime_config()
    api_key = _get_api_key()
    model_name = str(model or config['model'] or _get_default_model()).strip()

    if not api_key:
        _record_usage_log(
            feature=feature,
            model_name=model_name,
            user=user,
            success=False,
            latency_ms=0,
            error_code='not_configured',
        )
        raise AIServiceError(
            'مفتاح Google Gemini API غير مضبوط في السيرفر. أضف GEMINI_API_KEY في متغيرات البيئة ثم أعد التشغيل.',
            error_code='not_configured',
            status_code=503,
            latency_ms=0,
        )

    if not config['enabled'] and not allow_when_disabled:
        _record_usage_log(
            feature=feature,
            model_name=model_name,
            user=user,
            success=False,
            latency_ms=0,
            error_code='disabled',
        )
        raise AIServiceError(
            'ميزات الذكاء الاصطناعي معطّلة حالياً من إعدادات النظام.',
            error_code='disabled',
            status_code=503,
            latency_ms=0,
        )

    model_name = validate_ai_model_name(model_name)
    provider = get_ai_provider()

    try:
        parsed, input_tokens, output_tokens = provider.generate_structured_json(
            api_key=api_key,
            model_name=model_name,
            timeout_seconds=config['timeout_seconds'],
            prompt=prompt,
            response_schema=response_schema,
            image_bytes=image_bytes,
            image_mime=image_mime,
            temperature=temperature,
        )
    except AIServiceError as exc:
        elapsed_ms = int((time.monotonic() - started) * 1000)
        exc.latency_ms = elapsed_ms
        exc.message = _scrub_secret(exc.message, api_key)
        _record_usage_log(
            feature=feature,
            model_name=model_name,
            user=user,
            success=False,
            latency_ms=elapsed_ms,
            error_code=exc.error_code,
        )
        raise

    elapsed_ms = int((time.monotonic() - started) * 1000)
    _record_usage_log(
        feature=feature,
        model_name=model_name,
        user=user,
        success=True,
        latency_ms=elapsed_ms,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        error_code='',
    )
    return parsed


def test_ai_connection(user: Any = None) -> Dict[str, Any]:
    """
    Lightweight connectivity check against Google Gemini API requesting a minimal
    `{"status": "ok"}` JSON object. Never exposes GEMINI_API_KEY.
    """
    started = time.monotonic()
    config = get_ai_runtime_config()
    model_name = config['model']

    schema = {
        'type': 'OBJECT',
        'properties': {
            'status': {'type': 'STRING'},
        },
        'required': ['status'],
    }

    try:
        result = generate_structured_json(
            'Reply with JSON object {"status": "ok"}.',
            schema,
            feature='connection_test',
            user=user,
            model=model_name,
            temperature=0.0,
            allow_when_disabled=True,
        )
        elapsed_ms = int((time.monotonic() - started) * 1000)
        status_val = str(result.get('status') or '').strip().lower() if isinstance(result, dict) else ''
        if status_val == 'ok':
            return {
                'ok': True,
                'model': model_name,
                'latency_ms': elapsed_ms,
                'message': 'تم الاتصال بخدمة Google Gemini بنجاح.',
            }
        return {
            'ok': True,
            'model': model_name,
            'latency_ms': elapsed_ms,
            'message': 'تم الاتصال بخدمة Google Gemini واستلام استجابة JSON صالحة.',
        }
    except AIServiceError as exc:
        elapsed_ms = exc.latency_ms or int((time.monotonic() - started) * 1000)
        return {
            'ok': False,
            'model': model_name,
            'latency_ms': elapsed_ms,
            'message': exc.message,
            'error_code': exc.error_code,
        }


# ---------------------------------------------------------------------------
# Phase 2: Model Fabric Code Scanner (Deterministic Warehouse Matching)
# ---------------------------------------------------------------------------
_ARABIC_DIGITS_TRANS = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')
_VALID_PART_TYPES = ('top', 'bottom', 'full', 'other')

MODEL_FABRIC_SCAN_SCHEMA: Dict[str, Any] = {
    'type': 'OBJECT',
    'properties': {
        'items': {
            'type': 'ARRAY',
            'items': {
                'type': 'OBJECT',
                'properties': {
                    'code': {'type': 'STRING'},
                    'part_type': {
                        'type': 'STRING',
                        'enum': ['top', 'bottom', 'full', 'other'],
                    },
                    'color_ar': {'type': 'STRING'},
                    'outfit_index': {'type': 'INTEGER'},
                },
                'required': ['code', 'part_type', 'color_ar', 'outfit_index'],
            },
        },
    },
    'required': ['items'],
}

MODEL_FABRIC_SCAN_PROMPT = (
    'You are an expert garment-factory design assistant analyzing a clothing model colorway image.\n'
    'Your task: extract ONLY the fabric/color reference codes written beside, above, or below each garment piece '
    '(examples: SL17, SL15, SL12, SM11, SM1, SM20, etc.).\n'
    'CRITICAL RULES:\n'
    '1. Strictly IGNORE decorative text, graphics, chest prints, slogans, brand logos, varsity numbers printed ON the garment itself, '
    'and small side/neck woven labels or care tags. Extract ONLY the fabric/color annotation codes placed beside each piece.\n'
    '2. Normalize each code to uppercase Latin letters and ASCII digits (0-9) with spaces removed (e.g. "SL 15" -> "SL15").\n'
    '3. Set part_type to:\n'
    '   - "top" for t-shirt, polo, top, sweatshirt, hoodie, jacket, or upper piece\n'
    '   - "bottom" for pants, trousers, shorts, skirt, or lower piece\n'
    '   - "full" for a single full-body garment such as a dress or jumpsuit\n'
    '   - "other" if uncertain\n'
    '4. Set color_ar to the concise observed Arabic color name of that piece '
    '(e.g. "نبيتي", "سماوي", "سيمون", "بيج", "رمادي", "زيتوني", "أبيض", "أسود", "كحلي").\n'
    '5. Set outfit_index as an integer starting from 1 to order outfits/columns visually from left to right.\n'
    '6. If no fabric reference codes are written beside the garments, return {"items": []}.'
)


def to_latin_digits(value: Any) -> str:
    return str(value or '').translate(_ARABIC_DIGITS_TRANS)


def normalize_fabric_code(raw: Any) -> str:
    """
    Normalizes a fabric/color code for deterministic matching:
    - Converts Arabic/Persian digits to ASCII 0-9
    - Removes spaces, dashes, underscores, slashes, and dots
    - Uppercases all Latin letters (e.g. "sl 15" -> "SL15", "SM-11" -> "SM11")
    """
    cleaned = to_latin_digits(raw).strip().upper()
    return re.sub(r'[\s\-–—_/.]+', '', cleaned)


def _leading_zero_agnostic_key(normalized_code: str) -> str:
    """Strips leading zeros from digit runs (e.g. SM01 -> SM1, SL007 -> SL7)."""
    return re.sub(r'0+(\d)', r'\1', normalized_code or '')


def _map_part_type_to_intended_part(part_type: str, fabric_intended_part: str = '') -> str:
    fab_part = str(fabric_intended_part or '').strip().lower()
    if part_type == 'top':
        return 'jacket' if fab_part == 'jacket' else 'shirt'
    if part_type == 'bottom':
        return 'pants'
    if part_type == 'full':
        return 'all'
    if fab_part in ('shirt', 'pants', 'jacket'):
        return fab_part
    return 'all'


def _ext_id(obj: Any) -> str:
    if obj is None:
        return ''
    return str(getattr(obj, 'client_id', None) or getattr(obj, 'id', '') or '')


def _available_stock_for_color(fc: FabricColor) -> float:
    qty = float(getattr(fc, 'quantity', 0.0) or 0.0)
    reserved = float(getattr(fc, 'reserved_quantity', 0.0) or 0.0)
    return round(max(0.0, qty - reserved), 3)


def _pick_best_color_candidate(candidates: list, desired_intended_part: str) -> FabricColor:
    if len(candidates) == 1:
        return candidates[0]

    def _score(fc: FabricColor):
        fab_part = str(getattr(fc.fabric, 'intended_part', 'all') or 'all').lower()
        exact_part_match = 1 if (desired_intended_part != 'all' and fab_part == desired_intended_part) else 0
        general_part_match = 1 if fab_part == 'all' else 0
        avail = _available_stock_for_color(fc)
        return (exact_part_match, general_part_match, avail, -int(fc.pk or 0))

    return max(candidates, key=_score)


def scan_model_fabrics_from_image(
    image_bytes: bytes,
    *,
    user: Any = None,
    model: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Scans a garment model image with Gemini AI to extract fabric codes beside
    garment pieces, then deterministically matches them against active
    FabricColor rows in the warehouse database.
    """
    config = get_ai_runtime_config()
    effective_model = str(model or config['model'] or _get_default_model()).strip()

    prepared_jpeg = prepare_image_for_ai(image_bytes, max_dimension=1600)
    ai_response = generate_structured_json(
        MODEL_FABRIC_SCAN_PROMPT,
        MODEL_FABRIC_SCAN_SCHEMA,
        image_bytes=prepared_jpeg,
        image_mime='image/jpeg',
        feature='model_fabric_scan',
        user=user,
        model=effective_model,
        temperature=0.0,
    )

    raw_items = ai_response.get('items') if isinstance(ai_response, dict) else []
    if not isinstance(raw_items, list):
        raw_items = []

    # Build deterministic lookup tables once (zero N+1 queries).
    exact_map: Dict[str, list] = {}
    loose_map: Dict[str, list] = {}
    active_colors = (
        FabricColor.objects.select_related('fabric')
        .filter(fabric__is_deleted=False)
        .order_by('id')
    )
    for fc in active_colors:
        norm_db_code = normalize_fabric_code(fc.color_code)
        if not norm_db_code:
            continue
        exact_map.setdefault(norm_db_code, []).append(fc)
        loose_key = _leading_zero_agnostic_key(norm_db_code)
        if loose_key:
            loose_map.setdefault(loose_key, []).append(fc)

    indexed_rows = []
    for idx, raw_item in enumerate(raw_items):
        if not isinstance(raw_item, dict):
            continue
        raw_code = str(raw_item.get('code') or '').strip()
        normalized_code = normalize_fabric_code(raw_code)
        if not normalized_code:
            continue
        try:
            outfit_idx = int(raw_item.get('outfit_index') or (idx + 1))
        except (TypeError, ValueError):
            outfit_idx = idx + 1
        outfit_idx = max(1, outfit_idx)

        raw_part_type = str(raw_item.get('part_type') or 'other').strip().lower()
        part_type = raw_part_type if raw_part_type in _VALID_PART_TYPES else 'other'
        color_ar = str(raw_item.get('color_ar') or '').strip()[:60]
        detected_code = to_latin_digits(raw_code).strip().upper()
        indexed_rows.append((outfit_idx, idx, detected_code, normalized_code, part_type, color_ar))

    indexed_rows.sort(key=lambda row: (row[0], row[1]))

    results = []
    seen_matched_color_ids = set()
    seen_normalized_codes = set()
    matched_count = 0
    unmatched_count = 0

    for outfit_idx, _orig_idx, detected_code, normalized_code, part_type, color_ar in indexed_rows:
        base_intended = _map_part_type_to_intended_part(part_type)

        candidates = exact_map.get(normalized_code)
        if not candidates:
            loose_key = _leading_zero_agnostic_key(normalized_code)
            if loose_key:
                candidates = loose_map.get(loose_key)

        if candidates:
            matched_color = _pick_best_color_candidate(candidates, base_intended)
            color_ext_id = _ext_id(matched_color)
            if color_ext_id in seen_matched_color_ids or normalized_code in seen_normalized_codes:
                continue
            seen_matched_color_ids.add(color_ext_id)
            seen_normalized_codes.add(normalized_code)

            fabric = matched_color.fabric
            intended_part = _map_part_type_to_intended_part(
                part_type,
                getattr(fabric, 'intended_part', 'all'),
            )
            matched_count += 1
            results.append({
                'detected_code': detected_code,
                'normalized_code': normalized_code,
                'part_type': part_type,
                'intended_part': intended_part,
                'color_ar': color_ar,
                'outfit_index': outfit_idx,
                'matched': True,
                'fabric_id': _ext_id(fabric),
                'fabric_name': fabric.name,
                'fabric_unit': fabric.unit or 'كيلو',
                'fabric_color_id': color_ext_id,
                'fabric_color_code': to_latin_digits(matched_color.color_code).strip(),
                'fabric_color_name': matched_color.color_name or '',
                'fabric_color_hex': matched_color.hex_code or '#64748b',
                'available_stock': _available_stock_for_color(matched_color),
            })
        else:
            if normalized_code in seen_normalized_codes:
                continue
            seen_normalized_codes.add(normalized_code)
            unmatched_count += 1
            results.append({
                'detected_code': detected_code,
                'normalized_code': normalized_code,
                'part_type': part_type,
                'intended_part': base_intended,
                'color_ar': color_ar,
                'outfit_index': outfit_idx,
                'matched': False,
                'warning': 'الكود غير مسجل في مخزن الأقمشة',
            })

    return {
        'items': results,
        'matched_count': matched_count,
        'unmatched_count': unmatched_count,
        'model': effective_model,
    }
