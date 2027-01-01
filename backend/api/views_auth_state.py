from .views_common import *
from .views_common import _truthy_permission_keys, _accessory_price_snapshot
from .models_auth import (
    normalize_ui_preferences,
    CUSTOMIZE_NAVIGATION_PERM_KEY,
    NOTIFICATION_PERMISSION_KEY_SET,
    normalize_notification_permissions,
)
from .throttles import ProfileUpdateRateThrottle
from .cache_version import (
    attach_etag,
    build_etag,
    bump_cache_version,
    etag_matches,
    get_cache_version,
    not_modified_response,
)
from .storage_r2 import (
    CACHE_CONTROL as R2_IMMUTABLE_CACHE_CONTROL,
    build_direct_r2_public_url,
    delete_branding_logo_object,
    ensure_thumbnail_in_r2,
    extract_r2_key_from_url,
    fetch_or_generate_image_variant,
    is_embedded_image,
    is_local_storage,
    is_valid_public_image_key,
    r2_is_configured,
    r2_s3_is_configured,
    read_local_public_image_bytes,
    resolve_branding_logo_url,
    thumb_key_for_key,
    upload_branding_logo_file,
)
from .serializers import rank_payload, serialize_public_branding
from django.db.models import Count as _Count, Exists, OuterRef
from django.http import HttpResponseRedirect
from rest_framework.views import APIView

import logging

logger = logging.getLogger(__name__)

def _serialize_online_user(user_obj, context) -> dict:
    """Lightweight presence payload for online users (omits heavy ui_preferences/cards_layout blobs)."""
    role_name = user_obj.role.name if user_obj.role else (user_obj.role_title or 'موظف تشغيل')
    role_ext_id = get_ext_id(user_obj.role) if user_obj.role else None
    return {
        'id': get_ext_id(user_obj),
        'username': user_obj.username,
        'real_name': user_obj.real_name,
        'avatar': user_obj.avatar or '',
        'role': role_name,
        'role_id': role_ext_id,
        'is_sudo': bool(user_obj.is_sudo or user_obj.username.lower() == 'sudo'),
        'is_active': bool(user_obj.is_active),
        'last_seen': user_obj.last_seen.isoformat() if user_obj.last_seen else None,
        'last_active': user_obj.last_active.isoformat() if user_obj.last_active else None,
        **rank_payload(user_obj, context),
    }


class AuthViewSet(viewsets.ViewSet):
    """
    Real backend authentication: login, session verification (me), and logout.
    """
    permission_classes = [AllowAny]

    @action(detail=False, methods=['post'], throttle_classes=[LoginRateThrottle])
    def login(self, request):
        ensure_initial_seed()
        username = (request.data.get('username') or '').strip()
        password = request.data.get('password') or ''

        if not username or not password:
            return Response(
                {'detail': 'يرجى إدخال اسم المستخدم وكلمة المرور'},
                status=status.HTTP_400_BAD_REQUEST
            )

        def _log_failed_login(reason_label: str, target_user=None):
            try:
                attempted = username[:150]
                AuditLog.objects.create(
                    user_id_ref=str(getattr(target_user, 'client_id', '') or ''),
                    user_name=attempted,
                    user_full_name=str(getattr(target_user, 'real_name', '') or attempted),
                    section='تسجيل الدخول والخروج',
                    action_type='login_failed',
                    action='محاولة دخول فاشلة',
                    target_name=attempted,
                    details=f'محاولة تسجيل دخول فاشلة باسم المستخدم @{attempted} ({reason_label})',
                    changes=[],
                    ip_address=get_client_ip(request),
                    timestamp=timezone.localtime().strftime('%Y-%m-%d %H:%M:%S'),
                )
            except Exception:
                pass

        user = UserProfile.objects.select_related('role', 'created_by').filter(username__iexact=username).first()
        if not user:
            _log_failed_login('بيانات غير مطابقة')
            return Response(
                {'detail': 'بيانات الدخول غير صحيحة'},
                status=status.HTTP_401_UNAUTHORIZED
            )

        if not user.is_active and not (user.is_sudo or user.username.lower() == 'sudo'):
            _log_failed_login('حساب موقوف', target_user=user)
            return Response(
                {'detail': 'هذا الحساب موقوف حالياً، يرجى مراجعة إدارة المصنع'},
                status=status.HTTP_403_FORBIDDEN
            )

        if not user.check_password(password):
            _log_failed_login('بيانات غير مطابقة', target_user=user)
            return Response(
                {'detail': 'بيانات الدخول غير صحيحة'},
                status=status.HTTP_401_UNAUTHORIZED
            )

        if not user.auth_token:
            user.auth_token = secrets.token_hex(32)
        user.last_active = timezone.now()
        user.last_seen = timezone.now()
        user.save(update_fields=['auth_token', 'last_active', 'last_seen'])

        # Do not log sudo emergency account into public audit logs so regular users never know of its existence
        if not is_sudo_account(user):
            log_action(
                request,
                section='تسجيل الدخول والخروج',
                action_type='login',
                target_name=user.real_name or user.username,
                details=f"تسجيل دخول ناجح للمستخدم @{user.username}",
                user=user,
            )

        request.user_profile = user
        return Response({
            'token': user.auth_token,
            'user': UserProfileSerializer(user, context={'request': request}).data
        })

    @action(detail=False, methods=['get'])
    def me(self, request):
        ensure_initial_seed()
        user = resolve_request_user_profile(request)
        if not user or (not user.is_active and not user.is_sudo and user.username.lower() != 'sudo'):
            return Response(
                {'detail': 'الجلسة غير صالحة أو تم إيقاف الحساب'},
                status=status.HTTP_401_UNAUTHORIZED
            )
        request.user_profile = user
        user.last_active = timezone.now()
        user.last_seen = timezone.now()
        user.save(update_fields=['last_active', 'last_seen'])
        return Response({
            'user': UserProfileSerializer(user, context={'request': request}).data
        })

    @action(detail=False, methods=['get', 'post'])
    def heartbeat(self, request):
        """Lightweight ONLINE heartbeat + live online users list."""
        user = resolve_request_user_profile(request)
        if not user:
            return Response(
                {'detail': 'الجلسة غير صالحة أو منتهية'},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        request.user_profile = user
        UserProfile.objects.filter(pk=user.pk).update(last_seen=timezone.now())
        visible_users = UserProfile.objects.select_related('role').exclude(
            username__iexact='sudo'
        ).exclude(is_sudo=True)
        visible_users = rank_scoped_queryset(visible_users, request)
        if user and not is_sudo_profile(user):
            visible_users = (visible_users | UserProfile.objects.filter(pk=user.pk)).distinct()
        online_since = timezone.now() - timedelta(minutes=5)
        online_users = visible_users.filter(last_seen__gte=online_since)
        ctx = {'request': request}
        return Response({
            'onlineUsers': [_serialize_online_user(u, ctx) for u in online_users]
        })

    @action(detail=False, methods=['post'])
    def logout(self, request):
        user = resolve_request_user_profile(request)
        if user and not is_sudo_account(user):
            log_action(
                request,
                section='تسجيل الدخول والخروج',
                action_type='logout',
                target_name=user.real_name or user.username,
                details=f"تسجيل خروج للمستخدم @{user.username}",
                user=user,
            )
        if user:
            # إبطال الرمز ومسح last_seen فعلياً حتى يخرج المستخدم من قائمة المتصلين فوراً.
            UserProfile.objects.filter(pk=user.pk).update(auth_token=None, last_seen=None)
        return Response({'status': 'logged_out'})

    @action(
        detail=False,
        methods=['post'],
        permission_classes=[IsAuthenticatedProfile],
        throttle_classes=[ProfileUpdateRateThrottle],
    )
    def update_profile(self, request):
        """تعديل الملف الشخصي للمستخدم الحالي فقط (الاسم، الهاتف، الصورة الشخصية، كلمة المرور).

        يمنع تعديل الدور أو الرتبة أو الصلاحيات أو حالة الحساب أو is_sudo نهائياً.
        """
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        if not profile:
            return Response(
                {'detail': 'الجلسة غير صالحة أو منتهية'},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        request.user_profile = profile
        data = request.data if isinstance(request.data, dict) else {}

        # منع تعديل أي حقل إداري/صلاحيات عبر هذا الإجراء نهائياً.
        forbidden_keys = (
            'role', 'role_id', 'role_title', 'rank_level',
            'permissions', 'custom_permissions', 'custom_notification_permissions',
            'delegatable_permissions',
            'is_sudo', 'is_active', 'username',
        )
        attempted_forbidden = [k for k in forbidden_keys if k in data]
        if attempted_forbidden:
            return Response(
                {'detail': 'لا يُسمح بتعديل الصلاحيات أو الدور أو حالة الحساب من نافذة الملف الشخصي'},
                status=status.HTTP_403_FORBIDDEN,
            )

        changes = []

        if 'real_name' in data:
            new_real_name = str(data.get('real_name') or '').strip()
            if not new_real_name:
                return Response(
                    {'detail': 'الاسم الكامل مطلوب ولا يمكن تركه فارغاً'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if new_real_name[:200] != (profile.real_name or ''):
                changes.append({
                    'field': 'real_name',
                    'label': 'الاسم الكامل',
                    'old': profile.real_name or '',
                    'new': new_real_name[:200],
                })
                profile.real_name = new_real_name[:200]

        if 'phone' in data:
            new_phone = str(data.get('phone') or '').strip()[:50]
            if new_phone != (profile.phone or ''):
                changes.append({
                    'field': 'phone',
                    'label': 'رقم الهاتف',
                    'old': profile.phone or '—',
                    'new': new_phone or '—',
                })
                profile.phone = new_phone

        if 'avatar' in data:
            raw_avatar = data.get('avatar')
            clean_avatar = (
                clean_image_value(str(raw_avatar).strip(), 'avatars', 'الصورة الشخصية')
                if raw_avatar not in (None, '')
                else ''
            )
            if clean_avatar != (profile.avatar or ''):
                changes.append({
                    'field': 'avatar',
                    'label': 'الصورة الشخصية',
                    'old': 'موجودة' if profile.avatar else '—',
                    'new': 'محدّثة' if clean_avatar else 'محذوفة',
                })
                profile.avatar = clean_avatar

        if 'ui_preferences' in data:
            incoming_prefs = data.get('ui_preferences')
            if not isinstance(incoming_prefs, dict):
                return Response(
                    {'detail': 'صيغة تفضيلات الواجهة والتنقل غير صالحة'},
                    status=status.HTTP_400_BAD_REQUEST,
                )

            current_prefs = normalize_ui_preferences(profile.ui_preferences)
            restricted_keys = ('nav_mode', 'accordion_mode', 'cards_layout')
            attempted_restricted = [k for k in restricted_keys if k in incoming_prefs]
            if attempted_restricted and not (
                is_sudo_account(profile) or profile.has_perm(CUSTOMIZE_NAVIGATION_PERM_KEY)
            ):
                return Response(
                    {'detail': 'ليس لديك صلاحية تخصيص شكل التنقل والواجهة'},
                    status=status.HTTP_403_FORBIDDEN,
                )

            updated_prefs = dict(current_prefs)

            if 'sidebar_collapsed' in incoming_prefs:
                updated_prefs['sidebar_collapsed'] = bool(incoming_prefs.get('sidebar_collapsed'))

            if 'nav_mode' in incoming_prefs:
                new_nav_mode = incoming_prefs.get('nav_mode')
                if new_nav_mode not in ('sidebar', 'cards'):
                    return Response(
                        {'detail': 'وضع التنقل غير صالح (القيم المسموحة: sidebar أو cards)'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if new_nav_mode != current_prefs['nav_mode']:
                    changes.append({
                        'field': 'nav_mode',
                        'label': 'وضع التنقل',
                        'old': 'كروت التنقل' if current_prefs['nav_mode'] == 'cards' else 'القائمة الجانبية',
                        'new': 'كروت التنقل' if new_nav_mode == 'cards' else 'القائمة الجانبية',
                    })
                updated_prefs['nav_mode'] = new_nav_mode

            if 'accordion_mode' in incoming_prefs:
                new_accordion = bool(incoming_prefs.get('accordion_mode'))
                if new_accordion != current_prefs['accordion_mode']:
                    changes.append({
                        'field': 'accordion_mode',
                        'label': 'فتح مجموعة واحدة في القائمة الجانبية',
                        'old': 'مفعّل' if current_prefs['accordion_mode'] else 'معطّل',
                        'new': 'مفعّل' if new_accordion else 'معطّل',
                    })
                updated_prefs['accordion_mode'] = new_accordion

            if 'cards_layout' in incoming_prefs:
                new_layout = incoming_prefs.get('cards_layout')
                if new_layout is not None and not isinstance(new_layout, dict):
                    return Response(
                        {'detail': 'تخطيط كروت التنقل يجب أن يكون كائناً صالحاً أو فارغاً (null)'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if new_layout != current_prefs['cards_layout']:
                    changes.append({
                        'field': 'cards_layout',
                        'label': 'تخطيط كروت التنقل',
                        'old': 'مخصص' if current_prefs['cards_layout'] else 'افتراضي',
                        'new': 'مخصص' if new_layout else 'افتراضي',
                    })
                updated_prefs['cards_layout'] = new_layout

            if 'settings_layout_mode' in incoming_prefs:
                new_settings_mode = incoming_prefs.get('settings_layout_mode')
                if new_settings_mode not in ('auto', 'sidebar_swap', 'card_hub'):
                    return Response(
                        {
                            'detail': (
                                'نمط عرض الإعدادات غير صالح '
                                '(القيم المسموحة: auto أو sidebar_swap أو card_hub)'
                            )
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                settings_mode_labels = {
                    'auto': 'تلقائي حسب وضع التنقل',
                    'sidebar_swap': 'تبديل القائمة الجانبية',
                    'card_hub': 'لوحة كروت الإعدادات',
                }
                if new_settings_mode != current_prefs['settings_layout_mode']:
                    changes.append({
                        'field': 'settings_layout_mode',
                        'label': 'نمط عرض الإعدادات',
                        'old': settings_mode_labels.get(current_prefs['settings_layout_mode'], 'تلقائي'),
                        'new': settings_mode_labels.get(new_settings_mode, new_settings_mode),
                    })
                updated_prefs['settings_layout_mode'] = new_settings_mode

            if 'production_speed_monitors' in incoming_prefs:
                raw_monitors = incoming_prefs.get('production_speed_monitors')
                if not isinstance(raw_monitors, list):
                    return Response(
                        {'detail': 'قائمة مراقبات الإنتاج والسرعة يجب أن تكون مصفوفة صالحة'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                updated_prefs['production_speed_monitors'] = raw_monitors

            profile.ui_preferences = normalize_ui_preferences(updated_prefs)

        new_password = data.get('new_password')
        current_password = data.get('current_password')
        password_rotated = False
        if new_password is not None and str(new_password) != '':
            if not current_password:
                return Response(
                    {'detail': 'يرجى إدخال كلمة المرور الحالية لتأكيد تغيير كلمة المرور'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not profile.check_password(str(current_password)):
                return Response(
                    {'detail': 'كلمة المرور الحالية غير صحيحة'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if len(str(new_password)) < 4:
                return Response(
                    {'detail': 'كلمة المرور الجديدة يجب أن تكون 4 أحرف على الأقل'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            profile.set_password(str(new_password))
            # H-09: تدوير وإبطال التوكن القديم فوراً عند تغيير كلمة المرور لحماية الحساب.
            profile.auth_token = secrets.token_hex(32)
            password_rotated = True
            changes.append({
                'field': 'password',
                'label': 'كلمة المرور',
                'old': '••••••',
                'new': 'تم التغيير',
            })

        try:
            profile.save()
        except ValidationError as exc:
            detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)

        changed_fields = {c.get('field') for c in changes if isinstance(c, dict)}
        if changed_fields & {'avatar', 'real_name', 'phone'}:
            bump_cache_version('state')

        if changes and not is_sudo_account(profile):
            log_action(
                request,
                section='حسابي الشخصي',
                action_type='update',
                target_name=profile.real_name or profile.username,
                details=f"حدّث المستخدم @{profile.username} بيانات ملفه الشخصي",
                changes=changes,
                user=profile,
            )

        resp_payload = {
            'user': UserProfileSerializer(profile, context={'request': request}).data
        }
        if password_rotated:
            resp_payload['token'] = profile.auth_token
        return Response(resp_payload)


# ---------------------------------------------------------------------------
# /state/ per-section filtering
# The single sync endpoint used to return every table to every authenticated
# user. Each business section is now gated: users only receive the lists their
# role can open in the UI, and forbidden lists are returned as empty arrays so
# the frontend keeps its shape (no crash on `undefined.map`).
# ---------------------------------------------------------------------------
STATE_SECTION_KEYS = {
    'models': ('design', 'cutting', 'printing', 'qc', 'sewing', 'assembly_packaging', 'dozens', 'finished_goods', 'tracking', 'reports', 'production_wh', 'accessories', 'purchase_requests', 'readiness', 'secondary_requirements'),
    'requirements': ('design', 'cutting', 'printing', 'qc', 'sewing', 'assembly_packaging', 'dozens', 'tracking', 'reports', 'production_wh', 'readiness'),
    'accessories': ('design', 'cutting', 'printing', 'qc', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh', 'accessories', 'readiness'),
    'cuttingRecords': ('cutting', 'printing', 'qc', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness'),
    'qcRecords': ('cutting', 'printing', 'qc', 'sewing', 'assembly_packaging', 'dozens', 'tracking', 'reports', 'production_wh', 'readiness'),
    'printDispatches': ('cutting', 'printing', 'qc', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness'),
    'sewingDispatches': ('printing', 'qc', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness'),
    'packagingRequirements': ('assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness', 'secondary_requirements'),
    'modelSecondaryRequirements': ('assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness', 'secondary_requirements'),
    'finishingRecords': ('assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness'),
    'assemblyStageRecords': ('assembly_packaging', 'tracking', 'reports', 'production_wh', 'readiness'),
    'workshopEvaluations': ('qc', 'printing', 'sewing', 'assembly_packaging', 'tracking', 'reports'),
    'packagingMaterialRules': ('assembly_packaging', 'production_wh', 'reports'),
    'packagingMaterialTransactions': ('assembly_packaging', 'production_wh', 'reports'),
    'fabrics': ('fabric', 'design', 'cutting', 'qc', 'assembly_packaging', 'tracking', 'reports', 'production_wh'),
    'fabricColors': ('fabric', 'design', 'cutting', 'qc', 'assembly_packaging', 'tracking', 'reports', 'production_wh'),
    'fabricTransactions': ('fabric', 'design', 'cutting', 'tracking', 'reports', 'production_wh'),
    'accessoryTypes': ('accessories', 'purchase_requests', 'design', 'cutting', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh'),
    'accessoryItems': ('accessories', 'purchase_requests', 'design', 'cutting', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh'),
    'accessoryTransactions': ('accessories', 'design', 'sewing', 'assembly_packaging', 'tracking', 'reports', 'production_wh'),
    'purchaseRequests': ('purchase_requests',),
}


def visible_sections_for(profile):
    """
    Returns the set of section keys the profile may read, or ``None`` when the
    viewer is unrestricted (sudo).
    """
    if profile is None:
        return set()
    if is_sudo_profile(profile) or (profile.username or '').lower() == 'sudo':
        return None
    allowed = {
        section
        for section, perm_field in HasDynamicSectionPermission.section_perm_map.items()
        if profile.has_perm(perm_field)
        or profile.has_perm(perm_field.replace('_view', '_edit'))
    }
    if profile.has_perm('reports_view') or profile.has_perm('can_reports'):
        allowed.add('reports')
    if any(profile.has_perm(key) for key in READINESS_PERM_KEYS):
        allowed.add('readiness')
    if (
        profile.has_perm('model_secondary_requirements')
        or profile.has_perm('manage_permissions')
    ):
        allowed.add('secondary_requirements')
    if can_access_dozens_packing(profile):
        allowed.add('dozens')
    if can_access_finished_goods_warehouse(profile):
        allowed.add('finished_goods')
    return allowed


def filter_state_by_sections(payload, allowed_sections):
    """Empties every gated list the viewer's sections do not cover."""
    if allowed_sections is None:
        return payload
    for key, sections in STATE_SECTION_KEYS.items():
        if key in payload and not (allowed_sections & set(sections)):
            payload[key] = []
    return payload


ARCHIVED_WINDOW_DAYS = 30
COMPLETED_ARCHIVE_STATUSES = ('مخزن الإنتاج التام', 'مكتمل الإنتاج')
MODEL_SCOPED_STATE_KEYS = (
    'models',
    'requirements',
    'accessories',
    'cuttingRecords',
    'qcRecords',
    'printDispatches',
    'sewingDispatches',
    'packagingRequirements',
    'modelSecondaryRequirements',
    'finishingRecords',
    'assemblyStageRecords',
    'workshopEvaluations',
)


def _active_and_recent_models_q(now_dt):
    """Q filter for non-deleted ModelItem rows belonging to the hot 30-day /api/state/ window."""
    from .models_tasks import DelegatedTask, TASK_BLOCKING_STATUSES

    cutoff_dt = now_dt - timedelta(days=ARCHIVED_WINDOW_DAYS)
    open_print_exists = Exists(
        PrintDispatch.objects.filter(model_id=OuterRef('pk')).exclude(
            status__in=('تم الاستلام', 'تم الاستلام بالمصنع')
        )
    )
    open_sewing_exists = Exists(
        SewingDispatch.objects.filter(model_id=OuterRef('pk')).exclude(
            status='تم الاستلام'
        )
    )
    open_finishing_exists = Exists(
        FinishingRecord.objects.filter(model_id=OuterRef('pk'), actual_exit_date__isnull=True)
    )
    open_assembly_exists = Exists(
        AssemblyStageRecord.objects.filter(model_id=OuterRef('pk'), actual_exit_date__isnull=True)
    )
    open_dozen_exists = Exists(
        DozenProductionRun.objects.filter(model_id=OuterRef('pk'), completed_at__isnull=True)
    )
    active_blocking_task_exists = Exists(
        DelegatedTask.objects.filter(
            Q(linked_model_id=OuterRef('pk')) | Q(model_links__model_item_id=OuterRef('pk')),
            blocks_model_progression=True,
            gate_overridden_at__isnull=True,
            status__in=TASK_BLOCKING_STATUSES,
        )
    )
    return (
        ~Q(status__in=COMPLETED_ARCHIVE_STATUSES)
        | Q(updated_at__gte=cutoff_dt)
        | Q(created_at__gte=cutoff_dt)
        | open_print_exists
        | open_sewing_exists
        | open_finishing_exists
        | open_assembly_exists
        | open_dozen_exists
        | active_blocking_task_exists
    )


def _serialize_model_scoped_collections(scoped_model_pks, req_ctx, section_allowed):
    """Serializes the 12 model-bound ERP collections scoped to ``scoped_model_pks`` (or all non-deleted if None)."""
    empty_payload = {key: [] for key in MODEL_SCOPED_STATE_KEYS}
    if scoped_model_pks is not None and len(scoped_model_pks) == 0:
        return empty_payload

    need_models = section_allowed('models')
    need_finishing = section_allowed('finishingRecords')
    need_assembly = section_allowed('assemblyStageRecords')
    need_cutting = section_allowed('cuttingRecords') or need_models
    need_qc = section_allowed('qcRecords') or need_models
    need_print = section_allowed('printDispatches') or need_models
    need_sewing = section_allowed('sewingDispatches') or need_models or need_finishing or need_assembly

    def _scope_child_qs(qs):
        if scoped_model_pks is None:
            return qs.filter(model__is_deleted=False)
        return qs.filter(model__is_deleted=False, model_id__in=scoped_model_pks)

    cutting_records_list = (
        list(
            _scope_child_qs(
                CuttingRecord.objects.select_related('model', 'routing_group', 'routing_piece')
                .prefetch_related('color_layers__spread')
            )
        )
        if need_cutting
        else []
    )
    qc_records_list = (
        list(
            _scope_child_qs(
                QCRecord.objects.select_related('model', 'routing_piece', 'routing_piece__group')
            )
        )
        if need_qc
        else []
    )
    print_dispatches_list = (
        list(
            _scope_child_qs(
                PrintDispatch.objects.select_related('model', 'workshop', 'routing_piece', 'routing_piece__group')
            )
        )
        if need_print
        else []
    )
    sewing_dispatches_list = (
        list(
            _scope_child_qs(
                SewingDispatch.objects.select_related('model', 'workshop', 'routing_group', 'routing_piece')
            )
        )
        if need_sewing
        else []
    )

    routing_sewings_by_model = {}
    for rec in sewing_dispatches_list:
        routing_sewings_by_model.setdefault(rec.model_id, []).append(rec)

    finishing_records_list = (
        list(
            _scope_child_qs(
                FinishingRecord.objects.select_related('model', 'workshop', 'routing_group', 'routing_piece')
            )
        )
        if (need_finishing or need_assembly)
        else []
    )
    routing_finishings_by_model = {}
    for rec in finishing_records_list:
        routing_finishings_by_model.setdefault(rec.model_id, []).append(rec)

    finishing_records_data = []
    if need_finishing:
        daily_qs = FinishingDailyProductionEntry.objects.filter(
            finishing_record__model__is_deleted=False
        )
        if scoped_model_pks is not None:
            daily_qs = daily_qs.filter(finishing_record__model_id__in=scoped_model_pks)
        finishing_log_counts = {
            row['finishing_record_id']: (int(row['days'] or 0), int(row['entries'] or 0))
            for row in daily_qs.values('finishing_record_id').annotate(
                days=_Count('work_date', distinct=True),
                entries=_Count('id'),
            )
        }
        finishing_ctx = {
            **req_ctx,
            'finishing_log_counts': finishing_log_counts,
            'routing_sewings_by_model': routing_sewings_by_model,
        }
        finishing_records_data = FinishingRecordSerializer(
            finishing_records_list,
            many=True,
            context=finishing_ctx,
        ).data

    assembly_stage_records_data = []
    if need_assembly:
        assembly_records_list = list(
            _scope_child_qs(
                AssemblyStageRecord.objects.select_related('model', 'workshop', 'routing_group', 'routing_piece')
            )
        )
        routing_ironings_by_model = {}
        for rec in assembly_records_list:
            if rec.stage == 'ironing':
                routing_ironings_by_model.setdefault(rec.model_id, []).append(rec)

        asm_daily_qs = AssemblyDailyProductionEntry.objects.filter(
            assembly_record__model__is_deleted=False
        )
        if scoped_model_pks is not None:
            asm_daily_qs = asm_daily_qs.filter(assembly_record__model_id__in=scoped_model_pks)
        assembly_log_counts = {
            row['assembly_record_id']: (int(row['days'] or 0), int(row['entries'] or 0))
            for row in asm_daily_qs.values('assembly_record_id').annotate(
                days=_Count('work_date', distinct=True),
                entries=_Count('id'),
            )
        }
        assembly_ctx = {
            **req_ctx,
            'assembly_log_counts': assembly_log_counts,
            'routing_finishings_by_model': routing_finishings_by_model,
            'routing_ironings_by_model': routing_ironings_by_model,
            'routing_sewings_by_model': routing_sewings_by_model,
        }
        assembly_stage_records_data = AssemblyStageRecordSerializer(
            assembly_records_list,
            many=True,
            context=assembly_ctx,
        ).data

    models_data = []
    if need_models:
        routing_cuts_by_model = {}
        for rec in cutting_records_list:
            routing_cuts_by_model.setdefault(rec.model_id, []).append(rec)
        routing_qcs_by_model = {}
        for rec in qc_records_list:
            routing_qcs_by_model.setdefault(rec.model_id, []).append(rec)
        routing_prints_by_model = {}
        for rec in print_dispatches_list:
            routing_prints_by_model.setdefault(rec.model_id, []).append(rec)

        from .models_tasks import DelegatedTask, TASK_BLOCKING_STATUSES
        blocking_tasks_by_model = {}
        seen_bt_pairs = set()
        bt_qs = DelegatedTask.objects.filter(
            Q(linked_model__isnull=False) | Q(model_links__isnull=False),
            blocks_model_progression=True,
            gate_overridden_at__isnull=True,
            status__in=TASK_BLOCKING_STATUSES,
        )
        if scoped_model_pks is not None:
            bt_qs = bt_qs.filter(
                Q(linked_model_id__in=scoped_model_pks) | Q(model_links__model_item_id__in=scoped_model_pks)
            )
        for bt in (
            bt_qs.select_related('blocked_routing_step', 'blocked_routing_step__piece')
            .prefetch_related('model_links')
            .distinct()
            .order_by('-created_at', '-id')
        ):
            linked_pks = []
            if bt.linked_model_id:
                linked_pks.append(bt.linked_model_id)
            for ml in bt.model_links.all():
                if ml.model_item_id and ml.model_item_id not in linked_pks:
                    linked_pks.append(ml.model_item_id)
            for m_pk in linked_pks:
                pair = (m_pk, bt.pk)
                if pair in seen_bt_pairs:
                    continue
                seen_bt_pairs.add(pair)
                blocking_tasks_by_model.setdefault(m_pk, []).append(bt)

        models_ctx = {
            **req_ctx,
            'routing_cuts_by_model': routing_cuts_by_model,
            'routing_qcs_by_model': routing_qcs_by_model,
            'routing_prints_by_model': routing_prints_by_model,
            'routing_sewings_by_model': routing_sewings_by_model,
            'blocking_tasks_by_model': blocking_tasks_by_model,
        }
        models_qs = ModelItem.objects.filter(is_deleted=False)
        if scoped_model_pks is not None:
            models_qs = models_qs.filter(pk__in=scoped_model_pks)
        models_data = ModelItemSerializer(
            models_qs.select_related('factory', 'secondary_requirement', 'packaging_requirement')
            .prefetch_related(
                'timeline', 'accessories__model', 'requirements', 'requirements__color',
                'fabric_dispositions__fabric_color',
                'routing_groups', 'routing_pieces', 'routing_pieces__group', 'routing_pieces__steps',
            ),
            many=True,
            context=models_ctx,
        ).data

    requirements_data = []
    if section_allowed('requirements'):
        from .services_fabric_ledger import compute_fabric_ledger_for_models
        reqs_list = list(
            _scope_child_qs(ModelRequirement.objects.select_related('model', 'color'))
        )
        req_model_ids = sorted({r.model_id for r in reqs_list if r.model_id})
        fabric_ledger_map = compute_fabric_ledger_for_models(req_model_ids)
        requirements_data = ModelRequirementSerializer(
            reqs_list,
            many=True,
            context={**req_ctx, 'fabric_ledger_map': fabric_ledger_map},
        ).data

    return {
        'models': models_data,
        'requirements': requirements_data,
        'accessories': (
            ModelAccessorySerializer(
                _scope_child_qs(ModelAccessory.objects.select_related('model')),
                many=True,
                context=req_ctx,
            ).data
            if section_allowed('accessories')
            else []
        ),
        'cuttingRecords': (
            CuttingRecordSerializer(cutting_records_list, many=True).data
            if section_allowed('cuttingRecords')
            else []
        ),
        'qcRecords': (
            QCRecordSerializer(qc_records_list, many=True).data
            if section_allowed('qcRecords')
            else []
        ),
        'printDispatches': (
            PrintDispatchSerializer(print_dispatches_list, many=True, context=req_ctx).data
            if section_allowed('printDispatches')
            else []
        ),
        'sewingDispatches': (
            SewingDispatchSerializer(sewing_dispatches_list, many=True, context=req_ctx).data
            if section_allowed('sewingDispatches')
            else []
        ),
        'packagingRequirements': (
            PackagingRequirementSerializer(
                _scope_child_qs(PackagingRequirement.objects.select_related('model')),
                many=True,
            ).data
            if section_allowed('packagingRequirements')
            else []
        ),
        'modelSecondaryRequirements': (
            ModelSecondaryRequirementSerializer(
                _scope_child_qs(ModelSecondaryRequirement.objects.select_related('model')),
                many=True,
            ).data
            if section_allowed('modelSecondaryRequirements')
            else []
        ),
        'finishingRecords': finishing_records_data,
        'assemblyStageRecords': assembly_stage_records_data,
        'workshopEvaluations': (
            WorkshopEvaluationSerializer(
                _scope_child_qs(
                    WorkshopEvaluation.objects.select_related(
                        'workshop', 'model', 'print_dispatch', 'sewing_dispatch',
                        'finishing_record', 'assembly_stage_record'
                    )
                ),
                many=True,
                context=req_ctx,
            ).data
            if section_allowed('workshopEvaluations')
            else []
        ),
    }


class StateViewSet(viewsets.ViewSet):
    """
    Returns the complete, live ERP database state in a single atomic request.
    Note: Sudo account is strictly excluded from users list and audit logs (Task 2).
    """
    permission_classes = [IsAuthenticatedProfile]
    throttle_classes = [SyncRateThrottle]

    def list(self, request):
        ensure_initial_seed()
        # لا نستدعي sync_reserved_quantities() هنا: يتم استدعاؤه عند كل تعديل فعلي
        # في خطة التصميم أو صرف القماش، واستدعاؤه في كل قراءة للحالة يفرض فحصاً
        # وكتابة على كامل جداول الألوان والإكسسوارات مع كل تحديث للصفحة.

        # Heartbeat: keep the current user's ONLINE marker fresh (throttled to 1 write/min).
        current_profile = resolve_request_user_profile(request)
        now_dt = timezone.now()
        if current_profile:
            # Attach the resolved profile so rank scoping/serializers see the viewer.
            request.user_profile = current_profile
            if not current_profile.last_seen or (now_dt - current_profile.last_seen).total_seconds() >= 60:
                UserProfile.objects.filter(pk=current_profile.pk).update(last_seen=now_dt)

        viewer_rank = get_viewer_rank(request)
        viewer_is_sudo = bool(current_profile and is_sudo_profile(current_profile))
        qp = getattr(request, 'query_params', None)
        if qp is None:
            qp = getattr(request, 'GET', {}) or {}
        include_archived = str(qp.get('include_archived') or '').strip().lower() in (
            '1', 'true', 'yes',
        )

        # Conditional GET (ETag / 304 Not Modified) — returns immediately BEFORE any
        # permission expansion, packaging seed check, or heavy DB serialization.
        def _compute_state_etag():
            return build_etag(
                'state-v2',
                current_profile.pk if current_profile else 0,
                current_profile.role_id if current_profile else 0,
                viewer_rank,
                int(viewer_is_sudo),
                int(include_archived),
                get_cache_version('state', ttl_seconds=20),
                timezone.localdate().isoformat(),
            )

        state_etag = _compute_state_etag()
        if etag_matches(request, state_etag):
            return not_modified_response(state_etag)

        req_ctx = {'request': request}
        allowed_sections = visible_sections_for(current_profile)
        ensure_packaging_material_categories()
        # Recompute ETag in case first-time seeding created rows and bumped 'state'.
        state_etag = _compute_state_etag()

        def _section_allowed(payload_key: str) -> bool:
            if allowed_sections is None:
                return True
            req_sections = STATE_SECTION_KEYS.get(payload_key)
            if not req_sections:
                return True
            return bool(allowed_sections & set(req_sections))

        visible_users = UserProfile.objects.select_related('role', 'created_by').exclude(username__iexact='sudo').exclude(is_sudo=True)
        visible_ranks = visible_rank_levels(viewer_rank)
        if current_profile is not None and not viewer_is_sudo:
            # الرتب المرئية + الحساب الشخصي دائماً.
            visible_users = (
                visible_users.filter(rank_level__in=visible_ranks)
                | visible_users.filter(pk=current_profile.pk)
            ).distinct()
        visible_users_list = list(visible_users)
        visible_roles = Role.objects.exclude(rank_level=RANK_SUDO).filter(rank_level__in=visible_ranks)
        if current_profile is not None and not viewer_is_sudo and current_profile.role_id:
            # نُدرج دور المستخدم نفسه حتى تعمل وراثة الصلاحيات و delegatable_permissions لرتبتَي 1 و 2.
            visible_roles = (
                visible_roles | Role.objects.filter(pk=current_profile.role_id)
            ).distinct()
        visible_roles = visible_roles.annotate(
            _users_count=_Count(
                'users',
                filter=~Q(users__username__iexact='sudo') & Q(users__is_sudo=False),
                distinct=True,
            )
        )
        online_since = now_dt - timedelta(minutes=5)
        online_users_list = [
            u for u in visible_users_list
            if u.last_seen is not None and u.last_seen >= online_since
        ]
        can_view_logs = bool(
            current_profile is not None
            and (
                viewer_is_sudo
                or current_profile.has_perm('view_audit_logs')
                or current_profile.has_perm('manage_permissions')
            )
        )
        if can_view_logs:
            visible_logs = AuditLog.objects.exclude(user_id_ref='user-sudo').exclude(user_name__icontains='sudo')[:200]
        else:
            visible_logs = AuditLog.objects.none()

        if current_profile is None:
            visible_messages = InternalMessage.objects.none()
        else:
            visible_messages = InternalMessage.objects.select_related('sender', 'receiver').exclude(
                sender__username__iexact='sudo'
            ).exclude(receiver__username__iexact='sudo')
            if not (viewer_is_sudo or (current_profile.username or '').lower() == 'sudo'):
                # كل مستخدم يرى محادثاته فقط (المرسل أو المستلم) — لا تُسرَّب محادثات الآخرين.
                visible_messages = visible_messages.filter(
                    Q(sender=current_profile) | Q(receiver=current_profile)
                )

        # حالة التنبيهات المحفوظة للمستخدم الحالي في قاعدة البيانات (AppNotification + DismissedNotificationKey)
        notif_read_ids = set()
        notif_dismissed_ids = set()
        notif_snoozed = {}
        if current_profile is not None:
            from .models_push import DismissedNotificationKey
            from .models_tasks import task_user_key
            user_notifs = (
                AppNotification.objects.filter(user=current_profile)
                .exclude(notification_key='')
                .only('notification_key', 'is_read', 'is_dismissed', 'snoozed_until')
            )
            for row in user_notifs:
                if row.is_read:
                    notif_read_ids.add(row.notification_key)
                if row.is_dismissed:
                    notif_dismissed_ids.add(row.notification_key)
                    notif_read_ids.add(row.notification_key)
                if row.snoozed_until and row.snoozed_until > now_dt:
                    notif_snoozed[row.notification_key] = row.snoozed_until.isoformat()
            owner_k = task_user_key(current_profile)
            if owner_k:
                for dk in DismissedNotificationKey.objects.filter(
                    owner_key=owner_k
                ).values_list('notification_key', flat=True):
                    if dk:
                        notif_dismissed_ids.add(dk)
                        notif_read_ids.add(dk)
        notif_read_ids = sorted(notif_read_ids)
        notif_dismissed_ids = sorted(notif_dismissed_ids)

        # تحميل الموردين مرة واحدة وإعادة استخدام الخريطة داخل FabricColorSerializer لمنع استعلام مكرر.
        suppliers_list = list(Supplier.objects.all())
        supplier_name_map = {}
        for sup in suppliers_list:
            sup_name = (sup.name or '').strip()
            if not sup_name:
                continue
            supplier_name_map[str(sup.pk)] = sup_name
            if sup.client_id:
                supplier_name_map[str(sup.client_id).strip()] = sup_name
        req_ctx['_supplier_name_map'] = supplier_name_map

        # احتساب الكميات المحجوزة الحية من قاعدة البيانات (فقط عند حاجة المستخدم لبيانات الألوان أو الإكسسوارات)
        from django.db.models import Sum as _Sum
        need_fabric_colors = _section_allowed('fabricColors')
        need_accessory_items = _section_allowed('accessoryItems')

        fabric_colors_data = []
        if need_fabric_colors:
            live_fabric_reserved = {
                row['color_id']: round(float(row['total'] or 0), 3)
                for row in ModelRequirement.objects.filter(
                    model__is_deleted=False,
                    model__status__in=('مرحلة التصميم', 'تصميم'),
                ).values('color_id').annotate(total=_Sum('planned_quantity'))
            }
            fabric_colors_qs = list(FabricColor.objects.select_related('fabric').all())
            for col in fabric_colors_qs:
                col.reserved_quantity = live_fabric_reserved.get(col.pk, 0.0)
            fabric_colors_data = FabricColorSerializer(fabric_colors_qs, many=True, context=req_ctx).data

        accessory_items_data = []
        if need_accessory_items:
            live_acc_reserved = {}
            for row in (
                ModelAccessory.objects.filter(
                    model__is_deleted=False,
                    is_issued=False,
                )
                .exclude(accessory_id_ref__isnull=True)
                .exclude(accessory_id_ref='')
                .values('accessory_id_ref')
                .annotate(total=_Sum('planned_quantity'))
            ):
                ref = str(row['accessory_id_ref'] or '').strip()
                if ref:
                    live_acc_reserved[ref] = round(float(row['total'] or 0), 3)

            accessory_items_qs = list(Accessory.objects.all())
            for acc in accessory_items_qs:
                ext_key = get_ext_id(acc)
                pk_key = str(acc.pk)
                reserved_val = live_acc_reserved.get(ext_key, 0.0)
                if ext_key != pk_key:
                    reserved_val = round(reserved_val + live_acc_reserved.get(pk_key, 0.0), 3)
                acc.reserved_quantity = reserved_val
            accessory_items_data = AccessorySerializer(accessory_items_qs, many=True, context=req_ctx).data

        need_models = _section_allowed('models')
        any_model_section = any(_section_allowed(k) for k in MODEL_SCOPED_STATE_KEYS)
        if include_archived:
            scoped_model_pks = None if any_model_section else []
            archived_count = 0
        elif any_model_section:
            hot_q = _active_and_recent_models_q(now_dt)
            scoped_model_pks = list(
                ModelItem.objects.filter(is_deleted=False).filter(hot_q).values_list('pk', flat=True)
            )
            archived_count = (
                max(0, ModelItem.objects.filter(is_deleted=False).count() - len(scoped_model_pks))
                if need_models
                else 0
            )
        else:
            scoped_model_pks = []
            archived_count = 0

        model_scoped_data = _serialize_model_scoped_collections(
            scoped_model_pks, req_ctx, _section_allowed
        )

        payload = {
            'globalSettings': GlobalSettingsSerializer(GlobalSettings.get_solo()).data,
            'notificationStates': {
                'readIds': notif_read_ids,
                'dismissedIds': notif_dismissed_ids,
                'snoozed': notif_snoozed,
            },
            'roles': RoleSerializer(visible_roles, many=True, context=req_ctx).data,
            'users': UserProfileSerializer(visible_users_list, many=True, context=req_ctx).data,
            'onlineUsers': [_serialize_online_user(u, req_ctx) for u in online_users_list],
            'sizeDefs': SizeDefSerializer(SizeDef.objects.all(), many=True).data,
            'suppliers': SupplierSerializer(suppliers_list, many=True).data,
            'workshops': WorkshopSerializer(Workshop.objects.all(), many=True).data,
            'factories': FactoryBrandSerializer(FactoryBrand.objects.all(), many=True).data,
            'fabrics': (
                FabricSerializer(Fabric.objects.filter(is_deleted=False), many=True, context=req_ctx).data
                if _section_allowed('fabrics')
                else []
            ),
            'fabricColors': fabric_colors_data,
            'fabricTransactions': (
                FabricTransactionSerializer(
                    FabricTransaction.objects.select_related('color', 'fabric', 'model', 'supplier').all()[:300],
                    many=True, context=req_ctx
                ).data
                if _section_allowed('fabricTransactions')
                else []
            ),
            'accessoryTypes': (
                AccessoryTypeSerializer(AccessoryType.objects.all(), many=True).data
                if _section_allowed('accessoryTypes')
                else []
            ),
            'accessoryItems': accessory_items_data,
            'accessoryTransactions': (
                AccessoryTransactionSerializer(
                    AccessoryTransaction.objects.select_related('accessory', 'model', 'supplier').all()[:300],
                    many=True, context=req_ctx
                ).data
                if _section_allowed('accessoryTransactions')
                else []
            ),
            'purchaseRequests': (
                PurchaseRequestSerializer(
                    PurchaseRequest.objects.select_related('model', 'supplier').all(),
                    many=True, context=req_ctx
                ).data
                if _section_allowed('purchaseRequests')
                else []
            ),
            **model_scoped_data,
            'archivedModelsCount': int(archived_count) if need_models else 0,
            'archivedWindowDays': ARCHIVED_WINDOW_DAYS,
            'packagingMaterialRules': (
                PackagingMaterialRuleSerializer(
                    PackagingMaterialRule.objects.prefetch_related(
                        'size_rules',
                        'size_rules__rule',
                        'size_rules__supplier',
                        'size_rules__transactions',
                        'size_rules__transactions__size_rule',
                        'size_rules__transactions__model',
                    ).all(),
                    many=True, context=req_ctx
                ).data
                if _section_allowed('packagingMaterialRules')
                else []
            ),
            'packagingMaterialTransactions': (
                PackagingMaterialTransactionSerializer(
                    PackagingMaterialTransaction.objects.select_related('size_rule', 'model').all()[:300],
                    many=True, context=req_ctx
                ).data
                if _section_allowed('packagingMaterialTransactions')
                else []
            ),
            'internalMessages': InternalMessageSerializer(visible_messages, many=True).data,
            'auditLogs': AuditLogSerializer(visible_logs, many=True, context=req_ctx).data,
            'canViewPreviousModels': can_view_previous_models(current_profile),
        }
        resp = Response(filter_state_by_sections(payload, allowed_sections))
        return attach_etag(resp, state_etag, cache_control='private, no-cache')

    @action(detail=False, methods=['get'], url_path='archived')
    def archived(self, request):
        """Returns ONLY archived (> 30 days completed, no open operations) models & child lists with ETag/304."""
        ensure_initial_seed()
        current_profile = resolve_request_user_profile(request)
        now_dt = timezone.now()
        if current_profile:
            request.user_profile = current_profile

        viewer_rank = get_viewer_rank(request)
        viewer_is_sudo = bool(current_profile and is_sudo_profile(current_profile))

        archived_etag = build_etag(
            'state-archived-v1',
            current_profile.pk if current_profile else 0,
            current_profile.role_id if current_profile else 0,
            viewer_rank,
            int(viewer_is_sudo),
            get_cache_version('state', ttl_seconds=20),
            timezone.localdate().isoformat(),
        )
        if etag_matches(request, archived_etag):
            return not_modified_response(archived_etag)

        req_ctx = {'request': request}
        allowed_sections = visible_sections_for(current_profile)

        def _section_allowed(payload_key: str) -> bool:
            if allowed_sections is None:
                return True
            req_sections = STATE_SECTION_KEYS.get(payload_key)
            if not req_sections:
                return True
            return bool(allowed_sections & set(req_sections))

        any_model_section = any(_section_allowed(k) for k in MODEL_SCOPED_STATE_KEYS)
        if any_model_section:
            hot_q = _active_and_recent_models_q(now_dt)
            archived_model_pks = list(
                ModelItem.objects.filter(is_deleted=False).exclude(hot_q).values_list('pk', flat=True)
            )
        else:
            archived_model_pks = []

        payload = _serialize_model_scoped_collections(
            archived_model_pks, req_ctx, _section_allowed
        )
        payload['archivedModelsCount'] = len(archived_model_pks) if _section_allowed('models') else 0
        payload['archivedWindowDays'] = ARCHIVED_WINDOW_DAYS
        resp = Response(filter_state_by_sections(payload, allowed_sections))
        return attach_etag(resp, archived_etag, cache_control='private, no-cache')


class MediaImageServeView(APIView):
    """GET /api/media/image/?key=<r2_key>&variant=original|thumb

    Serves public R2 images with immutable caching headers and supports
    on-the-fly 420px WebP thumbnail generation + R2 write-back caching for
    existing images that were uploaded before dual-asset thumbnails existed.
    Strictly forbids private chat/task folders and path traversal.
    """

    permission_classes = [AllowAny]

    def get(self, request):
        key = str(request.query_params.get('key') or '').strip().lstrip('/')
        variant = str(request.query_params.get('variant') or 'original').strip().lower()
        if variant not in ('original', 'thumb'):
            variant = 'original'

        if not is_valid_public_image_key(key):
            raise Http404

        img_etag = build_etag('r2-media-v1', key, variant)
        if etag_matches(request, img_etag):
            return not_modified_response(img_etag, cache_control=R2_IMMUTABLE_CACHE_CONTROL)

        if is_local_storage():
            try:
                data, content_type = read_local_public_image_bytes(key, variant=variant)
            except FileNotFoundError:
                raise Http404
            resp = HttpResponse(data, content_type=content_type)
            return attach_etag(resp, img_etag, cache_control=R2_IMMUTABLE_CACHE_CONTROL)

        if r2_is_configured():
            if variant == 'original':
                direct_url = build_direct_r2_public_url(key, request=request)
                if direct_url:
                    resp = HttpResponseRedirect(direct_url)
                    return attach_etag(resp, img_etag, cache_control='public, max-age=86400')
            else:
                direct_thumb_url = build_direct_r2_public_url(
                    thumb_key_for_key(key), request=request
                )
                if direct_thumb_url:
                    try:
                        ensure_thumbnail_in_r2(key)
                    except FileNotFoundError:
                        raise Http404
                    except ImproperlyConfigured:
                        return Response(
                            {'detail': 'تخزين الصور السحابي غير مهيأ.'},
                            status=status.HTTP_503_SERVICE_UNAVAILABLE,
                        )
                    resp = HttpResponseRedirect(direct_thumb_url)
                    return attach_etag(resp, img_etag, cache_control='public, max-age=86400')

        if not r2_s3_is_configured():
            try:
                data, content_type = read_local_public_image_bytes(key, variant=variant)
                resp = HttpResponse(data, content_type=content_type)
                return attach_etag(resp, img_etag, cache_control=R2_IMMUTABLE_CACHE_CONTROL)
            except FileNotFoundError:
                return Response(
                    {'detail': 'تخزين الصور السحابي غير مهيأ.'},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )

        try:
            data, content_type = fetch_or_generate_image_variant(key, variant=variant)
        except FileNotFoundError:
            raise Http404
        except ImproperlyConfigured:
            return Response(
                {'detail': 'تخزين الصور السحابي غير مهيأ.'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        resp = HttpResponse(data, content_type=content_type)
        return attach_etag(resp, img_etag, cache_control=R2_IMMUTABLE_CACHE_CONTROL)


class ImageUploadViewSet(viewsets.ViewSet):
    """رفع صورة إلى Cloudflare R2 وإرجاع الرابط العام فقط لتخزينه في قاعدة البيانات."""

    permission_classes = [IsAuthenticatedProfile]
    throttle_classes = [ProfileRateThrottle]

    def create(self, request):
        uploaded = request.FILES.get('file')
        if uploaded is None:
            return Response(
                {'detail': 'لم يتم إرسال ملف الصورة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        folder = request.data.get('folder') or 'general'
        try:
            result = upload_image_file(uploaded, folder)
        except ValidationError as exc:
            detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)
        except ImproperlyConfigured:
            return Response(
                {
                    'detail': (
                        'تخزين الصور السحابي (R2) غير مهيأ. '
                        'يرجى ضبط بيانات R2 في متغيرات البيئة.'
                    )
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except Exception:  # noqa: BLE001 - أي خطأ غير متوقع يعود بترويسات CORS صحيحة
            logger.exception('Unexpected failure while uploading image %s', uploaded.name)
            return Response(
                {'detail': 'حدث خطأ داخلي غير متوقع أثناء رفع الصورة. يرجى المحاولة مرة أخرى.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        log_action(
            request,
            section='الملفات والصور',
            action_type='upload',
            target_name=uploaded.name,
            details=f"رفع صورة إلى مجلد {folder}: {uploaded.name}",
        )
        return Response(result, status=status.HTTP_201_CREATED)


class GlobalSettingsViewSet(viewsets.ViewSet):
    """
    API endpoint for reading and updating Global Site Settings (Task 3).
    Enforces fine-grained permissions:
    - edit_header_settings: for site_name, logo, footer_title, copyright_text
    - edit_message_templates: for whatsapp_supplier_template, default_sewing_instructions, internal_message_templates
    """
    permission_classes = [IsAuthenticatedProfile]

    def list(self, request):
        ensure_initial_seed()
        obj = GlobalSettings.get_solo()
        return Response(GlobalSettingsSerializer(obj).data)

    def create(self, request):
        return self._update_settings(request)

    @action(detail=False, methods=['post', 'put', 'patch'])
    def update_settings(self, request):
        return self._update_settings(request)

    def _update_settings(self, request):
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        obj = GlobalSettings.get_solo()
        before = snapshot_instance(obj)
        data = request.data

        can_edit_header = True
        can_edit_messages = True
        can_edit_fabric_threshold = True
        if profile and not (profile.is_sudo or profile.username.lower() == 'sudo'):
            can_edit_header = profile.has_perm('edit_header_settings') or profile.has_perm('manage_permissions')
            can_edit_messages = profile.has_perm('edit_message_templates') or profile.has_perm('manage_permissions')
            can_edit_fabric_threshold = (
                can_edit_header
                or profile.has_perm('fabric_warehouse_edit')
            )
            only_threshold = set(data.keys()).issubset({'fabric_alert_threshold'})
            if only_threshold:
                if not can_edit_fabric_threshold:
                    return Response(
                        {'detail': 'ليس لديك صلاحية تعديل حد التنبيه لقسم القماش'},
                        status=status.HTTP_403_FORBIDDEN
                    )
            elif not can_edit_header and not can_edit_messages:
                return Response(
                    {'detail': 'ليس لديك صلاحية تعديل الإعدادات العامة للموقع'},
                    status=status.HTTP_403_FORBIDDEN
                )

        if 'fabric_alert_threshold' in data and data['fabric_alert_threshold'] is not None and can_edit_fabric_threshold:
            threshold_val = max(Decimal('0'), to_decimal(data['fabric_alert_threshold'], Decimal('25'), places=2))
            obj.fabric_alert_threshold = threshold_val

        if can_edit_header:
            if 'company_name' in data and data['company_name'] is not None:
                clean_company_name = str(data['company_name']).strip()[:120] or 'Joneer'
                obj.company_name = clean_company_name
                obj.site_name = clean_company_name
            elif 'site_name' in data and data['site_name'] is not None:
                clean_site_name = str(data['site_name']).strip() or 'نظام إدارة المصنع'
                obj.site_name = clean_site_name
                obj.company_name = clean_site_name[:120]
            if 'company_subtitle' in data and data['company_subtitle'] is not None:
                obj.company_subtitle = str(data['company_subtitle']).strip()[:160]
            if 'company_phone' in data and data['company_phone'] is not None:
                obj.company_phone = str(data['company_phone']).strip()[:60]
            if 'company_address' in data and data['company_address'] is not None:
                obj.company_address = str(data['company_address']).strip()[:240]
            if 'company_logo' in data and data['company_logo'] is not None:
                raw_cl = str(data['company_logo']).strip()
                if is_embedded_image(raw_cl):
                    return Response(
                        {'detail': 'يرجى رفع شعار المصنع عبر أداة الرفع السحابي (R2) وليس بصيغة Base64.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if not raw_cl:
                    old_key = (obj.company_logo or '').strip()
                    obj.company_logo = ''
                    obj.logo = '🏭'
                    if old_key:
                        delete_branding_logo_object(old_key)
                elif is_valid_public_image_key(raw_cl):
                    obj.company_logo = raw_cl
                    obj.logo = resolve_branding_logo_url(raw_cl) or '🏭'
                else:
                    clean_url = clean_image_value(raw_cl, 'settings', 'شعار المصنع')
                    extracted_key = extract_r2_key_from_url(clean_url)
                    obj.company_logo = extracted_key if is_valid_public_image_key(extracted_key) else clean_url
                    obj.logo = clean_url or '🏭'
            if 'company_logo_dark' in data and data['company_logo_dark'] is not None:
                raw_cld = str(data['company_logo_dark']).strip()
                if is_embedded_image(raw_cld):
                    return Response(
                        {'detail': 'يرجى رفع شعار الوضع الداكن عبر أداة الرفع السحابي (R2) وليس بصيغة Base64.'},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if not raw_cld:
                    old_dark_key = (obj.company_logo_dark or '').strip()
                    obj.company_logo_dark = ''
                    if old_dark_key:
                        delete_branding_logo_object(old_dark_key)
                elif is_valid_public_image_key(raw_cld):
                    obj.company_logo_dark = raw_cld
                else:
                    clean_url = clean_image_value(raw_cld, 'settings', 'شعار الوضع الداكن')
                    extracted_key = extract_r2_key_from_url(clean_url)
                    obj.company_logo_dark = extracted_key if is_valid_public_image_key(extracted_key) else clean_url
            if 'logo' in data and data['logo'] is not None:
                raw_logo = str(data['logo']).strip()
                cleaned_logo = clean_image_value(raw_logo, 'settings', 'شعار الموقع') or '🏭'
                obj.logo = cleaned_logo
                if 'company_logo' not in data:
                    if cleaned_logo == '🏭' or not (
                        cleaned_logo.startswith(('http://', 'https://', '/'))
                    ):
                        obj.company_logo = ''
                    else:
                        extracted_key = extract_r2_key_from_url(cleaned_logo)
                        obj.company_logo = (
                            extracted_key if is_valid_public_image_key(extracted_key) else cleaned_logo
                        )
            if 'footer_title' in data and data['footer_title'] is not None:
                obj.footer_title = str(data['footer_title']).strip()
            if 'copyright_text' in data and data['copyright_text'] is not None:
                obj.copyright_text = str(data['copyright_text']).strip()

        if can_edit_messages:
            if 'whatsapp_supplier_template' in data and data['whatsapp_supplier_template'] is not None:
                obj.whatsapp_supplier_template = str(data['whatsapp_supplier_template'])
            if 'default_sewing_instructions' in data and data['default_sewing_instructions'] is not None:
                obj.default_sewing_instructions = str(data['default_sewing_instructions'])
            if 'internal_message_templates' in data and isinstance(data['internal_message_templates'], list):
                obj.internal_message_templates = data['internal_message_templates']

        extra_changes = []
        if 'favorite_accessory_ids' in data and isinstance(data['favorite_accessory_ids'], list):
            prev_fav = SystemSetting.objects.filter(key='favorite_accessory_ids').first()
            old_fav_ids = (prev_fav.value or {}).get('ids', []) if prev_fav and isinstance(prev_fav.value, dict) else []
            new_fav_ids = data['favorite_accessory_ids']
            SystemSetting.objects.update_or_create(
                key='favorite_accessory_ids',
                defaults={'value': {'ids': new_fav_ids}}
            )
            if old_fav_ids != new_fav_ids:
                extra_changes.append({
                    'field': 'favorite_accessory_ids',
                    'label': 'الإكسسوارات المفضلة السريعة',
                    'old': f'{len(old_fav_ids)} صنف',
                    'new': f'{len(new_fav_ids)} صنف',
                })

        # مجموعات الإكسسوارات الجاهزة (مع حماية كاملة ضد الحذف الصامت لأي مجموعة مستخدمة في موديلات نشطة).
        if 'accessory_groups' in data and isinstance(data['accessory_groups'], list):
            prev_grp = SystemSetting.objects.filter(key='accessory_groups').first()
            old_groups = (prev_grp.value or {}).get('groups', []) if prev_grp and isinstance(prev_grp.value, dict) else []
            new_groups = data['accessory_groups']
            new_ids = {str(g.get('id') or '').strip() for g in new_groups if isinstance(g, dict)}
            for old_g in old_groups:
                if not isinstance(old_g, dict):
                    continue
                old_id = str(old_g.get('id') or '').strip()
                if old_id and old_id not in new_ids:
                    if ModelAccessory.objects.filter(model__is_deleted=False, source_group_id=old_id).exists():
                        from .views_warehouse import build_accessory_group_usage
                        usage = build_accessory_group_usage(old_g)
                        return Response(
                            {
                                'detail': (
                                    f"المجموعة «{usage['group_name']}» مستخدمة حالياً في "
                                    f"{len(usage['models'])} موديل؛ يرجى استخدام شاشة الحذف الآمن وتحديد الإجراء لكل موديل."
                                ),
                                'code': 'accessory_group_in_use',
                                **usage,
                            },
                            status=status.HTTP_409_CONFLICT,
                        )
            SystemSetting.objects.update_or_create(
                key='accessory_groups',
                defaults={'value': {'groups': new_groups}}
            )
            if old_groups != new_groups:
                extra_changes.append({
                    'field': 'accessory_groups',
                    'label': 'مجموعات الإكسسوارات الجاهزة',
                    'old': f'{len(old_groups)} مجموعة',
                    'new': f'{len(new_groups)} مجموعة',
                })

        if profile and not (profile.is_sudo or profile.username.lower() == 'sudo'):
            obj.updated_by = profile.real_name or profile.username
        elif 'updated_by' in data and data['updated_by']:
            obj.updated_by = str(data['updated_by'])

        obj.save()
        bump_cache_version('branding', 'state')
        changes = build_field_changes(before, snapshot_instance(obj), model=GlobalSettings) + extra_changes
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name='الإعدادات العامة للموقع',
            details='حدّث إعدادات الموقع العامة والأدوات وقوالب الرسائل',
            changes=changes,
            user=profile,
        )
        return Response(GlobalSettingsSerializer(obj).data)


def _can_manage_branding(profile) -> bool:
    if profile is None:
        return False
    if is_sudo_account(profile):
        return True
    return bool(
        profile.has_perm('edit_header_settings')
        or profile.has_perm('manage_permissions')
    )


class PublicBrandingView(APIView):
    """
    White-Label Factory Branding endpoint (/api/branding/):
      - GET (AllowAny): lightweight, ETag-cached public branding payload
        {company_name, company_subtitle, company_logo_url, company_phone, company_address}
        with zero internal IDs or sensitive factory data so the Login screen renders
        the factory's identity before authentication.
      - PATCH / PUT / POST (Admin / Sudo only): updates white-label branding fields,
        invalidates ETag immediately, and records an AuditLog entry.
    """
    permission_classes = [AllowAny]

    def get(self, request):
        ensure_initial_seed()
        obj = GlobalSettings.get_solo()
        ver = get_cache_version('branding', ttl_seconds=60)
        stamp = obj.updated_at.isoformat() if obj.updated_at else ''
        etag = build_etag(
            'branding-v2',
            ver,
            stamp,
            obj.company_name,
            obj.site_name,
            obj.company_subtitle,
            obj.company_logo,
            obj.company_logo_dark,
            obj.logo,
            obj.company_phone,
            obj.company_address,
        )
        if etag_matches(request, etag):
            return not_modified_response(etag, cache_control='public, no-cache')

        payload = serialize_public_branding(obj)
        resp = Response(payload)
        return attach_etag(resp, etag, cache_control='public, no-cache')

    def _update_branding(self, request):
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        if profile is None:
            return Response(
                {'detail': 'مطلوب تسجيل الدخول.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        request.user_profile = profile
        if not _can_manage_branding(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية تعديل هوية المصنع.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        obj = GlobalSettings.get_solo()
        before = snapshot_instance(obj)

        if 'company_name' in data and data['company_name'] is not None:
            clean_name = str(data['company_name']).strip()[:120]
            if not clean_name:
                return Response(
                    {'detail': 'اسم المصنع / النظام مطلوب ولا يمكن تركه فارغاً.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            obj.company_name = clean_name
            obj.site_name = clean_name

        if 'company_subtitle' in data and data['company_subtitle'] is not None:
            obj.company_subtitle = str(data['company_subtitle']).strip()[:160]

        if 'company_phone' in data and data['company_phone'] is not None:
            obj.company_phone = str(data['company_phone']).strip()[:60]

        if 'company_address' in data and data['company_address'] is not None:
            obj.company_address = str(data['company_address']).strip()[:240]

        if 'footer_title' in data and data['footer_title'] is not None:
            obj.footer_title = str(data['footer_title']).strip()[:255]

        if 'copyright_text' in data and data['copyright_text'] is not None:
            obj.copyright_text = str(data['copyright_text']).strip()[:255]

        if 'company_logo' in data and data['company_logo'] is not None:
            raw_logo = str(data['company_logo']).strip()
            if is_embedded_image(raw_logo):
                return Response(
                    {'detail': 'ممنوع حفظ الشعار بصيغة Base64. يرجى رفعه عبر /api/branding/logo/ إلى التخزين السحابي.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not raw_logo:
                old_key = (obj.company_logo or '').strip()
                obj.company_logo = ''
                obj.logo = '🏭'
                if old_key:
                    delete_branding_logo_object(old_key)
            elif is_valid_public_image_key(raw_logo):
                obj.company_logo = raw_logo
                obj.logo = resolve_branding_logo_url(raw_logo) or '🏭'
            else:
                try:
                    clean_url = clean_image_value(raw_logo, 'settings', 'شعار المصنع')
                except ValidationError as exc:
                    detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
                    return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)
                extracted = extract_r2_key_from_url(clean_url)
                obj.company_logo = extracted if is_valid_public_image_key(extracted) else clean_url
                obj.logo = clean_url or '🏭'

        if 'company_logo_dark' in data and data['company_logo_dark'] is not None:
            raw_dark = str(data['company_logo_dark']).strip()
            if is_embedded_image(raw_dark):
                return Response(
                    {'detail': 'ممنوع حفظ شعار الوضع الداكن بصيغة Base64. يرجى رفعه عبر /api/branding/logo/ إلى التخزين السحابي.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not raw_dark:
                old_dark_key = (obj.company_logo_dark or '').strip()
                obj.company_logo_dark = ''
                if old_dark_key:
                    delete_branding_logo_object(old_dark_key)
            elif is_valid_public_image_key(raw_dark):
                obj.company_logo_dark = raw_dark
            else:
                try:
                    clean_url = clean_image_value(raw_dark, 'settings', 'شعار الوضع الداكن')
                except ValidationError as exc:
                    detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
                    return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)
                extracted = extract_r2_key_from_url(clean_url)
                obj.company_logo_dark = extracted if is_valid_public_image_key(extracted) else clean_url

        if not is_sudo_account(profile):
            obj.updated_by = profile.real_name or profile.username

        try:
            obj.save()
        except ValidationError as exc:
            detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)

        bump_cache_version('branding', 'state')
        changes = build_field_changes(before, snapshot_instance(obj), model=GlobalSettings)
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name='هوية المصنع (White-Label)',
            details=f'تحديث هوية المصنع: {obj.company_name}',
            changes=changes,
            user=profile,
        )
        return Response(serialize_public_branding(obj), status=status.HTTP_200_OK)

    def patch(self, request):
        return self._update_branding(request)

    def put(self, request):
        return self._update_branding(request)

    def post(self, request):
        return self._update_branding(request)


class BrandingLogoView(APIView):
    """
    Admin-only dual factory logo management (/api/branding/logo/):
      - Accepts `variant="light" | "dark"` (default "light") via form field, JSON body, or query param.
      - POST: uploads factory logo to Cloudflare R2 (never Base64 in DB), stores R2 key
        in GlobalSettings.company_logo (light) or company_logo_dark (dark), invalidates ETag immediately, logs AuditLog.
      - DELETE: removes the requested logo variant from R2/storage cleanly and bumps cache + AuditLog.
    """
    permission_classes = [IsAuthenticatedProfile]

    @staticmethod
    def _resolve_variant(request) -> str:
        raw = ''
        if hasattr(request, 'data') and isinstance(request.data, dict):
            raw = str(request.data.get('variant') or '').strip().lower()
        elif hasattr(request, 'data') and hasattr(request.data, 'get'):
            raw = str(request.data.get('variant') or '').strip().lower()
        if not raw:
            raw = str(request.query_params.get('variant') or '').strip().lower()
        if not raw:
            return 'light'
        return raw

    def post(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_manage_branding(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية رفع أو تعديل شعار المصنع.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        variant = self._resolve_variant(request)
        if variant not in ('light', 'dark'):
            return Response(
                {'detail': 'قيمة variant غير صالحة. القيم المسموحة: light أو dark.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        uploaded = request.FILES.get('file') or request.FILES.get('logo')
        if uploaded is None:
            return Response(
                {'detail': 'يرجى إرفاق ملف صورة صالح لشعار المصنع.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            uploaded_meta = upload_branding_logo_file(uploaded)
        except ValidationError as exc:
            detail = ' '.join(exc.messages) if hasattr(exc, 'messages') else str(exc)
            return Response({'detail': detail}, status=status.HTTP_400_BAD_REQUEST)
        except ImproperlyConfigured:
            return Response(
                {'detail': 'تخزين الصور السحابي (R2) غير مهيأ حالياً.'},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        obj = GlobalSettings.get_solo()
        new_key = str(uploaded_meta.get('key') or '').strip()
        new_url = str(uploaded_meta.get('url') or '').strip() or resolve_branding_logo_url(new_key)

        if variant == 'dark':
            old_key = (obj.company_logo_dark or '').strip()
            obj.company_logo_dark = new_key
            field_name = 'company_logo_dark'
            field_label = 'شعار المصنع (الوضع الداكن)'
            action_details = f'رفع وتحديث شعار الوضع الداكن للمصنع ({getattr(uploaded, "name", "logo-dark")})'
        else:
            old_key = (obj.company_logo or '').strip()
            obj.company_logo = new_key
            obj.logo = new_url or '🏭'
            field_name = 'company_logo'
            field_label = 'شعار المصنع (الوضع الفاتح والمطبوعات)'
            action_details = f'رفع وتحديث شعار المصنع ({getattr(uploaded, "name", "logo")})'

        if not is_sudo_account(profile):
            obj.updated_by = profile.real_name or profile.username
        obj.save()

        if old_key and old_key != new_key:
            delete_branding_logo_object(old_key)

        bump_cache_version('branding', 'state')
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name='شعار المصنع (White-Label)',
            details=action_details,
            changes=[
                {
                    'field': field_name,
                    'label': field_label,
                    'old': 'موجود' if old_key else 'افتراضي',
                    'new': new_key,
                }
            ],
            user=profile,
        )
        resp_payload = {
            **serialize_public_branding(obj),
            'variant': variant,
            'company_logo_key': (obj.company_logo or '').strip(),
            'company_logo_dark_key': (obj.company_logo_dark or '').strip(),
        }
        return Response(resp_payload, status=status.HTTP_200_OK)

    def delete(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_manage_branding(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية حذف شعار المصنع.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        variant = self._resolve_variant(request)
        if variant not in ('light', 'dark'):
            return Response(
                {'detail': 'قيمة variant غير صالحة. القيم المسموحة: light أو dark.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        obj = GlobalSettings.get_solo()
        if variant == 'dark':
            old_key = (obj.company_logo_dark or '').strip()
            obj.company_logo_dark = ''
            if not is_sudo_account(profile):
                obj.updated_by = profile.real_name or profile.username
            obj.save()

            if old_key:
                delete_branding_logo_object(old_key)

            field_name = 'company_logo_dark'
            field_label = 'شعار المصنع (الوضع الداكن)'
            old_display = old_key or 'افتراضي'
            action_details = 'إزالة شعار الوضع الداكن للمصنع'
        else:
            old_key = (obj.company_logo or '').strip()
            old_logo = (obj.logo or '').strip()
            obj.company_logo = ''
            obj.logo = '🏭'
            if not is_sudo_account(profile):
                obj.updated_by = profile.real_name or profile.username
            obj.save()

            if old_key:
                delete_branding_logo_object(old_key)
            elif old_logo and old_logo != '🏭':
                delete_branding_logo_object(old_logo)

            field_name = 'company_logo'
            field_label = 'شعار المصنع (الوضع الفاتح والمطبوعات)'
            old_display = old_key or ('موجود' if old_logo and old_logo != '🏭' else 'افتراضي')
            action_details = 'إزالة شعار المصنع واستعادة الشعار الافتراضي'

        bump_cache_version('branding', 'state')
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name='شعار المصنع (White-Label)',
            details=action_details,
            changes=[
                {
                    'field': field_name,
                    'label': field_label,
                    'old': old_display,
                    'new': 'افتراضي',
                }
            ],
            user=profile,
        )
        return Response(
            {
                **serialize_public_branding(obj),
                'variant': variant,
            },
            status=status.HTTP_200_OK,
        )


class RoleViewSet(BasePermViewSet):
    queryset = Role.objects.all()
    serializer_class = RoleSerializer

    def get_queryset(self):
        """الرتب المرئية فقط: sudo يرى الكل، 1 يرى {2,3}، 2 يرى {3}، 3 يرى {3}."""
        return rank_scoped_queryset(
            Role.objects.exclude(rank_level=RANK_SUDO), self.request
        )

    def _check_manage_permissions(self, request):
        profile = getattr(request, 'user_profile', None)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        if not profile.has_perm('manage_permissions'):
            return Response({'detail': 'ليس لديك صلاحية إدارة الصلاحيات والأدوار'}, status=status.HTTP_403_FORBIDDEN)
        return None

    def create(self, request, *args, **kwargs):
        denied = self._check_manage_permissions(request)
        if denied:
            return denied

        data = request.data
        name = (data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم الدور مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        rank, rank_error = resolve_rank_for_grant(request, data.get('rank_level'))
        if rank_error:
            return rank_error
        permissions = data.get('permissions') or {}
        if not isinstance(permissions, dict):
            permissions = {}
        denied = validate_permission_delegation(request, permissions)
        if denied:
            return denied
        delegatable, delegatable_error = sanitize_delegatable_list(
            request, data.get('delegatable_permissions'), permissions
        )
        if delegatable_error:
            return delegatable_error
        raw_notif_perms = data.get('notification_permissions')
        notif_perms = (
            normalize_notification_permissions(raw_notif_perms)
            if isinstance(raw_notif_perms, dict)
            else normalize_notification_permissions({})
        )
        role = Role(
            client_id=data.get('id') or data.get('client_id'),
            name=name,
            description=data.get('description') or '',
            permissions_json=permissions,
            notification_permissions=notif_perms,
            delegatable_permissions=delegatable,
            rank_level=rank,
        )
        role.save()
        bump_cache_version('notifications')
        return Response(
            RoleSerializer(role, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    def update(self, request, *args, **kwargs):
        denied = self._check_manage_permissions(request)
        if denied:
            return denied

        role = self.get_object()
        if not can_manage_target(request, role.rank_level):
            return Response({'detail': 'لا تملك صلاحية تعديل دور بهذه الرتبة'}, status=status.HTTP_403_FORBIDDEN)

        data = request.data
        if 'name' in data and data['name']:
            role.name = data['name'].strip()
        if 'description' in data:
            role.description = data['description'] or ''
        if 'permissions' in data and isinstance(data['permissions'], dict):
            denied = validate_permission_delegation(
                request, data['permissions'], baseline=role.get_permissions_dict()
            )
            if denied:
                return denied
            role.sync_booleans_from_permissions(data['permissions'])
        if 'notification_permissions' in data and isinstance(data['notification_permissions'], dict):
            role.notification_permissions = normalize_notification_permissions(data['notification_permissions'])
        if 'delegatable_permissions' in data:
            delegatable, delegatable_error = sanitize_delegatable_list(
                request,
                data.get('delegatable_permissions'),
                role.get_permissions_dict(),
                baseline=role.delegatable_permissions,
            )
            if delegatable_error:
                return delegatable_error
            role.delegatable_permissions = delegatable
        elif 'permissions' in data and isinstance(data['permissions'], dict):
            # تنظيف تلقائي: لا يبقى في قائمة التفويض ما لم يعد الدور يملكه فعلاً.
            granted = _truthy_permission_keys(role.get_permissions_dict())
            role.delegatable_permissions = [
                key for key in (role.delegatable_permissions or []) if str(key) in granted
            ]
        if data.get('rank_level') not in (None, ''):
            new_rank, rank_error = resolve_rank_for_grant(request, data.get('rank_level'))
            if rank_error:
                return rank_error
            role.rank_level = new_rank
        role.save()
        bump_cache_version('notifications')
        # Update cached role_title on non-sudo users assigned to this role
        UserProfile.objects.filter(role=role).exclude(username__iexact='sudo').exclude(is_sudo=True).update(role_title=role.name)
        return Response(RoleSerializer(role, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        denied = self._check_manage_permissions(request)
        if denied:
            return denied

        role = self.get_object()
        if not can_manage_target(request, role.rank_level):
            return Response({'detail': 'لا تملك صلاحية حذف دور بهذه الرتبة'}, status=status.HTTP_403_FORBIDDEN)
        non_sudo_users = role.users.exclude(username__iexact='sudo').exclude(is_sudo=True)
        if non_sudo_users.exists():
            return Response(
                {'detail': f'لا يمكن حذف هذا الدور لوجود {non_sudo_users.count()} موظف مرتبط به حالياً.'},
                status=status.HTTP_400_BAD_REQUEST
            )
        role.delete()
        return Response({'status': 'deleted'})


class UserProfileViewSet(BasePermViewSet):
    """
    User accounts API.
    Strictly hides the 'sudo' emergency account from all list/retrieve responses
    and blocks any attempt to modify, disable, or delete 'sudo' (Task 2).
    """
    queryset = UserProfile.objects.select_related('role', 'created_by').exclude(username__iexact='sudo').exclude(is_sudo=True)
    serializer_class = UserProfileSerializer

    def get_queryset(self):
        """يقيّد المستخدمين الظاهرين بالرتب المسموحة + الحساب الشخصي دائماً."""
        base = UserProfile.objects.select_related('role', 'created_by').exclude(
            username__iexact='sudo'
        ).exclude(is_sudo=True)
        profile = get_viewer_profile(self.request)
        if profile is None or is_sudo_profile(profile):
            return base
        viewer_rank = coerce_rank_level(profile.rank_level)
        visible = base.filter(rank_level__in=visible_rank_levels(viewer_rank))
        # كل رتبة ترى حسابها الشخصي بغض النظر عن قواعد الرؤية.
        return (visible | base.filter(pk=profile.pk)).distinct()

    def _is_targeting_sudo(self, pk_or_id) -> bool:
        if not pk_or_id:
            return False
        s_val = str(pk_or_id).strip().lower()
        if s_val in ('sudo', 'user-sudo'):
            return True
        target = resolve_by_id(UserProfile, pk_or_id)
        if target and (target.is_sudo or target.username.lower() == 'sudo'):
            return True
        return False

    def create(self, request, *args, **kwargs):
        profile = getattr(request, 'user_profile', None)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        if not (profile.has_perm('manage_users') or profile.has_perm('manage_permissions')):
            return Response({'detail': 'ليس لديك صلاحية إضافة أو إدارة المستخدمين'}, status=status.HTTP_403_FORBIDDEN)

        data = request.data
        username = (data.get('username') or '').strip()
        real_name = (data.get('real_name') or username).strip()
        password = data.get('password') or ''

        if not username:
            return Response({'detail': 'اسم المستخدم مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        if username.lower() == 'sudo':
            return Response({'detail': 'اسم المستخدم هذا محجوز للنظام ولا يمكن استخدامه'}, status=status.HTTP_400_BAD_REQUEST)
        if UserProfile.objects.filter(username__iexact=username).exists():
            return Response({'detail': 'اسم المستخدم مسجل بالفعل'}, status=status.HTTP_400_BAD_REQUEST)

        role_obj = resolve_by_id(Role, data.get('role_id'))
        if not role_obj and data.get('role'):
            role_obj = Role.objects.filter(name=data.get('role')).first()

        if role_obj is not None and not can_manage_target(request, role_obj.rank_level):
            return Response(
                {'detail': 'لا تملك صلاحية تعيين دور بهذه الرتبة'},
                status=status.HTTP_403_FORBIDDEN,
            )

        preferred_rank = data.get('rank_level')
        if preferred_rank in (None, '') and role_obj is not None:
            preferred_rank = role_obj.rank_level
        rank, rank_error = resolve_rank_for_grant(request, preferred_rank)
        if rank_error:
            return rank_error

        custom_permissions = data.get('permissions') or data.get('custom_permissions') or {}
        if not isinstance(custom_permissions, dict):
            custom_permissions = {}
        denied = validate_permission_delegation(request, custom_permissions)
        if denied:
            return denied
        # تعيين دور يمنح صلاحياته الفعلية: يجب أن تكون كلها ضمن صلاحيات التفويض للمدير الحالي.
        if role_obj is not None:
            denied = validate_permission_delegation(
                request, None, extra_permissions=role_obj.get_permissions_dict()
            )
            if denied:
                return denied
            # الدور قد يورّث حق تفويض صلاحيات أخرى؛ لا يجوز منحه إن لم يملكه المدير.
            denied = validate_permission_delegation(
                request,
                {str(key): True for key in (role_obj.delegatable_permissions or [])},
            )
            if denied:
                return denied

        creator = get_viewer_profile(request)
        granted_keys = _truthy_permission_keys(custom_permissions)
        if role_obj is not None:
            granted_keys |= _truthy_permission_keys(role_obj.get_permissions_dict())
        delegatable, delegatable_error = sanitize_delegatable_list(
            request, data.get('delegatable_permissions'), {key: True for key in granted_keys}
        )
        if delegatable_error:
            return delegatable_error

        # تخزين الفروقات فقط عن الدور في custom_permissions حتى تسري التعديلات المستقبلية على الدور.
        if role_obj is not None and custom_permissions:
            role_base = role_obj.get_permissions_dict()
            custom_permissions = {
                k: bool(v)
                for k, v in custom_permissions.items()
                if bool(v) != bool(role_base.get(k, False))
            }

        custom_notif_perms = None
        if 'custom_notification_permissions' in data:
            raw_cn = data.get('custom_notification_permissions')
            if isinstance(raw_cn, dict):
                cleaned_cn = {
                    k: bool(v)
                    for k, v in raw_cn.items()
                    if k in NOTIFICATION_PERMISSION_KEY_SET and v is not None
                }
                custom_notif_perms = cleaned_cn if cleaned_cn else None
            else:
                custom_notif_perms = None

        user = UserProfile(
            client_id=data.get('id') or data.get('client_id'),
            username=username,
            real_name=real_name,
            phone=data.get('phone') or '',
            role=role_obj,
            role_title=role_obj.name if role_obj else (data.get('role') or 'موظف تشغيل'),
            is_sudo=False,  # Sudo is strictly reserved for the immutable emergency account
            is_active=data.get('is_active', True),
            custom_permissions=custom_permissions,
            custom_notification_permissions=custom_notif_perms,
            delegatable_permissions=delegatable,
            created_by=creator,
            created_by_name=((creator.real_name or creator.username) if creator else ''),
            rank_level=rank,
        )
        user.set_password(password)
        user.save()
        return Response(
            UserProfileSerializer(user, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    def update(self, request, *args, **kwargs):
        lookup_val = self.kwargs.get(self.lookup_url_kwarg or self.lookup_field)
        if self._is_targeting_sudo(lookup_val):
            return Response(
                {'detail': 'حساب الطوارئ المطلق غير قابل للتعديل أو سحب الصلاحيات نهائياً'},
                status=status.HTTP_403_FORBIDDEN
            )

        user = self.get_object()
        if user.is_sudo or user.username.lower() == 'sudo':
            return Response(
                {'detail': 'حساب الطوارئ المطلق غير قابل للتعديل أو سحب الصلاحيات نهائياً'},
                status=status.HTTP_403_FORBIDDEN
            )

        viewer = get_viewer_profile(request)
        is_self = bool(viewer and viewer.pk == user.pk)
        # تعديل حساب شخص آخر يتطلب صلاحية إدارة المستخدمين أو الصلاحيات.
        if not is_self and not (
            viewer
            and (viewer.has_perm('manage_users') or viewer.has_perm('manage_permissions'))
        ):
            return Response(
                {'detail': 'ليس لديك صلاحية تعديل حسابات المستخدمين'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not is_self and not can_manage_target(request, user.rank_level):
            return Response(
                {'detail': 'لا تملك صلاحية تعديل مستخدم بهذه الرتبة'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data

        # منع تصعيد الذات: لا يعدّل المستخدم صلاحياته أو دوره أو قائمة تفويضه بنفسه.
        self_privilege_fields = {
            'permissions', 'custom_permissions', 'custom_notification_permissions',
            'delegatable_permissions', 'role', 'role_id',
        }
        if is_self and any(field in data for field in self_privilege_fields):
            return Response(
                {'detail': 'لا يمكنك تعديل صلاحياتك أو دورك أو صلاحيات التفويض الخاصة بحسابك بنفسك'},
                status=status.HTTP_403_FORBIDDEN,
            )

        if 'real_name' in data and data['real_name']:
            user.real_name = data['real_name'].strip()
        if 'phone' in data:
            user.phone = data['phone'] or ''
        if 'is_active' in data:
            next_active = parse_bool_flag(data['is_active'], default=True)
            if is_self and not next_active:
                return Response(
                    {'detail': 'لا يمكنك تعطيل حسابك الشخصي بنفسك.'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            user.is_active = next_active
            if not user.is_active:
                user.auth_token = None
                user.last_seen = None

        incoming_permissions = None
        if 'permissions' in data and isinstance(data['permissions'], dict):
            incoming_permissions = data['permissions']
        elif 'custom_permissions' in data and isinstance(data['custom_permissions'], dict):
            incoming_permissions = data['custom_permissions']
        if incoming_permissions is not None:
            # المقارنة تكون مع الصلاحيات الفعلية الحالية (تخصيص + دور) لا التخصيص فقط،
            # حتى لا يُرفض مجرد تعديل كلمة المرور أو الاسم لحساب يحمل دوراً بصلاحيات.
            denied = validate_permission_delegation(
                request, incoming_permissions, baseline=effective_permission_keys(user)
            )
            if denied:
                return denied

        role_changed = False
        if 'role_id' in data or 'role' in data:
            role_obj = resolve_by_id(Role, data.get('role_id'))
            if not role_obj and data.get('role'):
                role_obj = Role.objects.filter(name=data.get('role')).first()
            if role_obj and role_obj.id != user.role_id:
                if not can_manage_target(request, role_obj.rank_level):
                    return Response(
                        {'detail': 'لا تملك صلاحية تعيين دور بهذه الرتبة'},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                # الدور يمنح صلاحياته الفعلية: يجب أن تكون كلها قابلة للتفويض للمدير الحالي.
                denied = validate_permission_delegation(
                    request, None, extra_permissions=role_obj.get_permissions_dict()
                )
                if denied:
                    return denied
                # الدور قد يورّث حق تفويض صلاحيات أخرى؛ لا يجوز منحه إن لم يملكه المدير.
                denied = validate_permission_delegation(
                    request,
                    {str(key): True for key in (role_obj.delegatable_permissions or [])},
                )
                if denied:
                    return denied
                role_changed = True
            if role_obj:
                user.role = role_obj
                user.role_title = role_obj.name
            elif data.get('role'):
                user.role_title = data.get('role')

        if incoming_permissions is not None:
            if user.role is not None:
                role_base = user.role.get_permissions_dict()
                user.custom_permissions = {
                    k: bool(v)
                    for k, v in incoming_permissions.items()
                    if bool(v) != bool(role_base.get(k, False))
                }
            else:
                user.custom_permissions = incoming_permissions

        if 'delegatable_permissions' in data:
            granted = effective_permission_keys(user)
            delegatable, delegatable_error = sanitize_delegatable_list(
                request,
                data.get('delegatable_permissions'),
                {key: True for key in granted},
                baseline=user.delegatable_permissions,
            )
            if delegatable_error:
                return delegatable_error
            user.delegatable_permissions = delegatable
        elif incoming_permissions is not None or role_changed:
            # تنظيف تلقائي: لا يبقى في قائمة التفويض ما لم يعد الحساب يملكه فعلاً.
            granted = effective_permission_keys(user)
            user.delegatable_permissions = [
                key for key in (user.delegatable_permissions or []) if str(key) in granted
            ]

        # تغيير الرتبة: لا يرفع المستخدم رتبته ولا يعدّل رتبة نفسه.
        if not is_self and data.get('rank_level') not in (None, ''):
            new_rank, rank_error = resolve_rank_for_grant(request, data.get('rank_level'))
            if rank_error:
                return rank_error
            user.rank_level = new_rank

        new_password = data.get('password')
        if new_password:
            user.set_password(new_password)
            # عند تغيير كلمة مرور مستخدم آخر تُبطَل جلساته الحالية فوراً.
            if not is_self:
                user.auth_token = None

        if 'custom_notification_permissions' in data:
            raw_cn = data.get('custom_notification_permissions')
            if raw_cn is None:
                user.custom_notification_permissions = None
            elif isinstance(raw_cn, dict):
                cleaned_cn = {
                    k: bool(v)
                    for k, v in raw_cn.items()
                    if k in NOTIFICATION_PERMISSION_KEY_SET and v is not None
                }
                user.custom_notification_permissions = cleaned_cn if cleaned_cn else None

        user.save()
        bump_cache_version('notifications')
        return Response(UserProfileSerializer(user, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        viewer = get_viewer_profile(request)
        if not viewer or not (
            viewer.has_perm('manage_users') or viewer.has_perm('manage_permissions')
        ):
            return Response(
                {'detail': 'ليس لديك صلاحية إدارة حسابات المستخدمين'},
                status=status.HTTP_403_FORBIDDEN,
            )
        lookup_val = self.kwargs.get(self.lookup_url_kwarg or self.lookup_field)
        if self._is_targeting_sudo(lookup_val):
            return Response(
                {'detail': 'لا يمكن حذف حساب الطوارئ المطلق'},
                status=status.HTTP_403_FORBIDDEN
            )
        user = self.get_object()
        if user.username.lower() == 'sudo' or user.is_sudo:
            return Response(
                {'detail': 'لا يمكن حذف حساب الطوارئ المطلق'},
                status=status.HTTP_403_FORBIDDEN
            )
        if viewer and viewer.pk == user.pk:
            return Response(
                {'detail': 'لا يمكنك تنفيذ هذا الإجراء على حسابك الشخصي'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not can_manage_target(request, user.rank_level):
            return Response(
                {'detail': 'لا تملك صلاحية حذف مستخدم بهذه الرتبة'},
                status=status.HTTP_403_FORBIDDEN,
            )
        cascade = bool(request.data.get('cascade'))
        deleted_children_names = []
        if cascade:
            for descendant in collect_created_descendants(user, request):
                deleted_children_names.append(descendant.real_name or descendant.username)
                descendant.auth_token = None
                descendant.delete()
        deleted_children_count = len(deleted_children_names)
        target_label = user.real_name or user.username
        user.delete()
        if deleted_children_count > 0:
            set_audit_meta(
                request,
                target_name=target_label,
                details=f"حذف حساب الموظف: {target_label} مع {deleted_children_count} حساب تابع ({'، '.join(deleted_children_names[:5])})",
                extra_changes=[{
                    'field': 'cascade_deleted_users',
                    'label': 'الحسابات التابعة المحذوفة',
                    'old': '، '.join(deleted_children_names),
                    'new': 'تم الحذف',
                }],
            )
        return Response({
            'status': 'deleted',
            'cascade': cascade,
            'deleted_children_count': deleted_children_count,
        })

    @action(detail=True, methods=['post'])
    def toggle_active(self, request, pk=None):
        viewer = get_viewer_profile(request)
        if not viewer or not (
            viewer.has_perm('manage_users') or viewer.has_perm('manage_permissions')
        ):
            return Response(
                {'detail': 'ليس لديك صلاحية إدارة حسابات المستخدمين'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if self._is_targeting_sudo(pk):
            return Response(
                {'detail': 'لا يمكن تعطيل حساب الطوارئ المطلق'},
                status=status.HTTP_403_FORBIDDEN
            )
        user = self.get_object()
        if user.username.lower() == 'sudo' or user.is_sudo:
            return Response(
                {'detail': 'لا يمكن تعطيل حساب الطوارئ المطلق'},
                status=status.HTTP_403_FORBIDDEN
            )
        if viewer and viewer.pk == user.pk:
            return Response(
                {'detail': 'لا يمكنك تنفيذ هذا الإجراء على حسابك الشخصي'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        user.is_active = not user.is_active
        if not user.is_active:
            user.auth_token = None
            user.last_seen = None
        user.save()
        cascade = bool(request.data.get('cascade'))
        affected_user_ids = []
        affected_names = []
        if cascade:
            for descendant in collect_created_descendants(user, request):
                descendant.is_active = user.is_active
                if not descendant.is_active:
                    descendant.auth_token = None
                    descendant.last_seen = None
                descendant.save(update_fields=['is_active', 'auth_token', 'last_seen'])
                affected_user_ids.append(get_ext_id(descendant))
                affected_names.append(descendant.real_name or descendant.username)
        status_phrase = 'فعّل حساب' if user.is_active else 'أوقف حساب'
        target_label = user.real_name or user.username
        cascade_suffix = f" مع {len(affected_names)} حساب تابع" if affected_names else ''
        set_audit_meta(
            request,
            target_name=target_label,
            details=f"{status_phrase} الموظف: {target_label}{cascade_suffix}",
            extra_changes=([{
                'field': 'cascade_affected_users',
                'label': 'الحسابات التابعة المتأثرة',
                'old': 'موقوف' if user.is_active else 'نشط',
                'new': f"{'نشط' if user.is_active else 'موقوف'} ({'، '.join(affected_names[:5])})",
            }] if affected_names else None),
        )
        payload = UserProfileSerializer(user, context={'request': request}).data
        payload['cascade'] = cascade
        payload['affected_user_ids'] = affected_user_ids
        return Response(payload)


