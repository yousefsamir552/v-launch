import io

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from openpyxl import Workbook, load_workbook
from rest_framework import status
from rest_framework.test import APIClient

from .hr_employee_io import (
    EMPLOYEE_SHEET_NAME,
    EMPLOYEE_TEMPLATE_HEADERS,
    EXAMPLE_ROW_NAME,
    INSTRUCTIONS_SHEET_NAME,
    LISTS_SHEET_NAME,
)
from .models import (
    AuditLog,
    HREmployee,
    HRJobTitle,
    RANK_LEVEL_ONE,
    RANK_LEVEL_THREE,
    RANK_LEVEL_TWO,
    RANK_SUDO,
    Role,
    UserProfile,
)


def _make_role(name: str, rank: int = RANK_LEVEL_ONE, **perms):
    return Role.objects.create(
        name=name,
        permissions_json=perms,
        rank_level=rank,
    )


def _make_user(username: str, role: Role, rank: int = RANK_LEVEL_ONE, token: str = ''):
    user = UserProfile.objects.create(
        username=username,
        real_name=f'مستخدم {username}',
        role=role,
        rank_level=rank,
        auth_token=token or f'tok-{username}-import-test',
        is_active=True,
    )
    return user


def _build_xlsx_bytes(headers, rows, sheet_name=EMPLOYEE_SHEET_NAME) -> bytes:
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name
    ws.append(headers)
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


class HREmployeeBulkImportTests(TestCase):
    def setUp(self):
        self.job_sewing = HRJobTitle.objects.create(title='فني ماكينة', department='sewing')
        self.job_cutting = HRJobTitle.objects.create(title='عامل قص', department='cutting')

        # محاسب / مدير موارد بشرية يملك صلاحية الموظفين والرواتب (ليس sudo ليتم تسجيل AuditLog)
        self.hr_payroll_role = _make_role(
            'hr-payroll-mgr',
            rank=RANK_LEVEL_ONE,
            hr_employees=True,
            hr_payroll=True,
        )
        self.hr_manager = _make_user('hr_mgr', self.hr_payroll_role, rank=RANK_LEVEL_ONE)

        # مدخل بيانات يملك صلاحية الموظفين فقط بدون صلاحية الرواتب (المستوى الثالث)
        self.data_entry_role = _make_role(
            'hr-data-entry',
            rank=RANK_LEVEL_THREE,
            hr_employees=True,
            hr_payroll=False,
        )
        self.data_entry = _make_user('data_entry', self.data_entry_role, rank=RANK_LEVEL_THREE)

        # مستخدم مستوى ثالث بصلاحية الرواتب أيضاً لاختبار إخفاء عمود المستويات بشكل مستقل
        self.tier3_payroll_role = _make_role(
            'hr-tier3-payroll',
            rank=RANK_LEVEL_THREE,
            hr_employees=True,
            hr_payroll=True,
        )
        self.tier3_payroll = _make_user('tier3_pay', self.tier3_payroll_role, rank=RANK_LEVEL_THREE)

        # مستخدم مستوى ثاني بصلاحية الموظفين والرواتب
        self.tier2_role = _make_role(
            'hr-tier2',
            rank=RANK_LEVEL_TWO,
            hr_employees=True,
            hr_payroll=True,
        )
        self.tier2_user = _make_user('tier2_mgr', self.tier2_role, rank=RANK_LEVEL_TWO)

        # حساب sudo
        self.sudo_user = UserProfile.objects.create(
            username='sudo',
            real_name='مدير الطوارئ',
            rank_level=RANK_SUDO,
            is_sudo=True,
            auth_token='tok-sudo-import-test',
            is_active=True,
        )

        self.client = APIClient()

    def _auth(self, user: UserProfile):
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {user.auth_token}')

    @staticmethod
    def _workbook_all_text(wb) -> str:
        """جمع كل النصوص الموجودة في جميع أوراق الملف وتعليقات DataValidation للفحص الأمني."""
        parts = []
        for sheet_name in wb.sheetnames:
            parts.append(sheet_name)
            ws = wb[sheet_name]
            for row in ws.iter_rows(values_only=True):
                for val in row:
                    if val is not None:
                        parts.append(str(val))
            for dv in ws.data_validations.dataValidation:
                for attr in ('formula1', 'formula2', 'promptTitle', 'prompt', 'errorTitle', 'error'):
                    val = getattr(dv, attr, None)
                    if val:
                        parts.append(str(val))
        return '\n'.join(parts)

    # ------------------------------------------------------------------
    # 1) تحميل قالب Excel .xlsx والتحقق من الأعمدة والـ Data Validation (Google Sheets + Excel)
    # ------------------------------------------------------------------
    def test_download_import_template_xlsx_with_data_validations(self):
        self._auth(self.hr_manager)
        res = self.client.get('/api/hr-employees/import-template/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn(
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            res['Content-Type'],
        )
        self.assertIn('.xlsx', res['Content-Disposition'])

        wb = load_workbook(io.BytesIO(res.content))
        self.assertEqual(LISTS_SHEET_NAME, 'Lists')
        self.assertIn(EMPLOYEE_SHEET_NAME, wb.sheetnames)
        self.assertIn(INSTRUCTIONS_SHEET_NAME, wb.sheetnames)
        self.assertIn('Lists', wb.sheetnames)

        ws = wb[EMPLOYEE_SHEET_NAME]
        self.assertTrue(ws.views.sheetView[0].rightToLeft)

        headers = [ws.cell(row=1, column=i).value for i in range(1, len(EMPLOYEE_TEMPLATE_HEADERS) + 1)]
        self.assertEqual(headers, EMPLOYEE_TEMPLATE_HEADERS)

        # التحقق من وجود صف المثال الإرشادي في السطر الثاني
        self.assertEqual(ws.cell(row=2, column=1).value, EXAMPLE_ROW_NAME)
        self.assertEqual(str(ws.cell(row=2, column=2).value), '1001')

        # التحقق من ورقة Lists الإنجليزية بحالة hidden عادية (ليست veryHidden) وبدء القيم من الصف 2
        ws_lists = wb['Lists']
        self.assertEqual(ws_lists.sheet_state, 'hidden')
        self.assertEqual(ws_lists.cell(row=1, column=1).value, 'Jobs')
        list_jobs = [
            ws_lists.cell(row=r, column=1).value
            for r in range(2, ws_lists.max_row + 1)
            if ws_lists.cell(row=r, column=1).value
        ]
        self.assertTrue(any('فني ماكينة' in j for j in list_jobs))
        self.assertTrue(any('عامل قص' in j for j in list_jobs))

        # التحقق من أن جميع DataValidations لا تُخفي سهم القائمة (showDropDown ليس True) وتستخدم صيغة Lists القياسية
        validations = list(ws.data_validations.dataValidation)
        self.assertEqual(len(validations), 3)
        for dv in validations:
            self.assertIn(dv.showDropDown, (False, None))
            self.assertTrue(dv.allow_blank)
            self.assertTrue(str(dv.formula1).startswith("='Lists'!$"))
            self.assertIn('$2:$', str(dv.formula1))

        sqrefs = [str(dv.sqref) for dv in validations]
        self.assertTrue(any('C2:C500' in s for s in sqrefs))
        self.assertTrue(any('E2:E500' in s for s in sqrefs))
        self.assertTrue(any('F2:F500' in s for s in sqrefs))

    # ------------------------------------------------------------------
    # 1b) منع تسريب نظام المستويات حسب مستوى المستخدم (Tier 3 / Tier 2 / Tier 1 / Sudo)
    # ------------------------------------------------------------------
    def test_import_template_tier3_has_zero_rank_leakage_and_hides_salary_without_perm(self):
        # أ) مستخدم مستوى ثالث بدون صلاحية رواتب
        self._auth(self.data_entry)
        res = self.client.get('/api/hr-employees/import-template/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        wb = load_workbook(io.BytesIO(res.content))
        ws = wb[EMPLOYEE_SHEET_NAME]
        headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
        self.assertNotIn('نطاق الرؤية والتحكم', headers)
        self.assertNotIn('المرتب الشهري', headers)
        self.assertEqual(
            headers,
            [
                'اسم الموظف',
                'كود البصمة',
                'الوظيفة / القسم',
                'طريقة تطبيق التأخير والخصم',
                'تاريخ التعيين',
                'تاريخ ترك العمل',
            ],
        )

        # التحقق الصارم من عدم وجود أي تسريب في أي ورقة داخل الملف
        full_text = self._workbook_all_text(wb)
        for forbidden in ('نطاق الرؤية', 'المستوى الأول', 'المستوى الثاني', 'المستوى الثالث'):
            self.assertNotIn(forbidden, full_text)

        # التحقق من تحديث مواقع أعمدة DataValidation (الوظيفة = C، طريقة القواعد = D)
        dvs = list(ws.data_validations.dataValidation)
        self.assertEqual(len(dvs), 2)
        for dv in dvs:
            self.assertIn(dv.showDropDown, (False, None))
            self.assertTrue(str(dv.formula1).startswith("='Lists'!$"))
        sqrefs = [str(dv.sqref) for dv in dvs]
        self.assertIn('C2:C500', sqrefs)
        self.assertIn('D2:D500', sqrefs)

        # ب) مستخدم مستوى ثالث مع صلاحية رواتب -> يظهر المرتب ويستمر إخفاء المستويات تماماً
        self._auth(self.tier3_payroll)
        res2 = self.client.get('/api/hr-employees/import-template/')
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        wb2 = load_workbook(io.BytesIO(res2.content))
        ws2 = wb2[EMPLOYEE_SHEET_NAME]
        headers2 = [ws2.cell(row=1, column=c).value for c in range(1, ws2.max_column + 1)]
        self.assertIn('المرتب الشهري', headers2)
        self.assertNotIn('نطاق الرؤية والتحكم', headers2)
        full_text2 = self._workbook_all_text(wb2)
        for forbidden in ('نطاق الرؤية', 'المستوى الأول', 'المستوى الثاني', 'المستوى الثالث'):
            self.assertNotIn(forbidden, full_text2)

    def test_import_template_tier2_shows_only_tier2_and_tier3_never_tier1(self):
        self._auth(self.tier2_user)
        res = self.client.get('/api/hr-employees/import-template/')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        wb = load_workbook(io.BytesIO(res.content))
        ws = wb[EMPLOYEE_SHEET_NAME]
        ws_lists = wb['Lists']

        headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
        self.assertIn('نطاق الرؤية والتحكم', headers)

        ranks_in_lists = [
            ws_lists.cell(row=r, column=3).value
            for r in range(2, ws_lists.max_row + 1)
            if ws_lists.cell(row=r, column=3).value
        ]
        self.assertEqual(len(ranks_in_lists), 2)
        self.assertTrue(any('المستوى الثاني' in r for r in ranks_in_lists))
        self.assertTrue(any('المستوى الثالث' in r for r in ranks_in_lists))

        full_text = self._workbook_all_text(wb)
        self.assertNotIn('المستوى الأول', full_text)

    def test_import_template_tier1_and_sudo_show_all_three_levels(self):
        for user in (self.hr_manager, self.sudo_user):
            self._auth(user)
            res = self.client.get('/api/hr-employees/import-template/')
            self.assertEqual(res.status_code, status.HTTP_200_OK)
            wb = load_workbook(io.BytesIO(res.content))
            ws_lists = wb['Lists']
            ranks_in_lists = [
                ws_lists.cell(row=r, column=3).value
                for r in range(2, ws_lists.max_row + 1)
                if ws_lists.cell(row=r, column=3).value
            ]
            self.assertEqual(len(ranks_in_lists), 3)
            self.assertTrue(any('المستوى الأول' in r for r in ranks_in_lists))
            self.assertTrue(any('المستوى الثاني' in r for r in ranks_in_lists))
            self.assertTrue(any('المستوى الثالث' in r for r in ranks_in_lists))

    def test_bulk_import_enforces_rank_boundaries_for_tier3_and_tier2(self):
        # 1) مستخدم المستوى الثالث يحاول رفع شيت يحتوي على عمود نطاق الرؤية بقيمة المستوى الأول -> يُجبر على المستوى الثالث
        self._auth(self.tier3_payroll)
        xlsx_tier3 = _build_xlsx_bytes(
            EMPLOYEE_TEMPLATE_HEADERS,
            [
                ['موظف من مستوى 3', '7001', 'فني ماكينة', 4000, 'المستوى الأول - إدارة عليا', '', '', ''],
                ['موظف ثاني من مستوى 3', '7002', 'فني ماكينة', 4000, 'المستوى الثاني - إشرافي', '', '', ''],
            ],
        )
        res3 = self.client.post(
            '/api/hr-employees/bulk-import/',
            {'file': SimpleUploadedFile('t3.xlsx', xlsx_tier3)},
            format='multipart',
        )
        self.assertEqual(res3.status_code, status.HTTP_200_OK)
        self.assertEqual(HREmployee.objects.get(employee_code='7001').rank_level, RANK_LEVEL_THREE)
        self.assertEqual(HREmployee.objects.get(employee_code='7002').rank_level, RANK_LEVEL_THREE)

        # 2) مستخدم المستوى الثاني يحاول تعيين موظف للمستوى الأول -> يُمنع تعيين المستوى الأول
        self._auth(self.tier2_user)
        xlsx_tier2 = _build_xlsx_bytes(
            EMPLOYEE_TEMPLATE_HEADERS,
            [
                ['محاولة مستوى أول', '7003', 'فني ماكينة', 5000, 'المستوى الأول - إدارة عليا', '', '', ''],
                ['تعيين مستوى ثاني', '7004', 'فني ماكينة', 5000, 'المستوى الثاني - إشرافي', '', '', ''],
            ],
        )
        res2 = self.client.post(
            '/api/hr-employees/bulk-import/',
            {'file': SimpleUploadedFile('t2.xlsx', xlsx_tier2)},
            format='multipart',
        )
        self.assertEqual(res2.status_code, status.HTTP_200_OK)
        self.assertNotEqual(HREmployee.objects.get(employee_code='7003').rank_level, RANK_LEVEL_ONE)
        self.assertEqual(HREmployee.objects.get(employee_code='7003').rank_level, RANK_LEVEL_THREE)
        self.assertEqual(HREmployee.objects.get(employee_code='7004').rank_level, RANK_LEVEL_TWO)
        self.assertTrue(len(res2.data['errors']) >= 1)

    # ------------------------------------------------------------------
    # 2) استيراد شيت به موظفون مكتملون وناقصون + القيم الافتراضية الذكية
    # ------------------------------------------------------------------
    def test_bulk_import_complete_and_incomplete_employees_with_smart_defaults(self):
        self._auth(self.hr_manager)
        xlsx_bytes = _build_xlsx_bytes(
            EMPLOYEE_TEMPLATE_HEADERS,
            [
                # صف المثال الإرشادي (يجب تجاهله تلقائياً)
                [EXAMPLE_ROW_NAME, '1001', 'فني ماكينة', 5000, 'المستوى الثالث - عام', 'تطبيق القواعد تلقائياً', '2026-01-01', ''],
                # صف فارغ تماماً (يجب تجاهله)
                ['', '', '', '', '', '', '', ''],
                # موظف مكتمل بأرقام عربية وتاريخ تعيين
                ['أحمد علي', '٢٠٠١', f'{self.job_sewing.title} - {self.job_sewing.department_label}', '٦٥٠٠', '', '', '٢٠٢٦-٠٢-١٠', ''],
                # موظف ناقص (بدون وظيفة، بدون كود بصمة، بدون مرتب، بدون رتبة أو طريقة قواعد)
                ['محمود حسن', '', '', '', '', '', '', ''],
                # موظف بكود بصمة ومرتب لكن بدون وظيفة وبمراجعة يدوية
                ['سارة خالد', '2003', '', 4800, 'المستوى الثاني - إشرافي', 'مراجعة يدوية أولاً في الحضور والانصراف', '', ''],
            ],
        )
        uploaded = SimpleUploadedFile(
            'employees_batch.xlsx',
            xlsx_bytes,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )

        res = self.client.post('/api/hr-employees/bulk-import/', {'file': uploaded}, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['created_count'], 3)
        self.assertEqual(res.data['updated_count'], 0)
        self.assertEqual(res.data['incomplete_count'], 2)
        self.assertEqual(res.data['skipped_rows'], 1)  # صف المثال الإرشادي فقط
        self.assertEqual(len(res.data['employees']), 3)

        # التحقق من الموظف المكتمل وتحويل الأرقام العربية إلى إنجليزية والقيم الافتراضية
        emp_complete = HREmployee.objects.get(employee_code='2001')
        self.assertEqual(emp_complete.name, 'أحمد علي')
        self.assertEqual(emp_complete.job_id, self.job_sewing.id)
        self.assertEqual(emp_complete.monthly_salary, 6500.0)
        self.assertEqual(emp_complete.rank_level, RANK_LEVEL_THREE)
        self.assertEqual(emp_complete.rule_application_mode, 'auto')
        self.assertIsNone(emp_complete.shift_start_time)
        self.assertIsNone(emp_complete.shift_end_time)
        self.assertEqual(emp_complete.hire_date.isoformat(), '2026-02-10')
        self.assertIsNone(emp_complete.termination_date)

        # التحقق من الموظف الناقص والقيم الافتراضية
        emp_missing = HREmployee.objects.get(name='محمود حسن')
        self.assertIsNone(emp_missing.employee_code)
        self.assertIsNone(emp_missing.job)
        self.assertEqual(emp_missing.monthly_salary, 0.0)
        self.assertEqual(emp_missing.rank_level, RANK_LEVEL_THREE)
        self.assertEqual(emp_missing.rule_application_mode, 'auto')
        self.assertIsNone(emp_missing.shift_start_time)
        self.assertIsNone(emp_missing.shift_end_time)
        self.assertIsNone(emp_missing.hire_date)
        self.assertFalse(emp_missing.skip_incomplete_review)

        # التحقق من missing_fields في الاستجابة
        by_name = {e['name']: e for e in res.data['employees']}
        self.assertEqual(by_name['أحمد علي']['missing_fields'], [])
        self.assertEqual(
            set(by_name['محمود حسن']['missing_fields']),
            {'job', 'biometric_code', 'monthly_salary'},
        )
        self.assertEqual(by_name['سارة خالد']['missing_fields'], ['job'])
        self.assertEqual(by_name['سارة خالد']['rank_level'], RANK_LEVEL_TWO)
        self.assertEqual(by_name['سارة خالد']['rule_application_mode'], 'manual_review')

        # التحقق من تسجيل AuditLog
        self.assertTrue(
            AuditLog.objects.filter(
                section='الموارد البشرية',
                action_type='import',
                target_name='employees_batch.xlsx',
            ).exists()
        )

    # ------------------------------------------------------------------
    # 3) التحديث الذكي بكود البصمة (Upsert) وملف CSV (UTF-8-BOM / Windows-1256)
    # ------------------------------------------------------------------
    def test_bulk_import_upsert_by_biometric_code_updates_salary_without_duplicates(self):
        self._auth(self.hr_manager)
        emp = HREmployee.objects.create(
            name='كريم طارق',
            employee_code='3050',
            job=self.job_cutting,
            monthly_salary=0.0,
            rank_level=RANK_LEVEL_THREE,
            rule_application_mode='auto',
        )

        # رفع شيت CSV بترميز Windows-1256 يحتوي فقط على كود البصمة والمرتب (بدون الاسم أو الوظيفة)
        csv_text = (
            'اسم الموظف,كود البصمة,الوظيفة / القسم,المرتب الشهري\n'
            ',3050,,7250\n'
        )
        uploaded = SimpleUploadedFile(
            'salaries_update.csv',
            csv_text.encode('cp1256'),
            content_type='text/csv',
        )

        res = self.client.post('/api/hr-employees/bulk-import/', {'file': uploaded}, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['created_count'], 0)
        self.assertEqual(res.data['updated_count'], 1)
        self.assertEqual(res.data['incomplete_count'], 0)
        self.assertEqual(HREmployee.objects.filter(employee_code='3050').count(), 1)

        emp.refresh_from_db()
        self.assertEqual(emp.name, 'كريم طارق')
        self.assertEqual(emp.job_id, self.job_cutting.id)
        self.assertEqual(emp.monthly_salary, 7250.0)
        self.assertEqual(res.data['employees'][0]['missing_fields'], [])

    # ------------------------------------------------------------------
    # 4) احترام صلاحية المرتبات عند الرفع من مستخدم بدون صلاحية رواتب
    # ------------------------------------------------------------------
    def test_bulk_import_ignores_salary_for_user_without_salary_permission(self):
        existing = HREmployee.objects.create(
            name='موظف قديم',
            employee_code='4001',
            job=self.job_sewing,
            monthly_salary=5500.0,
            rank_level=RANK_LEVEL_THREE,
        )

        self._auth(self.data_entry)
        csv_text = (
            '\ufeffاسم الموظف,كود البصمة,الوظيفة / القسم,المرتب الشهري\n'
            'موظف قديم,4001,,99999\n'
            'موظف جديد,4002,عامل قص,8888\n'
        )
        uploaded = SimpleUploadedFile(
            'data_entry.csv',
            csv_text.encode('utf-8'),
            content_type='text/csv',
        )

        res = self.client.post('/api/hr-employees/bulk-import/', {'file': uploaded}, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data['created_count'], 1)
        self.assertEqual(res.data['updated_count'], 1)
        # بالنسبة لمدخل البيانات: لا يظهر monthly_salary كنقص لأنه لا يملك صلاحية الرواتب
        self.assertEqual(res.data['incomplete_count'], 0)

        existing.refresh_from_db()
        self.assertEqual(existing.monthly_salary, 5500.0)

        created = HREmployee.objects.get(employee_code='4002')
        self.assertEqual(created.monthly_salary, 0.0)

        # لكن عند قراءة القائمة من المحاسب الرئيسي، يظهر monthly_salary في missing_fields للموظف الجديد
        self._auth(self.hr_manager)
        list_res = self.client.get('/api/hr-employees/')
        self.assertEqual(list_res.status_code, status.HTTP_200_OK)
        by_code = {item['employee_code']: item for item in list_res.data}
        self.assertEqual(by_code['4002']['missing_fields'], ['monthly_salary'])

    # ------------------------------------------------------------------
    # 5) استكمال سريع (PATCH) + تجاهل النواقص + الحذف الجماعي + AuditLog
    # ------------------------------------------------------------------
    def test_patch_quick_complete_dismiss_and_bulk_delete_incomplete(self):
        self._auth(self.hr_manager)
        emp1 = HREmployee.objects.create(name='ناقص 1', job=None, employee_code=None, monthly_salary=0)
        emp2 = HREmployee.objects.create(name='ناقص 2', job=None, employee_code=None, monthly_salary=0)
        emp3 = HREmployee.objects.create(name='ناقص 3', job=None, employee_code=None, monthly_salary=0)

        # استكمال بيانات emp1 عبر PATCH خفيف بأرقام عربية
        patch_res = self.client.patch(
            f'/api/hr-employees/{emp1.pk}/',
            {
                'job_id': str(self.job_sewing.pk),
                'biometric_code': '٥٠٠١',
                'monthly_salary': '٦٠٠٠',
            },
            format='json',
        )
        self.assertEqual(patch_res.status_code, status.HTTP_200_OK)
        self.assertEqual(patch_res.data['employee_code'], '5001')
        self.assertEqual(patch_res.data['monthly_salary'], 6000.0)
        self.assertEqual(patch_res.data['missing_fields'], [])

        # تجاهل emp2 من قائمة النواقص دون حذفه
        dismiss_res = self.client.post(
            '/api/hr-employees/dismiss-incomplete/',
            {'employee_ids': [emp2.pk]},
            format='json',
        )
        self.assertEqual(dismiss_res.status_code, status.HTTP_200_OK)
        self.assertEqual(dismiss_res.data['dismissed_count'], 1)
        emp2.refresh_from_db()
        self.assertTrue(emp2.skip_incomplete_review)
        self.assertTrue(HREmployee.objects.filter(pk=emp2.pk).exists())

        # تجاهل كل المتبقين بدون تمرير employee_ids -> يلتقط emp3 فقط
        dismiss_all_res = self.client.post('/api/hr-employees/dismiss-incomplete/', {}, format='json')
        self.assertEqual(dismiss_all_res.status_code, status.HTTP_200_OK)
        self.assertEqual(dismiss_all_res.data['dismissed_count'], 1)
        emp3.refresh_from_db()
        self.assertTrue(emp3.skip_incomplete_review)

        # رفض الحذف الجماعي بدون confirm=True
        bad_del = self.client.post(
            '/api/hr-employees/bulk-delete-incomplete/',
            {'employee_ids': [emp2.pk, emp3.pk], 'confirm': False},
            format='json',
        )
        self.assertEqual(bad_del.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(HREmployee.objects.filter(pk__in=[emp2.pk, emp3.pk]).count(), 2)

        # تنفيذ الحذف الجماعي المؤكد والتحقق من الحذف وAuditLog
        del_res = self.client.post(
            '/api/hr-employees/bulk-delete-incomplete/',
            {'employee_ids': [emp2.pk, emp3.client_id], 'confirm': True},
            format='json',
        )
        self.assertEqual(del_res.status_code, status.HTTP_200_OK)
        self.assertEqual(del_res.data['deleted_count'], 2)
        self.assertFalse(HREmployee.objects.filter(pk__in=[emp2.pk, emp3.pk]).exists())
        self.assertTrue(HREmployee.objects.filter(pk=emp1.pk).exists())

        self.assertTrue(
            AuditLog.objects.filter(
                section='الموارد البشرية',
                action_type='delete',
                details__icontains='حذف نهائي',
            ).exists()
        )
