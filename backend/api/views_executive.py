from collections import defaultdict
from datetime import datetime, time, timedelta
from decimal import Decimal, ROUND_HALF_UP
import logging

from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from .audit_utils import log_action
from .hr_attendance_io import is_pending_absence_record
from .hr_employee_io import compute_employee_missing_fields
from .models import (
    Accessory,
    CuttingRecord,
    DASHBOARD_ALERT_CATEGORY_KEYS,
    DASHBOARD_ALERT_CATEGORY_LABELS,
    DASHBOARD_ALERT_STATUS_LABELS,
    DashboardAlertState,
    DozenProductionRun,
    FabricColor,
    GlobalSettings,
    HRAttendanceRecord,
    HREmployee,
    HRUnmatchedAttendancePunch,
    PackagingMaterialSizeRule,
    PrintDispatch,
    QCRecord,
    SewingDispatch,
    SALARY_PERMISSION_KEYS,
    visible_rank_levels,
)
from .permissions import (
    CanAccessExecutiveDashboard,
    user_has_hr_access,
)
from .reports import RECEIVED_DISPATCH_STATUSES, _part_key
from .serializers import get_ext_id
from .services import QC_STAGE_ARABIC_LABELS, ensure_initial_seed
from .views_common import (
    get_viewer_rank,
    resolve_request_user_profile,
    safe_actor_name,
    safe_actor_profile,
)

logger = logging.getLogger(__name__)

_DEC_ZERO = Decimal('0')
_DEC_TWO = Decimal('0.01')


def _d(val) -> Decimal:
    if val is None or val == '':
        return _DEC_ZERO
    try:
        return Decimal(str(val))
    except Exception:
        return _DEC_ZERO


def _q2_float(val: Decimal) -> float:
    return float(_d(val).quantize(_DEC_TWO, rounding=ROUND_HALF_UP))


def _infer_category_from_key(alert_key: str) -> str:
    key = str(alert_key or '').strip().lower()
    if key.startswith('shortage:'):
        return 'shortage'
    if key.startswith('delayed:'):
        return 'delayed_production'
    if key.startswith('low_stock:'):
        return 'low_stock'
    if key.startswith('hr:'):
        return 'hr_pending'
    return 'shortage'


def _parse_snooze_until(raw_until, raw_days, now):
    """يحوّل snooze_until أو snooze_days إلى DateTime واعٍ بالمنطقة الزمنية (PostgreSQL safe)."""
    if raw_until not in (None, ''):
        text = str(raw_until).strip()
        dt = parse_datetime(text)
        if dt is None:
            d_only = parse_date(text)
            if d_only is not None:
                dt = datetime.combine(d_only, time(9, 0))
        if dt is None:
            raise ValueError('صيغة تاريخ التذكير (snooze_until) غير صالحة.')
        if timezone.is_naive(dt):
            dt = timezone.make_aware(dt, timezone.get_current_timezone())
        return dt

    if raw_days not in (None, ''):
        try:
            days_val = float(raw_days)
        except (TypeError, ValueError):
            raise ValueError('عدد أيام التأجيل (snooze_days) يجب أن يكون رقماً صالحاً.')
        if days_val <= 0:
            raise ValueError('عدد أيام التأجيل يجب أن يكون أكبر من صفر.')
        return now + timedelta(days=days_val)

    return now + timedelta(days=1)


def _serialize_alert_state(state: DashboardAlertState) -> dict:
    return {
        'id': state.id,
        'alert_key': state.alert_key,
        'category': state.category,
        'category_label': DASHBOARD_ALERT_CATEGORY_LABELS.get(state.category, state.category),
        'status': state.status,
        'status_label': DASHBOARD_ALERT_STATUS_LABELS.get(state.status, state.status),
        'snooze_until': state.snooze_until.isoformat() if state.snooze_until else None,
        'action_note': state.action_note or '',
        'updated_by_id': get_ext_id(state.updated_by) if state.updated_by_id else None,
        'updated_by_name': state.updated_by_name or '',
        'updated_at': state.updated_at.isoformat() if state.updated_at else None,
    }


def build_executive_dashboard_payload(request, profile) -> dict:
    """
    يبني بيانات لوحة المتابعة الصباحية للإدارة بالكامل مع تطبيق قاعدة العودة التلقائية
    (Auto-Wake) للتنبيهات المؤجلة التي حان وقتها (snooze_until <= now).
    """
    ensure_initial_seed()
    now = timezone.now()
    today = timezone.localdate()
    can_view_hr = user_has_hr_access(profile)

    states_map = {
        s.alert_key: s
        for s in DashboardAlertState.objects.select_related('updated_by').all()
    }

    raw_shortages = []
    raw_delayed = []
    raw_low_stock = []
    raw_hr_pending = []

    # =========================================================================
    # 1) قسم العجوزات (shortages): الفرز والعد + المطابع + المكن + الدست
    # =========================================================================
    # 1-أ: تجميع الفرز والعد (QCRecord) حسب (model, stage)
    qc_records = list(
        QCRecord.objects.filter(model__is_deleted=False)
        .select_related('model__factory')
        .order_by('-created_at', '-id')
    )
    if qc_records:
        qc_model_ids = list({r.model_id for r in qc_records})

        cut_by_model_part = defaultdict(int)
        for row in (
            CuttingRecord.objects.filter(model_id__in=qc_model_ids, is_sub_cut=False)
            .values('model_id', 'part_type')
            .order_by()
        ):
            pass
        for cr in CuttingRecord.objects.filter(model_id__in=qc_model_ids, is_sub_cut=False).only(
            'model_id', 'part_type', 'pieces_count'
        ):
            cut_by_model_part[(cr.model_id, _part_key(cr.part_type))] += int(cr.pieces_count or 0)

        print_by_model_part = defaultdict(int)
        for pd in PrintDispatch.objects.filter(model_id__in=qc_model_ids).only(
            'model_id', 'piece_type', 'pieces_count'
        ):
            print_by_model_part[(pd.model_id, _part_key(pd.piece_type))] += int(pd.pieces_count or 0)

        sewing_by_model_part = defaultdict(int)
        for sd in SewingDispatch.objects.filter(model_id__in=qc_model_ids).only(
            'model_id', 'piece_type', 'pieces_count'
        ):
            sewing_by_model_part[(sd.model_id, _part_key(sd.piece_type))] += int(sd.pieces_count or 0)

        qc_good_by_stage_part = defaultdict(int)
        qc_groups = defaultdict(list)
        for rec in qc_records:
            qc_groups[(rec.model_id, rec.stage)].append(rec)
            qc_good_by_stage_part[(rec.model_id, rec.stage, _part_key(rec.part_type))] += int(
                rec.counted_pieces or 0
            )

        for (model_id, stage), recs in qc_groups.items():
            model = recs[0].model
            actual_qty = sum(int(r.counted_pieces or 0) for r in recs)
            defect_qty = sum(int(r.defect_pieces or 0) for r in recs)
            pieces_cut_sum = sum(int(r.pieces_cut or 0) for r in recs)

            if actual_qty == 0 and defect_qty == 0 and pieces_cut_sum == 0:
                continue

            parts_in_recs = {_part_key(r.part_type) for r in recs}
            if pieces_cut_sum > 0:
                expected_qty = max(pieces_cut_sum, actual_qty + defect_qty)
            else:
                if stage == 'before_print':
                    stage_exp = sum(cut_by_model_part.get((model_id, p), 0) for p in parts_in_recs)
                    if stage_exp <= 0:
                        stage_exp = int(model.total_cut_pieces or 0)
                elif stage == 'after_print':
                    stage_exp = sum(print_by_model_part.get((model_id, p), 0) for p in parts_in_recs)
                    if stage_exp <= 0:
                        stage_exp = sum(
                            qc_good_by_stage_part.get((model_id, 'before_print', p), 0)
                            for p in parts_in_recs
                        )
                    if stage_exp <= 0:
                        stage_exp = int(model.count_before_print or model.total_cut_pieces or 0)
                else:
                    stage_exp = sum(sewing_by_model_part.get((model_id, p), 0) for p in parts_in_recs)
                    if stage_exp <= 0:
                        stage_exp = sum(
                            qc_good_by_stage_part.get((model_id, 'after_print', p), 0)
                            for p in parts_in_recs
                        )
                    if stage_exp <= 0:
                        stage_exp = sum(
                            qc_good_by_stage_part.get((model_id, 'before_print', p), 0)
                            for p in parts_in_recs
                        )
                    if stage_exp <= 0:
                        stage_exp = int(
                            model.count_after_print
                            or model.count_before_print
                            or model.total_cut_pieces
                            or 0
                        )
                expected_qty = max(stage_exp, actual_qty + defect_qty)

            shortage_qty = max(0, expected_qty - actual_qty)
            if shortage_qty <= 0:
                continue

            latest_dt = recs[0].created_at
            stage_label = QC_STAGE_ARABIC_LABELS.get(stage, stage)
            factory_obj = getattr(model, 'factory', None)
            raw_shortages.append({
                'alert_key': f'shortage:qc:{model_id}:{stage}',
                'category': 'shortage',
                'source': 'qc',
                'source_label': 'الفرز والعد',
                'model_id': get_ext_id(model),
                'model_pk': model.id,
                'model_code': model.model_code,
                'model_image': model.image or '',
                'factory_id': get_ext_id(factory_obj) if factory_obj else None,
                'factory_name': factory_obj.name if factory_obj else '',
                'stage_label': stage_label,
                'workshop_name': '',
                'expected_qty': expected_qty,
                'actual_qty': actual_qty,
                'shortage_qty': shortage_qty,
                'defect_qty': defect_qty,
                'date': latest_dt.date().isoformat() if latest_dt else today.isoformat(),
                'target_tab': 'qc',
                'target_stage': stage,
                'title': f'عجز فرز ({stage_label}) — موديل {model.model_code}',
                'details': (
                    f'المتوقع {expected_qty} قطعة | السليم {actual_qty} قطعة | العجز {shortage_qty} قطعة'
                    + (f' (منها {defect_qty} هالك)' if defect_qty > 0 else '')
                ),
            })

    # 1-ب: تشغيلات المطابع والتطريز المستلمة بعجز
    for disp in (
        PrintDispatch.objects.filter(
            model__is_deleted=False,
            status__in=RECEIVED_DISPATCH_STATUSES,
            received_pieces__gt=0,
        )
        .select_related('model__factory')
        .order_by('-received_date', '-id')
    ):
        sent = int(disp.pieces_count or 0)
        received = int(disp.received_pieces or 0)
        shortage_qty = max(0, sent - received)
        if shortage_qty <= 0:
            continue
        model = disp.model
        factory_obj = getattr(model, 'factory', None)
        event_date = disp.received_date or disp.dispatch_date or today
        raw_shortages.append({
            'alert_key': f'shortage:print:{disp.id}',
            'category': 'shortage',
            'source': 'print',
            'source_label': 'المطابع والتطريز',
            'model_id': get_ext_id(model),
            'model_pk': model.id,
            'model_code': model.model_code,
            'model_image': model.image or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'stage_label': f'استلام مطبعة: {disp.print_house}',
            'workshop_name': disp.print_house,
            'expected_qty': sent,
            'actual_qty': received,
            'shortage_qty': shortage_qty,
            'defect_qty': 0,
            'date': event_date.isoformat() if hasattr(event_date, 'isoformat') else str(event_date),
            'target_tab': 'printing',
            'target_stage': 'printing',
            'title': f'عجز استلام مطبعة ({disp.print_house}) — موديل {model.model_code}',
            'details': f'المرسل {sent} قطعة | المستلم {received} قطعة | العجز {shortage_qty} قطعة',
        })

    # 1-ج: تشغيلات ورش المكن المستلمة بعجز
    for sdisp in (
        SewingDispatch.objects.filter(
            model__is_deleted=False,
            status__in=RECEIVED_DISPATCH_STATUSES,
            received_pieces__gt=0,
        )
        .select_related('model__factory')
        .order_by('-received_date', '-id')
    ):
        sent = int(sdisp.pieces_count or 0)
        received = int(sdisp.received_pieces or 0)
        shortage_qty = max(0, sent - received)
        if shortage_qty <= 0:
            continue
        model = sdisp.model
        factory_obj = getattr(model, 'factory', None)
        event_date = sdisp.received_date or sdisp.dispatched_date or today
        raw_shortages.append({
            'alert_key': f'shortage:sewing:{sdisp.id}',
            'category': 'shortage',
            'source': 'sewing',
            'source_label': 'ورش المكن والخياطة',
            'model_id': get_ext_id(model),
            'model_pk': model.id,
            'model_code': model.model_code,
            'model_image': model.image or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'stage_label': f'استلام ورشة مكن: {sdisp.workshop_name}',
            'workshop_name': sdisp.workshop_name,
            'expected_qty': sent,
            'actual_qty': received,
            'shortage_qty': shortage_qty,
            'defect_qty': 0,
            'date': event_date.isoformat() if hasattr(event_date, 'isoformat') else str(event_date),
            'target_tab': 'sewing',
            'target_stage': 'sewing',
            'title': f'عجز استلام مكن ({sdisp.workshop_name}) — موديل {model.model_code}',
            'details': f'المسلم للورشة {sent} قطعة | المستلم {received} قطعة | العجز {shortage_qty} قطعة',
        })

    # 1-د: قسم الدست (الموديلات الجارية أو المنزّلة مؤقتاً وبها عجز متبقٍ)
    for run in (
        DozenProductionRun.objects.filter(model__is_deleted=False, completed_at__isnull=True)
        .select_related('model__factory')
        .prefetch_related('logs')
        .order_by('-is_temporarily_shelved', '-updated_at', '-id')
    ):
        expected_qty = int(run.actual_pieces or 0)
        packed_qty = sum(int(lg.total_pieces or 0) for lg in run.logs.all())
        shortage_qty = max(0, expected_qty - packed_qty)
        if shortage_qty <= 0:
            continue
        model = run.model
        factory_obj = getattr(model, 'factory', None)
        ref_dt = run.shelved_at or run.started_at
        stage_label = (
            'قسم الدست (تنزيل مؤقت بعجز)'
            if run.is_temporarily_shelved
            else 'قسم الدست (جارٍ — عجز متبقٍ)'
        )
        raw_shortages.append({
            'alert_key': f'shortage:dozen:{run.id}',
            'category': 'shortage',
            'source': 'dozen',
            'source_label': 'قسم الدست',
            'model_id': get_ext_id(model),
            'model_pk': model.id,
            'model_code': model.model_code,
            'model_image': model.image or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'stage_label': stage_label,
            'workshop_name': '',
            'expected_qty': expected_qty,
            'actual_qty': packed_qty,
            'shortage_qty': shortage_qty,
            'defect_qty': 0,
            'is_temporarily_shelved': bool(run.is_temporarily_shelved),
            'shelved_note': run.shelved_note or '',
            'date': ref_dt.date().isoformat() if ref_dt else today.isoformat(),
            'target_tab': 'dozens',
            'target_stage': 'dozens',
            'title': f'عجز دست — موديل {model.model_code}',
            'details': (
                f'الفعلي بعد المكن {expected_qty} قطعة | المُعبّأ دست {packed_qty} قطعة | المتبقي {shortage_qty} قطعة'
                + (f' — {run.shelved_note}' if run.shelved_note else '')
            ),
        })

    # =========================================================================
    # 2) المتأخرات في المطابع وورش المكن (delayed_production)
    # =========================================================================
    for disp in (
        PrintDispatch.objects.filter(
            model__is_deleted=False,
            expected_delivery_date__lt=today,
        )
        .exclude(status__in=RECEIVED_DISPATCH_STATUSES)
        .select_related('model__factory')
        .order_by('expected_delivery_date', 'id')
    ):
        days_delayed = max(1, (today - disp.expected_delivery_date).days)
        model = disp.model
        factory_obj = getattr(model, 'factory', None)
        remaining = max(0, int(disp.pieces_count or 0) - int(disp.received_pieces or 0))
        raw_delayed.append({
            'alert_key': f'delayed:print:{disp.id}',
            'category': 'delayed_production',
            'source': 'print',
            'source_label': 'مطبعة / تطريز',
            'model_id': get_ext_id(model),
            'model_pk': model.id,
            'model_code': model.model_code,
            'model_image': model.image or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'workshop_name': disp.print_house,
            'stage_label': f'مطبعة: {disp.print_house}',
            'pieces_count': int(disp.pieces_count or 0),
            'received_pieces': int(disp.received_pieces or 0),
            'remaining_pieces': remaining,
            'expected_delivery_date': disp.expected_delivery_date.isoformat(),
            'days_delayed': days_delayed,
            'date': disp.expected_delivery_date.isoformat(),
            'target_tab': 'printing',
            'title': f'تأخير مطبعة ({disp.print_house}) — موديل {model.model_code}',
            'details': f'متأخر {days_delayed} يوم عن موعد {disp.expected_delivery_date.isoformat()} — المتبقي {remaining} قطعة',
        })

    for sdisp in (
        SewingDispatch.objects.filter(
            model__is_deleted=False,
            expected_delivery_date__lt=today,
        )
        .exclude(status__in=RECEIVED_DISPATCH_STATUSES)
        .select_related('model__factory')
        .order_by('expected_delivery_date', 'id')
    ):
        days_delayed = max(1, (today - sdisp.expected_delivery_date).days)
        model = sdisp.model
        factory_obj = getattr(model, 'factory', None)
        remaining = max(0, int(sdisp.pieces_count or 0) - int(sdisp.received_pieces or 0))
        raw_delayed.append({
            'alert_key': f'delayed:sewing:{sdisp.id}',
            'category': 'delayed_production',
            'source': 'sewing',
            'source_label': 'ورشة مكن وخياطة',
            'model_id': get_ext_id(model),
            'model_pk': model.id,
            'model_code': model.model_code,
            'model_image': model.image or '',
            'factory_id': get_ext_id(factory_obj) if factory_obj else None,
            'factory_name': factory_obj.name if factory_obj else '',
            'workshop_name': sdisp.workshop_name,
            'stage_label': f'ورشة مكن: {sdisp.workshop_name}',
            'pieces_count': int(sdisp.pieces_count or 0),
            'received_pieces': int(sdisp.received_pieces or 0),
            'remaining_pieces': remaining,
            'expected_delivery_date': sdisp.expected_delivery_date.isoformat(),
            'days_delayed': days_delayed,
            'date': sdisp.expected_delivery_date.isoformat(),
            'target_tab': 'sewing',
            'title': f'تأخير ورشة مكن ({sdisp.workshop_name}) — موديل {model.model_code}',
            'details': f'متأخر {days_delayed} يوم عن موعد {sdisp.expected_delivery_date.isoformat()} — المتبقي {remaining} قطعة',
        })

    # =========================================================================
    # 3) خامات تحت حد الأمان (low_stock): قماش + إكسسوارات + مواد تغليف
    # =========================================================================
    settings_obj = GlobalSettings.get_solo()
    fabric_threshold = _d(settings_obj.fabric_alert_threshold)
    if fabric_threshold > _DEC_ZERO:
        for col in (
            FabricColor.objects.filter(fabric__is_deleted=False)
            .select_related('fabric')
            .order_by('quantity', 'id')
        ):
            qty = _d(col.quantity)
            reserved = _d(col.reserved_quantity)
            available = max(_DEC_ZERO, qty - reserved)
            if available <= fabric_threshold:
                color_label = f"{col.fabric.name} — {col.color_name or col.color_code}"
                raw_low_stock.append({
                    'alert_key': f'low_stock:fabric:{col.id}',
                    'category': 'low_stock',
                    'source': 'fabric',
                    'source_label': 'مخزن القماش',
                    'item_id': get_ext_id(col),
                    'item_name': color_label,
                    'item_code': col.color_code,
                    'hex_code': col.hex_code or '#64748b',
                    'unit': col.fabric.unit or 'كيلو',
                    'current_stock': _q2_float(qty),
                    'available_stock': _q2_float(available),
                    'min_threshold': _q2_float(fabric_threshold),
                    'deficit': _q2_float(max(_DEC_ZERO, fabric_threshold - available)),
                    'date': today.isoformat(),
                    'target_tab': 'warehouse',
                    'title': f'نقص قماش: {color_label}',
                    'details': (
                        f'المتاح {_q2_float(available)} {col.fabric.unit or "كيلو"} '
                        f'(حد الأمان {_q2_float(fabric_threshold)})'
                    ),
                })

    for acc in (
        Accessory.objects.exclude(usage_type='carryover')
        .filter(min_threshold__gt=0)
        .order_by('current_stock', 'id')
    ):
        threshold = _d(acc.min_threshold)
        if threshold <= _DEC_ZERO:
            continue
        if acc.usage_type == 'custom_model' and acc.withdrawn_for_model:
            continue
        qty = _d(acc.current_stock)
        reserved = _d(acc.reserved_quantity)
        available = max(_DEC_ZERO, qty - reserved)
        if available <= threshold:
            raw_low_stock.append({
                'alert_key': f'low_stock:accessory:{acc.id}',
                'category': 'low_stock',
                'source': 'accessory',
                'source_label': 'مخزن الإكسسوارات',
                'item_id': get_ext_id(acc),
                'item_name': acc.name,
                'item_code': acc.code or '',
                'unit': acc.unit or 'قطعة',
                'current_stock': _q2_float(qty),
                'available_stock': _q2_float(available),
                'min_threshold': _q2_float(threshold),
                'deficit': _q2_float(max(_DEC_ZERO, threshold - available)),
                'date': today.isoformat(),
                'target_tab': 'accessories_warehouse',
                'title': f'نقص إكسسوار: {acc.name}',
                'details': (
                    f'المتاح {_q2_float(available)} {acc.unit or "قطعة"} '
                    f'(حد الأمان {_q2_float(threshold)})'
                ),
            })

    for sr in (
        PackagingMaterialSizeRule.objects.filter(
            rule__is_active=True,
            min_alert_threshold__gt=0,
        )
        .select_related('rule')
        .order_by('current_stock', 'id')
    ):
        threshold = _d(sr.min_alert_threshold)
        stock = _d(sr.current_stock)
        if threshold > _DEC_ZERO and stock <= threshold:
            mat_name = f"{sr.rule.label}" + (f" ({sr.size_group_name})" if sr.size_group_name else '')
            raw_low_stock.append({
                'alert_key': f'low_stock:packaging:{sr.id}',
                'category': 'low_stock',
                'source': 'packaging',
                'source_label': 'خامات التغليف والأمبالاج',
                'item_id': get_ext_id(sr),
                'item_name': mat_name,
                'item_code': sr.rule.material_key,
                'unit': sr.rule.unit or 'قطعة',
                'current_stock': _q2_float(stock),
                'available_stock': _q2_float(stock),
                'min_threshold': _q2_float(threshold),
                'deficit': _q2_float(max(_DEC_ZERO, threshold - stock)),
                'date': today.isoformat(),
                'target_tab': 'packaging_materials',
                'title': f'نقص خامات تغليف: {mat_name}',
                'details': (
                    f'الرصيد {_q2_float(stock)} {sr.rule.unit or "قطعة"} '
                    f'(حد الأمان {_q2_float(threshold)})'
                ),
            })

    # =========================================================================
    # 4) معلّقات الموارد البشرية (hr_pending) — تظهر فقط لمن يملك صلاحية HR أو sudo
    # =========================================================================
    if can_view_hr:
        month_key = today.strftime('%Y-%m')
        visible_ranks = visible_rank_levels(get_viewer_rank(request))

        att_qs = HRAttendanceRecord.objects.filter(
            employee__is_active=True,
            employee__rank_level__in=visible_ranks,
        ).only(
            'id', 'status', 'check_in', 'check_out', 'is_excused',
            'absence_decision', 'review_status', 'date',
        )
        pending_attendance_count = 0
        missing_punches_count = 0
        pending_absences_count = 0
        for rec in att_qs:
            is_missing_punch = (
                rec.status == 'present'
                and (rec.check_in is None or rec.check_out is None)
                and rec.review_status != 'approved'
            )
            is_pend_abs = is_pending_absence_record(rec)
            is_pend_rev = rec.review_status == 'pending_review'
            if is_missing_punch or is_pend_abs or is_pend_rev:
                pending_attendance_count += 1
                if is_missing_punch:
                    missing_punches_count += 1
                if is_pend_abs:
                    pending_absences_count += 1

        if pending_attendance_count > 0:
            raw_hr_pending.append({
                'alert_key': f'hr:pending:{month_key}',
                'category': 'hr_pending',
                'source': 'hr_attendance',
                'source_label': 'الحضور والغيابات المعلّقة',
                'count': pending_attendance_count,
                'missing_punches_count': missing_punches_count,
                'pending_absences_count': pending_absences_count,
                'month_key': month_key,
                'date': today.isoformat(),
                'target_tab': 'hr_attendance',
                'title': f'بصمات ناقصة وغيابات تحتاج قرار المشرف ({pending_attendance_count})',
                'details': (
                    f'إجمالي المعلّقات: {pending_attendance_count} '
                    f'(بصمات ناقصة: {missing_punches_count} | غيابات بدون قرار: {pending_absences_count})'
                ),
            })

        unmatched_qs = HRUnmatchedAttendancePunch.objects.all()
        unmatched_codes_count = unmatched_qs.values('biometric_code').distinct().count()
        unmatched_rows_count = unmatched_qs.count()
        if unmatched_codes_count > 0:
            raw_hr_pending.append({
                'alert_key': f'hr:unmatched:{month_key}',
                'category': 'hr_pending',
                'source': 'hr_unmatched',
                'source_label': 'أكواد بصمة غير معروفة',
                'count': unmatched_codes_count,
                'rows_count': unmatched_rows_count,
                'month_key': month_key,
                'date': today.isoformat(),
                'target_tab': 'hr_attendance',
                'title': f'أكواد بصمة غير معروفة معلّقة ({unmatched_codes_count} كود)',
                'details': f'يوجد {unmatched_codes_count} كود بصمة غير مربوط بموظف ({unmatched_rows_count} سجل حضور)',
            })

        include_salary = bool(
            profile is not None
            and (
                getattr(profile, 'is_sudo', False)
                or str(getattr(profile, 'username', '') or '').lower() == 'sudo'
                or any(profile.has_perm(k) for k in SALARY_PERMISSION_KEYS)
            )
        )
        incomplete_employees_count = 0
        for emp in (
            HREmployee.objects.filter(
                is_active=True,
                skip_incomplete_review=False,
                rank_level__in=visible_ranks,
            ).select_related('job')
        ):
            if compute_employee_missing_fields(emp, include_salary=include_salary):
                incomplete_employees_count += 1

        if incomplete_employees_count > 0:
            raw_hr_pending.append({
                'alert_key': f'hr:incomplete:{month_key}',
                'category': 'hr_pending',
                'source': 'hr_employees',
                'source_label': 'بيانات موظفين ناقصة',
                'count': incomplete_employees_count,
                'month_key': month_key,
                'date': today.isoformat(),
                'target_tab': 'hr_employees',
                'title': f'موظفون ينقصهم بيانات أساسية ({incomplete_employees_count})',
                'details': f'يوجد {incomplete_employees_count} موظف نشط تحتاج ملفاتهم لاستكمال البيانات',
            })

    # =========================================================================
    # 5) تطبيق حالات DashboardAlertState + قاعدة العودة التلقائية (Auto-Wake)
    # =========================================================================
    active_shortages = []
    active_delayed = []
    active_low_stock = []
    active_hr_pending = []
    snoozed_items = []
    dismissed_items = []
    resolved_items = []

    def _route_item(item: dict, active_bucket: list):
        state = states_map.get(item['alert_key'])
        if state is None or state.status == 'active':
            enriched = {
                **item,
                'state_status': 'active',
                'woken_up': False,
                'snooze_until': None,
                'action_note': state.action_note if state else '',
                'updated_by_name': state.updated_by_name if state else '',
                'updated_at': state.updated_at.isoformat() if (state and state.updated_at) else None,
            }
            active_bucket.append(enriched)
            return

        if state.status == 'snoozed':
            if state.snooze_until is not None and state.snooze_until <= now:
                # قاعدة العودة التلقائية (Auto-Wake)
                enriched = {
                    **item,
                    'state_status': 'active',
                    'woken_up': True,
                    'snooze_until': state.snooze_until.isoformat(),
                    'action_note': state.action_note or '',
                    'updated_by_name': state.updated_by_name or '',
                    'updated_at': state.updated_at.isoformat() if state.updated_at else None,
                }
                active_bucket.append(enriched)
                return
            snoozed_items.append({
                **item,
                'state_status': 'snoozed',
                'woken_up': False,
                'snooze_until': state.snooze_until.isoformat() if state.snooze_until else None,
                'action_note': state.action_note or '',
                'updated_by_name': state.updated_by_name or '',
                'updated_at': state.updated_at.isoformat() if state.updated_at else None,
            })
            return

        if state.status == 'dismissed':
            dismissed_items.append({
                **item,
                'state_status': 'dismissed',
                'woken_up': False,
                'snooze_until': None,
                'action_note': state.action_note or '',
                'updated_by_name': state.updated_by_name or '',
                'updated_at': state.updated_at.isoformat() if state.updated_at else None,
            })
            return

        if state.status == 'resolved':
            resolved_items.append({
                **item,
                'state_status': 'resolved',
                'woken_up': False,
                'snooze_until': None,
                'action_note': state.action_note or '',
                'updated_by_name': state.updated_by_name or '',
                'updated_at': state.updated_at.isoformat() if state.updated_at else None,
            })

    for it in raw_shortages:
        _route_item(it, active_shortages)
    for it in raw_delayed:
        _route_item(it, active_delayed)
    for it in raw_low_stock:
        _route_item(it, active_low_stock)
    for it in raw_hr_pending:
        _route_item(it, active_hr_pending)

    # ترتيب القوائم النشطة: التنبيهات العائدة من التذكير (woken_up) أولاً ثم الأعلى خطورة
    active_shortages.sort(key=lambda x: (0 if x['woken_up'] else 1, -int(x.get('shortage_qty', 0)), x['model_code']))
    active_delayed.sort(key=lambda x: (0 if x['woken_up'] else 1, -int(x.get('days_delayed', 0)), x['model_code']))
    active_low_stock.sort(key=lambda x: (0 if x['woken_up'] else 1, -float(x.get('deficit', 0)), x['item_name']))
    active_hr_pending.sort(key=lambda x: (0 if x['woken_up'] else 1, -int(x.get('count', 0))))

    snoozed_items.sort(key=lambda x: x.get('snooze_until') or '9999')
    dismissed_items.sort(key=lambda x: x.get('updated_at') or '', reverse=True)
    resolved_items.sort(key=lambda x: x.get('updated_at') or '', reverse=True)

    woken_up_count = sum(
        1
        for lst in (active_shortages, active_delayed, active_low_stock, active_hr_pending)
        for x in lst
        if x.get('woken_up')
    )
    total_shortage_pieces = sum(int(x.get('shortage_qty', 0)) for x in active_shortages)

    return {
        'summary': {
            'shortages_count': len(active_shortages),
            'total_shortage_pieces': total_shortage_pieces,
            'delayed_production_count': len(active_delayed),
            'low_stock_count': len(active_low_stock),
            'hr_pending_count': len(active_hr_pending),
            'woken_up_count': woken_up_count,
            'snoozed_count': len(snoozed_items),
            'dismissed_count': len(dismissed_items),
            'resolved_count': len(resolved_items),
            'can_view_hr': can_view_hr,
        },
        'shortages': active_shortages,
        'delayed_production': active_delayed,
        'low_stock': active_low_stock,
        'hr_pending': active_hr_pending,
        'snoozed_items': snoozed_items,
        'dismissed_items': dismissed_items,
        'resolved_items': resolved_items,
        'generated_at': now.strftime('%Y-%m-%d %H:%M'),
    }


class ExecutiveDashboardViewSet(viewsets.ViewSet):
    """
    لوحة المتابعة الصباحية للإدارة:
    - GET  /api/executive-dashboard/              (العجوزات + المتأخرات + نواقص الخامات + HR + المؤجلة/المتجاهلة)
    - POST /api/executive-dashboard/alert-action/ (snooze / dismiss / resolve / reopen)
    """
    permission_classes = [CanAccessExecutiveDashboard]

    def list(self, request):
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        payload = build_executive_dashboard_payload(request, profile)
        return Response(payload)

    @action(detail=False, methods=['post'], url_path='alert-action')
    def alert_action(self, request):
        ensure_initial_seed()
        profile = getattr(request, 'user_profile', None) or resolve_request_user_profile(request)
        data = request.data if isinstance(request.data, dict) else {}

        alert_key = str(data.get('alert_key') or '').strip()
        if not alert_key:
            return Response(
                {'detail': 'حقل alert_key مطلوب.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if len(alert_key) > 180:
            return Response(
                {'detail': 'طول alert_key يتجاوز الحد المسموح (180 حرفاً).'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        category = str(data.get('category') or '').strip() or _infer_category_from_key(alert_key)
        if category not in DASHBOARD_ALERT_CATEGORY_KEYS:
            return Response(
                {'detail': f'القسم (category) غير صالح: {category}'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        action_name = str(data.get('action') or '').strip().lower()
        if action_name not in ('snooze', 'dismiss', 'resolve', 'reopen'):
            return Response(
                {'detail': 'الإجراء (action) يجب أن يكون أحد القيم: snooze | dismiss | resolve | reopen.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        note = str(data.get('note') if data.get('note') is not None else data.get('action_note') or '').strip()
        now = timezone.now()

        new_status = 'active'
        snooze_until = None
        if action_name == 'snooze':
            new_status = 'snoozed'
            try:
                snooze_until = _parse_snooze_until(
                    data.get('snooze_until'),
                    data.get('snooze_days'),
                    now,
                )
            except ValueError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        elif action_name == 'dismiss':
            new_status = 'dismissed'
        elif action_name == 'resolve':
            new_status = 'resolved'
        elif action_name == 'reopen':
            new_status = 'active'

        actor_profile = safe_actor_profile(request)
        actor_name = safe_actor_name(profile)

        with transaction.atomic():
            prev = DashboardAlertState.objects.filter(alert_key=alert_key).first()
            old_status = prev.status if prev else 'active'
            state_obj, _created = DashboardAlertState.objects.update_or_create(
                alert_key=alert_key,
                defaults={
                    'category': category,
                    'status': new_status,
                    'snooze_until': snooze_until,
                    'action_note': note,
                    'updated_by': actor_profile,
                    'updated_by_name': actor_name,
                },
            )

        action_ar = {
            'snooze': 'تأجيل وتذكير تنبيه',
            'dismiss': 'تجاهل تنبيه نهائياً',
            'resolve': 'اتخاذ إجراء وإغلاق تنبيه',
            'reopen': 'إعادة تفعيل تنبيه',
        }.get(action_name, 'تحديث تنبيه')

        details_parts = [
            f'{action_ar} ({alert_key})',
            f'القسم: {DASHBOARD_ALERT_CATEGORY_LABELS.get(category, category)}',
        ]
        if snooze_until is not None:
            details_parts.append(f'موعد التذكير: {snooze_until.strftime("%Y-%m-%d %H:%M")}')
        if note:
            details_parts.append(f'ملاحظة: {note}')

        log_action(
            request,
            section='لوحة المتابعة الصباحية',
            action_type='status_change',
            target_name=alert_key,
            details=' — '.join(details_parts),
            changes=[
                {
                    'field': 'status',
                    'label': 'حالة التنبيه',
                    'old': DASHBOARD_ALERT_STATUS_LABELS.get(old_status, old_status),
                    'new': DASHBOARD_ALERT_STATUS_LABELS.get(new_status, new_status),
                }
            ],
            user=profile,
        )

        return Response({
            'ok': True,
            'state': _serialize_alert_state(state_obj),
        })
