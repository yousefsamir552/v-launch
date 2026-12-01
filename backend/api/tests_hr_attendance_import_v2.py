import io
from datetime import date, time
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from openpyxl import Workbook, load_workbook
from rest_framework import status
from rest_framework.test import APIClient

from .hr_attendance_io import (
    ATTENDANCE_SHEET_NAME,
    ATTENDANCE_TEMPLATE_HEADERS,
    parse_attendance_sheet,
)
from .models import (
    AuditLog,
    HRAttendanceRecord,
    HRAttendanceSettings,
    HREmployee,
    HRJobTitle,
    HRUnmatchedAttendancePunch,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    Role,
    UserProfile,
)


def _build_xlsx(headers, rows, sheet_name=ATTENDANCE_SHEET_NAME) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name
    if headers is not None:
        ws.append(headers)
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


class HRAttendanceImportV2Tests(TestCase):
    def setUp(self):
        self.job = HRJobTitle.objects.create(title='عامل تشغيل', department='sewing')
        self.settings = HRAttendanceSettings.objects.create(
            official_start_time=time(8, 0),
            official_end_time=time(17, 0),
            weekly_off_day='Sunday',
            rules_json=[
                {
                    'id': 'late-10',
                    'violation_type': 'late_arrival',
                    'from_minutes': 1,
                    'to_minutes': 30,
                    'deduction_type': 'days',
                    'deduction_value': 0.25,
                    'apply_mode': 'auto',
                },
                {
                    'id': 'abs-2',
                    'violation_type': 'absence',
                    'from_minutes': 0,
                    'to_minutes': 0,
                    'deduction_type': 'days',
                    'deduction_value': 2,
                    'apply_mode': 'manual_review',
                },
            ],
        )

        self.hr_role = Role.objects.create(
            name='hr-attendance-mgr',
            permissions_json={'hr_attendance': True, 'hr_employees': True},
            rank_level=RANK_LEVEL_ONE,
        )
        self.hr_user = UserProfile.objects.create(
            username='hr_att_mgr',
            real_name='مدير الحضور',
            role=self.hr_role,
            rank_level=RANK_LEVEL_ONE,
            auth_token='tok-hr-att-v2-test',
            is_active=True,
        )

        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {self.hr_user.auth_token}')

    # ------------------------------------------------------------------
    # 1) قالب الحضور الفارغ الجديد (4 أعمدة فقط و0 صفوف بيانات — RTL)
    # ------------------------------------------------------------------
    def test_download_empty_attendance_template_xlsx(self):
        # يعمل بنجاح حتى مع عدم وجود أي موظفين نشطين في النظام
        self.assertEqual(HREmployee.objects.count(), 0)

        for endpoint in (
            '/api/hr-attendance/import-template/',
            '/api/hr-attendance-records/template/?month=2026-11',
        ):
            res = self.client.get(endpoint)
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            self.assertIn(
                'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                res['Content-Type'],
            )
            self.assertIn('.xlsx', res['Content-Disposition'])

            wb = load_workbook(io.BytesIO(res.content))
            ws = wb.active
            self.assertTrue(ws.views.sheetView[0].rightToLeft)
            self.assertEqual(ws.max_column, 4)
            self.assertEqual(ws.max_row, 1)

            headers = [ws.cell(row=1, column=i).value for i in range(1, 5)]
            self.assertEqual(headers, ATTENDANCE_TEMPLATE_HEADERS)
            self.assertEqual(
                headers,
                ['كود البصمة', 'التاريخ', 'وقت الحضور', 'وقت الانصراف'],
            )
            # 0 صفوف بيانات حقيقية
            data_rows = list(ws.iter_rows(min_row=2, values_only=True))
            self.assertEqual(data_rows, [])

    # ------------------------------------------------------------------
    # 2) استيراد القالب ذو الـ 4 أعمدة + شيت البصمة الخام (7 أعمدة، '-'، HH:MM:SS، أرقام عربية)
    # ------------------------------------------------------------------
    def test_import_4col_template_and_raw_7col_fingerprint_sheet(self):
        emp1 = HREmployee.objects.create(
            name='أحمد علي',
            employee_code='101',
            job=self.job,
            monthly_salary=5000,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 10, 1),
            is_active=True,
        )
        emp2 = HREmployee.objects.create(
            name='محمود حسن',
            employee_code='102',
            job=self.job,
            monthly_salary=5500,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 10, 1),
            is_active=True,
        )

        # أ) استيراد القالب الجديد بـ 4 أعمدة فقط بدون اسم موظف + أرقام عربية + HH:MM:SS
        xlsx_4col = _build_xlsx(
            ['كود البصمة', 'التاريخ', 'وقت الحضور', 'وقت الانصراف'],
            [
                ['١٠١', '٢٠٢٦-١٠-٠١', '٠٧:٤٤:٤٢', '١٧:٠٢:١٨'],
                ['102', '2026-10-01', '08:15', '-'],
            ],
        )
        upload_4 = SimpleUploadedFile(
            'template_4col.xlsx',
            xlsx_4col,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        with patch('django.utils.timezone.localdate', return_value=date(2026, 10, 5)):
            res1 = self.client.post(
                '/api/hr-attendance-records/upload-sheet/',
                {'file': upload_4},
                format='multipart',
            )
        self.assertEqual(res1.status_code, status.HTTP_200_OK, res1.data)
        self.assertEqual(res1.data['error_count'], 0)

        rec1 = HRAttendanceRecord.objects.get(employee=emp1, date=date(2026, 10, 1))
        self.assertEqual(rec1.status, 'present')
        self.assertEqual(rec1.check_in, time(7, 44, 42))
        self.assertEqual(rec1.check_out, time(17, 2, 18))

        # بصمة واحدة فقط + '-' في الانصراف -> missing_punch (ولا تتحول لغياب)
        rec2 = HRAttendanceRecord.objects.get(employee=emp2, date=date(2026, 10, 1))
        self.assertEqual(rec2.status, 'missing_punch')
        self.assertEqual(rec2.check_in, time(8, 15, 0))
        self.assertIsNone(rec2.check_out)
        self.assertEqual(rec2.review_status, 'pending_review')

        # ب) استيراد شيت جهاز البصمة الخام مباشرةً بـ 7 أعمدة (تجاهل «اليوم» و«ساعات العمل»)
        raw_7col = _build_xlsx(
            ['التاريخ', 'اليوم', 'كود الموظف', 'وقت الحضور', 'وقت الانصراف', 'ساعات العمل', 'الحالة'],
            [
                ['2026-10-02', 'الجمعة', '101', '07:55:10', '17:05:30', '09:10', 'حاضر'],
                ['2026-10-02', 'الجمعة', '102', '-', '17:00:15', '-', 'حاضر'],
                ['2026-10-03', 'السبت', '101', '-', '-', '-', 'غياب'],
            ],
            sheet_name='DeviceExport',
        )
        upload_7 = SimpleUploadedFile(
            'raw_device_export.xlsx',
            raw_7col,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        with patch('django.utils.timezone.localdate', return_value=date(2026, 10, 5)):
            res2 = self.client.post(
                '/api/hr-attendance-records/upload-sheet/',
                {'file': upload_7},
                format='multipart',
            )
        self.assertEqual(res2.status_code, status.HTTP_200_OK, res2.data)
        self.assertEqual(res2.data['error_count'], 0)

        r1_oct2 = HRAttendanceRecord.objects.get(employee=emp1, date=date(2026, 10, 2))
        self.assertEqual(r1_oct2.status, 'present')
        self.assertEqual(r1_oct2.check_in, time(7, 55, 10))
        self.assertEqual(r1_oct2.check_out, time(17, 5, 30))

        # بصمة انصراف فقط مع '-' في الحضور حتى لو عمود الحالة يقول "حاضر" -> missing_punch
        r2_oct2 = HRAttendanceRecord.objects.get(employee=emp2, date=date(2026, 10, 2))
        self.assertEqual(r2_oct2.status, 'missing_punch')
        self.assertIsNone(r2_oct2.check_in)
        self.assertEqual(r2_oct2.check_out, time(17, 0, 15))
        self.assertEqual(r2_oct2.review_status, 'pending_review')

        r1_oct3 = HRAttendanceRecord.objects.get(employee=emp1, date=date(2026, 10, 3))
        self.assertEqual(r1_oct3.status, 'absent')

    # ------------------------------------------------------------------
    # 3) دمج البصمات المتكررة + الغياب التلقائي للأيام المفقودة مع احترام الأحد ونطاق التعيين
    # ------------------------------------------------------------------
    def test_duplicate_punch_merge_and_auto_absence_with_weekly_off_and_employment_bounds(self):
        # موظف نشط من بداية الشهر
        emp_active = HREmployee.objects.create(
            name='كريم طارق',
            employee_code='201',
            job=self.job,
            monthly_salary=6000,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 11, 1),
            is_active=True,
        )
        # موظف بدأ يوم 2026-11-04 وانتهى يوم 2026-11-06
        emp_bounded = HREmployee.objects.create(
            name='سعيد منتصر',
            employee_code='202',
            job=self.job,
            monthly_salary=5000,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 11, 4),
            termination_date=date(2026, 11, 6),
            is_active=True,
        )
        # موظف غير نشط لا يُنشأ له غياب تلقائي
        emp_inactive = HREmployee.objects.create(
            name='موظف موقوف',
            employee_code='203',
            job=self.job,
            monthly_salary=4000,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 11, 1),
            is_active=False,
        )

        # إجازة مدفوعة مسجلة مسبقاً لـ emp_active يوم الثلاثاء 2026-11-03 (يجب ألا تتحول لغياب)
        HRAttendanceRecord.objects.create(
            employee=emp_active,
            date=date(2026, 11, 3),
            status='leave',
            is_excused=True,
            absence_decision='paid_company',
            review_status='approved',
        )

        # أسبوع نوفمبر 2026:
        # 2026-11-01: الأحد (إجازة أسبوعية)
        # 2026-11-02: الإثنين -> 3 بصمات متكررة لـ emp_active (أول=07:45:10، آخر=17:12:40)
        # 2026-11-03: الثلاثاء -> إجازة مدفوعة مسبقاً لـ emp_active
        # 2026-11-04: الأربعاء -> بصمة واحدة لـ emp_active (missing_punch)
        # 2026-11-05: الخميس -> مفقود من الشيت -> غياب تلقائي
        # 2026-11-06: الجمعة -> مفقود من الشيت -> غياب تلقائي
        # 2026-11-07: السبت -> مفقود من الشيت -> غياب تلقائي
        # 2026-11-08: الأحد -> إجازة أسبوعية تلقائية (leave وليست absent!)
        xlsx_bytes = _build_xlsx(
            ['كود البصمة', 'التاريخ', 'وقت الحضور', 'وقت الانصراف'],
            [
                ['201', '2026-11-02', '07:45:10', '11:30:00'],
                ['201', '2026-11-02', '12:00:00', '-'],
                ['201', '2026-11-02', '13:00:00', '17:12:40'],
                ['201', '2026-11-04', '07:58:00', '-'],
            ],
        )

        # التحقق المباشر من محلل الشيت أيضاً
        parsed = parse_attendance_sheet('dup.xlsx', xlsx_bytes)
        self.assertEqual(len(parsed['rows']), 2)
        self.assertEqual(parsed['rows'][0]['check_in'], time(7, 45, 10))
        self.assertEqual(parsed['rows'][0]['check_out'], time(17, 12, 40))
        self.assertEqual(parsed['rows'][1]['status'], 'missing_punch')

        upload = SimpleUploadedFile(
            'nov_week.xlsx',
            xlsx_bytes,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        # الشهر مفتوح حتى يوم الأحد 2026-11-08 (لا تُسجّل غيابات للأيام المستقبلية بعد 11-08)
        with patch('django.utils.timezone.localdate', return_value=date(2026, 11, 8)):
            res = self.client.post(
                '/api/hr-attendance-records/upload-sheet/',
                {'file': upload},
                format='multipart',
            )
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertGreater(res.data['auto_absent'], 0)

        # 1) دمج 3 بصمات ليوم الإثنين 11-02 -> أول حضور وآخر انصراف
        rec_mon = HRAttendanceRecord.objects.get(employee=emp_active, date=date(2026, 11, 2))
        self.assertEqual(rec_mon.status, 'present')
        self.assertEqual(rec_mon.check_in, time(7, 45, 10))
        self.assertEqual(rec_mon.check_out, time(17, 12, 40))

        # 2) الإجازة المدفوعة المسجلة مسبقاً يوم 11-03 محفوظة كما هي
        rec_tue = HRAttendanceRecord.objects.get(employee=emp_active, date=date(2026, 11, 3))
        self.assertEqual(rec_tue.status, 'leave')
        self.assertEqual(rec_tue.absence_decision, 'paid_company')

        # 3) يوم 11-04 له بصمة واحدة -> يظل missing_punch ولا يتحول لغياب
        rec_wed = HRAttendanceRecord.objects.get(employee=emp_active, date=date(2026, 11, 4))
        self.assertEqual(rec_wed.status, 'missing_punch')
        self.assertEqual(rec_wed.review_status, 'pending_review')

        # 4) أيام 11-05، 11-06، 11-07 المفقودة من الشيت -> غياب تلقائي
        for absent_day in (date(2026, 11, 5), date(2026, 11, 6), date(2026, 11, 7)):
            rec_abs = HRAttendanceRecord.objects.get(employee=emp_active, date=absent_day)
            self.assertEqual(rec_abs.status, 'absent')
            self.assertEqual(rec_abs.review_status, 'pending_review')

        # 5) يوم الأحد 2026-11-08 يُسجل إجازة أسبوعية (leave) وليس غياباً (مع خصم نصف يوم للـ 3 أيام غياب)
        rec_sun = HRAttendanceRecord.objects.get(employee=emp_active, date=date(2026, 11, 8))
        self.assertEqual(rec_sun.status, 'leave')
        self.assertTrue(rec_sun.is_excused)
        self.assertEqual(rec_sun.absence_decision, 'paid_company')
        self.assertEqual(rec_sun.sunday_deduction_days, 0.5)

        # يوم الأحد 2026-11-01 لم يُسجل غياباً أبداً
        self.assertFalse(
            HRAttendanceRecord.objects.filter(
                employee=emp_active, date=date(2026, 11, 1), status='absent'
            ).exists()
        )
        # لا غياب للأيام المستقبلية بعد today (2026-11-08)
        self.assertFalse(
            HRAttendanceRecord.objects.filter(
                employee=emp_active, date__gt=date(2026, 11, 8)
            ).exists()
        )

        # 6) احترام نطاق عمل emp_bounded (فقط من 11-04 إلى 11-06)
        bounded_dates = sorted(
            HRAttendanceRecord.objects.filter(employee=emp_bounded, status='absent')
            .values_list('date', flat=True)
        )
        self.assertEqual(
            bounded_dates,
            [date(2026, 11, 4), date(2026, 11, 5), date(2026, 11, 6)],
        )

        # 7) الموظف غير النشط لا يُنشأ له أي سجل غياب
        self.assertEqual(HRAttendanceRecord.objects.filter(employee=emp_inactive).count(), 0)

    # ------------------------------------------------------------------
    # 4) الأكواد غير المعروفة لا تعطل الرفع + الحفظ بدون تكرار + resolve + dismiss + AuditLog
    # ------------------------------------------------------------------
    def test_unmatched_biometric_codes_flow_resolve_and_dismiss(self):
        emp_known = HREmployee.objects.create(
            name='طارق نبيل',
            employee_code='301',
            job=self.job,
            monthly_salary=5000,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 10, 1),
            is_active=True,
        )
        # موظف موجود بالنظام لكن بدون كود بصمة بعد
        emp_no_code = HREmployee.objects.create(
            name='ياسر جمال',
            employee_code=None,
            job=self.job,
            monthly_salary=4800,
            rank_level=RANK_LEVEL_THREE,
            hire_date=date(2026, 10, 1),
            is_active=True,
        )

        # شيت يخلط بين كود معروف (301) وأكواد غير معروفة (9001 و 9002 و 9003) مع تكرار تاريخ لـ 9001
        xlsx_mixed = _build_xlsx(
            ['كود البصمة', 'التاريخ', 'وقت الحضور', 'وقت الانصراف'],
            [
                ['301', '2026-10-05', '07:55:00', '17:05:00'],
                ['9001', '2026-10-05', '08:05:00', '12:00:00'],
                ['9001', '2026-10-05', '13:00:00', '17:10:00'],
                ['9001', '2026-10-06', '07:50:00', '-'],
                ['9002', '2026-10-05', '08:00:00', '17:00:00'],
                ['9003', '2026-10-05', '08:00:00', '17:00:00'],
            ],
        )
        upload = SimpleUploadedFile(
            'mixed_with_unknowns.xlsx',
            xlsx_mixed,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        with patch('django.utils.timezone.localdate', return_value=date(2026, 10, 6)):
            res = self.client.post(
                '/api/hr-attendance-records/upload-sheet/',
                {'file': upload},
                format='multipart',
            )
        # الرفع ينجح بالكامل بدون رفض ولا أخطاء تعطل باقي الموظفين
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data['error_count'], 0)
        self.assertEqual(res.data['unmatched_codes_count'], 3)
        self.assertEqual(res.data['unmatched_codes'], ['9001', '9002', '9003'])

        # بصمة الموظف المعروف 301 حُفظت بنجاح
        rec_known = HRAttendanceRecord.objects.get(employee=emp_known, date=date(2026, 10, 5))
        self.assertEqual(rec_known.status, 'present')
        self.assertEqual(rec_known.check_in, time(7, 55, 0))
        self.assertEqual(rec_known.check_out, time(17, 5, 0))

        # الأكواد غير المعروفة محفوظة في HRUnmatchedAttendancePunch بدون تكرار لنفس الكود والتاريخ
        self.assertEqual(
            HRUnmatchedAttendancePunch.objects.filter(biometric_code='9001').count(),
            2,
        )
        p_9001_oct5 = HRUnmatchedAttendancePunch.objects.get(
            biometric_code='9001', work_date=date(2026, 10, 5)
        )
        self.assertEqual(p_9001_oct5.check_in, time(8, 5, 0))
        self.assertEqual(p_9001_oct5.check_out, time(17, 10, 0))

        # إعادة رفع نفس الكود والتاريخ لا تسبب تكراراً
        upload_again = SimpleUploadedFile(
            'repeat_unknown.xlsx',
            _build_xlsx(
                ['كود البصمة', 'التاريخ', 'وقت الحضور', 'وقت الانصراف'],
                [['9001', '2026-10-05', '07:50:00', '17:20:00']],
            ),
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        with patch('django.utils.timezone.localdate', return_value=date(2026, 10, 6)):
            res_repeat = self.client.post(
                '/api/hr-attendance-records/upload-sheet/',
                {'file': upload_again},
                format='multipart',
            )
        self.assertEqual(res_repeat.status_code, status.HTTP_200_OK)
        self.assertEqual(
            HRUnmatchedAttendancePunch.objects.filter(biometric_code='9001', work_date=date(2026, 10, 5)).count(),
            1,
        )
        p_9001_oct5.refresh_from_db()
        self.assertEqual(p_9001_oct5.check_in, time(7, 50, 0))
        self.assertEqual(p_9001_oct5.check_out, time(17, 20, 0))

        # 1) GET /api/hr-attendance/unmatched/
        list_res = self.client.get('/api/hr-attendance/unmatched/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        self.assertEqual(list_res.data['total_codes'], 3)
        self.assertEqual(list_res.data['total_punches'], 4)
        item_9001 = next(i for i in list_res.data['items'] if i['biometric_code'] == '9001')
        self.assertEqual(item_9001['days_count'], 2)
        self.assertEqual(item_9001['dates'], ['2026-10-05', '2026-10-06'])

        # 2) POST /api/hr-attendance/unmatched/resolve/ — ربط 9001 بالموظف emp_no_code
        with patch('django.utils.timezone.localdate', return_value=date(2026, 10, 6)):
            resolve_res = self.client.post(
                '/api/hr-attendance/unmatched/resolve/',
                {
                    'biometric_code': '9001',
                    'employee_id': emp_no_code.client_id,
                    'update_employee_code': True,
                },
                format='json',
            )
        self.assertEqual(resolve_res.status_code, status.HTTP_200_OK, resolve_res.data)
        self.assertTrue(resolve_res.data['employee_code_updated'])
        self.assertEqual(resolve_res.data['resolved_punches'], 2)
        self.assertEqual(resolve_res.data['remaining_codes'], 2)

        # تم تحديث كود بصمة الموظف واستيراد بصماته وحذفها من قائمة المراجعة
        emp_no_code.refresh_from_db()
        self.assertEqual(emp_no_code.employee_code, '9001')
        self.assertFalse(HRUnmatchedAttendancePunch.objects.filter(biometric_code='9001').exists())

        resolved_oct5 = HRAttendanceRecord.objects.get(employee=emp_no_code, date=date(2026, 10, 5))
        self.assertEqual(resolved_oct5.status, 'present')
        self.assertEqual(resolved_oct5.check_in, time(7, 50, 0))
        self.assertEqual(resolved_oct5.check_out, time(17, 20, 0))

        resolved_oct6 = HRAttendanceRecord.objects.get(employee=emp_no_code, date=date(2026, 10, 6))
        self.assertEqual(resolved_oct6.status, 'missing_punch')
        self.assertEqual(resolved_oct6.check_in, time(7, 50, 0))
        self.assertIsNone(resolved_oct6.check_out)

        # 3) POST /api/hr-attendance/unmatched/dismiss/ — حذف كود واحد (9002) مع AuditLog
        audit_before = AuditLog.objects.count()
        dismiss_one = self.client.post(
            '/api/hr-attendance/unmatched/dismiss/',
            {'biometric_code': '9002'},
            format='json',
        )
        self.assertEqual(dismiss_one.status_code, status.HTTP_200_OK, dismiss_one.data)
        self.assertEqual(dismiss_one.data['dismissed_codes'], ['9002'])
        self.assertEqual(dismiss_one.data['remaining_codes'], 1)
        self.assertFalse(HRUnmatchedAttendancePunch.objects.filter(biometric_code='9002').exists())
        self.assertTrue(HRUnmatchedAttendancePunch.objects.filter(biometric_code='9003').exists())
        self.assertGreater(AuditLog.objects.count(), audit_before)

        # 4) POST /api/hr-attendance/unmatched/dismiss/ — مسح الكل مع AuditLog
        audit_before_all = AuditLog.objects.count()
        dismiss_all = self.client.post(
            '/api/hr-attendance/unmatched/dismiss/',
            {'dismiss_all': True},
            format='json',
        )
        self.assertEqual(dismiss_all.status_code, status.HTTP_200_OK, dismiss_all.data)
        self.assertEqual(dismiss_all.data['dismissed_codes'], ['9003'])
        self.assertEqual(dismiss_all.data['remaining_codes'], 0)
        self.assertEqual(HRUnmatchedAttendancePunch.objects.count(), 0)
        self.assertGreater(AuditLog.objects.count(), audit_before_all)
