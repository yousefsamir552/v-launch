from datetime import date, timedelta
from decimal import Decimal

from django.test import TestCase
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from .audit_utils import COSTING_AUDIT_MASKED_MESSAGE, COSTING_AUDIT_SECTION
from .models import (
    Accessory,
    AuditLog,
    CuttingRecord,
    DashboardAlertState,
    DozenProductionLog,
    DozenProductionRun,
    Fabric,
    FabricColor,
    FabricTransaction,
    FactoryBrand,
    FinishedGoodsStock,
    GlobalSettings,
    HRAttendanceRecord,
    HREmployee,
    HRJobTitle,
    HRUnmatchedAttendancePunch,
    ModelAccessory,
    ModelItem,
    PackagingMaterialRule,
    PackagingMaterialSizeRule,
    PackagingMaterialTransaction,
    PrintDispatch,
    QCRecord,
    RANK_LEVEL_ONE,
    RANK_LEVEL_TWO,
    RANK_LEVEL_THREE,
    Role,
    SewingDispatch,
    UserProfile,
)
from .services import ensure_initial_seed


class ExecutiveDashboardAndModelCostingTests(TestCase):
    def setUp(self):
        ensure_initial_seed()
        self.today = timezone.localdate()

        # حساب Sudo
        self.sudo_user = UserProfile.objects.get(username__iexact='sudo')
        self.sudo_user.auth_token = 'tok-exec-sudo'
        self.sudo_user.save(update_fields=['auth_token'])

        # مستخدم عادي بصلاحية لوحة المتابعة الصباحية فقط (بدون HR وبدون تكلفة وربحية)
        self.exec_role = Role.objects.create(
            name='مدير متابعة صباحية اختباري',
            rank_level=RANK_LEVEL_TWO,
            permissions_json={
                'executive_dashboard': True,
                'reports_view': True,
                'accounting_customers': True,
                'accounting_invoices': True,
                'manage_permissions': False,
                'view_model_costing_profitability': False,
                'view_audit_logs': True,
            },
        )
        self.exec_user = UserProfile.objects.create(
            username='exec_mgr',
            real_name='مدير المتابعة',
            role=self.exec_role,
            rank_level=RANK_LEVEL_TWO,
            auth_token='tok-exec-mgr',
        )

        # مستخدم بصلاحية تقرير التكلفة والربحية العليا صراحةً
        self.costing_role = Role.objects.create(
            name='محلل تكلفة وربحية عليا',
            rank_level=RANK_LEVEL_ONE,
            permissions_json={
                'view_model_costing_profitability': True,
                'view_audit_logs': True,
            },
        )
        self.costing_user = UserProfile.objects.create(
            username='costing_vip',
            real_name='مدير التكاليف العليا',
            role=self.costing_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-costing-vip',
        )

        # مستخدم عادي بدون أي من الصلاحيتين (ولكن لديه تقارير وحسابات)
        self.plain_role = Role.objects.create(
            name='مشرف تقارير عادي',
            rank_level=RANK_LEVEL_THREE,
            permissions_json={
                'reports_view': True,
                'accounting_customers': True,
                'executive_dashboard': False,
                'view_model_costing_profitability': False,
                'view_audit_logs': True,
            },
        )
        self.plain_user = UserProfile.objects.create(
            username='plain_viewer',
            real_name='مشرف عادي',
            role=self.plain_role,
            rank_level=RANK_LEVEL_THREE,
            auth_token='tok-plain-viewer',
        )

        # إعداد حد أمان القماش
        gs = GlobalSettings.get_solo()
        gs.fabric_alert_threshold = Decimal('25.00')
        gs.save(update_fields=['fabric_alert_threshold'])

        # مصنعان
        self.factory_a = FactoryBrand.objects.create(name='مصنع الصفوة')
        self.factory_b = FactoryBrand.objects.create(name='مصنع النور')

        # موديل 1 (للاختبار الشامل للعجوزات والمتأخرات والتكلفة المربحة)
        self.model_1 = ModelItem.objects.create(
            model_code='M-101',
            model_type='طقم ولادي',
            factory=self.factory_a,
            status='جاهز للدَست',
            target_cut_quantity=100,
            total_cut_pieces=100,
            count_after_sewing=95,
        )

        # 1) عجز فرز قبل الطباعة (100 مقصوص -> 92 سليم، 8 عجز منها 5 هالك)
        self.qc_rec = QCRecord.objects.create(
            model=self.model_1,
            stage='before_print',
            part_type='shirt',
            color_name='أسود',
            size='6',
            pieces_cut=100,
            counted_pieces=92,
            defect_pieces=5,
            checked_by='أحمد فحص',
        )

        # 2) عجز قسم الدست (95 فعلي، تم تعبئة 84 قطعة = 7 دست -> عجز متبقٍ 11 قطعة، تنزيل مؤقت)
        self.dozen_run = DozenProductionRun.objects.create(
            model=self.model_1,
            actual_pieces=95,
            is_temporarily_shelved=True,
            shelved_note='نقص 11 قطعة في التشطيب',
        )
        DozenProductionLog.objects.create(
            run=self.dozen_run,
            dozens_count=7,
            extra_pieces=0,
        )

        # 3) إرسالية مطبعة مستلمة بعجز (100 مرسل، 96 مستلم -> عجز 4 قطع) + إرسالية مطبعة متأخرة
        self.print_shortage = PrintDispatch.objects.create(
            model=self.model_1,
            print_house='مطبعة الأمل',
            piece_type='shirt',
            pieces_count=100,
            received_pieces=96,
            cost_per_piece=Decimal('12.50'),
            expected_delivery_date=self.today - timedelta(days=2),
            status='تم الاستلام',
            received_date=self.today,
        )
        self.print_delayed = PrintDispatch.objects.create(
            model=self.model_1,
            print_house='مطبعة النصر',
            piece_type='pants',
            pieces_count=50,
            received_pieces=0,
            cost_per_piece=Decimal('0.00'),
            expected_delivery_date=self.today - timedelta(days=4),
            status='مرسل للمطبعة',
        )

        # 4) إرسالية مكن متأخرة + إرسالية مكن مستلمة بعجز
        self.sewing_shortage = SewingDispatch.objects.create(
            model=self.model_1,
            workshop_name='ورشة المعلم حسن',
            piece_type='shirt',
            pieces_count=96,
            received_pieces=90,
            cost_per_piece=Decimal('25.00'),
            total_cost=Decimal('2250.00'),
            expected_delivery_date=self.today - timedelta(days=1),
            status='تم الاستلام',
            received_date=self.today,
        )
        self.sewing_delayed = SewingDispatch.objects.create(
            model=self.model_1,
            workshop_name='ورشة السلام',
            piece_type='pants',
            pieces_count=60,
            received_pieces=10,
            cost_per_piece=Decimal('20.00'),
            total_cost=Decimal('1200.00'),
            expected_delivery_date=self.today - timedelta(days=3),
            status='في ورشة المكن',
        )

        # 5) خامات تحت حد الأمان: قماش + إكسسوار + تغليف
        self.fabric = Fabric.objects.create(name='قطن سنجل', unit='كيلو')
        self.low_fabric_color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='BLK-01',
            color_name='أسود فاحم',
            price_per_unit=200.0,
            quantity=18.0,
            reserved_quantity=3.0,
        )
        self.ok_fabric_color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='WHT-02',
            color_name='أبيض',
            price_per_unit=180.0,
            quantity=80.0,
            reserved_quantity=0.0,
        )

        self.low_accessory = Accessory.objects.create(
            code='ACC-LOW',
            name='سوستة معدن 20سم',
            usage_type='stock',
            current_stock=Decimal('8.000'),
            reserved_quantity=Decimal('2.000'),
            min_threshold=Decimal('10.000'),
            price_per_unit=Decimal('5.00'),
        )
        # إكسسوار حد التنبيه = 0 لا يظهر
        Accessory.objects.create(
            code='ACC-ZERO',
            name='خيط أوفر',
            usage_type='stock',
            current_stock=Decimal('1.000'),
            min_threshold=Decimal('0.000'),
            price_per_unit=Decimal('10.00'),
        )
        # إكسسوار carryover لا يظهر
        Accessory.objects.create(
            code='ACC-CARRY',
            name='زرار مرحل',
            usage_type='carryover',
            current_stock=Decimal('0.000'),
            min_threshold=Decimal('10.000'),
            price_per_unit=Decimal('2.00'),
        )

        self.pack_rule = PackagingMaterialRule.objects.create(
            material_key='test_bags_exec',
            name='أكياس تغليف اختبارية',
            unit='قطعة',
            is_active=True,
        )
        self.low_pack_size = PackagingMaterialSizeRule.objects.create(
            rule=self.pack_rule,
            size_group_id='sg-1',
            size_group_name='أطفال',
            price_per_unit=Decimal('1.50'),
            min_alert_threshold=100.0,
            current_stock=40.0,
        )

        # 6) معلّقات الموارد البشرية (للتأكد من إظهارها للـ Sudo وإخفائها لغير المخوّل بالـ HR)
        self.hr_job = HRJobTitle.objects.create(title='عامل قص', department='cutting')
        self.hr_emp = HREmployee.objects.create(
            employee_code='EMP-901',
            name='محمد علي',
            job=self.hr_job,
            monthly_salary=5000.0,
            is_active=True,
        )
        HRAttendanceRecord.objects.create(
            employee=self.hr_emp,
            date=self.today,
            status='absent',
            absence_decision='',
            is_excused=False,
            review_status='pending_review',
        )
        HRUnmatchedAttendancePunch.objects.create(
            biometric_code='99988',
            work_date=self.today,
        )

    def _client_for(self, user: UserProfile) -> APIClient:
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')
        return c

    # ------------------------------------------------------------------
    # اختبارات لوحة المتابعة الصباحية + العجوزات + Dismiss / Snooze / Auto-Wake
    # ------------------------------------------------------------------
    def test_executive_dashboard_permissions_and_sections(self):
        # مستخدم بدون صلاحية executive_dashboard -> 403
        res_denied = self._client_for(self.plain_user).get('/api/executive-dashboard/')
        self.assertEqual(res_denied.status_code, status.HTTP_403_FORBIDDEN)

        # غير مسجل -> 403
        res_anon = APIClient().get('/api/executive-dashboard/')
        self.assertIn(res_anon.status_code, (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN))

        # مستخدم بصلاحية executive_dashboard بدون HR
        res_exec = self._client_for(self.exec_user).get('/api/executive-dashboard/')
        self.assertEqual(res_exec.status_code, status.HTTP_200_OK)
        body = res_exec.data

        shortage_keys = {it['alert_key'] for it in body['shortages']}
        self.assertIn(f'shortage:qc:{self.model_1.id}:before_print', shortage_keys)
        self.assertIn(f'shortage:dozen:{self.dozen_run.id}', shortage_keys)
        self.assertIn(f'shortage:print:{self.print_shortage.id}', shortage_keys)
        self.assertIn(f'shortage:sewing:{self.sewing_shortage.id}', shortage_keys)

        # تحقق من دقة أرقام عجز الفرز والدست
        qc_item = next(
            it for it in body['shortages'] if it['alert_key'] == f'shortage:qc:{self.model_1.id}:before_print'
        )
        self.assertEqual(qc_item['expected_qty'], 100)
        self.assertEqual(qc_item['actual_qty'], 92)
        self.assertEqual(qc_item['shortage_qty'], 8)
        self.assertEqual(qc_item['factory_name'], 'مصنع الصفوة')

        dozen_item = next(
            it for it in body['shortages'] if it['alert_key'] == f'shortage:dozen:{self.dozen_run.id}'
        )
        self.assertEqual(dozen_item['expected_qty'], 95)
        self.assertEqual(dozen_item['actual_qty'], 84)
        self.assertEqual(dozen_item['shortage_qty'], 11)
        self.assertTrue(dozen_item['is_temporarily_shelved'])

        # المتأخرات في المطابع والمكن
        delayed_keys = {it['alert_key'] for it in body['delayed_production']}
        self.assertIn(f'delayed:print:{self.print_delayed.id}', delayed_keys)
        self.assertIn(f'delayed:sewing:{self.sewing_delayed.id}', delayed_keys)
        self.assertNotIn(f'delayed:print:{self.print_shortage.id}', delayed_keys)

        # خامات تحت حد الأمان (قماش + إكسسوار + تغليف فقط، دون carryover أو threshold=0)
        low_keys = {it['alert_key'] for it in body['low_stock']}
        self.assertIn(f'low_stock:fabric:{self.low_fabric_color.id}', low_keys)
        self.assertNotIn(f'low_stock:fabric:{self.ok_fabric_color.id}', low_keys)
        self.assertIn(f'low_stock:accessory:{self.low_accessory.id}', low_keys)
        self.assertIn(f'low_stock:packaging:{self.low_pack_size.id}', low_keys)
        self.assertEqual(len([k for k in low_keys if k.startswith('low_stock:accessory:')]), 1)

        # عدم إظهار معلّقات HR لغير المخوّل
        self.assertFalse(body['summary']['can_view_hr'])
        self.assertEqual(body['hr_pending'], [])

        # حساب Sudo يرى معلّقات الـ HR أيضاً
        res_sudo = self._client_for(self.sudo_user).get('/api/executive-dashboard/')
        self.assertEqual(res_sudo.status_code, status.HTTP_200_OK)
        self.assertTrue(res_sudo.data['summary']['can_view_hr'])
        hr_keys = {it['alert_key'] for it in res_sudo.data['hr_pending']}
        month_key = self.today.strftime('%Y-%m')
        self.assertIn(f'hr:pending:{month_key}', hr_keys)
        self.assertIn(f'hr:unmatched:{month_key}', hr_keys)

    def test_alert_actions_snooze_autowake_dismiss_resolve_reopen_regular_and_sudo(self):
        qc_key = f'shortage:qc:{self.model_1.id}:before_print'
        dozen_key = f'shortage:dozen:{self.dozen_run.id}'
        delayed_key = f'delayed:print:{self.print_delayed.id}'

        exec_client = self._client_for(self.exec_user)
        sudo_client = self._client_for(self.sudo_user)

        # 1) Snooze من مستخدم عادي (بعد 3 أيام)
        res_snooze = exec_client.post(
            '/api/executive-dashboard/alert-action/',
            {
                'alert_key': qc_key,
                'category': 'shortage',
                'action': 'snooze',
                'snooze_days': 3,
                'note': 'نتابع يوم الخميس',
            },
            format='json',
        )
        self.assertEqual(res_snooze.status_code, status.HTTP_200_OK)
        self.assertTrue(res_snooze.data['ok'])
        self.assertEqual(res_snooze.data['state']['status'], 'snoozed')

        # التأكد من اختفائه من النشط وظهوره في snoozed_items
        dash1 = exec_client.get('/api/executive-dashboard/').data
        self.assertNotIn(qc_key, {i['alert_key'] for i in dash1['shortages']})
        self.assertIn(qc_key, {i['alert_key'] for i in dash1['snoozed_items']})
        self.assertTrue(
            AuditLog.objects.filter(
                section='لوحة المتابعة الصباحية',
                target_name=qc_key,
            ).exists()
        )

        # 2) قاعدة العودة التلقائية (Auto-Wake): جعل snooze_until في الماضي
        DashboardAlertState.objects.filter(alert_key=qc_key).update(
            snooze_until=timezone.now() - timedelta(minutes=10)
        )
        dash2 = exec_client.get('/api/executive-dashboard/').data
        woken_item = next(
            (i for i in dash2['shortages'] if i['alert_key'] == qc_key),
            None,
        )
        self.assertIsNotNone(woken_item)
        self.assertTrue(woken_item['woken_up'])
        self.assertEqual(woken_item['action_note'], 'نتابع يوم الخميس')
        self.assertNotIn(qc_key, {i['alert_key'] for i in dash2['snoozed_items']})
        self.assertGreaterEqual(dash2['summary']['woken_up_count'], 1)

        # 3) Dismiss بواسطة حساب Sudo (اختبار توافق Sudo مع safe_actor_profile)
        res_dismiss = sudo_client.post(
            '/api/executive-dashboard/alert-action/',
            {
                'alert_key': dozen_key,
                'category': 'shortage',
                'action': 'dismiss',
                'note': 'تمت التسوية والتجاهل',
            },
            format='json',
        )
        self.assertEqual(res_dismiss.status_code, status.HTTP_200_OK)
        dash3 = sudo_client.get('/api/executive-dashboard/').data
        self.assertNotIn(dozen_key, {i['alert_key'] for i in dash3['shortages']})
        self.assertIn(dozen_key, {i['alert_key'] for i in dash3['dismissed_items']})

        # 4) Resolve بواسطة حساب Sudo مع ملاحظة «هنكمل ونعوض العجز»
        res_resolve = sudo_client.post(
            '/api/executive-dashboard/alert-action/',
            {
                'alert_key': delayed_key,
                'category': 'delayed_production',
                'action': 'resolve',
                'note': 'هنكمل ونعوض العجز',
            },
            format='json',
        )
        self.assertEqual(res_resolve.status_code, status.HTTP_200_OK)
        dash4 = sudo_client.get('/api/executive-dashboard/').data
        self.assertNotIn(delayed_key, {i['alert_key'] for i in dash4['delayed_production']})
        self.assertIn(delayed_key, {i['alert_key'] for i in dash4['resolved_items']})

        # 5) Reopen يعيد التنبيه المتجاهل للقائمة النشطة
        res_reopen = exec_client.post(
            '/api/executive-dashboard/alert-action/',
            {
                'alert_key': dozen_key,
                'category': 'shortage',
                'action': 'reopen',
            },
            format='json',
        )
        self.assertEqual(res_reopen.status_code, status.HTTP_200_OK)
        dash5 = exec_client.get('/api/executive-dashboard/').data
        reopened = next((i for i in dash5['shortages'] if i['alert_key'] == dozen_key), None)
        self.assertIsNotNone(reopened)
        self.assertFalse(reopened['woken_up'])
        self.assertNotIn(dozen_key, {i['alert_key'] for i in dash5['dismissed_items']})

    def test_qc_matrix_expected_not_multiplied_by_color_size_rows_and_excludes_sub_cut(self):
        """
        اختبار منع تكرار باج تضاعف المتوقع (18,144 بدل 1,512 و42,336 بدل 3,024):
        موديل بـ 3 ألوان × 4 مقاسات = 12 صف QCRecord (كل صف يخزن pieces_cut=1512)
        مع قص فرعي (is_sub_cut=True) يجب استبعاده نهائياً:
          - قبل الطباعة: المقصوص 1,512 والفعلي السليم 1,512 -> العجز 0 ولا يظهر إطلاقاً.
          - بعد الطباعة: المتوقع 1,512 والفعلي السليم 1,510 -> العجز 2 فقط (وليس 16,634!).
          - تشغيلات المطابع والمكن النشطة (received_pieces=0) لا تظهر كعجز.
        """
        matrix_model = ModelItem.objects.create(
            model_code='M-632-MATRIX',
            model_type='تيشرت ولادي',
            factory=self.factory_a,
            status='العد بعد الطباعة',
            garment_composition='tshirt_only',
            garment_parts=['shirt'],
            target_cut_quantity=1512,
            total_cut_pieces=1512,
            cut_shirt_pieces=1512,
        )

        # قص أساسي (1,512) + قص فرعي (1,512 بـ is_sub_cut=True يجب تجاهله كلياً)
        CuttingRecord.objects.create(
            model=matrix_model,
            part_type='shirt',
            pieces_count=1512,
            is_sub_cut=False,
        )
        CuttingRecord.objects.create(
            model=matrix_model,
            part_type='shirt',
            pieces_count=1512,
            is_sub_cut=True,
            sub_cut_label='بندة رقبة',
        )

        # 3 ألوان × 4 مقاسات = 12 صف QCRecord قبل الطباعة (12 × 126 = 1,512 سليم، 0 عجز)
        colors = ['أسود', 'أبيض', 'كحلي']
        sizes = ['4', '6', '8', '10']
        for color in colors:
            for sz in sizes:
                QCRecord.objects.create(
                    model=matrix_model,
                    stage='before_print',
                    part_type='shirt',
                    color_name=color,
                    size=sz,
                    pieces_cut=1512,
                    counted_pieces=126,
                    defect_pieces=0,
                    checked_by='فاحص المصفوفة',
                )

        # 3 ألوان × 4 مقاسات = 12 صف QCRecord بعد الطباعة (1,510 سليم، عجز حقيقي 2 فقط)
        for idx_c, color in enumerate(colors):
            for idx_s, sz in enumerate(sizes):
                good = 124 if (idx_c == 2 and idx_s == 3) else 126
                QCRecord.objects.create(
                    model=matrix_model,
                    stage='after_print',
                    part_type='shirt',
                    color_name=color,
                    size=sz,
                    pieces_cut=1512,
                    counted_pieces=good,
                    defect_pieces=0,
                    checked_by='فاحص المصفوفة',
                )

        # تشغيلة مطبعة نشطة لم تُستلم بعد + تشغيلة مكن نشطة لم تُستلم بعد -> لا تُحتسب عجزاً
        active_print = PrintDispatch.objects.create(
            model=matrix_model,
            print_house='مطبعة نشطة',
            piece_type='shirt',
            pieces_count=1512,
            received_pieces=0,
            expected_delivery_date=self.today + timedelta(days=2),
            status='مرسل للمطبعة',
        )
        active_sewing = SewingDispatch.objects.create(
            model=matrix_model,
            workshop_name='ورشة مكن نشطة',
            piece_type='shirt',
            pieces_count=1510,
            received_pieces=0,
            expected_delivery_date=self.today + timedelta(days=3),
            status='في ورشة المكن',
        )

        res = self._client_for(self.exec_user).get('/api/executive-dashboard/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        shortages = res.data['shortages']
        matrix_shortages = [it for it in shortages if it.get('model_code') == 'M-632-MATRIX']

        # لا يجوز ظهور العد قبل الطباعة نهائياً (العجز = 0 ومستحيل ظهور 18,144!)
        self.assertFalse(
            any(it.get('target_stage') == 'before_print' for it in matrix_shortages)
        )
        # لا يجوز ظهور التشغيلات النشطة (received_pieces=0) كعجز
        self.assertNotIn(f'shortage:print:{active_print.id}', {it['alert_key'] for it in shortages})
        self.assertNotIn(f'shortage:sewing:{active_sewing.id}', {it['alert_key'] for it in shortages})

        # يظهر العد بعد الطباعة فقط بالرقم الحقيقي الدقيق: expected=1512, actual=1510, shortage=2
        self.assertEqual(len(matrix_shortages), 1)
        after_print_item = matrix_shortages[0]
        self.assertEqual(after_print_item['source'], 'qc')
        self.assertEqual(after_print_item['target_stage'], 'after_print')
        self.assertEqual(after_print_item['expected_qty'], 1512)
        self.assertEqual(after_print_item['actual_qty'], 1510)
        self.assertEqual(after_print_item['shortage_qty'], 2)
        self.assertEqual(after_print_item['part_type'], 'shirt')
        self.assertEqual(after_print_item['part_label'], 'تيشرت')

    # ------------------------------------------------------------------
    # اختبارات تقرير التكلفة والربحية للموديلات (صلاحية عليا + دقة Decimal)
    # ------------------------------------------------------------------
    def test_model_costing_profitability_permissions_and_decimal_accuracy(self):
        # إنشاء موديل محسوب بدقة عالية لقياس كل مكونات التكلفة:
        # 1) قماش: صرف 20 كيلو × 150.00 = 3000.00، ثم مرتجع فائض 2 كيلو × 150.00 = -300.00 -> صافي القماش = 2700.00
        # 2) إكسسوار: صرف 100 قطعة × 4.50 = 450.00
        # 3) طباعة: استلام 100 قطعة × 10.00 = 1000.00
        # 4) مكن: إجمالي 1850.00
        # 5) تغليف: صرف 100 كيس × 1.50 = 150.00
        # إجمالي التكلفة = 2700 + 450 + 1000 + 1850 + 150 = 6150.00
        # العدد الفعلي (من FinishedGoodsStock.total_received_pieces) = 100
        # تكلفة القطعة = 6150 / 100 = 61.50
        # سعر بيع القطعة = 100.00
        # صافي ربح القطعة = 100.00 - 61.50 = 38.50
        # هامش الربح % = (38.50 / 100.00) * 100 = 38.50%
        # إجمالي الربح المتوقع = 38.50 * 100 = 3850.00
        costed_model = ModelItem.objects.create(
            model_code='COST-200',
            model_type='تيشرت صيفي',
            factory=self.factory_b,
            status='مخزن الإنتاج التام',
            total_cut_pieces=105,
        )
        FabricTransaction.objects.create(
            color=self.low_fabric_color,
            fabric=self.fabric,
            model=costed_model,
            model_code_ref=costed_model.model_code,
            operation='deduct',
            amount=20.0,
            unit_price_snapshot=Decimal('150.00'),
        )
        FabricTransaction.objects.create(
            color=self.low_fabric_color,
            fabric=self.fabric,
            model=costed_model,
            model_code_ref=costed_model.model_code,
            operation='add',
            amount=2.0,
            unit_price_snapshot=Decimal('150.00'),
        )
        ModelAccessory.objects.create(
            model=costed_model,
            accessory_id_ref=self.low_accessory.client_id,
            accessory_code=self.low_accessory.code,
            accessory_name=self.low_accessory.name,
            planned_quantity=Decimal('100.000'),
            is_issued=True,
            issued_quantity=Decimal('100.000'),
            unit_price_snapshot=Decimal('4.50'),
        )
        PrintDispatch.objects.create(
            model=costed_model,
            print_house='مطبعة الجودة',
            pieces_count=100,
            received_pieces=100,
            cost_per_piece=Decimal('10.00'),
            status='تم الاستلام',
        )
        SewingDispatch.objects.create(
            model=costed_model,
            workshop_name='ورشة التميز',
            pieces_count=100,
            received_pieces=100,
            cost_per_piece=Decimal('18.50'),
            total_cost=Decimal('1850.00'),
            expected_delivery_date=self.today,
            status='تم الاستلام',
        )
        PackagingMaterialTransaction.objects.create(
            size_rule=self.low_pack_size,
            operation='deduct',
            amount=100.0,
            price_per_unit=Decimal('1.50'),
            model=costed_model,
            model_code_ref=costed_model.model_code,
        )
        FinishedGoodsStock.objects.create(
            model=costed_model,
            total_received_pieces=100,
            unit_price=Decimal('100.00'),
        )

        # موديل خاسر (تكلفة 80 للقطعة وسعر بيع 70 -> ربح -10، هامش -14.29%)
        loss_model = ModelItem.objects.create(
            model_code='LOSS-300',
            model_type='جاكيت',
            factory=self.factory_b,
            status='مخزن الإنتاج التام',
            total_cut_pieces=10,
        )
        SewingDispatch.objects.create(
            model=loss_model,
            workshop_name='ورشة سريعة',
            pieces_count=10,
            received_pieces=10,
            cost_per_piece=Decimal('80.00'),
            total_cost=Decimal('800.00'),
            expected_delivery_date=self.today,
            status='تم الاستلام',
        )
        FinishedGoodsStock.objects.create(
            model=loss_model,
            total_received_pieces=10,
            unit_price=Decimal('70.00'),
        )

        # رفض الوصول 403 لأي مستخدم لا يملك الصلاحية العليا (حتى لو عنده تقارير وحسابات وexecutive_dashboard)
        for denied_user in (self.plain_user, self.exec_user):
            res_403 = self._client_for(denied_user).get('/api/reports/model-costing/')
            self.assertEqual(res_403.status_code, status.HTTP_403_FORBIDDEN)

        res_anon = APIClient().get('/api/reports/model-costing/')
        self.assertEqual(res_anon.status_code, status.HTTP_403_FORBIDDEN)

        # نجاح الوصول للمستخدم المخوّل صراحةً + التحقق من الدقة الحسابية
        res_vip = self._client_for(self.costing_user).get(
            f'/api/reports/model-costing/?factory_id={self.factory_b.client_id}'
        )
        self.assertEqual(res_vip.status_code, status.HTTP_200_OK)
        payload = res_vip.data
        self.assertEqual(len(payload['models']), 2)

        row = next(r for r in payload['models'] if r['model_code'] == 'COST-200')
        self.assertEqual(Decimal(str(row['fabric_cost'])), Decimal('2700.0'))
        self.assertEqual(Decimal(str(row['accessories_cost'])), Decimal('450.0'))
        self.assertEqual(Decimal(str(row['printing_cost'])), Decimal('1000.0'))
        self.assertEqual(Decimal(str(row['sewing_cost'])), Decimal('1850.0'))
        self.assertEqual(Decimal(str(row['packaging_cost'])), Decimal('150.0'))
        self.assertEqual(Decimal(str(row['total_cost'])), Decimal('6150.0'))
        self.assertEqual(row['actual_pieces'], 100)
        self.assertEqual(Decimal(str(row['cost_per_piece'])), Decimal('61.5'))
        self.assertEqual(Decimal(str(row['selling_price'])), Decimal('100.0'))
        self.assertEqual(Decimal(str(row['profit_per_piece'])), Decimal('38.5'))
        self.assertEqual(Decimal(str(row['profit_margin_percent'])), Decimal('38.5'))
        self.assertEqual(Decimal(str(row['total_expected_profit'])), Decimal('3850.0'))
        self.assertEqual(row['profit_status'], 'healthy')
        self.assertEqual(row['missing_cost_warnings'], [])

        # التحقق من الموديل الخاسر + تحذير عدم وجود تكلفة قماش
        loss_row = next(r for r in payload['models'] if r['model_code'] == 'LOSS-300')
        self.assertEqual(loss_row['profit_status'], 'loss')
        self.assertEqual(Decimal(str(loss_row['profit_per_piece'])), Decimal('-10.0'))
        self.assertEqual(Decimal(str(loss_row['profit_margin_percent'])), Decimal('-14.29'))
        self.assertTrue(len(loss_row['missing_cost_warnings']) >= 1)

        # التحقق من ملخص التقرير
        self.assertEqual(payload['summary']['top_profit_model']['model_code'], 'COST-200')
        self.assertEqual(payload['summary']['loss_models_count'], 1)
        self.assertEqual(payload['summary']['loss_or_low_margin_count'], 1)

        # نجاح الوصول لحساب Sudo + التحقق من تحذيرات الموديل غير المسعّر M-101
        res_sudo = self._client_for(self.sudo_user).get('/api/reports/model-costing/?search=M-101')
        self.assertEqual(res_sudo.status_code, status.HTTP_200_OK)
        m1_row = res_sudo.data['models'][0]
        self.assertFalse(m1_row['is_priced'])
        self.assertIsNone(m1_row['profit_per_piece'])
        self.assertTrue(
            any('سعر بيع القطعة' in w for w in m1_row['missing_cost_warnings'])
        )

    def test_costing_audit_log_masked_for_unauthorized_viewers(self):
        """أي سجل مراقبة يخص تقرير التكلفة والربحية يُشوّش على السيرفر لغير حاملي الصلاحية العليا."""
        AuditLog.objects.create(
            user_id_ref=self.costing_user.client_id,
            user_name=self.costing_user.username,
            user_full_name=self.costing_user.real_name,
            section=COSTING_AUDIT_SECTION,
            action_type='export',
            action='تصدير تقرير التكلفة والربحية',
            target_name='COST-200',
            details='تصدير تكلفة 61.50 وهامش ربح 38.5%',
            changes=[{'field': 'profit', 'label': 'الربح', 'old': '0', 'new': '3850'}],
        )

        # مستخدم عادي لديه view_audit_logs بدون view_model_costing_profitability -> تشويش كامل
        res_plain = self._client_for(self.plain_user).get('/api/audit-logs/')
        self.assertEqual(res_plain.status_code, status.HTTP_200_OK)
        results = res_plain.data.get('results', res_plain.data)
        costing_entry = next(
            (e for e in results if e.get('section') == COSTING_AUDIT_SECTION),
            None,
        )
        self.assertIsNotNone(costing_entry)
        self.assertTrue(costing_entry.get('masked'))
        self.assertEqual(costing_entry['details'], COSTING_AUDIT_MASKED_MESSAGE)
        self.assertEqual(costing_entry['targetName'], '***')
        self.assertNotIn('61.50', str(costing_entry))

        # حامل الصلاحية العليا يرى السجل كاملاً دون تشويش
        res_vip = self._client_for(self.costing_user).get('/api/audit-logs/')
        self.assertEqual(res_vip.status_code, status.HTTP_200_OK)
        vip_results = res_vip.data.get('results', res_vip.data)
        vip_entry = next(
            (e for e in vip_results if e.get('section') == COSTING_AUDIT_SECTION),
            None,
        )
        self.assertIsNotNone(vip_entry)
        self.assertFalse(vip_entry.get('masked', False))
        self.assertIn('61.50', vip_entry['details'])
