import mimetypes

from django.conf import settings
from django.contrib import admin
from django.http import (
    FileResponse,
    Http404,
    HttpResponseForbidden,
    HttpResponseNotAllowed,
)
from django.urls import include, path

from api.storage_r2 import (
    CACHE_CONTROL,
    PRIVATE_MEDIA_PREFIXES,
    THUMB_PREFIX,
    is_local_storage,
    is_valid_public_image_key,
    read_local_public_image_bytes,
    resolve_local_media_path,
)


def serve_public_local_media(request, rel_path: str):
    """Safe Django fallback route for ``GET /media/<rel_path>``.

    Active when ``ACTIVE_STORAGE_BACKEND == 'local'`` (dynamically evaluated)
    or ``SERVE_MEDIA_VIA_DJANGO=True``. Strictly serves ONLY files inside
    ``PUBLIC_IMAGE_FOLDERS`` and ``thumbs/<PUBLIC_IMAGE_FOLDER>/...``, and
    returns 403 for private/archived folders (``_trash/``, ``user_sounds/``,
    ``chat_images/``, ``chat_voice/``, ``task_images/``, ``task_voice/``).
    """
    if request.method not in ('GET', 'HEAD'):
        return HttpResponseNotAllowed(['GET', 'HEAD'])

    if not (is_local_storage() or getattr(settings, 'SERVE_MEDIA_VIA_DJANGO', False)):
        raise Http404

    clean = str(rel_path or '').strip().lstrip('/')
    if not clean or '..' in clean or '\\' in clean:
        return HttpResponseForbidden('Forbidden')

    lower_clean = clean.lower()
    if (
        lower_clean == '_trash'
        or any(lower_clean.startswith(prefix) for prefix in PRIVATE_MEDIA_PREFIXES)
    ):
        return HttpResponseForbidden('Forbidden')

    if not is_valid_public_image_key(clean):
        return HttpResponseForbidden('Forbidden')

    local_path = resolve_local_media_path(clean)
    if (local_path is None or not local_path.is_file()) and clean.startswith(THUMB_PREFIX) and clean.endswith('.webp'):
        # Auto-generate missing thumbnail on demand when the original exists on local disk.
        orig_key = clean[len(THUMB_PREFIX):-len('.webp')]
        if is_valid_public_image_key(orig_key):
            try:
                read_local_public_image_bytes(orig_key, variant='thumb')
                local_path = resolve_local_media_path(clean)
            except FileNotFoundError:
                local_path = None

    if local_path is None or not local_path.is_file():
        raise Http404

    ext = clean.rsplit('.', 1)[-1].lower() if '.' in clean else ''
    explicit_ct = {
        'webp': 'image/webp',
        'jpg': 'image/jpeg',
        'jpeg': 'image/jpeg',
        'png': 'image/png',
        'gif': 'image/gif',
    }.get(ext)
    content_type = explicit_ct or mimetypes.guess_type(str(local_path))[0] or 'application/octet-stream'

    resp = FileResponse(open(local_path, 'rb'), content_type=content_type)
    resp['Cache-Control'] = CACHE_CONTROL
    resp['X-Content-Type-Options'] = 'nosniff'
    return resp


urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/', include('api.urls')),  # هذا السطر ضروري لربط جميع مسارات الـ API
    path('media/<path:rel_path>', serve_public_local_media, name='public-local-media'),
]
