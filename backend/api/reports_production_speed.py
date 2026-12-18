"""
Read-only Production & Speed Analytics Engine (`GET /api/reports/production-speed/`).

Queries full PostgreSQL history cleanly (zero N+1) across all 7 factory departments:
  cutting, printing, sewing, finishing, ironing, packaging, dozens.

Supports:
  - Multi-department / multi-monitor comparison
  - Worker discovery & worker-level production attribution (cutting, finishing, ironing, packaging)
  - Sub-stage (`stage_task`) and Brand (`factory_name`) filtering
  - Unit conversion (`piece`, `set`, `model`, `dozen`)
  - Zero-filled time buckets (`daily`, `weekly`, `monthly`)
  - Strict privacy: NEVER reads or exposes HR salary, national_id, phone, or financial fields.
"""
from collections import defaultdict
from datetime import date, timedelta
from django.db.models import Q
from django.utils import timezone

from .models import (
    AssemblyDailyProductionEntry,
    AssemblyStageRecord,
    CuttingRecord,
    DozenProductionLog,
    FactoryBrand,
    FinishingDailyProductionEntry,
    FinishingRecord,
    HR_DEPARTMENT_LABELS,
    HREmployee,
    PrintDispatch,
    SewingDispatch,
)
from .reports import (
    PART_LABELS,
    RECEIVED_DISPATCH_STATUSES,
    _clean_metric_number,
    _load_model_set_divisors,
    _model_part_good_pieces,
    _model_total_good_pieces,
    _parse_iso_date,
    _part_key,
    _previous_period,
    _record_bucket_date,
    _record_date,
    format_arabic_period_label,
)
from .services_stages import build_model_piece_color_size_matrix, resolve_auto_quantity


SPEED_DEPARTMENT_CHOICES = [
    ('cutting', 'القص'),
    ('printing', 'المطابع والتطريز'),
    ('sewing', 'المكن والخياطة'),
    ('finishing', 'التشطيب'),
    ('ironing', 'المكواة'),
    ('packaging', 'التعبئة والتغليف'),
    ('dozens', 'الدَست'),
]
SPEED_DEPARTMENT_LABELS = dict(SPEED_DEPARTMENT_CHOICES)
SPEED_DEPARTMENT_ORDER = [key for key, _ in SPEED_DEPARTMENT_CHOICES]

WORKER_TRACKED_DEPARTMENTS = frozenset({'cutting', 'finishing', 'ironing', 'packaging'})

SPEED_UNIT_META = {
    'piece': {'label': 'قطعة', 'phrase': 'بالقطعة'},
    'set': {'label': 'طقم', 'phrase': 'بالطقم'},
    'model': {'label': 'موديل', 'phrase': 'بالموديل'},
    'dozen': {'label': 'دستة', 'phrase': 'بالدستة'},
}
_UNIT_ALIASES = {
    'piece': 'piece',
    'pieces': 'piece',
    'set': 'set',
    'sets': 'set',
    'model': 'model',
    'models': 'model',
    'dozen': 'dozen',
    'dozens': 'dozen',
}

_ARABIC_MONTHS_SHORT = [
    'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
]

_DRILLDOWN_LIMIT = 500


def normalize_worker_name(raw) -> str:
    """Trim outer spaces and collapse repeated internal whitespace so worker names unify cleanly."""
    return ' '.join(str(raw or '').strip().split())


def normalize_department_code(raw) -> str:
    code = str(raw or '').strip().lower()
    if code == 'packing':
        return 'packaging'
    if code == 'dest':
        return 'dozens'
    return code if code in SPEED_DEPARTMENT_LABELS else ''


def parse_departments_param(raw_departments, fallback_department=None) -> list:
    tokens = []
    for source in (raw_departments, fallback_department):
        if not source:
            continue
        if isinstance(source, (list, tuple, set)):
            items = source
        else:
            items = str(source).split(',')
        for item in items:
            norm = normalize_department_code(item)
            if norm and norm not in tokens:
                tokens.append(norm)
        if tokens:
            break
    return tokens or ['cutting']


def normalize_unit_code(raw) -> str:
    clean = str(raw or 'piece').strip().lower()
    return _UNIT_ALIASES.get(clean, 'piece')


def _parse_csv_param(raw) -> list:
    if not raw:
        return []
    if isinstance(raw, (list, tuple, set)):
        items = raw
    else:
        items = str(raw).split(',')
    out = []
    for item in items:
        s = normalize_worker_name(item)
        if s and s not in out:
            out.append(s)
    return out


def _resolve_speed_period(period, date_from=None, date_to=None):
    today = timezone.localdate()
    parsed_from = _parse_iso_date(date_from)
    parsed_to = _parse_iso_date(date_to)

    raw_period = str(period or '').strip().lower()
    if not raw_period and (parsed_from or parsed_to):
        raw_period = 'custom'
    if not raw_period:
        raw_period = '30d'

    if raw_period == 'today':
        key = 'today'
        start = end = today
    elif raw_period in ('7d', 'week', 'last_7_days'):
        key = '7d'
        start = today - timedelta(days=6)
        end = today
    elif raw_period in ('14d', 'last_14_days'):
        key = '14d'
        start = today - timedelta(days=13)
        end = today
    elif raw_period in ('30d', 'last_30_days'):
        key = '30d'
        start = today - timedelta(days=29)
        end = today
    elif raw_period in ('90d', 'last_90_days'):
        key = '90d'
        start = today - timedelta(days=89)
        end = today
    elif raw_period in ('this_month', 'month'):
        key = 'this_month'
        start = today.replace(day=1)
        end = today
    elif raw_period == 'custom':
        key = 'custom'
        start = parsed_from or (today - timedelta(days=29))
        end = parsed_to or today
    else:
        key = '30d'
        start = today - timedelta(days=29)
        end = today

    if end < start:
        start, end = end, start
    days = max(1, (end - start).days + 1)
    return start, end, days, key


def _resolve_speed_granularity(granularity, days: int) -> str:
    clean = str(granularity or '').strip().lower()
    if clean in ('daily', 'weekly', 'monthly'):
        return clean
    if days <= 45:
        return 'daily'
    if days <= 180:
        return 'weekly'
    return 'monthly'


def _build_time_buckets(start: date, end: date, granularity: str) -> list:
    buckets = []
    seen = set()

    if granularity == 'daily':
        cursor = start
        while cursor <= end:
            key = cursor.isoformat()
            buckets.append({
                'key': key,
                'label': format_arabic_period_label(cursor, 'daily'),
                'short_label': f'{cursor.day}/{cursor.month}',
                'start_date': key,
                'end_date': key,
            })
            cursor += timedelta(days=1)
        return buckets

    if granularity == 'weekly':
        cursor = start - timedelta(days=start.weekday())
        while cursor <= end:
            key = cursor.isoformat()
            if key not in seen:
                seen.add(key)
                w_end = cursor + timedelta(days=6)
                eff_start = max(start, cursor)
                eff_end = min(end, w_end)
                buckets.append({
                    'key': key,
                    'label': f'{eff_start.day}/{eff_start.month} — {eff_end.day}/{eff_end.month}/{eff_end.year}',
                    'short_label': f'{eff_start.day}/{eff_start.month}',
                    'start_date': eff_start.isoformat(),
                    'end_date': eff_end.isoformat(),
                })
            cursor += timedelta(days=7)
        return buckets

    # monthly
    cursor = start.replace(day=1)
    while cursor <= end:
        key = cursor.isoformat()
        if key not in seen:
            seen.add(key)
            if cursor.month == 12:
                next_month = cursor.replace(year=cursor.year + 1, month=1, day=1)
            else:
                next_month = cursor.replace(month=cursor.month + 1, day=1)
            month_end = next_month - timedelta(days=1)
            eff_start = max(start, cursor)
            eff_end = min(end, month_end)
            m_label = f'{_ARABIC_MONTHS_SHORT[cursor.month - 1]} {cursor.year}'
            buckets.append({
                'key': key,
                'label': m_label,
                'short_label': m_label,
                'start_date': eff_start.isoformat(),
                'end_date': eff_end.isoformat(),
            })
        if cursor.month == 12:
            cursor = cursor.replace(year=cursor.year + 1, month=1, day=1)
        else:
            cursor = cursor.replace(month=cursor.month + 1, day=1)
    return buckets


def _resolve_brand_match(brand_param):
    """
    Matches optional brand filter by FactoryBrand.name (exact/icase), client_id, or numeric PK.
    Returns (brand_obj_or_None, has_filter_bool).
    """
    clean = str(brand_param or '').strip()
    if not clean or clean.lower() in ('all', 'null', 'none'):
        return None, False
    qs = FactoryBrand.objects.all().only('id', 'client_id', 'name')
    if clean.isdigit():
        found = qs.filter(Q(pk=int(clean)) | Q(client_id=clean) | Q(name__iexact=clean)).first()
    else:
        found = qs.filter(Q(client_id=clean) | Q(name__iexact=clean)).first()
    return found, True


def _load_safe_hr_directory():
    """
    Loads active HR employees strictly WITHOUT any salary, national_id, phone, or PII fields.
    Returns (list_of_safe_dicts, by_id_map, by_norm_name_map).
    """
    qs = (
        HREmployee.objects.filter(is_active=True)
        .select_related('job')
        .only('id', 'employee_code', 'name', 'job__title', 'job__department')
        .order_by('name', 'id')
    )
    directory = []
    by_id = {}
    by_norm_name = {}
    name_counts = defaultdict(int)

    for emp in qs:
        norm_name = normalize_worker_name(emp.name)
        if not norm_name:
            continue
        hr_dept = str(emp.job.department if (emp.job_id and emp.job) else '').strip().lower()
        job_title = normalize_worker_name(emp.job.title if (emp.job_id and emp.job) else '')
        info = {
            'id': emp.id,
            'key': f'emp:{emp.id}',
            'name': norm_name,
            'employee_code': str(emp.employee_code or '').strip(),
            'hr_department': hr_dept,
            'hr_department_label': HR_DEPARTMENT_LABELS.get(hr_dept, hr_dept) if hr_dept else '',
            'job_title': job_title,
        }
        directory.append(info)
        by_id[emp.id] = info
        name_counts[norm_name.lower()] += 1
        if name_counts[norm_name.lower()] == 1:
            by_norm_name[norm_name.lower()] = info
        else:
            # Ambiguous duplicate HR names: avoid accidental auto-merge by bare name
            by_norm_name.pop(norm_name.lower(), None)

    return directory, by_id, by_norm_name


def _hr_matches_department(emp_info: dict, department: str) -> bool:
    hr_dept = emp_info['hr_department']
    combined = f"{emp_info['job_title']} {emp_info['hr_department_label']}".strip()
    if department == 'finishing':
        return hr_dept in ('finishing', 'crow') or any(
            kw in combined for kw in ('تشطيب', 'عمال', 'قص فتلة', 'تنظيف', 'زراير', 'عراوي')
        )
    if department == 'ironing':
        return hr_dept in ('ironing', 'crow') or any(
            kw in combined for kw in ('مكوا', 'كي', 'عمال')
        )
    if department == 'packaging':
        return hr_dept in ('packaging', 'crow') or any(
            kw in combined for kw in ('تعبئ', 'تغليف', 'أمبالاج', 'امبالاج', 'عمال')
        )
    if department == 'cutting':
        return hr_dept == 'cutting' or any(
            kw in combined for kw in ('قص', 'مقصدار', 'فراش')
        )
    return False


def _resolve_worker_identity(employee_obj, raw_worker_name, hr_by_id, hr_by_norm_name, role_hint=''):
    """Unifies worker identity via linked HREmployee or normalized name (zero PII/salary)."""
    if employee_obj is not None:
        emp_info = hr_by_id.get(employee_obj.id)
        if emp_info is None:
            norm_emp_name = normalize_worker_name(employee_obj.name or raw_worker_name)
            job_title = normalize_worker_name(
                employee_obj.job.title if (getattr(employee_obj, 'job_id', None) and employee_obj.job) else ''
            )
            emp_info = {
                'id': employee_obj.id,
                'key': f'emp:{employee_obj.id}',
                'name': norm_emp_name,
                'employee_code': str(getattr(employee_obj, 'employee_code', '') or '').strip(),
                'job_title': job_title,
            }
        return {
            'key': emp_info['key'],
            'name': emp_info['name'],
            'employee_code': emp_info['employee_code'],
            'role_hint': role_hint or emp_info.get('job_title', ''),
        }

    norm_name = normalize_worker_name(raw_worker_name)
    if not norm_name:
        return None
    matched = hr_by_norm_name.get(norm_name.lower())
    if matched is not None:
        return {
            'key': matched['key'],
            'name': matched['name'],
            'employee_code': matched['employee_code'],
            'role_hint': role_hint or matched.get('job_title', ''),
        }
    return {
        'key': f'name:{norm_name}',
        'name': norm_name,
        'employee_code': '',
        'role_hint': role_hint,
    }


def _collect_department_events(
    department: str,
    start: date,
    end: date,
    hr_by_id: dict,
    hr_by_norm_name: dict,
    brand_obj=None,
    worker_logs_only: bool = False,
):
    """
    Collects zero-N+1 production events for a single department within [start, end].

    For `finishing`, `ironing`, and `packaging`:
      - Uses daily worker logs (`FinishingDailyProductionEntry` / `AssemblyDailyProductionEntry`)
        whenever logged on a batch (so in-progress batches immediately show daily speed AND
        avoid double-counting when the batch later records `actual_exit_date`).
      - When `worker_logs_only=False`, also includes completed batches (`actual_exit_date` in range)
        that have NO daily worker logs (e.g., external workshops or legacy completed batches).
    """
    events = []
    dept_label = SPEED_DEPARTMENT_LABELS.get(department, department)

    # 1) CUTTING (القص)
    if department == 'cutting':
        qs = (
            CuttingRecord.objects.filter(
                is_sub_cut=False,
                model__is_deleted=False,
                created_at__date__range=(start, end),
            )
            .select_related('model', 'model__factory', 'routing_group', 'routing_piece')
            .order_by('-created_at', '-id')
        )
        if brand_obj is not None:
            qs = qs.filter(model__factory_id=brand_obj.pk)
        records = list(qs)
        models_map = {r.model_id: r.model for r in records if r.model_id}
        divisors, _ = _load_model_set_divisors(list(models_map.values()))

        for rec in records:
            ev_date = _record_date(rec.created_at)
            if ev_date is None or ev_date < start or ev_date > end:
                continue
            pieces = max(0, int(rec.pieces_count or 0))
            if pieces <= 0:
                continue
            div = divisors.get(rec.model_id, 1)
            sets_val = pieces / float(div)

            if rec.routing_group_id:
                piece_label = rec.routing_group.name
            elif rec.routing_piece_id:
                piece_label = rec.routing_piece.name
            else:
                piece_label = PART_LABELS.get(_part_key(rec.part_type), rec.part_type or '')

            cutter_norm = normalize_worker_name(rec.cutter_name)
            spreader_norm = normalize_worker_name(rec.spreader_name)
            attributions = []
            seen_keys = set()
            if cutter_norm:
                role = 'مقصدار / فراش' if (spreader_norm and spreader_norm.lower() == cutter_norm.lower()) else 'مقصدار'
                ident = _resolve_worker_identity(None, cutter_norm, hr_by_id, hr_by_norm_name, role_hint=role)
                if ident and ident['key'] not in seen_keys:
                    seen_keys.add(ident['key'])
                    attributions.append(ident)
            if spreader_norm and spreader_norm.lower() != cutter_norm.lower():
                ident = _resolve_worker_identity(None, spreader_norm, hr_by_id, hr_by_norm_name, role_hint='فراش')
                if ident and ident['key'] not in seen_keys:
                    seen_keys.add(ident['key'])
                    attributions.append(ident)

            actor_display = ' / '.join([x for x in (cutter_norm, spreader_norm) if x]) or 'قسم القص'
            events.append({
                'id': f'cut-{rec.id}',
                'date': ev_date,
                'department': 'cutting',
                'department_label': dept_label,
                'model': rec.model,
                'piece_label': piece_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': normalize_worker_name(rec.fabric_color),
                'size_name': '',
                'stage_task': '',
                'notes': str(rec.notes or '').strip(),
                'actor_display': actor_display,
                'worker_attributions': attributions,
            })
        return events

    # 2) PRINTING (المطابع والتطريز)
    if department == 'printing':
        if worker_logs_only:
            return events
        qs = (
            PrintDispatch.objects.filter(model__is_deleted=False)
            .filter(
                Q(received_date__range=(start, end), status__in=RECEIVED_DISPATCH_STATUSES)
                | Q(dispatch_date__range=(start, end))
            )
            .select_related('model', 'model__factory', 'workshop', 'routing_piece')
            .order_by('-created_at', '-id')
        )
        if brand_obj is not None:
            qs = qs.filter(model__factory_id=brand_obj.pk)
        records = list(qs)
        models_map = {r.model_id: r.model for r in records if r.model_id}
        _, print_slots = _load_model_set_divisors(list(models_map.values()))

        for rec in records:
            is_received = rec.status in RECEIVED_DISPATCH_STATUSES
            ev_date = rec.received_date if (is_received and rec.received_date) else rec.dispatch_date
            if ev_date is None or ev_date < start or ev_date > end:
                continue
            pieces = (
                int(rec.received_pieces or 0)
                if (is_received and int(rec.received_pieces or 0) > 0)
                else int(rec.pieces_count or 0)
            )
            if pieces <= 0:
                continue
            slots = print_slots.get(rec.model_id, 1)
            sets_val = pieces / float(slots)
            actor = (rec.workshop.name if rec.workshop_id else rec.print_house) or 'مطبعة'
            piece_label = (
                rec.routing_piece.name
                if rec.routing_piece_id
                else (rec.piece_label or PART_LABELS.get(_part_key(rec.piece_type), rec.piece_type or ''))
            )
            if int(rec.cycle_number or 1) > 1:
                piece_label = f'{piece_label} (دورة {rec.cycle_number})'
            events.append({
                'id': f'prt-{rec.id}',
                'date': ev_date,
                'department': 'printing',
                'department_label': dept_label,
                'model': rec.model,
                'piece_label': piece_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': '',
                'size_name': '',
                'stage_task': '',
                'notes': str(rec.notes or '').strip(),
                'actor_display': actor,
                'worker_attributions': [],
            })
        return events

    # 3) SEWING (المكن والخياطة)
    if department == 'sewing':
        if worker_logs_only:
            return events
        qs = (
            SewingDispatch.objects.filter(model__is_deleted=False)
            .filter(
                Q(received_date__range=(start, end), status__in=RECEIVED_DISPATCH_STATUSES)
                | Q(dispatched_date__range=(start, end))
            )
            .select_related('model', 'model__factory', 'workshop', 'routing_group', 'routing_piece')
            .order_by('-created_at', '-id')
        )
        if brand_obj is not None:
            qs = qs.filter(model__factory_id=brand_obj.pk)
        records = list(qs)
        models_map = {r.model_id: r.model for r in records if r.model_id}
        divisors, _ = _load_model_set_divisors(list(models_map.values()))

        for rec in records:
            is_received = rec.status in RECEIVED_DISPATCH_STATUSES
            ev_date = rec.received_date if (is_received and rec.received_date) else rec.dispatched_date
            if ev_date is None or ev_date < start or ev_date > end:
                continue
            pieces = (
                int(rec.received_pieces or 0)
                if (is_received and int(rec.received_pieces or 0) > 0)
                else int(rec.pieces_count or 0)
            )
            if pieces <= 0:
                continue
            div = divisors.get(rec.model_id, 1)
            sets_val = pieces / float(div)
            actor = (rec.workshop.name if rec.workshop_id else rec.workshop_name) or 'ورشة مكن'
            if rec.routing_group_id:
                piece_label = rec.routing_group.name
            elif rec.routing_piece_id:
                piece_label = rec.routing_piece.name
            else:
                piece_label = rec.piece_label or rec.get_piece_type_display() or rec.piece_type or ''
            events.append({
                'id': f'sew-{rec.id}',
                'date': ev_date,
                'department': 'sewing',
                'department_label': dept_label,
                'model': rec.model,
                'piece_label': piece_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': '',
                'size_name': '',
                'stage_task': '',
                'notes': str(rec.notes or '').strip(),
                'actor_display': actor,
                'worker_attributions': [],
            })
        return events

    # 4) FINISHING (التشطيب)
    if department == 'finishing':
        entry_qs = (
            FinishingDailyProductionEntry.objects.filter(
                finishing_record__model__is_deleted=False,
                work_date__range=(start, end),
            )
            .select_related(
                'finishing_record',
                'finishing_record__model',
                'finishing_record__model__factory',
                'finishing_record__routing_group',
                'finishing_record__routing_piece',
                'employee',
                'employee__job',
            )
            .only(
                'id', 'finishing_record_id', 'work_date', 'employee_id', 'worker_name',
                'color_name', 'size_name', 'quantity', 'is_quantity_manual', 'stage_task', 'notes',
                'finishing_record__id', 'finishing_record__model_id', 'finishing_record__part_type',
                'finishing_record__piece_label', 'finishing_record__pieces_count',
                'finishing_record__routing_group_id', 'finishing_record__routing_piece_id',
                'finishing_record__routing_group__name', 'finishing_record__routing_piece__name',
                'finishing_record__model__id', 'finishing_record__model__client_id',
                'finishing_record__model__model_code', 'finishing_record__model__model_type',
                'finishing_record__model__routing_mode', 'finishing_record__model__garment_parts',
                'finishing_record__model__garment_composition', 'finishing_record__model__size_category_id',
                'finishing_record__model__factory_id', 'finishing_record__model__factory__name',
                'employee__id', 'employee__employee_code', 'employee__name',
                'employee__job__title', 'employee__job__department',
            )
            .order_by('-work_date', '-id')
        )
        if brand_obj is not None:
            entry_qs = entry_qs.filter(finishing_record__model__factory_id=brand_obj.pk)
        entries = list(entry_qs)

        fallback_recs = []
        if not worker_logs_only:
            completed_qs = (
                FinishingRecord.objects.filter(
                    model__is_deleted=False,
                    actual_exit_date__range=(start, end),
                )
                .select_related('model', 'model__factory', 'workshop', 'routing_group', 'routing_piece')
                .order_by('-actual_exit_date', '-id')
            )
            if brand_obj is not None:
                completed_qs = completed_qs.filter(model__factory_id=brand_obj.pk)
            completed_list = list(completed_qs)
            if completed_list:
                completed_ids = [r.id for r in completed_list]
                recs_with_logs = set(
                    FinishingDailyProductionEntry.objects.filter(finishing_record_id__in=completed_ids)
                    .values_list('finishing_record_id', flat=True)
                    .distinct()
                )
                fallback_recs = [r for r in completed_list if r.id not in recs_with_logs]

        models_map = {}
        for ent in entries:
            if ent.finishing_record and ent.finishing_record.model_id:
                models_map[ent.finishing_record.model_id] = ent.finishing_record.model
        for rec in fallback_recs:
            if rec.model_id:
                models_map[rec.model_id] = rec.model
        divisors, _ = _load_model_set_divisors(list(models_map.values()))
        matrix_cache = {}

        for ent in entries:
            rec = ent.finishing_record
            m = rec.model
            qty = max(0, int(ent.quantity or 0))
            if qty == 0 and not ent.is_quantity_manual and (ent.color_name or ent.size_name):
                if rec.id not in matrix_cache:
                    matrix_cache[rec.id] = build_model_piece_color_size_matrix(
                        m,
                        part_type=rec.part_type,
                        routing_group_id=rec.routing_group_id,
                        routing_piece_id=rec.routing_piece_id,
                        batch_pieces_count=int(rec.pieces_count or 0),
                    )
                qty = resolve_auto_quantity(matrix_cache[rec.id], ent.color_name, ent.size_name)
            if qty <= 0:
                continue

            div = 1 if rec.part_type == 'single' else divisors.get(m.id, 1)
            sets_val = qty / float(div)
            piece_label = (
                rec.routing_group.name
                if rec.routing_group_id
                else (
                    rec.routing_piece.name
                    if rec.routing_piece_id
                    else (rec.piece_label or PART_LABELS.get(_part_key(rec.part_type), rec.part_type or ''))
                )
            )
            ident = _resolve_worker_identity(
                ent.employee if ent.employee_id else None,
                ent.worker_name,
                hr_by_id,
                hr_by_norm_name,
                role_hint='تشطيب',
            )
            attributions = [ident] if ident else []
            events.append({
                'id': f'fin-log-{ent.id}',
                'date': ent.work_date,
                'department': 'finishing',
                'department_label': dept_label,
                'model': m,
                'piece_label': piece_label,
                'pieces': qty,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': normalize_worker_name(ent.color_name),
                'size_name': normalize_worker_name(ent.size_name),
                'stage_task': normalize_worker_name(ent.stage_task),
                'notes': str(ent.notes or '').strip(),
                'actor_display': ident['name'] if ident else 'قسم التشطيب',
                'worker_attributions': attributions,
            })

        for rec in fallback_recs:
            m = rec.model
            pieces = int(rec.pieces_count or 0) or _model_part_good_pieces(m, rec.part_type)
            if pieces <= 0:
                continue
            div = 1 if rec.part_type == 'single' else divisors.get(m.id, 1)
            sets_val = pieces / float(div)
            piece_label = (
                rec.routing_group.name
                if rec.routing_group_id
                else (
                    rec.routing_piece.name
                    if rec.routing_piece_id
                    else (rec.piece_label or PART_LABELS.get(_part_key(rec.part_type), rec.part_type or ''))
                )
            )
            actor = (rec.workshop.name if rec.workshop_id else rec.vendor_name) or 'قسم التشطيب'
            events.append({
                'id': f'fin-{rec.id}',
                'date': rec.actual_exit_date,
                'department': 'finishing',
                'department_label': dept_label,
                'model': m,
                'piece_label': piece_label,
                'pieces': pieces,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': '',
                'size_name': '',
                'stage_task': '',
                'notes': str(rec.notes or '').strip(),
                'actor_display': actor,
                'worker_attributions': [],
            })
        return events

    # 5 & 6) IRONING (المكواة) & PACKAGING (التعبئة والتغليف)
    if department in ('ironing', 'packaging'):
        stage_values = ('ironing',) if department == 'ironing' else ('packaging', 'packing')
        default_role = 'مكواة' if department == 'ironing' else 'تعبئة وتغليف'

        entry_qs = (
            AssemblyDailyProductionEntry.objects.filter(
                assembly_record__stage__in=stage_values,
                assembly_record__model__is_deleted=False,
                work_date__range=(start, end),
            )
            .select_related(
                'assembly_record',
                'assembly_record__model',
                'assembly_record__model__factory',
                'assembly_record__routing_group',
                'assembly_record__routing_piece',
                'employee',
                'employee__job',
            )
            .only(
                'id', 'assembly_record_id', 'work_date', 'employee_id', 'worker_name',
                'color_name', 'size_name', 'quantity', 'is_quantity_manual', 'stage_task', 'notes',
                'assembly_record__id', 'assembly_record__stage', 'assembly_record__model_id',
                'assembly_record__part_type', 'assembly_record__piece_label',
                'assembly_record__pieces_count', 'assembly_record__routing_group_id',
                'assembly_record__routing_piece_id', 'assembly_record__routing_group__name',
                'assembly_record__routing_piece__name',
                'assembly_record__model__id', 'assembly_record__model__client_id',
                'assembly_record__model__model_code', 'assembly_record__model__model_type',
                'assembly_record__model__routing_mode', 'assembly_record__model__garment_parts',
                'assembly_record__model__garment_composition', 'assembly_record__model__size_category_id',
                'assembly_record__model__factory_id', 'assembly_record__model__factory__name',
                'employee__id', 'employee__employee_code', 'employee__name',
                'employee__job__title', 'employee__job__department',
            )
            .order_by('-work_date', '-id')
        )
        if brand_obj is not None:
            entry_qs = entry_qs.filter(assembly_record__model__factory_id=brand_obj.pk)
        entries = list(entry_qs)

        fallback_recs = []
        if not worker_logs_only:
            completed_qs = (
                AssemblyStageRecord.objects.filter(
                    stage__in=stage_values,
                    model__is_deleted=False,
                    actual_exit_date__range=(start, end),
                )
                .select_related('model', 'model__factory', 'workshop', 'routing_group', 'routing_piece')
                .order_by('-actual_exit_date', '-id')
            )
            if brand_obj is not None:
                completed_qs = completed_qs.filter(model__factory_id=brand_obj.pk)
            completed_list = list(completed_qs)
            if completed_list:
                completed_ids = [r.id for r in completed_list]
                recs_with_logs = set(
                    AssemblyDailyProductionEntry.objects.filter(assembly_record_id__in=completed_ids)
                    .values_list('assembly_record_id', flat=True)
                    .distinct()
                )
                fallback_recs = [r for r in completed_list if r.id not in recs_with_logs]

        models_map = {}
        for ent in entries:
            if ent.assembly_record and ent.assembly_record.model_id:
                models_map[ent.assembly_record.model_id] = ent.assembly_record.model
        for rec in fallback_recs:
            if rec.model_id:
                models_map[rec.model_id] = rec.model
        divisors, _ = _load_model_set_divisors(list(models_map.values()))
        matrix_cache = {}

        for ent in entries:
            rec = ent.assembly_record
            m = rec.model
            qty = max(0, int(ent.quantity or 0))
            if qty == 0 and not ent.is_quantity_manual and (ent.color_name or ent.size_name):
                if rec.id not in matrix_cache:
                    matrix_cache[rec.id] = build_model_piece_color_size_matrix(
                        m,
                        part_type=rec.part_type,
                        routing_group_id=rec.routing_group_id,
                        routing_piece_id=rec.routing_piece_id,
                        batch_pieces_count=int(rec.pieces_count or 0),
                        is_model_level=(department == 'packaging'),
                    )
                qty = resolve_auto_quantity(matrix_cache[rec.id], ent.color_name, ent.size_name)
            if qty <= 0:
                continue

            div = divisors.get(m.id, 1)
            if department == 'packaging':
                # Packaging logs are model-level garment sets; convert sets -> pieces by parts_count
                sets_val = float(qty)
                pieces_val = int(qty * div)
                piece_label = rec.piece_label or 'طقم كامل'
            else:
                pieces_val = int(qty)
                eff_div = 1 if rec.part_type == 'single' else div
                sets_val = qty / float(eff_div)
                piece_label = (
                    rec.routing_group.name
                    if rec.routing_group_id
                    else (
                        rec.routing_piece.name
                        if rec.routing_piece_id
                        else (rec.piece_label or PART_LABELS.get(_part_key(rec.part_type), rec.part_type or 'الموديل'))
                    )
                )

            ident = _resolve_worker_identity(
                ent.employee if ent.employee_id else None,
                ent.worker_name,
                hr_by_id,
                hr_by_norm_name,
                role_hint=default_role,
            )
            attributions = [ident] if ident else []
            events.append({
                'id': f'{department}-log-{ent.id}',
                'date': ent.work_date,
                'department': department,
                'department_label': dept_label,
                'model': m,
                'piece_label': piece_label,
                'pieces': pieces_val,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': normalize_worker_name(ent.color_name),
                'size_name': normalize_worker_name(ent.size_name),
                'stage_task': normalize_worker_name(ent.stage_task),
                'notes': str(ent.notes or '').strip(),
                'actor_display': ident['name'] if ident else dept_label,
                'worker_attributions': attributions,
            })

        for rec in fallback_recs:
            m = rec.model
            div = divisors.get(m.id, 1)
            if department == 'packaging':
                packed_sets = int(rec.pieces_count or 0) or _model_total_good_pieces(m)
                if packed_sets <= 0:
                    continue
                sets_val = float(packed_sets)
                pieces_val = int(packed_sets * div)
                piece_label = rec.piece_label or 'طقم كامل'
            else:
                pieces_val = int(rec.pieces_count or 0) or _model_part_good_pieces(m, rec.part_type)
                if pieces_val <= 0:
                    continue
                eff_div = 1 if rec.part_type == 'single' else div
                sets_val = pieces_val / float(eff_div)
                piece_label = (
                    rec.routing_group.name
                    if rec.routing_group_id
                    else (
                        rec.routing_piece.name
                        if rec.routing_piece_id
                        else (rec.piece_label or PART_LABELS.get(_part_key(rec.part_type), rec.part_type or 'الموديل'))
                    )
                )
            actor = (rec.workshop.name if rec.workshop_id else rec.vendor_name) or dept_label
            events.append({
                'id': f'{department}-{rec.id}',
                'date': rec.actual_exit_date,
                'department': department,
                'department_label': dept_label,
                'model': m,
                'piece_label': piece_label,
                'pieces': pieces_val,
                'sets': sets_val,
                'dozens': sets_val / 12.0,
                'color_name': '',
                'size_name': '',
                'stage_task': '',
                'notes': str(rec.notes or '').strip(),
                'actor_display': actor,
                'worker_attributions': [],
            })
        return events

    # 7) DOZENS (الدَست)
    if worker_logs_only:
        return events

    dlog_qs = (
        DozenProductionLog.objects.filter(
            run__model__is_deleted=False,
            recorded_at__date__range=(start, end),
        )
        .select_related('run', 'run__model', 'run__model__factory', 'recorded_by')
        .order_by('-recorded_at', '-id')
    )
    if brand_obj is not None:
        dlog_qs = dlog_qs.filter(run__model__factory_id=brand_obj.pk)
    dlogs = list(dlog_qs)

    models_with_dlogs = set(
        DozenProductionLog.objects.filter(run__model__is_deleted=False)
        .values_list('run__model_id', flat=True)
        .distinct()
    )
    legacy_dest_qs = (
        AssemblyStageRecord.objects.filter(
            stage='dest',
            model__is_deleted=False,
            actual_exit_date__range=(start, end),
        )
        .exclude(model_id__in=models_with_dlogs)
        .select_related('model', 'model__factory', 'workshop')
        .order_by('-actual_exit_date', '-id')
    )
    if brand_obj is not None:
        legacy_dest_qs = legacy_dest_qs.filter(model__factory_id=brand_obj.pk)
    legacy_dests = list(legacy_dest_qs)

    all_models = {lg.run.model_id: lg.run.model for lg in dlogs if lg.run_id and lg.run.model_id}
    for rec in legacy_dests:
        if rec.model_id:
            all_models[rec.model_id] = rec.model
    divisors, _ = _load_model_set_divisors(list(all_models.values()))

    for lg in dlogs:
        ev_date = _record_date(lg.recorded_at)
        if ev_date is None or ev_date < start or ev_date > end:
            continue
        m = lg.run.model
        packed_sets = int(lg.total_pieces or (int(lg.dozens_count or 0) * 12 + int(lg.extra_pieces or 0)))
        if packed_sets <= 0:
            continue
        div = divisors.get(m.id, 1)
        pieces_val = int(packed_sets * div)
        dozens_val = packed_sets / 12.0
        actor = (
            (lg.recorded_by.real_name or lg.recorded_by.username)
            if lg.recorded_by_id
            else 'قسم الدَست'
        )
        piece_label = f'{int(lg.dozens_count or 0)} دستة' + (
            f' + {int(lg.extra_pieces or 0)} ق' if int(lg.extra_pieces or 0) else ''
        )
        events.append({
            'id': f'dlog-{lg.id}',
            'date': ev_date,
            'department': 'dozens',
            'department_label': dept_label,
            'model': m,
            'piece_label': piece_label,
            'pieces': pieces_val,
            'sets': float(packed_sets),
            'dozens': dozens_val,
            'color_name': '',
            'size_name': '',
            'stage_task': '',
            'notes': str(lg.notes or '').strip(),
            'actor_display': actor,
            'worker_attributions': [],
        })

    for rec in legacy_dests:
        ev_date = rec.actual_exit_date
        if ev_date is None:
            continue
        m = rec.model
        packed_sets = int(rec.completed_pieces) if rec.completed_pieces is not None else _model_total_good_pieces(m)
        if packed_sets <= 0:
            continue
        div = divisors.get(m.id, 1)
        pieces_val = int(packed_sets * div)
        dozens_val = packed_sets / 12.0
        actor = (rec.workshop.name if rec.workshop_id else rec.vendor_name) or 'قسم الدَست'
        events.append({
            'id': f'dest-{rec.id}',
            'date': ev_date,
            'department': 'dozens',
            'department_label': dept_label,
            'model': m,
            'piece_label': 'الدَست والتعبئة',
            'pieces': pieces_val,
            'sets': float(packed_sets),
            'dozens': dozens_val,
            'color_name': '',
            'size_name': '',
            'stage_task': '',
            'notes': str(rec.notes or '').strip(),
            'actor_display': actor,
            'worker_attributions': [],
        })

    return events


def _event_unit_value(ev: dict, unit: str):
    if unit == 'set':
        return float(ev['sets'])
    if unit == 'dozen':
        return float(ev['dozens'])
    if unit == 'model':
        return 1.0
    return float(ev['pieces'])


def _aggregate_events_total(events: list, unit: str):
    if unit == 'model':
        return len({ev['model'].id for ev in events if ev.get('model')})
    if unit == 'set':
        return _clean_metric_number(sum(ev['sets'] for ev in events))
    if unit == 'dozen':
        return _clean_metric_number(sum(ev['dozens'] for ev in events))
    return int(round(sum(ev['pieces'] for ev in events)))


def _filter_events_by_workers_and_tasks(events: list, selected_workers: list, selected_tasks: list) -> list:
    if not selected_workers and not selected_tasks:
        return events

    worker_keys_set = {w for w in selected_workers}
    worker_names_lower = {normalize_worker_name(w).lower() for w in selected_workers}
    # Also strip optional prefixes ('name:' / 'emp:') so raw names match reliably
    for w in selected_workers:
        if w.startswith('name:'):
            worker_names_lower.add(normalize_worker_name(w[5:]).lower())
    tasks_lower = {normalize_worker_name(t).lower() for t in selected_tasks}

    filtered = []
    for ev in events:
        if tasks_lower:
            ev_task = normalize_worker_name(ev.get('stage_task')).lower()
            if not ev_task or ev_task not in tasks_lower:
                continue

        if selected_workers:
            matched_attrs = [
                attr
                for attr in ev.get('worker_attributions', [])
                if attr['key'] in worker_keys_set or attr['name'].lower() in worker_names_lower
            ]
            if not matched_attrs:
                continue
            ev_copy = dict(ev)
            ev_copy['worker_attributions'] = matched_attrs
            ev_copy['actor_display'] = ' / '.join(a['name'] for a in matched_attrs)
            filtered.append(ev_copy)
        else:
            filtered.append(ev)

    return filtered


def _discover_available_workers(departments: list, period_events: list, hr_directory: list) -> list:
    """
    Combines active HR employees for worker-tracked departments with all distinct workers
    observed in the period's logged entries (plus historical logged workers in the active
    departments so managers can pick any worker who has logged work).
    Zero salary / national_id / phone / PII fields exposed.
    """
    workers_map = {}

    def _upsert(key, name, employee_code, dept, role_hint, inc_count=0):
        if not key or not name:
            return
        existing = workers_map.get(key)
        if existing is None:
            workers_map[key] = {
                'key': key,
                'name': name,
                'employee_code': employee_code or '',
                'department': dept,
                'department_label': SPEED_DEPARTMENT_LABELS.get(dept, dept),
                'role_hint': role_hint or '',
                'logged_entries_count': inc_count,
            }
        else:
            existing['logged_entries_count'] += inc_count
            if employee_code and not existing['employee_code']:
                existing['employee_code'] = employee_code
            if role_hint and not existing['role_hint']:
                existing['role_hint'] = role_hint
            elif role_hint and existing['role_hint'] and role_hint != existing['role_hint']:
                # Combine e.g. مقصدار + فراش cleanly
                parts = [p.strip() for p in existing['role_hint'].split('/') if p.strip()]
                for rp in [p.strip() for p in role_hint.split('/') if p.strip()]:
                    if rp not in parts:
                        parts.append(rp)
                existing['role_hint'] = ' / '.join(parts[:2])

    tracked = [d for d in departments if d in WORKER_TRACKED_DEPARTMENTS]

    # 1) Workers from actual events in the queried period (counts accurate to period)
    for ev in period_events:
        dept = ev['department']
        for attr in ev.get('worker_attributions', []):
            _upsert(
                attr['key'],
                attr['name'],
                attr.get('employee_code', ''),
                dept,
                attr.get('role_hint', ''),
                inc_count=1,
            )

    # 2) Active HR employees matching the queried operational departments
    for emp in hr_directory:
        for dept in tracked:
            if _hr_matches_department(emp, dept):
                _upsert(
                    emp['key'],
                    emp['name'],
                    emp['employee_code'],
                    dept,
                    emp['job_title'] or SPEED_DEPARTMENT_LABELS.get(dept, dept),
                    inc_count=0,
                )
                break

    # 3) Distinct historical worker names from cutting/finishing/assembly logs (lightweight distinct query)
    hr_by_id = {e['id']: e for e in hr_directory}
    hr_by_norm_name = {}
    name_freq = defaultdict(int)
    for e in hr_directory:
        name_freq[e['name'].lower()] += 1
        if name_freq[e['name'].lower()] == 1:
            hr_by_norm_name[e['name'].lower()] = e
        else:
            hr_by_norm_name.pop(e['name'].lower(), None)

    if 'cutting' in tracked:
        for row in (
            CuttingRecord.objects.filter(is_sub_cut=False, model__is_deleted=False)
            .values('cutter_name', 'spreader_name')
            .distinct()
        ):
            cn = normalize_worker_name(row.get('cutter_name'))
            sn = normalize_worker_name(row.get('spreader_name'))
            if cn:
                ident = _resolve_worker_identity(None, cn, hr_by_id, hr_by_norm_name, role_hint='مقصدار')
                if ident:
                    _upsert(ident['key'], ident['name'], ident['employee_code'], 'cutting', ident['role_hint'], 0)
            if sn:
                ident = _resolve_worker_identity(None, sn, hr_by_id, hr_by_norm_name, role_hint='فراش')
                if ident:
                    _upsert(ident['key'], ident['name'], ident['employee_code'], 'cutting', ident['role_hint'], 0)

    if 'finishing' in tracked:
        for row in (
            FinishingDailyProductionEntry.objects.filter(finishing_record__model__is_deleted=False)
            .values('employee_id', 'worker_name')
            .distinct()
        ):
            emp_id = row.get('employee_id')
            wn = normalize_worker_name(row.get('worker_name'))
            if emp_id and emp_id in hr_by_id:
                info = hr_by_id[emp_id]
                _upsert(info['key'], info['name'], info['employee_code'], 'finishing', info['job_title'] or 'تشطيب', 0)
            elif wn:
                ident = _resolve_worker_identity(None, wn, hr_by_id, hr_by_norm_name, role_hint='تشطيب')
                if ident:
                    _upsert(ident['key'], ident['name'], ident['employee_code'], 'finishing', ident['role_hint'], 0)

    for asm_dept, stage_vals, role_lbl in (
        ('ironing', ('ironing',), 'مكواة'),
        ('packaging', ('packaging', 'packing'), 'تعبئة وتغليف'),
    ):
        if asm_dept in tracked:
            for row in (
                AssemblyDailyProductionEntry.objects.filter(
                    assembly_record__stage__in=stage_vals,
                    assembly_record__model__is_deleted=False,
                )
                .values('employee_id', 'worker_name')
                .distinct()
            ):
                emp_id = row.get('employee_id')
                wn = normalize_worker_name(row.get('worker_name'))
                if emp_id and emp_id in hr_by_id:
                    info = hr_by_id[emp_id]
                    _upsert(info['key'], info['name'], info['employee_code'], asm_dept, info['job_title'] or role_lbl, 0)
                elif wn:
                    ident = _resolve_worker_identity(None, wn, hr_by_id, hr_by_norm_name, role_hint=role_lbl)
                    if ident:
                        _upsert(ident['key'], ident['name'], ident['employee_code'], asm_dept, ident['role_hint'], 0)

    items = list(workers_map.values())
    items.sort(key=lambda w: (-w['logged_entries_count'], w['name']))
    return items


def _discover_available_stage_tasks(departments: list, period_events: list) -> list:
    tasks = set()
    for ev in period_events:
        t = normalize_worker_name(ev.get('stage_task'))
        if t:
            tasks.add(t)

    if 'finishing' in departments:
        for val in (
            FinishingDailyProductionEntry.objects.filter(finishing_record__model__is_deleted=False)
            .exclude(stage_task='')
            .values_list('stage_task', flat=True)
            .distinct()
        ):
            t = normalize_worker_name(val)
            if t:
                tasks.add(t)

    asm_stages = []
    if 'ironing' in departments:
        asm_stages.append('ironing')
    if 'packaging' in departments:
        asm_stages.extend(['packaging', 'packing'])
    if asm_stages:
        for val in (
            AssemblyDailyProductionEntry.objects.filter(
                assembly_record__stage__in=asm_stages,
                assembly_record__model__is_deleted=False,
            )
            .exclude(stage_task='')
            .values_list('stage_task', flat=True)
            .distinct()
        ):
            t = normalize_worker_name(val)
            if t:
                tasks.add(t)

    return sorted(tasks)


def get_production_speed_analytics(
    *,
    departments=None,
    department=None,
    period='30d',
    date_from=None,
    date_to=None,
    granularity=None,
    unit='piece',
    brand=None,
    workers=None,
    stage_tasks=None,
) -> dict:
    """
    Main entry point for `GET /api/reports/production-speed/`.
    """
    active_departments = parse_departments_param(departments, fallback_department=department)
    clean_unit = normalize_unit_code(unit)
    unit_meta = SPEED_UNIT_META[clean_unit]

    start, end, days, period_key = _resolve_speed_period(period, date_from=date_from, date_to=date_to)
    resolved_granularity = _resolve_speed_granularity(granularity, days)
    today = timezone.localdate()
    elapsed_days = max(1, (min(end, today) - start).days + 1) if start <= today else days
    prev_start, prev_end = _previous_period(start, end)

    brand_obj, has_brand_filter = _resolve_brand_match(brand)
    selected_workers = _parse_csv_param(workers)
    selected_tasks = _parse_csv_param(stage_tasks)
    worker_logs_only = bool(selected_workers or selected_tasks)

    hr_directory, hr_by_id, hr_by_norm_name = _load_safe_hr_directory()

    available_brands = list(
        FactoryBrand.objects.filter(is_active=True)
        .order_by('name', 'id')
        .values_list('name', flat=True)
    )

    # Collect raw events across active departments
    raw_current_events = []
    raw_prev_events = []
    if not (has_brand_filter and brand_obj is None):
        for dept in active_departments:
            raw_current_events.extend(
                _collect_department_events(
                    dept, start, end, hr_by_id, hr_by_norm_name,
                    brand_obj=brand_obj, worker_logs_only=worker_logs_only,
                )
            )
            raw_prev_events.extend(
                _collect_department_events(
                    dept, prev_start, prev_end, hr_by_id, hr_by_norm_name,
                    brand_obj=brand_obj, worker_logs_only=worker_logs_only,
                )
            )

    # Discovery lists (always show full options for the active department(s))
    available_workers = _discover_available_workers(active_departments, raw_current_events, hr_directory)
    available_stage_tasks = _discover_available_stage_tasks(active_departments, raw_current_events)

    # Apply worker / stage_task filters
    current_events = _filter_events_by_workers_and_tasks(raw_current_events, selected_workers, selected_tasks)
    prev_events = _filter_events_by_workers_and_tasks(raw_prev_events, selected_workers, selected_tasks)

    # Build ordered, zero-filled time buckets
    bucket_defs = _build_time_buckets(start, end, resolved_granularity)
    bucket_acc = {}
    for b in bucket_defs:
        bucket_acc[b['key']] = {
            'total_raw': 0.0,
            'model_ids': set(),
            'by_dept_raw': {d: 0.0 for d in active_departments},
            'by_dept_models': {d: set() for d in active_departments},
            'by_worker_raw': defaultdict(float),
            'by_worker_models': defaultdict(set),
        }

    # Accumulators for department summaries & worker leaderboard
    dept_events = {d: [] for d in active_departments}
    worker_stats = {}

    drilldown_rows = []
    distinct_model_ids = set()

    for ev in current_events:
        m = ev['model']
        dept = ev['department']
        distinct_model_ids.add(m.id)
        dept_events.setdefault(dept, []).append(ev)

        b_date = _record_bucket_date(ev['date'], resolved_granularity)
        b_key = b_date.isoformat() if b_date else ev['date'].isoformat()
        ev_val = _event_unit_value(ev, clean_unit)

        if b_key in bucket_acc:
            acc = bucket_acc[b_key]
            acc['model_ids'].add(m.id)
            acc['total_raw'] += ev_val
            if dept in acc['by_dept_raw']:
                acc['by_dept_raw'][dept] += ev_val
                acc['by_dept_models'][dept].add(m.id)

            for attr in ev.get('worker_attributions', []):
                wkey = attr['key']
                acc['by_worker_raw'][wkey] += ev_val
                acc['by_worker_models'][wkey].add(m.id)

        # Worker leaderboard stats
        for attr in ev.get('worker_attributions', []):
            wkey = attr['key']
            ws = worker_stats.get(wkey)
            if ws is None:
                ws = {
                    'key': wkey,
                    'name': attr['name'],
                    'employee_code': attr.get('employee_code', ''),
                    'role_hint': attr.get('role_hint', ''),
                    'department': dept,
                    'department_label': SPEED_DEPARTMENT_LABELS.get(dept, dept),
                    'total_raw': 0.0,
                    'model_ids': set(),
                    'operations_count': 0,
                    'active_dates': set(),
                    'daily_totals': defaultdict(float),
                    'daily_models': defaultdict(set),
                }
                worker_stats[wkey] = ws
            else:
                if attr.get('employee_code') and not ws['employee_code']:
                    ws['employee_code'] = attr['employee_code']
                if attr.get('role_hint') and attr['role_hint'] not in ws['role_hint']:
                    ws['role_hint'] = (
                        f"{ws['role_hint']} / {attr['role_hint']}" if ws['role_hint'] else attr['role_hint']
                    )

            ws['total_raw'] += ev_val
            ws['model_ids'].add(m.id)
            ws['operations_count'] += 1
            iso_d = ev['date'].isoformat()
            ws['active_dates'].add(iso_d)
            ws['daily_totals'][iso_d] += ev_val
            ws['daily_models'][iso_d].add(m.id)

        # Drill-down row
        primary_worker = ev['worker_attributions'][0] if ev.get('worker_attributions') else None
        drilldown_rows.append({
            'id': ev['id'],
            'date': ev['date'].isoformat(),
            'bucket_key': b_key,
            'department': dept,
            'department_label': ev['department_label'],
            'model_id': m.id,
            'model_client_id': m.client_id or str(m.id),
            'model_code': m.model_code,
            'model_type': m.model_type or '',
            'brand': m.factory.name if m.factory_id else '',
            'piece_label': ev['piece_label'],
            'worker_key': primary_worker['key'] if primary_worker else '',
            'worker_name': ev['actor_display'],
            'color_name': ev['color_name'],
            'size_name': ev['size_name'],
            'stage_task': ev['stage_task'],
            'value': 1 if clean_unit == 'model' else _clean_metric_number(ev_val),
            'raw_pieces': int(ev['pieces']),
            'sets': _clean_metric_number(ev['sets']),
            'dozens': _clean_metric_number(ev['dozens']),
            'notes': ev['notes'],
        })

    # Finalize buckets
    buckets_out = []
    peak_value = 0
    peak_label = ''
    dept_peaks = {d: (0, '') for d in active_departments}

    for b in bucket_defs:
        acc = bucket_acc[b['key']]
        if clean_unit == 'model':
            b_total = len(acc['model_ids'])
            by_dept = {d: len(acc['by_dept_models'][d]) for d in active_departments}
            by_worker = {wk: len(mids) for wk, mids in acc['by_worker_models'].items() if mids}
        else:
            b_total = _clean_metric_number(acc['total_raw'])
            by_dept = {d: _clean_metric_number(acc['by_dept_raw'][d]) for d in active_departments}
            by_worker = {
                wk: _clean_metric_number(val)
                for wk, val in acc['by_worker_raw'].items()
                if val > 0
            }

        if b_total > peak_value:
            peak_value = b_total
            peak_label = b['label']

        for d in active_departments:
            dv = by_dept[d]
            if dv > dept_peaks[d][0]:
                dept_peaks[d] = (dv, b['label'])

        buckets_out.append({
            'key': b['key'],
            'label': b['label'],
            'short_label': b['short_label'],
            'start_date': b['start_date'],
            'end_date': b['end_date'],
            'total': b_total,
            'by_department': by_dept,
            'by_worker': by_worker,
        })

    # KPIs & previous period comparison
    total_val = _aggregate_events_total(current_events, clean_unit)
    prev_total_val = _aggregate_events_total(prev_events, clean_unit)
    daily_avg = _clean_metric_number(round(float(total_val) / float(elapsed_days), 1)) if elapsed_days else 0
    if prev_total_val and float(prev_total_val) > 0:
        change_pct = round(((float(total_val) - float(prev_total_val)) / float(prev_total_val)) * 100.0, 1)
    else:
        change_pct = None

    kpis = {
        'total': total_val,
        'daily_average': daily_avg,
        'peak_value': peak_value,
        'peak_label': peak_label,
        'previous_period_total': prev_total_val,
        'change_pct': change_pct,
        'distinct_models_count': len(distinct_model_ids),
        'operations_count': len(current_events),
    }

    # Department summaries
    dept_totals_raw = {}
    for d in active_departments:
        dept_totals_raw[d] = _aggregate_events_total(dept_events.get(d, []), clean_unit)
    dept_sum_denom = sum(float(v) for v in dept_totals_raw.values())

    department_summaries = []
    for d in active_departments:
        evs = dept_events.get(d, [])
        d_total = dept_totals_raw[d]
        d_avg = _clean_metric_number(round(float(d_total) / float(elapsed_days), 1)) if elapsed_days else 0
        d_peak_val, d_peak_lbl = dept_peaks[d]
        share = round((float(d_total) / dept_sum_denom) * 100.0, 1) if dept_sum_denom > 0 else 0.0
        department_summaries.append({
            'department': d,
            'department_label': SPEED_DEPARTMENT_LABELS.get(d, d),
            'total': d_total,
            'daily_average': d_avg,
            'peak_value': d_peak_val,
            'peak_label': d_peak_lbl,
            'distinct_models_count': len({e['model'].id for e in evs if e.get('model')}),
            'operations_count': len(evs),
            'share_pct': share,
        })

    # Ranked Worker Leaderboard
    leaderboard_raw = []
    for ws in worker_stats.values():
        w_total = len(ws['model_ids']) if clean_unit == 'model' else _clean_metric_number(ws['total_raw'])
        active_days = len(ws['active_dates'])
        w_daily_avg = (
            _clean_metric_number(round(float(w_total) / float(active_days), 1))
            if active_days > 0
            else 0
        )
        w_peak_val = 0
        w_peak_date = ''
        if clean_unit == 'model':
            for iso_d, mids in ws['daily_models'].items():
                cnt = len(mids)
                if cnt > w_peak_val or (cnt == w_peak_val and iso_d > w_peak_date):
                    w_peak_val = cnt
                    w_peak_date = iso_d
        else:
            for iso_d, val in ws['daily_totals'].items():
                cv = _clean_metric_number(val)
                if cv > w_peak_val or (cv == w_peak_val and iso_d > w_peak_date):
                    w_peak_val = cv
                    w_peak_date = iso_d

        leaderboard_raw.append({
            'key': ws['key'],
            'name': ws['name'],
            'employee_code': ws['employee_code'],
            'role_hint': ws['role_hint'],
            'department': ws['department'],
            'department_label': ws['department_label'],
            'total': w_total,
            'daily_average': w_daily_avg,
            'active_days': active_days,
            'peak_value': w_peak_val,
            'peak_date': w_peak_date,
            'models_count': len(ws['model_ids']),
            'operations_count': ws['operations_count'],
        })

    leaderboard_raw.sort(key=lambda w: (-float(w['total']), -w['operations_count'], w['name']))
    lb_sum_denom = sum(float(w['total']) for w in leaderboard_raw)
    worker_leaderboard = []
    for idx, w in enumerate(leaderboard_raw, start=1):
        share = round((float(w['total']) / lb_sum_denom) * 100.0, 1) if lb_sum_denom > 0 else 0.0
        worker_leaderboard.append({
            'rank': idx,
            **w,
            'share_pct': share,
        })

    drilldown_rows.sort(key=lambda r: (r['date'], r['id']), reverse=True)
    drilldown_truncated = len(drilldown_rows) > _DRILLDOWN_LIMIT
    drilldown_rows = drilldown_rows[:_DRILLDOWN_LIMIT]

    return {
        'departments': active_departments,
        'department_labels': {d: SPEED_DEPARTMENT_LABELS[d] for d in active_departments},
        'unit': clean_unit,
        'unit_label': unit_meta['label'],
        'unit_phrase': unit_meta['phrase'],
        'period': period_key,
        'granularity': resolved_granularity,
        'date_from': start.isoformat(),
        'date_to': end.isoformat(),
        'brand': brand_obj.name if brand_obj else (str(brand or '').strip() if has_brand_filter else ''),
        'available_workers': available_workers,
        'available_stage_tasks': available_stage_tasks,
        'available_brands': available_brands,
        'buckets': buckets_out,
        'kpis': kpis,
        'department_summaries': department_summaries,
        'worker_leaderboard': worker_leaderboard,
        'drilldown_rows': drilldown_rows,
        'drilldown_truncated': drilldown_truncated,
        'generated_at': timezone.localtime(timezone.now()).strftime('%Y-%m-%d %H:%M'),
    }
