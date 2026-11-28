"""اختبارات آلية لحزمة:
1) قرار المشرف على يوم الإجازة الأسبوعية (weekly_off_override: default / deduct_1 / deduct_2) وتأثيره في المرتب.
2) سجل المراحل والتراجع الذري الآمن للموديلات (model_stage_rollback + Snapshot دائم في ModelStageRollbackLog وAuditLog).
"""

from datetime import date, time
from decimal import Decimal

from django.test import TestCase
from rest_framework.test import APIClient

from .models import (
    AuditLog,
    CuttingRecord,
    Fabric,
    FabricColor,
    FabricTransaction,
    HRAttendanceRecord,
    HRAttendanceSettings,
    HREmployee,
    HRJobTitle,
    ModelItem,
    ModelStageRollbackLog,
    PrintDispatch,
    QCRecord,
    Role,
    SewingDispatch,
    UserProfile,
)


class WeeklyOffOverridePayrollTests(TestCase):
    def setUp(self):
        self.hr_role = Role.objects.create(
            name='مشرف موارد بشرية',
            permissions_json={
                'can_manage_hr': True,
                'hr_attendance': True,
                'hr_payroll': True,
            },
        )
        self.hr_user = UserProfile(
            username='hr_sup_wo',
            real_name='مشرف الحضور',
            role=self.hr_role,
            role_title=self.hr_role.name,
            auth_token='tok-hr-sup-wo-1',
            is_active=True,
            rank_level=1,
        )
        self.hr_user.set_password('pass1234')
        self.hr_user.save()

        self.settings = HRAttendanceSettings.get_solo()
        self.settings.weekly_off_day = 'Sunday'
        self.settings.official_start_time = time(8, 0)
        self.settings.official_end_time = time(17, 0)
        self.settings.save()

        self.job = HRJobTitle.objects.create(title='عامل مكن', department='sewing')
        self.emp = HREmployee.objects.create(
            employee_code='WO-001',
            name='أحمد اختبار الأحد',
            job=self.job,
            monthly_salary=3000.0,  # أجر اليوم = 100 ج.م
            hire_date=date(2025, 1, 1),
            is_active=True,
            rank_level=3,
        )

        # تعبئة شهر مارس 2026 بالكامل (حضور كل أيام العمل، والأحد إجازة أسبوعية: 1, 8, 15, 22, 29 مارس)
        for day in range(1, 32):
            d = date(2026, 3, day)
            if d.weekday() == 6:  # الأحد
                HRAttendanceRecord.objects.create(
                    employee=self.emp,
                    date=d,
                    status='leave',
                    is_excused=True,
                    absence_decision='paid_company',
                    weekly_off_override='default',
                    review_status='auto_applied',
                )
            else:
                HRAttendanceRecord.objects.create(
                    employee=self.emp,
                    date=d,
                    check_in=time(8, 0),
                    check_out=time(17, 0),
                    status='present',
                    review_status='auto_applied',
                )

        # أسبوع فبراير السابق لضمان استحقاق أول أحد (1 مارس)
        for day in range(23, 29):
            HRAttendanceRecord.objects.create(
                employee=self.emp,
                date=date(2026, 2, day),
                check_in=time(8, 0),
                check_out=time(17, 0),
                status='present',
                review_status='auto_applied',
            )

        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.hr_user.auth_token}')

    def _preview_row(self, emp_code='WO-001', month='2026-03'):
        res = self.client.get(f'/api/hr-payroll-snapshots/preview/?month={month}')
        self.assertEqual(res.status_code, 200)
        for row in res.data['rows']:
            if row['employee_code'] == emp_code:
                return row
        self.fail(f'Employee {emp_code} not found in payroll preview')

    def test_weekly_off_override_deduct_1_and_deduct_2_full_month(self):
        # 1) الوضع التلقائي (default): شهر مكتمل بلا غياب => 30 يوماً = 3000 ج.م
        row_default = self._preview_row()
        self.assertEqual(row_default['earned_days'], 30.0)
        self.assertEqual(row_default['sunday_deduction_days'], 0.0)
        self.assertEqual(row_default['net_pay'], 3000.0)

        sunday_rec = HRAttendanceRecord.objects.get(employee=self.emp, date=date(2026, 3, 8))

        # 2) إلغاء إجازة الأحد — خصم يوم واحد (deduct_1)
        patch1 = self.client.patch(
            f'/api/hr-attendance-records/{sunday_rec.client_id}/',
            {'weekly_off_override': 'deduct_1'},
            format='json',
        )
        self.assertEqual(patch1.status_code, 200)
        self.assertEqual(patch1.data['weekly_off_override'], 'deduct_1')
        self.assertEqual(patch1.data['sunday_deduction_days'], 1.0)
        self.assertIn('خصم يوم واحد', patch1.data['sunday_deduction_note'])

        row_d1 = self._preview_row()
        self.assertEqual(row_d1['sunday_deduction_days'], 1.0)
        self.assertEqual(row_d1['earned_days'], 29.0)
        self.assertEqual(row_d1['net_pay'], 2900.0)

        # 3) إلغاء إجازة الأحد — خصم يومين (deduct_2)
        patch2 = self.client.patch(
            f'/api/hr-attendance-records/{sunday_rec.client_id}/',
            {'weekly_off_override': 'deduct_2'},
            format='json',
        )
        self.assertEqual(patch2.status_code, 200)
        self.assertEqual(patch2.data['weekly_off_override'], 'deduct_2')
        self.assertEqual(patch2.data['sunday_deduction_days'], 2.0)
        self.assertIn('خصم يومين', patch2.data['sunday_deduction_note'])

        row_d2 = self._preview_row()
        self.assertEqual(row_d2['sunday_deduction_days'], 2.0)
        self.assertEqual(row_d2['earned_days'], 28.0)
        self.assertEqual(row_d2['net_pay'], 2800.0)

        # 4) العودة للتلقائي (default) تعيد الراتب كاملاً
        patch3 = self.client.patch(
            f'/api/hr-attendance-records/{sunday_rec.client_id}/',
            {'weekly_off_override': 'default'},
            format='json',
        )
        self.assertEqual(patch3.status_code, 200)
        self.assertEqual(patch3.data['sunday_deduction_days'], 0.0)
        row_back = self._preview_row()
        self.assertEqual(row_back['earned_days'], 30.0)
        self.assertEqual(row_back['net_pay'], 3000.0)

    def test_weekly_off_override_partial_month_new_hire_saturday_only(self):
        # عامل جديد عُيّن يوم السبت 2026-03-07 ونزل السبت فقط قبل الأحد 2026-03-08
        new_emp = HREmployee.objects.create(
            employee_code='WO-NEW',
            name='عامل جديد السبت فقط',
            job=self.job,
            monthly_salary=3000.0,
            hire_date=date(2026, 3, 7),
            termination_date=date(2026, 3, 8),
            is_active=True,
            rank_level=3,
        )
        HRAttendanceRecord.objects.create(
            employee=new_emp,
            date=date(2026, 3, 7),
            check_in=time(8, 0),
            check_out=time(17, 0),
            status='present',
            review_status='auto_applied',
        )
        sunday_rec = HRAttendanceRecord.objects.create(
            employee=new_emp,
            date=date(2026, 3, 8),
            status='leave',
            is_excused=True,
            absence_decision='paid_company',
            weekly_off_override='default',
            review_status='auto_applied',
        )

        # تلقائي: حضر السبت (1) + الأحد مدفوع (1) = يومين (200 ج.م)
        row_auto = self._preview_row(emp_code='WO-NEW')
        self.assertEqual(row_auto['earned_days'], 2.0)
        self.assertEqual(row_auto['net_pay'], 200.0)

        # إلغاء إجازة الأحد (خصم يوم) => يُعامل كيوم غير مدفوع => يأخذ يوم السبت فقط (100 ج.م)
        self.client.patch(
            f'/api/hr-attendance-records/{sunday_rec.client_id}/',
            {'weekly_off_override': 'deduct_1'},
            format='json',
        )
        row_d1 = self._preview_row(emp_code='WO-NEW')
        self.assertEqual(row_d1['earned_days'], 1.0)
        self.assertEqual(row_d1['net_pay'], 100.0)

        # إلغاء إجازة الأحد (خصم يومين) => غير مدفوع + يوم جزاء إضافي => 0.0
        self.client.patch(
            f'/api/hr-attendance-records/{sunday_rec.client_id}/',
            {'weekly_off_override': 'deduct_2'},
            format='json',
        )
        row_d2 = self._preview_row(emp_code='WO-NEW')
        self.assertEqual(row_d2['earned_days'], 0.0)
        self.assertEqual(row_d2['net_pay'], 0.0)


class ModelStageRollbackTests(TestCase):
    def setUp(self):
        self.normal_role = Role.objects.create(
            name='مدير عمليات بدون تراجع',
            permissions_json={
                'design_view': True,
                'design_edit': True,
                'cutting_view': True,
                'cutting_edit': True,
                'qc_view': True,
                'qc_edit': True,
                'printing_view': True,
                'printing_edit': True,
                'sewing_view': True,
                'sewing_edit': True,
                'manage_permissions': True,  # لا يمنح model_stage_rollback تلقائياً
            },
        )
        self.rollback_role = Role.objects.create(
            name='مشرف تراجع مراحل',
            permissions_json={
                'model_stage_rollback': True,
            },
        )

        self.normal_user = UserProfile(
            username='ops_no_undo',
            real_name='مدير بدون صلاحية تراجع',
            role=self.normal_role,
            role_title=self.normal_role.name,
            auth_token='tok-no-undo-1',
            is_active=True,
            rank_level=1,
        )
        self.normal_user.set_password('pass1234')
        self.normal_user.save()

        self.rollback_user = UserProfile(
            username='undo_supervisor',
            real_name='مشرف التراجع المعتمد',
            role=self.rollback_role,
            role_title=self.rollback_role.name,
            auth_token='tok-undo-sup-2',
            is_active=True,
            rank_level=1,
        )
        self.rollback_user.set_password('pass1234')
        self.rollback_user.save()

        self.sudo_user = UserProfile(
            username='sudo',
            real_name='الإدارة العليا',
            role=self.normal_role,
            is_sudo=True,
            is_active=True,
            auth_token='tok-sudo-undo-9',
            rank_level=0,
        )
        self.sudo_user.set_password('sudopass123')
        self.sudo_user.save()

        # إنشاء قماش ولون وحركة صرف للموديل لاختبار الاسترداد عند الرجوع للتصميم
        self.fabric = Fabric.objects.create(name='قطن سنجل ليكرا', unit='كجم')
        self.color = FabricColor.objects.create(
            fabric=self.fabric,
            color_code='BLK-01',
            color_name='أسود',
            quantity=50.0,
            price_per_unit=Decimal('200.00'),
        )

        # موديل واصل لمرحلة المكن (sewing) مروراً بـ: القص -> عد قبل الطباعة -> المطبعة -> عد بعد الطباعة -> المكن
        self.model = ModelItem.objects.create(
            model_code='MOD-UNDO-100',
            model_type='رجالي',
            status='في قسم المكن',
            garment_composition='single',
            garment_parts=['single'],
            part_stages={'single': 'sewing'},
            total_cut_pieces=200,
            count_before_print=198,
            count_after_print=195,
            print_house='مطبعة النور',
            sewing_workshop='ورشة الأمل',
            sewing_pieces_count=195,
        )
        FabricTransaction.objects.create(
            color=self.color,
            fabric=self.fabric,
            model=self.model,
            model_code_ref=self.model.model_code,
            operation='deduct',
            amount=25.0,
            notes='صرف قماش للقص',
        )
        CuttingRecord.objects.create(
            model=self.model,
            spread_number=1,
            part_type='single',
            cutter_name='أحمد مقصدار',
            spreader_name='محمد فراش',
            layers_count=50,
            pieces_per_layer=4,
            pieces_count=200,
            layer_weight=25.0,
        )
        QCRecord.objects.create(
            model=self.model,
            stage='before_print',
            part_type='single',
            color_name='أسود',
            size='L',
            pieces_cut=200,
            counted_pieces=198,
            defect_pieces=2,
            checked_by='فاحص 1',
        )
        PrintDispatch.objects.create(
            model=self.model,
            print_house='مطبعة النور',
            piece_type='single',
            pieces_count=198,
            received_pieces=198,
            status='تم الاستلام بالمصنع',
        )
        QCRecord.objects.create(
            model=self.model,
            stage='after_print',
            part_type='single',
            color_name='أسود',
            size='L',
            pieces_cut=198,
            counted_pieces=195,
            defect_pieces=3,
            checked_by='فاحص 2',
        )
        SewingDispatch.objects.create(
            model=self.model,
            workshop_name='ورشة الأمل',
            piece_type='single',
            pieces_count=195,
            expected_delivery_date=date(2026, 4, 10),
            status='في ورشة المكن',
        )

    def _client(self, token):
        c = APIClient()
        c.credentials(HTTP_AUTHORIZATION=f'Bearer {token}')
        return c

    def test_unauthorized_user_gets_403_on_rollback_endpoints(self):
        self.assertFalse(self.normal_role.get_permissions_dict()['model_stage_rollback'])
        self.assertFalse(self.normal_user.has_perm('model_stage_rollback'))

        c = self._client(self.normal_user.auth_token)
        r_prev = c.get(f'/api/models/{self.model.client_id}/rollback-preview/')
        self.assertEqual(r_prev.status_code, 403)

        r_exec = c.post(
            f'/api/models/{self.model.client_id}/rollback-stage/',
            {'target_stage': 'qc_after_print', 'reason': 'محاولة غير مصرح بها'},
            format='json',
        )
        self.assertEqual(r_exec.status_code, 403)

        r_logs = c.get('/api/model-stage-rollbacks/')
        self.assertEqual(r_logs.status_code, 403)

    def test_rollback_one_step_and_two_steps_with_snapshot_and_audit_log(self):
        c = self._client(self.rollback_user.auth_token)

        # 1) معاينة قبل التنفيذ
        prev_res = c.get(f'/api/models/{self.model.client_id}/rollback-preview/')
        self.assertEqual(prev_res.status_code, 200)
        self.assertEqual(prev_res.data['current_stage'], 'sewing')
        target_keys = [t['stage'] for t in prev_res.data['available_targets']]
        self.assertEqual(
            target_keys,
            ['qc_after_print', 'printing', 'qc_before_print', 'cutting', 'design'],
        )

        # رفض بدون سبب
        bad_res = c.post(
            f'/api/models/{self.model.client_id}/rollback-stage/',
            {'target_stage': 'qc_after_print', 'reason': '   '},
            format='json',
        )
        self.assertEqual(bad_res.status_code, 400)

        # 2) تراجع خطوة واحدة: sewing -> qc_after_print
        res1 = c.post(
            f'/api/models/{self.model.client_id}/rollback-stage/',
            {'target_stage': 'qc_after_print', 'reason': 'تعديل أعداد الفرز بعد الطباعة'},
            format='json',
        )
        self.assertEqual(res1.status_code, 200)
        self.model.refresh_from_db()
        self.assertEqual(self.model.status, 'العد بعد الطباعة')
        self.assertEqual(self.model.part_stages, {'single': 'qc_after_print'})
        # تم مسح SewingDispatch فقط مع الحفاظ على المراحل السابقة
        self.assertEqual(self.model.sewing_dispatches.count(), 0)
        self.assertEqual(self.model.qc_records.filter(stage='after_print').count(), 1)
        self.assertEqual(self.model.dispatches.count(), 1)
        self.assertEqual(self.model.qc_records.filter(stage='before_print').count(), 1)
        self.assertEqual(self.model.cutting_records.count(), 1)

        # تحقق من حفظ Snapshot في ModelStageRollbackLog و AuditLog
        log1 = ModelStageRollbackLog.objects.filter(model_code='MOD-UNDO-100').first()
        self.assertIsNotNone(log1)
        self.assertEqual(log1.from_stage, 'sewing')
        self.assertEqual(log1.to_stage, 'qc_after_print')
        self.assertEqual(log1.deleted_records_snapshot['counts_summary']['sewing_dispatches'], 1)
        self.assertEqual(len(log1.deleted_records_snapshot['sewing_dispatches']), 1)

        audit1 = AuditLog.objects.filter(
            action_type='model_stage_rollback', target_name='MOD-UNDO-100'
        ).first()
        self.assertIsNotNone(audit1)
        self.assertIn('تعديل أعداد الفرز بعد الطباعة', audit1.details)

        # 3) تراجع خطوتين: qc_after_print -> qc_before_print
        res2 = c.post(
            f'/api/models/{self.model.client_id}/rollback-stage/',
            {'target_stage': 'qc_before_print', 'reason': 'إعادة توجيه المطبعة'},
            format='json',
        )
        self.assertEqual(res2.status_code, 200)
        self.model.refresh_from_db()
        self.assertEqual(self.model.status, 'العد قبل الطباعة')
        self.assertEqual(self.model.part_stages, {'single': 'qc_before_print'})
        self.assertEqual(self.model.qc_records.filter(stage='after_print').count(), 0)
        self.assertEqual(self.model.dispatches.count(), 0)
        # المراحل السابقة محفوظة بدون مساس
        self.assertEqual(self.model.qc_records.filter(stage='before_print').count(), 1)
        self.assertEqual(self.model.cutting_records.count(), 1)

        # قراءة سجل التراجعات عبر الـ Endpoint
        logs_res = c.get('/api/model-stage-rollbacks/')
        self.assertEqual(logs_res.status_code, 200)
        self.assertEqual(len(logs_res.data), 2)

    def test_sudo_rollback_to_design_refunds_fabric_and_logs_both_tables(self):
        c = self._client(self.sudo_user.auth_token)
        res = c.post(
            f'/api/models/{self.model.client_id}/rollback-stage/',
            {'target_stage': 'design', 'reason': 'إلغاء القص وإعادة التصميم بالكامل'},
            format='json',
        )
        self.assertEqual(res.status_code, 200)
        self.model.refresh_from_db()
        self.color.refresh_from_db()

        self.assertEqual(self.model.status, 'مرحلة التصميم')
        self.assertEqual(self.model.part_stages, {})
        self.assertEqual(self.model.total_cut_pieces, 0)
        self.assertEqual(self.model.cutting_records.count(), 0)
        self.assertEqual(self.model.qc_records.count(), 0)
        self.assertEqual(self.model.dispatches.count(), 0)
        self.assertEqual(self.model.sewing_dispatches.count(), 0)
        # تم عكس استهلاك القماش المخصوم (50 + 25 = 75)
        self.assertEqual(self.color.quantity, 75.0)

        # حفظ في ModelStageRollbackLog و AuditLog حتى عند التنفيذ بحساب sudo
        rlog = ModelStageRollbackLog.objects.filter(model_code='MOD-UNDO-100', to_stage='design').first()
        self.assertIsNotNone(rlog)
        self.assertEqual(len(rlog.deleted_records_snapshot['fabric_refunds']), 1)
        self.assertEqual(rlog.deleted_records_snapshot['fabric_refunds'][0]['quantity'], 25.0)

        alog = AuditLog.objects.filter(
            action_type='model_stage_rollback', target_name='MOD-UNDO-100'
        ).first()
        self.assertIsNotNone(alog)
        self.assertIn('إلغاء القص وإعادة التصميم بالكامل', alog.details)
