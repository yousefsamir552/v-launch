from django.db.models import Count, Max, Min
from rest_framework.views import APIView
from .views_common import *
from .views_common import (
    _truthy_permission_keys,
    _accessory_price_snapshot,
    _resolve_brand_filter,
    _parse_iso_date,
)
from .throttles import ClientActionRateThrottle
from .cache_version import (
    attach_etag,
    build_etag,
    bump_cache_version,
    etag_matches,
    get_cache_version,
    not_modified_response,
)

class NotificationViewSet(viewsets.ViewSet):
    """
    Smart In-App Notifications for Expected Delivery Dates (Printing & Sewing
    + التشطيب/المكواة/التعبئة/الدست) مع حفظ حالة القراءة والتأجيل والإخفاء الدائم
    لكل مستخدم (وحساب Sudo) في قاعدة البيانات.

    التنبيهات مقيّدة بالصلاحيات: المستخدم لا يستلم إلا تنبيهات الأقسام التي يملك
    صلاحية عرضها (وحساب sudo يرى كل شيء) — بنفس منطق جرس التنبيهات في الواجهة.
    """
    permission_classes = [IsAuthenticatedProfile]
    lookup_value_regex = r'[^/]+'

    def _owner_key(self, profile) -> str:
        from .models_tasks import task_user_key
        return task_user_key(profile) if profile is not None else ''

    def _user_notification_states(self, profile):
        if profile is None:
            return {'readIds': [], 'dismissedIds': [], 'snoozed': {}}
        from .models_push import DismissedNotificationKey
        now_dt = timezone.now()
        read_ids = set()
        dismissed_ids = set()
        snoozed = {}
        for row in (
            AppNotification.objects.filter(user=profile)
            .exclude(notification_key='')
            .only('notification_key', 'is_read', 'is_dismissed', 'snoozed_until')
        ):
            if row.is_read:
                read_ids.add(row.notification_key)
            if row.is_dismissed:
                dismissed_ids.add(row.notification_key)
                read_ids.add(row.notification_key)
            if row.snoozed_until and row.snoozed_until > now_dt:
                snoozed[row.notification_key] = row.snoozed_until.isoformat()
        owner_key = self._owner_key(profile)
        if owner_key:
            for d_key in DismissedNotificationKey.objects.filter(
                owner_key=owner_key
            ).values_list('notification_key', flat=True):
                if d_key:
                    dismissed_ids.add(d_key)
                    read_ids.add(d_key)
        return {
            'readIds': sorted(read_ids),
            'dismissedIds': sorted(dismissed_ids),
            'snoozed': snoozed,
        }

    def _dismiss_single_key(self, profile, raw_key: str, data: dict = None) -> list:
        """يخفي تنبيهاً واحداً (سواء برقم PK في AppNotification أو بمفتاح نصي) للمستخدم العادي و Sudo."""
        from .models_push import DismissedNotificationKey
        data = data if isinstance(data, dict) else {}
        key = str(raw_key or '').strip()
        if not key:
            return []
        owner_key = self._owner_key(profile)
        dismissed_keys = set()

        # 1) إذا مُرّر رقم PK لصف AppNotification مملوك للمستخدم
        if key.isdigit():
            row = AppNotification.objects.filter(pk=int(key), user=profile).first()
            if row is not None:
                row.is_read = True
                row.is_dismissed = True
                row.save(update_fields=['is_read', 'is_dismissed'])
                if row.notification_key:
                    dismissed_keys.add(row.notification_key)
                dismissed_keys.add(f'task-notif-{row.pk}')
                dismissed_keys.add(str(row.pk))

        # 2) معالجة المفتاح النصي (يشمل task-notif-<pk> أو notification_key مباشر أو تنبيهات تلقائية)
        if key.startswith('task-notif-') and key[len('task-notif-'):].isdigit():
            pk_val = int(key[len('task-notif-'):])
            row = AppNotification.objects.filter(pk=pk_val, user=profile).first()
            if row is not None:
                row.is_read = True
                row.is_dismissed = True
                row.save(update_fields=['is_read', 'is_dismissed'])
                if row.notification_key:
                    dismissed_keys.add(row.notification_key)

        matching_rows = AppNotification.objects.filter(user=profile, notification_key=key[:255])
        if matching_rows.exists():
            matching_rows.update(is_read=True, is_dismissed=True)
        dismissed_keys.add(key[:255])

        if owner_key and dismissed_keys:
            DismissedNotificationKey.objects.bulk_create(
                [
                    DismissedNotificationKey(owner_key=owner_key, notification_key=k[:255])
                    for k in dismissed_keys
                ],
                ignore_conflicts=True,
            )
        return sorted(dismissed_keys)

    def _compute_notifications_etag(self, profile, viewer_is_sudo: bool, notif_perm_sig: str) -> str:
        """Computes a lightweight, multi-worker-safe DB ETag for GET /api/notifications/.

        Uses indexed SQL aggregates (MAX/COUNT) instead of per-process in-memory
        counters or short time buckets so all Gunicorn workers produce the exact
        same ETag and return ``304 Not Modified`` immediately before running
        full notification generation/serialization.
        """
        from .models_push import DismissedNotificationKey

        now_dt = timezone.now()
        today = timezone.localdate(now_dt)
        tomorrow = today + timedelta(days=1)

        if profile is not None:
            app_agg = AppNotification.objects.filter(user=profile).aggregate(
                total=Count('id'),
                unread=Count('id', filter=Q(is_read=False, is_dismissed=False)),
                dismissed=Count('id', filter=Q(is_dismissed=True)),
                active_snoozed=Count('id', filter=Q(snoozed_until__gt=now_dt)),
                max_id=Max('id'),
                max_created=Max('created_at'),
                max_snoozed=Max('snoozed_until'),
            )
            owner_key = self._owner_key(profile)
            if owner_key:
                dismissed_agg = DismissedNotificationKey.objects.filter(
                    owner_key=owner_key
                ).aggregate(cnt=Count('id'), max_id=Max('id'))
            else:
                dismissed_agg = {}
        else:
            app_agg = {}
            dismissed_agg = {}

        print_agg = (
            PrintDispatch.objects.filter(model__is_deleted=False)
            .exclude(status__in=['تم الاستلام', 'تم الاستلام بالمصنع'])
            .aggregate(
                cnt=Count('id'),
                max_id=Max('id'),
                overdue=Count('id', filter=Q(expected_delivery_date__lt=today)),
                today_cnt=Count('id', filter=Q(expected_delivery_date=today)),
                tomorrow_cnt=Count('id', filter=Q(expected_delivery_date=tomorrow)),
                min_exp=Min('expected_delivery_date'),
                max_exp=Max('expected_delivery_date'),
            )
        )
        sewing_agg = (
            SewingDispatch.objects.filter(model__is_deleted=False)
            .exclude(status='تم الاستلام')
            .aggregate(
                cnt=Count('id'),
                max_id=Max('id'),
                overdue=Count('id', filter=Q(expected_delivery_date__lt=today)),
                today_cnt=Count('id', filter=Q(expected_delivery_date=today)),
                tomorrow_cnt=Count('id', filter=Q(expected_delivery_date=tomorrow)),
                min_exp=Min('expected_delivery_date'),
                max_exp=Max('expected_delivery_date'),
            )
        )
        finishing_agg = FinishingRecord.objects.aggregate(
            cnt=Count('id'),
            max_id=Max('id'),
            max_upd=Max('updated_at'),
        )
        assembly_agg = AssemblyStageRecord.objects.aggregate(
            cnt=Count('id'),
            max_id=Max('id'),
            max_upd=Max('updated_at'),
        )
        fin_log_agg = FinishingDailyProductionEntry.objects.aggregate(
            cnt=Count('id'),
            max_upd=Max('updated_at'),
        )
        asm_log_agg = AssemblyDailyProductionEntry.objects.aggregate(
            cnt=Count('id'),
            max_upd=Max('updated_at'),
        )
        model_agg = ModelItem.objects.aggregate(
            active_cnt=Count('id', filter=Q(is_deleted=False)),
            acc_ready_cnt=Count('id', filter=Q(is_deleted=False, accessories_ready_for_sewing=True)),
            max_upd=Max('updated_at'),
        )
        weekly_off = HRAttendanceSettings.objects.values_list('weekly_off_day', flat=True).first()

        return build_etag(
            'notifs-v5',
            profile.pk if profile else 0,
            profile.role_id if profile else 0,
            int(viewer_is_sudo),
            notif_perm_sig,
            today.isoformat(),
            weekly_off or '',
            app_agg.get('total') or 0,
            app_agg.get('unread') or 0,
            app_agg.get('dismissed') or 0,
            app_agg.get('active_snoozed') or 0,
            app_agg.get('max_id') or 0,
            app_agg.get('max_created').isoformat() if app_agg.get('max_created') else '',
            app_agg.get('max_snoozed').isoformat() if app_agg.get('max_snoozed') else '',
            dismissed_agg.get('cnt') or 0,
            dismissed_agg.get('max_id') or 0,
            print_agg.get('cnt') or 0,
            print_agg.get('max_id') or 0,
            print_agg.get('overdue') or 0,
            print_agg.get('today_cnt') or 0,
            print_agg.get('tomorrow_cnt') or 0,
            print_agg.get('min_exp') or '',
            print_agg.get('max_exp') or '',
            sewing_agg.get('cnt') or 0,
            sewing_agg.get('max_id') or 0,
            sewing_agg.get('overdue') or 0,
            sewing_agg.get('today_cnt') or 0,
            sewing_agg.get('tomorrow_cnt') or 0,
            sewing_agg.get('min_exp') or '',
            sewing_agg.get('max_exp') or '',
            finishing_agg.get('cnt') or 0,
            finishing_agg.get('max_id') or 0,
            finishing_agg.get('max_upd').isoformat() if finishing_agg.get('max_upd') else '',
            assembly_agg.get('cnt') or 0,
            assembly_agg.get('max_id') or 0,
            assembly_agg.get('max_upd').isoformat() if assembly_agg.get('max_upd') else '',
            fin_log_agg.get('cnt') or 0,
            fin_log_agg.get('max_upd').isoformat() if fin_log_agg.get('max_upd') else '',
            asm_log_agg.get('cnt') or 0,
            asm_log_agg.get('max_upd').isoformat() if asm_log_agg.get('max_upd') else '',
            model_agg.get('active_cnt') or 0,
            model_agg.get('acc_ready_cnt') or 0,
            model_agg.get('max_upd').isoformat() if model_agg.get('max_upd') else '',
        )

    def list(self, request):
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        from .models_tasks import task_user_key
        from .services_tasks import (
            get_user_task_notifications,
            process_personal_task_reminders,
            process_task_escalations,
        )
        try:
            process_task_escalations()
        except Exception:
            pass
        if profile is not None:
            try:
                process_personal_task_reminders(owner_key=task_user_key(profile))
            except Exception:
                pass

        viewer_is_sudo = bool(profile and is_sudo_profile(profile))
        notif_perm_sig = ''
        if profile is not None:
            eff_notifs = profile.get_effective_notification_permissions()
            notif_perm_sig = ''.join('1' if eff_notifs.get(k) else '0' for k in sorted(eff_notifs.keys()))
        notif_etag = self._compute_notifications_etag(profile, viewer_is_sudo, notif_perm_sig)
        if etag_matches(request, notif_etag):
            return not_modified_response(notif_etag)

        states = self._user_notification_states(profile)
        dismissed_set = set(states['dismissedIds'])
        snoozed_map = states['snoozed']

        notifs = generate_smart_delivery_notifications()
        notifs.extend(generate_assembly_delivery_notifications())
        notifs = filter_notifications_by_permission(notifs, profile)
        notifs.extend(get_user_task_notifications(profile))
        from .services_anomaly import get_user_material_anomaly_notifications
        notifs.extend(get_user_material_anomaly_notifications(profile))
        from .services_accessories_gate import get_user_accessories_gate_notifications
        notifs.extend(get_user_accessories_gate_notifications(profile))

        # استبعاد التنبيهات المخفية/الممسوحة نهائياً أو المؤجلة حالياً
        visible_notifs = []
        for n in notifs:
            nid = str(n.get('id') or '')
            if nid in dismissed_set or nid in snoozed_map:
                continue
            visible_notifs.append(n)
        notifs = visible_notifs

        urgency_weights = {'critical': 0, 'overdue': 1, 'today': 2, 'tomorrow': 3}
        notifs.sort(key=lambda n: urgency_weights.get(n.get('urgency'), 4))
        resp = Response({
            'notifications': notifs,
            'total_count': len(notifs),
            'overdue_count': sum(1 for n in notifs if n['urgency'] == 'overdue'),
            'today_count': sum(1 for n in notifs if n['urgency'] == 'today'),
            'tomorrow_count': sum(1 for n in notifs if n['urgency'] == 'tomorrow'),
            'states': states,
        })
        return attach_etag(resp, notif_etag, cache_control='private, no-cache')

    @action(detail=False, methods=['get'])
    def preferences(self, request):
        profile = resolve_request_user_profile(request)
        return Response(self._user_notification_states(profile))

    @action(detail=True, methods=['post'], url_path='dismiss')
    def dismiss(self, request, pk=None):
        """POST /api/notifications/<id>/dismiss/ — إخفاء/مسح تنبيه فردي نهائياً لهذا المستخدم (أو Sudo)."""
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        data = request.data if isinstance(request.data, dict) else {}
        key = str(pk or data.get('notification_key') or data.get('id') or '').strip()
        if not key:
            return Response({'detail': 'مفتاح التنبيه مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        dismissed_keys = self._dismiss_single_key(profile, key, data)
        bump_cache_version('notifications', 'state')
        states = self._user_notification_states(profile)
        return Response({
            'ok': True,
            'dismissed': dismissed_keys,
            **states,
        })

    def _handle_dismiss_all(self, request):
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        from .models_push import DismissedNotificationKey
        from .services_tasks import get_user_task_notifications

        data = request.data if isinstance(request.data, dict) else {}
        owner_key = self._owner_key(profile)

        # 1) تعليم ومسح كل صفوف AppNotification المملوكة للمستخدم
        user_rows = list(
            AppNotification.objects.filter(user=profile).values_list('pk', 'notification_key')
        )
        AppNotification.objects.filter(user=profile).update(is_read=True, is_dismissed=True)

        keys_to_dismiss = set()
        for row_pk, row_key in user_rows:
            if row_key:
                keys_to_dismiss.add(str(row_key)[:255])
            else:
                keys_to_dismiss.add(f'task-notif-{row_pk}')

        # 2) مسح كل التنبيهات التلقائية المشتقة المرئية حالياً لهذا المستخدم على السيرفر
        derived = generate_smart_delivery_notifications()
        derived.extend(generate_assembly_delivery_notifications())
        derived = filter_notifications_by_permission(derived, profile)
        derived.extend(get_user_task_notifications(profile))
        from .services_anomaly import get_user_material_anomaly_notifications
        derived.extend(get_user_material_anomaly_notifications(profile))
        from .services_accessories_gate import get_user_accessories_gate_notifications
        derived.extend(get_user_accessories_gate_notifications(profile))
        for n in derived:
            nid = str(n.get('id') or '').strip()
            if nid:
                keys_to_dismiss.add(nid[:255])

        # 3) مسح أي مفاتيح إضافية مشتقة من الواجهة (مثل تنبيهات خامات التشغيل)
        extra_keys = data.get('keys') or data.get('notification_keys') or []
        if isinstance(extra_keys, list):
            for raw_k in extra_keys[:500]:
                clean_k = str(raw_k or '').strip()
                if clean_k:
                    keys_to_dismiss.add(clean_k[:255])

        if owner_key and keys_to_dismiss:
            DismissedNotificationKey.objects.bulk_create(
                [
                    DismissedNotificationKey(owner_key=owner_key, notification_key=k)
                    for k in keys_to_dismiss
                ],
                ignore_conflicts=True,
            )

        bump_cache_version('notifications', 'state')
        states = self._user_notification_states(profile)
        return Response({
            'ok': True,
            'dismissed_count': len(keys_to_dismiss),
            **states,
        })

    @action(detail=False, methods=['post'], url_path='dismiss-all')
    def dismiss_all(self, request):
        """POST /api/notifications/dismiss-all/ — مسح/تحديد جميع الإشعارات كمقروءة ومخفية بضغطة واحدة."""
        return self._handle_dismiss_all(request)

    @action(detail=False, methods=['post'], url_path='clear-all')
    def clear_all(self, request):
        """POST /api/notifications/clear-all/ — اسم بديل متوافق مع dismiss-all."""
        return self._handle_dismiss_all(request)

    @action(detail=False, methods=['post'], url_path='mark-read')
    def mark_read(self, request):
        profile = resolve_request_user_profile(request)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        key = str(request.data.get('notification_key') or request.data.get('id') or '').strip()
        if not key:
            return Response({'detail': 'مفتاح التنبيه مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        stage = str(request.data.get('stage') or 'printing').strip()
        if stage not in dict(AppNotification.STAGE_CHOICES):
            stage = 'printing'
        urgency = str(request.data.get('urgency') or 'today').strip()
        if urgency not in dict(AppNotification.URGENCY_CHOICES):
            urgency = 'today'
        AppNotification.objects.update_or_create(
            user=profile,
            notification_key=key[:255],
            defaults={
                'is_read': True,
                'title': str(request.data.get('title') or '')[:255],
                'message': str(request.data.get('message') or ''),
                'stage': stage,
                'urgency': urgency,
                'target_name': str(request.data.get('target_name') or '')[:200],
            },
        )
        bump_cache_version('notifications', 'state')
        notif_title = str(request.data.get('title') or key)[:120]
        log_action(
            request,
            section='التنبيهات',
            action_type='update',
            target_name=notif_title,
            details=f"علّم التنبيه كمقروء: {notif_title}",
            user=profile,
        )
        return Response(self._user_notification_states(profile))

    @action(detail=False, methods=['post'])
    def snooze(self, request):
        profile = resolve_request_user_profile(request)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        key = str(request.data.get('notification_key') or request.data.get('id') or '').strip()
        if not key:
            return Response({'detail': 'مفتاح التنبيه مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            hours = float(request.data.get('hours') or 4)
        except (TypeError, ValueError):
            hours = 4.0
        hours = max(0.25, min(hours, 24 * 30))
        until = timezone.now() + timedelta(hours=hours)
        AppNotification.objects.update_or_create(
            user=profile,
            notification_key=key[:255],
            defaults={
                'snoozed_until': until,
            },
        )
        bump_cache_version('notifications', 'state')
        log_action(
            request,
            section='التنبيهات',
            action_type='update',
            target_name=key[:120],
            details=f"أجّل التنبيه ({key[:80]}) لمدة {hours:g} ساعة",
            user=profile,
        )
        return Response(self._user_notification_states(profile))

    @action(detail=False, methods=['post'], url_path='clear-snoozed')
    def clear_snoozed(self, request):
        profile = resolve_request_user_profile(request)
        if not profile:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        AppNotification.objects.filter(user=profile).update(snoozed_until=None)
        bump_cache_version('notifications', 'state')
        log_action(
            request,
            section='التنبيهات',
            action_type='update',
            target_name='التنبيهات المؤجلة',
            details='استعاد جميع التنبيهات المؤجلة',
            user=profile,
        )
        return Response(self._user_notification_states(profile))


class InternalMessageViewSet(BasePermViewSet):
    queryset = InternalMessage.objects.select_related('sender', 'receiver').exclude(
        sender__username__iexact='sudo'
    ).exclude(receiver__username__iexact='sudo')
    serializer_class = InternalMessageSerializer
    # لا حاجة لتعديل/حذف الرسائل من الواجهة؛ القراءة والإرسال وتعليم "مقروءة" فقط.
    http_method_names = ['get', 'post', 'head', 'options']

    def get_queryset(self):
        """كل مستخدم يرى رسائله فقط (مرسلة أو مستلمة) — إلا sudo فيرى الكل."""
        qs = super().get_queryset()
        profile = getattr(self.request, 'user_profile', None)
        if is_sudo_account(profile):
            return qs
        if profile is None:
            return qs.none()
        return qs.filter(Q(sender=profile) | Q(receiver=profile))

    def create(self, request, *args, **kwargs):
        data = request.data
        sender = getattr(request, 'user_profile', None)
        if not sender:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        if not sender.has_perm('send_internal_messages'):
            return Response(
                {'detail': 'ليس لديك صلاحية إرسال الرسائل والمراسلات الداخلية'},
                status=status.HTTP_403_FORBIDDEN,
            )

        receiver_key = data.get('receiver_id') or data.get('receiver')
        receiver = resolve_by_id(UserProfile, receiver_key)
        if not receiver and receiver_key:
            receiver = UserProfile.objects.filter(username__iexact=str(receiver_key)).first()

        content = (data.get('content') or '').strip()
        if not receiver or not content:
            return Response({'error': 'يجب تحديد المستلم وكتابة نص الرسالة'}, status=status.HTTP_400_BAD_REQUEST)
        if not is_sudo_profile(sender) and is_sudo_profile(receiver):
            return Response({'error': 'المستلم المحدد غير موجود'}, status=status.HTTP_400_BAD_REQUEST)

        msg = InternalMessage.objects.create(
            client_id=data.get('id') or data.get('client_id'),
            sender=sender,
            receiver=receiver,
            content=content,
            created_at_str=data.get('created_at') or timezone.now().strftime('%H:%M'),
        )
        # قاعدة الخصوصية: تسجيل البيانات الوصفية فقط (المرسل والمستلم) دون محتوى الرسالة الخاصة نهائياً.
        sender_label = sender.real_name or sender.username
        receiver_label = receiver.real_name or receiver.username
        set_audit_meta(
            request,
            section='المراسلات الداخلية',
            action_type='create',
            target_name=f"من {sender_label} إلى {receiver_label}",
            details=f"أرسل رسالة داخلية من {sender_label} إلى {receiver_label}",
            changes=[
                {'field': 'sender', 'label': 'المرسل', 'old': '—', 'new': sender_label},
                {'field': 'receiver', 'label': 'المستلم', 'old': '—', 'new': receiver_label},
            ],
        )
        return Response(InternalMessageSerializer(msg).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'])
    def mark_read(self, request, pk=None):
        msg = self.get_object()
        profile = getattr(request, 'user_profile', None)
        if not is_sudo_account(profile) and (profile is None or msg.receiver_id != profile.pk):
            # منع IDOR: لا يعلّم الرسالة كمقروءة إلا مستلمها.
            return Response(
                {'detail': 'لا يمكنك تعديل حالة قراءة رسالة ليست لك'},
                status=status.HTTP_403_FORBIDDEN,
            )
        was_read = bool(msg.is_read)
        msg.is_read = True
        msg.save()
        # قاعدة الخصوصية: تسجيل حالة القراءة والمرسل/المستلم فقط دون نص الرسالة.
        sender_label = (msg.sender.real_name or msg.sender.username) if msg.sender else 'مستخدم'
        receiver_label = (msg.receiver.real_name or msg.receiver.username) if msg.receiver else 'مستخدم'
        set_audit_meta(
            request,
            section='المراسلات الداخلية',
            action_type='update',
            target_name=f"رسالة من {sender_label} إلى {receiver_label}",
            details=f"علّم رسالة داخلية من {sender_label} إلى {receiver_label} كمقروءة",
            changes=[
                {'field': 'is_read', 'label': 'حالة القراءة', 'old': 'مقروءة' if was_read else 'غير مقروءة', 'new': 'مقروءة'},
            ],
        )
        return Response(InternalMessageSerializer(msg).data)


class AuditLogPagination(PageNumberPagination):
    """ترقيم صفحات سجل المراقبة (افتراضي 50، بحد أقصى 200)."""
    page_size = 50
    page_size_query_param = 'page_size'
    max_page_size = 200


class AuditLogViewSet(BasePermViewSet):
    """
    سجل المراقبة الشامل: فلاتر قابلة للتركيب (تاريخ/ساعة/مستخدم/قسم/نوع/آي بي/بحث)
    مع ترقيم صفحات، وبيانات فلاتر ديناميكية، ونقطة تسجيل إجراءات العميل (تصدير/طباعة)،
    مع استبعاد حساب sudo دائماً.
    """
    queryset = AuditLog.objects.exclude(user_id_ref='user-sudo').exclude(user_name__icontains='sudo')
    serializer_class = AuditLogSerializer
    pagination_class = AuditLogPagination
    audit_enabled = False
    # القراءة + نقطة client-action فقط (تُمنع عمليات التعديل والحذف نهائياً).
    http_method_names = ['get', 'post', 'head', 'options']

    def initial(self, request, *args, **kwargs):
        """
        - نقطة ``client_action`` متاحة لأي مستخدم مسجّل الدخول لتسجيل عمليات التصدير والطباعة.
        - عرض سجل المراقبة والفلاتر محصور بمن يملك view_audit_logs أو manage_permissions (أو sudo).
        """
        super().initial(request, *args, **kwargs)
        profile = getattr(request, 'user_profile', None)
        if getattr(self, 'action', None) == 'client_action':
            if profile is None:
                raise PermissionDenied('مطلوب تسجيل الدخول')
            return
        if is_sudo_account(profile):
            return
        if not (
            profile is not None
            and (profile.has_perm('view_audit_logs') or profile.has_perm('manage_permissions'))
        ):
            raise PermissionDenied('ليس لديك صلاحية عرض سجل المراقبة')

    CLIENT_ACTION_ALLOWED_SECTIONS = {
        'عام',
        'التصميم',
        'القص',
        'الفرز',
        'العد والجودة',
        'المطابع',
        'المطابع والتطريز',
        'المكن',
        'قسم المكن',
        'المكن والخياطة',
        'الأسمبلي والأمبالاج',
        'قسم الدست',
        'المخزن',
        'مخزن القماش',
        'مخزن الإكسسوارات',
        'الإنتاج',
        'مخزن الإنتاج',
        'مخزن الإنتاج التام',
        'خامات التشغيل',
        'طلبات الشراء',
        'جاهزية الموديلات',
        'حركة الموديلات',
        'التقارير',
        'التقارير والإحصائيات',
        'الموارد البشرية',
        'الحسابات',
        'accounting',
        'costing_profitability',
        'تقرير التكلفة والربحية',
        'لوحة المتابعة الصباحية',
        'المصانع والبراندات',
        'الورش',
        'تقييم الورش',
        'الموردين',
        'الإعدادات',
        'الموظفين والصلاحيات',
        'إدارة الحسابات',
        'المراسلات الداخلية',
        'الرسائل والشات',
        'سجل المراقبة',
        'سجل المراحل والتراجع',
    }

    def _base_queryset(self):
        profile = getattr(self.request, 'user_profile', None) or resolve_request_user_profile(self.request)
        sudo_filter = Q(user_id_ref='user-sudo') | Q(user_name__icontains='sudo')
        if is_sudo_account(profile):
            # M-05: إظهار العمليات الحرجة (تصفير / تراجع / مسح نهائي / فشل دخول / نسخة قاعدة البيانات) التي نفّذها أو استهدفت Sudo لـ Sudo نفسه.
            critical_sudo_actions = Q(
                action_type__in=[
                    'reset',
                    'rollback',
                    'chat_hard_delete',
                    'login_failed',
                    'database_backup_downloaded',
                    'database_backup_snapshot',
                ]
            )
            return AuditLog.objects.filter(~sudo_filter | critical_sudo_actions)
        return AuditLog.objects.exclude(sudo_filter)

    def _parse_hour(self, name):
        raw = (self.request.query_params.get(name) or '').strip()
        if raw == '':
            return None
        try:
            value = int(raw)
        except (TypeError, ValueError):
            return None
        return value if 0 <= value <= 23 else None

    def get_queryset(self):
        qs = self._base_queryset()
        params = self.request.query_params

        date_val = (params.get('date') or '').strip()
        if date_val:
            parsed = parse_date(date_val)
            if parsed:
                qs = qs.filter(Q(timestamp__startswith=date_val) | Q(created_at__date=parsed))
            else:
                qs = qs.filter(timestamp__startswith=date_val)

        date_from = (params.get('date_from') or params.get('from') or '').strip()
        date_to = (params.get('date_to') or params.get('to') or '').strip()
        if date_from:
            parsed_from = parse_date(date_from)
            if parsed_from:
                qs = qs.filter(Q(timestamp__gte=date_from) | Q(created_at__date__gte=parsed_from))
            else:
                qs = qs.filter(timestamp__gte=date_from)
        if date_to:
            parsed_to = parse_date(date_to)
            if parsed_to:
                qs = qs.filter(
                    Q(timestamp__lte=f"{date_to} 23:59:59") | Q(created_at__date__lte=parsed_to)
                )
            else:
                qs = qs.filter(timestamp__lte=f"{date_to} 23:59:59")

        hour_from = self._parse_hour('hour_from')
        hour_to = self._parse_hour('hour_to')
        if hour_from is not None:
            qs = qs.filter(created_at__hour__gte=hour_from)
        if hour_to is not None:
            qs = qs.filter(created_at__hour__lte=hour_to)

        user = (params.get('user') or params.get('userId') or params.get('user_id') or '').strip()
        if user:
            qs = qs.filter(
                Q(user_id_ref=user)
                | Q(user_name__icontains=user)
                | Q(user_full_name__icontains=user)
            )

        section = (params.get('section') or '').strip()
        if section:
            qs = qs.filter(section=section)

        action_type = (params.get('action_type') or params.get('actionType') or '').strip()
        if action_type:
            qs = qs.filter(action_type=action_type)

        ip_address = (
            params.get('ip_address') or params.get('ipAddress') or params.get('ip') or ''
        ).strip()
        if ip_address:
            qs = qs.filter(ip_address__icontains=ip_address)

        profile = getattr(self.request, 'user_profile', None) or resolve_request_user_profile(self.request)

        # H-02: عزل الرتب على سجلات الموارد البشرية في AuditLog (لا يرى مستوى 2/3 حركات موظفي مستوى 1).
        if not is_sudo_account(profile):
            viewer_rank = get_viewer_rank(self.request)
            if viewer_rank > RANK_LEVEL_ONE:
                visible_ranks = visible_rank_levels(viewer_rank)
                hidden_emps = list(
                    HREmployee.objects.exclude(rank_level__in=visible_ranks).values_list('name', 'employee_code')
                )
                if hidden_emps:
                    hr_sec_q = (
                        Q(section='الموارد البشرية')
                        | Q(section__icontains='موارد')
                        | Q(section__icontains='رواتب')
                        | Q(section__icontains='سلف')
                        | Q(section__icontains='سُلف')
                    )
                    hidden_match_q = Q(pk__isnull=True)
                    for emp_name, emp_code in hidden_emps:
                        clean_name = (emp_name or '').strip()
                        if len(clean_name) >= 2:
                            hidden_match_q |= Q(target_name__icontains=clean_name) | Q(details__icontains=clean_name)
                        clean_code = (emp_code or '').strip()
                        if clean_code:
                            hidden_match_q |= Q(target_name__icontains=clean_code) | Q(details__icontains=clean_code)
                    qs = qs.exclude(hr_sec_q & hidden_match_q)

        search = (params.get('search') or params.get('q') or '').strip()
        if search:
            can_acc = user_has_accounting_access(profile)
            can_costing = can_view_model_costing_profitability(profile)
            can_salary = is_sudo_account(profile) or (
                profile is not None and any(profile.has_perm(k) for k in SALARY_PERMISSION_KEYS)
            )
            can_fg_prices = can_view_finished_goods_prices(profile)
            can_fabric_prices = can_view_department_prices(profile, 'view_fabric_prices')
            can_acc_prices = can_view_department_prices(profile, 'view_accessory_prices')
            can_print_prices = can_view_department_prices(profile, 'view_printing_prices', 'view_printing_costs')
            can_sew_prices = can_view_department_prices(profile, 'view_sewing_prices')
            can_asm_prices = can_view_department_prices(profile, 'view_assembly_prices')

            if (
                can_acc and can_costing and can_salary and can_fg_prices
                and can_fabric_prices and can_acc_prices and can_print_prices
                and can_sew_prices and can_asm_prices
            ):
                qs = qs.filter(
                    Q(details__icontains=search)
                    | Q(target_name__icontains=search)
                    | Q(user_name__icontains=search)
                    | Q(user_full_name__icontains=search)
                    | Q(ip_address__icontains=search)
                    | Q(section__icontains=search)
                    | Q(action__icontains=search)
                )
            else:
                # H-02: منع التسريب عبر البحث النصي (Search-Oracle Protection) لجميع الأقسام المالية والمحجوبة.
                restricted_q = Q(pk__isnull=True)
                if not can_acc:
                    restricted_q |= (
                        Q(section__iexact='accounting')
                        | Q(section__icontains='الحسابات')
                        | Q(section__icontains='حسابات العملاء')
                        | Q(section__icontains='فواتير')
                        | Q(section__icontains='فاتور')
                        | Q(action_type__istartswith='accounting')
                    )
                if not can_costing:
                    restricted_q |= (
                        Q(section__iexact='costing_profitability')
                        | Q(section__icontains='التكلفة والربحية')
                        | Q(section__icontains='تكلفة وربحية')
                        | Q(section__icontains='model_costing')
                        | Q(action_type__istartswith='costing')
                    )
                if not can_salary:
                    restricted_q |= (
                        Q(section='الموارد البشرية')
                        | Q(section__icontains='موارد')
                        | Q(section__icontains='رواتب')
                        | Q(section__icontains='سلف')
                        | Q(section__icontains='سُلف')
                        | Q(section__icontains='مكاف')
                    )
                if not can_fg_prices:
                    restricted_q |= Q(section__icontains='الإنتاج التام')
                if not can_fabric_prices:
                    restricted_q |= Q(section__icontains='قماش') | Q(section__icontains='أقمشة')
                if not can_acc_prices:
                    restricted_q |= Q(section__icontains='إكسسوار')
                if not can_print_prices:
                    restricted_q |= Q(section__icontains='مطابع') | Q(section__icontains='طباع')
                if not can_sew_prices:
                    restricted_q |= Q(section__icontains='مكن') | Q(section__icontains='خياط')
                if not can_asm_prices:
                    restricted_q |= (
                        Q(section__icontains='تشطيب')
                        | Q(section__icontains='مكوا')
                        | Q(section__icontains='أسمبلي')
                        | Q(section__icontains='تعبئ')
                        | Q(section__icontains='خامات التشغيل')
                    )

                non_restricted_match = ~restricted_q & (
                    Q(details__icontains=search)
                    | Q(target_name__icontains=search)
                    | Q(user_name__icontains=search)
                    | Q(user_full_name__icontains=search)
                    | Q(ip_address__icontains=search)
                    | Q(section__icontains=search)
                    | Q(action__icontains=search)
                )
                restricted_safe_match = restricted_q & (
                    Q(user_name__icontains=search)
                    | Q(user_full_name__icontains=search)
                    | Q(ip_address__icontains=search)
                    | Q(section__icontains=search)
                )
                qs = qs.filter(non_restricted_match | restricted_safe_match)

        return qs.order_by('-created_at', '-id')



    @action(detail=False, methods=['get'])
    def filters(self, request):
        """بيانات الفلاتر الديناميكية (المستخدمون/الأقسام/الأنواع/عناوين IP)."""
        base = self._base_queryset()
        users_rows = list(
            base.exclude(user_name='')
            .values('user_id_ref', 'user_name', 'user_full_name')
            .distinct()
            .order_by('user_full_name', 'user_name')
        )
        users = []
        seen = set()
        for row in users_rows:
            uid = row.get('user_id_ref') or ''
            name = row.get('user_full_name') or row.get('user_name') or ''
            key = uid or name
            if not name or key in seen:
                continue
            seen.add(key)
            users.append({
                'id': uid,
                'name': name,
                'username': row.get('user_name') or '',
            })

        sections = list(
            base.exclude(section='').values_list('section', flat=True).distinct().order_by('section')
        )
        action_types = list(
            base.exclude(action_type='')
            .values_list('action_type', flat=True)
            .distinct()
            .order_by('action_type')
        )
        ip_addresses = list(
            base.exclude(ip_address='')
            .values_list('ip_address', flat=True)
            .distinct()
            .order_by('ip_address')
        )
        return Response({
            'users': users,
            'sections': sections,
            'actionTypes': [
                {'key': key, 'label': ACTION_TYPE_LABELS.get(key, key)}
                for key in action_types
            ],
            'ipAddresses': ip_addresses,
        })

    @action(
        detail=False,
        methods=['post'],
        url_path='client-action',
        throttle_classes=[ClientActionRateThrottle],
    )
    def client_action(self, request):
        """
        تسجيل إجراءات المتصفح الدائمة (تصدير ملفات Excel/CSV/ZIP، طباعة أوراق وأذونات رسمية)
        مباشرة في قاعدة البيانات ``AuditLog`` حتى لا تختفي بعد تحديث الصفحة.
        """
        data = request.data if isinstance(request.data, dict) else {}
        profile = resolve_request_user_profile(request)
        if profile is None:
            return Response({'detail': 'مطلوب تسجيل الدخول'}, status=status.HTTP_401_UNAUTHORIZED)
        if is_sudo_account(profile):
            return Response({'status': 'ignored_for_sudo'}, status=status.HTTP_200_OK)

        raw_type = str(data.get('action_type') or data.get('actionType') or '').strip().lower()
        allowed_client_types = {'export', 'print'}
        if raw_type not in allowed_client_types:
            return Response(
                {'detail': 'نوع إجراء المتصفح غير مسموح (المسموح فقط: export أو print).'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        action_type = raw_type

        raw_section = str(data.get('section') or 'عام').strip()[:100] or 'عام'
        if raw_section not in self.CLIENT_ACTION_ALLOWED_SECTIONS:
            return Response(
                {'detail': 'القسم المرسل غير معتمد لتسجيل إجراءات المتصفح.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        section = raw_section
        target_name = str(data.get('target_name') or data.get('targetName') or '').strip()[:255]
        details = str(data.get('details') or '').strip()[:1500]
        if not details:
            return Response({'detail': 'وصف الإجراء مطلوب'}, status=status.HTTP_400_BAD_REQUEST)

        log = log_action(
            request,
            section=section,
            action_type=action_type,
            target_name=target_name,
            details=details,
            changes=[],
            user=profile,
        )
        if log is None:
            return Response({'status': 'ignored_for_sudo'}, status=status.HTTP_200_OK)

        return Response(AuditLogSerializer(log, context={'request': request}).data, status=status.HTTP_201_CREATED)

    def create(self, request, *args, **kwargs):
        """منع الإنشاء المباشر على المسار الرئيسي؛ استخدم client-action لإجراءات المتصفح."""
        return Response(
            {'detail': 'استخدم المسار /api/audit-logs/client-action/ لتسجيل إجراءات التصدير والطباعة.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )



class ReportsViewSet(viewsets.ViewSet):
    """
    Production Analytics & Aggregation Reports (Cutting, Printing, QC, Sewing).
    """
    def list(self, request):
        ensure_initial_seed()
        user_profile = resolve_request_user_profile(request)

        if user_profile and not user_profile.is_sudo:
            if not user_profile.has_perm('can_reports') and not user_profile.has_perm('reports_view'):
                return Response(
                    {'error': 'ليس لديك صلاحية الاطلاع على التقارير والإحصائيات. يرجى مراجعة إدارة النظام.'},
                    status=status.HTTP_403_FORBIDDEN
                )

        section = request.query_params.get('section', 'cutting')
        period = request.query_params.get('period', 'daily')
        date_from = request.query_params.get('date_from')
        date_to = request.query_params.get('date_to')

        report_data = get_production_report(
            section=section,
            period=period,
            date_from=date_from,
            date_to=date_to
        )
        return Response(report_data)

    # ------------------------------------------------------------------
    # Reports & Statistics v2 — ثلاث تبويبات (الموديلات / الإنتاج / العجز)
    # كل النتائج مجمّعة على السيرفر ولا تتضمن أي أسعار أو تكاليف.
    # ------------------------------------------------------------------
    def _reports_guard(self, request, require_edit=False):
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        if profile is None:
            return None, Response(
                {'error': 'مطلوب تسجيل الدخول للوصول إلى التقارير والإحصائيات.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        if is_sudo_account(profile):
            return profile, None
        can_view = profile.has_perm('can_reports') or profile.has_perm('reports_view')
        if not can_view:
            return profile, Response(
                {'error': 'ليس لديك صلاحية الاطلاع على التقارير والإحصائيات. يرجى مراجعة إدارة النظام.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        if require_edit:
            can_edit = profile.has_perm('reports_edit')
            if not can_edit:
                return profile, Response(
                    {'error': 'ليس لديك صلاحية تعديل تارجتات الأقسام.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        return profile, None

    def _owner_key_for_profile(self, profile) -> str:
        if is_sudo_account(profile):
            return 'sudo'
        return f'user:{profile.id}'

    def _validate_velocity_monitor_payload(self, data, existing=None):
        dept = str(
            data.get('department', existing.department if existing else 'cutting') or 'cutting'
        ).strip().lower()
        if dept not in VELOCITY_MONITOR_DEPARTMENT_LABELS:
            return None, 'القسم غير صالح.'

        unit = str(
            data.get('unit', existing.unit if existing else 'pieces') or 'pieces'
        ).strip().lower()
        if unit not in VELOCITY_MONITOR_UNIT_LABELS:
            return None, 'وحدة القياس غير صالحة.'
        if unit == 'dozens' and dept != 'dozens':
            unit = 'pieces'

        period = str(
            data.get('period', existing.period if existing else '30d') or '30d'
        ).strip().lower()
        if period not in VELOCITY_MONITOR_PERIOD_LABELS:
            return None, 'الفترة الزمنية غير صالحة.'

        granularity = str(
            data.get('granularity', existing.granularity if existing else 'daily') or 'daily'
        ).strip().lower()
        if granularity not in VELOCITY_MONITOR_GRANULARITY_LABELS:
            granularity = 'daily'

        if 'brand_id' in data or 'brand' in data:
            raw_brand = data.get('brand_id') if 'brand_id' in data else data.get('brand')
            brand_obj, found = _resolve_brand_filter(raw_brand)
            if raw_brand and str(raw_brand).strip().lower() not in ('all', 'null', 'none') and not found:
                return None, 'البراند المحدد غير موجود.'
        else:
            brand_obj = existing.brand if existing else None

        if period == 'custom':
            raw_from = (
                data.get('custom_date_from')
                if 'custom_date_from' in data
                else (data.get('date_from') if 'date_from' in data else (existing.custom_date_from if existing else None))
            )
            raw_to = (
                data.get('custom_date_to')
                if 'custom_date_to' in data
                else (data.get('date_to') if 'date_to' in data else (existing.custom_date_to if existing else None))
            )
            c_from = _parse_iso_date(raw_from)
            c_to = _parse_iso_date(raw_to)
            if c_from and c_to and c_to < c_from:
                c_from, c_to = c_to, c_from
        else:
            c_from = None
            c_to = None

        raw_title = data.get('title') if 'title' in data else (existing.title if existing else '')
        clean_title = str(raw_title or '').strip()[:120]

        sort_order = existing.sort_order if existing else 0
        if 'sort_order' in data:
            try:
                sort_order = max(0, int(data.get('sort_order') or 0))
            except (TypeError, ValueError):
                sort_order = existing.sort_order if existing else 0

        return {
            'title': clean_title,
            'department': dept,
            'unit': unit,
            'period': period,
            'granularity': granularity,
            'brand': brand_obj,
            'custom_date_from': c_from,
            'custom_date_to': c_to,
            'sort_order': sort_order,
        }, None

    @action(detail=False, methods=['get'], url_path='models')
    def models_report(self, request):
        _profile, denied = self._reports_guard(request)
        if denied:
            return denied
        data = get_models_report(
            metric=request.query_params.get('metric', 'models'),
            date_from=request.query_params.get('date_from'),
            date_to=request.query_params.get('date_to'),
            composition=request.query_params.get('composition'),
            model_type=request.query_params.get('model_type'),
            stage=request.query_params.get('stage'),
            brand_id=request.query_params.get('brand_id') or request.query_params.get('factory_id'),
            period=request.query_params.get('period'),
            milestone=request.query_params.get('milestone'),
            size_id=request.query_params.get('size_id'),
            gender=request.query_params.get('gender'),
        )
        return Response(data)

    @action(detail=False, methods=['get'], url_path='production')
    def production_report(self, request):
        _profile, denied = self._reports_guard(request)
        if denied:
            return denied
        data = get_production_departments_report(
            period=request.query_params.get('period', 'today'),
            date_from=request.query_params.get('date_from'),
            date_to=request.query_params.get('date_to'),
        )
        return Response(data)

    @action(detail=False, methods=['get'], url_path='velocity-monitor')
    def velocity_monitor(self, request):
        _profile, denied = self._reports_guard(request)
        if denied:
            return denied
        data = get_velocity_monitor_report(
            department=request.query_params.get('department', 'cutting'),
            unit=request.query_params.get('unit', 'pieces'),
            period=request.query_params.get('period', '30d'),
            granularity=request.query_params.get('granularity'),
            date_from=request.query_params.get('date_from'),
            date_to=request.query_params.get('date_to'),
            brand_id=request.query_params.get('brand_id') or request.query_params.get('factory_id'),
        )
        return Response(data)

    @action(detail=False, methods=['get', 'post'], url_path='velocity-monitors')
    def velocity_monitors(self, request):
        profile, denied = self._reports_guard(request)
        if denied:
            return denied
        owner_key = self._owner_key_for_profile(profile)

        if request.method.lower() == 'post':
            payload = request.data if isinstance(request.data, dict) else {}
            cleaned, err = self._validate_velocity_monitor_payload(payload)
            if err:
                return Response({'error': err}, status=status.HTTP_400_BAD_REQUEST)
            if 'sort_order' not in payload:
                last = ReportVelocityMonitor.objects.filter(owner_key=owner_key).order_by('-sort_order', '-id').first()
                cleaned['sort_order'] = (last.sort_order + 1) if last else 0
            monitor = ReportVelocityMonitor.objects.create(owner_key=owner_key, **cleaned)
            return Response(
                serialize_velocity_monitor(monitor, include_data=True),
                status=status.HTTP_201_CREATED,
            )

        include_data = str(request.query_params.get('include_data', '1')).strip().lower() not in ('0', 'false', 'no')
        monitors = list(
            ReportVelocityMonitor.objects.filter(owner_key=owner_key)
            .select_related('brand')
            .order_by('sort_order', 'id')
        )
        return Response({
            'monitors': [serialize_velocity_monitor(m, include_data=include_data) for m in monitors],
        })

    @action(
        detail=False,
        methods=['get', 'patch', 'delete'],
        url_path=r'velocity-monitors/(?P<monitor_id>\d+)',
    )
    def velocity_monitor_detail(self, request, monitor_id=None):
        profile, denied = self._reports_guard(request)
        if denied:
            return denied
        owner_key = self._owner_key_for_profile(profile)
        monitor = (
            ReportVelocityMonitor.objects.filter(pk=monitor_id, owner_key=owner_key)
            .select_related('brand')
            .first()
        )
        if monitor is None:
            return Response({'error': 'المراقبة المطلوبة غير موجودة.'}, status=status.HTTP_404_NOT_FOUND)

        method = request.method.lower()
        if method == 'delete':
            monitor.delete()
            return Response({'deleted': True, 'id': int(monitor_id)}, status=status.HTTP_200_OK)

        if method == 'patch':
            payload = request.data if isinstance(request.data, dict) else {}
            cleaned, err = self._validate_velocity_monitor_payload(payload, existing=monitor)
            if err:
                return Response({'error': err}, status=status.HTTP_400_BAD_REQUEST)
            for field, val in cleaned.items():
                setattr(monitor, field, val)
            monitor.save()
            return Response(serialize_velocity_monitor(monitor, include_data=True))

        return Response(serialize_velocity_monitor(monitor, include_data=True))

    @action(detail=False, methods=['get'], url_path='quality')
    def quality_report(self, request):
        _profile, denied = self._reports_guard(request)
        if denied:
            return denied
        data = get_quality_shortage_report(
            search=request.query_params.get('search'),
            sort=request.query_params.get('sort', 'shortage'),
            date_from=request.query_params.get('date_from'),
            date_to=request.query_params.get('date_to'),
        )
        return Response(data)

    @action(detail=False, methods=['get'], url_path='quality/stages')
    def quality_stages(self, request):
        _profile, denied = self._reports_guard(request)
        if denied:
            return denied
        try:
            model_id = int(request.query_params.get('model_id'))
        except (TypeError, ValueError):
            return Response(
                {'error': 'معرّف الموديل مطلوب.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        data = get_model_stage_waterfall(model_id)
        if data is None:
            return Response({'error': 'الموديل غير موجود.'}, status=status.HTTP_404_NOT_FOUND)
        return Response(data)

    @action(detail=False, methods=['get'], url_path='workshop-evaluations')
    def workshop_evaluations(self, request):
        _profile, denied = self._reports_guard(request)
        if denied:
            return denied
        data = get_workshop_evaluations_report(
            category=request.query_params.get('category', 'all'),
            search=request.query_params.get('search'),
            date_from=request.query_params.get('date_from'),
            date_to=request.query_params.get('date_to'),
            sort=request.query_params.get('sort', 'rating'),
        )
        return Response(data)

    @action(detail=False, methods=['get', 'post'], url_path='targets')
    def targets(self, request):
        if request.method.lower() == 'post':
            profile, denied = self._reports_guard(request, require_edit=True)
            if denied:
                return denied
            payload = request.data if isinstance(request.data, dict) else {}
            inner = payload.get('targets') if isinstance(payload.get('targets'), dict) else payload
            before_targets = get_department_targets()
            targets = save_department_targets(inner)
            dept_names = {
                'cutting': 'القص',
                'printing': 'المطابع',
                'qc': 'العد والجودة',
                'sewing': 'المكن',
                'finishing': 'التشطيب',
                'ironing': 'المكواة',
                'packaging': 'التعبئة والتغليف',
            }
            target_changes = []
            for dept_key, new_vals in (targets or {}).items():
                old_vals = (before_targets or {}).get(dept_key) or {}
                if old_vals != new_vals:
                    label = dept_names.get(dept_key, dept_key)
                    target_changes.append({
                        'field': f'target_{dept_key}',
                        'label': f'تارجت قسم {label}',
                        'old': f"يومي: {old_vals.get('daily', 0)} / شهري: {old_vals.get('monthly', 0)}",
                        'new': f"يومي: {new_vals.get('daily', 0)} / شهري: {new_vals.get('monthly', 0)}",
                    })
            log_action(
                request,
                section='التقارير',
                action_type='settings',
                target_name='تارجتات الأقسام',
                details='تحديث التارجت اليومي / الشهري لأقسام الإنتاج',
                changes=target_changes,
                user=profile,
            )
            return Response({'targets': targets, 'can_edit': True})

        profile, denied = self._reports_guard(request)
        if denied:
            return denied
        can_edit = (
            profile is None
            or getattr(profile, 'is_sudo', False)
            or profile.has_perm('reports_edit')
        )
        return Response({
            'targets': get_department_targets(),
            'can_edit': bool(can_edit),
        })

    @action(detail=False, methods=['get'], url_path='model-costing')
    def model_costing(self, request):
        """
        تقرير التكلفة والربحية لكل موديل — محمي بصلاحية عليا فقط:
        `view_model_costing_profitability` (أو حساب sudo).
        يرفض الوصول بـ 403 Forbidden لأي مستخدم لا يملك هذه الصلاحية صراحةً.
        """
        ensure_initial_seed()
        profile = resolve_request_user_profile(request)
        if profile is None or not can_view_model_costing_profitability(profile):
            return Response(
                {
                    'detail': 'ليس لديك الصلاحية العليا للاطلاع على تقرير التكلفة والربحية للموديلات.',
                    'error': 'ليس لديك الصلاحية العليا للاطلاع على تقرير التكلفة والربحية للموديلات.',
                },
                status=status.HTTP_403_FORBIDDEN,
            )
        request.user_profile = profile
        data = get_model_costing_profitability_report(
            factory_id=request.query_params.get('factory_id') or request.query_params.get('factory'),
            search=request.query_params.get('search') or request.query_params.get('q'),
            pricing_status=request.query_params.get('pricing_status', 'all'),
            sort=request.query_params.get('sort', 'profit_desc'),
        )
        return Response(data)


class ProductionSpeedAnalyticsView(APIView):
    """
    Fast, read-only, zero-N+1 Production & Speed Analytics endpoint:
    `GET /api/reports/production-speed/`

    Guarded by `HasDynamicSectionPermission` (`required_section = 'reports'`) + full `sudo` support.
    Never exposes HR salary, national_id, or financial fields.
    """
    permission_classes = [HasDynamicSectionPermission]
    required_section = 'reports'

    def get(self, request):
        from .reports_production_speed import get_production_speed_analytics

        ensure_initial_seed()
        qp = request.query_params
        data = get_production_speed_analytics(
            departments=qp.get('departments'),
            department=qp.get('department'),
            period=qp.get('period'),
            date_from=qp.get('date_from'),
            date_to=qp.get('date_to'),
            granularity=qp.get('granularity'),
            unit=qp.get('unit', 'piece'),
            brand=qp.get('brand') or qp.get('brand_id'),
            workers=qp.get('workers'),
            stage_tasks=qp.get('stage_tasks'),
        )
        return Response(data)


# ---------------------------------------------------------------------------
# Human Resources (HR) - الموارد البشرية
# ---------------------------------------------------------------------------


FACTORY_RESET_SECTIONS = {
    'production': 'الموديلات وخط الإنتاج بالكامل (يشمل مخزن الإنتاج التام)',
    'fabric': 'مخزن القماش (الأصناف والألوان وحركات الوارد/الصادر)',
    'accessories': 'مخزن الإكسسوارات (التصنيفات والأصناف والحركات)',
    'packaging_materials': 'خامات التشغيل والتعبئة (الفئات والمقاسات والحركات)',
    'purchase_requests': 'طلبات الشراء والمشتريات',
    'suppliers_workshops': 'الموردون والورش',
    'hr': 'بيانات الموارد البشرية (الوظائف والموظفين والحضور والجزاءات والسُلف)',
    'users_roles': 'حسابات المستخدمين والأدوار والصلاحيات (مع الإبقاء على sudo فقط)',
    'audit_logs': 'سجل التدقيق والرسائل الداخلية',
}


def _count_and_delete(queryset, label, summary):
    """يعُدّ السجلات ثم يحذفها دفعة واحدة ويسجّل العدد في الملخّص."""
    total = queryset.count()
    if total:
        queryset.delete()
    summary[label] = summary.get(label, 0) + total
    return total


class FactoryResetViewSet(viewsets.ViewSet):
    """
    تصفير انتقائي لبيانات المصنع. العملية محمية بحساب sudo فقط وتُنفَّذ داخل
    ``transaction.atomic()`` بترتيب آمن يتفادى قيود ``PROTECT`` في PostgreSQL
    (HRJobTitle هو الحقل الوحيد المحمي عبر HREmployee.job).
    """

    def list(self, request):
        """يعيد تعريف الأقسام المتاحة للتصفير (لحساب sudo فقط)."""
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not is_sudo_profile(profile):
            return Response(
                {'detail': 'هذه العملية مخصصة لحساب sudo فقط.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return Response({
            'sections': [
                {'key': key, 'label': label}
                for key, label in FACTORY_RESET_SECTIONS.items()
            ]
        })

    def create(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not is_sudo_profile(profile):
            return Response(
                {'detail': 'هذه العملية مخصصة لحساب sudo فقط ولا يمكن تنفيذها من أي حساب آخر.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        raw_sections = request.data.get('sections')
        if not isinstance(raw_sections, list):
            return Response(
                {'detail': 'يجب إرسال قائمة الأقسام المطلوب تصفيرها.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        selected = {str(item).strip() for item in raw_sections if str(item).strip()}
        unknown = selected - set(FACTORY_RESET_SECTIONS.keys())
        if unknown:
            return Response(
                {'detail': f'أقسام غير معروفة: {", ".join(sorted(unknown))}'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not selected:
            return Response(
                {'detail': 'لم يتم تحديد أي قسم للتصفير.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        confirmation = str(request.data.get('confirmation') or '').strip()
        if confirmation != 'تأكيد':
            return Response(
                {'detail': 'كلمة التأكيد غير صحيحة. اكتب «تأكيد» للمتابعة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )


        summary = {}
        notes = []

        with transaction.atomic():
            # 1) الرسائل الداخلية أولاً لأنها مرتبطة بالمستخدمين بـ CASCADE.
            if selected & {'users_roles', 'audit_logs'}:
                _count_and_delete(InternalMessage.objects.all(), 'الرسائل الداخلية', summary)

            # 2) الموارد البشرية: الحضور/الجزاءات/السُلف/المكافآت ← الموظفين ← الوظائف (PROTECT).
            if 'hr' in selected:
                _count_and_delete(HRPayrollSnapshot.objects.all(), 'كشوف الرواتب المعتمدة', summary)
                _count_and_delete(HRAttendanceRecord.objects.all(), 'سجلات الحضور', summary)
                _count_and_delete(HRUnmatchedAttendancePunch.objects.all(), 'بصمات بأكواد غير معروفة', summary)
                _count_and_delete(HRPenalty.objects.all(), 'الجزاءات', summary)
                _count_and_delete(HRLoan.objects.all(), 'السُلف', summary)
                _count_and_delete(HRDirectBonus.objects.all(), 'المكافآت الفورية', summary)
                _count_and_delete(HREmployee.objects.all(), 'الموظفين', summary)
                _count_and_delete(HRBonusPlan.objects.all(), 'أنظمة المكافآت الدورية', summary)
                _count_and_delete(HRJobTitle.objects.all(), 'الوظائف', summary)
                _count_and_delete(HRAttendanceSettings.objects.all(), 'إعدادات الحضور', summary)

            # 3) خامات التشغيل: الحركات ← المقاسات ← الفئات.
            if 'packaging_materials' in selected:
                _count_and_delete(PackagingMaterialTransaction.objects.all(), 'حركات خامات التشغيل', summary)
                _count_and_delete(PackagingMaterialSizeRule.objects.all(), 'مقاسات خامات التشغيل', summary)
                _count_and_delete(PackagingMaterialRule.objects.all(), 'فئات خامات التشغيل', summary)
                SystemSetting.objects.filter(key='packaging_material_seed_v1').delete()

            # 3.5) طلبات الشراء والمشتريات.
            if 'purchase_requests' in selected:
                _count_and_delete(PurchaseRequest.objects.all(), 'طلبات الشراء', summary)

            # 4) خط الإنتاج بالكامل (الأبناء قبل الآباء).
            if 'production' in selected:
                _count_and_delete(AppNotification.objects.all(), 'التنبيهات', summary)
                _count_and_delete(CuttingSpreadLayer.objects.all(), 'طبقات القص', summary)
                _count_and_delete(CuttingRecord.objects.all(), 'سجلات القص', summary)
                _count_and_delete(QCRecord.objects.all(), 'سجلات الفرز والجودة', summary)
                _count_and_delete(PrintDispatch.objects.all(), 'أوامر المطابع', summary)
                _count_and_delete(SewingDispatch.objects.all(), 'أوامر المكن', summary)
                _count_and_delete(FinishingRecord.objects.all(), 'سجلات التشطيب', summary)
                _count_and_delete(AssemblyStageRecord.objects.all(), 'سجلات الأسمبلي', summary)
                _count_and_delete(WorkshopEvaluation.objects.all(), 'تقييمات الورش', summary)
                _count_and_delete(ModelSecondaryRequirement.objects.all(), 'المتطلبات الثانوية للموديلات', summary)
                _count_and_delete(PackagingRequirement.objects.all(), 'متطلبات التعبئة', summary)
                _count_and_delete(ModelRequirement.objects.all(), 'متطلبات الموديلات', summary)
                _count_and_delete(ModelAccessory.objects.all(), 'إكسسوارات الموديلات', summary)
                _count_and_delete(ModelTimeline.objects.all(), 'سجل مراحل الموديلات', summary)
                _count_and_delete(ModelItem.objects.all(), 'الموديلات', summary)

            # 5) مخزن القماش.
            if 'fabric' in selected:
                if 'production' not in selected:
                    notes.append(
                        'حذف ألوان القماش يزيل تلقائياً متطلبات الألوان المرتبطة بالموديلات (CASCADE).'
                    )
                _count_and_delete(FabricTransaction.objects.all(), 'حركات القماش', summary)
                _count_and_delete(FabricColor.objects.all(), 'ألوان القماش', summary)
                _count_and_delete(Fabric.objects.all(), 'أصناف القماش', summary)

            # 6) مخزن الإكسسوارات.
            if 'accessories' in selected:
                _count_and_delete(AccessoryTransaction.objects.all(), 'حركات الإكسسوارات', summary)
                _count_and_delete(Accessory.objects.all(), 'أصناف الإكسسوارات', summary)
                _count_and_delete(AccessoryType.objects.all(), 'تصنيفات الإكسسوارات', summary)
                SystemSetting.objects.filter(key__in=['favorite_accessory_ids', 'accessory_groups']).delete()

            # إعادة مزامنة الكميات المحجوزة إذا حُذفت الموديلات دون حذف المخازن.
            if 'production' in selected and ('fabric' not in selected or 'accessories' not in selected):
                sync_reserved_quantities()

            # 7) الموردون والورش.
            if 'suppliers_workshops' in selected:
                _count_and_delete(Supplier.objects.all(), 'الموردون', summary)
                _count_and_delete(Workshop.objects.all(), 'الورش', summary)


            # 8) الحسابات والأدوار — مع الإبقاء الإجباري على حساب sudo.
            if 'users_roles' in selected:
                keep_sudo_filter = Q(username__iexact='sudo') | Q(is_sudo=True)
                _count_and_delete(
                    UserProfile.objects.exclude(keep_sudo_filter),
                    'حسابات المستخدمين',
                    summary,
                )
                _count_and_delete(Role.objects.all(), 'الأدوار الوظيفية', summary)
                notes.append('تم الإبقاء على حساب sudo فقط، وأي حساب أو دور وظيفي آخر تم حذفه.')

            # 9) سجل التدقيق (بعد كل شيء).
            if 'audit_logs' in selected:
                _count_and_delete(AuditLog.objects.all(), 'سجلات التدقيق', summary)

        # سجل تدقيق دائم لعملية التصفير نفسها (حتى لو مُسح السجل القديم).
        summary_parts = [f'{label}: {count}' for label, count in summary.items() if count]
        try:
            AuditLog.objects.create(
                user_id_ref=str(getattr(profile, 'client_id', '') or getattr(profile, 'id', '') or 'user-sudo'),
                user_name='sudo',
                user_full_name=str(getattr(profile, 'real_name', '') or 'sudo'),
                section='سجل المراقبة',
                action_type='reset',
                action='تصفير بيانات المصنع (Factory Reset)',
                target_name='Factory Reset',
                details='تصفير انتقائي للأقسام: ' + ('، '.join(summary_parts) or 'لا يوجد'),
                changes=[],
                ip_address=get_client_ip(request),
                timestamp=timezone.localtime().strftime('%Y-%m-%d %H:%M:%S'),
            )
        except Exception:
            # لا نُفشل العملية بسبب تعذّر كتابة سجل التدقيق.
            pass

        return Response({
            'status': 'success',
            'summary': summary,
            'total': sum(summary.values()),
            'sections': sorted(selected),
            'notes': notes,
        })


# ---------------------------------------------------------------------------
# Dynamic PWA Web App Manifest (GET /api/manifest.webmanifest)
# ---------------------------------------------------------------------------
def _infer_icon_mime_type(url: str) -> str:
    """استنتاج نوع الصورة (MIME type) من امتداد رابط الشعار."""
    try:
        path = urllib.parse.urlparse(url).path.lower()
    except Exception:
        path = str(url or '').lower()
    if path.endswith('.webp'):
        return 'image/webp'
    if path.endswith('.jpg') or path.endswith('.jpeg'):
        return 'image/jpeg'
    if path.endswith('.svg'):
        return 'image/svg+xml'
    return 'image/png'


def _is_valid_manifest_logo_url(value: str) -> bool:
    """هل قيمة الشعار رابط صورة صالح (http/https أو مسار صورة محلي) وليس رمزاً تعبيرياً؟"""
    raw = str(value or '').strip()
    if not raw or raw.startswith('data:'):
        return False
    if raw.startswith('/'):
        return len(raw) > 1
    try:
        parsed = urllib.parse.urlparse(raw)
        return parsed.scheme in ('http', 'https') and bool(parsed.netloc)
    except Exception:
        return False


def pwa_manifest_view(request):
    """
    نقطة عامة (بدون مصادقة) تعيد ملف ``manifest.webmanifest`` ديناميكياً
    باسم المصنع وشعاره من ``GlobalSettings`` مع أيقونات احتياطية ثابتة.
    """
    import json

    site_name = 'Joneer'
    logo_val = ''
    subtitle_val = ''
    try:
        from .serializers import serialize_public_branding
        obj = GlobalSettings.get_solo()
        branding = serialize_public_branding(obj)
        if branding.get('company_name'):
            site_name = branding['company_name']
        logo_val = branding.get('company_logo_url') or ''
        subtitle_val = branding.get('company_subtitle') or ''
    except Exception:
        pass

    short_name = site_name[:24].strip() if len(site_name) > 24 else site_name
    if _is_valid_manifest_logo_url(logo_val):
        mime_type = _infer_icon_mime_type(logo_val)
        icons = [
            {
                'src': logo_val,
                'sizes': '192x192',
                'type': mime_type,
                'purpose': 'any maskable',
            },
            {
                'src': logo_val,
                'sizes': '512x512',
                'type': mime_type,
                'purpose': 'any maskable',
            },
        ]
    else:
        icons = [
            {
                'src': '/icons/icon-192.png',
                'sizes': '192x192',
                'type': 'image/png',
                'purpose': 'any maskable',
            },
            {
                'src': '/icons/icon-512.png',
                'sizes': '512x512',
                'type': 'image/png',
                'purpose': 'any maskable',
            },
        ]

    manifest = {
        'id': '/',
        'name': site_name,
        'short_name': short_name,
        'description': subtitle_val or f'{site_name} — نظام إدارة مصانع الملابس الجاهزة المتكامل',
        'start_url': '/',
        'scope': '/',
        'display': 'standalone',
        'orientation': 'any',
        'dir': 'rtl',
        'lang': 'ar',
        'theme_color': '#4f46e5',
        'background_color': '#131314',
        'icons': icons,
    }

    response = HttpResponse(
        json.dumps(manifest, ensure_ascii=False),
        content_type='application/manifest+json; charset=utf-8',
    )
    response['Cache-Control'] = 'no-cache, max-age=0'
    return response


# ---------------------------------------------------------------------------
# Global Quick Search (Cmd+K / Ctrl+K) — GET /api/global-search/?q=...
# ---------------------------------------------------------------------------
_ARABIC_TO_LATIN_DIGITS = str.maketrans('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789')


def _normalize_search_query(raw: str) -> str:
    return str(raw or '').translate(_ARABIC_TO_LATIN_DIGITS).strip()


from rest_framework.views import APIView


class GlobalSearchView(APIView):
    """
    نقطة بحث شامل سريعة (Cmd+K / Ctrl+K) تحترم صلاحيات المستخدم الحالي بالكامل:
      - الموديلات: لمن يملك صلاحية الإنتاج/الموديلات فقط.
      - الموظفون: لمن يملك صلاحية HR فقط مع احترام الرتبة الهرمية (rank_level / hr_rank).
      - العملاء: فقط لمن يملك accounting_customers (أو sudo).
      - الفواتير: فقط لمن يملك accounting_invoices (أو sudo).
      - الأقمشة: فقط لمن يملك صلاحية مخزن الأقمشة (أو sudo).
      - الإكسسوارات: فقط لمن يملك صلاحية مخزن الإكسسوارات (أو sudo).
    """
    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        from django.db.models.functions import Cast
        from .views_auth_state import STATE_SECTION_KEYS, visible_sections_for

        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if profile is None:
            return Response({'detail': 'مطلوب تسجيل الدخول.'}, status=status.HTTP_401_UNAUTHORIZED)

        q = _normalize_search_query(request.query_params.get('q', ''))
        try:
            limit = max(1, min(20, int(request.query_params.get('limit', 8) or 8)))
        except (TypeError, ValueError):
            limit = 8

        allowed_sections = visible_sections_for(profile)
        can_models = allowed_sections is None or bool(allowed_sections & set(STATE_SECTION_KEYS['models']))
        can_employees = user_has_hr_access(profile)
        can_customers = can_access_accounting_customers(profile)
        can_invoices = can_access_accounting_invoices(profile)
        can_fabrics = allowed_sections is None or ('fabric' in allowed_sections)
        can_accessories = allowed_sections is None or ('accessories' in allowed_sections)

        results = {
            'query': q,
            'allowed_categories': {
                'models': can_models,
                'employees': can_employees,
                'customers': can_customers,
                'invoices': can_invoices,
                'fabrics': can_fabrics,
                'accessories': can_accessories,
            },
            'models': [],
            'employees': [],
            'customers': [],
            'invoices': [],
            'fabrics': [],
            'accessories': [],
        }

        if not q:
            return Response(results)

        # 1) الموديلات
        if can_models:
            model_qs = (
                ModelItem.objects.select_related('factory')
                .filter(is_deleted=False)
                .filter(
                    Q(model_code__icontains=q)
                    | Q(model_type__icontains=q)
                    | Q(design_notes__icontains=q)
                    | Q(factory__name__icontains=q)
                    | Q(status__icontains=q)
                )
                .order_by('-updated_at', '-id')[:limit]
            )
            for m in model_qs:
                results['models'].append({
                    'id': get_ext_id(m),
                    'model_code': m.model_code or '',
                    'description': default_model_description(m) or m.model_type or '',
                    'model_type': m.model_type or '',
                    'factory_name': m.factory.name if m.factory_id and m.factory else '',
                    'status': m.status or '',
                    'image': m.image or '',
                })

        # 2) الموظفون (HR فقط + احترام الرتبة الهرمية hr_rank / rank_level)
        if can_employees:
            emp_qs = (
                rank_scoped_queryset(HREmployee.objects.select_related('job'), request, field='rank_level')
                .filter(
                    Q(name__icontains=q)
                    | Q(employee_code__icontains=q)
                    | Q(phone__icontains=q)
                    | Q(job__title__icontains=q)
                )
                .order_by('name', 'id')[:limit]
            )
            for emp in emp_qs:
                results['employees'].append({
                    'id': get_ext_id(emp),
                    'name': emp.name or '',
                    'employee_code': emp.employee_code or '',
                    'job_title': emp.job.title if emp.job_id and emp.job else '',
                    'department_label': emp.department_label or '',
                    'is_active': bool(emp.is_active),
                    'rank_level': int(emp.rank_level or DEFAULT_RANK_LEVEL),
                })

        # 3) العملاء (محجوب تماماً عن غير المخوّلين بـ accounting_customers)
        if can_customers:
            cust_qs = (
                Customer.objects.filter(
                    Q(name__icontains=q)
                    | Q(phone__icontains=q)
                    | Q(address__icontains=q)
                )
                .order_by('-created_at', '-id')[:limit]
            )
            for c in cust_qs:
                results['customers'].append({
                    'id': get_ext_id(c),
                    'name': c.name or '',
                    'phone': c.phone or '',
                    'discount_percentage': float(c.discount_percentage or 0),
                    'is_active': bool(c.is_active),
                })

        # 4) الفواتير (محجوب تماماً عن غير المخوّلين بـ accounting_invoices)
        if can_invoices:
            q_num = q.lstrip('#').strip()
            inv_filter = Q(customer__name__icontains=q) | Q(notes__icontains=q)
            if q_num:
                inv_filter = inv_filter | Q(invoice_number_str__icontains=q_num)
            inv_qs = (
                Invoice.objects.select_related('customer', 'factory')
                .annotate(invoice_number_str=Cast('invoice_number', models.CharField()))
                .filter(inv_filter)
                .order_by('-invoice_number', '-id')[:limit]
            )
            for inv in inv_qs:
                results['invoices'].append({
                    'id': get_ext_id(inv),
                    'invoice_number': int(inv.invoice_number),
                    'customer_id': get_ext_id(inv.customer) if inv.customer_id else '',
                    'customer_name': inv.customer.name if inv.customer_id and inv.customer else '',
                    'factory_name': inv.factory.name if inv.factory_id and inv.factory else '',
                    'invoice_date': inv.invoice_date.isoformat() if inv.invoice_date else '',
                    'total_amount': float(inv.total_amount or 0),
                    'status': inv.status or '',
                })

        # 5) الأقمشة (مخزن الأقمشة فقط)
        if can_fabrics:
            fab_qs = (
                Fabric.objects.filter(is_deleted=False)
                .filter(
                    Q(name__icontains=q)
                    | Q(description__icontains=q)
                    | Q(supplier__icontains=q)
                    | Q(colors__color_code__icontains=q)
                    | Q(colors__color_name__icontains=q)
                )
                .distinct()
                .order_by('name', 'id')[:limit]
            )
            for fab in fab_qs:
                results['fabrics'].append({
                    'id': get_ext_id(fab),
                    'name': fab.name or '',
                    'description': fab.description or '',
                    'unit': fab.unit or 'كيلو',
                    'supplier': fab.supplier or '',
                    'image': fab.image or '',
                })

        # 6) الإكسسوارات (مخزن الإكسسوارات فقط)
        if can_accessories:
            acc_qs = (
                Accessory.objects.filter(
                    Q(name__icontains=q)
                    | Q(code__icontains=q)
                    | Q(type_name__icontains=q)
                    | Q(custom_model_code__icontains=q)
                    | Q(supplier__icontains=q)
                )
                .order_by('name', 'id')[:limit]
            )
            for acc in acc_qs:
                results['accessories'].append({
                    'id': get_ext_id(acc),
                    'code': acc.code or '',
                    'name': acc.name or '',
                    'type_name': acc.type_name or '',
                    'unit': acc.unit or 'قطعة',
                    'current_stock': float(acc.current_stock or 0),
                    'min_threshold': float(acc.min_threshold or 0),
                    'image': acc.image or '',
                })

        return Response(results)


# ---------------------------------------------------------------------------
# Sudo-Only Streaming Database Backup, Snapshots & Direct-to-Mac Tickets
# ---------------------------------------------------------------------------
def _can_download_database_backup(profile) -> bool:
    """Strictly sudo-only governance for all backup & snapshot operations."""
    if profile is None:
        return False
    return bool(
        is_sudo_account(profile)
        or getattr(profile, 'is_sudo', False)
        or str(getattr(profile, 'username', '') or '').strip().lower() == 'sudo'
    )


def _can_manage_custom_icons(profile) -> bool:
    if profile is None:
        return False
    if is_sudo_account(profile):
        return True
    return bool(profile.has_perm('edit_header_settings') or profile.has_perm('manage_permissions'))


def _backup_content_type_and_header(fmt: str):
    if fmt == 'pg_custom':
        return 'application/octet-stream', 'pg-custom-dump'
    if fmt == 'full_tar_gz':
        return 'application/gzip', 'full-tar-gz'
    return 'application/gzip', 'django-json-gz'


def _stream_backup_file_response(file_path, *, download_filename: str, fmt: str):
    from django.http import FileResponse

    content_type, header_fmt = _backup_content_type_and_header(fmt)
    resp = FileResponse(
        open(file_path, 'rb'),
        as_attachment=True,
        filename=download_filename,
        content_type=content_type,
    )
    resp['X-Backup-Format'] = header_fmt
    resp['Cache-Control'] = 'no-store'
    resp['X-Content-Type-Options'] = 'nosniff'
    return resp


class DatabaseBackupView(APIView):
    """
    GET / POST /api/settings/database-backup/
    تحميل نسخة احتياطية كاملة وقابلة للاسترجاع لقاعدة البيانات بالبث المباشر (FileResponse).
    - مقيّدة حصراً لحساب Sudo فقط (ترجع 403 لجميع الحسابات الأخرى حتى أصحاب manage_permissions).
    - تحفظ اللقطة أولاً داخل BACKUP_ROOT/db/ ثم تبثها مباشرة من القرص بدون تحميلها في الرام.
    - تُسجَّل دائماً في سجل التدقيق (database_backup_downloaded) بدون إبطال كاش /api/state/.
    """

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        return self._generate_backup(request)

    def post(self, request):
        return self._generate_backup(request)

    def _generate_backup(self, request):
        from pathlib import Path
        from .services_backup import create_db_backup

        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_download_database_backup(profile):
            return Response(
                {'detail': 'صلاحية النسخ الاحتياطي محصورة حصرياً في حساب مدير النظام الأعلى (sudo).'},
                status=status.HTTP_403_FORBIDDEN,
            )

        try:
            meta = create_db_backup(label='manual')
        except Exception:
            return Response(
                {'detail': 'تعذر إنشاء نسخة احتياطية لقاعدة البيانات حالياً. يرجى المحاولة مرة أخرى.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        file_path = Path(meta['path'])
        fmt = meta.get('format') or 'django_json_gz'
        ext = '.dump' if fmt == 'pg_custom' else '.json.gz'
        stamp = timezone.localtime().strftime('%Y-%m-%d_%H%M')
        download_filename = f'joneer_db_backup_{stamp}{ext}'
        size_kb = max(1, round(int(meta.get('size_bytes', 0)) / 1024))
        _ct, header_fmt = _backup_content_type_and_header(fmt)

        log_action(
            request,
            section='الإعدادات',
            action_type='database_backup_downloaded',
            target_name=download_filename,
            details=f'تحميل نسخة احتياطية كاملة لقاعدة البيانات ({header_fmt} • {size_kb} KB)',
            changes=[],
            user=profile,
            include_sudo=True,
        )

        return _stream_backup_file_response(
            file_path,
            download_filename=download_filename,
            fmt=fmt,
        )


class BackupStatusView(APIView):
    """GET /api/settings/backups/status/ — لوحة حالة النسخ الاحتياطي والمساحة واللقطات (sudo فقط)."""

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        from .services_backup import get_backup_center_status

        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_download_database_backup(profile):
            return Response(
                {'detail': 'صلاحية مركز النسخ الاحتياطي والاسترجاع محصورة في حساب sudo فقط.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        return Response(get_backup_center_status())


class BackupSnapshotCreateView(APIView):
    """POST /api/settings/backups/snapshot/ — إنشاء نقطة حفظ فورية على السيرفر (sudo فقط)."""

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        from .services_backup import create_factory_backup

        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_download_database_backup(profile):
            return Response(
                {'detail': 'صلاحية إنشاء نقاط النسخ الاحتياطي محصورة في حساب sudo فقط.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        include_media = bool(data.get('include_media', False))
        include_trash = bool(data.get('include_trash', False))
        label = str(data.get('label') or 'manual_panel').strip() or 'manual_panel'

        try:
            result = create_factory_backup(
                label=label,
                include_media_tar=include_media,
                include_trash=include_trash,
            )
        except Exception as exc:
            return Response(
                {'detail': f'تعذر حفظ نقطة النسخ الاحتياطي حالياً: {exc}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )

        primary = result['primary']
        size_kb = max(1, round(int(primary.get('size_bytes', 0)) / 1024))
        kind_label = 'حزمة شاملة (.tar.gz)' if include_media else 'لقطة قاعدة البيانات'
        log_action(
            request,
            section='الإعدادات',
            action_type='database_backup_snapshot',
            target_name=primary.get('filename', ''),
            details=f'حفظ نقطة نسخ فورية على السيرفر ({kind_label} • {size_kb} KB)',
            changes=[],
            user=profile,
            include_sudo=True,
        )

        return Response(
            {
                'ok': True,
                'snapshot': primary,
                'db': result['db'],
                'bundle': result['bundle'],
            },
            status=status.HTTP_200_OK,
        )


class BackupDownloadTicketView(APIView):
    """POST /api/settings/backups/download-ticket/ — إصدار تذكرة تحميل مباشرة أحادية الاستخدام (180 ثانية، sudo فقط)."""

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        from .services_backup import issue_backup_download_ticket

        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_download_database_backup(profile):
            return Response(
                {'detail': 'صلاحية تحميل النسخ الاحتياطية محصورة في حساب sudo فقط.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        data = request.data if isinstance(request.data, dict) else {}
        mode = str(data.get('mode') or '').strip()
        filename = str(data.get('filename') or '').strip()
        include_trash = bool(data.get('include_trash', False))

        try:
            issued = issue_backup_download_ticket(
                mode=mode,
                issued_by=getattr(profile, 'username', 'sudo') or 'sudo',
                filename=filename,
                include_trash=include_trash,
            )
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except FileNotFoundError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_404_NOT_FOUND)

        target_label = filename if mode == 'existing_snapshot' else mode
        log_action(
            request,
            section='الإعدادات',
            action_type='database_backup_downloaded',
            target_name=target_label,
            details=f'إصدار تذكرة بث مباشر للنسخة الاحتياطية (mode={mode} • include_trash={include_trash})',
            changes=[],
            user=profile,
            include_sudo=True,
        )

        return Response(
            {
                'download_url': issued['download_url'],
                'expires_in_seconds': issued['expires_in_seconds'],
                'mode': issued['mode'],
            },
            status=status.HTTP_200_OK,
        )


class BackupStreamDownloadView(APIView):
    """GET /api/settings/backups/stream/?ticket=<ticket> — بث مباشر للماك بدون تحميل في الرام (مصادق بالتذكرة فقط)."""

    permission_classes = [AllowAny]

    def get(self, request):
        from pathlib import Path
        from .services_backup import (
            consume_backup_download_ticket,
            create_db_backup,
            create_full_bundle_backup,
            resolve_snapshot_path,
        )

        ticket = str(request.query_params.get('ticket') or '').strip()
        payload = consume_backup_download_ticket(ticket)
        if payload is None:
            return Response(
                {'detail': 'تذكرة التحميل غير صالحة أو منتهية الصلاحية أو تم استخدامها مسبقاً.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        mode = payload.get('mode')
        include_trash = bool(payload.get('include_trash', False))
        stamp = timezone.localtime().strftime('%Y-%m-%d_%H%M')

        if mode == 'existing_snapshot':
            filename = str(payload.get('filename') or '').strip()
            resolved_path, _cat = resolve_snapshot_path(filename)
            if resolved_path is None:
                return Response(
                    {'detail': 'ملف النسخة الاحتياطية غير موجود على السيرفر.'},
                    status=status.HTTP_404_NOT_FOUND,
                )
            lower = resolved_path.name.lower()
            fmt = 'full_tar_gz' if lower.endswith('.tar.gz') else ('pg_custom' if lower.endswith('.dump') else 'django_json_gz')
            return _stream_backup_file_response(
                resolved_path,
                download_filename=resolved_path.name,
                fmt=fmt,
            )

        if mode == 'fresh_db':
            try:
                meta = create_db_backup(label='mac_direct')
            except Exception:
                return Response(
                    {'detail': 'تعذر إنشاء نسخة قاعدة البيانات للبث المباشر.'},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                )
            file_path = Path(meta['path'])
            fmt = meta.get('format') or 'django_json_gz'
            ext = '.dump' if fmt == 'pg_custom' else '.json.gz'
            return _stream_backup_file_response(
                file_path,
                download_filename=f'joneer_db_backup_{stamp}{ext}',
                fmt=fmt,
            )

        if mode == 'fresh_full_bundle':
            try:
                bundle_meta = create_full_bundle_backup(
                    label='mac_direct',
                    include_trash=include_trash,
                )
            except Exception:
                return Response(
                    {'detail': 'تعذر إنشاء الحزمة الشاملة للبث المباشر.'},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR,
                )
            bundle_path = Path(bundle_meta['path'])
            return _stream_backup_file_response(
                bundle_path,
                download_filename=f'joneer_full_backup_{stamp}.tar.gz',
                fmt='full_tar_gz',
            )

        return Response({'detail': 'وضع تحميل غير مدعوم.'}, status=status.HTTP_400_BAD_REQUEST)


# ---------------------------------------------------------------------------
# Custom Illustrator SVG UI Icons (/api/settings/custom-icons/)
# ---------------------------------------------------------------------------
class CustomIconsListView(APIView):
    """GET /api/settings/custom-icons/ — إرجاع جميع الأيقونات المخصصة المعقّمة (ETag-cached)."""

    permission_classes = [IsAuthenticatedProfile]

    def get(self, request):
        ensure_initial_seed()
        ver = get_cache_version('custom_icons', ttl_seconds=300)
        etag = build_etag('custom-icons-v1', ver)
        if etag_matches(request, etag):
            return not_modified_response(etag)

        icons = {}
        for row in CustomUiIcon.objects.all().order_by('icon_key'):
            icons[row.icon_key] = {
                'svg': row.svg_content,
                'use_current_color': bool(row.use_current_color),
                'updated_by_name': row.updated_by_name or '',
                'updated_at': row.updated_at.isoformat() if row.updated_at else None,
            }
        resp = Response({'icons': icons})
        return attach_etag(resp, etag, cache_control='private, no-cache')


class CustomIconsResetAllView(APIView):
    """POST /api/settings/custom-icons/reset-all/ — استعادة كل الأيقونات الافتراضية (أدمن / Sudo)."""

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_manage_custom_icons(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية تعديل أو استعادة أيقونات الموقع.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        deleted_count, _ = CustomUiIcon.objects.all().delete()
        bump_cache_version('custom_icons')
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name='أيقونات الموقع (SVG)',
            details=f'استعادة جميع أيقونات الموقع الافتراضية ({deleted_count} أيقونة)',
            user=profile,
        )
        return Response({'ok': True, 'deleted_count': int(deleted_count), 'icons': {}})


class CustomIconDetailView(APIView):
    """
    POST /api/settings/custom-icons/<icon_key>/ — رفع وتعقيم أيقونة SVG وحفظها.
    DELETE /api/settings/custom-icons/<icon_key>/ — استعادة أيقونة واحدة للافتراضي.
    """

    permission_classes = [IsAuthenticatedProfile]

    def post(self, request, icon_key):
        from django.core.exceptions import ValidationError as DjangoValidationError
        from .services_svg_sanitizer import sanitize_svg_content, validate_icon_key

        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_manage_custom_icons(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية تخصيص أيقونات الموقع.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        try:
            clean_key = validate_icon_key(icon_key)
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, 'messages', None) else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        use_current_color = parse_bool_flag(
            request.data.get('use_current_color'),
            default=True,
        )

        uploaded = request.FILES.get('file') or request.FILES.get('svg')
        raw_payload = None
        if uploaded is not None:
            reported_size = getattr(uploaded, 'size', None)
            if reported_size and reported_size > 100 * 1024:
                return Response(
                    {'detail': 'حجم ملف الأيقونة (SVG) يتجاوز الحد الأقصى المسموح (100 كيلوبايت).'},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            raw_payload = uploaded.read()
        elif isinstance(request.data.get('svg'), str) and request.data.get('svg').strip():
            raw_payload = request.data.get('svg')
        else:
            return Response(
                {'detail': 'يرجى إرسال ملف SVG صالح.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            sanitized_svg = sanitize_svg_content(
                raw_payload,
                use_current_color=use_current_color,
            )
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, 'messages', None) else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        actor_name = str(
            getattr(profile, 'real_name', '') or getattr(profile, 'username', '') or ''
        ).strip()[:150]
        row, _ = CustomUiIcon.objects.update_or_create(
            icon_key=clean_key,
            defaults={
                'svg_content': sanitized_svg,
                'use_current_color': use_current_color,
                'updated_by_name': actor_name,
            },
        )
        bump_cache_version('custom_icons')
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name=f'أيقونة {clean_key}',
            details=f'تخصيص أيقونة الموقع ({clean_key}) بملف SVG معقّم',
            user=profile,
        )
        return Response(
            {
                'icon_key': row.icon_key,
                'svg': row.svg_content,
                'use_current_color': bool(row.use_current_color),
                'updated_by_name': row.updated_by_name or '',
                'updated_at': row.updated_at.isoformat() if row.updated_at else None,
            },
            status=status.HTTP_200_OK,
        )

    def delete(self, request, icon_key):
        from django.core.exceptions import ValidationError as DjangoValidationError
        from .services_svg_sanitizer import validate_icon_key

        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        if not _can_manage_custom_icons(profile):
            return Response(
                {'detail': 'ليس لديك صلاحية استعادة أيقونات الموقع.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        try:
            clean_key = validate_icon_key(icon_key)
        except DjangoValidationError as exc:
            msg = exc.messages[0] if getattr(exc, 'messages', None) else str(exc)
            return Response({'detail': msg}, status=status.HTTP_400_BAD_REQUEST)

        deleted_count, _ = CustomUiIcon.objects.filter(icon_key=clean_key).delete()
        bump_cache_version('custom_icons')
        log_action(
            request,
            section='الإعدادات',
            action_type='settings',
            target_name=f'أيقونة {clean_key}',
            details=f'استعادة الأيقونة الافتراضية ({clean_key})',
            user=profile,
        )
        return Response({'ok': True, 'icon_key': clean_key, 'deleted': bool(deleted_count)})


