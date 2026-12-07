from datetime import timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .models import (
    Accessory,
    AccessoryTransaction,
    AppNotification,
    AuditLog,
    DelegatedTask,
    DismissedNotificationKey,
    Fabric,
    FabricColor,
    FinishingRecord,
    GlobalSettings,
    HRAttendanceRecord,
    HREmployee,
    HRJobTitle,
    ModelAccessory,
    ModelItem,
    ModelTimeline,
    PersonalTask,
    PrintDispatch,
    QCRecord,
    RANK_LEVEL_TWO,
    RANK_LEVEL_THREE,
    Role,
    SewingDispatch,
    SystemSetting,
    UserNotificationPreference,
    UserProfile,
)
from .services import ensure_initial_seed
from .services_tasks import create_task_notification


class NotificationsUXTaskBadgeAndAccessoryGroupDeleteTests(TestCase):
    def setUp(self):
        ensure_initial_seed()
        self.today = timezone.localdate()

        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-p2-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        # دور مدير إعدادات ومخزن إكسسوارات ومهام
        self.manager_role = Role.objects.create(
            name='مدير عمليات اختباري',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'printing_view': True,
                'sewing_view': True,
                'assembly_packaging_view': True,
                'accessories_warehouse_view': True,
                'accessories_warehouse_edit': True,
                'edit_header_settings': True,
                'tasks_personal': True,
                'tasks_delegated': True,
                'tasks_delegate': True,
                'tasks_automated': True,
            },
        )
        self.manager_user = UserProfile.objects.create(
            username='ops_mgr_p2',
            real_name='مدير العمليات',
            role=self.manager_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-p2-mgr',
        )

        # موظف مقتصر على قسم القص والمهام التلقائية فقط (بلا HR ولا مخازن ولا مطابع ولا مكن ولا فرز)
        self.scoped_role = Role.objects.create(
            name='مشرف قص محدود الصلاحيات',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={
                'cutting_view': True,
                'tasks_automated': True,
                'tasks_personal': True,
                'tasks_delegated': True,
            },
        )
        self.scoped_user = UserProfile.objects.create(
            username='scoped_cutter_p2',
            real_name='مشرف القص',
            role=self.scoped_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-p2-scoped',
        )

        # موظف بصلاحية مخزن القماش + المهام التلقائية فقط (بدون إكسسوارات أو مطابع أو HR)
        self.fabric_only_role = Role.objects.create(
            name='أمين مخزن قماش فقط',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={
                'fabric_warehouse_view': True,
                'tasks_automated': True,
            },
        )
        self.fabric_only_user = UserProfile.objects.create(
            username='fabric_only_p2',
            real_name='أمين مخزن القماش',
            role=self.fabric_only_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-p2-fabric',
        )

        # موديلات اختبارية
        self.model_a = ModelItem.objects.create(
            model_code='P2-MOD-A',
            model_type='تيشيرت أطفال',
            status='مرحلة التصميم',
            target_cut_quantity=100,
        )
        self.model_b = ModelItem.objects.create(
            model_code='P2-MOD-B',
            model_type='طقم أولادي',
            status='في القص',
            target_cut_quantity=50,
        )

        # تنبيهات متأخرة في المطابع والمكن والتشطيب
        self.print_disp = PrintDispatch.objects.create(
            model=self.model_a,
            print_house='مطبعة النور',
            pieces_count=100,
            expected_delivery_date=self.today - timedelta(days=2),
            status='في المطبعة',
        )
        self.sew_disp = SewingDispatch.objects.create(
            model=self.model_b,
            workshop_name='ورشة الأمل',
            pieces_count=50,
            expected_delivery_date=self.today - timedelta(days=1),
            status='في ورشة المكن',
        )
        self.finish_rec = FinishingRecord.objects.create(
            model=self.model_a,
            part_type='shirt',
            expected_exit_date=self.today - timedelta(days=1),
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return c

    # ------------------------------------------------------------------
    # 1. Dismiss individual notifications & dismiss-all (Regular + Sudo)
    # ------------------------------------------------------------------
    def test_notification_dismiss_individual_and_dismiss_all_regular_and_sudo(self):
        # إنشاء إشعارات مهام مخزّنة على السيرفر لكل من المستخدم العادي و Sudo
        mgr_notif_1 = create_task_notification(
            self.manager_user,
            notification_key='task-approved-101',
            title='تم الموافقة على المهمة',
            message='تم اعتماد المهمة الأولى بنجاح',
            urgency='today',
        )
        create_task_notification(
            self.manager_user,
            notification_key='task-assigned-102',
            title='مهمة جديدة موكلة لك',
            message='يرجى مراجعة كارت الموديل',
            urgency='today',
        )
        sudo_notif = create_task_notification(
            self.sudo_user,
            notification_key='sudo-task-201',
            title='إشعار سودو',
            message='تفاصيل مهمة سودو',
            urgency='today',
        )

        c_mgr = self._client_for(self.manager_user)
        c_sudo = self._client_for(self.sudo_user)

        # 1) المستخدم العادي يرى إشعارات المهام + تنبيهات المطابع/المكن/التشطيب قبل المسح
        list_before = c_mgr.get('/api/notifications/')
        self.assertEqual(list_before.status_code, status.HTTP_200_OK)
        ids_before = [n['id'] for n in list_before.data['notifications']]
        self.assertIn('task-approved-101', ids_before)
        self.assertIn('task-assigned-102', ids_before)
        print_notif_id = next(nid for nid in ids_before if nid.startswith('notif-print-'))

        # 2) مسح إشعار فردي عبر PK لصف AppNotification
        res_dis_pk = c_mgr.post(f'/api/notifications/{mgr_notif_1.pk}/dismiss/', {}, format='json')
        self.assertEqual(res_dis_pk.status_code, status.HTTP_200_OK)
        self.assertTrue(res_dis_pk.data['ok'])
        mgr_notif_1.refresh_from_db()
        self.assertTrue(mgr_notif_1.is_read)
        self.assertTrue(mgr_notif_1.is_dismissed)

        # 3) مسح إشعار تلقائي مشتق عبر مفتاحه النصي
        res_dis_key = c_mgr.post(f'/api/notifications/{print_notif_id}/dismiss/', {}, format='json')
        self.assertEqual(res_dis_key.status_code, status.HTTP_200_OK)
        self.assertIn(print_notif_id, res_dis_key.data['dismissedIds'])

        # 4) إعادة الجلب تؤكد اختفاء الإشعارين نهائياً وبقاء الآخر
        list_mid = c_mgr.get('/api/notifications/')
        ids_mid = [n['id'] for n in list_mid.data['notifications']]
        self.assertNotIn('task-approved-101', ids_mid)
        self.assertNotIn(print_notif_id, ids_mid)
        self.assertIn('task-assigned-102', ids_mid)

        # 5) مسح الكل (dismiss-all) للمستخدم العادي + مفتاح إضافي من الواجهة (مواد تشغيل)
        res_clear = c_mgr.post(
            '/api/notifications/dismiss-all/',
            {'keys': ['notif-material-99-min']},
            format='json',
        )
        self.assertEqual(res_clear.status_code, status.HTTP_200_OK)
        self.assertTrue(res_clear.data['ok'])
        self.assertIn('notif-material-99-min', res_clear.data['dismissedIds'])

        list_after_mgr = c_mgr.get('/api/notifications/')
        self.assertEqual(list_after_mgr.data['notifications'], [])
        self.assertEqual(list_after_mgr.data['total_count'], 0)

        # /api/state/ يعكس أيضاً dismissedIds حتى تظل مخفية بعد Refresh
        state_mgr = c_mgr.get('/api/state/')
        self.assertEqual(state_mgr.status_code, status.HTTP_200_OK)
        self.assertIn('notif-material-99-min', state_mgr.data['notificationStates']['dismissedIds'])
        self.assertIn(print_notif_id, state_mgr.data['notificationStates']['dismissedIds'])

        # 6) نفس الاختبار لحساب Sudo (لا يتأثر بمسح المستخدم العادي، ويُمسح بشكل مستقل)
        sudo_before = c_sudo.get('/api/notifications/')
        sudo_ids_before = [n['id'] for n in sudo_before.data['notifications']]
        self.assertIn('sudo-task-201', sudo_ids_before)
        self.assertIn(print_notif_id, sudo_ids_before)

        res_sudo_one = c_sudo.post(f'/api/notifications/{sudo_notif.pk}/dismiss/', {}, format='json')
        self.assertEqual(res_sudo_one.status_code, status.HTTP_200_OK)
        sudo_after_one = c_sudo.get('/api/notifications/')
        self.assertNotIn('sudo-task-201', [n['id'] for n in sudo_after_one.data['notifications']])

        res_sudo_all = c_sudo.post('/api/notifications/clear-all/', {}, format='json')
        self.assertEqual(res_sudo_all.status_code, status.HTTP_200_OK)
        sudo_after_all = c_sudo.get('/api/notifications/')
        self.assertEqual(sudo_after_all.data['notifications'], [])
        self.assertTrue(
            DismissedNotificationKey.objects.filter(owner_key='user-sudo').exists()
        )

    # ------------------------------------------------------------------
    # 2. Strict Department Permission Filtering for Automated Alerts
    # ------------------------------------------------------------------
    def test_strict_department_permission_filtering(self):
        # تجهيز بيانات تنبيهات تلقائية متعددة الأقسام: قماش + إكسسوار + HR + QC + طباعة + مكن
        gs = GlobalSettings.get_solo()
        gs.fabric_alert_threshold = Decimal('20.00')
        gs.save(update_fields=['fabric_alert_threshold'])

        fab = Fabric.objects.create(name='قطن مصري', unit='كيلو')
        FabricColor.objects.create(
            fabric=fab,
            color_code='BLK-01',
            color_name='أسود',
            quantity=5.0,
            reserved_quantity=0.0,
        )
        Accessory.objects.create(
            code='BTN-LOW',
            name='زرار منخفض الرصيد',
            usage_type='stock',
            current_stock=Decimal('2.000'),
            min_threshold=Decimal('15.000'),
        )
        QCRecord.objects.create(
            model=self.model_a,
            stage='before_print',
            part_type='shirt',
            color_name='أبيض',
            size='L',
            pieces_cut=100,
            counted_pieces=85,
            defect_pieces=5,
            checked_by='فاحص',
        )
        hr_job = HRJobTitle.objects.create(title='عامل', department='cutting')
        hr_emp = HREmployee.objects.create(
            employee_code='HR-P2-1',
            name='موظف اختباري',
            job=hr_job,
            monthly_salary=4000.0,
            is_active=True,
        )
        HRAttendanceRecord.objects.create(
            employee=hr_emp,
            date=self.today,
            status='absent',
            absence_decision='',
            is_excused=False,
            review_status='pending_review',
        )

        # أ) المستخدم المحدود (cutting فقط + tasks_automated، بدون HR/Warehouses/Printshop/Sewing/QC)
        c_scoped = self._client_for(self.scoped_user)

        # جرس الإشعارات لا يرجع له أي تنبيه طباعة أو مكن أو تشطيب
        notif_scoped = c_scoped.get('/api/notifications/')
        self.assertEqual(notif_scoped.status_code, status.HTTP_200_OK)
        self.assertEqual(notif_scoped.data['notifications'], [])

        # لوحة التنبيهات التلقائية لا ترجع له أي تنبيه من أقسام لا يملك صلاحيتها
        exec_scoped = c_scoped.get('/api/executive-dashboard/')
        self.assertEqual(exec_scoped.status_code, status.HTTP_200_OK)
        self.assertEqual(exec_scoped.data['shortages'], [])
        self.assertEqual(exec_scoped.data['delayed_production'], [])
        self.assertEqual(exec_scoped.data['low_stock'], [])
        self.assertEqual(exec_scoped.data['hr_pending'], [])

        # عدّاد المهام التلقائية في summary = 0 لهذا المستخدم
        sum_scoped = c_scoped.get('/api/tasks/summary/')
        self.assertEqual(sum_scoped.status_code, status.HTTP_200_OK)
        self.assertEqual(sum_scoped.data['automated_open_count'], 0)

        # ب) مستخدم مخزن القماش فقط: يرى تنبيه نقص القماش فقط ولا يرى الإكسسوارات ولا HR ولا المطابع
        c_fab = self._client_for(self.fabric_only_user)
        exec_fab = c_fab.get('/api/executive-dashboard/')
        self.assertEqual(exec_fab.status_code, status.HTTP_200_OK)
        low_sources = {item['source'] for item in exec_fab.data['low_stock']}
        self.assertEqual(low_sources, {'fabric'})
        self.assertEqual(exec_fab.data['shortages'], [])
        self.assertEqual(exec_fab.data['delayed_production'], [])
        self.assertEqual(exec_fab.data['hr_pending'], [])

        # ج) حساب Sudo يرى كل الأقسام بما فيها HR والمخازن والمطابع والمكن والفرز
        c_sudo = self._client_for(self.sudo_user)
        exec_sudo = c_sudo.get('/api/executive-dashboard/')
        self.assertEqual(exec_sudo.status_code, status.HTTP_200_OK)
        self.assertGreater(len(exec_sudo.data['shortages']), 0)
        self.assertGreater(len(exec_sudo.data['delayed_production']), 0)
        self.assertGreaterEqual(len(exec_sudo.data['low_stock']), 2)
        self.assertGreater(len(exec_sudo.data['hr_pending']), 0)

    # ------------------------------------------------------------------
    # 3. include_automated_in_task_badge Preference + Smart Task Badge Counts
    # ------------------------------------------------------------------
    def test_include_automated_in_task_badge_preference_regular_and_sudo(self):
        c_mgr = self._client_for(self.manager_user)
        c_sudo = self._client_for(self.sudo_user)

        # القيمة الافتراضية False لكل من المستخدم العادي و Sudo
        pref_mgr = c_mgr.get('/api/push/preferences/')
        self.assertEqual(pref_mgr.status_code, status.HTTP_200_OK)
        self.assertFalse(pref_mgr.data['include_automated_in_task_badge'])

        pref_sudo = c_sudo.get('/api/push/preferences/')
        self.assertEqual(pref_sudo.status_code, status.HTTP_200_OK)
        self.assertFalse(pref_sudo.data['include_automated_in_task_badge'])

        # تحديثها إلى True ثم False للمستخدم العادي
        patch_mgr_on = c_mgr.patch(
            '/api/push/preferences/',
            {'include_automated_in_task_badge': True},
            format='json',
        )
        self.assertEqual(patch_mgr_on.status_code, status.HTTP_200_OK)
        self.assertTrue(patch_mgr_on.data['include_automated_in_task_badge'])
        self.assertTrue(c_mgr.get('/api/push/preferences/').data['include_automated_in_task_badge'])

        patch_mgr_off = c_mgr.patch(
            '/api/push/preferences/',
            {'include_automated_in_task_badge': False},
            format='json',
        )
        self.assertFalse(patch_mgr_off.data['include_automated_in_task_badge'])

        # تحديثها لـ Sudo مع التحقق من استقلالية التفضيل
        patch_sudo_on = c_sudo.patch(
            '/api/push/preferences/',
            {'include_automated_in_task_badge': True},
            format='json',
        )
        self.assertEqual(patch_sudo_on.status_code, status.HTTP_200_OK)
        self.assertTrue(patch_sudo_on.data['include_automated_in_task_badge'])
        self.assertTrue(
            UserNotificationPreference.objects.filter(
                owner_key='user-sudo',
                include_automated_in_task_badge=True,
            ).exists()
        )
        # المستخدم العادي بقي False
        self.assertFalse(c_mgr.get('/api/push/preferences/').data['include_automated_in_task_badge'])

        # التحقق من فصل actionable_open_count عن automated_open_count في /api/tasks/summary/
        PersonalTask.objects.create(owner_key=self.manager_user.client_id, title='مهمة شخصية')
        DelegatedTask.objects.create(
            title='مهمة موكلة للمدير',
            assignee=self.manager_user,
            assignee_key=self.manager_user.client_id,
            assignee_name=self.manager_user.real_name,
            created_by=self.sudo_user,
            created_by_key='user-sudo',
            created_by_name='Sudo',
        )
        sum_res = c_mgr.get('/api/tasks/summary/')
        self.assertEqual(sum_res.status_code, status.HTTP_200_OK)
        self.assertEqual(sum_res.data['actionable_open_count'], 2)
        self.assertGreater(sum_res.data['automated_open_count'], 0)
        self.assertEqual(
            sum_res.data['total_open_count'],
            sum_res.data['actionable_open_count'] + sum_res.data['automated_open_count'],
        )

    # ------------------------------------------------------------------
    # 4. Safe Accessory Group Deletion (Unused + 409 Conflict + Mixed Resolve)
    # ------------------------------------------------------------------
    def test_accessory_group_safe_deletion_and_mixed_atomic_resolution(self):
        c_mgr = self._client_for(self.manager_user)

        acc_1 = Accessory.objects.create(
            code='TKT-01',
            name='تيكت مقاس 2',
            unit='قطعة',
            current_stock=Decimal('500.000'),
            price_per_unit=Decimal('1.50'),
        )
        acc_2 = Accessory.objects.create(
            code='TKT-02',
            name='تيكت مقاس 4',
            unit='قطعة',
            current_stock=Decimal('300.000'),
            price_per_unit=Decimal('2.00'),
        )

        # إنشاء مجموعتين: واحدة غير مستخدمة وواحدة مستخدمة في موديلين
        unused_group_id = 'ag-unused-p2'
        used_group_id = 'ag-used-p2'
        SystemSetting.objects.update_or_create(
            key='accessory_groups',
            defaults={
                'value': {
                    'groups': [
                        {
                            'id': unused_group_id,
                            'name': 'مجموعة غير مستخدمة',
                            'items': [{'accessory_id': acc_1.client_id, 'piece_consumption': 1}],
                        },
                        {
                            'id': used_group_id,
                            'name': 'طقم تيكتات بيبي',
                            'items': [
                                {'accessory_id': acc_1.client_id, 'piece_consumption': 1},
                                {'accessory_id': acc_2.client_id, 'piece_consumption': 2},
                            ],
                        },
                    ]
                }
            },
        )

        # 1) حذف المجموعة غير المستخدمة ينجح مباشرة
        usage_unused = c_mgr.get(f'/api/accessory-groups/{unused_group_id}/usage/')
        self.assertEqual(usage_unused.status_code, status.HTTP_200_OK)
        self.assertFalse(usage_unused.data['is_in_use'])
        self.assertEqual(usage_unused.data['models'], [])

        del_unused = c_mgr.delete(f'/api/accessory-groups/{unused_group_id}/')
        self.assertEqual(del_unused.status_code, status.HTTP_200_OK)
        self.assertEqual(del_unused.data['status'], 'deleted')
        self.assertTrue(
            AuditLog.objects.filter(
                section='الإعدادات',
                action_type='delete',
                target_name='مجموعة غير مستخدمة',
            ).exists()
        )

        # 2) ربط المجموعة الثانية بموديلين:
        #    - Model A: إكسسوارات غير مصروفة (محجوزة فقط) -> سنختار detach_keep_accessories
        #    - Model B: إكسسوارات مصروفة فعلياً (is_issued=True) -> سنختار remove_and_refund
        ma_a1 = ModelAccessory.objects.create(
            model=self.model_a,
            accessory_id_ref=acc_1.client_id,
            accessory_code=acc_1.code,
            accessory_name=acc_1.name,
            piece_consumption=Decimal('1.000'),
            planned_quantity=Decimal('100.000'),
            is_issued=False,
            issued_quantity=Decimal('0.000'),
            source_group_id=used_group_id,
            source_group_name='طقم تيكتات بيبي',
        )
        ma_b1 = ModelAccessory.objects.create(
            model=self.model_b,
            accessory_id_ref=acc_1.client_id,
            accessory_code=acc_1.code,
            accessory_name=acc_1.name,
            piece_consumption=Decimal('1.000'),
            planned_quantity=Decimal('50.000'),
            is_issued=True,
            issued_quantity=Decimal('50.000'),
            source_group_id=used_group_id,
            source_group_name='طقم تيكتات بيبي',
        )
        ma_b2 = ModelAccessory.objects.create(
            model=self.model_b,
            accessory_id_ref=acc_2.client_id,
            accessory_code=acc_2.code,
            accessory_name=acc_2.name,
            piece_consumption=Decimal('2.000'),
            planned_quantity=Decimal('100.000'),
            is_issued=True,
            issued_quantity=Decimal('100.000'),
            source_group_id=used_group_id,
            source_group_name='طقم تيكتات بيبي',
        )

        # 3) GET /usage/ يرجع الموديلين بدقة
        usage_used = c_mgr.get(f'/api/accessory-groups/{used_group_id}/usage/')
        self.assertEqual(usage_used.status_code, status.HTTP_200_OK)
        self.assertTrue(usage_used.data['is_in_use'])
        self.assertEqual(len(usage_used.data['models']), 2)
        by_code = {m['model_code']: m for m in usage_used.data['models']}
        self.assertFalse(by_code['P2-MOD-A']['has_issued_stock'])
        self.assertEqual(by_code['P2-MOD-A']['accessories_count'], 1)
        self.assertTrue(by_code['P2-MOD-B']['has_issued_stock'])
        self.assertEqual(by_code['P2-MOD-B']['accessories_count'], 2)

        # 4) raw DELETE على المجموعة المستخدمة يرجع 409 Conflict مع payload الاستخدام ولا يحذفها
        raw_del = c_mgr.delete(f'/api/accessory-groups/{used_group_id}/')
        self.assertEqual(raw_del.status_code, status.HTTP_409_CONFLICT)
        self.assertEqual(raw_del.data['code'], 'accessory_group_in_use')
        self.assertTrue(raw_del.data['is_in_use'])
        self.assertEqual(len(raw_del.data['models']), 2)

        # 5) resolve-and-delete ناقص قرار لأحد الموديلين -> 400 Bad Request ولا يعدّل شيئاً
        partial_res = c_mgr.post(
            f'/api/accessory-groups/{used_group_id}/resolve-and-delete/',
            {
                'resolutions': [
                    {'model_id': self.model_a.client_id, 'action': 'detach_keep_accessories'}
                ]
            },
            format='json',
        )
        self.assertEqual(partial_res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(ModelAccessory.objects.filter(source_group_id=used_group_id).count(), 3)

        # 6) resolve-and-delete بقرار مختلط:
        #    - Model A: detach_keep_accessories (تبقى إكسسوارات منفصلة بلا لمس للمخزن)
        #    - Model B: remove_and_refund (تُحذف وتُرجع 50 لـ acc_1 و 100 لـ acc_2 ذرياً للمخزن)
        resolve_res = c_mgr.post(
            f'/api/accessory-groups/{used_group_id}/resolve-and-delete/',
            {
                'resolutions': [
                    {'model_id': self.model_a.client_id, 'action': 'detach_keep_accessories'},
                    {'model_id': self.model_b.client_id, 'action': 'remove_and_refund'},
                ]
            },
            format='json',
        )
        self.assertEqual(resolve_res.status_code, status.HTTP_200_OK)
        self.assertEqual(resolve_res.data['status'], 'deleted')
        self.assertEqual(resolve_res.data['total_refunded_quantity'], 150.0)

        # التحقق من Model A: بقيت الإكسسوارات منفصلة وفُك ربطها بالمجموعة
        ma_a1.refresh_from_db()
        self.assertEqual(ma_a1.source_group_id, '')
        self.assertEqual(ma_a1.source_group_name, '')
        self.assertEqual(ma_a1.planned_quantity, Decimal('100.000'))

        # التحقق من Model B: أُزيلت الإكسسوارات المرتبطة بالمجموعة
        self.assertFalse(ModelAccessory.objects.filter(pk=ma_b1.pk).exists())
        self.assertFalse(ModelAccessory.objects.filter(pk=ma_b2.pk).exists())

        # التحقق من إرجاع المخزون ذرياً بدقة Decimal (500 + 50 = 550، 300 + 100 = 400)
        acc_1.refresh_from_db()
        acc_2.refresh_from_db()
        self.assertEqual(acc_1.current_stock, Decimal('550.000'))
        self.assertEqual(acc_2.current_stock, Decimal('400.000'))

        # التحقق من تسجيل حركات المخزن المرتجعة + Timeline للموديل B
        self.assertTrue(
            AccessoryTransaction.objects.filter(
                accessory=acc_1,
                model=self.model_b,
                operation='add',
                amount=Decimal('50.000'),
            ).exists()
        )
        self.assertTrue(
            AccessoryTransaction.objects.filter(
                accessory=acc_2,
                model=self.model_b,
                operation='add',
                amount=Decimal('100.000'),
            ).exists()
        )
        self.assertTrue(
            ModelTimeline.objects.filter(
                model=self.model_b,
                title__icontains='مرتجع للمخزن',
            ).exists()
        )

        # التحقق من حذف المجموعة فعلياً + تسجيل AuditLog
        setting = SystemSetting.objects.get(key='accessory_groups')
        remaining_ids = [g['id'] for g in setting.value.get('groups', [])]
        self.assertNotIn(used_group_id, remaining_ids)
        self.assertTrue(
            AuditLog.objects.filter(
                section='الإعدادات',
                action_type='delete',
                target_name='طقم تيكتات بيبي',
            ).exists()
        )
