import calendar
from decimal import Decimal, ROUND_HALF_UP
from .views_common import *
from .views_common import _truthy_permission_keys, _accessory_price_snapshot
from .hr_attendance_io import (
    absence_extra_penalty_days,
    effective_absence_decision,
    is_attended_record,
    is_excused_unpaid_record,
    is_pending_absence_record,
)
from .hr_employee_io import (
    allowed_import_rank_levels,
    build_employee_import_template_xlsx,
    clean_biometric_code,
    compute_employee_missing_fields,
    format_job_option_label,
    normalize_lookup_key,
    parse_employee_import_sheet,
    parse_import_salary,
    to_latin_digits,
)


def _next_month_key(month_key: str) -> str:
    y, m = (int(p) for p in month_key.split('-'))
    if m == 12:
        return f'{y + 1:04d}-01'
    return f'{y:04d}-{m + 1:02d}'


def _add_months(base_date: date, offset: int) -> date:
    total = (base_date.year * 12 + (base_date.month - 1)) + offset
    y, m_zero = divmod(total, 12)
    m = m_zero + 1
    last_day = calendar.monthrange(y, m)[1]
    return date(y, m, min(base_date.day, last_day))


def _split_amount_decimal(total_val, count: int):
    total_dec = Decimal(str(total_val)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    if count <= 1:
        return [total_dec]
    base_part = (total_dec / Decimal(count)).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    parts = [base_part for _ in range(count - 1)]
    last_part = (total_dec - sum(parts, Decimal('0.00'))).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
    parts.append(last_part)
    return parts


def _sync_employee_bonus_plans(employee, raw_plan_ids):
    if raw_plan_ids is None:
        return
    if not isinstance(raw_plan_ids, list):
        return
    resolved = []
    for pid in raw_plan_ids:
        plan = resolve_by_id(HRBonusPlan, pid)
        if plan is not None:
            resolved.append(plan)
    employee.recurring_bonus_plans.set(resolved)


def _sync_carryover_debts_for_month(month_key: str, rows_json: list, emp_by_ext_id: dict):
    """
    ترحيل الرصيد السالب من الشهر المغلق كمديونية دقيقة بالقرش للشهر التالي
    مع منع التكرار نهائياً (Idempotency) باستخدام source_month.
    """
    next_month = _next_month_key(month_key)
    ny, nm = (int(p) for p in next_month.split('-'))
    next_start = date(ny, nm, 1)

    existing_qs = HRLoan.objects.filter(
        source_month=month_key, loan_kind='carryover_debt'
    ).order_by('installment_number', 'id')
    existing_by_emp = {}
    for item in existing_qs:
        existing_by_emp.setdefault(item.employee_id, []).append(item)

    seen_emp_ids = set()
    for row in rows_json:
        emp = emp_by_ext_id.get(str(row.get('employee_id') or ''))
        if not emp:
            continue
        exact_net = Decimal(str(row.get('exact_net_pay', row.get('net_pay', 0)))).quantize(
            Decimal('0.01'), rounding=ROUND_HALF_UP
        )
        if exact_net < Decimal('0.00'):
            seen_emp_ids.add(emp.id)
            debt = abs(exact_net)
            existing_list = existing_by_emp.get(emp.id, [])
            if len(existing_list) == 1:
                rec = existing_list[0]
                rec.date = next_start
                rec.amount = float(debt)
                rec.total_amount = float(debt)
                rec.installments_count = 1
                rec.installment_number = 1
                rec.parent_loan = None
                rec.notes = f'مديونية مرحّلة من شهر {month_key}'
                rec.save()
            elif len(existing_list) > 1:
                # إعادة توزيع المديونية المحدّثة على نفس عدد الأقساط بدون إنشاء تكرار.
                count = len(existing_list)
                parts = _split_amount_decimal(debt, count)
                root = existing_list[0]
                root.date = next_start
                root.amount = float(parts[0])
                root.total_amount = float(debt)
                root.installments_count = count
                root.installment_number = 1
                root.parent_loan = None
                root.notes = f'مديونية مرحّلة من شهر {month_key} (قسط 1/{count})'
                root.save()
                for idx, child in enumerate(existing_list[1:], start=2):
                    child.date = _add_months(next_start, idx - 1)
                    child.amount = float(parts[idx - 1])
                    child.total_amount = float(debt)
                    child.installments_count = count
                    child.installment_number = idx
                    child.parent_loan = root
                    child.notes = f'مديونية مرحّلة من شهر {month_key} (قسط {idx}/{count})'
                    child.save()
            else:
                HRLoan.objects.create(
                    employee=emp,
                    date=next_start,
                    amount=float(debt),
                    total_amount=float(debt),
                    loan_kind='carryover_debt',
                    installments_count=1,
                    installment_number=1,
                    source_month=month_key,
                    notes=f'مديونية مرحّلة من شهر {month_key}',
                )

    # أي موظف كانت له مديونية مرحّلة من هذا الشهر وأصبح رصيده >= 0 بعد التعديل: تُلغى مديونيته تلقائياً.
    for emp_id, items in existing_by_emp.items():
        if emp_id not in seen_emp_ids:
            for item in items:
                item.delete()


def _reapply_affected_months(settings_obj, employee, target_date):
    """إعادة تطبيق القواعد لشهر التاريخ المستهدف + الشهر التالي إذا كان التاريخ ضمن آخر 6 أيام من الشهر."""
    if not employee or not target_date:
        return
    month_start, month_end = month_bounds(target_date)
    reapply_employee_month(
        settings_obj, employee, month_start, month_end, preserve_decisions=True
    )
    if (month_end - target_date).days < 6:
        next_day = month_end + timedelta(days=1)
        next_start, next_end = month_bounds(next_day)
        reapply_employee_month(
            settings_obj, employee, next_start, next_end, preserve_decisions=True
        )


def _month_key_for(target_date) -> str:
    if not target_date:
        return ''
    if hasattr(target_date, 'strftime'):
        return target_date.strftime('%Y-%m')
    return str(target_date)[:7]


def _locked_month_error(target_date):
    """يمنع تعديل حضور أو جزاءات أو سُلف شهر معتمد ومغلق في HRPayrollSnapshot."""
    m_key = _month_key_for(target_date)
    if m_key and HRPayrollSnapshot.objects.filter(month=m_key, is_locked=True).exists():
        return Response(
            {'detail': f'تم اعتماد وإغلاق كشف رواتب شهر {m_key} ولا يمكن تعديل بياناته إلا بعد إعادة فتح الشهر.'},
            status=status.HTTP_400_BAD_REQUEST,
        )
    return None

class HRJobTitleViewSet(BasePermViewSet):
    """وظائف المصنع: إضافة/تعديل/حذف، مع منع حذف وظيفة مرتبطة بموظفين."""
    queryset = HRJobTitle.objects.all()
    serializer_class = HRJobTitleSerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'jobs'

    def create(self, request, *args, **kwargs):
        data = request.data
        title = str(data.get('title') or '').strip()
        department = str(data.get('department') or '').strip()
        if not title:
            return Response({'detail': 'اسم الوظيفة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        if department not in HR_DEPARTMENT_LABELS:
            return Response({'detail': 'القسم المحدد غير صحيح'}, status=status.HTTP_400_BAD_REQUEST)
        if HRJobTitle.objects.filter(title__iexact=title, department=department).exists():
            return Response({'detail': 'هذه الوظيفة مسجلة بالفعل في نفس القسم'}, status=status.HTTP_400_BAD_REQUEST)
        obj = HRJobTitle.objects.create(
            client_id=(data.get('id') or data.get('client_id') or None),
            title=title,
            department=department,
        )
        return Response(HRJobTitleSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        data = request.data
        title = obj.title
        department = obj.department
        if data.get('title') is not None:
            title = str(data.get('title') or '').strip()
            if not title:
                return Response({'detail': 'اسم الوظيفة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        if data.get('department') is not None:
            department = str(data.get('department') or '').strip()
            if department not in HR_DEPARTMENT_LABELS:
                return Response({'detail': 'القسم المحدد غير صحيح'}, status=status.HTTP_400_BAD_REQUEST)
        if HRJobTitle.objects.filter(title__iexact=title, department=department).exclude(pk=obj.pk).exists():
            return Response({'detail': 'هذه الوظيفة مسجلة بالفعل في نفس القسم'}, status=status.HTTP_400_BAD_REQUEST)
        obj.title = title
        obj.department = department
        obj.save()
        return Response(HRJobTitleSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        if obj.employees.exists():
            return Response(
                {'detail': 'لا يمكن حذف هذه الوظيفة لوجود موظفين مرتبطين بها. يرجى نقل الموظفين إلى وظيفة أخرى أولاً.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class HREmployeeViewSet(BasePermViewSet):
    """ملفات الموظفين مع التحقق من كود البصمة وقواعد تطبيق الخصم."""
    queryset = HREmployee.objects.select_related('job').all()
    serializer_class = HREmployeeSerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'employees'

    def get_queryset(self):
        return rank_scoped_queryset(
            HREmployee.objects.select_related('job').prefetch_related('recurring_bonus_plans').all(),
            self.request,
        )

    def create(self, request, *args, **kwargs):
        data = request.data
        name = str(data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم الموظف مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        job = resolve_by_id(HRJobTitle, data.get('job_id') or data.get('job'))
        if not job:
            return Response({'detail': 'يرجى اختيار وظيفة صحيحة للموظف'}, status=status.HTTP_400_BAD_REQUEST)
        if not can_edit_employee_salary(request):
            # تحديد مرتب الموظف يتطلب صلاحية الرواتب حتى لا يصبح تجاوزاً للصلاحيات.
            return Response(
                {'detail': 'لا تملك صلاحية تحديد مرتب الموظف (صلاحية الرواتب مطلوبة).'},
                status=status.HTTP_403_FORBIDDEN,
            )
        try:
            salary = parse_finite_float(data.get('monthly_salary'), 'المرتب الشهري', default=0.0, minimum=0.0, allow_zero=False)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        employee_code = str(data.get('employee_code') or '').strip()
        if employee_code and HREmployee.objects.filter(employee_code=employee_code).exists():
            return Response({'detail': 'كود الموظف / ID البصمة مستخدم بالفعل'}, status=status.HTTP_400_BAD_REQUEST)

        mode = data.get('rule_application_mode') or 'auto'
        if mode not in ('auto', 'manual_review'):
            mode = 'auto'

        rank, rank_error = resolve_rank_for_grant(request, data.get('rank_level'))
        if rank_error:
            return rank_error

        obj = HREmployee(
            client_id=(data.get('id') or data.get('client_id') or None),
            employee_code=employee_code,
            name=name,
            job=job,
            monthly_salary=salary,
            rule_application_mode=mode,
            national_id=data.get('national_id') or None,
            phone=data.get('phone') or None,
            photo=clean_image_value(data.get('photo') or '', 'hr', 'صورة الموظف') or None,
            notes=data.get('notes') or None,
            is_active=bool(data.get('is_active', True)),
            rank_level=rank,
        )
        birth_date = data.get('birth_date')
        if birth_date:
            obj.birth_date = parse_date(str(birth_date))
        hire_date = data.get('hire_date')
        if hire_date:
            obj.hire_date = parse_date(str(hire_date))
        termination_date = data.get('termination_date')
        if termination_date:
            obj.termination_date = parse_date(str(termination_date))
        if obj.hire_date and obj.termination_date and obj.termination_date < obj.hire_date:
            return Response(
                {'detail': 'تاريخ ترك العمل لا يمكن أن يسبق تاريخ التعيين'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if data.get('shift_start_time'):
            obj.shift_start_time = parse_time_value(data.get('shift_start_time'))
        if data.get('shift_end_time'):
            obj.shift_end_time = parse_time_value(data.get('shift_end_time'))
        if data.get('late_grace_minutes') not in (None, ''):
            try:
                obj.late_grace_minutes = max(0, int(data.get('late_grace_minutes')))
            except (TypeError, ValueError):
                pass
        if data.get('late_grace_period_months') not in (None, ''):
            try:
                obj.late_grace_period_months = max(1, int(data.get('late_grace_period_months')))
            except (TypeError, ValueError):
                pass
        obj.save()
        _sync_employee_bonus_plans(obj, data.get('recurring_bonus_plan_ids'))
        return Response(
            HREmployeeSerializer(obj, context={'request': request}).data,
            status=status.HTTP_201_CREATED,
        )

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        if not can_manage_target(request, obj.rank_level):
            return Response(
                {'detail': 'لا تملك صلاحية تعديل موظف بهذه الرتبة'},
                status=status.HTTP_403_FORBIDDEN,
            )
        data = request.data.copy()
        if 'monthly_salary' in data and not can_edit_employee_salary(request):
            # رفض صريح بدلاً من الإسقاط الصامت: لا نُظهر نجاحاً زائفاً للمستخدم
            # ولا نسمح بتعديل جزئي يوهم بحفظ المرتب بينما لم يُحفظ فعلاً.
            return Response(
                {'detail': 'لا تملك صلاحية تعديل المرتب الشهري (صلاحية الرواتب مطلوبة).'},
                status=status.HTTP_403_FORBIDDEN,
            )

        if data.get('name') is not None:
            name = str(data.get('name') or '').strip()
            if not name:
                return Response({'detail': 'اسم الموظف مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
            obj.name = name
        if data.get('job_id') is not None or data.get('job') is not None:
            job = resolve_by_id(HRJobTitle, data.get('job_id') or data.get('job'))
            if not job:
                return Response({'detail': 'يرجى اختيار وظيفة صحيحة'}, status=status.HTTP_400_BAD_REQUEST)
            obj.job = job
        if data.get('monthly_salary') is not None:
            raw_sal = to_latin_digits(data.get('monthly_salary'))
            try:
                salary = parse_finite_float(raw_sal, 'المرتب الشهري', default=0.0, minimum=0.0, allow_zero=False)
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            obj.monthly_salary = salary
        if data.get('rule_application_mode') is not None:
            mode = data.get('rule_application_mode') or 'auto'
            obj.rule_application_mode = mode if mode in ('auto', 'manual_review') else 'auto'
        raw_code_present = ('employee_code' in data) or ('biometric_code' in data)
        if raw_code_present:
            raw_code_val = data.get('employee_code') if 'employee_code' in data else data.get('biometric_code')
            code = clean_biometric_code(raw_code_val)
            if code:
                if HREmployee.objects.exclude(pk=obj.pk).filter(employee_code=code).exists():
                    return Response({'detail': 'كود الموظف / ID البصمة مستخدم بالفعل'}, status=status.HTTP_400_BAD_REQUEST)
                obj.employee_code = code
            # إذا تُرك الحقل فارغاً نحتفظ بالكود الحالي بدلاً من تفريغه
        if 'skip_incomplete_review' in data:
            obj.skip_incomplete_review = parse_bool_flag(data.get('skip_incomplete_review'), default=False)
        if 'national_id' in data:
            obj.national_id = data.get('national_id') or None
        if 'phone' in data:
            obj.phone = data.get('phone') or None
        if 'photo' in data:
            obj.photo = clean_image_value(data.get('photo') or '', 'hr', 'صورة الموظف') or None
        if 'notes' in data:
            obj.notes = data.get('notes') or None
        if 'is_active' in data:
            obj.is_active = bool(data.get('is_active'))
        if 'birth_date' in data:
            bd = data.get('birth_date')
            obj.birth_date = parse_date(str(bd)) if bd else None
        if 'hire_date' in data:
            hd = data.get('hire_date')
            obj.hire_date = parse_date(str(hd)) if hd else None
        if 'termination_date' in data:
            td = data.get('termination_date')
            obj.termination_date = parse_date(str(td)) if td else None
        if obj.hire_date and obj.termination_date and obj.termination_date < obj.hire_date:
            return Response(
                {'detail': 'تاريخ ترك العمل لا يمكن أن يسبق تاريخ التعيين'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if 'shift_start_time' in data:
            val = data.get('shift_start_time')
            obj.shift_start_time = parse_time_value(val) if val else None
        if 'shift_end_time' in data:
            val = data.get('shift_end_time')
            obj.shift_end_time = parse_time_value(val) if val else None
        if 'late_grace_minutes' in data:
            val = data.get('late_grace_minutes')
            if val in (None, ''):
                obj.late_grace_minutes = None
            else:
                try:
                    obj.late_grace_minutes = max(0, int(val))
                except (TypeError, ValueError):
                    pass
        if 'late_grace_period_months' in data:
            val = data.get('late_grace_period_months')
            if val in (None, ''):
                obj.late_grace_period_months = None
            else:
                try:
                    obj.late_grace_period_months = max(1, int(val))
                except (TypeError, ValueError):
                    pass
        if data.get('rank_level') not in (None, ''):
            new_rank, rank_error = resolve_rank_for_grant(request, data.get('rank_level'))
            if rank_error:
                return rank_error
            obj.rank_level = new_rank
        obj.save()
        if 'recurring_bonus_plan_ids' in data:
            _sync_employee_bonus_plans(obj, data.get('recurring_bonus_plan_ids'))
        return Response(HREmployeeSerializer(obj, context={'request': request}).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        if not can_manage_target(request, obj.rank_level):
            return Response(
                {'detail': 'لا تملك صلاحية حذف موظف بهذه الرتبة'},
                status=status.HTTP_403_FORBIDDEN,
            )
        obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @staticmethod
    def _resolve_employee_ids(queryset, raw_ids):
        """حل قائمة معرفات الموظفين (سواء كانت أرقام PK أو client_id نصية) ضمن queryset مقيّد."""
        if not isinstance(raw_ids, (list, tuple)):
            return []
        int_ids = []
        str_ids = []
        for item in raw_ids:
            if item is None:
                continue
            s_val = str(item).strip()
            if not s_val:
                continue
            str_ids.append(s_val)
            if s_val.isdigit():
                int_ids.append(int(s_val))
        if not int_ids and not str_ids:
            return []
        q = Q()
        if int_ids:
            q |= Q(pk__in=int_ids)
        if str_ids:
            q |= Q(client_id__in=str_ids)
        return list(queryset.filter(q).distinct())

    @action(detail=False, methods=['get'], url_path='import-template')
    def import_template(self, request):
        """تحميل قالب Excel (.xlsx) منسق RTL مع قوائم Data Validation مخصصة حسب مستوى وصلاحيات المستخدم."""
        jobs = list(HRJobTitle.objects.all().order_by('department', 'title', 'id'))
        xlsx_bytes = build_employee_import_template_xlsx(
            jobs,
            viewer_rank=get_viewer_rank(request),
            include_salary=can_edit_employee_salary(request),
        )
        response = HttpResponse(
            xlsx_bytes,
            content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        )
        response['Content-Disposition'] = 'attachment; filename="hr_employees_import_template.xlsx"'
        return response

    @action(detail=False, methods=['post'], url_path='bulk-import')
    def bulk_import(self, request):
        """
        استيراد الموظفين بالجملة من ملف .xlsx أو .csv مع:
        - تطبيق القيم الافتراضية الذكية (المستوى الثالث، تطبيق القواعد تلقائياً، الوردية الفارغة).
        - التحديث الذكي بكود البصمة (Upsert للخانات الممتلئة فقط بدون تكرار).
        - احترام صلاحية الرواتب can_edit_employee_salary بأمان.
        """
        upload = (
            request.FILES.get('file')
            or request.FILES.get('sheet')
            or request.FILES.get('attachment')
        )
        if not upload:
            return Response(
                {'detail': 'لم يتم إرفاق ملف الاستيراد.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        filename = str(upload.name or '').strip()
        lower_name = filename.lower()
        if not lower_name.endswith(('.xlsx', '.xlsm', '.csv')):
            return Response(
                {'detail': 'صيغة الملف غير مدعومة. المسموح: Excel (.xlsx) أو CSV (.csv).'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if upload.size and upload.size > 10 * 1024 * 1024:
            return Response(
                {'detail': 'حجم الملف أكبر من الحد المسموح (10 ميجابايت).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            content = upload.read()
        except Exception:
            return Response(
                {'detail': 'تعذر قراءة الملف المرفوع.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            parsed = parse_employee_import_sheet(filename, content)
        except Exception:
            return Response(
                {'detail': 'تعذر تحليل الملف. تأكد من سلامة ملف Excel أو CSV وتطابق الأعمدة.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        rows = parsed['rows']
        skipped_rows = int(parsed['skipped_rows'] or 0)
        errors = list(parsed['errors'] or [])

        # فهرسة الوظائف المسجلة في النظام للمطابقة المرنة
        jobs = list(HRJobTitle.objects.all().order_by('id'))
        job_lookup = {}
        for job in jobs:
            variants = (
                format_job_option_label(job),
                f'{job.title} ({job.department_label})',
                f'{job.title} / {job.department_label}',
                f'{job.title} {job.department_label}',
                job.title,
                str(job.pk),
                job.client_id or '',
            )
            for variant in variants:
                key = normalize_lookup_key(variant)
                if key and key not in job_lookup:
                    job_lookup[key] = job

        # فهرسة الموظفين الموجودين بكود البصمة لمنع التكرار ودعم التحديث الذكي (Upsert)
        all_by_code = {}
        for existing_emp in HREmployee.objects.select_related('job').all():
            code_key = clean_biometric_code(existing_emp.employee_code).casefold()
            if code_key:
                all_by_code[code_key] = existing_emp

        user_can_salary = can_edit_employee_salary(request)
        viewer_rank = get_viewer_rank(request)
        allowed_ranks = set(allowed_import_rank_levels(viewer_rank))
        can_set_rank = len(allowed_ranks) > 0
        created_count = 0
        updated_count = 0
        affected_employees = []
        affected_pks = set()

        with transaction.atomic():
            for row in rows:
                row_num = row['row_number']
                name = row['name']
                code = row['biometric_code']
                code_key = code.casefold() if code else ''

                existing = all_by_code.get(code_key) if code_key else None

                # معالجة الوظيفة إن وُجدت في الصف
                resolved_job = None
                if row['job_raw']:
                    resolved_job = job_lookup.get(normalize_lookup_key(row['job_raw']))
                    if resolved_job is None:
                        errors.append({
                            'row': row_num,
                            'field': 'job',
                            'message': (
                                f"الصف {row_num}: الوظيفة «{row['job_raw']}» غير مسجلة في النظام "
                                "— تم الحفظ بدون وظيفة لاستكمالها لاحقاً."
                            ),
                        })

                # معالجة المرتب فقط لمن يملك صلاحية تعديل المرتبات
                parsed_salary = None
                if user_can_salary and row['salary_has_value']:
                    sal_val, sal_err = parse_import_salary(row['salary_raw'])
                    if sal_err:
                        errors.append({
                            'row': row_num,
                            'field': 'monthly_salary',
                            'message': f"الصف {row_num}: {sal_err}.",
                        })
                    elif sal_val is not None and sal_val > 0:
                        parsed_salary = sal_val
                    elif sal_val is not None and sal_val < 0:
                        errors.append({
                            'row': row_num,
                            'field': 'monthly_salary',
                            'message': f"الصف {row_num}: المرتب الشهري لا يمكن أن يكون سالباً.",
                        })

                # معالجة التواريخ
                hire_dt = row['hire_date_parsed']
                if row['hire_date_raw'] and hire_dt is None:
                    errors.append({
                        'row': row_num,
                        'field': 'hire_date',
                        'message': f"الصف {row_num}: صيغة تاريخ التعيين «{row['hire_date_raw']}» غير صحيحة (المطلوب YYYY-MM-DD).",
                    })
                term_dt = row['termination_date_parsed']
                if row['termination_date_raw'] and term_dt is None:
                    errors.append({
                        'row': row_num,
                        'field': 'termination_date',
                        'message': f"الصف {row_num}: صيغة تاريخ ترك العمل «{row['termination_date_raw']}» غير صحيحة (المطلوب YYYY-MM-DD).",
                    })

                # معالجة الرتبة الهرمية (نطاق الرؤية والتحكم) — مخفية وممنوعة تماماً عن المستوى الثالث
                parsed_rank = row['rank_parsed'] if can_set_rank else None
                if can_set_rank and row['rank_raw'] and parsed_rank is None:
                    errors.append({
                        'row': row_num,
                        'field': 'rank_level',
                        'message': f"الصف {row_num}: قيمة نطاق الرؤية «{row['rank_raw']}» غير معروفة — تم استخدام القيمة الافتراضية.",
                    })

                if existing is not None:
                    # التحقق من صلاحية الرتبة قبل التعديل على موظف موجود
                    if not can_manage_target(request, existing.rank_level):
                        skipped_rows += 1
                        errors.append({
                            'row': row_num,
                            'field': 'biometric_code',
                            'message': f"الصف {row_num}: لا تملك صلاحية تعديل الموظف صاحب كود البصمة {code}.",
                        })
                        continue

                    # التحديث الذكي: تحديث الخانات الممتلئة فقط دون مسح البيانات السابقة
                    if name:
                        existing.name = name
                    if resolved_job is not None:
                        existing.job = resolved_job
                    if user_can_salary and parsed_salary is not None:
                        existing.monthly_salary = parsed_salary
                    if row['rule_mode_parsed'] in ('auto', 'manual_review'):
                        existing.rule_application_mode = row['rule_mode_parsed']
                    if can_set_rank and parsed_rank is not None:
                        if parsed_rank in allowed_ranks:
                            existing.rank_level = parsed_rank
                        else:
                            errors.append({
                                'row': row_num,
                                'field': 'rank_level',
                                'message': f"الصف {row_num}: لا تملك صلاحية تعيين هذا النطاق — تم الإبقاء على القيمة الحالية.",
                            })
                    if hire_dt is not None:
                        existing.hire_date = hire_dt
                    if term_dt is not None:
                        effective_hire = existing.hire_date
                        if effective_hire and term_dt < effective_hire:
                            errors.append({
                                'row': row_num,
                                'field': 'termination_date',
                                'message': f"الصف {row_num}: تاريخ ترك العمل يسبق تاريخ التعيين وتم تجاهله.",
                            })
                        else:
                            existing.termination_date = term_dt
                    if row['phone']:
                        existing.phone = row['phone']
                    if row['national_id']:
                        existing.national_id = row['national_id']
                    if row['notes']:
                        existing.notes = row['notes']

                    # إعادة تفعيل المراجعة إذا بقيت بيانات ناقصة بعد التحديث
                    if compute_employee_missing_fields(existing, include_salary=True):
                        existing.skip_incomplete_review = False

                    existing.save()
                    updated_count += 1
                    if existing.pk not in affected_pks:
                        affected_pks.add(existing.pk)
                        affected_employees.append(existing)
                else:
                    # إنشاء موظف جديد (يتطلب اسم الموظف فقط)
                    if not name:
                        skipped_rows += 1
                        errors.append({
                            'row': row_num,
                            'field': 'name',
                            'message': f"الصف {row_num}: اسم الموظف مطلوب لإنشاء موظف جديد.",
                        })
                        continue

                    if not can_set_rank:
                        # مستخدم المستوى الثالث: يُحفظ دائماً بالمستوى الثالث ويُتجاهل أي عمود/قيمة مستوى أعلى
                        granted_rank = DEFAULT_RANK_LEVEL
                    elif parsed_rank is not None:
                        if parsed_rank in allowed_ranks:
                            granted_rank = parsed_rank
                        else:
                            granted_rank = DEFAULT_RANK_LEVEL
                            errors.append({
                                'row': row_num,
                                'field': 'rank_level',
                                'message': f"الصف {row_num}: لا تملك صلاحية تعيين هذا النطاق — تم حفظ الموظف بالقيمة الافتراضية.",
                            })
                    else:
                        granted_rank = DEFAULT_RANK_LEVEL

                    rule_mode = row['rule_mode_parsed'] or 'auto'
                    if hire_dt and term_dt and term_dt < hire_dt:
                        errors.append({
                            'row': row_num,
                            'field': 'termination_date',
                            'message': f"الصف {row_num}: تاريخ ترك العمل يسبق تاريخ التعيين وتم تجاهله.",
                        })
                        term_dt = None

                    emp = HREmployee(
                        employee_code=code or None,
                        name=name,
                        job=resolved_job,
                        monthly_salary=parsed_salary if (user_can_salary and parsed_salary is not None) else 0.0,
                        rule_application_mode=rule_mode,
                        rank_level=granted_rank,
                        hire_date=hire_dt,
                        termination_date=term_dt,
                        shift_start_time=None,
                        shift_end_time=None,
                        phone=row['phone'] or None,
                        national_id=row['national_id'] or None,
                        notes=row['notes'] or None,
                        is_active=True,
                        skip_incomplete_review=False,
                    )
                    emp.save()
                    if code_key:
                        all_by_code[code_key] = emp
                    created_count += 1
                    affected_pks.add(emp.pk)
                    affected_employees.append(emp)

        # إعادة تحميل الموظفين المتأثرين مع العلاقات للـ Serializer
        refreshed_qs = (
            HREmployee.objects.select_related('job')
            .prefetch_related('recurring_bonus_plans')
            .filter(pk__in=affected_pks)
            .order_by('name', 'id')
        )
        serialized_employees = HREmployeeSerializer(
            refreshed_qs, many=True, context={'request': request}
        ).data
        incomplete_count = sum(
            1 for item in serialized_employees
            if item.get('missing_fields') and not item.get('skip_incomplete_review')
        )

        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='import',
            target_name=filename,
            details=(
                f"استيراد الموظفين بالجملة ({filename}): "
                f"تمت إضافة {created_count}، تم تحديث {updated_count}، "
                f"ناقص البيانات {incomplete_count}، متجاهل {skipped_rows}"
            ),
            changes=[
                {'field': 'filename', 'label': 'الملف', 'old': '—', 'new': filename},
                {'field': 'created_count', 'label': 'موظفون جدد', 'old': '0', 'new': str(created_count)},
                {'field': 'updated_count', 'label': 'موظفون محدّثون', 'old': '0', 'new': str(updated_count)},
                {'field': 'incomplete_count', 'label': 'ينقصهم بيانات', 'old': '0', 'new': str(incomplete_count)},
            ],
        )

        return Response({
            'created_count': created_count,
            'updated_count': updated_count,
            'incomplete_count': incomplete_count,
            'skipped_rows': skipped_rows,
            'errors': errors,
            'employees': serialized_employees,
        })

    @action(detail=False, methods=['post'], url_path='dismiss-incomplete')
    def dismiss_incomplete(self, request):
        """تجاهل موظف محدد أو كل المتبقين من قائمة النواقص دون حذفهم (skip_incomplete_review = True)."""
        data = request.data if isinstance(request.data, dict) else {}
        raw_ids = data.get('employee_ids')
        scoped_qs = self.get_queryset()

        if isinstance(raw_ids, (list, tuple)) and len(raw_ids) > 0:
            candidates = self._resolve_employee_ids(scoped_qs, raw_ids)
        else:
            include_salary = can_edit_employee_salary(request)
            candidates = [
                emp for emp in scoped_qs.filter(skip_incomplete_review=False)
                if compute_employee_missing_fields(emp, include_salary=include_salary)
            ]

        targets = [emp for emp in candidates if can_manage_target(request, emp.rank_level)]
        target_pks = [emp.pk for emp in targets]
        target_ext_ids = [get_ext_id(emp) for emp in targets]

        if target_pks:
            with transaction.atomic():
                HREmployee.objects.filter(pk__in=target_pks).update(skip_incomplete_review=True)

        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='update',
            target_name=f'{len(target_pks)} موظف',
            details=f"تجاهل {len(target_pks)} موظف من قائمة استكمال البيانات الناقصة دون حذفهم",
            changes=[
                {'field': 'dismissed_count', 'label': 'عدد الموظفين المتجاهَلين', 'old': '0', 'new': str(len(target_pks))},
            ],
        )

        return Response({
            'dismissed_count': len(target_pks),
            'employee_ids': target_ext_ids,
            'db_ids': target_pks,
        })

    @action(detail=False, methods=['post'], url_path='bulk-delete-incomplete')
    def bulk_delete_incomplete(self, request):
        """حذف الصفوف المتبقية الناقصة نهائياً بعد تأكيد صريح (confirm: true) وتسجيل العملية في AuditLog."""
        data = request.data if isinstance(request.data, dict) else {}
        if data.get('confirm') is not True:
            return Response(
                {'detail': 'يجب تأكيد الحذف النهائي صراحةً (confirm: true).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        raw_ids = data.get('employee_ids')
        if not isinstance(raw_ids, (list, tuple)) or len(raw_ids) == 0:
            return Response(
                {'detail': 'يرجى تحديد الموظفين المطلوب حذفهم.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        scoped_qs = self.get_queryset()
        candidates = self._resolve_employee_ids(scoped_qs, raw_ids)
        targets = [emp for emp in candidates if can_manage_target(request, emp.rank_level)]

        if not targets:
            return Response(
                {'detail': 'لم يتم العثور على موظفين صالحين للحذف ضمن صلاحياتك.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        deleted_pks = [emp.pk for emp in targets]
        deleted_ext_ids = [get_ext_id(emp) for emp in targets]
        deleted_names = [emp.name for emp in targets[:10]]
        names_preview = '، '.join(deleted_names) + ('...' if len(targets) > 10 else '')

        with transaction.atomic():
            HREmployee.objects.filter(pk__in=deleted_pks).delete()

        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='delete',
            target_name=f'{len(deleted_pks)} موظف',
            details=f"حذف نهائي لـ {len(deleted_pks)} موظف من قائمة النواقص: {names_preview}",
            changes=[
                {'field': 'deleted_count', 'label': 'عدد الموظفين المحذوفين', 'old': str(len(deleted_pks)), 'new': '0'},
                {'field': 'employees', 'label': 'الموظفون', 'old': names_preview, 'new': '—'},
            ],
        )

        return Response({
            'deleted_count': len(deleted_pks),
            'employee_ids': deleted_ext_ids,
            'db_ids': deleted_pks,
        })


class HRAttendanceSettingsViewSet(viewsets.ViewSet):
    """إعدادات الحضور والانصراف العامة (Singleton)."""
    permission_classes = [CanManageHR]
    required_hr_section = 'rules'

    def list(self, request):
        ensure_initial_seed()
        obj = HRAttendanceSettings.get_solo()
        return Response(HRAttendanceSettingsSerializer(obj).data)

    def create(self, request):
        return self._update_settings(request)

    @action(detail=False, methods=['post', 'put', 'patch'])
    def update_settings(self, request):
        return self._update_settings(request)

    def _update_settings(self, request):
        obj = HRAttendanceSettings.get_solo()
        before = snapshot_instance(obj)
        data = request.data

        start_time = parse_time_value(data.get('official_start_time'))
        if start_time:
            obj.official_start_time = start_time
        end_time = parse_time_value(data.get('official_end_time'))
        if end_time:
            obj.official_end_time = end_time
        if obj.official_start_time and obj.official_end_time and obj.official_start_time == obj.official_end_time:
            return Response(
                {'detail': 'وقت بداية ونهاية العمل لا يمكن أن يكونا متطابقين.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if data.get('weekly_off_day'):
            day = str(data.get('weekly_off_day')).strip()
            if day in WEEK_DAY_LABELS:
                obj.weekly_off_day = day
        if data.get('weekly_off_work_multiplier') not in (None, ''):
            mult = max(Decimal('0.00'), to_decimal(data.get('weekly_off_work_multiplier'), Decimal('1.00'), places=2))
            obj.weekly_off_work_multiplier = mult
        if data.get('weekly_off_partial_hour_multiplier') not in (None, ''):
            obj.weekly_off_partial_hour_multiplier = max(
                Decimal('0.00'),
                to_decimal(data.get('weekly_off_partial_hour_multiplier'), Decimal('1.00'), places=2),
            )
        if data.get('overtime_regular_multiplier') not in (None, ''):
            obj.overtime_regular_multiplier = max(
                Decimal('0.00'),
                to_decimal(data.get('overtime_regular_multiplier'), Decimal('1.00'), places=2),
            )
        if data.get('overtime_night_multiplier') not in (None, ''):
            obj.overtime_night_multiplier = max(
                Decimal('0.00'),
                to_decimal(data.get('overtime_night_multiplier'), Decimal('1.00'), places=2),
            )
        if data.get('overtime_holiday_multiplier') not in (None, ''):
            obj.overtime_holiday_multiplier = max(
                Decimal('0.00'),
                to_decimal(data.get('overtime_holiday_multiplier'), Decimal('2.00'), places=2),
            )
        if data.get('monthly_late_grace_minutes') not in (None, ''):
            try:
                obj.monthly_late_grace_minutes = max(0, int(data.get('monthly_late_grace_minutes')))
            except (TypeError, ValueError):
                pass
        if data.get('monthly_late_grace_period_months') not in (None, ''):
            try:
                obj.monthly_late_grace_period_months = max(1, int(data.get('monthly_late_grace_period_months')))
            except (TypeError, ValueError):
                pass
        if isinstance(data.get('rules_json'), list):
            obj.rules_json = data.get('rules_json')
        if isinstance(data.get('overtime_rules'), list):
            obj.overtime_rules = data.get('overtime_rules')
        # الشهر الحسابي ثابت دائماً 30 يوماً
        obj.month_calculation_days = 30
        obj.save()
        changes = build_field_changes(before, snapshot_instance(obj), model=HRAttendanceSettings)
        log_action(
            request,
            section='الموارد البشرية',
            action_type='settings',
            target_name='إعدادات الحضور والانصراف',
            details='حدّث إعدادات الحضور والانصراف وقواعد التأخير والخصم',
            changes=changes,
            user=resolve_request_user_profile(request),
        )
        return Response(HRAttendanceSettingsSerializer(obj).data)


class HRAttendanceRecordViewSet(BasePermViewSet):
    """سجل الحضور والانصراف اليومي (جاهز لاستقبال بصمات ZKTeco في المرحلة القادمة)."""
    queryset = HRAttendanceRecord.objects.select_related('employee', 'employee__job').all()
    serializer_class = HRAttendanceRecordSerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'attendance'

    def get_queryset(self):
        """سجلات البصمة مع دعم الفلترة الشهرية لتقليل حجم البيانات المرسلة.

        ``month`` (YYYY-MM) يقيّد النطاق بالشهر المطلوب. ومع
        ``include_prev_week=1`` تبدأ النافذة قبل أول يوم بالشهر بـ 6 أيام حتى
        تتوفر أيام الأسبوع السابقة اللازمة لاحتساب خصم الإجازة الأسبوعية
        واستحقاق المرتب. بدون ``month`` يبقى السلوك القديم (كل السجلات) حتى لا
        تتأثر الاستدعاءات العامة مثل النسخ الاحتياطي الشامل.
        """
        qs = rank_scoped_queryset(
            HRAttendanceRecord.objects.select_related('employee', 'employee__job').all(),
            self.request,
            field='employee__rank_level',
        )
        params = self.request.query_params
        if params.get('month'):
            month_start, month_end = self._sheet_month(self.request)
            lookup_start = month_start
            if params.get('include_prev_week') in ('1', 'true', 'yes'):
                lookup_start = month_start - timedelta(days=6)
            qs = qs.filter(date__gte=lookup_start, date__lte=month_end)

        emp_id = params.get('employee_id')
        if emp_id:
            employee = resolve_by_id(HREmployee, emp_id)
            if employee is None:
                return qs.none()
            qs = qs.filter(employee=employee)
        return qs

    def create(self, request, *args, **kwargs):
        data = request.data
        employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
        if not employee:
            return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        hidden = hidden_employee_error(request, employee)
        if hidden:
            return hidden
        try:
            ded_days = parse_finite_float(data.get('calculated_deduction_days'), 'خصم الأيام', default=0.0, minimum=0.0)
            ded_hours = parse_finite_float(data.get('calculated_deduction_hours'), 'خصم الساعات', default=0.0, minimum=0.0)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        status_val = data.get('status') or 'present'
        if status_val not in dict(HR_ATTENDANCE_STATUS_CHOICES):
            status_val = 'present'

        review_val = data.get('review_status') or 'auto_applied'
        if review_val not in dict(HR_REVIEW_STATUS_CHOICES):
            review_val = 'auto_applied'

        absence_decision = str(data.get('absence_decision') or '').strip()
        if absence_decision not in dict(HR_ABSENCE_DECISION_CHOICES):
            absence_decision = ''

        is_excused = bool(data.get('is_excused', False))
        if status_val in ('absent', 'leave') and absence_decision:
            if absence_decision == 'unexcused':
                is_excused = False
            elif absence_decision in ('excused_unpaid', 'paid_company'):
                is_excused = True
                ded_days = 0.0
                ded_hours = 0.0
        elif is_excused:
            ded_days = 0.0
            ded_hours = 0.0

        rec_date = parse_date(str(data.get('date'))) if data.get('date') else date.today()
        locked_err = _locked_month_error(rec_date)
        if locked_err:
            return locked_err
        if HRAttendanceRecord.objects.filter(employee=employee, date=rec_date or date.today()).exists():
            return Response(
                {'detail': f'يوجد سجل حضور مسجّل بالفعل لهذا الموظف بتاريخ {(rec_date or date.today()).isoformat()}'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        check_in_val = parse_time_value(data.get('check_in'))
        check_out_val = parse_time_value(data.get('check_out'))
        if status_val in ('absent', 'leave') and absence_decision:
            check_in_val = None
            check_out_val = None
        # الاحتساب تلقائي دائماً، ويُحترم الخصم اليدوي فقط عند manual_deduction=true.
        manual_deduction = bool(data.get('manual_deduction'))
        settings_obj = HRAttendanceSettings.get_solo()
        computed = compute_attendance(
            settings_obj,
            employee,
            rec_date or date.today(),
            check_in_val,
            check_out_val,
            status_val,
            absence_decision=absence_decision if absence_decision else ('paid_company' if is_excused and status_val in ('absent', 'leave') else ''),
        )
        late_minutes_val = float(computed['late_minutes'] or 0)
        early_minutes_val = float(computed['early_minutes'] or 0)
        if status_val in ('absent', 'leave') and absence_decision in ('excused_unpaid', 'paid_company'):
            ded_days = 0.0
            ded_hours = 0.0
            review_val = 'approved'
        elif is_excused and not manual_deduction:
            ded_days = 0.0
            ded_hours = 0.0
            review_val = 'auto_applied'
        elif not manual_deduction:
            ded_days = computed['deduction_days']
            ded_hours = computed['deduction_hours']
            if data.get('review_status') is None or (status_val in ('absent', 'leave') and absence_decision):
                review_val = computed['review_status']
        # يوم الإجازة الأسبوعية (من إعدادات الحضور) إجازة مدفوعة فقط عند غياب بصمة الحضور.
        # اليوم الذي سُجّلت له بصمة حضور يُعامل كيوم عمل عادي (خصم تأخير + إضافي).
        is_weekly_off_no_punch = (rec_date or date.today()).weekday() == weekly_off_weekday(settings_obj) and not check_in_val
        if is_weekly_off_no_punch:
            ded_days = 0.0
            ded_hours = 0.0
            late_minutes_val = 0.0
            early_minutes_val = 0.0
            review_val = 'auto_applied'
        weekly_off_worked_hours = None
        if data.get('weekly_off_worked_hours') not in (None, ''):
            try:
                weekly_off_worked_hours = parse_finite_float(
                    data.get('weekly_off_worked_hours'), 'ساعات العمل يوم الإجازة', default=0.0, minimum=0.0
                )
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        weekly_off_hour_mult = None
        if data.get('weekly_off_hour_multiplier_override') not in (None, ''):
            weekly_off_hour_mult = max(
                Decimal('0.00'),
                to_decimal(data.get('weekly_off_hour_multiplier_override'), Decimal('1.00'), places=2),
            )
        weekly_off_override = str(data.get('weekly_off_override') or 'default').strip()
        if weekly_off_override not in dict(HR_WEEKLY_OFF_OVERRIDE_CHOICES):
            weekly_off_override = 'default'
        obj = HRAttendanceRecord.objects.create(
            client_id=(data.get('id') or data.get('client_id') or None),
            employee=employee,
            date=rec_date or date.today(),
            check_in=check_in_val,
            check_out=check_out_val,
            status=status_val,
            is_excused=is_excused,
            absence_decision=absence_decision,
            excuse_note=data.get('excuse_note') or None,
            manual_deduction=manual_deduction,
            calculated_deduction_days=ded_days,
            calculated_deduction_hours=ded_hours,
            late_minutes=late_minutes_val,
            early_minutes=early_minutes_val,
            weekly_off_worked_hours=weekly_off_worked_hours,
            weekly_off_hour_multiplier_override=weekly_off_hour_mult,
            weekly_off_override=weekly_off_override,
            review_status=review_val,
        )
        if is_weekly_off_no_punch or not is_attended_record(obj):
            obj.overtime_days = 0.0
            obj.overtime_hours = 0.0
        else:
            overtime = compute_overtime(settings_obj, obj.check_out, obj.check_in, employee=obj.employee)
            obj.overtime_days = overtime['overtime_days']
            obj.overtime_hours = overtime['overtime_hours']
        obj.save(update_fields=['overtime_days', 'overtime_hours'])
        _reapply_affected_months(settings_obj, obj.employee, obj.date)
        obj.refresh_from_db()
        return Response(HRAttendanceRecordSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        old_employee = obj.employee
        old_date = obj.date
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        data = request.data

        if data.get('employee_id') is not None or data.get('employee') is not None:
            employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
            if not employee:
                return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
            hidden = hidden_employee_error(request, employee)
            if hidden:
                return hidden
            obj.employee = employee
        if data.get('date'):
            rec_date = parse_date(str(data.get('date')))
            if rec_date:
                new_locked_err = _locked_month_error(rec_date)
                if new_locked_err:
                    return new_locked_err
                obj.date = rec_date
        if 'check_in' in data:
            obj.check_in = parse_time_value(data.get('check_in'))
        if 'check_out' in data:
            obj.check_out = parse_time_value(data.get('check_out'))
        if data.get('status') is not None:
            status_val = data.get('status') or 'present'
            if status_val not in dict(HR_ATTENDANCE_STATUS_CHOICES):
                status_val = 'present'
            obj.status = status_val
        if 'is_excused' in data:
            obj.is_excused = bool(data.get('is_excused'))
        if 'absence_decision' in data:
            decision_val = str(data.get('absence_decision') or '').strip()
            if decision_val not in dict(HR_ABSENCE_DECISION_CHOICES):
                decision_val = ''
            obj.absence_decision = decision_val
            if decision_val == 'unexcused':
                obj.is_excused = False
            elif decision_val in ('excused_unpaid', 'paid_company'):
                obj.is_excused = True
        if 'excuse_note' in data:
            obj.excuse_note = data.get('excuse_note') or None
        if data.get('calculated_deduction_days') is not None:
            try:
                obj.calculated_deduction_days = parse_finite_float(
                    data.get('calculated_deduction_days'), 'خصم الأيام', default=0.0, minimum=0.0
                )
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if data.get('calculated_deduction_hours') is not None:
            try:
                obj.calculated_deduction_hours = parse_finite_float(
                    data.get('calculated_deduction_hours'), 'خصم الساعات', default=0.0, minimum=0.0
                )
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if data.get('review_status') is not None:
            review = data.get('review_status') or 'auto_applied'
            if review not in dict(HR_REVIEW_STATUS_CHOICES):
                review = 'auto_applied'
            obj.review_status = review

        # إذا اختار المشرف تحويل السجل إلى غياب مع قرار غياب صريح، نُصفّر البصمات الناقصة.
        if obj.status == 'absent' and 'absence_decision' in data and obj.absence_decision:
            if 'check_in' not in data:
                obj.check_in = None
            if 'check_out' not in data:
                obj.check_out = None

        # اشتقاق حالة الحضور تلقائياً عند تعديل البصمات بدون إرسال الحالة.
        if data.get('status') is None and ('check_in' in data or 'check_out' in data):
            if obj.check_in and obj.check_out:
                obj.status = 'present'
            elif obj.check_in or obj.check_out:
                obj.status = 'missing_punch'
            elif obj.status in ('present', 'missing_punch'):
                obj.status = 'absent'

        # إعادة تصفير absence_decision إذا تحوّل السجل إلى حضور أو بصمة ناقصة.
        if obj.status in ('present', 'missing_punch'):
            obj.absence_decision = ''

        explicit_deductions = (
            data.get('calculated_deduction_days') is not None
            or data.get('calculated_deduction_hours') is not None
        )

        settings_obj = HRAttendanceSettings.get_solo()
        # الاحتساب تلقائي، ويُحترم الخصم اليدوي ويُحفظ في DB عند manual_deduction=true.
        manual_deduction = bool(data.get('manual_deduction'))
        recalculate_req = bool(data.get('recalculate'))
        if 'manual_deduction' in data:
            obj.manual_deduction = manual_deduction
        elif recalculate_req or 'absence_decision' in data:
            obj.manual_deduction = False

        decision_for_compute = obj.absence_decision or (
            'paid_company' if obj.is_excused and obj.status in ('absent', 'leave') else ''
        )
        computed = compute_attendance(
            settings_obj,
            obj.employee,
            obj.date,
            obj.check_in,
            obj.check_out,
            obj.status,
            absence_decision=decision_for_compute,
        )
        obj.late_minutes = float(computed['late_minutes'] or 0)
        obj.early_minutes = float(computed['early_minutes'] or 0)

        if obj.manual_deduction:
            if obj.is_excused and not explicit_deductions:
                obj.calculated_deduction_days = 0
                obj.calculated_deduction_hours = 0
                if data.get('review_status') is None:
                    obj.review_status = 'auto_applied'
        elif obj.status in ('absent', 'leave') and obj.absence_decision in ('excused_unpaid', 'paid_company'):
            obj.calculated_deduction_days = 0
            obj.calculated_deduction_hours = 0
            if data.get('review_status') is None:
                obj.review_status = 'approved'
        elif obj.status in ('absent', 'leave') and obj.absence_decision == 'unexcused':
            obj.calculated_deduction_days = computed['deduction_days']
            obj.calculated_deduction_hours = computed['deduction_hours']
            if data.get('review_status') is None:
                obj.review_status = 'approved'
        elif obj.is_excused:
            # تسجيل العذر يلغي الخصم المحتسب تلقائياً.
            obj.calculated_deduction_days = 0
            obj.calculated_deduction_hours = 0
            if data.get('review_status') is None:
                obj.review_status = 'auto_applied'
        elif obj.review_status == 'rejected':
            # رفض الخصم يلغي الخصم فقط (0) دون إلغاء يوم الحضور أو الإضافي.
            obj.calculated_deduction_days = 0
            obj.calculated_deduction_hours = 0
        elif obj.review_status != 'approved' or recalculate_req:
            obj.calculated_deduction_days = computed['deduction_days']
            obj.calculated_deduction_hours = computed['deduction_hours']
            if data.get('review_status') is None:
                obj.review_status = computed['review_status']

        # يوم الإجازة الأسبوعية (من إعدادات الحضور) إجازة مدفوعة فقط عند غياب بصمة الحضور.
        # اليوم الذي سُجّلت له بصمة حضور يُعامل كيوم عمل عادي (خصم تأخير + إضافي).
        is_weekly_off_no_punch = obj.date.weekday() == weekly_off_weekday(settings_obj) and not obj.check_in
        if is_weekly_off_no_punch:
            obj.calculated_deduction_days = 0
            obj.calculated_deduction_hours = 0
            obj.late_minutes = 0
            obj.early_minutes = 0
            if data.get('review_status') is None:
                obj.review_status = 'auto_applied'

        if 'weekly_off_worked_hours' in data:
            raw_wh = data.get('weekly_off_worked_hours')
            if raw_wh in (None, ''):
                obj.weekly_off_worked_hours = None
            else:
                try:
                    obj.weekly_off_worked_hours = parse_finite_float(
                        raw_wh, 'ساعات العمل يوم الإجازة', default=0.0, minimum=0.0
                    )
                except ValueError as exc:
                    return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if 'weekly_off_hour_multiplier_override' in data:
            raw_wm = data.get('weekly_off_hour_multiplier_override')
            if raw_wm in (None, ''):
                obj.weekly_off_hour_multiplier_override = None
            else:
                obj.weekly_off_hour_multiplier_override = max(
                    Decimal('0.00'), to_decimal(raw_wm, Decimal('1.00'), places=2)
                )
        if 'weekly_off_override' in data:
            raw_wo = str(data.get('weekly_off_override') or 'default').strip()
            if raw_wo not in dict(HR_WEEKLY_OFF_OVERRIDE_CHOICES):
                raw_wo = 'default'
            obj.weekly_off_override = raw_wo

        if is_weekly_off_no_punch or not is_attended_record(obj):
            obj.overtime_days = 0.0
            obj.overtime_hours = 0.0
        else:
            overtime = compute_overtime(settings_obj, obj.check_out, obj.check_in, employee=obj.employee)
            obj.overtime_days = overtime['overtime_days']
            obj.overtime_hours = overtime['overtime_hours']

        obj.save()
        # إعادة حساب خصم الإجازة الأسبوعية دائماً (شاملاً الشهر التالي لآخر 6 أيام + الشهر/الموظف القديم لو تغير).
        _reapply_affected_months(settings_obj, obj.employee, obj.date)
        if old_employee.pk != obj.employee.pk or (old_date.year, old_date.month) != (obj.date.year, obj.date.month):
            _reapply_affected_months(settings_obj, old_employee, old_date)
        obj.refresh_from_db()
        return Response(HRAttendanceRecordSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        emp = obj.employee
        rec_date = obj.date
        response = super().destroy(request, *args, **kwargs)
        settings_obj = HRAttendanceSettings.get_solo()
        _reapply_affected_months(settings_obj, emp, rec_date)
        return response

    # ------------------------------------------------------------------
    # شيت البصمة: تحميل القالب / رفع الشيت / الإحصاءات
    # ------------------------------------------------------------------

    @staticmethod
    def _sheet_month(request):
        value = request.query_params.get('month')
        if not value:
            data = getattr(request, 'data', None) or {}
            value = data.get('month')
        return month_bounds(value)

    @action(detail=False, methods=['get'], url_path='template')
    def download_template(self, request):
        """تحميل قالب بصمة فارغ (CSV) لكل موظف نشط خلال الشهر المطلوب."""
        month_start, month_end = self._sheet_month(request)
        settings_obj = HRAttendanceSettings.get_solo()
        employees = list(
            rank_scoped_queryset(HREmployee.objects.filter(is_active=True), request)
            .order_by('employee_code', 'name')
        )
        if not employees:
            return Response(
                {'detail': 'لا يوجد موظفون نشطون لتوليد قالب البصمة'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        content = build_template_csv(settings_obj, employees, month_start, month_end)
        filename = f'attendance_template_{month_start.strftime("%Y-%m")}.csv'
        response = HttpResponse(content.encode('utf-8'), content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = f'attachment; filename="{filename}"'
        return response

    @action(detail=False, methods=['post'], url_path='upload-sheet')
    def upload_sheet(self, request):
        """رفع شيت بصمة (CSV/XLSX) واحتساب التأخير والغياب تلقائياً."""
        upload = (
            request.FILES.get('file')
            or request.FILES.get('sheet')
            or request.FILES.get('attachment')
        )
        if not upload:
            return Response(
                {'detail': 'لم يتم إرفاق ملف الشيت'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        filename = str(upload.name or '').strip().lower()
        if not filename.endswith(('.csv', '.xlsx', '.xls')):
            return Response(
                {'detail': 'صيغة الملف غير مدعومة. المسموح: CSV أو XLSX'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if upload.size and upload.size > 5 * 1024 * 1024:
            return Response(
                {'detail': 'حجم الملف أكبر من الحد المسموح (5 ميجابايت)'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            content = upload.read()
        except Exception:
            return Response(
                {'detail': 'تعذر قراءة الملف المرفوع'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            parsed = parse_attendance_sheet(upload.name, content)
        except Exception:
            return Response(
                {'detail': 'تعذر تحليل ملف البصمة. تأكد من تطابق الأعمدة مع القالب.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        settings_obj = HRAttendanceSettings.get_solo()
        employees = list(rank_scoped_queryset(HREmployee.objects.all(), request))
        by_code = {}
        by_name = {}
        for employee in employees:
            code = str(employee.employee_code or '').strip().casefold()
            if code:
                by_code[code] = employee
            name_key = ' '.join(str(employee.name or '').split()).casefold()
            if name_key:
                by_name.setdefault(name_key, employee)

        errors = list(parsed['errors'])
        created_count = 0
        updated_count = 0
        review_count = 0
        affected_employees = {}
        affected_employee_months = {}
        locked_months = set(
            HRPayrollSnapshot.objects.filter(is_locked=True).values_list('month', flat=True)
        )

        with transaction.atomic():
            for row in parsed['rows']:
                row_month = row['date'].strftime('%Y-%m')
                if row_month in locked_months:
                    errors.append({
                        'row': row['row'],
                        'message': f'الشهر {row_month} معتمد ومغلق ولا يمكن استيراد سجلات له',
                    })
                    continue

                code_key = str(row['employee_code'] or '').strip().casefold()
                name_key = ' '.join(str(row['employee_name'] or '').split()).casefold()
                employee = by_code.get(code_key) if code_key else None
                if employee is None and name_key:
                    employee = by_name.get(name_key)
                if employee is None:
                    errors.append({
                        'row': row['row'],
                        'message': f"الموظف غير موجود: {row['employee_code'] or row['employee_name']}",
                    })
                    continue

                record = HRAttendanceRecord.objects.filter(
                    employee=employee, date=row['date'],
                ).first()
                if record is None:
                    record = HRAttendanceRecord(employee=employee, date=row['date'])
                    previous = None
                    created_count += 1
                    eff_in = row['check_in']
                    eff_out = row['check_out']
                else:
                    previous = (
                        record.check_in,
                        record.check_out,
                        record.status,
                        record.review_status,
                    )
                    updated_count += 1
                    # إذا احتوى الصف المرفوع على بصمة واحدة فقط (حضور أو انصراف) ندمجها مع البصمة المقابلة المسجّلة مسبقاً.
                    eff_in = row['check_in'] or (record.check_in if row['check_out'] else None)
                    eff_out = row['check_out'] or (record.check_out if row['check_in'] else None)

                computed = compute_attendance(
                    settings_obj,
                    employee,
                    row['date'],
                    eff_in,
                    eff_out,
                    row['status'],
                )

                # القرار اليدوي (قبول/رفض/خصم يدوي) يُحفظ ما دامت البصمات لم تتغير.
                unchanged = previous is not None and previous[:3] == (
                    eff_in, eff_out, computed['status'],
                )
                keep_decision = (
                    unchanged
                    and (previous[3] in ('approved', 'rejected') or bool(record.manual_deduction))
                    and not record.is_excused
                )

                record.check_in = eff_in
                record.check_out = eff_out
                record.status = computed['status']
                if record.status in ('present', 'missing_punch'):
                    record.absence_decision = ''
                if record.is_excused:
                    record.calculated_deduction_days = 0
                    record.calculated_deduction_hours = 0
                    if not record.absence_decision:
                        record.review_status = 'auto_applied'
                elif not keep_decision:
                    record.manual_deduction = False
                    record.calculated_deduction_days = computed['deduction_days']
                    record.calculated_deduction_hours = computed['deduction_hours']
                    record.review_status = computed['review_status']
                record.save()

                if record.review_status == 'pending_review':
                    review_count += 1
                affected_employees[employee.pk] = employee
                affected_employee_months.setdefault(employee.pk, set()).add(
                    (row['date'].year, row['date'].month)
                )
                # إذا كان الصف ضمن آخر 6 أيام من الشهر، نُدرج الشهر التالي أيضاً لتحديث أول أحد فيه.
                _m_start, _m_end = month_bounds(row['date'])
                if (_m_end - row['date']).days < 6:
                    _next_day = _m_end + timedelta(days=1)
                    affected_employee_months[employee.pk].add((_next_day.year, _next_day.month))

            # إعادة احتساب الإضافي وخصم يوم الإجازة الأسبوعية لكل موظف ولكل شهر متأثر بالرفع (شاملاً عبور الشهور).
            months_processed = set()
            for emp_pk, employee in affected_employees.items():
                for year_num, month_num in sorted(affected_employee_months.get(emp_pk, ())):
                    m_key = f'{year_num:04d}-{month_num:02d}'
                    months_processed.add(m_key)
                    month_start, month_end = month_bounds(m_key)
                    reapply_employee_month(
                        settings_obj, employee, month_start, month_end, preserve_decisions=True
                    )

        sorted_months = sorted(months_processed)
        month_label = '، '.join(sorted_months) if sorted_months else (
            f'{parsed["rows"][0]["date"].strftime("%Y-%m")}' if parsed['rows'] else 'غير محدد'
        )
        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='import',
            target_name=upload.name,
            details=(
                f"رفع شيت حضور الموظفين ({upload.name}) لشهر {month_label}: "
                f"جديد {created_count}، محدّث {updated_count}، أخطاء {len(errors)}"
            ),
            changes=[
                {'field': 'filename', 'label': 'ملف الشيت', 'old': '—', 'new': str(upload.name)},
                {'field': 'months', 'label': 'الشهر', 'old': '—', 'new': month_label},
                {'field': 'imported', 'label': 'سجلات مضافة', 'old': '0', 'new': str(created_count)},
                {'field': 'updated', 'label': 'سجلات محدّثة', 'old': '0', 'new': str(updated_count)},
            ],
        )
        return Response({
            'month': sorted_months[0] if sorted_months else (f'{parsed["rows"][0]["date"].strftime("%Y-%m")}' if parsed['rows'] else ''),
            'months': sorted_months,
            'filename': upload.name,
            'imported': created_count,
            'updated': updated_count,
            'processed': created_count + updated_count,
            'skipped': parsed['skipped'],
            'total_rows': parsed['total_rows'],
            'pending_review': review_count,
            'error_count': len(errors),
            'errors': errors[:50],
        })

    @action(detail=False, methods=['get'])
    def stats(self, request):
        """إحصاءات سريعة لبطاقات أعلى شاشة الحضور والانصراف."""
        month_start, month_end = self._sheet_month(request)
        settings_obj = HRAttendanceSettings.get_solo()
        off_weekday = weekly_off_weekday(settings_obj)

        today = timezone.localdate()
        period_end = min(month_end, today)
        if period_end < month_start:
            period_end = month_start

        workdays = 0
        cursor = month_start
        while cursor <= period_end:
            if cursor.weekday() != off_weekday:
                workdays += 1
            cursor += timedelta(days=1)

        records = HRAttendanceRecord.objects.filter(
            date__gte=month_start,
            date__lte=month_end,
            employee__is_active=True,
            employee__rank_level__in=visible_rank_levels(get_viewer_rank(request)),
        )
        total_records = records.count()
        present = records.filter(status='present').count()
        absent = records.filter(status='absent').count()
        leave = records.filter(status='leave').count()
        missing = records.filter(status='missing_punch').count()
        pending = records.filter(review_status='pending_review').count()
        excused = records.filter(is_excused=True).count()
        late_records = records.filter(
            status='present'
        ).filter(
            Q(calculated_deduction_hours__gt=0)
            | Q(calculated_deduction_days__gt=0)
            | Q(late_minutes__gt=0)
        ).count()
        compliance_base = max(0, total_records - leave)

        # فصل الخصومات المعتمدة/المطبقة فعلياً في المرتبات عن الخصومات قيد المراجعة.
        approved_ded_days = 0.0
        approved_ded_hours = 0.0
        pending_ded_days = 0.0
        pending_ded_hours = 0.0
        needs_decision = 0
        extra_abs_default = absence_extra_penalty_days(getattr(settings_obj, 'rules_json', None) or [])
        for rec in records:
            is_undecided_absent = (
                rec.status == 'absent'
                and not (rec.absence_decision or '').strip()
                and not rec.is_excused
            )
            if rec.review_status == 'pending_review' or is_undecided_absent:
                needs_decision += 1
            if rec.date.weekday() == off_weekday and not rec.check_in:
                continue
            if not is_attended_record(rec):
                if is_excused_unpaid_record(rec) or rec.review_status == 'rejected':
                    continue
                if rec.manual_deduction:
                    approved_ded_days += float(rec.calculated_deduction_days or 0)
                    approved_ded_hours += float(rec.calculated_deduction_hours or 0)
                elif is_pending_absence_record(rec):
                    sd = float(rec.calculated_deduction_days or 0)
                    sh = float(rec.calculated_deduction_hours or 0)
                    pending_ded_days += sd if (sd > 0 or sh > 0) else extra_abs_default
                    pending_ded_hours += sh
                else:
                    sd = float(rec.calculated_deduction_days or 0)
                    sh = float(rec.calculated_deduction_hours or 0)
                    approved_ded_days += sd if (sd > 0 or sh > 0) else extra_abs_default
                    approved_ded_hours += sh
                continue
            if rec.is_excused or rec.review_status == 'rejected':
                continue
            if rec.review_status == 'pending_review':
                pending_ded_days += float(rec.calculated_deduction_days or 0)
                pending_ded_hours += float(rec.calculated_deduction_hours or 0)
            else:
                approved_ded_days += float(rec.calculated_deduction_days or 0)
                approved_ded_hours += float(rec.calculated_deduction_hours or 0)

        by_department = {}
        for entry in records.values('employee__job__department').annotate(
            total=models.Count('id'),
            absent=models.Count('id', filter=models.Q(status='absent')),
        ):
            key = entry['employee__job__department'] or ''
            if not key:
                continue
            bucket = by_department.setdefault(key, {
                'department': key,
                'label': HR_DEPARTMENT_LABELS.get(key, key),
                'total': 0,
                'absent': 0,
            })
            bucket['total'] += entry['total'] or 0
            bucket['absent'] += entry['absent'] or 0

        worst_department = None
        for bucket in by_department.values():
            bucket['rate'] = (
                round(bucket['absent'] / bucket['total'] * 100, 1) if bucket['total'] else 0.0
            )
            if worst_department is None or bucket['absent'] > worst_department['absent']:
                worst_department = bucket

        return Response({
            'month': month_start.strftime('%Y-%m'),
            'month_start': month_start.isoformat(),
            'month_end': month_end.isoformat(),
            'workdays': workdays,
            'total_employees': HREmployee.objects.filter(
                is_active=True,
                rank_level__in=visible_rank_levels(get_viewer_rank(request)),
            ).count(),
            'total_records': total_records,
            'present': present,
            'absent': absent,
            'leave': leave,
            'missing_punch': missing,
            'excused': excused,
            'pending_review': pending,
            'needs_decision': needs_decision,
            'late_records': late_records,
            'compliance_percent': round(present / compliance_base * 100, 1) if compliance_base else 0.0,
            'average_daily_absence': round(absent / workdays, 2) if workdays else 0.0,
            'deduction_days': round(approved_ded_days, 2),
            'deduction_hours': round(approved_ded_hours, 2),
            'approved_deduction_days': round(approved_ded_days, 2),
            'approved_deduction_hours': round(approved_ded_hours, 2),
            'pending_deduction_days': round(pending_ded_days, 2),
            'pending_deduction_hours': round(pending_ded_hours, 2),
            'worst_department': worst_department,
        })

    @action(detail=False, methods=['post'], url_path='reapply-rules')
    def reapply_rules(self, request):
        """إعادة تطبيق قواعد الحضور والإضافي وخصم يوم الإجازة الأسبوعية على سجلات شهر كامل مع حفظ قرارات المراجعة افتراضياً."""
        month_start, month_end = self._sheet_month(request)
        locked_err = _locked_month_error(month_start)
        if locked_err:
            return locked_err
        preserve = request.data.get('preserve_decisions', True)
        if isinstance(preserve, str):
            preserve = preserve.strip().lower() not in ('0', 'false', 'no')
        else:
            preserve = bool(preserve)
        settings_obj = HRAttendanceSettings.get_solo()
        employees = list(rank_scoped_queryset(HREmployee.objects.all(), request))

        changed = 0
        for employee in employees:
            changed += reapply_employee_month(
                settings_obj, employee, month_start, month_end,
                preserve_decisions=preserve,
            )

        month_str = month_start.strftime('%Y-%m')
        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='settings',
            target_name=f'قواعد حضور شهر {month_str}',
            details=f"أعاد تطبيق قواعد الحضور لشهر {month_str} على {len(employees)} موظف (تم تحديث {changed} سجل)",
            changes=[
                {'field': 'month', 'label': 'الشهر', 'old': '—', 'new': month_str},
                {'field': 'updated', 'label': 'السجلات المحدّثة', 'old': '0', 'new': str(changed)},
            ],
        )
        return Response({
            'month': month_str,
            'month_start': month_start.isoformat(),
            'month_end': month_end.isoformat(),
            'employees': len(employees),
            'updated': changed,
            'preserve_decisions': preserve,
        })


class HRPenaltyViewSet(BasePermViewSet):
    """جزاءات الموظفين اليدوية (أيام أو ساعات)."""
    queryset = HRPenalty.objects.select_related('employee').all()
    serializer_class = HRPenaltySerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'penalties'

    def get_queryset(self):
        qs = rank_scoped_queryset(
            HRPenalty.objects.select_related('employee').all(),
            self.request,
            field='employee__rank_level',
        )
        # فلترة شهرية اختيارية (YYYY-MM)؛ بدون تمرير month تبقى كل السجلات
        # متاحة للاستدعاءات العامة مثل تصدير Excel الشامل.
        month_value = self.request.query_params.get('month')
        if month_value and re.match(r'^\d{4}-\d{2}$', month_value.strip()):
            month_start, month_end = month_bounds(month_value)
            qs = qs.filter(date__gte=month_start, date__lte=month_end)
        return qs

    def create(self, request, *args, **kwargs):
        data = request.data
        employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
        if not employee:
            return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        hidden = hidden_employee_error(request, employee)
        if hidden:
            return hidden
        try:
            value = parse_finite_float(data.get('value'), 'قيمة الجزاء', default=0.0, minimum=0.0, allow_zero=False)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        penalty_type = data.get('penalty_type') or 'days'
        if penalty_type not in ('days', 'hours'):
            penalty_type = 'days'
        pen_date = parse_date(str(data.get('date'))) if data.get('date') else date.today()
        locked_err = _locked_month_error(pen_date or date.today())
        if locked_err:
            return locked_err
        req_client_id = data.get('id') or data.get('client_id') or None
        if req_client_id:
            existing = HRPenalty.objects.filter(client_id=str(req_client_id)).first()
            if existing:
                return Response(HRPenaltySerializer(existing).data, status=status.HTTP_200_OK)
        obj = HRPenalty.objects.create(
            client_id=req_client_id,
            employee=employee,
            date=pen_date or date.today(),
            penalty_type=penalty_type,
            value=value,
            reason=data.get('reason') or '',
        )
        return Response(HRPenaltySerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        data = request.data

        if data.get('employee_id') is not None or data.get('employee') is not None:
            employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
            if not employee:
                return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
            hidden = hidden_employee_error(request, employee)
            if hidden:
                return hidden
            obj.employee = employee
        if data.get('date'):
            pen_date = parse_date(str(data.get('date')))
            if pen_date:
                new_locked_err = _locked_month_error(pen_date)
                if new_locked_err:
                    return new_locked_err
                obj.date = pen_date
        if data.get('penalty_type') is not None:
            penalty_type = data.get('penalty_type') or 'days'
            if penalty_type not in ('days', 'hours'):
                penalty_type = 'days'
            obj.penalty_type = penalty_type
        if data.get('value') is not None:
            try:
                value = parse_finite_float(data.get('value'), 'قيمة الجزاء', default=0.0, minimum=0.0, allow_zero=False)
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            obj.value = value
        if 'reason' in data:
            obj.reason = data.get('reason') or ''
        obj.save()
        return Response(HRPenaltySerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        return super().destroy(request, *args, **kwargs)


class HRLoanViewSet(BasePermViewSet):
    """سلف الموظفين المالية التي تُخصم من المرتبات."""
    queryset = HRLoan.objects.select_related('employee').all()
    serializer_class = HRLoanSerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'loans'

    def get_queryset(self):
        qs = rank_scoped_queryset(
            HRLoan.objects.select_related('employee').all(),
            self.request,
            field='employee__rank_level',
        )
        # فلترة شهرية اختيارية (YYYY-MM)؛ بدون تمرير month تبقى كل السجلات
        # متاحة للاستدعاءات العامة مثل تصدير Excel الشامل.
        month_value = self.request.query_params.get('month')
        if month_value and re.match(r'^\d{4}-\d{2}$', month_value.strip()):
            month_start, month_end = month_bounds(month_value)
            qs = qs.filter(date__gte=month_start, date__lte=month_end)
        return qs

    def create(self, request, *args, **kwargs):
        data = request.data
        employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
        if not employee:
            return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        hidden = hidden_employee_error(request, employee)
        if hidden:
            return hidden
        try:
            amount = parse_finite_float(data.get('amount'), 'مبلغ السلفة', default=0.0, minimum=0.0, allow_zero=False)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        loan_date = parse_date(str(data.get('date'))) if data.get('date') else date.today()
        loan_date = loan_date or date.today()

        try:
            installments_count = int(data.get('installments_count') or 1)
        except (TypeError, ValueError):
            installments_count = 1
        if installments_count < 1 or installments_count > 36:
            return Response(
                {'detail': 'عدد أقساط السلفة يجب أن يكون بين 1 و 36 شهراً'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # التحقق من أن كافة الشهور المستهدفة مفتوحة قبل الإنشاء.
        for offset in range(installments_count):
            target_d = _add_months(loan_date, offset)
            locked_err = _locked_month_error(target_d)
            if locked_err:
                return locked_err

        req_client_id = data.get('id') or data.get('client_id') or None
        if req_client_id:
            existing = HRLoan.objects.filter(client_id=str(req_client_id)).first()
            if existing:
                return Response(HRLoanSerializer(existing).data, status=status.HTTP_200_OK)

        base_notes = str(data.get('notes') or '').strip()
        if installments_count == 1:
            obj = HRLoan.objects.create(
                client_id=req_client_id,
                employee=employee,
                date=loan_date,
                amount=amount,
                total_amount=amount,
                loan_kind='standard',
                installments_count=1,
                installment_number=1,
                notes=base_notes,
            )
            return Response(HRLoanSerializer(obj).data, status=status.HTTP_201_CREATED)

        # تقسيط السلفة تلقائياً على N أشهر متتالية بدقة القرش.
        parts = _split_amount_decimal(amount, installments_count)
        with transaction.atomic():
            first_note = f'{base_notes} — قسط 1/{installments_count}'.strip(' —')
            first_obj = HRLoan.objects.create(
                client_id=req_client_id,
                employee=employee,
                date=loan_date,
                amount=float(parts[0]),
                total_amount=amount,
                loan_kind='installment',
                installments_count=installments_count,
                installment_number=1,
                notes=first_note,
            )
            created = [first_obj]
            for idx in range(2, installments_count + 1):
                inst_date = _add_months(loan_date, idx - 1)
                inst_note = f'{base_notes} — قسط {idx}/{installments_count}'.strip(' —')
                child = HRLoan.objects.create(
                    employee=employee,
                    date=inst_date,
                    amount=float(parts[idx - 1]),
                    total_amount=amount,
                    loan_kind='installment',
                    parent_loan=first_obj,
                    installments_count=installments_count,
                    installment_number=idx,
                    notes=inst_note,
                )
                created.append(child)

        payload = HRLoanSerializer(first_obj).data
        payload['installments'] = [HRLoanSerializer(item).data for item in created]
        return Response(payload, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['post'], url_path='split-installments')
    def split_installments(self, request, *args, **kwargs):
        """تقسيم سلفة قائمة أو مديونية مرحّلة إلى عدة أقساط شهرية بموافقة المشرف."""
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        if obj.parent_loan_id or (obj.installments_count or 1) > 1:
            return Response(
                {'detail': 'هذه السلفة / المديونية مقسّطة بالفعل'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            count = int(request.data.get('installments_count') or 0)
        except (TypeError, ValueError):
            count = 0
        if count < 2 or count > 36:
            return Response(
                {'detail': 'عدد الأقساط يجب أن يكون بين 2 و 36 شهراً'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        for offset in range(count):
            target_d = _add_months(obj.date, offset)
            err = _locked_month_error(target_d)
            if err:
                return err

        orig_amount = float(obj.amount or 0)
        parts = _split_amount_decimal(orig_amount, count)
        kind = obj.loan_kind if obj.loan_kind == 'carryover_debt' else 'installment'
        base_notes = (obj.notes or '').strip()

        with transaction.atomic():
            obj.amount = float(parts[0])
            obj.total_amount = orig_amount
            obj.loan_kind = kind
            obj.installments_count = count
            obj.installment_number = 1
            obj.notes = f'{base_notes} (قسط 1/{count})'.strip()
            obj.save()

            created = [obj]
            for idx in range(2, count + 1):
                child = HRLoan.objects.create(
                    employee=obj.employee,
                    date=_add_months(obj.date, idx - 1),
                    amount=float(parts[idx - 1]),
                    total_amount=orig_amount,
                    loan_kind=kind,
                    parent_loan=obj,
                    installments_count=count,
                    installment_number=idx,
                    source_month=obj.source_month or '',
                    notes=f'{base_notes} (قسط {idx}/{count})'.strip(),
                )
                created.append(child)

        return Response({
            'id': get_ext_id(obj),
            'installments_count': count,
            'total_amount': orig_amount,
            'installments': [HRLoanSerializer(item).data for item in created],
        })

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        data = request.data

        if data.get('employee_id') is not None or data.get('employee') is not None:
            employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
            if not employee:
                return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
            hidden = hidden_employee_error(request, employee)
            if hidden:
                return hidden
            obj.employee = employee
        if data.get('date'):
            loan_date = parse_date(str(data.get('date')))
            if loan_date:
                new_locked_err = _locked_month_error(loan_date)
                if new_locked_err:
                    return new_locked_err
                obj.date = loan_date
        if data.get('amount') is not None:
            try:
                amount = parse_finite_float(data.get('amount'), 'مبلغ السلفة', default=0.0, minimum=0.0, allow_zero=False)
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            obj.amount = amount
            if (obj.installments_count or 1) == 1:
                obj.total_amount = amount
        if 'notes' in data:
            obj.notes = data.get('notes') or ''
        obj.save()
        return Response(HRLoanSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        for child in obj.installments.all():
            child_err = _locked_month_error(child.date)
            if child_err:
                return child_err
        return super().destroy(request, *args, **kwargs)


class HRBonusPlanViewSet(BasePermViewSet):
    """أنظمة المكافآت الدورية الديناميكية (حافز انتظام / جودة / أخرى)."""
    queryset = HRBonusPlan.objects.all()
    serializer_class = HRBonusPlanSerializer
    permission_classes = [CanManageHR]

    def _ensure_write_perm(self, request):
        profile = resolve_request_user_profile(request)
        if profile is None:
            raise PermissionDenied('مطلوب تسجيل الدخول')
        if (
            is_sudo_profile(profile)
            or profile.has_perm('manage_permissions')
            or profile.has_perm('can_manage_hr')
            or profile.has_perm('hr_payroll')
            or profile.has_perm('hr_rules')
        ):
            return
        raise PermissionDenied('لا تملك صلاحية إدارة أنظمة المكافآت الدورية')

    def create(self, request, *args, **kwargs):
        self._ensure_write_perm(request)
        data = request.data
        name = str(data.get('name') or '').strip()
        if not name:
            return Response({'detail': 'اسم نظام المكافأة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
        category = str(data.get('category') or 'attendance').strip()
        if category not in ('attendance', 'quality', 'other'):
            category = 'attendance'
        value_type = str(data.get('value_type') or 'fixed').strip()
        if value_type not in ('fixed', 'percent'):
            value_type = 'fixed'
        val = to_decimal(data.get('value'), Decimal('0.00'), places=2)
        if val <= Decimal('0.00'):
            return Response({'detail': 'قيمة المكافأة يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)
        abs_pct = min(Decimal('100.00'), max(Decimal('0.00'), to_decimal(data.get('absence_deduction_percent'), Decimal('100.00'), places=2)))
        late_pct = min(Decimal('100.00'), max(Decimal('0.00'), to_decimal(data.get('late_deduction_percent'), Decimal('100.00'), places=2)))

        obj = HRBonusPlan.objects.create(
            client_id=(data.get('id') or data.get('client_id') or None),
            name=name,
            category=category,
            value_type=value_type,
            value=val,
            requires_full_month=bool(data.get('requires_full_month', True)),
            affected_by_absence=bool(data.get('affected_by_absence', True)),
            absence_deduction_percent=abs_pct,
            affected_by_late=bool(data.get('affected_by_late', True)),
            late_deduction_percent=late_pct,
            is_active=bool(data.get('is_active', True)),
            notes=str(data.get('notes') or '').strip(),
        )
        return Response(HRBonusPlanSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        self._ensure_write_perm(request)
        obj = self.get_object()
        data = request.data
        if data.get('name') is not None:
            name = str(data.get('name') or '').strip()
            if not name:
                return Response({'detail': 'اسم نظام المكافأة مطلوب'}, status=status.HTTP_400_BAD_REQUEST)
            obj.name = name
        if data.get('category') in ('attendance', 'quality', 'other'):
            obj.category = data.get('category')
        if data.get('value_type') in ('fixed', 'percent'):
            obj.value_type = data.get('value_type')
        if data.get('value') not in (None, ''):
            val = to_decimal(data.get('value'), Decimal('0.00'), places=2)
            if val <= Decimal('0.00'):
                return Response({'detail': 'قيمة المكافأة يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)
            obj.value = val
        if 'requires_full_month' in data:
            obj.requires_full_month = bool(data.get('requires_full_month'))
        if 'affected_by_absence' in data:
            obj.affected_by_absence = bool(data.get('affected_by_absence'))
        if data.get('absence_deduction_percent') not in (None, ''):
            obj.absence_deduction_percent = min(
                Decimal('100.00'), max(Decimal('0.00'), to_decimal(data.get('absence_deduction_percent'), Decimal('100.00'), places=2))
            )
        if 'affected_by_late' in data:
            obj.affected_by_late = bool(data.get('affected_by_late'))
        if data.get('late_deduction_percent') not in (None, ''):
            obj.late_deduction_percent = min(
                Decimal('100.00'), max(Decimal('0.00'), to_decimal(data.get('late_deduction_percent'), Decimal('100.00'), places=2))
            )
        if 'is_active' in data:
            obj.is_active = bool(data.get('is_active'))
        if 'notes' in data:
            obj.notes = str(data.get('notes') or '').strip()
        obj.save()
        return Response(HRBonusPlanSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        self._ensure_write_perm(request)
        return super().destroy(request, *args, **kwargs)


class HRDirectBonusViewSet(BasePermViewSet):
    """المكافآت الفورية / المباشرة للموظفين."""
    queryset = HRDirectBonus.objects.select_related('employee').all()
    serializer_class = HRDirectBonusSerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'payroll'

    def get_queryset(self):
        qs = rank_scoped_queryset(
            HRDirectBonus.objects.select_related('employee').all(),
            self.request,
            field='employee__rank_level',
        )
        month_value = self.request.query_params.get('month')
        if month_value and re.match(r'^\d{4}-\d{2}$', month_value.strip()):
            month_start, month_end = month_bounds(month_value)
            qs = qs.filter(date__gte=month_start, date__lte=month_end)
        return qs

    def create(self, request, *args, **kwargs):
        data = request.data
        employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
        if not employee:
            return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
        hidden = hidden_employee_error(request, employee)
        if hidden:
            return hidden
        amount = to_decimal(data.get('amount'), Decimal('0.00'), places=2)
        if amount <= Decimal('0.00'):
            return Response({'detail': 'قيمة المكافأة يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)
        bonus_date = parse_date(str(data.get('date'))) if data.get('date') else date.today()
        bonus_date = bonus_date or date.today()
        locked_err = _locked_month_error(bonus_date)
        if locked_err:
            return locked_err
        obj = HRDirectBonus.objects.create(
            client_id=(data.get('id') or data.get('client_id') or None),
            employee=employee,
            date=bonus_date,
            amount=amount,
            reason=str(data.get('reason') or '').strip(),
        )
        return Response(HRDirectBonusSerializer(obj).data, status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        data = request.data
        if data.get('employee_id') is not None or data.get('employee') is not None:
            employee = resolve_by_id(HREmployee, data.get('employee_id') or data.get('employee'))
            if not employee:
                return Response({'detail': 'الموظف غير موجود'}, status=status.HTTP_400_BAD_REQUEST)
            hidden = hidden_employee_error(request, employee)
            if hidden:
                return hidden
            obj.employee = employee
        if data.get('date'):
            b_date = parse_date(str(data.get('date')))
            if b_date:
                new_locked_err = _locked_month_error(b_date)
                if new_locked_err:
                    return new_locked_err
                obj.date = b_date
        if data.get('amount') not in (None, ''):
            amount = to_decimal(data.get('amount'), Decimal('0.00'), places=2)
            if amount <= Decimal('0.00'):
                return Response({'detail': 'قيمة المكافأة يجب أن تكون أكبر من صفر'}, status=status.HTTP_400_BAD_REQUEST)
            obj.amount = amount
        if 'reason' in data:
            obj.reason = str(data.get('reason') or '').strip()
        obj.save()
        return Response(HRDirectBonusSerializer(obj).data)

    def destroy(self, request, *args, **kwargs):
        obj = self.get_object()
        locked_err = _locked_month_error(obj.date)
        if locked_err:
            return locked_err
        return super().destroy(request, *args, **kwargs)


class HRPayrollSnapshotViewSet(BasePermViewSet):
    """اعتماد وإغلاق كشف المرتبات الشهري + المعاينة الحية من الباك إند (Single Source of Truth)."""
    queryset = HRPayrollSnapshot.objects.all()
    serializer_class = HRPayrollSnapshotSerializer
    permission_classes = [CanManageHR]
    required_hr_section = 'payroll'
    # ممنوع تعديل أو حذف أو إنشاء اللقطة المالية مباشرة؛ فقط عبر lock / unlock / preview.
    http_method_names = ['get', 'post', 'head', 'options']

    def list(self, request, *args, **kwargs):
        snaps = self.filter_queryset(self.get_queryset())
        return Response([self._visible_snapshot_payload(request, snap) for snap in snaps])

    def retrieve(self, request, *args, **kwargs):
        snap = self.get_object()
        return Response(self._visible_snapshot_payload(request, snap))

    def create(self, request, *args, **kwargs):
        return Response(
            {'detail': 'اعتماد وإغلاق كشف المرتبات يتم عبر الإجراء المخصص /lock/ فقط.'},
            status=status.HTTP_405_METHOD_NOT_ALLOWED,
        )

    @staticmethod
    def _build_totals(rows: list) -> dict:
        def _s(key, default=0.0):
            return float(
                sum((Decimal(str(r.get(key, default) or 0)) for r in rows), Decimal('0.00'))
                .quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
            )
        payable_cash_total = float(
            sum(
                (
                    max(Decimal('0.00'), Decimal(str(r.get('payable_cash', r.get('net_pay', 0)) or 0)))
                    for r in rows
                ),
                Decimal('0.00'),
            ).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
        )
        return {
            'employees_count': len(rows),
            'base_salary': _s('base_salary'),
            'earned_base': _s('earned_base'),
            'overtime_pay': _s('overtime_pay'),
            'bonus_pay': _s('bonus_pay'),
            'attendance_deduction': _s('attendance_deduction'),
            'penalty_deduction': _s('penalty_deduction'),
            'loan_deduction': _s('loan_deduction'),
            'carryover_debt_deduction': _s('carryover_debt_deduction'),
            'total_deduction': _s('total_deduction'),
            'payable_cash': payable_cash_total,
            'net_pay': payable_cash_total,
        }

    @staticmethod
    def _build_live_rows(month_raw: str, employees_list, settings_obj, up_to_iso=None, max_event_date=None):
        from .hr_reports import _payroll_for_employee_month

        month_start, month_end = month_bounds(month_raw)
        lookup_start = month_start - timedelta(days=6)
        off_idx = weekly_off_weekday(settings_obj)

        emp_ids = [e.id for e in employees_list]
        att_qs = HRAttendanceRecord.objects.filter(
            employee_id__in=emp_ids, date__gte=lookup_start, date__lte=month_end
        )
        pen_qs = HRPenalty.objects.filter(
            employee_id__in=emp_ids, date__gte=month_start, date__lte=month_end
        )
        loan_qs = HRLoan.objects.filter(
            employee_id__in=emp_ids, date__gte=month_start, date__lte=month_end
        )
        bonus_qs = HRDirectBonus.objects.filter(
            employee_id__in=emp_ids, date__gte=month_start, date__lte=month_end
        )
        if max_event_date is not None:
            att_qs = att_qs.filter(date__lte=max_event_date)
            pen_qs = pen_qs.filter(date__lte=max_event_date)
            loan_qs = loan_qs.filter(date__lte=max_event_date)
            bonus_qs = bonus_qs.filter(date__lte=max_event_date)

        att_by_emp = {}
        for rec in att_qs:
            att_by_emp.setdefault(rec.employee_id, []).append(rec)
        pen_by_emp = {}
        for pen in pen_qs:
            pen_by_emp.setdefault(pen.employee_id, []).append(pen)
        loans_by_emp = {}
        for ln in loan_qs:
            loans_by_emp.setdefault(ln.employee_id, []).append(ln)
        bonuses_by_emp = {}
        for bn in bonus_qs:
            bonuses_by_emp.setdefault(bn.employee_id, []).append(bn)

        rows_json = []
        emp_by_ext_id = {}
        for emp in employees_list:
            emp_att = att_by_emp.get(emp.id, [])
            emp_pen = pen_by_emp.get(emp.id, [])
            emp_loans = loans_by_emp.get(emp.id, [])
            emp_bonuses = bonuses_by_emp.get(emp.id, [])
            if not emp.is_active and not (
                any(month_start <= r.date <= month_end for r in emp_att) or emp_pen or emp_loans or emp_bonuses
            ):
                continue
            ext_id = get_ext_id(emp)
            emp_by_ext_id[ext_id] = emp
            rec_by_date = {r.date: r for r in emp_att}
            emp_plans = [p for p in emp.recurring_bonus_plans.all() if p.is_active]
            calc = _payroll_for_employee_month(
                emp, emp_att, rec_by_date, emp_pen, emp_loans,
                month_raw, settings_obj, up_to_iso, off_idx,
                direct_bonuses=emp_bonuses,
                bonus_plans=emp_plans,
            )
            rows_json.append({
                'employee_id': ext_id,
                'employee_code': emp.employee_code or '',
                'employee_name': emp.name,
                'job_title': emp.job.title if emp.job else '',
                'department': emp.department or '',
                'department_label': emp.department_label or '',
                'rank_level': int(emp.rank_level),
                'is_active': bool(emp.is_active),
                'hire_date': emp.hire_date.isoformat() if emp.hire_date else None,
                'termination_date': emp.termination_date.isoformat() if emp.termination_date else None,
                'base_salary': calc['base_salary'],
                'day_rate': calc['day_rate'],
                'hour_rate': calc['hour_rate'],
                'shift_hours': calc['shift_hours'],
                'attended_days': calc['attended_days'],
                'paid_sunday_days': calc['paid_sunday_days'],
                'worked_weekly_off_days': calc['worked_weekly_off_days'],
                'weekly_off_extra_days': calc['weekly_off_extra_days'],
                'weekly_off_partial_hours': calc['weekly_off_partial_hours'],
                'weekly_off_extra_pay': calc['weekly_off_extra_pay'],
                'earned_days': calc['earned_days'],
                'earned_base': calc['earned_base'],
                'overtime_days': calc['overtime_days'],
                'overtime_hours': calc['overtime_hours'],
                'overtime_pay': calc['overtime_pay'],
                'direct_bonus_pay': calc['direct_bonus_pay'],
                'recurring_bonus_pay': calc['recurring_bonus_pay'],
                'bonus_pay': calc['bonus_pay'],
                'bonus_breakdown': calc['bonus_breakdown'],
                'attendance_days': calc['attendance_days'],
                'attendance_hours': calc['attendance_hours'],
                'attendance_deduction': calc['attendance_deduction'],
                'sunday_deduction_days': calc['sunday_deduction_days'],
                'sunday_deduction': calc['sunday_deduction'],
                'penalty_days': calc['penalty_days'],
                'penalty_hours': calc['penalty_hours'],
                'penalty_deduction': calc['penalty_deduction'],
                'regular_loan_deduction': calc['regular_loan_amount'],
                'carryover_debt_deduction': calc['carryover_debt_amount'],
                'loan_deduction': calc['loan_amount'],
                'total_deduction': calc['total_deduction'],
                'exact_net_pay': calc['exact_net_pay'],
                'rounded_net_pay': calc['rounded_net_pay'],
                'net_pay': calc['net_pay'],
                'payable_cash': calc['payable_cash'],
                'carryover_debt_next': calc['carryover_debt_next'],
                'grace_used_minutes': calc['grace_used_minutes'],
                'grace_limit_minutes': calc['grace_limit_minutes'],
                'grace_exceeded': calc['grace_exceeded'],
            })
        return rows_json, emp_by_ext_id

    def _unlock_meta(self, request, snap: HRPayrollSnapshot):
        profile = resolve_request_user_profile(request)
        is_top_admin = bool(
            is_sudo_profile(profile) or (profile is not None and profile.has_perm('manage_permissions'))
        )
        is_hr_supervisor = bool(profile is not None and profile.has_perm('can_manage_hr'))
        deadline = (snap.locked_at + timedelta(days=30)) if snap.locked_at else None
        within_30_days = bool(deadline and timezone.now() <= deadline)
        next_month = _next_month_key(snap.month)
        next_is_locked = HRPayrollSnapshot.objects.filter(month=next_month, is_locked=True).exists()
        can_unlock = (is_top_admin or (is_hr_supervisor and within_30_days)) and not next_is_locked
        return {
            'can_unlock': can_unlock,
            'within_supervisor_window': within_30_days,
            'supervisor_unlock_deadline': deadline.isoformat() if deadline else '',
            'next_month_locked': next_is_locked,
            'next_month': next_month,
        }

    def _visible_snapshot_payload(self, request, snap: HRPayrollSnapshot):
        data = HRPayrollSnapshotSerializer(snap).data
        allowed_ranks = visible_rank_levels(get_viewer_rank(request))
        rows = [
            row for row in (data.get('rows') or [])
            if coerce_rank_level(row.get('rank_level'), DEFAULT_RANK_LEVEL) in allowed_ranks
        ]
        data['rows'] = rows
        data['totals'] = self._build_totals(rows)
        data.update(self._unlock_meta(request, snap))
        return data

    @action(detail=False, methods=['get'], url_path='for-month')
    def for_month(self, request):
        month_raw = str(request.query_params.get('month') or '').strip()
        if not re.match(r'^\d{4}-\d{2}$', month_raw):
            return Response({'detail': 'صيغة الشهر غير صحيحة (YYYY-MM)'}, status=status.HTTP_400_BAD_REQUEST)
        snap = HRPayrollSnapshot.objects.filter(month=month_raw, is_locked=True).first()
        if not snap:
            return Response({'is_locked': False, 'month': month_raw, 'snapshot': None})
        return Response({
            'is_locked': True,
            'month': month_raw,
            'snapshot': self._visible_snapshot_payload(request, snap),
        })

    @action(detail=False, methods=['get'], url_path='preview')
    def preview(self, request):
        """
        مصدر الحساب الوحيد (Single Source of Truth) لشاشة المرتبات والسُلف:
        يُرجع اللقطة المجمّدة إذا كان الشهر مغلقاً، أو يحسب الكشف حياً في الباك إند باستخدام Decimal.
        """
        month_raw = str(request.query_params.get('month') or '').strip()
        if not re.match(r'^\d{4}-\d{2}$', month_raw):
            return Response({'detail': 'صيغة الشهر غير صحيحة (YYYY-MM)'}, status=status.HTTP_400_BAD_REQUEST)

        as_of = str(request.query_params.get('as_of') or '').strip().lower()
        snap = HRPayrollSnapshot.objects.filter(month=month_raw, is_locked=True).first()
        if snap and as_of != 'today':
            visible = self._visible_snapshot_payload(request, snap)
            return Response({
                'is_locked': True,
                'month': month_raw,
                'snapshot': visible,
                'rows': visible['rows'],
                'totals': visible['totals'],
                'settings_snapshot': visible.get('settings_snapshot') or {},
            })

        settings_obj = HRAttendanceSettings.get_solo()
        month_start, month_end = month_bounds(month_raw)
        today = timezone.localdate()
        current_month_key = today.strftime('%Y-%m')
        up_to_iso = (today - timedelta(days=1)) if (month_raw == current_month_key and today < month_end) else None
        max_event_date = today if as_of == 'today' else None

        visible_employees = list(
            rank_scoped_queryset(
                HREmployee.objects.select_related('job')
                .prefetch_related('recurring_bonus_plans')
                .exclude(rank_level=RANK_SUDO),
                request,
                field='rank_level',
            ).order_by('name')
        )
        rows, _ = self._build_live_rows(
            month_raw, visible_employees, settings_obj, up_to_iso=up_to_iso, max_event_date=max_event_date
        )
        return Response({
            'is_locked': False,
            'month': month_raw,
            'snapshot': None,
            'rows': rows,
            'totals': self._build_totals(rows),
            'settings_snapshot': HRAttendanceSettingsSerializer(settings_obj).data,
        })

    @action(detail=False, methods=['post'])
    def lock(self, request):
        month_raw = str(request.data.get('month') or '').strip()
        if not re.match(r'^\d{4}-\d{2}$', month_raw):
            return Response({'detail': 'صيغة الشهر غير صحيحة (YYYY-MM)'}, status=status.HTTP_400_BAD_REQUEST)
        if HRPayrollSnapshot.objects.filter(month=month_raw, is_locked=True).exists():
            return Response({'detail': f'شهر {month_raw} معتمد ومغلق بالفعل'}, status=status.HTTP_400_BAD_REQUEST)

        month_start, month_end = month_bounds(month_raw)
        settings_obj = HRAttendanceSettings.get_solo()

        # نحفظ كشف كل الموظفين النشطين + أي موظف غير نشط له سجلات في هذا الشهر.
        all_employees = list(
            HREmployee.objects.select_related('job')
            .prefetch_related('recurring_bonus_plans')
            .exclude(rank_level=RANK_SUDO)
            .order_by('name')
        )

        today = timezone.localdate()
        current_month_key = today.strftime('%Y-%m')
        # في اليوم الأخير من الشهر (مثل 28 فبراير) يُعامل الشهر كمكتمل (30 يوماً) عند الإغلاق.
        up_to_iso = (today - timedelta(days=1)) if (month_raw == current_month_key and today < month_end) else None

        with transaction.atomic():
            if HRPayrollSnapshot.objects.select_for_update().filter(month=month_raw, is_locked=True).exists():
                return Response({'detail': f'شهر {month_raw} معتمد ومغلق بالفعل'}, status=status.HTTP_400_BAD_REQUEST)

            rows_json, emp_by_ext_id = self._build_live_rows(
                month_raw, all_employees, settings_obj, up_to_iso=up_to_iso
            )
            totals_json = self._build_totals(rows_json)

            profile = resolve_request_user_profile(request)
            locker_name = (getattr(profile, 'real_name', '') or getattr(profile, 'username', '') or 'النظام') if profile else 'النظام'
            settings_snap = HRAttendanceSettingsSerializer(settings_obj).data

            snap, _ = HRPayrollSnapshot.objects.update_or_create(
                month=month_raw,
                defaults={
                    'is_locked': True,
                    'locked_by': locker_name,
                    'settings_snapshot': settings_snap,
                    'rows_json': rows_json,
                    'totals_json': totals_json,
                    'notes': str(request.data.get('notes') or '').strip(),
                },
            )
            # ترحيل الأرصدة السالبة تلقائياً كمديونية للشهر التالي بدقة القرش ومنع التكرار (Idempotency).
            _sync_carryover_debts_for_month(month_raw, rows_json, emp_by_ext_id)

        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='status_change',
            target_name=f'كشف رواتب شهر {month_raw}',
            # لا نسجّل إجماليات المبالغ أو عدد الموظفين الكلي هنا حتى لا تنكشف رواتب
            # الرتب الأعلى في سجل المراقبة لمستخدمين من رتب أدنى.
            details=f"اعتمد وأغلق كشف مرتبات شهر {month_raw}",
            changes=[
                {'field': 'is_locked', 'label': 'حالة كشف الرواتب', 'old': 'مفتوح', 'new': 'معتمد ومغلق'},
            ],
        )
        return Response({
            'is_locked': True,
            'month': month_raw,
            'snapshot': self._visible_snapshot_payload(request, snap),
        }, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['post'])
    def unlock(self, request):
        profile = resolve_request_user_profile(request)
        month_raw = str(request.data.get('month') or '').strip()
        if not re.match(r'^\d{4}-\d{2}$', month_raw):
            return Response({'detail': 'صيغة الشهر غير صحيحة (YYYY-MM)'}, status=status.HTTP_400_BAD_REQUEST)

        snap = HRPayrollSnapshot.objects.filter(month=month_raw).first()
        is_top_admin = bool(
            is_sudo_profile(profile) or (profile is not None and profile.has_perm('manage_permissions'))
        )
        is_hr_supervisor = bool(profile is not None and profile.has_perm('can_manage_hr'))

        if not is_top_admin:
            if not is_hr_supervisor:
                raise PermissionDenied(
                    'فك إغلاق كشف المرتبات مخصص للإدارة العليا، أو للمشرف خلال 30 يوماً من الإغلاق فقط.'
                )
            if snap is not None and snap.locked_at and (timezone.now() - snap.locked_at) > timedelta(days=30):
                raise PermissionDenied(
                    'انتهت مهلة الـ 30 يوماً المسموح بها للمشرف لإعادة فتح هذا الشهر؛ يرجى الرجوع للإدارة العليا.'
                )

        if not snap:
            return Response({'detail': f'لا يوجد إغلاق محفوظ لشهر {month_raw}'}, status=status.HTTP_404_NOT_FOUND)

        # حماية الأرصدة المرحّلة (بند 24 وحالة 14): يُمنع إعادة فتح شهر مغلق إذا كان الشهر التالي مغلقاً بالفعل.
        next_month = _next_month_key(month_raw)
        if HRPayrollSnapshot.objects.filter(month=next_month, is_locked=True).exists():
            return Response(
                {
                    'detail': (
                        f'لا يمكن إعادة فتح شهر {month_raw} لأن الشهر التالي ({next_month}) مغلق بالفعل. '
                        f'يرجى إعادة فتح شهر {next_month} أولاً لحماية الأرصدة المرحّلة.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        snap.delete()
        set_audit_meta(
            request,
            section='الموارد البشرية',
            action_type='status_change',
            target_name=f'كشف رواتب شهر {month_raw}',
            details=f"أعاد فتح كشف مرتبات شهر {month_raw} للتعديل",
            changes=[
                {'field': 'is_locked', 'label': 'حالة كشف الرواتب', 'old': 'معتمد ومغلق', 'new': 'مفتوح'},
            ],
        )
        return Response({'is_locked': False, 'month': month_raw, 'status': 'unlocked'})


# ---------------------------------------------------------------------------
# تصفير بيانات المصنع الانتقائي (Factory Reset) — مخصص لحساب sudo فقط
# ---------------------------------------------------------------------------
